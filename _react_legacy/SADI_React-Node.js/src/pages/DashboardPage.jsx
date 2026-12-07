// ==============================================================================
// DashboardPage.jsx — CENTRO DE COMANDO Y TABLERO DE ANALÍTICAS SADI
// - 100% libre de emojis: iconos vectoriales SVG y gráficas SVG nativas.
// - Gráficas minimalizadas en vivo de cada módulo de SADI con navegación directa
//   al hacer clic (/histograma, /reports, /demanda-resolucion, /ivr-schedule,
//   /mapa-campanas, /billing, /patients, /campaigns).
// - Conectado exclusivamente a datos reales del Núcleo SADI (PostgreSQL 17).
// ==============================================================================

import React, { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { Helmet } from 'react-helmet';
import { useNavigate } from 'react-router-dom';
import Layout from '@/components/Layout';
import {
  Users,
  Loader2,
  Activity,
  MessageCircle,
  Smartphone,
  Mail,
  PhoneCall,
  CheckCircle2,
  XCircle,
  Eye,
  X,
  RefreshCw,
  ArrowUpRight,
  Radio,
  Layers,
  Send,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  DEFAULT_HOSPITAL_ID,
  CHANNEL_AVAILABILITY,
  sanitizeUuid,
  getColombiaTodayIso,
} from '@/lib/sadiCore';
import { useAuth } from '@/contexts/AuthContext';
import { withTimeout } from '@/lib/utils';
import { reportsAnalysisService } from '@/services/reportsAnalysisService';
import { billingService } from '@/services/billingService';
import {
  buildWeeklyBlocks,
  getMondayOfWeekIso,
  addDaysIso,
  aggregateWeeklyHistogram,
  fetchRealHistogramEvents,
} from '@/services/histogramService';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import UnansweredResolutionCallsPanel from '@/components/UnansweredResolutionCallsPanel';
import {
  DemographyVectorIcon,
  SvgRadialGauge,
  SvgDonutChart,
  MiniHistogramCard,
  MiniCursosVidaCard,
  MiniRiskGroupsCard,
  MiniCronogramaCard,
  MiniGeoMapCard,
  MiniBillingCard,
} from '@/components/DashboardAnalyticsWidgets';

const normalizeStatus = (status) => (status || '').toLowerCase().trim();

const getEffectiveCampaignStatus = (campaign) => {
  const destinatarios = Number(campaign?.destinatarios) || 0;
  const enviados = Number(campaign?.enviados) || 0;
  const entregados = Number(campaign?.entregados) || 0;
  const fallidos = Number(campaign?.fallidos) || 0;

  const processed = entregados + fallidos;
  const raw = normalizeStatus(campaign?.estado || campaign?.status);

  if (destinatarios > 0 && processed >= destinatarios) return 'Completada';
  if (raw === 'activa' || raw === 'active' || raw === 'enviando') return 'Activa';
  if (enviados > 0 || entregados > 0 || fallidos > 0) return 'Activa';
  if (raw === 'programada' || raw === 'scheduled') return 'Programada';
  if (raw === 'completada' || raw === 'completed') return 'No Enviada';

  return 'Programada';
};

const CANAL_META = {
  whatsapp: {
    label: 'WhatsApp',
    color: '#64748B',
    badge: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  sms: {
    label: 'SMS',
    color: '#EA580C',
    badge: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800/60',
  },
  email: {
    label: 'E-Mail',
    color: '#6366F1',
    badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800/60',
  },
  call: {
    label: 'Llamada',
    color: '#0D9488',
    badge: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800/60',
  },
};

const DashboardPage = () => {
  const { user, reload, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const [stats, setStats] = useState({
    totalPatients: 0,
    deliveryRate: '0.0',
  });

  const [effectiveness, setEffectiveness] = useState({
    total: 0,
    efectivas: 0,
    fallidas: 0,
    pctEfectivas: '0.0',
    pctFallidas: '0.0',
  });

  const [channelTotals, setChannelTotals] = useState({
    whatsapp: 0,
    sms: 0,
    email: 0,
    call: 0,
  });

  const [recentCommunications, setRecentCommunications] = useState([]);
  const [porCursoVida, setPorCursoVida] = useState([]);
  const [porGrupoRiesgo, setPorGrupoRiesgo] = useState([]);
  const [traceChannelFilter, setTraceChannelFilter] = useState(null);

  const [campaignStats, setCampaignStats] = useState({
    enProgreso: 0,
    completadas: 0,
    programadas: 0,
    hombres: 0,
    mujeres: 0,
    ninos: 0,
    ninas: 0,
  });

  // Datos en vivo para los 6 widgets minimalizados del Centro de Analíticas
  const [histogramEvents, setHistogramEvents] = useState([]);
  const [cronogramaSummary, setCronogramaSummary] = useState(null);
  const [quotaStatus, setQuotaStatus] = useState(null);
  const [geoClusters, setGeoClusters] = useState([]);
  const [billingData, setBillingData] = useState(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [hospitalId, setHospitalId] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const attemptedReloadRef = useRef(false);

  const hospitalIdForQueries = useMemo(() => {
    if (!user) return null;
    if (user.role === 'super_admin') return null;
    const rawId = user.hospitalId || user.hospital_id || user.Hospital_ID;
    return sanitizeUuid(rawId) || DEFAULT_HOSPITAL_ID;
  }, [user]);

  const fetchPatientsSummary = useCallback(async (hospital_id) => {
    try {
      const { data: rpcRows, error: rpcErr } = await withTimeout(
        supabase.rpc('get_dashboard_patient_demography', {
          p_hospital_id: hospital_id || null,
        }),
        15000
      );

      if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
        const row = rpcRows[0];
        return {
          count: Number(row.total_patients || 0),
          demography: {
            hombres: Number(row.hombres || 0),
            mujeres: Number(row.mujeres || 0),
            ninos: Number(row.ninos || 0),
            ninas: Number(row.ninas || 0),
          },
          patients: [],
        };
      }

      let query = supabase
        .from('patients')
        .select('patient_id, sex, birthdate', { count: 'exact' });

      if (hospital_id) query = query.eq('hospital_id', hospital_id);

      const { data, count, error } = await withTimeout(query, 12000);
      if (error) throw error;
      const list = data || [];
      return {
        count: typeof count === 'number' ? count : list.length,
        demography: null,
        patients: list,
      };
    } catch {
      return { count: 0, demography: null, patients: [] };
    }
  }, []);

  const fetchCampaigns = useCallback(async (hospital_id) => {
    try {
      let query = supabase.from('campaigns').select('*');
      if (hospital_id) query = query.eq('hospital_id', hospital_id);

      const { data, error } = await withTimeout(query, 12000);
      if (error) throw error;
      return data || [];
    } catch {
      return [];
    }
  }, []);

  const fetchHospitalCommunications = useCallback(async (hospital_id) => {
    try {
      const matrix = await withTimeout(
        reportsAnalysisService.getChannelMatrixHeader(hospital_id),
        15000
      );
      const totales = matrix?.totales || {};
      const eff = matrix?.effectiveness || {};
      return {
        channels: {
          whatsapp: Number(totales.whatsapp || 0),
          sms: Number(totales.sms || 0),
          email: Number(totales.email || 0),
          call: Number(totales.call || 0),
        },
        effectiveness: {
          total: Number(eff.total || 0),
          efectivas: Number(eff.efectivas || 0),
          fallidas: Number(eff.fallidas || 0),
          pctEfectivas: Number(eff.pct_efectivas || 0).toFixed(1),
          pctFallidas: Number(eff.pct_fallidas || 0).toFixed(1),
        },
        recentCommunications: Array.isArray(matrix?.recentCommunications)
          ? matrix.recentCommunications
          : [],
        porCursoVida: Array.isArray(matrix?.porCursoVida) ? matrix.porCursoVida : [],
        porGrupoRiesgo: Array.isArray(matrix?.porGrupoRiesgo) ? matrix.porGrupoRiesgo : [],
      };
    } catch {
      return {
        channels: { whatsapp: 0, sms: 0, email: 0, call: 0 },
        effectiveness: {
          total: 0,
          efectivas: 0,
          fallidas: 0,
          pctEfectivas: '0.0',
          pctFallidas: '0.0',
        },
        recentCommunications: [],
        porCursoVida: [],
        porGrupoRiesgo: [],
      };
    }
  }, []);

  const fetchExtendedAnalytics = useCallback(async (hospital_id) => {
    const todayIso = getColombiaTodayIso(new Date());
    const curYear = Number(todayIso.slice(0, 4)) || 2026;
    const curMonth = Number(todayIso.slice(5, 7)) || 12;

    const [histRows, cronoRes, quotaRes, geoRes, billRes] = await Promise.all([
      fetchRealHistogramEvents({ hospitalId: hospital_id }).catch(() => []),
      withTimeout(
        supabase.rpc('get_cronograma_res3280_summary', {
          p_hospital_id: hospital_id || null,
          p_year: curYear,
        }),
        15000
      ).catch(() => ({ data: null })),
      withTimeout(
        supabase.rpc('get_daily_call_quota_status', {
          p_hospital_id: hospital_id || null,
        }),
        12000
      ).catch(() => ({ data: null })),
      withTimeout(
        supabase.rpc('get_hospital_geo_population_heatmap', {
          p_hospital_id: hospital_id || null,
        }),
        15000
      ).catch(() => ({ data: null })),
      withTimeout(
        billingService.getMonthlyBillingData(curYear, curMonth, hospital_id),
        15000
      ).catch(() => null),
    ]);

    setHistogramEvents(Array.isArray(histRows) ? histRows : []);
    setCronogramaSummary(cronoRes?.data || null);
    setQuotaStatus(quotaRes?.data || null);
    setGeoClusters(Array.isArray(geoRes?.data?.clusters) ? geoRes.data.clusters : []);
    setBillingData(billRes || null);
  }, []);

  const calculateAgeFromBirthdate = (birthdate) => {
    if (!birthdate) return null;
    const birth = new Date(birthdate);
    if (isNaN(birth.getTime())) return null;
    const today = new Date();
    let age = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
      age--;
    }
    return age;
  };

  const calculateCampaignStats = useCallback((campaigns = [], realPatients = [], serverDemography = null) => {
    const statuses = campaigns.map(getEffectiveCampaignStatus);
    const enProgreso = statuses.filter((s) => s === 'Activa').length;
    const completadas = statuses.filter((s) => s === 'Completada').length;
    const programadas = statuses.filter((s) => s === 'Programada' || s === 'No Enviada').length;

    let hombres = 0;
    let mujeres = 0;
    let ninos = 0;
    let ninas = 0;

    if (serverDemography) {
      hombres = Number(serverDemography.hombres || 0);
      mujeres = Number(serverDemography.mujeres || 0);
      ninos = Number(serverDemography.ninos || 0);
      ninas = Number(serverDemography.ninas || 0);
    } else {
      (realPatients || []).forEach((p) => {
        const sexNorm = String(p?.sex || p?.sexo || '').trim().toLowerCase();
        const isFemale = sexNorm === 'f' || sexNorm === 'femenino' || sexNorm === 'mujer' || sexNorm === 'female';
        const age = calculateAgeFromBirthdate(p?.birthdate || p?.fecha_nacimiento);
        if (age !== null && age < 18) {
          if (isFemale) ninas++;
          else ninos++;
        } else {
          if (isFemale) mujeres++;
          else hombres++;
        }
      });
    }

    setCampaignStats({
      enProgreso,
      completadas,
      programadas,
      hombres,
      mujeres,
      ninos,
      ninas,
    });
  }, []);

  const loadDashboardData = useCallback(async (hospital_id, { silent = false } = {}) => {
    try {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);

      const [patientsSummary, campaignsData, commData] = await Promise.all([
        fetchPatientsSummary(hospital_id),
        fetchCampaigns(hospital_id),
        fetchHospitalCommunications(hospital_id),
        fetchExtendedAnalytics(hospital_id),
      ]);

      setStats({
        totalPatients: patientsSummary.count,
        deliveryRate: commData.effectiveness.pctEfectivas,
      });

      setEffectiveness(commData.effectiveness);
      setChannelTotals(commData.channels);
      setRecentCommunications(commData.recentCommunications);
      setPorCursoVida(commData.porCursoVida);
      setPorGrupoRiesgo(commData.porGrupoRiesgo);
      calculateCampaignStats(campaignsData, patientsSummary.patients, patientsSummary.demography);
      setLastUpdatedAt(new Date());
    } catch (err) {
      setError(err?.message || 'Error cargando tablero de analíticas');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [calculateCampaignStats, fetchCampaigns, fetchExtendedAnalytics, fetchHospitalCommunications, fetchPatientsSummary]);

  useEffect(() => {
    if (!user) return;
    attemptedReloadRef.current = false;
  }, [user?.id, user?.email, user?.role]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) return;
    if (user.role !== 'super_admin' && !hospitalIdForQueries) {
      if (!attemptedReloadRef.current) {
        attemptedReloadRef.current = true;
        setError(null);
        setLoading(true);
        Promise.resolve(reload?.()).finally(() => {});
        return;
      }
      setError('No se pudo identificar el hospital del usuario.');
      setLoading(false);
      return;
    }

    setHospitalId(hospitalIdForQueries);
    loadDashboardData(hospitalIdForQueries);
  }, [authLoading, hospitalIdForQueries, loadDashboardData, reload, user]);

  useEffect(() => {
    if (!user) return;
    if (user.role !== 'super_admin' && !hospitalIdForQueries) return;

    const intervalId = setInterval(() => {
      loadDashboardData(hospitalIdForQueries, { silent: true });
    }, 45000);

    return () => clearInterval(intervalId);
  }, [hospitalIdForQueries, loadDashboardData, user]);

  // Modelo semanal resumido (10 semanas cubriendo histórico reciente + semana actual)
  const todayIso = useMemo(() => getColombiaTodayIso(new Date()), []);
  const histogramWeeks = useMemo(
    () => buildWeeklyBlocks(addDaysIso(getMondayOfWeekIso(todayIso), -42), 10, todayIso),
    [todayIso]
  );
  const histogramModel = useMemo(
    () => aggregateWeeklyHistogram({ events: histogramEvents, weeks: histogramWeeks }),
    [histogramEvents, histogramWeeks]
  );

  const whatsappUnavailable = !CHANNEL_AVAILABILITY.whatsapp && channelTotals.whatsapp === 0;
  const channelCards = [
    {
      key: 'call',
      label: 'Llamadas IA',
      value: channelTotals.call,
      caption: 'Voz saliente OpenVox',
      icon: PhoneCall,
      color: '#0D9488',
      iconBg: 'bg-teal-600',
      cardBg: 'bg-teal-50/80 dark:bg-teal-950/35 border-teal-300 dark:border-teal-700/80 shadow-sm',
      valueColor: 'text-teal-700 dark:text-teal-300',
    },
    {
      key: 'sms',
      label: 'SMS',
      value: channelTotals.sms,
      caption: 'Mensajes GSM enviados',
      icon: Smartphone,
      color: '#EA580C',
      iconBg: 'bg-orange-500',
      cardBg: 'bg-orange-50/80 dark:bg-orange-950/35 border-orange-300 dark:border-orange-700/80 shadow-sm',
      valueColor: 'text-orange-700 dark:text-orange-300',
    },
    {
      key: 'email',
      label: 'E-Mail',
      value: channelTotals.email,
      caption: 'Correos corporativos',
      icon: Mail,
      color: '#6366F1',
      iconBg: 'bg-indigo-500',
      cardBg: 'bg-indigo-50/80 dark:bg-indigo-950/35 border-indigo-300 dark:border-indigo-700/80 shadow-sm',
      valueColor: 'text-indigo-700 dark:text-indigo-300',
    },
    {
      key: 'whatsapp',
      label: whatsappUnavailable ? 'WhatsApp (Inactivo)' : 'WhatsApp',
      value: channelTotals.whatsapp,
      caption: whatsappUnavailable ? 'Pendiente de integración' : 'Mensajes enviados',
      icon: MessageCircle,
      color: '#64748B',
      disabled: whatsappUnavailable,
      iconBg: whatsappUnavailable ? 'bg-slate-400 dark:bg-slate-600' : 'bg-emerald-500',
      cardBg: whatsappUnavailable
        ? 'bg-slate-100 dark:bg-slate-800/50 border-slate-300 dark:border-slate-700 opacity-75 cursor-not-allowed'
        : 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-300 dark:border-emerald-700/80 shadow-sm',
      valueColor: whatsappUnavailable ? 'text-slate-500 dark:text-slate-400' : 'text-emerald-700 dark:text-emerald-300',
    },
  ];

  const totalCommunications =
    channelTotals.whatsapp + channelTotals.sms + channelTotals.email + channelTotals.call;

  const channelDonutSegments = useMemo(
    () => [
      { key: 'call', label: 'Llamadas IA', value: channelTotals.call, color: '#0D9488' },
      { key: 'sms', label: 'SMS', value: channelTotals.sms, color: '#EA580C' },
      { key: 'email', label: 'E-Mail', value: channelTotals.email, color: '#6366F1' },
      { key: 'whatsapp', label: 'WhatsApp', value: channelTotals.whatsapp, color: '#10B981' },
    ],
    [channelTotals]
  );

  const demographyItems = useMemo(
    () => [
      { key: 'hombres', label: 'Hombres', value: campaignStats.hombres, color: '#4F46E5', barClass: 'bg-indigo-600', iconClass: 'text-indigo-600 bg-indigo-50 dark:text-indigo-300 dark:bg-indigo-950/60' },
      { key: 'mujeres', label: 'Mujeres', value: campaignStats.mujeres, color: '#DB2777', barClass: 'bg-pink-600', iconClass: 'text-pink-600 bg-pink-50 dark:text-pink-300 dark:bg-pink-950/60' },
      { key: 'ninos', label: 'Niños', value: campaignStats.ninos, color: '#0891B2', barClass: 'bg-cyan-600', iconClass: 'text-cyan-600 bg-cyan-50 dark:text-cyan-300 dark:bg-cyan-950/60' },
      { key: 'ninas', label: 'Niñas', value: campaignStats.ninas, color: '#7C3AED', barClass: 'bg-violet-600', iconClass: 'text-violet-600 bg-violet-50 dark:text-violet-300 dark:bg-violet-950/60' },
    ],
    [campaignStats]
  );

  const totalDemography = Math.max(
    1,
    campaignStats.hombres + campaignStats.mujeres + campaignStats.ninos + campaignStats.ninas
  );

  const totalCampaignsCount =
    campaignStats.enProgreso + campaignStats.completadas + campaignStats.programadas;

  const dailyCap = Number(quotaStatus?.daily_cap || 500);
  const usedToday = Number(quotaStatus?.used_today || 0);
  const remainingToday = Math.max(0, Number(quotaStatus?.remaining_today ?? dailyCap - usedToday));
  const usedQuotaPct = dailyCap > 0 ? Math.round(((dailyCap - remainingToday) / dailyCap) * 100) : 0;

  const filteredTraceList = useMemo(() => {
    if (!traceChannelFilter || traceChannelFilter === 'all') return recentCommunications;
    return recentCommunications.filter((ev) => ev.canal === traceChannelFilter);
  }, [recentCommunications, traceChannelFilter]);

  if (loading) {
    return (
      <Layout>
        <Helmet>
          <title>Dashboard Analítico - SADI</title>
          <meta name="description" content="Tablero de analíticas y control operativo SADI" />
        </Helmet>
        <div className="flex items-center justify-center h-96">
          <div className="text-center">
            <Loader2 className="h-11 w-11 animate-spin text-blue-600 dark:text-blue-400 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
              Cargando analíticas del Núcleo SADI...
            </p>
          </div>
        </div>
      </Layout>
    );
  }

  if (error) {
    return (
      <Layout>
        <Helmet>
          <title>Dashboard Analítico - SADI</title>
        </Helmet>
        <div className="flex items-center justify-center h-96">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-md p-8 max-w-md text-center">
            <Activity className="h-10 w-10 text-rose-500 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1.5">
              Error al cargar el tablero analítico
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">{error}</p>
            <button
              type="button"
              onClick={() => loadDashboardData(hospitalId)}
              className="px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 transition-colors"
            >
              Reintentar
            </button>
          </div>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <Helmet>
        <title>Dashboard Analítico - SADI</title>
        <meta name="description" content="Tablero ejecutivo de analíticas y demanda inducida SADI" />
      </Helmet>

      <div className="-m-2 sm:-m-4 lg:-m-6 p-3 sm:p-5 lg:p-6 min-h-[calc(100vh-3.5rem)] bg-[#E7EDF4] dark:bg-slate-950 space-y-6 pb-10">
        {/* ================================================================= */}
        {/* ENCABEZADO EJECUTIVO DE ANALÍTICAS (CERO EMOJIS · SVG PURO)       */}
        {/* ================================================================= */}
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-slate-950 via-[#102A4C] to-[#0F4C5C] text-white p-5 sm:p-6 shadow-lg border border-slate-700/90">
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute right-0 top-0 h-full w-72 opacity-15"
            viewBox="0 0 280 140"
            fill="none"
          >
            <path d="M0 120 Q70 70 140 88 T280 30" stroke="#38BDF8" strokeWidth="2" />
            <path d="M0 135 Q85 95 160 105 T280 55" stroke="#2DD4BF" strokeWidth="1.5" strokeDasharray="4 4" />
            <circle cx="140" cy="88" r="3.5" fill="#38BDF8" />
            <circle cx="215" cy="58" r="3.5" fill="#2DD4BF" />
            <circle cx="268" cy="34" r="4" fill="#E0F2FE" />
          </svg>

          <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Núcleo SADI en vivo
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/10 text-sky-200 border border-white/15">
                  Resolución 3280 · Demanda Inducida
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
                Tablero de Analíticas
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl">
                Resumen ejecutivo en tiempo real de {user?.hospital_name || 'EPS SADI Salud'}. Haz clic en cualquier métrica o gráfica para abrir su módulo de análisis completo.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {lastUpdatedAt && (
                <span className="text-[11px] font-medium text-slate-300 bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl">
                  Actualizado: {lastUpdatedAt.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              )}
              <button
                type="button"
                onClick={() => loadDashboardData(hospitalId, { silent: true })}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-white/10 hover:bg-white/20 text-white border border-white/20 transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>
          </div>
        </div>

        {/* ================================================================= */}
        {/* FRANJA DE 4 KPIs EJECUTIVOS CON MEDIDORES SVG (TODOS CLICKEABLES) */}
        {/* ================================================================= */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* KPI 1: Población Censada -> /patients */}
          <button
            type="button"
            onClick={() => navigate('/patients')}
            className="group text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 border-t-[3px] border-t-blue-600 rounded-2xl p-5 shadow-[0_3px_10px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] hover:shadow-lg hover:border-blue-500 dark:hover:border-blue-400 hover:-translate-y-0.5 transition-all flex flex-col justify-between gap-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Población Censada
                </p>
                <p className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight mt-1">
                  {typeof stats.totalPatients === 'number'
                    ? stats.totalPatients.toLocaleString('es-CO')
                    : stats.totalPatients}
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800 shadow-sm">
                <Users className="h-5 w-5" />
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="w-full h-1.5 rounded-full overflow-hidden flex bg-slate-200 dark:bg-slate-800">
                {demographyItems.map((d) => (
                  <div
                    key={d.key}
                    style={{ width: `${(d.value / totalDemography) * 100}%`, backgroundColor: d.color }}
                    className="h-full"
                  />
                ))}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                <span>Pacientes reales en BD SADI</span>
                <span className="inline-flex items-center gap-0.5 font-bold text-blue-600 dark:text-blue-400 group-hover:translate-x-0.5 transition-transform">
                  Pacientes <ArrowUpRight className="w-3 h-3" />
                </span>
              </div>
            </div>
          </button>

          {/* KPI 2: Efectividad Multicanal -> /reports */}
          <button
            type="button"
            onClick={() => navigate('/reports')}
            className="group text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 border-t-[3px] border-t-emerald-600 rounded-2xl p-5 shadow-[0_3px_10px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] hover:shadow-lg hover:border-emerald-500 dark:hover:border-emerald-400 hover:-translate-y-0.5 transition-all flex flex-col justify-between gap-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Efectividad Multicanal
                </p>
                <p className="text-2xl sm:text-3xl font-black text-emerald-700 dark:text-emerald-400 tracking-tight mt-1">
                  {effectiveness.pctEfectivas}%
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {effectiveness.total.toLocaleString('es-CO')} evaluadas
                </p>
              </div>
              <SvgRadialGauge
                pct={parseFloat(effectiveness.pctEfectivas) || 0}
                color="#10B981"
                size={56}
                strokeWidth={6}
                label={`${Math.round(parseFloat(effectiveness.pctEfectivas) || 0)}%`}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[10.5px] pt-2 border-t border-slate-200 dark:border-slate-800">
              <span className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {effectiveness.efectivas} efectivas
              </span>
              <span className="inline-flex items-center gap-1 font-bold text-rose-600 dark:text-rose-400">
                <XCircle className="w-3.5 h-3.5" />
                {effectiveness.fallidas} fallidas
              </span>
            </div>
          </button>

          {/* KPI 3: Cupo Operativo Diario -> /ivr-schedule */}
          <button
            type="button"
            onClick={() => navigate('/ivr-schedule')}
            className="group text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 border-t-[3px] border-t-teal-600 rounded-2xl p-5 shadow-[0_3px_10px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] hover:shadow-lg hover:border-teal-500 dark:hover:border-teal-400 hover:-translate-y-0.5 transition-all flex flex-col justify-between gap-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Cupo Diario Voz IA
                </p>
                <p className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight mt-1">
                  {remainingToday}
                  <span className="text-sm font-bold text-slate-500 dark:text-slate-400"> / {dailyCap}</span>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Disponibles hoy · {usedToday} realizadas
                </p>
              </div>
              <SvgRadialGauge
                pct={usedQuotaPct}
                color="#0D9488"
                size={56}
                strokeWidth={6}
                label={`${usedQuotaPct}%`}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-slate-800">
              <span>Res. 3280: {Number(quotaStatus?.reserved_resolucion || 0)} res.</span>
              <span className="inline-flex items-center gap-0.5 font-bold text-teal-700 dark:text-teal-400 group-hover:translate-x-0.5 transition-transform">
                Cronograma <ArrowUpRight className="w-3 h-3" />
              </span>
            </div>
          </button>

          {/* KPI 4: Comunicaciones Acumuladas -> abre trazabilidad detallada */}
          <button
            type="button"
            onClick={() => setTraceChannelFilter('all')}
            className="group text-left bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 border-t-[3px] border-t-indigo-600 rounded-2xl p-5 shadow-[0_3px_10px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] hover:shadow-lg hover:border-indigo-500 dark:hover:border-indigo-400 hover:-translate-y-0.5 transition-all flex flex-col justify-between gap-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Intervenciones Totales
                </p>
                <p className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight mt-1">
                  {totalCommunications.toLocaleString('es-CO')}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Tasa de entrega: <strong className="text-indigo-700 dark:text-indigo-300">{stats.deliveryRate}%</strong>
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800 shadow-sm">
                <Radio className="h-5 w-5" />
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-slate-800">
              <span>Llamadas, SMS y E-Mail</span>
              <span className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400">
                <Eye className="w-3 h-3" />
                Trazabilidad
              </span>
            </div>
          </button>
        </div>

        {/* ================================================================= */}
        {/* SECCIÓN PRINCIPAL DE ANALÍTICAS MINIMALIZADAS (6 GRÁFICAS -> MÓDULOS) */}
        {/* ================================================================= */}
        <section className="rounded-2xl bg-slate-200/60 dark:bg-slate-900/50 border border-slate-300/95 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-300/80 dark:border-slate-800">
            <div className="flex items-center gap-2.5">
              <span className="p-2 rounded-xl bg-slate-900 dark:bg-blue-600 text-white shadow-sm">
                <Layers className="w-4 h-4" />
              </span>
              <div>
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight">
                  Centro de Analíticas por Módulo
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Vistas minimalizadas en tiempo real de todas las secciones de SADI · Haz clic en cualquiera para profundizar
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            <MiniHistogramCard
              histogramModel={histogramModel}
              histogramWeeks={histogramWeeks}
              onNavigate={() => navigate('/histograma')}
            />
            <MiniCursosVidaCard
              porCursoVida={porCursoVida}
              onNavigate={() => navigate('/reports')}
            />
            <MiniRiskGroupsCard
              porGrupoRiesgo={porGrupoRiesgo}
              onNavigate={() => navigate('/demanda-resolucion')}
            />
            <MiniCronogramaCard
              cronogramaSummary={cronogramaSummary}
              quotaStatus={quotaStatus}
              onNavigate={() => navigate('/ivr-schedule')}
            />
            <MiniGeoMapCard
              geoClusters={geoClusters}
              onNavigate={() => navigate('/mapa-campanas')}
            />
            <MiniBillingCard
              billingData={billingData}
              onNavigate={() => navigate('/billing')}
            />
          </div>
        </section>

        {/* ================================================================= */}
        {/* DETALLE OPERATIVO: COMUNICACIONES POR CANAL + DEMOGRAFÍA SVG      */}
        {/* ================================================================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Izquierda (7 cols): Comunicaciones por Canal + Donut SVG */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl overflow-hidden shadow-[0_3px_12px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] flex flex-col justify-between">
            <div className="flex flex-wrap items-start justify-between gap-3 px-5 sm:px-6 py-4 bg-slate-50/95 dark:bg-slate-800/75 border-b border-slate-200 dark:border-slate-700">
              <div>
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight">
                  Comunicaciones Realizadas por Canal
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Haz clic en un canal activo para inspeccionar su trazabilidad paciente por paciente
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTraceChannelFilter('all')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-white hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 shadow-sm transition-colors"
              >
                <Eye className="h-3.5 w-3.5" />
                Ver historial ({totalCommunications.toLocaleString('es-CO')})
              </button>
            </div>

            <div className="p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-[148px_1fr] items-center gap-5 flex-1">
              <div className="flex flex-col items-center justify-center p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-300/90 dark:border-slate-700 shadow-sm">
                <SvgDonutChart
                  segments={channelDonutSegments}
                  size={116}
                  thickness={16}
                  centerValue={totalCommunications.toLocaleString('es-CO')}
                  centerLabel="Acumulado"
                />
                <span className="mt-2 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Mix de canales
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {channelCards.map((channel) => {
                  const Icon = channel.icon;
                  const sharePct =
                    totalCommunications > 0
                      ? ((channel.value / totalCommunications) * 100).toFixed(0)
                      : '0';
                  return (
                    <button
                      type="button"
                      key={channel.key}
                      disabled={Boolean(channel.disabled)}
                      title={channel.disabled ? 'Canal WhatsApp pendiente de integración' : `Ver trazabilidad de ${channel.label}`}
                      onClick={() => !channel.disabled && setTraceChannelFilter(channel.key)}
                      className={`text-left rounded-xl border p-4 transition-all ${
                        channel.disabled ? '' : 'hover:shadow-md hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-blue-500'
                      } ${channel.cardBg}`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                          {channel.label}
                        </span>
                        <div className={`${channel.iconBg} p-2 rounded-lg shadow-sm`}>
                          <Icon className="h-4 w-4 text-white" />
                        </div>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className={`text-2xl font-black tracking-tight ${channel.valueColor}`}>
                          {channel.value.toLocaleString('es-CO')}
                        </p>
                        {!channel.disabled && (
                          <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400">
                            {sharePct}%
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                        {channel.caption}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Derecha (5 cols): Demografía Vectorial SVG (SIN emojis) + Estado de Campañas */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl overflow-hidden shadow-[0_3px_12px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] flex flex-col justify-between">
            {/* Cabecera Demografía -> /patients */}
            <div className="flex items-center justify-between gap-2 px-5 sm:px-6 py-4 bg-slate-50/95 dark:bg-slate-800/75 border-b border-slate-200 dark:border-slate-700">
              <div>
                <h2 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                  Demografía Clínica
                </h2>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  Distribución por sexo y ciclo etario
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/patients')}
                className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10.5px] font-bold text-blue-700 dark:text-blue-300 bg-white dark:bg-slate-900 border border-blue-300 dark:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 shadow-sm transition-colors"
              >
                Pacientes <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>

            <div className="p-5 sm:p-6 space-y-5 flex-1 flex flex-col justify-between">
              <div className="flex items-center gap-4">
                <SvgDonutChart
                  segments={demographyItems}
                  size={104}
                  thickness={14}
                  centerValue={typeof stats.totalPatients === 'number' ? stats.totalPatients.toLocaleString('es-CO') : '0'}
                  centerLabel="Censo"
                />

                <div className="flex-1 space-y-2.5 min-w-0">
                  {demographyItems.map((demo) => {
                    const pct = ((demo.value / totalDemography) * 100).toFixed(1);
                    return (
                      <div key={demo.key} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200">
                            <span className={`p-1 rounded-md border border-slate-200/80 dark:border-slate-700 ${demo.iconClass}`}>
                              <DemographyVectorIcon type={demo.key} className="w-3.5 h-3.5" />
                            </span>
                            {demo.label}
                          </span>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {demo.value.toLocaleString('es-CO')}
                            <span className="text-[10px] font-medium text-slate-500 ml-1">({pct}%)</span>
                          </span>
                        </div>
                        <div className="w-full bg-slate-200 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
                          <div
                            className={`${demo.barClass} h-full rounded-full transition-all duration-500`}
                            style={{ width: `${(demo.value / totalDemography) * 100}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bloque Estado de Campañas -> /campaigns */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <Send className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                      Estado de Campañas ({totalCampaignsCount})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/campaigns')}
                    className="inline-flex items-center gap-0.5 text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Gestionar <ArrowUpRight className="w-3 h-3" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { label: 'En progreso', value: campaignStats.enProgreso, accent: 'text-blue-700 dark:text-blue-300', dot: 'bg-blue-600', bg: 'bg-blue-50/90 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800' },
                    { label: 'Completadas', value: campaignStats.completadas, accent: 'text-emerald-700 dark:text-emerald-300', dot: 'bg-emerald-600', bg: 'bg-emerald-50/90 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800' },
                    { label: 'Programadas', value: campaignStats.programadas, accent: 'text-amber-700 dark:text-amber-300', dot: 'bg-amber-600', bg: 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800' },
                  ].map((st) => (
                    <button
                      key={st.label}
                      type="button"
                      onClick={() => navigate('/campaigns')}
                      className={`rounded-xl border px-3 py-2.5 text-left shadow-sm transition-all hover:shadow-md hover:-translate-y-0.5 ${st.bg}`}
                    >
                      <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                        <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                        <span className="truncate">{st.label}</span>
                      </div>
                      <p className={`text-lg font-black mt-0.5 ${st.accent}`}>{st.value}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ================================================================= */}
        {/* CONEXIÓN HOSPITALES -> DOCTORES: LLAMADAS RES. 3280 SIN RESPUESTA */}
        {/* ================================================================= */}
        <UnansweredResolutionCallsPanel hospitalId={hospitalId || hospitalIdForQueries} />

        {/* Pie de estado limpio */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 px-1">
          <span>
            Núcleo SADI · PostgreSQL 17 · Hospital ID: <code className="font-mono text-[10.5px]">{hospitalId || 'Global'}</code>
          </span>
          <span>
            Última sincronización: {(lastUpdatedAt || new Date()).toLocaleTimeString('es-CO')}
          </span>
        </div>
      </div>

      {/* ================================================================= */}
      {/* MODAL DE TRAZABILIDAD POR CANAL                                   */}
      {/* ================================================================= */}
      {traceChannelFilter && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setTraceChannelFilter(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  Detalle de Comunicaciones —{' '}
                  {traceChannelFilter === 'all'
                    ? 'Todos los Canales'
                    : CANAL_META[traceChannelFilter]?.label || traceChannelFilter}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Trazabilidad verificada por paciente, curso de vida, grupo de riesgo y origen en BD SADI
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTraceChannelFilter(null)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Cerrar detalle"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-6 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
              {[
                { key: 'all', label: `Todos (${totalCommunications})`, disabled: false },
                { key: 'call', label: `Llamadas (${channelTotals.call})`, disabled: false },
                { key: 'sms', label: `SMS (${channelTotals.sms})`, disabled: false },
                { key: 'email', label: `E-Mails (${channelTotals.email})`, disabled: false },
                { key: 'whatsapp', label: whatsappUnavailable ? 'WhatsApp (Inactivo)' : `WhatsApp (${channelTotals.whatsapp})`, disabled: whatsappUnavailable },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  disabled={tab.disabled}
                  title={tab.disabled ? 'Canal WhatsApp pendiente de integración' : tab.label}
                  onClick={() => !tab.disabled && setTraceChannelFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    tab.disabled
                      ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-400 dark:text-slate-500 cursor-not-allowed opacity-60'
                      : traceChannelFilter === tab.key
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-6 overflow-y-auto flex-1">
              {filteredTraceList.length > 0 ? (
                <div className="space-y-3">
                  {filteredTraceList.map((ev) => {
                    const meta = CANAL_META[ev.canal] || CANAL_META.call;
                    const fechaStr = ev.created_at
                      ? new Date(ev.created_at).toLocaleString('es-CO', {
                          year: 'numeric',
                          month: 'short',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '—';
                    return (
                      <div
                        key={`${ev.source_table}-${ev.id}`}
                        className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-bold text-slate-900 dark:text-white">
                              {ev.patient_name || 'Sin nombre'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {ev.tipo_documento || 'CC'}: {ev.patient_document || '—'}
                              {ev.ubicacion ? ` · ${ev.ubicacion}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badge}`}>
                              {meta.label}
                            </span>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                                ev.efectiva
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60'
                                  : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/60'
                              }`}
                            >
                              {ev.efectiva ? 'Efectiva' : 'Fallida'}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <CursoVidaBadge patient={ev} />
                          <GruposRiesgoBadges patient={ev} />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200/70 dark:border-slate-700/60">
                          <span>
                            Motivo: <strong className="text-slate-700 dark:text-slate-200">{ev.motivo || '—'}</strong>
                            {ev.sender_address ? <> · Remitente: <strong className="text-slate-700 dark:text-slate-200">{ev.sender_address}</strong></> : null}
                            {ev.contact_destination ? <> · Destinatario: <strong className="text-slate-700 dark:text-slate-200">{ev.contact_destination}</strong></> : null}
                            {ev.response_label ? <> · Estado: <strong className="text-emerald-700 dark:text-emerald-300">{ev.response_label}</strong></> : null}
                            {' '}· Origen: <code className="font-mono text-[10px]">{ev.source_table}</code>
                            {Number(ev.duracion_segundos) > 0 ? ` · ${ev.duracion_segundos}s` : ''}
                          </span>
                          <span>{fechaStr}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-center py-12 text-slate-500 dark:text-slate-400 text-sm">
                  No hay registros para este canal todavía.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};

export default DashboardPage;
