import crypto from "node:crypto";
import { createClient } from "../lib/runtimeCompat.ts";
import {
  corsHeaders,
  jsonResponse,
  normalizePhoneE164Co,
} from "./_shared/voicemailClassifier.ts";
import {
  generateTraceId,
  isValidColombianPhoneE164,
  parseVerifiedClaimsHeader,
} from "../security/securityMiddleware.ts";

/**
 * manual-caller — Edge Function para llamadas manuales de enfermería por SIM 29, 30, 31 y 32.
 *
 * Garantiza llamadas REALES (cero simulación) con dos rutas reales complementarias:
 *   1. Puente OpenVox / Asterisk directo (`/sadi/manual-caller/dial`) si está activo en el VPS
 *      (enlazando la extensión/teléfono de la enfermera con el paciente por el puerto SIM exacto).
 *   2. Salida real inmediata por Vapi BYO-SIP sobre la troncal Issabel/OpenVox usando el
 *      `phoneNumberId` real del puerto SIM elegido (29: +573206130033, 30: +573202815056,
 *      y 31/32 configurables desde la misma interfaz):
 *      - Modo `transfer_to_nurse`: timbra al paciente desde el puerto SIM 29..32 y transfiere
 *        inmediatamente al teléfono de la enfermera (voz 100% humana libre).
 *      - Modo `live_guided`: timbra al paciente desde el puerto SIM 29..32 y entrega
 *        `controlUrl` + `listenUrl` en tiempo real para que la enfermera dirija libremente
 *        la conversación en vivo (hablar/dictar mensaje, transferir a su celular o colgar).
 */

const MANUAL_CALLER_PORTS = [13, 30, 31, 32] as const;
const DEFAULT_VAPI_CREDENTIAL_ID = "bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_PORT_CONFIG: Record<number, { label: string; callerNumber: string | null; vapiPhoneNumberId: string | null }> = {
  13: {
    label: "Puerto 13 · Caller Enfermería 1",
    callerNumber: "+573106783338",
    vapiPhoneNumberId: "3e836f48-6110-410d-a340-fd625598b324",
  },
  30: {
    label: "Puerto 30 · Caller Enfermería 2",
    callerNumber: "+573202815056",
    vapiPhoneNumberId: "2378a0ad-b133-42ea-ac04-59f49446035b",
  },
  31: {
    label: "Puerto 31 · Caller Enfermería 3",
    callerNumber: null,
    vapiPhoneNumberId: null,
  },
  32: {
    label: "Puerto 32 · Caller Enfermería 4",
    callerNumber: null,
    vapiPhoneNumberId: null,
  },
};

const safeUuid = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  return UUID_REGEX.test(s) ? s : null;
};

const requireEnv = (key: string) => {
  const v = Deno.env.get(key);
  if (!v) throw new Error(`Missing env: ${key}`);
  return v;
};

/**
 * Genera credenciales TURN/TURNS efímeras HMAC-SHA1 compatibles con coturn `use-auth-secret`
 * (sin exponer jamás el secreto estático al navegador).
 */
function buildWebRtcIceServers(identityLabel: string) {
  const turnSecret = (Deno.env.get("SADI_TURN_SECRET") || "").trim();
  const turnHost = (Deno.env.get("SADI_TURN_HOST") || "openvox.apropiatic.com.co").trim();
  const turnPort = Number(Deno.env.get("SADI_TURN_PORT") || "3478") || 3478;
  const turnsPort = Number(Deno.env.get("SADI_TURNS_PORT") || "5349") || 5349;
  const ttlSec = Math.max(600, Math.min(86400, Number(Deno.env.get("SADI_TURN_TTL_SECONDS") || "43200") || 43200));

  const stunServers = [
    ...(turnSecret ? [`stun:${turnHost}:${turnPort}`] : []),
    "stun:stun.l.google.com:19302",
    "stun:stun1.l.google.com:19302",
  ];

  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = stunServers.map(
    (u) => ({ urls: u }),
  );

  let turnExpiresAt: string | null = null;
  if (turnSecret && turnHost) {
    const expiresUnix = Math.floor(Date.now() / 1000) + ttlSec;
    const safeTag = String(identityLabel || "sadi-caller").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32) || "sadi-caller";
    const username = `${expiresUnix}:${safeTag}`;
    const credential = crypto.createHmac("sha1", turnSecret).update(username).digest("base64");
    turnExpiresAt = new Date(expiresUnix * 1000).toISOString();

    iceServers.push({
      urls: [
        `turn:${turnHost}:${turnPort}?transport=udp`,
        `turn:${turnHost}:${turnPort}?transport=tcp`,
        `turns:${turnHost}:${turnsPort}?transport=tcp`,
      ],
      username,
      credential,
    });
  }

  return {
    turnEnabled: Boolean(turnSecret && turnHost),
    turnExpiresAt,
    stunServers,
    iceServers,
  };
}

async function loadManualPorts(supabaseAdmin: ReturnType<typeof createClient>) {
  const portMap = new Map<number, Record<string, unknown>>();
  for (const p of MANUAL_CALLER_PORTS) {
    portMap.set(p, {
      port_number: p,
      label: DEFAULT_PORT_CONFIG[p].label,
      role: "manual_caller",
      caller_number: DEFAULT_PORT_CONFIG[p].callerNumber,
      vapi_phone_number_id: DEFAULT_PORT_CONFIG[p].vapiPhoneNumberId,
      vapi_credential_id: DEFAULT_VAPI_CREDENTIAL_ID,
      sip_dial_prefix: String(p),
      is_active: true,
      busy: false,
      active_call_id: null,
      active_doctor_name: null,
      active_patient_name: null,
    });
  }

  try {
    const { data, error } = await supabaseAdmin
      .from("manual_caller_ports")
      .select("*")
      .in("port_number", [...MANUAL_CALLER_PORTS])
      .order("port_number", { ascending: true });
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const pNum = Number(row.port_number);
        if (!portMap.has(pNum)) continue;
        const base = portMap.get(pNum)!;
        // Auto-liberar candados atascados con > 15 minutos
        const lastAt = row.updated_at ? Date.parse(String(row.updated_at)) : 0;
        const staleLock = Boolean(row.busy) && lastAt > 0 && Date.now() - lastAt > 15 * 60 * 1000;
        portMap.set(pNum, {
          ...base,
          ...row,
          caller_number: row.caller_number || base.caller_number,
          vapi_phone_number_id: row.vapi_phone_number_id || base.vapi_phone_number_id,
          busy: staleLock ? false : Boolean(row.busy),
        });
      }
    }
  } catch { /* tabla aún no creada: usar configuración por defecto */ }

  // Enriquecer en vivo desde Vapi para descubrir si ya registraron Puerto 31 o 32 en la cuenta
  const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY") || "";
  if (vapiKey) {
    try {
      const resp = await fetch("https://api.vapi.ai/phone-number", {
        headers: { Authorization: `Bearer ${vapiKey}` },
      });
      if (resp.ok) {
        const list = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
        for (const item of list) {
          const name = String(item?.name || "");
          const match = name.match(/puerto\s*(13|30|31|32)\b/i);
          if (!match) continue;
          const pNum = Number(match[1]);
          const cur = portMap.get(pNum);
          if (!cur) continue;
          cur.vapi_phone_number_id = String(item.id || cur.vapi_phone_number_id || "");
          cur.caller_number = String(item.number || cur.caller_number || "");
          cur.vapi_status = String(item.status || "active");
        }
      }
    } catch { /* best-effort */ }
  }

  // Consultar telemetría viva del puente OpenVox si está disponible
  const bridgeUrl = (Deno.env.get("OPENVOX_BRIDGE_URL") || Deno.env.get("ASTERISK_ARI_URL") || "").trim().replace(/\/$/, "");
  const bridgeSecret = Deno.env.get("ASTERISK_BRIDGE_SECRET") || "";
  let bridgeReachable = false;
  if (bridgeUrl) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
      const bRes = await fetch(`${bridgeUrl}/sadi/manual-caller/ports`, {
        headers: bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {},
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (bRes.ok) {
        bridgeReachable = true;
        const bJson = (await bRes.json().catch(() => ({}))) as Record<string, any>;
        const bPorts = Array.isArray(bJson?.ports) ? bJson.ports : [];
        for (const bp of bPorts) {
          const pNum = Number(bp.port || bp.port_number);
          const cur = portMap.get(pNum);
          if (!cur) continue;
          cur.bridge_ready = Boolean(bp.ready ?? true);
          cur.bridge_registered = Boolean(bp.registered ?? true);
          cur.rssi = bp.rssi ?? null;
          cur.operator_name = bp.operator || cur.operator_name || null;
          if (bp.busy === true) cur.busy = true;
        }
      }
    } catch { /* puente sin endpoint manual o inaccesible; usar Vapi SIP */ }
  }

  const webrtcConfigured = Boolean((Deno.env.get("SADI_WEBRTC_SIP_SECRET") || "").trim());

  return {
    bridgeReachable,
    webrtcReady: webrtcConfigured,
    ports: MANUAL_CALLER_PORTS.map((p) => {
      const row = portMap.get(p)!;
      const hasVapi = Boolean(row.vapi_phone_number_id);
      const hasBridge = Boolean(row.bridge_ready);
      return {
        ...row,
        sip_username: `caller${p}`,
        sip_dial_prefix: `9${p}`,
        webrtc_ready: webrtcConfigured,
        ready: webrtcConfigured || hasVapi || hasBridge,
        transport_mode: webrtcConfigured
          ? "webrtc_softphone_openvox"
          : hasBridge && hasVapi
            ? "bridge_and_vapi"
            : hasVapi
              ? "vapi_issabel_sip"
              : hasBridge
                ? "openvox_bridge"
                : "needs_sim_number",
      };
    }),
  };
}

async function tryBridgeDial(payload: {
  port: number;
  patientPhone: string;
  nursePhone: string | null;
  patientName: string;
  doctorName: string;
}) {
  const bridgeUrl = (Deno.env.get("OPENVOX_BRIDGE_URL") || Deno.env.get("ASTERISK_ARI_URL") || "").trim().replace(/\/$/, "");
  const bridgeSecret = Deno.env.get("ASTERISK_BRIDGE_SECRET") || "";
  if (!bridgeUrl) return { attempted: false, ok: false, reason: "OPENVOX_BRIDGE_URL no configurado" };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6500);
    const res = await fetch(`${bridgeUrl}/sadi/manual-caller/dial`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok && data?.ok) {
      return { attempted: true, ok: true, data };
    }
    return {
      attempted: true,
      ok: false,
      status: res.status,
      reason: String(data?.error || `HTTP ${res.status}`),
    };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      reason: err instanceof Error ? err.message : "Puente OpenVox no respondió",
    };
  }
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders(req) });
  if (req.method !== "POST") return jsonResponse(req, 405, { ok: false, error: "Method not allowed" });

  try {
    // BAC-003: Requiere claims verificados criptográficamente
    const claims = parseVerifiedClaimsHeader(req);
    if (!claims?.sub) {
      return jsonResponse(req, 401, { ok: false, error: "Sesión inválida o expirada." });
    }

    const supabaseAdmin = createClient();

    const body = (await req.json().catch(() => ({}))) as Record<string, any>;
    const action = String(body.action || "ports").trim().toLowerCase();

    if (claims.appRole !== "super_admin" && claims.hospital_id) {
      body.hospitalId = String(claims.hospital_id);
    }
    if (claims.appRole === "doctor" && claims.doctor_id) {
      body.doctorId = String(claims.doctor_id);
    }
    if ((action === "dial" || action === "start_call" || action === "call") && body.patientPhone) {
      const normalizedCo = normalizePhoneE164Co(String(body.patientPhone));
      if (!normalizedCo || !isValidColombianPhoneE164(normalizedCo)) {
        return jsonResponse(req, 400, { ok: false, error: "Solo se permiten líneas telefónicas de Colombia (+57)." });
      }
    }

    // =========================================================================
    // 1. LISTAR ESTADO REAL DE LOS PUERTOS CALLER 29, 30, 31 Y 32
    // =========================================================================
    if (action === "ports") {
      const info = await loadManualPorts(supabaseAdmin);
      return jsonResponse(req, 200, { ok: true, ...info });
    }

    // =========================================================================
    // 1B. CONFIGURACIÓN Y CREDENCIALES DEL SOFTPHONE VIRTUAL WEBRTC (SIM 29-32)
    // =========================================================================
    if (action === "webrtc_config") {
      const sipSecret = (Deno.env.get("SADI_WEBRTC_SIP_SECRET") || "").trim();
      if (!sipSecret) {
        return jsonResponse(req, 503, {
          ok: false,
          error: "El servidor WebRTC Softphone aún no tiene SADI_WEBRTC_SIP_SECRET configurado.",
        });
      }
      const wssUrl = (Deno.env.get("SADI_WEBRTC_WSS_URL") || "wss://openvox.apropiatic.com.co/ws-sip").trim();
      const sipDomain = (Deno.env.get("SADI_WEBRTC_SIP_DOMAIN") || "openvox.apropiatic.com.co").trim();
      const requestedPort = body.port ? Number(body.port) : null;
      const info = await loadManualPorts(supabaseAdmin);

      let chosen = requestedPort && MANUAL_CALLER_PORTS.includes(requestedPort as any)
        ? info.ports.find((p: any) => Number(p.port_number) === requestedPort)
        : info.ports.find((p: any) => !p.busy) || info.ports[0];

      if (!chosen) chosen = info.ports[0];
      const portNum = Number(chosen.port_number);
      const iceBundle = buildWebRtcIceServers(`caller${portNum}-${String(claims.sub).slice(0, 8)}`);

      return jsonResponse(req, 200, {
        ok: true,
        webrtcReady: true,
        wssUrl,
        sipDomain,
        portNumber: portNum,
        username: `caller${portNum}`,
        password: sipSecret,
        dialPrefix: `9${portNum}`,
        callerNumber: chosen.caller_number || null,
        displayName: String(body.doctorName || `Auxiliar SADI (SIM ${portNum})`).trim(),
        turnEnabled: iceBundle.turnEnabled,
        turnExpiresAt: iceBundle.turnExpiresAt,
        stunServers: iceBundle.stunServers,
        iceServers: iceBundle.iceServers,
        ports: info.ports,
        bridgeReachable: info.bridgeReachable,
      });
    }

    // =========================================================================
    // 1C. REGISTRAR INICIO DE LLAMADA WEBRTC DESDE PC (BLOQUEAR PUERTO SIM)
    // =========================================================================
    if (action === "webrtc_start_call") {
      const portNum = Number(body.port || body.simPort || 13);
      if (!MANUAL_CALLER_PORTS.includes(portNum as any)) {
        return jsonResponse(req, 400, {
          ok: false,
          error: `Puerto ${portNum} no autorizado. Solo puertos SIM 13, 30, 31 y 32.`,
        });
      }
      const rawPhone = String(body.patientPhone || body.phoneNumber || "").trim();
      const isEchoTest = rawPhone === "*43";
      const normalizedE164 = isEchoTest ? "*43" : normalizePhoneE164Co(rawPhone);
      if (!normalizedE164) {
        return jsonResponse(req, 400, {
          ok: false,
          error: "Número telefónico inválido. Usa 10 dígitos de celular (ej. 3232052148) o fijo con indicativo.",
        });
      }

      if (isEchoTest) {
        return jsonResponse(req, 200, {
          ok: true,
          isEchoTest: true,
          simPort: portNum,
          dialTarget: "*43",
          manualCallId: null,
        });
      }

      const ownPortCaller = DEFAULT_PORT_CONFIG[portNum]?.callerNumber || null;
      if (ownPortCaller && normalizedE164 === ownPortCaller) {
        return jsonResponse(req, 400, {
          ok: false,
          error: `No puedes llamar al mismo número de la SIM del Puerto ${portNum} (${ownPortCaller}) desde ese mismo puerto. Marca el número del paciente o cambia de puerto SIM.`,
        });
      }

      const localDigits = normalizedE164.replace(/^\+57/, "").replace(/\D/g, "");
      const dialTarget = `9${portNum}${localDigits}`;
      const nowIso = new Date().toISOString();
      const patientName = String(body.patientName || "Paciente").trim();
      const doctorName = String(body.doctorName || "Auxiliar de Enfermería").trim();
      const patientId = safeUuid(body.patientId);
      const doctorId = safeUuid(body.doctorId);
      const hospitalId = safeUuid(body.hospitalId);
      const sourceEscalationId = safeUuid(body.sourceEscalationId);

      // Bloquear puerto SIM en PostgreSQL mientras la llamada esté activa
      await supabaseAdmin
        .from("manual_caller_ports")
        .upsert({
          port_number: portNum,
          label: DEFAULT_PORT_CONFIG[portNum].label,
          role: "manual_caller",
          caller_number: DEFAULT_PORT_CONFIG[portNum].callerNumber,
          sip_dial_prefix: `9${portNum}`,
          is_active: true,
          busy: true,
          active_doctor_id: doctorId,
          active_doctor_name: doctorName,
          active_patient_name: patientName,
          last_call_at: nowIso,
          updated_at: nowIso,
        } as any)
        .catch(() => null);

      let manualCallId: string | null = null;
      try {
        const { data: ins } = await supabaseAdmin
          .from("manual_nurse_calls")
          .insert({
            hospital_id: hospitalId,
            patient_id: patientId,
            patient_name: patientName,
            patient_document: String(body.patientDocument || "").trim() || null,
            patient_phone: normalizedE164,
            doctor_id: doctorId,
            doctor_name: doctorName,
            sim_port: portNum,
            caller_number: DEFAULT_PORT_CONFIG[portNum].callerNumber,
            nurse_phone: "WebRTC Softphone PC",
            route_used: "webrtc_softphone",
            status: "in_call",
            source_escalation_id: sourceEscalationId,
            started_at: nowIso,
            updated_at: nowIso,
          } as any)
          .select("id")
          .single();
        manualCallId = ins?.id ? String(ins.id) : null;
      } catch { /* best-effort */ }

      return jsonResponse(req, 200, {
        ok: true,
        simPort: portNum,
        callerNumber: DEFAULT_PORT_CONFIG[portNum].callerNumber,
        patientPhone: normalizedE164,
        dialTarget,
        manualCallId,
        mode: "webrtc_softphone",
      });
    }

    // =========================================================================
    // 1D. LIBERAR PUERTO SIM AL COLGAR LLAMADA WEBRTC (SIN ESPERAR NOTAS)
    // =========================================================================
    if (action === "webrtc_release_port") {
      const portNum = Number(body.port || body.simPort || 0);
      const callRecordId = safeUuid(body.callRecordId);
      const durationSeconds = Math.max(0, Number(body.durationSeconds || 0));
      const nowIso = new Date().toISOString();

      if (MANUAL_CALLER_PORTS.includes(portNum as any)) {
        await supabaseAdmin
          .from("manual_caller_ports")
          .update({
            busy: false,
            active_call_id: null,
            active_doctor_id: null,
            active_doctor_name: null,
            active_patient_name: null,
            updated_at: nowIso,
          } as any)
          .eq("port_number", portNum)
          .catch(() => null);
      }

      if (callRecordId) {
        await supabaseAdmin
          .from("manual_nurse_calls")
          .update({
            status: "ended",
            duration_seconds: durationSeconds,
            ended_at: nowIso,
            updated_at: nowIso,
          } as any)
          .eq("id", callRecordId)
          .catch(() => null);
      }

      return jsonResponse(req, 200, { ok: true, releasedPort: portNum });
    }

    // =========================================================================
    // 2. CONFIGURAR / REGISTRAR NÚMERO SIM PARA PUERTO 13, 30, 31 O 32
    // =========================================================================
    if (action === "configure_port") {
      const portNum = Number(body.portNumber || body.port);
      if (!MANUAL_CALLER_PORTS.includes(portNum as any)) {
        return jsonResponse(req, 400, { ok: false, error: "Solo se permiten los puertos Caller manuales 13, 30, 31 y 32." });
      }
      const callerPhone = normalizePhoneE164Co(String(body.callerNumber || ""));
      if (!callerPhone) {
        return jsonResponse(req, 400, { ok: false, error: "Número de SIM inválido. Usa formato +573XXXXXXXXX o 10 dígitos." });
      }

      let vapiPhoneNumberId = String(body.vapiPhoneNumberId || "").trim() || null;
      const registerInVapi = body.registerInVapi !== false;
      const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY") || "";

      if (registerInVapi && !vapiPhoneNumberId && vapiKey) {
        // Verificar primero si ya existe en Vapi con ese número
        const listResp = await fetch("https://api.vapi.ai/phone-number", {
          headers: { Authorization: `Bearer ${vapiKey}` },
        });
        if (listResp.ok) {
          const existingList = (await listResp.json().catch(() => [])) as Array<Record<string, any>>;
          const found = existingList.find((n) => String(n?.number || "") === callerPhone);
          if (found?.id) {
            vapiPhoneNumberId = String(found.id);
          }
        }
        if (!vapiPhoneNumberId) {
          const createResp = await fetch("https://api.vapi.ai/phone-number", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${vapiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              provider: "byo-phone-number",
              number: callerPhone,
              name: `Puerto ${portNum} (${callerPhone.replace(/^\+57/, "")})`,
              credentialId: DEFAULT_VAPI_CREDENTIAL_ID,
              numberE164CheckEnabled: true,
            }),
          });
          const created = (await createResp.json().catch(() => ({}))) as Record<string, any>;
          if (createResp.ok && created?.id) {
            vapiPhoneNumberId = String(created.id);
          } else {
            return jsonResponse(req, 502, {
              ok: false,
              error: `No se pudo registrar el Puerto ${portNum} (${callerPhone}) en Vapi: ${created?.message || createResp.status}`,
            });
          }
        }
      }

      await supabaseAdmin.from("manual_caller_ports").upsert({
        port_number: portNum,
        label: DEFAULT_PORT_CONFIG[portNum].label,
        role: "manual_caller",
        caller_number: callerPhone,
        vapi_phone_number_id: vapiPhoneNumberId,
        sip_dial_prefix: String(portNum),
        is_active: true,
        updated_at: new Date().toISOString(),
      } as any);

      return jsonResponse(req, 200, {
        ok: true,
        portNumber: portNum,
        callerNumber: callerPhone,
        vapiPhoneNumberId,
      });
    }

    // =========================================================================
    // 3. REALIZAR LLAMADA MANUAL REAL POR SIM 29, 30, 31 O 32
    // =========================================================================
    if (action === "dial") {
      const patientPhone = normalizePhoneE164Co(String(body.patientPhone || body.phoneNumber || ""));
      if (!patientPhone) {
        return jsonResponse(req, 400, { ok: false, error: "El paciente no tiene un número de teléfono válido." });
      }
      const nursePhoneRaw = String(body.nursePhone || "").trim();
      const nursePhone = nursePhoneRaw ? normalizePhoneE164Co(nursePhoneRaw) : null;
      const callMode = String(body.callMode || (nursePhone ? "transfer_to_nurse" : "live_guided")).trim();
      const requestedPort = body.port ? Number(body.port) : null;

      if (requestedPort !== null && !MANUAL_CALLER_PORTS.includes(requestedPort as any)) {
        return jsonResponse(req, 400, {
          ok: false,
          error: `Puerto ${requestedPort} no autorizado. Las llamadas manuales de enfermería solo usan los puertos SIM 13, 30, 31 y 32.`,
        });
      }

      const { ports, bridgeReachable } = await loadManualPorts(supabaseAdmin);

      // Seleccionar puerto (el pedido o el primer libre listo en 13, 30..32)
      let chosen = requestedPort
        ? ports.find((p: any) => Number(p.port_number) === requestedPort)
        : ports.find((p: any) => !p.busy && p.ready) || ports.find((p: any) => p.ready);

      if (!chosen) {
        return jsonResponse(req, 409, {
          ok: false,
          error: "No hay ningún puerto Caller disponible en los puertos SIM 13, 30–32.",
        });
      }

      if (chosen.busy && requestedPort) {
        return jsonResponse(req, 409, {
          ok: false,
          error: `El Puerto ${chosen.port_number} está actualmente en llamada (${chosen.active_doctor_name || "otra enfermera"}). Elige otro puerto (13, 30, 31 o 32) o espera a que finalice.`,
        });
      }

      const portNum = Number(chosen.port_number);
      const patientName = String(body.patientName || "Paciente").trim();
      const doctorName = String(body.doctorName || "Enfermería SADI").trim();
      const hospitalName = String(body.hospitalName || "su institución de salud").trim();
      const customGreeting = String(body.customGreeting || "").trim();
      const patientId = safeUuid(body.patientId);
      const doctorId = safeUuid(body.doctorId);
      const hospitalId = safeUuid(body.hospitalId);
      const sourceEscalationId = safeUuid(body.sourceEscalationId);

      // Ruta 1: Intentar puente OpenVox / Asterisk directo si está alcanzable y hay teléfono/extensión de enfermera
      let bridgeAttempt: Record<string, any> = { attempted: false, ok: false };
      if (bridgeReachable && (nursePhone || body.nurseSipExtension) && body.preferBridge !== false) {
        bridgeAttempt = await tryBridgeDial({
          port: portNum,
          patientPhone,
          nursePhone: String(body.nurseSipExtension || nursePhone || ""),
          patientName,
          doctorName,
        });
      }

      let routeUsed = "";
      let externalCallId: string | null = null;
      let controlUrl: string | null = null;
      let listenUrl: string | null = null;
      let callStatus = "ringing_patient";
      let providerDiagnostics: Record<string, unknown> = {};

      if (bridgeAttempt.ok) {
        routeUsed = "openvox_direct_bridge";
        externalCallId = String(bridgeAttempt.data?.callId || `ovx-p${portNum}-${Date.now()}`);
        callStatus = "ringing_nurse";
        providerDiagnostics = bridgeAttempt.data || {};
      } else {
        // Ruta 2: Salida REAL inmediata por Vapi BYO-SIP en la SIM del puerto 29, 30, 31 o 32
        const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY") || "";
        const phoneNumberId = String(chosen.vapi_phone_number_id || "").trim();

        if (!vapiKey) {
          return jsonResponse(req, 503, {
            ok: false,
            error: "Falta VAPI_PRIVATE_KEY en el Núcleo SADI y el puente OpenVox directo no respondió.",
            bridgeAttempt,
          });
        }

        if (!phoneNumberId) {
          return jsonResponse(req, 422, {
            ok: false,
            code: "PORT_NOT_REGISTERED_IN_VAPI",
            portNumber: portNum,
            error: `El Puerto ${portNum} aún no tiene su número SIM registrado en Vapi (y el puente Asterisk directo no respondió: ${bridgeAttempt.reason || "sin endpoint"}). Registra el número de la SIM del Puerto ${portNum} o selecciona Puerto 13 (+573106783338) o Puerto 30 (+573202815056).`,
          });
        }

        const firstName = patientName.split(/\s+/)[0] || patientName;
        const shouldTransfer = callMode === "transfer_to_nurse" && Boolean(nursePhone);

        const firstMessage = customGreeting
          ? customGreeting
          : shouldTransfer
            ? `Hola ${firstName}, le llamamos de ${hospitalName}. Por favor no cuelgue, le comunico de inmediato con ${doctorName}.`
            : `Hola ${firstName}, le habla el equipo de enfermería de ${hospitalName} con ${doctorName}. ¿Cómo se encuentra hoy?`;

        const systemPrompt = shouldTransfer
          ? `Eres únicamente el enlace telefónico de ${hospitalName}. NO hagas encuestas ni entrevistas clínicas. En cuanto el paciente responda o diga "aló/hola/sí", ejecuta INMEDIATAMENTE la herramienta transferCall hacia ${nursePhone} sin hacer preguntas adicionales para conectar a ${doctorName} con el paciente ${patientName}.`
          : `Eres el puente de voz en vivo operado manualmente por ${doctorName} (${hospitalName}) llamando al paciente ${patientName} por la línea SIM del Puerto ${portNum}. Esta es una llamada guiada libremente por la enfermera desde su consola de control. Mantén respuestas ultra breves y corteses solo si el paciente pregunta si siguen ahí, y prioriza siempre los mensajes dictados en vivo por la enfermera. Si la enfermera solicita transferir, usa transferCall.`;

        const transientAssistant: Record<string, unknown> = {
          name: `SADI Caller Manual P${portNum}`,
          firstMessage,
          firstMessageMode: "assistant-speaks-first",
          transcriber: {
            provider: "deepgram",
            model: "nova-2",
            language: "es",
          },
          model: {
            provider: "openai",
            model: "gpt-4o-mini",
            temperature: 0.2,
            messages: [{ role: "system", content: systemPrompt }],
            ...(nursePhone
              ? {
                  tools: [
                    {
                      type: "transferCall",
                      destinations: [
                        {
                          type: "number",
                          number: nursePhone,
                          message: `Conectando con ${doctorName}.`,
                          transferPlan: {
                            mode: "blind-transfer",
                          },
                        },
                      ],
                    },
                  ],
                }
              : {}),
          },
          voice: {
            provider: "11labs",
            voiceId: String(Deno.env.get("SADI_VOICE_ID") || "bnes5tb6xZ5GxqUjhUSq").trim(),
            model: "eleven_turbo_v2_5",
            language: "es",
          },
          monitorPlan: {
            listenEnabled: true,
            controlEnabled: true,
          },
          voicemailDetection: { enabled: false },
          silenceTimeoutSeconds: 45,
          maxDurationSeconds: 600,
        };

        const vapiResp = await fetch("https://api.vapi.ai/call", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${vapiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            phoneNumberId,
            customer: {
              number: patientPhone,
              name: patientName,
            },
            assistant: transientAssistant,
            metadata: {
              sadiManualCaller: true,
              simPort: portNum,
              callerNumber: chosen.caller_number,
              hospitalId,
              doctorId,
              doctorName,
              patientId,
              patientName,
              nursePhone,
              sourceEscalationId,
              callMode,
            },
          }),
        });

        const vapiData = (await vapiResp.json().catch(() => ({}))) as Record<string, any>;
        if (!vapiResp.ok || !vapiData?.id) {
          return jsonResponse(req, vapiResp.status || 502, {
            ok: false,
            portNumber: portNum,
            error: vapiData?.message || vapiData?.error || `Error iniciando llamada real por Puerto ${portNum} (HTTP ${vapiResp.status})`,
            details: vapiData,
          });
        }

        routeUsed = shouldTransfer ? "vapi_port_transfer_to_nurse" : "vapi_port_live_guided";
        externalCallId = String(vapiData.id);
        controlUrl = vapiData?.monitor?.controlUrl ? String(vapiData.monitor.controlUrl) : null;
        listenUrl = vapiData?.monitor?.listenUrl ? String(vapiData.monitor.listenUrl) : null;
        callStatus = "ringing_patient";
        providerDiagnostics = {
          vapiCallId: externalCallId,
          vapiStatus: vapiData.status,
          phoneNumberId,
          callerNumber: chosen.caller_number,
        };
      }

      // Registrar llamada real en `manual_nurse_calls` y marcar puerto ocupado
      const nowIso = new Date().toISOString();
      let dbCallId: string | null = null;
      try {
        const { data: inserted } = await supabaseAdmin
          .from("manual_nurse_calls")
          .insert({
            hospital_id: hospitalId,
            doctor_id: doctorId,
            doctor_name: doctorName,
            nurse_phone: nursePhone,
            patient_id: patientId,
            patient_name: patientName,
            patient_document: String(body.patientDocument || "").trim() || null,
            patient_phone: patientPhone,
            sim_port: portNum,
            caller_number: chosen.caller_number ? String(chosen.caller_number) : null,
            route_used: routeUsed,
            external_call_id: externalCallId,
            control_url: controlUrl,
            listen_url: listenUrl,
            source_escalation_id: sourceEscalationId,
            status: callStatus,
            started_at: nowIso,
            updated_at: nowIso,
          } as any)
          .select("id")
          .maybeSingle();
        dbCallId = (inserted as any)?.id || null;
      } catch { /* best-effort si migración aún no se ejecuta */ }

      try {
        await supabaseAdmin
          .from("manual_caller_ports")
          .update({
            busy: true,
            active_call_id: externalCallId,
            active_doctor_id: doctorId,
            active_doctor_name: doctorName,
            active_patient_name: patientName,
            last_call_at: nowIso,
            updated_at: nowIso,
          } as any)
          .eq("port_number", portNum);
      } catch { /* best-effort */ }

      if (sourceEscalationId) {
        try {
          await supabaseAdmin
            .from("res3280_unanswered_call_escalations")
            .update({ status: "en_llamada", updated_at: nowIso } as any)
            .eq("id", sourceEscalationId);
        } catch { /* best-effort */ }
      }

      return jsonResponse(req, 200, {
        ok: true,
        callRecordId: dbCallId,
        externalCallId,
        simPort: portNum,
        callerNumber: chosen.caller_number || null,
        patientPhone,
        nursePhone,
        routeUsed,
        status: callStatus,
        controlUrl,
        listenUrl,
        diagnostics: providerDiagnostics,
      });
    }

    // =========================================================================
    // 4. CONSULTAR ESTADO EN VIVO DE LA LLAMADA MANUAL
    // =========================================================================
    if (action === "status") {
      const externalCallId = String(body.externalCallId || body.callId || "").trim();
      const portNum = Number(body.simPort || body.port || 0);
      const callRecordId = safeUuid(body.callRecordId);
      if (!externalCallId) {
        return jsonResponse(req, 400, { ok: false, error: "externalCallId requerido" });
      }

      // Caso llamada Vapi
      const isBridgeCall = externalCallId.startsWith("ovx-") || externalCallId.startsWith("manual-p");
      if (!isBridgeCall) {
        const vapiKey = Deno.env.get("VAPI_PRIVATE_KEY") || Deno.env.get("VAPI_API_KEY") || "";
        if (!vapiKey) return jsonResponse(req, 503, { ok: false, error: "Falta VAPI_PRIVATE_KEY" });

        const resp = await fetch(`https://api.vapi.ai/call/${encodeURIComponent(externalCallId)}`, {
          headers: { Authorization: `Bearer ${vapiKey}` },
        });
        const v = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok) {
          return jsonResponse(req, resp.status, { ok: false, error: v?.message || "No se pudo consultar llamada" });
        }

        const rawStatus = String(v.status || "queued").toLowerCase();
        const endedReason = String(v.endedReason || "");
        const startedMs = v.startedAt ? Date.parse(String(v.startedAt)) : NaN;
        const endedMs = v.endedAt ? Date.parse(String(v.endedAt)) : NaN;
        const durationSec = Number.isFinite(startedMs) && Number.isFinite(endedMs) && endedMs > startedMs
          ? Math.round((endedMs - startedMs) / 1000)
          : Number(v.durationSeconds || 0);

        const mappedStatus =
          rawStatus === "in-progress" || rawStatus === "forwarding"
            ? "in_call"
            : rawStatus === "ended"
              ? "ended"
              : "ringing_patient";

        const controlUrl = v?.monitor?.controlUrl ? String(v.monitor.controlUrl) : null;
        const listenUrl = v?.monitor?.listenUrl ? String(v.monitor.listenUrl) : null;

        if (mappedStatus === "ended") {
          const nowIso = new Date().toISOString();
          if (callRecordId) {
            await supabaseAdmin
              .from("manual_nurse_calls")
              .update({ status: "ended", duration_seconds: durationSec, ended_at: nowIso, updated_at: nowIso } as any)
              .eq("id", callRecordId)
              .catch(() => null);
          }
          if (MANUAL_CALLER_PORTS.includes(portNum as any)) {
            await supabaseAdmin
              .from("manual_caller_ports")
              .update({ busy: false, active_call_id: null, active_doctor_name: null, active_patient_name: null, updated_at: nowIso } as any)
              .eq("port_number", portNum)
              .catch(() => null);
          }
        }

        return jsonResponse(req, 200, {
          ok: true,
          status: mappedStatus,
          rawStatus,
          endedReason,
          durationSeconds: durationSec,
          controlUrl,
          listenUrl,
          transcript: String(v.transcript || v?.artifact?.transcript || ""),
        });
      }

      // Caso llamada por puente OpenVox directo
      const bridgeUrl = (Deno.env.get("OPENVOX_BRIDGE_URL") || Deno.env.get("ASTERISK_ARI_URL") || "").trim().replace(/\/$/, "");
      const bridgeSecret = Deno.env.get("ASTERISK_BRIDGE_SECRET") || "";
      if (bridgeUrl) {
        try {
          const bRes = await fetch(`${bridgeUrl}/sadi/manual-caller/status`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
            },
            body: JSON.stringify({ callId: externalCallId }),
          });
          const bData = (await bRes.json().catch(() => ({}))) as Record<string, any>;
          if (bData?.status === "ended" && MANUAL_CALLER_PORTS.includes(portNum as any)) {
            await supabaseAdmin
              .from("manual_caller_ports")
              .update({ busy: false, active_call_id: null, active_doctor_name: null, active_patient_name: null, updated_at: new Date().toISOString() } as any)
              .eq("port_number", portNum)
              .catch(() => null);
          }
          return jsonResponse(req, 200, { ok: true, ...bData });
        } catch { /* fallthrough */ }
      }
      return jsonResponse(req, 200, { ok: true, status: "in_call", durationSeconds: 0 });
    }

    // =========================================================================
    // 5. CONTROL EN VIVO DE LA ENFERMERA (HABLAR / TRANSFERIR / COLGAR)
    // =========================================================================
    if (action === "control") {
      const command = String(body.command || "").trim().toLowerCase(); // 'say' | 'transfer' | 'end-call' | 'mute' | 'unmute'
      const controlUrl = String(body.controlUrl || "").trim();
      const externalCallId = String(body.externalCallId || "").trim();
      const portNum = Number(body.simPort || body.port || 0);

      // Si es llamada puente OpenVox directo y pide colgar
      const isBridgeCall = externalCallId.startsWith("ovx-") || externalCallId.startsWith("manual-p");
      if (isBridgeCall && command === "end-call") {
        const bridgeUrl = (Deno.env.get("OPENVOX_BRIDGE_URL") || Deno.env.get("ASTERISK_ARI_URL") || "").trim().replace(/\/$/, "");
        const bridgeSecret = Deno.env.get("ASTERISK_BRIDGE_SECRET") || "";
        if (bridgeUrl) {
          await fetch(`${bridgeUrl}/sadi/manual-caller/hangup`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
            },
            body: JSON.stringify({ callId: externalCallId, port: portNum }),
          }).catch(() => null);
        }
        if (MANUAL_CALLER_PORTS.includes(portNum as any)) {
          await supabaseAdmin
            .from("manual_caller_ports")
            .update({ busy: false, active_call_id: null, active_doctor_name: null, active_patient_name: null, updated_at: new Date().toISOString() } as any)
            .eq("port_number", portNum)
            .catch(() => null);
        }
        return jsonResponse(req, 200, { ok: true, command: "end-call" });
      }

      if (!controlUrl) {
        return jsonResponse(req, 400, { ok: false, error: "controlUrl no disponible aún para esta llamada." });
      }

      let vapiCmdBody: Record<string, unknown> | null = null;
      if (command === "say") {
        const text = String(body.message || "").trim();
        if (!text) return jsonResponse(req, 400, { ok: false, error: "Mensaje vacío" });
        vapiCmdBody = { type: "say", content: text, endCallAfterSpoken: false };
      } else if (command === "transfer") {
        const dest = normalizePhoneE164Co(String(body.destinationPhone || body.nursePhone || ""));
        if (!dest) return jsonResponse(req, 400, { ok: false, error: "Teléfono destino de transferencia inválido" });
        vapiCmdBody = {
          type: "transfer",
          destination: { type: "number", number: dest },
          content: String(body.announcement || "Le transfiero de inmediato con su enfermera."),
        };
      } else if (command === "end-call") {
        vapiCmdBody = { type: "end-call" };
      } else if (command === "mute") {
        vapiCmdBody = { type: "control", control: "mute-assistant" };
      } else if (command === "unmute") {
        vapiCmdBody = { type: "control", control: "unmute-assistant" };
      } else {
        return jsonResponse(req, 400, { ok: false, error: `Comando no soportado: ${command}` });
      }

      const cRes = await fetch(controlUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vapiCmdBody),
      });
      if (command === "end-call" && MANUAL_CALLER_PORTS.includes(portNum as any)) {
        await supabaseAdmin
          .from("manual_caller_ports")
          .update({ busy: false, active_call_id: null, active_doctor_name: null, active_patient_name: null, updated_at: new Date().toISOString() } as any)
          .eq("port_number", portNum)
          .catch(() => null);
      }

      return jsonResponse(req, cRes.ok ? 200 : cRes.status, {
        ok: cRes.ok,
        command,
        status: cRes.status,
      });
    }

    // =========================================================================
    // 6. GUARDAR RESULTADO / NOTAS LIBRES DE ENFERMERÍA Y LIBERAR PUERTO
    // =========================================================================
    if (action === "finish") {
      const nowIso = new Date().toISOString();
      const callRecordId = safeUuid(body.callRecordId);
      const sourceEscalationId = safeUuid(body.sourceEscalationId);
      const portNum = Number(body.simPort || body.port || 0);
      const outcome = String(body.outcome || "contactado").trim();
      const clinicalNotes = String(body.clinicalNotes || "").trim();
      const durationSeconds = Math.max(0, Number(body.durationSeconds || 0));
      const doctorId = safeUuid(body.doctorId);

      if (callRecordId) {
        await supabaseAdmin
          .from("manual_nurse_calls")
          .update({
            status: "completed",
            outcome,
            clinical_notes: clinicalNotes || null,
            duration_seconds: durationSeconds,
            ended_at: nowIso,
            updated_at: nowIso,
          } as any)
          .eq("id", callRecordId)
          .catch(() => null);
      }

      if (MANUAL_CALLER_PORTS.includes(portNum as any)) {
        await supabaseAdmin
          .from("manual_caller_ports")
          .update({
            busy: false,
            active_call_id: null,
            active_doctor_id: null,
            active_doctor_name: null,
            active_patient_name: null,
            updated_at: nowIso,
          } as any)
          .eq("port_number", portNum)
          .catch(() => null);
      }

      if (sourceEscalationId) {
        const nextEscStatus =
          outcome === "contactado" || outcome === "cita_agendada"
            ? "resuelto"
            : outcome === "numero_equivocado"
              ? "no_contactable"
              : "pendiente";
        await supabaseAdmin
          .from("res3280_unanswered_call_escalations")
          .update({
            status: nextEscStatus,
            resolution_notes: clinicalNotes || null,
            resolved_by_doctor_id: nextEscStatus === "resuelto" ? doctorId : null,
            resolved_at: nextEscStatus === "resuelto" ? nowIso : null,
            updated_at: nowIso,
          } as any)
          .eq("id", sourceEscalationId)
          .catch(() => null);
      }

      return jsonResponse(req, 200, { ok: true, saved: true });
    }

    return jsonResponse(req, 400, { ok: false, error: `Acción desconocida: ${action}` });
  } catch (err) {
    const traceId = generateTraceId("SADI-MC");
    console.error(`[${traceId}] manual-caller error:`, err);
    return jsonResponse(req, 500, {
      ok: false,
      error: `Error interno en el módulo de llamadas manuales. Referencia: ${traceId}`,
    });
  }
};
