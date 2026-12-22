// ==============================================================================
// opsNocService.js — Cliente API 100% Aislado para el Panel Interno SADI NOC
// ==============================================================================
// IMPORTANTE:
// - NO importa AuthContext, NO importa supabase.js ni localSinglePatientSandbox.
// - NO lee ni escribe localStorage del portal hospitalario.
// - Guarda la sesión NOC únicamente en sessionStorage bajo clave exclusiva.
// ==============================================================================

import { getSadiApiUrl } from '@/lib/sadiApiClient';

export const OPS_SESSION_STORAGE_KEY = 'sadi_ops_noc_session_v1';

export function readStoredOpsSession() {
  try {
    const raw = window.sessionStorage.getItem(OPS_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.operator) return null;
    if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() <= Date.now()) {
      window.sessionStorage.removeItem(OPS_SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveOpsSession(session) {
  try {
    window.sessionStorage.setItem(OPS_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // noop
  }
}

export function clearOpsSession() {
  try {
    window.sessionStorage.removeItem(OPS_SESSION_STORAGE_KEY);
  } catch {
    // noop
  }
}

export function getOpsApiBaseUrl() {
  return `${getSadiApiUrl().replace(/\/$/, '')}/ops`;
}

async function opsFetch(path, { method = 'GET', body, token } = {}) {
  const activeToken = token ?? readStoredOpsSession()?.token ?? null;
  const headers = { 'Content-Type': 'application/json' };
  if (activeToken) {
    headers['X-Sadi-Ops-Token'] = activeToken;
  }

  const res = await fetch(`${getOpsApiBaseUrl()}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (res.status === 401 && path !== '/auth/login') {
    clearOpsSession();
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Error HTTP ${res.status}`);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const opsNocService = {
  // Auth NOC
  async login(username, password) {
    const res = await opsFetch('/auth/login', {
      method: 'POST',
      body: { username, password },
      token: null,
    });
    if (res?.ok && res?.token) {
      saveOpsSession({
        token: res.token,
        expiresAt: res.expiresAt,
        operator: res.operator,
      });
    }
    return res;
  },

  async me() {
    return opsFetch('/auth/me');
  },

  async logout() {
    try {
      await opsFetch('/auth/logout', { method: 'POST', body: {} });
    } catch {
      // ignore if already expired
    } finally {
      clearOpsSession();
    }
  },

  async changePassword(currentPassword, newPassword) {
    return opsFetch('/auth/change-password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  },

  // Resumen & Diagnóstico 360
  getOverview: () => opsFetch('/overview'),
  run360Diagnostics: () => opsFetch('/diagnostics/run', { method: 'POST', body: {} }),

  // Telefonía & 32 Puertos SIM
  getTelephonyOverview: () => opsFetch('/telephony/overview'),
  repairPort: (port, hardwareReset = true) =>
    opsFetch(`/telephony/ports/${port}/repair`, { method: 'POST', body: { hardwareReset } }),
  togglePort: (port, payload) =>
    opsFetch(`/telephony/ports/${port}/toggle`, { method: 'POST', body: payload }),
  purgePortSms: (port) =>
    opsFetch(`/telephony/ports/${port}/purge-sms`, { method: 'POST', body: {} }),
  repairAllBlockedPorts: () =>
    opsFetch('/telephony/ports/repair-all-blocked', { method: 'POST', body: {} }),
  syncHardwarePorts: () =>
    opsFetch('/telephony/ports/sync-hardware', { method: 'POST', body: {} }),
  reloadPbx: (target) =>
    opsFetch('/telephony/pbx/reload', { method: 'POST', body: { target } }),
  hangupChannel: (node, channel) =>
    opsFetch('/telephony/pbx/hangup', { method: 'POST', body: { node, channel } }),

  // Logs en tiempo real
  getLogs: ({ source = 'sadi-core-api', lines = 200, search = '', level = 'all' } = {}) => {
    const q = new URLSearchParams({
      source: String(source),
      lines: String(lines),
      search: String(search),
      level: String(level),
    });
    return opsFetch(`/logs?${q.toString()}`);
  },

  // Servicios, Base de datos & Respaldos
  getServices: () => opsFetch('/services'),
  restartService: (name) =>
    opsFetch(`/services/${encodeURIComponent(name)}/restart`, { method: 'POST', body: {} }),
  getDbStats: () => opsFetch('/db/stats'),
  reloadDbCatalog: () => opsFetch('/db/reload-catalog', { method: 'POST', body: {} }),
  refreshDbCaches: () => opsFetch('/db/refresh-caches', { method: 'POST', body: {} }),
  analyzeDb: () => opsFetch('/db/analyze', { method: 'POST', body: {} }),
  cancelDbQuery: (pid) => opsFetch('/db/cancel-query', { method: 'POST', body: { pid } }),
  createDbBackup: () => opsFetch('/db/backups/create', { method: 'POST', body: {} }),
  async downloadDbBackup(filename) {
    const token = readStoredOpsSession()?.token;
    const res = await fetch(`${getOpsApiBaseUrl()}/db/backups/${encodeURIComponent(filename)}/download`, {
      headers: token ? { 'X-Sadi-Ops-Token': token } : {},
    });
    if (!res.ok) throw new Error(`No se pudo descargar respaldo (HTTP ${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  },

  // Automatización & Pruebas de Canales
  getAutomationConfig: () => opsFetch('/automation/config'),
  updateAutomationConfig: (config) => opsFetch('/automation/config', { method: 'PUT', body: config }),
  testSmsChannel: ({ phoneNumber, message, port }) =>
    opsFetch('/channels/test-sms', { method: 'POST', body: { phoneNumber, message, port } }),
  testEmailChannel: ({ to, subject, text }) =>
    opsFetch('/channels/test-email', { method: 'POST', body: { to, subject, text } }),

  // Colas & Sesiones Trabadas
  getQueues: () => opsFetch('/queues'),
  forceCloseVapiSession: (id, reason) =>
    opsFetch(`/queues/vapi/${encodeURIComponent(id)}/force-close`, { method: 'POST', body: { reason } }),
  cleanupStuckVapiSessions: (olderThanMinutes = 15) =>
    opsFetch('/queues/vapi/cleanup-stuck', { method: 'POST', body: { olderThanMinutes } }),
  retrySmsDispatch: (id) =>
    opsFetch(`/queues/sms/${encodeURIComponent(id)}/retry`, { method: 'POST', body: {} }),
  abortSmsDispatch: (id) =>
    opsFetch(`/queues/sms/${encodeURIComponent(id)}/abort`, { method: 'POST', body: {} }),

  // Incidentes NOC
  getIncidents: (status = 'all') => opsFetch(`/incidents?status=${encodeURIComponent(status)}`),
  createIncident: (payload) => opsFetch('/incidents', { method: 'POST', body: payload }),
  updateIncident: (id, payload) =>
    opsFetch(`/incidents/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),

  // Auditoría, Sesiones y Operadores
  getAuditLogs: ({ limit = 150, action = '' } = {}) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (action) q.set('action', action);
    return opsFetch(`/audit?${q.toString()}`);
  },
  getSessions: () => opsFetch('/sessions'),
  revokeSession: (id) => opsFetch(`/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} }),
  revokeAllSessions: (includeSelf = false) =>
    opsFetch('/sessions/revoke-all', { method: 'POST', body: { includeSelf } }),
  getOperators: () => opsFetch('/operators'),
  createOperator: (payload) => opsFetch('/operators', { method: 'POST', body: payload }),
  updateOperator: (id, payload) =>
    opsFetch(`/operators/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),

  // Gestión de Hospitales y Clientes (APROPIATIC NOC)
  getHospitals: () => opsFetch('/hospitals'),
  createHospital: (payload) => opsFetch('/hospitals', { method: 'POST', body: payload }),
  updateHospital: (hospitalId, payload) =>
    opsFetch(`/hospitals/${encodeURIComponent(hospitalId)}`, { method: 'PATCH', body: payload }),
  resetHospitalPassword: (hospitalId, newPassword, revokeSessions = true) =>
    opsFetch(`/hospitals/${encodeURIComponent(hospitalId)}/reset-password`, {
      method: 'POST',
      body: { newPassword, revokeSessions },
    }),
  revokeHospitalSessions: (hospitalId) =>
    opsFetch(`/hospitals/${encodeURIComponent(hospitalId)}/revoke-sessions`, { method: 'POST', body: {} }),
  getHospitalStaff: (hospitalId) =>
    opsFetch(`/hospitals/${encodeURIComponent(hospitalId)}/staff`),
  updateHospitalStaff: (hospitalId, doctorId, payload) =>
    opsFetch(`/hospitals/${encodeURIComponent(hospitalId)}/staff/${encodeURIComponent(doctorId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  // Agente IA Coordinador & Vigía de Calidad Omnicanal (100% Post-Evento)
  getCoordinatorOverview: () => opsFetch('/coordinator/overview'),
  getCoordinatorConfig: () => opsFetch('/coordinator/config'),
  updateCoordinatorConfig: (payload) =>
    opsFetch('/coordinator/config', { method: 'PATCH', body: payload }),
  getCoordinatorEvaluations: ({ channel = 'all', severity = 'all', limit = 60 } = {}) => {
    const q = new URLSearchParams({ channel, severity, limit: String(limit) });
    return opsFetch(`/coordinator/evaluations?${q.toString()}`);
  },
  backfillCoordinatorEvaluations: (limit = 15) =>
    opsFetch('/coordinator/evaluations/backfill', { method: 'POST', body: { limit } }),
  getCoordinatorPrompts: (scope = 'all') =>
    opsFetch(`/coordinator/prompts?scope=${encodeURIComponent(scope)}`),
  optimizeCoordinatorPrompt: (scope) =>
    opsFetch('/coordinator/prompts/optimize', { method: 'POST', body: { scope } }),
  createManualCoordinatorPrompt: (payload) =>
    opsFetch('/coordinator/prompts/manual', { method: 'POST', body: payload }),
  validateCoordinatorPrompt: (scope, content) =>
    opsFetch('/coordinator/prompts/validate', { method: 'POST', body: { scope, content } }),
  approveCoordinatorPrompt: (id) =>
    opsFetch(`/coordinator/prompts/${encodeURIComponent(id)}/approve`, { method: 'POST', body: {} }),
  rejectCoordinatorPrompt: (id, reason = '') =>
    opsFetch(`/coordinator/prompts/${encodeURIComponent(id)}/reject`, { method: 'POST', body: { reason } }),
  rollbackCoordinatorPrompt: (id, reason = '') =>
    opsFetch(`/coordinator/prompts/${encodeURIComponent(id)}/rollback`, { method: 'POST', body: { reason } }),
  getCoordinatorRuns: (limit = 40) => opsFetch(`/coordinator/runs?limit=${encodeURIComponent(String(limit))}`),
  runCoordinatorWatchdog: () => opsFetch('/coordinator/watchdog/run', { method: 'POST', body: {} }),
};

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const val = n / Math.pow(1024, exp);
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatUptime(seconds) {
  const s = Math.max(0, Math.round(Number(seconds || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export function formatOpsDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-CO', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(iso);
  }
}
