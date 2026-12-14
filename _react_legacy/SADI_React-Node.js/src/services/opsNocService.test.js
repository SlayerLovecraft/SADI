import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  OPS_SESSION_STORAGE_KEY,
  clearOpsSession,
  formatBytes,
  formatUptime,
  getOpsApiBaseUrl,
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
});
