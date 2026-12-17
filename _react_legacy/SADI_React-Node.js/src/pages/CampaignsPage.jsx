import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Send, Plus, Clock, CheckCircle, AlertCircle, Edit, Trash2, Loader2,
  Calendar, Layers, ShieldAlert, Settings, RotateCw, CheckCircle2,
  PhoneCall, UserX, ChevronRight, FileSpreadsheet, Eye, Play, Sparkles,
  Search, Filter, RotateCcw, Building2, CalendarRange, HeartPulse,
  Info, ExternalLink, ArrowRight, Mail, MessageSquare
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useToast } from '@/components/ui/use-toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { campaignService } from '@/services/campaignService';
import { campaignDispatchService } from '@/services/campaignDispatchService';
import { segmentService } from '@/services/segmentService';
import { supabase } from '@/lib/supabase';
import {
  DEFAULT_HOSPITAL_ID,
  getStoredHospitalUuid,
  readLocalCampaigns,
  writeLocalCampaigns,
  computeRealCampaignProgress,
} from '@/lib/sadiCore';
import {
  ivrScheduleService,
  IVR_TIME_SLOTS,
  MAX_PATIENTS_PER_BATCH
} from '@/services/ivrScheduleService';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import LiveCallButton, { useDailyCallQuota, DailyQuotaBadge } from '@/components/LiveCallButton';
import CampaignSchedulingCalendar from '@/components/CampaignSchedulingCalendar';
import CampaignMessageComposer from '@/components/CampaignMessageComposer';
import CampaignTraceabilityPanels from '@/components/CampaignTraceabilityPanels';
import { exportCampaignsTemplateExcel } from '@/services/campaignExcelExportService';
import { getCursoVidaIcon, getGrupoRiesgoIcon } from '@/components/CursosVidaIcons';
import {
  validateCampaignCallCapacity,
  generateAnnualResolutionRoadmap,
  DAILY_CALL_CAPACITY
} from '@/services/callCapacityService';
import { patientService } from '@/services/patientService';
import { useAuth } from '@/contexts/AuthContext';
import {
  getAllowedCursoKeysForUser,
  isCampaignAllowedForUser,
  formatCursosVidaLabel,
} from '@/services/cursoVidaConfig';
import { isPatientAssignedToDoctor } from '@/pages/doctor/doctorUtils';
import { CALI_IPS_SEDES } from '@/services/caliDivipola';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import NoShowFollowupPanel from '@/components/NoShowFollowupPanel';

// Horarios autorizados: 10 Horas (08:00 AM a 06:00 PM • Tope 500 llamadas IA/día = 50 llamadas/hora)
const FRANJAS_HORARIAS_10H = [
  '08:00 AM', '09:00 AM', '10:00 AM', '11:00 AM', '12:00 PM',
  '01:00 PM', '02:00 PM', '03:00 PM', '04:00 PM', '05:00 PM', '06:00 PM'
];

const CampaignsPage = () => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const doctorAccess = useMemo(() => getAllowedCursoKeysForUser(user), [user]);

  // Navegación de los 4 pasos / pestañas (IDÉNTICO A CRONOGRAMA)
  // 'campanas' (Paso 1) | 'tandas' (Paso 2) | 'casos_humanos' (Paso 3) | 'config' (Paso 4)
  const [activeTab, setActiveTab] = useState('campanas');

  // Subfiltro de Paquetes en Paso 1: 'todos' | 'cursos_vida' | 'grupos_riesgo'
  const [campaignPackageFilter, setCampaignPackageFilter] = useState('cursos_vida');

  // Estados de Campañas
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [campaignStatusFilter, setCampaignStatusFilter] = useState('todos');
  const [campaignSearchTerm, setCampaignSearchTerm] = useState('');

  // Modales
  const [showRelaunchDialog, setShowRelaunchDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [showCreateCampaignModal, setShowCreateCampaignModal] = useState(false);
  const [selectedCampaign, setSelectedCampaign] = useState(null);

  // Estados para Relanzamiento de Campaña (Fechas, Lugares, Frecuencia + Mensajes SMS/Correo)
  const [relaunchSchedule, setRelaunchSchedule] = useState({
    frequency: 'diario',
    config: {},
    selectedDates: [],
    summary: 'Diario (Lunes a Sábado)'
  });
  const [relaunchLugar, setRelaunchLugar] = useState(CALI_IPS_SEDES[0]);
  const [relaunchFranjas, setRelaunchFranjas] = useState(['08:30 AM', '09:00 AM', '10:00 AM', '02:00 PM', '04:00 PM']);
  const [relaunchRetryUntilAnswer, setRelaunchRetryUntilAnswer] = useState(true);
  const [relaunchMaxRetries, setRelaunchMaxRetries] = useState(3);
  const [relaunchChannels, setRelaunchChannels] = useState({ call: true, sms: true, email: true });
  const [relaunchDirectriz, setRelaunchDirectriz] = useState('');
  const [relaunchSmsMessage, setRelaunchSmsMessage] = useState('');
  const [relaunchEmailSubject, setRelaunchEmailSubject] = useState('');
  const [relaunchEmailBody, setRelaunchEmailBody] = useState('');

  // Estados para Editor Rápido de Mensajes de una Campaña Existente
  const [msgEditChannels, setMsgEditChannels] = useState({ call: true, sms: true, email: true });
  const [msgEditDirectriz, setMsgEditDirectriz] = useState('');
  const [msgEditSms, setMsgEditSms] = useState('');
  const [msgEditEmailSubject, setMsgEditEmailSubject] = useState('');
  const [msgEditEmailBody, setMsgEditEmailBody] = useState('');

  // Estados para Crear Nueva Campaña con Mensaje directamente desde Campañas
  const [newCampName, setNewCampName] = useState('');
  const [newCampPackage, setNewCampPackage] = useState('curso_vida');
  const [newCampCursoVida, setNewCampCursoVida] = useState('todos');
  const [newCampPatientSearch, setNewCampPatientSearch] = useState('');
  const [newCampCandidates, setNewCampCandidates] = useState([]);
  const [newCampCandidatesTotal, setNewCampCandidatesTotal] = useState(0);
  const [loadingNewCampCandidates, setLoadingNewCampCandidates] = useState(false);
  const [newCampSelectedPatients, setNewCampSelectedPatients] = useState({});
  const [newCampDate, setNewCampDate] = useState(() => campaignDispatchService.getColombiaTodayIso());
  const [newCampLugar, setNewCampLugar] = useState(CALI_IPS_SEDES[0]);
  const [newCampChannels, setNewCampChannels] = useState({ call: true, sms: true, email: true });
  const [newCampDirectriz, setNewCampDirectriz] = useState(
    'Informar al paciente sobre el propósito de esta campaña preventiva bajo la Resolución 3280 de 2018, detallar la sede y fecha programada, y confirmar su asistencia.'
  );
  const [newCampSms, setNewCampSms] = useState(
    'SADI Res. 3280: Hola {nombre}, te invitamos a "{campana}" ({fecha}) en {sede}. Responde SI para confirmar tu asistencia.'
  );
  const [newCampEmailSubject, setNewCampEmailSubject] = useState('Invitación Atención Preventiva SADI · {campana}');
  const [newCampEmailBody, setNewCampEmailBody] = useState(
    'Hola {paciente},\n\nDesde el Hospital Central SADI te invitamos a tu jornada preventiva "{campana}" bajo la Resolución 3280 de 2018.\n\nSede: {sede}\nFecha: {fecha}\n\nPor favor confirma tu asistencia respondiendo a este correo o al SMS enviado.'
  );

  // Estados de Tandas Diarias (24 Intervalos de 30 min)
  const [scheduleData, setScheduleData] = useState(null);
  const [loadingDaily, setLoadingDaily] = useState(false);
  const [selectedSlotId, setSelectedSlotId] = useState('t1');
  const [batchSearchTerm, setBatchSearchTerm] = useState('');
  const [batchFilterStatus, setBatchFilterStatus] = useState('todos');
  const [config, setConfig] = useState(ivrScheduleService.getConfig());
  const dailyQuota = useDailyCallQuota(user?.hospitalId || user?.hospital_id || null);

  // Estados de Gestión Humana para Casos Aislados
  const [selectedHumanCase, setSelectedHumanCase] = useState(null);
  const [humanNotes, setHumanNotes] = useState('');
  const [humanOutcome, setHumanOutcome] = useState('contactado_exitoso');

  // Hospital ID
  const [hospitalId, setHospitalId] = useState(null);

  useEffect(() => {
    initializePage();
  }, []);

  // Cargar vista previa real de pacientes en PostgreSQL VPS al abrir el modal "Nueva Campaña"
  useEffect(() => {
    if (!showCreateCampaignModal) return;
    let active = true;
    const timer = setTimeout(async () => {
      setLoadingNewCampCandidates(true);
      try {
        const res = await patientService.getPaginated({
          hospitalId: hospitalId || null,
          cursoVida: newCampCursoVida || 'todos',
          search: newCampPatientSearch.trim(),
          page: 1,
          pageSize: 20,
        });
        if (!active) return;
        setNewCampCandidates(Array.isArray(res?.data) ? res.data : []);
        setNewCampCandidatesTotal(Number(res?.totalCount || 0));
      } catch {
        if (active) {
          setNewCampCandidates([]);
          setNewCampCandidatesTotal(0);
        }
      } finally {
        if (active) setLoadingNewCampCandidates(false);
      }
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [showCreateCampaignModal, hospitalId, newCampCursoVida, newCampPatientSearch]);

  // Sincronizar tarjetas en vivo cuando el auto-lanzador local actualiza estados o despachos
  useEffect(() => {
    const syncLocal = () => {
      const refreshedLocal = readLocalCampaigns();
      if (!refreshedLocal.length) return;
      setCampaigns((prev) => {
        const byId = new Map(refreshedLocal.map((c) => [c.id, c]));
        const updatedPrev = prev.map((c) => byId.get(c.id) || c);
        const existingIds = new Set(updatedPrev.map((c) => c.id));
        const added = refreshedLocal.filter((c) => !existingIds.has(c.id));
        return [...added, ...updatedPrev];
      });
    };
    window.addEventListener('sadi:campaigns-updated', syncLocal);
    return () => window.removeEventListener('sadi:campaigns-updated', syncLocal);
  }, []);

  const initializePage = async () => {
    try {
      setLoading(true);

      let hId = getStoredHospitalUuid();

      if (hId === DEFAULT_HOSPITAL_ID) {
        const { data: { user: authUser }, error: userError } = await supabase.auth.getUser();
        if (!userError && authUser) {
          const authHosp = authUser.user_metadata?.hospital_id || authUser.app_metadata?.hospital_id;
          if (authHosp) hId = getStoredHospitalUuid(authHosp);
        }
      }

      setHospitalId(hId);

      await Promise.all([
        loadCampaigns(hId),
        loadDailySchedule()
      ]);

    } catch (error) {
      console.error('Error inicializando página:', error);
      toast({
        title: "Error",
        description: "No se pudieron cargar los datos de campañas",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const loadDailySchedule = async (force = false) => {
    setLoadingDaily(true);
    try {
      const data = await ivrScheduleService.getDailySchedule(null, force);
      setScheduleData(data);
    } catch (e) {
      console.error('Error cargando cronograma de tandas:', e);
    } finally {
      setLoadingDaily(false);
    }
  };

  // Carga unificada de campañas (BD SADI + localStorage sadi_campaigns_v2)
  const loadCampaigns = async (hId) => {
    try {
      let combined = [];

      // 1. Campañas en BD SADI
      const result = await campaignService.getAll(hId);
      if (result.success && Array.isArray(result.data)) {
        combined = [...result.data];
      }

      // 2. Campañas locales heredadas (solo `camp_*` pendientes de migrar; la fuente de verdad es PostgreSQL VPS)
      const localData = readLocalCampaigns();
      const existingIds = new Set(combined.map(c => c.id));
      localData.forEach(item => {
        if (item?.id && String(item.id).startsWith('camp_') && !existingIds.has(item.id)) {
          combined.push(item);
        }
      });

      setCampaigns(combined);

      // Disparar automáticamente Llamada IA + SMS + Correos SOLO en modo Pruebas en Local (idempotente por canal y día)
      if (campaignDispatchService.isLocalCampaignAutoLaunchAllowed()) {
        campaignDispatchService.runDueCampaignsForToday(combined, { hospitalId: hId }).then((reports) => {
          if (!Array.isArray(reports) || reports.length === 0) return;
          for (const rep of reports) {
            toast({
              title: rep.allChannelsSucceeded
                ? `🚀 Despacho Automático Local (3 Canales): ${rep.campaignName}`
                : `⚡ Despacho Automático Local: ${rep.campaignName}`,
              description: campaignDispatchService.formatDispatchSummary(rep),
              variant: rep.success ? 'default' : 'destructive',
            });
          }
          const refreshedLocal = readLocalCampaigns();
          if (refreshedLocal.length > 0) {
            setCampaigns((prev) => {
              const byId = new Map(refreshedLocal.map((c) => [c.id, c]));
              return prev.map((c) => byId.get(c.id) || c);
            });
          }
        }).catch(() => {});
      }
    } catch (error) {
      console.error('Error en loadCampaigns:', error);
    }
  };

  const normalizeStatus = (status) => (status || '').toLowerCase().trim();

  const getEffectiveCampaignStatus = (campaign) => {
    const destinatarios = Number(campaign?.destinatarios || campaign?.pacientes_asignados) || 0;
    const enviados = Number(campaign?.enviados) || 0;
    const entregados = Number(campaign?.entregados) || 0;
    const fallidos = Number(campaign?.fallidos) || 0;

    const processed = entregados + fallidos;
    const raw = normalizeStatus(campaign?.estado || campaign?.status);

    if (destinatarios > 0 && processed >= destinatarios) return 'Completada';
    if (raw === 'activa' || raw === 'active' || raw === 'enviando') return 'Activa';
    if (enviados > 0 || entregados > 0 || fallidos > 0) return 'Activa';
    if (raw === 'programada' || raw === 'scheduled') return 'Programada';
    if (raw === 'completada' || raw === 'completed') return 'Completada';

    return 'Programada';
  };

  const getStatusColor = (estado) => {
    switch (estado) {
      case 'Activa':
        return 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60';
      case 'Completada':
        return 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';
      case 'Programada':
        return 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
      case 'No Enviada':
        return 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 border-red-200 dark:border-red-800/60';
      default:
        return 'bg-gray-100 dark:bg-slate-800 text-gray-800 dark:text-slate-200 border-gray-200 dark:border-slate-700';
    }
  };

  // Clasificación de campañas en los 2 paquetes: 'curso_vida' o 'grupo_riesgo'
  const getCampaignPackageType = (c) => {
    const rawTipo = (c.tipo_origen || '').toLowerCase().trim();
    if (rawTipo === 'grupo_riesgo' || rawTipo === 'grupos_riesgo' || rawTipo.includes('riesgo')) {
      return 'grupo_riesgo';
    }
    if (rawTipo === 'curso_vida' || rawTipo === 'cursos_vida' || rawTipo.includes('curso') || rawTipo.includes('vida')) {
      return 'curso_vida';
    }

    // Fallback por texto del nombre o contexto
    const txt = `${c.nombre || ''} ${c.contexto_agente || ''} ${c.edad_curso_vida || ''} ${c.origen_nombre || ''}`.toLowerCase();
    if (txt.includes('materno') || txt.includes('cardio') || txt.includes('hipertens') || txt.includes('riesgo') || txt.includes('cancer') || txt.includes('mental') || txt.includes('oral') || txt.includes('respirat')) {
      return 'grupo_riesgo';
    }
    return 'curso_vida';
  };

  const normalizePackageKey = (key) => {
    if (!key || key === 'todos') return 'todos';
    if (key === 'cursos_vida' || key === 'curso_vida') return 'curso_vida';
    if (key === 'grupos_riesgo' || key === 'grupo_riesgo') return 'grupo_riesgo';
    return key;
  };

  // Campañas visibles según Cursos de Vida permitidos al usuario
  const visibleCampaigns = useMemo(() => {
    if (!doctorAccess.restricted) return campaigns;
    if (doctorAccess.keys.length === 0) return [];
    return campaigns.filter(c => isCampaignAllowedForUser(c, user));
  }, [campaigns, doctorAccess, user]);

  // Conteo por paquetes
  const countCursosVida = useMemo(() => {
    return visibleCampaigns.filter(c => getCampaignPackageType(c) === 'curso_vida').length;
  }, [visibleCampaigns]);

  const countGruposRiesgo = useMemo(() => {
    return visibleCampaigns.filter(c => getCampaignPackageType(c) === 'grupo_riesgo').length;
  }, [visibleCampaigns]);

  // Filtrado de Campañas según paquete, estado y término de búsqueda
  const filteredCampaigns = useMemo(() => {
    return visibleCampaigns.filter(c => {
      // 1. Filtro de Paquete (normalizado para soportar singular y plural)
      const pkg = getCampaignPackageType(c);
      const activePkg = normalizePackageKey(campaignPackageFilter);
      if (activePkg !== 'todos' && pkg !== activePkg) {
        return false;
      }

      // 2. Filtro de Estado
      const st = getEffectiveCampaignStatus(c).toLowerCase();
      const matchesFilter = campaignStatusFilter === 'todos' || st === campaignStatusFilter.toLowerCase();

      // 3. Término de búsqueda
      const matchesSearch = campaignSearchTerm === '' ||
        (c.nombre || '').toLowerCase().includes(campaignSearchTerm.toLowerCase()) ||
        (c.contexto_agente || '').toLowerCase().includes(campaignSearchTerm.toLowerCase()) ||
        (c.origen_nombre || '').toLowerCase().includes(campaignSearchTerm.toLowerCase()) ||
        (c.lugar || '').toLowerCase().includes(campaignSearchTerm.toLowerCase());

      return matchesFilter && matchesSearch;
    });
  }, [visibleCampaigns, campaignPackageFilter, campaignStatusFilter, campaignSearchTerm]);

  // Abrir Modal de Relanzamiento
  const handleOpenRelaunchModal = (campaign) => {
    if (doctorAccess.restricted && !isCampaignAllowedForUser(campaign, user)) {
      toast({
        title: "Acceso Restringido",
        description: "Solo puedes gestionar campañas de tus Cursos de Vida asignados.",
        variant: "destructive"
      });
      return;
    }
    setSelectedCampaign(campaign);
    setRelaunchLugar(campaign.lugar || CALI_IPS_SEDES[0]);
    setRelaunchFranjas(campaign.horarios || ['08:30 AM', '09:00 AM', '10:00 AM', '02:00 PM', '04:00 PM']);
    setRelaunchRetryUntilAnswer(campaign.reintentos ? true : true);
    setRelaunchMaxRetries(campaign.reintentos || 3);
    const ch = campaignDispatchService.extractCampaignChannels(campaign);
    setRelaunchChannels({ call: Boolean(ch.call), sms: Boolean(ch.sms), email: Boolean(ch.email) });
    setRelaunchDirectriz(
      campaign.directriz_ia ||
      campaign.contexto_agente ||
      `Informar al paciente sobre el propósito de "${campaign.nombre || 'esta campaña preventiva'}" en ${campaign.lugar || CALI_IPS_SEDES[0]} y confirmar su asistencia.`
    );
    setRelaunchSmsMessage(
      campaign.mensaje_sms ||
      `SADI Res. 3280: Hola {nombre}, te invitamos a "${campaign.nombre || 'tu jornada preventiva'}" ({fecha}) en {sede}. Responde SI para confirmar.`
    );
    setRelaunchEmailSubject(
      campaign.asunto_email || `Invitación Atención Preventiva SADI · ${campaign.nombre || 'Res. 3280'}`
    );
    setRelaunchEmailBody(
      campaign.mensaje_email ||
      `Hola {paciente},\n\nDesde el Hospital Central SADI te recordamos tu programación en "${campaign.nombre || 'Demanda Inducida Res. 3280'}".\n\nSede: {sede}\nFecha: {fecha}\n\nPor favor confirma tu asistencia respondiendo a este correo o al SMS enviado.`
    );
    setShowRelaunchDialog(true);
  };

  // Abrir Editor de Mensaje de una Campaña Existente
  const handleOpenMessageModal = (campaign) => {
    setSelectedCampaign(campaign);
    const ch = campaignDispatchService.extractCampaignChannels(campaign);
    setMsgEditChannels({ call: ch.call, sms: ch.sms, email: ch.email });
    setMsgEditDirectriz(
      campaign.directriz_ia ||
      campaign.contexto_agente ||
      `Explicar al paciente el propósito de "${campaign.nombre || 'esta campaña'}" en ${campaign.lugar || CALI_IPS_SEDES[0]} y confirmar su asistencia.`
    );
    setMsgEditSms(
      campaign.mensaje_sms ||
      `SADI Res. 3280: Hola {nombre}, te invitamos a "${campaign.nombre || 'tu jornada preventiva'}" ({fecha}) en {sede}. Responde SI para confirmar.`
    );
    setMsgEditEmailSubject(
      campaign.asunto_email || `Invitación Atención Preventiva SADI · ${campaign.nombre || 'Res. 3280'}`
    );
    setMsgEditEmailBody(
      campaign.mensaje_email ||
      `Hola {paciente},\n\nDesde el Hospital Central SADI te recordamos tu atención preventiva en "${campaign.nombre || 'Resolución 3280'}".\n\nSede: {sede}\nFecha: {fecha}\n\nPor favor confirma tu asistencia.`
    );
    setShowMessageModal(true);
  };

  const handleSaveCampaignMessage = async (emitAfterSave = false) => {
    if (!selectedCampaign) return;
    try {
      setSubmitting(true);
      const updatedFields = {
        canales_detalle: { ...(selectedCampaign.canales_detalle || {}), ...msgEditChannels, whatsapp: false },
        canal: Object.keys(msgEditChannels).filter((k) => msgEditChannels[k]).join(', '),
        directriz_ia: msgEditChannels.call ? msgEditDirectriz.trim() : '',
        mensaje_sms: msgEditChannels.sms ? msgEditSms.trim() : '',
        asunto_email: msgEditChannels.email ? msgEditEmailSubject.trim() : '',
        mensaje_email: msgEditChannels.email ? msgEditEmailBody.trim() : '',
        reintentos: msgEditChannels.call ? (selectedCampaign.reintentos || 3) : 0,
      };
      let updatedCampaign = { ...selectedCampaign, ...updatedFields };

      // Persistir en PostgreSQL VPS si es campaña de BD
      if (!String(selectedCampaign.id || '').startsWith('camp_')) {
        const dbRes = await campaignService.updateRichCampaign(
          selectedCampaign.id,
          updatedFields,
          selectedCampaign
        );
        if (dbRes?.success && dbRes?.data) {
          updatedCampaign = dbRes.data;
        }
      }

      const localData = readLocalCampaigns();
      const idx = localData.findIndex((c) => c.id === selectedCampaign.id);
      if (idx >= 0) {
        localData[idx] = updatedCampaign;
        writeLocalCampaigns(localData);
      }

      setCampaigns((prev) => prev.map((c) => (c.id === selectedCampaign.id ? updatedCampaign : c)));
      setShowMessageModal(false);

      if (emitAfterSave) {
        await handleSendNow(updatedCampaign);
      } else {
        toast({
          title: "Mensaje de campaña guardado en BD",
          description: `El contenido de SMS, Correo y Directriz IA para "${updatedCampaign.nombre}" fue actualizado.`,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Crear nueva campaña rápida con redactor de mensaje directamente desde la sección de Campañas
  const handleCreateQuickCampaign = async () => {
    const cleanName = newCampName.trim();
    if (!cleanName) {
      toast({
        title: "Nombre requerido",
        description: "Ingresa un nombre para la campaña antes de guardarla.",
        variant: "destructive",
      });
      return;
    }
    if (!newCampChannels.sms && !newCampChannels.email && !newCampChannels.call) {
      toast({
        title: "Canal requerido",
        description: "Activa al menos un canal (SMS o Correo E-mail).",
        variant: "destructive",
      });
      return;
    }
    try {
      setSubmitting(true);
      const todayIso = campaignDispatchService.getColombiaTodayIso();
      const targetDate = newCampDate || todayIso;
      if (targetDate < todayIso) {
        toast({
          title: "Fecha pasada no permitida",
          description: `Solo puedes programar campañas para hoy (${todayIso}) o fechas futuras.`,
          variant: "destructive",
        });
        return;
      }
      const manualSelected = Object.values(newCampSelectedPatients || {});

      let assignedList = [];
      let totalRecipientsCount = 0;

      if (manualSelected.length > 0) {
        assignedList = manualSelected.map((p) => ({
          id: p.patient_id || p.id,
          patient_id: p.patient_id || p.id,
          nombre: p.nombre || p.name,
          documento: p.cc || p.documento || p.document || '',
          telefono: p.telefono || p.phone || '',
          email: p.email || null,
          edad: p.edad ?? null,
          curso_vida: p.curso_vida || p.grupo_vida || '',
        }));
        totalRecipientsCount = assignedList.length;
      } else {
        // Resolver destinatarios reales desde PostgreSQL VPS (ordenados por created_at DESC -> incluye pacientes recién creados)
        const patRes = await patientService.getPaginated({
          hospitalId: hospitalId || null,
          cursoVida: newCampCursoVida || 'todos',
          search: newCampPatientSearch.trim(),
          page: 1,
          pageSize: 100,
        }).catch(() => ({ data: [], totalCount: 0 }));
        const patRows = Array.isArray(patRes?.data) ? patRes.data : [];
        assignedList = patRows.map((p) => ({
          id: p.patient_id || p.id,
          patient_id: p.patient_id || p.id,
          nombre: p.nombre || p.name,
          documento: p.cc || p.documento || p.document || '',
          telefono: p.telefono || p.phone || '',
          email: p.email || null,
          edad: p.edad ?? null,
          curso_vida: p.curso_vida || p.grupo_vida || '',
        }));
        totalRecipientsCount = Number(patRes?.totalCount || assignedList.length || 0);
      }

      const cursoLabelMap = {
        todos: 'Todos los Cursos de Vida',
        primera_infancia: 'Primera Infancia',
        infancia: 'Infancia',
        adolescencia: 'Adolescencia',
        juventud: 'Juventud',
        adultez: 'Adultez',
        vejez: 'Vejez',
        preventivo_mujer: 'Preventivo de la Mujer / Materno-Perinatal',
      };
      const selectedCursoLabel = cursoLabelMap[newCampCursoVida] || 'Cursos de Vida Res. 3280';

      const campaignDraft = {
        tipo_origen: newCampPackage,
        origen_nombre:
          newCampPackage === 'grupo_riesgo'
            ? 'Grupos de Riesgo Priorizados'
            : selectedCursoLabel,
        nombre: cleanName,
        lugar: newCampLugar,
        canal: Object.keys(newCampChannels).filter((k) => newCampChannels[k]).join(', '),
        canales_detalle: { ...newCampChannels, whatsapp: false },
        directriz_ia: newCampChannels.call ? newCampDirectriz.trim() : '',
        mensaje_sms: newCampChannels.sms ? newCampSms.trim() : '',
        asunto_email: newCampChannels.email ? newCampEmailSubject.trim() : '',
        mensaje_email: newCampChannels.email ? newCampEmailBody.trim() : '',
        fecha_programada: targetDate,
        fechas_ejecucion: [targetDate],
        config_frecuencia: { frequency: 'unica', selectedDates: [targetDate], summary: `Fecha única (${targetDate})` },
        horarios: ['08:00 AM'],
        reintentos: newCampChannels.call ? 3 : 0,
        estado: 'Programada',
        fecha_creacion: new Date().toISOString(),
        segmento_cursos: newCampCursoVida !== 'todos' ? [selectedCursoLabel] : ['Todos los Cursos de Vida (A - G)'],
        creado_por_id: user?.id || null,
        creado_por_email: user?.email || null,
        creado_por_nombre: user?.name || user?.nombre || null,
        cohort_scope: manualSelected.length > 0 ? 'manual_selection' : 'all_segment',
        destinatarios: totalRecipientsCount,
        pacientes_asignados: totalRecipientsCount,
        pacientes_ids: assignedList.map((p) => p.patient_id || p.id).filter(Boolean),
        pacientes_detalle: assignedList,
        enviados: 0,
        entregados: 0,
        fallidos: 0,
      };

      const dbRes = await campaignService.createRichCampaign(campaignDraft, hospitalId);
      if (!dbRes?.success || !dbRes?.data) {
        toast({
          title: "Error al guardar campaña en BD",
          description: dbRes?.error || "No se pudo registrar la campaña en la base de datos del servidor.",
          variant: "destructive",
        });
        return;
      }

      const newCampaign = dbRes.data;
      const localData = readLocalCampaigns().filter((c) => c.id !== newCampaign.id);
      localData.unshift(newCampaign);
      writeLocalCampaigns(localData);

      setShowCreateCampaignModal(false);
      setNewCampName('');
      setNewCampPatientSearch('');
      setNewCampSelectedPatients({});
      setNewCampCursoVida('todos');

      const hasAnyChannel = newCampChannels.call || newCampChannels.sms || newCampChannels.email;
      if (
        campaignDispatchService.isCampaignStartingToday(newCampaign) &&
        hasAnyChannel &&
        campaignDispatchService.isLocalCampaignAutoLaunchAllowed()
      ) {
        toast({
          title: "Campaña guardada en BD · Lanzando hoy (Local)...",
          description: `Despachando "${newCampaign.nombre}" a ${assignedList.length || 1} paciente(s).`,
        });
        const disp = await campaignDispatchService.dispatchCampaignChannelsNow(newCampaign, {
          hospitalId,
          force: false,
        });
        toast({
          title: disp?.allChannelsSucceeded
            ? "Campaña de HOY despachada (3 canales)"
            : disp?.success
            ? "Campaña de HOY despachada parcialmente"
            : "Campaña guardada en BD con alertas de envío",
          description: campaignDispatchService.formatDispatchSummary(disp),
          variant: disp?.success ? "default" : "destructive",
        });
      } else {
        toast({
          title: "Campaña guardada en BD SADI",
          description: `"${newCampaign.nombre}" registrada en PostgreSQL para el ${targetDate} (${totalRecipientsCount.toLocaleString('es-CO')} destinatario(s)).`,
        });
      }

      await loadCampaigns(hospitalId);
    } finally {
      setSubmitting(false);
    }
  };

  // Confirmar Relanzamiento (Solo se editan fechas, días, semanas, lugares y frecuencia)
  const handleConfirmRelaunch = async () => {
    if (!selectedCampaign) return;
    if (doctorAccess.restricted && !isCampaignAllowedForUser(selectedCampaign, user)) {
      toast({
        title: "Acceso Restringido",
        description: "No tienes permisos para relanzar campañas fuera de tus Cursos de Vida asignados.",
        variant: "destructive"
      });
      return;
    }

    if (!relaunchSchedule.selectedDates || relaunchSchedule.selectedDates.length === 0) {
      toast({
        title: "Fechas requeridas",
        description: "Por favor selecciona al menos una fecha en el calendario antes de relanzar.",
        variant: "destructive"
      });
      return;
    }

    try {
      setSubmitting(true);

      const relaunchDraft = {
        ...selectedCampaign,
        id: undefined,
        nombre: `${selectedCampaign.nombre.replace(/ \(Relanzada.*?\)/g, '')} (Relanzada ${relaunchSchedule.selectedDates[0] || ''})`,
        lugar: relaunchLugar,
        config_frecuencia: relaunchSchedule,
        fechas_ejecucion: relaunchSchedule.selectedDates,
        fecha_programada: relaunchSchedule.selectedDates[0] || new Date().toISOString().split('T')[0],
        horarios: relaunchFranjas,
        reintentos: relaunchChannels.call && relaunchRetryUntilAnswer ? relaunchMaxRetries : 0,
        canales_detalle: { ...(selectedCampaign.canales_detalle || {}), ...relaunchChannels, whatsapp: false },
        canal: Object.keys(relaunchChannels).filter((k) => relaunchChannels[k]).join(', '),
        directriz_ia: relaunchChannels.call ? relaunchDirectriz.trim() : '',
        mensaje_sms: relaunchChannels.sms ? relaunchSmsMessage.trim() : '',
        asunto_email: relaunchChannels.email ? relaunchEmailSubject.trim() : '',
        mensaje_email: relaunchChannels.email ? relaunchEmailBody.trim() : '',
        estado: 'Programada',
        enviados: 0,
        entregados: 0,
        fallidos: 0,
        fecha_relanzamiento: new Date().toISOString()
      };

      // Persistir relanzamiento directamente en PostgreSQL VPS (`public.campaigns`)
      const dbRes = await campaignService.createRichCampaign(relaunchDraft, hospitalId);
      if (!dbRes?.success || !dbRes?.data) {
        toast({
          title: "Error al relanzar campaña en BD",
          description: dbRes?.error || "No se pudo guardar el relanzamiento en PostgreSQL.",
          variant: "destructive",
        });
        return;
      }

      const relanchedCampaign = dbRes.data;
      const localData = readLocalCampaigns().filter((c) => c.id !== relanchedCampaign.id);
      localData.unshift(relanchedCampaign);
      writeLocalCampaigns(localData);

      // Si el relanzamiento arranca HOY en modo Pruebas en Local, disparar Llamada IA + SMS + Correo automáticamente
      if (
        campaignDispatchService.isCampaignStartingToday(relanchedCampaign) &&
        campaignDispatchService.isLocalCampaignAutoLaunchAllowed()
      ) {
        const ch = campaignDispatchService.extractCampaignChannels(relanchedCampaign);
        if (ch.call || ch.sms || ch.email) {
          const disp = await campaignDispatchService.dispatchCampaignChannelsNow(relanchedCampaign, {
            hospitalId,
            force: false,
          });
          toast({
            title: disp?.allChannelsSucceeded ? "🚀 Campaña Relanzada y Despachada (3 Canales)" : "🚀 Campaña Relanzada (Aviso de Envío)",
            description: campaignDispatchService.formatDispatchSummary(disp),
            variant: disp?.success ? "default" : "destructive",
          });
        } else {
          toast({
            title: "🚀 Campaña Relanzada con Éxito",
            description: `Se programó para ${relaunchSchedule.selectedDates.length} fecha(s) en ${relaunchLugar}.`,
          });
        }
      } else {
        toast({
          title: "🚀 Campaña Relanzada con Éxito",
          description: `Se programó para ${relaunchSchedule.selectedDates.length} fecha(s) en ${relaunchLugar}.`,
        });
      }

      setShowRelaunchDialog(false);
      setSelectedCampaign(null);
      await loadCampaigns(hospitalId);

    } catch (error) {
      console.error('Error relanzando campaña:', error);
      toast({
        title: "Error",
        description: "No se pudo relanzar la campaña",
        variant: "destructive"
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Eliminar Campaña
  const handleDeleteCampaign = async () => {
    if (!selectedCampaign) return;
    if (doctorAccess.restricted && !isCampaignAllowedForUser(selectedCampaign, user)) {
      toast({
        title: "Acceso Restringido",
        description: "No puedes eliminar campañas fuera de tus Cursos de Vida asignados.",
        variant: "destructive"
      });
      return;
    }
    try {
      setSubmitting(true);
      if (!String(selectedCampaign.id || '').startsWith('camp_')) {
        const delRes = await campaignService.delete(selectedCampaign.id);
        if (!delRes?.success) {
          throw new Error(delRes?.error || 'No se pudo eliminar la campaña en la base de datos');
        }
      }
      const filtered = readLocalCampaigns().filter(c => c.id !== selectedCampaign.id);
      writeLocalCampaigns(filtered);

      toast({
        title: "✅ Campaña eliminada",
        description: "La campaña ha sido eliminada exitosamente",
      });

      setShowDeleteDialog(false);
      setSelectedCampaign(null);
      await loadCampaigns(hospitalId);
    } catch (error) {
      toast({
        title: "Error",
        description: "Ocurrió un error al eliminar la campaña",
        variant: "destructive"
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendNow = async (campaign) => {
    if (doctorAccess.restricted && !isCampaignAllowedForUser(campaign, user)) {
      toast({
        title: "Acceso Restringido",
        description: "No tienes permisos para enviar campañas fuera de tus Cursos de Vida asignados.",
        variant: "destructive"
      });
      return;
    }
    try {
      setSubmitting(true);
      const channels = campaignDispatchService.extractCampaignChannels(campaign);
      const isLocalCamp = String(campaign?.id || '').startsWith('camp_');

      // Campañas del Cronograma (camp_*) o campañas con Llamada IA / SMS / Email habilitados -> despacho directo real 3 canales
      if (isLocalCamp || channels.call || channels.sms || channels.email) {
        const disp = await campaignDispatchService.dispatchCampaignChannelsNow(campaign, {
          hospitalId,
          force: true,
        });

        toast({
          title: disp?.allChannelsSucceeded
            ? "✅ Campaña Emitida (Llamada IA + SMS + Correo)"
            : disp?.success
            ? "⚡ Campaña Emitida Parcialmente"
            : "⚠️ Resultado de Emisión",
          description: campaignDispatchService.formatDispatchSummary(disp),
          variant: disp?.success ? "default" : "destructive",
        });
        await loadCampaigns(hospitalId);
        return;
      }

      const result = await campaignService.sendNow(campaign.id);

      if (result.success) {
        toast({
          title: "✅ Campaña enviada a tanda activa",
          description: result.mensaje || "La campaña ha comenzado su emisión en las 24 tandas de 30 min.",
        });
        await loadCampaigns(hospitalId);
      } else {
        toast({
          title: "Error",
          description: result.error || "No se pudo enviar la campaña",
          variant: "destructive"
        });
      }
    } catch (error) {
      toast({
        title: "Error",
        description: error?.message || "Ocurrió un error al enviar la campaña",
        variant: "destructive"
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleRetryUntilAnswered = () => {
    const updated = { ...config, retryUntilAnswered: !config.retryUntilAnswered };
    ivrScheduleService.saveConfig(updated);
    setConfig(updated);
    toast({
      title: updated.retryUntilAnswered ? "Reintentar Hasta Responder: ACTIVO" : "Reintentar Hasta Responder: INACTIVO",
      description: updated.retryUntilAnswered
        ? "El motor reasignará automáticamente las llamadas no contestadas a la siguiente tanda disponible."
        : "Las llamadas se detendrán tras el límite fijado."
    });
  };

  const handleToggleEngine = () => {
    const updated = { ...config, isLiveEnabled: !config.isLiveEnabled };
    ivrScheduleService.saveConfig(updated);
    setConfig(updated);
    toast({
      title: updated.isLiveEnabled ? "Modo En Vivo Activado" : "Modo Standby Seguro Activado",
      description: updated.isLiveEnabled
        ? "Las tandas de llamadas salientes se emitirán automáticamente mediante el Motor de Asistentes IA."
        : "El sistema está en pausa segura. Las tandas requieren ejecución manual.",
    });
  };

  const handleCallSinglePatient = async (item) => {
    if (!item) return;
    if (user?.role === 'doctor' && user?.solo_lectura && !user?.puede_lanzar_llamadas) {
      toast({
        title: "🔒 Permiso Restringido por el Hospital",
        description: "Su usuario tiene permisos de 'Solo Lectura'. No está autorizada para emitir llamadas salientes.",
        variant: "destructive"
      });
      return;
    }

    await liveCallLifecycleService.executeLiveCall({
      targetKey: item.id,
      phoneNumber: item.telefono,
      antiVoicemailConfig: config,
      patientData: {
        patientId: item.patientId || item.pacienteId || null,
        hospitalId: item.hospitalId || user?.hospitalId || user?.hospital_id || null,
        doctorId: user?.doctor_id || null,
        slotTanda: item.slotId || null,
        nombre: item.nombre || 'Paciente',
        cedula: item.documento,
        motivoLlamada: item.campana || 'Demanda Inducida Res. 3280',
        programa3280: item.campana || item.programa3280 || 'Demanda Inducida Res. 3280',
        hitoClinico: item.accion3280 || 'Jornada Preventiva',
        cursoVida: item.cursoVida || item.curso_vida,
        curso_vida: item.curso_vida || item.cursoVida,
        cursoVidaId: item.cursoVidaId || item.curso_vida_key,
        birthdate: item.birthdate || item.fecha_nacimiento || null,
        edad: item.edad ?? null,
        direccion: item.direccion || 'Santiago de Cali',
      },
      onSuccess: (res) => {
        setScheduleData((prev) => {
          if (!prev?.items) return prev;
          return {
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id
                ? { ...it, estado: 'confirmada', intentos: (it.intentos || 0) + 1 }
                : it
            ),
          };
        });
        const rem = res?.quota?.remaining_today ?? res?.quota?.remainingToday ?? dailyQuota.remainingToday;
        const cap = res?.quota?.daily_cap ?? res?.quota?.dailyCap ?? dailyQuota.dailyCap;
        toast({
          title: "Llamada de Campaña Exitosa",
          description: `${item.nombre} fue contactado correctamente. Cupo diario restante: ${rem} / ${cap}.`,
        });
      },
      onFailure: (res) => {
        setScheduleData((prev) => {
          if (!prev?.items) return prev;
          return {
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id
                ? { ...it, intentos: (it.intentos || 0) + 1 }
                : it
            ),
          };
        });
        toast({
          title: "Fallo al Contactar",
          description: res?.message || `No se logró contactar a ${item.nombre}.`,
          variant: "destructive",
        });
      },
    });
  };

  // Métricas de Tandas Diarias
  const rawItems = scheduleData?.items || [];
  const items = useMemo(() => {
    if (!doctorAccess.restricted) return rawItems;
    if (doctorAccess.keys.length === 0) return [];
    return rawItems.filter(it => isPatientAssignedToDoctor(it, user));
  }, [rawItems, doctorAccess, user]);
  const totalPacientes = items.length;
  const confirmados = items.filter(i => i.estado === 'confirmada').length;
  const reagendados = items.filter(i => i.estado === 'reagendada').length;
  const enReintento = items.filter(i => i.estado === 'en_reintento').length;
  const casosHumanos = items.filter(i => i.estado === 'caso_aislado_humano' || i.gestionHumana?.requerida).length;
  const programados = items.filter(i => i.estado === 'programada').length;

  const currentSlotPatients = items.filter(i => {
    if (activeTab === 'casos_humanos') {
      return i.gestionHumana?.requerida || i.estado === 'caso_aislado_humano';
    }
    const matchSlot = i.slotId === selectedSlotId;
    const matchSearch = batchSearchTerm === '' ||
      (i.nombre || '').toLowerCase().includes(batchSearchTerm.toLowerCase()) ||
      (i.documento || '').includes(batchSearchTerm) ||
      (i.telefono || '').includes(batchSearchTerm);
    const matchStatus = batchFilterStatus === 'todos' || i.estado === batchFilterStatus;

    return matchSlot && matchSearch && matchStatus;
  });

  const selectedSlot = IVR_TIME_SLOTS.find(s => s.id === selectedSlotId) || IVR_TIME_SLOTS[0];

  if (loading) {
    return (
      <Layout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-center space-y-3">
            <Loader2 className="w-10 h-10 animate-spin text-blue-600 dark:text-blue-400 mx-auto" />
            <p className="text-sm font-semibold text-gray-600 dark:text-slate-400">Cargando campañas y tandas del hospital...</p>
          </div>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <Helmet>
        <title>Campañas y Monitor de Tandas 3280 | SADI</title>
      </Helmet>

      <div className="space-y-6 pb-12">
        {/* ========================================================================= */}
        {/* HEADER UNIFICADO CON ESTILO CLÍNICO DE TODA LA PLATAFORMA                 */}
        {/* ========================================================================= */}
        <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 rounded-3xl p-6 md:p-8 text-white shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-500/20 text-blue-300 border border-blue-400/30">
                Resolución 3280 de 2018 • Motor de Campañas y Relanzamientos
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                Motor de Asistentes IA
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight flex items-center gap-3">
              <Layers className="w-8 h-8 text-blue-400" />
              Gestor de Campañas & Monitor de Tandas Diarias
            </h1>
            <p className="text-xs md:text-sm text-slate-300 max-w-3xl">
              Supervisión en 2 paquetes estructurados (<strong>Cursos de Vida</strong> y <strong>Grupos de Riesgo</strong>), relanzamiento con nuevas fechas/lugares y control de los 24 intervalos diarios de llamadas (08:30 AM a 08:00 PM).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              onClick={async () => {
                try {
                  const res = await exportCampaignsTemplateExcel({
                    campaigns: visibleCampaigns,
                    filePrefix: 'SADI_Campanas_Tablero',
                    splitMultiChannel: true,
                  });
                  toast({
                    title: '📊 Excel de Campañas Descargado',
                    description: `Se generó "${res.fileName}" con el formato y las 36 columnas (A–AJ) exactas de la hoja "Campañas".`,
                  });
                } catch (err) {
                  toast({
                    title: 'Error generando Excel',
                    description: err?.message || 'No se pudo generar el archivo de campañas.',
                    variant: 'destructive',
                  });
                }
              }}
              data-testid="btn-export-campaigns-template-excel"
              className="h-9 px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold shadow-xs gap-1.5"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Descargar Excel Campañas
            </Button>
            <DailyQuotaBadge
              quota={dailyQuota}
              testId="campaigns-daily-quota-badge"
              variant="hero"
              className="py-1.5 px-3"
            />
            {/* BADGE DE MODO DE EMISIÓN */}
            <div className="text-right">
              <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border ${config.isLiveEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                }`}>
                <span className={`w-2 h-2 rounded-full ${config.isLiveEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                {config.isLiveEnabled ? 'EN VIVO AUTOMÁTICO' : 'MODO STANDBY SEGURO'}
              </span>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* NAVEGACIÓN PRINCIPAL: 4 PASOS IDÉNTICOS AL CRONOGRAMA                     */}
        {/* ========================================================================= */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 dark:border-slate-800 pb-3">

          {/* PASO 1: CAMPAÑAS Y ROADMAP ANUAL */}
          <button
            onClick={() => setActiveTab('campanas')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${activeTab === 'campanas'
                ? 'bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-800'
              }`}
          >
            <Layers className="w-4 h-4" />
            Campañas Organizadas en 2 Paquetes
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${activeTab === 'campanas' ? 'bg-blue-800 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300'}`}>
              {visibleCampaigns.length}
            </span>
          </button>

          {/* PASO 2: MONITOR DE TANDAS DIARIAS */}
          <button
            onClick={() => setActiveTab('tandas')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${activeTab === 'tandas'
                ? 'bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-800'
              }`}
          >
            <Clock className="w-4 h-4" />
            Monitor de Tandas Diarias (30 min)
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${activeTab === 'tandas' ? 'bg-blue-800 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300'}`}>
              {IVR_TIME_SLOTS.length} tandas
            </span>
          </button>

          {/* PASO 3: CASOS AISLADOS NO CONTACTADOS */}
          <button
            onClick={() => setActiveTab('casos_humanos')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${activeTab === 'casos_humanos'
                ? 'bg-red-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-800'
              }`}
          >
            <ShieldAlert className="w-4 h-4" />
            Casos Aislados No Contactados
            {casosHumanos > 0 && (
              <span className="px-2 py-0.5 text-[10px] bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 rounded-full font-black">
                {casosHumanos}
              </span>
            )}
          </button>

          {/* PASO 4: SEGUIMIENTO DE INASISTENTES (+3d SMS -> +2d SMS + EMAIL) */}
          <button
            onClick={() => setActiveTab('inasistentes')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${activeTab === 'inasistentes'
                ? 'bg-amber-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-800'
              }`}
          >
            <UserX className="w-4 h-4" />
            Inasistentes
          </button>

          {/* PASO 5: PARÁMETROS DE AUTOMATIZACIÓN */}
          <button
            onClick={() => setActiveTab('config')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${activeTab === 'config'
                ? 'bg-gray-900 dark:bg-teal-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-800'
              }`}
          >
            <Settings className="w-4 h-4" />
            Parámetros de Automatización
          </button>
        </div>

        {/* ========================================================================= */}
        {/* PESTAÑA 1: LISTADO DE CAMPAÑAS EN 2 PAQUETES Y RELANZAMIENTO              */}
        {/* ========================================================================= */}
        {activeTab === 'campanas' && (
          <div className="space-y-6">

            {/* BANNER INFORMATIVO: ORIGEN EN CRONOGRAMA & FUNCIÓN DE RELANZAR */}
            <div className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 shrink-0 mt-0.5">
                  <Info className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-xs text-blue-950 dark:text-blue-200 uppercase tracking-wider">
                    Estructura de Campañas y Relanzamiento SADI
                  </h4>
                  <p className="text-xs text-blue-800 dark:text-slate-300 mt-0.5 max-w-3xl">
                    Las nuevas campañas se crean a partir de las celdas de los calendarios del <strong>Cronograma</strong> (Cursos de Vida y Grupos de Riesgo). En esta sección puedes supervisar los <strong>2 paquetes</strong> de campañas y <strong>Relanzarlas</strong> editando únicamente sus fechas, días, semanas, lugares y frecuencia de lanzamiento.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  type="button"
                  data-testid="btn-nueva-campana-mensaje"
                  onClick={() => {
                    setNewCampDate(campaignDispatchService.getColombiaTodayIso());
                    setShowCreateCampaignModal(true);
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl gap-1.5 shadow-sm"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nueva Campaña con Mensaje
                </Button>
                <Button
                  variant="outline"
                  data-testid="btn-ir-al-cronograma"
                  onClick={() => navigate('/cronograma')}
                  className="bg-white dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-slate-700 text-xs font-bold rounded-xl gap-1.5"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  Ir al Cronograma
                </Button>
              </div>
            </div>

            {/* 4 PANELES DE TRAZABILIDAD DE RESPUESTAS (SMS, LLAMADAS, CORREOS, WHATSAPP) + EXCEL */}
            <CampaignTraceabilityPanels
              campaigns={visibleCampaigns}
              hospitalId={hospitalId}
            />

            {/* SELECTOR DE LOS 2 PAQUETES DE CAMPAÑAS */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm transition-colors">
              {/* Pestañas de Paquetes */}
              <div className="flex items-center gap-2 bg-gray-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setCampaignPackageFilter('cursos_vida')}
                  className={`px-4 py-2 rounded-lg transition-all flex items-center gap-2 ${campaignPackageFilter === 'cursos_vida'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Paquete: Cursos de Vida</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${campaignPackageFilter === 'cursos_vida' ? 'bg-blue-800 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                    }`}>
                    {countCursosVida}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setCampaignPackageFilter('grupos_riesgo')}
                  className={`px-4 py-2 rounded-lg transition-all flex items-center gap-2 ${campaignPackageFilter === 'grupos_riesgo'
                      ? 'bg-purple-700 text-white shadow-sm'
                      : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                >
                  <HeartPulse className="w-3.5 h-3.5" />
                  <span>Paquete: Grupos de Riesgo</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${campaignPackageFilter === 'grupos_riesgo' ? 'bg-purple-900 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                    }`}>
                    {countGruposRiesgo}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setCampaignPackageFilter('todos')}
                  className={`px-3 py-2 rounded-lg transition-all ${campaignPackageFilter === 'todos'
                      ? 'bg-gray-800 dark:bg-slate-600 text-white shadow-sm'
                      : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                >
                  Todas ({visibleCampaigns.length})
                </button>
              </div>

              {/* Filtros de Búsqueda y Estado */}
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-64">
                  <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Buscar campaña o lugar..."
                    value={campaignSearchTerm}
                    onChange={(e) => setCampaignSearchTerm(e.target.value)}
                    className="w-full pl-9 pr-3 py-1.5 text-xs bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <select
                  value={campaignStatusFilter}
                  onChange={(e) => setCampaignStatusFilter(e.target.value)}
                  className="text-xs p-1.5 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl font-medium text-gray-700 dark:text-slate-200"
                >
                  <option value="todos">Todos los Estados</option>
                  <option value="programada">Programadas</option>
                  <option value="activa">Activas</option>
                  <option value="completada">Completadas</option>
                </select>
              </div>
            </div>

            {/* Grilla de Campañas Filtradas */}
            {filteredCampaigns.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 p-12 text-center shadow-sm">
                <Send className="h-12 w-12 text-gray-300 dark:text-slate-600 mx-auto mb-3" />
                <h3 className="text-base font-bold text-gray-900 dark:text-white mb-1">
                  No hay campañas en este paquete
                </h3>
                <p className="text-xs text-gray-500 dark:text-slate-400 mb-4 max-w-md mx-auto">
                  Para crear nuevas campañas con segmentación clínica, accede al Cronograma y haz clic en la celda del mes deseado.
                </p>
                <Button
                  onClick={() => navigate('/cronograma')}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-md gap-1.5"
                >
                  <Calendar className="h-4 w-4" />
                  Abrir Cronograma y Crear Campaña
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {filteredCampaigns.map((campaign, index) => {
                  const effectiveEstado = getEffectiveCampaignStatus(campaign);
                  const pkgType = getCampaignPackageType(campaign);
                  const isGrupoRiesgo = pkgType === 'grupo_riesgo';
                  const activeChannels = campaignDispatchService.extractCampaignChannels(campaign);
                  const showCallPreview = activeChannels.call && Boolean(campaign.directriz_ia);
                  const showSmsPreview = activeChannels.sms && Boolean(campaign.mensaje_sms);
                  const showEmailPreview = activeChannels.email && Boolean(campaign.asunto_email || campaign.mensaje_email);

                  return (
                    <motion.div
                      key={campaign.id}
                      initial={{ opacity: 0, y: 15 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: index * 0.05 }}
                      className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 hover:shadow-md transition-shadow relative overflow-hidden flex flex-col justify-between"
                    >
                      <div>
                        {/* Cabecera de la Tarjeta */}
                        <div className="flex items-start justify-between mb-4">
                          <div className="flex items-center space-x-3">
                            <div className={`p-2.5 rounded-2xl border ${isGrupoRiesgo
                                ? 'bg-purple-50 dark:bg-purple-950/50 border-purple-100 dark:border-purple-800/60 text-purple-700 dark:text-purple-300'
                                : 'bg-blue-50 dark:bg-blue-950/50 border-blue-100 dark:border-blue-800/60 text-blue-700 dark:text-blue-300'
                              }`}>
                              {isGrupoRiesgo ? (
                                <HeartPulse className="h-5 w-5 text-purple-600 dark:text-purple-400" />
                              ) : (
                                <Layers className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                              )}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className={`px-2 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider ${isGrupoRiesgo
                                    ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-300'
                                    : 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300'
                                  }`}>
                                  {isGrupoRiesgo ? 'Paquete Grupos de Riesgo' : 'Paquete Cursos de Vida'}
                                </span>
                              </div>
                              <h3 className="font-bold text-sm text-gray-900 dark:text-white mt-0.5">{campaign.nombre}</h3>
                              <p className="text-[11px] text-gray-400 dark:text-slate-500">
                                Creada: {new Date(campaign.created_at || campaign.fecha_creacion || Date.now()).toLocaleDateString()}
                              </p>
                            </div>
                          </div>
                          <span className={`px-2.5 py-1 text-[11px] font-bold rounded-full border ${getStatusColor(effectiveEstado)}`}>
                            {effectiveEstado}
                          </span>
                        </div>

                        {/* Metadatos Clínicos y de Lanzamiento */}
                        <div className="space-y-2.5 text-xs">
                          {/* Fechas y Frecuencia */}
                          <div className="flex items-center justify-between text-xs bg-slate-50 dark:bg-slate-800/70 p-2 rounded-xl border border-slate-100 dark:border-slate-700/70">
                            <span className="text-gray-500 dark:text-slate-400 flex items-center gap-1.5">
                              <CalendarRange className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                              Frecuencia & Fechas:
                            </span>
                            <span className="font-bold text-slate-800 dark:text-slate-100 text-right">
                              {campaign.config_frecuencia?.summary || campaign.fecha_programada || 'Fechas múltiples'}
                              {Array.isArray(campaign.fechas_ejecucion) && campaign.fechas_ejecucion.length > 1 && (
                                <span className="ml-1 text-[10px] text-blue-600 dark:text-blue-400 font-semibold">
                                  ({campaign.fechas_ejecucion.length} días)
                                </span>
                              )}
                            </span>
                          </div>

                          {/* Lugar / Sede */}
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500 dark:text-slate-400 flex items-center gap-1.5">
                              <Building2 className="w-3.5 h-3.5 text-slate-400" />
                              Sede / Lugar:
                            </span>
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              {campaign.lugar || CALI_IPS_SEDES[0]}
                            </span>
                          </div>

                          {/* Segmento / Cruce */}
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500 dark:text-slate-400">Segmentación:</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-md text-[11px]">
                              {Array.isArray(campaign.segmento_cursos) && campaign.segmento_cursos.length > 0 
                                ? campaign.segmento_cursos.join(', ') 
                                : (Array.isArray(campaign.segmento_riesgos) && campaign.segmento_riesgos.length > 0 
                                    ? campaign.segmento_riesgos.join(', ') 
                                    : (campaign.origen_nombre || 'Resolución 3280'))}
                            </span>
                          </div>

                          {/* Canales activos configurados */}
                          <div className="flex items-center justify-between text-xs gap-2">
                            <span className="text-gray-500 dark:text-slate-400">Canales activos:</span>
                            <div className="flex flex-wrap items-center justify-end gap-1">
                              {activeChannels.call && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                                  <PhoneCall className="w-3 h-3" /> Llamada IA
                                </span>
                              )}
                              {activeChannels.sms && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                  <MessageSquare className="w-3 h-3" /> SMS
                                </span>
                              )}
                              {activeChannels.email && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                                  <Mail className="w-3 h-3" /> Correo E-mail
                                </span>
                              )}
                              {!activeChannels.call && !activeChannels.sms && !activeChannels.email && (
                                <span className="text-[10.5px] text-slate-400">Sin canales activos</span>
                              )}
                            </div>
                          </div>

                          {/* Política Reintentos (solo cuando Llamada IA está activa) */}
                          {activeChannels.call && (
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-gray-500 dark:text-slate-400">Reintentos por tandas:</span>
                              <span className="font-medium text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 rounded-md border border-amber-200 dark:border-amber-800/60 text-[11px]">
                                {campaign.reintentos ? `Hasta ${campaign.reintentos} reintentos` : 'Hasta que conteste'}
                              </span>
                            </div>
                          )}

                          {/* Previsualización estrictamente de los canales ACTIVOS */}
                          {(showCallPreview || showSmsPreview || showEmailPreview) && (
                            <div className="space-y-1.5">
                              {showCallPreview && (
                                <div className="bg-indigo-50/60 dark:bg-indigo-950/30 p-2.5 rounded-xl border border-indigo-200/80 dark:border-indigo-900/50 text-[11px] text-indigo-950 dark:text-indigo-200">
                                  <span className="font-extrabold uppercase text-[9.5px] tracking-wider inline-flex items-center gap-1 mr-1.5 text-indigo-700 dark:text-indigo-400">
                                    <PhoneCall className="w-3 h-3" /> Llamada IA:
                                  </span>
                                  <span className="line-clamp-2">{campaign.directriz_ia}</span>
                                </div>
                              )}
                              {showSmsPreview && (
                                <div className="bg-emerald-50/60 dark:bg-emerald-950/30 p-2.5 rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 text-[11px] text-emerald-950 dark:text-emerald-200">
                                  <span className="font-extrabold uppercase text-[9.5px] tracking-wider inline-flex items-center gap-1 mr-1.5 text-emerald-700 dark:text-emerald-400">
                                    <MessageSquare className="w-3 h-3" /> SMS:
                                  </span>
                                  <span className="line-clamp-2">{campaign.mensaje_sms}</span>
                                </div>
                              )}
                              {showEmailPreview && (
                                <div className="bg-blue-50/60 dark:bg-blue-950/30 p-2.5 rounded-xl border border-blue-200/80 dark:border-blue-900/50 text-[11px] text-blue-950 dark:text-blue-200">
                                  <span className="font-extrabold uppercase text-[9.5px] tracking-wider inline-flex items-center gap-1 mr-1.5 text-blue-700 dark:text-blue-400">
                                    <Mail className="w-3 h-3" /> Correo:
                                  </span>
                                  <span className="font-bold">{campaign.asunto_email || 'Sin asunto'}</span>
                                  {campaign.mensaje_email && (
                                    <div className="text-[10.5px] opacity-85 line-clamp-2 mt-0.5">{campaign.mensaje_email}</div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Estado en vivo de los 3 canales (si ya hubo despacho) */}
                          {campaign.last_dispatch_report && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {campaign.last_dispatch_report.call && (
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${
                                  Number(campaign.last_dispatch_report.call.enviados || 0) > 0
                                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                }`}>
                                  <PhoneCall className="w-3 h-3" /> Llamada: {Number(campaign.last_dispatch_report.call.enviados || 0) > 0 ? 'Iniciada' : 'Fallida'}
                                </span>
                              )}
                              {campaign.last_dispatch_report.sms && (
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${
                                  Number(campaign.last_dispatch_report.sms.enviados || 0) > 0
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                }`}>
                                  <MessageSquare className="w-3 h-3" /> SMS: {Number(campaign.last_dispatch_report.sms.enviados || 0) > 0 ? 'Enviado' : 'Fallido'}
                                </span>
                              )}
                              {campaign.last_dispatch_report.email && (
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${
                                  Number(campaign.last_dispatch_report.email.enviados || 0) > 0
                                    ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                                    : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                }`}>
                                  <Mail className="w-3 h-3" /> Correo: {Number(campaign.last_dispatch_report.email.enviados || 0) > 0 ? 'Enviado' : (campaign.last_dispatch_report.email.missingConfig ? 'Pendiente config.' : 'Fallido')}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Destinatarios y Aforo */}
                          <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100 dark:border-slate-800">
                            <span className="text-gray-500 dark:text-slate-400">Aforo / Destinatarios:</span>
                            <span className="font-bold text-gray-900 dark:text-white">
                              {campaign.pacientes_asignados || campaign.destinatarios || 56} pacientes
                            </span>
                          </div>
                        </div>

                        {/* Progreso real calculado desde envíos efectivos (0% si no se ha emitido) */}
                        {(() => {
                          const realPct = effectiveEstado === 'Completada' ? 100 : computeRealCampaignProgress(campaign);
                          return (
                            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-slate-800">
                              <div className="flex justify-between text-[11px] text-gray-500 dark:text-slate-400 mb-1">
                                <span>Progreso Real de Emisión</span>
                                <span className="font-bold text-gray-700 dark:text-slate-200">
                                  {realPct}%
                                </span>
                              </div>
                              <div className="w-full bg-gray-100 dark:bg-slate-800 rounded-full h-2">
                                <div
                                  className={`h-2 rounded-full transition-all ${isGrupoRiesgo ? 'bg-purple-600' : 'bg-blue-600'}`}
                                  style={{ width: `${realPct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      {/* ACCIONES: RELANZAR, EDITAR MENSAJE Y EMITIR */}
                      <div className="mt-5 pt-3 border-t border-gray-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleOpenRelaunchModal(campaign)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5"
                            disabled={submitting}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Relanzar
                          </Button>

                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="btn-editar-mensaje-campana"
                            onClick={() => handleOpenMessageModal(campaign)}
                            className="bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-slate-700 text-xs font-bold rounded-xl border-indigo-200 dark:border-indigo-800/60 gap-1"
                            disabled={submitting}
                          >
                            <Edit className="h-3.5 w-3.5" />
                            Editar Mensaje
                          </Button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleSendNow(campaign)}
                            className="bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-700 text-xs font-bold rounded-xl border-blue-200 dark:border-blue-800/60"
                            disabled={submitting}
                          >
                            <Send className="h-3.5 w-3.5 mr-1" />
                            Emitir Ahora
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold rounded-xl"
                            onClick={() => {
                              setSelectedCampaign(campaign);
                              setShowDeleteDialog(true);
                            }}
                            disabled={submitting}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 2: MONITOR DE TANDAS DIARIAS (08:30 AM A 08:00 PM - 24 TANDAS)     */}
        {/* ========================================================================= */}
        {activeTab === 'tandas' && (
          <div className="space-y-6">
            {/* Tarjetas de Métricas de Tandas Diarias */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <span className="text-[11px] font-bold text-gray-500 dark:text-slate-400 uppercase block">Total en Cola</span>
                <span className="text-2xl font-black text-gray-900 dark:text-white mt-1 block">{totalPacientes.toLocaleString('es-CO')}</span>
                <span className="text-[10px] text-gray-400 dark:text-slate-500">
                  Distribuidos en {IVR_TIME_SLOTS.length} tandas (P1→P5){scheduleData?.totalUniversoBD ? ` • Censo ${Number(scheduleData.totalUniversoBD).toLocaleString('es-CO')} BD` : ''}
                </span>
              </div>
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 uppercase block">Confirmados (1)</span>
                <span className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-1 block">{confirmados}</span>
                <span className="text-[10px] text-emerald-600/80 dark:text-emerald-400/80">Asistencia garantizada</span>
              </div>
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 uppercase block">Reagendados (2)</span>
                <span className="text-2xl font-black text-blue-700 dark:text-blue-400 mt-1 block">{reagendados}</span>
                <span className="text-[10px] text-blue-600/80 dark:text-blue-400/80">Piden nueva fecha</span>
              </div>
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400 uppercase block">En Reintento</span>
                <span className="text-2xl font-black text-amber-700 dark:text-amber-400 mt-1 block">{enReintento}</span>
                <span className="text-[10px] text-amber-600/80 dark:text-amber-400/80">Pasar a próx. intervalo</span>
              </div>
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <span className="text-[11px] font-bold text-red-600 dark:text-red-400 uppercase block">Casos Aislados</span>
                <span className="text-2xl font-black text-red-700 dark:text-red-400 mt-1 block">{casosHumanos}</span>
                <span className="text-[10px] text-red-600/80 dark:text-red-400/80">Requieren llamada manual</span>
              </div>
            </div>

            {/* Selector Visual de las 24 Tandas de 30 min (08:30 AM a 08:00 PM) */}
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-xs uppercase tracking-wider text-gray-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    Tandas Operativas por Prioridad ({IVR_TIME_SLOTS.length} Intervalos de 30 min: 08:00 AM a 06:00 PM)
                  </h3>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400">
                    Orden estricto P1 → P5 · {MAX_PATIENTS_PER_BATCH} llamadas por tanda (500 llamadas IA/día). La activación continua se gestiona desde el Cronograma (solo Hospital).
                  </p>
                </div>
              </div>

              {/* Botones de 24 Tandas */}
              <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-12 gap-1.5">
                {IVR_TIME_SLOTS.map(slot => {
                  const slotCount = items.filter(i => i.slotId === slot.id).length;
                  const isSel = slot.id === selectedSlotId;
                  return (
                    <button
                      key={slot.id}
                      onClick={() => setSelectedSlotId(slot.id)}
                      className={`p-2 rounded-xl border text-center transition-all ${isSel
                          ? 'bg-blue-600 text-white border-blue-700 shadow-sm ring-1 ring-blue-500'
                          : 'bg-gray-50 dark:bg-slate-800/70 hover:bg-gray-100 dark:hover:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200'
                        }`}
                    >
                      <div className="text-[11px] font-bold">{slot.hora}</div>
                      <div className={`text-[9px] mt-0.5 ${isSel ? 'text-blue-100' : 'text-gray-400 dark:text-slate-500'}`}>
                        {slotCount}/{MAX_PATIENTS_PER_BATCH}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Listado de Pacientes en la Tanda Seleccionada */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h4 className="font-bold text-sm text-gray-800 dark:text-white">
                    Pacientes Asignados a la Tanda de las {selectedSlot.hora}
                  </h4>
                  <span className="text-xs bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-full font-bold">
                    {currentSlotPatients.length} pacientes
                  </span>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    type="text"
                    placeholder="Buscar paciente en tanda..."
                    value={batchSearchTerm}
                    onChange={(e) => setBatchSearchTerm(e.target.value)}
                    className="text-xs px-3 py-1.5 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl"
                  />
                  <select
                    value={batchFilterStatus}
                    onChange={(e) => setBatchFilterStatus(e.target.value)}
                    className="text-xs p-1.5 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-medium"
                  >
                    <option value="todos">Todos los Estados</option>
                    <option value="programada">Programada</option>
                    <option value="confirmada">Confirmada</option>
                    <option value="reagendada">Reagendada</option>
                    <option value="en_reintento">En Reintento</option>
                  </select>
                </div>
              </div>

              {currentSlotPatients.length === 0 ? (
                <div className="p-8 text-center text-gray-500 dark:text-slate-400 text-xs">
                  No hay pacientes asignados en esta franja horaria.
                </div>
              ) : (
                <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
                  {currentSlotPatients.map(item => (
                    <div key={item.id} className="p-3 hover:bg-gray-50 dark:hover:bg-slate-800/50 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="space-y-1">
                        <div className="font-bold text-gray-800 dark:text-white">{item.nombre}</div>
                        <div className="text-gray-500 dark:text-slate-400">Doc: {item.documento} • Tel: {item.telefono}</div>
                        <div className="flex flex-wrap items-center gap-1">
                          <CursoVidaBadge patient={{ curso_vida: item.cursoVida || item.curso_vida }} />
                          <GruposRiesgoBadges patient={{ grupo_riesgo: item.grupoRiesgo || item.grupo_riesgo, grupos_riesgo: item.gruposRiesgo || item.grupos_riesgo }} maxVisible={2} />
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${item.estado === 'confirmada' ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300' :
                            item.estado === 'reagendada' ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300' :
                              item.estado === 'en_reintento' ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300' : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300'
                          }`}>
                          {item.estado}
                        </span>

                        <LiveCallButton
                          callKey={item.id}
                          idleLabel="Llamar"
                          testId="campaign-tanda-call-btn"
                          onClick={() => handleCallSinglePatient(item)}
                          size="sm"
                          variant="outline"
                          className="text-xs font-bold rounded-xl gap-1"
                          idleClassName="bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/60 hover:bg-blue-50 dark:hover:bg-slate-700"
                          iconClassName="w-3 h-3 shrink-0"
                          title={`Llamar a ${item.nombre} (${item.telefono})`}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 3: CASOS AISLADOS NO CONTACTADOS                                  */}
        {/* ========================================================================= */}
        {activeTab === 'casos_humanos' && (
          <div className="space-y-4">
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-2xl p-4 text-xs text-red-900 dark:text-red-200">
              <strong className="block font-bold">Bandeja de Gestión Humana para Casos Aislados</strong>
              <span>
                Pacientes que no respondieron tras los reintentos automáticos de la campaña o presentaron inconvenientes de línea. Requieren intervención telefónica personalizada del personal de enfermería.
              </span>
            </div>

            {currentSlotPatients.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 p-6 text-center text-xs text-gray-500 dark:text-slate-400">
                No hay casos aislados pendientes en este momento. La plataforma ha procesado con éxito las confirmaciones.
              </div>
            ) : (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 divide-y divide-gray-100 dark:divide-slate-800">
                {currentSlotPatients.map(item => (
                  <div key={item.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="space-y-1">
                      <div className="font-bold text-gray-900 dark:text-white">{item.nombre}</div>
                      <div className="text-gray-500 dark:text-slate-400">Doc: {item.documento} • Tel: {item.telefono} • {item.intentos || 0} intentos</div>
                      <div className="flex flex-wrap items-center gap-1">
                        <CursoVidaBadge patient={{ curso_vida: item.cursoVida || item.curso_vida }} />
                        <GruposRiesgoBadges patient={{ grupo_riesgo: item.grupoRiesgo || item.grupo_riesgo, grupos_riesgo: item.gruposRiesgo || item.grupos_riesgo }} maxVisible={2} />
                      </div>
                    </div>
                    <LiveCallButton
                      callKey={item.id}
                      idleLabel="Reintentar Llamada"
                      testId="campaign-retry-call-btn"
                      onClick={() => handleCallSinglePatient(item)}
                      size="sm"
                      variant="outline"
                      className="text-xs font-bold rounded-xl gap-1"
                      idleClassName="bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60"
                      iconClassName="w-3.5 h-3.5 shrink-0"
                      title={`Reintentar llamada a ${item.nombre} (${item.telefono})`}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 4: SEGUIMIENTO AUTOMÁTICO DE INASISTENTES (+3d SMS -> +2d SMS+MAIL)*/}
        {/* ========================================================================= */}
        {activeTab === 'inasistentes' && (
          <NoShowFollowupPanel hospitalId={hospitalId} />
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 5: PARÁMETROS DE AUTOMATIZACIÓN                                   */}
        {/* ========================================================================= */}
        {activeTab === 'config' && (
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-6">
            <div>
              <h3 className="text-base font-bold text-gray-900 dark:text-white">Parámetros del Motor de Emisión</h3>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Configuración del motor multicanal, franjas horarias y políticas de reintento.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 bg-blue-50/50 dark:bg-blue-950/35 rounded-2xl border border-blue-200 dark:border-blue-800/60">
                <span className="font-bold text-blue-950 dark:text-blue-200 block mb-1">Franjas de Operación &amp; Tope Diario:</span>
                <span className="text-blue-800 dark:text-blue-300 leading-relaxed block">
                  <strong>24 Tandas de 30 minutos</strong> (08:00 AM a 06:00 PM). Tope oficial configurado en <strong>{DAILY_CALL_CAPACITY} llamadas IA/día</strong> (50/h) con desborde automático a <strong>SMS Respaldo (R1-04)</strong> y priorización P1→P5.
                </span>
              </div>

              <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/35 rounded-2xl border border-emerald-200 dark:border-emerald-800/60">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-emerald-950 dark:text-emerald-200">Política de Reintentos:</span>
                  <button
                    type="button"
                    onClick={handleToggleRetryUntilAnswered}
                    className={`text-[10px] px-2 py-0.5 rounded-full font-bold transition-colors ${config.retryUntilAnswered ? 'bg-emerald-600 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                      }`}
                  >
                    {config.retryUntilAnswered ? 'ACTIVO' : 'LIMITADO'}
                  </button>
                </div>
                <span className="text-emerald-800 dark:text-emerald-300 leading-relaxed block">
                  {config.retryUntilAnswered
                    ? 'Reintentar hasta que conteste: El motor reasigna las llamadas no contestadas a la siguiente tanda disponible durante el día.'
                    : 'Reintentos fijados a un límite manual de llamadas por paciente.'}
                </span>
              </div>

              <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/35 rounded-2xl border border-indigo-200 dark:border-indigo-800/60">
                <span className="font-bold text-indigo-950 dark:text-indigo-200 block mb-1">Motor de Asistentes IA:</span>
                <span className="text-indigo-800 dark:text-indigo-300 leading-relaxed block">
                  Orquestación inteligente multicanal con voz conversacional natural, optimización automática de contacto efectivo y descarte instantáneo de buzones de voz.
                </span>
              </div>
            </div>

            <div className="p-4 bg-gray-50 dark:bg-slate-800/70 rounded-2xl border border-gray-200 dark:border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-bold text-gray-900 dark:text-white block">Modo de Operación del Motor:</span>
                <span className="text-gray-500 dark:text-slate-400">
                  {config.isLiveEnabled ? 'Las campañas programadas se emiten automáticamente mediante el Motor de Asistentes IA.' : 'Modo Standby Seguro activo para validación clínica previa.'}
                </span>
              </div>
              <Button
                size="sm"
                onClick={handleToggleEngine}
                className={config.isLiveEnabled ? 'bg-amber-600 hover:bg-amber-700 text-white font-bold' : 'bg-emerald-600 hover:bg-emerald-700 text-white font-bold'}
              >
                {config.isLiveEnabled ? 'Pasar a Standby Seguro' : 'Activar Modo En Vivo'}
              </Button>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* MODAL EXCLUSIVO DE RELANZAMIENTO DE CAMPAÑA                               */}
        {/* Solo permite editar: Fechas, Días, Semanas, Lugares y Frecuencia           */}
        {/* ========================================================================= */}
        {showRelaunchDialog && selectedCampaign && (
          <Dialog open={showRelaunchDialog} onOpenChange={setShowRelaunchDialog}>
            <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-0 rounded-2xl">
              <div className="bg-gradient-to-r from-emerald-900 to-slate-900 p-6 text-white rounded-t-2xl">
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                  Relanzamiento de Campaña SADI
                </span>
                <DialogTitle className="text-xl font-bold mt-2 flex items-center gap-2">
                  <RotateCcw className="w-5 h-5 text-emerald-400" />
                  Relanzar Campaña: {selectedCampaign?.nombre}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300 mt-1">
                  La directriz clínica y segmentación original se conservan intactas. Configura el nuevo calendario de ejecución, frecuencia, lugar y horarios.
                </DialogDescription>
              </div>

              <div className="p-6 space-y-6">
                {/* Información Fija de la Campaña Original */}
                <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl p-4 text-xs space-y-2">
                  <div className="flex justify-between border-b border-slate-200 dark:border-slate-700 pb-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Segmentación Original:</span>
                    <strong className="text-slate-800 dark:text-slate-100">
                      {selectedCampaign?.segmento_cursos?.join(', ') || selectedCampaign?.segmento_riesgos?.join(', ') || selectedCampaign?.origen_nombre || 'General'}
                    </strong>
                  </div>
                  <div className="flex justify-between border-b border-slate-200 dark:border-slate-700 pb-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Canales Autorizados:</span>
                    <strong className="text-slate-800 dark:text-slate-100">
                      {selectedCampaign?.canal || 'Llamada IA, SMS, Correo E-mail'}
                    </strong>
                  </div>
                  {selectedCampaign?.directriz_ia && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 italic pt-1">
                      "{selectedCampaign?.directriz_ia}"
                    </div>
                  )}
                </div>

                {/* 1. SELECCIÓN DE FRECUENCIA & CALENDARIO (Diario, Semanal, Mensual) */}
                <div className="space-y-3">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider block">
                    1. Nuevo Calendario & Frecuencia de Lanzamiento
                  </Label>
                  <CampaignSchedulingCalendar
                    initialFrequency={selectedCampaign?.config_frecuencia?.frequency || 'diaria'}
                    onScheduleChange={(sched) => setRelaunchSchedule(sched)}
                  />
                </div>

                {/* 2. LUGAR / SEDE DE ATENCIÓN */}
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider block">
                    2. Sede o Lugar de Atención Asignado
                  </Label>
                  <div className="flex items-center gap-2">
                    <Building2 className="w-5 h-5 text-slate-400" />
                    <select
                      value={relaunchLugar}
                      onChange={(e) => setRelaunchLugar(e.target.value)}
                      className="w-full text-xs p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium"
                    >
                      {CALI_IPS_SEDES.map((sede) => (
                        <option key={sede} value={sede}>{sede}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 3. HORARIOS DE TANDA (08:30 AM a 08:00 PM) */}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                      3. Horarios Permitidos (08:00 AM a 06:00 PM)
                    </Label>
                    <span className="text-xs text-slate-500 dark:text-slate-400">{relaunchFranjas.length} franjas</span>
                  </div>
                  <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 max-h-32 overflow-y-auto p-1 bg-slate-50 dark:bg-slate-800/70 rounded-xl border border-slate-200 dark:border-slate-700">
                    {FRANJAS_HORARIAS_10H.map(franja => {
                      const isSel = relaunchFranjas.includes(franja);
                      return (
                        <button
                          key={franja}
                          type="button"
                          onClick={() => {
                            setRelaunchFranjas(prev =>
                              isSel ? prev.filter(f => f !== franja) : [...prev, franja]
                            );
                          }}
                          className={`py-1 px-1.5 rounded-lg text-xs font-medium transition-all ${isSel
                              ? 'bg-emerald-600 text-white shadow-sm'
                              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                        >
                          {franja}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 4. REINTENTAR HASTA QUE CONTESTE */}
                <div className="p-3.5 bg-amber-50/70 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <RotateCcw className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      <span className="font-bold text-xs text-amber-900 dark:text-amber-200">
                        Reintentar automáticamente hasta que conteste
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={relaunchRetryUntilAnswer}
                      onChange={(e) => setRelaunchRetryUntilAnswer(e.target.checked)}
                      className="w-4 h-4 text-emerald-600 rounded"
                    />
                  </div>
                  {relaunchRetryUntilAnswer && (
                    <div className="flex items-center gap-3 text-xs text-amber-800 dark:text-amber-300 pt-1.5 border-t border-amber-200 dark:border-amber-800/60">
                      <span>Máximo de reintentos por paciente:</span>
                      <select
                        value={relaunchMaxRetries}
                        onChange={(e) => setRelaunchMaxRetries(Number(e.target.value))}
                        className="bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 rounded px-2 py-0.5 font-bold text-slate-800 dark:text-slate-100"
                      >
                        <option value={1}>1 reintento</option>
                        <option value={2}>2 reintentos</option>
                        <option value={3}>3 reintentos (Recomendado)</option>
                        <option value={5}>5 reintentos</option>
                      </select>
                    </div>
                  )}
                </div>
                {/* 5. CONTENIDO DEL MENSAJE (LLAMADA IA, SMS Y CORREO) */}
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider block">
                    5. Canales, Guion de Llamada IA y Contenido Exacto (SMS y Correo)
                  </Label>
                  <CampaignMessageComposer
                    compact
                    channels={relaunchChannels}
                    onToggleChannel={(chKey) => setRelaunchChannels((prev) => ({ ...prev, [chKey]: !prev[chKey] }))}
                    callPurpose={relaunchDirectriz}
                    onCallPurposeChange={setRelaunchDirectriz}
                    smsMessage={relaunchSmsMessage}
                    onSmsMessageChange={setRelaunchSmsMessage}
                    emailSubject={relaunchEmailSubject}
                    onEmailSubjectChange={setRelaunchEmailSubject}
                    emailBody={relaunchEmailBody}
                    onEmailBodyChange={setRelaunchEmailBody}
                  />
                </div>
              </div>

              <DialogFooter className="p-6 pt-0">
                <Button
                  variant="outline"
                  onClick={() => setShowRelaunchDialog(false)}
                  className="bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs rounded-xl"
                >
                  Cancelar
                </Button>
                <Button
                  onClick={handleConfirmRelaunch}
                  disabled={submitting}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md gap-1.5"
                >
                  {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  Confirmar y Relanzar Campaña
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        {/* MODAL EDITAR CONTENIDO DEL MENSAJE (SMS Y CORREO) */}
        {showMessageModal && selectedCampaign && (
          <Dialog open={showMessageModal} onOpenChange={setShowMessageModal}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-0 rounded-2xl">
              <div className="bg-gradient-to-r from-indigo-900 to-slate-900 p-5 text-white rounded-t-2xl">
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  <Edit className="w-5 h-5 text-indigo-300" />
                  Redactar / Editar Mensaje de Campaña
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300 mt-1">
                  {selectedCampaign.nombre} · Edita el texto del SMS y el Correo Electrónico que recibirán los pacientes.
                </DialogDescription>
              </div>
              <div className="p-5">
                <CampaignMessageComposer
                  channels={msgEditChannels}
                  onToggleChannel={(chKey) => setMsgEditChannels((prev) => ({ ...prev, [chKey]: !prev[chKey] }))}
                  callPurpose={msgEditDirectriz}
                  onCallPurposeChange={setMsgEditDirectriz}
                  smsMessage={msgEditSms}
                  onSmsMessageChange={setMsgEditSms}
                  emailSubject={msgEditEmailSubject}
                  onEmailSubjectChange={setMsgEditEmailSubject}
                  emailBody={msgEditEmailBody}
                  onEmailBodyChange={setMsgEditEmailBody}
                />
              </div>
              <DialogFooter className="p-5 pt-0 flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowMessageModal(false)}
                  className="text-xs rounded-xl"
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleSaveCampaignMessage(false)}
                  disabled={submitting}
                  className="text-xs font-bold rounded-xl border-indigo-300 text-indigo-700 dark:text-indigo-300"
                >
                  Guardar Cambios
                </Button>
                <Button
                  type="button"
                  onClick={() => handleSaveCampaignMessage(true)}
                  disabled={submitting}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl gap-1.5"
                >
                  {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Guardar y Emitir Ahora
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        {/* MODAL CREAR NUEVA CAMPAÑA CON MENSAJE DIRECTAMENTE EN CAMPAÑAS */}
        {showCreateCampaignModal && (
          <Dialog open={showCreateCampaignModal} onOpenChange={setShowCreateCampaignModal}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-0 rounded-2xl">
              <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 p-5 text-white rounded-t-2xl">
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  <Plus className="w-5 h-5 text-emerald-300" />
                  Nueva Campaña con Mensaje (SMS y Correo)
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300 mt-1">
                  Si la fecha de arranque es HOY ({campaignDispatchService.getColombiaTodayIso()}), los SMS y Correos se disparan automáticamente al guardar.
                </DialogDescription>
              </div>
              <div className="p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="sm:col-span-2 space-y-1">
                    <Label className="text-xs font-bold">Nombre de la Campaña</Label>
                    <input
                      type="text"
                      data-testid="quick-camp-name-input"
                      value={newCampName}
                      onChange={(e) => setNewCampName(e.target.value)}
                      placeholder="Ej: Jornada Preventiva Juventud · Prueba Hoy"
                      className="w-full text-xs px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-bold">Paquete de Campaña</Label>
                    <select
                      value={newCampPackage}
                      onChange={(e) => setNewCampPackage(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      <option value="curso_vida">Paquete: Cursos de Vida</option>
                      <option value="grupo_riesgo">Paquete: Grupos de Riesgo</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-bold">Fecha de Arranque</Label>
                    <input
                      type="date"
                      data-testid="quick-camp-date-input"
                      min={campaignDispatchService.getColombiaTodayIso()}
                      value={newCampDate}
                      onChange={(e) => setNewCampDate(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1">
                    <Label className="text-xs font-bold">Curso de Vida Objetivo (Censo real BD)</Label>
                    <select
                      value={newCampCursoVida}
                      onChange={(e) => setNewCampCursoVida(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      <option value="todos">Todos los Cursos de Vida</option>
                      <option value="primera_infancia">Primera Infancia (0–5 años)</option>
                      <option value="infancia">Infancia (6–11 años)</option>
                      <option value="adolescencia">Adolescencia (12–17 años)</option>
                      <option value="juventud">Juventud (18–28 años)</option>
                      <option value="adultez">Adultez (29–59 años)</option>
                      <option value="vejez">Vejez (60+ años)</option>
                      <option value="preventivo_mujer">Materno-Perinatal / Preventivo de la Mujer</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2 space-y-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Destinatarios en BD VPS ({Object.keys(newCampSelectedPatients).length > 0
                          ? `${Object.keys(newCampSelectedPatients).length} seleccionados manualmente`
                          : `${newCampCandidatesTotal.toLocaleString('es-CO')} en la cohorte`})
                      </Label>
                      {Object.keys(newCampSelectedPatients).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setNewCampSelectedPatients({})}
                          className="text-[11px] font-bold text-blue-600 dark:text-blue-400 underline"
                        >
                          Limpiar selección
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={newCampPatientSearch}
                      onChange={(e) => setNewCampPatientSearch(e.target.value)}
                      placeholder="Buscar paciente por nombre, cédula o teléfono (ej. Jimmy Romero)..."
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                    <div className="max-h-40 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                      {loadingNewCampCandidates ? (
                        <div className="p-3 text-center text-[11px] text-slate-500">
                          Consultando pacientes en PostgreSQL SADI...
                        </div>
                      ) : newCampCandidates.length === 0 ? (
                        <div className="p-3 text-center text-[11px] text-slate-500">
                          No se encontraron pacientes con ese criterio.
                        </div>
                      ) : (
                        newCampCandidates.map((p) => {
                          const pid = String(p.patient_id || p.id);
                          const checked = Boolean(newCampSelectedPatients[pid]);
                          return (
                            <label
                              key={pid}
                              className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer text-[11px] ${
                                checked ? 'bg-emerald-50/80 dark:bg-emerald-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setNewCampSelectedPatients((prev) => {
                                      const next = { ...prev };
                                      if (next[pid]) delete next[pid];
                                      else next[pid] = p;
                                      return next;
                                    });
                                  }}
                                  className="w-3.5 h-3.5 rounded text-emerald-600 shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-900 dark:text-white truncate">
                                    {p.nombre || p.name}
                                  </div>
                                  <div className="text-[10px] text-slate-500 font-mono truncate">
                                    {p.tipo_documento || 'CC'} {p.cc || p.document} · {p.telefono || p.phone || 'Sin tel.'} · {p.curso_vida || p.grupo_vida || 'Sin curso'}
                                  </div>
                                </div>
                              </div>
                              <span className="text-[10px] text-slate-500 shrink-0">
                                {p.barrio || p.comuna || p.ciudad || ''}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                    <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      Si marcas pacientes específicos, la campaña se dirigirá únicamente a ellos; si no marcas ninguno, aplicará a toda la cohorte filtrada.
                    </p>
                  </div>
                  <div className="sm:col-span-2 space-y-1">
                    <Label className="text-xs font-bold">Sede / Lugar de Atención</Label>
                    <select
                      value={newCampLugar}
                      onChange={(e) => setNewCampLugar(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      {CALI_IPS_SEDES.map((sede) => (
                        <option key={sede} value={sede}>{sede}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <CampaignMessageComposer
                  channels={newCampChannels}
                  onToggleChannel={(chKey) => setNewCampChannels((prev) => ({ ...prev, [chKey]: !prev[chKey] }))}
                  callPurpose={newCampDirectriz}
                  onCallPurposeChange={setNewCampDirectriz}
                  smsMessage={newCampSms}
                  onSmsMessageChange={setNewCampSms}
                  emailSubject={newCampEmailSubject}
                  onEmailSubjectChange={setNewCampEmailSubject}
                  emailBody={newCampEmailBody}
                  onEmailBodyChange={setNewCampEmailBody}
                />
              </div>
              <DialogFooter className="p-5 pt-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowCreateCampaignModal(false)}
                  className="text-xs rounded-xl"
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  data-testid="btn-confirmar-nueva-campana"
                  onClick={handleCreateQuickCampaign}
                  disabled={submitting}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl gap-1.5"
                >
                  {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {newCampDate === campaignDispatchService.getColombiaTodayIso()
                    ? 'Guardar y Lanzar Hoy (Llamada / SMS / Correo)'
                    : 'Programar Campaña'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        {/* MODAL ELIMINAR CAMPAÑA */}
        {showDeleteDialog && selectedCampaign && (
          <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>¿Eliminar esta campaña?</AlertDialogTitle>
                <AlertDialogDescription>
                  Esta acción retirará la campaña "{selectedCampaign?.nombre}" del panel operativo.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction onClick={handleDeleteCampaign} className="bg-red-600 hover:bg-red-700">
                  Eliminar
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}

      </div>
    </Layout>
  );
};

export default CampaignsPage;
