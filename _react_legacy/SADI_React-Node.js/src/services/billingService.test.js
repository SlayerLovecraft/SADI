import { describe, it, expect } from 'vitest';
import { classifyRealCallSession, formatColombiaDateTime } from './billingService';

describe('billingService · real call outcome classification', () => {
  it('detecta cuando el paciente contestó y colgó a los pocos segundos con cobro real', () => {
    const res = classifyRealCallSession({
      estado_llamada: 'completada',
      duracion_segundos: 12,
      motivo_corte: 'customer-ended-call',
      facturable_ips: true,
      costo_sadi_cop: 144,
      transcripcion_completa: 'AI: Hola, buenas tardes, Jimmy. Le habla el asistente de SADI...',
    });
    expect(res.code).toBe('contesto_y_colgo');
    expect(res.label).toBe('Contestó y colgó');
    expect(res.answered).toBe(true);
    expect(res.billable).toBe(true);
    expect(res.hungUpEarly).toBe(true);
    expect(res.durationSeconds).toBe(12);
    expect(res.billedCop).toBe(144);
  });

  it('clasifica llamada contestada con diálogo completo y cita agendada', () => {
    const res = classifyRealCallSession({
      estado_llamada: 'completada',
      duracion_segundos: 85,
      motivo_corte: 'assistant-ended-call',
      facturable_ips: true,
      costo_sadi_cop: 1020,
      cita_reagendada_at: '2026-12-20T14:00:00Z',
      transcripcion_completa: 'AI: ¿Hablo con Jimmy?\nUser: Sí, correcto.',
    });
    expect(res.code).toBe('contestada');
    expect(res.answered).toBe(true);
    expect(res.hungUpEarly).toBe(false);
    expect(res.billedCop).toBe(1020);
  });

  it('clasifica fallo de troncal SIP 408 como exento ($0 COP)', () => {
    const res = classifyRealCallSession({
      estado_llamada: 'fallida',
      duracion_segundos: 0,
      sip_codigo_respuesta: 408,
      motivo_corte: 'call.in-progress.error-providerfault-outbound-sip-408-request-timeout',
      facturable_ips: false,
      costo_sadi_cop: 0,
    });
    expect(res.code).toBe('fallo_sip');
    expect(res.isSipError).toBe(true);
    expect(res.billable).toBe(false);
    expect(res.billedCop).toBe(0);
  });

  it('clasifica buzón cortado como exento ($0 COP)', () => {
    const res = classifyRealCallSession({
      estado_llamada: 'buzon_cortado',
      deteccion_buzon: true,
      cobro_carrier_evitado: true,
      duracion_segundos: 0,
      facturable_ips: false,
    });
    expect(res.code).toBe('buzon_cortado');
    expect(res.isVoicemail).toBe(true);
    expect(res.billedCop).toBe(0);
  });

  it('convierte timestamp UTC a hora oficial Colombia (UTC-5)', () => {
    const fmt = formatColombiaDateTime('2026-12-16T20:03:02.125Z');
    expect(fmt.date).toBe('2026-12-16');
    expect(fmt.time).toBe('15:03');
  });
});
