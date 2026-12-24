// ==============================================================================
// histogramService.js - SERVICIO DE HISTOGRAMA SEMANAL MULTICANAL SADI
// Jerarquía exacta (inspirada en documents/Tablero_SADI_Campanas.xlsx · bloques semanales):
//   1. Canal de Interacción (Llamadas | SMS | E-Mail | WhatsApp [gris hasta habilitar])
//     1.1. Curso de Vida (A-G · Resolución 3280)
//       1.1.1. Grupos de Riesgo (11 priorizados + Población general sin riesgo)
//
// Regla matemática estricta:
//   - `uniquePatients` cuenta pacientes ÚNICOS deduplicados por `Set(patientKey)`.
//   - `totalInterventions` cuenta TODAS las intervenciones reales del canal.
//   - 1 paciente puede tener múltiples intervenciones y pertenecer a varios grupos
//     de riesgo simultáneamente: por eso `uniquePatients !== totalInterventions` y
//     la suma de pacientes por grupo de riesgo puede superar `uniquePatients` del curso.
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { sanitizeSpreadsheetRow } from '@/lib/spreadsheetSecurity';
import { runWithSupabaseAuthRecovery } from '@/lib/utils';
import {
  CHANNEL_AVAILABILITY,
  getColombiaTodayIso,
  isSipTrunkTransportFailure,
  normalizeSpanishText,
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
  formatExcelDateSlash,
} from '@/services/sadiExcelTemplateConfig';
import { getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import {
  CURSO_VIDA_CONFIG,
  classifyPatientCursoVidaKey,
} from '@/services/cursoVidaConfig';
import { GRUPOS_RIESGO_CATALOG } from '@/services/gruposRiesgoCatalog';
import * as XLSX from 'xlsx';

const MONTHS_SHORT_ES = [
  'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
  'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic',
];

export const HISTOGRAM_CHANNELS = Object.freeze([
  {
    id: 'call',
    number: '1',
    name: 'Llamadas (Asistente IA)',
    shortName: 'Llamadas',
    subtitle: 'Motor de Asistentes IA · Voz conversacional saliente',
    enabled: Boolean(CHANNEL_AVAILABILITY.call),
    accentHex: '#2563EB',
    headerBg: 'from-blue-800 via-blue-700 to-indigo-800',
    badgeClass: 'bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/70 dark:text-blue-200 dark:border-blue-800',
    // Escala de impacto por intensidad (0 = vacío, 1 = bajo, 2 = medio, 3 = alto, 4 = muy alto)
    tiers: [
      { bg: '#F8FAFC', darkBg: 'rgba(30,41,59,0.35)', border: '#E2E8F0', text: '#94A3B8' },
      { bg: '#DBEAFE', darkBg: 'rgba(37,99,235,0.28)', border: '#93C5FD', text: '#1E3A8A' },
      { bg: '#60A5FA', darkBg: 'rgba(37,99,235,0.52)', border: '#3B82F6', text: '#FFFFFF' },
      { bg: '#2563EB', darkBg: 'rgba(29,78,216,0.80)', border: '#1D4ED8', text: '#FFFFFF' },
      { bg: '#1E3A8A', darkBg: 'rgba(30,64,175,0.98)', border: '#172554', text: '#FFFFFF' },
    ],
  },
  {
    id: 'sms',
    number: '2',
    name: 'SMS (Mensajes de Texto)',
    shortName: 'SMS',
    subtitle: 'Envíos y confirmaciones SMS · Plataforma SADI',
    enabled: Boolean(CHANNEL_AVAILABILITY.sms),
    accentHex: '#EA580C',
    headerBg: 'from-orange-700 via-orange-600 to-amber-700',
    badgeClass: 'bg-orange-100 text-orange-900 border-orange-300 dark:bg-orange-950/70 dark:text-orange-200 dark:border-orange-800',
    tiers: [
      { bg: '#F8FAFC', darkBg: 'rgba(30,41,59,0.35)', border: '#E2E8F0', text: '#94A3B8' },
      { bg: '#FFEDD5', darkBg: 'rgba(234,88,12,0.26)', border: '#FDBA74', text: '#7C2D12' },
      { bg: '#FB923C', darkBg: 'rgba(234,88,12,0.52)', border: '#F97316', text: '#FFFFFF' },
      { bg: '#EA580C', darkBg: 'rgba(194,65,12,0.82)', border: '#C2410C', text: '#FFFFFF' },
      { bg: '#9A3412', darkBg: 'rgba(154,52,18,0.98)', border: '#7C2D12', text: '#FFFFFF' },
    ],
  },
  {
    id: 'email',
    number: '3',
    name: 'E-Mail (Correo Electrónico)',
    shortName: 'E-Mail',
    subtitle: 'Campañas y recordatorios corporativos · sadi@apropiatic.com.co',
    enabled: Boolean(CHANNEL_AVAILABILITY.email),
    accentHex: '#7C3AED',
    headerBg: 'from-violet-800 via-purple-700 to-indigo-800',
    badgeClass: 'bg-violet-100 text-violet-900 border-violet-300 dark:bg-violet-950/70 dark:text-violet-200 dark:border-violet-800',
    tiers: [
      { bg: '#F8FAFC', darkBg: 'rgba(30,41,59,0.35)', border: '#E2E8F0', text: '#94A3B8' },
      { bg: '#EDE9FE', darkBg: 'rgba(124,58,237,0.26)', border: '#C4B5FD', text: '#4C1D95' },
      { bg: '#A78BFA', darkBg: 'rgba(124,58,237,0.52)', border: '#8B5CF6', text: '#FFFFFF' },
      { bg: '#7C3AED', darkBg: 'rgba(109,40,217,0.82)', border: '#6D28D9', text: '#FFFFFF' },
      { bg: '#4C1D95', darkBg: 'rgba(76,29,149,0.98)', border: '#3B0764', text: '#FFFFFF' },
    ],
  },
  {
    id: 'whatsapp',
    number: '4',
    name: 'WhatsApp',
    shortName: 'WhatsApp',
    subtitle: 'Canal en gris · En espera de habilitar integración oficial de WhatsApp',
    enabled: Boolean(CHANNEL_AVAILABILITY.whatsapp),
    accentHex: '#64748B',
    headerBg: 'from-slate-600 via-slate-500 to-slate-600',
    badgeClass: 'bg-slate-200 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
    tiers: [
      { bg: '#F1F5F9', darkBg: 'rgba(30,41,59,0.35)', border: '#CBD5E1', text: '#94A3B8' },
      { bg: '#E2E8F0', darkBg: 'rgba(100,116,139,0.22)', border: '#CBD5E1', text: '#475569' },
      { bg: '#CBD5E1', darkBg: 'rgba(100,116,139,0.38)', border: '#94A3B8', text: '#334155' },
      { bg: '#94A3B8', darkBg: 'rgba(100,116,139,0.58)', border: '#64748B', text: '#FFFFFF' },
      { bg: '#64748B', darkBg: 'rgba(71,85,105,0.78)', border: '#475569', text: '#FFFFFF' },
    ],
  },
]);

export const HISTOGRAM_CURSOS = Object.freeze(
  [
    'primera_infancia',
    'infancia',
    'adolescencia',
    'juventud',
    'adultez',
    'vejez',
    'preventivo_mujer',
    'vacunaciones',
  ]
    .map((key) => CURSO_VIDA_CONFIG[key])
    .filter(Boolean)
);

export const SIN_RIESGO_GROUP = Object.freeze({
  id: 0,
  codigo: 'sin_riesgo',
  nombre: 'Población general (sin grupo de riesgo)',
  shortName: 'Sin grupo de riesgo',
  prioridad: 5,
});

export const HISTOGRAM_RIESGOS = Object.freeze([
  ...GRUPOS_RIESGO_CATALOG.map((g) => ({
    id: Number(g.id),
    codigo: g.codigo,
    nombre: g.nombre,
    shortName: g.nombre.length > 34 ? `${g.nombre.slice(0, 32)}…` : g.nombre,
    prioridad: Number(g.prioridad || 4),
  })),
  SIN_RIESGO_GROUP,
]);

export const IMPACT_LABELS = Object.freeze([
  'Sin actividad',
  'Impacto Bajo',
  'Impacto Medio',
  'Impacto Alto',
  'Impacto Muy Alto',
]);

function parseIsoUtcNoon(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date();
  }
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

function formatUtcNoonIso(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(isoDate, deltaDays) {
  const dt = parseIsoUtcNoon(isoDate);
  dt.setUTCDate(dt.getUTCDate() + Number(deltaDays || 0));
  return formatUtcNoonIso(dt);
}

/**
 * Convierte cualquier timestamp ISO o fecha YYYY-MM-DD a fecha local Colombia (YYYY-MM-DD).
 */
export function toColombiaDateIso(rawDate) {
  if (!rawDate) return null;
  const s = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return getColombiaTodayIso(parsed);
}

/**
 * Devuelve el lunes (YYYY-MM-DD) de la semana correspondiente a `isoDate`.
 */
export function getMondayOfWeekIso(isoDate) {
  const dt = parseIsoUtcNoon(isoDate);
  const dow = dt.getUTCDay(); // 0 = domingo, 1 = lunes ... 6 = sábado
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return formatUtcNoonIso(dt);
}

/**
 * Genera bloques semanales consecutivos iniciando en lunes (S1..Sn),
 * exactamente como la hoja `Cronograma` de `documents/Tablero_SADI_Campanas.xlsx`.
 */
export function buildWeeklyBlocks(startMondayIso, weekCount = 20, todayIsoOverride = null) {
  const anchorMonday = getMondayOfWeekIso(startMondayIso);
  const todayIso = todayIsoOverride || getColombiaTodayIso(new Date());
  const currentMonday = getMondayOfWeekIso(todayIso);
  const count = Math.max(4, Math.min(52, Number(weekCount) || 20));
  const weeks = [];

  for (let i = 0; i < count; i++) {
    const startIso = addDaysIso(anchorMonday, i * 7);
    const endIso = addDaysIso(startIso, 6);
    const startDt = parseIsoUtcNoon(startIso);
    const endDt = parseIsoUtcNoon(endIso);
    const sDay = String(startDt.getUTCDate()).padStart(2, '0');
    const sMon = MONTHS_SHORT_ES[startDt.getUTCMonth()];
    const eDay = String(endDt.getUTCDate()).padStart(2, '0');
    const eMon = MONTHS_SHORT_ES[endDt.getUTCMonth()];
    const eYear = endDt.getUTCFullYear();

    weeks.push({
      index: i,
      code: `S${i + 1}`,
      key: startIso,
      startIso,
      endIso,
      shortLabel: `${sDay}-${sMon}`,
      rangeLabel: `Lun ${sDay} ${sMon} – Dom ${eDay} ${eMon} ${eYear}`,
      monthYear: `${sMon} ${startDt.getUTCFullYear()}`,
      isCurrentWeek: startIso === currentMonday,
    });
  }
  return weeks;
}

/**
 * Calcula nivel de impacto visual (0..4) de una celda semanal relativo al máximo del canal.
 */
export function computeImpactTier(count, maxCount) {
  const c = Number(count || 0);
  if (c <= 0) return { level: 0, label: IMPACT_LABELS[0] };
  const m = Math.max(1, Number(maxCount || 1));
  if (m === 1) return { level: 2, label: IMPACT_LABELS[2] };
  const ratio = c / m;
  if (ratio <= 0.25) return { level: 1, label: IMPACT_LABELS[1] };
  if (ratio <= 0.55) return { level: 2, label: IMPACT_LABELS[2] };
  if (ratio <= 0.82) return { level: 3, label: IMPACT_LABELS[3] };
  return { level: 4, label: IMPACT_LABELS[4] };
}

function normalizeChannel(raw) {
  const c = String(raw || '').trim().toLowerCase();
  if (!c) return null;
  if (c.includes('sms')) return 'sms';
  if (c.includes('email') || c.includes('mail') || c.includes('correo')) return 'email';
  if (c.includes('call') || c.includes('llamada') || c.includes('voz') || c.includes('vapi') || c.includes('tel')) return 'call';
  if (c.includes('what') || c.includes('wpp')) return 'whatsapp';
  return null;
}

/**
 * Clasifica un arreglo o texto de grupos de riesgo en los IDs oficiales (1..11) o [0] si sin riesgo.
 * Preserva MÚLTIPLES grupos de riesgo si un mismo paciente pertenece a más de uno.
 */
export function resolveRiskGroupIds(patientOrEvent) {
  const rawList = [];
  if (Array.isArray(patientOrEvent?.grupos_riesgo)) {
    rawList.push(...patientOrEvent.grupos_riesgo);
  }
  if (patientOrEvent?.grupo_riesgo) {
    rawList.push(patientOrEvent.grupo_riesgo);
  }
  if (rawList.length === 0 && patientOrEvent?.program) {
    rawList.push(patientOrEvent.program);
  }

  const ids = new Set();
  for (const item of rawList) {
    const txt = normalizeSpanishText(item);
    if (!txt || txt.includes('preventiva general') || txt.includes('sin grupo') || txt === 'ninguno') continue;
    if (txt.includes('materno') || txt.includes('gestan') || txt.includes('prenatal') || txt.includes('riamp') || txt.includes('puerper')) ids.add(1);
    if (txt.includes('cardio') || txt.includes('hipertens') || txt.includes('diabet') || txt.includes('metab') || txt.includes('renal') || /\bhta\b/.test(txt)) ids.add(2);
    if (txt.includes('cancer') || txt.includes('oncol')) ids.add(3);
    if (txt.includes('respira') || txt.includes('asma') || txt.includes('epoc') || txt.includes('bronqu')) ids.add(4);
    if (txt.includes('mental') || txt.includes('sustanc') || txt.includes('psico') || txt.includes('depres') || txt.includes('ansied') || txt.includes('violen') || /\bspa\b/.test(txt)) ids.add(5);
    if (txt.includes('infec') || txt.includes('zoonot') || /\bvih\b/.test(txt) || txt.includes('tubercul') || txt.includes('dengue') || txt.includes('its')) ids.add(6);
    if (txt.includes('nutric') || txt.includes('desnutr') || txt.includes('anemia') || txt.includes('crecimiento')) ids.add(7);
    if (txt.includes('huerfan') || txt.includes('neurol') || txt.includes('epilep')) ids.add(8);
    if (txt.includes('planific') || txt.includes('anticoncep') || txt.includes('reproductiv')) ids.add(9);
    if (txt.includes('vacun') || txt.includes('esquema pai') || /\bpai\b/.test(txt)) ids.add(10);
    if (txt.includes('salud oral') || txt.includes('salud_oral') || txt.includes('bucal') || txt.includes('odont') || txt.includes('fluor')) ids.add(11);
  }

  if (ids.size === 0) return [0];
  return Array.from(ids).sort((a, b) => a - b);
}

function makePatientKey(ev) {
  if (ev.patient_id) return `id:${String(ev.patient_id).trim()}`;
  const doc = String(ev.patient_document || '').trim();
  if (doc) return `doc:${doc}`;
  const dest = String(ev.contact_destination || '').replace(/\D/g, '').slice(-10);
  if (dest) return `tel:${dest}`;
  return `evt:${String(ev.id || Math.random())}`;
}

function makeEmptyBucket() {
  return {
    interventions: 0,
    effective: 0,
    failed: 0,
    pending: 0,
    patientSet: new Set(),
  };
}

function finalizeBucket(b) {
  return {
    interventions: b.interventions,
    effective: b.effective,
    failed: b.failed,
    pending: b.pending,
    uniquePatients: b.patientSet.size,
  };
}

function recordIntoBucket(bucket, pKey, outcomeKind) {
  bucket.interventions += 1;
  bucket.patientSet.add(pKey);
  if (outcomeKind === 'effective') bucket.effective += 1;
  else if (outcomeKind === 'failed') bucket.failed += 1;
  else bucket.pending += 1;
}

/**
 * Construye el modelo jerárquico completo (1. Canal -> 1.1 Curso de Vida -> 1.1.1 Grupos de Riesgo)
 * agrupado por bloques semanales `weeks`, garantizando separación estricta entre
 * `uniquePatients` (Set deduplicado) y `totalInterventions` (conteo real de eventos).
 */
export function aggregateWeeklyHistogram({
  events = [],
  weeks = [],
  allowedCursoKeys = null,
  onlyEffective = false,
} = {}) {
  const weekKeySet = new Set(weeks.map((w) => w.key));
  const allowedSet =
    Array.isArray(allowedCursoKeys) && allowedCursoKeys.length > 0
      ? new Set(allowedCursoKeys.map((k) => (k === 'materno_perinatal' ? 'preventivo_mujer' : k)))
      : null;

  const visibleCursos = allowedSet
    ? HISTOGRAM_CURSOS.filter((c) => allowedSet.has(c.key))
    : HISTOGRAM_CURSOS;

  const riesgoMetaById = new Map(HISTOGRAM_RIESGOS.map((r) => [r.id, r]));
  const cursoMetaByKey = new Map(HISTOGRAM_CURSOS.map((c) => [c.key, c]));

  const channels = HISTOGRAM_CHANNELS.map((chCfg) => {
    const chTotals = makeEmptyBucket();
    const chWeekBuckets = new Map();
    const chWeekByCurso = new Map();
    const chWeekByRiesgo = new Map();

    // Estructuras por Curso de Vida
    const cursoAccMap = new Map();
    for (const c of visibleCursos) {
      const rMap = new Map();
      for (const r of HISTOGRAM_RIESGOS) {
        rMap.set(r.id, {
          meta: r,
          totals: makeEmptyBucket(),
          weeks: new Map(),
        });
      }
      cursoAccMap.set(c.key, {
        meta: c,
        totals: makeEmptyBucket(),
        multiGroupPatients: new Set(),
        weeks: new Map(),
        weekByRiesgo: new Map(),
        riesgos: rMap,
      });
    }

    for (const w of weeks) {
      chWeekBuckets.set(w.key, makeEmptyBucket());
      chWeekByCurso.set(w.key, new Map());
      chWeekByRiesgo.set(w.key, new Map());
    }

    if (chCfg.enabled) {
      for (const ev of events) {
        if (ev.channel !== chCfg.id) continue;
        if (onlyEffective && ev.outcomeKind !== 'effective') continue;

        const dateIso = toColombiaDateIso(ev.created_at);
        if (!dateIso) continue;
        const wkKey = getMondayOfWeekIso(dateIso);
        if (!weekKeySet.has(wkKey)) continue;

        let cKey = ev.curso_vida_key || classifyPatientCursoVidaKey(ev) || 'adultez';
        if (cKey === 'materno_perinatal') cKey = 'preventivo_mujer';
        if (cKey === 'sin_asignacion' || !cursoAccMap.has(cKey)) {
          if (allowedSet) continue;
          cKey = 'adultez';
        }
        const cursoAcc = cursoAccMap.get(cKey);
        if (!cursoAcc) continue;

        const pKey = makePatientKey(ev);
        const outcomeKind = ev.outcomeKind || 'pending';
        const riskIds = Array.isArray(ev.riskIds) && ev.riskIds.length > 0
          ? ev.riskIds
          : resolveRiskGroupIds(ev);

        // 1. Nivel Canal (paciente contado UNA sola vez por Set aunque tenga N eventos o M riesgos)
        recordIntoBucket(chTotals, pKey, outcomeKind);
        recordIntoBucket(chWeekBuckets.get(wkKey), pKey, outcomeKind);

        const wkCursoMap = chWeekByCurso.get(wkKey);
        if (!wkCursoMap.has(cKey)) wkCursoMap.set(cKey, makeEmptyBucket());
        recordIntoBucket(wkCursoMap.get(cKey), pKey, outcomeKind);

        // 1.1 Nivel Curso de Vida (paciente contado UNA sola vez por Set)
        recordIntoBucket(cursoAcc.totals, pKey, outcomeKind);
        if (!cursoAcc.weeks.has(wkKey)) cursoAcc.weeks.set(wkKey, makeEmptyBucket());
        recordIntoBucket(cursoAcc.weeks.get(wkKey), pKey, outcomeKind);

        const realRisks = riskIds.filter((id) => id !== 0);
        if (realRisks.length > 1) {
          cursoAcc.multiGroupPatients.add(pKey);
        }

        // 1.1.1 Nivel Grupos de Riesgo (cada grupo que posee el paciente registra su intervención)
        if (!cursoAcc.weekByRiesgo.has(wkKey)) cursoAcc.weekByRiesgo.set(wkKey, new Map());
        const cWkRiesgoMap = cursoAcc.weekByRiesgo.get(wkKey);
        const chWkRiesgoMap = chWeekByRiesgo.get(wkKey);

        for (const rId of riskIds) {
          const rAcc = cursoAcc.riesgos.get(rId);
          if (rAcc) {
            recordIntoBucket(rAcc.totals, pKey, outcomeKind);
            if (!rAcc.weeks.has(wkKey)) rAcc.weeks.set(wkKey, makeEmptyBucket());
            recordIntoBucket(rAcc.weeks.get(wkKey), pKey, outcomeKind);
          }
          if (!cWkRiesgoMap.has(rId)) cWkRiesgoMap.set(rId, makeEmptyBucket());
          recordIntoBucket(cWkRiesgoMap.get(rId), pKey, outcomeKind);

          if (!chWkRiesgoMap.has(rId)) chWkRiesgoMap.set(rId, makeEmptyBucket());
          recordIntoBucket(chWkRiesgoMap.get(rId), pKey, outcomeKind);
        }
      }
    }

    // Calcular máximos semanales para lógica de color por impacto
    let maxChannelWeek = 0;
    let maxCursoWeek = 0;
    let maxRiesgoWeek = 0;

    for (const w of weeks) {
      const cnt = chWeekBuckets.get(w.key)?.interventions || 0;
      if (cnt > maxChannelWeek) maxChannelWeek = cnt;
    }

    const cursosOut = [];
    for (const [, cAcc] of cursoAccMap.entries()) {
      for (const [, b] of cAcc.weeks.entries()) {
        if (b.interventions > maxCursoWeek) maxCursoWeek = b.interventions;
      }
      for (const [, rAcc] of cAcc.riesgos.entries()) {
        for (const [, rb] of rAcc.weeks.entries()) {
          if (rb.interventions > maxRiesgoWeek) maxRiesgoWeek = rb.interventions;
        }
      }
    }

    const effectiveMaxForCourse = Math.max(maxCursoWeek, 1);
    const effectiveMaxForRisk = Math.max(maxRiesgoWeek, effectiveMaxForCourse, 1);

    for (const [idxC, c] of visibleCursos.entries()) {
      const cAcc = cursoAccMap.get(c.key);
      const cSummary = finalizeBucket(cAcc.totals);

      const cWeeksObj = {};
      for (const w of weeks) {
        const b = cAcc.weeks.get(w.key);
        const fin = b ? finalizeBucket(b) : { interventions: 0, effective: 0, failed: 0, pending: 0, uniquePatients: 0 };
        const wkRiesgoMap = cAcc.weekByRiesgo.get(w.key);
        const byRiesgo = wkRiesgoMap
          ? Array.from(wkRiesgoMap.entries())
              .map(([rId, rb]) => ({
                id: rId,
                nombre: riesgoMetaById.get(rId)?.nombre || `Grupo ${rId}`,
                ...finalizeBucket(rb),
              }))
              .filter((x) => x.interventions > 0)
              .sort((a, b) => b.interventions - a.interventions || a.id - b.id)
          : [];

        cWeeksObj[w.key] = {
          ...fin,
          impact: computeImpactTier(fin.interventions, effectiveMaxForCourse),
          byRiesgo,
        };
      }

      const riesgosOut = [];
      let rOrder = 0;
      for (const r of HISTOGRAM_RIESGOS) {
        const rAcc = cAcc.riesgos.get(r.id);
        const rSummary = finalizeBucket(rAcc.totals);
        rOrder += 1;
        const rWeeksObj = {};
        for (const w of weeks) {
          const rb = rAcc.weeks.get(w.key);
          const fin = rb ? finalizeBucket(rb) : { interventions: 0, effective: 0, failed: 0, pending: 0, uniquePatients: 0 };
          rWeeksObj[w.key] = {
            ...fin,
            impact: computeImpactTier(fin.interventions, effectiveMaxForRisk),
          };
        }
        riesgosOut.push({
          ...r,
          hierarchyCode: `${chCfg.number}.${idxC + 1}.${rOrder}`,
          uniquePatients: rSummary.uniquePatients,
          totalInterventions: rSummary.interventions,
          effectiveInterventions: rSummary.effective,
          failedInterventions: rSummary.failed,
          pendingInterventions: rSummary.pending,
          avgPerPatient: rSummary.uniquePatients > 0 ? Number((rSummary.interventions / rSummary.uniquePatients).toFixed(1)) : 0,
          hasActivity: rSummary.interventions > 0,
          weeks: rWeeksObj,
        });
      }

      const sumRiskPatients = riesgosOut.reduce((acc, r) => acc + r.uniquePatients, 0);

      cursosOut.push({
        key: c.key,
        letra: c.letra,
        nombre: c.nombre,
        rango: c.rango,
        colorHex: c.colorHex,
        hierarchyCode: `${chCfg.number}.${idxC + 1}`,
        uniquePatients: cSummary.uniquePatients,
        totalInterventions: cSummary.interventions,
        effectiveInterventions: cSummary.effective,
        failedInterventions: cSummary.failed,
        pendingInterventions: cSummary.pending,
        avgPerPatient: cSummary.uniquePatients > 0 ? Number((cSummary.interventions / cSummary.uniquePatients).toFixed(1)) : 0,
        multiGroupPatientCount: cAcc.multiGroupPatients.size,
        sumRiskPatients,
        hasActivity: cSummary.interventions > 0,
        weeks: cWeeksObj,
        riesgos: riesgosOut,
      });
    }

    const chWeeksObj = {};
    for (const w of weeks) {
      const fin = finalizeBucket(chWeekBuckets.get(w.key));
      const wkCursoMap = chWeekByCurso.get(w.key);
      const wkRiesgoMap = chWeekByRiesgo.get(w.key);

      const byCurso = Array.from(wkCursoMap.entries())
        .map(([ck, cb]) => {
          const cm = cursoMetaByKey.get(ck);
          return {
            key: ck,
            letra: cm?.letra || '•',
            nombre: cm?.nombre || ck,
            colorHex: cm?.colorHex || '#64748B',
            ...finalizeBucket(cb),
          };
        })
        .filter((x) => x.interventions > 0)
        .sort((a, b) => b.interventions - a.interventions);

      const byRiesgo = Array.from(wkRiesgoMap.entries())
        .map(([rId, rb]) => ({
          id: rId,
          nombre: riesgoMetaById.get(rId)?.nombre || `Grupo ${rId}`,
          ...finalizeBucket(rb),
        }))
        .filter((x) => x.interventions > 0)
        .sort((a, b) => b.interventions - a.interventions || a.id - b.id);

      chWeeksObj[w.key] = {
        ...fin,
        impact: computeImpactTier(fin.interventions, Math.max(maxChannelWeek, 1)),
        byCurso,
        byRiesgo,
      };
    }

    const chSummary = finalizeBucket(chTotals);
    return {
      ...chCfg,
      uniquePatients: chSummary.uniquePatients,
      totalInterventions: chSummary.interventions,
      effectiveInterventions: chSummary.effective,
      failedInterventions: chSummary.failed,
      pendingInterventions: chSummary.pending,
      avgPerPatient: chSummary.uniquePatients > 0 ? Number((chSummary.interventions / chSummary.uniquePatients).toFixed(1)) : 0,
      maxChannelWeek,
      maxCursoWeek,
      activeCursosCount: cursosOut.filter((c) => c.hasActivity).length,
      weeks: chWeeksObj,
      cursos: cursosOut,
    };
  });

  // Total global deduplicado de pacientes intervenidos en toda la ventana
  const globalPatients = new Set();
  let globalInterventions = 0;
  for (const ev of events) {
    if (!CHANNEL_AVAILABILITY[ev.channel]) continue;
    if (onlyEffective && ev.outcomeKind !== 'effective') continue;
    const dIso = toColombiaDateIso(ev.created_at);
    if (!dIso || !weekKeySet.has(getMondayOfWeekIso(dIso))) continue;
    let cKey = ev.curso_vida_key || classifyPatientCursoVidaKey(ev) || 'adultez';
    if (cKey === 'materno_perinatal') cKey = 'preventivo_mujer';
    if (allowedSet && !allowedSet.has(cKey)) continue;
    globalPatients.add(makePatientKey(ev));
    globalInterventions += 1;
  }

  return {
    channels,
    totalUniquePatients: globalPatients.size,
    totalInterventions: globalInterventions,
  };
}

/**
 * Ejecuta de forma segura un query builder de BD SADI (thenable sin `.catch` nativo)
 * o una función que devuelve un query builder, aislando errores/timeouts sin abortar
 * el resto de consultas paralelas.
 */
export async function safeSupabaseQuery(queryOrFn, label = 'query', { recoverAuth = false } = {}) {
  try {
    const res = recoverAuth && typeof queryOrFn === 'function'
      ? await runWithSupabaseAuthRecovery(supabase, queryOrFn, 15000, `Timeout consultando ${label}`)
      : await Promise.resolve(typeof queryOrFn === 'function' ? queryOrFn() : queryOrFn);
    if (res?.error) {
      console.warn(`[histogramService] Error en ${label}:`, res.error.message || res.error);
      return { data: [], error: res.error };
    }
    return { data: Array.isArray(res?.data) ? res.data : [], error: null };
  } catch (err) {
    console.warn(`[histogramService] Excepción en ${label}:`, err?.message || err);
    return { data: [], error: err };
  }
}

/**
 * Deduplica registros reflejados en más de una tabla dentro de una ventana de 120 segundos
 * para el mismo canal y el mismo paciente (por ej. openvox_sms_dispatches + campaign_channel_traceability).
 * Para llamadas (`call`) con la misma `duracion_segundos > 0` (p. ej. vapi_agent_sessions al iniciar
 * y ai_contact_evidence al finalizar el webhook), amplía la ventana a `duracion + 90s`.
 */
export function deduplicateChannelEvents(rawEvents = []) {
  const sorted = [...rawEvents].sort(
    (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
  );
  const kept = [];
  const seenExternalRefs = new Set();

  for (const ev of sorted) {
    if (!ev?.channel || !ev?.created_at) continue;
    if (ev.external_ref_id) {
      const refKey = `${ev.channel}:${String(ev.external_ref_id).trim()}`;
      if (seenExternalRefs.has(refKey)) continue;
      seenExternalRefs.add(refKey);
    }

    const evMs = new Date(ev.created_at).getTime();
    if (Number.isNaN(evMs)) continue;
    const pKey = makePatientKey(ev);
    const evDur = Number(ev.duracion_segundos || 0);

    const dup = kept.some((k) => {
      if (k.channel !== ev.channel) return false;
      if (k.source_table === ev.source_table) return false; // Misma tabla = eventos legítimos distintos
      if (makePatientKey(k) !== pKey) return false;
      const kMs = new Date(k.created_at).getTime();
      const kDur = Number(k.duracion_segundos || 0);
      const windowMs =
        ev.channel === 'call' && evDur > 0 && kDur > 0 && evDur === kDur
          ? Math.max(120, evDur + 90) * 1000
          : 120000;
      return Math.abs(kMs - evMs) <= windowMs;
    });

    if (!dup) {
      kept.push(ev);
    }
  }
  return kept;
}

/**
 * Consulta todas las interacciones REALES de BD SADI (Llamadas, SMS, E-Mail, WhatsApp),
 * enriquecidas con Curso de Vida y Grupos de Riesgo reales desde `public.patients`.
 */
export async function fetchRealHistogramEvents({ hospitalId = null } = {}) {
  const singleDoc = getLocalSinglePatientDoc();

  // Si estamos en sandbox local de 1 paciente, resolver primero su patient_id real
  let singlePatient = null;
  if (singleDoc) {
    const { data: pList } = await safeSupabaseQuery(
      () =>
        supabase
          .from('patients')
          .select('patient_id, document, name, birthdate, sex, curso_vida, grupo_riesgo, grupos_riesgo, program, phone, email')
          .eq('document', singleDoc)
          .limit(1),
      'patients(singleDoc)',
      { recoverAuth: true }
    );
    if (pList.length > 0) {
      singlePatient = pList[0];
    }
  }

  const singlePid = singlePatient?.patient_id ? String(singlePatient.patient_id) : null;

  const buildVapiQuery = () => {
    let q = supabase
      .from('vapi_agent_sessions')
      .select('id, vapi_call_id, patient_id, hospital_id, telefono_llamado, motivo_llamada, contexto_inyectado, estado_llamada, duracion_segundos, deteccion_buzon, motivo_corte, created_at')
      .order('created_at', { ascending: false })
      .limit(2500);
    if (singlePid) q = q.eq('patient_id', singlePid);
    else if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const buildSmsQuery = () => {
    let q = supabase
      .from('openvox_sms_dispatches')
      .select('id, campaign_id, gateway_message_id, patient_id, hospital_id, to_phone, status, created_at')
      .order('created_at', { ascending: false })
      .limit(2500);
    if (singlePid) q = q.eq('patient_id', singlePid);
    else if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const buildCctQuery = () => {
    let q = supabase
      .from('campaign_channel_traceability')
      .select('id, campaign_id, external_ref_id, patient_id, patient_document, patient_name, hospital_id, contact_destination, channel, delivery_status, response_status, campaign_name, sent_at, created_at')
      .order('created_at', { ascending: false })
      .limit(2500);
    if (singlePid && singleDoc) {
      q = q.or(`patient_id.eq.${singlePid},patient_document.eq.${singleDoc}`);
    } else if (singleDoc) {
      q = q.eq('patient_document', singleDoc);
    } else if (singlePid) {
      q = q.eq('patient_id', singlePid);
    } else if (hospitalId) {
      q = q.eq('hospital_id', hospitalId);
    }
    return q;
  };

  const buildEvidenceQuery = () => {
    let q = supabase
      .from('ai_contact_evidence')
      .select('id, patient_id, canal, telefono_destino, resultado_contacto, deteccion_buzon, duracion_segundos, created_at')
      .order('created_at', { ascending: false })
      .limit(2500);
    if (singlePid) q = q.eq('patient_id', singlePid);
    return q;
  };

  const buildInteractionsQuery = () => {
    let q = supabase
      .from('interactions')
      .select('id, patient_id, hospital_id, patient_phone, patient_email, tipo, estado, mensaje, created_at')
      .order('created_at', { ascending: false })
      .limit(1500);
    if (singlePid) q = q.eq('patient_id', singlePid);
    else if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const buildManualCallsQuery = () => {
    let q = supabase
      .from('manual_nurse_calls')
      .select('id, patient_id, hospital_id, patient_name, patient_document, patient_phone, sim_port, outcome, status, duration_seconds, clinical_notes, started_at, created_at')
      .order('created_at', { ascending: false })
      .limit(1500);
    if (singlePid) q = q.eq('patient_id', singlePid);
    else if (hospitalId) q = q.eq('hospital_id', hospitalId);
    return q;
  };

  const [vapiRes, smsRes, cctRes, evRes, intRes, manualRes] = await Promise.all([
    safeSupabaseQuery(buildVapiQuery, 'vapi_agent_sessions', { recoverAuth: true }),
    safeSupabaseQuery(buildSmsQuery, 'openvox_sms_dispatches', { recoverAuth: true }),
    safeSupabaseQuery(buildCctQuery, 'campaign_channel_traceability', { recoverAuth: true }),
    safeSupabaseQuery(buildEvidenceQuery, 'ai_contact_evidence', { recoverAuth: true }),
    safeSupabaseQuery(buildInteractionsQuery, 'interactions', { recoverAuth: true }),
    safeSupabaseQuery(buildManualCallsQuery, 'manual_nurse_calls', { recoverAuth: true }),
  ]);

  const raw = [];

  for (const r of vapiRes.data) {
    const est = String(r.estado_llamada || '').toLowerCase();
    const dur = Number(r.duracion_segundos || 0);
    // Excluir fallos puros de troncal SIP que nunca llegaron a timbrar al paciente
    if (dur === 0 && (est === 'fallida' || isSipTrunkTransportFailure(r.motivo_corte))) {
      continue;
    }
    const isOk = !r.deteccion_buzon && ['completada', 'completed', 'exitosa'].includes(est) && dur > 0;
    const isPending = ['en_curso', 'calling', 'ringing', 'queued'].includes(est);
    const ctx = r.contexto_inyectado && typeof r.contexto_inyectado === 'object' ? r.contexto_inyectado : {};
    const motivo = String(r.motivo_llamada || '').trim();
    const isCampaign = Boolean(ctx.campaignId || ctx.campaignName || /^campa[nñ]a\s*:/i.test(motivo));
    raw.push({
      id: `vapi:${r.id}`,
      source_table: 'vapi_agent_sessions',
      sourceKind: isCampaign ? 'campaign' : 'resolution',
      activityName: isCampaign
        ? (ctx.campaignName || motivo.replace(/^campa[nñ]a\s*:\s*/i, '').trim() || 'Campaña Llamada IA')
        : (motivo || 'Atención Integral Resolución 3280'),
      campaign_id: ctx.campaignId || null,
      external_ref_id: r.vapi_call_id || null,
      channel: 'call',
      excelChannelLabel: 'Llamada agente IA (VAPI)',
      patient_id: r.patient_id || null,
      patient_document: null,
      contact_destination: r.telefono_llamado || '',
      duracion_segundos: dur,
      outcomeKind: isOk ? 'effective' : isPending ? 'pending' : 'failed',
      created_at: r.created_at,
    });
  }

  for (const r of smsRes.data) {
    const st = String(r.status || '').toLowerCase();
    const isOk = ['sent', 'delivered', 'enviado', 'entregado'].includes(st);
    const isFail = ['failed', 'fallido', 'error', 'aborted_purged'].includes(st);
    const isCampaign = Boolean(r.campaign_id);
    raw.push({
      id: `sms:${r.id}`,
      source_table: 'openvox_sms_dispatches',
      sourceKind: isCampaign ? 'campaign' : 'resolution',
      activityName: isCampaign ? 'Campaña SMS OpenVox' : 'Recordatorio SMS Res. 3280',
      campaign_id: r.campaign_id || null,
      external_ref_id: r.gateway_message_id || null,
      channel: 'sms',
      excelChannelLabel: 'SMS',
      patient_id: r.patient_id || null,
      patient_document: null,
      contact_destination: r.to_phone || '',
      outcomeKind: isOk ? 'effective' : isFail ? 'failed' : 'pending',
      created_at: r.created_at,
    });
  }

  for (const r of cctRes.data) {
    const ch = normalizeChannel(r.channel);
    if (!ch) continue;
    const del = String(r.delivery_status || '').toLowerCase();
    const resp = String(r.response_status || '').toLowerCase();
    const isFail = ['failed', 'error', 'bounced', 'voicemail'].includes(del);
    const isOk = !isFail && (resp === 'confirma_asistencia' || resp === 'no_puede_asistir' || ['sent', 'delivered', 'enviado', 'entregado'].includes(del) || ch === 'email' || ch === 'sms');
    raw.push({
      id: `cct:${r.id}`,
      source_table: 'campaign_channel_traceability',
      sourceKind: 'campaign',
      activityName: String(r.campaign_name || 'Campaña SADI').trim(),
      campaign_id: r.campaign_id || null,
      external_ref_id: r.external_ref_id || null,
      channel: ch,
      excelChannelLabel: resolveExcelChannel(ch).label,
      patient_id: r.patient_id || null,
      patient_document: r.patient_document || null,
      contact_destination: r.contact_destination || '',
      outcomeKind: isFail ? 'failed' : isOk ? 'effective' : 'pending',
      created_at: r.sent_at || r.created_at,
    });
  }

  for (const r of evRes.data) {
    const ch = normalizeChannel(r.canal) || 'call';
    const resStr = String(r.resultado_contacto || '').toLowerCase();
    const isOk = !r.deteccion_buzon && (resStr.includes('exitoso') || resStr.includes('confirm'));
    raw.push({
      id: `ev:${r.id}`,
      source_table: 'ai_contact_evidence',
      sourceKind: 'resolution',
      activityName: 'Contacto Demanda Inducida Res. 3280',
      campaign_id: null,
      external_ref_id: null,
      channel: ch,
      excelChannelLabel: resolveExcelChannel(ch).label,
      patient_id: r.patient_id || null,
      patient_document: null,
      contact_destination: r.telefono_destino || '',
      duracion_segundos: Number(r.duracion_segundos || 0),
      outcomeKind: isOk ? 'effective' : 'failed',
      created_at: r.created_at,
    });
  }

  for (const r of intRes.data) {
    const ch = normalizeChannel(r.tipo);
    if (!ch) continue;
    const est = String(r.estado || '').toLowerCase();
    const msg = String(r.mensaje || '');
    const isCampaign = /campa[nñ]a/i.test(msg);
    const isFail = est.includes('fall') || est.includes('error') || est.includes('cancel');
    const isOk = !isFail && (est.includes('complet') || est.includes('envi') || est.includes('confirm') || est.includes('resuel'));
    raw.push({
      id: `int:${r.id}`,
      source_table: 'interactions',
      sourceKind: isCampaign ? 'campaign' : 'resolution',
      activityName: isCampaign ? 'Campaña Multicanal' : `Gestión ${resolveExcelChannel(ch).shortLabel} Res. 3280`,
      campaign_id: null,
      external_ref_id: null,
      channel: ch,
      excelChannelLabel: resolveExcelChannel(ch).label,
      patient_id: r.patient_id || null,
      patient_document: null,
      contact_destination: r.patient_email || r.patient_phone || '',
      outcomeKind: isFail ? 'failed' : isOk ? 'effective' : 'pending',
      created_at: r.created_at,
    });
  }

  for (const r of manualRes.data) {
    const st = String(r.outcome || r.status || '').toLowerCase();
    const isOk = ['contactado', 'cita_agendada', 'completed', 'resuelto'].includes(st);
    const isFail = ['no_contesta', 'failed', 'error', 'numero_equivocado'].includes(st);
    raw.push({
      id: `manual:${r.id}`,
      source_table: 'manual_nurse_calls',
      sourceKind: 'resolution',
      activityName: `Llamada Enfermería (SIM P.${r.sim_port || 29}) · Res. 3280`,
      campaign_id: null,
      external_ref_id: null,
      channel: 'call',
      excelChannelLabel: 'Llamada con agente',
      patient_id: r.patient_id || null,
      patient_document: r.patient_document || null,
      contact_destination: r.patient_phone || '',
      duracion_segundos: Number(r.duration_seconds || 0),
      outcomeKind: isOk ? 'effective' : isFail ? 'failed' : 'pending',
      created_at: r.started_at || r.created_at,
    });
  }

  const deduped = deduplicateChannelEvents(raw);

  // Enriquecer con perfil clínico REAL (curso_vida + grupos_riesgo múltiples) desde public.patients
  const patientMap = new Map();
  if (singlePatient) {
    if (singlePatient.patient_id) patientMap.set(String(singlePatient.patient_id), singlePatient);
    if (singlePatient.document) patientMap.set(`doc:${String(singlePatient.document).trim()}`, singlePatient);
  } else {
    const uniquePids = [...new Set(deduped.map((e) => e.patient_id).filter(Boolean).map(String))];
    const CHUNK = 150;
    for (let i = 0; i < uniquePids.length; i += CHUNK) {
      const slice = uniquePids.slice(i, i + CHUNK);
      const { data: pRows } = await safeSupabaseQuery(
        () =>
          supabase
            .from('patients')
            .select('patient_id, document, name, birthdate, sex, curso_vida, grupo_riesgo, grupos_riesgo, program')
            .in('patient_id', slice),
        'patients(batch)',
        { recoverAuth: true }
      );
      for (const p of pRows) {
        if (p.patient_id) patientMap.set(String(p.patient_id), p);
        if (p.document) patientMap.set(`doc:${String(p.document).trim()}`, p);
      }
    }
  }

  return deduped.map((ev) => {
    const pat =
      (ev.patient_id && patientMap.get(String(ev.patient_id))) ||
      (ev.patient_document && patientMap.get(`doc:${String(ev.patient_document).trim()}`)) ||
      singlePatient ||
      null;

    const cursoKey = pat ? classifyPatientCursoVidaKey(pat) : 'adultez';
    const riskIds = pat ? resolveRiskGroupIds(pat) : [0];

    return {
      ...ev,
      patient_document: ev.patient_document || pat?.document || null,
      patient_name: pat?.name || null,
      curso_vida_key: cursoKey === 'materno_perinatal' ? 'preventivo_mujer' : cursoKey,
      riskIds,
    };
  });
}

/**
 * Exporta los 4 histogramas semanales a Excel (.xlsx) con separación exacta entre
 * Pacientes Únicos e Intervenciones Totales.
 */
export function exportHistogramToExcel({ model, weeks }) {
  const wb = XLSX.utils.book_new();

  const summaryRows = (model?.channels || []).map((ch) => ({
    Canal: ch.name,
    Estado: ch.enabled ? 'Activo' : 'Deshabilitado (En gris)',
    'Pacientes Únicos Intervenidos': ch.uniquePatients,
    'Intervenciones Totales': ch.totalInterventions,
    'Intervenciones Exitosas': ch.effectiveInterventions,
    'Pendientes': ch.pendingInterventions,
    'Fallidas / Sin Contacto': ch.failedInterventions,
    'Prom. Intervenciones / Paciente': ch.avgPerPatient,
    'Cursos de Vida Activos': ch.activeCursosCount,
  }));
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows.map(sanitizeSpreadsheetRow));
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen Canales');

  for (const ch of model?.channels || []) {
    const sheetRows = [];
    const totalRow = {
      Tipo: 'CANAL',
      'Curso de Vida / Grupo de Riesgo': ch.name,
      'Pacientes Únicos': ch.uniquePatients,
      'Intervenciones Totales': ch.totalInterventions,
      'Prom. Interv./Pac.': ch.avgPerPatient,
    };
    for (const w of weeks) {
      totalRow[`${w.code} (${w.shortLabel})`] = ch.weeks[w.key]?.interventions || 0;
    }
    sheetRows.push(totalRow);

    for (const c of ch.cursos || []) {
      const cRow = {
        Tipo: 'Curso de Vida',
        'Curso de Vida / Grupo de Riesgo': `${c.letra}. ${c.nombre} (${c.rango})`,
        'Pacientes Únicos': c.uniquePatients,
        'Intervenciones Totales': c.totalInterventions,
        'Prom. Interv./Pac.': c.avgPerPatient,
      };
      for (const w of weeks) {
        cRow[`${w.code} (${w.shortLabel})`] = c.weeks[w.key]?.interventions || 0;
      }
      sheetRows.push(cRow);

      for (const r of c.riesgos || []) {
        if (!r.hasActivity) continue;
        const rRow = {
          Tipo: 'Grupo de Riesgo',
          'Curso de Vida / Grupo de Riesgo': `   ↳ ${r.nombre}`,
          'Pacientes Únicos': r.uniquePatients,
          'Intervenciones Totales': r.totalInterventions,
          'Prom. Interv./Pac.': r.avgPerPatient,
        };
        for (const w of weeks) {
          rRow[`${w.code} (${w.shortLabel})`] = r.weeks[w.key]?.interventions || 0;
        }
        sheetRows.push(rRow);
      }
    }

    const ws = XLSX.utils.json_to_sheet(sheetRows.map(sanitizeSpreadsheetRow));
    const safeName = ch.shortName.slice(0, 31);
    XLSX.utils.book_append_sheet(wb, ws, safeName);
  }

  const todayIso = getColombiaTodayIso(new Date());
  const fileName = `SADI_Histograma_Semanal_Canales_${todayIso}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}
