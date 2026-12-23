// ==============================================================================
// res3280Memory.ts - MEMORIA PERSISTENTE DUAL (POSTGRESQL 17 NÚCLEO SADI)
// + MOTOR REAL DE AGENDAMIENTO DE CITAS CON DOCTORES ASIGNADOS AL PACIENTE
// ==============================================================================

import { createClient } from "../../lib/runtimeCompat.ts";
import {
  PatientRes3280MemoryRow,
  Res3280CursoVida,
  Res3280ProcedureDef,
  computeNextDueAtIso,
  findCatalogProcedureByCodeOrName,
  resolveEffectiveStageKey,
} from "./res3280Catalog.ts";

export function ttsSpanishSafe(text: string): string {
  return String(text || "")
    .replace(/\s*(?:de\s+la\s+|seg[uú]n\s+la\s+)?Resoluci[oó]n\s*3280(?:\s*de\s*2018)?/gi, "")
    .replace(/\s*(?:de\s+la\s+)?Res\.?\s*3280(?:\s*de\s*2018)?/gi, "")
    .replace(/\bEPS\b/g, "E P S")
    .replace(/\bIPS\b/g, "I P S")
    .replace(/\bSADI\b/g, "Sádi")
    .replace(/\bSadi\b/g, "Sádi")
    .replace(/\b(?:Dra|Dr|Enf)\.\s*/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const DEFAULT_VPS_BRIDGE_URL = "https://openvox.apropiatic.com.co";

function getVpsBridgeConfig() {
  const baseUrl = String(
    Deno.env.get("OPENVOX_BRIDGE_URL") ||
      Deno.env.get("SADI_VPS_URL") ||
      DEFAULT_VPS_BRIDGE_URL,
  )
    .trim()
    .replace(/\/$/, "");
  const secret = String(
    Deno.env.get("OPENVOX_BRIDGE_SECRET") ||
      Deno.env.get("ASTERISK_BRIDGE_SECRET") ||
      "",
  ).trim();
  return { baseUrl, secret };
}

async function callVpsBridge(path: string, body: Record<string, unknown>, timeoutMs = 4500) {
  const { baseUrl, secret } = getVpsBridgeConfig();
  if (!baseUrl) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { "x-sadi-bridge-secret": secret } : {}),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Carga la memoria de procedimientos Res. 3280 del paciente desde
 * PostgreSQL SADI (`patient_res3280_procedures`) Y desde el VPS (`/sadi/res3280-memory/get`),
 * fusionando ambos por timestamp más reciente.
 */
export async function loadPatientRes3280Memory(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: { patientId?: string | null; patientDocument?: string | null },
): Promise<PatientRes3280MemoryRow[]> {
  const pid = String(params.patientId || "").trim();
  const doc = String(params.patientDocument || "").trim();
  if (!pid && !doc) return [];

  const sbPromise = (async () => {
    try {
      let q = supabaseAdmin
        .from("patient_res3280_procedures")
        .select("*")
        .order("updated_at", { ascending: false });
      if (pid) {
        q = q.eq("patient_id", pid);
      } else {
        q = q.eq("patient_document", doc);
      }
      const { data, error } = await q;
      if (error || !Array.isArray(data)) return [];
      return data as PatientRes3280MemoryRow[];
    } catch {
      return [];
    }
  })();

  const vpsPromise = callVpsBridge("/sadi/res3280-memory/get", {
    patientId: pid || null,
    patientDocument: doc || null,
  });

  const [sbRows, vpsResp] = await Promise.all([sbPromise, vpsPromise]);
  const vpsRows = Array.isArray(vpsResp?.records) ? (vpsResp.records as PatientRes3280MemoryRow[]) : [];

  const merged = new Map<string, PatientRes3280MemoryRow>();
  for (const row of [...vpsRows, ...sbRows]) {
    if (!row?.procedure_code) continue;
    const key = `${row.procedure_code}::${row.stage_key || "default"}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, row);
      continue;
    }
    const prevTs = Date.parse(String(prev.updated_at || prev.completed_at || 0)) || 0;
    const curTs = Date.parse(String(row.updated_at || row.completed_at || 0)) || 0;
    if (curTs >= prevTs) {
      merged.set(key, row);
    }
  }
  return Array.from(merged.values());
}

/**
 * Persiste respuestas Sí/No de procedimientos Res. 3280 en AMBOS:
 * 1) PostgreSQL SADI (`public.patient_res3280_procedures`)
 * 2) VPS SQLite (`/sadi/res3280-memory/upsert`)
 */
export async function savePatientRes3280Memory(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientId?: string | null;
    hospitalId?: string | null;
    patientDocument?: string | null;
    cursoVida: Res3280CursoVida;
    effectiveAge: number;
    sourceCallId?: string | null;
    items: Array<{
      procedure_code?: string;
      procedure_name?: string;
      status: string;
      notes?: string | null;
      appointment_id?: string | null;
    }>;
  },
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const rowsToPersist: PatientRes3280MemoryRow[] = [];

  for (const rawItem of params.items || []) {
    const proc = findCatalogProcedureByCodeOrName(
      rawItem.procedure_code || rawItem.procedure_name || "",
      params.cursoVida,
    );
    const rawSt = String(rawItem.status || "").trim().toLowerCase();
    let normalizedStatus: PatientRes3280MemoryRow["status"] = "pending";
    if (["ya_realizado", "completed", "si", "sí", "cumplido", "done", "realizado"].includes(rawSt)) {
      normalizedStatus = "completed";
    } else if (["scheduled", "agendado", "citado"].includes(rawSt)) {
      normalizedStatus = "scheduled";
    } else if (["declined", "rechazado", "cancelado"].includes(rawSt)) {
      normalizedStatus = "declined";
    } else if (["not_applicable", "no_aplica"].includes(rawSt)) {
      normalizedStatus = "not_applicable";
    } else {
      normalizedStatus = "pending";
    }

    const code = proc?.code || String(rawItem.procedure_code || rawItem.procedure_name || "res3280_custom").trim().toLowerCase().replace(/\s+/g, "_");
    const stageKey = proc ? resolveEffectiveStageKey(proc, params.effectiveAge) : `${params.cursoVida}_stage`;
    const completedAt = normalizedStatus === "completed" ? nowIso : null;
    const nextDueAt =
      normalizedStatus === "completed" && proc
        ? computeNextDueAtIso(proc, now)
        : null;

    rowsToPersist.push({
      patient_id: params.patientId || null,
      patient_document: params.patientDocument || null,
      curso_vida: proc?.cursoVida || params.cursoVida,
      stage_key: stageKey,
      procedure_code: code,
      procedure_name: proc?.name || rawItem.procedure_name || code,
      cups: proc?.cups || null,
      recurrence_type: proc?.recurrenceType || "once_per_stage",
      period_months: proc?.periodMonths ?? null,
      status: normalizedStatus,
      completed_at: completedAt,
      next_due_at: nextDueAt,
      appointment_id: rawItem.appointment_id || null,
      source_call_id: params.sourceCallId || null,
      notes: rawItem.notes || null,
      updated_at: nowIso,
    });
  }

  if (rowsToPersist.length === 0) {
    return { savedDb: 0, savedVps: false, records: [] };
  }

  let savedDb = 0;
  if (params.patientId) {
    const sbPayload = rowsToPersist.map((r) => ({
      patient_id: params.patientId,
      hospital_id: params.hospitalId || null,
      patient_document: r.patient_document,
      curso_vida: r.curso_vida,
      stage_key: r.stage_key,
      procedure_code: r.procedure_code,
      procedure_name: r.procedure_name,
      cups: r.cups,
      recurrence_type: r.recurrence_type,
      period_months: r.period_months,
      status: r.status,
      completed_at: r.completed_at,
      next_due_at: r.next_due_at,
      appointment_id: r.appointment_id,
      source_call_id: r.source_call_id,
      notes: r.notes,
      updated_at: nowIso,
    }));
    const { error } = await supabaseAdmin
      .from("patient_res3280_procedures")
      .upsert(sbPayload as any, { onConflict: "patient_id,procedure_code,stage_key" });
    if (!error) savedDb = sbPayload.length;
  }

  const vpsResp = await callVpsBridge("/sadi/res3280-memory/upsert", {
    patientId: params.patientId || null,
    hospitalId: params.hospitalId || null,
    patientDocument: params.patientDocument || null,
    records: rowsToPersist,
  });

  return {
    savedDb,
    savedVps: Boolean(vpsResp?.ok),
    records: rowsToPersist,
  };
}

export interface AssignedDoctorCandidate {
  doctor_id: string;
  doctor_name: string;
  doctor_specialty: string;
  rol: string;
  isPrimaryAssigned: boolean;
}

/**
 * Resuelve los doctores asignados al paciente:
 * 1) Primero el doctor asignado directamente en `patients.doctor_id`.
 * 2) Luego los profesionales del mismo hospital asignados al `cursoVida` del paciente.
 * Si el paciente solo tiene 1 profesional disponible, la lista tendrá 1 elemento.
 */
export async function resolvePatientAssignedDoctors(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientDoctorId?: string | null;
    hospitalId?: string | null;
    cursoVida: Res3280CursoVida;
  },
): Promise<AssignedDoctorCandidate[]> {
  const candidates: AssignedDoctorCandidate[] = [];
  const seen = new Set<string>();

  if (params.patientDoctorId) {
    const { data: doc } = await supabaseAdmin
      .from("staff")
      .select("doctor_id, doctor_name, doctor_specialty, rol")
      .eq("doctor_id", params.patientDoctorId)
      .maybeSingle();
    if (doc?.doctor_id && doc.doctor_name) {
      seen.add(String(doc.doctor_id));
      candidates.push({
        doctor_id: String(doc.doctor_id),
        doctor_name: String(doc.doctor_name).replace(/^(?:(?:dr|dra|doctor|doctora|enf|enfermero|enfermera|jefe|lic)\.?\s+)+/i, "").trim(),
        doctor_specialty: String(doc.doctor_specialty || "Atención Primaria"),
        rol: String(doc.rol || "Enfermera"),
        isPrimaryAssigned: true,
      });
    }
  }

  // Buscar profesionales del hospital asignados al mismo curso de vida (con nombre real)
  let q = supabaseAdmin
    .from("staff")
    .select("doctor_id, doctor_name, doctor_specialty, rol, cursos_vida_asignados")
    .not("doctor_name", "is", null)
    .limit(50);
  if (params.hospitalId) {
    q = q.eq("hospital_id", params.hospitalId);
  }
  const { data: staffRows } = await q;
  for (const row of staffRows || []) {
    const did = String(row.doctor_id || "");
    if (!did || seen.has(did) || !row.doctor_name) continue;
    const cursos = Array.isArray(row.cursos_vida_asignados)
      ? row.cursos_vida_asignados.map((c: unknown) => String(c || "").toLowerCase())
      : [];
    const matchesCurso = cursos.includes(params.cursoVida) || cursos.includes("todos");
    if (!matchesCurso) continue;
    seen.add(did);
    candidates.push({
      doctor_id: did,
      doctor_name: String(row.doctor_name),
      doctor_specialty: String(row.doctor_specialty || "Atención Primaria"),
      rol: String(row.rol || "Profesional"),
      isPrimaryAssigned: false,
    });
  }

  return candidates;
}

function chooseDoctorForProcedure(
  candidates: AssignedDoctorCandidate[],
  procedure: Res3280ProcedureDef | null,
  preferredDoctorIdOrName?: string | null,
): AssignedDoctorCandidate | null {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];

  const pref = String(preferredDoctorIdOrName || "").trim().toLowerCase();
  if (pref) {
    const hit = candidates.find(
      (c) =>
        c.doctor_id.toLowerCase() === pref ||
        c.doctor_name.toLowerCase().includes(pref),
    );
    if (hit) return hit;
  }

  const hint = procedure?.specialtyHint || "medicina_general";
  const matchers: Record<string, RegExp> = {
    odontologia: /odont|salud oral|bucal/i,
    medicina_general: /medicina general|medicina familiar|medicina interna/i,
    pediatria: /pediatr/i,
    ginecologia: /ginec|materno|obstet/i,
    geriatria: /geriatr/i,
    enfermeria: /enfermer|pai|vacun/i,
    urologia: /urol|medicina interna|medicina general/i,
    tamizaje: /oncolog|detecci[oó]n|medicina interna|medicina general/i,
  };
  const rx = matchers[hint];
  if (rx) {
    const specMatch = candidates.find(
      (c) => rx.test(c.doctor_specialty) || rx.test(c.rol),
    );
    if (specMatch) return specMatch;
  }

  // Fallback: el doctor principal asignado al paciente
  return candidates.find((c) => c.isPrimaryAssigned) || candidates[0];
}

// Festivos Colombia 2026-2027 (para no agendar citas en festivos ni domingos)
const CO_HOLIDAYS = new Set([
  "2026-01-01", "2026-01-12", "2026-03-23", "2026-04-02", "2026-04-03",
  "2026-05-01", "2026-05-18", "2026-06-08", "2026-06-15", "2026-06-29",
  "2026-07-20", "2026-08-07", "2026-08-17", "2026-10-12", "2026-11-02",
  "2026-11-16", "2026-12-08", "2026-12-25",
  "2027-01-01", "2027-01-11", "2027-03-22", "2027-03-25", "2027-03-26",
  "2027-05-01", "2027-05-10", "2027-05-31", "2027-06-07", "2027-07-05",
  "2027-07-20", "2027-08-07", "2027-08-16", "2027-10-18", "2027-11-01",
  "2027-11-15", "2027-12-08", "2027-12-25",
]);

function formatSpokenColombiaDateTime(dateUtc: Date): {
  dateSpoken: string;
  timeSpoken: string;
  isoDateCo: string;
} {
  // Convertir a hora Colombia (UTC-5 fijo, sin DST)
  const coMs = dateUtc.getTime() - 5 * 3600 * 1000;
  const co = new Date(coMs);
  const days = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const months = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  ];
  const dayName = days[co.getUTCDay()];
  const dayNum = co.getUTCDate();
  const monthName = months[co.getUTCMonth()];
  const year = co.getUTCFullYear();
  const h24 = co.getUTCHours();
  const min = co.getUTCMinutes();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const period = h24 < 12 ? "de la mañana" : h24 < 18 ? "de la tarde" : "de la noche";
  const minTxt = min === 0 ? "en punto" : `y ${min} minutos`;
  const isoDateCo = `${year}-${String(co.getUTCMonth() + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;

  return {
    dateSpoken: `${dayName} ${dayNum} de ${monthName} de ${year}`,
    timeSpoken: `${h12 === 1 ? "la una" : `las ${h12}`} ${minTxt} ${period}`,
    isoDateCo,
  };
}

/**
 * Busca el próximo cupo REAL disponible del doctor elegido y guarda la cita en
 * `public.appointments` + actualiza memoria en BD SADI y VPS.
 */
export async function bookRes3280Appointment(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientId: string;
    hospitalId?: string | null;
    hospitalName?: string | null;
    patientDocument?: string | null;
    patientName?: string | null;
    patientDoctorId?: string | null;
    cursoVida: Res3280CursoVida;
    effectiveAge: number;
    procedureCodeOrName: string;
    preferredDoctor?: string | null;
    preferredPeriod?: string | null;
    sourceCallId?: string | null;
  },
) {
  const proc = findCatalogProcedureByCodeOrName(params.procedureCodeOrName, params.cursoVida);
  const candidates = await resolvePatientAssignedDoctors(supabaseAdmin, {
    patientDoctorId: params.patientDoctorId,
    hospitalId: params.hospitalId,
    cursoVida: params.cursoVida,
  });

  const chosenDoc = chooseDoctorForProcedure(candidates, proc, params.preferredDoctor);
  if (!chosenDoc) {
    return {
      ok: false,
      error: "No se encontró un profesional asignado disponible para agendar la cita.",
    };
  }

  // Consultar citas existentes del doctor para los próximos 21 días y evitar cruces
  const now = new Date();
  const horizonEnd = new Date(now.getTime() + 21 * 86400000);
  const { data: existingAppts } = await supabaseAdmin
    .from("appointments")
    .select("start_at, end_at, status")
    .eq("doctor_id", chosenDoc.doctor_id)
    .neq("status", "cancelada")
    .gte("start_at", now.toISOString())
    .lte("start_at", horizonEnd.toISOString());

  const busyRanges = (existingAppts || []).map((a: any) => ({
    start: Date.parse(a.start_at),
    end: Date.parse(a.end_at),
  }));

  const pref = String(params.preferredPeriod || "").toLowerCase();
  const candidateHoursCo = pref.includes("tarde")
    ? [14, 15, 16, 17, 9, 10, 11]
    : [9, 10, 11, 14, 15, 16, 8];

  let selectedStartUtc: Date | null = null;
  let selectedEndUtc: Date | null = null;

  // Empezar desde el siguiente día hábil en Colombia (d+1 .. d+20)
  const nowCoMs = now.getTime() - 5 * 3600 * 1000;
  const nowCo = new Date(nowCoMs);

  outer: for (let offset = 1; offset <= 20; offset += 1) {
    const dayCo = new Date(Date.UTC(nowCo.getUTCFullYear(), nowCo.getUTCMonth(), nowCo.getUTCDate() + offset, 0, 0, 0));
    const dow = dayCo.getUTCDay(); // 0=Dom, 6=Sab
    if (dow === 0) continue; // Saltar domingos
    const isoDay = dayCo.toISOString().slice(0, 10);
    if (CO_HOLIDAYS.has(isoDay)) continue;

    for (const hourCo of candidateHoursCo) {
      if (dow === 6 && hourCo >= 13) continue; // Sábado solo mañana
      // Hora Colombia (UTC-5) -> UTC = hourCo + 5
      const startUtc = new Date(Date.UTC(dayCo.getUTCFullYear(), dayCo.getUTCMonth(), dayCo.getUTCDate(), hourCo + 5, 0, 0));
      const endUtc = new Date(startUtc.getTime() + 30 * 60 * 1000);
      const sMs = startUtc.getTime();
      const eMs = endUtc.getTime();
      const overlaps = busyRanges.some((r) => sMs < r.end && eMs > r.start);
      if (!overlaps) {
        selectedStartUtc = startUtc;
        selectedEndUtc = endUtc;
        break outer;
      }
    }
  }

  if (!selectedStartUtc || !selectedEndUtc) {
    return {
      ok: false,
      error: "No hay cupos libres en los próximos 20 días hábiles para este profesional.",
    };
  }

  const procLabel = proc?.name || params.procedureCodeOrName || "Valoración Preventiva Resolución 3280";
  const spokenProc = proc?.spokenName || procLabel;
  const cupsSuffix = proc?.cups && proc.cups !== "No aplica" ? ` (CUPS ${proc.cups})` : "";
  const apptNotes = `Cita Res. 3280 agendada por Agente IA: ${procLabel}${cupsSuffix}. Llamada: ${params.sourceCallId || "Vapi"}`;

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from("appointments")
    .insert({
      hospital_id: params.hospitalId || null,
      doctor_id: chosenDoc.doctor_id,
      patient_id: params.patientId,
      start_at: selectedStartUtc.toISOString(),
      end_at: selectedEndUtc.toISOString(),
      status: "confirmada",
      notes: apptNotes,
    } as any)
    .select("id, start_at, end_at, status")
    .single();

  if (insErr || !inserted) {
    return {
      ok: false,
      error: insErr?.message || "Error guardando la cita en base de datos",
    };
  }

  const spoken = formatSpokenColombiaDateTime(selectedStartUtc);
  const hospName = params.hospitalName || "EPS SADI Salud";

  // Marcar procedimiento como agendado en BD SADI + VPS
  await savePatientRes3280Memory(supabaseAdmin, {
    patientId: params.patientId,
    hospitalId: params.hospitalId,
    patientDocument: params.patientDocument,
    cursoVida: params.cursoVida,
    effectiveAge: params.effectiveAge,
    sourceCallId: params.sourceCallId,
    items: [
      {
        procedure_code: proc?.code || params.procedureCodeOrName,
        procedure_name: procLabel,
        status: "scheduled",
        appointment_id: inserted.id,
        notes: `Cita confirmada el ${spoken.dateSpoken} a ${spoken.timeSpoken} con ${chosenDoc.doctor_name}.`,
      },
    ],
  });

  // Respaldo adicional de cita en el VPS
  await callVpsBridge("/sadi/res3280-memory/appointments", {
    appointmentId: inserted.id,
    patientId: params.patientId,
    patientDocument: params.patientDocument || null,
    patientName: params.patientName || null,
    hospitalId: params.hospitalId || null,
    doctorId: chosenDoc.doctor_id,
    doctorName: chosenDoc.doctor_name,
    doctorSpecialty: chosenDoc.doctor_specialty,
    procedureCode: proc?.code || params.procedureCodeOrName,
    procedureName: procLabel,
    startAt: selectedStartUtc.toISOString(),
    endAt: selectedEndUtc.toISOString(),
    dateSpoken: spoken.dateSpoken,
    timeSpoken: spoken.timeSpoken,
    sourceCallId: params.sourceCallId || null,
    status: "confirmada",
  });

  const spokenDoctor = ttsSpanishSafe(chosenDoc.doctor_name);
  const spokenRoleArticle = String(chosenDoc.rol || "").toLowerCase() === "enfermero" ? "el enfermero" : "la enfermera";
  const spokenHosp = ttsSpanishSafe(hospName);
  const spokenProcClean = ttsSpanishSafe(spokenProc);

  return {
    ok: true,
    appointmentId: inserted.id,
    doctorId: chosenDoc.doctor_id,
    doctorName: chosenDoc.doctor_name,
    doctorSpecialty: chosenDoc.doctor_specialty,
    procedureName: procLabel,
    spokenProcedure: spokenProcClean,
    startAt: selectedStartUtc.toISOString(),
    dateSpoken: spoken.dateSpoken,
    timeSpoken: spoken.timeSpoken,
    hospitalName: hospName,
    spokenConfirmation: `Su cita de ${spokenProcClean} quedó agendada para el ${spoken.dateSpoken} a ${spoken.timeSpoken}, con ${spokenRoleArticle} ${spokenDoctor}, en ${spokenHosp}.`,
  };
}

/**
 * Registra cancelación (opción 3) o rechazo de cita (opción 2) en VPS + sesiones.
 */
export async function recordRes3280Cancellation(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientId?: string | null;
    patientDocument?: string | null;
    hospitalId?: string | null;
    sourceCallId?: string | null;
    reason: string;
    notes?: string | null;
  },
) {
  await callVpsBridge("/sadi/res3280-memory/appointments", {
    appointmentId: `cancel-${Date.now()}`,
    patientId: params.patientId || null,
    patientDocument: params.patientDocument || null,
    hospitalId: params.hospitalId || null,
    sourceCallId: params.sourceCallId || null,
    status: params.reason === "presiono_3_cancelar" ? "cancelada_paciente" : "rechazada_paciente",
    procedureName: params.notes || params.reason,
  });

  if (params.sourceCallId) {
    await Promise.resolve(
      supabaseAdmin
        .from("vapi_agent_sessions")
        .update({
          resumen_ia: `Paciente indicó ${params.reason === "presiono_3_cancelar" ? "opción 3 (Cancelar)" : "opción 2 (No desea agendar cita)"}. ${params.notes || ""}`.trim(),
          updated_at: new Date().toISOString(),
        } as any)
        .eq("vapi_call_id", params.sourceCallId),
    ).catch(() => null);
  }
}

export interface PatientRes3280FollowupRow {
  id?: string;
  patient_id: string;
  patient_document?: string | null;
  hospital_id?: string | null;
  doctor_id?: string | null;
  doctor_name?: string | null;
  doctor_specialty?: string | null;
  curso_vida: string;
  procedure_code: string;
  procedure_name: string;
  cups?: string | null;
  scheduled_date: string;
  slot_id: string;
  slot_hora: string;
  reason?: string | null;
  status: string;
  source_call_id?: string | null;
  previous_procedure_code?: string | null;
  updated_at?: string;
}

function addColombiaWorkdays(baseIsoDate: string, workdaysToAdd: number): { isoDate: string; dateUtc: Date } {
  const parts = String(baseIsoDate || "").slice(0, 10).split("-").map(Number);
  const nowCo = new Date(Date.now() - 5 * 3600 * 1000);
  const y = parts.length === 3 && Number.isFinite(parts[0]) ? parts[0] : nowCo.getUTCFullYear();
  const m = parts.length === 3 && Number.isFinite(parts[1]) ? parts[1] - 1 : nowCo.getUTCMonth();
  const d = parts.length === 3 && Number.isFinite(parts[2]) ? parts[2] : nowCo.getUTCDate();

  // 10:00 AM Colombia = 15:00 UTC
  const cursor = new Date(Date.UTC(y, m, d, 15, 0, 0));
  let added = 0;
  let guard = 0;
  const target = Math.max(1, Math.round(workdaysToAdd));
  while (added < target && guard < 400) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
    const coCheck = new Date(cursor.getTime() - 5 * 3600 * 1000);
    const dow = coCheck.getUTCDay(); // 0 = domingo
    const iso = `${coCheck.getUTCFullYear()}-${String(coCheck.getUTCMonth() + 1).padStart(2, "0")}-${String(coCheck.getUTCDate()).padStart(2, "0")}`;
    if (dow === 0 || CO_HOLIDAYS.has(iso)) continue;
    added += 1;
  }
  const finalCo = new Date(cursor.getTime() - 5 * 3600 * 1000);
  const isoDate = `${finalCo.getUTCFullYear()}-${String(finalCo.getUTCMonth() + 1).padStart(2, "0")}-${String(finalCo.getUTCDate()).padStart(2, "0")}`;
  return { isoDate, dateUtc: cursor };
}

function nextColombiaWorkdayOnOrAfter(isoInput: string): { isoDate: string; dateUtc: Date } {
  const clean = String(isoInput || "").slice(0, 10);
  const parts = clean.split("-").map(Number);
  const cursor = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 15, 0, 0));
  let guard = 0;
  while (guard < 30) {
    const coCheck = new Date(cursor.getTime() - 5 * 3600 * 1000);
    const dow = coCheck.getUTCDay();
    const iso = `${coCheck.getUTCFullYear()}-${String(coCheck.getUTCMonth() + 1).padStart(2, "0")}-${String(coCheck.getUTCDate()).padStart(2, "0")}`;
    if (dow !== 0 && !CO_HOLIDAYS.has(iso)) {
      return { isoDate: iso, dateUtc: cursor };
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return { isoDate: clean, dateUtc: cursor };
}

/**
 * Carga los puestos futuros programados de Resolución 3280 (PostgreSQL SADI).
 */
export async function loadPatientRes3280Followups(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: { patientId?: string | null; patientDocument?: string | null },
): Promise<PatientRes3280FollowupRow[]> {
  const pid = String(params.patientId || "").trim();
  const doc = String(params.patientDocument || "").trim();
  if (!pid && !doc) return [];

  try {
    let q = supabaseAdmin
      .from("patient_res3280_followups")
      .select("*")
      .eq("status", "programado")
      .order("scheduled_date", { ascending: true })
      .limit(10);
    if (pid) q = q.eq("patient_id", pid);
    else q = q.eq("patient_document", doc);

    const { data, error } = await q;
    if (!error && Array.isArray(data) && data.length > 0) {
      return data as PatientRes3280FollowupRow[];
    }
  } catch { /* fallback VPS */ }

  const vpsResp = await callVpsBridge("/sadi/res3280-memory/followups/get", {
    patientId: pid || null,
    patientDocument: doc || null,
  });
  const rows = Array.isArray(vpsResp?.followups) ? vpsResp.followups : [];
  return rows.map((r: Record<string, unknown>) => ({
    id: String(r.followup_id || ""),
    patient_id: String(r.patient_id || pid),
    patient_document: (r.patient_document as string) || doc || null,
    hospital_id: (r.hospital_id as string) || null,
    doctor_id: (r.doctor_id as string) || null,
    doctor_name: (r.doctor_name as string) || null,
    doctor_specialty: (r.doctor_specialty as string) || null,
    curso_vida: String(r.curso_vida || ""),
    procedure_code: String(r.procedure_code || ""),
    procedure_name: String(r.procedure_name || ""),
    cups: (r.cups as string) || null,
    scheduled_date: String(r.scheduled_date || ""),
    slot_id: String(r.slot_id || "t5"),
    slot_hora: String(r.slot_hora || "10:00 AM"),
    reason: (r.reason as string) || null,
    status: String(r.status || "programado"),
    source_call_id: (r.source_call_id as string) || null,
    previous_procedure_code: (r.previous_procedure_code as string) || null,
    updated_at: (r.updated_at as string) || undefined,
  }));
}

/**
 * Tras registrar las respuestas de la llamada Res. 3280 (o agendar una cita), asigna
 * automáticamente un puesto futuro en el Cronograma para el SIGUIENTE procedimiento
 * pendiente del curso de vida del paciente (o la próxima renovación periódica si ya cumplió todos).
 */
export async function scheduleNextRes3280FollowupSlot(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientId: string | null;
    patientDocument?: string | null;
    hospitalId?: string | null;
    patientDoctorId?: string | null;
    cursoVida: string;
    planAfter: {
      pendingMandatory: Res3280ProcedureDef[];
      completedValid: Array<{ procedure: Res3280ProcedureDef; memory: PatientRes3280MemoryRow }>;
    };
    excludeProcedureCode?: string | null;
    anchorDateIso?: string | null;
    workdaysOffset?: number;
    sourceCallId?: string | null;
  },
): Promise<{
  scheduled: boolean;
  followup?: PatientRes3280FollowupRow & { dateSpoken: string; spokenProcedure: string };
}> {
  const pid = String(params.patientId || "").trim();
  if (!pid) return { scheduled: false };

  const excluded = String(params.excludeProcedureCode || "").trim().toLowerCase();
  const completedCodes = (params.planAfter?.completedValid || []).map((c) => c.procedure.code);
  if (excluded && !completedCodes.includes(excluded)) {
    completedCodes.push(excluded);
  }

  // Marcar como completados los puestos previos de procedimientos ya cumplidos/agendados
  if (completedCodes.length > 0) {
    await Promise.resolve(
      supabaseAdmin
        .from("patient_res3280_followups")
        .update({ status: "completado", updated_at: new Date().toISOString() } as any)
        .eq("patient_id", pid)
        .eq("status", "programado")
        .in("procedure_code", completedCodes),
    ).catch(() => null);
  }

  const remainingPending = (params.planAfter?.pendingMandatory || []).filter(
    (p) => p.code.toLowerCase() !== excluded,
  );

  let targetProc: Res3280ProcedureDef | null = null;
  let targetDateInfo: { isoDate: string; dateUtc: Date } | null = null;
  let reason = "";

  const nowCo = new Date(Date.now() - 5 * 3600 * 1000);
  const todayCoIso = `${nowCo.getUTCFullYear()}-${String(nowCo.getUTCMonth() + 1).padStart(2, "0")}-${String(nowCo.getUTCDate()).padStart(2, "0")}`;
  const anchorIso = String(params.anchorDateIso || todayCoIso).slice(0, 10);

  if (remainingPending.length > 0) {
    targetProc = remainingPending[0];
    const offset = Number(params.workdaysOffset) > 0 ? Number(params.workdaysOffset) : (excluded ? 5 : 7);
    targetDateInfo = addColombiaWorkdays(anchorIso, offset);
    reason = excluded
      ? `Siguiente procedimiento pendiente Res. 3280 tras agendar ${excluded} (+${offset} días hábiles)`
      : `Seguimiento automático Res. 3280 para siguiente procedimiento pendiente (+${offset} días hábiles)`;
  } else {
    // Todos los obligatorios están cumplidos: programar la próxima renovación periódica (ej. profilaxis 12m, odontología 24m)
    const periodicDue = (params.planAfter?.completedValid || [])
      .filter((c) => c.memory?.next_due_at)
      .sort((a, b) => new Date(String(a.memory.next_due_at)).getTime() - new Date(String(b.memory.next_due_at)).getTime());

    if (periodicDue.length > 0) {
      targetProc = periodicDue[0].procedure;
      targetDateInfo = nextColombiaWorkdayOnOrAfter(String(periodicDue[0].memory.next_due_at).slice(0, 10));
      reason = `Renovación periódica Res. 3280 (${targetProc.frequencyLabel || "periódico"})`;
    }
  }

  if (!targetProc || !targetDateInfo) {
    return { scheduled: false };
  }

  const doctors = await resolvePatientAssignedDoctors(supabaseAdmin, {
    patientDoctorId: params.patientDoctorId || null,
    hospitalId: params.hospitalId || null,
    cursoVida: params.cursoVida,
  });
  const chosenDoc = chooseDoctorForProcedure(doctors, targetProc, null);

  // Tanda operativa diurna (10:00 AM = t5 por defecto; variar a 10:30 AM si odontología)
  const slotId = targetProc.specialtyHint === "odontologia" ? "t6" : "t5";
  const slotHora = slotId === "t6" ? "10:30 AM" : "10:00 AM";
  const nowIso = new Date().toISOString();

  // Reemplazar otro puesto futuro 'programado' antiguo para evitar duplicados acumulados del mismo paciente
  await Promise.resolve(
    supabaseAdmin
      .from("patient_res3280_followups")
      .update({ status: "reprogramado", updated_at: nowIso } as any)
      .eq("patient_id", pid)
      .eq("status", "programado")
      .neq("procedure_code", targetProc.code),
  ).catch(() => null);

  const rowPayload: PatientRes3280FollowupRow = {
    patient_id: pid,
    patient_document: params.patientDocument || null,
    hospital_id: params.hospitalId || null,
    doctor_id: chosenDoc?.doctor_id || null,
    doctor_name: chosenDoc?.doctor_name || null,
    doctor_specialty: chosenDoc?.doctor_specialty || null,
    curso_vida: params.cursoVida,
    procedure_code: targetProc.code,
    procedure_name: targetProc.name,
    cups: targetProc.cups || null,
    scheduled_date: targetDateInfo.isoDate,
    slot_id: slotId,
    slot_hora: slotHora,
    reason,
    status: "programado",
    source_call_id: params.sourceCallId || null,
    previous_procedure_code: excluded || null,
    updated_at: nowIso,
  };

  let savedId: string | undefined;
  try {
    const { data: existing } = await supabaseAdmin
      .from("patient_res3280_followups")
      .select("id")
      .eq("patient_id", pid)
      .eq("procedure_code", targetProc.code)
      .eq("status", "programado")
      .maybeSingle();

    if (existing?.id) {
      const { data: upd } = await supabaseAdmin
        .from("patient_res3280_followups")
        .update(rowPayload as any)
        .eq("id", existing.id)
        .select("id")
        .single();
      savedId = upd?.id || existing.id;
    } else {
      const { data: ins } = await supabaseAdmin
        .from("patient_res3280_followups")
        .insert(rowPayload as any)
        .select("id")
        .single();
      savedId = ins?.id;
    }
  } catch { /* fallback VPS backup still runs */ }

  await callVpsBridge("/sadi/res3280-memory/followups/upsert", {
    id: savedId || `fup-${pid}-${targetProc.code}`,
    patientId: pid,
    patientDocument: params.patientDocument || null,
    hospitalId: params.hospitalId || null,
    doctorId: chosenDoc?.doctor_id || null,
    doctorName: chosenDoc?.doctor_name || null,
    doctorSpecialty: chosenDoc?.doctor_specialty || null,
    cursoVida: params.cursoVida,
    procedureCode: targetProc.code,
    procedureName: targetProc.name,
    cups: targetProc.cups || null,
    scheduledDate: targetDateInfo.isoDate,
    slotId,
    slotHora,
    reason,
    status: "programado",
    sourceCallId: params.sourceCallId || null,
    previousProcedureCode: excluded || null,
    completedCodes,
    replaceOtherActive: true,
  });

  const spoken = formatSpokenColombiaDateTime(targetDateInfo.dateUtc);
  return {
    scheduled: true,
    followup: {
      ...rowPayload,
      id: savedId,
      dateSpoken: spoken.dateSpoken,
      spokenProcedure: targetProc.spokenName || targetProc.name,
    },
  };
}

export interface Res3280RecallEligibility {
  eligible: boolean;
  reason:
    | "elegible_sin_contacto_previo"
    | "elegible_asistio_cita_previa"
    | "elegible_cumplio_anio_nuevo"
    | "elegible_prioridad_cambio_curso"
    | "cita_pendiente_programada"
    | "ya_contactado_exitosamente";
  message: string;
  pendingAppointment?: {
    id: string;
    start_at: string;
    status: string;
    notes?: string | null;
  } | null;
  lastCompletedCallAt?: string | null;
}

function computeAgeOnDate(birthdateRaw: unknown, refDate: Date): number | null {
  if (!birthdateRaw) return null;
  const s = String(birthdateRaw).slice(0, 10);
  const parts = s.split("-").map(Number);
  if (parts.length !== 3 || !Number.isFinite(parts[0])) return null;
  let age = refDate.getUTCFullYear() - parts[0];
  const m = (refDate.getUTCMonth() + 1) - parts[1];
  if (m < 0 || (m === 0 && refDate.getUTCDate() < parts[2])) age -= 1;
  return age >= 0 ? age : null;
}

function isApproachingCursoBoundaryWithinDays(birthdateRaw: unknown, nowDate: Date, maxDays = 30): { approaching: boolean; turningAge: number | null; daysUntil: number | null } {
  // Límites superiores de Curso de Vida Res. 3280: 5->6, 11->12, 17->18, 28->29, 59->60
  const BOUNDARY_AGES = new Set([6, 12, 18, 29, 60]);
  if (!birthdateRaw) return { approaching: false, turningAge: null, daysUntil: null };
  const s = String(birthdateRaw).slice(0, 10);
  const parts = s.split("-").map(Number);
  if (parts.length !== 3 || !Number.isFinite(parts[0])) return { approaching: false, turningAge: null, daysUntil: null };

  const nowCo = new Date(nowDate.getTime() - 5 * 3600 * 1000);
  const curY = nowCo.getUTCFullYear();
  let nextBday = new Date(Date.UTC(curY, parts[1] - 1, parts[2]));
  const todayUtc = new Date(Date.UTC(curY, nowCo.getUTCMonth(), nowCo.getUTCDate()));
  if (nextBday.getTime() < todayUtc.getTime()) {
    nextBday = new Date(Date.UTC(curY + 1, parts[1] - 1, parts[2]));
  }
  const daysUntil = Math.round((nextBday.getTime() - todayUtc.getTime()) / 86400000);
  const turningAge = nextBday.getUTCFullYear() - parts[0];
  return {
    approaching: daysUntil >= 0 && daysUntil <= maxDays && BOUNDARY_AGES.has(turningAge),
    turningAge,
    daysUntil,
  };
}

/**
 * Control clínico anti-rellamada (Resolución 3280):
 * - Si el paciente YA tiene una cita programada/confirmada pendiente por asistir -> NO llamar.
 * - Si el paciente YA atendió exitosamente su llamada de Resolución 3280 -> NO volver a llamar,
 *   EXCEPTO cuando:
 *     1) Ya asistió a su cita pendiente anterior y aún tiene procedimientos Res. 3280 pendientes, O
 *     2) Cumplió un año más desde su última llamada exitosa y la Res. 3280 habilita nuevos procedimientos, O
 *     3) Tiene prioridad clínica alta (materno/cáncer/riesgo prioritario), su curso de vida está por
 *        pasar el límite de edad (<=30 días) y han pasado al menos 7 días desde la última llamada.
 */
export async function evaluateRes3280RecallEligibility(
  supabaseAdmin: ReturnType<typeof createClient>,
  params: {
    patientId?: string | null;
    birthdate?: unknown;
    gruposRiesgo?: unknown;
    esGestante?: boolean;
    pendingMandatoryCount?: number;
    now?: Date;
  },
): Promise<Res3280RecallEligibility> {
  const pid = String(params.patientId || "").trim();
  if (!pid) {
    return {
      eligible: true,
      reason: "elegible_sin_contacto_previo",
      message: "Paciente elegible para contacto de Resolución 3280.",
    };
  }

  const now = params.now || new Date();
  // Inicio del día actual en Colombia (UTC-5)
  const nowCo = new Date(now.getTime() - 5 * 3600 * 1000);
  const startOfTodayUtc = new Date(
    Date.UTC(nowCo.getUTCFullYear(), nowCo.getUTCMonth(), nowCo.getUTCDate(), 5, 0, 0),
  );

  const [apptsRes, sessionsRes] = await Promise.all([
    Promise.resolve(
      supabaseAdmin
        .from("appointments")
        .select("id, start_at, end_at, status, notes, updated_at")
        .eq("patient_id", pid)
        .order("start_at", { ascending: false })
        .limit(20),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      supabaseAdmin
        .from("vapi_agent_sessions")
        .select("id, vapi_call_id, estado_llamada, duracion_segundos, motivo_llamada, motivo_corte, transcripcion_completa, created_at")
        .eq("patient_id", pid)
        .eq("estado_llamada", "completada")
        .gt("duracion_segundos", 0)
        .order("created_at", { ascending: false })
        .limit(15),
    ).catch(() => ({ data: [] })),
  ]);

  const appts = Array.isArray((apptsRes as any)?.data) ? (apptsRes as any).data : [];
  const sessions = Array.isArray((sessionsRes as any)?.data) ? (sessionsRes as any).data : [];

  const CANCELLED_OR_CLOSED = new Set([
    "cancelada",
    "cancelled",
    "completada",
    "completed",
    "atendida",
    "no_show",
    "inasistio",
    "inasistente",
  ]);
  const ATTENDED_STATUSES = new Set(["completada", "completed", "atendida"]);

  // 1) Bloqueo absoluto si tiene una cita futura/pendiente ya agendada
  const upcomingPending = appts.find((a: any) => {
    const st = String(a?.status || "").trim().toLowerCase();
    if (CANCELLED_OR_CLOSED.has(st)) return false;
    const startMs = Date.parse(String(a?.start_at || ""));
    return Number.isFinite(startMs) && startMs >= startOfTodayUtc.getTime();
  });

  if (upcomingPending) {
    const dtSpoken = formatSpokenColombiaDateTime(new Date(upcomingPending.start_at));
    return {
      eligible: false,
      reason: "cita_pendiente_programada",
      message: `Bloqueo anti-rellamada: el paciente ya tiene cita confirmada para el ${dtSpoken.dateSpoken} a ${dtSpoken.timeSpoken}. No se volverá a llamar hasta que asista a esa cita.`,
      pendingAppointment: {
        id: String(upcomingPending.id),
        start_at: String(upcomingPending.start_at),
        status: String(upcomingPending.status || "confirmada"),
        notes: upcomingPending.notes || null,
      },
    };
  }

  // 2) Verificar si ya atendió exitosamente una llamada preventiva (no campaña, y excluyendo colgados inmediatos sin diálogo)
  const lastRes3280Success = sessions.find((s: any) => {
    const mot = String(s?.motivo_llamada || "").trim();
    if (/^campa[nñ]a\s*:/i.test(mot)) return false;
    const dur = Number(s?.duracion_segundos || 0);
    const endedReason = String(s?.motivo_corte || "").toLowerCase();
    const transcript = String(s?.transcripcion_completa || "");
    const hasPatientReply = /\b(user|paciente)\s*:/i.test(transcript);
    const hungUpImmediatelyWithoutReply =
      endedReason === "customer-ended-call" && dur < 20 && !hasPatientReply;
    return !hungUpImmediatelyWithoutReply;
  });

  if (!lastRes3280Success) {
    return {
      eligible: true,
      reason: "elegible_sin_contacto_previo",
      message: "Sin contacto exitoso previo de Resolución 3280; elegible para llamada.",
    };
  }

  const lastCallMs = Date.parse(String(lastRes3280Success.created_at || ""));
  const lastCallDate = Number.isFinite(lastCallMs) ? new Date(lastCallMs) : now;
  const hasPendingProcs = (params.pendingMandatoryCount ?? 1) > 0;

  // Excepción A: Ya asistió a su cita posterior a la última llamada y aún tiene procedimientos pendientes
  const attendedAfterCall = appts.find((a: any) => {
    const st = String(a?.status || "").trim().toLowerCase();
    if (!ATTENDED_STATUSES.has(st)) return false;
    const refMs = Date.parse(String(a?.updated_at || a?.end_at || a?.start_at || ""));
    return Number.isFinite(refMs) && Number.isFinite(lastCallMs) && refMs > lastCallMs;
  });
  if (attendedAfterCall && hasPendingProcs) {
    return {
      eligible: true,
      reason: "elegible_asistio_cita_previa",
      message: "Paciente asistió a su cita previa y tiene procedimientos pendientes de Res. 3280.",
      lastCompletedCallAt: String(lastRes3280Success.created_at),
    };
  }

  // Excepción B: Cumplió un año más desde la última llamada exitosa y existen casos nuevos/pendientes
  const ageAtLastCall = computeAgeOnDate(params.birthdate, lastCallDate);
  const ageNow = computeAgeOnDate(params.birthdate, nowCo);
  if (ageAtLastCall !== null && ageNow !== null && ageNow > ageAtLastCall && hasPendingProcs) {
    return {
      eligible: true,
      reason: "elegible_cumplio_anio_nuevo",
      message: `Paciente cumplió ${ageNow} años después de su última llamada exitosa; elegible para revisión Res. 3280.`,
      lastCompletedCallAt: String(lastRes3280Success.created_at),
    };
  }

  // Excepción C: Tema de prioridad clínica + curso de vida próximo a cambiar de límite (<= 30 días) + >= 7 días desde última llamada
  const riesgosArr = Array.isArray(params.gruposRiesgo) ? params.gruposRiesgo.filter(Boolean) : [];
  const isHighPriority =
    Boolean(params.esGestante) ||
    riesgosArr.some((g: unknown) =>
      /materno|gestan|c[aá]ncer|oncol|cardio|hipert|diabet|renal|priorit/i.test(String(g || "")),
    );
  const boundary = isApproachingCursoBoundaryWithinDays(params.birthdate, now, 30);
  const daysSinceLastCall = Number.isFinite(lastCallMs) ? (now.getTime() - lastCallMs) / 86400000 : 0;

  if (isHighPriority && boundary.approaching && hasPendingProcs && daysSinceLastCall >= 7) {
    return {
      eligible: true,
      reason: "elegible_prioridad_cambio_curso",
      message: `Paciente prioritario próximo a cambio de curso de vida (${boundary.turningAge} años en ${boundary.daysUntil} días).`,
      lastCompletedCallAt: String(lastRes3280Success.created_at),
    };
  }

  const lastCallDateIso = Number.isFinite(lastCallMs)
    ? new Date(lastCallMs - 5 * 3600 * 1000).toISOString().slice(0, 10)
    : nowCo.toISOString().slice(0, 10);

  return {
    eligible: false,
    reason: "ya_contactado_exitosamente",
    message: `Bloqueo anti-rellamada: el paciente ya atendió exitosamente su llamada de Resolución 3280 el ${lastCallDateIso}. No se volverá a llamar hasta que asista a su cita, cumpla un año más o requiera atención prioritaria por cambio de curso de vida.`,
    lastCompletedCallAt: String(lastRes3280Success.created_at),
  };
}
