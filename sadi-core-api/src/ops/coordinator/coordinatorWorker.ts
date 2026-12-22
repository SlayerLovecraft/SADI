import type { PgEngine } from "../../db/pgEngine.ts";
import {
  LOG_SOURCES,
  getManagedServicesStatus,
  getVpsAsteriskSnapshot,
  readServiceLogs,
  runFull360Diagnostics,
} from "../opsDiagnostics.ts";
import { execFileSafe, generateIncidentCode, runIssabelSsh, runOpenVoxSsh } from "../opsSecurity.ts";
import {
  DEFAULT_FORBIDDEN_PHRASES,
  clampHardMaxCallDuration,
  estimateSmsSegments,
} from "./guardrails.ts";
import { callGeminiJson } from "./llmClient.ts";
import {
  createPromptVersionProposal,
  getActivePromptVersion,
  getCoordinatorConfig,
  getCoordinatorEngine,
  refreshPromptMetricsAndCheckRollback,
} from "./promptRegistry.ts";
import {
  HARD_CALL_DURATION_CEILING_SEC,
  type CoordinatorConfig,
  type PromptScope,
  type QaChannel,
  type QaDefect,
  type QaEvaluationDraft,
} from "./types.ts";

let workerTimer: ReturnType<typeof setInterval> | null = null;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let processingLock = false;
let lastWatchdogRunAt = 0;

// Cooldown en memoria por acción de auto-remediación segura (target -> timestamp)
const remediationCooldownMap = new Map<string, number>();

/**
 * Encola un trabajo post-evento de auditoría QA sin bloquear NUNCA el flujo en vivo (< 3ms).
 */
export function enqueuePostEventQaJob(params: {
  jobType: "call_qa" | "sms_qa" | "email_qa" | "whatsapp_qa" | "infra_watch" | "script_optimize";
  channel: QaChannel | "infra";
  dedupeKey?: string | null;
  payload: Record<string, unknown>;
  priority?: number;
}): void {
  const engine = getCoordinatorEngine();
  if (!engine) return;
  void engine.pool
    .query(
      `INSERT INTO sadi_ops.qa_jobs (job_type, channel, dedupe_key, payload, priority)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT DO NOTHING`,
      [
        params.jobType,
        params.channel,
        params.dedupeKey || null,
        JSON.stringify(params.payload || {}),
        params.priority ?? 50,
      ],
    )
    .catch(() => null);
}

// ==============================================================================
// 1. AUDITORÍA HEURÍSTICA + GEMINI POST-LLAMADA
// ==============================================================================
function runDeterministicCallAnalysis(params: {
  transcript: string;
  durationSec: number;
  estado: string;
  motivoCorte: string;
  isCampaign: boolean;
  cfg: CoordinatorConfig;
}): QaEvaluationDraft {
  const transcript = String(params.transcript || "").trim();
  const duration = Math.max(0, Math.round(Number(params.durationSec || 0)));
  const hardLimit = clampHardMaxCallDuration(params.cfg.hard_max_call_duration_sec);
  const targetDur = params.isCampaign
    ? params.cfg.target_campaign_duration_sec
    : params.cfg.target_res3280_duration_sec;

  const defects: QaDefect[] = [];
  const suggestedFixes: string[] = [];

  const isInfra =
    params.estado === "fallida" ||
    /(sip-outbound-call-failed|sip-408|408-request-timeout|sip-503|503-service|error-providerfault|error-get-transport)/i.test(
      params.motivoCorte || "",
    );

  if (isInfra) {
    defects.push({
      code: "INFRA_SIP_FAILURE",
      severity: "high",
      category: "infrastructure",
      message: `Fallo técnico de troncal/red antes de conversación (${params.motivoCorte || params.estado}). No atribuible al guión.`,
    });
    return {
      qualityScore: 40,
      brevityScore: 100,
      durationSeconds: duration,
      estimatedSaveableSeconds: 0,
      exceededHardLimit: false,
      outcomeSuccess: false,
      failureDomain: "infrastructure",
      severity: "high",
      engineUsed: "heuristic",
      summary: `Llamada caída por infraestructura (${params.motivoCorte || params.estado}). Se descarta modificar guión.`,
      defects,
      suggestedFixes: ["Verificar estado de troncal SIP Issabel/OpenVox y puerto SIM en SADI NOC."],
      metrics: { targetDur, hardLimit, isCampaign: params.isCampaign },
    };
  }

  let qualityScore = 100;
  let brevityScore = 100;
  let saveable = 0;

  // 1. Tope duro absoluto de 180s
  const exceededHardLimit = duration > hardLimit;
  if (exceededHardLimit) {
    qualityScore -= 35;
    brevityScore -= 55;
    saveable += Math.max(20, duration - targetDur);
    defects.push({
      code: "HARD_DURATION_LIMIT_EXCEEDED",
      severity: "critical",
      category: "brevity",
      message: `Violación del límite absoluto de ${hardLimit}s: la llamada duró ${duration}s.`,
    });
    suggestedFixes.push(`Recortar saludo y pasos intermedios para asegurar cierre definitivo antes de ${hardLimit}s.`);
  } else if (duration > targetDur) {
    const excess = duration - targetDur;
    const pen = Math.min(30, Math.round(excess / 3));
    qualityScore -= Math.round(pen * 0.6);
    brevityScore -= pen;
    saveable += Math.round(excess * 0.65);
    defects.push({
      code: "ABOVE_TARGET_DURATION",
      severity: duration >= 150 ? "high" : "medium",
      category: "brevity",
      message: `Duración ${duration}s por encima de la meta de ${targetDur}s (${excess}s extra).`,
    });
    suggestedFixes.push(`Compactar preguntas y respuestas para acercar la llamada a ≤ ${targetDur}s.`);
  }

  // 2. Solo inspeccionar turnos del asistente/IA (bot/assistant/ai) para defectos del guión
  const botLines = transcript
    .split(/\r?\n/)
    .filter((l) => /^(ai|bot|assistant|sadi)\s*:/i.test(l.trim()))
    .map((l) => l.replace(/^(ai|bot|assistant|sadi)\s*:/i, "").trim());
  const botText = botLines.length > 0 ? botLines.join("\n") : transcript;

  // Detección de palabras prohibidas / idioma extranjero / mención Resolución 3280
  const forbidden = params.cfg.forbidden_phrases?.length ? params.cfg.forbidden_phrases : DEFAULT_FORBIDDEN_PHRASES;
  for (const phrase of forbidden) {
    const cleanP = String(phrase || "").trim();
    if (!cleanP) continue;
    const esc = cleanP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![A-Za-zÁÉÍÓÚáéíóúñÑ])${esc}(?![A-Za-zÁÉÍÓÚáéíóúñÑ])`, "i");
    if (re.test(botText)) {
      const isForeign = /(hold on|just a sec|goodbye|wait|trois|quatre)/i.test(cleanP);
      qualityScore -= isForeign ? 30 : 18;
      defects.push({
        code: isForeign ? "FOREIGN_LANGUAGE_LEAK" : "FORBIDDEN_TERM_SPOKEN",
        severity: isForeign ? "critical" : "high",
        category: isForeign ? "language" : "clinical_flow",
        message: `El agente pronunció término prohibido: "${cleanP}".`,
        excerpt: botText.slice(0, 180),
      });
      suggestedFixes.push(`Reforzar prohibición estricta de "${cleanP}" y fijar frase de reemplazo corta en español.`);
    }
  }

  // 3. Preguntas sin entonación (falta ¿...?) o teclado IVR indebido en pasos de voz
  const ivrCount = (botText.match(/marque\s+(uno|1)\s+para\s+s[ií]/gi) || []).length;
  if (ivrCount > 1) {
    qualityScore -= 12;
    saveable += 6;
    defects.push({
      code: "EXCESSIVE_IVR_PROMPT",
      severity: "medium",
      category: "clinical_flow",
      message: `Pidió marcación de teclado IVR ${ivrCount} veces; las preguntas iniciales deben ser solo por voz (Sí/No).`,
    });
    suggestedFixes.push("Eliminar instrucciones de teclado IVR en el saludo y preguntas de controles.");
  }

  // 4. Relleno / frases demasiado largas en un solo turno (> 220 caracteres en un turno hablado)
  const longTurns = botLines.filter((l) => l.length > 220);
  if (longTurns.length > 0) {
    qualityScore -= Math.min(18, longTurns.length * 6);
    brevityScore -= Math.min(24, longTurns.length * 8);
    saveable += longTurns.length * 7;
    defects.push({
      code: "LONG_SPOKEN_TURN",
      severity: "medium",
      category: "brevity",
      message: `${longTurns.length} turno(s) del agente superan 220 caracteres hablados, alargando la llamada.`,
      excerpt: longTurns[0].slice(0, 160),
    });
    suggestedFixes.push("Limitar cada intervención hablada del agente a un máximo de 1–2 frases cortas (< 140 caracteres).");
  }

  const outcomeSuccess =
    params.estado === "completada" &&
    duration > 0 &&
    !/(did-not-answer|busy|voicemail|failed|error|silence-timed-out)/i.test(params.motivoCorte || "");

  qualityScore = Math.max(0, Math.min(100, qualityScore));
  brevityScore = Math.max(0, Math.min(100, brevityScore));

  const maxSev = defects.some((d) => d.severity === "critical")
    ? "critical"
    : defects.some((d) => d.severity === "high")
      ? "high"
      : defects.some((d) => d.severity === "medium")
        ? "medium"
        : "low";

  return {
    qualityScore,
    brevityScore,
    durationSeconds: duration,
    estimatedSaveableSeconds: saveable,
    exceededHardLimit,
    outcomeSuccess,
    failureDomain: defects.length > 0 ? "script" : "none",
    severity: maxSev,
    engineUsed: "heuristic",
    summary:
      defects.length === 0
        ? `Llamada limpia (${duration}s, meta ≤ ${targetDur}s). Sin defectos críticos de guión.`
        : `${defects.length} hallazgo(s) detectado(s) en llamada de ${duration}s (${saveable}s potencialmente ahorrables).`,
    defects,
    suggestedFixes,
    metrics: {
      targetDur,
      hardLimit,
      botTurns: botLines.length,
      longTurns: longTurns.length,
      isCampaign: params.isCampaign,
    },
  };
}

async function evaluateCallWithGemini(
  engine: PgEngine,
  cfg: CoordinatorConfig,
  params: {
    transcript: string;
    durationSec: number;
    estado: string;
    motivoCorte: string;
    isCampaign: boolean;
    baseline: QaEvaluationDraft;
  },
): Promise<QaEvaluationDraft> {
  if (!params.transcript || params.transcript.trim().length < 20 || params.baseline.failureDomain === "infrastructure") {
    return params.baseline;
  }

  const targetDur = params.isCampaign ? cfg.target_campaign_duration_sec : cfg.target_res3280_duration_sec;
  const hardLimit = clampHardMaxCallDuration(cfg.hard_max_call_duration_sec);

  const systemInstruction = [
    "Eres el Agente IA Coordinador de Calidad de SADI (salud preventiva en Colombia).",
    "Analizas únicamente llamadas YA FINALIZADAS para mejorar los guiones y ACORTAR la duración sin perder calidez ni agendamiento.",
    `Meta de duración: <= ${targetDur} segundos. Límite duro absoluto: ${hardLimit} segundos (jamás superable).`,
    "Devuelve exclusivamente JSON válido con este esquema exacto:",
    '{"qualityScore":0-100,"brevityScore":0-100,"estimatedSaveableSeconds":int,"summary":"1-2 frases en español","defects":[{"code":"STRING","severity":"low|medium|high|critical","category":"brevity|language|phonetics|clinical_flow|formatting","message":"explicación concisa","excerpt":"fragmento corto opcional"}],"suggestedFixes":["mejora concreta y accionable"]}',
  ].join("\n");

  const userPrompt = [
    `Tipo de llamada: ${params.isCampaign ? "Campaña preventiva" : "Controles preventivos (Res. 3280)"}`,
    `Estado: ${params.estado} | Motivo corte: ${params.motivoCorte || "N/A"} | Duración real: ${params.durationSec}s`,
    `Hallazgos determinísticos previos: ${JSON.stringify(params.baseline.defects)}`,
    "Transcripción completa:",
    params.transcript.slice(0, 6000),
  ].join("\n");

  const gem = await callGeminiJson<{
    qualityScore?: number;
    brevityScore?: number;
    estimatedSaveableSeconds?: number;
    summary?: string;
    defects?: QaDefect[];
    suggestedFixes?: string[];
  }>(engine, cfg.daily_llm_budget_calls, {
    model: cfg.audit_model || "gemini-3.5-flash-lite",
    systemInstruction,
    userPrompt,
    temperature: 0.15,
    maxOutputTokens: 1600,
  });

  if (!gem.ok || !gem.data) {
    return params.baseline;
  }

  // Combinar hallazgos determinísticos (no negociables) + hallazgos de Gemini
  const mergedDefects: QaDefect[] = [...params.baseline.defects];
  const existingCodes = new Set(mergedDefects.map((d) => d.code));
  for (const d of Array.isArray(gem.data.defects) ? gem.data.defects : []) {
    if (d?.message && !existingCodes.has(d.code)) {
      mergedDefects.push({
        code: String(d.code || "AI_FINDING").slice(0, 50),
        severity: ["low", "medium", "high", "critical"].includes(d.severity) ? d.severity : "medium",
        category: ["brevity", "language", "phonetics", "clinical_flow", "formatting", "deliverability", "infrastructure"].includes(d.category)
          ? d.category
          : "brevity",
        message: String(d.message).slice(0, 300),
        excerpt: d.excerpt ? String(d.excerpt).slice(0, 180) : undefined,
      });
    }
  }

  const mergedFixes = Array.from(
    new Set([
      ...params.baseline.suggestedFixes,
      ...(Array.isArray(gem.data.suggestedFixes) ? gem.data.suggestedFixes.map((x) => String(x).slice(0, 260)) : []),
    ]),
  ).slice(0, 8);

  const qScore = Math.max(
    0,
    Math.min(100, Math.min(params.baseline.qualityScore, Number(gem.data.qualityScore ?? params.baseline.qualityScore))),
  );
  const bScore = Math.max(
    0,
    Math.min(100, Math.min(params.baseline.brevityScore, Number(gem.data.brevityScore ?? params.baseline.brevityScore))),
  );
  const saveable = Math.max(
    params.baseline.estimatedSaveableSeconds,
    Math.max(0, Math.round(Number(gem.data.estimatedSaveableSeconds ?? 0))),
  );
  const maxSev = mergedDefects.some((d) => d.severity === "critical")
    ? "critical"
    : mergedDefects.some((d) => d.severity === "high")
      ? "high"
      : mergedDefects.some((d) => d.severity === "medium")
        ? "medium"
        : "low";

  return {
    ...params.baseline,
    qualityScore: qScore,
    brevityScore: bScore,
    estimatedSaveableSeconds: saveable,
    severity: maxSev,
    failureDomain: mergedDefects.length > 0 ? "script" : "none",
    engineUsed: `gemini:${gem.model}`,
    summary: String(gem.data.summary || params.baseline.summary).slice(0, 500),
    defects: mergedDefects,
    suggestedFixes: mergedFixes,
    metrics: {
      ...params.baseline.metrics,
      geminiLatencyMs: gem.latencyMs,
    },
  };
}

// ==============================================================================
// 2. AUDITORÍA POST-ENVÍO DE SMS Y CORREOS
// ==============================================================================
function evaluateSmsBatch(params: {
  messageText: string;
  sent: number;
  failed: number;
  cfg: CoordinatorConfig;
}): QaEvaluationDraft {
  const text = String(params.messageText || "").trim();
  const seg = estimateSmsSegments(text);
  const total = Math.max(1, params.sent + params.failed);
  const deliveryPct = Math.round((params.sent / total) * 100);
  const defects: QaDefect[] = [];
  const suggestedFixes: string[] = [];
  let qualityScore = 100;
  let brevityScore = 100;

  if (seg.segments > 1) {
    qualityScore -= 20;
    brevityScore -= 30;
    defects.push({
      code: "SMS_MULTI_SEGMENT",
      severity: "medium",
      category: "brevity",
      message: `El SMS ocupa ${seg.segments} segmentos (${seg.chars} chars, codificación ${seg.encoding}), multiplicando costo y riesgo de entrega parcial.`,
      excerpt: text.slice(0, 160),
    });
    suggestedFixes.push("Acortar el SMS a <= 160 caracteres en GSM-7 (sin tildes ni emojis innecesarios) para enviarlo en 1 segmento.");
  }

  if (/\{[a-zA-Z0-9_]+\}/.test(text)) {
    qualityScore -= 35;
    defects.push({
      code: "UNRESOLVED_PLACEHOLDER",
      severity: "critical",
      category: "formatting",
      message: "Se detectaron variables sin reemplazar ({...}) en el SMS enviado.",
      excerpt: text.slice(0, 160),
    });
    suggestedFixes.push("Validar variables antes del envío y usar valor de respaldo cuando el campo del paciente esté vacío.");
  }

  if (deliveryPct < 80 && params.failed > 0) {
    qualityScore -= 25;
    defects.push({
      code: "SMS_HIGH_FAILURE_RATE",
      severity: "high",
      category: "deliverability",
      message: `Tasa de entrega SMS baja: ${deliveryPct}% (${params.sent}/${total}). Revisar puertos SIM en OpenVox.`,
    });
    suggestedFixes.push("Verificar saldo, señal y cola SMS en los puertos del gateway OpenVox.");
  }

  const maxSev = defects.some((d) => d.severity === "critical")
    ? "critical"
    : defects.some((d) => d.severity === "high")
      ? "high"
      : defects.some((d) => d.severity === "medium")
        ? "medium"
        : "low";

  return {
    qualityScore: Math.max(0, qualityScore),
    brevityScore: Math.max(0, brevityScore),
    durationSeconds: 0,
    estimatedSaveableSeconds: 0,
    exceededHardLimit: false,
    outcomeSuccess: deliveryPct >= 80 && !defects.some((d) => d.severity === "critical"),
    failureDomain:
      defects.some((d) => d.category === "deliverability") && !defects.some((d) => d.category !== "deliverability")
        ? "infrastructure"
        : defects.length > 0
          ? "script"
          : "none",
    severity: maxSev,
    engineUsed: "heuristic",
    summary: `Lote SMS auditado: ${params.sent}/${total} enviados (${deliveryPct}%), ${seg.chars} chars (${seg.segments} seg. ${seg.encoding}).`,
    defects,
    suggestedFixes,
    metrics: { sent: params.sent, failed: params.failed, deliveryPct, ...seg },
  };
}

function evaluateEmailBatch(params: {
  subject: string;
  bodyText: string;
  sent: number;
  failed: number;
  missingConfig?: boolean;
}): QaEvaluationDraft {
  const subject = String(params.subject || "").trim();
  const body = String(params.bodyText || "").trim();
  const total = Math.max(1, params.sent + params.failed);
  const deliveryPct = Math.round((params.sent / total) * 100);
  const defects: QaDefect[] = [];
  const suggestedFixes: string[] = [];
  let qualityScore = 100;
  let brevityScore = 100;

  if (params.missingConfig) {
    qualityScore -= 45;
    defects.push({
      code: "SMTP_UNCONFIGURED",
      severity: "critical",
      category: "infrastructure",
      message: "Proveedor SMTP no configurado correctamente en el servidor.",
    });
  }

  if (/\{[a-zA-Z0-9_]+\}/.test(`${subject} ${body}`)) {
    qualityScore -= 35;
    defects.push({
      code: "UNRESOLVED_PLACEHOLDER",
      severity: "critical",
      category: "formatting",
      message: "Se detectó una variable sin reemplazar ({...}) en el asunto o cuerpo del correo.",
    });
    suggestedFixes.push("Garantizar sustitución completa de variables {paciente}, {campana}, {fecha} y {sede}.");
  }

  if (subject.length > 78 || /gratis|urgente!!!|ganaste|100% gratis/i.test(subject)) {
    qualityScore -= 15;
    brevityScore -= 20;
    defects.push({
      code: "EMAIL_SUBJECT_SPAM_OR_LONG",
      severity: "medium",
      category: "deliverability",
      message: `Asunto de correo extenso (${subject.length} chars) o con patrón de filtro spam.`,
      excerpt: subject.slice(0, 120),
    });
    suggestedFixes.push("Mantener el asunto por debajo de 65 caracteres, claro y con lenguaje clínico formal.");
  }

  if (body.length > 1400) {
    brevityScore -= 20;
    defects.push({
      code: "EMAIL_BODY_TOO_LONG",
      severity: "low",
      category: "brevity",
      message: `Cuerpo del correo extenso (${body.length} chars); mensajes más breves mejoran confirmación.`,
    });
    suggestedFixes.push("Condensar el correo en 3 párrafos breves con fecha, sede y llamado claro a confirmar.");
  }

  if (deliveryPct < 80 && params.failed > 0 && !params.missingConfig) {
    qualityScore -= 25;
    defects.push({
      code: "EMAIL_HIGH_BOUNCE_RATE",
      severity: "high",
      category: "deliverability",
      message: `Tasa de envío SMTP baja: ${deliveryPct}% (${params.sent}/${total}).`,
    });
    suggestedFixes.push("Revisar conectividad SMTP y calidad de correos electrónicos registrados en pacientes.");
  }

  const maxSev = defects.some((d) => d.severity === "critical")
    ? "critical"
    : defects.some((d) => d.severity === "high")
      ? "high"
      : defects.some((d) => d.severity === "medium")
        ? "medium"
        : "low";

  return {
    qualityScore: Math.max(0, qualityScore),
    brevityScore: Math.max(0, brevityScore),
    durationSeconds: 0,
    estimatedSaveableSeconds: 0,
    exceededHardLimit: false,
    outcomeSuccess: deliveryPct >= 80 && !params.missingConfig && !defects.some((d) => d.severity === "critical"),
    failureDomain: params.missingConfig
      ? "infrastructure"
      : defects.some((d) => d.category === "formatting" || d.category === "brevity")
        ? "script"
        : defects.length > 0
          ? "infrastructure"
          : "none",
    severity: maxSev,
    engineUsed: "heuristic",
    summary: `Lote Correo auditado: ${params.sent}/${total} enviados (${deliveryPct}%), asunto ${subject.length} chars.`,
    defects,
    suggestedFixes,
    metrics: { sent: params.sent, failed: params.failed, deliveryPct, subjectLength: subject.length, bodyLength: body.length },
  };
}

// ==============================================================================
// 3. GENERADOR DE PROPUESTAS DE MEJORA DE GUIONES (GEMINI + GUARDRAILS)
// ==============================================================================
export async function generateOptimizedScriptProposal(
  engine: PgEngine,
  scope: PromptScope,
  triggerSource = "auto_trigger",
): Promise<{ ok: boolean; version?: any; activated?: boolean; error?: string; engineUsed?: string }> {
  const cfg = await getCoordinatorConfig(engine);
  const active = await getActivePromptVersion(scope, engine);
  if (!active) {
    return { ok: false, error: `No existe versión base activa para el ámbito ${scope}.` };
  }

  // Consultar últimas 10 evaluaciones recientes de ese ámbito
  const { rows: evals } = await engine.pool.query(
    `SELECT quality_score, brevity_score, duration_seconds, estimated_saveable_seconds,
            summary, defects, suggested_fixes
     FROM sadi_ops.qa_evaluations
     WHERE (scope = $1 OR channel = $2)
       AND failure_domain <> 'infrastructure'
     ORDER BY created_at DESC
     LIMIT 10`,
    [scope, active.channel],
  );

  const evalSummary = evals.map((e) => ({
    quality: e.quality_score,
    brevity: e.brevity_score,
    durationSec: e.duration_seconds,
    saveableSec: e.estimated_saveable_seconds,
    summary: e.summary,
    defects: e.defects,
    fixes: e.suggested_fixes,
  }));

  const targetDur = scope === "voice_campaign" ? cfg.target_campaign_duration_sec : cfg.target_res3280_duration_sec;
  const hardLimit = clampHardMaxCallDuration(cfg.hard_max_call_duration_sec);

  const systemInstruction = [
    "Eres el Arquitecto de Guiones del Agente IA Coordinador de SADI (Colombia).",
    "Tu misión es mejorar el guión/plantilla para: (1) corregir defectos reales detectados, (2) ACORTAR la duración de las llamadas lo máximo posible sin perder claridad ni calidez, y (3) respetar TODAS las reglas inviolables.",
    "REGLAS INVIOLABLES:",
    `- Límite duro absoluto de llamada: ${hardLimit} segundos. Meta recomendada: <= ${targetDur} segundos.`,
    `- PROHIBIDO usar cualquiera de estas frases como texto activo: ${cfg.forbidden_phrases.join(", ")}.`,
    '- Mantener la identidad institucional "SADI" (siempre llana, jamás con tilde "Sadí"), evitando mencionar resoluciones, normativas o términos técnicos internos.',
    "- Si es ámbito de voz (`voice_res3280` o `voice_campaign`), DEBE conservar la instrucción de ejecutar `endCall` inmediatamente al despedirse y NO alargar el texto frente a la versión actual.",
    "- Si es ámbito SMS, DEBE caber en <= 160 caracteres (idealmente sin tildes para mantener GSM-7 en 1 segmento) y conservar los marcadores {nombre}, {campana}, etc.",
    "- Si es ámbito Correo/WhatsApp, conservar sus marcadores {campana}, {nombre}, {fecha}, {sede}.",
    'Devuelve exclusivamente JSON válido: {"title":"título breve vN+1","content":"texto completo del nuevo guión","rationale":"por qué mejora calidad y acorta tiempos"}',
  ].join("\n");

  const userPrompt = [
    `Ámbito: ${scope} | Versión activa actual: v${active.version_number}`,
    "Contenido ACTUAL:",
    active.content,
    "",
    `Evaluaciones recientes (${evalSummary.length}):`,
    JSON.stringify(evalSummary.slice(0, 8)),
  ].join("\n");

  const gem = await callGeminiJson<{ title?: string; content?: string; rationale?: string }>(
    engine,
    cfg.daily_llm_budget_calls,
    {
      model: cfg.optimizer_model || "gemini-3-flash-preview",
      systemInstruction,
      userPrompt,
      temperature: 0.25,
      maxOutputTokens: 2600,
    },
  );

  let nextTitle = `Optimización ${scope} v${active.version_number + 1}`;
  let nextContent = "";
  let rationale = "";
  let engineUsed = "heuristic";

  if (gem.ok && gem.data?.content) {
    nextTitle = String(gem.data.title || nextTitle).slice(0, 180);
    nextContent = String(gem.data.content).trim();
    rationale = String(gem.data.rationale || `Guión optimizado con Gemini (${gem.model}) para reducir duración y corregir hallazgos QA.`).trim();
    engineUsed = `gemini:${gem.model}`;
  } else {
    // Fallback determinístico útil si GEMINI_API_KEY aún no está configurada
    if (scope === "voice_res3280" || scope === "voice_campaign") {
      const brevityLine = `- Regla estricta de brevedad: cada intervención debe durar máximo 1 frase corta; cerrar y ejecutar endCall antes de ${targetDur} segundos (límite absoluto ${hardLimit} segundos).`;
      nextContent = active.content.includes("máximo 1 frase corta")
        ? active.content
        : `${active.content.trim()}\n${brevityLine}`;
      rationale = `Ajuste determinístico basado en ${evals.length} auditorías recientes (${gem.error || "Gemini pendiente de clave"}).`;
    } else if (scope === "sms_res3280_fallback" || scope === "sms_campaign_default") {
      nextContent = active.content
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 158);
      rationale = `Compactación GSM-7 (1 segmento SMS <= 160 chars) basada en auditorías recientes.`;
    } else {
      return {
        ok: false,
        error: gem.error || "Configura GEMINI_API_KEY en el VPS para generar borradores avanzados con Gemini.",
      };
    }
  }

  if (nextContent.trim() === active.content.trim()) {
    return {
      ok: false,
      error: "El guión actual ya cumple las metas óptimas; no se requieren cambios en esta iteración.",
      engineUsed,
    };
  }

  const created = await createPromptVersionProposal(engine, {
    scope,
    title: nextTitle,
    content: nextContent,
    rationale,
    createdBy: `ai_coordinator (${engineUsed})`,
    autoActivateIfAllowed: true,
  });

  await engine.pool
    .query(
      `INSERT INTO sadi_ops.coordinator_runs
         (run_type, status, trigger_source, engine_used, summary, findings, actions_taken, llm_calls_used)
       VALUES ('script_optimize', $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
      [
        created.ok ? "ok" : "warning",
        triggerSource,
        engineUsed,
        created.ok
          ? `Propuesta ${scope} v${created.version?.version_number} ${created.activated ? "activada automáticamente" : "creada como borrador (modo supervisado)"}.`
          : `Propuesta ${scope} rechazada por guardrails: ${created.error}`,
        JSON.stringify(evalSummary.slice(0, 5)),
        JSON.stringify(created.ok ? [{ action: created.activated ? "prompt_activated" : "prompt_draft_created", versionId: created.version?.id }] : []),
        gem.ok ? 1 : 0,
      ],
    )
    .catch(() => null);

  return { ...created, engineUsed };
}

// ==============================================================================
// 4. VIGÍA DE LOGS E INFRAESTRUCTURA + AUTO-REMEDIACIONES SEGURAS PRE-APROBADAS
// ==============================================================================
function canRunRemediationWithCooldown(key: string, cooldownMin: number): boolean {
  const last = remediationCooldownMap.get(key) || 0;
  return Date.now() - last >= cooldownMin * 60_000;
}

function markRemediationExecuted(key: string): void {
  remediationCooldownMap.set(key, Date.now());
}

async function openOrDedupeIncident(
  engine: PgEngine,
  params: { title: string; component: string; severity: "P1" | "P2" | "P3" | "P4"; description: string },
): Promise<{ created: boolean; code: string }> {
  const { rows: existing } = await engine.pool.query(
    `SELECT code FROM sadi_ops.incidents
     WHERE component = $1 AND status IN ('open', 'investigating') AND title = $2
     LIMIT 1`,
    [params.component, params.title],
  );
  if (existing[0]?.code) {
    return { created: false, code: String(existing[0].code) };
  }
  const code = generateIncidentCode();
  await engine.pool.query(
    `INSERT INTO sadi_ops.incidents
       (code, title, component, severity, status, description, created_by, created_by_name)
     VALUES ($1, $2, $3, $4, 'open', $5, NULL, 'Agente IA Coordinador')`,
    [code, params.title.slice(0, 180), params.component, params.severity, params.description.slice(0, 3000)],
  );
  return { created: true, code };
}

export async function runInfraWatchdogSweep(
  engine: PgEngine,
  triggerSource = "scheduler",
): Promise<{
  ok: boolean;
  overallStatus: string;
  findings: Array<Record<string, unknown>>;
  actionsTaken: Array<Record<string, unknown>>;
  summary: string;
  durationMs: number;
}> {
  const started = Date.now();
  const cfg = await getCoordinatorConfig(engine);
  const findings: Array<Record<string, unknown>> = [];
  const actionsTaken: Array<Record<string, unknown>> = [];

  const [diag, services, vpsAst] = await Promise.all([
    runFull360Diagnostics(engine),
    getManagedServicesStatus(),
    getVpsAsteriskSnapshot(),
  ]);

  // 1. Revisar servicios gestionados y aplicar auto-remediaciones SEGURAS pre-aprobadas
  const safeRestartableMap: Record<string, { action: string; requireZeroCalls?: boolean }> = {
    "sadi-openvox-bridge": { action: "restart_sadi_openvox_bridge" },
    coturn: { action: "restart_coturn" },
    asterisk: { action: "restart_asterisk_if_down", requireZeroCalls: true },
  };

  for (const svc of services) {
    if (!svc.healthy) {
      findings.push({
        source: svc.name,
        severity: svc.critical ? "critical" : "high",
        message: `Servicio ${svc.label} en estado "${svc.activeState}/${svc.subState}".`,
      });

      const rule = safeRestartableMap[svc.name];
      if (cfg.allow_safe_auto_remediation && rule && canRunRemediationWithCooldown(`svc:${svc.name}`, cfg.remediation_cooldown_minutes)) {
        const hasLiveCalls = rule.requireZeroCalls && vpsAst.activeChannels.length > 0;
        if (!hasLiveCalls) {
          const r = await execFileSafe("systemctl", ["restart", svc.name], { timeoutMs: 12000 });
          markRemediationExecuted(`svc:${svc.name}`);
          actionsTaken.push({
            action: rule.action,
            target: svc.name,
            ok: r.ok,
            detail: r.ok ? `Servicio ${svc.name} reiniciado automáticamente.` : r.stderr.trim().slice(0, 200),
          });
          await engine.pool
            .query(
              `INSERT INTO sadi_ops.audit_logs (operator_id, operator_username, action, target, severity, status, details, ip_address)
               VALUES (NULL, 'ai.coordinator', $1, $2, 'warning', $3, $4::jsonb, '127.0.0.1')`,
              [
                `coordinator.${rule.action}`,
                svc.name,
                r.ok ? "ok" : "error",
                JSON.stringify({ triggerSource, ok: r.ok }),
              ],
            )
            .catch(() => null);
        }
      } else {
        const inc = await openOrDedupeIncident(engine, {
          title: `Servicio degradado: ${svc.name}`,
          component: svc.name,
          severity: svc.critical ? "P1" : "P2",
          description: `El Agente IA Coordinador detectó ${svc.label} en estado ${svc.activeState}/${svc.subState}.`,
        });
        actionsTaken.push({ action: "incident_opened", code: inc.code, created: inc.created, target: svc.name });
      }
    }
  }

  // 2. Revisar candados atascados en manual_caller_ports (> 20 min con 0 canales activos)
  try {
    const { rows: stalePorts } = await engine.pool.query(
      `SELECT port_number, active_doctor_name, updated_at
       FROM public.manual_caller_ports
       WHERE busy = true AND updated_at < now() - interval '20 minutes'`,
    );
    if (stalePorts.length > 0) {
      findings.push({
        source: "manual_caller_ports",
        severity: "medium",
        message: `${stalePorts.length} puerto(s) SIM Softphone con bloqueo > 20 min (${stalePorts.map((p) => p.port_number).join(", ")}).`,
      });
      if (
        cfg.allow_safe_auto_remediation &&
        vpsAst.activeChannels.length === 0 &&
        canRunRemediationWithCooldown("stale_sim_locks", cfg.remediation_cooldown_minutes)
      ) {
        const portNums = stalePorts.map((p) => Number(p.port_number));
        await engine.pool.query(
          `UPDATE public.manual_caller_ports
           SET busy = false, active_call_id = NULL, active_doctor_id = NULL,
               active_doctor_name = NULL, active_patient_name = NULL, updated_at = now()
           WHERE port_number = ANY($1::int[])`,
          [portNums],
        );
        markRemediationExecuted("stale_sim_locks");
        actionsTaken.push({
          action: "release_stale_sim_locks",
          target: `ports:${portNums.join(",")}`,
          ok: true,
          detail: `Liberados candados huérfanos en puertos ${portNums.join(", ")} (0 canales activos en Asterisk).`,
        });
      }
    }
  } catch { /* tabla opcional */ }

  // 3. Revisar checks 360° (Issabel gsm-gw UNREACHABLE, OpenVox offline, SMTP, TLS)
  for (const chk of diag.checks) {
    if (chk.status === "down" || chk.status === "degraded") {
      findings.push({
        source: chk.id,
        severity: chk.status === "down" ? "critical" : "high",
        message: `${chk.name}: ${chk.summary}`,
      });

      // Auto-remediación segura para Issabel gsm-gw UNREACHABLE (solo refrescar qualify sin cortar llamadas)
      if (
        chk.id === "issabel_pbx" &&
        /UNREACHABLE|Lagged/i.test(String(chk.summary || "")) &&
        cfg.allow_safe_auto_remediation &&
        canRunRemediationWithCooldown("issabel_gsm_qualify", cfg.remediation_cooldown_minutes)
      ) {
        const qRes = await runIssabelSsh('asterisk -rx "sip qualify peer gsm-gw"', 8000);
        markRemediationExecuted("issabel_gsm_qualify");
        actionsTaken.push({
          action: "issabel_sip_qualify_refresh",
          target: "gsm-gw",
          ok: qRes.ok,
          detail: qRes.ok ? "Refresco de keepalive SIP hacia OpenVox enviado desde Issabel." : qRes.stderr.slice(0, 160),
        });
      }

      if (chk.status === "down") {
        const inc = await openOrDedupeIncident(engine, {
          title: `Componente caído: ${chk.name}`,
          component: chk.id,
          severity: "P1",
          description: `Detectado por Vigía IA Coordinador: ${chk.summary}`,
        });
        actionsTaken.push({ action: "incident_opened", code: inc.code, created: inc.created, target: chk.id });
      }
    }
  }

  // 4. Muestrear errores recientes en logs clave (sin interferir en vivo)
  const logSourcesToCheck = LOG_SOURCES.filter((s) =>
    ["sadi-core-api", "sadi-openvox-bridge", "asterisk-vps", "coturn", "nginx-error"].includes(s.id),
  );
  const logStats = await Promise.all(
    logSourcesToCheck.map(async (src) => {
      const r = await readServiceLogs(src.id, { lines: 80, level: "error" });
      return { id: src.id, label: src.label, errorCount: r.errorCount, sample: r.lines.slice(-3) };
    }),
  );

  for (const ls of logStats) {
    if (ls.errorCount >= 12) {
      findings.push({
        source: ls.id,
        severity: ls.errorCount >= 35 ? "high" : "medium",
        message: `${ls.label}: ${ls.errorCount} líneas de error en las últimas 80 entradas.`,
        sample: ls.sample,
      });
    }
  }

  // Auto-remediación segura: si hay ≥ 3 SMS fallidos/atascados en última hora en OpenVox, limpiar cola SMS del puerto afectado
  try {
    const { rows: stuckSms } = await engine.pool.query(
      `SELECT port_number, count(*)::int AS cnt
       FROM public.openvox_sms_dispatches
       WHERE created_at >= now() - interval '60 minutes'
         AND status IN ('failed', 'timeout', 'stuck')
         AND port_number IS NOT NULL
       GROUP BY port_number
       HAVING count(*) >= 3
       LIMIT 2`,
    );
    for (const row of stuckSms) {
      const pNum = Number(row.port_number);
      if (
        pNum >= 1 &&
        pNum <= 32 &&
        cfg.allow_safe_auto_remediation &&
        canRunRemediationWithCooldown(`sms_clean:${pNum}`, cfg.remediation_cooldown_minutes)
      ) {
        const cleanRes = await runOpenVoxSsh(`asterisk -rx "gsm clean sms ${pNum}"`, 8000);
        markRemediationExecuted(`sms_clean:${pNum}`);
        actionsTaken.push({
          action: "clean_openvox_sms_queue",
          target: `openvox_port_${pNum}`,
          ok: cleanRes.ok,
          detail: cleanRes.ok
            ? `Cola SMS limpiada en Puerto ${pNum} tras ${row.cnt} fallos en la última hora.`
            : cleanRes.stderr.slice(0, 160),
        });
      }
    }
  } catch { /* best-effort */ }

  const summary =
    findings.length === 0
      ? `Barrido 360° limpio (${diag.checks.length} nodos verificados, 0 anomalías críticas).`
      : `Detectadas ${findings.length} anomalía(s) en infraestructura/logs; ${actionsTaken.length} acción(es) registrada(s).`;

  const durationMs = Date.now() - started;
  const runStatus = findings.some((f) => f.severity === "critical")
    ? "error"
    : findings.length > 0
      ? "warning"
      : "ok";

  await engine.pool
    .query(
      `INSERT INTO sadi_ops.coordinator_runs
         (run_type, status, trigger_source, engine_used, summary, findings, actions_taken, duration_ms)
       VALUES ($1, $2, $3, 'deterministic', $4, $5::jsonb, $6::jsonb, $7)`,
      [
        actionsTaken.some((a) => String(a.action).startsWith("restart_") || String(a.action).startsWith("clean_") || String(a.action).startsWith("release_"))
          ? "auto_remediation"
          : "infra_watch",
        runStatus,
        triggerSource,
        summary,
        JSON.stringify(findings),
        JSON.stringify(actionsTaken),
        durationMs,
      ],
    )
    .catch(() => null);

  return { ok: true, overallStatus: diag.overallStatus, findings, actionsTaken, summary, durationMs };
}

// ==============================================================================
// 5. PROCESADOR DE COLA POST-EVENTO (qa_jobs) + BACKFILL
// ==============================================================================
async function processSingleJob(engine: PgEngine, job: any): Promise<void> {
  const cfg = await getCoordinatorConfig(engine);
  if (!cfg.enabled) return;

  const payload = (job.payload && typeof job.payload === "object" ? job.payload : {}) as Record<string, any>;

  if (job.job_type === "call_qa") {
    const callId = String(payload.vapiCallId || payload.callId || "").trim();
    if (!callId) return;

    const { rows } = await engine.pool.query(
      `SELECT vapi_call_id, hospital_id, patient_id, motivo_llamada, estado_llamada,
              duracion_segundos, motivo_corte, transcripcion_completa, contexto_inyectado
       FROM public.vapi_agent_sessions
       WHERE vapi_call_id = $1
       LIMIT 1`,
      [callId],
    );
    const sess = rows[0];
    const transcript = String(payload.transcript || sess?.transcripcion_completa || "");
    const durationSec = Number(payload.durationSeconds ?? sess?.duracion_segundos ?? 0);
    const estado = String(payload.estado || sess?.estado_llamada || "completada");
    const motivoCorte = String(payload.endedReason || sess?.motivo_corte || "");
    const motivoLlamada = String(payload.motivoLlamada || sess?.motivo_llamada || "");
    const ctx = (sess?.contexto_inyectado && typeof sess.contexto_inyectado === "object" ? sess.contexto_inyectado : {}) as Record<string, any>;
    const isCampaign = Boolean(ctx.campaignId || /^campa[nñ]a/i.test(motivoLlamada));
    const scope: PromptScope = isCampaign ? "voice_campaign" : "voice_res3280";

    const activePrompt = await getActivePromptVersion(scope, engine);
    const promptVersionId = String(ctx.promptVersionId || activePrompt?.id || "") || null;

    const baseline = runDeterministicCallAnalysis({
      transcript,
      durationSec,
      estado,
      motivoCorte,
      isCampaign,
      cfg,
    });
    const finalEval = await evaluateCallWithGemini(engine, cfg, {
      transcript,
      durationSec,
      estado,
      motivoCorte,
      isCampaign,
      baseline,
    });

    await engine.pool.query(
      `INSERT INTO sadi_ops.qa_evaluations (
         channel, scope, source_ref_id, hospital_id, patient_id, prompt_version_id,
         quality_score, brevity_score, duration_seconds, estimated_saveable_seconds,
         exceeded_hard_limit, outcome_success, failure_domain, severity,
         engine_used, summary, defects, suggested_fixes, raw_excerpt, metrics
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19,$20::jsonb)
       ON CONFLICT (channel, source_ref_id) DO UPDATE SET
         quality_score = EXCLUDED.quality_score,
         brevity_score = EXCLUDED.brevity_score,
         duration_seconds = EXCLUDED.duration_seconds,
         estimated_saveable_seconds = EXCLUDED.estimated_saveable_seconds,
         exceeded_hard_limit = EXCLUDED.exceeded_hard_limit,
         outcome_success = EXCLUDED.outcome_success,
         failure_domain = EXCLUDED.failure_domain,
         severity = EXCLUDED.severity,
         engine_used = EXCLUDED.engine_used,
         summary = EXCLUDED.summary,
         defects = EXCLUDED.defects,
         suggested_fixes = EXCLUDED.suggested_fixes,
         metrics = EXCLUDED.metrics`,
      [
        "call_ia",
        scope,
        callId,
        sess?.hospital_id || payload.hospitalId || null,
        sess?.patient_id || payload.patientId || null,
        promptVersionId,
        finalEval.qualityScore,
        finalEval.brevityScore,
        finalEval.durationSeconds,
        finalEval.estimatedSaveableSeconds,
        finalEval.exceededHardLimit,
        finalEval.outcomeSuccess,
        finalEval.failureDomain,
        finalEval.severity,
        finalEval.engineUsed,
        finalEval.summary,
        JSON.stringify(finalEval.defects),
        JSON.stringify(finalEval.suggestedFixes),
        transcript.slice(0, 1200) || null,
        JSON.stringify(finalEval.metrics),
      ],
    );

    if (promptVersionId) {
      await refreshPromptMetricsAndCheckRollback(engine, promptVersionId);
    }

    // Disparar propuesta de mejora si hubo defecto crítico de guión o se cumplió cada N muestras
    const hasCriticalScriptDefect =
      finalEval.failureDomain === "script" &&
      (finalEval.severity === "critical" || finalEval.exceededHardLimit);

    if (finalEval.failureDomain === "script" && cfg.mode_voice !== "observador") {
      const { rows: cntRows } = await engine.pool.query(
        `SELECT count(*)::int AS c FROM sadi_ops.qa_evaluations WHERE scope = $1 AND failure_domain <> 'infrastructure'`,
        [scope],
      );
      const totalScopeEvals = Number(cntRows[0]?.c || 0);
      const { rows: pendingDrafts } = await engine.pool.query(
        `SELECT count(*)::int AS d FROM sadi_ops.prompt_versions WHERE scope = $1 AND status = 'draft'`,
        [scope],
      );
      const hasOpenDraft = Number(pendingDrafts[0]?.d || 0) > 0;

      if (!hasOpenDraft && (hasCriticalScriptDefect || (totalScopeEvals > 0 && totalScopeEvals % cfg.optimize_every_n_samples === 0))) {
        await generateOptimizedScriptProposal(engine, scope, hasCriticalScriptDefect ? "critical_defect_trigger" : "periodic_sample_trigger");
      }
    }
    return;
  }

  if (job.job_type === "sms_qa") {
    const refId = String(payload.refId || `sms-${Date.now()}`);
    const scope: PromptScope = payload.isFallback ? "sms_res3280_fallback" : "sms_campaign_default";
    const activePrompt = await getActivePromptVersion(scope, engine);
    const ev = evaluateSmsBatch({
      messageText: String(payload.messageText || ""),
      sent: Number(payload.sent || 0),
      failed: Number(payload.failed || 0),
      cfg,
    });
    await engine.pool.query(
      `INSERT INTO sadi_ops.qa_evaluations (
         channel, scope, source_ref_id, hospital_id, prompt_version_id,
         quality_score, brevity_score, duration_seconds, estimated_saveable_seconds,
         exceeded_hard_limit, outcome_success, failure_domain, severity,
         engine_used, summary, defects, suggested_fixes, raw_excerpt, metrics
       )
       VALUES ('sms',$1,$2,$3,$4,$5,$6,0,0,false,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15::jsonb)
       ON CONFLICT (channel, source_ref_id) DO NOTHING`,
      [
        scope,
        refId,
        payload.hospitalId || null,
        activePrompt?.id || null,
        ev.qualityScore,
        ev.brevityScore,
        ev.outcomeSuccess,
        ev.failureDomain,
        ev.severity,
        ev.engineUsed,
        ev.summary,
        JSON.stringify(ev.defects),
        JSON.stringify(ev.suggestedFixes),
        String(payload.messageText || "").slice(0, 500) || null,
        JSON.stringify(ev.metrics),
      ],
    );
    if (activePrompt?.id) {
      await refreshPromptMetricsAndCheckRollback(engine, activePrompt.id);
    }
    return;
  }

  if (job.job_type === "email_qa") {
    const refId = String(payload.refId || `email-${Date.now()}`);
    const scope: PromptScope = "email_campaign_default";
    const activePrompt = await getActivePromptVersion(scope, engine);
    const ev = evaluateEmailBatch({
      subject: String(payload.subject || ""),
      bodyText: String(payload.bodyText || ""),
      sent: Number(payload.sent || 0),
      failed: Number(payload.failed || 0),
      missingConfig: Boolean(payload.missingConfig),
    });
    await engine.pool.query(
      `INSERT INTO sadi_ops.qa_evaluations (
         channel, scope, source_ref_id, hospital_id, prompt_version_id,
         quality_score, brevity_score, duration_seconds, estimated_saveable_seconds,
         exceeded_hard_limit, outcome_success, failure_domain, severity,
         engine_used, summary, defects, suggested_fixes, raw_excerpt, metrics
       )
       VALUES ('email',$1,$2,$3,$4,$5,$6,0,0,false,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15::jsonb)
       ON CONFLICT (channel, source_ref_id) DO NOTHING`,
      [
        scope,
        refId,
        payload.hospitalId || null,
        activePrompt?.id || null,
        ev.qualityScore,
        ev.brevityScore,
        ev.outcomeSuccess,
        ev.failureDomain,
        ev.severity,
        ev.engineUsed,
        ev.summary,
        JSON.stringify(ev.defects),
        JSON.stringify(ev.suggestedFixes),
        `Asunto: ${String(payload.subject || "")}\n${String(payload.bodyText || "")}`.slice(0, 600),
        JSON.stringify(ev.metrics),
      ],
    );
    if (activePrompt?.id) {
      await refreshPromptMetricsAndCheckRollback(engine, activePrompt.id);
    }
    return;
  }

  if (job.job_type === "infra_watch") {
    await runInfraWatchdogSweep(engine, String(payload.triggerSource || "queued_job"));
    return;
  }

  if (job.job_type === "script_optimize" && payload.scope) {
    await generateOptimizedScriptProposal(engine, payload.scope as PromptScope, String(payload.triggerSource || "queued_job"));
  }
}

export async function processNextPendingQaJobs(engine: PgEngine, maxBatch = 3): Promise<number> {
  if (processingLock) return 0;
  processingLock = true;
  let processed = 0;

  try {
    const cfg = await getCoordinatorConfig(engine);
    if (!cfg.enabled) return 0;

    for (let i = 0; i < maxBatch; i++) {
      const client = await engine.pool.connect();
      let claimed: any = null;
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `SELECT * FROM sadi_ops.qa_jobs
           WHERE status = 'queued' AND scheduled_at <= now()
           ORDER BY priority ASC, created_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
        );
        if (rows[0]) {
          claimed = rows[0];
          await client.query(
            `UPDATE sadi_ops.qa_jobs
             SET status = 'processing', attempts = attempts + 1, started_at = now()
             WHERE id = $1::uuid`,
            [claimed.id],
          );
        }
        await client.query("COMMIT");
      } catch {
        await client.query("ROLLBACK").catch(() => null);
      } finally {
        client.release();
      }

      if (!claimed) break;

      try {
        await processSingleJob(engine, claimed);
        await engine.pool.query(
          `UPDATE sadi_ops.qa_jobs SET status = 'done', completed_at = now(), last_error = NULL WHERE id = $1::uuid`,
          [claimed.id],
        );
        processed++;
      } catch (err: any) {
        const nextStatus = Number(claimed.attempts || 0) + 1 >= Number(claimed.max_attempts || 3) ? "failed" : "queued";
        await engine.pool
          .query(
            `UPDATE sadi_ops.qa_jobs
             SET status = $1,
                 last_error = $2,
                 scheduled_at = CASE WHEN $1 = 'queued' THEN now() + interval '2 minutes' ELSE scheduled_at END
             WHERE id = $3::uuid`,
            [nextStatus, String(err?.message || "Job error").slice(0, 500), claimed.id],
          )
          .catch(() => null);
      }
    }
  } finally {
    processingLock = false;
  }
  return processed;
}

/**
 * Audita retrospectivamente llamadas finalizadas recientes que aún no tengan evaluación QA.
 */
export async function backfillRecentEvaluations(engine: PgEngine, limit = 15): Promise<{ queuedCalls: number; processedNow: number }> {
  const safeLimit = Math.max(1, Math.min(40, limit));
  const { rows: calls } = await engine.pool.query(
    `SELECT s.vapi_call_id, s.hospital_id, s.patient_id, s.motivo_llamada,
            s.estado_llamada, s.duracion_segundos, s.motivo_corte, s.transcripcion_completa
     FROM public.vapi_agent_sessions s
     LEFT JOIN sadi_ops.qa_evaluations e
       ON e.channel = 'call_ia' AND e.source_ref_id = s.vapi_call_id
     WHERE s.vapi_call_id IS NOT NULL
       AND s.estado_llamada <> 'en_curso'
       AND e.id IS NULL
     ORDER BY s.created_at DESC
     LIMIT $1`,
    [safeLimit],
  );

  let queuedCalls = 0;
  for (const c of calls) {
    const res = await engine.pool.query(
      `INSERT INTO sadi_ops.qa_jobs (job_type, channel, dedupe_key, payload, priority)
       VALUES ('call_qa', 'call_ia', $1, $2::jsonb, 40)
       ON CONFLICT DO NOTHING`,
      [
        `call_qa:${c.vapi_call_id}`,
        JSON.stringify({
          vapiCallId: c.vapi_call_id,
          hospitalId: c.hospital_id,
          patientId: c.patient_id,
          motivoLlamada: c.motivo_llamada,
          estado: c.estado_llamada,
          durationSeconds: c.duracion_segundos,
          endedReason: c.motivo_corte,
          transcript: c.transcripcion_completa,
        }),
      ],
    );
    if ((res.rowCount || 0) > 0) queuedCalls++;
  }

  const processedNow = await processNextPendingQaJobs(engine, Math.min(6, queuedCalls || 3));
  return { queuedCalls, processedNow };
}

export function startCoordinatorWorker(engine: PgEngine): void {
  if (workerTimer) return;

  // Poll de cola post-evento cada 10s (concurrencia = 1, 0 impacto en vivo)
  workerTimer = setInterval(() => {
    void processNextPendingQaJobs(engine, 2).catch(() => null);
  }, 10_000);

  // Barrido periódico del Vigía de Infraestructura y Logs
  watchdogTimer = setInterval(async () => {
    try {
      const cfg = await getCoordinatorConfig(engine);
      if (!cfg.enabled) return;
      const intervalMs = Math.max(5, cfg.log_watch_interval_minutes) * 60_000;
      if (Date.now() - lastWatchdogRunAt >= intervalMs) {
        lastWatchdogRunAt = Date.now();
        await runInfraWatchdogSweep(engine, "scheduler");
      }
    } catch { /* ignore transient errors */ }
  }, 60_000);

  // Primer barrido suave 30s después de arrancar el servidor
  setTimeout(() => {
    void (async () => {
      try {
        const cfg = await getCoordinatorConfig(engine);
        if (cfg.enabled) {
          lastWatchdogRunAt = Date.now();
          await runInfraWatchdogSweep(engine, "startup");
        }
      } catch { /* ignore */ }
    })();
  }, 30_000);
}

export function getHardMaxCallDurationLimit(): number {
  return HARD_CALL_DURATION_CEILING_SEC;
}
