// ==============================================================================
// cronogramaBuilderService.js
// Construye los 3 modelos de Cronograma fieles a la hoja "Cronograma" de
// documents/Tablero_SADI_Campanas.xlsx:
//   1. Cronograma de Campañas
//   2. Cronograma de Resolución 3280 (diferenciado de campañas)
//   3. Cronograma Consolidado (Campañas + Resolución) con ítems = Cursos de Vida
//      y canales diferenciados por color dentro de cada semana S1..S51.
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { sanitizeExcelJsWorkbook } from '@/lib/spreadsheetSecurity';
import {
  CHANNEL_AVAILABILITY,
  getColombiaTodayIso,
  readLocalCampaigns,
} from '@/lib/sadiCore';
import {
  CURSO_VIDA_CONFIG,
  canonicalizeCursoKey,
} from '@/services/cursoVidaConfig';
import { GRUPOS_RIESGO_CATALOG } from '@/services/gruposRiesgoCatalog';
import {
  EXCEL_CHANNELS,
  EXCEL_CHANNEL_BY_LABEL,
  EXCEL_PALETTE,
  buildAnnualMondayWeeks,
  countCalendarDaysInclusive,
  expandCampaignsToExcelRows,
  formatExcelDateSlash,
  formatExcelDayMonth,
  mapToExcelCursoVida,
  resolveExcelChannel,
} from '@/services/sadiExcelTemplateConfig';
import { safeSupabaseQuery } from '@/services/histogramService';
import { hydrateCampaignRow } from '@/services/campaignService';

const COURSE_ITEMS_ORDER = Object.freeze([
  { key: 'primera_infancia', code: 'CV-A', letra: 'A', label: 'Primera infancia (0-5 años)', rango: '0–5 años', colorHex: '#EC4899' },
  { key: 'infancia', code: 'CV-B', letra: 'B', label: 'Infancia (6-11 años)', rango: '6–11 años', colorHex: '#F97316' },
  { key: 'adolescencia', code: 'CV-C', letra: 'C', label: 'Adolescencia (12-17 años)', rango: '12–17 años', colorHex: '#EAB308' },
  { key: 'juventud', code: 'CV-D', letra: 'D', label: 'Juventud (18-28 años)', rango: '18–28 años', colorHex: '#10B981' },
  { key: 'adultez', code: 'CV-E', letra: 'E', label: 'Adultez (29-59 años)', rango: '29–59 años', colorHex: '#0EA5E9' },
  { key: 'vejez', code: 'CV-F', letra: 'F', label: 'Vejez (60 años y más)', rango: '60+ años', colorHex: '#8B5CF6' },
  { key: 'preventivo_mujer', code: 'CV-G', letra: 'G', label: 'Preventivo de la Mujer / Materno-Perinatal', rango: 'RIAMP · Gestantes y tamizaje', colorHex: '#E11D48' },
]);

const RISK_LABEL_MAP = Object.freeze(
  (GRUPOS_RIESGO_CATALOG || []).reduce((acc, r) => {
    acc[Number(r.id)] = r.nombre;
    return acc;
  }, { 0: 'Población general (sin riesgo)' })
);

function mapExcelCursoLabelToCourseKeys(cursoLabel) {
  const txt = String(cursoLabel || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (!txt || txt.includes('todos los cursos') || txt === 'todos') {
    return COURSE_ITEMS_ORDER.map((c) => c.key);
  }
  if (txt.includes('primera')) return ['primera_infancia'];
  if (txt.includes('infancia')) return ['infancia'];
  if (txt.includes('adolesc')) return ['adolescencia'];
  if (txt.includes('juvent')) return ['juventud'];
  if (txt.includes('adult')) return ['adultez'];
  if (txt.includes('vejez') || txt.includes('60')) return ['vejez'];
  if (txt.includes('materno') || txt.includes('gestan') || txt.includes('mujer') || txt.includes('preventivo')) {
    return ['preventivo_mujer'];
  }
  return ['adultez'];
}

function toIso10(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = new Date(s);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().slice(0, 10);
}

function getPatientKey(ev) {
  if (ev.patient_id) return `id:${String(ev.patient_id)}`;
  if (ev.patient_document) return `doc:${String(ev.patient_document).trim()}`;
  if (ev.contact_destination) return `dst:${String(ev.contact_destination).trim().toLowerCase()}`;
  return `ev:${String(ev.id || Math.random())}`;
}

function mapEventExcelChannel(ev) {
  if (ev.excelChannelLabel && EXCEL_CHANNEL_BY_LABEL[ev.excelChannelLabel]) {
    return EXCEL_CHANNEL_BY_LABEL[ev.excelChannelLabel];
  }
  if (ev.source_table === 'manual_nurse_calls') {
    return EXCEL_CHANNEL_BY_LABEL['Llamada con agente'];
  }
  return resolveExcelChannel(ev.channel || 'sms');
}

function isCourseAllowed(cursoKey, allowedSet) {
  if (!allowedSet) return true;
  const canon = canonicalizeCursoKey(cursoKey);
  if (canon === 'materno_perinatal') return allowedSet.has('preventivo_mujer') || allowedSet.has('materno_perinatal');
  return allowedSet.has(canon);
}

/**
 * Construye las columnas semanales S1..SN (por defecto 51 semanas del año seleccionado,
 * igual que la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx).
 */
export function buildCronogramaWeeks({ year, weekCount = 51, anchorMonday = null, todayIso = null } = {}) {
  const today = todayIso || getColombiaTodayIso(new Date());
  let weeks;
  if (weekCount >= 50 || !anchorMonday) {
    weeks = buildAnnualMondayWeeks(year || Number(today.slice(0, 4)), weekCount);
  } else {
    const base = new Date(`${String(anchorMonday).slice(0, 10)}T12:00:00Z`);
    const dow = base.getUTCDay();
    const diff = dow === 0 ? -6 : 1 - dow;
    const firstMon = new Date(base.getTime() + diff * 86400000);
    weeks = [];
    for (let i = 0; i < weekCount; i += 1) {
      const s = new Date(firstMon.getTime() + i * 7 * 86400000);
      const e = new Date(s.getTime() + 6 * 86400000);
      const startIso = s.toISOString().slice(0, 10);
      const endIso = e.toISOString().slice(0, 10);
      weeks.push({
        index: i,
        code: `S${i + 1}`,
        key: startIso,
        startIso,
        endIso,
        dayNum: String(s.getUTCDate()).padStart(2, '0'),
        monthShort: formatExcelDayMonth(startIso).split('-')[1] || '',
        ddMmm: formatExcelDayMonth(startIso),
        year: s.getUTCFullYear(),
      });
    }
  }

  return weeks.map((w) => ({
    ...w,
    rangeLabel: `${formatExcelDayMonth(w.startIso)} al ${formatExcelDayMonth(w.endIso)}`,
    isCurrentWeek: today >= w.startIso && today <= w.endIso,
  }));
}

/**
 * Consulta campañas reales (BD SADI `campaigns` + `localStorage` SADI) y el resumen anual
 * real de la Resolución 3280 (`get_cronograma_res3280_summary`) para poblar los 3 cronogramas.
 */
export async function fetchCronogramaPlanSources({ hospitalId = null, year = null } = {}) {
  const targetYear = Number(year || getColombiaTodayIso(new Date()).slice(0, 4));
  const localCampaigns = readLocalCampaigns();

  const buildCampaignsQuery = () => {
    let q = supabase
      .from('campaigns')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const [dbCampRes, rpcRes] = await Promise.all([
    safeSupabaseQuery(buildCampaignsQuery, 'campaigns', { recoverAuth: true }),
    safeSupabaseQuery(
      () =>
        supabase.rpc('get_cronograma_res3280_summary', {
          p_hospital_id: hospitalId || null,
        }),
      'rpc:get_cronograma_res3280_summary',
      { recoverAuth: true }
    ),
  ]);

  // Fusionar campañas BD + campañas locales sin duplicar por id
  const byId = new Map();
  for (const c of dbCampRes.data || []) {
    if (c?.id) byId.set(String(c.id), hydrateCampaignRow(c));
  }
  for (const lc of localCampaigns || []) {
    if (!lc) continue;
    const key = String(lc.id || lc.nombre || Math.random());
    if (key.startsWith('camp_') && !byId.has(key)) {
      byId.set(key, { ...lc, _origin: 'local' });
    }
  }

  const rpcSummary =
    rpcRes.data && !Array.isArray(rpcRes.data) && typeof rpcRes.data === 'object'
      ? rpcRes.data
      : Array.isArray(rpcRes.data) && rpcRes.data.length > 0 && typeof rpcRes.data[0] === 'object'
        ? rpcRes.data[0]
        : null;

  return {
    year: targetYear,
    campaigns: Array.from(byId.values()),
    res3280Summary: rpcSummary,
  };
}

/**
 * 1. CRONOGRAMA DE CAMPAÑAS (exactamente como hoja "Cronograma" del Excel).
 * Une campañas registradas (BD SADI + local) con eventos reales de campaña
 * (`campaign_channel_traceability`, `vapi_agent_sessions` con `Campaña:`, etc.).
 */
export function buildCampaignCronogramaRows({
  campaigns = [],
  events = [],
  weeks = [],
  allowedCursoKeys = null,
  onlyEffective = false,
  channelFilter = 'todos',
  searchTerm = '',
  year = null,
} = {}) {
  const allowedSet = Array.isArray(allowedCursoKeys) ? new Set(allowedCursoKeys.map(canonicalizeCursoKey)) : null;
  const targetYear = Number(year || (weeks[0]?.year) || new Date().getFullYear());
  const campEvents = (events || []).filter((e) => {
    if (e.sourceKind !== 'campaign') return false;
    if (onlyEffective && e.outcomeKind !== 'effective') return false;
    if (e.channel === 'whatsapp' && !CHANNEL_AVAILABILITY.whatsapp) return false;
    return true;
  });

  // Indexar eventos reales por campaña + canal
  const eventsByNameCh = new Map();
  for (const ev of campEvents) {
    const chCfg = mapEventExcelChannel(ev);
    const nameKey = String(ev.activityName || 'Campaña SADI').trim().toLowerCase();
    const composite = `${nameKey}||${chCfg.label}`;
    if (!eventsByNameCh.has(composite)) eventsByNameCh.set(composite, []);
    eventsByNameCh.get(composite).push(ev);
  }

  const normalizedCamps = expandCampaignsToExcelRows(campaigns, {
    splitMultiChannel: true,
    defaultYear: targetYear,
  });

  const rows = [];
  const matchedEventKeys = new Set();

  for (const r of normalizedCamps) {
    const mappedKeys = mapExcelCursoLabelToCourseKeys(r.cursoVida);
    if (allowedSet && !mappedKeys.some((k) => isCourseAllowed(k, allowedSet))) continue;

    const chCfg = EXCEL_CHANNEL_BY_LABEL[r.canal] || resolveExcelChannel(r.canal);
    const composite = `${r.nombre.trim().toLowerCase()}||${chCfg.label}`;
    const linkedEvents = eventsByNameCh.get(composite) || [];
    matchedEventKeys.add(composite);

    const uniqueSet = new Set();
    let effective = 0;
    let pending = 0;
    let failed = 0;
    const weekCells = {};

    for (const w of weeks) {
      const overlaps = Boolean(r.fechaInicio && r.fechaFin && r.fechaInicio <= w.endIso && r.fechaFin >= w.startIso);
      weekCells[w.key] = {
        active: overlaps,
        interventions: 0,
        uniquePatients: 0,
        effective: 0,
        pending: 0,
        failed: 0,
        _pSet: new Set(),
      };
    }

    for (const ev of linkedEvents) {
      const iso = toIso10(ev.created_at);
      const pk = getPatientKey(ev);
      uniqueSet.add(pk);
      if (ev.outcomeKind === 'effective') effective += 1;
      else if (ev.outcomeKind === 'failed') failed += 1;
      else pending += 1;

      const wk = weeks.find((w) => iso >= w.startIso && iso <= w.endIso);
      if (wk) {
        const cell = weekCells[wk.key];
        cell.active = true;
        cell.interventions += 1;
        cell._pSet.add(pk);
        if (ev.outcomeKind === 'effective') cell.effective += 1;
        else if (ev.outcomeKind === 'failed') cell.failed += 1;
        else cell.pending += 1;
      }
    }

    for (const w of weeks) {
      const cell = weekCells[w.key];
      cell.uniquePatients = cell._pSet.size;
      delete cell._pSet;
    }

    rows.push({
      id: r.id,
      kind: 'campaign',
      badge: r.estado,
      name: r.nombre,
      channel: chCfg.label,
      channelShort: chCfg.shortLabel,
      channelKey: chCfg.key,
      channelColor: chCfg.color,
      channelArgb: chCfg.argb,
      cursoVida: r.cursoVida,
      cursoKeys: mappedKeys,
      grupoRiesgo: r.grupoRiesgo,
      tipoCampana: r.tipoCampana,
      startIso: r.fechaInicio,
      endIso: r.fechaFin,
      startLabel: formatExcelDateSlash(r.fechaInicio),
      endLabel: formatExcelDateSlash(r.fechaFin),
      durationDays: r.duracionDias || countCalendarDaysInclusive(r.fechaInicio, r.fechaFin),
      targetPopulation: r.poblacion,
      estimatedCostCop: r.costoTotalAjustado,
      uniquePatients: uniqueSet.size,
      totalInterventions: linkedEvents.length,
      effective,
      pending,
      failed,
      isExecutedOnly: false,
      weekCells,
    });
  }

  // Agregar actividades reales de campaña presentes en trazabilidad / Vapi que no están en `campaigns`
  let extraSeq = rows.length + 1;
  for (const [composite, evList] of eventsByNameCh.entries()) {
    if (matchedEventKeys.has(composite) || evList.length === 0) continue;
    const sample = evList[0];
    const chCfg = mapEventExcelChannel(sample);
    const dates = evList.map((e) => toIso10(e.created_at)).filter(Boolean).sort();
    const startIso = dates[0] || `${targetYear}-01-01`;
    const endIso = dates[dates.length - 1] || startIso;

    const cursoKeysSet = new Set(evList.map((e) => canonicalizeCursoKey(e.curso_vida_key || 'adultez')).filter(Boolean));
    const cursoKeys = Array.from(cursoKeysSet);
    if (allowedSet && !cursoKeys.some((k) => isCourseAllowed(k, allowedSet))) continue;

    const cursoLabel =
      cursoKeys.length === 1
        ? (COURSE_ITEMS_ORDER.find((c) => c.key === cursoKeys[0])?.label || mapToExcelCursoVida(cursoKeys[0]))
        : 'Todos los cursos de vida';

    const uniqueSet = new Set();
    let effective = 0;
    let pending = 0;
    let failed = 0;
    const weekCells = {};
    for (const w of weeks) {
      weekCells[w.key] = {
        active: false,
        interventions: 0,
        uniquePatients: 0,
        effective: 0,
        pending: 0,
        failed: 0,
        _pSet: new Set(),
      };
    }

    for (const ev of evList) {
      const iso = toIso10(ev.created_at);
      const pk = getPatientKey(ev);
      uniqueSet.add(pk);
      if (ev.outcomeKind === 'effective') effective += 1;
      else if (ev.outcomeKind === 'failed') failed += 1;
      else pending += 1;
      const wk = weeks.find((w) => iso >= w.startIso && iso <= w.endIso);
      if (wk) {
        const cell = weekCells[wk.key];
        cell.active = true;
        cell.interventions += 1;
        cell._pSet.add(pk);
        if (ev.outcomeKind === 'effective') cell.effective += 1;
        else if (ev.outcomeKind === 'failed') cell.failed += 1;
        else cell.pending += 1;
      }
    }
    for (const w of weeks) {
      const cell = weekCells[w.key];
      cell.uniquePatients = cell._pSet.size;
      delete cell._pSet;
    }

    rows.push({
      id: `C${String(extraSeq).padStart(3, '0')}`,
      kind: 'campaign',
      badge: 'Ejecutada',
      name: String(sample.activityName || 'Campaña ejecutada').trim(),
      channel: chCfg.label,
      channelShort: chCfg.shortLabel,
      channelKey: chCfg.key,
      channelColor: chCfg.color,
      channelArgb: chCfg.argb,
      cursoVida: cursoLabel,
      cursoKeys,
      grupoRiesgo: 'Población general (sin riesgo)',
      tipoCampana: 'Adicional',
      startIso,
      endIso,
      startLabel: formatExcelDateSlash(startIso),
      endLabel: formatExcelDateSlash(endIso),
      durationDays: countCalendarDaysInclusive(startIso, endIso),
      targetPopulation: uniqueSet.size,
      estimatedCostCop: evList.length * chCfg.costPerContact,
      uniquePatients: uniqueSet.size,
      totalInterventions: evList.length,
      effective,
      pending,
      failed,
      isExecutedOnly: true,
      weekCells,
    });
    extraSeq += 1;
  }

  return filterCronogramaRows(rows, { channelFilter, searchTerm });
}

/**
 * 2. CRONOGRAMA DE RESOLUCIÓN 3280 (diferenciado estrictamente de las campañas).
 * Agrupa interacciones reales de Resolución 3280 (Llamadas IA VAPI, Llamadas manuales
 * de enfermería SIM 29-32, SMS, Correo) y opcionalmente añade las rutas obligatorias
 * basadas en el censo real del hospital (`res3280Summary.censo_by_curso`).
 */
export function buildResolutionCronogramaRows({
  events = [],
  res3280Summary = null,
  weeks = [],
  allowedCursoKeys = null,
  onlyEffective = false,
  includePlannedRoutes = true,
  channelFilter = 'todos',
  searchTerm = '',
  year = null,
} = {}) {
  const allowedSet = Array.isArray(allowedCursoKeys) ? new Set(allowedCursoKeys.map(canonicalizeCursoKey)) : null;
  const targetYear = Number(year || (weeks[0]?.year) || new Date().getFullYear());

  const resEvents = (events || []).filter((e) => {
    if (e.sourceKind === 'campaign') return false;
    if (onlyEffective && e.outcomeKind !== 'effective') return false;
    if (e.channel === 'whatsapp' && !CHANNEL_AVAILABILITY.whatsapp) return false;
    return true;
  });

  // Agrupar eventos reales por (actividad, canal Excel, curso de vida)
  const grouped = new Map();
  for (const ev of resEvents) {
    const chCfg = mapEventExcelChannel(ev);
    const cKey = canonicalizeCursoKey(ev.curso_vida_key || 'adultez') || 'adultez';
    if (allowedSet && !isCourseAllowed(cKey, allowedSet)) continue;
    const cMeta = COURSE_ITEMS_ORDER.find((c) => c.key === cKey) || COURSE_ITEMS_ORDER[4];
    const actName = String(ev.activityName || `Demanda Inducida Res. 3280 · ${cMeta.label}`).trim();
    const gKey = `${actName.toLowerCase()}||${chCfg.label}||${cKey}`;
    if (!grouped.has(gKey)) {
      grouped.set(gKey, {
        actName,
        chCfg,
        cKey,
        cLabel: cMeta.label,
        events: [],
      });
    }
    grouped.get(gKey).events.push(ev);
  }

  const rows = [];
  let seq = 1;

  for (const g of grouped.values()) {
    const dates = g.events.map((e) => toIso10(e.created_at)).filter(Boolean).sort();
    const startIso = dates[0] || `${targetYear}-01-01`;
    const endIso = dates[dates.length - 1] || startIso;
    const uniqueSet = new Set();
    let effective = 0;
    let pending = 0;
    let failed = 0;
    const weekCells = {};
    for (const w of weeks) {
      weekCells[w.key] = {
        active: false,
        interventions: 0,
        uniquePatients: 0,
        effective: 0,
        pending: 0,
        failed: 0,
        _pSet: new Set(),
      };
    }

    for (const ev of g.events) {
      const iso = toIso10(ev.created_at);
      const pk = getPatientKey(ev);
      uniqueSet.add(pk);
      if (ev.outcomeKind === 'effective') effective += 1;
      else if (ev.outcomeKind === 'failed') failed += 1;
      else pending += 1;
      const wk = weeks.find((w) => iso >= w.startIso && iso <= w.endIso);
      if (wk) {
        const cell = weekCells[wk.key];
        cell.active = true;
        cell.interventions += 1;
        cell._pSet.add(pk);
        if (ev.outcomeKind === 'effective') cell.effective += 1;
        else if (ev.outcomeKind === 'failed') cell.failed += 1;
        else cell.pending += 1;
      }
    }
    for (const w of weeks) {
      const cell = weekCells[w.key];
      cell.uniquePatients = cell._pSet.size;
      delete cell._pSet;
    }

    rows.push({
      id: `R${String(seq).padStart(3, '0')}`,
      kind: 'resolution',
      badge: 'Ejecutada',
      name: g.actName,
      channel: g.chCfg.label,
      channelShort: g.chCfg.shortLabel,
      channelKey: g.chCfg.key,
      channelColor: g.chCfg.color,
      channelArgb: g.chCfg.argb,
      cursoVida: g.cLabel,
      cursoKeys: [g.cKey],
      grupoRiesgo: 'Ruta Res. 3280',
      tipoCampana: 'Obligatoria (Res. 3280)',
      startIso,
      endIso,
      startLabel: formatExcelDateSlash(startIso),
      endLabel: formatExcelDateSlash(endIso),
      durationDays: countCalendarDaysInclusive(startIso, endIso),
      targetPopulation: uniqueSet.size,
      estimatedCostCop: g.events.length * g.chCfg.costPerContact,
      uniquePatients: uniqueSet.size,
      totalInterventions: g.events.length,
      effective,
      pending,
      failed,
      isPlannedRoute: false,
      weekCells,
    });
    seq += 1;
  }

  // Rutas anuales obligatorias de Res. 3280 alimentadas con el censo REAL de la BD (nunca datos inventados)
  if (includePlannedRoutes && res3280Summary && typeof res3280Summary === 'object') {
    const censoByCurso = res3280Summary.censo_by_curso || {};
    const ROUTE_TEMPLATES = [
      { cursoKey: 'primera_infancia', censoKeys: ['primera_infancia', 'A'], title: 'RPMS · Valoración integral por hitos y PAI (0-5 años)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-05`, end: `${targetYear}-12-15` },
      { cursoKey: 'primera_infancia', censoKeys: ['primera_infancia', 'A'], title: 'RPMS · Recordatorio citas y flúor primera infancia', channelLabel: 'SMS', start: `${targetYear}-01-05`, end: `${targetYear}-12-15` },
      { cursoKey: 'infancia', censoKeys: ['infancia', 'B'], title: 'RPMS · Valoración integral anual medicina/enfermería (6-11)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-12`, end: `${targetYear}-12-10` },
      { cursoKey: 'infancia', censoKeys: ['infancia', 'B'], title: 'RPMS · Salud bucal (profilaxis, flúor y sellantes)', channelLabel: 'SMS', start: `${targetYear}-02-02`, end: `${targetYear}-11-28` },
      { cursoKey: 'adolescencia', censoKeys: ['adolescencia', 'C'], title: 'RPMS · Valoración integral y vacunación VPH (12-17)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-19`, end: `${targetYear}-12-05` },
      { cursoKey: 'adolescencia', censoKeys: ['adolescencia', 'C'], title: 'RPMS · Educación en salud sexual y mental adolescencia', channelLabel: 'Correo electrónico', start: `${targetYear}-02-09`, end: `${targetYear}-11-30` },
      { cursoKey: 'juventud', censoKeys: ['juventud', 'D'], title: 'RPMS · Atención integral y tamizaje RCV/ITS (18-28)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-12`, end: `${targetYear}-12-15` },
      { cursoKey: 'juventud', censoKeys: ['juventud', 'D'], title: 'RPMS · Recordatorio citología y controles juventud', channelLabel: 'SMS', start: `${targetYear}-01-12`, end: `${targetYear}-12-15` },
      { cursoKey: 'adultez', censoKeys: ['adultez', 'E'], title: 'RPMS · Valoración integral, RCV y tamizaje cáncer (29-59)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-05`, end: `${targetYear}-12-18` },
      { cursoKey: 'adultez', censoKeys: ['adultez', 'E'], title: 'RPMS · Educación preventiva y preparación de exámenes', channelLabel: 'Correo electrónico', start: `${targetYear}-01-12`, end: `${targetYear}-12-12` },
      { cursoKey: 'vejez', censoKeys: ['vejez', 'F'], title: 'RPMS · Valoración integral geriátrica y crónicos (60+)', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-05`, end: `${targetYear}-12-18` },
      { cursoKey: 'vejez', censoKeys: ['vejez', 'F'], title: 'RPMS · Seguimiento manual enfermería inasistentes (SIM 29-32)', channelLabel: 'Llamada con agente', start: `${targetYear}-01-05`, end: `${targetYear}-12-18` },
      { cursoKey: 'preventivo_mujer', censoKeys: ['preventivo_mujer', 'materno_perinatal', 'G'], title: 'RIAMP · Captación temprana, control prenatal y puerperio', channelLabel: 'Llamada agente IA (VAPI)', start: `${targetYear}-01-04`, end: `${targetYear}-12-20` },
      { cursoKey: 'preventivo_mujer', censoKeys: ['preventivo_mujer', 'materno_perinatal', 'G'], title: 'RIAMP · Seguimiento enfermería gestantes sin respuesta (SIM 29-32)', channelLabel: 'Llamada con agente', start: `${targetYear}-01-04`, end: `${targetYear}-12-20` },
    ];

    for (const tpl of ROUTE_TEMPLATES) {
      if (allowedSet && !isCourseAllowed(tpl.cursoKey, allowedSet)) continue;
      let pop = 0;
      for (const ck of tpl.censoKeys) {
        const val = Number(censoByCurso[ck] || 0);
        if (val > 0) {
          pop = val;
          break;
        }
      }
      if (pop <= 0) continue;

      const cMeta = COURSE_ITEMS_ORDER.find((c) => c.key === tpl.cursoKey);
      const chCfg = EXCEL_CHANNEL_BY_LABEL[tpl.channelLabel] || EXCEL_CHANNELS[0];
      const weekCells = {};
      for (const w of weeks) {
        const active = tpl.start <= w.endIso && tpl.end >= w.startIso;
        weekCells[w.key] = {
          active,
          planned: active,
          interventions: 0,
          uniquePatients: 0,
          effective: 0,
          pending: 0,
          failed: 0,
        };
      }

      rows.push({
        id: `RP${String(seq).padStart(2, '0')}`,
        kind: 'resolution',
        badge: 'Ruta anual BD',
        name: tpl.title,
        channel: chCfg.label,
        channelShort: chCfg.shortLabel,
        channelKey: chCfg.key,
        channelColor: chCfg.color,
        channelArgb: chCfg.argb,
        cursoVida: cMeta?.label || tpl.cursoKey,
        cursoKeys: [tpl.cursoKey],
        grupoRiesgo: tpl.cursoKey === 'preventivo_mujer' ? 'Gestantes (materno perinatal)' : 'Población general (sin riesgo)',
        tipoCampana: 'Obligatoria (Res. 3280)',
        startIso: tpl.start,
        endIso: tpl.end,
        startLabel: formatExcelDateSlash(tpl.start),
        endLabel: formatExcelDateSlash(tpl.end),
        durationDays: countCalendarDaysInclusive(tpl.start, tpl.end),
        targetPopulation: pop,
        estimatedCostCop: 0,
        uniquePatients: 0,
        totalInterventions: 0,
        effective: 0,
        pending: 0,
        failed: 0,
        isPlannedRoute: true,
        weekCells,
      });
      seq += 1;
    }
  }

  return filterCronogramaRows(rows, { channelFilter, searchTerm });
}

/**
 * 3. CRONOGRAMA CONSOLIDADO (Campañas + Resolución 3280 en UNA sola tabla estilo Excel).
 * - Los ítems (filas principales) son estrictamente los Cursos de Vida (A..G).
 * - Los canales se diferencian por color (exactos de documents/Tablero_SADI_Campanas.xlsx)
 *   dentro de cada celda semanal S1..S51 (barras segmentadas por canal activo).
 * - Cada Curso de Vida se puede expandir para ver sus sub-filas por Canal,
 *   Campañas vs Resolución y Grupos de Riesgo (conservando la visión actual completa).
 */
export function buildConsolidatedCourseCronogramaRows({
  campaignRows = [],
  resolutionRows = [],
  events = [],
  res3280Summary = null,
  weeks = [],
  allowedCursoKeys = null,
  onlyEffective = false,
  channelFilter = 'todos',
} = {}) {
  const allowedSet = Array.isArray(allowedCursoKeys) ? new Set(allowedCursoKeys.map(canonicalizeCursoKey)) : null;
  const censoByCurso = res3280Summary?.censo_by_curso || {};
  const allPlanRows = [...(campaignRows || []), ...(resolutionRows || [])];

  const validEvents = (events || []).filter((e) => {
    if (onlyEffective && e.outcomeKind !== 'effective') return false;
    if (e.channel === 'whatsapp' && !CHANNEL_AVAILABILITY.whatsapp) return false;
    if (channelFilter !== 'todos') {
      const chCfg = mapEventExcelChannel(e);
      if (chCfg.key !== channelFilter) return false;
    }
    return true;
  });

  const rows = [];

  for (const cMeta of COURSE_ITEMS_ORDER) {
    if (allowedSet && !isCourseAllowed(cMeta.key, allowedSet)) continue;

    const matchingPlanRows = allPlanRows.filter(
      (r) => Array.isArray(r.cursoKeys) && r.cursoKeys.includes(cMeta.key)
    );
    const matchingEvents = validEvents.filter((e) => {
      const ck = canonicalizeCursoKey(e.curso_vida_key || 'adultez');
      const normalized = ck === 'materno_perinatal' ? 'preventivo_mujer' : ck;
      return normalized === cMeta.key;
    });

    const uniquePatientsSet = new Set();
    let effective = 0;
    let pending = 0;
    let failed = 0;
    let campaignCount = matchingPlanRows.filter((r) => r.kind === 'campaign').length;
    let resolutionCount = matchingPlanRows.filter((r) => r.kind === 'resolution').length;

    const activeChannelKeys = new Set();
    const allStartDates = [];
    const allEndDates = [];

    for (const pr of matchingPlanRows) {
      activeChannelKeys.add(pr.channelKey);
      if (pr.startIso) allStartDates.push(pr.startIso);
      if (pr.endIso) allEndDates.push(pr.endIso);
    }

    // Estructura semanal con canales diferenciados por color
    const weekCells = {};
    for (const w of weeks) {
      const perCh = {};
      for (const ch of EXCEL_CHANNELS) {
        perCh[ch.key] = {
          key: ch.key,
          label: ch.label,
          shortLabel: ch.shortLabel,
          color: ch.color,
          argb: ch.argb,
          plannedCampaign: 0,
          plannedResolution: 0,
          interventions: 0,
          effective: 0,
          pending: 0,
          failed: 0,
          _pSet: new Set(),
        };
      }
      weekCells[w.key] = {
        active: false,
        interventions: 0,
        uniquePatients: 0,
        effective: 0,
        pending: 0,
        failed: 0,
        _pSet: new Set(),
        perCh,
        channels: [],
        byRiesgo: [],
        _riskMap: new Map(),
      };
    }

    // 1) Volcar actividad planificada (Campañas + Rutas Res. 3280)
    for (const pr of matchingPlanRows) {
      for (const w of weeks) {
        const pCell = pr.weekCells?.[w.key];
        if (!pCell?.active) continue;
        const cell = weekCells[w.key];
        const chBucket = cell.perCh[pr.channelKey];
        if (chBucket) {
          if (pr.kind === 'campaign') chBucket.plannedCampaign += 1;
          else chBucket.plannedResolution += 1;
          cell.active = true;
        }
      }
    }

    // 2) Volcar eventos reales (con pacientes únicos y grupos de riesgo)
    const subByChannelMap = new Map();
    const subByRiskMap = new Map();

    for (const ev of matchingEvents) {
      const chCfg = mapEventExcelChannel(ev);
      activeChannelKeys.add(chCfg.key);
      const iso = toIso10(ev.created_at);
      if (iso) {
        allStartDates.push(iso);
        allEndDates.push(iso);
      }
      const pk = getPatientKey(ev);
      uniquePatientsSet.add(pk);
      if (ev.outcomeKind === 'effective') effective += 1;
      else if (ev.outcomeKind === 'failed') failed += 1;
      else pending += 1;

      const rIds = Array.isArray(ev.riskIds) && ev.riskIds.length > 0 ? ev.riskIds : [0];

      // Subfila por canal
      if (!subByChannelMap.has(chCfg.key)) {
        const wMap = {};
        for (const w of weeks) {
          wMap[w.key] = { active: false, interventions: 0, uniquePatients: 0, effective: 0, pending: 0, failed: 0, _pSet: new Set() };
        }
        subByChannelMap.set(chCfg.key, {
          chCfg,
          uniqueSet: new Set(),
          interventions: 0,
          effective: 0,
          pending: 0,
          failed: 0,
          dates: [],
          weekCells: wMap,
        });
      }
      const subCh = subByChannelMap.get(chCfg.key);
      subCh.uniqueSet.add(pk);
      subCh.interventions += 1;
      if (iso) subCh.dates.push(iso);
      if (ev.outcomeKind === 'effective') subCh.effective += 1;
      else if (ev.outcomeKind === 'failed') subCh.failed += 1;
      else subCh.pending += 1;

      // Subfila por grupo de riesgo
      for (const rid of rIds) {
        if (!subByRiskMap.has(rid)) {
          const wMap = {};
          for (const w of weeks) {
            wMap[w.key] = { active: false, interventions: 0, uniquePatients: 0, color: cMeta.colorHex, channels: new Set(), _pSet: new Set() };
          }
          subByRiskMap.set(rid, {
            id: rid,
            name: RISK_LABEL_MAP[Number(rid)] || `Grupo de riesgo ${rid}`,
            uniqueSet: new Set(),
            interventions: 0,
            dates: [],
            weekCells: wMap,
          });
        }
        const subR = subByRiskMap.get(rid);
        subR.uniqueSet.add(pk);
        subR.interventions += 1;
        if (iso) subR.dates.push(iso);
        const wkR = weeks.find((w) => iso >= w.startIso && iso <= w.endIso);
        if (wkR) {
          const rc = subR.weekCells[wkR.key];
          rc.active = true;
          rc.interventions += 1;
          rc.channels.add(chCfg.key);
          rc._pSet.add(pk);
        }
      }

      const wk = weeks.find((w) => iso >= w.startIso && iso <= w.endIso);
      if (wk) {
        const cell = weekCells[wk.key];
        cell.active = true;
        cell.interventions += 1;
        cell._pSet.add(pk);
        if (ev.outcomeKind === 'effective') cell.effective += 1;
        else if (ev.outcomeKind === 'failed') cell.failed += 1;
        else cell.pending += 1;

        const chBucket = cell.perCh[chCfg.key];
        if (chBucket) {
          chBucket.interventions += 1;
          chBucket._pSet.add(pk);
          if (ev.outcomeKind === 'effective') chBucket.effective += 1;
          else if (ev.outcomeKind === 'failed') chBucket.failed += 1;
          else chBucket.pending += 1;
        }

        const scCell = subCh.weekCells[wk.key];
        scCell.active = true;
        scCell.interventions += 1;
        scCell._pSet.add(pk);
        if (ev.outcomeKind === 'effective') scCell.effective += 1;
        else if (ev.outcomeKind === 'failed') scCell.failed += 1;
        else scCell.pending += 1;

        for (const rid of rIds) {
          if (!cell._riskMap.has(rid)) {
            cell._riskMap.set(rid, { id: rid, nombre: RISK_LABEL_MAP[Number(rid)] || `Grupo ${rid}`, interventions: 0, _pSet: new Set() });
          }
          const rm = cell._riskMap.get(rid);
          rm.interventions += 1;
          rm._pSet.add(pk);
        }
      }
    }

    // Incluir también canales presentes solo en planificación en subByChannelMap
    for (const pr of matchingPlanRows) {
      if (!subByChannelMap.has(pr.channelKey)) {
        const chCfg = EXCEL_CHANNELS.find((c) => c.key === pr.channelKey) || EXCEL_CHANNELS[0];
        const wMap = {};
        for (const w of weeks) {
          wMap[w.key] = { active: false, interventions: 0, uniquePatients: 0, effective: 0, pending: 0, failed: 0, _pSet: new Set() };
        }
        subByChannelMap.set(pr.channelKey, {
          chCfg,
          uniqueSet: new Set(),
          interventions: 0,
          effective: 0,
          pending: 0,
          failed: 0,
          dates: [],
          weekCells: wMap,
        });
      }
      const subCh = subByChannelMap.get(pr.channelKey);
      if (pr.startIso) subCh.dates.push(pr.startIso);
      if (pr.endIso) subCh.dates.push(pr.endIso);
      for (const w of weeks) {
        if (pr.weekCells?.[w.key]?.active) {
          subCh.weekCells[w.key].active = true;
          subCh.weekCells[w.key].planned = true;
        }
      }
    }

    // Finalizar celdas semanales del Curso de Vida
    for (const w of weeks) {
      const cell = weekCells[w.key];
      cell.uniquePatients = cell._pSet.size;
      delete cell._pSet;
      cell.channels = EXCEL_CHANNELS.map((ch) => {
        const b = cell.perCh[ch.key];
        const up = b._pSet.size;
        return {
          key: b.key,
          label: b.label,
          shortLabel: b.shortLabel,
          color: b.color,
          argb: b.argb,
          plannedCampaign: b.plannedCampaign,
          plannedResolution: b.plannedResolution,
          interventions: b.interventions,
          uniquePatients: up,
          effective: b.effective,
          pending: b.pending,
          failed: b.failed,
          hasAny: b.interventions > 0 || b.plannedCampaign > 0 || b.plannedResolution > 0,
        };
      }).filter((b) => b.hasAny);
      delete cell.perCh;
      cell.byRiesgo = Array.from(cell._riskMap.values())
        .map((rm) => ({ id: rm.id, nombre: rm.nombre, interventions: rm.interventions, uniquePatients: rm._pSet.size }))
        .sort((a, b) => b.interventions - a.interventions);
      delete cell._riskMap;
    }

    const channelSubRows = EXCEL_CHANNELS.filter((ch) => subByChannelMap.has(ch.key)).map((ch) => {
      const sc = subByChannelMap.get(ch.key);
      const sortedDates = sc.dates.filter(Boolean).sort();
      const sIso = sortedDates[0] || '';
      const eIso = sortedDates[sortedDates.length - 1] || sIso;
      const finalWeeks = {};
      for (const w of weeks) {
        const wc = sc.weekCells[w.key];
        finalWeeks[w.key] = {
          active: wc.active,
          planned: Boolean(wc.planned && wc.interventions === 0),
          interventions: wc.interventions,
          uniquePatients: wc._pSet.size,
          effective: wc.effective,
          pending: wc.pending,
          failed: wc.failed,
        };
      }
      return {
        id: `${cMeta.letra}-${ch.shortLabel.slice(0, 3).toUpperCase()}`,
        subType: 'channel',
        name: ch.label,
        channel: ch.label,
        channelShort: ch.shortLabel,
        channelKey: ch.key,
        channelColor: ch.color,
        channelArgb: ch.argb,
        uniquePatients: sc.uniqueSet.size,
        totalInterventions: sc.interventions,
        effective: sc.effective,
        pending: sc.pending,
        failed: sc.failed,
        startIso: sIso,
        endIso: eIso,
        startLabel: sIso ? formatExcelDateSlash(sIso) : '—',
        endLabel: eIso ? formatExcelDateSlash(eIso) : '—',
        durationDays: sIso && eIso ? countCalendarDaysInclusive(sIso, eIso) : 0,
        weekCells: finalWeeks,
      };
    });

    const riskSubRows = Array.from(subByRiskMap.values())
      .filter((sr) => sr.interventions > 0)
      .sort((a, b) => b.interventions - a.interventions)
      .map((sr) => {
        const sortedDates = sr.dates.filter(Boolean).sort();
        const sIso = sortedDates[0] || '';
        const eIso = sortedDates[sortedDates.length - 1] || sIso;
        const finalWeeks = {};
        for (const w of weeks) {
          const rc = sr.weekCells[w.key];
          const chList = Array.from(rc.channels).map((k) => EXCEL_CHANNELS.find((c) => c.key === k)).filter(Boolean);
          finalWeeks[w.key] = {
            active: rc.active,
            interventions: rc.interventions,
            uniquePatients: rc._pSet.size,
            channels: chList,
          };
        }
        return {
          id: `GR${sr.id}`,
          subType: 'risk',
          name: sr.name,
          uniquePatients: sr.uniqueSet.size,
          totalInterventions: sr.interventions,
          startIso: sIso,
          endIso: eIso,
          startLabel: sIso ? formatExcelDateSlash(sIso) : '—',
          endLabel: eIso ? formatExcelDateSlash(eIso) : '—',
          durationDays: sIso && eIso ? countCalendarDaysInclusive(sIso, eIso) : 0,
          weekCells: finalWeeks,
        };
      });

    allStartDates.sort();
    allEndDates.sort();
    const startIso = allStartDates[0] || '';
    const endIso = allEndDates[allEndDates.length - 1] || startIso;
    const censoReal = Number(
      censoByCurso[cMeta.key] ||
      censoByCurso[cMeta.letra] ||
      (cMeta.key === 'preventivo_mujer' ? censoByCurso.materno_perinatal : 0) ||
      0
    );

    const activeChannelsList = EXCEL_CHANNELS.filter((ch) => activeChannelKeys.has(ch.key));

    rows.push({
      id: cMeta.code,
      cursoKey: cMeta.key,
      letra: cMeta.letra,
      colorHex: cMeta.colorHex,
      name: cMeta.label,
      rango: cMeta.rango,
      censoReal,
      campaignCount,
      resolutionCount,
      activeChannels: activeChannelsList,
      startIso,
      endIso,
      startLabel: startIso ? formatExcelDateSlash(startIso) : '—',
      endLabel: endIso ? formatExcelDateSlash(endIso) : '—',
      durationDays: startIso && endIso ? countCalendarDaysInclusive(startIso, endIso) : 0,
      uniquePatients: uniquePatientsSet.size,
      totalInterventions: matchingEvents.length,
      avgPerPatient:
        uniquePatientsSet.size > 0
          ? Number((matchingEvents.length / uniquePatientsSet.size).toFixed(1))
          : 0,
      effective,
      pending,
      failed,
      hasActivity: matchingEvents.length > 0 || matchingPlanRows.length > 0,
      weekCells,
      channelSubRows,
      riskSubRows,
    });
  }

  return rows;
}

function filterCronogramaRows(rows, { channelFilter = 'todos', searchTerm = '' } = {}) {
  const q = String(searchTerm || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  return rows.filter((r) => {
    if (channelFilter && channelFilter !== 'todos' && r.channelKey !== channelFilter) return false;
    if (q) {
      const hay = `${r.id} ${r.name} ${r.channel} ${r.cursoVida} ${r.grupoRiesgo || ''} ${r.badge || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Exporta los 3 Cronogramas (Campañas, Resolución 3280 y Consolidado por Curso de Vida)
 * a un archivo .xlsx con estilos EXACTOS de la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx
 * usando ExcelJS (cabeceras #1F3A5F, lunes verticales 90° #0F7C8C, leyenda y barras de color).
 */
export async function exportThreeCronogramasExcel({
  campaignRows = [],
  resolutionRows = [],
  consolidatedRows = [],
  weeks = [],
  year = new Date().getFullYear(),
} = {}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SADI · Demanda Inducida Res. 3280';
  wb.created = new Date();

  const thinBorder = {
    top: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    left: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    bottom: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    right: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  };

  const writeStandardCronogramaSheet = (sheetName, title, subtitle, rows, itemHeaderLabel) => {
    const ws = wb.addWorksheet(sheetName, {
      views: [{ state: 'frozen', xSplit: 7, ySplit: 6, showGridLines: true }],
    });

    ws.getCell('A1').value = title;
    ws.getCell('A1').font = { name: 'Calibri', size: 15, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    ws.getRow(1).height = 24;

    ws.getCell('A2').value = subtitle;
    ws.getCell('A2').font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
    ws.getCell('H2').value = 'Leyenda:';
    ws.getCell('H2').font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    ws.getRow(2).height = 16;

    // Fila 3: Leyenda con los 6 colores exactos de documents/Tablero_SADI_Campanas.xlsx
    let legCol = 8;
    for (const ch of EXCEL_CHANNELS) {
      const swatch = ws.getCell(3, legCol);
      swatch.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ch.argb } };
      swatch.border = thinBorder;
      const lbl = ws.getCell(3, legCol + 1);
      lbl.value = ch.label;
      lbl.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
      ws.mergeCells(3, legCol + 1, 3, legCol + 5);
      legCol += 6;
    }
    ws.getRow(3).height = 17;

    ws.getCell('H4').value = 'Semana que inicia el lunes:';
    ws.getCell('H4').font = { name: 'Calibri', size: 8.5, italic: true, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
    ws.getRow(4).height = 15;

    // Fila 5: Fechas lunes verticales (90°) sobre #0F7C8C
    ws.getRow(5).height = 46;
    weeks.forEach((w, idx) => {
      const cell = ws.getCell(5, 8 + idx);
      cell.value = new Date(`${w.startIso}T00:00:00Z`);
      cell.numFmt = 'dd-mmm';
      cell.font = { name: 'Calibri', size: 8, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: w.isCurrentWeek ? EXCEL_PALETTE.CUTOFF_HDR_ARGB : EXCEL_PALETTE.TEAL_ARGB },
      };
      cell.alignment = { textRotation: 90, horizontal: 'center', vertical: 'middle' };
      cell.border = thinBorder;
    });

    // Fila 6: Cabeceras azul marino #1F3A5F
    const leftHeaders = [
      { text: 'ID', w: 9 },
      { text: itemHeaderLabel, w: 38 },
      { text: 'Canal', w: 23 },
      { text: 'Curso de vida', w: 26 },
      { text: 'Inicio', w: 12 },
      { text: 'Fin', w: 12 },
      { text: 'Duración (días)', w: 13 },
    ];
    ws.getRow(6).height = 24;
    leftHeaders.forEach((lh, i) => {
      const c = ws.getCell(6, i + 1);
      c.value = lh.text;
      c.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
      c.alignment = { horizontal: i === 1 || i === 2 || i === 3 ? 'left' : 'center', vertical: 'middle', wrapText: true };
      c.border = thinBorder;
      ws.getColumn(i + 1).width = lh.w;
    });

    weeks.forEach((w, idx) => {
      const c = ws.getCell(6, 8 + idx);
      c.value = w.code;
      c.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
      c.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: w.isCurrentWeek ? EXCEL_PALETTE.CUTOFF_HDR_ARGB : EXCEL_PALETTE.NAVY_ARGB },
      };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = thinBorder;
      ws.getColumn(8 + idx).width = 4.2;
    });

    // Filas de datos
    const safeRows = rows.length > 0 ? rows : [];
    safeRows.forEach((r, rIdx) => {
      const rowNum = 7 + rIdx;
      const zebra = rIdx % 2 === 1 ? EXCEL_PALETTE.ZEBRA_ARGB : EXCEL_PALETTE.WHITE_ARGB;
      ws.getRow(rowNum).height = 19;

      const vals = [
        r.id,
        r.name,
        r.channel,
        r.cursoVida,
        r.startIso ? new Date(`${r.startIso}T00:00:00Z`) : '',
        r.endIso ? new Date(`${r.endIso}T00:00:00Z`) : '',
        r.durationDays || 0,
      ];
      vals.forEach((v, i) => {
        const c = ws.getCell(rowNum, i + 1);
        c.value = v;
        c.font = {
          name: 'Calibri',
          size: 9,
          bold: i === 0 || i === 1,
          color: { argb: i === 2 ? r.channelArgb : 'FF1E293B' },
        };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
        c.alignment = { horizontal: i === 1 || i === 2 || i === 3 ? 'left' : 'center', vertical: 'middle' };
        if (i === 4 || i === 5) c.numFmt = 'dd/mm/yyyy';
        if (i === 6) c.numFmt = '0';
        c.border = thinBorder;
      });

      weeks.forEach((w, wIdx) => {
        const wc = r.weekCells?.[w.key];
        const cell = ws.getCell(rowNum, 8 + wIdx);
        cell.border = thinBorder;
        if (wc?.active) {
          cell.value = wc.interventions > 0 ? wc.interventions : 1;
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: r.channelArgb } };
          cell.font = {
            name: 'Calibri',
            size: 7.5,
            bold: true,
            color: { argb: wc.interventions > 0 ? EXCEL_PALETTE.WHITE_ARGB : r.channelArgb },
          };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else if (w.isCurrentWeek) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.CUTOFF_BG_ARGB } };
        }
      });
    });
  };

  writeStandardCronogramaSheet(
    'Cronograma Campañas',
    `Cronograma de campañas (${year}) — inicio y fin por semana`,
    'Estructura fiel a la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx · Barras coloreadas por canal.',
    campaignRows,
    'Campaña'
  );

  writeStandardCronogramaSheet(
    'Cronograma Res 3280',
    `Cronograma de Resolución 3280 (${year}) — actividades obligatorias y ejecutadas`,
    'Actividades diferenciadas de campañas (RPMS / RIAMP · Res. 3280 de 2018) con llamadas IA, enfermería SIM 29-32, SMS y correo.',
    resolutionRows,
    'Actividad Res. 3280'
  );

  // Hoja 3: Consolidado (Ítems = Cursos de Vida + subfilas por canal)
  const flatConsolidated = [];
  for (const cv of consolidatedRows) {
    flatConsolidated.push({
      id: cv.id,
      name: `${cv.letra}. ${cv.name} (${cv.uniquePatients} pac. · ${cv.totalInterventions} int.)`,
      channel: cv.activeChannels.map((c) => c.shortLabel).join(' + ') || 'Sin canal',
      channelArgb: EXCEL_PALETTE.NAVY_ARGB,
      cursoVida: `${cv.campaignCount} camp. · ${cv.resolutionCount} Res. 3280`,
      startIso: cv.startIso,
      endIso: cv.endIso,
      durationDays: cv.durationDays,
      weekCells: Object.fromEntries(
        weeks.map((w) => {
          const c = cv.weekCells?.[w.key];
          return [w.key, { active: Boolean(c?.active), interventions: c?.interventions || 0 }];
        })
      ),
    });
    for (const sc of cv.channelSubRows || []) {
      flatConsolidated.push({
        id: sc.id,
        name: `   ↳ ${sc.name}`,
        channel: sc.channel,
        channelArgb: sc.channelArgb,
        cursoVida: cv.name,
        startIso: sc.startIso,
        endIso: sc.endIso,
        durationDays: sc.durationDays,
        weekCells: sc.weekCells,
      });
    }
  }

  writeStandardCronogramaSheet(
    'Consolidado Cursos Vida',
    `Cronograma consolidado (${year}) — Campañas + Resolución 3280 por Curso de Vida`,
    'Ítems principales: Cursos de Vida (A–G) con desglose de canales diferenciados por color.',
    flatConsolidated,
    'Curso de vida / Canal'
  );

  const today = getColombiaTodayIso(new Date());
  const fileName = `SADI_Cronograma_3_Vistas_${year}_${today}.xlsx`;
  sanitizeExcelJsWorkbook(wb);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return fileName;
}

export { COURSE_ITEMS_ORDER };
