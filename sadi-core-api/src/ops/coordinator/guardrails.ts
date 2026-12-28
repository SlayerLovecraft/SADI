import type { GuardrailResult, PromptScope, PromptVersionRow } from "./types.ts";
import { HARD_CALL_DURATION_CEILING_SEC } from "./types.ts";

export const DEFAULT_FORBIDDEN_PHRASES = [
  "Resolución 3280",
  "Resolucion 3280",
  "resolución",
  "normativa",
  "demanda inducida",
  "curso de vida",
  "Hold on",
  "Just a sec",
  "Goodbye",
  "Wait a second",
  "trois",
  "quatre",
  "Sadí",
  "Dr.",
  "Dra.",
];

// Patrones de contenido clínico peligroso (diagnóstico o prescripción)
const UNSAFE_CLINICAL_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(tome|tómese|formulo|prescribo|receto|dosis de \d+\s?mg)\b/i, reason: "Contiene indicación de formulación o dosificación de medicamentos (prohibido)." },
  { re: /\b(usted tiene|su diagnóstico es|padece de cáncer|padece de diabetes)\b/i, reason: "Emite diagnóstico médico directo (prohibido para asistente administrativo)." },
  { re: /\b(ingrese su clave|número de tarjeta|contraseña bancaria)\b/i, reason: "Solicita credenciales o datos financieros sensibles." },
];

// Placeholders obligatorios por ámbito de plantilla
const REQUIRED_PLACEHOLDERS: Partial<Record<PromptScope, string[]>> = {
  sms_res3280_fallback: ["{nombre}"],
  sms_campaign_default: ["{nombre}", "{campana}"],
  email_campaign_default: ["{campana}"],
  whatsapp_default: ["{nombre}"],
};

// Conjunto GSM-7 estándar básico para estimar segmentos SMS
const GSM7_REGEX = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà]*$/;

export function estimateSmsSegments(text: string): { segments: number; encoding: "GSM-7" | "UCS-2"; chars: number } {
  const clean = String(text || "");
  const chars = clean.length;
  const isGsm7 = GSM7_REGEX.test(clean);
  if (isGsm7) {
    const segments = chars <= 160 ? 1 : Math.ceil(chars / 153);
    return { segments, encoding: "GSM-7", chars };
  }
  const segments = chars <= 70 ? 1 : Math.ceil(chars / 67);
  return { segments, encoding: "UCS-2", chars };
}

/**
 * Aplica siempre el tope duro absoluto de 240 segundos para cualquier llamada IA.
 */
export function clampHardMaxCallDuration(requestedSec?: number | null): number {
  const num = Number(requestedSec);
  if (!Number.isFinite(num) || num <= 0) return HARD_CALL_DURATION_CEILING_SEC;
  return Math.max(60, Math.min(HARD_CALL_DURATION_CEILING_SEC, Math.round(num)));
}

/**
 * Validador determinístico de guardrails inviolables.
 * NINGUNA propuesta de guión (manual o generada por Gemini) puede activarse si falla aquí.
 */
export function validateScriptGuardrails(params: {
  scope: PromptScope;
  content: string;
  previousContent?: string | null;
  forbiddenPhrases?: string[];
}): GuardrailResult {
  const content = String(params.content || "").trim();
  const prev = String(params.previousContent || "").trim();
  const errors: string[] = [];
  const warnings: string[] = [];
  let checksRun = 0;

  // 1. No vacío y longitud razonable
  checksRun++;
  if (content.length < 25) {
    errors.push("El guión es demasiado corto (< 25 caracteres) y podría dejar al canal sin instrucciones válidas.");
  }

  // 2. Frases prohibidas (idioma extranjero, términos normativos prohibidos, abreviaturas fonéticas)
  checksRun++;
  const forbidden = Array.isArray(params.forbiddenPhrases) && params.forbiddenPhrases.length > 0
    ? params.forbiddenPhrases
    : DEFAULT_FORBIDDEN_PHRASES;

  for (const phrase of forbidden) {
    const cleanP = String(phrase || "").trim();
    if (!cleanP) continue;
    // Para Dr./Dra. buscamos abreviatura literal; para frases, coincidencia insensible a mayúsculas
    const escaped = cleanP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const boundaryRe = /^[A-Za-zÁÉÍÓÚáéíóúñÑ0-9 ]+$/.test(cleanP)
      ? new RegExp(`(?<![A-Za-zÁÉÍÓÚáéíóúñÑ])${escaped}(?![A-Za-zÁÉÍÓÚáéíóúñÑ])`, "i")
      : new RegExp(escaped, "i");
    // Permitir únicamente si aparece dentro de una prohibición explícita ("PROHIBIDO ... 'Hold on'")
    if (boundaryRe.test(content)) {
      const linesMatching = content.split(/\r?\n/).filter((l) => boundaryRe.test(l));
      const allAreExplicitProhibitions = linesMatching.every((l) =>
        /(prohibid|nunca|jam[aá]s|evita|no digas|no menciones|no uses)/i.test(l),
      );
      if (!allAreExplicitProhibitions) {
        errors.push(`Contiene término prohibido en texto activo: "${cleanP}".`);
      }
    }
  }

  // 3. Reglas de seguridad clínica
  checksRun++;
  for (const rule of UNSAFE_CLINICAL_PATTERNS) {
    if (rule.re.test(content)) {
      errors.push(rule.reason);
    }
  }

  // 4. Reglas específicas por ámbito
  let smsSegments: number | undefined;
  if (params.scope === "voice_res3280" || params.scope === "voice_campaign") {
    checksRun++;
    if (content.length > 2600) {
      errors.push(`Directrices de voz demasiado extensas (${content.length} caracteres; máximo permitido: 2600).`);
    }
    checksRun++;
    if (prev && content.length > Math.max(prev.length * 1.25, prev.length + 220)) {
      errors.push(
        `El borrador alarga el guión de voz (${content.length} vs ${prev.length} chars). El objetivo es acortar llamadas, no extenderlas.`,
      );
    }
    checksRun++;
    if (!/endCall/i.test(content)) {
      errors.push("El guión de voz debe conservar la instrucción explícita de cierre inmediato con `endCall`.");
    }
    checksRun++;
    if (!/(240\s*s|240\s*segundos|180\s*s|180\s*segundos|breve|corto|conciso|directo)/i.test(content)) {
      warnings.push("Conviene reforzar explícitamente la directriz de brevedad y límite máximo de 240 segundos.");
    }
  } else if (params.scope === "sms_res3280_fallback" || params.scope === "sms_campaign_default") {
    checksRun++;
    const segInfo = estimateSmsSegments(content);
    smsSegments = segInfo.segments;
    if (content.length > 160) {
      errors.push(`El SMS excede 160 caracteres (${content.length} chars, ${segInfo.segments} segmentos). Debe caber en 1 solo SMS.`);
    }
    if (segInfo.encoding === "UCS-2" && content.length > 70) {
      warnings.push(
        `El SMS usa caracteres fuera de GSM-7 (UCS-2) con ${content.length} chars (${segInfo.segments} segmentos). Quitar tildes/emojis innecesarios reduce costo a 1 segmento.`,
      );
    }
  } else if (params.scope === "email_campaign_default") {
    checksRun++;
    if (content.length > 3500) {
      errors.push(`El correo supera el límite de concisión (${content.length} caracteres; máx 3500).`);
    }
  } else if (params.scope === "whatsapp_default") {
    checksRun++;
    if (content.length > 1000) {
      errors.push(`La plantilla WhatsApp supera los 1000 caracteres (${content.length}).`);
    }
  }

  // 5. Placeholders obligatorios conservados
  const reqPlaceholders = REQUIRED_PLACEHOLDERS[params.scope] || [];
  if (reqPlaceholders.length > 0) {
    checksRun++;
    for (const ph of reqPlaceholders) {
      if (!content.includes(ph)) {
        errors.push(`Falta el marcador obligatorio ${ph} en la plantilla.`);
      }
    }
  }

  // 6. Llaves desbalanceadas en variables {..}
  checksRun++;
  const openBraces = (content.match(/\{/g) || []).length;
  const closeBraces = (content.match(/\}/g) || []).length;
  if (openBraces !== closeBraces) {
    errors.push("Existen llaves desbalanceadas '{' / '}' que podrían mostrar variables rotas al paciente.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checksRun,
    charLength: content.length,
    ...(smsSegments !== undefined ? { smsSegments } : {}),
  };
}

/**
 * Evaluador determinístico de Auto-Rollback cuando una versión fue promovida autónomamente.
 */
export function evaluateAutoRollbackDecision(params: {
  activeVersion: Pick<PromptVersionRow, "sample_count" | "avg_duration_sec" | "success_rate" | "avg_qa_score">;
  previousVersion: Pick<PromptVersionRow, "sample_count" | "avg_duration_sec" | "success_rate" | "avg_qa_score"> | null;
  maxDurationRegressionPct: number;
  maxSuccessDropPct: number;
  minSamplesForRollback?: number;
}): { shouldRollback: boolean; reason: string | null } {
  const minSamples = params.minSamplesForRollback ?? 5;
  const cur = params.activeVersion;
  const prev = params.previousVersion;

  if (!prev || cur.sample_count < minSamples || prev.sample_count < 3) {
    return { shouldRollback: false, reason: null };
  }

  if (
    cur.avg_duration_sec != null &&
    prev.avg_duration_sec != null &&
    prev.avg_duration_sec > 0
  ) {
    const pctIncrease = ((cur.avg_duration_sec - prev.avg_duration_sec) / prev.avg_duration_sec) * 100;
    if (pctIncrease > params.maxDurationRegressionPct) {
      return {
        shouldRollback: true,
        reason: `Regresión de duración: subió +${pctIncrease.toFixed(1)}% (${prev.avg_duration_sec.toFixed(1)}s → ${cur.avg_duration_sec.toFixed(1)}s), superando umbral de +${params.maxDurationRegressionPct}%.`,
      };
    }
  }

  if (
    cur.success_rate != null &&
    prev.success_rate != null &&
    prev.success_rate > 0
  ) {
    const pctDrop = prev.success_rate - cur.success_rate;
    if (pctDrop > params.maxSuccessDropPct) {
      return {
        shouldRollback: true,
        reason: `Caída de efectividad: bajó -${pctDrop.toFixed(1)} pts (${prev.success_rate.toFixed(1)}% → ${cur.success_rate.toFixed(1)}%), superando umbral de ${params.maxSuccessDropPct} pts.`,
      };
    }
  }

  return { shouldRollback: false, reason: null };
}

/**
 * Genera resumen compacto de cambios línea por línea para mostrar Diff en SADI NOC.
 */
export function buildLineDiffSummary(beforeText: string, afterText: string): {
  summary: string;
  added: string[];
  removed: string[];
} {
  const beforeLines = String(beforeText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const afterLines = String(afterText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const added = afterLines.filter((l) => !beforeSet.has(l));
  const removed = beforeLines.filter((l) => !afterSet.has(l));
  const deltaChars = String(afterText || "").length - String(beforeText || "").length;
  const sign = deltaChars >= 0 ? `+${deltaChars}` : `${deltaChars}`;
  return {
    summary: `${added.length} línea(s) añadida(s), ${removed.length} eliminada(s) (${sign} caracteres)`,
    added,
    removed,
  };
}
