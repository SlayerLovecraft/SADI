// ==============================================================================
// HistogramPage.jsx - HISTOGRAMA SEMANAL DE INTERACCIONES POR CANAL (SADI 3280)
// Inspirado en la hoja `Cronograma` de Tablero_SADI_Campanas.xlsx (bloques S1..S20).
//
// 4 Histogramas dedicados (1 por canal):
//   1. Llamadas (Agente IA VAPI)   -> Escala de impacto Azul
//   2. SMS (OpenVox GSM)           -> Escala de impacto Naranja
//   3. E-Mail (Correo Corporativo) -> Escala de impacto Violeta
//   4. WhatsApp                    -> Deshabilitado en gris hasta habilitar canal
//
// Jerarquía estricta:
//   1. Canal de Interacción
//     1.1. Curso de Vida (A–G) + Pacientes Únicos ≠ Intervenciones
//       1.1.1. Grupos de Riesgo (11 priorizados + Sin grupo de riesgo)
// ==============================================================================

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import { Button } from '@/components/ui/button';
import {
  getAllowedCursoKeysForUser,
  formatCursosVidaLabel,
} from '@/services/cursoVidaConfig';
import { getColombiaTodayIso, sanitizeUuid } from '@/lib/sadiCore';
import { isLocalSinglePatientMode, getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import {
  buildWeeklyBlocks,
  getMondayOfWeekIso,
  addDaysIso,
  aggregateWeeklyHistogram,
  fetchRealHistogramEvents,
  exportHistogramToExcel,
  IMPACT_LABELS,
} from '@/services/histogramService';
import {
  PhoneCall,
  Smartphone,
  Mail,
  MessageCircle,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  RefreshCw,
  FileSpreadsheet,
  Info,
  ShieldCheck,
  Users,
  Activity,
  Lock,
  Layers,
  Filter,
  ChevronsUpDown,
} from 'lucide-react';

const EXCEL_START_MONDAY = '2026-11-16'; // Lunes S1 exacto de Tablero_SADI_Campanas.xlsx

const CHANNEL_ICONS = {
  call: PhoneCall,
  sms: Smartphone,
  email: Mail,
  whatsapp: MessageCircle,
};

function useIsDarkMode() {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  return isDark;
}

export default function HistogramPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isDark = useIsDarkMode();
  const doctorAccess = useMemo(() => getAllowedCursoKeysForUser(user), [user]);
  const localSandbox = isLocalSinglePatientMode();
  const localDoc = getLocalSinglePatientDoc();

  const todayIso = useMemo(() => getColombiaTodayIso(new Date()), []);
  // Ventana inicial: 5 lunes antes de hoy (cubre interacciones históricas Oct/Nov y proyección futura)
  const defaultAnchorMonday = useMemo(
    () => addDaysIso(getMondayOfWeekIso(todayIso), -35),
    [todayIso]
  );

  const [anchorMonday, setAnchorMonday] = useState(defaultAnchorMonday);
  const [weekCount, setWeekCount] = useState(20); // 12 | 20 (Excel) | 26
  const [onlyEffective, setOnlyEffective] = useState(false);
  const [onlyActiveCursos, setOnlyActiveCursos] = useState(false);
  const [showZeroRiskGroups, setShowZeroRiskGroups] = useState(false);

  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);

  // Estado de expansión por `${channelId}:${cursoKey}`
  const [expandedMap, setExpandedMap] = useState({});

  // Tooltip flotante de hover
  const [hoverInfo, setHoverInfo] = useState(null);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    try {
      const hospId = sanitizeUuid(user?.hospitalId || user?.hospital_id);
      const rows = await fetchRealHistogramEvents({ hospitalId: hospId });
      setEvents(rows);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error cargando interacciones para Histograma:', err);
      toast({
        title: 'Error cargando Histograma',
        description: err?.message || 'No se pudieron consultar las interacciones desde Supabase.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [user?.hospitalId, user?.hospital_id, toast]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const weeks = useMemo(
    () => buildWeeklyBlocks(anchorMonday, weekCount, todayIso),
    [anchorMonday, weekCount, todayIso]
  );

  const model = useMemo(
    () =>
      aggregateWeeklyHistogram({
        events,
        weeks,
        allowedCursoKeys: doctorAccess.restricted ? doctorAccess.keys : null,
        onlyEffective,
      }),
    [events, weeks, doctorAccess, onlyEffective]
  );

  // Auto-expandir los cursos de vida que tienen actividad real la primera vez que llegan los datos
  useEffect(() => {
    if (!model?.channels?.length) return;
    setExpandedMap((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const initial = {};
      for (const ch of model.channels) {
        if (!ch.enabled) continue;
        for (const c of ch.cursos) {
          if (c.hasActivity) {
            initial[`${ch.id}:${c.key}`] = true;
          }
        }
      }
      return initial;
    });
  }, [model]);

  const toggleCursoRow = (channelId, cursoKey) => {
    const key = `${channelId}:${cursoKey}`;
    setExpandedMap((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const anyExpanded = useMemo(
    () => Object.values(expandedMap).some(Boolean),
    [expandedMap]
  );

  const handleToggleExpandAll = () => {
    if (anyExpanded) {
      setExpandedMap({});
    } else {
      const next = {};
      for (const ch of model.channels) {
        if (!ch.enabled) continue;
        for (const c of ch.cursos) {
          next[`${ch.id}:${c.key}`] = true;
        }
      }
      setExpandedMap(next);
    }
  };

  const handleExportExcel = () => {
    try {
      const fileName = exportHistogramToExcel({ model, weeks });
      toast({
        title: '📥 Histograma exportado a Excel',
        description: `Se descargó "${fileName}" con el resumen y los 4 canales semanales.`,
      });
    } catch (err) {
      toast({
        title: 'Error exportando Excel',
        description: err?.message || 'No se pudo generar el archivo.',
        variant: 'destructive',
      });
    }
  };

  const scrollToChannelCard = (channelId) => {
    const el = document.getElementById(`histogram-channel-${channelId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleCellEnter = (e, payload) => {
    setHoverInfo({
      ...payload,
      clientX: e.clientX,
      clientY: e.clientY,
    });
  };

  const handleCellMove = (e) => {
    setHoverInfo((prev) =>
      prev
        ? {
            ...prev,
            clientX: e.clientX,
            clientY: e.clientY,
          }
        : null
    );
  };

  const handleCellLeave = () => {
    setHoverInfo(null);
  };

  const getTierStyle = (channelCfg, level, isDisabledChannel = false) => {
    const safeLevel = isDisabledChannel ? 0 : Math.max(0, Math.min(4, Number(level) || 0));
    const t = channelCfg.tiers[safeLevel] || channelCfg.tiers[0];
    return {
      backgroundColor: isDark ? t.darkBg : t.bg,
      borderColor: isDark && safeLevel === 0 ? '#1E293B' : t.border,
      color: isDark && safeLevel > 0 ? '#F8FAFC' : t.text,
    };
  };

  // Posicionamiento inteligente del tooltip flotante (evita salirse de la pantalla)
  const tooltipStyle = useMemo(() => {
    if (!hoverInfo || typeof window === 'undefined') return { display: 'none' };
    const cardW = 340;
    const cardH = 340;
    const pad = 16;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const left =
      hoverInfo.clientX + pad + cardW > vw
        ? Math.max(12, hoverInfo.clientX - cardW - pad)
        : hoverInfo.clientX + pad;
    const top =
      hoverInfo.clientY + pad + cardH > vh
        ? Math.max(12, vh - cardH - 12)
        : Math.max(12, hoverInfo.clientY + 12);
    return { left: `${left}px`, top: `${top}px`, width: `${cardW}px` };
  }, [hoverInfo]);

  return (
    <Layout>
      <Helmet>
        <title>Histograma Semanal por Canal • SADI</title>
      </Helmet>

      <div className="w-full min-w-0 space-y-6 pb-10">
        {/* ========================================================================= */}
        {/* ENCABEZADO HERO                                                           */}
        {/* ========================================================================= */}
        <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-teal-900 text-white p-6 rounded-3xl shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <span className="p-3 bg-cyan-500/20 rounded-2xl border border-cyan-400/30 shrink-0">
              <CalendarRange className="w-7 h-7 text-cyan-300" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-black tracking-tight">
                  Histograma Semanal de Interacciones
                </h1>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-white/15 border border-white/25 text-cyan-200">
                  4 Canales · Bloques S1–S{weeks.length}
                </span>
              </div>
              <p className="text-xs text-cyan-100/90 mt-1 max-w-2xl leading-relaxed">
                Jerarquía real <strong>1. Canal → 1.1 Curso de Vida → 1.1.1 Grupos de Riesgo</strong> con lógica de color por intensidad de impacto semanal. Separa estrictamente <strong>Pacientes Únicos</strong> de <strong>Intervenciones Totales</strong>.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {doctorAccess.restricted && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 border border-white/25 text-[11px] font-bold text-white">
                    <ShieldCheck className="w-3.5 h-3.5 text-cyan-300" />
                    Cursos autorizados: {formatCursosVidaLabel(user?.cursos_vida_asignados)}
                  </span>
                )}
                {localSandbox && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-[11px] font-bold text-amber-200">
                    Modo Pruebas Local · CC {localDoc}
                  </span>
                )}
                {lastUpdated && (
                  <span className="text-[11px] text-cyan-200/80">
                    Actualizado: {lastUpdated.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })} · {events.length} registros históricos en BD
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button
              type="button"
              onClick={loadEvents}
              disabled={loading}
              variant="outline"
              className="bg-white/10 hover:bg-white/20 text-white border-white/25 text-xs font-bold rounded-2xl gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar BD
            </Button>
            <Button
              type="button"
              onClick={handleExportExcel}
              disabled={loading}
              className="bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs rounded-2xl shadow-lg gap-2"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Exportar Excel (.xlsx)
            </Button>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* TARJETAS KPI POR CANAL (PACIENTES ÚNICOS VS INTERVENCIONES)               */}
        {/* ========================================================================= */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {model.channels.map((ch) => {
            const Icon = CHANNEL_ICONS[ch.id] || Activity;
            const isDisabled = !ch.enabled;
            return (
              <button
                key={ch.id}
                type="button"
                data-testid={`histogram-kpi-${ch.id}`}
                onClick={() => scrollToChannelCard(ch.id)}
                className={`text-left p-4 rounded-2xl border shadow-sm transition-all ${
                  isDisabled
                    ? 'bg-slate-100/90 dark:bg-slate-900/60 border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 grayscale hover:opacity-95'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:shadow-md hover:-translate-y-0.5'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="p-2 rounded-xl shrink-0 text-white shadow-xs"
                      style={{ backgroundColor: isDisabled ? '#94A3B8' : ch.accentHex }}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                        Histograma {ch.number}
                      </span>
                      <span className="text-sm font-black text-slate-900 dark:text-white truncate block">
                        {ch.shortName}
                      </span>
                    </div>
                  </div>
                  {isDisabled ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700 shrink-0">
                      <Lock className="w-2.5 h-2.5" />
                      En espera
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                      {ch.activeCursosCount} curso(s)
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div>
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      Pacientes únicos
                    </div>
                    <div className="text-xl font-black text-slate-900 dark:text-white mt-0.5">
                      {ch.uniquePatients.toLocaleString('es-CO')}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Activity className="w-3 h-3" />
                      Intervenciones
                    </div>
                    <div
                      className="text-xl font-black mt-0.5"
                      style={{ color: isDisabled ? '#64748B' : ch.accentHex }}
                    >
                      {ch.totalInterventions.toLocaleString('es-CO')}
                    </div>
                  </div>
                </div>

                <div className="mt-2 text-[10px] text-slate-500 dark:text-slate-400 flex items-center justify-between">
                  {isDisabled ? (
                    <span>Canal deshabilitado hasta integrar WhatsApp</span>
                  ) : (
                    <>
                      <span>
                        Prom.: <strong>{ch.avgPerPatient}x</strong> interv./pac.
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                        {ch.effectiveInterventions} exitosas
                      </span>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* ========================================================================= */}
        {/* BARRA DE CONTROLES Y ACLARACIÓN METODOLÓGICA                              */}
        {/* ========================================================================= */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 space-y-3">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            {/* Navegación de semanas */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setAnchorMonday((prev) => addDaysIso(prev, -28))}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 flex items-center gap-1 transition-colors"
                  title="Retroceder 4 semanas"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  4 sem
                </button>
                <button
                  type="button"
                  onClick={() => setAnchorMonday(EXCEL_START_MONDAY)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    anchorMonday === EXCEL_START_MONDAY
                      ? 'bg-teal-600 text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700'
                  }`}
                  title="Alinear con la fecha inicial S1 (16-Nov-2026) de Tablero_SADI_Campanas.xlsx"
                >
                  16-Nov (Excel)
                </button>
                <button
                  type="button"
                  onClick={() => setAnchorMonday(defaultAnchorMonday)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    anchorMonday === defaultAnchorMonday
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700'
                  }`}
                >
                  Vista Reciente
                </button>
                <button
                  type="button"
                  onClick={() => setAnchorMonday((prev) => addDaysIso(prev, 28))}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 flex items-center gap-1 transition-colors"
                  title="Avanzar 4 semanas"
                >
                  4 sem
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Cantidad de semanas visibles */}
              <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5 text-xs font-bold">
                {[12, 20, 26].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setWeekCount(cnt)}
                    className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                      weekCount === cnt
                        ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                    }`}
                  >
                    {cnt} sem
                  </button>
                ))}
              </div>
            </div>

            {/* Filtros funcionales */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setOnlyEffective((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 ${
                  onlyEffective
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                {onlyEffective ? 'Solo exitosas' : 'Todas las interacciones'}
              </button>

              <button
                type="button"
                onClick={() => setOnlyActiveCursos((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 ${
                  onlyActiveCursos
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                {onlyActiveCursos ? 'Solo cursos con actividad' : 'Todos los cursos (A–G)'}
              </button>

              <button
                type="button"
                onClick={() => setShowZeroRiskGroups((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                  showZeroRiskGroups
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
                title="Mostrar también los grupos de riesgo con 0 intervenciones al expandir un curso"
              >
                {showZeroRiskGroups ? 'Grupos: todos (12)' : 'Grupos: solo intervenidos'}
              </button>

              <button
                type="button"
                onClick={handleToggleExpandAll}
                className="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 transition-colors"
              >
                <ChevronsUpDown className="w-3.5 h-3.5" />
                {anyExpanded ? 'Contraer riesgos' : 'Expandir riesgos'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
            <div className="flex items-start sm:items-center gap-2">
              <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
              <span>
                <strong>Pacientes Únicos ≠ Intervenciones:</strong> un mismo paciente puede recibir varias interacciones en el canal y pertenecer simultáneamente a múltiples grupos de riesgo. Pasa el cursor sobre cualquier bloque semanal para ver el desglose separado por <strong>Curso de Vida</strong> y <strong>Grupo de Riesgo</strong>.
              </span>
            </div>
            <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
              Ventana: {weeks[0]?.shortLabel} → {weeks[weeks.length - 1]?.shortLabel} · Global: {model.totalUniquePatients} pac. únicos / {model.totalInterventions} interv.
            </span>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 4 HISTOGRAMAS SEMANALES (1 POR CANAL)                                     */}
        {/* ========================================================================= */}
        <div className="space-y-6">
          {model.channels.map((ch) => {
            const Icon = CHANNEL_ICONS[ch.id] || Activity;
            const isDisabled = !ch.enabled;
            const visibleCursos = onlyActiveCursos && !isDisabled
              ? ch.cursos.filter((c) => c.hasActivity)
              : ch.cursos;

            return (
              <section
                key={ch.id}
                id={`histogram-channel-${ch.id}`}
                data-testid={`histogram-section-${ch.id}`}
                className={`rounded-3xl border shadow-sm overflow-hidden transition-all ${
                  isDisabled
                    ? 'bg-slate-100/90 dark:bg-slate-900/60 border-slate-300 dark:border-slate-700 opacity-85 grayscale'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                }`}
              >
                {/* Cabecera del canal */}
                <div className={`bg-gradient-to-r ${ch.headerBg} text-white px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-3`}>
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="p-2.5 rounded-2xl bg-white/15 border border-white/25 shrink-0">
                      <Icon className="w-5 h-5 text-white" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-base sm:text-lg font-black tracking-tight">
                          {ch.number}. {ch.name}
                        </h2>
                        {isDisabled && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-900/40 border border-white/25 text-slate-200">
                            <Lock className="w-3 h-3" />
                            Deshabilitado · Pendiente de integración
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-white/85 truncate">{ch.subtitle}</p>
                    </div>
                  </div>

                  {/* Contadores separados del canal + escala de impacto */}
                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="flex items-center gap-2 bg-black/20 border border-white/15 rounded-2xl px-3.5 py-1.5 text-xs">
                      <div className="text-center pr-2.5 border-r border-white/20">
                        <span className="block text-[9.5px] uppercase tracking-wider text-white/75 font-bold">
                          Pac. Únicos
                        </span>
                        <span className="text-sm font-black">{ch.uniquePatients.toLocaleString('es-CO')}</span>
                      </div>
                      <div className="text-center pl-0.5">
                        <span className="block text-[9.5px] uppercase tracking-wider text-white/75 font-bold">
                          Intervenciones
                        </span>
                        <span className="text-sm font-black">{ch.totalInterventions.toLocaleString('es-CO')}</span>
                      </div>
                    </div>

                    {!isDisabled && (
                      <div
                        className="hidden sm:flex items-center gap-1.5 bg-white/10 border border-white/20 rounded-xl px-2.5 py-1.5 text-[10px] font-bold"
                        title="Escala de color según impacto semanal (relativo al pico del canal)"
                      >
                        <span className="text-white/80 mr-0.5">Impacto:</span>
                        {[0, 1, 2, 3, 4].map((lvl) => (
                          <span
                            key={lvl}
                            className="w-3.5 h-3.5 rounded-[4px] border border-white/40 inline-block"
                            style={{ backgroundColor: ch.tiers[lvl].bg }}
                            title={IMPACT_LABELS[lvl]}
                          />
                        ))}
                        <span className="text-white/80 ml-0.5">Pico: {ch.maxChannelWeek}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Aviso de canal WhatsApp en gris */}
                {isDisabled && (
                  <div className="px-5 py-2.5 bg-slate-200/80 dark:bg-slate-800/80 border-b border-slate-300 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Este histograma permanece en <strong>gris (inactivo)</strong> hasta que habilitemos la integración oficial de WhatsApp en SADI. Su estructura semanal ya está lista para encenderse automáticamente con datos reales.
                    </span>
                  </div>
                )}

                {/* Matriz semanal tipo Excel Cronograma (S1..Sn) */}
                <div className="overflow-x-auto scrollbar-thin">
                  <table className="w-full border-collapse text-xs min-w-[980px]">
                    <thead>
                      {/* Fila 1: Fechas lunes (estilo franja teal oscuro del Excel Tablero_SADI_Campanas) */}
                      <tr className={isDisabled ? 'bg-slate-500 text-slate-100' : 'bg-[#0F4C5C] text-white'}>
                        <th
                          rowSpan={2}
                          className={`sticky left-0 z-20 text-left px-4 py-2.5 w-[270px] min-w-[270px] max-w-[270px] border-r border-white/15 ${
                            isDisabled ? 'bg-slate-600' : 'bg-[#1B365D]'
                          }`}
                        >
                          <div className="text-[11px] font-black uppercase tracking-wider">
                            Jerarquía (1 · 1.1 · 1.1.1)
                          </div>
                          <div className="text-[9.5px] font-normal text-white/75 mt-0.5">
                            Canal → Curso de Vida → Grupos de Riesgo
                          </div>
                        </th>
                        <th
                          rowSpan={2}
                          className={`sticky left-[270px] z-20 text-center px-2 py-2 w-[74px] min-w-[74px] max-w-[74px] border-r border-white/15 ${
                            isDisabled ? 'bg-slate-600' : 'bg-[#1B365D]'
                          }`}
                          title="Pacientes ÚNICOS intervenidos en este canal (deduplicados; 1 paciente con varias citas cuenta como 1)"
                        >
                          <div className="text-[10px] font-black leading-tight">Pac.</div>
                          <div className="text-[9px] font-semibold text-cyan-200 leading-tight">Únicos</div>
                        </th>
                        <th
                          rowSpan={2}
                          className={`sticky left-[344px] z-20 text-center px-2 py-2 w-[74px] min-w-[74px] max-w-[74px] border-r-2 border-white/25 ${
                            isDisabled ? 'bg-slate-600' : 'bg-[#1B365D]'
                          }`}
                          title="Cantidad TOTAL de intervenciones registradas en el canal dentro de la ventana semanal"
                        >
                          <div className="text-[10px] font-black leading-tight">Interv.</div>
                          <div className="text-[9px] font-semibold text-amber-200 leading-tight">Totales</div>
                        </th>
                        {weeks.map((w) => (
                          <th
                            key={`dt-${w.key}`}
                            className={`px-1 py-2 text-center border-r border-white/10 min-w-[44px] ${
                              w.isCurrentWeek && !isDisabled ? 'bg-cyan-700' : ''
                            }`}
                            title={`Semana que inicia el lunes ${w.startIso} (${w.rangeLabel})`}
                          >
                            <div className="text-[9px] font-bold leading-none whitespace-nowrap">
                              {w.shortLabel}
                            </div>
                            {w.isCurrentWeek && (
                              <span className="inline-block mt-1 px-1 py-0 rounded bg-amber-400 text-slate-950 text-[7.5px] font-black uppercase leading-tight">
                                Hoy
                              </span>
                            )}
                          </th>
                        ))}
                      </tr>
                      {/* Fila 2: Códigos S1..Sn */}
                      <tr className={isDisabled ? 'bg-slate-600 text-slate-200' : 'bg-[#1B365D] text-white'}>
                        {weeks.map((w) => (
                          <th
                            key={`code-${w.key}`}
                            className={`px-1 py-1 text-center text-[9.5px] font-black border-r border-white/10 ${
                              w.isCurrentWeek && !isDisabled ? 'bg-cyan-800 text-amber-200' : ''
                            }`}
                          >
                            {w.code}
                          </th>
                        ))}
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {/* NIVEL 1: FILA RESUMEN TOTAL DEL CANAL */}
                      <tr
                        className={
                          isDisabled
                            ? 'bg-slate-200/70 dark:bg-slate-800/60'
                            : 'bg-slate-50/95 dark:bg-slate-800/70 font-bold'
                        }
                      >
                        <td
                          className={`sticky left-0 z-10 px-4 py-2.5 border-r border-slate-200 dark:border-slate-700 ${
                            isDisabled ? 'bg-slate-200 dark:bg-slate-800' : 'bg-slate-100/95 dark:bg-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="px-1.5 py-0.5 rounded-md text-[9.5px] font-black text-white shrink-0"
                              style={{ backgroundColor: isDisabled ? '#64748B' : ch.accentHex }}
                            >
                              {ch.number}
                            </span>
                            <span className="font-black text-slate-900 dark:text-white text-xs truncate">
                              Total {ch.shortName} (todos los cursos)
                            </span>
                          </div>
                        </td>
                        <td
                          className={`sticky left-[270px] z-10 text-center px-2 py-2 border-r border-slate-200 dark:border-slate-700 ${
                            isDisabled ? 'bg-slate-200 dark:bg-slate-800' : 'bg-slate-100/95 dark:bg-slate-800'
                          }`}
                        >
                          <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[10.5px] font-black bg-teal-100 dark:bg-teal-950/70 text-teal-900 dark:text-teal-200 border border-teal-200 dark:border-teal-800">
                            {ch.uniquePatients}
                          </span>
                        </td>
                        <td
                          className={`sticky left-[344px] z-10 text-center px-2 py-2 border-r-2 border-slate-300 dark:border-slate-600 ${
                            isDisabled ? 'bg-slate-200 dark:bg-slate-800' : 'bg-slate-100/95 dark:bg-slate-800'
                          }`}
                        >
                          <span
                            className="text-xs font-black"
                            style={{ color: isDisabled ? '#64748B' : ch.accentHex }}
                          >
                            {ch.totalInterventions}
                          </span>
                        </td>

                        {weeks.map((w) => {
                          const cell = ch.weeks[w.key];
                          const count = cell?.interventions || 0;
                          const style = getTierStyle(ch, cell?.impact?.level || 0, isDisabled);
                          return (
                            <td
                              key={`ch-${ch.id}-${w.key}`}
                              className={`p-1 text-center border-r border-slate-200/60 dark:border-slate-700/50 ${
                                w.isCurrentWeek && !isDisabled ? 'bg-cyan-50/70 dark:bg-cyan-950/25' : ''
                              }`}
                            >
                              <div
                                onMouseEnter={(e) =>
                                  handleCellEnter(e, {
                                    scope: 'channel',
                                    channelName: ch.name,
                                    channelHex: isDisabled ? '#64748B' : ch.accentHex,
                                    disabled: isDisabled,
                                    title: `${ch.number}. Total ${ch.shortName}`,
                                    week: w,
                                    cell,
                                    byCurso: cell?.byCurso || [],
                                    byRiesgo: cell?.byRiesgo || [],
                                  })
                                }
                                onMouseMove={handleCellMove}
                                onMouseLeave={handleCellLeave}
                                style={style}
                                className={`h-7 rounded-md border flex items-center justify-center text-[10px] font-black transition-transform select-none ${
                                  count > 0 && !isDisabled
                                    ? 'cursor-pointer hover:scale-110 shadow-xs'
                                    : 'cursor-default'
                                }`}
                              >
                                {isDisabled ? '—' : count > 0 ? count : ''}
                              </div>
                            </td>
                          );
                        })}
                      </tr>

                      {/* NIVEL 1.1: CURSOS DE VIDA + NIVEL 1.1.1: GRUPOS DE RIESGO */}
                      {loading ? (
                        <tr>
                          <td colSpan={3 + weeks.length} className="text-center py-8 text-slate-400 text-xs">
                            Cargando interacciones reales desde Supabase...
                          </td>
                        </tr>
                      ) : visibleCursos.length === 0 ? (
                        <tr>
                          <td colSpan={3 + weeks.length} className="text-center py-6 text-slate-400 text-xs">
                            Sin cursos de vida con actividad en esta ventana semanal para {ch.shortName}.
                          </td>
                        </tr>
                      ) : (
                        visibleCursos.map((curso) => {
                          const expKey = `${ch.id}:${curso.key}`;
                          const isExpanded = Boolean(expandedMap[expKey]) && !isDisabled;
                          const visibleRiesgos = showZeroRiskGroups
                            ? curso.riesgos
                            : curso.riesgos.filter((r) => r.hasActivity);
                          const hasRiskOverlap = curso.sumRiskPatients > curso.uniquePatients;

                          return (
                            <React.Fragment key={expKey}>
                              {/* Fila 1.1: Curso de Vida */}
                              <tr
                                className={`transition-colors ${
                                  isDisabled
                                    ? 'bg-slate-100/80 dark:bg-slate-900/50'
                                    : curso.hasActivity
                                    ? 'bg-white dark:bg-slate-900 hover:bg-blue-50/35 dark:hover:bg-slate-800/60'
                                    : 'bg-white/70 dark:bg-slate-900/60 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                                }`}
                              >
                                <td
                                  className={`sticky left-0 z-10 px-3 py-2 border-r border-slate-200 dark:border-slate-700 ${
                                    isDisabled
                                      ? 'bg-slate-100 dark:bg-slate-900'
                                      : 'bg-white dark:bg-slate-900'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    disabled={isDisabled}
                                    onClick={() => toggleCursoRow(ch.id, curso.key)}
                                    className={`w-full flex items-center gap-2 text-left group ${
                                      isDisabled ? 'cursor-not-allowed' : 'cursor-pointer'
                                    }`}
                                    title={
                                      isDisabled
                                        ? 'Canal WhatsApp en espera de habilitación'
                                        : `Clic para ${isExpanded ? 'ocultar' : 'desplegar'} los grupos de riesgo de ${curso.nombre}`
                                    }
                                  >
                                    <span className="text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200 shrink-0">
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5" />
                                      )}
                                    </span>
                                    <span
                                      className="w-5 h-5 rounded-md text-[9.5px] font-black text-white flex items-center justify-center shrink-0"
                                      style={{ backgroundColor: isDisabled ? '#94A3B8' : curso.colorHex }}
                                    >
                                      {curso.letra}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-[9.5px] font-bold text-slate-400 shrink-0">
                                          {curso.hierarchyCode}
                                        </span>
                                        <span className={`text-[11px] font-extrabold truncate ${
                                          curso.hasActivity && !isDisabled
                                            ? 'text-slate-900 dark:text-white'
                                            : 'text-slate-500 dark:text-slate-400'
                                        }`}>
                                          {curso.nombre}
                                        </span>
                                      </div>
                                      <div className="text-[9.5px] text-slate-400 dark:text-slate-500 flex items-center gap-1.5">
                                        <span>{curso.rango}</span>
                                        {!isDisabled && curso.hasActivity && (
                                          <span className="text-teal-700 dark:text-teal-400 font-bold">
                                            · {curso.uniquePatients} pac. ({curso.avgPerPatient}x)
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </button>
                                </td>

                                {/* Pacientes Únicos del Curso de Vida */}
                                <td
                                  className={`sticky left-[270px] z-10 text-center px-2 py-2 border-r border-slate-200 dark:border-slate-700 ${
                                    isDisabled ? 'bg-slate-100 dark:bg-slate-900' : 'bg-white dark:bg-slate-900'
                                  }`}
                                  title={`${curso.uniquePatients} paciente(s) único(s) intervenido(s) en ${curso.nombre} por ${ch.shortName}${hasRiskOverlap ? ` (suman ${curso.sumRiskPatients} en grupos de riesgo porque 1+ paciente tiene varios riesgos)` : ''}`}
                                >
                                  <span
                                    className={`inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[10px] font-black ${
                                      curso.uniquePatients > 0 && !isDisabled
                                        ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800'
                                        : 'text-slate-400 dark:text-slate-600'
                                    }`}
                                  >
                                    {curso.uniquePatients}
                                  </span>
                                </td>

                                {/* Intervenciones Totales del Curso de Vida */}
                                <td
                                  className={`sticky left-[344px] z-10 text-center px-2 py-2 border-r-2 border-slate-200 dark:border-slate-700 ${
                                    isDisabled ? 'bg-slate-100 dark:bg-slate-900' : 'bg-white dark:bg-slate-900'
                                  }`}
                                  title={`${curso.totalInterventions} intervención(es) total(es) (${curso.effectiveInterventions} exitosas, ${curso.pendingInterventions} pendientes, ${curso.failedInterventions} fallidas)`}
                                >
                                  <span
                                    className={`text-[11px] font-black ${
                                      curso.totalInterventions > 0 && !isDisabled
                                        ? 'text-slate-900 dark:text-white'
                                        : 'text-slate-400 dark:text-slate-600'
                                    }`}
                                  >
                                    {curso.totalInterventions}
                                  </span>
                                </td>

                                {/* Bloques semanales del Curso de Vida */}
                                {weeks.map((w) => {
                                  const cell = curso.weeks[w.key];
                                  const count = cell?.interventions || 0;
                                  const style = getTierStyle(ch, cell?.impact?.level || 0, isDisabled);
                                  const channelWeek = ch.weeks[w.key];
                                  return (
                                    <td
                                      key={`c-${expKey}-${w.key}`}
                                      className={`p-1 text-center border-r border-slate-100 dark:border-slate-800 ${
                                        w.isCurrentWeek && !isDisabled ? 'bg-cyan-50/45 dark:bg-cyan-950/20' : ''
                                      }`}
                                    >
                                      <div
                                        onMouseEnter={(e) =>
                                          handleCellEnter(e, {
                                            scope: 'curso',
                                            channelName: ch.name,
                                            channelHex: isDisabled ? '#64748B' : ch.accentHex,
                                            disabled: isDisabled,
                                            title: `${curso.hierarchyCode} · ${curso.letra}. ${curso.nombre}`,
                                            subtitle: curso.rango,
                                            week: w,
                                            cell,
                                            byCurso: channelWeek?.byCurso || [],
                                            byRiesgo: cell?.byRiesgo || [],
                                          })
                                        }
                                        onMouseMove={handleCellMove}
                                        onMouseLeave={handleCellLeave}
                                        style={style}
                                        className={`h-6 rounded-[5px] border flex items-center justify-center text-[9.5px] font-extrabold transition-transform select-none ${
                                          count > 0 && !isDisabled
                                            ? 'cursor-pointer hover:scale-110 shadow-xs'
                                            : 'cursor-default'
                                        }`}
                                      >
                                        {isDisabled ? '' : count > 0 ? count : ''}
                                      </div>
                                    </td>
                                  );
                                })}
                              </tr>

                              {/* Filas 1.1.1: Grupos de Riesgo dentro del Curso de Vida */}
                              {isExpanded &&
                                (visibleRiesgos.length === 0 ? (
                                  <tr className="bg-slate-50/60 dark:bg-slate-900/40">
                                    <td
                                      colSpan={3 + weeks.length}
                                      className="pl-12 py-2 text-[10.5px] italic text-slate-400 dark:text-slate-500"
                                    >
                                      Sin grupos de riesgo intervenidos en {curso.nombre} para esta ventana (activa &quot;Grupos: todos (12)&quot; para ver el catálogo completo).
                                    </td>
                                  </tr>
                                ) : (
                                  visibleRiesgos.map((rg) => (
                                    <tr
                                      key={`${expKey}-r${rg.id}`}
                                      className="bg-slate-50/75 dark:bg-slate-800/35 hover:bg-slate-100/80 dark:hover:bg-slate-800/65 transition-colors"
                                    >
                                      <td className="sticky left-0 z-10 pl-10 pr-3 py-1.5 border-r border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/95">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span className="text-[9px] font-mono font-bold text-slate-400 shrink-0">
                                            {rg.hierarchyCode}
                                          </span>
                                          <span
                                            className={`text-[10.5px] truncate ${
                                              rg.hasActivity
                                                ? 'font-bold text-slate-700 dark:text-slate-200'
                                                : 'text-slate-400 dark:text-slate-500'
                                            }`}
                                            title={rg.nombre}
                                          >
                                            {rg.nombre}
                                          </span>
                                        </div>
                                      </td>
                                      <td className="sticky left-[270px] z-10 text-center px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/95">
                                        <span className={`text-[10px] font-bold ${
                                          rg.uniquePatients > 0
                                            ? 'text-teal-700 dark:text-teal-300'
                                            : 'text-slate-400 dark:text-slate-600'
                                        }`}>
                                          {rg.uniquePatients}
                                        </span>
                                      </td>
                                      <td className="sticky left-[344px] z-10 text-center px-2 py-1.5 border-r-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/95">
                                        <span className={`text-[10px] font-bold ${
                                          rg.totalInterventions > 0
                                            ? 'text-slate-800 dark:text-slate-200'
                                            : 'text-slate-400 dark:text-slate-600'
                                        }`}>
                                          {rg.totalInterventions}
                                        </span>
                                      </td>

                                      {weeks.map((w) => {
                                        const rCell = rg.weeks[w.key];
                                        const count = rCell?.interventions || 0;
                                        const style = getTierStyle(ch, rCell?.impact?.level || 0, false);
                                        const cursoWeek = curso.weeks[w.key];
                                        const channelWeek = ch.weeks[w.key];
                                        return (
                                          <td
                                            key={`r-${expKey}-${rg.id}-${w.key}`}
                                            className={`p-1 text-center border-r border-slate-100 dark:border-slate-800 ${
                                              w.isCurrentWeek ? 'bg-cyan-50/35 dark:bg-cyan-950/15' : ''
                                            }`}
                                          >
                                            <div
                                              onMouseEnter={(e) =>
                                                handleCellEnter(e, {
                                                  scope: 'riesgo',
                                                  channelName: ch.name,
                                                  channelHex: ch.accentHex,
                                                  disabled: false,
                                                  title: `${rg.hierarchyCode} · ${rg.nombre}`,
                                                  subtitle: `Curso: ${curso.letra}. ${curso.nombre}`,
                                                  week: w,
                                                  cell: rCell,
                                                  byCurso: channelWeek?.byCurso || [],
                                                  byRiesgo: cursoWeek?.byRiesgo || [],
                                                })
                                              }
                                              onMouseMove={handleCellMove}
                                              onMouseLeave={handleCellLeave}
                                              style={style}
                                              className={`h-5 rounded-[4px] border flex items-center justify-center text-[9px] font-bold transition-transform select-none ${
                                                count > 0 ? 'cursor-pointer hover:scale-110' : 'cursor-default'
                                              }`}
                                            >
                                              {count > 0 ? count : ''}
                                            </div>
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  ))
                                ))}
                            </React.Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pie de leyenda de impacto */}
                {!isDisabled && (
                  <div className="px-5 py-2.5 bg-slate-50/80 dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-bold text-slate-600 dark:text-slate-300">
                        Leyenda de impacto ({ch.shortName}):
                      </span>
                      {[0, 1, 2, 3, 4].map((lvl) => (
                        <span key={lvl} className="inline-flex items-center gap-1">
                          <span
                            className="w-3 h-3 rounded-[3px] border inline-block"
                            style={{
                              backgroundColor: ch.tiers[lvl].bg,
                              borderColor: ch.tiers[lvl].border,
                            }}
                          />
                          <span>{IMPACT_LABELS[lvl]}</span>
                        </span>
                      ))}
                    </div>
                    <span>
                      Haz clic en cualquier <strong>Curso de Vida (1.1)</strong> para desplegar sus <strong>Grupos de Riesgo (1.1.1)</strong>.
                    </span>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TOOLTIP FLOTANTE INTERACTIVO AL PASAR EL CURSOR SOBRE CUALQUIER SEMANA    */}
      {/* Muestra por separado Cursos de Vida y Grupos de Riesgo de esa semana      */}
      {/* ========================================================================= */}
      {hoverInfo && (
        <div
          style={tooltipStyle}
          className="fixed z-50 pointer-events-none rounded-2xl border border-slate-700/80 bg-slate-950/95 text-slate-100 shadow-2xl backdrop-blur-md p-3.5 text-[11px] space-y-2.5"
        >
          <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: hoverInfo.channelHex }}
                />
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 truncate">
                  {hoverInfo.channelName}
                </span>
              </div>
              <div className="font-black text-white text-xs leading-snug mt-0.5">
                {hoverInfo.title}
              </div>
              {hoverInfo.subtitle && (
                <div className="text-[10px] text-slate-400">{hoverInfo.subtitle}</div>
              )}
            </div>
            <span className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-[10px] font-black text-cyan-300 shrink-0">
              {hoverInfo.week.code}
            </span>
          </div>

          <div className="text-[10px] text-slate-300 flex items-center justify-between">
            <span>{hoverInfo.week.rangeLabel}</span>
            {!hoverInfo.disabled && (
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-[9.5px] font-bold text-white">
                {hoverInfo.cell?.impact?.label || 'Sin actividad'}
              </span>
            )}
          </div>

          {hoverInfo.disabled ? (
            <div className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 text-[10.5px]">
              Canal WhatsApp en espera de habilitación (sin interacciones activas).
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="block text-[9.5px] text-slate-400 font-semibold">Pacientes únicos</span>
                  <span className="text-base font-black text-teal-300">
                    {hoverInfo.cell?.uniquePatients || 0}
                  </span>
                </div>
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="block text-[9.5px] text-slate-400 font-semibold">Intervenciones</span>
                  <span className="text-base font-black text-white">
                    {hoverInfo.cell?.interventions || 0}
                  </span>
                </div>
              </div>

              {(hoverInfo.cell?.interventions || 0) > 0 && (
                <div className="flex items-center justify-between text-[10px] px-1 text-slate-300">
                  <span className="text-emerald-400 font-bold">✓ {hoverInfo.cell.effective} exitosas</span>
                  <span className="text-amber-300 font-bold">• {hoverInfo.cell.pending} pend.</span>
                  <span className="text-rose-400 font-bold">✕ {hoverInfo.cell.failed} fallidas</span>
                </div>
              )}

              {/* Desglose por Cursos de Vida en esa semana (por separado) */}
              <div className="pt-1.5 border-t border-slate-800">
                <div className="text-[9.5px] font-black uppercase tracking-wider text-cyan-300 mb-1">
                  Cursos de Vida ({hoverInfo.week.code})
                </div>
                {hoverInfo.byCurso.length > 0 ? (
                  <div className="space-y-1 max-h-24 overflow-hidden">
                    {hoverInfo.byCurso.slice(0, 5).map((bc) => (
                      <div key={bc.key} className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="truncate text-slate-200 flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: bc.colorHex }}
                          />
                          {bc.letra}. {bc.nombre}
                        </span>
                        <span className="font-bold text-white whitespace-nowrap">
                          {bc.interventions} int. · <span className="text-teal-300">{bc.uniquePatients} pac.</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10px] text-slate-500 italic">Sin interacciones esta semana.</div>
                )}
              </div>

              {/* Desglose por Grupos de Riesgo en esa semana (por separado) */}
              <div className="pt-1.5 border-t border-slate-800">
                <div className="text-[9.5px] font-black uppercase tracking-wider text-amber-300 mb-1">
                  Grupos de Riesgo ({hoverInfo.week.code})
                </div>
                {hoverInfo.byRiesgo.length > 0 ? (
                  <div className="space-y-1 max-h-28 overflow-hidden">
                    {hoverInfo.byRiesgo.slice(0, 6).map((br) => (
                      <div key={br.id} className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="truncate text-slate-200">{br.nombre}</span>
                        <span className="font-bold text-white whitespace-nowrap">
                          {br.interventions} int. · <span className="text-teal-300">{br.uniquePatients} pac.</span>
                        </span>
                      </div>
                    ))}
                    {hoverInfo.byRiesgo.length > 6 && (
                      <div className="text-[9.5px] text-slate-400 italic">
                        +{hoverInfo.byRiesgo.length - 6} grupo(s) más…
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[10px] text-slate-500 italic">Sin grupos intervenidos esta semana.</div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </Layout>
  );
}
