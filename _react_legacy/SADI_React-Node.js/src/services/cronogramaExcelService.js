// ==============================================================================
// cronogramaExcelService.js - MODELO DE 3 CRONOGRAMAS EXACTOS AL EXCEL SADI
// Replica la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx para:
//   1. Cronograma de Campañas (ID | Campaña | Canal | Curso de vida | Inicio | Fin | Duración | S1..S51)
//   2. Cronograma de Resolución 3280 (actividades asistenciales diferenciadas)
//   3. Consolidado (Campañas + Resolución en una sola tabla, ítems = Cursos de vida,
//      canales diferenciados por color con desglose expandible de canal y riesgo)
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { sanitizeExcelJsWorkbook } from '@/lib/spreadsheetSecurity';
import {
  getColombiaTodayIso,
  readLocalCampaigns,
} from '@/lib/sadiCore';
import {
  EXCEL_PALETTE,
  EXCEL_CHANNELS,
  EXCEL_CHANNEL_BY_LABEL,
  resolveExcelChannel,
  mapToExcelCursoVida,
  countCalendarDaysInclusive,
  buildAnnualMondayWeeks,
  expandCampaignsToExcelRows,
  formatExcelDayMonth,
} from '@/services/sadiExcelTemplateConfig';
import {
  HISTOGRAM_CURSOS,
  HISTOGRAM_RIESGOS,
  fetchRealHistogramEvents,
  safeSupabaseQuery,
} from '@/services/histogramService';

const CURSO_KEY_TO_EXCEL = Object.freeze({
  primera_infancia: 'Primera infancia (0-5 años)',
  infancia: 'Infancia (6-11 años)',
  adolescencia: 'Adolescencia (12-17 años)',
  juventud: 'Juventud (18-28 años)',
  adultez: 'Adultez (29-59 años)',
  vejez: 'Vejez (60 años y más)',
  preventivo_mujer: 'Materno-Perinatal / Preventivo mujer',
  materno_perinatal: 'Materno-Perinatal / Preventivo mujer',
  todos: 'Todos los cursos de vida',
});

const EXCEL_TO_CURSO_KEY = Object.freeze({
  'Primera infancia (0-5 años)': 'primera_infancia',
  'Infancia (6-11 años)': 'infancia',
  'Adolescencia (12-17 años)': 'adolescencia',
  'Juventud (18-28 años)': 'juventud',
  'Adultez (29-59 años)': 'adultez',
  'Vejez (60 años y más)': 'vejez',
  'Materno-Perinatal / Preventivo mujer': 'preventivo_mujer',
  'Todos los cursos de vida': 'todos',
});

export function isWeekActiveForRange(startIso, endIso, week) {
  if (!startIso || !endIso || !week?.startIso || !week?.endIso) return false;
  return startIso <= week.endIso && endIso >= week.startIso;
}

function makePatientKey(ev) {
  if (ev.patient_id) return `id:${ev.patient_id}`;
  if (ev.patient_document) return `doc:${String(ev.patient_document).trim()}`;
  if (ev.contact_destination) return `dst:${String(ev.contact_destination).trim().toLowerCase()}`;
  return `ev:${ev.id}`;
}

function toIsoDate(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/**
 * Construye las filas del Cronograma 1: CAMPAÑAS (exactamente como hoja "Cronograma").
 * Combina campañas registradas (BD SADI + localStorage) y, si existen eventos reales
 * en `campaign_channel_traceability` o sesiones de campaña sin cabecera en tabla,
 * los agrupa como filas reales para no ocultar ninguna ejecución.
 */
export function buildCampaignCronogramaRows({ campaigns = [], events = [], weeks = [] }) {
  const expanded = expandCampaignsToExcelRows(campaigns, { splitMultiChannel: true });
  const campaignEvents = (events || []).filter((e) => e.sourceKind === 'campaign');

  // Mapear eventos reales por (nombre/id normalizado + canal)
  const evBuckets = new Map();
  for (const ev of campaignEvents) {
    const ch = ev.excelChannelLabel || resolveExcelChannel(ev.channel).label;
    const key = `${String(ev.activityName || 'Campaña SADI').trim().toLowerCase()}::${ch}`;
    if (!evBuckets.has(key)) evBuckets.set(key, []);
    evBuckets.get(key).push(ev);
  }

  const matchedKeys = new Set();
  const rows = [];

  for (const r of expanded) {
    const k = `${String(r.nombre || '').trim().toLowerCase()}::${r.canal}`;
    const evList = evBuckets.get(k) || [];
    if (evList.length > 0) matchedKeys.add(k);

    const uniquePatients = new Set(evList.map(makePatientKey));
    const weekStats = {};
    for (const w of weeks) {
      const inRange = isWeekActiveForRange(r.fechaInicio, r.fechaFin, w);
      const wEvents = evList.filter((e) => {
        const d = toIsoDate(e.created_at);
        return d && d >= w.startIso && d <= w.endIso;
      });
      if (inRange || wEvents.length > 0) {
        const wPats = new Set(wEvents.map(makePatientKey));
        weekStats[w.key] = {
          active: true,
          planned: inRange,
          interventions: wEvents.length,
          uniquePatients: wPats.size,
          effective: wEvents.filter((e) => e.outcomeKind === 'effective').length,
          failed: wEvents.filter((e) => e.outcomeKind === 'failed').length,
          pending: wEvents.filter((e) => e.outcomeKind === 'pending').length,
        };
      }
    }

    rows.push({
      id: r.id,
      sourceKind: 'campaign',
      originLabel: 'Campaña',
      name: r.nombre,
      channelLabel: r.canal,
      channelColor: r.channelColor,
      channelKey: r.channelKey,
      cursoVida: r.cursoVida,
      cursoKey: EXCEL_TO_CURSO_KEY[r.cursoVida] || 'todos',
      grupoRiesgo: r.grupoRiesgo,
      tipoCampana: r.tipoCampana,
      estado: r.estado,
      startIso: r.fechaInicio,
      endIso: r.fechaFin,
      durationDays: r.duracionDias,
      poblacion: r.poblacion,
      uniquePatients: uniquePatients.size,
      totalInterventions: evList.length,
      effective: evList.filter((e) => e.outcomeKind === 'effective').length,
      failed: evList.filter((e) => e.outcomeKind === 'failed').length,
      costCop: r.costoTotalAjustado,
      weekStats,
      isExecutedOnly: false,
    });
  }

  // Agregar eventos reales de campañas cuya cabecera no esté en `campaigns`
  let seq = rows.length + 1;
  for (const [k, evList] of evBuckets.entries()) {
    if (matchedKeys.has(k) || evList.length === 0) continue;
    const dates = evList.map((e) => toIsoDate(e.created_at)).filter(Boolean).sort();
    const startIso = dates[0] || getColombiaTodayIso();
    const endIso = dates[dates.length - 1] || startIso;
    const sample = evList[0];
    const chLabel = sample.excelChannelLabel || resolveExcelChannel(sample.channel).label;
    const chCfg = EXCEL_CHANNEL_BY_LABEL[chLabel] || EXCEL_CHANNELS[3];
    const cursoSet = new Set(evList.map((e) => e.curso_vida_key).filter(Boolean));
    const cursoKey = cursoSet.size === 1 ? [...cursoSet][0] : 'todos';
    const cursoVida = CURSO_KEY_TO_EXCEL[cursoKey] || 'Todos los cursos de vida';

    const weekStats = {};
    for (const w of weeks) {
      const wEvents = evList.filter((e) => {
        const d = toIsoDate(e.created_at);
        return d && d >= w.startIso && d <= w.endIso;
      });
      if (wEvents.length > 0) {
        weekStats[w.key] = {
          active: true,
          planned: false,
          interventions: wEvents.length,
          uniquePatients: new Set(wEvents.map(makePatientKey)).size,
          effective: wEvents.filter((e) => e.outcomeKind === 'effective').length,
          failed: wEvents.filter((e) => e.outcomeKind === 'failed').length,
          pending: wEvents.filter((e) => e.outcomeKind === 'pending').length,
        };
      }
    }

    const uPats = new Set(evList.map(makePatientKey)).size;
    rows.push({
      id: `C${String(seq).padStart(3, '0')}`,
      sourceKind: 'campaign',
      originLabel: 'Campaña (Ejecutada)',
      name: sample.activityName || 'Campaña SADI',
      channelLabel: chLabel,
      channelColor: chCfg.color,
      channelKey: chCfg.key,
      cursoVida,
      cursoKey,
      grupoRiesgo: 'Población general (sin riesgo)',
      tipoCampana: 'Obligatoria (Res. 3280)',
      estado: 'En curso',
      startIso,
      endIso,
      durationDays: countCalendarDaysInclusive(startIso, endIso),
      poblacion: uPats,
      uniquePatients: uPats,
      totalInterventions: evList.length,
      effective: evList.filter((e) => e.outcomeKind === 'effective').length,
      failed: evList.filter((e) => e.outcomeKind === 'failed').length,
      costCop: evList.length * chCfg.costPerContact,
      weekStats,
      isExecutedOnly: true,
    });
    seq += 1;
  }

  return rows;
}

/**
 * Construye las filas del Cronograma 2: RESOLUCIÓN 3280 (diferenciado de campañas).
 * Agrupa:
 *   - Ejecuciones reales (llamadas VAPI Res. 3280, llamadas manuales de enfermería SIM 29-32,
 *     SMS/correos no pertenecientes a campañas) por Actividad × Canal × Curso de vida.
 *   - Seguimientos futuros programados reales desde `public.patient_res3280_followups`.
 */
export function buildResolutionCronogramaRows({ events = [], followups = [], weeks = [] }) {
  const resEvents = (events || []).filter((e) => e.sourceKind !== 'campaign');
  const groups = new Map();

  for (const ev of resEvents) {
    const chLabel = ev.excelChannelLabel || resolveExcelChannel(ev.channel).label;
    const cursoKey = ev.curso_vida_key || 'adultez';
    const actName = String(ev.activityName || 'Atención Integral Resolución 3280').trim();
    const gKey = `exec::${actName.toLowerCase()}::${chLabel}::${cursoKey}`;
    if (!groups.has(gKey)) {
      groups.set(gKey, {
        name: actName,
        channelLabel: chLabel,
        cursoKey,
        status: 'En curso',
        originLabel: 'Res. 3280 · Ejecutada',
        events: [],
        followups: [],
      });
    }
    groups.get(gKey).events.push(ev);
  }

  for (const f of followups || []) {
    const d = toIsoDate(f.scheduled_date);
    if (!d) continue;
    const cursoKey = String(f.curso_vida || 'adultez').toLowerCase();
    const actName = String(f.procedure_name || f.procedure_code || 'Seguimiento Res. 3280').trim();
    const chLabel = 'Llamada agente IA (VAPI)';
    const gKey = `fup::${actName.toLowerCase()}::${chLabel}::${cursoKey}`;
    if (!groups.has(gKey)) {
      groups.set(gKey, {
        name: `${actName}${f.cups ? ` (CUPS ${f.cups})` : ''}`,
        channelLabel: chLabel,
        cursoKey,
        status: f.status === 'completado' ? 'Finalizada' : 'Planeada',
        originLabel: 'Res. 3280 · Programada',
        events: [],
        followups: [],
      });
    }
    groups.get(gKey).followups.push(f);
  }

  const rows = [];
  let seq = 1;
  const sorted = [...groups.values()].sort((a, b) => {
    const order = ['primera_infancia', 'infancia', 'adolescencia', 'juventud', 'adultez', 'vejez', 'preventivo_mujer'];
    const ia = order.indexOf(a.cursoKey);
    const ib = order.indexOf(b.cursoKey);
    if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return b.events.length + b.followups.length - (a.events.length + a.followups.length);
  });

  for (const g of sorted) {
    const chCfg = EXCEL_CHANNEL_BY_LABEL[g.channelLabel] || EXCEL_CHANNELS[0];
    const allDates = [
      ...g.events.map((e) => toIsoDate(e.created_at)),
      ...g.followups.map((f) => toIsoDate(f.scheduled_date)),
    ]
      .filter(Boolean)
      .sort();

    if (allDates.length === 0) continue;
    const startIso = allDates[0];
    const endIso = allDates[allDates.length - 1];

    const patSet = new Set([
      ...g.events.map(makePatientKey),
      ...g.followups.map((f) => (f.patient_id ? `id:${f.patient_id}` : `doc:${f.patient_document || f.id}`)),
    ]);

    const weekStats = {};
    for (const w of weeks) {
      const wEvents = g.events.filter((e) => {
        const d = toIsoDate(e.created_at);
        return d && d >= w.startIso && d <= w.endIso;
      });
      const wFups = g.followups.filter((f) => {
        const d = toIsoDate(f.scheduled_date);
        return d && d >= w.startIso && d <= w.endIso;
      });
      if (wEvents.length > 0 || wFups.length > 0) {
        const wPats = new Set([
          ...wEvents.map(makePatientKey),
          ...wFups.map((f) => (f.patient_id ? `id:${f.patient_id}` : `doc:${f.patient_document || f.id}`)),
        ]);
        weekStats[w.key] = {
          active: true,
          planned: wFups.length > 0 && wEvents.length === 0,
          interventions: wEvents.length + wFups.length,
          uniquePatients: wPats.size,
          effective: wEvents.filter((e) => e.outcomeKind === 'effective').length,
          failed: wEvents.filter((e) => e.outcomeKind === 'failed').length,
          pending: wEvents.filter((e) => e.outcomeKind === 'pending').length + wFups.length,
        };
      }
    }

    const totalInt = g.events.length + g.followups.length;
    rows.push({
      id: `R${String(seq).padStart(3, '0')}`,
      sourceKind: 'resolution',
      originLabel: g.originLabel,
      name: g.name,
      channelLabel: g.channelLabel,
      channelColor: chCfg.color,
      channelKey: chCfg.key,
      cursoVida: CURSO_KEY_TO_EXCEL[g.cursoKey] || mapToExcelCursoVida(g.cursoKey),
      cursoKey: g.cursoKey,
      grupoRiesgo: 'Obligatoria Res. 3280',
      tipoCampana: 'Obligatoria (Res. 3280)',
      estado: g.status,
      startIso,
      endIso,
      durationDays: countCalendarDaysInclusive(startIso, endIso),
      poblacion: patSet.size,
      uniquePatients: patSet.size,
      totalInterventions: totalInt,
      effective: g.events.filter((e) => e.outcomeKind === 'effective').length,
      failed: g.events.filter((e) => e.outcomeKind === 'failed').length,
      costCop: g.events.length * chCfg.costPerContact,
      weekStats,
    });
    seq += 1;
  }

  return rows;
}

/**
 * Construye el Cronograma 3: CONSOLIDADO (Campañas + Resolución 3280 en una sola tabla).
 * Estructura exacta del Excel, pero:
 *   - Ítems principales (filas) = Cursos de vida (A..G + Todos los cursos si aplica).
 *   - Cada celda semanal diferencia TODOS los canales activos por su color exacto.
 *   - Cada curso es expandible para ver sus sub-filas por Canal y Grupo de Riesgo,
 *     conservando la separación matemática estricta Pacientes Únicos vs Intervenciones.
 */
export function buildConsolidatedCursoCronograma({
  campaignRows = [],
  resolutionRows = [],
  events = [],
  weeks = [],
}) {
  const allRows = [...campaignRows, ...resolutionRows];
  const riesgoById = new Map(HISTOGRAM_RIESGOS.map((r) => [r.id, r]));

  const orderedCursos = [
    ...HISTOGRAM_CURSOS.map((c) => ({
      code: c.letra,
      key: c.key,
      label: `${c.letra}. ${c.nombre} (${c.rango})`,
      excelLabel: CURSO_KEY_TO_EXCEL[c.key] || c.nombre,
    })),
    {
      code: 'T',
      key: 'todos',
      label: 'T. Todos los cursos de vida (transversales)',
      excelLabel: 'Todos los cursos de vida',
    },
  ];

  const consolidated = [];

  for (const curso of orderedCursos) {
    const cRows = allRows.filter((r) => r.cursoKey === curso.key);
    const cEvents = (events || []).filter((e) => e.curso_vida_key === curso.key);

    // Omitir "Todos los cursos" si no tiene filas transversales
    if (curso.key === 'todos' && cRows.length === 0) continue;

    const allStarts = [
      ...cRows.map((r) => r.startIso),
      ...cEvents.map((e) => toIsoDate(e.created_at)),
    ].filter(Boolean).sort();
    const allEnds = [
      ...cRows.map((r) => r.endIso),
      ...cEvents.map((e) => toIsoDate(e.created_at)),
    ].filter(Boolean).sort();

    const startIso = allStarts[0] || '';
    const endIso = allEnds[allEnds.length - 1] || '';
    const durationDays = startIso && endIso ? countCalendarDaysInclusive(startIso, endIso) : 0;

    const uniquePatSet = new Set(cEvents.map(makePatientKey));
    const channelTotals = new Map();
    const weekCells = {};

    for (const w of weeks) {
      const segMap = new Map();
      const weekPatSet = new Set();
      let campCount = 0;
      let resCount = 0;

      // 1. Filas planificadas/activas en esta semana
      for (const row of cRows) {
        const ws = row.weekStats?.[w.key];
        if (!ws?.active) continue;
        if (row.sourceKind === 'campaign') campCount += 1;
        else resCount += 1;
        const chCfg = EXCEL_CHANNEL_BY_LABEL[row.channelLabel] || EXCEL_CHANNELS[3];
        if (!segMap.has(chCfg.label)) {
          segMap.set(chCfg.label, {
            label: chCfg.label,
            shortLabel: chCfg.shortLabel,
            color: chCfg.color,
            interventions: 0,
            plannedRows: 0,
            campaignCount: 0,
            resolutionCount: 0,
            effective: 0,
            failed: 0,
          });
        }
        const seg = segMap.get(chCfg.label);
        seg.plannedRows += 1;
        if (row.sourceKind === 'campaign') seg.campaignCount += 1;
        else seg.resolutionCount += 1;
        if (!channelTotals.has(chCfg.label)) {
          channelTotals.set(chCfg.label, { label: chCfg.label, shortLabel: chCfg.shortLabel, color: chCfg.color, rows: 0, interventions: 0 });
        }
      }

      // 2. Eventos reales exactos en esta semana (evita doble conteo)
      for (const ev of cEvents) {
        const d = toIsoDate(ev.created_at);
        if (!d || d < w.startIso || d > w.endIso) continue;
        weekPatSet.add(makePatientKey(ev));
        const chLabel = ev.excelChannelLabel || resolveExcelChannel(ev.channel).label;
        const chCfg = EXCEL_CHANNEL_BY_LABEL[chLabel] || EXCEL_CHANNELS[3];
        if (!segMap.has(chCfg.label)) {
          segMap.set(chCfg.label, {
            label: chCfg.label,
            shortLabel: chCfg.shortLabel,
            color: chCfg.color,
            interventions: 0,
            plannedRows: 0,
            campaignCount: 0,
            resolutionCount: 0,
            effective: 0,
            failed: 0,
          });
        }
        const seg = segMap.get(chCfg.label);
        seg.interventions += 1;
        if (ev.outcomeKind === 'effective') seg.effective += 1;
        if (ev.outcomeKind === 'failed') seg.failed += 1;
      }

      if (segMap.size > 0) {
        const orderedSegs = EXCEL_CHANNELS
          .map((ch) => segMap.get(ch.label))
          .filter(Boolean);
        weekCells[w.key] = {
          active: true,
          segments: orderedSegs,
          totalInterventions: orderedSegs.reduce((s, x) => s + x.interventions, 0),
          uniquePatients: weekPatSet.size,
          campaignRowsCount: campCount,
          resolutionRowsCount: resCount,
        };
      }
    }

    // Sub-filas por canal (y sus actividades + grupos de riesgo)
    const subRows = [];
    for (const chCfg of EXCEL_CHANNELS) {
      const chRows = cRows.filter((r) => r.channelLabel === chCfg.label);
      const chEvents = cEvents.filter(
        (e) => (e.excelChannelLabel || resolveExcelChannel(e.channel).label) === chCfg.label
      );
      if (chRows.length === 0 && chEvents.length === 0) continue;

      const sStarts = [...chRows.map((r) => r.startIso), ...chEvents.map((e) => toIsoDate(e.created_at))].filter(Boolean).sort();
      const sEnds = [...chRows.map((r) => r.endIso), ...chEvents.map((e) => toIsoDate(e.created_at))].filter(Boolean).sort();
      const chWeekStats = {};
      for (const w of weeks) {
        const wRows = chRows.filter((r) => r.weekStats?.[w.key]?.active);
        const wEvs = chEvents.filter((e) => {
          const d = toIsoDate(e.created_at);
          return d && d >= w.startIso && d <= w.endIso;
        });
        if (wRows.length > 0 || wEvs.length > 0) {
          chWeekStats[w.key] = {
            active: true,
            planned: wEvs.length === 0 && wRows.length > 0,
            interventions: wEvs.length,
            uniquePatients: new Set(wEvs.map(makePatientKey)).size,
            effective: wEvs.filter((e) => e.outcomeKind === 'effective').length,
            failed: wEvs.filter((e) => e.outcomeKind === 'failed').length,
            rowsCount: wRows.length,
          };
        }
      }

      channelTotals.set(chCfg.label, {
        label: chCfg.label,
        shortLabel: chCfg.shortLabel,
        color: chCfg.color,
        rows: chRows.length,
        interventions: chEvents.length,
      });

      const chCampCount = chRows.filter((r) => r.sourceKind === 'campaign').length;
      const chResCount = chRows.filter((r) => r.sourceKind === 'resolution').length;

      // Sub-desglose por grupos de riesgo reales (si hay eventos)
      const riskBreakdown = [];
      const riskMap = new Map();
      for (const ev of chEvents) {
        const rIds = Array.isArray(ev.riskIds) && ev.riskIds.length > 0 ? ev.riskIds : [0];
        for (const rid of rIds) {
          if (!riskMap.has(rid)) riskMap.set(rid, []);
          riskMap.get(rid).push(ev);
        }
      }
      for (const [rid, rEvs] of riskMap.entries()) {
        const meta = riesgoById.get(Number(rid));
        riskBreakdown.push({
          id: rid,
          name: meta?.shortName || meta?.nombre || 'Población general',
          uniquePatients: new Set(rEvs.map(makePatientKey)).size,
          interventions: rEvs.length,
        });
      }
      riskBreakdown.sort((a, b) => b.interventions - a.interventions);

      subRows.push({
        id: `${curso.code}-${chCfg.key.slice(0, 3).toUpperCase()}`,
        kind: 'channel',
        name: chCfg.label,
        channelLabel: chCfg.label,
        channelColor: chCfg.color,
        originLabel:
          chCampCount > 0 && chResCount > 0
            ? `Campañas (${chCampCount}) + Res. 3280 (${chResCount})`
            : chCampCount > 0
              ? `Campañas (${chCampCount})`
              : `Res. 3280 (${chResCount})`,
        startIso: sStarts[0] || '',
        endIso: sEnds[sEnds.length - 1] || '',
        durationDays: sStarts[0] && sEnds[sEnds.length - 1] ? countCalendarDaysInclusive(sStarts[0], sEnds[sEnds.length - 1]) : 0,
        uniquePatients: new Set(chEvents.map(makePatientKey)).size,
        totalInterventions: chEvents.length,
        rowsCount: chRows.length,
        weekStats: chWeekStats,
        riskBreakdown,
      });
    }

    const campTotal = cRows.filter((r) => r.sourceKind === 'campaign').length;
    const resTotal = cRows.filter((r) => r.sourceKind === 'resolution').length;
    const activeChannels = EXCEL_CHANNELS
      .map((ch) => channelTotals.get(ch.label))
      .filter(Boolean);

    consolidated.push({
      id: `CV-${curso.code}`,
      cursoKey: curso.key,
      name: curso.label,
      excelLabel: curso.excelLabel,
      activeChannels,
      originLabel:
        campTotal > 0 && resTotal > 0
          ? `Camp. (${campTotal}) + Res. (${resTotal})`
          : campTotal > 0
            ? `Campañas (${campTotal})`
            : resTotal > 0
              ? `Res. 3280 (${resTotal})`
              : 'Sin actividad',
      campaignCount: campTotal,
      resolutionCount: resTotal,
      startIso,
      endIso,
      durationDays,
      uniquePatients: uniquePatSet.size,
      totalInterventions: cEvents.length,
      effective: cEvents.filter((e) => e.outcomeKind === 'effective').length,
      failed: cEvents.filter((e) => e.outcomeKind === 'failed').length,
      weekCells,
      subRows,
      hasActivity: cRows.length > 0 || cEvents.length > 0,
    });
  }

  return consolidated;
}

/**
 * Carga todas las fuentes reales de BD SADI + localStorage para los 3 cronogramas.
 */
export async function fetchCronogramaSources({ hospitalId = null } = {}) {
  const buildCampaignsQuery = () => {
    let q = supabase.from('campaigns').select('*').order('created_at', { ascending: false }).limit(500);
    if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };
  const buildFollowupsQuery = () => {
    let q = supabase
      .from('patient_res3280_followups')
      .select('id, patient_id, patient_document, hospital_id, curso_vida, procedure_code, procedure_name, cups, scheduled_date, status')
      .order('scheduled_date', { ascending: true })
      .limit(1000);
    if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const [events, campRes, fupRes] = await Promise.all([
    fetchRealHistogramEvents({ hospitalId }),
    safeSupabaseQuery(buildCampaignsQuery, 'campaigns', { recoverAuth: true }),
    safeSupabaseQuery(buildFollowupsQuery, 'patient_res3280_followups', { recoverAuth: true }),
  ]);

  const dbCampaigns = Array.isArray(campRes.data) ? campRes.data : [];
  const localCampaigns = readLocalCampaigns();
  const seenIds = new Set(dbCampaigns.map((c) => c.id));
  const mergedCampaigns = [...dbCampaigns];
  for (const lc of localCampaigns) {
    if (lc && !seenIds.has(lc.id)) {
      if (!hospitalId || !lc.hospital_id || lc.hospital_id === hospitalId) {
        mergedCampaigns.push(lc);
      }
    }
  }

  return {
    events,
    campaigns: mergedCampaigns,
    followups: Array.isArray(fupRes.data) ? fupRes.data : [],
  };
}

/**
 * Construye una hoja ExcelJS idéntica a la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx.
 */
function populateCronogramaSheet(ws, { title, subtitle, itemColHeader, col4Header, rows, weeks, isConsolidated = false }) {
  const thinBorder = {
    top: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    left: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    bottom: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    right: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  };

  ws.views = [{ state: 'frozen', xSplit: 7, ySplit: 6 }];

  // R1: Título
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { name: 'Calibri', size: 16, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ws.getRow(1).height = 26;

  // R2: Subtítulo + Leyenda
  ws.getCell('A2').value = subtitle;
  ws.getCell('A2').font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
  ws.getCell('H2').value = 'Leyenda:';
  ws.getCell('H2').font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ws.getRow(2).height = 17;

  // R3: Cuadros de color de los 6 canales
  const legendCols = [9, 14, 19, 23, 26, 31];
  EXCEL_CHANNELS.forEach((ch, idx) => {
    const colIdx = legendCols[idx];
    const swatch = ws.getCell(3, colIdx);
    swatch.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ch.argb } };
    swatch.border = thinBorder;
    const lbl = ws.getCell(3, colIdx + 1);
    lbl.value = ch.label;
    lbl.font = { name: 'Calibri', size: 8, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  });
  ws.getRow(3).height = 15;

  // R4: Nota lunes
  ws.getCell('H4').value = 'Semana que inicia el lunes:';
  ws.getCell('H4').font = { name: 'Calibri', size: 8, italic: true, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
  ws.getRow(4).height = 15;

  // R5: Fechas verticales rotadas 90° en #0F7C8C
  ws.getRow(5).height = 44;
  weeks.forEach((w, idx) => {
    const cell = ws.getCell(5, 8 + idx);
    cell.value = new Date(`${w.startIso}T00:00:00Z`);
    cell.numFmt = 'dd-mmm';
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.TEAL_ARGB } };
    cell.font = { name: 'Calibri', size: 8, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90 };
    cell.border = thinBorder;
  });

  // R6: Cabeceras principales #1F3A5F
  const headers = ['ID', itemColHeader, isConsolidated ? 'Canales activos' : 'Canal', col4Header, 'Inicio', 'Fin', 'Duración (días)'];
  ws.getRow(6).height = 24;
  headers.forEach((h, i) => {
    const c = ws.getCell(6, i + 1);
    c.value = h;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.alignment = { horizontal: i === 1 ? 'left' : 'center', vertical: 'middle', wrapText: true };
    c.border = thinBorder;
  });
  weeks.forEach((w, idx) => {
    const c = ws.getCell(6, 8 + idx);
    c.value = w.code;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 8, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = thinBorder;
  });

  // Anchos de columna
  ws.getColumn(1).width = 9;
  ws.getColumn(2).width = 40;
  ws.getColumn(3).width = 23;
  ws.getColumn(4).width = 25;
  ws.getColumn(5).width = 11.5;
  ws.getColumn(6).width = 11.5;
  ws.getColumn(7).width = 12;
  for (let i = 0; i < weeks.length; i += 1) {
    ws.getColumn(8 + i).width = 4.2;
  }

  let rIdx = 7;
  const pushLine = (item, isSub = false) => {
    const row = ws.getRow(rIdx);
    row.height = isSub ? 17 : 20;
    const zebra = rIdx % 2 === 0 && !isSub;
    const baseFill = isSub
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
      : zebra
        ? { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.ZEBRA_ARGB } }
        : null;

    const vals = [
      item.id,
      isSub ? `   ↳ ${item.name}` : item.name,
      item.channelSummary,
      item.col4,
      item.startIso ? new Date(`${item.startIso}T00:00:00Z`) : '',
      item.endIso ? new Date(`${item.endIso}T00:00:00Z`) : '',
      item.durationDays || '',
    ];
    vals.forEach((v, i) => {
      const c = ws.getCell(rIdx, i + 1);
      c.value = v;
      c.border = thinBorder;
      if (baseFill) c.fill = baseFill;
      c.font = {
        name: 'Calibri',
        size: isSub ? 8 : 9,
        bold: !isSub && isConsolidated,
        color: { argb: EXCEL_PALETTE.NAVY_ARGB },
      };
      c.alignment = { horizontal: i === 1 || i === 2 || i === 3 ? 'left' : 'center', vertical: 'middle' };
      if (i === 4 || i === 5) c.numFmt = 'dd/mm/yyyy';
      if (i === 6) c.numFmt = '0';
    });

    weeks.forEach((w, wIdx) => {
      const cell = ws.getCell(rIdx, 8 + wIdx);
      cell.border = thinBorder;
      const cellFillArgb = item.getWeekArgb(w);
      const cellVal = item.getWeekVal(w);
      if (cellFillArgb) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: cellFillArgb } };
        cell.value = cellVal;
        cell.font = { name: 'Calibri', size: 7, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (baseFill) {
        cell.fill = baseFill;
      }
    });
    rIdx += 1;
  };

  if (!isConsolidated) {
    for (const r of rows) {
      const chCfg = EXCEL_CHANNEL_BY_LABEL[r.channelLabel] || EXCEL_CHANNELS[3];
      pushLine({
        id: r.id,
        name: r.name,
        channelSummary: r.channelLabel,
        col4: r.cursoVida,
        startIso: r.startIso,
        endIso: r.endIso,
        durationDays: r.durationDays,
        getWeekArgb: (w) => (r.weekStats?.[w.key]?.active ? chCfg.argb : null),
        getWeekVal: (w) => {
          const st = r.weekStats?.[w.key];
          if (!st?.active) return null;
          return st.interventions > 0 ? st.interventions : 1;
        },
      });
    }
  } else {
    for (const c of rows) {
      pushLine({
        id: c.id,
        name: c.name,
        channelSummary: c.activeChannels.length > 0 ? c.activeChannels.map((x) => x.shortLabel).join(', ') : 'Sin actividad',
        col4: c.originLabel,
        startIso: c.startIso,
        endIso: c.endIso,
        durationDays: c.durationDays,
        getWeekArgb: (w) => {
          const wc = c.weekCells?.[w.key];
          if (!wc?.active || !wc.segments?.length) return null;
          const top = [...wc.segments].sort((a, b) => (b.interventions || b.plannedRows) - (a.interventions || a.plannedRows))[0];
          return EXCEL_CHANNEL_BY_LABEL[top.label]?.argb || EXCEL_PALETTE.TEAL_ARGB;
        },
        getWeekVal: (w) => {
          const wc = c.weekCells?.[w.key];
          if (!wc?.active) return null;
          return wc.totalInterventions > 0 ? wc.totalInterventions : wc.segments.length;
        },
      });
      for (const sub of c.subRows || []) {
        const chCfg = EXCEL_CHANNEL_BY_LABEL[sub.channelLabel] || EXCEL_CHANNELS[3];
        pushLine(
          {
            id: sub.id,
            name: sub.name,
            channelSummary: `${sub.uniquePatients} pac. / ${sub.totalInterventions} int.`,
            col4: sub.originLabel,
            startIso: sub.startIso,
            endIso: sub.endIso,
            durationDays: sub.durationDays,
            getWeekArgb: (w) => (sub.weekStats?.[w.key]?.active ? chCfg.argb : null),
            getWeekVal: (w) => {
              const st = sub.weekStats?.[w.key];
              if (!st?.active) return null;
              return st.interventions > 0 ? st.interventions : 1;
            },
          },
          true
        );
      }
    }
  }
}

/**
 * Exporta los 3 cronogramas a un único archivo Excel (.xlsx) estilizado con ExcelJS,
 * idéntico en estructura y colores a la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx.
 */
export async function exportCronogramasToExcel({
  campaignRows = [],
  resolutionRows = [],
  consolidatedRows = [],
  weeks = [],
  year = new Date().getFullYear(),
}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SADI · Demanda Inducida Res. 3280';
  wb.created = new Date();

  const useWeeks = weeks.length > 0 ? weeks : buildAnnualMondayWeeks(year, 51);

  const wsCamp = wb.addWorksheet('Cronograma Campañas');
  populateCronogramaSheet(wsCamp, {
    title: `Cronograma de campañas (inicio y fin por semana · ${year})`,
    subtitle: 'Cada celda coloreada es una semana en la que la campaña está activa. Color = canal (idéntico a documents/Tablero_SADI_Campanas.xlsx).',
    itemColHeader: 'Campaña',
    col4Header: 'Curso de vida',
    rows: campaignRows,
    weeks: useWeeks,
  });

  const wsRes = wb.addWorksheet('Cronograma Resolución');
  populateCronogramaSheet(wsRes, {
    title: `Cronograma de Resolución 3280 (inicio y fin por semana · ${year})`,
    subtitle: 'Actividades e intervenciones de la Resolución 3280 diferenciadas de campañas. Color = canal.',
    itemColHeader: 'Actividad Res. 3280',
    col4Header: 'Curso de vida',
    rows: resolutionRows,
    weeks: useWeeks,
  });

  const wsCons = wb.addWorksheet('Consolidado Cursos');
  populateCronogramaSheet(wsCons, {
    title: `Cronograma consolidado por cursos de vida (Campañas + Res. 3280 · ${year})`,
    subtitle: 'Vista unificada de Campañas y Resolución 3280 agrupada por Curso de vida con desglose por canal y color.',
    itemColHeader: 'Curso de vida / Canal',
    col4Header: 'Origen',
    rows: consolidatedRows,
    weeks: useWeeks,
    isConsolidated: true,
  });

  sanitizeExcelJsWorkbook(wb);
  const buf = await wb.xlsx.writeBuffer();
  const todayIso = getColombiaTodayIso();
  const fileName = `SADI_Cronogramas_Histograma_${year}_${todayIso}.xlsx`;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  return { fileName, buffer: buf };
}

export { buildAnnualMondayWeeks, formatExcelDayMonth };
