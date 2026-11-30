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
});

export const OPENVOX_PORT_13 = Object.freeze({
  port: 13,
  label: 'Puerto 13',
  callerNumber: '+573106783338',
  vapiPhoneNumberId: '3e836f48-6110-410d-a340-fd625598b324',
  trunkName: 'Issabel PBX - NetGroup OpenVox',
});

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
