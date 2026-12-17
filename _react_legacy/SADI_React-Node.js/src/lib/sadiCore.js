// ==============================================================================
// sadiCore.js - FUENTE ÚNICA DE VERDAD (SSOT) PARA CONSTANTES Y HELPERS DE SADI
// ==============================================================================
// Elimina la duplicidad (D1) centralizando en un solo módulo:
//   - Identificadores y claves de almacenamiento (DEFAULT_HOSPITAL_ID, STORAGE_KEYS)
//   - Configuración de salida telefónica/SMS OpenVox Puerto 13 (OPENVOX_PORT_13)
//   - Registro oficial de disponibilidad de canales (CHANNEL_AVAILABILITY)
//   - Validación UUID, zona horaria Colombia (America/Bogota) y normalización ES
//   - Lectura/escritura consistente de campañas locales y cálculo real de progreso
// ==============================================================================

export const DEFAULT_HOSPITAL_ID = 'def18888-4d62-4ba8-ac78-19b9f5f2a6a8';
export const COLOMBIA_TIMEZONE = 'America/Bogota';
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const STORAGE_KEYS = Object.freeze({
  CAMPAIGNS: 'sadi_campaigns_v2',
  USER: 'sadi_user',
  IVR_CONFIG: 'sadi_ivr_config',
  THEME: 'sadi_theme',
  DISPATCH_LEDGER: 'sadi_campaign_auto_dispatch_ledger_v2',
  CLEAN_RESET_EPOCH: 'sadi_clean_reset_epoch',
});

/**
 * Época de reinicio limpio de datos de prueba en el navegador.
 * Limpia una única vez los registros cacheados de campañas, llamadas, SMS,
 * cronogramas y bitácoras locales para que todos los contadores inicien en 0,
 * preservando la sesión autenticada del usuario y sus preferencias visuales.
 */
export const SADI_CLEAN_RESET_EPOCH = '2026-12-09_reset_zero_v1';

export function applyCleanSlateStorageResetIfNeeded() {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return false;
  }
  try {
    if (localStorage.getItem(STORAGE_KEYS.CLEAN_RESET_EPOCH) === SADI_CLEAN_RESET_EPOCH) {
      return false;
    }

    const exactKeysToClear = [
      STORAGE_KEYS.CAMPAIGNS,
      'sadi_campaigns',
      STORAGE_KEYS.DISPATCH_LEDGER,
      'sadi_ivr_daily_schedule',
      STORAGE_KEYS.IVR_CONFIG,
      'sadi_individual_calls_log',
      'sadi_staff_snapshot_v1',
      'sadi_3280_measurements_v2',
      'sadi_3280_alerts_v2',
      'sadi_3280_evidence_v2',
      'sadi_3280_patients_v2',
    ];
    for (const k of exactKeysToClear) {
      localStorage.removeItem(k);
    }

    const dynamicKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (
        key &&
        (key.startsWith('sadi_roadmap_res3280_') ||
          key.startsWith('sadi_call_trace') ||
          key.startsWith('sadi_staff_snapshot_'))
      ) {
        dynamicKeys.push(key);
      }
    }
    for (const k of dynamicKeys) {
      localStorage.removeItem(k);
    }

    localStorage.setItem(STORAGE_KEYS.CLEAN_RESET_EPOCH, SADI_CLEAN_RESET_EPOCH);
    return true;
  } catch {
    return false;
  }
}

export const OPENVOX_PORT_13 = Object.freeze({
  port: 13,
  label: 'Puerto 13',
  callerNumber: '+573106783338',
  vapiPhoneNumberId: '3e836f48-6110-410d-a340-fd625598b324',
  trunkName: 'Issabel PBX - NetGroup OpenVox',
});

/**
 * Pool ordenado de puertos OpenVox GSM activos registrados en Vapi (Issabel PBX).
 * Siempre prioriza Puerto 13 como salida principal y hace failover automático solo
 * ante errores de troncal/transporte SIP (408 timeout, 503 service unavailable,
 * failed-to-connect), nunca ante ocupado/buzón/no contesta real del paciente.
 */
export const OPENVOX_VOICE_FAILOVER_POOL = Object.freeze([
  OPENVOX_PORT_13,
  Object.freeze({ port: 12, label: 'Puerto 12', callerNumber: '+573114001783', vapiPhoneNumberId: 'cd4813d0-06dd-429a-9fc0-7af9a33c3b20', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
  Object.freeze({ port: 15, label: 'Puerto 15', callerNumber: '+573009892991', vapiPhoneNumberId: 'f116269a-9e53-4057-a417-936c210c9453', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
  Object.freeze({ port: 11, label: 'Puerto 11', callerNumber: '+573114140689', vapiPhoneNumberId: '655c9b0e-0aba-4733-bd67-e115936ec733', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
  Object.freeze({ port: 16, label: 'Puerto 16', callerNumber: '+573018683189', vapiPhoneNumberId: 'c5ffa9f2-e308-486d-8b5d-d169783e1928', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
  Object.freeze({ port: 1, label: 'Puerto 1', callerNumber: '+573114001781', vapiPhoneNumberId: '11b4ad2c-5d3c-4728-83df-bca7fd9662b4', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
  Object.freeze({ port: 2, label: 'Puerto 2', callerNumber: '+573233536923', vapiPhoneNumberId: '9884a843-6c6b-4d47-8d70-914e19b1814f', trunkName: 'Issabel PBX - NetGroup OpenVox' }),
]);

/**
 * Puertos SIM 29, 30, 31 y 32 RESERVADOS EXCLUSIVAMENTE como Callers manuales
 * para que enfermeras/enfermeros realicen llamadas guiadas libremente desde
 * el Panel de Doctores (excluidos de SMS masivo y del pool automático IA).
 */
export const OPENVOX_MANUAL_CALLER_PORTS = Object.freeze([29, 30, 31, 32]);
export const OPENVOX_AUTOMATED_PORTS = Object.freeze(
  Array.from({ length: 28 }, (_, i) => i + 1)
);

export const OPENVOX_MANUAL_CALLER_POOL = Object.freeze([
  Object.freeze({
    port: 29,
    label: 'Puerto 29 · Caller 1',
    role: 'manual_caller',
    callerNumber: '+573206130033',
    vapiPhoneNumberId: '24a0d3fe-05a2-47e4-8fed-500af7e95af5',
    vapiCredentialId: 'bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae',
    trunkName: 'Issabel PBX - OpenVox GSM (Caller Manual)',
  }),
  Object.freeze({
    port: 30,
    label: 'Puerto 30 · Caller 2',
    role: 'manual_caller',
    callerNumber: '+573202815056',
    vapiPhoneNumberId: '2378a0ad-b133-42ea-ac04-59f49446035b',
    vapiCredentialId: 'bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae',
    trunkName: 'Issabel PBX - OpenVox GSM (Caller Manual)',
  }),
  Object.freeze({
    port: 31,
    label: 'Puerto 31 · Caller 3',
    role: 'manual_caller',
    callerNumber: null,
    vapiPhoneNumberId: null,
    vapiCredentialId: 'bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae',
    trunkName: 'Issabel PBX - OpenVox GSM (Caller Manual)',
  }),
  Object.freeze({
    port: 32,
    label: 'Puerto 32 · Caller 4',
    role: 'manual_caller',
    callerNumber: null,
    vapiPhoneNumberId: null,
    vapiCredentialId: 'bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae',
    trunkName: 'Issabel PBX - OpenVox GSM (Caller Manual)',
  }),
]);

export function isManualCallerPort(portNumber) {
  return OPENVOX_MANUAL_CALLER_PORTS.includes(Number(portNumber));
}

export function isSipTrunkTransportFailure(endedReasonOrMsg = '') {
  const txt = String(endedReasonOrMsg || '').toLowerCase();
  return (
    txt.includes('sip-503') ||
    txt.includes('503-service-unavailable') ||
    txt.includes('sip-408') ||
    txt.includes('408-request-timeout') ||
    txt.includes('sip-480') ||
    txt.includes('sip-500') ||
    txt.includes('sip-502') ||
    txt.includes('sip-504') ||
    txt.includes('sip-outbound-call-failed-to-connect') ||
    txt.includes('failed-to-connect') ||
    txt.includes('error-get-transport') ||
    txt.includes('error-sip-register') ||
    txt.includes('error-providerfault') ||
    txt.includes('internal server error')
  );
}

/**
 * Disponibilidad real de cada canal de comunicación en SADI.
 * Si un canal es `false` (ej. WhatsApp aún no integrado), la UI debe
 * mostrarlo deshabilitado en gris sin simular envíos.
 */
export const CHANNEL_AVAILABILITY = Object.freeze({
  call: true,
  sms: true,
  email: true,
  whatsapp: false,
});

export function EMPTY_CHANNEL_COUNTS() {
  return { call: 0, sms: 0, email: 0, whatsapp: 0 };
}

export function isValidUuid(value) {
  return UUID_REGEX.test(String(value || '').trim());
}

export function sanitizeUuid(value) {
  const s = String(value || '').trim();
  return UUID_REGEX.test(s) ? s : null;
}

export function getStoredUser() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.USER);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearTenantLocalCaches() {
  if (typeof localStorage === 'undefined') return false;
  try {
    const exactKeys = [
      'sadi_staff_snapshot_v1',
      STORAGE_KEYS.CAMPAIGNS,
      'sadi_campaigns',
      STORAGE_KEYS.DISPATCH_LEDGER,
      'sadi_ivr_daily_schedule',
      STORAGE_KEYS.IVR_CONFIG,
      'sadi_individual_calls_log',
      'sadi_3280_measurements_v2',
      'sadi_3280_alerts_v2',
      'sadi_3280_evidence_v2',
      'sadi_3280_patients_v2',
    ];
    for (const k of exactKeys) {
      localStorage.removeItem(k);
    }

    const dynamicKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (
        key &&
        (key.startsWith('sadi_staff_snapshot_') ||
          key.startsWith('sadi_roadmap_res3280_') ||
          key.startsWith('sadi_call_trace') ||
          key.startsWith('sadi_3280_alerts_v2_') ||
          key.startsWith('sadi_3280_measurements_v2_') ||
          key.startsWith('sadi_3280_evidence_v2_'))
      ) {
        dynamicKeys.push(key);
      }
    }
    for (const k of dynamicKeys) {
      localStorage.removeItem(k);
    }
    return true;
  } catch {
    return false;
  }
}

export function getStrictStoredHospitalUuid(overrideId = null) {
  const direct = sanitizeUuid(overrideId);
  if (direct) return direct;
  const user = getStoredUser();
  return sanitizeUuid(user?.hospitalId || user?.hospital_id || user?.Hospital_ID);
}

export function getStoredHospitalUuid(overrideId = null) {
  const direct = sanitizeUuid(overrideId);
  if (direct) return direct;
  const user = getStoredUser();
  const fromUser = sanitizeUuid(user?.hospitalId || user?.hospital_id || user?.Hospital_ID);
  return fromUser || DEFAULT_HOSPITAL_ID;
}

export function readLocalCampaigns() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CAMPAIGNS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeLocalCampaigns(list) {
  if (typeof window === 'undefined') return false;
  try {
    localStorage.setItem(STORAGE_KEYS.CAMPAIGNS, JSON.stringify(Array.isArray(list) ? list : []));
    window.dispatchEvent(new Event('sadi:campaigns-updated'));
    return true;
  } catch {
    return false;
  }
}

export function getColombiaTodayIso(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: COLOMBIA_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch { /* fallback */ }
  return now.toISOString().slice(0, 10);
}

export function getColombiaDateParts(now = new Date()) {
  const todayIso = getColombiaTodayIso(now);
  const [yStr, mStr, dStr] = todayIso.split('-');
  const year = Number(yStr) || now.getFullYear();
  const month = Number(mStr) || (now.getMonth() + 1);
  const dayOfMonth = Number(dStr) || now.getDate();
  return {
    todayIso,
    year,
    month,
    monthIndex: Math.max(0, Math.min(11, month - 1)),
    dayOfMonth,
  };
}

export function isCronogramaMonthPast(year, monthIndex, todayIso = getColombiaTodayIso()) {
  const curYear = Number(String(todayIso || '').slice(0, 4));
  const curMonthIndex = Number(String(todayIso || '').slice(5, 7)) - 1;
  if (!Number.isFinite(curYear) || !Number.isFinite(curMonthIndex)) return false;
  const targetYear = Number(year);
  const targetMonth = Number(monthIndex);
  if (targetYear < curYear) return true;
  if (targetYear === curYear && targetMonth < curMonthIndex) return true;
  return false;
}

export function isCronogramaDayPast(isoDate, todayIso = getColombiaTodayIso()) {
  const day = String(isoDate || '').slice(0, 10);
  const ref = String(todayIso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{4}-\d{2}-\d{2}$/.test(ref)) return false;
  return day < ref;
}

export function isCronogramaDayToday(isoDate, todayIso = getColombiaTodayIso()) {
  const day = String(isoDate || '').slice(0, 10);
  const ref = String(todayIso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{4}-\d{2}-\d{2}$/.test(ref)) return false;
  return day === ref;
}

export function formatColombiaDateTime(isoString) {
  if (!isoString) return 'Sin registro';
  try {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return String(isoString);
    return new Intl.DateTimeFormat('es-CO', {
      timeZone: COLOMBIA_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return String(isoString);
  }
}

export function normalizeSpanishText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calcula el porcentaje REAL de avance de una campaña a partir de envíos reales
 * y canales efectivamente despachados (nunca usa valores fijos de cartón como 45%).
 */
export function computeRealCampaignProgress(campaign) {
  if (!campaign) return 0;
  const rawState = String(campaign.estado || campaign.status || '').toLowerCase().trim();
  if (rawState === 'completada' || rawState === 'completed') return 100;

  const targetPatients = Math.max(0, Number(campaign.pacientes_asignados || campaign.destinatarios || 0));
  const report = campaign.last_dispatch_report;

  if (report && typeof report === 'object') {
    const det = campaign.canales_detalle && typeof campaign.canales_detalle === 'object'
      ? campaign.canales_detalle
      : {};
    const activeChannels = ['call', 'sms', 'email'].filter(
      (k) => det[k] === true || Boolean(report[k])
    );
    const channelCount = Math.max(1, activeChannels.length);
    const totalExpected = Math.max(1, targetPatients || 1) * channelCount;
    const realSent =
      Number(report.call?.enviados || 0) +
      Number(report.sms?.enviados || 0) +
      Number(report.email?.enviados || 0);
    if (realSent > 0) {
      return Math.min(100, Math.round((realSent / totalExpected) * 100));
    }
  }

  const processed = Math.max(
    Number(campaign.enviados || 0),
    Number(campaign.entregados || 0) + Number(campaign.fallidos || 0)
  );
  if (targetPatients > 0 && processed > 0) {
    return Math.min(100, Math.round((processed / targetPatients) * 100));
  }
  return 0;
}
