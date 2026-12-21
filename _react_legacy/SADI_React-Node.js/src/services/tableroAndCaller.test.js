import { describe, it, expect } from 'vitest';
import {
  OPENVOX_MANUAL_CALLER_PORTS,
  OPENVOX_AUTOMATED_PORTS,
  isManualCallerPort,
} from '@/lib/sadiCore';
import {
  buildAnnualMondayWeeks,
  expandCampaignsToExcelRows,
} from '@/services/sadiExcelTemplateConfig';
import {
  CAMPAIGNS_EXCEL_COLUMNS,
  buildCampaignsExcelWorkbook,
} from '@/services/campaignExcelExportService';
import {
  buildCampaignCronogramaRows,
  buildResolutionCronogramaRows,
  buildConsolidatedCursoCronograma,
} from '@/services/cronogramaExcelService';
import {
  buildCampaignMapBoardModel,
  geolocateClustersInsideMunicipality,
  isPointInRing,
} from '@/services/campaignMapService';
import {
  isStrictResolution3280Call,
  isUnansweredCallSession,
  pickResponsibleStaffForPatient,
} from '@/services/manualCallerService';

describe('SADI Tablero Excel, 3 Cronogramas, Mapa de Campañas y Callers SIM 29-32', () => {
  const sampleCampaigns = [
    {
      id: 'c-1',
      nombre: 'Invitación a valoración integral (0-5)',
      curso_vida: 'primera_infancia',
      grupo_riesgo: 'Población general (sin riesgo)',
      canal: 'SMS',
      fecha_inicio: '2026-01-05',
      fecha_fin: '2026-06-30',
      destinatarios: 4500,
      estado: 'En curso',
      tipo_campana: 'Obligatoria (Res. 3280)',
    },
    {
      id: 'c-2',
      nombre: 'Jornada adicional de salud oral',
      curso_vida: 'juventud',
      grupo_riesgo: 'Salud bucal',
      canal: 'Llamada agente IA (VAPI)',
      fecha_inicio: '2026-03-02',
      fecha_fin: '2026-04-30',
      destinatarios: 1200,
      estado: 'Planeada',
      tipo_campana: 'Adicional',
    },
  ];

  it('genera el workbook de Campañas con las 36 columnas exactas (A..AJ), estilos y hojas de soporte', async () => {
    expect(CAMPAIGNS_EXCEL_COLUMNS).toHaveLength(36);
    expect(CAMPAIGNS_EXCEL_COLUMNS[0].col).toBe('A');
    expect(CAMPAIGNS_EXCEL_COLUMNS[35].col).toBe('AJ');

    const { workbook, rowCount } = await buildCampaignsExcelWorkbook({
      campaigns: sampleCampaigns,
      totalCapacityRows: 10,
    });
    expect(rowCount).toBe(2);
    expect(workbook.worksheets.map((w) => w.name)).toEqual([
      'Campañas',
      'Catálogos',
      'Frecuencias de contacto',
      'Costos',
      'Parámetros',
      'Festivos',
    ]);

    const ws = workbook.getWorksheet('Campañas');
    expect(ws.getCell('A5').value).toBe('ID');
    expect(ws.getCell('AJ5').value).toBe('Tipo de campaña');
    expect(ws.getCell('A5').fill.fgColor.argb).toBe('FF1F3A5F');
    expect(ws.getCell('L5').fill.fgColor.argb).toBe('FF0F7C8C');
    expect(ws.getCell('A6').fill.fgColor.argb).toBe('FFFFF7D6');
    expect(ws.getCell('B6').value).toBe('Invitación a valoración integral (0-5)');
    expect(ws.getCell('L6').value.formula).toContain('Catálogos');
    expect(ws.getCell('AH6').value.formula).toBe('AF6+AG6');
  });

  it('construye los 3 Cronogramas (Campañas, Resolución 3280 y Consolidado por Cursos de Vida)', () => {
    const weeks = buildAnnualMondayWeeks(2026, 51);
    expect(weeks).toHaveLength(51);
    expect(weeks[0].code).toBe('S1');
    expect(weeks[50].code).toBe('S51');

    const events = [
      {
        id: 'ev-camp',
        sourceKind: 'campaign',
        activityName: 'Invitación a valoración integral (0-5)',
        channel: 'sms',
        excelChannelLabel: 'SMS',
        patient_id: 'p1',
        curso_vida_key: 'primera_infancia',
        riskIds: [0],
        outcomeKind: 'effective',
        created_at: '2026-02-10T15:00:00Z',
      },
      {
        id: 'ev-res',
        sourceKind: 'resolution',
        activityName: 'Atención Integral en Salud para la Juventud',
        channel: 'call',
        excelChannelLabel: 'Llamada agente IA (VAPI)',
        patient_id: 'p2',
        curso_vida_key: 'juventud',
        riskIds: [11],
        outcomeKind: 'failed',
        created_at: '2026-03-18T14:00:00Z',
      },
    ];

    const campRows = buildCampaignCronogramaRows({ campaigns: sampleCampaigns, events, weeks });
    const resRows = buildResolutionCronogramaRows({ events, followups: [], weeks });
    const consolidated = buildConsolidatedCursoCronograma({
      campaignRows: campRows,
      resolutionRows: resRows,
      events,
      weeks,
    });

    expect(campRows.length).toBe(2);
    expect(resRows.length).toBe(1);
    expect(resRows[0].id).toBe('R001');
    expect(resRows[0].sourceKind).toBe('resolution');

    const juvConsolidated = consolidated.find((c) => c.cursoKey === 'juventud');
    expect(juvConsolidated).toBeTruthy();
    expect(juvConsolidated.campaignCount).toBe(1);
    expect(juvConsolidated.resolutionCount).toBe(1);
    expect(juvConsolidated.activeChannels.some((ch) => ch.label === 'Llamada agente IA (VAPI)')).toBe(true);
  });

  it('construye el tablero Mapa de Campañas con las 4 secciones exactas y mantiene los puntos dentro del municipio', () => {
    const model = buildCampaignMapBoardModel({
      campaigns: sampleCampaigns,
      year: 2026,
      cutoffIso: '2026-03-10',
    });

    expect(model.kpis.obligCount).toBe(1);
    expect(model.kpis.adicCount).toBe(1);
    expect(model.sections.map((s) => s.title)).toEqual([
      'OBLIGATORIAS · curso de vida',
      'OBLIGATORIAS · grupo de riesgo',
      'ADICIONALES · curso de vida',
      'ADICIONALES · grupo de riesgo',
    ]);
    // Cada campaña aparece dos veces (curso de vida + grupo de riesgo)
    expect(model.flatRows.length).toBe(4);

    const mockBoundary = {
      slug: 'palmira',
      center: [3.5394, -76.3036],
      bbox: [3.44, -76.46, 3.66, -76.12],
      rings: [[
        [3.65, -76.35],
        [3.63, -76.16],
        [3.52, -76.13],
        [3.45, -76.22],
        [3.46, -76.43],
        [3.55, -76.45],
        [3.65, -76.35],
      ]],
    };
    const pts = geolocateClustersInsideMunicipality(
      [
        { zona: 'Urbana', comuna: 'Comuna 1', barrio: 'Centro', count: 540 },
        { zona: 'Rural', corregimiento: 'Rozo', vereda: 'La Torre', count: 180 },
      ],
      mockBoundary
    );
    expect(pts).toHaveLength(2);
    for (const pt of pts) {
      expect(isPointInRing(pt.lat, pt.lng, mockBoundary.rings[0])).toBe(true);
    }
  });

  it('configura SIM 13, 30-32 como Callers manuales y filtra estrictamente SOLO llamadas no atendidas de Res. 3280', () => {
    expect([...OPENVOX_MANUAL_CALLER_PORTS]).toEqual([13, 30, 31, 32]);
    expect(OPENVOX_AUTOMATED_PORTS).not.toContain(29);
    expect(OPENVOX_AUTOMATED_PORTS).not.toContain(30);
    expect(OPENVOX_AUTOMATED_PORTS).not.toContain(31);
    expect(OPENVOX_AUTOMATED_PORTS).not.toContain(32);
    expect(isManualCallerPort(13)).toBe(true);
    expect(isManualCallerPort(29)).toBe(false);

    // Solo llamadas de Resolución 3280 deben escalarse
    expect(
      isStrictResolution3280Call({
        channel: 'call',
        motivo_llamada: 'Atención Integral en Salud para la Juventud',
      })
    ).toBe(true);
    expect(
      isStrictResolution3280Call({
        channel: 'call',
        motivo_llamada: 'Campaña: Jornada Vacunación Noviembre',
      })
    ).toBe(false);
    expect(
      isStrictResolution3280Call({
        channel: 'call',
        campaignId: 'camp-123',
        motivo_llamada: 'Demanda Inducida',
      })
    ).toBe(false);
    expect(
      isStrictResolution3280Call({
        channel: 'sms',
        motivo_llamada: 'Atención Integral Res. 3280',
      })
    ).toBe(false);
    expect(
      isStrictResolution3280Call({
        channel: 'email',
        motivo_llamada: 'Atención Integral Res. 3280',
      })
    ).toBe(false);

    expect(isUnansweredCallSession({ estado_llamada: 'no_contesta', duracion_segundos: 0 })).toBe(true);
    expect(isUnansweredCallSession({ estado_llamada: 'completada', duracion_segundos: 45 })).toBe(false);

    const picked = pickResponsibleStaffForPatient(
      { curso_vida: 'preventivo_mujer' },
      [
        { doctor_id: 'd1', doctor_name: 'Dr. Uno', rol: 'Médico', cursos_vida_asignados: ['adultez'], is_active: true },
        { doctor_id: 'e1', doctor_name: 'Enf. Valeria', rol: 'Enfermera', cursos_vida_asignados: ['preventivo_mujer'], is_active: true },
      ]
    );
    expect(picked?.doctor_id).toBe('e1');
  });
});
