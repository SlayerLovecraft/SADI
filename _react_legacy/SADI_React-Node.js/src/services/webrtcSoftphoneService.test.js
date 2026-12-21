import { describe, it, expect } from 'vitest';
import {
  buildSimDialExtension,
  normalizeIceServers,
  translateSipRejectReason,
} from './webrtcSoftphoneService';
import { hasHomeTelemetryDevice } from '../components/PatientTelemetryTable';

describe('WebRTC Virtual Softphone & Patient Telemetry helpers', () => {
  it('normalizes Colombian numbers to dedicated OpenVox SIM 13, 30-32 prefixes', () => {
    expect(buildSimDialExtension('3232052148', 13)).toBe('9133232052148');
    expect(buildSimDialExtension('+57 323 205 2148', 30)).toBe('9303232052148');
    expect(buildSimDialExtension('03106783338', 31)).toBe('9313106783338');
    expect(buildSimDialExtension('4851717', 32)).toBe('9326024851717');
    expect(buildSimDialExtension('*43', 13)).toBe('*43');
    expect(() => buildSimDialExtension('3232052148', 29)).toThrow(/Puerto SIM no autorizado/);
  });

  it('translates SIP rejection codes into clear Spanish messages', () => {
    expect(translateSipRejectReason(486)).toContain('ocupada');
    expect(translateSipRejectReason(503)).toContain('OpenVox');
    expect(translateSipRejectReason(408)).toContain('no contestó');
  });

  it('preserves ephemeral TURN/TURNS credentials and falls back to STUN servers', () => {
    const withTurn = normalizeIceServers({
      iceServers: [
        { urls: 'stun:openvox.apropiatic.com.co:3478' },
        {
          urls: [
            'turn:openvox.apropiatic.com.co:3478?transport=udp',
            'turns:openvox.apropiatic.com.co:5349?transport=tcp',
          ],
          username: '1798000000:caller13',
          credential: 'hmac-token-base64',
        },
      ],
    });
    expect(withTurn).toHaveLength(2);
    expect(withTurn[1].username).toBe('1798000000:caller13');
    expect(withTurn[1].credential).toBe('hmac-token-base64');

    const fallback = normalizeIceServers({ stunServers: ['stun:stun.l.google.com:19302'] });
    expect(fallback).toEqual([{ urls: 'stun:stun.l.google.com:19302' }]);
  });

  it('reports strictly boolean home telemetry presence (Sí / No)', () => {
    expect(hasHomeTelemetryDevice({ dispositivos_caseros: [] })).toBe(false);
    expect(hasHomeTelemetryDevice({ dispositivos_caseros: null })).toBe(false);
    expect(hasHomeTelemetryDevice({ dispositivos_caseros: [''] })).toBe(false);
    expect(
      hasHomeTelemetryDevice({
        dispositivos_caseros: ['Glucómetro Smart Accu-Chek Instant'],
      })
    ).toBe(true);
  });
});
