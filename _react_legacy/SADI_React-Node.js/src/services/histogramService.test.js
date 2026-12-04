import { describe, it, expect } from 'vitest';
import {
  buildWeeklyBlocks,
  getMondayOfWeekIso,
  aggregateWeeklyHistogram,
  deduplicateChannelEvents,
  computeImpactTier,
  resolveRiskGroupIds,
} from './histogramService';
import { isSipTrunkTransportFailure } from '@/lib/sadiCore';

describe('histogramService · weekly 3-level channel aggregation', () => {
  it('snaps dates to Monday and generates S1..S20 blocks like Tablero_SADI_Campanas.xlsx', () => {
    expect(getMondayOfWeekIso('2026-12-04')).toBe('2026-11-30'); // Viernes -> Lunes 30 Nov
    expect(getMondayOfWeekIso('2026-12-06')).toBe('2026-11-30'); // Domingo -> Lunes 30 Nov
    const weeks = buildWeeklyBlocks('2026-11-16', 20, '2026-12-04');
    expect(weeks).toHaveLength(20);
    expect(weeks[0].code).toBe('S1');
    expect(weeks[0].startIso).toBe('2026-11-16');
    expect(weeks[2].code).toBe('S3');
    expect(weeks[2].startIso).toBe('2026-11-30');
    expect(weeks[2].isCurrentWeek).toBe(true);
  });

  it('strictly separates uniquePatients from totalInterventions and handles multi-risk patients', () => {
    const weeks = buildWeeklyBlocks('2026-11-16', 4, '2026-12-04');
    // 1 mismo paciente (Andrés) tiene 3 llamadas en Juventud y pertenece a 2 grupos de riesgo (Respiratorio=4 y Salud Oral=11)
    const events = [
      {
        id: 'c1',
        channel: 'call',
        patient_id: 'pat-andres',
        curso_vida_key: 'juventud',
        riskIds: [4, 11],
        outcomeKind: 'effective',
        created_at: '2026-12-01T15:00:00Z',
      },
      {
        id: 'c2',
        channel: 'call',
        patient_id: 'pat-andres',
        curso_vida_key: 'juventud',
        riskIds: [4, 11],
        outcomeKind: 'failed',
        created_at: '2026-12-02T15:00:00Z',
      },
      {
        id: 'c3',
        channel: 'call',
        patient_id: 'pat-andres',
        curso_vida_key: 'juventud',
        riskIds: [4, 11],
        outcomeKind: 'effective',
        created_at: '2026-12-03T15:00:00Z',
      },
      // 1 evento WhatsApp debe quedar ignorado mientras el canal esté deshabilitado (en gris)
      {
        id: 'w1',
        channel: 'whatsapp',
        patient_id: 'pat-andres',
        curso_vida_key: 'juventud',
        riskIds: [4],
        outcomeKind: 'effective',
        created_at: '2026-12-03T16:00:00Z',
      },
    ];

    const model = aggregateWeeklyHistogram({ events, weeks });
    const callCh = model.channels.find((c) => c.id === 'call');
    const waCh = model.channels.find((c) => c.id === 'whatsapp');
    const juv = callCh.cursos.find((c) => c.key === 'juventud');
    const resp = juv.riesgos.find((r) => r.id === 4);
    const oral = juv.riesgos.find((r) => r.id === 11);

    // Canal y Curso cuentan 1 paciente único vs 3 intervenciones (NO 3 pacientes ni 6 intervenciones!)
    expect(callCh.uniquePatients).toBe(1);
    expect(callCh.totalInterventions).toBe(3);
    expect(juv.uniquePatients).toBe(1);
    expect(juv.totalInterventions).toBe(3);
    expect(juv.avgPerPatient).toBe(3);
    expect(juv.multiGroupPatientCount).toBe(1);
    expect(juv.sumRiskPatients).toBe(2); // 1 en respiratorio + 1 en salud oral > 1 único

    // Cada grupo de riesgo tiene sus propias 3 intervenciones y 1 paciente
    expect(resp.uniquePatients).toBe(1);
    expect(resp.totalInterventions).toBe(3);
    expect(oral.uniquePatients).toBe(1);
    expect(oral.totalInterventions).toBe(3);

    // Hover semanal S3 (30-Nov) desglosa por separado byCurso y byRiesgo
    const wk3 = callCh.weeks['2026-11-30'];
    expect(wk3.interventions).toBe(3);
    expect(wk3.uniquePatients).toBe(1);
    expect(wk3.byCurso).toHaveLength(1);
    expect(wk3.byRiesgo.map((r) => r.id)).toEqual([4, 11]);

    // WhatsApp deshabilitado en gris
    expect(waCh.enabled).toBe(false);
    expect(waCh.totalInterventions).toBe(0);
    expect(waCh.uniquePatients).toBe(0);
  });

  it('deduplicates mirrored events across different tables within 120 seconds', () => {
    const rows = [
      { id: 's1', source_table: 'openvox_sms_dispatches', channel: 'sms', patient_id: 'p1', created_at: '2026-11-27T21:22:32Z' },
      { id: 'c1', source_table: 'campaign_channel_traceability', channel: 'sms', patient_id: 'p1', created_at: '2026-11-27T21:22:35Z' },
      { id: 's2', source_table: 'openvox_sms_dispatches', channel: 'sms', patient_id: 'p1', created_at: '2026-11-27T21:22:40Z' },
    ];
    const deduped = deduplicateChannelEvents(rows);
    // Misma tabla (s1 y s2) se conservan; espejo cross-tabla (c1) se elimina
    expect(deduped.map((r) => r.id)).toEqual(['s1', 's2']);
  });

  it('computes impact color tiers and risk group extraction + SIP failover classifier', () => {
    expect(computeImpactTier(0, 10).level).toBe(0);
    expect(computeImpactTier(2, 10).level).toBe(1);
    expect(computeImpactTier(5, 10).level).toBe(2);
    expect(computeImpactTier(8, 10).level).toBe(3);
    expect(computeImpactTier(10, 10).level).toBe(4);

    expect(resolveRiskGroupIds({ grupos_riesgo: ['Asma / EPOC', 'Salud Oral', 'Vacunación PAI'] })).toEqual([4, 10, 11]);
    expect(resolveRiskGroupIds({ grupos_riesgo: [] })).toEqual([0]);

    expect(isSipTrunkTransportFailure('call.in-progress.error-providerfault-outbound-sip-503-service-unavailable')).toBe(true);
    expect(isSipTrunkTransportFailure('call.in-progress.error-providerfault-outbound-sip-408-request-timeout')).toBe(true);
    expect(isSipTrunkTransportFailure('call.in-progress.error-sip-outbound-call-failed-to-connect')).toBe(true);
    expect(isSipTrunkTransportFailure('customer-busy')).toBe(false);
    expect(isSipTrunkTransportFailure('silence-timed-out-no-response')).toBe(false);
  });
});
