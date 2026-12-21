// ==============================================================================
// manualCallerService.js - SERVICIO CALLERS MANUALES SIM 29-32 + ESCALAMIENTO
// 1. Central de Llamadas manuales (Puertos SIM 29, 30, 31 y 32) en Panel de
//    Doctores / Enfermería: llamadas reales vía Edge Function `manual-caller`.
// 2. Conexión Panel de Hospitales -> Panel de Doctores EXCLUSIVA para usuarios
//    que NO atienden llamadas de la Resolución 3280 (excluye Campañas, SMS,
//    E-mail y WhatsApp).
// ==============================================================================

import { supabase } from '@/lib/supabase';
import {
  OPENVOX_MANUAL_CALLER_PORTS,
  OPENVOX_MANUAL_CALLER_POOL,
  sanitizeUuid,
} from '@/lib/sadiCore';
import {
  getAllowedCursoKeysForUser,
  classifyPatientCursoVidaKey,
  canonicalizeCursoKey,
} from '@/services/cursoVidaConfig';

const NURSE_PHONE_STORAGE_PREFIX = 'sadi_nurse_caller_phone_v1_';

/**
 * Regla estricta del negocio:
 * Devuelve `true` SOLAMENTE si el evento corresponde a una LLAMADA de
 * RESOLUCIÓN 3280 (nunca Campañas, nunca SMS, nunca E-mail, nunca WhatsApp).
 */
export function isStrictResolution3280Call(record = {}) {
  if (!record || typeof record !== 'object') return false;
  const ch = String(record.channel || record.canal || record.source_channel || 'call').trim().toLowerCase();
  if (ch && ch !== 'call' && ch !== 'llamada' && ch !== 'vapi' && ch !== 'voice') {
    return false;
  }
  const ctx = record.contexto_inyectado && typeof record.contexto_inyectado === 'object'
    ? record.contexto_inyectado
    : {};
  if (record.campaignId || record.campaign_id || record.campaignName || record.campaign_name) {
    return false;
  }
  if (ctx.campaignId || ctx.campaignName || ctx.mode === 'manual_nurse_caller' || ctx.sadiManualCaller === true) {
    return false;
  }
  const motivo = String(record.motivo_llamada || record.motivoLlamada || '').trim();
  if (/^campa[nñ]a\s*:/i.test(motivo) || /\bcampa[nñ]a\b/i.test(motivo)) {
    return false;
  }
  return true;
}

/**
 * Determina si una sesión de llamada Vapi NO fue atendida por el paciente.
 */
export function isUnansweredCallSession(session = {}) {
  const est = String(session.estado_llamada || session.status || '').toLowerCase().trim();
  const dur = Number(session.duracion_segundos ?? session.duration_seconds ?? 0);
  if (session.deteccion_buzon === true) return true;
  if (['no_contesta', 'buzon_cortado', 'cancelada_pre_cobro', 'fallida', 'failed', 'no_answer', 'busy', 'voicemail'].includes(est)) {
    return true;
  }
  if (est === 'completada' && dur <= 0) return true;
  return false;
}

export function getSavedNursePhone(doctorId) {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(`${NURSE_PHONE_STORAGE_PREFIX}${doctorId || 'default'}`) || '';
  } catch {
    return '';
  }
}

export function saveNursePhone(doctorId, phone) {
  const clean = String(phone || '').trim();
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(`${NURSE_PHONE_STORAGE_PREFIX}${doctorId || 'default'}`, clean);
    } catch { /* ignore */ }
  }
  const safeDoc = sanitizeUuid(doctorId);
  if (safeDoc) {
    Promise.resolve(
      supabase
        .from('staff')
        .select('metadata')
        .eq('doctor_id', safeDoc)
        .maybeSingle()
        .then(({ data: row }) => {
          const prevMeta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {};
          return supabase
            .from('staff')
            .update({ metadata: { ...prevMeta, caller_phone: clean } })
            .eq('doctor_id', safeDoc);
        })
    ).catch(() => null);
  }
  return clean;
}

/**
 * Resuelve el enfermero/a o doctor/a responsable de un paciente en `public.staff`.
 * Prioriza:
 *   1. `patient.doctor_id` directo si existe en `staff`.
 *   2. Enfermera / Enfermera Jefe del hospital con ese `curso_vida` asignado.
 *   3. Cualquier profesional activo del hospital con ese `curso_vida` o `'todos'`.
 */
export function pickResponsibleStaffForPatient(patient = {}, staffList = []) {
  const activeStaff = (staffList || []).filter((s) => s && s.doctor_id && s.doctor_name && s.is_active !== false);
  if (activeStaff.length === 0) return null;

  const explicitId = String(patient.doctor_id || patient.doctor_asignado_id || '').trim();
  if (explicitId) {
    const exact = activeStaff.find((s) => String(s.doctor_id) === explicitId);
    if (exact) return exact;
  }

  const patCurso = canonicalizeCursoKey(classifyPatientCursoVidaKey(patient));
  const matchesCurso = (s) => {
    const arr = Array.isArray(s.cursos_vida_asignados)
      ? s.cursos_vida_asignados.map((x) => String(x).toLowerCase())
      : [];
    if (arr.includes('todos')) return true;
    return Boolean(patCurso && arr.some((c) => canonicalizeCursoKey(c) === patCurso));
  };

  const isNurse = (s) => /enferm/i.test(String(s.rol || s.doctor_name || ''));

  const matchingNurses = activeStaff.filter((s) => isNurse(s) && matchesCurso(s));
  if (matchingNurses.length > 0) return matchingNurses[0];

  const matchingAny = activeStaff.filter(matchesCurso);
  if (matchingAny.length > 0) return matchingAny[0];

  const anyNurse = activeStaff.find(isNurse);
  return anyNurse || activeStaff[0];
}

async function parseInvokeError(error) {
  let detail = error?.message || 'Error invocando Edge Function manual-caller';
  let parsed = null;
  try {
    if (error?.context && typeof error.context.json === 'function') {
      parsed = await error.context.json();
      if (parsed?.error) detail = parsed.error;
    }
  } catch { /* ignore */ }
  return { ok: false, error: detail, code: parsed?.code || null, portNumber: parsed?.portNumber || null };
}

export const manualCallerService = {
  /**
   * Consulta el estado real de los 4 puertos SIM Caller (29, 30, 31 y 32).
   */
  async fetchManualPorts() {
    try {
      const { data, error } = await supabase.functions.invoke('manual-caller', {
        body: { action: 'ports' },
      });
      if (!error && data?.ok && Array.isArray(data.ports)) {
        return {
          ok: true,
          ports: data.ports,
          bridgeReachable: Boolean(data.bridgeReachable),
        };
      }
    } catch { /* fallback tabla/config */ }

    try {
      const { data: rows } = await supabase
        .from('manual_caller_ports')
        .select('*')
        .in('port_number', [...OPENVOX_MANUAL_CALLER_PORTS])
        .order('port_number', { ascending: true });

      if (Array.isArray(rows) && rows.length > 0) {
        return {
          ok: true,
          bridgeReachable: false,
          ports: rows.map((r) => ({
            ...r,
            ready: Boolean(r.vapi_phone_number_id),
            transport_mode: r.vapi_phone_number_id ? 'vapi_issabel_sip' : 'needs_sim_number',
          })),
        };
      }
    } catch { /* fallback local defaults */ }

    return {
      ok: true,
      bridgeReachable: false,
      ports: OPENVOX_MANUAL_CALLER_POOL.map((p) => ({
        port_number: p.port,
        label: p.label,
        role: p.role,
        caller_number: p.callerNumber,
        vapi_phone_number_id: p.vapiPhoneNumberId,
        is_active: true,
        busy: false,
        ready: Boolean(p.vapiPhoneNumberId),
        transport_mode: p.vapiPhoneNumberId ? 'vapi_issabel_sip' : 'needs_sim_number',
      })),
    };
  },

  /**
   * Registra/actualiza la SIM de un puerto Caller (29..32) y la activa en Vapi BYO-SIP.
   */
  async configureManualPort({ portNumber, callerNumber, registerInVapi = true }) {
    const { data, error } = await supabase.functions.invoke('manual-caller', {
      body: {
        action: 'configure_port',
        portNumber: Number(portNumber),
        callerNumber,
        registerInVapi,
      },
    });
    if (error) return parseInvokeError(error);
    return data || { ok: false, error: 'Sin respuesta de manual-caller' };
  },

  /**
   * Buscador rápido de pacientes por nombre, cédula o teléfono (soporta 142k+ pacientes).
   */
  async searchPatients({ hospitalId = null, doctorUser = null, query = '', onlyAssigned = false, limit = 35 } = {}) {
    const safeHosp = sanitizeUuid(hospitalId);
    const cleanQ = String(query || '').trim();

    let q = supabase
      .from('patients')
      .select('patient_id, hospital_id, doctor_id, name, document, tipo_documento, phone, email, sex, birthdate, city, comuna, barrio, curso_vida, grupo_riesgo, program')
      .not('phone', 'is', null)
      .neq('phone', '')
      .limit(Math.min(60, Math.max(10, limit)));

    if (safeHosp) q = q.eq('hospital_id', safeHosp);

    if (onlyAssigned && doctorUser) {
      const access = getAllowedCursoKeysForUser(doctorUser);
      if (access.restricted) {
        if (access.keys.length === 0) return { ok: true, patients: [] };
        q = q.in('curso_vida', access.keys);
      }
    }

    if (cleanQ) {
      const escaped = cleanQ.replace(/[,()]/g, ' ').trim();
      q = q.or(`name.ilike.%${escaped}%,document.ilike.%${escaped}%,phone.ilike.%${escaped}%`);
    } else {
      q = q.order('created_at', { ascending: false });
    }

    const { data, error } = await q;
    if (error) {
      return { ok: false, error: error.message, patients: [] };
    }
    return { ok: true, patients: Array.isArray(data) ? data : [] };
  },

  /**
   * Dispara una llamada REAL saliente por SIM 29, 30, 31 o 32.
   * Nunca simula éxito: devuelve error claro si no logra timbrar realmente.
   */
  async dialPatient({
    port = null,
    patient,
    doctorUser = null,
    nursePhone = '',
    callMode = 'transfer_to_nurse',
    customGreeting = '',
    sourceEscalationId = null,
    hospitalName = 'su IPS SADI',
  }) {
    const { data, error } = await supabase.functions.invoke('manual-caller', {
      body: {
        action: 'dial',
        port: port ? Number(port) : null,
        patientId: patient?.patient_id || patient?.id || null,
        patientName: patient?.name || patient?.patient_name || 'Paciente',
        patientDocument: patient?.document || patient?.patient_document || '',
        patientPhone: patient?.phone || patient?.patient_phone || '',
        doctorId: doctorUser?.doctor_id || doctorUser?.id || null,
        doctorName: doctorUser?.name || doctorUser?.doctor_name || 'Enfermería SADI',
        hospitalId: sanitizeUuid(patient?.hospital_id || doctorUser?.hospitalId || doctorUser?.hospital_id),
        hospitalName,
        nursePhone: String(nursePhone || '').trim() || undefined,
        callMode,
        customGreeting: String(customGreeting || '').trim(),
        sourceEscalationId: sourceEscalationId || null,
      },
    });
    if (error) return parseInvokeError(error);
    if (!data?.ok) {
      return {
        ok: false,
        code: data?.code || null,
        portNumber: data?.portNumber || null,
        error: data?.error || 'La central telefónica rechazó el inicio de la llamada.',
      };
    }
    return data;
  },

  async getCallStatus({ externalCallId, simPort, callRecordId }) {
    const { data, error } = await supabase.functions.invoke('manual-caller', {
      body: {
        action: 'status',
        externalCallId,
        simPort,
        callRecordId,
      },
    });
    if (error) return parseInvokeError(error);
    return data || { ok: false };
  },

  async controlLiveCall({ command, controlUrl, externalCallId, simPort, message, destinationPhone, announcement }) {
    const { data, error } = await supabase.functions.invoke('manual-caller', {
      body: {
        action: 'control',
        command,
        controlUrl,
        externalCallId,
        simPort,
        message,
        destinationPhone,
        announcement,
      },
    });
    if (error) return parseInvokeError(error);
    return data || { ok: false };
  },

  async finishCall({ callRecordId, sourceEscalationId, simPort, outcome, clinicalNotes, durationSeconds, doctorId }) {
    const { data, error } = await supabase.functions.invoke('manual-caller', {
      body: {
        action: 'finish',
        callRecordId,
        sourceEscalationId,
        simPort,
        outcome,
        clinicalNotes,
        durationSeconds,
        doctorId,
      },
    });
    if (error) return parseInvokeError(error);
    return data || { ok: true };
  },

  async finishManualCall(params) {
    return this.finishCall(params);
  },

  async fetchRecentManualCalls({ hospitalId = null, doctorId = null, limit = 30 } = {}) {
    let q = supabase
      .from('manual_nurse_calls')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    const safeDoc = sanitizeUuid(doctorId);
    const safeHosp = sanitizeUuid(hospitalId);
    if (safeDoc) q = q.eq('doctor_id', safeDoc);
    else if (safeHosp) q = q.eq('hospital_id', safeHosp);

    const { data, error } = await q;
    if (error) return [];
    return Array.isArray(data) ? data : [];
  },

  /**
   * Envía / escala un paciente que NO contestó una LLAMADA DE LA RESOLUCIÓN 3280
   * al Panel de Doctores / Enfermería a cargo.
   * Rechaza estrictamente llamadas de Campañas o canales SMS/Email/WhatsApp.
   */
  async escalateUnansweredResolutionCall({
    hospitalId = null,
    patient = {},
    sessionId = null,
    vapiCallId = null,
    motivoLlamada = 'Demanda Inducida Res. 3280',
    failedReason = 'no_contesta',
    sourceChannel = null,
    channel = null,
    sentFromHospitalBy = null,
    sentBy = null,
    assignedDoctor = null,
    assignedDoctorId = null,
    assignedDoctorName = null,
    assignedDoctorRole = null,
    campaignId = null,
    campaignName = null,
  }) {
    const effectiveChannel = sourceChannel || channel || 'call';
    const effectiveSentBy = sentFromHospitalBy || sentBy || 'Panel de Hospitales';
    if (
      !isStrictResolution3280Call({
        channel: effectiveChannel,
        motivo_llamada: motivoLlamada,
        campaignId,
        campaignName,
      })
    ) {
      return {
        ok: false,
        skipped: true,
        reason: 'Solo se escalan llamadas no atendidas de la Resolución 3280.',
      };
    }

    const patId = sanitizeUuid(patient.patient_id || patient.patientId || patient.id);
    if (!patId) {
      return { ok: false, error: 'patient_id UUID es requerido para escalar a enfermería.' };
    }

    const safeHosp = sanitizeUuid(hospitalId || patient.hospital_id);
    let docId = sanitizeUuid(assignedDoctorId || assignedDoctor?.doctor_id || assignedDoctor?.id || patient.doctor_id);
    let docName = assignedDoctorName || assignedDoctor?.doctor_name || assignedDoctor?.name || null;
    let docRole = assignedDoctorRole || assignedDoctor?.rol || assignedDoctor?.role || null;

    if ((!docId || !docName) && safeHosp) {
      const { data: staffRows } = await supabase
        .from('staff')
        .select('doctor_id, doctor_name, rol, cursos_vida_asignados, is_active')
        .eq('hospital_id', safeHosp)
        .eq('is_active', true);
      if (docId) {
        const matched = (staffRows || []).find((s) => String(s.doctor_id) === String(docId));
        if (matched) {
          docName = docName || matched.doctor_name;
          docRole = docRole || matched.rol;
        }
      }
      if (!docId || !docName) {
        const picked = pickResponsibleStaffForPatient({ ...patient, doctor_id: docId || patient.doctor_id }, staffRows || []);
        if (picked) {
          docId = docId || sanitizeUuid(picked.doctor_id);
          docName = docName || picked.doctor_name;
          docRole = docRole || picked.rol;
        }
      }
    }

    const nowIso = new Date().toISOString();

    const { data: existing } = await supabase
      .from('res3280_unanswered_call_escalations')
      .select('id, attempt_count')
      .eq('patient_id', patId)
      .in('status', ['pendiente', 'en_llamada'])
      .maybeSingle();

    if (existing?.id) {
      const { data, error } = await supabase
        .from('res3280_unanswered_call_escalations')
        .update({
          assigned_doctor_id: docId || undefined,
          assigned_doctor_name: docName || undefined,
          assigned_doctor_role: docRole || undefined,
          source_session_id: sessionId || undefined,
          vapi_call_id: vapiCallId || undefined,
          motivo_llamada: motivoLlamada,
          failed_reason: failedReason || 'no_contesta',
          attempt_count: Number(existing.attempt_count || 1) + 1,
          last_attempt_at: nowIso,
          sent_from_hospital_at: nowIso,
          sent_from_hospital_by: effectiveSentBy,
          updated_at: nowIso,
        })
        .eq('id', existing.id)
        .select('*')
        .maybeSingle();
      if (error) return { ok: false, error: error.message };
      return { ok: true, updated: true, data };
    }

    const { data, error } = await supabase
      .from('res3280_unanswered_call_escalations')
      .insert({
        hospital_id: safeHosp,
        patient_id: patId,
        patient_name: String(patient.name || patient.patient_name || 'Paciente').trim(),
        patient_document: String(patient.document || patient.patient_document || '').trim() || null,
        patient_phone: String(patient.phone || patient.patient_phone || '').trim() || null,
        curso_vida: patient.curso_vida || classifyPatientCursoVidaKey(patient) || null,
        assigned_doctor_id: docId,
        assigned_doctor_name: docName,
        assigned_doctor_role: docRole,
        source_session_id: sessionId || null,
        vapi_call_id: vapiCallId || null,
        source_channel: 'call',
        is_resolution_3280: true,
        motivo_llamada: motivoLlamada,
        failed_reason: failedReason || 'no_contesta',
        attempt_count: 1,
        last_attempt_at: nowIso,
        sent_from_hospital_at: nowIso,
        sent_from_hospital_by: effectiveSentBy,
        status: 'pendiente',
      })
      .select('*')
      .maybeSingle();

    if (error) return { ok: false, error: error.message };
    return { ok: true, created: true, data };
  },

  /**
   * Lista para el PANEL DE HOSPITALES:
   * Pacientes con llamadas NO atendidas EXCLUSIVAMENTE de la Resolución 3280.
   */
  async fetchHospitalUnansweredResolutionCalls(hospitalIdOrOpts = null) {
    const rawHosp =
      hospitalIdOrOpts && typeof hospitalIdOrOpts === 'object'
        ? hospitalIdOrOpts.hospitalId
        : hospitalIdOrOpts;
    const safeHosp = sanitizeUuid(rawHosp);

    const [staffRes, escRes, sessRes] = await Promise.all([
      Promise.resolve(
        (() => {
          let q = supabase
            .from('staff')
            .select('doctor_id, doctor_name, rol, doctor_specialty, cursos_vida_asignados, is_active')
            .eq('is_active', true);
          if (safeHosp) q = q.eq('hospital_id', safeHosp);
          return q;
        })()
      ).catch(() => ({ data: [] })),
      Promise.resolve(
        (() => {
          let q = supabase
            .from('res3280_unanswered_call_escalations')
            .select('*')
            .order('updated_at', { ascending: false })
            .limit(200);
          if (safeHosp) q = q.eq('hospital_id', safeHosp);
          return q;
        })()
      ).catch(() => ({ data: [] })),
      Promise.resolve(
        (() => {
          let q = supabase
            .from('vapi_agent_sessions')
            .select('id, vapi_call_id, hospital_id, patient_id, doctor_id, telefono_llamado, motivo_llamada, estado_llamada, duracion_segundos, deteccion_buzon, motivo_corte, contexto_inyectado, created_at')
            .order('created_at', { ascending: false })
            .limit(300);
          if (safeHosp) q = q.eq('hospital_id', safeHosp);
          return q;
        })()
      ).catch(() => ({ data: [] })),
    ]);

    const staffList = (staffRes.data || []).filter((s) => s.doctor_id && s.doctor_name);
    const allEscalations = Array.isArray(escRes.data) ? escRes.data : [];
    const activeEscalations = allEscalations.filter((e) => ['pendiente', 'en_llamada'].includes(String(e.status || '')));
    const resolvedEscalations = allEscalations.filter((e) => ['resuelto', 'contactado', 'no_contactable'].includes(String(e.status || '')));
    const sessions = Array.isArray(sessRes.data) ? sessRes.data : [];

    // Filtrar estrictamente SOLO llamadas NO atendidas de la Resolución 3280 (nunca campañas!)
    const unansweredResSessions = sessions.filter(
      (s) => s.patient_id && isStrictResolution3280Call(s) && isUnansweredCallSession(s)
    );

    const byPatient = new Map();
    for (const s of unansweredResSessions) {
      const pid = String(s.patient_id);
      if (!byPatient.has(pid)) {
        byPatient.set(pid, {
          patient_id: pid,
          hospital_id: s.hospital_id || safeHosp,
          doctor_id: s.doctor_id || null,
          phone: s.telefono_llamado || '',
          motivo_llamada: s.motivo_llamada || 'Atención Integral Res. 3280',
          failed_reason: s.deteccion_buzon ? 'buzon_cortado' : (s.estado_llamada || 'no_contesta'),
          source_session_id: s.id,
          vapi_call_id: s.vapi_call_id || null,
          attempt_count: 0,
          last_attempt_at: s.created_at,
        });
      }
      const g = byPatient.get(pid);
      g.attempt_count += 1;
      if (s.created_at > g.last_attempt_at) {
        g.last_attempt_at = s.created_at;
        g.source_session_id = s.id;
        g.vapi_call_id = s.vapi_call_id || g.vapi_call_id;
        g.failed_reason = s.deteccion_buzon ? 'buzon_cortado' : (s.estado_llamada || g.failed_reason);
      }
    }

    const escByPatient = new Map();
    for (const e of activeEscalations) {
      const pid = String(e.patient_id);
      if (!escByPatient.has(pid)) escByPatient.set(pid, e);
    }

    const resolvedByPatient = new Map();
    for (const r of resolvedEscalations) {
      const pid = String(r.patient_id);
      if (!resolvedByPatient.has(pid)) resolvedByPatient.set(pid, r);
    }

    const allPids = [...new Set([...byPatient.keys(), ...activeEscalations.map((e) => String(e.patient_id))])].filter((pid) => {
      if (!pid) return false;
      // Si ya fue resuelto después del último intento fallido y no tiene escalamiento activo, no re-mostrar como pendiente
      if (!escByPatient.has(pid) && resolvedByPatient.has(pid)) {
        const resRow = resolvedByPatient.get(pid);
        const sess = byPatient.get(pid);
        const resTs = new Date(resRow.resolved_at || resRow.updated_at || 0).getTime();
        const sessTs = new Date(sess?.last_attempt_at || 0).getTime();
        if (resTs >= sessTs || (resRow.source_session_id && resRow.source_session_id === sess?.source_session_id)) {
          return false;
        }
      }
      return true;
    });

    const patMap = new Map();
    for (let i = 0; i < allPids.length; i += 100) {
      const slice = allPids.slice(i, i + 100);
      const { data: pRows } = await supabase
        .from('patients')
        .select('patient_id, name, document, phone, curso_vida, doctor_id, hospital_id, birthdate, sex')
        .in('patient_id', slice);
      for (const p of pRows || []) {
        patMap.set(String(p.patient_id), p);
      }
    }

    const items = allPids.map((pid) => {
      const pat = patMap.get(pid) || {};
      const sess = byPatient.get(pid);
      const esc = escByPatient.get(pid);
      const responsible =
        (esc?.assigned_doctor_id && staffList.find((s) => String(s.doctor_id) === String(esc.assigned_doctor_id))) ||
        pickResponsibleStaffForPatient({ ...pat, doctor_id: pat.doctor_id || sess?.doctor_id }, staffList);
      const sentFlag = Boolean(esc?.id);

      return {
        patient_id: pid,
        hospital_id: esc?.hospital_id || sess?.hospital_id || pat.hospital_id || safeHosp,
        patient_name: esc?.patient_name || pat.name || 'Paciente',
        patient_document: esc?.patient_document || pat.document || '',
        patient_phone: esc?.patient_phone || pat.phone || sess?.phone || '',
        curso_vida: esc?.curso_vida || pat.curso_vida || classifyPatientCursoVidaKey(pat) || 'adultez',
        motivo_llamada: esc?.motivo_llamada || sess?.motivo_llamada || 'Atención Integral Res. 3280',
        failed_reason: esc?.failed_reason || sess?.failed_reason || 'no_contesta',
        attempt_count: Math.max(Number(esc?.attempt_count || 0), Number(sess?.attempt_count || 1)),
        last_attempt_at: esc?.last_attempt_at || sess?.last_attempt_at || new Date().toISOString(),
        sent_from_hospital_at: esc?.sent_from_hospital_at || null,
        source_session_id: esc?.source_session_id || sess?.source_session_id || null,
        vapi_call_id: esc?.vapi_call_id || sess?.vapi_call_id || null,
        escalation_id: esc?.id || null,
        already_sent: sentFlag,
        sent_to_doctor: sentFlag,
        status: esc?.status || 'sin_enviar',
        assigned_doctor_id: esc?.assigned_doctor_id || responsible?.doctor_id || null,
        assigned_doctor_name: esc?.assigned_doctor_name || responsible?.doctor_name || 'Enfermería a cargo',
        assigned_doctor_role: esc?.assigned_doctor_role || responsible?.rol || 'Enfermera',
      };
    });

    items.sort((a, b) => new Date(b.last_attempt_at).getTime() - new Date(a.last_attempt_at).getTime());
    return { items, staffList };
  },

  /**
   * Lista para el PANEL DE DOCTORES / ENFERMERÍA:
   * Pacientes que NO atendieron llamadas de la Resolución 3280 asignados al profesional.
   */
  async fetchDoctorUnansweredResolutionQueue({ doctorUser = null, hospitalId = null, includeResolved = false } = {}) {
    const safeHosp = sanitizeUuid(hospitalId || doctorUser?.hospitalId || doctorUser?.hospital_id);
    const doctorId = sanitizeUuid(doctorUser?.doctor_id || doctorUser?.id);
    const access = getAllowedCursoKeysForUser(doctorUser);

    let q = supabase
      .from('res3280_unanswered_call_escalations')
      .select('*')
      .eq('source_channel', 'call')
      .eq('is_resolution_3280', true)
      .order('last_attempt_at', { ascending: false })
      .limit(200);

    if (safeHosp) q = q.eq('hospital_id', safeHosp);
    if (!includeResolved) q = q.in('status', ['pendiente', 'en_llamada']);

    const { data, error } = await q;
    if (error) return [];

    const rows = Array.isArray(data) ? data : [];
    return rows.filter((row) => {
      if (doctorId && row.assigned_doctor_id && String(row.assigned_doctor_id) === String(doctorId)) {
        return true;
      }
      if (!access.restricted) return true;
      if (!row.assigned_doctor_id) {
        const ck = canonicalizeCursoKey(row.curso_vida || '');
        return Boolean(ck && access.keySet.has(ck));
      }
      return false;
    });
  },

  /**
   * Obtiene credenciales y parámetros WSS del Softphone Virtual WebRTC para el puerto SIM elegido (29–32).
   */
  async getWebRtcConfig({ port = null, doctorName = '' } = {}) {
    try {
      const { data, error } = await supabase.functions.invoke('manual-caller', {
        body: {
          action: 'webrtc_config',
          port: port ? Number(port) : null,
          doctorName,
        },
      });
      if (error) return parseInvokeError(error);
      if (data?.ok) return data;
      return { ok: false, error: data?.error || 'No se pudo obtener la configuración WebRTC.' };
    } catch (e) {
      return { ok: false, error: e?.message || 'Error consultando configuración WebRTC.' };
    }
  },

  /**
   * Registra el inicio de una llamada WebRTC desde PC y reserva el puerto SIM en PostgreSQL.
   */
  async startWebRtcCall({
    port = 13,
    patientPhone = '',
    patientName = 'Paciente',
    patientDocument = '',
    patientId = null,
    doctorId = null,
    doctorName = 'Auxiliar de Enfermería',
    hospitalId = null,
    sourceEscalationId = null,
  } = {}) {
    try {
      const { data, error } = await supabase.functions.invoke('manual-caller', {
        body: {
          action: 'webrtc_start_call',
          port: Number(port),
          patientPhone,
          patientName,
          patientDocument,
          patientId: sanitizeUuid(patientId),
          doctorId: sanitizeUuid(doctorId),
          doctorName,
          hospitalId: sanitizeUuid(hospitalId),
          sourceEscalationId: sanitizeUuid(sourceEscalationId),
        },
      });
      if (error) return parseInvokeError(error);
      if (data?.ok) return data;
      return { ok: false, error: data?.error || 'No se pudo iniciar la llamada WebRTC.' };
    } catch (e) {
      return { ok: false, error: e?.message || 'Error registrando llamada WebRTC.' };
    }
  },

  /**
   * Libera el puerto SIM inmediatamente al colgar la llamada WebRTC.
   */
  async releaseWebRtcPort({ simPort = 0, callRecordId = null, durationSeconds = 0 } = {}) {
    try {
      const { data, error } = await supabase.functions.invoke('manual-caller', {
        body: {
          action: 'webrtc_release_port',
          simPort: Number(simPort || 0),
          callRecordId: sanitizeUuid(callRecordId),
          durationSeconds: Math.max(0, Number(durationSeconds || 0)),
        },
      });
      if (error) return parseInvokeError(error);
      return data || { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || 'Error liberando puerto SIM.' };
    }
  },
};
