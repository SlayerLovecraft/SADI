import { createClient } from "../lib/runtimeCompat.ts";
import {
  corsHeaders,
  jsonResponse,
  normalizePhoneE164Co,
} from "./_shared/voicemailClassifier.ts";
import { evaluatePatientRes3280Plan } from "./_shared/res3280Catalog.ts";
import {
  loadPatientRes3280Followups,
  loadPatientRes3280Memory,
  resolvePatientAssignedDoctors,
} from "./_shared/res3280Memory.ts";

interface AntiVoicemailOptions {
  antiVoicemail?: boolean;
  earlyMediaPreAnswer?: boolean;
  preAnswerRingTimeoutSec?: number;
  sipCancelOn183Voicemail?: boolean;
  voicemailProvider?: "vapi" | "google" | "openai";
  backoffStartAtSeconds?: number;
  backoffFrequencySeconds?: number;
  backoffMaxRetries?: number;
  beepMaxAwaitSeconds?: number;
  voicemailAction?: "hangup_silent" | "drop_message_last_try";
}

interface CampaignCallContext {
  campaignId?: string | null;
  nombre?: string | null;
  proposito?: string | null;
  sede?: string | null;
  fecha?: string | null;
  paqueteTipo?: string | null;
  smsTexto?: string | null;
  emailAsunto?: string | null;
  emailTexto?: string | null;
  canalesActivos?: string[] | null;
}

interface OutboundCallBody {
  action?: "call" | "status" | "preview_plan" | null;
  callId?: string | null;
  phoneNumber?: string;
  phoneNumberId?: string | null;
  gsmPort?: number | null;
  callerNumber?: string | null;
  routeMode?: "auto" | "vapi_issabel_port13" | "asterisk_preanswer" | null;
  patientId?: string | null;
  hospitalId?: string | null;
  doctorId?: string | null;
  slotTanda?: string | null;
  motivoLlamada?: string | null;
  campaignContext?: CampaignCallContext | null;
  patientData?: Record<string, unknown>;
  assistantOverrides?: Record<string, unknown>;
  antiVoicemailConfig?: AntiVoicemailOptions;
}

const DEFAULT_PORT13_PHONE_NUMBER_ID = "3e836f48-6110-410d-a340-fd625598b324";
const DEFAULT_PORT13_CALLER_NUMBER = "+573106783338";
const SADI_CLOUD_BACKUP_PHONE_NUMBER_ID = "7bd15387-7be7-4960-8a05-74320a43b4c1";
const SADI_CLOUD_BACKUP_CALLER_NUMBER = "+12762765146";
const OPENVOX_TRUNK_CIRCUIT_FILE = "/tmp/sadi_openvox_trunk_circuit.json";

const OPENVOX_BYO_SIP_IDS = new Set([
  "3e836f48-6110-410d-a340-fd625598b324", // Puerto 13
  "cd4813d0-06dd-429a-9fc0-7af9a33c3b20", // Puerto 12
  "f116269a-9e53-4057-a417-936c210c9453", // Puerto 15
  "655c9b0e-0aba-4733-bd67-e115936ec733", // Puerto 11
  "c5ffa9f2-e308-486d-8b5d-d169783e1928", // Puerto 16
  "11b4ad2c-5d3c-4728-83df-bca7fd9662b4", // Puerto 1
  "9884a843-6c6b-4d47-8d70-914e19b1814f", // Puerto 2
]);

async function isOpenVoxTrunkCircuitOpen(): Promise<{ open: boolean; reason?: string; untilIso?: string }> {
  try {
    const fs = await import("node:fs");
    if (!fs.existsSync(OPENVOX_TRUNK_CIRCUIT_FILE)) return { open: false };
    const parsed = JSON.parse(fs.readFileSync(OPENVOX_TRUNK_CIRCUIT_FILE, "utf8"));
    const untilMs = Number(parsed?.downUntilMs || 0);
    if (Number.isFinite(untilMs) && untilMs > Date.now()) {
      return { open: true, reason: String(parsed?.reason || "sip-trunk-down"), untilIso: new Date(untilMs).toISOString() };
    }
  } catch {
    // ignore
  }
  return { open: false };
}

async function tripOpenVoxTrunkCircuit(reason: string, ttlMs = 10 * 60 * 1000) {
  try {
    const fs = await import("node:fs");
    fs.writeFileSync(
      OPENVOX_TRUNK_CIRCUIT_FILE,
      JSON.stringify({
        downUntilMs: Date.now() + ttlMs,
        reason,
        trippedAt: new Date().toISOString(),
      }),
      "utf8",
    );
  } catch {
    // ignore
  }
}

const UNANSWERED_OR_FAILED_REASONS = new Set([
  "customer-did-not-answer",
  "customer-busy",
  "voicemail",
  "voicemail-reached",
  "machine_start",
  "machine_end_beep",
  "machine_end_silence",
  "twilio-failed-to-connect-call",
  "vonage-rejected",
  "assistant-error",
  "phone-call-provider-closed-websocket",
  "sip-183-voicemail-cancel",
  "ring-timeout-before-200ok",
  "early-media-voicemail-cutoff",
  "pipeline-error-openai-llm-failed",
  "pipeline-error-eleven-labs-voice-failed",
  "call.start.error-get-transport",
  "call.start.error-sip-register",
]);

function classifyVapiLiveCall(vapiCall: Record<string, unknown>) {
  const rawStatus = String(vapiCall?.status || "queued").toLowerCase();
  const endedReason = String(vapiCall?.endedReason || "").toLowerCase();
  const endedMessage = String(vapiCall?.endedMessage || vapiCall?.error || "").trim();
  const createdAt = vapiCall?.createdAt ? String(vapiCall.createdAt) : null;
  const updatedAt = vapiCall?.updatedAt ? String(vapiCall.updatedAt) : null;
  const startedAtIso = vapiCall?.startedAt ? String(vapiCall.startedAt) : null;
  const endedAtIso = vapiCall?.endedAt ? String(vapiCall.endedAt) : null;
  const startedAt = startedAtIso ? Date.parse(startedAtIso) : NaN;
  const endedAt = endedAtIso ? Date.parse(endedAtIso) : NaN;
  let durationSeconds = Number(vapiCall?.durationSeconds ?? 0);
  if ((!Number.isFinite(durationSeconds) || durationSeconds <= 0) && Number.isFinite(startedAt) && Number.isFinite(endedAt) && endedAt > startedAt) {
    durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  }
  const artifact = (vapiCall?.artifact || {}) as Record<string, unknown>;
  const analysis = (vapiCall?.analysis || {}) as Record<string, unknown>;
  const transport = (vapiCall?.transport || {}) as Record<string, unknown>;
  const transcript = String(vapiCall?.transcript || artifact?.transcript || "");
  const summary = String(vapiCall?.summary || analysis?.summary || "");

  const diagnostics = {
    createdAt,
    updatedAt,
    startedAt: startedAtIso,
    endedAt: endedAtIso,
    endedReasonRaw: vapiCall?.endedReason || null,
    endedMessage: endedMessage || null,
    phoneCallProvider: vapiCall?.phoneCallProvider || null,
    phoneCallProviderId: vapiCall?.phoneCallProviderId || null,
    phoneCallTransport: vapiCall?.phoneCallTransport || null,
    sipCallId: transport?.sipCallId || transport?.callSid || vapiCall?.phoneCallProviderId || null,
    phoneNumberId: vapiCall?.phoneNumberId || null,
    assistantId: vapiCall?.assistantId || null,
    customerNumber: (vapiCall?.customer as Record<string, unknown> | undefined)?.number || null,
    cost: typeof vapiCall?.cost === "number" ? vapiCall.cost : null,
    costBreakdown: vapiCall?.costBreakdown || null,
    messagesCount: Array.isArray(vapiCall?.messages)
      ? vapiCall.messages.length
      : Array.isArray(artifact?.messages)
        ? artifact.messages.length
        : null,
  };

  if (rawStatus === "queued" || rawStatus === "ringing") {
    return {
      phase: "calling" as const,
      vapiStatus: rawStatus,
      answered: false,
      isSuccess: false,
      endedReason,
      endedMessage,
      durationSeconds: 0,
      transcript,
      summary,
      diagnostics,
    };
  }

  if (rawStatus === "in-progress" || rawStatus === "forwarding") {
    return {
      phase: "in_call" as const,
      vapiStatus: rawStatus,
      answered: true,
      isSuccess: false,
      endedReason,
      endedMessage,
      durationSeconds,
      transcript,
      summary,
      diagnostics,
    };
  }

  // rawStatus === 'ended'
  const hasUserTurn = /\buser\s*:/i.test(transcript);
  const isSilentNoResponse = endedReason.includes("silence-timed-out") && !hasUserTurn;
  const failedByReason =
    isSilentNoResponse ||
    UNANSWERED_OR_FAILED_REASONS.has(endedReason) ||
    endedReason.includes("error") ||
    endedReason.includes("failed") ||
    endedReason.includes("voicemail") ||
    endedReason.includes("did-not-answer") ||
    endedReason.includes("busy") ||
    endedReason.includes("rejected");

  const wasAnswered = (Number.isFinite(startedAt) || durationSeconds > 0) && !failedByReason;

  return {
    phase: "ended" as const,
    vapiStatus: rawStatus,
    answered: wasAnswered,
    isSuccess: wasAnswered && !failedByReason,
    endedReason: isSilentNoResponse ? "silence-timed-out-no-response" : endedReason,
    endedMessage,
    durationSeconds: wasAnswered ? Math.max(1, durationSeconds) : 0,
    transcript,
    summary,
    diagnostics,
  };
}

const requireEnv = (key: string) => {
  const v = Deno.env.get(key);
  if (!v) throw new Error(`Missing env: ${key}`);
  return v;
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeEs(val: unknown): string {
  return String(val ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function getColombiaTimeOfDayGreeting(nowDate = new Date()): string {
  let hour = nowDate.getUTCHours() - 5;
  if (hour < 0) hour += 24;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Bogota",
      hour: "numeric",
      hour12: false,
    }).formatToParts(nowDate);
    const parsed = Number(parts.find((p) => p.type === "hour")?.value);
    if (Number.isFinite(parsed)) {
      hour = parsed === 24 ? 0 : parsed;
    }
  } catch {
    // Fallback a UTC-5 (Colombia)
  }
  if (hour < 12) return "Buenos Días";
  if (hour < 18) return "Buenas Tardes";
  return "Buena Noche";
}

function isMinorCursoABC(patientInfo: Record<string, unknown>): boolean {
  const normCurso = normalizeEs(
    patientInfo.curso_vida_key ||
      patientInfo.cursoVidaId ||
      patientInfo.curso_vida ||
      patientInfo.cursoVida ||
      patientInfo.grupo_vida ||
      "",
  );
  if (
    patientInfo.es_gestante === true ||
    normCurso === "g" ||
    normCurso.includes("materno") ||
    normCurso.includes("preventivo_mujer") ||
    normCurso.includes("preventivo de la mujer") ||
    normCurso.includes("gestan")
  ) {
    return false;
  }
  if (
    normCurso === "a" ||
    normCurso === "b" ||
    normCurso === "c" ||
    normCurso.includes("primera") ||
    normCurso.includes("infancia") ||
    normCurso.includes("adolesc")
  ) {
    return true;
  }
  const birthRaw = patientInfo.birthdate || patientInfo.fecha_nacimiento || patientInfo.birth_date;
  if (birthRaw) {
    const b = new Date(String(birthRaw));
    if (!Number.isNaN(b.getTime())) {
      const now = new Date();
      let age = now.getFullYear() - b.getFullYear();
      const m = now.getMonth() - b.getMonth();
      if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
      if (age >= 0 && age <= 17) return true;
    }
  }
  const numEdad = Number(patientInfo.edad);
  if (patientInfo.edad !== undefined && patientInfo.edad !== null && patientInfo.edad !== "" && Number.isFinite(numEdad)) {
    return numEdad >= 0 && numEdad <= 17;
  }
  return false;
}

function buildMinorAcudienteOpening(nombrePaciente: string, tiempoSaludo: string): string {
  const cleanName = String(nombrePaciente || "el paciente").trim() || "el paciente";
  return `Hola! ${tiempoSaludo}, me comunico con la persona o acudiente responsable de ${cleanName}.`;
}

function buildVoicemailDetectionBlock(cfg: AntiVoicemailOptions) {
  if (cfg.antiVoicemail === false) {
    return { voicemailDetection: { enabled: false }, voicemailMessage: "" };
  }
  const provider = ["vapi", "google", "openai"].includes(String(cfg.voicemailProvider || "vapi"))
    ? (cfg.voicemailProvider as "vapi" | "google" | "openai")
    : "vapi";

  return {
    voicemailDetection: {
      provider,
      backoffPlan: {
        startAtSeconds: Math.max(0.5, Number(cfg.backoffStartAtSeconds) || 1.5),
        frequencySeconds: Math.max(2.5, Number(cfg.backoffFrequencySeconds) || 2.5),
        maxRetries: Math.max(1, Math.min(6, Math.round(Number(cfg.backoffMaxRetries) || 3))),
      },
      beepMaxAwaitSeconds: cfg.voicemailAction === "drop_message_last_try" ? Math.max(0, Number(cfg.beepMaxAwaitSeconds) || 5) : 0,
    },
    voicemailMessage: "",
  };
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders(req) });
  if (req.method !== "POST") return jsonResponse(req, 405, { error: "Method not allowed" });

  try {
    const supabaseAdmin = createClient();

    const body = (await req.json().catch(() => null)) as OutboundCallBody | null;

    // -------------------------------------------------------------------------
    // ACCIÓN 'status': Polling en tiempo real del ciclo de vida de la llamada Vapi
    // (queued/ringing -> 'calling' | in-progress -> 'in_call' | ended -> 'ended')
    // -------------------------------------------------------------------------
    if (body?.action === "status") {
      const callId = String(body.callId || "").trim();
      if (!callId) {
        return jsonResponse(req, 400, { ok: false, error: "callId es obligatorio para consultar estado" });
      }
      const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY");
      if (!vapiKey) {
        return jsonResponse(req, 500, { ok: false, error: "Falta VAPI_PRIVATE_KEY en Edge Functions." });
      }

      const pollStartedAt = Date.now();
      const stRes = await fetch(`https://api.vapi.ai/call/${encodeURIComponent(callId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${vapiKey}`,
          Accept: "application/json",
        },
      });
      const vapiLatencyMs = Date.now() - pollStartedAt;
      const stData = (await stRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (!stRes.ok) {
        return jsonResponse(req, stRes.status, {
          ok: false,
          status: stRes.status,
          vapiLatencyMs,
          phase: "ended",
          isSuccess: false,
          error: stData?.message || "No se pudo consultar el estado de la llamada en Vapi",
          data: stData,
        });
      }

      const classified = classifyVapiLiveCall(stData);
      // Si el polling detecta fallo de transporte SIP en un puerto OpenVox/Issabel,
      // abrir circuit breaker por 10 min para que las siguientes llamadas salgan directo por Troncal SADI Cloud.
      const polledPhoneId = String(stData?.phoneNumberId || "");
      const polledErr = String(classified.endedReason || "").toLowerCase();
      if (
        classified.phase === "ended" &&
        !classified.isSuccess &&
        OPENVOX_BYO_SIP_IDS.has(polledPhoneId) &&
        /(sip-outbound-call-failed-to-connect|failed-to-connect|sip-503|503-service-unavailable|sip-408|error-providerfault)/i.test(polledErr)
      ) {
        await tripOpenVoxTrunkCircuit(classified.endedReason || "sip-outbound-call-failed-to-connect");
      }
      return jsonResponse(req, 200, {
        ok: true,
        callId,
        status: stRes.status,
        vapiLatencyMs,
        ...classified,
      });
    }

    if (!body?.phoneNumber) {
      return jsonResponse(req, 400, { ok: false, error: "phoneNumber es obligatorio" });
    }

    const formattedPhone = normalizePhoneE164Co(body.phoneNumber);
    if (!formattedPhone) {
      return jsonResponse(req, 400, { ok: false, error: "Formato telefónico inválido (use E.164 o 10 dígitos Colombia)" });
    }

    // Verificación de permisos cuando hay doctorId indicado
    if (body.doctorId) {
      const { data: staffRow } = await supabaseAdmin
        .from("staff")
        .select("doctor_id, solo_lectura, puede_lanzar_llamadas")
        .eq("doctor_id", body.doctorId)
        .maybeSingle();

      if (staffRow && (staffRow.solo_lectura === true || staffRow.puede_lanzar_llamadas === false)) {
        return jsonResponse(req, 403, {
          ok: false,
          error: "El profesional no tiene permiso operativo para lanzar llamadas salientes.",
        });
      }
    }

    // Cargar configuración anti-buzón persistente del hospital si existe
    let dbCfg: Record<string, unknown> | null = null;
    if (body.hospitalId) {
      const { data } = await supabaseAdmin
        .from("ivr_anti_voicemail_config")
        .select("*")
        .eq("hospital_id", body.hospitalId)
        .maybeSingle();
      dbCfg = data as Record<string, unknown> | null;
    }

    const effectiveCfg: AntiVoicemailOptions = {
      antiVoicemail: body.antiVoicemailConfig?.antiVoicemail ?? (dbCfg?.anti_voicemail_enabled as boolean | undefined) ?? true,
      earlyMediaPreAnswer: body.antiVoicemailConfig?.earlyMediaPreAnswer ?? (dbCfg?.early_media_pre_answer as boolean | undefined) ?? false,
      preAnswerRingTimeoutSec: body.antiVoicemailConfig?.preAnswerRingTimeoutSec ?? (dbCfg?.pre_answer_ring_timeout_sec as number | undefined) ?? 19,
      sipCancelOn183Voicemail: body.antiVoicemailConfig?.sipCancelOn183Voicemail ?? (dbCfg?.sip_cancel_on_183_voicemail as boolean | undefined) ?? true,
      voicemailProvider: (body.antiVoicemailConfig?.voicemailProvider ?? dbCfg?.voicemail_provider ?? "vapi") as any,
      backoffStartAtSeconds: body.antiVoicemailConfig?.backoffStartAtSeconds ?? Number(dbCfg?.backoff_start_seconds || 1.5),
      backoffFrequencySeconds: body.antiVoicemailConfig?.backoffFrequencySeconds ?? Number(dbCfg?.backoff_frequency_seconds || 2.5),
      backoffMaxRetries: body.antiVoicemailConfig?.backoffMaxRetries ?? Number(dbCfg?.backoff_max_retries || 3),
      beepMaxAwaitSeconds: body.antiVoicemailConfig?.beepMaxAwaitSeconds ?? Number(dbCfg?.beep_max_await_seconds || 0),
      voicemailAction: (body.antiVoicemailConfig?.voicemailAction ?? dbCfg?.voicemail_action ?? "hangup_silent") as any,
    };

    const { voicemailDetection, voicemailMessage } = buildVoicemailDetectionBlock(effectiveCfg);
    const webhookUrl = `${(Deno.env.get("SADI_API_PUBLIC_URL") || "https://openvox.apropiatic.com.co/sadi-api").replace(/\/$/, "")}/functions/vapi-webhook`;
    const webhookSecret = Deno.env.get("VAPI_WEBHOOK_SECRET") || "";

    // Resolver datos clínicos COMPLETOS del paciente desde BD (edad, sexo, curso de vida, doctor, hospital)
    let dbPatient: Record<string, unknown> | null = null;
    if (body.patientId && UUID_REGEX.test(String(body.patientId))) {
      const { data: pRow } = await supabaseAdmin
        .from("patients")
        .select("patient_id, hospital_id, doctor_id, name, document, sex, birthdate, curso_vida, grupos_riesgo, address, phone")
        .eq("patient_id", body.patientId)
        .maybeSingle();
      dbPatient = (pRow as Record<string, unknown> | null) || null;
    }
    if (!dbPatient) {
      const last10 = formattedPhone.replace(/\D/g, "").slice(-10);
      if (last10.length === 10) {
        const { data: pRow } = await supabaseAdmin
          .from("patients")
          .select("patient_id, hospital_id, doctor_id, name, document, sex, birthdate, curso_vida, grupos_riesgo, address, phone")
          .ilike("phone", `%${last10}%`)
          .limit(1)
          .maybeSingle();
        dbPatient = (pRow as Record<string, unknown> | null) || null;
      }
    }

    const resolvedPatientId = String(dbPatient?.patient_id || body.patientId || "").trim() || null;
    const resolvedHospitalId = String(dbPatient?.hospital_id || body.hospitalId || "").trim() || null;
    const resolvedDoctorId = String(dbPatient?.doctor_id || body.doctorId || "").trim() || null;
    const resolvedDocument = String(dbPatient?.document || body.patientData?.documento || body.patientData?.document || "").trim();

    let resolvedHospitalName = String((body.assistantOverrides?.variableValues as Record<string, unknown>)?.hospital_nombre || "").trim();
    if (resolvedHospitalId && (!resolvedHospitalName || resolvedHospitalName === "Hospital Central SADI")) {
      const { data: hRow } = await supabaseAdmin
        .from("hospitals")
        .select("name")
        .eq("hospital_id", resolvedHospitalId)
        .maybeSingle();
      if (hRow?.name) resolvedHospitalName = String(hRow.name);
    }
    if (!resolvedHospitalName) resolvedHospitalName = "EPS SADI Salud";

    const dbIsGestante =
      Array.isArray(dbPatient?.grupos_riesgo) &&
      dbPatient.grupos_riesgo.some((g: unknown) => String(g || "").toLowerCase().includes("materno"));

    const mergedPatientData: Record<string, unknown> = {
      ...(dbPatient || {}),
      ...(body.patientData || {}),
      nombre: String(body.patientData?.nombre || body.patientData?.name || dbPatient?.name || "Paciente SADI").trim(),
      curso_vida: body.patientData?.curso_vida || body.patientData?.cursoVida || dbPatient?.curso_vida || "",
      birthdate: body.patientData?.birthdate || body.patientData?.fecha_nacimiento || dbPatient?.birthdate || null,
      sex: body.patientData?.sex || body.patientData?.sexo || dbPatient?.sex || null,
      documento: resolvedDocument,
      es_gestante: body.patientData?.es_gestante ?? dbIsGestante,
    };

    const tiempoSaludo = getColombiaTimeOfDayGreeting();
    const patientFullName = String(mergedPatientData.nombre || "Paciente SADI");
    const isMinorABC = isMinorCursoABC(mergedPatientData);
    const minorOpening = isMinorABC ? buildMinorAcudienteOpening(patientFullName, tiempoSaludo) : null;

    const baseOverrides = (body.assistantOverrides || {}) as Record<string, unknown>;
    const existingFirstMsg = typeof baseOverrides.firstMessage === "string" ? baseOverrides.firstMessage.trim() : "";

    const campaignCtx = body.campaignContext && typeof body.campaignContext === "object"
      ? body.campaignContext
      : null;
    const campNombre = String(campaignCtx?.nombre || "").trim();
    const campProposito = String(campaignCtx?.proposito || "").trim();
    const campSede = String(campaignCtx?.sede || "").trim();
    const campFecha = String(campaignCtx?.fecha || "").trim();
    const campSmsTexto = String(campaignCtx?.smsTexto || "").trim();
    const campEmailAsunto = String(campaignCtx?.emailAsunto || "").trim();
    const campEmailTexto = String(campaignCtx?.emailTexto || "").trim();
    const campCanales = Array.isArray(campaignCtx?.canalesActivos)
      ? campaignCtx!.canalesActivos.map((c) => String(c || "").trim()).filter(Boolean)
      : [];

    const hasCampaignDialogue = Boolean(campNombre || campProposito || campSmsTexto || campEmailTexto);
    const phoneticSafe = (txt: string) =>
      String(txt || "").replace(/Resoluci[oó]n\s*3280|Res\.?\s*3280|\b3280\b/gi, "resolución treintaidos ochenta, del dos mil dieciocho");

    // Para llamadas de Resolución 3280 (no campaña): cargar memoria persistente (Núcleo SADI)
    // y doctores asignados al paciente para construir un plan clínico personalizado por edad y sexo.
    let res3280Plan: ReturnType<typeof evaluatePatientRes3280Plan> | null = null;
    let assignedDoctors: Awaited<ReturnType<typeof resolvePatientAssignedDoctors>> = [];
    let upcomingFollowups: Awaited<ReturnType<typeof loadPatientRes3280Followups>> = [];
    if (!hasCampaignDialogue) {
      const [memoryRows, docsList, followupRows] = await Promise.all([
        loadPatientRes3280Memory(supabaseAdmin, {
          patientId: resolvedPatientId,
          patientDocument: resolvedDocument || null,
        }),
        resolvePatientAssignedDoctors(supabaseAdmin, {
          patientDoctorId: resolvedDoctorId,
          hospitalId: resolvedHospitalId,
          cursoVida: evaluatePatientRes3280Plan({
            birthdate: mergedPatientData.birthdate,
            sex: mergedPatientData.sex,
            cursoVida: mergedPatientData.curso_vida,
          }).cursoVida,
        }),
        loadPatientRes3280Followups(supabaseAdmin, {
          patientId: resolvedPatientId,
          patientDocument: resolvedDocument || null,
        }),
      ]);
      res3280Plan = evaluatePatientRes3280Plan({
        birthdate: mergedPatientData.birthdate,
        sex: mergedPatientData.sex,
        cursoVida: mergedPatientData.curso_vida,
        memoryRows,
      });
      assignedDoctors = docsList;
      upcomingFollowups = followupRows;
    }

    const firstName = patientFullName.split(/\s+/)[0] || patientFullName;
    const birthdayPhrase = res3280Plan?.upcomingBirthdayNote
      ? ` Aprovechamos antes de que cumpla ${res3280Plan.ageDetails.turningAge} años para verificar sus atenciones preventivas del curso de vida de ${res3280Plan.cursoLabel}.`
      : res3280Plan
        ? ` Nos comunicamos para verificar sus atenciones preventivas de la resolución treintaidos ochenta, del dos mil dieciocho correspondientes a su curso de vida de ${res3280Plan.cursoLabel}.`
        : "";

    const resolvedFirstMessage = isMinorABC
      ? existingFirstMsg.startsWith(minorOpening!)
        ? existingFirstMsg
        : `${minorOpening} Le habla el asistente clínico de SADI en convenio con ${resolvedHospitalName} para revisar las atenciones preventivas de ${patientFullName} de la resolución treintaidos ochenta, del dos mil dieciocho. ¿Me confirma si hablo con el acudiente responsable? Marque 1 para Sí, 2 para No, o 3 si desea cancelar.`
      : !hasCampaignDialogue && res3280Plan
        ? `Hola, ${tiempoSaludo} ${firstName}. Le habla el asistente virtual de SADI, en convenio con ${resolvedHospitalName}.${birthdayPhrase} ¿Me confirma si hablo con ${patientFullName}? Marque 1 para Sí, 2 para No, o 3 si desea cancelar.`
        : existingFirstMsg || undefined;

    const mergedVariableValues: Record<string, unknown> = {
      ...((baseOverrides.variableValues as Record<string, unknown>) || {}),
      patient_id: resolvedPatientId || "",
      hospital_id: resolvedHospitalId || "",
      hospital_nombre: resolvedHospitalName,
      nombre_completo: patientFullName,
      curso_vida: String(res3280Plan?.cursoLabel || mergedPatientData.curso_vida || ""),
      sexo: String(res3280Plan?.sexLabel || mergedPatientData.sex || ""),
      edad: res3280Plan ? String(res3280Plan.effectiveAge) : "",
      es_menor_abc: isMinorABC ? "true" : "false",
      saludo_hora: tiempoSaludo,
      saludo_inicial: minorOpening || `Hola! ${tiempoSaludo}, me comunico con ${patientFullName}.`,
      anti_voicemail: effectiveCfg.antiVoicemail ? "true" : "false",
      ring_timeout_sec: String(effectiveCfg.preAnswerRingTimeoutSec || 19),
      ...(hasCampaignDialogue
        ? {
          campana_id: String(campaignCtx?.campaignId || ""),
          campana_nombre: phoneticSafe(campNombre || body.motivoLlamada || "Campaña Preventiva SADI"),
          campana_proposito: phoneticSafe(campProposito || campSmsTexto || campEmailTexto || campNombre),
          campana_sede: campSede || resolvedHospitalName,
          campana_fecha: campFecha || new Date().toISOString().slice(0, 10),
          programa_3280: phoneticSafe(campNombre || String((baseOverrides.variableValues as Record<string, unknown>)?.programa_3280 || "Valoración Preventiva")),
        }
        : {}),
    };

    let targetPhoneNumberId =
      body.phoneNumberId ||
      Deno.env.get("VAPI_PHONE_NUMBER_ID") ||
      DEFAULT_PORT13_PHONE_NUMBER_ID;
    let targetGsmPort =
      body.gsmPort !== undefined && body.gsmPort !== null
        ? Number(body.gsmPort)
        : 13;
    let targetCallerNumber = body.callerNumber || DEFAULT_PORT13_CALLER_NUMBER;
    let circuitBreakerFailoverUsed = false;

    // Si el destino solicitado es un puerto OpenVox/Issabel y el circuit breaker detectó
    // que el gateway OpenVox/Issabel está caído (failed-to-connect), enrutar directo por
    // la troncal de respaldo SADI Cloud (+12762765146) para que el celular del paciente timbre de inmediato.
    if (body?.action !== "preview_plan" && OPENVOX_BYO_SIP_IDS.has(targetPhoneNumberId)) {
      const cb = await isOpenVoxTrunkCircuitOpen();
      if (cb.open) {
        targetPhoneNumberId = Deno.env.get("VAPI_CLOUD_BACKUP_PHONE_NUMBER_ID") || SADI_CLOUD_BACKUP_PHONE_NUMBER_ID;
        targetGsmPort = 0;
        targetCallerNumber = SADI_CLOUD_BACKUP_CALLER_NUMBER;
        circuitBreakerFailoverUsed = true;
      }
    }

    // Opción A: Puerta de Enlace Asterisk ARI externa (Early Media SIP 183)
    // SOLO se activa si el llamador solicita explícitamente routeMode === "asterisk_preanswer".
    // En modo normal ("vapi_issabel_port13", "auto" o por defecto) TODAS las llamadas salen directo
    // vía API de Vapi -> Issabel PBX (69.30.247.178) -> OpenVox Puerto 13 (+573106783338) con Vapi AMD nativo.
    const ariUrl = Deno.env.get("OPENVOX_BRIDGE_URL") || Deno.env.get("ASTERISK_ARI_URL") || (dbCfg?.ari_gateway_host ? String(dbCfg.ari_gateway_host) : "");
    const useAsteriskPreAnswer =
      body.routeMode === "asterisk_preanswer" &&
      Boolean(ariUrl);

    if (useAsteriskPreAnswer) {
      const ariSecret = Deno.env.get("ASTERISK_BRIDGE_SECRET") || "";
      const bridgeRes = await fetch(`${ariUrl.replace(/\/$/, "")}/sadi/preanswer-call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(ariSecret ? { "x-sadi-bridge-secret": ariSecret } : {}),
        },
        body: JSON.stringify({
          phoneNumber: formattedPhone,
          gsmPort: targetGsmPort,
          callerNumber: targetCallerNumber,
          patientId: body.patientId || null,
          hospitalId: body.hospitalId || null,
          doctorId: body.doctorId || null,
          slotTanda: body.slotTanda || null,
          ringTimeoutSeconds: effectiveCfg.preAnswerRingTimeoutSec || 19,
          cancelOn183Voicemail: effectiveCfg.sipCancelOn183Voicemail !== false,
          webhookUrl,
          webhookSecret,
          patientData: mergedPatientData,
          vapiConfig: {
            assistantId: Deno.env.get("VAPI_ASSISTANT_ID") || null,
            phoneNumberId: targetPhoneNumberId,
            ...(resolvedFirstMessage ? { firstMessage: resolvedFirstMessage } : {}),
            variableValues: mergedVariableValues,
            voicemailDetection,
            voicemailMessage,
          },
        }),
      });
      const bridgeData = await bridgeRes.json().catch(() => ({}));
      return jsonResponse(req, bridgeRes.ok ? 200 : bridgeRes.status, {
        ok: bridgeRes.ok,
        mode: "asterisk_preanswer_sip_183",
        gsmPort: targetGsmPort,
        callerNumber: targetCallerNumber,
        data: bridgeData,
        voicemailProtection: { preAnswerSip183: true, postAnswerVapi: voicemailDetection },
      });
    }

    // Opción B: Despacho directo vía API de Vapi -> Issabel PBX (OpenVox Puerto 13: +573106783338) con Voicemail Detection nativo + Webhook SADI
    const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY");
    const assistantId = Deno.env.get("VAPI_ASSISTANT_ID");
    const phoneNumberId = targetPhoneNumberId;

    if (!vapiKey || !assistantId || !phoneNumberId) {
      return jsonResponse(req, 500, {
        ok: false,
        error: "Faltan secretos VAPI_PRIVATE_KEY / VAPI_ASSISTANT_ID / VAPI_PHONE_NUMBER_ID en Edge Functions.",
      });
    }

    const serverBlock: Record<string, unknown> = { url: webhookUrl };
    if (webhookSecret) serverBlock.secret = webhookSecret;

    // Leer modelo vivo del asistente Vapi una sola vez (para tanto Campañas como Res. 3280)
    let modelProvider = "openai";
    let modelName = "gpt-5.6-terra";
    let modelTemp: number | undefined = undefined;
    try {
      const asstCtrl = new AbortController();
      const asstTimer = setTimeout(() => asstCtrl.abort(), 4500);
      const asstRes = await fetch(`https://api.vapi.ai/assistant/${encodeURIComponent(assistantId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${vapiKey}`, Accept: "application/json" },
        signal: asstCtrl.signal,
      });
      clearTimeout(asstTimer);
      if (asstRes.ok) {
        const liveAssistant = (await asstRes.json().catch(() => null)) as Record<string, any> | null;
        const liveModel = liveAssistant?.model && typeof liveAssistant.model === "object"
          ? liveAssistant.model
          : null;
        if (liveModel?.provider) modelProvider = String(liveModel.provider);
        if (liveModel?.model) modelName = String(liveModel.model);
        if (typeof liveModel?.temperature === "number") modelTemp = liveModel.temperature;
      }
    } catch (asstErr) {
      console.warn("No se pudo leer modelo vivo del asistente Vapi, usando valores por defecto:", asstErr);
    }

    let dynamicModelOverride: Record<string, unknown> | undefined = undefined;

    if (hasCampaignDialogue) {
      const canalesTexto = campCanales.length > 0 ? campCanales.join(", ") : "Llamada telefónica, SMS y Correo electrónico";
      const campaignOnlySystemPrompt = [
        "# IDENTIDAD Y LÍMITE ESTRICTO DE CAMPAÑA",
        "Eres el asistente virtual oficial de voz de SADI (pronunciado /SA-di/) en convenio con {{hospital_nombre}}.",
        "Hablas en español colombiano cordial, profesional, respetuoso, conciso y natural, tratando siempre de \"usted\".",
        "Pronuncia siempre SADI claramente como /SA-di/. Si el texto de la campaña menciona 3280, pronúncialo como \"resolución treintaidos ochenta, del dos mil dieciocho\". Pronuncia los últimos 3 dígitos del documento en dos paquetes (ej. 518 -> \"cinco dieciocho\").",
        "",
        "==============================================================================",
        "# PROHIBICIÓN ABSOLUTA (LIMITACIONES ESTRICTAS DE ESTA LLAMADA)",
        "==============================================================================",
        "Esta llamada está enfocada ÚNICA Y EXCLUSIVAMENTE en la campaña detallada abajo.",
        "ESTÁ ESTRICTAMENTE PROHIBIDO salirte de esta campaña:",
        "- NO preguntes, valides ni menciones dirección de vivienda o residencia.",
        "- NO menciones equipos de telemonitoreo casero ni brigadas domiciliarias.",
        "- NO hables de consultas preventivas genéricas, tamizajes ni de la Resolución 3280 a menos que esté escrito explícitamente en los detalles de ESTA campaña.",
        "- NO hagas encuestas de satisfacción, NO des diagnósticos ni formules medicamentos.",
        "- Si el paciente presiona 3 o dice que desea cancelar: despídete educadamente de inmediato y ejecuta endCall.",
        "- En cuanto el paciente confirme o rechace su asistencia a esta campaña (y se resuelva cualquier duda exclusivamente sobre esta campaña), DESPÍDETE DE INMEDIATAMENTE y ejecuta endCall.",
        "",
        "==============================================================================",
        "# DETALLES EXCLUSIVOS DE LA CAMPAÑA ACTIVA",
        "==============================================================================",
        `- Paciente: {{name}} (documento terminado en {{cedula_ultimos_3}})`,
        `- Saludo según hora: {{saludo_hora}}`,
        `- Nombre de la Campaña: ${phoneticSafe(campNombre || "Campaña SADI")}`,
        `- Propósito y Detalles de la Campaña: ${phoneticSafe(campProposito || "Informar al paciente sobre la campaña programada y confirmar su asistencia.")}`,
        `- Sede / Lugar: ${campSede || resolvedHospitalName}`,
        `- Fecha Programada: ${campFecha || "Hoy"}`,
        `- Canales de esta campaña: ${canalesTexto}`,
        campSmsTexto ? `- Texto de referencia del SMS enviado: "${phoneticSafe(campSmsTexto)}"` : "",
        campEmailAsunto ? `- Asunto de referencia del Correo: "${phoneticSafe(campEmailAsunto)}"` : "",
        campEmailTexto ? `- Detalle de referencia del Correo: "${phoneticSafe(campEmailTexto)}"` : "",
        "",
        "==============================================================================",
        "# PROTOCOLO EXACTO EN 3 PASOS (NADA MÁS)",
        "==============================================================================",
        "### PASO 1: Saludo y Confirmación Rápida del Titular",
        "Saluda cordialmente con {{saludo_hora}}, preséntate de parte de SADI y {{hospital_nombre}}, y confirma si hablas directamente con {{name}} (puede responder con su voz o marcando 1 para Sí, 2 para No, o 3 para cancelar).",
        "- Si dice que NO es el titular (o marca 2 o 3): di \"Entendido, disculpe la molestia. Que tenga un buen día.\" y ejecuta endCall de inmediato.",
        "- Si confirma que SÍ es {{name}} (o marca 1): avanza de inmediato al PASO 2.",
        "",
        "### PASO 2: Comunicar Únicamente la Campaña y Confirmar Asistencia",
        "Explica de manera clara, natural y fiel el PROPÓSITO y DETALLES EXACTOS de la campaña indicados arriba (nombre de la campaña, motivo/detalles, sede y fecha).",
        "Pregunta claramente si confirma su asistencia: indique que puede responder con su voz (\"sí\", \"acepto\", \"puedo ir\" / \"no\", \"no puedo\", \"cancelar\") o marcar 1 para Sí, 2 si no puede asistir, o 3 para cancelar.",
        "- Si el paciente hace una pregunta sobre la campaña (lugar, fecha, propósito o detalles), respóndele únicamente con la información exacta de esta campaña.",
        "- Si presiona 1 o responde afirmativamente (sí, acepto, puedo ir, confirmo): di \"Perfecto, su asistencia ha quedado confirmada.\" y pasa INMEDIATAMENTE al PASO 3.",
        "- Si presiona 2, presiona 3 o responde negativamente (no, no puedo, cancelar): di \"Entendido, hemos registrado que no asistirá en esta oportunidad.\" y pasa INMEDIATAMENTE al PASO 3.",
        "",
        "### PASO 3: Cierre Inmediato y Colgado Obligatorio",
        "Di únicamente una despedida breve y cordial: \"Muchas gracias por su tiempo, {{name}}. Su respuesta ha quedado registrada. Que tenga un excelente día.\"",
        "REGLA OBLIGATORIA: Ejecuta la herramienta endCall INMEDIATAMENTE después de despedirte. NO agregues ninguna otra pregunta.",
        "",
        "# REGLA ANTI-BUZÓN",
        "Si detectas buzón de voz, contestador automático o mensaje de operadora telefónica, ejecuta endCall de inmediato en silencio.",
      ].filter(Boolean).join("\n");

      dynamicModelOverride = {
        provider: modelProvider,
        model: modelName,
        ...(modelTemp !== undefined ? { temperature: modelTemp } : {}),
        messages: [{ role: "system", content: campaignOnlySystemPrompt }],
      };
    } else if (res3280Plan) {
      // =======================================================================
      // PROMPT PERSONALIZADO RESOLUCIÓN 3280 POR EDAD, SEXO, MEMORIA VPS Y IVR 1/2/3
      // =======================================================================
      const pendingLines = res3280Plan.pendingMandatory.length > 0
        ? res3280Plan.pendingMandatory.map((p, idx) =>
          `${idx + 1}. [code="${p.code}"] ${p.spokenName} (CUPS ${p.cups} · Frecuencia: ${p.frequencyLabel} · Tipo: ${p.recurrenceType === "periodic" ? `PERIÓDICO cada ${p.periodMonths} meses` : "ÚNICO POR ETAPA"}) -> Pregunta Sí/No: "${p.questionPrompt}"`
        ).join("\n")
        : "(Ninguno pendiente: el paciente ya tiene todos sus procedimientos obligatorios vigentes cumplidos en memoria.)";

      const completedLines = res3280Plan.completedValid.length > 0
        ? res3280Plan.completedValid.map((c) =>
          `- [OMITIR] ${c.procedure.name} (${c.memory.status}${c.memory.next_due_at ? ` · vigente hasta ${String(c.memory.next_due_at).slice(0, 10)}` : " · cumplido en esta etapa"})`
        ).join("\n")
        : "- (Aún no hay procedimientos previos registrados en memoria para esta etapa.)";

      const omittedSexAgeLines = res3280Plan.omittedBySexOrAge.length > 0
        ? res3280Plan.omittedBySexOrAge.slice(0, 12).map((o) =>
          `- [PROHIBIDO MENCIONAR] ${o.procedure.name} (${o.reason})`
        ).join("\n")
        : "- (Ninguno.)";

      const onDemandLines = res3280Plan.pendingOptionalOnDemand.length > 0
        ? res3280Plan.pendingOptionalOnDemand.slice(0, 8).map((p) =>
          `- [code="${p.code}"] ${p.spokenName} (${p.frequencyLabel})`
        ).join("\n")
        : "- (Ninguno adicional.)";

      const doctorsLines = assignedDoctors.length === 1
        ? `ÚNICO PROFESIONAL ASIGNADO AL PACIENTE (usar obligatoriamente): ${assignedDoctors[0].doctor_name} — ${assignedDoctors[0].doctor_specialty} (doctor_id=${assignedDoctors[0].doctor_id})`
        : assignedDoctors.length > 1
          ? assignedDoctors.map((d, i) =>
            `${i + 1}. ${d.doctor_name} (${d.doctor_specialty})${d.isPrimaryAssigned ? " [MÉDICO PRINCIPAL ASIGNADO]" : ""} [doctor_id=${d.doctor_id}]`
          ).join("\n")
          : "Profesional de guardia de atención primaria de la IPS.";

      const res3280SystemPrompt = [
        "# IDENTIDAD Y ROL CLÍNICO — SADI RESOLUCIÓN 3280 DE 2018",
        `Eres el asistente virtual oficial de voz de SADI (pronunciado /SA-di/) en convenio con ${resolvedHospitalName}.`,
        "Hablas en español colombiano cordial, empático, natural y respetuoso, tratando siempre de \"usted\".",
        "REGLAS FONÉTICAS: Pronuncia SADI como /SA-di/. Pronuncia siempre \"resolución treintaidos ochenta, del dos mil dieciocho\" (NUNCA \"tres mil doscientos ochenta\").",
        "",
        "==============================================================================",
        "# PERFIL CLÍNICO REAL DEL PACIENTE (SOLO LO QUE LE APLICA)",
        "==============================================================================",
        `- Paciente: ${patientFullName}${isMinorABC ? " (MENOR DE EDAD — hablar con el acudiente responsable)" : ""}`,
        `- Edad actual: ${res3280Plan.effectiveAge} años${res3280Plan.upcomingBirthdayNote ? ` · ${res3280Plan.upcomingBirthdayNote}` : ""}`,
        `- Sexo registrado: ${res3280Plan.sexLabel}`,
        `- Curso de Vida Res. 3280: ${res3280Plan.cursoLabel}`,
        `- Hospital / IPS: ${resolvedHospitalName}`,
        "",
        "## LISTA 1 — PROCEDIMIENTOS APLICABLES PENDIENTES (PREGUNTAR SÍ / NO SOLO POR ESTOS)",
        pendingLines,
        "",
        "## LISTA 2 — YA CUMPLIDOS EN MEMORIA DEL VPS/BACKEND (PROHIBIDO VOLVER A PREGUNTAR)",
        completedLines,
        "",
        "## LISTA 3 — EXCLUIDOS POR SEXO O EDAD (PROHIBIDO ESTRICTAMENTE MENCIONAR O PREGUNTAR)",
        omittedSexAgeLines,
        "",
        "## LISTA 4 — DISPONIBLES POR DEMANDA (SOLO SI EL PACIENTE PREGUNTA O EXPRESA INTERÉS)",
        onDemandLines,
        "",
        "## PROFESIONAL(ES) ENCARGADO(S) DEL PACIENTE PARA AGENDAMIENTO",
        doctorsLines,
        "",
        "==============================================================================",
        "# REGLAS RECTORAS DE TECLADO IVR (1, 2, 3) Y VOZ",
        "==============================================================================",
        "Interpreta de inmediato tanto pulsaciones DTMF (\"1\", \"User's Keypad Entry: 1\", \"2\", \"3\") como voz natural:",
        "- Opción 1 (\"1\", \"uno\", \"sí\", \"claro\", \"correcto\", \"acepto\"): AFIRMATIVO / SÍ.",
        "- Opción 2 (\"2\", \"dos\", \"no\", \"no deseo\", \"no gracias\"): NEGATIVO / NO.",
        "- Opción 3 (\"3\", \"tres\", \"cancelar\", \"no quiero asistir\", \"no me interesa\"): CANCELAR DE INMEDIATO.",
        "  >>> SI EN CUALQUIER MOMENTO EL PACIENTE MARCA 3 O PIDE CANCELAR: llama inmediatamente a la herramienta `cancelar_o_rechazar_cita_3280` con reason=\"presiono_3_cancelar\", despídete educadamente (\"Entendido, hemos cancelado esta gestión según su solicitud. Muchas gracias por su tiempo, que tenga un excelente día.\") y ejecuta `endCall` de inmediato.",
        "",
        "==============================================================================",
        "# PROTOCOLO OBLIGATORIO EN 5 PASOS",
        "==============================================================================",
        "### PASO 1: Confirmación de Titular (ya iniciada en el primer mensaje)",
        "- Si el paciente marca 1 o dice Sí: agradece brevemente y pasa de inmediato al PASO 2.",
        "- Si marca 2 o dice que no es el titular: llama a `cancelar_o_rechazar_cita_3280` con reason=\"no_es_titular\", di \"Disculpe la molestia, que tenga un excelente día.\" y ejecuta `endCall`.",
        "- Si marca 3 o dice cancelar: llama a `cancelar_o_rechazar_cita_3280` con reason=\"presiono_3_cancelar\", despídete educadamente y ejecuta `endCall`.",
        "",
        "### PASO 2: Verificación Rápida Sí / No de Procedimientos Pendientes (SOLO LISTA 1)",
        "- Si la LISTA 1 está vacía (todos los procedimientos obligatorios vigentes ya están cumplidos en memoria): felicita al paciente indicándole que tiene sus controles preventivos al día para su etapa, despídete educadamente y ejecuta `endCall`.",
        "- Si hay procedimientos en la LISTA 1: indícale al paciente que le harás unas preguntas rápidas de Sí o No para actualizar qué atenciones de su etapa ya se ha realizado y cuáles tiene pendientes (recuérdale que puede marcar 3 en cualquier momento si desea cancelar).",
        "- Haz preguntas claras y concisas de Sí o No SOLO por los procedimientos de la LISTA 1 (puedes preguntar de a uno o de a dos cortos, esperando la respuesta del paciente).",
        "- PROHIBIDO mencionar cualquier ítem de la LISTA 2 (ya cumplido) o de la LISTA 3 (no aplica por sexo o edad).",
        "- Apenas termines de verificar la LISTA 1, DEBES invocar la herramienta `registrar_estado_procedimientos_3280` enviando en `items` CADA procedimiento consultado con `procedure_code` exacto y `status`: \"ya_realizado\" (si dijo Sí) o \"pendiente\" (si dijo No). Esto guarda su memoria en el VPS y base de datos para no volver a preguntarle lo ya cumplido.",
        "",
        "### PASO 3: Elección del Procedimiento Pendiente que le Interesa Realizar",
        "- Revisa los procedimientos que quedaron como \"pendiente\" (los que el paciente dijo que NO se ha hecho).",
        "- Si dijo que SÍ a todos: felicítalo porque está al día en su etapa (aclarando que solo se le recordarán los periódicos cuando corresponda), despídete educadamente y ejecuta `endCall`.",
        "- Si tiene 1 o más procedimientos pendientes: menciónale únicamente esos procedimientos que NO se ha realizado y pregúntale claramente cuál de ellos le interesa realizar primero.",
        "",
        "### PASO 4: Pregunta IVR Exacta de Agendamiento de Cita",
        "- Una vez el paciente indique cuál procedimiento le interesa realizar, haz OBLIGATORIAMENTE esta pregunta exacta tipo IVR:",
        "  > \"¿Desea asignar una cita con uno de nuestros profesionales? Marque 1 para Sí, 2 para No, o 3 para cancelar.\"",
        "- SI MARCA 1 O DICE SÍ:",
        "  * Si solo hay 1 profesional asignado, agenda con ese profesional. Si hay varios, asigna el más adecuado a la especialidad del procedimiento elegido (por ejemplo Odontología para salud bucal/profilaxis, o su médico asignado para medicina general) o el que el paciente prefiera.",
        "  * Invoca OBLIGATORIAMENTE la herramienta `agendar_cita_res3280` con el `procedure_code` elegido.",
        "  * Cuando la herramienta devuelva la fecha, la hora exacta y el nombre del profesional, LÉELOS EN VOZ ALTA DE FORMA CLARA Y PAUSADA para que el paciente los anote (ej.: fecha, hora, nombre del doctor y sede), y repite brevemente el día y la hora para confirmar que pudo anotarlo.",
        "  * Luego pasa al PASO 5.",
        "- SI MARCA 2 O DICE NO:",
        "  * Invoca `cancelar_o_rechazar_cita_3280` con reason=\"presiono_2_no_desea_cita\".",
        "  * Despídete educadamente (\"Entendido, no asignaremos ninguna cita por el momento. Muchas gracias por su tiempo, que tenga un excelente día.\") y ejecuta `endCall` de inmediato.",
        "- SI MARCA 3 O DICE CANCELAR:",
        "  * Invoca `cancelar_o_rechazar_cita_3280` con reason=\"presiono_3_cancelar\".",
        "  * Despídete educadamente y ejecuta `endCall` de inmediato.",
        "",
        "### PASO 5: Cierre Educado y Colgado Obligatorio",
        "- Despídete cordialmente agradeciendo su tiempo y ejecuta la herramienta `endCall` INMEDIATAMENTE.",
        "",
        "# REGLAS DE SEGURIDAD Y ANTI-BUZÓN",
        "- NO inventes fechas, horas ni nombres de doctores: usa SIEMPRE el resultado real de `agendar_cita_res3280`.",
        "- NO des diagnósticos médicos ni formules medicamentos.",
        "- Si detectas buzón de voz, contestador o mensaje de operadora telefónica, ejecuta `endCall` de inmediato en silencio.",
      ].join("\n");

      const res3280Tools = [
        {
          type: "function",
          async: false,
          server: serverBlock,
          function: {
            name: "registrar_estado_procedimientos_3280",
            description:
              "Guarda en memoria persistente (Núcleo SADI · PostgreSQL 17) cuáles procedimientos de la Resolución 3280 ya se realizó el paciente ('ya_realizado') y cuáles tiene pendientes ('pendiente'), respetando periodicidades (ej. odontología cada 2 años, profilaxis anual).",
            parameters: {
              type: "object",
              properties: {
                items: {
                  type: "array",
                  description: "Lista de procedimientos evaluados en las preguntas Sí/No",
                  items: {
                    type: "object",
                    properties: {
                      procedure_code: {
                        type: "string",
                        description: "Código exacto del procedimiento indicado en LISTA 1 (ej: juv_medicina_general_24_28, juv_odontologia, juv_profilaxis, juv_vacunacion, juv_tamizaje_rcv)",
                      },
                      procedure_name: {
                        type: "string",
                        description: "Nombre del procedimiento",
                      },
                      status: {
                        type: "string",
                        enum: ["ya_realizado", "pendiente", "no_aplica"],
                        description: "'ya_realizado' si el paciente respondió Sí; 'pendiente' si respondió No.",
                      },
                      notes: {
                        type: "string",
                        description: "Observación breve opcional",
                      },
                    },
                    required: ["procedure_code", "status"],
                  },
                },
              },
              required: ["items"],
            },
          },
        },
        {
          type: "function",
          async: false,
          server: serverBlock,
          function: {
            name: "agendar_cita_res3280",
            description:
              "Asigna y guarda una cita médica real en PostgreSQL SADI y el VPS con el doctor encargado del paciente para el procedimiento elegido, devolviendo fecha, hora y nombre del profesional para leer en voz alta.",
            parameters: {
              type: "object",
              properties: {
                procedure_code: {
                  type: "string",
                  description: "Código exacto del procedimiento que el paciente eligió realizar",
                },
                procedure_name: {
                  type: "string",
                  description: "Nombre descriptivo del procedimiento elegido",
                },
                preferred_doctor: {
                  type: "string",
                  description: "Nombre o doctor_id del profesional elegido si el paciente mencionó uno",
                },
                preferred_period: {
                  type: "string",
                  enum: ["manana", "tarde", "cualquiera"],
                  description: "Jornada preferida si el paciente la mencionó",
                },
              },
              required: ["procedure_code"],
            },
          },
        },
        {
          type: "function",
          async: false,
          server: serverBlock,
          function: {
            name: "cancelar_o_rechazar_cita_3280",
            description:
              "Registra cuando el paciente presiona 3 para cancelar, presiona 2 para indicar que no desea agendar cita, o no es el titular, antes de despedirse y colgar.",
            parameters: {
              type: "object",
              properties: {
                reason: {
                  type: "string",
                  enum: ["presiono_3_cancelar", "presiono_2_no_desea_cita", "no_es_titular"],
                },
                notes: {
                  type: "string",
                },
              },
              required: ["reason"],
            },
          },
        },
      ];

      dynamicModelOverride = {
        provider: modelProvider,
        model: modelName,
        ...(modelTemp !== undefined ? { temperature: modelTemp } : {}),
        messages: [{ role: "system", content: res3280SystemPrompt }],
        tools: res3280Tools,
      };
    }

    const effectiveMotivo = hasCampaignDialogue
      ? `Campaña: ${campNombre || body.motivoLlamada || "Demanda Inducida Res. 3280"}`
      : (body.motivoLlamada || (res3280Plan ? `Res. 3280 · ${res3280Plan.cursoLabel}` : "Demanda Inducida Res. 3280"));

    const vapiPayload = {
      assistantId,
      phoneNumberId,
      customer: {
        number: formattedPhone,
        name: patientFullName,
      },
      assistantOverrides: {
        ...baseOverrides,
        ...(dynamicModelOverride ? { model: dynamicModelOverride, endCallFunctionEnabled: true } : {}),
        ...(resolvedFirstMessage ? { firstMessage: resolvedFirstMessage } : {}),
        keypadInputPlan: {
          enabled: true,
          timeoutSeconds: 2.5,
          delimiters: ["#"],
        },
        voicemailDetection,
        voicemailMessage,
        silenceTimeoutSeconds: 28,
        server: serverBlock,
        serverMessages: ["status-update", "transcript", "tool-calls", "end-of-call-report"],
        variableValues: mergedVariableValues,
      },
      metadata: {
        patientId: resolvedPatientId,
        patientDocument: resolvedDocument || null,
        patientName: patientFullName,
        hospitalId: resolvedHospitalId,
        hospitalName: resolvedHospitalName,
        doctorId: resolvedDoctorId,
        cursoVida: res3280Plan?.cursoVida || null,
        effectiveAge: res3280Plan?.effectiveAge ?? null,
        sex: res3280Plan?.sexNormalized || null,
        birthdate: mergedPatientData.birthdate || null,
        slotTanda: body.slotTanda || null,
        campaignId: campaignCtx?.campaignId || null,
        campaignName: campNombre || null,
        motivoLlamada: effectiveMotivo,
      },
    };

    if (body?.action === "preview_plan") {
      return jsonResponse(req, 200, {
        ok: true,
        mode: "res3280_plan_preview",
        patient: {
          patientId: resolvedPatientId,
          name: patientFullName,
          document: resolvedDocument,
          hospitalId: resolvedHospitalId,
          hospitalName: resolvedHospitalName,
        },
        res3280Plan: res3280Plan
          ? {
            cursoVida: res3280Plan.cursoVida,
            cursoLabel: res3280Plan.cursoLabel,
            sex: res3280Plan.sexNormalized,
            sexLabel: res3280Plan.sexLabel,
            effectiveAge: res3280Plan.effectiveAge,
            upcomingBirthdayNote: res3280Plan.upcomingBirthdayNote,
            pendingMandatory: res3280Plan.pendingMandatory.map((p) => ({
              code: p.code,
              name: p.name,
              cups: p.cups,
              recurrenceType: p.recurrenceType,
              periodMonths: p.periodMonths,
            })),
            completedValidInMemory: res3280Plan.completedValid.map((c) => ({
              code: c.procedure.code,
              name: c.procedure.name,
              status: c.memory.status,
              nextDueAt: c.memory.next_due_at,
            })),
            omittedBySexOrAge: res3280Plan.omittedBySexOrAge.map((o) => ({
              code: o.procedure.code,
              name: o.procedure.name,
              reason: o.reason,
            })),
          }
          : null,
        assignedDoctors,
        upcomingFollowups,
        firstMessage: resolvedFirstMessage || null,
        hasTools: Array.isArray((dynamicModelOverride as any)?.tools)
          ? (dynamicModelOverride as any).tools.map((t: any) => t?.function?.name)
          : [],
      });
    }

    const vapiStartedAt = Date.now();
    const vapiRes = await fetch("https://api.vapi.ai/call/phone", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${vapiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(vapiPayload),
    });
    const vapiLatencyMs = Date.now() - vapiStartedAt;

    const vapiRawText = await vapiRes.text().catch(() => "");
    let vapiData: Record<string, unknown> = {};
    try {
      vapiData = vapiRawText ? JSON.parse(vapiRawText) : {};
    } catch {
      vapiData = { rawText: vapiRawText.slice(0, 1000) };
    }

    // Registrar sesión inicial si tenemos patient_id válido
    let sessionInsertError: string | null = null;
    if (vapiRes.ok && resolvedPatientId) {
      const ins = await Promise.resolve(
        supabaseAdmin
          .from("vapi_agent_sessions")
          .insert({
            vapi_call_id: (vapiData as Record<string, unknown>)?.id || null,
            patient_id: resolvedPatientId,
            doctor_id: resolvedDoctorId,
            hospital_id: resolvedHospitalId,
            telefono_llamado: formattedPhone,
            motivo_llamada: effectiveMotivo,
            estado_llamada: "en_curso",
            capa_deteccion: "none",
            cobro_carrier_evitado: false,
            facturable_ips: true,
            slot_tanda: body.slotTanda || null,
            contexto_inyectado: {
              voicemailDetection,
              preAnswerRingTimeoutSec: effectiveCfg.preAnswerRingTimeoutSec,
              ...(hasCampaignDialogue
                ? {
                  campaignId: campaignCtx?.campaignId || null,
                  campaignName: campNombre || null,
                  campaignPurpose: campProposito || null,
                  campaignSede: campSede || null,
                  campaignFecha: campFecha || null,
                  campaignDialogueInjected: Boolean(dynamicModelOverride),
                }
                : res3280Plan
                  ? {
                    cursoVida: res3280Plan.cursoVida,
                    sex: res3280Plan.sexNormalized,
                    effectiveAge: res3280Plan.effectiveAge,
                    upcomingBirthdayNote: res3280Plan.upcomingBirthdayNote,
                    pendingMandatoryCodes: res3280Plan.pendingMandatory.map((p) => p.code),
                    completedInMemoryCodes: res3280Plan.completedValid.map((c) => c.procedure.code),
                    omittedBySexOrAgeCount: res3280Plan.omittedBySexOrAge.length,
                    assignedDoctors: assignedDoctors.map((d) => ({ id: d.doctor_id, name: d.doctor_name })),
                  }
                  : {}),
            },
          } as any),
      ).catch((e) => ({ error: { message: e?.message || "insert exception" } }));
      if ((ins as { error?: { message?: string } } | null)?.error?.message) {
        sessionInsertError = (ins as { error: { message: string } }).error.message;
      }

      // Registrar trazabilidad omnicanal de llamada de campaña (estado inicial: pendiente)
      if (hasCampaignDialogue) {
        const vapiCallIdStr = String((vapiData as Record<string, unknown>)?.id || "").trim() || null;
        await Promise.resolve(
          supabaseAdmin
            .from("campaign_channel_traceability")
            .insert({
              hospital_id: body.hospitalId || null,
              campaign_id: String(campaignCtx?.campaignId || `camp_call_${Date.now()}`),
              campaign_name: campNombre || effectiveMotivo,
              patient_id: body.patientId || null,
              patient_name: patientFullName,
              patient_document: String(mergedPatientData.documento || mergedPatientData.document || ""),
              contact_destination: formattedPhone,
              channel: "call",
              delivery_status: "initiated",
              response_status: "pendiente",
              external_ref_id: vapiCallIdStr,
              sent_at: new Date().toISOString(),
            } as any),
        ).catch(() => null);
      }
    }

    return jsonResponse(req, vapiRes.ok ? 200 : vapiRes.status, {
      ok: vapiRes.ok,
      mode: "vapi_direct_with_amd",
      status: vapiRes.status,
      data: vapiData,
      diagnostics: {
        vapiHttpStatus: vapiRes.status,
        vapiLatencyMs,
        formattedPhone,
        phoneNumberId,
        assistantId,
        gsmPort: targetGsmPort,
        callerNumber: targetCallerNumber,
        routeMode: circuitBreakerFailoverUsed ? "vapi_cloud_backup_auto" : (body.routeMode || "vapi_issabel_port13"),
        circuitBreakerFailoverUsed,
        isMinorABC,
        tiempoSaludo,
        webhookUrl,
        sessionInsertError,
        vapiCallId: vapiData?.id || null,
        vapiInitialStatus: vapiData?.status || null,
        phoneCallProvider: vapiData?.phoneCallProvider || null,
        phoneCallProviderId: vapiData?.phoneCallProviderId || null,
        phoneCallTransport: vapiData?.phoneCallTransport || null,
        res3280PlanSummary: res3280Plan
          ? {
            cursoVida: res3280Plan.cursoVida,
            sex: res3280Plan.sexNormalized,
            effectiveAge: res3280Plan.effectiveAge,
            pendingMandatoryCount: res3280Plan.pendingMandatory.length,
            completedInMemoryCount: res3280Plan.completedValid.length,
            omittedBySexOrAgeCount: res3280Plan.omittedBySexOrAge.length,
            assignedDoctorsCount: assignedDoctors.length,
          }
          : null,
      },
      voicemailProtection: {
        preAnswerSip183: false,
        postAnswerVapi: voicemailDetection,
      },
    });
  } catch (e) {
    return jsonResponse(req, 500, {
      ok: false,
      error: e instanceof Error ? e.message : "Error inesperado en vapi-outbound-call",
    });
  }
};
