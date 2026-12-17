// ==============================================================================
// ExcelCronogramaTable.jsx
// Replica visual y estructural EXACTA de la hoja "Cronograma" de
// documents/Tablero_SADI_Campanas.xlsx:
//   - Cabecera superior con título (#1F3A5F), subtítulo (#5A6B7B) y Leyenda de
//     los 6 canales con sus colores exactos.
//   - Fila de fechas lunes verticales (90°) en teal #0F7C8C (dd-mmm).
//   - Fila de encabezados en azul marino #1F3A5F:
//       ID | Campaña / Actividad / Curso de vida | Canal | Curso de vida | Inicio | Fin | Duración (días) | S1..S51
//   - Soporta modo estándar (1 canal por fila: Campañas o Resolución 3280) y
//     modo consolidado (ítems = Cursos de Vida con barras segmentadas por color
//     de canal + expansión a subfilas por Canal y Grupo de Riesgo).
// ==============================================================================

import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { CHANNEL_AVAILABILITY } from '@/lib/sadiCore';
import { EXCEL_CHANNELS, EXCEL_PALETTE, formatChannelUiLabel } from '@/services/sadiExcelTemplateConfig';

function hexWithAlpha(hex, alpha = 1) {
  if (!hex || alpha >= 1) return hex;
  const clean = String(hex).replace('#', '').trim();
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildFullCellMultiChannelBg(channels = []) {
  if (!channels.length) return undefined;
  if (channels.length === 1) {
    const ch = channels[0];
    return hexWithAlpha(ch.color, ch.interventions > 0 ? 1 : 0.8);
  }
  const step = 100 / channels.length;
  const stops = channels.map((ch, idx) => {
    const color = hexWithAlpha(ch.color, ch.interventions > 0 ? 1 : 0.8);
    const start = (idx * step).toFixed(3);
    const end = ((idx + 1) * step).toFixed(3);
    return `${color} ${start}%, ${color} ${end}%`;
  });
  return `linear-gradient(to bottom, ${stops.join(', ')})`;
}

export default function ExcelCronogramaTable({
  id,
  title,
  subtitle,
  itemColumnLabel = 'Campaña',
  secondaryColumnLabel = 'Curso de vida',
  mode = 'standard', // 'standard' | 'consolidated'
  rows = [],
  weeks = [],
  loading = false,
  emptyMessage = 'Sin actividades registradas en esta ventana semanal.',
  onCellEnter,
  onCellMove,
  onCellLeave,
  accentBadge = null,
}) {
  const [expandedCourses, setExpandedCourses] = useState(() => ({}));

  const toggleCourse = (cursoKey) => {
    setExpandedCourses((prev) => ({ ...prev, [cursoKey]: !prev[cursoKey] }));
  };

  const expandAll = () => {
    const anyOpen = Object.values(expandedCourses).some(Boolean);
    if (anyOpen) {
      setExpandedCourses({});
    } else {
      const next = {};
      rows.forEach((r) => {
        if (r.cursoKey) next[r.cursoKey] = true;
      });
      setExpandedCourses(next);
    }
  };

  const totalUniqueEvents = rows.reduce((s, r) => s + Number(r.totalInterventions || 0), 0);

  return (
    <section
      id={id}
      className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden"
    >
      {/* Fila 1-3 del Excel: Título, subtítulo y Leyenda de canales con colores exactos */}
      <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5 bg-white dark:bg-slate-900">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                className="text-base sm:text-lg font-extrabold tracking-tight dark:text-white"
                style={{ color: undefined }}
              >
                <span className="text-[#1F3A5F] dark:text-sky-200">{title}</span>
              </h2>
              {accentBadge && (
                <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold border bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
                  {accentBadge}
                </span>
              )}
            </div>
            <p className="text-xs text-[#5A6B7B] dark:text-slate-400 mt-0.5">
              {subtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-[#EAF2F8] dark:bg-slate-800 text-[#1F3A5F] dark:text-sky-200 border border-slate-200/80 dark:border-slate-700">
              {rows.length} {mode === 'consolidated' ? 'cursos de vida' : 'ítems'}
              {totalUniqueEvents > 0 ? ` · ${totalUniqueEvents.toLocaleString('es-CO')} int. reales` : ''}
            </span>
            {mode === 'consolidated' && rows.length > 0 && (
              <button
                type="button"
                onClick={expandAll}
                className="text-[11px] font-bold px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
              >
                {Object.values(expandedCourses).some(Boolean) ? 'Contraer desglose' : 'Expandir canales y riesgos'}
              </button>
            )}
          </div>
        </div>

        {/* Leyenda exacta (Fila 3 de la hoja Cronograma) */}
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pt-1 text-[11px]">
          <span className="font-bold text-[#1F3A5F] dark:text-slate-300">Leyenda:</span>
          {EXCEL_CHANNELS.map((ch) => {
            const isWaDisabled = ch.key === 'whatsapp' && CHANNEL_AVAILABILITY.whatsapp === false;
            return (
              <span
                key={ch.key}
                className={`inline-flex items-center gap-1.5 font-semibold ${
                  isWaDisabled
                    ? 'text-slate-400 dark:text-slate-500'
                    : 'text-slate-700 dark:text-slate-200'
                }`}
                title={isWaDisabled ? 'Canal WhatsApp aún pendiente de habilitación en SADI' : formatChannelUiLabel(ch.label)}
              >
                <span
                  className="w-3.5 h-3 rounded-[2px] border border-black/15 shrink-0 inline-block"
                  style={{ backgroundColor: ch.color, opacity: isWaDisabled ? 0.45 : 1 }}
                />
                <span>{formatChannelUiLabel(ch.label)}</span>
                {isWaDisabled && (
                  <Lock className="w-2.5 h-2.5 text-slate-400 inline" />
                )}
              </span>
            );
          })}
        </div>
      </div>

      {/* Tabla estilo hoja Cronograma con columnas fijas a la izquierda y scroll S1..S51 */}
      <div className="w-full overflow-x-auto">
        <table className="border-collapse w-max min-w-full text-[11px]">
          <thead>
            {/* Fila 4-5 del Excel: "Semana que inicia el lunes:" + Fechas verticales en teal #0F7C8C */}
            <tr>
              <th
                colSpan={7}
                className="sticky left-0 z-20 bg-slate-50 dark:bg-slate-900 border-b border-r-2 border-slate-300 dark:border-slate-700 px-3 py-1.5 text-right text-[10.5px] font-semibold italic text-[#5A6B7B] dark:text-slate-400 align-bottom"
              >
                Semana que inicia el lunes →
              </th>
              {weeks.map((w) => (
                <th
                  key={`mon-${w.key}`}
                  className="border-b border-r border-white/25 p-0 text-center align-middle select-none"
                  style={{
                    backgroundColor: w.isCurrentWeek ? EXCEL_PALETTE.CUTOFF_HDR : EXCEL_PALETTE.TEAL,
                    color: EXCEL_PALETTE.WHITE,
                    width: 28,
                    minWidth: 28,
                    height: 54,
                  }}
                  title={`${w.code}: Lunes ${w.ddMmm} (${w.rangeLabel})${w.isCurrentWeek ? ' · Semana actual' : ''}`}
                >
                  <div
                    className="mx-auto flex items-center justify-center text-[9.5px] font-bold tracking-tight whitespace-nowrap"
                    style={{
                      writingMode: 'vertical-rl',
                      transform: 'rotate(180deg)',
                      lineHeight: 1,
                    }}
                  >
                    {w.ddMmm}
                  </div>
                </th>
              ))}
            </tr>

            {/* Fila 6 del Excel: Cabeceras azul marino #1F3A5F + S1..S51 */}
            <tr>
              <th
                className="sticky left-0 z-20 px-2 py-2 text-center font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 62, minWidth: 62 }}
              >
                ID
              </th>
              <th
                className="sticky left-[62px] z-20 px-2.5 py-2 text-left font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 250, minWidth: 250 }}
              >
                {itemColumnLabel}
              </th>
              <th
                className="sticky left-[312px] z-20 px-2.5 py-2 text-left font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 158, minWidth: 158 }}
              >
                {mode === 'consolidated' ? 'Canales' : 'Canal'}
              </th>
              <th
                className="sticky left-[470px] z-20 px-2.5 py-2 text-left font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 155, minWidth: 155 }}
              >
                {secondaryColumnLabel}
              </th>
              <th
                className="sticky left-[625px] z-20 px-1.5 py-2 text-center font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 76, minWidth: 76 }}
              >
                Inicio
              </th>
              <th
                className="sticky left-[701px] z-20 px-1.5 py-2 text-center font-bold text-white border-r border-white/20"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 76, minWidth: 76 }}
              >
                Fin
              </th>
              <th
                className="sticky left-[777px] z-20 px-1.5 py-2 text-center font-bold text-white border-r-2 border-slate-400"
                style={{ backgroundColor: EXCEL_PALETTE.NAVY, width: 64, minWidth: 64 }}
              >
                Dur. (días)
              </th>

              {weeks.map((w) => (
                <th
                  key={`wk-${w.key}`}
                  className="py-2 px-0.5 text-center text-[9.5px] font-bold text-white border-r border-white/20 select-none"
                  style={{
                    backgroundColor: w.isCurrentWeek ? EXCEL_PALETTE.CUTOFF_HDR : EXCEL_PALETTE.NAVY,
                    width: 28,
                    minWidth: 28,
                  }}
                  title={`${w.code} · ${w.rangeLabel}`}
                >
                  {w.code}
                </th>
              ))}
            </tr>
          </thead>

          <tbody onMouseLeave={onCellLeave}>
            {loading ? (
              <tr>
                <td colSpan={7 + weeks.length} className="py-10 text-center text-xs text-slate-400">
                  Cargando datos reales desde BD SADI...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7 + weeks.length} className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  {emptyMessage}
                </td>
              </tr>
            ) : mode === 'standard' ? (
              rows.map((r, rIdx) => {
                const rowBg = rIdx % 2 === 1 ? 'bg-slate-50/75 dark:bg-slate-900/70' : 'bg-white dark:bg-slate-900';
                const stickyBg = rIdx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-900' : 'bg-white dark:bg-slate-900';
                return (
                  <tr
                    key={`${r.id}-${rIdx}`}
                    className={`h-px ${rowBg} hover:bg-sky-50/60 dark:hover:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 transition-colors`}
                  >
                    <td className={`sticky left-0 z-10 px-2 py-1.5 text-center font-extrabold text-[#1F3A5F] dark:text-sky-300 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                      {r.id}
                    </td>
                    <td className={`sticky left-[62px] z-10 px-2.5 py-1.5 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span
                          className="font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[195px]"
                          title={r.name}
                        >
                          {r.name}
                        </span>
                        {r.badge && (
                          <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                            r.isPlannedRoute
                              ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
                              : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          }`}>
                            {r.badge}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className={`sticky left-[312px] z-10 px-2.5 py-1.5 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`} onMouseEnter={onCellLeave}>
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 truncate max-w-[144px]" title={formatChannelUiLabel(r.channel)}>
                        <span
                          className="w-2.5 h-2.5 rounded-[2px] shrink-0"
                          style={{ backgroundColor: r.channelColor }}
                        />
                        <span className="truncate">{formatChannelUiLabel(r.channel)}</span>
                      </span>
                    </td>
                    <td className={`sticky left-[470px] z-10 px-2.5 py-1.5 text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 truncate max-w-[155px] ${stickyBg}`} title={r.cursoVida}>
                      {r.cursoVida}
                    </td>
                    <td className={`sticky left-[625px] z-10 px-1.5 py-1.5 text-center font-mono text-[10px] text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                      {r.startLabel}
                    </td>
                    <td className={`sticky left-[701px] z-10 px-1.5 py-1.5 text-center font-mono text-[10px] text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                      {r.endLabel}
                    </td>
                    <td className={`sticky left-[777px] z-10 px-1.5 py-1.5 text-center font-bold text-slate-800 dark:text-slate-200 border-r-2 border-slate-300 dark:border-slate-700 ${stickyBg}`} onMouseEnter={onCellLeave}>
                      {r.durationDays}
                    </td>

                    {weeks.map((w) => {
                      const wc = r.weekCells?.[w.key] || null;
                      const active = Boolean(wc?.active);
                      const count = Number(wc?.interventions || 0);
                      const cellBg = active
                        ? hexWithAlpha(r.channelColor, r.isPlannedRoute && count === 0 ? 0.78 : 1)
                        : w.isCurrentWeek
                          ? 'rgba(255, 227, 199, 0.45)'
                          : undefined;
                      const payload = {
                        mode: 'standard',
                        row: r,
                        week: w,
                        cell: wc,
                      };
                      return (
                        <td
                          key={`${r.id}-${w.key}`}
                          className={`p-0 h-full border-r ${
                            active
                              ? 'border-white/30 cursor-pointer hover:brightness-110 transition-[filter]'
                              : 'border-slate-200/70 dark:border-slate-800 hover:bg-sky-100/60 dark:hover:bg-slate-800/80'
                          } text-center align-middle select-none`}
                          style={{ backgroundColor: cellBg }}
                          onMouseEnter={(e) => onCellEnter?.(e, payload)}
                          onMouseMove={(e) => onCellMove?.(e, payload)}
                          onMouseLeave={onCellLeave}
                        >
                          {active && count > 0 ? (
                            <div className="w-full h-full min-h-[28px] flex items-center justify-center text-[9.5px] font-extrabold text-white leading-none">
                              {count}
                            </div>
                          ) : (
                            <div className="w-full h-full min-h-[28px]" />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            ) : (
              /* MODO CONSOLIDADO: Ítems = Cursos de Vida + canales diferenciados por color */
              rows.map((cv, cIdx) => {
                const isOpen = Boolean(expandedCourses[cv.cursoKey]);
                const stickyBg = cIdx % 2 === 1 ? 'bg-[#F8FAFC] dark:bg-slate-900' : 'bg-white dark:bg-slate-900';
                return (
                  <React.Fragment key={cv.cursoKey}>
                    <tr
                      className={`h-px ${stickyBg} hover:bg-sky-50/60 dark:hover:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 transition-colors`}
                    >
                      <td className={`sticky left-0 z-10 px-2 py-2 text-center border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        <span
                          className="inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[10px] font-black text-white"
                          style={{ backgroundColor: cv.colorHex }}
                        >
                          {cv.id}
                        </span>
                      </td>
                      <td className={`sticky left-[62px] z-10 px-2 py-2 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        <button
                          type="button"
                          onClick={() => toggleCourse(cv.cursoKey)}
                          className="w-full flex items-center gap-1.5 text-left group"
                          title="Clic para desplegar subfilas por canal y grupos de riesgo"
                        >
                          <span className="text-slate-400 group-hover:text-[#1F3A5F] dark:group-hover:text-sky-300 shrink-0">
                            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </span>
                          <div className="min-w-0">
                            <div className="font-extrabold text-[#1F3A5F] dark:text-white truncate max-w-[215px]">
                              {cv.letra}. {cv.name}
                            </div>
                            <div className="text-[9.5px] text-slate-500 dark:text-slate-400 truncate">
                              {cv.censoReal > 0 ? `Censo: ${cv.censoReal.toLocaleString('es-CO')} · ` : ''}
                              {cv.campaignCount} camp. · {cv.resolutionCount} Res. 3280
                            </div>
                          </div>
                        </button>
                      </td>
                      <td className={`sticky left-[312px] z-10 px-2 py-2 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        <div className="flex flex-wrap items-center gap-1">
                          {cv.activeChannels.length > 0 ? (
                            cv.activeChannels.map((ch) => (
                              <span
                                key={ch.key}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold text-white"
                                style={{ backgroundColor: ch.color }}
                                title={ch.label}
                              >
                                {ch.shortLabel}
                              </span>
                            ))
                          ) : (
                            <span className="text-[10px] text-slate-400">Sin canal</span>
                          )}
                        </div>
                      </td>
                      <td className={`sticky left-[470px] z-10 px-2.5 py-2 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800 text-[10px] font-extrabold">
                            {cv.uniquePatients} pac.
                          </span>
                          <span className="text-[10.5px] font-extrabold text-slate-800 dark:text-slate-200">
                            {cv.totalInterventions} int.
                          </span>
                        </div>
                      </td>
                      <td className={`sticky left-[625px] z-10 px-1.5 py-2 text-center font-mono text-[10px] text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        {cv.startLabel}
                      </td>
                      <td className={`sticky left-[701px] z-10 px-1.5 py-2 text-center font-mono text-[10px] text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 ${stickyBg}`}>
                        {cv.endLabel}
                      </td>
                      <td className={`sticky left-[777px] z-10 px-1.5 py-2 text-center font-bold text-slate-800 dark:text-slate-200 border-r-2 border-slate-300 dark:border-slate-700 ${stickyBg}`} onMouseEnter={onCellLeave}>
                        {cv.durationDays || '—'}
                      </td>

                      {/* Celda semanal multi-canal: llena el 100% del recuadro contenedor con los colores Excel */}
                      {weeks.map((w) => {
                        const wc = cv.weekCells?.[w.key] || { channels: [], byRiesgo: [], interventions: 0, uniquePatients: 0 };
                        const activeChs = wc?.channels || [];
                        const hasChs = activeChs.length > 0;
                        const multiBg = buildFullCellMultiChannelBg(activeChs);
                        const payload = {
                          mode: 'consolidated',
                          course: cv,
                          week: w,
                          cell: wc,
                        };
                        return (
                          <td
                            key={`${cv.cursoKey}-${w.key}`}
                            className={`p-0 h-full border-r ${
                              hasChs
                                ? 'border-white/30 cursor-pointer hover:brightness-110 transition-[filter]'
                                : 'border-slate-200/70 dark:border-slate-800 hover:bg-sky-100/60 dark:hover:bg-slate-800/80'
                            } align-middle select-none`}
                            style={{
                              background: hasChs
                                ? multiBg
                                : w.isCurrentWeek
                                  ? 'rgba(255, 227, 199, 0.45)'
                                  : undefined,
                            }}
                            onMouseEnter={(e) => onCellEnter?.(e, payload)}
                            onMouseMove={(e) => onCellMove?.(e, payload)}
                            onMouseLeave={onCellLeave}
                          >
                            {hasChs ? (
                              <div className="h-full w-full min-h-[34px] flex flex-col justify-stretch">
                                {activeChs.map((chSeg) => (
                                  <div
                                    key={chSeg.key}
                                    className="flex-1 w-full flex items-center justify-center text-[8.5px] font-black text-white leading-none"
                                  >
                                    {activeChs.length <= 2 && chSeg.interventions > 0 ? chSeg.interventions : ''}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="h-full w-full min-h-[34px]" />
                            )}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Subfilas expandidas: 1) Por Canal (barras de color del canal) + 2) Grupos de Riesgo */}
                    {isOpen && (
                      <>
                        {(cv.channelSubRows || []).map((sc) => (
                          <tr
                            key={`${cv.cursoKey}-ch-${sc.channelKey}`}
                            className="h-px bg-slate-50/90 dark:bg-slate-800/40 border-b border-slate-200/60 dark:border-slate-800 text-[10.5px]"
                          >
                            <td className="sticky left-0 z-10 px-2 py-1 text-center font-bold text-slate-400 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                              {sc.id}
                            </td>
                            <td className="sticky left-[62px] z-10 pl-7 pr-2 py-1 font-semibold text-slate-700 dark:text-slate-200 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 truncate max-w-[250px]">
                              ↳ Canal: {sc.name}
                            </td>
                            <td className="sticky left-[312px] z-10 px-2.5 py-1 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300">
                                <span className="w-2.5 h-2.5 rounded-[2px]" style={{ backgroundColor: sc.channelColor }} />
                                {sc.channelShort}
                              </span>
                            </td>
                            <td className="sticky left-[470px] z-10 px-2.5 py-1 text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                              {sc.uniquePatients} pac. · <strong>{sc.totalInterventions}</strong> int.
                            </td>
                            <td className="sticky left-[625px] z-10 px-1.5 py-1 text-center font-mono text-[9.5px] text-slate-500 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                              {sc.startLabel}
                            </td>
                            <td className="sticky left-[701px] z-10 px-1.5 py-1 text-center font-mono text-[9.5px] text-slate-500 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                              {sc.endLabel}
                            </td>
                            <td className="sticky left-[777px] z-10 px-1.5 py-1 text-center font-semibold text-slate-600 dark:text-slate-300 border-r-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" onMouseEnter={onCellLeave}>
                              {sc.durationDays || '—'}
                            </td>
                            {weeks.map((w) => {
                              const wc = sc.weekCells?.[w.key];
                              const active = Boolean(wc?.active);
                              const cellBg = active
                                ? hexWithAlpha(sc.channelColor, wc.planned ? 0.68 : 1)
                                : w.isCurrentWeek
                                  ? 'rgba(255, 227, 199, 0.35)'
                                  : undefined;
                              const subPayload = {
                                mode: 'consolidated',
                                course: cv,
                                subLabel: `Canal: ${formatChannelUiLabel(sc.name)}`,
                                week: w,
                                cell: {
                                  channels: active
                                    ? [{
                                        key: sc.channelKey,
                                        label: formatChannelUiLabel(sc.name),
                                        color: sc.channelColor,
                                        interventions: Number(wc?.interventions || 0),
                                        uniquePatients: Number(wc?.uniquePatients || 0),
                                        plannedCampaign: wc?.planned ? 1 : 0,
                                        plannedResolution: 0,
                                      }]
                                    : [],
                                  byRiesgo: [],
                                },
                              };
                              return (
                                <td
                                  key={`${cv.cursoKey}-${sc.channelKey}-${w.key}`}
                                  className={`p-0 h-full border-r ${
                                    active
                                      ? 'border-white/30 cursor-pointer hover:brightness-110'
                                      : 'border-slate-200/60 dark:border-slate-800 hover:bg-sky-100/60 dark:hover:bg-slate-800/80'
                                  } text-center align-middle select-none`}
                                  style={{ backgroundColor: cellBg }}
                                  onMouseEnter={(e) => onCellEnter?.(e, subPayload)}
                                  onMouseMove={(e) => onCellMove?.(e, subPayload)}
                                  onMouseLeave={onCellLeave}
                                >
                                  {active && wc.interventions > 0 ? (
                                    <div className="w-full h-full min-h-[24px] flex items-center justify-center text-[8.5px] font-bold text-white leading-none">
                                      {wc.interventions}
                                    </div>
                                  ) : (
                                    <div className="w-full h-full min-h-[24px]" />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}

                        {(cv.riskSubRows || []).map((sr) => (
                          <tr
                            key={`${cv.cursoKey}-rg-${sr.id}`}
                            className="h-px bg-amber-50/40 dark:bg-amber-950/15 border-b border-slate-200/50 dark:border-slate-800 text-[10px]"
                          >
                            <td className="sticky left-0 z-10 px-2 py-1 text-center font-bold text-amber-700 dark:text-amber-300 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900">
                              {sr.id}
                            </td>
                            <td className="sticky left-[62px] z-10 pl-7 pr-2 py-1 font-medium text-slate-700 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900 truncate max-w-[250px]" title={sr.name}>
                              • Riesgo: {sr.name}
                            </td>
                            <td className="sticky left-[312px] z-10 px-2.5 py-1 text-slate-500 dark:text-slate-400 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900">
                              Grupo de riesgo
                            </td>
                            <td className="sticky left-[470px] z-10 px-2.5 py-1 text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900">
                              {sr.uniquePatients} pac. · <strong>{sr.totalInterventions}</strong> int.
                            </td>
                            <td className="sticky left-[625px] z-10 px-1.5 py-1 text-center font-mono text-[9.5px] text-slate-500 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900">
                              {sr.startLabel}
                            </td>
                            <td className="sticky left-[701px] z-10 px-1.5 py-1 text-center font-mono text-[9.5px] text-slate-500 border-r border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-slate-900">
                              {sr.endLabel}
                            </td>
                            <td className="sticky left-[777px] z-10 px-1.5 py-1 text-center font-semibold text-slate-600 dark:text-slate-300 border-r-2 border-slate-300 dark:border-slate-700 bg-amber-50/60 dark:bg-slate-900" onMouseEnter={onCellLeave}>
                              {sr.durationDays || '—'}
                            </td>
                            {weeks.map((w) => {
                              const rc = sr.weekCells?.[w.key];
                              const chs = rc?.channels || [];
                              const active = Boolean(rc?.active);
                              const cellBg = active
                                ? (chs[0]?.color || cv.colorHex)
                                : w.isCurrentWeek
                                  ? 'rgba(255, 227, 199, 0.35)'
                                  : undefined;
                              const riskPayload = {
                                mode: 'consolidated',
                                course: cv,
                                subLabel: `Grupo de riesgo: ${sr.name}`,
                                week: w,
                                cell: {
                                  channels: chs,
                                  byRiesgo: active
                                    ? [{ id: sr.id, nombre: sr.name, interventions: Number(rc?.interventions || 0) }]
                                    : [],
                                },
                              };
                              return (
                                <td
                                  key={`${cv.cursoKey}-rg-${sr.id}-${w.key}`}
                                  className={`p-0 h-full border-r ${
                                    active
                                      ? 'border-white/30 cursor-pointer hover:brightness-110'
                                      : 'border-slate-200/50 dark:border-slate-800 hover:bg-sky-100/60 dark:hover:bg-slate-800/80'
                                  } text-center align-middle select-none`}
                                  style={{ backgroundColor: cellBg }}
                                  onMouseEnter={(e) => onCellEnter?.(e, riskPayload)}
                                  onMouseMove={(e) => onCellMove?.(e, riskPayload)}
                                  onMouseLeave={onCellLeave}
                                >
                                  {active && rc.interventions > 0 ? (
                                    <div className="w-full h-full min-h-[24px] flex items-center justify-center text-[8.5px] font-bold text-white leading-none">
                                      {rc.interventions}
                                    </div>
                                  ) : (
                                    <div className="w-full h-full min-h-[24px]" />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
