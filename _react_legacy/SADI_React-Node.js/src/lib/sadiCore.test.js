import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HOSPITAL_ID,
  OPENVOX_PORT_13,
  CHANNEL_AVAILABILITY,
  EMPTY_CHANNEL_COUNTS,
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
});
