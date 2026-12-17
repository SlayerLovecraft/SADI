// ==============================================================================
// HistogramPage.jsx - CRONOGRAMA / HISTOGRAMA SADI (ESTRUCTURA EXACTA EXCEL)
// Reconstruido fielmente a la hoja "Cronograma" de documents/Tablero_SADI_Campanas.xlsx:
//   1. Cronograma de Campañas (actividades de campañas por canal y semana)
//   2. Cronograma de Resolución 3280 (actividades obligatorias RPMS/RIAMP)
//   3. Cronograma Consolidado (Campañas + Resolución en una sola tabla,
//      ítems = Cursos de Vida y canales diferenciados por color)
// ==============================================================================

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import ExcelCronogramaTable from '@/components/ExcelCronogramaTable';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import { Button } from '@/components/ui/button';
import {
  getAllowedCursoKeysForUser,
  formatCursosVidaLabel,
} from '@/services/cursoVidaConfig';
import { getColombiaTodayIso, sanitizeUuid } from '@/lib/sadiCore';
import { isLocalSinglePatientMode, getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import { fetchRealHistogramEvents } from '@/services/histogramService';
import {
  buildCronogramaWeeks,
  fetchCronogramaPlanSources,
  buildCampaignCronogramaRows,
  buildResolutionCronogramaRows,
  buildConsolidatedCourseCronogramaRows,
  exportThreeCronogramasExcel,
} from '@/services/cronogramaBuilderService';
import { EXCEL_CHANNELS, EXCEL_PALETTE, formatCopCompactMillions, formatChannelUiLabel } from '@/services/sadiExcelTemplateConfig';
import {
  CalendarRange,
  RefreshCw,
  FileSpreadsheet,
  Search,
  Layers,
  ShieldCheck,
  Send,
  Filter,
  Loader2,
  Map as MapIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';

export default function HistogramPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const doctorAccess = useMemo(() => getAllowedCursoKeysForUser(user), [user]);
  const localSandbox = isLocalSinglePatientMode();
  const localDoc = getLocalSinglePatientDoc();

  const todayIso = useMemo(() => getColombiaTodayIso(new Date()), []);
  const currentYear = Number(todayIso.slice(0, 4)) || 2026;

  // Vista: 'all' muestra los 3 cronogramas en orden; o enfoque individual
  const [activeView, setActiveView] = useState('all'); // 'all' | 'campaigns' | 'resolution' | 'consolidated'
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [weekCount, setWeekCount] = useState(51); // 51 semanas exactas (S1..S51 del Excel)
  const [channelFilter, setChannelFilter] = useState('todos');
  const [searchTerm, setSearchTerm] = useState('');
  const [onlyEffective, setOnlyEffective] = useState(false);
  const [includePlannedRes3280, setIncludePlannedRes3280] = useState(true);

  const [events, setEvents] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [res3280Summary, setRes3280Summary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [hoverInfo, setHoverInfo] = useState(null);

  const loadAllSources = useCallback(async () => {
    setLoading(true);
    try {
      const hospId = sanitizeUuid(user?.hospitalId || user?.hospital_id);
      const [evRows, planSources] = await Promise.all([
        fetchRealHistogramEvents({ hospitalId: hospId }),
        fetchCronogramaPlanSources({ hospitalId: hospId, year: selectedYear }),
      ]);
      setEvents(evRows || []);
      setCampaigns(planSources?.campaigns || []);
      setRes3280Summary(planSources?.res3280Summary || null);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error cargando cronogramas:', err);
      toast({
        title: 'Error cargando Cronogramas',
        description: err?.message || 'No se pudieron consultar los datos desde el Núcleo SADI.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [user?.hospitalId, user?.hospital_id, selectedYear, toast]);

  useEffect(() => {
    loadAllSources();
    const onUpdated = () => loadAllSources();
    window.addEventListener('sadi:campaigns-updated', onUpdated);
    return () => window.removeEventListener('sadi:campaigns-updated', onUpdated);
  }, [loadAllSources]);

  const weeks = useMemo(
    () =>
      buildCronogramaWeeks({
        year: selectedYear,
        weekCount,
        anchorMonday: weekCount < 50 ? todayIso : null,
        todayIso,
      }),
    [selectedYear, weekCount, todayIso]
  );

  const allowedKeys = doctorAccess.restricted ? doctorAccess.keys : null;

  const campaignRows = useMemo(
    () =>
      buildCampaignCronogramaRows({
        campaigns,
        events,
        weeks,
        allowedCursoKeys: allowedKeys,
        onlyEffective,
        channelFilter,
        searchTerm,
        year: selectedYear,
      }),
    [campaigns, events, weeks, allowedKeys, onlyEffective, channelFilter, searchTerm, selectedYear]
  );

  const resolutionRows = useMemo(
    () =>
      buildResolutionCronogramaRows({
        events,
        res3280Summary,
        weeks,
        allowedCursoKeys: allowedKeys,
        onlyEffective,
        includePlannedRoutes: includePlannedRes3280,
        channelFilter,
        searchTerm,
        year: selectedYear,
      }),
    [events, res3280Summary, weeks, allowedKeys, onlyEffective, includePlannedRes3280, channelFilter, searchTerm, selectedYear]
  );

  const consolidatedRows = useMemo(
    () =>
      buildConsolidatedCourseCronogramaRows({
        campaignRows,
        resolutionRows,
        events,
        res3280Summary,
        weeks,
        allowedCursoKeys: allowedKeys,
        onlyEffective,
        channelFilter,
      }),
    [campaignRows, resolutionRows, events, res3280Summary, weeks, allowedKeys, onlyEffective, channelFilter]
  );

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const fileName = await exportThreeCronogramasExcel({
        campaignRows,
        resolutionRows,
        consolidatedRows,
        weeks,
        year: selectedYear,
      });
      toast({
        title: 'Cronogramas exportados a Excel',
        description: `Se descargó "${fileName}" con el consolidado semanal de Campañas, Res. 3280 y Cursos de Vida.`,
      });
    } catch (err) {
      toast({
        title: 'Error exportando Excel',
        description: err?.message || 'No se pudo generar el libro Excel.',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleCellEnter = (e, payload) => {
    setHoverInfo({ ...payload, clientX: e.clientX, clientY: e.clientY });
  };
  const handleCellMove = (e, payload) => {
    if (payload) {
      setHoverInfo({ ...payload, clientX: e.clientX, clientY: e.clientY });
    } else {
      setHoverInfo((prev) => (prev ? { ...prev, clientX: e.clientX, clientY: e.clientY } : null));
    }
  };
  const handleCellLeave = () => setHoverInfo(null);

  const tooltipStyle = useMemo(() => {
    if (!hoverInfo || typeof window === 'undefined') return { display: 'none' };
    const cardW = 330;
    const cardH = 260;
    const pad = 14;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    let left = hoverInfo.clientX + 16;
    let top = hoverInfo.clientY + 14;
    if (left + cardW + pad > vw) left = Math.max(pad, hoverInfo.clientX - cardW - 16);
    if (top + cardH + pad > vh) top = Math.max(pad, hoverInfo.clientY - cardH - 14);
    return { left, top, width: cardW };
  }, [hoverInfo]);

  const kpiSummary = useMemo(() => {
    const campExecuted = campaignRows.reduce((s, r) => s + r.totalInterventions, 0);
    const resExecuted = resolutionRows.reduce((s, r) => s + r.totalInterventions, 0);
    const uniquePatientsConsolidated = consolidatedRows.reduce((s, r) => s + r.uniquePatients, 0);
    const activeCourses = consolidatedRows.filter((r) => r.hasActivity).length;
    return {
      campRowsCount: campaignRows.length,
      campExecuted,
      resRowsCount: resolutionRows.length,
      resExecuted,
      uniquePatientsConsolidated,
      activeCourses,
    };
  }, [campaignRows, resolutionRows, consolidatedRows]);

  return (
    <Layout>
      <Helmet>
        <title>Histograma y Cronogramas | SADI Res. 3280</title>
      </Helmet>

      <div className="space-y-5 pb-10">
        {/* Cabecera Ejecutiva estilo Tablero SADI */}
        <div
          className="rounded-2xl p-5 text-white shadow-sm border border-[#1F3A5F]/20"
          style={{
            background: `linear-gradient(135deg, ${EXCEL_PALETTE.NAVY} 0%, ${EXCEL_PALETTE.TEAL} 100%)`,
          }}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-white/15 text-[11px] font-bold">
                <CalendarRange className="w-3.5 h-3.5" />
                Cronograma Semanal · S1–S{weekCount} ({selectedYear})
              </div>
              <h1 className="text-xl sm:text-2xl font-black tracking-tight">
                Histograma y Cronograma Semanal SADI
              </h1>
              <p className="text-xs sm:text-sm text-sky-100/90 max-w-3xl">
                Actividades separadas entre <strong>Campañas</strong> y <strong>Resolución 3280</strong>, más el{' '}
                <strong>Consolidado unificado por Curso de Vida</strong> con canales diferenciados por color.
              </p>
              {doctorAccess.restricted && (
                <p className="text-[11px] text-amber-200 font-semibold">
                  Vista filtrada a tus cursos de vida asignados: {formatCursosVidaLabel(doctorAccess.keys)}
                </p>
              )}
              {localSandbox && localDoc && (
                <p className="text-[11px] text-cyan-200 font-semibold">
                  Modo pruebas local activo · Documento: {localDoc}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/mapa-campanas"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/25 transition-colors"
              >
                <MapIcon className="w-4 h-4" />
                Mapa de Campañas
              </Link>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={loadAllSources}
                disabled={loading}
                className="bg-white/10 hover:bg-white/20 text-white border-white/25 rounded-xl text-xs font-bold gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Actualizar
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleExportExcel}
                disabled={exporting || loading}
                className="bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold gap-1.5 shadow-xs"
              >
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                Descargar Excel
              </Button>
            </div>
          </div>

          {/* Resumen rápido de los 3 cronogramas */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
            <button
              type="button"
              onClick={() => setActiveView(activeView === 'campaigns' ? 'all' : 'campaigns')}
              className={`text-left p-3 rounded-xl border transition-all ${
                activeView === 'campaigns'
                  ? 'bg-white text-[#1F3A5F] border-white shadow-md'
                  : 'bg-white/10 hover:bg-white/15 text-white border-white/20'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-bold opacity-85">
                <span className="flex items-center gap-1.5"><Send className="w-3.5 h-3.5" /> 1. Cronograma Campañas</span>
                <span>{kpiSummary.campRowsCount} filas</span>
              </div>
              <div className="text-lg font-black mt-1">
                {kpiSummary.campExecuted.toLocaleString('es-CO')} <span className="text-xs font-semibold opacity-80">envíos reales</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveView(activeView === 'resolution' ? 'all' : 'resolution')}
              className={`text-left p-3 rounded-xl border transition-all ${
                activeView === 'resolution'
                  ? 'bg-white text-[#1F3A5F] border-white shadow-md'
                  : 'bg-white/10 hover:bg-white/15 text-white border-white/20'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-bold opacity-85">
                <span className="flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5" /> 2. Cronograma Res. 3280</span>
                <span>{kpiSummary.resRowsCount} actividades</span>
              </div>
              <div className="text-lg font-black mt-1">
                {kpiSummary.resExecuted.toLocaleString('es-CO')} <span className="text-xs font-semibold opacity-80">gestiones reales</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveView(activeView === 'consolidated' ? 'all' : 'consolidated')}
              className={`text-left p-3 rounded-xl border transition-all ${
                activeView === 'consolidated'
                  ? 'bg-white text-[#1F3A5F] border-white shadow-md'
                  : 'bg-white/10 hover:bg-white/15 text-white border-white/20'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-bold opacity-85">
                <span className="flex items-center gap-1.5"><Layers className="w-3.5 h-3.5" /> 3. Consolidado (Cursos de Vida)</span>
                <span>{kpiSummary.activeCourses}/7 activos</span>
              </div>
              <div className="text-lg font-black mt-1">
                {kpiSummary.uniquePatientsConsolidated.toLocaleString('es-CO')} <span className="text-xs font-semibold opacity-80">pac. únicos</span>
              </div>
            </button>
          </div>
        </div>

        {/* Barra de controles y filtros */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-3">
          {/* Pestañas de vista */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'all', label: 'Ver los 3' },
              { key: 'campaigns', label: '1. Campañas' },
              { key: 'resolution', label: '2. Resolución 3280' },
              { key: 'consolidated', label: '3. Consolidado Cursos' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveView(tab.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                  activeView === tab.key
                    ? 'bg-[#1F3A5F] text-white shadow-xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Filtros: año, semanas, canal, buscador */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar campaña o actividad..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 w-48 focus:outline-none focus:ring-2 focus:ring-[#0F7C8C]"
              />
            </div>

            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200"
              aria-label="Año del cronograma"
            >
              {[currentYear - 1, currentYear, currentYear + 1].map((yr) => (
                <option key={yr} value={yr}>Año {yr}</option>
              ))}
            </select>

            <select
              value={weekCount}
              onChange={(e) => setWeekCount(Number(e.target.value))}
              className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200"
              aria-label="Cantidad de semanas"
            >
              <option value={51}>51 semanas</option>
              <option value={26}>26 semanas</option>
              <option value={20}>20 semanas</option>
            </select>

            <div className="inline-flex items-center gap-1 text-xs">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200"
                aria-label="Filtrar por canal"
              >
                <option value="todos">Todos los canales</option>
                {EXCEL_CHANNELS.map((ch) => (
                  <option key={ch.key} value={ch.key}>{formatChannelUiLabel(ch.label)}</option>
                ))}
              </select>
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <input
                type="checkbox"
                checked={onlyEffective}
                onChange={(e) => setOnlyEffective(e.target.checked)}
                className="rounded border-slate-300 text-[#0F7C8C]"
              />
              Solo efectivas
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <input
                type="checkbox"
                checked={includePlannedRes3280}
                onChange={(e) => setIncludePlannedRes3280(e.target.checked)}
                className="rounded border-slate-300 text-[#0F7C8C]"
              />
              Rutas anuales Res. 3280
            </label>
          </div>
        </div>

        {/* 1. CRONOGRAMA DE CAMPAÑAS */}
        {(activeView === 'all' || activeView === 'campaigns') && (
          <ExcelCronogramaTable
            id="cronograma-campanas"
            title="1. Cronograma de campañas (inicio y fin por semana)"
            subtitle="Campañas de inducción a la demanda registradas y ejecutadas en SADI. Cada barra refleja el canal activo con el color oficial del tablero."
            itemColumnLabel="Campaña"
            secondaryColumnLabel="Curso de vida"
            mode="standard"
            rows={campaignRows}
            weeks={weeks}
            loading={loading}
            accentBadge="Campañas SADI"
            emptyMessage="No hay campañas registradas o ejecutadas para los filtros seleccionados. Crea o lanza una campaña desde la sección Campañas."
            onCellEnter={handleCellEnter}
            onCellMove={handleCellMove}
            onCellLeave={handleCellLeave}
          />
        )}

        {/* 2. CRONOGRAMA DE RESOLUCIÓN 3280 */}
        {(activeView === 'all' || activeView === 'resolution') && (
          <ExcelCronogramaTable
            id="cronograma-resolucion"
            title="2. Cronograma de Resolución 3280 (actividades obligatorias RPMS / RIAMP)"
            subtitle="Actividades obligatorias de la Resolución 3280 diferenciadas de las campañas: llamadas con asistente IA, llamadas de enfermería, SMS y correo electrónico."
            itemColumnLabel="Actividad Res. 3280"
            secondaryColumnLabel="Curso de vida"
            mode="standard"
            rows={resolutionRows}
            weeks={weeks}
            loading={loading}
            accentBadge="Resolución 3280"
            emptyMessage="No hay actividades de Resolución 3280 con los filtros actuales."
            onCellEnter={handleCellEnter}
            onCellMove={handleCellMove}
            onCellLeave={handleCellLeave}
          />
        )}

        {/* 3. CRONOGRAMA CONSOLIDADO (CAMPAÑAS + RESOLUCIÓN · ÍTEMS = CURSOS DE VIDA) */}
        {(activeView === 'all' || activeView === 'consolidated') && (
          <ExcelCronogramaTable
            id="cronograma-consolidado"
            title="3. Cronograma consolidado (Campañas + Resolución 3280 por Curso de Vida)"
            subtitle="Unifica campañas y Resolución 3280 en una sola matriz por Curso de Vida (A–G) diferenciando cada canal por color. Haz clic en cualquier curso para desplegar canales y grupos de riesgo."
            itemColumnLabel="Curso de vida (Ítem)"
            secondaryColumnLabel="Pac. únicos / Int."
            mode="consolidated"
            rows={consolidatedRows}
            weeks={weeks}
            loading={loading}
            accentBadge="Consolidado · 7 Cursos de Vida"
            emptyMessage="Sin cursos de vida disponibles para este usuario."
            onCellEnter={handleCellEnter}
            onCellMove={handleCellMove}
            onCellLeave={handleCellLeave}
          />
        )}

        {lastUpdated && (
          <div className="text-[11px] text-right text-slate-400 dark:text-slate-500">
            Última sincronización en vivo con BD SADI: {lastUpdated.toLocaleTimeString('es-CO')}
          </div>
        )}
      </div>

      {/* Tooltip flotante de detalle semanal */}
      {hoverInfo && (
        <div
          style={tooltipStyle}
          className="fixed z-50 pointer-events-none rounded-2xl border border-slate-700 bg-slate-950/95 text-slate-100 shadow-2xl p-3.5 text-[11px] space-y-2"
        >
          {hoverInfo.mode === 'standard' ? (
            <>
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: hoverInfo.row.channelColor }} />
                    <span>{formatChannelUiLabel(hoverInfo.row.channel)}</span>
                  </div>
                  <div className="font-extrabold text-white text-xs mt-0.5 leading-snug">
                    {hoverInfo.row.id} · {hoverInfo.row.name}
                  </div>
                  <div className="text-[10px] text-slate-400">{hoverInfo.row.cursoVida}</div>
                </div>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 font-black text-[10px] shrink-0">
                  {hoverInfo.week.code}
                </span>
              </div>
              <div className="text-[10px] text-slate-300 flex justify-between">
                <span>Semana: {hoverInfo.week.rangeLabel}</span>
                <span>{hoverInfo.row.startLabel} → {hoverInfo.row.endLabel}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="block text-[9.5px] text-slate-400">Población / Pac. sem.</span>
                  <span className="text-sm font-black text-teal-300">
                    {hoverInfo.cell?.uniquePatients > 0
                      ? `${hoverInfo.cell.uniquePatients.toLocaleString('es-CO')} pac.`
                      : `${Number(hoverInfo.row.targetPopulation || 0).toLocaleString('es-CO')} obj.`}
                  </span>
                </div>
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="block text-[9.5px] text-slate-400">Intervenciones sem.</span>
                  <span className="text-sm font-black text-white">
                    {hoverInfo.cell?.interventions || 0}
                  </span>
                </div>
              </div>
              {hoverInfo.cell?.interventions > 0 && (
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-emerald-400 font-bold">✓ {hoverInfo.cell.effective} exitosas</span>
                  <span className="text-amber-300 font-bold">• {hoverInfo.cell.pending} pend.</span>
                  <span className="text-rose-400 font-bold">✕ {hoverInfo.cell.failed} fallidas</span>
                </div>
              )}
              {hoverInfo.row.estimatedCostCop > 0 && (
                <div className="text-[10px] text-slate-400 border-t border-slate-800 pt-1.5">
                  Costo campaña estimado: <strong className="text-white">{formatCopCompactMillions(hoverInfo.row.estimatedCostCop)}</strong>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
                <div className="min-w-0">
                  <div className="font-extrabold text-white text-xs leading-snug">
                    {hoverInfo.course.letra}. {hoverInfo.course.name}
                  </div>
                  {hoverInfo.subLabel && (
                    <div className="text-[10px] text-cyan-300 font-semibold">{hoverInfo.subLabel}</div>
                  )}
                  <div className="text-[10px] text-slate-400">{hoverInfo.week.rangeLabel}</div>
                </div>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 font-black text-[10px] shrink-0">
                  {hoverInfo.week.code}
                </span>
              </div>
              <div className="space-y-1">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                  Canales activos en {hoverInfo.week.code}
                </div>
                {(hoverInfo.cell?.channels || []).length > 0 ? (
                  hoverInfo.cell.channels.map((ch) => (
                    <div key={ch.key} className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="flex items-center gap-1.5 truncate">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: ch.color }} />
                        <span className="truncate">{formatChannelUiLabel(ch.label)}</span>
                      </span>
                      <span className="font-bold text-white whitespace-nowrap">
                        {ch.interventions > 0
                          ? `${ch.interventions} int. (${ch.uniquePatients} pac.)`
                          : `${ch.plannedCampaign} camp. · ${ch.plannedResolution} Res.`}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="text-[10px] text-slate-500 italic">Sin actividad esta semana.</div>
                )}
              </div>
              {(hoverInfo.cell?.byRiesgo || []).length > 0 && (
                <div className="pt-1.5 border-t border-slate-800 space-y-1">
                  <div className="text-[9.5px] font-bold uppercase tracking-wider text-amber-300">
                    Grupos de riesgo ({hoverInfo.week.code})
                  </div>
                  {hoverInfo.cell.byRiesgo.slice(0, 4).map((rg) => (
                    <div key={rg.id} className="flex items-center justify-between text-[10px]">
                      <span className="truncate text-slate-300">{rg.nombre}</span>
                      <span className="font-bold text-white">{rg.interventions} int.</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Layout>
  );
}
