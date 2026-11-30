// ==============================================================================
// res3280Memory.ts - MEMORIA PERSISTENTE DUAL (VPS SQLITE + SUPABASE POSTGRES)
// + MOTOR REAL DE AGENDAMIENTO DE CITAS CON DOCTORES ASIGNADOS AL PACIENTE
// ==============================================================================

import { createClient } from "npm:@supabase/supabase-js@2.86.0";
import {
  PatientRes3280MemoryRow,
  Res3280CursoVida,
  Res3280ProcedureDef,
  computeNextDueAtIso,
  findCatalogProcedureByCodeOrName,
  resolveEffectiveStageKey,
} from "./res3280Catalog.ts";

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
 * Supabase (`patient_res3280_procedures`) Y desde el VPS (`/sadi/res3280-memory/get`),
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
 * 1) Supabase (`public.patient_res3280_procedures`)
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
    return { savedSupabase: 0, savedVps: false, records: [] };
  }

  let savedSupabase = 0;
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
    if (!error) savedSupabase = sbPayload.length;
  }

  const vpsResp = await callVpsBridge("/sadi/res3280-memory/upsert", {
    patientId: params.patientId || null,
    hospitalId: params.hospitalId || null,
    patientDocument: params.patientDocument || null,
    records: rowsToPersist,
  });

  return {
    savedSupabase,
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
        doctor_name: String(doc.doctor_name),
        doctor_specialty: String(doc.doctor_specialty || "Medicina General"),
        rol: String(doc.rol || "Médico"),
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
 * `public.appointments` + actualiza memoria en Supabase y VPS.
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

  // Marcar procedimiento como agendado en Supabase + VPS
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

  return {
    ok: true,
    appointmentId: inserted.id,
    doctorId: chosenDoc.doctor_id,
    doctorName: chosenDoc.doctor_name,
    doctorSpecialty: chosenDoc.doctor_specialty,
    procedureName: procLabel,
    spokenProcedure: spokenProc,
    startAt: selectedStartUtc.toISOString(),
    dateSpoken: spoken.dateSpoken,
    timeSpoken: spoken.timeSpoken,
    hospitalName: hospName,
    spokenConfirmation: `Su cita para ${spokenProc} quedó agendada para el ${spoken.dateSpoken} a ${spoken.timeSpoken}, con ${chosenDoc.doctor_name}, en ${hospName}.`,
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
