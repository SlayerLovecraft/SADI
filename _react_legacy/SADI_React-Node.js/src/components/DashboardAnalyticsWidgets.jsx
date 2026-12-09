// ==============================================================================
// DashboardAnalyticsWidgets.jsx — WIDGETS SVG MINIMALISTAS PARA TABLERO SADI
// - CERO emojis: iconos clínicos vectoriales SVG puros y gráficas SVG nativas.
// - Cada tarjeta analítica consume datos reales del Núcleo SADI (PostgreSQL 17)
//   y al hacer clic navega directamente al módulo completo correspondiente.
// ==============================================================================

import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  CalendarRange,
  PieChart,
  ShieldAlert,
  Calendar,
  MapPin,
  Receipt,
} from 'lucide-react';

const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const formatCompactNumber = (n) => {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}k`;
  return v.toLocaleString('es-CO');
};

const formatCop = (val) => {
  const v = Math.round(Number(val || 0));
  return `$${v.toLocaleString('es-CO')} COP`;
};

const CURSO_HEX_BY_ID = {
  A: '#059669',
  B: '#0D9488',
  C: '#0284C7',
  D: '#2563EB',
  E: '#4F46E5',
  F: '#7C3AED',
  G: '#DB2777',
  H: '#EA580C',
  I: '#D97706',
  J: '#0891B2',
};

const TW_BG_TO_HEX = {
  'bg-emerald-600': '#059669',
  'bg-emerald-500': '#10B981',
  'bg-teal-600': '#0D9488',
  'bg-teal-500': '#14B8A6',
  'bg-cyan-600': '#0891B2',
  'bg-sky-600': '#0284C7',
  'bg-blue-600': '#2563EB',
  'bg-blue-500': '#3B82F6',
  'bg-indigo-600': '#4F46E5',
  'bg-indigo-500': '#6366F1',
  'bg-violet-600': '#7C3AED',
  'bg-purple-600': '#9333EA',
  'bg-fuchsia-600': '#C026D3',
  'bg-pink-600': '#DB2777',
  'bg-rose-600': '#E11D48',
  'bg-amber-600': '#D97706',
  'bg-orange-600': '#EA580C',
};

const resolveHexColor = (rawColor, fallbackId = '') => {
  const str = String(rawColor || '').trim();
  if (str.startsWith('#') || str.startsWith('rgb') || str.startsWith('hsl')) return str;
  if (TW_BG_TO_HEX[str]) return TW_BG_TO_HEX[str];
  const idKey = String(fallbackId || '').trim().toUpperCase();
  return CURSO_HEX_BY_ID[idKey] || '#2563EB';
};

/**
 * Iconos vectoriales clínicos SVG para demografía (reemplaza cualquier emoji).
 */
export function DemographyVectorIcon({ type, className = 'w-4 h-4' }) {
  if (type === 'hombres') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <circle cx="10" cy="14" r="5.5" stroke="currentColor" strokeWidth="2" />
        <path d="M14 10L20 4M20 4H15.5M20 4V8.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === 'mujeres') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <circle cx="12" cy="9.5" r="5.5" stroke="currentColor" strokeWidth="2" />
        <path d="M12 15V21M9 18.5H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  if (type === 'ninos') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <circle cx="12" cy="7.5" r="3.2" stroke="currentColor" strokeWidth="2" />
        <path d="M7.5 20V14.5C7.5 13.1 8.6 12 10 12H14C15.4 12 16.5 13.1 16.5 14.5V20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path d="M10 16.5H14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="7.5" r="3.2" stroke="currentColor" strokeWidth="2" />
      <path d="M8 20L9.8 12.6C10 12.2 10.4 12 10.8 12H13.2C13.6 12 14 12.2 14.2 12.6L16 20H8Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Medidor radial SVG limpio para tasas (Efectividad, Cupo Diario, Entregabilidad).
 */
export function SvgRadialGauge({
  pct = 0,
  color = '#10B981',
  trackColor = 'currentColor',
  size = 56,
  strokeWidth = 6,
  label = '',
}) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
          className="text-slate-200 dark:text-slate-700"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-700 ease-out"
        />
      </svg>
      <span className="absolute text-[10.5px] font-black text-slate-900 dark:text-white tracking-tight">
        {label || `${Math.round(clamped)}%`}
      </span>
    </div>
  );
}

/**
 * Gráfica de anillo SVG multi-segmento sin librerías pesadas.
 */
export function SvgDonutChart({
  segments = [],
  size = 112,
  thickness = 15,
  centerValue = '0',
  centerLabel = '',
}) {
  const r = (size - thickness) / 2;
  const circ = 2 * Math.PI * r;
  const active = segments.filter((s) => Number(s.value || 0) > 0);
  const total = active.reduce((acc, s) => acc + Number(s.value || 0), 0);

  let cumulative = 0;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={thickness}
          className="stroke-slate-200 dark:stroke-slate-700"
        />
        {total > 0 &&
          active.map((seg, idx) => {
            const frac = Number(seg.value) / total;
            const dash = Math.max(2, frac * circ - (active.length > 1 ? 1.5 : 0));
            const dashOffset = -cumulative * circ;
            cumulative += frac;
            return (
              <circle
                key={seg.key || idx}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={seg.color}
                strokeWidth={thickness}
                strokeDasharray={`${dash} ${circ - dash}`}
                strokeDashoffset={dashOffset}
                className="transition-all duration-700"
              >
                <title>{`${seg.label}: ${Number(seg.value).toLocaleString('es-CO')} (${(frac * 100).toFixed(1)}%)`}</title>
              </circle>
            );
          })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2 pointer-events-none">
        <span className="text-sm font-black text-slate-900 dark:text-white leading-none">
          {centerValue}
        </span>
        {centerLabel && (
          <span className="text-[9px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 leading-tight truncate max-w-[74px]">
            {centerLabel}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Contenedor interactivo para cada gráfica minimalizada del Dashboard.
 * Todo el card es clickable y dirige al módulo completo correspondiente.
 */
function AnalyticsMiniCard({
  title,
  moduleTag,
  headline,
  subheadline,
  icon: Icon,
  accentClass,
  topBorderClass = 'border-t-blue-600',
  to,
  onNavigate,
  testId,
  children,
}) {
  const cardClasses = `group text-left w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 border-t-[3px] ${topBorderClass} rounded-2xl overflow-hidden shadow-[0_3px_12px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] hover:shadow-xl hover:border-blue-500 dark:hover:border-blue-400 hover:-translate-y-0.5 transition-all duration-200 flex flex-col justify-between focus:outline-none focus:ring-2 focus:ring-blue-500/70 cursor-pointer`;
  const inner = (
    <>
      {/* Cabecera diferenciada del módulo */}
      <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 bg-slate-50/95 dark:bg-slate-800/75 border-b border-slate-200 dark:border-slate-700/90">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className={`p-2 rounded-xl border shrink-0 shadow-sm ${accentClass}`}>
            <Icon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
              {moduleTag}
            </span>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-snug truncate">
              {title}
            </h3>
          </div>
        </div>
        <span className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 shadow-sm group-hover:bg-blue-600 group-hover:text-white group-hover:border-blue-600 transition-colors shrink-0">
          Abrir
          <ArrowUpRight className="w-3 h-3" />
        </span>
      </div>

      {/* Cuerpo del módulo: indicador titular + zona gráfica enmarcada */}
      <div className="p-4 sm:p-5 flex-1 flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-black text-slate-900 dark:text-white tracking-tight">
            {headline}
          </span>
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
            {subheadline}
          </span>
        </div>

        <div className="flex-1 flex flex-col justify-center min-h-[130px] rounded-xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/95 dark:border-slate-800 p-3">
          {children}
        </div>
      </div>
    </>
  );

  if (to) {
    return (
      <Link to={to} data-testid={testId} className={cardClasses}>
        {inner}
      </Link>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      onClick={onNavigate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onNavigate?.();
        }
      }}
      className={cardClasses}
    >
      {inner}
    </div>
  );
}

/**
 * 1. Mini-Gráfica: Histograma Semanal Multicanal -> /histograma
 */
export function MiniHistogramCard({ histogramModel, histogramWeeks = [], to = '/histograma', onNavigate }) {
  const recentWeeks = histogramWeeks.slice(0, 10);
  const channels = histogramModel?.channels || [];
  const totalInt = Number(histogramModel?.totalInterventions || 0);
  const totalPac = Number(histogramModel?.totalUniquePatients || 0);

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-histogram"
      moduleTag="Histograma"
      title="Interacciones Semanales por Canal"
      headline={`${totalInt.toLocaleString('es-CO')} interv.`}
      subheadline={`${totalPac.toLocaleString('es-CO')} pac. únicos`}
      icon={CalendarRange}
      accentClass="bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800"
      topBorderClass="border-t-blue-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="space-y-2">
        <div className="grid grid-cols-[64px_1fr] items-center gap-2 text-[9px] font-bold text-slate-500 dark:text-slate-400">
          <span>Canal</span>
          <div className="grid grid-cols-10 gap-1 text-center">
            {recentWeeks.map((w) => (
              <span key={w.key} className={w.isCurrentWeek ? 'text-blue-700 dark:text-blue-400 font-black' : ''}>
                {w.code}
              </span>
            ))}
          </div>
        </div>

        {channels.map((ch) => {
          const disabled = !ch.enabled;
          return (
            <div key={ch.id} className="grid grid-cols-[64px_1fr] items-center gap-2">
              <div className="flex items-center justify-between gap-1 min-w-0">
                <span className={`text-[10.5px] font-semibold truncate ${disabled ? 'text-slate-400 dark:text-slate-500' : 'text-slate-800 dark:text-slate-200'}`}>
                  {ch.shortName}
                </span>
              </div>
              <div className="grid grid-cols-10 gap-1">
                {recentWeeks.map((w) => {
                  const cell = ch.weeks?.[w.key];
                  const cnt = Number(cell?.interventions || 0);
                  const lvl = disabled ? 0 : Math.max(0, Math.min(4, Number(cell?.impact?.level || 0)));
                  const tier = ch.tiers?.[lvl] || { bg: '#FFFFFF', border: '#CBD5E1', text: '#64748B' };
                  const cellBg = disabled ? '#E2E8F0' : lvl === 0 ? '#FFFFFF' : tier.bg;
                  const cellBorder = disabled ? '#94A3B8' : lvl === 0 ? '#CBD5E1' : tier.border;
                  return (
                    <div
                      key={`${ch.id}-${w.key}`}
                      title={`${ch.shortName} · ${w.shortLabel}: ${disabled ? 'Inactivo' : `${cnt} interv.`}`}
                      className="h-5 rounded-[4px] border flex items-center justify-center text-[8.5px] font-extrabold transition-colors"
                      style={{
                        backgroundColor: cellBg,
                        borderColor: cellBorder,
                        color: disabled ? '#64748B' : tier.text,
                      }}
                    >
                      {!disabled && cnt > 0 ? cnt : ''}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}

        <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
          <span>Ventana {recentWeeks[0]?.shortLabel || '—'} – {recentWeeks[recentWeeks.length - 1]?.shortLabel || '—'}</span>
          <span>WhatsApp en gris (inactivo)</span>
        </div>
      </div>
    </AnalyticsMiniCard>
  );
}

/**
 * 2. Mini-Gráfica: Cursos de Vida (Res. 3280) -> /reports
 */
export function MiniCursosVidaCard({ porCursoVida = [], to = '/reports', onNavigate }) {
  const sorted = [...(porCursoVida || [])];
  const totalCenso = sorted.reduce((acc, c) => acc + Number(c.totalCenso || 0), 0);
  const totalInterv = sorted.reduce(
    (acc, c) => acc + Number(c.call || 0) + Number(c.sms || 0) + Number(c.email || 0) + Number(c.whatsapp || 0),
    0
  );

  const segments = sorted.map((c) => ({
    key: c.id,
    label: `${c.id}. ${c.nombre}`,
    value: Number(c.totalCenso || 0),
    color: resolveHexColor(c.color, c.id),
  }));

  const topVisible = [...sorted]
    .sort((a, b) => Number(b.totalCenso || 0) - Number(a.totalCenso || 0))
    .slice(0, 5);

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-cursos"
      moduleTag="Reportes Hospital"
      title="Distribución por Cursos de Vida"
      headline={`${formatCompactNumber(totalCenso)} afiliados`}
      subheadline={`${totalInterv.toLocaleString('es-CO')} interv. multicanal`}
      icon={PieChart}
      accentClass="bg-indigo-50 text-indigo-700 border-indigo-300 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800"
      topBorderClass="border-t-indigo-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="flex items-center gap-4">
        <SvgDonutChart
          segments={segments}
          size={104}
          thickness={14}
          centerValue={formatCompactNumber(totalCenso)}
          centerLabel="7 Rutas A–G"
        />
        <div className="flex-1 min-w-0 space-y-1.5">
          {topVisible.map((c) => {
            const pct = totalCenso > 0 ? ((Number(c.totalCenso || 0) / totalCenso) * 100).toFixed(0) : '0';
            const evs = Number(c.call || 0) + Number(c.sms || 0) + Number(c.email || 0);
            const hex = resolveHexColor(c.color, c.id);
            return (
              <div key={c.id} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="inline-flex items-center gap-1.5 truncate text-slate-700 dark:text-slate-200 font-semibold">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/10" style={{ backgroundColor: hex }} />
                    <span className="truncate">{c.id}. {c.nombre}</span>
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white shrink-0">
                    {formatCompactNumber(c.totalCenso)}
                    {evs > 0 ? <span className="text-blue-600 dark:text-blue-400 font-semibold"> · {evs}</span> : null}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${Math.max(Number(c.totalCenso) > 0 ? 4 : 0, Number(pct))}%`, backgroundColor: hex }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </AnalyticsMiniCard>
  );
}

/**
 * 3. Mini-Gráfica: Grupos de Riesgo Priorizados -> /demanda-resolucion
 */
export function MiniRiskGroupsCard({ porGrupoRiesgo = [], to = '/demanda-resolucion', onNavigate }) {
  const RISK_COLORS = ['#DC2626', '#EA580C', '#D97706', '#0D9488', '#2563EB', '#7C3AED'];
  const ranked = [...(porGrupoRiesgo || [])]
    .map((r) => ({
      ...r,
      totalEvents: Number(r.call || 0) + Number(r.sms || 0) + Number(r.email || 0) + Number(r.whatsapp || 0),
    }))
    .sort((a, b) => Number(b.totalCenso || 0) - Number(a.totalCenso || 0) || b.totalEvents - a.totalEvents);

  const activeCount = ranked.filter((r) => Number(r.totalCenso || 0) > 0 || r.totalEvents > 0).length;
  const top5 = ranked.slice(0, 5);
  const maxVal = Math.max(1, ...top5.map((r) => Math.max(Number(r.totalCenso || 0), r.totalEvents)));

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-risks"
      moduleTag="Demanda Res. 3280"
      title="Grupos de Riesgo Priorizados"
      headline={`${activeCount} / ${Math.max(ranked.length, 11)} activos`}
      subheadline="Cohortes clínicas P1–P5"
      icon={ShieldAlert}
      accentClass="bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800"
      topBorderClass="border-t-rose-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="space-y-2">
        {top5.map((rg, idx) => {
          const val = Number(rg.totalCenso || 0);
          const pct = Math.max(val > 0 ? 6 : 0, Math.round((val / maxVal) * 100));
          const barColor = RISK_COLORS[idx % RISK_COLORS.length];
          return (
            <div key={rg.id || idx} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="truncate font-semibold text-slate-700 dark:text-slate-200">
                  {rg.titulo || rg.nombre || `Grupo ${rg.id}`}
                </span>
                <span className="font-bold text-slate-900 dark:text-white shrink-0">
                  {formatCompactNumber(val)}
                  {rg.totalEvents > 0 && (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold"> ({rg.totalEvents} int.)</span>
                  )}
                </span>
              </div>
              <svg viewBox="0 0 200 6" className="w-full h-1.5 overflow-visible" preserveAspectRatio="none">
                <rect x="0" y="0" width="200" height="6" rx="3" className="fill-slate-200 dark:fill-slate-800" />
                <rect x="0" y="0" width={pct * 2} height="6" rx="3" fill={barColor} />
              </svg>
            </div>
          );
        })}
      </div>
    </AnalyticsMiniCard>
  );
}

/**
 * 4. Mini-Gráfica: Cronograma Anual y Tandas Res. 3280 -> /cronograma
 */
export function MiniCronogramaCard({ cronogramaSummary, quotaStatus, to = '/cronograma', onNavigate }) {
  const curMonthIdx = new Date().getMonth(); // 0..11
  const monthlyTotals = Array(12).fill(0);
  const cursosMatrix = cronogramaSummary?.cursos_matrix || {};
  Object.values(cursosMatrix).forEach((arr) => {
    if (!Array.isArray(arr)) return;
    for (let m = 0; m < 12; m++) {
      monthlyTotals[m] += Number(arr[m] || 0);
    }
  });

  const maxM = Math.max(1, ...monthlyTotals);
  const totalEligible = Number(cronogramaSummary?.total_eligible_year || 0);
  const dailyCap = Number(quotaStatus?.daily_cap || 500);
  const usedToday = Number(quotaStatus?.used_today || 0);
  const remaining = Math.max(0, Number(quotaStatus?.remaining_today ?? dailyCap - usedToday));

  // SVG bar chart geometry
  const W = 280;
  const H = 82;
  const barW = 15;
  const gap = (W - barW * 12) / 11;

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-cronograma"
      moduleTag="Cronograma Res. 3280"
      title="Programación Anual y Tandas de Voz"
      headline={`${formatCompactNumber(totalEligible)} elegibles`}
      subheadline={`Cupo hoy: ${remaining}/${dailyCap} disp.`}
      icon={Calendar}
      accentClass="bg-teal-50 text-teal-700 border-teal-300 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800"
      topBorderClass="border-t-teal-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="space-y-2">
        <svg viewBox={`0 0 ${W} ${H + 16}`} className="w-full h-[102px]">
          <defs>
            <linearGradient id="sadiCronoActive" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0D9488" />
              <stop offset="100%" stopColor="#0F766E" />
            </linearGradient>
            <linearGradient id="sadiCronoIdle" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#3B82F6" stopOpacity="0.45" />
            </linearGradient>
          </defs>
          <line x1="0" y1={H} x2={W} y2={H} className="stroke-slate-300 dark:stroke-slate-700" strokeWidth="1.2" />
          {monthlyTotals.map((val, idx) => {
            const x = idx * (barW + gap);
            const h = val > 0 ? Math.max(6, Math.round((val / maxM) * (H - 12))) : 3;
            const y = H - h;
            const isCur = idx === curMonthIdx;
            return (
              <g key={MONTHS_SHORT[idx]}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx="3.5"
                  fill={val === 0 ? '#CBD5E1' : isCur ? 'url(#sadiCronoActive)' : 'url(#sadiCronoIdle)'}
                >
                  <title>{`${MONTHS_SHORT[idx]}: ${val.toLocaleString('es-CO')} pacientes programados`}</title>
                </rect>
                <text
                  x={x + barW / 2}
                  y={H + 12}
                  textAnchor="middle"
                  className={`text-[8px] font-bold ${
                    isCur ? 'fill-teal-700 dark:fill-teal-300' : 'fill-slate-500 dark:fill-slate-400'
                  }`}
                >
                  {MONTHS_SHORT[idx].slice(0, 1)}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between text-[10px] text-slate-600 dark:text-slate-400">
          <span>Mes actual: <strong className="text-teal-700 dark:text-teal-300">{MONTHS_SHORT[curMonthIdx]} ({monthlyTotals[curMonthIdx].toLocaleString('es-CO')})</strong></span>
          <span>20 tandas · 08:00–18:00</span>
        </div>
      </div>
    </AnalyticsMiniCard>
  );
}

/**
 * 5. Mini-Gráfica: Mapa Geográfico de Campañas -> /mapa-campanas
 */
export function MiniGeoMapCard({ geoClusters = [], to = '/mapa-campanas', onNavigate }) {
  const clusters = Array.isArray(geoClusters) ? geoClusters : [];
  const totalGeo = clusters.reduce((acc, c) => acc + Number(c.patient_count || 0), 0);
  const urbanaCount = clusters
    .filter((c) => String(c.zona || '').toLowerCase().startsWith('urban'))
    .reduce((acc, c) => acc + Number(c.patient_count || 0), 0);
  const ruralCount = Math.max(0, totalGeo - urbanaCount);
  const urbanaPct = totalGeo > 0 ? Math.round((urbanaCount / totalGeo) * 100) : 100;

  // Agrupar por macro_zone/comuna y ordenar top 4
  const zoneTotals = new Map();
  for (const c of clusters) {
    const k = String(c.macro_zone || c.comuna || c.corregimiento || c.city || 'Zona Urbana').trim();
    zoneTotals.set(k, (zoneTotals.get(k) || 0) + Number(c.patient_count || 0));
  }
  const topZones = Array.from(zoneTotals.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);

  const cityLabel = clusters[0]?.city || 'Santiago de Cali';
  const maxZone = Math.max(1, topZones[0]?.count || 1);

  // Coordenadas estilizadas dentro del perímetro municipal SVG para nodos top
  const nodePositions = [
    { cx: 56, cy: 36 },
    { cx: 38, cy: 52 },
    { cx: 68, cy: 58 },
    { cx: 46, cy: 74 },
  ];

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-map"
      moduleTag="Mapa de Campañas"
      title="Cobertura Geográfica Municipal"
      headline={cityLabel}
      subheadline={`${zoneTotals.size || 1} zonas · ${urbanaPct}% urbana`}
      icon={MapPin}
      accentClass="bg-cyan-50 text-cyan-700 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-800"
      topBorderClass="border-t-cyan-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="flex items-center gap-3.5">
        {/* Silueta estilizada SVG del perímetro municipal con nodos de densidad reales */}
        <svg viewBox="0 0 100 100" className="w-[96px] h-[96px] shrink-0 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 shadow-sm p-1">
          <path
            d="M42 10 L62 14 L78 26 L84 46 L76 70 L60 86 L40 90 L24 78 L18 54 L26 28 Z"
            className="fill-cyan-500/15 stroke-cyan-600/70 dark:fill-cyan-400/15 dark:stroke-cyan-400/70"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          {topZones.map((z, i) => {
            const pos = nodePositions[i] || { cx: 50, cy: 50 };
            const r = 5 + Math.round((z.count / maxZone) * 7);
            return (
              <g key={z.name}>
                <circle cx={pos.cx} cy={pos.cy} r={r + 3} fill="#0891B2" fillOpacity="0.18" />
                <circle cx={pos.cx} cy={pos.cy} r={r} fill="#0891B2" fillOpacity="0.78">
                  <title>{`${z.name}: ${z.count.toLocaleString('es-CO')} pacientes`}</title>
                </circle>
              </g>
            );
          })}
        </svg>

        <div className="flex-1 min-w-0 space-y-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-bold">
              <span className="text-cyan-700 dark:text-cyan-300">Urbana {urbanaPct}%</span>
              <span className="text-amber-700 dark:text-amber-300">Rural {100 - urbanaPct}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-amber-400/70 overflow-hidden flex">
              <div className="h-full bg-cyan-600 transition-all duration-500" style={{ width: `${urbanaPct}%` }} />
            </div>
          </div>

          <div className="space-y-1">
            {topZones.slice(0, 3).map((z) => (
              <div key={z.name} className="flex items-center justify-between text-[10.5px] gap-2">
                <span className="truncate text-slate-600 dark:text-slate-300 font-medium">{z.name}</span>
                <span className="font-bold text-slate-900 dark:text-white shrink-0">
                  {formatCompactNumber(z.count)}
                </span>
              </div>
            ))}
            {topZones.length === 0 && (
              <span className="text-[10.5px] text-slate-400">Georreferenciación activa en el mapa</span>
            )}
          </div>
        </div>
      </div>
    </AnalyticsMiniCard>
  );
}

/**
 * 6. Mini-Gráfica: Facturación, Entregabilidad y Ahorro Anti-Buzón -> /billing
 */
export function MiniBillingCard({ billingData, to = '/billing', onNavigate }) {
  const tot = billingData?.totales || {};
  const totalFacturado = Number(tot.totalFacturado || 0);
  const ahorroBuzon = Number(tot.ahorroAntiBuzonCop || 0);
  const tasaExito = Number(tot.tasaExitoGlobalPct ?? 0);

  const items = [
    { label: 'Llamadas IA', count: Number(tot.totalLlamadasExitosas || 0), color: '#0D9488' },
    { label: 'SMS GSM', count: Number(tot.totalSmsExitosos || 0), color: '#EA580C' },
    { label: 'E-Mail', count: Number(tot.totalEmailExitosos || 0), color: '#6366F1' },
  ];
  const maxCnt = Math.max(1, ...items.map((i) => i.count));

  return (
    <AnalyticsMiniCard
      testId="dashboard-mini-billing"
      moduleTag="Facturación y RIPS"
      title={`Consumo Facturable (${billingData?.mesNombre || 'Mes actual'})`}
      headline={formatCop(totalFacturado)}
      subheadline={`CUPS 890201 · ${tasaExito.toFixed(1)}% éxito`}
      icon={Receipt}
      accentClass="bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
      topBorderClass="border-t-emerald-600"
      to={to}
      onNavigate={onNavigate}
    >
      <div className="space-y-2.5">
        <div className="space-y-1.5">
          {items.map((it) => {
            const w = it.count > 0 ? Math.max(8, Math.round((it.count / maxCnt) * 100)) : 0;
            return (
              <div key={it.label} className="grid grid-cols-[76px_1fr_32px] items-center gap-2 text-[10.5px]">
                <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">{it.label}</span>
                <div className="h-2 rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full transition-all duration-500" style={{ width: `${w}%`, backgroundColor: it.color }} />
                </div>
                <span className="text-right font-bold text-slate-900 dark:text-white">{it.count}</span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-[10px]">
          <span className="text-slate-600 dark:text-slate-400">
            Buzones cortados ($0 COP): <strong className="text-slate-900 dark:text-slate-200">{Number(tot.totalBuzonesCortados || 0)}</strong>
          </span>
          <span className="font-bold text-emerald-700 dark:text-emerald-400">
            Ahorro: {formatCop(ahorroBuzon)}
          </span>
        </div>
      </div>
    </AnalyticsMiniCard>
  );
}
