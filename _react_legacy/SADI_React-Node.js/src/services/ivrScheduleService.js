// ==============================================================================
// VOICE SCHEDULE SERVICE - MOTOR AUTOMÁTICO DE TANDAS DE VOZ SADI 3280 (P1 -> P5)
// Programación de llamadas salientes automáticas por tandas de 25 pacientes cada 30 minutos
// Horario operativo oficial: 08:00 AM a 06:00 PM (20 Intervalos de 30 min = 500 llamadas/día)
// Reglas:
// 1. Ordenamiento estricto por prioridad clínica: P1 -> P2 -> P3 -> P4 -> P5
//    (los pacientes de mayor riesgo van en las primeras tandas; P5 sin riesgo al final del día).
// 2. Excedente sobre el tope diario de 500 llamadas (P4/P5) pasa automáticamente a
//    SMS y E-Mail de Respaldo (Reglas R1 / R2) para no dejar a ningún paciente por fuera.
// 3. Activación continua de la Resolución (solo Hospital): arranca desde la siguiente
//    tanda hábil según la hora de activación (ej. 10:20 -> arranca en 10:30) hasta apagarse.
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { DEFAULT_HOSPITAL_ID, STORAGE_KEYS, sanitizeUuid, getColombiaTodayIso } from '@/lib/sadiCore';
import { runWithSupabaseAuthRecovery } from '@/lib/utils';
import {
  classifyPatientCursoVidaKey,
  CURSO_KEY_TO_CODE,
  CURSO_VIDA_CONFIG,
  isMinorCursoVidaABC,
  buildMinorAcudienteOpening,
} from './cursoVidaConfig';
import { DEFAULT_ANTI_VOICEMAIL_CONFIG } from './antiVoicemailConfig';
import {
  DAILY_CALL_CAPACITY,
  getPriorityMeta,
  getPatientGruposRiesgo,
  isOperationalWorkday,
} from './callCapacityService';

// 20 Intervalos de 30 min: 08:00 AM a 05:30 PM (cubre 08:00 AM - 06:00 PM · 50 llam/h = 500/día)
export const IVR_TIME_SLOTS = [
  { id: 't1', hora: '08:00 AM', label: 'Tanda 1 (08:00 AM)', horaNum: 8.0, minutesFromMidnight: 480 },
  { id: 't2', hora: '08:30 AM', label: 'Tanda 2 (08:30 AM)', horaNum: 8.5, minutesFromMidnight: 510 },
  { id: 't3', hora: '09:00 AM', label: 'Tanda 3 (09:00 AM)', horaNum: 9.0, minutesFromMidnight: 540 },
  { id: 't4', hora: '09:30 AM', label: 'Tanda 4 (09:30 AM)', horaNum: 9.5, minutesFromMidnight: 570 },
  { id: 't5', hora: '10:00 AM', label: 'Tanda 5 (10:00 AM)', horaNum: 10.0, minutesFromMidnight: 600 },
  { id: 't6', hora: '10:30 AM', label: 'Tanda 6 (10:30 AM)', horaNum: 10.5, minutesFromMidnight: 630 },
  { id: 't7', hora: '11:00 AM', label: 'Tanda 7 (11:00 AM)', horaNum: 11.0, minutesFromMidnight: 660 },
  { id: 't8', hora: '11:30 AM', label: 'Tanda 8 (11:30 AM)', horaNum: 11.5, minutesFromMidnight: 690 },
  { id: 't9', hora: '12:00 M', label: 'Tanda 9 (12:00 M)', horaNum: 12.0, minutesFromMidnight: 720 },
  { id: 't10', hora: '12:30 PM', label: 'Tanda 10 (12:30 PM)', horaNum: 12.5, minutesFromMidnight: 750 },
  { id: 't11', hora: '01:00 PM', label: 'Tanda 11 (01:00 PM)', horaNum: 13.0, minutesFromMidnight: 780 },
  { id: 't12', hora: '01:30 PM', label: 'Tanda 12 (01:30 PM)', horaNum: 13.5, minutesFromMidnight: 810 },
  { id: 't13', hora: '02:00 PM', label: 'Tanda 13 (02:00 PM)', horaNum: 14.0, minutesFromMidnight: 840 },
  { id: 't14', hora: '02:30 PM', label: 'Tanda 14 (02:30 PM)', horaNum: 14.5, minutesFromMidnight: 870 },
  { id: 't15', hora: '03:00 PM', label: 'Tanda 15 (03:00 PM)', horaNum: 15.0, minutesFromMidnight: 900 },
  { id: 't16', hora: '03:30 PM', label: 'Tanda 16 (03:30 PM)', horaNum: 15.5, minutesFromMidnight: 930 },
  { id: 't17', hora: '04:00 PM', label: 'Tanda 17 (04:00 PM)', horaNum: 16.0, minutesFromMidnight: 960 },
  { id: 't18', hora: '04:30 PM', label: 'Tanda 18 (04:30 PM)', horaNum: 16.5, minutesFromMidnight: 990 },
  { id: 't19', hora: '05:00 PM', label: 'Tanda 19 (05:00 PM)', horaNum: 17.0, minutesFromMidnight: 1020 },
  { id: 't20', hora: '05:30 PM', label: 'Tanda 20 (05:30 PM)', horaNum: 17.5, minutesFromMidnight: 1050 },
];

export const MAX_PATIENTS_PER_BATCH = 25; // 20 tandas × 25 llamadas = 500 llamadas IA/día

const STORAGE_KEY_SCHEDULE = 'sadi_ivr_daily_schedule';
const STORAGE_KEY_CONFIG = STORAGE_KEYS.IVR_CONFIG;
const SCHEDULE_SCHEMA_VERSION = 'res3280_prio_v6';

const sanitizeHospitalUuid = (rawId) => {
  const s = String(rawId || '').trim();
  if (!s || s === 'hosp-001') return null;
  return sanitizeUuid(s);
};

/**
 * Calcula la siguiente tanda disponible a partir de una hora dada.
 * Ejemplo: si son las 10:20 AM -> devuelve Tanda 6 (10:30 AM) y minutesUntil = 10.
 * Si ya pasó la última tanda del día (17:30) -> devuelve Tanda 1 (08:00 AM) del siguiente día hábil.
 */
export function getNextTandaSlotForTime(nowDate = new Date()) {
  const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
  const next = IVR_TIME_SLOTS.find((s) => s.minutesFromMidnight >= nowMinutes);
  if (next) {
    return {
      slot: next,
      isNextWorkday: false,
      minutesUntil: Math.max(0, next.minutesFromMidnight - nowMinutes),
    };
  }
  return {
    slot: IVR_TIME_SLOTS[0],
    isNextWorkday: true,
    minutesUntil: 24 * 60 - nowMinutes + IVR_TIME_SLOTS[0].minutesFromMidnight,
  };
}

/**
 * Resuelve la fecha operativa (YYYY-MM-DD local). Si hoy es domingo o festivo,
 * avanza al siguiente día hábil para mostrar la cola operativa real de la Res. 3280.
 */
export function resolveOperationalDateISO(baseDate = new Date()) {
  const dt = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 12, 0, 0);
  for (let i = 0; i < 10; i++) {
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    if (isOperationalWorkday(iso)) return iso;
    dt.setDate(dt.getDate() + 1);
  }
  return `${baseDate.getFullYear()}-${String(baseDate.getMonth() + 1).padStart(2, '0')}-${String(baseDate.getDate()).padStart(2, '0')}`;
}

/**
 * Genera el guion personalizado para el agente de llamadas de la Resolución 3280.
 */
export const generateCallScript3280 = (patient) => {
  const cVida = (patient.cursoVida || patient.curso_vida || '').toLowerCase();
  const fullName = String(patient.nombre || patient.name || 'Paciente').trim() || 'Paciente';
  const firstName = fullName.split(' ')[0];
  const hito = patient.accion3280 || patient.programa3280 || 'valoración integral de salud';
  const hospital = 'EPS SADI Salud';

  // Regla obligatoria Cursos de Vida A (Primera Infancia), B (Infancia) y C (Adolescencia):
  // SIEMPRE comenzar con: "Hola! <tiempo>, me comunico con la persona o acudiente responsable de <nombre_paciente>."
  if (isMinorCursoVidaABC(patient)) {
    const saludoAcudiente = buildMinorAcudienteOpening(fullName);
    const isAdolescencia = cVida.includes('adolesc') || String(patient.cursoVidaId || '').toUpperCase() === 'C' || patient.curso_vida_key === 'adolescencia';
    const motivo = isAdolescencia
      ? 'Atención Integral del Adolescente y Salud Visual'
      : 'Control de Crecimiento, Desarrollo y Vacunación PAI';
    const mensaje = `Le hablamos de ${hospital}. Le recordamos que según la Ruta de Promoción y Mantenimiento de la Salud (Resolución 3280), a ${fullName} le corresponde su cita de: ${hito}.`;
    const instruccion = 'Para confirmar su asistencia a la cita programada presione 1. Para reagendar una nueva fecha presione 2.';
    return {
      motivo,
      saludo: saludoAcudiente,
      mensaje,
      instruccion,
      textoCompleto: `${saludoAcudiente} ${mensaje} ${instruccion}`,
    };
  }
  if (cVida.includes('juventud')) {
    return {
      motivo: 'Salud Integral de la Juventud y Tamizaje Preventivo',
      saludo: `Hola ${firstName}, te saludamos de ${hospital}.`,
      mensaje: `Por la Ruta de Salud de la Juventud (Resolución 3280), te corresponde tu cita de: ${hito}.`,
      instruccion: 'Para confirmar tu cita presiona 1. Para reagendar presiona 2.',
      textoCompleto: `Hola ${firstName}, te saludamos de ${hospital}. Por la Ruta de Salud de la Juventud (Resolución 3280), te corresponde tu cita de: ${hito}. Para confirmar tu cita presiona 1, para reagendar presiona 2.`,
    };
  }
  if (cVida.includes('adultez')) {
    return {
      motivo: 'Tamizaje de Riesgo Cardiovascular y Prevención Oncológica',
      saludo: `Estimado(a) ${firstName}, le saludamos de ${hospital}.`,
      mensaje: `Nos comunicamos para su control preventivo obligatorio bajo Resolución 3280: ${hito}.`,
      instruccion: 'Para confirmar su asistencia presione 1. Para solicitar reagendamiento presione 2.',
      textoCompleto: `Estimado(a) ${firstName}, le saludamos de ${hospital}. Nos comunicamos para su control preventivo obligatorio bajo Resolución 3280: ${hito}. Para confirmar su asistencia presione 1, para solicitar reagendamiento presione 2.`,
    };
  }
  if (cVida.includes('vejez')) {
    return {
      motivo: 'Valoración Geriátrica Integral del Adulto Mayor',
      saludo: `Apreciado(a) ${firstName}, le saludamos con especial atención de ${hospital}.`,
      mensaje: `Le recordamos su control médico preventivo de la Ruta de la Vejez: ${hito}.`,
      instruccion: 'Para confirmar su cita presione 1. Para reagendar presione 2.',
      textoCompleto: `Apreciado(a) ${firstName}, le saludamos con especial atención de ${hospital}. Le recordamos su control médico preventivo de la Ruta de la Vejez: ${hito}. Para confirmar su cita presione 1, para reagendar presione 2.`,
    };
  }
  return {
    motivo: 'Ruta Materno-Perinatal y Control Prenatal',
    saludo: `Hola ${firstName}, le saludamos de ${hospital}.`,
    mensaje: `Nos comunicamos para confirmar su cita prioritaria de la Ruta Materno-Perinatal: ${hito}.`,
    instruccion: 'Para confirmar su cita presione 1. Para reagendar presione 2.',
    textoCompleto: `Hola ${firstName}, le saludamos de ${hospital}. Nos comunicamos para confirmar su cita prioritaria de la Ruta Materno-Perinatal: ${hito}. Para confirmar su cita presione 1, para reagendar presione 2.`,
  };
};

const computePatientPriorityLocal = (p) => {
  if (Number(p.prioridad_llamada) >= 1 && Number(p.prioridad_llamada) <= 5) {
    return Number(p.prioridad_llamada);
  }
  const cursoKey = classifyPatientCursoVidaKey(p);
  const riesgos = getPatientGruposRiesgo(p);
  const riesgoIds = new Set(riesgos.map((r) => Number(r.id)));
  if (cursoKey === 'preventivo_mujer' || cursoKey === 'materno_perinatal' || riesgoIds.has(1)) return 1;
  if (riesgoIds.has(3)) return 2;
  if (cursoKey === 'primera_infancia' && riesgoIds.size > 0) return 3;
  if (riesgoIds.size > 0) return 4;
  return 5;
};

const hasValidEmail = (email) => {
  const e = String(email || '').trim();
  return e.includes('@') && e.includes('.') && !e.toLowerCase().startsWith('sin');
};

const hasDialablePhone = (phone) => {
  const raw = String(phone || '').trim();
  if (!raw || raw.toLowerCase().includes('sin tel')) return false;
  return raw.replace(/\D/g, '').length >= 7;
};

/**
 * Selecciona la tanda real de pacientes a marcar en vivo por Resolución 3280
 * respetando prioridad clínica (P1 -> P5), tope por tanda (25) y cupo diario restante.
 */
export function selectResolutionBatchToDispatch(
  scheduleItems = [],
  {
    preferredSlotId = null,
    maxBatchSize = MAX_PATIENTS_PER_BATCH,
    remainingQuota = DAILY_CALL_CAPACITY,
    allowAlreadyContactedFallback = false,
  } = {}
) {
  const safeItems = Array.isArray(scheduleItems) ? scheduleItems : [];
  const dialable = safeItems.filter((it) => hasDialablePhone(it?.telefono));
  const sortByPriority = (a, b) =>
    (Number(a?.prioridad) || 5) - (Number(b?.prioridad) || 5) ||
    (Number(a?.ordenCola) || 0) - (Number(b?.ordenCola) || 0);

  const allPending = dialable
    .filter((it) => !it.recallBlocked && (it.estado === 'programada' || it.estado === 'en_reintento'))
    .sort(sortByPriority);

  const effectiveLimit = Math.max(0, Math.min(Number(maxBatchSize) || MAX_PATIENTS_PER_BATCH, Number(remainingQuota ?? DAILY_CALL_CAPACITY)));
  if (effectiveLimit <= 0) {
    return {
      slotId: preferredSlotId || null,
      slotHora: IVR_TIME_SLOTS.find((s) => s.id === preferredSlotId)?.hora || null,
      items: [],
      isRelaunch: false,
      totalPendingInSchedule: allPending.length,
      quotaExhausted: true,
    };
  }

  let chosenSlotId = null;
  let candidates = [];
  let isRelaunch = false;

  if (allPending.length > 0) {
    if (preferredSlotId) {
      const inPreferred = allPending.filter((it) => it.slotId === preferredSlotId);
      if (inPreferred.length > 0) {
        chosenSlotId = preferredSlotId;
        candidates = inPreferred;
      }
    }
    if (candidates.length === 0) {
      const firstSlotWithPending = IVR_TIME_SLOTS.find((slot) =>
        allPending.some((it) => it.slotId === slot.id)
      );
      if (firstSlotWithPending) {
        chosenSlotId = firstSlotWithPending.id;
        candidates = allPending.filter((it) => it.slotId === firstSlotWithPending.id);
      } else {
        chosenSlotId = allPending[0]?.slotId || IVR_TIME_SLOTS[0].id;
        candidates = allPending;
      }
    }
  } else if (allowAlreadyContactedFallback && dialable.length > 0) {
    const eligibleForFallback = dialable.filter((it) => !it.recallBlocked);
    if (eligibleForFallback.length > 0) {
      isRelaunch = true;
      const sortedDialable = [...eligibleForFallback].sort(sortByPriority);
      chosenSlotId = preferredSlotId || sortedDialable[0]?.slotId || IVR_TIME_SLOTS[0].id;
      candidates = sortedDialable;
    }
  }

  const slotObj = IVR_TIME_SLOTS.find((s) => s.id === chosenSlotId) || IVR_TIME_SLOTS[0];
  return {
    slotId: chosenSlotId || slotObj.id,
    slotHora: slotObj.hora,
    items: candidates.slice(0, effectiveLimit),
    isRelaunch,
    totalPendingInSchedule: allPending.length,
    quotaExhausted: false,
  };
}

/**
 * Devuelve la siguiente tanda FUTURA válida para un reintento, garantizando que
 * un paciente sin contacto NUNCA quede varado en una tanda del pasado (ej. 09:00 AM cuando es 01:20 PM).
 */
export function resolveNextRetrySlot(curSlotIdx, nowDate = new Date()) {
  const nextUpcoming = getNextTandaSlotForTime(nowDate);
  const safeCurIdx = Number.isInteger(curSlotIdx) && curSlotIdx >= 0 ? curSlotIdx : 0;

  if (!nextUpcoming.isNextWorkday) {
    const minFutureIdx = IVR_TIME_SLOTS.findIndex((s) => s.id === nextUpcoming.slot.id);
    if (minFutureIdx >= 0) {
      // Si la tanda actual ya quedó en el pasado (< minFutureIdx), saltar directo a la próxima tanda activa.
      // Si la tanda actual es presente o futura (>= minFutureIdx), avanzar a la tanda siguiente.
      const targetIdx = safeCurIdx < minFutureIdx ? minFutureIdx : safeCurIdx + 1;
      if (targetIdx < IVR_TIME_SLOTS.length) {
        return { slot: IVR_TIME_SLOTS[targetIdx], slotIndex: targetIdx };
      }
      return null;
    }
  }

  // Fuera de horario laboral (> 05:30 PM) o fallback: solo avanzar si existe tanda posterior
  const fallbackIdx = safeCurIdx + 1;
  if (fallbackIdx < IVR_TIME_SLOTS.length) {
    return { slot: IVR_TIME_SLOTS[fallbackIdx], slotIndex: fallbackIdx };
  }
  return null;
}

/**
 * Reubica automáticamente cualquier paciente sin contacto ('programada' o 'en_reintento')
 * que haya quedado en una tanda anterior a la hora actual hacia las tandas activas/próximas
 * del día (desde la próxima tanda hábil en adelante, orden P1 -> P5 y máx. 25/tanda).
 */
export function rolloverPastPendingSlots(schedule, nowDate = new Date()) {
  if (!schedule || !Array.isArray(schedule.items) || schedule.items.length === 0) {
    return { schedule, movedCount: 0, targetSlotId: getNextTandaSlotForTime(nowDate).slot.id };
  }

  const todayIso = getColombiaTodayIso(nowDate);
  if (schedule.fecha && schedule.fecha !== todayIso) {
    return { schedule, movedCount: 0, targetSlotId: IVR_TIME_SLOTS[0].id };
  }

  const nextUpcoming = getNextTandaSlotForTime(nowDate);
  if (nextUpcoming.isNextWorkday) {
    return { schedule, movedCount: 0, targetSlotId: IVR_TIME_SLOTS[0].id };
  }

  const minFutureIdx = IVR_TIME_SLOTS.findIndex((s) => s.id === nextUpcoming.slot.id);
  if (minFutureIdx <= 0) {
    return { schedule, movedCount: 0, targetSlotId: nextUpcoming.slot.id };
  }

  // Identificar pacientes sin contacto atrapados en tandas anteriores (< minFutureIdx)
  const strandedIds = new Set();
  const slotCounts = new Array(IVR_TIME_SLOTS.length).fill(0);

  for (const item of schedule.items) {
    const idx = IVR_TIME_SLOTS.findIndex((s) => s.id === item.slotId);
    const isPending = item.estado === 'programada' || item.estado === 'en_reintento';
    if (isPending && idx >= 0 && idx < minFutureIdx) {
      strandedIds.add(item.id);
    } else if (idx >= minFutureIdx && idx < IVR_TIME_SLOTS.length) {
      slotCounts[idx] += 1;
    }
  }

  if (strandedIds.size === 0) {
    return { schedule, movedCount: 0, targetSlotId: nextUpcoming.slot.id };
  }

  const strandedSorted = schedule.items
    .filter((it) => strandedIds.has(it.id))
    .sort(
      (a, b) =>
        (Number(a.prioridad) || 5) - (Number(b.prioridad) || 5) ||
        (Number(a.ordenCola) || 0) - (Number(b.ordenCola) || 0)
    );

  const assignmentById = new Map();
  let cursorSlot = minFutureIdx;
  for (const it of strandedSorted) {
    while (cursorSlot < IVR_TIME_SLOTS.length - 1 && slotCounts[cursorSlot] >= MAX_PATIENTS_PER_BATCH) {
      cursorSlot += 1;
    }
    const targetSlot = IVR_TIME_SLOTS[cursorSlot] || nextUpcoming.slot;
    slotCounts[cursorSlot] = (slotCounts[cursorSlot] || 0) + 1;
    assignmentById.set(it.id, { slot: targetSlot, slotIndex: cursorSlot });
  }

  const nextItems = schedule.items.map((item) => {
    const target = assignmentById.get(item.id);
    if (!target) return item;
    return {
      ...item,
      slotId: target.slot.id,
      slotHora: target.slot.hora,
      slotIndex: target.slotIndex,
      ultimaInteraccion:
        item.ultimaInteraccion ||
        `Reubicado automáticamente a tanda activa ${target.slot.hora} (pendiente de contacto)`,
    };
  });

  const updatedSchedule = {
    ...schedule,
    items: nextItems,
    updatedAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(updatedSchedule));
  } catch {
    // ignore storage errors in tests / restricted environments
  }

  return {
    schedule: updatedSchedule,
    movedCount: strandedIds.size,
    targetSlotId: nextUpcoming.slot.id,
  };
}

/**
 * Aplica al cronograma diario el resultado REAL devuelto por `liveCallLifecycleService.executeLiveCall`
 * sin simulaciones inventadas, persistiendo el avance en localStorage.
 */
export function applyRealCallOutcomeToSchedule(
  currentSchedule,
  itemId,
  callResult,
  cfgOverride = null,
  nowDate = new Date()
) {
  if (!currentSchedule || !Array.isArray(currentSchedule.items)) {
    return { schedule: currentSchedule, outcomeType: 'unchanged', nextRetrySlotHora: null };
  }

  const cfg = cfgOverride || ivrScheduleService.getConfig();
  const nowStr = nowDate.toLocaleTimeString('es-CO', {
    hour: '2-digit',
    minute: '2-digit',
  });
  let outcomeType = 'unchanged';
  let nextRetrySlotHora = null;

  const nextItems = currentSchedule.items.map((rawItem) => {
    if (rawItem.id !== itemId) return rawItem;
    const item = {
      ...rawItem,
      historialIntentos: Array.isArray(rawItem.historialIntentos) ? [...rawItem.historialIntentos] : [],
      gestionHumana: {
        requerida: false,
        atendido: false,
        fechaGestion: null,
        responsable: null,
        notas: '',
        ...(rawItem.gestionHumana || {}),
      },
    };

    const nextIntentos = (item.intentos || 0) + 1;
    item.intentos = nextIntentos;

    const isBlockedByRecall = Boolean(callResult?.blockedByRecallGuard);
    const isSuccess = Boolean(callResult?.ok && callResult?.outcome === 'success');
    const durationSec = Math.max(0, Math.round(Number(callResult?.durationSeconds || 0)));
    const reason = String(callResult?.endedReason || callResult?.reason || callResult?.message || '').trim();

    if (isBlockedByRecall) {
      item.intentos = rawItem.intentos || 0;
      item.estado = 'confirmada';
      item.recallBlocked = true;
      item.recallBlockReason = callResult?.reason || 'ya_contactado_exitosamente';
      item.resultadoDTMF = '1_confirmo';
      item.deteccionBuzon = false;
      item.ultimaInteraccion =
        callResult?.message ||
        `${nowStr} - Bloqueo anti-rellamada: paciente ya tiene cita agendada o llamada Res. 3280 exitosa`;
      outcomeType = 'confirmed';
      return item;
    }

    if (isSuccess) {
      item.estado = 'confirmada';
      item.recallBlocked = true;
      item.recallBlockReason = 'ya_contactado_exitosamente';
      item.resultadoDTMF = '1_confirmo';
      item.deteccionBuzon = false;
      item.ultimaInteraccion = `${nowStr} - Llamada Res. 3280 completada (${durationSec}s)`;
      item.historialIntentos.push({
        tanda: item.slotHora || 'En vivo',
        hora: nowStr,
        resultado: `Llamada Res. 3280 completada (${durationSec}s)`,
      });
      outcomeType = 'confirmed';
      return item;
    }

    const isVoicemail = /voicemail|buzon|machine|early_media/i.test(reason);
    const curSlotIdx = IVR_TIME_SLOTS.findIndex((s) => s.id === item.slotId);
    const retryTarget = resolveNextRetrySlot(curSlotIdx, nowDate);
    const nextSlot = retryTarget?.slot || null;
    const nextSlotIdx = retryTarget?.slotIndex ?? curSlotIdx + 1;
    const autoRetry = Boolean(cfg.retryUntilAnswered || cfg.autoRequeueNextTanda);
    const shouldRetry = autoRetry
      ? Boolean(nextSlot)
      : Boolean(nextSlot) && nextIntentos < (Number(cfg.maxRetriesPerDay) || 3);

    item.deteccionBuzon = isVoicemail;
    if (isVoicemail) {
      item.resultadoDTMF = 'buzon';
    }

    if (shouldRetry && nextSlot) {
      item.estado = 'en_reintento';
      item.slotId = nextSlot.id;
      item.slotHora = nextSlot.hora;
      item.slotIndex = nextSlotIdx;
      nextRetrySlotHora = nextSlot.hora;
      item.ultimaInteraccion = `${nowStr} - Sin contacto (${reason || 'fallida'}). Reasignado a tanda ${nextSlot.hora}`;
      item.historialIntentos.push({
        tanda: rawItem.slotHora || 'En vivo',
        hora: nowStr,
        resultado: `Sin contacto (${reason || 'fallida'}) → Reintento ${nextSlot.hora}`,
      });
      outcomeType = 'reassigned';
    } else {
      item.estado = 'caso_aislado_humano';
      item.gestionHumana.requerida = true;
      item.gestionHumana.atendido = false;
      item.ultimaInteraccion = `${nowStr} - Sin contacto (${reason || 'fallida'}). Derivado a Gestión Humana`;
      item.historialIntentos.push({
        tanda: rawItem.slotHora || 'En vivo',
        hora: nowStr,
        resultado: `Sin contacto (${reason || 'fallida'}) → Gestión Humana`,
      });
      outcomeType = 'human';
    }

    return item;
  });

  const updatedSchedule = {
    ...currentSchedule,
    items: nextItems,
    updatedAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(updatedSchedule));
  } catch {
    // ignore storage errors in tests / restricted environments
  }

  return { schedule: updatedSchedule, outcomeType, nextRetrySlotHora };
}

function computeAgeYearsOnDate(birthdateRaw, refDate) {
  if (!birthdateRaw) return null;
  const parts = String(birthdateRaw).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || !Number.isFinite(parts[0])) return null;
  let age = refDate.getUTCFullYear() - parts[0];
  const m = refDate.getUTCMonth() + 1 - parts[1];
  if (m < 0 || (m === 0 && refDate.getUTCDate() < parts[2])) age -= 1;
  return age >= 0 ? age : null;
}

function isApproachingCursoLimit(birthdateRaw, nowDate = new Date(), maxDays = 30) {
  const BOUNDARY_AGES = new Set([6, 12, 18, 29, 60]);
  if (!birthdateRaw) return false;
  const parts = String(birthdateRaw).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || !Number.isFinite(parts[0])) return false;
  const nowCo = new Date(nowDate.getTime() - 5 * 3600 * 1000);
  const curY = nowCo.getUTCFullYear();
  let nextBday = new Date(Date.UTC(curY, parts[1] - 1, parts[2]));
  const todayUtc = new Date(Date.UTC(curY, nowCo.getUTCMonth(), nowCo.getUTCDate()));
  if (nextBday.getTime() < todayUtc.getTime()) {
    nextBday = new Date(Date.UTC(curY + 1, parts[1] - 1, parts[2]));
  }
  const daysUntil = Math.round((nextBday.getTime() - todayUtc.getTime()) / 86400000);
  const turningAge = nextBday.getUTCFullYear() - parts[0];
  return daysUntil >= 0 && daysUntil <= maxDays && BOUNDARY_AGES.has(turningAge);
}

/**
 * Hidrata en tiempo real el control clínico anti-rellamada desde PostgreSQL SADI:
 * - Si un paciente ya tiene una cita programada/confirmada pendiente por asistir, O
 * - Ya atendió exitosamente su llamada de Res. 3280 (sin haber asistido aún a cita previa,
 *   sin haber cumplido un año nuevo y sin prioridad próxima a cambio de curso de vida),
 * queda bloqueado para nuevas llamadas automáticas (`recallBlocked: true`, `estado: 'confirmada'`).
 */
export async function hydrateScheduleRecallGuards(schedule, nowDate = new Date()) {
  if (!schedule || !Array.isArray(schedule.items) || schedule.items.length === 0) {
    return schedule;
  }

  const uniquePids = Array.from(
    new Set(
      schedule.items
        .map((it) => sanitizeUuid(it?.patientId || it?.pacienteId))
        .filter(Boolean)
    )
  );
  if (uniquePids.length === 0) return schedule;

  const nowCo = new Date(nowDate.getTime() - 5 * 3600 * 1000);
  const startOfTodayUtc = new Date(
    Date.UTC(nowCo.getUTCFullYear(), nowCo.getUTCMonth(), nowCo.getUTCDate(), 5, 0, 0)
  );

  const apptsByPid = new Map();
  const callsByPid = new Map();

  try {
    const CHUNK = 100;
    for (let i = 0; i < uniquePids.length; i += CHUNK) {
      const slice = uniquePids.slice(i, i + CHUNK);
      const [apptsRes, sessionsRes] = await Promise.all([
        Promise.resolve(
          supabase
            .from('appointments')
            .select('id, patient_id, start_at, end_at, status, notes, updated_at')
            .in('patient_id', slice)
            .order('start_at', { ascending: false })
            .limit(400)
        ).catch(() => ({ data: [] })),
        Promise.resolve(
          supabase
            .from('vapi_agent_sessions')
            .select('id, patient_id, estado_llamada, duracion_segundos, motivo_llamada, created_at')
            .in('patient_id', slice)
            .eq('estado_llamada', 'completada')
            .gt('duracion_segundos', 0)
            .order('created_at', { ascending: false })
            .limit(400)
        ).catch(() => ({ data: [] })),
      ]);

      for (const a of apptsRes?.data || []) {
        const pid = String(a?.patient_id || '');
        if (!pid) continue;
        if (!apptsByPid.has(pid)) apptsByPid.set(pid, []);
        apptsByPid.get(pid).push(a);
      }
      for (const s of sessionsRes?.data || []) {
        const pid = String(s?.patient_id || '');
        const mot = String(s?.motivo_llamada || '').trim();
        if (!pid || /^campa[nñ]a\s*:/i.test(mot)) continue;
        if (!callsByPid.has(pid)) callsByPid.set(pid, []);
        callsByPid.get(pid).push(s);
      }
    }
  } catch {
    return schedule;
  }

  const CLOSED_APPT = new Set(['cancelada', 'cancelled', 'completada', 'completed', 'atendida', 'no_show', 'inasistio', 'inasistente']);
  const ATTENDED_APPT = new Set(['completada', 'completed', 'atendida']);

  let changed = false;
  const nextItems = schedule.items.map((item) => {
    const pid = sanitizeUuid(item?.patientId || item?.pacienteId);
    if (!pid) return item;

    const pAppts = apptsByPid.get(pid) || [];
    const pCalls = callsByPid.get(pid) || [];

    const upcoming = pAppts.find((a) => {
      const st = String(a?.status || '').trim().toLowerCase();
      if (CLOSED_APPT.has(st)) return false;
      const ms = Date.parse(String(a?.start_at || ''));
      return Number.isFinite(ms) && ms >= startOfTodayUtc.getTime();
    });

    if (upcoming) {
      changed = true;
      const dtLabel = new Date(upcoming.start_at).toLocaleString('es-CO', {
        timeZone: 'America/Bogota',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      return {
        ...item,
        estado: 'confirmada',
        recallBlocked: true,
        recallBlockReason: 'cita_pendiente_programada',
        upcomingAppointmentAt: upcoming.start_at,
        resultadoDTMF: '1_confirmo',
        ultimaInteraccion: `Cita ya programada (${dtLabel}) · No re-llamar hasta asistir`,
      };
    }

    const lastCall = pCalls[0] || null;
    if (lastCall) {
      const lastMs = Date.parse(String(lastCall.created_at || ''));
      const lastDate = Number.isFinite(lastMs) ? new Date(lastMs) : nowDate;
      const attendedAfter = pAppts.some((a) => {
        const st = String(a?.status || '').trim().toLowerCase();
        if (!ATTENDED_APPT.has(st)) return false;
        const ms = Date.parse(String(a?.updated_at || a?.end_at || a?.start_at || ''));
        return Number.isFinite(ms) && Number.isFinite(lastMs) && ms > lastMs;
      });
      const ageAtCall = computeAgeYearsOnDate(item.birthdate || item.fecha_nacimiento, lastDate);
      const ageNow = computeAgeYearsOnDate(item.birthdate || item.fecha_nacimiento, nowCo);
      const turnedOlder = ageAtCall !== null && ageNow !== null && ageNow > ageAtCall;
      const daysSince = Number.isFinite(lastMs) ? (nowDate.getTime() - lastMs) / 86400000 : 0;
      const priorityBoundaryReopen =
        Number(item.prioridad || 5) <= 3 &&
        isApproachingCursoLimit(item.birthdate || item.fecha_nacimiento, nowDate, 30) &&
        daysSince >= 7;

      if (!attendedAfter && !turnedOlder && !priorityBoundaryReopen) {
        changed = true;
        const callDateLabel = Number.isFinite(lastMs)
          ? new Date(lastMs).toLocaleDateString('es-CO', { timeZone: 'America/Bogota' })
          : getColombiaTodayIso(nowDate);
        return {
          ...item,
          estado: 'confirmada',
          recallBlocked: true,
          recallBlockReason: 'ya_contactado_exitosamente',
          lastCompletedCallAt: lastCall.created_at,
          resultadoDTMF: '1_confirmo',
          ultimaInteraccion: `Llamada Res. 3280 atendida (${callDateLabel}) · No re-llamar`,
        };
      }
    }

    return item;
  });

  if (!changed) return schedule;

  const updated = {
    ...schedule,
    items: nextItems,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(updated));
  } catch { }
  return updated;
}

export const ivrScheduleService = {
  /**
   * Obtiene la configuración del motor de llamadas de voz IA y estado de activación de la Resolución 3280
   */
  getConfig() {
    const defaultCfg = {
      isLiveEnabled: false,
      resolutionActive: false,
      resolutionActivatedAt: null,
      resolutionStartSlotId: null,
      resolutionDispatchedByDate: {},
      batchSize: MAX_PATIENTS_PER_BATCH,
      maxRetriesPerDay: IVR_TIME_SLOTS.length,
      retryUntilAnswered: true,
      startSlot: '08:00 AM',
      endSlot: '06:00 PM',
      voiceId: 'pFZP5JQG7iQjIQuC4Bku',
      dtmfConfirmation: true,
      ...DEFAULT_ANTI_VOICEMAIL_CONFIG,
    };
    try {
      const stored = localStorage.getItem(STORAGE_KEY_CONFIG);
      return stored ? { ...defaultCfg, ...JSON.parse(stored) } : defaultCfg;
    } catch {
      return defaultCfg;
    }
  },

  /**
   * Guarda la configuración del motor en localStorage y persiste parámetros anti-buzón en BD SADI.
   */
  saveConfig(newConfig, hospitalId = null) {
    const merged = { ...this.getConfig(), ...newConfig };
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(merged));
    if (hospitalId) {
      supabase
        .from('ivr_anti_voicemail_config')
        .upsert(
          {
            hospital_id: hospitalId,
            anti_voicemail_enabled: Boolean(merged.antiVoicemail),
            early_media_pre_answer: Boolean(merged.earlyMediaPreAnswer),
            pre_answer_ring_timeout_sec: Math.round(Number(merged.preAnswerRingTimeoutSec) || 19),
            sip_cancel_on_183_voicemail: Boolean(merged.sipCancelOn183Voicemail),
            voicemail_provider: merged.voicemailProvider || 'vapi',
            backoff_start_seconds: Number(merged.backoffStartAtSeconds) || 1.5,
            backoff_frequency_seconds: Math.max(2.5, Number(merged.backoffFrequencySeconds) || 2.5),
            backoff_max_retries: Math.round(Number(merged.backoffMaxRetries) || 3),
            beep_max_await_seconds: Math.round(Number(merged.beepMaxAwaitSeconds) || 0),
            voicemail_action: merged.voicemailAction || 'hangup_silent',
            auto_requeue_next_tanda: Boolean(merged.autoRequeueNextTanda),
            auto_sms_fallback_exhausted: Boolean(merged.autoSmsFallbackOnExhausted),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'hospital_id' }
        )
        .then(() => null)
        .catch(() => null);
    }
    return merged;
  },

  /**
   * Activa la ejecución automática continua de la Resolución 3280 desde la tanda indicada
   * (o desde la próxima tanda disponible según la hora actual, ej. 10:20 -> 10:30).
   */
  activateResolution(startSlotId = null, hospitalId = null) {
    const now = new Date();
    const nextInfo = getNextTandaSlotForTime(now);
    const resolvedSlotId = startSlotId || nextInfo.slot.id;
    return this.saveConfig(
      {
        resolutionActive: true,
        isLiveEnabled: true,
        resolutionActivatedAt: now.toISOString(),
        resolutionStartSlotId: resolvedSlotId,
      },
      hospitalId
    );
  },

  /**
   * Detiene la ejecución continua de la Resolución 3280 hasta que vuelva a activarse.
   */
  deactivateResolution(hospitalId = null) {
    return this.saveConfig(
      {
        resolutionActive: false,
        isLiveEnabled: false,
      },
      hospitalId
    );
  },

  /**
   * Marca una tanda como despachada en una fecha específica para evitar duplicados.
   */
  markSlotDispatched(dateISO, slotId) {
    const cfg = this.getConfig();
    const byDate = { ...(cfg.resolutionDispatchedByDate || {}) };
    const existing = Array.isArray(byDate[dateISO]) ? byDate[dateISO] : [];
    if (!existing.includes(slotId)) {
      byDate[dateISO] = [...existing, slotId];
    }
    return this.saveConfig({ resolutionDispatchedByDate: byDate });
  },

  /**
   * Quita la marca de despachada de una tanda futura cuando recibe pacientes reubicados o en reintento.
   */
  clearSlotDispatched(dateISO, slotId) {
    const cfg = this.getConfig();
    const byDate = { ...(cfg.resolutionDispatchedByDate || {}) };
    const existing = Array.isArray(byDate[dateISO]) ? byDate[dateISO] : [];
    if (existing.includes(slotId)) {
      byDate[dateISO] = existing.filter((id) => id !== slotId);
      return this.saveConfig({ resolutionDispatchedByDate: byDate });
    }
    return cfg;
  },

  /**
   * Obtiene el cronograma diario REAL de la Resolución 3280 desde Postgres
   * estrictamente ordenado por prioridad clínica (P1 -> P2 -> P3 -> P4 -> P5).
   * - Top 500 -> Cola de voz en 20 tandas de 25 pacientes (08:00 AM - 05:30 PM).
   * - Excedente > 500 (P4/P5) -> Derivación automática a SMS/E-Mail Respaldo (R1-04).
   * - Candidatos R1/R2 -> Pacientes de baja prioridad (P5 sin riesgo y P4) listos para SMS/E-Mail.
   */
  async getDailySchedule(hospitalId = null, forceRefresh = false, requestedDateISO = null) {
    const opDateISO = requestedDateISO || resolveOperationalDateISO(new Date());

    if (!forceRefresh) {
      try {
        const cached = localStorage.getItem(STORAGE_KEY_SCHEDULE);
        if (cached) {
          const parsed = JSON.parse(cached);
          // NUNCA devolver caché vacía (0 pacientes) para evitar cache poisoning ante fallos transitorios o JWT expirado
          if (
            parsed.schemaVersion === SCHEDULE_SCHEMA_VERSION &&
            parsed.fecha === opDateISO &&
            parsed.dailyCap === DAILY_CALL_CAPACITY &&
            Array.isArray(parsed.items) &&
            parsed.items.length > 0 &&
            Number(parsed.totalUniversoBD || 0) > 0 &&
            Array.isArray(parsed.alternateChannelItems)
          ) {
            const rolled = rolloverPastPendingSlots(parsed, new Date());
            return await hydrateScheduleRecallGuards(rolled.schedule);
          }
        }
      } catch (e) {
        console.warn('Error leyendo caché de cronograma diario:', e);
      }
    }

    let targetHospId = sanitizeHospitalUuid(hospitalId);
    let totalUniversoBD = 0;
    let allDayRows = [];
    let dayTotalAll = 0;
    let llamadasIaCount = 0;
    let smsRespaldoCount = 0;
    let priorityCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };

    const fetchDayFromPostgres = async (hospUuid) => {
      const [demoRes, firstPageRes] = await Promise.all([
        runWithSupabaseAuthRecovery(
          supabase,
          () => supabase.rpc('get_dashboard_patient_demography', { p_hospital_id: hospUuid }),
          20000,
          'Timeout consultando censo BD'
        ).catch((err) => ({ data: null, error: err })),
        runWithSupabaseAuthRecovery(
          supabase,
          () =>
            supabase.rpc('get_cronograma_day_patients_paginated', {
              p_hospital_id: hospUuid,
              p_date: opDateISO,
              p_filter_type: 'all',
              p_item_key: null,
              p_doctor_cursos: null,
              p_search: null,
              p_page: 1,
              p_page_size: 200,
            }),
          25000,
          'Timeout consultando cola diaria Res. 3280'
        ),
      ]);

      let universo = 0;
      if (Array.isArray(demoRes?.data) && demoRes.data[0]?.total_patients) {
        universo = Number(demoRes.data[0].total_patients);
      }

      const d1 = firstPageRes?.data;
      if (firstPageRes?.error) {
        console.warn('Error RPC get_cronograma_day_patients_paginated:', firstPageRes.error);
      }

      let rows = [];
      let totalDay = 0;
      let llamIa = 0;
      let smsResp = 0;
      let prioMap = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };

      if (!firstPageRes?.error && d1) {
        totalDay = Number(d1.day_total_all || d1.total_count || 0);
        llamIa = Number(d1.llamadas_ia || Math.min(totalDay, DAILY_CALL_CAPACITY));
        smsResp = Number(d1.sms_respaldo || Math.max(0, totalDay - DAILY_CALL_CAPACITY));
        if (d1.priority_counts) {
          prioMap = {
            1: Number(d1.priority_counts['1'] || 0),
            2: Number(d1.priority_counts['2'] || 0),
            3: Number(d1.priority_counts['3'] || 0),
            4: Number(d1.priority_counts['4'] || 0),
            5: Number(d1.priority_counts['5'] || 0),
          };
        }
        rows = Array.isArray(d1.rows) ? [...d1.rows] : [];

        const totalPages = Math.min(4, Math.ceil(totalDay / 200));
        if (totalPages > 1) {
          const restPromises = [];
          for (let pg = 2; pg <= totalPages; pg++) {
            restPromises.push(
              runWithSupabaseAuthRecovery(
                supabase,
                () =>
                  supabase.rpc('get_cronograma_day_patients_paginated', {
                    p_hospital_id: hospUuid,
                    p_date: opDateISO,
                    p_filter_type: 'all',
                    p_item_key: null,
                    p_doctor_cursos: null,
                    p_search: null,
                    p_page: pg,
                    p_page_size: 200,
                  }),
                25000,
                `Timeout página ${pg} cola diaria`
              )
            );
          }
          const restResults = await Promise.all(restPromises);
          restResults.forEach((r) => {
            if (!r?.error && Array.isArray(r?.data?.rows)) {
              rows.push(...r.data.rows);
            }
          });
        }
      }

      return { universo, rows, totalDay, llamIa, smsResp, prioMap };
    };

    try {
      let fetched = await fetchDayFromPostgres(targetHospId);
      // Si el hospital_id de sesión vino sin pacientes (ej. alias de hospital de prueba) o falló el primer intento, reintentar con censo global (NULL)
      if (fetched.rows.length === 0 && targetHospId !== null) {
        const globalRetry = await fetchDayFromPostgres(null);
        if (globalRetry.rows.length > 0) {
          fetched = globalRetry;
          targetHospId = null;
        }
      } else if (fetched.rows.length === 0) {
        // Reintento limpio por si hubo fallo transitorio de red/JWT en arranque
        const cleanRetry = await fetchDayFromPostgres(null);
        if (cleanRetry.rows.length > 0) {
          fetched = cleanRetry;
        }
      }

      totalUniversoBD = fetched.universo;
      allDayRows = fetched.rows;
      dayTotalAll = fetched.totalDay;
      llamadasIaCount = fetched.llamIa;
      smsRespaldoCount = fetched.smsResp;
      priorityCounts = fetched.prioMap;
    } catch (e) {
      console.error('Error cargando cohorte diaria priorizada Res. 3280:', e);
    }

    // Normalizar y garantizar orden ESTRICTO por prioridad: P1 -> P2 -> P3 -> P4 -> P5
    const normalizedAll = allDayRows
      .map((p, idx) => {
        const cursoKey = classifyPatientCursoVidaKey(p);
        const cursoCfg = CURSO_VIDA_CONFIG[cursoKey];
        const cursoCode = p.curso_code || CURSO_KEY_TO_CODE[cursoKey] || 'E';
        const resolvedCursoLabel = cursoCfg?.nombre || p.curso_vida || 'Adultez';
        const prioridad = computePatientPriorityLocal(p);
        const prioMeta = getPriorityMeta(prioridad);
        const riesgosArr = Array.isArray(p.grupos_riesgo) ? p.grupos_riesgo.filter(Boolean) : [];
        const accion3280 = p.accion_3280 || 'Valoración Integral Res. 3280';
        const cups3280 = p.cups_3280 || '890201';
        const emailVal = String(p.email || '').trim();
        const emailValid = hasValidEmail(emailVal);

        const callScript = generateCallScript3280({
          nombre: p.name || p.nombre,
          cursoVida: resolvedCursoLabel,
          curso_vida: p.curso_vida || cursoKey,
          curso_vida_key: cursoKey,
          cursoVidaId: cursoCode,
          birthdate: p.birthdate || null,
          edad: p.edad ?? null,
          accion3280,
          programa3280: accion3280,
        });

        return {
          id: `ivr-item-${p.patient_id || p.id || idx}`,
          patientId: p.patient_id || p.id,
          nombre: p.name || p.nombre || 'Paciente sin nombre',
          documento: p.document || p.documento || 'N/A',
          tipo_documento: p.tipo_documento || 'CC',
          telefono: p.phone || p.telefono || 'Sin teléfono',
          email: emailVal,
          hasValidEmail: emailValid,
          direccion: p.address || p.direccion || 'Santiago de Cali',
          ciudad: p.city || p.ciudad || 'Santiago de Cali',
          zona: p.zona || 'Urbana',
          comuna: p.comuna || '',
          barrio: p.barrio || '',
          cursoVida: resolvedCursoLabel,
          curso_vida_key: cursoKey,
          cursoVidaId: cursoCode,
          curso_vida: p.curso_vida || cursoKey,
          grupo_riesgo: p.grupo_riesgo || null,
          grupos_riesgo: riesgosArr,
          program: p.program || p.programa || '',
          birthdate: p.birthdate || null,
          fecha_nacimiento: p.birthdate || null,
          sex: p.sex || p.sexo || null,
          sexo: p.sex || p.sexo || null,
          doctorId: p.doctor_id || null,
          doctor_id: p.doctor_id || null,
          edad: Number(p.edad ?? 0),
          programa3280: accion3280,
          accion3280,
          cups: cups3280,
          prioridad,
          prioridadLabel: prioMeta.shortLabel,
          prioridadCode: prioMeta.code,
          canalAsignado: p.canal_asignado || 'Llamada IA (Voz)',
          globalRank: Number(p.global_rank || idx + 1),
          script: callScript,
          hospitalId: p.hospital_id || targetHospId || DEFAULT_HOSPITAL_ID,
          estado: 'programada',
          intentos: 0,
          historialIntentos: [],
          ultimaInteraccion: null,
          resultadoDTMF: null,
          gestionHumana: {
            requerida: false,
            atendido: false,
            fechaGestion: null,
            responsable: null,
            notas: '',
          },
        };
      })
      .sort((a, b) => {
        if (a.prioridad !== b.prioridad) return a.prioridad - b.prioridad;
        if (a.globalRank !== b.globalRank) return a.globalRank - b.globalRank;
        return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
      });

    // Top 500 entran a las Tandas de Voz (25 por tanda, en orden estricto P1 -> P5).
    // Para el día en curso, arrancar desde la próxima tanda activa para nunca dejar pacientes varados en horas ya pasadas.
    const voiceQueue = normalizedAll.slice(0, DAILY_CALL_CAPACITY);
    const overflowQueue = normalizedAll.slice(DAILY_CALL_CAPACITY);
    const isTodaySchedule = opDateISO === getColombiaTodayIso();
    const nextUpcoming = getNextTandaSlotForTime(new Date());
    const baseSlotIdx =
      isTodaySchedule && !nextUpcoming.isNextWorkday
        ? Math.max(0, IVR_TIME_SLOTS.findIndex((s) => s.id === nextUpcoming.slot.id))
        : 0;

    const scheduleItems = voiceQueue.map((item, idx) => {
      const slotIdx = Math.min(baseSlotIdx + Math.floor(idx / MAX_PATIENTS_PER_BATCH), IVR_TIME_SLOTS.length - 1);
      const slot = IVR_TIME_SLOTS[slotIdx] || IVR_TIME_SLOTS[0];
      return {
        ...item,
        ordenCola: idx + 1,
        canalAsignado: 'Llamada IA (Voz)',
        slotId: slot.id,
        slotHora: slot.hora,
        slotIndex: slotIdx,
      };
    });

    // Lista R1 / R2: Desborde (>500) primero, luego todos los candidatos de baja prioridad (P5 primero, luego P4)
    const buildAltRecord = (item, isOverflow) => {
      const canalAlterno = item.hasValidEmail ? 'SMS (R1) + E-Mail (R2)' : 'SMS (R1)';
      const regla = isOverflow
        ? 'R1-04 · Desborde > 500 llamadas'
        : item.prioridad === 5
        ? 'R1 / R2 · Baja Prioridad (P5 Sin Riesgo)'
        : 'R1 / R2 · Respaldo Secundario (P4 Crónicos)';
      const estadoAlterno = isOverflow ? 'desborde_activo' : 'respaldo_disponible';
      return {
        ...item,
        isOverflow,
        canalAlterno,
        reglaAlterna: regla,
        estadoAlterno,
      };
    };

    const overflowAlt = overflowQueue.map((it) => buildAltRecord(it, true));
    const lowPrioInVoice = scheduleItems
      .filter((it) => it.prioridad >= 4)
      .sort((a, b) => b.prioridad - a.prioridad || b.ordenCola - a.ordenCola) // P5 primero (los últimos de la cola de voz son los primeros en pasar a SMS/E-Mail si falta cupo)
      .map((it) => buildAltRecord(it, false));

    const alternateChannelItems = [...overflowAlt, ...lowPrioInVoice];

    // Recalcular priorityCounts si vino vacío
    if (Object.values(priorityCounts).every((v) => v === 0) && normalizedAll.length > 0) {
      normalizedAll.forEach((it) => {
        priorityCounts[it.prioridad] = (priorityCounts[it.prioridad] || 0) + 1;
      });
    }

    const scheduleData = await hydrateScheduleRecallGuards({
      schemaVersion: SCHEDULE_SCHEMA_VERSION,
      fecha: opDateISO,
      dailyCap: DAILY_CALL_CAPACITY,
      hospitalId: targetHospId || DEFAULT_HOSPITAL_ID,
      totalUniversoBD: totalUniversoBD || normalizedAll.length,
      dayTotalAll: dayTotalAll || normalizedAll.length,
      llamadasIaCount: llamadasIaCount || scheduleItems.length,
      smsRespaldoCount: smsRespaldoCount || overflowAlt.length,
      totalPacientes: scheduleItems.length,
      priorityCounts,
      items: scheduleItems,
      overflowItems: overflowAlt,
      alternateChannelItems,
      updatedAt: new Date().toISOString(),
    });

    // Solo cachear en localStorage cuando hay datos reales válidos (evita envenenamiento de caché con 0 pacientes)
    if (scheduleItems.length > 0 && totalUniversoBD > 0) {
      try {
        localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(scheduleData));
      } catch (e) {
        console.warn('No se pudo cachear agenda diaria en localStorage:', e);
      }
    } else {
      try {
        localStorage.removeItem(STORAGE_KEY_SCHEDULE);
      } catch {}
    }
    return scheduleData;
  },

  /**
   * Reconcilia los estados reales de una tanda contra las sesiones REALES de
   * `public.vapi_agent_sessions` de hoy (sin simulaciones aleatorias ni datos inventados).
   */
  async simulateBatchExecution(slotId, itemPredicate = null) {
    const currentSchedule = await this.getDailySchedule();
    const slotIdx = IVR_TIME_SLOTS.findIndex((s) => s.id === slotId);
    if (slotIdx === -1) {
      return {
        schedule: currentSchedule,
        stats: { processed: 0, reassigned: 0, sentToHuman: 0, voicemailCuts: 0, preAnswerSaved: 0 },
      };
    }

    const currentSlot = IVR_TIME_SLOTS[slotIdx];
    const nextSlot = IVR_TIME_SLOTS[slotIdx + 1] || null;
    const todayIso = getColombiaTodayIso();
    const cfg = this.getConfig();

    // Consultar únicamente sesiones REALES del día en BD SADI (cero simulaciones hash % 10)
    const sessionsByPatient = new Map();
    try {
      const { data: rows } = await supabase
        .from('vapi_agent_sessions')
        .select('patient_id, estado_llamada, duracion_segundos, deteccion_buzon, capa_deteccion, cobro_carrier_evitado, updated_at')
        .gte('created_at', `${todayIso}T00:00:00-05:00`)
        .order('created_at', { ascending: false })
        .limit(500);

      for (const s of rows || []) {
        if (!s?.patient_id) continue;
        const pid = String(s.patient_id);
        if (!sessionsByPatient.has(pid)) sessionsByPatient.set(pid, s);
      }
    } catch { /* sin sesiones nuevas */ }

    let updatedCount = 0;
    let reassignedCount = 0;
    let failedToHumanCount = 0;
    let voicemailCutCount = 0;
    let preAnswerSavedCount = 0;

    currentSchedule.items = currentSchedule.items.map((item) => {
      if (
        item.slotId === slotId &&
        (item.estado === 'programada' || item.estado === 'en_reintento') &&
        (!itemPredicate || itemPredicate(item))
      ) {
        const realSess = sessionsByPatient.get(String(item.patientId || item.pacienteId || ''));
        if (!realSess) {
          return item; // Sin llamada real registrada aún: permanece honestamente en 'programada'
        }

        updatedCount++;
        const nowStr = new Date(realSess.updated_at || Date.now()).toLocaleTimeString('es-CO', {
          hour: '2-digit',
          minute: '2-digit',
        });
        const est = String(realSess.estado_llamada || '').toLowerCase();

        if (est === 'completada' && !realSess.deteccion_buzon && Number(realSess.duracion_segundos || 0) > 0) {
          item.intentos = (item.intentos || 0) + 1;
          item.estado = 'confirmada';
          item.resultadoDTMF = '1_confirmo';
          item.cobroEvitado = false;
          item.capaDeteccion = realSess.capa_deteccion || 'dtmf_human';
          item.ultimaInteraccion = `${nowStr} - Llamada real completada (${realSess.duracion_segundos}s)`;
          item.historialIntentos.push({
            tanda: currentSlot.hora,
            hora: nowStr,
            resultado: `Llamada real completada (${realSess.duracion_segundos}s)`,
          });
        } else if (realSess.deteccion_buzon || est === 'buzon_cortado' || est === 'cancelada_pre_cobro' || est === 'fallida' || est === 'no_contesta') {
          item.intentos = (item.intentos || 0) + 1;
          const isBuzon = Boolean(realSess.deteccion_buzon || est === 'buzon_cortado' || est === 'cancelada_pre_cobro');
          if (isBuzon) voicemailCutCount++;
          if (realSess.cobro_carrier_evitado) preAnswerSavedCount++;

          const autoRetryEnabled = cfg.retryUntilAnswered || cfg.autoRequeueNextTanda;
          const shouldRetry = autoRetryEnabled
            ? Boolean(nextSlot)
            : Boolean(nextSlot) && item.intentos < (cfg.maxRetriesPerDay || 3);

          item.deteccionBuzon = isBuzon;
          item.cobroEvitado = Boolean(realSess.cobro_carrier_evitado);
          item.capaDeteccion = realSess.capa_deteccion || 'none';
          item.costoFacturaCop = 0;

          if (shouldRetry) {
            item.estado = 'en_reintento';
            item.slotId = nextSlot.id;
            item.slotHora = nextSlot.hora;
            item.slotIndex = slotIdx + 1;
            item.ultimaInteraccion = `${nowStr} - Sin contacto (${est}). Reasignado a tanda ${nextSlot.hora}`;
            reassignedCount++;
          } else {
            item.estado = 'caso_aislado_humano';
            item.gestionHumana.requerida = true;
            item.gestionHumana.atendido = false;
            item.ultimaInteraccion = `${nowStr} - Sin contacto tras reintentos (${est}). Derivado a Gestión Humana`;
            failedToHumanCount++;
          }
        }
      }
      return item;
    });

    currentSchedule.updatedAt = new Date().toISOString();
    localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(currentSchedule));

    return {
      schedule: currentSchedule,
      stats: {
        processed: updatedCount,
        reassigned: reassignedCount,
        sentToHuman: failedToHumanCount,
        voicemailCuts: voicemailCutCount,
        preAnswerSaved: preAnswerSavedCount,
      },
    };
  },

  /**
   * Registra un evento en vivo de corte por buzón de voz (Pre-Answer SIP 183 o Vapi AMD)
   */
  async applyVoicemailCutoffToSchedule(patientIdOrPhone, { capaDeteccion = 'pre_answer_sip_183', reason = 'voicemail-cutoff' } = {}) {
    const currentSchedule = await this.getDailySchedule();
    const cfg = this.getConfig();
    const cleanPhone = String(patientIdOrPhone || '').replace(/\D/g, '').slice(-10);
    const nowStr = new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
    let matchedItem = null;

    currentSchedule.items = currentSchedule.items.map((item) => {
      const itemPhone = String(item.telefono || '').replace(/\D/g, '').slice(-10);
      const isMatch =
        String(item.patientId) === String(patientIdOrPhone) ||
        (cleanPhone && itemPhone === cleanPhone);
      if (!isMatch) return item;

      const curSlotIdx = IVR_TIME_SLOTS.findIndex((s) => s.id === item.slotId);
      const retryTarget = resolveNextRetrySlot(curSlotIdx, new Date());
      const nextSlot = retryTarget?.slot || null;
      const nextSlotIdx = retryTarget?.slotIndex ?? curSlotIdx + 1;
      item.intentos = (item.intentos || 0) + 1;
      item.deteccionBuzon = true;
      item.resultadoDTMF = 'buzon';
      item.capaDeteccion = capaDeteccion;
      item.cobroEvitado = capaDeteccion !== 'vapi_amd_post_answer';
      item.costoFacturaCop = 0;

      item.historialIntentos = [
        ...(item.historialIntentos || []),
        {
          tanda: item.slotHora || 'En vivo',
          hora: nowStr,
          capa: capaDeteccion,
          costoCop: 0,
          resultado: `Corte anti-buzón (${capaDeteccion}): ${reason} · $0 COP`,
        },
      ];

      if (nextSlot && (cfg.retryUntilAnswered || cfg.autoRequeueNextTanda)) {
        item.estado = 'en_reintento';
        item.slotId = nextSlot.id;
        item.slotHora = nextSlot.hora;
        item.slotIndex = nextSlotIdx;
        item.ultimaInteraccion = `${nowStr} - Buzón cortado sin cobro (${capaDeteccion}). Reasignado a ${nextSlot.hora}`;
      } else {
        item.estado = 'caso_aislado_humano';
        item.gestionHumana.requerida = true;
        item.gestionHumana.atendido = false;
        item.fallbackSmsPendiente = Boolean(cfg.autoSmsFallbackOnExhausted);
        item.ultimaInteraccion = `${nowStr} - Buzón cortado sin cobro; agotó tandas -> Gestión Humana`;
      }
      matchedItem = item;
      return item;
    });

    currentSchedule.updatedAt = new Date().toISOString();
    localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(currentSchedule));
    return { schedule: currentSchedule, updatedItem: matchedItem };
  },

  /**
   * Registra una gestión manual humana sobre un caso aislado
   */
  async recordHumanIntervention(itemId, { responsable, notas, resultado }) {
    const currentSchedule = await this.getDailySchedule();
    const item = currentSchedule.items.find((i) => i.id === itemId);

    if (item) {
      item.gestionHumana.atendido = true;
      item.gestionHumana.fechaGestion = new Date().toISOString();
      item.gestionHumana.responsable = responsable || 'Personal de Enfermería / Trabajo Social';
      item.gestionHumana.notas = notas;
      item.gestionHumana.resultado = resultado;
      item.estado = resultado === 'contactado_exitoso' ? 'confirmada' : 'gestion_manual_completada';
      item.ultimaInteraccion = `Gestión Humana: ${notas} (${resultado})`;

      localStorage.setItem(STORAGE_KEY_SCHEDULE, JSON.stringify(currentSchedule));
    }

    return currentSchedule;
  },

  /**
   * Resetea el cronograma diario cacheado y recarga desde Postgres
   */
  async resetSchedule(hospitalId = null) {
    localStorage.removeItem(STORAGE_KEY_SCHEDULE);
    return await this.getDailySchedule(hospitalId, true);
  },
};
