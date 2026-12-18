import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  OPS_SESSION_STORAGE_KEY,
  clearOpsSession,
  formatBytes,
  formatUptime,
  getOpsApiBaseUrl,
  opsNocService,
  readStoredOpsSession,
  saveOpsSession,
} from './opsNocService';

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

describe('opsNocService (Aislamiento NOC y utilidades)', () => {
  const prevWindow = globalThis.window;

  beforeEach(() => {
    globalThis.window = {
      sessionStorage: createMemoryStorage(),
      localStorage: createMemoryStorage(),
      location: { hostname: 'sadi.apropiatic.com.co', origin: 'https://sadi.apropiatic.com.co' },
    };
  });

  afterEach(() => {
    globalThis.window = prevWindow;
  });

  it('almacena la sesión NOC únicamente en sessionStorage y nunca toca localStorage hospitalario', () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    saveOpsSession({
      token: 'noc-jwt-test',
      expiresAt: future,
      operator: { id: 'op-1', username: 'sadi.noc', role: 'noc_superadmin' },
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(OPS_SESSION_STORAGE_KEY)).toBeTruthy();

    const loaded = readStoredOpsSession();
    expect(loaded?.token).toBe('noc-jwt-test');
    expect(loaded?.operator?.username).toBe('sadi.noc');

    clearOpsSession();
    expect(readStoredOpsSession()).toBeNull();
  });

  it('expira y purga automáticamente sesiones NOC vencidas', () => {
    const past = new Date(Date.now() - 5000).toISOString();
    saveOpsSession({
      token: 'expired-noc-jwt',
      expiresAt: past,
      operator: { id: 'op-1', username: 'sadi.noc', role: 'noc_engineer' },
    });

    expect(readStoredOpsSession()).toBeNull();
    expect(window.sessionStorage.getItem(OPS_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('construye correctamente la URL base /ops y formatea bytes/uptime', () => {
    expect(getOpsApiBaseUrl().endsWith('/ops')).toBe(true);
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024 * 1024 * 326)).toBe('326 MB');
    expect(formatUptime(90061)).toBe('1d 1h 1m');
    expect(formatUptime(125)).toBe('2m 5s');
  });

  it('envía los endpoints de gestión de hospitales con X-Sadi-Ops-Token aislado', async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    saveOpsSession({
      token: 'noc-jwt-hospitals',
      expiresAt: future,
      operator: { id: 'op-1', username: 'sadi.noc', role: 'noc_superadmin' },
    });

    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url, opts) => {
      calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hospitals: [], hospital: { hospital_id: 'h1' } }),
      };
    });

    try {
      await opsNocService.getHospitals();
      await opsNocService.updateHospital('6f18518f-b122-446b-95d2-af50f07cd3bd', {
        name: 'EPS SADI Actualizado',
        offers_home_care: true,
      });
      await opsNocService.resetHospitalPassword('6f18518f-b122-446b-95d2-af50f07cd3bd', 'ClaveSegura!2026', true);
      await opsNocService.getHospitalStaff('6f18518f-b122-446b-95d2-af50f07cd3bd');

      expect(calls).toHaveLength(4);
      expect(calls[0].url.endsWith('/ops/hospitals')).toBe(true);
      expect(calls[0].headers['X-Sadi-Ops-Token']).toBe('noc-jwt-hospitals');
      expect(calls[1].method).toBe('PATCH');
      expect(calls[1].url.endsWith('/ops/hospitals/6f18518f-b122-446b-95d2-af50f07cd3bd')).toBe(true);
      expect(JSON.parse(calls[1].body)).toEqual({ name: 'EPS SADI Actualizado', offers_home_care: true });
      expect(calls[2].url.endsWith('/ops/hospitals/6f18518f-b122-446b-95d2-af50f07cd3bd/reset-password')).toBe(true);
      expect(calls[3].url.endsWith('/ops/hospitals/6f18518f-b122-446b-95d2-af50f07cd3bd/staff')).toBe(true);
      expect(window.localStorage.length).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
