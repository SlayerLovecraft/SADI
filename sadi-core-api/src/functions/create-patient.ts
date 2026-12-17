import { createClient } from "../lib/runtimeCompat.ts";
import { dispatchOpenVoxSmsWithFailover } from "./_shared/openvoxSms.ts";
import {
  buildFunctionCorsHeaders,
  generateTraceId,
  isValidColombianPhoneE164,
  parseVerifiedClaimsHeader,
} from "../security/securityMiddleware.ts";

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json }
  | Json[];

const jsonResponse = (req: Request, status: number, body: Json) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...buildFunctionCorsHeaders(req, "POST, OPTIONS"),
    },
  });

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sanitizePatientResponse = (row: any) => {
  if (!row || typeof row !== "object") return row;
  const copy = { ...row };
  delete copy.password;
  delete copy.password_hash;
  delete copy.encrypted_password;
  return copy;
};

const randomPassword = (length = 14) => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
};

const normalizePhoneE164 = (raw: string) => {
  const cleaned = String(raw || "").trim().replaceAll(/\s+/g, "").replaceAll(/[-().]/g, "");
  if (!cleaned) return null;
  if (cleaned.startsWith("+")) return cleaned;
  const digits = cleaned.replaceAll(/\D+/g, "");
  if (digits.length === 10) return `+57${digits}`;
  if (digits.length === 12 && digits.startsWith("57")) return `+${digits}`;
  if (digits.length >= 10) return `+${digits}`;
  return null;
};

const normalizeSex = (raw: unknown): string | null => {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return null;
  if (s === "m" || s.startsWith("masc") || s === "hombre") return "M";
  if (s === "f" || s.startsWith("fem") || s === "mujer") return "F";
  return String(raw).trim();
};

const normalizeZona = (raw: unknown): "Urbana" | "Rural" => {
  const s = String(raw || "").trim().toLowerCase();
  return s.startsWith("rur") || s === "02" ? "Rural" : "Urbana";
};

const resolveColombiaDaneCodes = (cityRaw: string | null): { municipio: string; departamento: string } => {
  const norm = String(cityRaw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!norm || norm.includes("cali")) return { municipio: "76001", departamento: "76" };
  if (norm.includes("palmira")) return { municipio: "76520", departamento: "76" };
  if (norm.includes("yumbo")) return { municipio: "76892", departamento: "76" };
  if (norm.includes("jamundi")) return { municipio: "76364", departamento: "76" };
  if (norm.includes("buga")) return { municipio: "76111", departamento: "76" };
  if (norm.includes("tulua")) return { municipio: "76834", departamento: "76" };
  if (norm.includes("buenaventura")) return { municipio: "76109", departamento: "76" };
  if (norm.includes("bogota")) return { municipio: "11001", departamento: "11" };
  if (norm.includes("medellin")) return { municipio: "05001", departamento: "05" };
  if (norm.includes("barranquilla")) return { municipio: "08001", departamento: "08" };
  if (norm.includes("cartagena")) return { municipio: "13001", departamento: "13" };
  if (norm.includes("popayan")) return { municipio: "19001", departamento: "19" };
  if (norm.includes("pereira")) return { municipio: "66001", departamento: "66" };
  if (norm.includes("manizales")) return { municipio: "17001", departamento: "17" };
  if (norm.includes("armenia")) return { municipio: "63001", departamento: "63" };
  if (norm.includes("bucaramanga")) return { municipio: "68001", departamento: "68" };
  return { municipio: "76001", departamento: "76" };
};

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: buildFunctionCorsHeaders(req, "POST, OPTIONS") });
  if (req.method !== "POST") return jsonResponse(req, 405, { error: "Method not allowed" });

  try {
    // BAC-003: Claims criptográficamente verificados inyectados por functionsRouter
    const claims = parseVerifiedClaimsHeader(req);
    if (!claims?.sub) {
      return jsonResponse(req, 401, {
        success: false,
        error: "Sesión inválida o expirada. Inicia sesión nuevamente.",
      });
    }
    const callerRole = String(claims.appRole || "hospital_admin");
    const callerHospitalId = claims.hospital_id ? String(claims.hospital_id) : null;
    const isSuperAdmin = callerRole === "super_admin";

    const payload = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const emailRaw = String(payload.email || "").trim().toLowerCase();
    const email = emailRaw || null;
    const nombre = String(payload.nombre || "").trim();
    const apellido = String(payload.apellido || "").trim();
    const fullName = `${nombre} ${apellido}`.trim();
    const cedula = String(payload.cedula || payload.document || "").trim();
    const tipo_documento = String(payload.tipo_documento || "CC").trim().toUpperCase().slice(0, 10) || "CC";
    const telefonoRaw = payload.telefono ? String(payload.telefono) : "";
    const telefono = telefonoRaw ? normalizePhoneE164(telefonoRaw) : null;
    const fecha_nacimiento = payload.fecha_nacimiento ? String(payload.fecha_nacimiento).trim() || null : null;
    const genero = normalizeSex(payload.genero ?? payload.sexo ?? payload.sex);
    const direccion = payload.direccion ? String(payload.direccion).trim() || null : null;
    const ciudad = payload.ciudad ? String(payload.ciudad).trim() || null : "Santiago de Cali";
    const zona = normalizeZona(payload.zona);
    const zona_residencia_dane = zona === "Rural" ? "02" : "01";
    const barrio = zona === "Urbana" && payload.barrio ? String(payload.barrio).trim() || null : null;
    const comuna = zona === "Urbana" && payload.comuna ? String(payload.comuna).trim() || null : null;
    const corregimiento = zona === "Rural" && payload.corregimiento ? String(payload.corregimiento).trim() || null : null;
    const vereda = zona === "Rural" && payload.vereda ? String(payload.vereda).trim() || null : null;
    const centro_poblado = zona === "Rural" && payload.centro_poblado ? String(payload.centro_poblado).trim() || null : null;
    const eps = payload.eps ? String(payload.eps).trim() || null : null;
    const ips_asignada = payload.ips_asignada ? String(payload.ips_asignada).trim() || null : null;
    const tipo_usuario_rips = payload.tipo_usuario_rips ? String(payload.tipo_usuario_rips).trim().slice(0, 4) || "01" : "01";
    const pertenencia_etnica = payload.pertenencia_etnica ? String(payload.pertenencia_etnica).trim().slice(0, 4) || "06" : "06";
    const gestante = payload.gestante === true && genero === "F";
    const programaBase = payload.programa ? String(payload.programa).trim() || null : null;
    const programa = gestante ? (programaBase || "Materno-Perinatal / RIAMP") : programaBase;
    const telemetria = payload.telemetria === true || String(payload.telemetria || "").toLowerCase() === "si" || String(payload.telemetria || "").toLowerCase() === "sí";
    const gruposRiesgoSet = new Set<string>(
      Array.isArray(payload.grupos_riesgo)
        ? payload.grupos_riesgo.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
    );
    if (gestante) {
      gruposRiesgoSet.add("Población Materno-Perinatal");
    }
    const gruposRiesgoRaw = Array.from(gruposRiesgoSet);
    const sms_opt_in = typeof payload.sms_opt_in === "boolean" ? (payload.sms_opt_in as boolean) : true;
    const sendWelcomeSms = payload.send_welcome_sms === true;

    if (!fullName || !cedula) {
      return jsonResponse(req, 400, {
        success: false,
        error: "Nombre completo y cédula/documento son obligatorios.",
      });
    }
    if (!telefono || !isValidColombianPhoneE164(telefono)) {
      return jsonResponse(req, 400, {
        success: false,
        error: "El teléfono celular colombiano de 10 dígitos es obligatorio para contacto por llamada y SMS.",
      });
    }
    if (!fecha_nacimiento || !/^\d{4}-\d{2}-\d{2}$/.test(fecha_nacimiento)) {
      return jsonResponse(req, 400, {
        success: false,
        error: "La fecha de nacimiento es obligatoria para clasificar el Curso de Vida (Res. 3280).",
      });
    }
    if (!genero || !["M", "F"].includes(genero)) {
      return jsonResponse(req, 400, {
        success: false,
        error: "El sexo biológico (M o F) es obligatorio para los tamizajes de la Res. 3280 y RIPS.",
      });
    }

    const supabaseAdmin = createClient();

    // Resolver y fijar hospital_id desde los claims verificados (aislamiento estricto multi-hospital)
    const requestedHospitalId = String(payload.hospital_id || "").trim();
    const hospital_id = isSuperAdmin && UUID_REGEX.test(requestedHospitalId)
      ? requestedHospitalId
      : (callerHospitalId || "");

    if (!UUID_REGEX.test(hospital_id)) {
      return jsonResponse(req, 403, {
        success: false,
        error: "No tienes un hospital institucional válido asignado para registrar pacientes.",
      });
    }

    const { data: targetHospital } = await supabaseAdmin
      .from("hospitals")
      .select("hospital_id")
      .eq("hospital_id", hospital_id)
      .maybeSingle();

    if (!targetHospital) {
      return jsonResponse(req, 400, {
        success: false,
        error: "El hospital especificado no existe en el Núcleo SADI.",
      });
    }

    if (callerRole === "doctor") {
      const { data: staffRow } = await supabaseAdmin
        .from("staff")
        .select("doctor_id, hospital_id, is_active, puede_editar_pacientes, solo_lectura")
        .eq("doctor_id", claims.doctor_id || claims.sub)
        .maybeSingle();
      const canCreate =
        Boolean(staffRow) &&
        String((staffRow as any).hospital_id) === hospital_id &&
        (staffRow as any).is_active !== false &&
        Boolean((staffRow as any).puede_editar_pacientes || (staffRow as any).solo_lectura === false);
      if (!canCreate) {
        return jsonResponse(req, 403, {
          success: false,
          error: "No tienes permisos para registrar pacientes en este hospital.",
        });
      }
    }

    // Validación previa de duplicados con mensajes claros en español
    const { data: dupDoc } = await supabaseAdmin
      .from("patients")
      .select("patient_id, name, document")
      .eq("document", cedula)
      .maybeSingle();
    if (dupDoc) {
      return jsonResponse(req, 409, {
        success: false,
        error: `Ya existe un paciente registrado con el documento ${cedula}.`,
      });
    }

    if (email) {
      const { data: dupEmail } = await supabaseAdmin
        .from("patients")
        .select("patient_id, name, email")
        .eq("hospital_id", hospital_id)
        .ilike("email", email)
        .maybeSingle();
      if (dupEmail) {
        return jsonResponse(req, 409, {
          success: false,
          error: `Ya existe un paciente registrado con el correo ${email}.`,
        });
      }
    }

    const temporary_password = randomPassword(14);

    const { data, error } = await supabaseAdmin.rpc("create_patient_secure", {
      p_hospital_id: hospital_id,
      p_email: email,
      p_name: fullName,
      p_document: cedula,
      p_phone: telefono,
      p_birthdate: fecha_nacimiento,
      p_sex: genero,
      p_city: ciudad,
      p_address: direccion,
      p_program: programa,
      p_plain_password: temporary_password,
      p_sms_opt_in: sms_opt_in,
    });

    if (error) {
      const msg = error.message || "";
      const lower = msg.toLowerCase();
      if (lower.includes("ya existe") || lower.includes("duplicate key") || lower.includes("unique_patient_cc")) {
        return jsonResponse(req, 409, {
          success: false,
          error: "Ya existe un paciente registrado con el documento o correo suministrado.",
        });
      }
      const traceId = generateTraceId("SADI-PAT");
      console.error(`[${traceId}] create_patient_secure error:`, error);
      return jsonResponse(req, 500, {
        success: false,
        error: `Error interno creando paciente. Referencia: ${traceId}`,
      });
    }

    let createdRow: any = sanitizePatientResponse(Array.isArray(data) ? data[0] : data);
    const patientId = createdRow?.patient_id ? String(createdRow.patient_id) : null;

    // Enriquecer campos adicionales no incluidos en la firma original de create_patient_secure
    if (patientId) {
      const dane = resolveColombiaDaneCodes(ciudad);
      const extraPatch: Record<string, unknown> = {
        tipo_documento,
        zona,
        zona_residencia_dane,
        cod_municipio_dane: dane.municipio,
        cod_departamento_dane: dane.departamento,
        tipo_usuario_rips,
        pertenencia_etnica,
        barrio: zona === "Urbana" ? barrio : null,
        comuna: zona === "Urbana" ? comuna : null,
        corregimiento: zona === "Rural" ? corregimiento : null,
        vereda: zona === "Rural" ? vereda : null,
        centro_poblado: zona === "Rural" ? centro_poblado : null,
      };
      if (eps) extraPatch.eps = eps;
      if (ips_asignada) extraPatch.ips_asignada = ips_asignada;
      if (gruposRiesgoRaw.length > 0) {
        extraPatch.grupos_riesgo = gruposRiesgoRaw;
        extraPatch.grupo_riesgo = gruposRiesgoRaw[0];
      }
      if (telemetria) {
        extraPatch.dispositivos_caseros = [{ tipo: "Dispositivo de telemetría en hogar", activo: true }];
      }

      const { data: updatedRow } = await supabaseAdmin
        .from("patients")
        .update(extraPatch)
        .eq("patient_id", patientId)
        .select("patient_id, hospital_id, doctor_id, name, document, tipo_documento, email, phone, birthdate, sex, city, address, zona, comuna, barrio, corregimiento, vereda, centro_poblado, eps, ips_asignada, program, curso_vida, grupo_riesgo, grupos_riesgo, dispositivos_caseros, sms_opt_in, created_at, updated_at")
        .maybeSingle();

      if (updatedRow) {
        createdRow = sanitizePatientResponse(updatedRow);
      }
    }

    // SMS de bienvenida estrictamente opcional y con timeout corto (6s) para nunca bloquear el registro
    const smsTo = sendWelcomeSms && telefono && sms_opt_in ? telefono : null;
    let smsSent = false;
    let smsSid: string | null = null;
    let smsError: string | null = null;
    let winningPort: number | null = null;
    let purgedPorts: number[] = [];

    if (smsTo) {
      const bodyParts = [
        `Bienvenido(a) a SADI Salud.`,
        `Registro preventivo Res. 3280 completado correctamente.`,
      ];

      try {
        const ovRes = await Promise.race([
          dispatchOpenVoxSmsWithFailover({
            supabaseAdmin,
            phoneNumber: smsTo,
            message: bodyParts.join(" "),
            idempotencyKey: `sadi_welcome_${patientId || cedula}_${Date.now()}`,
            patientId,
            hospitalId: hospital_id,
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Timeout enviando SMS de bienvenida (6s)")), 6000),
          ),
        ]);
        smsSent = ovRes.ok;
        smsSid = ovRes.gatewayMessageId || null;
        winningPort = ovRes.winningPort;
        purgedPorts = ovRes.purgedPorts || [];
        if (!ovRes.ok) {
          smsError = ovRes.errorReason || "No fue posible enviar SMS vía SIM Cards OpenVox";
        }
      } catch (e) {
        smsError = e instanceof Error ? e.message : "Error enviando SMS OpenVox";
      }
    }

    return jsonResponse(req, 200, {
      success: true,
      patient: sanitizePatientResponse(createdRow),
      sms: {
        attempted: Boolean(smsTo),
        sent: smsSent,
        to: smsTo,
        sid: smsSid,
        winningPort,
        purgedPorts,
        error: smsError,
      },
    });
  } catch (e) {
    const traceId = generateTraceId("SADI-PAT");
    console.error(`[${traceId}] create-patient unhandled error:`, e);
    return jsonResponse(req, 500, {
      success: false,
      error: `Error inesperado al registrar paciente. Referencia: ${traceId}`,
    });
  }
};
