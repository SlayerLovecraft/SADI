import { describe, it, expect } from 'vitest';
import {
  selectResolutionBatchToDispatch,
  applyRealCallOutcomeToSchedule,
  rolloverPastPendingSlots,
  resolveNextRetrySlot,
} from './ivrScheduleService';
import { getColombiaTodayIso } from '@/lib/sadiCore';

describe('ivrScheduleService · Resolución 3280 real batch dispatch', () => {
  const sampleItems = [
    {
      id: 'item-p4',
      patientId: 'p-4',
      nombre: 'Paciente P4',
      telefono: '3001112233',
      slotId: 't1',
      slotHora: '08:00 AM',
      prioridad: 4,
      ordenCola: 2,
      estado: 'programada',
      intentos: 0,
    },
    {
      id: 'item-p1',
      patientId: 'p-1',
      nombre: 'Paciente P1',
      telefono: '+573232052148',
      slotId: 't1',
      slotHora: '08:00 AM',
      prioridad: 1,
      ordenCola: 1,
      estado: 'programada',
      intentos: 0,
    },
    {
      id: 'item-no-phone',
      patientId: 'p-np',
      nombre: 'Sin Teléfono',
      telefono: 'Sin teléfono',
      slotId: 't1',
      slotHora: '08:00 AM',
      prioridad: 1,
      ordenCola: 0,
      estado: 'programada',
      intentos: 0,
    },
    {
      id: 'item-t2',
      patientId: 'p-t2',
      nombre: 'Paciente Tanda 2',
      telefono: '3112223344',
      slotId: 't2',
      slotHora: '08:30 AM',
      prioridad: 2,
      ordenCola: 3,
      estado: 'programada',
      intentos: 0,
    },
  ];

  it('orders pending dialable items strictly P1 -> P5 and excludes missing phones', () => {
    const batch = selectResolutionBatchToDispatch(sampleItems, {
      maxBatchSize: 25,
      remainingQuota: 500,
    });
    expect(batch.slotId).toBe('t1');
    expect(batch.isRelaunch).toBe(false);
    expect(batch.items.map((i) => i.id)).toEqual(['item-p1', 'item-p4']);
  });

  it('respects remaining daily call quota cap', () => {
    const exhausted = selectResolutionBatchToDispatch(sampleItems, {
      remainingQuota: 0,
    });
    expect(exhausted.quotaExhausted).toBe(true);
    expect(exhausted.items).toHaveLength(0);

    const limited = selectResolutionBatchToDispatch(sampleItems, {
      remainingQuota: 1,
    });
    expect(limited.items.map((i) => i.id)).toEqual(['item-p1']);
  });

  it('supports relaunch fallback when all items were already contacted (1-patient verification)', () => {
    const contacted = [
      { ...sampleItems[1], estado: 'confirmada', intentos: 1 },
    ];
    const withoutFallback = selectResolutionBatchToDispatch(contacted, {
      allowAlreadyContactedFallback: false,
    });
    expect(withoutFallback.items).toHaveLength(0);

    const withFallback = selectResolutionBatchToDispatch(contacted, {
      allowAlreadyContactedFallback: true,
    });
    expect(withFallback.isRelaunch).toBe(true);
    expect(withFallback.items.map((i) => i.id)).toEqual(['item-p1']);
  });

  it('marks confirmed on answered call and requeues to next tanda on voicemail failure', () => {
    const schedule = {
      fecha: '2026-11-30',
      items: [sampleItems[1], sampleItems[0]],
    };
    const morning8am = new Date(2026, 10, 30, 8, 0, 0);

    const okRes = applyRealCallOutcomeToSchedule(
      schedule,
      'item-p1',
      { ok: true, outcome: 'success', durationSeconds: 42 },
      { retryUntilAnswered: true, maxRetriesPerDay: 20 },
      morning8am
    );
    expect(okRes.outcomeType).toBe('confirmed');
    const updatedP1 = okRes.schedule.items.find((i) => i.id === 'item-p1');
    expect(updatedP1.estado).toBe('confirmada');
    expect(updatedP1.intentos).toBe(1);

    const vmRes = applyRealCallOutcomeToSchedule(
      okRes.schedule,
      'item-p4',
      { ok: false, outcome: 'failed', endedReason: 'voicemail' },
      { retryUntilAnswered: true, maxRetriesPerDay: 20 },
      morning8am
    );
    expect(vmRes.outcomeType).toBe('reassigned');
    const updatedP4 = vmRes.schedule.items.find((i) => i.id === 'item-p4');
    expect(updatedP4.estado).toBe('en_reintento');
    expect(updatedP4.slotId).toBe('t2');
    expect(updatedP4.resultadoDTMF).toBe('buzon');
  });

  it('never strands uncontacted or retried patients in a past tanda when current time is 01:20 PM', () => {
    const now1320 = new Date();
    now1320.setHours(13, 20, 0, 0);
    const todayIso = getColombiaTodayIso(now1320);

    // Case 1: stranded patient sitting in 09:00 AM (t3) rolls forward to 01:30 PM (t12)
    const strandedSchedule = {
      fecha: todayIso,
      items: [
        { ...sampleItems[0], slotId: 't3', slotHora: '09:00 AM', slotIndex: 2, estado: 'en_reintento' },
        { ...sampleItems[1], slotId: 't1', slotHora: '08:00 AM', slotIndex: 0, estado: 'confirmada' },
      ],
    };
    const rolled = rolloverPastPendingSlots(strandedSchedule, now1320);
    expect(rolled.movedCount).toBe(1);
    const movedPatient = rolled.schedule.items.find((i) => i.id === 'item-p4');
    expect(movedPatient.slotId).toBe('t12');
    expect(movedPatient.slotHora).toBe('01:30 PM');
    // Already confirmed patient stays in its historical slot
    const confirmedPatient = rolled.schedule.items.find((i) => i.id === 'item-p1');
    expect(confirmedPatient.slotId).toBe('t1');

    // Case 2: SIP 503 failure on an item from 08:30 AM (t2) at 01:20 PM jumps straight to 01:30 PM (t12), never 09:00 AM
    const retryFromPast = resolveNextRetrySlot(1, now1320);
    expect(retryFromPast?.slot?.id).toBe('t12');
    expect(retryFromPast?.slot?.hora).toBe('01:30 PM');

    // Case 3: failure on an item already in 01:30 PM (t12) at 01:20 PM advances to 02:00 PM (t13)
    const retryFromUpcoming = resolveNextRetrySlot(11, now1320);
    expect(retryFromUpcoming?.slot?.id).toBe('t13');
    expect(retryFromUpcoming?.slot?.hora).toBe('02:00 PM');
  });
});
