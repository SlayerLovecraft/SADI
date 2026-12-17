// ==============================================================================
// CampaignMapBoardTable.jsx - TABLERO DE LA HOJA "Mapa de campañas" (SIN COSTOS)
//   - 4 KPI cards (Obligatorias vs Adicionales: campañas y personas/citas)
//   - Leyenda de los 6 canales + aviso de semana de corte naranja
//   - Cabecera semanal en 2 filas (Mes mmm + Lunes dd con semana de corte #E8833A)
//   - 4 secciones exactas (OBLIGATORIAS/ADICIONALES · curso de vida / grupo de riesgo)
//   - Columnas fijas: Sección | Línea | Totales de la línea | ID | Campaña |
//     Canal | Inicio | Fin | Población (data bar) + bloques semanales
// ==============================================================================

import React, { useMemo, useState } from 'react';
import {
  EXCEL_PALETTE,
  EXCEL_CHANNELS,
  formatExcelDateSlash,
  formatChannelUiLabel,
} from '@/services/sadiExcelTemplateConfig';
import { FileSpreadsheet, Search, Calendar } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function CampaignMapBoardTable({
  boardModel,
  cutoffIso,
  onCutoffChange,
  year,
  onYearChange,
  onExportExcel,
  exporting = false,
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [sectionFilter, setSectionFilter] = useState('all');

  const filteredSections = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (boardModel?.sections || [])
      .filter((sec) => sectionFilter === 'all' || sec.id === sectionFilter)
      .map((sec) => {
        if (!q) return sec;
        const rows = sec.rows.filter((r) =>
          `${r.id} ${r.nombre} ${r.canal} ${r.lineName} ${r.sectionName}`.toLowerCase().includes(q)
        );
        // Recalcular visibilidad de cabeceras de sección/línea tras filtrar
        let prevSec = '';
        let prevLine = '';
        const rebuilt = rows.map((r) => {
          const showSectionLabel = r.sectionName !== prevSec;
          const showLineLabel = r.lineName !== prevLine || showSectionLabel;
          prevSec = r.sectionName;
          prevLine = r.lineName;
          return { ...r, showSectionLabel, showLineLabel };
        });
        return { ...sec, rows: rebuilt };
      })
      .filter((sec) => sec.rows.length > 0);
  }, [boardModel, searchTerm, sectionFilter]);

  const kpis = boardModel?.kpis || {
    obligCount: 0,
    obligPop: 0,
    adicCount: 0,
    adicPop: 0,
  };
  const weeks = boardModel?.weeks || [];
  const monthSpans = boardModel?.monthSpans || [];
  const cutoffIdx = boardModel?.cutoffWeekIdx ?? -1;
  const maxPop = boardModel?.maxPop || 1;

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      {/* R1-R2: Título + Subtítulo exactos + controles */}
      <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-black tracking-tight text-[#1F3A5F] dark:text-white">
              Mapa de campañas: obligatorias y adicionales por curso de vida y grupo de riesgo
            </h2>
            <p className="text-xs text-[#5A6B7B] dark:text-slate-400 mt-0.5">
              Cada campaña aparece dos veces: agrupada por curso de vida y por grupo de riesgo. Las barras horizontales de color representan el canal de contacto semana a semana.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs">
              <Calendar className="w-3.5 h-3.5 text-[#E8833A]" />
              <span className="font-bold text-slate-600 dark:text-slate-300">Corte:</span>
              <input
                type="date"
                value={cutoffIso}
                onChange={(e) => onCutoffChange?.(e.target.value)}
                className="bg-transparent text-xs font-bold text-slate-900 dark:text-white outline-none"
              />
            </div>

            <select
              value={year}
              onChange={(e) => onYearChange?.(Number(e.target.value))}
              className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
            >
              {(() => {
                const curY = new Date().getFullYear();
                return [curY - 1, curY, curY + 1, curY + 2];
              })().map((y) => (
                <option key={y} value={y}>
                  Año {y}
                </option>
              ))}
            </select>

            <Button
              type="button"
              size="sm"
              disabled={exporting}
              onClick={onExportExcel}
              className="h-9 px-3 rounded-xl bg-[#0F7C8C] hover:bg-[#0B6270] text-white text-xs font-bold gap-1.5"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              {exporting ? 'Exportando...' : 'Descargar Excel'}
            </Button>
          </div>
        </div>

        {/* R4-R5: 4 KPI cards de cobertura y campañas (sin costos) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {[
            {
              title: 'Campañas obligatorias',
              value: kpis.obligCount.toLocaleString('es-CO'),
              hdr: EXCEL_PALETTE.NAVY,
              bg: EXCEL_PALETTE.MANDATORY_BG,
              fg: EXCEL_PALETTE.NAVY,
            },
            {
              title: 'Personas o citas en obligatorias',
              value: kpis.obligPop.toLocaleString('es-CO'),
              hdr: EXCEL_PALETTE.NAVY,
              bg: EXCEL_PALETTE.MANDATORY_BG,
              fg: EXCEL_PALETTE.NAVY,
            },
            {
              title: 'Campañas adicionales',
              value: kpis.adicCount.toLocaleString('es-CO'),
              hdr: EXCEL_PALETTE.ADDITIONAL_HDR,
              bg: EXCEL_PALETTE.ADDITIONAL_BG,
              fg: EXCEL_PALETTE.ADDITIONAL_FG,
            },
            {
              title: 'Personas o citas en adicionales',
              value: kpis.adicPop.toLocaleString('es-CO'),
              hdr: EXCEL_PALETTE.ADDITIONAL_HDR,
              bg: EXCEL_PALETTE.ADDITIONAL_BG,
              fg: EXCEL_PALETTE.ADDITIONAL_FG,
            },
          ].map((card) => (
            <div
              key={card.title}
              className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 flex flex-col"
            >
              <div
                className="px-2.5 py-1.5 text-[10px] font-extrabold text-white text-center leading-tight min-h-[32px] flex items-center justify-center"
                style={{ backgroundColor: card.hdr }}
              >
                {card.title}
              </div>
              <div
                className="px-2.5 py-2 text-center text-sm sm:text-base font-black"
                style={{ backgroundColor: card.bg, color: card.fg }}
              >
                {card.value}
              </div>
            </div>
          ))}
        </div>

        {/* R7: Leyenda de canales + aviso de semana de corte naranja + filtros */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {EXCEL_CHANNELS.map((ch) => (
              <span
                key={ch.key}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10.5px] font-bold text-white shadow-xs"
                style={{ backgroundColor: ch.color }}
              >
                {formatChannelUiLabel(ch.label)}
              </span>
            ))}
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold border"
              style={{
                backgroundColor: EXCEL_PALETTE.CUTOFF_BG,
                borderColor: EXCEL_PALETTE.CUTOFF_HDR,
                color: '#9A3412',
              }}
            >
              Semana de corte ({formatExcelDateSlash(cutoffIso)})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value)}
              className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200"
            >
              <option value="all">Las 4 secciones</option>
              <option value="oblig_curso">OBLIGATORIAS · curso de vida</option>
              <option value="oblig_riesgo">OBLIGATORIAS · grupo de riesgo</option>
              <option value="adic_curso">ADICIONALES · curso de vida</option>
              <option value="adic_riesgo">ADICIONALES · grupo de riesgo</option>
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar campaña o línea..."
                className="h-8 pl-8 pr-2.5 w-48 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Tabla A..BH (Sección..Población + 51 semanas, sin costos) */}
      <div className="overflow-x-auto">
        <table className="border-collapse w-max min-w-full text-[11px]">
          <thead>
            {/* Fila 8: Meses agrupados sobre las columnas semanales */}
            <tr>
              <th
                colSpan={9}
                className="sticky left-0 z-20 px-3 py-1.5 text-right text-[10px] font-bold text-[#5A6B7B] bg-slate-50 dark:bg-slate-900 border-b border-r border-slate-200 dark:border-slate-700"
              >
                Mes / semana que inicia el lunes →
              </th>
              {monthSpans.map((ms) => (
                <th
                  key={ms.key}
                  colSpan={ms.span}
                  className="px-1 py-1 text-center text-[10px] font-extrabold uppercase text-white border-b border-r border-white/20"
                  style={{ backgroundColor: EXCEL_PALETTE.NAVY }}
                >
                  {ms.monthShort}
                </th>
              ))}
            </tr>

            {/* Fila 9: Cabeceras fijas A..J (#1F3A5F) + Día lunes K..BI (#0F7C8C / #E8833A corte) */}
            <tr>
              <th className="sticky left-0 z-20 w-[165px] min-w-[165px] px-2 py-2 text-left font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Sección
              </th>
              <th className="sticky left-[165px] z-20 w-[180px] min-w-[180px] px-2 py-2 text-left font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Línea
              </th>
              <th className="w-[185px] min-w-[185px] px-2 py-2 text-left font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Totales de la línea
              </th>
              <th className="w-[54px] min-w-[54px] px-1.5 py-2 text-center font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                ID
              </th>
              <th className="w-[220px] min-w-[220px] px-2 py-2 text-left font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Campaña
              </th>
              <th className="w-[140px] min-w-[140px] px-2 py-2 text-left font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Canal
              </th>
              <th className="w-[78px] min-w-[78px] px-1.5 py-2 text-center font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Inicio
              </th>
              <th className="w-[78px] min-w-[78px] px-1.5 py-2 text-center font-extrabold text-white bg-[#1F3A5F] border-r border-white/15">
                Fin
              </th>
              <th className="w-[100px] min-w-[100px] px-2 py-2 text-right font-extrabold text-white bg-[#1F3A5F] border-r-2 border-slate-300">
                Población
              </th>
              {weeks.map((w, wi) => {
                const isCut = wi === cutoffIdx;
                return (
                  <th
                    key={w.key}
                    title={`${w.code}: lunes ${w.ddMmm} (${w.startIso} al ${w.endIso})`}
                    className="w-[24px] min-w-[24px] px-0.5 py-2 text-center text-[9.5px] font-black text-white border-r border-white/15"
                    style={{
                      backgroundColor: isCut ? EXCEL_PALETTE.CUTOFF_HDR : EXCEL_PALETTE.TEAL,
                    }}
                  >
                    {w.dayNum}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {filteredSections.length === 0 ? (
              <tr>
                <td
                  colSpan={9 + weeks.length}
                  className="py-12 text-center text-xs text-slate-500 dark:text-slate-400"
                >
                  No hay campañas activas o programadas que coincidan con el filtro actual. Crea campañas en la sección <strong>Campañas</strong> para visualizarlas en este tablero.
                </td>
              </tr>
            ) : (
              filteredSections.map((sec) => (
                <React.Fragment key={sec.id}>
                  {sec.rows.map((row) => {
                    const rowBg = row.isAdditional ? EXCEL_PALETTE.ADDITIONAL_BG : EXCEL_PALETTE.MANDATORY_BG;
                    const secAccent = row.isAdditional ? EXCEL_PALETTE.ADDITIONAL_FG : EXCEL_PALETTE.NAVY;
                    const popPct = Math.min(100, Math.round((Number(row.poblacion || 0) / maxPop) * 100));

                    return (
                      <tr
                        key={row.rowKey}
                        className="border-b border-slate-200/80 dark:border-slate-800 hover:brightness-95 transition-all"
                        style={{ backgroundColor: rowBg }}
                      >
                        {/* A: Sección (supresión repetitiva igual que el Excel) */}
                        <td
                          className="sticky left-0 z-10 px-2 py-1.5 border-r border-slate-200 font-black text-[10px] leading-tight align-top"
                          style={{ backgroundColor: rowBg, color: secAccent }}
                        >
                          {row.showSectionLabel ? row.sectionName : ''}
                        </td>

                        {/* B: Línea */}
                        <td
                          className="sticky left-[165px] z-10 px-2 py-1.5 border-r border-slate-200 font-bold text-slate-900 leading-tight align-top"
                          style={{ backgroundColor: rowBg }}
                        >
                          {row.showLineLabel ? row.lineName : ''}
                        </td>

                        {/* C: Totales de la línea */}
                        <td className="px-2 py-1.5 border-r border-slate-200 text-[10px] font-semibold text-slate-600 align-top">
                          {row.showLineLabel ? row.lineSummary : ''}
                        </td>

                        {/* D: ID */}
                        <td className="px-1.5 py-1.5 border-r border-slate-200 text-center font-mono font-bold text-slate-700">
                          {row.id}
                        </td>

                        {/* E: Campaña */}
                        <td className="px-2 py-1.5 border-r border-slate-200 font-semibold text-slate-900 truncate max-w-[240px]" title={row.nombre}>
                          {row.nombre}
                        </td>

                        {/* F: Canal */}
                        <td className="px-2 py-1.5 border-r border-slate-200 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-slate-800">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: row.channelColor }}
                            />
                            <span className="truncate max-w-[115px]" title={formatChannelUiLabel(row.canal)}>
                              {formatChannelUiLabel(row.canal)}
                            </span>
                          </span>
                        </td>

                        {/* G: Inicio */}
                        <td className="px-1.5 py-1.5 border-r border-slate-200 text-center font-mono text-[10px] text-slate-700 whitespace-nowrap">
                          {formatExcelDateSlash(row.fechaInicio)}
                        </td>

                        {/* H: Fin */}
                        <td className="px-1.5 py-1.5 border-r border-slate-200 text-center font-mono text-[10px] text-slate-700 whitespace-nowrap">
                          {formatExcelDateSlash(row.fechaFin)}
                        </td>

                        {/* I: Población con Data Bar inline */}
                        <td className="px-2 py-1.5 border-r-2 border-slate-300 text-right font-bold text-slate-900 relative overflow-hidden">
                          <div
                            className="absolute inset-y-0.5 left-0.5 rounded-xs opacity-25 pointer-events-none"
                            style={{ width: `${popPct}%`, backgroundColor: '#2E6FD8' }}
                          />
                          <span className="relative z-10 tabular-nums">
                            {Number(row.poblacion || 0).toLocaleString('es-CO')}
                          </span>
                        </td>

                        {/* J..BH: Barras semanales coloreadas por canal + columna de corte naranja */}
                        {row.activeWeeks.map((isActive, wi) => {
                          const isCut = wi === cutoffIdx;
                          return (
                            <td
                              key={`${row.rowKey}-w${wi}`}
                              className="p-0.5 border-r border-slate-200/70"
                              style={{
                                backgroundColor: isCut ? EXCEL_PALETTE.CUTOFF_BG : 'transparent',
                              }}
                              title={
                                isActive
                                  ? `${row.nombre} · ${formatChannelUiLabel(row.canal)} · ${weeks[wi]?.code} (${weeks[wi]?.ddMmm})`
                                  : undefined
                              }
                            >
                              {isActive ? (
                                <div
                                  className="h-4 w-full rounded-[2px]"
                                  style={{ backgroundColor: row.channelColor }}
                                />
                              ) : null}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
