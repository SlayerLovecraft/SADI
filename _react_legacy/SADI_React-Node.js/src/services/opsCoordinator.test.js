import { describe, it, expect, vi, beforeEach } from 'vitest';
import { opsNocService, saveOpsSession } from './opsNocService';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

describe('opsNocService · Agente IA Coordinador (NOC)', () => {
  beforeEach(() => {
    const ss = createMemoryStorage();
    globalThis.window = {
      sessionStorage: ss,
      location: { hostname: 'sadi.apropiatic.com.co', origin: 'https://sadi.apropiatic.com.co' },
    };
    saveOpsSession({
      token: 'ops-test-token-123',
      operator: { id: 'op-1', username: 'sadi.noc', role: 'noc_superadmin' },
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
  });

  it('consulta overview, prompts, aprobacion en 1 clic y watchdog usando token exclusivo NOC', async () => {
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), method: init?.method || 'GET', headers: init?.headers || {} });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: [] }),
      };
    });

    await opsNocService.getCoordinatorOverview();
    await opsNocService.getCoordinatorEvaluations({ channel: 'call_ia', severity: 'high', limit: 25 });
    await opsNocService.approveCoordinatorPrompt('11111111-1111-1111-1111-111111111111');
    await opsNocService.runCoordinatorWatchdog();

    expect(calls).toHaveLength(4);
    expect(calls[0].url).toMatch(/\/ops\/coordinator\/overview$/);
    expect(calls[1].url).toMatch(/\/ops\/coordinator\/evaluations\?channel=call_ia&severity=high&limit=25$/);
    expect(calls[2].url).toMatch(/\/ops\/coordinator\/prompts\/11111111-1111-1111-1111-111111111111\/approve$/);
    expect(calls[2].method).toBe('POST');
    expect(calls[3].url).toMatch(/\/ops\/coordinator\/watchdog\/run$/);
    expect(calls[0].headers['X-Sadi-Ops-Token']).toBe('ops-test-token-123');
  });
});
