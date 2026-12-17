import { describe, it, expect } from 'vitest';
import {
  getColombiaDateParts,
  isCronogramaMonthPast,
  isCronogramaDayPast,
  isCronogramaDayToday,
} from '@/lib/sadiCore';
import {
  normalizeCampaignStatusForDb,
  normalizeCampaignTimeForDb,
  buildRichCampaignDbPayload,
  hydrateCampaignRow,
} from '@/services/campaignService';
import { extractCampaignChannels } from '@/services/campaignDispatchService';

describe('Cronograma fecha real Colombia (meses y días pasados 1 a 1)', () => {
  it('extrae año, mes (0-index) y día reales en America/Bogota', () => {
    const parts = getColombiaDateParts(new Date('2026-12-17T16:30:00Z'));
    expect(parts.todayIso).toBe('2026-12-17');
    expect(parts.year).toBe(2026);
    expect(parts.month).toBe(12);
    expect(parts.monthIndex).toBe(11);
    expect(parts.dayOfMonth).toBe(17);
  });

  it('marca noviembre y meses previos como pasados cuando hoy es diciembre 2026', () => {
    const today = '2026-12-17';
    expect(isCronogramaMonthPast(2025, 11, today)).toBe(true);
    expect(isCronogramaMonthPast(2026, 0, today)).toBe(true);   // Enero
    expect(isCronogramaMonthPast(2026, 9, today)).toBe(true);   // Octubre
    expect(isCronogramaMonthPast(2026, 10, today)).toBe(true);  // Noviembre -> GRIS!
    expect(isCronogramaMonthPast(2026, 11, today)).toBe(false); // Diciembre -> ACTIVO
    expect(isCronogramaMonthPast(2027, 0, today)).toBe(false);  // Enero 2027 -> FUTURO
  });

  it('marca días pasados 1 a 1 dentro del mes actual y distingue hoy y días futuros', () => {
    const today = '2026-12-17';
    expect(isCronogramaDayPast('2026-12-01', today)).toBe(true);
    expect(isCronogramaDayPast('2026-12-16', today)).toBe(true);
    expect(isCronogramaDayPast('2026-12-17', today)).toBe(false);
    expect(isCronogramaDayPast('2026-12-18', today)).toBe(false);

    expect(isCronogramaDayToday('2026-12-16', today)).toBe(false);
    expect(isCronogramaDayToday('2026-12-17', today)).toBe(true);
    expect(isCronogramaDayToday('2026-12-18', today)).toBe(false);
  });
});

describe('Persistencia real de Campañas en PostgreSQL VPS', () => {
  it('normaliza estado exactamente según CHECK constraint campaigns_estado_check', () => {
    expect(normalizeCampaignStatusForDb('programada')).toBe('Programada');
    expect(normalizeCampaignStatusForDb('activa')).toBe('Activa');
    expect(normalizeCampaignStatusForDb('completada')).toBe('Completada');
    expect(normalizeCampaignStatusForDb('cancelada')).toBe('Cancelada');
    expect(normalizeCampaignStatusForDb('desconocido')).toBe('Programada');
  });

  it('normaliza hora de lanzamiento AM/PM a formato TIME de PostgreSQL', () => {
    expect(normalizeCampaignTimeForDb('08:30 AM')).toBe('08:30:00');
    expect(normalizeCampaignTimeForDb('02:15 PM')).toBe('14:15:00');
    expect(normalizeCampaignTimeForDb('10:00:00')).toBe('10:00:00');
  });

  it('construye payload válido para public.campaigns y rehidrata todos los metadatos y pacientes (incl. Jimmy Romero)', () => {
    const draft = {
      nombre: 'Campaña Adultez Diciembre · Prueba Jimmy',
      tipo_origen: 'curso_vida',
      origen_id: 'E',
      origen_nombre: 'Adultez',
      canal: 'call, sms, email',
      canales_detalle: { call: true, sms: true, email: true, whatsapp: false },
      horarios: ['08:30 AM'],
      lugar: 'Hospital Central SADI · Todo Santiago de Cali',
      directriz_ia: 'Confirmar asistencia a jornada preventiva.',
      mensaje_sms: 'Hola {nombre}, te esperamos.',
      asunto_email: 'Invitación SADI',
      mensaje_email: 'Hola {paciente}, te invitamos.',
      fechas_ejecucion: ['2026-12-18', '2026-12-19'],
      estado: 'programada',
      pacientes_asignados: 1,
      pacientes_ids: ['22a16dac-fb43-461b-bf4a-570e30066039'],
      pacientes_detalle: [
        {
          id: '22a16dac-fb43-461b-bf4a-570e30066039',
          patient_id: '22a16dac-fb43-461b-bf4a-570e30066039',
          nombre: 'Jimmy Romero',
          documento: '16889490',
          telefono: '+573057120876',
          email: 'jromero@apropiatic.com.co',
          edad: 53,
          curso_vida: 'Adultez',
        },
      ],
    };

    const dbRow = buildRichCampaignDbPayload(draft, 'def18888-4d62-4ba8-ac78-19b9f5f2a6a8');
    expect(dbRow.estado).toBe('Programada');
    expect(dbRow.fecha_programada).toBe('2026-12-18');
    expect(dbRow.hora_programada).toBe('08:30:00');
    expect(dbRow.destinatarios).toBe(1);
    expect(dbRow.pendientes).toBe(1);
    expect(dbRow.participantes._sadi_meta.pacientes_detalle[0].nombre).toBe('Jimmy Romero');

    const hydrated = hydrateCampaignRow({
      ...dbRow,
      id: '11111111-2222-3333-4444-555555555555',
      created_at: '2026-12-17T16:00:00Z',
    });
    expect(hydrated.id).toBe('11111111-2222-3333-4444-555555555555');
    expect(hydrated.nombre).toBe(draft.nombre);
    expect(hydrated.fechas_ejecucion).toEqual(['2026-12-18', '2026-12-19']);
    expect(hydrated.mensaje_sms).toBe('Hola {nombre}, te esperamos.');
    expect(hydrated.pacientes_detalle).toHaveLength(1);
    expect(hydrated.pacientes_detalle[0].documento).toBe('16889490');
    expect(hydrated._origin).toBe('sadi_db');
  });

  it('respeta canales INACTIVOS (ej. call: false) y elimina directriz_ia y reintentos en BD e hidratación', () => {
    const dbRow = buildRichCampaignDbPayload(
      {
        nombre: 'Curso sobre la Importancia del Ejercicio para el Corazón',
        canales_detalle: { call: false, sms: true, email: true, whatsapp: false },
        canal: 'sms, email',
        directriz_ia: 'Texto por defecto que no debe guardarse ni mostrarse',
        mensaje_sms: 'Hola {nombre}, te invitamos.',
        asunto_email: 'Invitación',
        mensaje_email: 'Hola {paciente}',
        reintentos: 3,
        llamadas_ia_asignadas: 10,
      },
      'def18888-4d62-4ba8-ac78-19b9f5f2a6a8'
    );

    expect(dbRow.contexto_agente).toBe('');
    expect(dbRow.participantes._sadi_meta.canales_detalle.call).toBe(false);
    expect(dbRow.participantes._sadi_meta.directriz_ia).toBe('');
    expect(dbRow.participantes._sadi_meta.reintentos).toBe(0);
    expect(dbRow.participantes._sadi_meta.llamadas_ia_asignadas).toBe(0);
    expect(dbRow.participantes._sadi_meta.canal).toBe('sms, email');

    // Simular una campaña ya guardada previamente con texto viejo de directriz_ia pero call: false
    const hydrated = hydrateCampaignRow({
      ...dbRow,
      id: '22222222-3333-4444-5555-666666666666',
      contexto_agente: 'Texto legacy',
    });
    expect(hydrated.directriz_ia).toBe('');
    expect(extractCampaignChannels(hydrated)).toEqual({ call: false, sms: true, email: true });
    // Incluso si canal o llamadas_ia_asignadas tuvieran datos legacy, call: false prevalece
    expect(
      extractCampaignChannels({
        canales_detalle: { call: false, sms: true, email: false },
        canal: 'call, sms, email',
        llamadas_ia_asignadas: 25,
      })
    ).toEqual({ call: false, sms: true, email: false });
  });
});
