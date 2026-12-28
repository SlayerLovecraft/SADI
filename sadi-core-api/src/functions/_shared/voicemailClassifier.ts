// ==============================================================================
// SHARED VOICEMAIL & COLOMBIAN CARRIER EARLY-MEDIA CLASSIFIER
// ==============================================================================

import { buildFunctionCorsHeaders } from "../../security/securityMiddleware.ts";

export const COLOMBIAN_VOICEMAIL_PATTERNS = [
  "buzon de voz",
  "buzon de mensajes",
  "al buzon",
  "su buzon",
  "este buzon",
  "buzon de claro",
  "buzon de movistar",
  "buzon de tigo",
  "buzon de wom",
  "correo de voz",
  "deje su mensaje",
  "dejar su mensaje",
  "dejar un mensaje",
  "grabe su mensaje",
  "grabar su mensaje",
  "grabara su mensaje",
  "despues del tono",
  "despues del pito",
  "despues de la senal",
  "luego del tono",
  "al escuchar el tono",
  "al escuchar el pito",
  "la numeral",
  "tecla numeral",
  "marque numeral",
  "marque la numeral",
  "presione numeral",
  "presione la numeral",
  "oprima numeral",
  "oprima la numeral",
  "pulse numeral",
  "seguido de numeral",
  "numeral para",
  "no esta disponible",
  "no se encuentra disponible",
  "fuera del area",
  "fuera de cobertura",
  "fuera de servicio",
  "se encuentra apagado",
  "apagado o fuera",
  "su llamada esta siendo transferida",
  "transferida al correo",
  "transferido al buzon",
  "transferida al buzon",
  "el usuario no puede contestar",
  "no puede contestar su llamada",
  "el abonado no contesta",
  "en este momento no se puede comunicar",
  "no fue posible completar",
  "numero que usted marco",
  "linea ocupada",
  "claro te informa",
  "movistar te informa",
  "tigo te informa",
  "wom te informa",
  "casilla de voz",
  "casilla de mensajes",
  "contestador automatico",
  "mensaje de voz",
];

// Patrones estrictos para fragmentos cortos de operadora capturados al final de un saludo
// (evita falsos positivos con direcciones como "Calle 5 numeral 26-49")
const STANDALONE_CARRIER_FRAGMENT_REGEXES = [
  /^(?:la\s+|el\s+)?numeral[.!?,]*$/i,
  /^(?:despues\s+del\s+)?(?:tono|pito)[.!?,]*$/i,
  /^buzon[.!?,]*$/i,
];

export const VOICEMAIL_ENDED_REASONS = [
  "voicemail",
  "voicemail-reached",
  "voicemail-detected",
  "machine_start",
  "machine_end_beep",
  "machine_end_silence",
  "sip-183-voicemail-cancel",
  "ring-timeout-before-200ok",
  "early-media-voicemail-cutoff",
  "asterisk-amd-machine",
];

export function normalizeTextEs(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchColombianVoicemailPhrase(transcript: string): string | null {
  const norm = normalizeTextEs(transcript);
  if (!norm) return null;
  for (const pat of COLOMBIAN_VOICEMAIL_PATTERNS) {
    if (norm.includes(pat)) return pat;
  }
  // Inspeccionar líneas de usuario individuales (formato "User: La numeral") o fragmento aislado
  const lines = String(transcript || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const cleaned = normalizeTextEs(rawLine.replace(/^(user|customer|caller|paciente)\s*:\s*/i, ""));
    if (!cleaned) continue;
    for (const re of STANDALONE_CARRIER_FRAGMENT_REGEXES) {
      if (re.test(cleaned)) return cleaned;
    }
  }
  return null;
}

/**
 * Extrae las intervenciones del usuario/cliente de cualquier payload de webhook Vapi
 * (`transcript` parcial o final, `conversation-update`, `status-update`, `speech-update`).
 */
export function extractUserUtterancesFromVapiMessage(msg: Record<string, any> | null | undefined): string[] {
  if (!msg || typeof msg !== "object") return [];
  const utterances: string[] = [];

  const role = String(msg.role || "").toLowerCase();
  if (typeof msg.transcript === "string" && msg.transcript.trim()) {
    if (!role || role === "user" || role === "customer") {
      utterances.push(msg.transcript.trim());
    }
  }

  const arrays = [msg.conversation, msg.messages, msg.artifact?.messages];
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const r = String(item?.role || "").toLowerCase();
      if (r !== "user" && r !== "customer") continue;
      const text = String(item?.content || item?.message || item?.text || "").trim();
      if (text) utterances.push(text);
    }
  }

  return utterances;
}

export function isVapiStatusVoicemailEvent(msg: Record<string, any> | null | undefined): string | null {
  if (!msg || typeof msg !== "object") return null;
  const msgType = String(msg.type || "").toLowerCase();
  const status = String(msg.status || "").toLowerCase();
  const endedReason = String(msg.endedReason || msg.call?.endedReason || "").toLowerCase();

  if (msgType.includes("voicemail") || msg.voicemailDetected === true || status === "voicemail") {
    return status || msgType || "voicemail-detected";
  }
  if (endedReason && VOICEMAIL_ENDED_REASONS.some((r) => endedReason.includes(r))) {
    return endedReason;
  }
  return null;
}

export function classifyCallVoicemail(params: {
  endedReason?: string | null;
  transcript?: string | null;
  phase?: string | null;
}): { isVoicemail: boolean; capa: string; reason: string | null } {
  const phase = String(params.phase || "").toLowerCase();
  const ended = String(params.endedReason || "").toLowerCase();

  if (phase === "pre_answer_sip_183" || ended.includes("sip-183") || ended.includes("early-media")) {
    return {
      isVoicemail: true,
      capa: "pre_answer_sip_183",
      reason: params.endedReason || "sip-183-early-media-voicemail",
    };
  }

  if (phase === "ring_timeout_before_200ok" || ended.includes("ring-timeout-before-200ok")) {
    return {
      isVoicemail: true,
      capa: "ring_timeout_pre_answer",
      reason: params.endedReason || "ring-timeout-before-200ok",
    };
  }

  if (ended.includes("asterisk-amd")) {
    return {
      isVoicemail: true,
      capa: "pbx_amd_pre_bridge",
      reason: params.endedReason || "asterisk-amd-machine",
    };
  }

  if (VOICEMAIL_ENDED_REASONS.some((r) => ended.includes(r))) {
    return {
      isVoicemail: true,
      capa: "vapi_amd_post_answer",
      reason: params.endedReason || "voicemail-reached",
    };
  }

  const phrase = matchColombianVoicemailPhrase(params.transcript || "");
  if (phrase) {
    return {
      isVoicemail: true,
      capa: "vapi_amd_post_answer",
      reason: `transcript:${phrase}`,
    };
  }

  return { isVoicemail: false, capa: "none", reason: null };
}

export function normalizePhoneE164Co(raw: string): string | null {
  const cleaned = String(raw || "").trim().replaceAll(/\s+/g, "").replaceAll(/[-().]/g, "");
  if (!cleaned) return null;
  if (cleaned.startsWith("+")) return cleaned;
  const digits = cleaned.replaceAll(/\D+/g, "");
  if (digits.length === 10) return `+57${digits}`;
  if (digits.length === 12 && digits.startsWith("57")) return `+${digits}`;
  if (digits.length >= 10) return `+${digits}`;
  return null;
}

export function corsHeaders(req: Request): Record<string, string> {
  return buildFunctionCorsHeaders(req, "POST, OPTIONS");
}

export function jsonResponse(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders(req),
    },
  });
}
