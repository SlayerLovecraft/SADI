import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HOSPITAL_ID,
  OPENVOX_PORT_13,
  CHANNEL_AVAILABILITY,
  EMPTY_CHANNEL_COUNTS,
  STORAGE_KEYS,
  SADI_CLEAN_RESET_EPOCH,
  applyCleanSlateStorageResetIfNeeded,
  isValidUuid,
  sanitizeUuid,
  getColombiaTodayIso,
  normalizeSpanishText,
  computeRealCampaignProgress,
} from './sadiCore';

describe('sadiCore SSOT module (4D Duplication & Disguise elimination)', () => {
  it('validates UUIDs and exposes canonical constants', () => {
    expect(isValidUuid(DEFAULT_HOSPITAL_ID)).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(sanitizeUuid('hosp-001')).toBeNull();
    expect(OPENVOX_PORT_13.port).toBe(13);
    expect(OPENVOX_PORT_13.callerNumber).toBe('+573106783338');
    expect(CHANNEL_AVAILABILITY).toEqual({ call: true, sms: true, email: true, whatsapp: false });
    expect(EMPTY_CHANNEL_COUNTS()).toEqual({ call: 0, sms: 0, email: 0, whatsapp: 0 });
  });

  it('formats Colombia YYYY-MM-DD dates and normalizes Spanish text cleanly', () => {
    expect(getColombiaTodayIso(new Date('2026-11-30T15:00:00Z'))).toBe('2026-11-30');
    expect(normalizeSpanishText('¡Sí, asistiré mañana!')).toBe('si asistire manana');
  });

  it('computes real campaign progress without hardcoded 45% or 5% mock values', () => {
    expect(computeRealCampaignProgress({ estado: 'programada', pacientes_asignados: 10, enviados: 0 })).toBe(0);
    expect(
      computeRealCampaignProgress({
        estado: 'activa',
        pacientes_asignados: 1,
        canales_detalle: { call: true, sms: true, email: true },
        last_dispatch_report: {
          call: { enviados: 1 },
          sms: { enviados: 1 },
          email: { enviados: 0 },
        },
      }),
    ).toBe(67);
    expect(
      computeRealCampaignProgress({
        estado: 'activa',
        pacientes_asignados: 1,
        canales_detalle: { call: true, sms: true, email: true },
        last_dispatch_report: {
          call: { enviados: 1 },
          sms: { enviados: 1 },
          email: { enviados: 1 },
        },
      }),
    ).toBe(100);
  });

  it('clears operational browser caches once per reset epoch while preserving auth session', () => {
    const store = new Map([
      [STORAGE_KEYS.USER, '{"id":"u1"}'],
      ['authToken', 'tok-123'],
      ['sadi_core_session_v1', '{"access_token":"jwt"}'],
      [STORAGE_KEYS.THEME, 'light'],
      [STORAGE_KEYS.CAMPAIGNS, '[{"id":"c1"}]'],
      ['sadi_ivr_daily_schedule', '{"items":[1]}'],
      ['sadi_individual_calls_log', '[{"id":"call1"}]'],
      ['sadi_roadmap_res3280_v2_hosp_2026_12', '[1]'],
    ]);
    const mockStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const origWindow = globalThis.window;
    const origStorage = globalThis.localStorage;
    globalThis.window = globalThis.window || {};
    globalThis.localStorage = mockStorage;
    try {
      expect(applyCleanSlateStorageResetIfNeeded()).toBe(true);
      expect(store.get(STORAGE_KEYS.CLEAN_RESET_EPOCH)).toBe(SADI_CLEAN_RESET_EPOCH);
      expect(store.has(STORAGE_KEYS.CAMPAIGNS)).toBe(false);
      expect(store.has('sadi_ivr_daily_schedule')).toBe(false);
      expect(store.has('sadi_individual_calls_log')).toBe(false);
      expect(store.has('sadi_roadmap_res3280_v2_hosp_2026_12')).toBe(false);
      expect(store.get(STORAGE_KEYS.USER)).toBe('{"id":"u1"}');
      expect(store.get('authToken')).toBe('tok-123');
      expect(store.get('sadi_core_session_v1')).toBe('{"access_token":"jwt"}');
      expect(store.get(STORAGE_KEYS.THEME)).toBe('light');
      // Second call in same epoch is a no-op
      store.set(STORAGE_KEYS.CAMPAIGNS, '[{"id":"new-camp"}]');
      expect(applyCleanSlateStorageResetIfNeeded()).toBe(false);
      expect(store.get(STORAGE_KEYS.CAMPAIGNS)).toBe('[{"id":"new-camp"}]');
    } finally {
      globalThis.window = origWindow;
      globalThis.localStorage = origStorage;
    }
  });
});
