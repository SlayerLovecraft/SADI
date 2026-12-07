// ==============================================================================
// IvrSchedulePage.jsx - CRONOGRAMA AUTOMÁTICO Y ROADMAP MENSUAL SADI 3280
// 1. ROADMAP MENSUAL EN 3 SECCIONES:
//    - Sección 1: Resolución 3280 (Todos los pacientes, hitos clínicos calculados,
//      horarios 10am-6pm inamovibles, renovación fin de mes, histórico de meses y descarga)
//    - Sección 2: Campañas (Ruta de campañas activas del mes, filtros de edad, reintentos)
//    - Sección 3: Individual o Particular (Llamadas bajo demanda, efectividad y transcripciones)
//    - Descarga Excel (3 hojas: Resolución 3280, Campañas, Individuales)
// 2. MONITOR DE TANDAS DIARIAS (Tandas de 32 pacientes cada 30 min)
// 3. BANDEJA DE CASOS AISLADOS (Gestión Humana)
// ==============================================================================

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import {
  getAllowedCursoKeysForUser,
  isCampaignAllowedForUser,
  canonicalizeCursoKey,
  formatCursosVidaLabel,
} from '@/services/cursoVidaConfig';
import { isPatientAssignedToDoctor } from '@/pages/doctor/doctorUtils';
import { 
  Clock, PhoneCall, CheckCircle2, AlertTriangle, UserX, 
  RotateCw, ShieldAlert, Sparkles, Phone, MessageSquare, 
  Calendar, Check, UserCheck, Search, Filter, Info, ChevronRight,
  Settings, ArrowRight, ShieldCheck, Download, FileSpreadsheet,
  Eye, CheckCircle, FileText, Layers, History, Users, RefreshCw,
  Baby, Stethoscope, ChevronLeft, Mail, Power, Smartphone,
  Play, Square, Loader2, ClipboardList, Ban, Copy
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  ivrScheduleService, 
  IVR_TIME_SLOTS, 
  MAX_PATIENTS_PER_BATCH,
  getNextTandaSlotForTime,
  resolveOperationalDateISO,
  selectResolutionBatchToDispatch,
  applyRealCallOutcomeToSchedule,
  rolloverPastPendingSlots,
} from '@/services/ivrScheduleService';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import { callTraceLoggerService } from '@/services/callTraceLoggerService';
import { vapiIntegrationService } from '@/services/vapiIntegrationService';
import { isLocalSinglePatientMode, getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import {
  OPENVOX_VOICE_FAILOVER_POOL,
  SADI_CLOUD_VOICE_BACKUP,
  isSipTrunkTransportFailure,
} from '@/lib/sadiCore';
import LiveCallButton, { useDailyCallQuota, DailyQuotaBadge } from '@/components/LiveCallButton';
import { roadmapService, MESES_DEL_ANIO } from '@/services/roadmapService';
import ResolutionAnnualMatrix from '@/components/ResolutionAnnualMatrix';
import NoShowFollowupPanel from '@/components/NoShowFollowupPanel';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import { DAILY_CALL_CAPACITY, getPriorityMeta } from '@/services/callCapacityService';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export default function IvrSchedulePage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const today = new Date();
  const doctorAccess = useMemo(() => getAllowedCursoKeysForUser(user), [user]);
  // Solo usuarios de Hospital (o médicos autorizados) pueden activar/lanzar la Resolución 3280
  const isHospitalUser = useMemo(
    () => ['hospital_admin', 'super_admin', 'operator'].includes(user?.role),
    [user?.role]
  );
  const canLaunchResolution = useMemo(
    () => isHospitalUser || (user?.role === 'doctor' && Boolean(user?.puede_lanzar_llamadas)),
    [isHospitalUser, user?.role, user?.puede_lanzar_llamadas]
  );
  const localSandboxActive = isLocalSinglePatientMode();

  // Pestaña principal: 'roadmap' | 'tandas' | 'sms_email_r1_r2' | 'casos_humanos' | 'inasistentes' | 'config'
  const [activeTab, setActiveTab] = useState('roadmap');

  // Sub-sección del Roadmap: 'resolucion' | 'campanas' | 'individual'
  const [roadmapSection, setRoadmapSection] = useState('resolucion');
  const [roadmapDisplayMode, setRoadmapDisplayMode] = useState('visual'); // 'visual' | 'tabla'
  const [selectedYear, setSelectedYear] = useState(today.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(today.getMonth() + 1);

  // Estados de datos del Roadmap
  const [resolutionRoadmap, setResolutionRoadmap] = useState([]);
  const [campaignsRoadmap, setCampaignsRoadmap] = useState([]);
  const [individualRoadmap, setIndividualRoadmap] = useState([]);
  const [loadingRoadmap, setLoadingRoadmap] = useState(false);
  const [filterCursoVida, setFilterCursoVida] = useState('todos');
  const [roadmapSearch, setRoadmapSearch] = useState('');

  // Estados de tandas diarias
  const [scheduleData, setScheduleData] = useState(null);
  const [loadingDaily, setLoadingDaily] = useState(true);
  const [selectedSlotId, setSelectedSlotId] = useState(() => getNextTandaSlotForTime(new Date()).slot.id);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('todos');
  const [config, setConfig] = useState(() => ivrScheduleService.getConfig());
  const [nowTick, setNowTick] = useState(() => new Date());

  // Filtros de la pestaña SMS y E-Mail (R1 / R2)
  const [altFilterMode, setAltFilterMode] = useState('todos'); // 'todos' | 'desborde' | 'p5' | 'p4' | 'con_email'
  const [altSearch, setAltSearch] = useState('');
  const [altPage, setAltPage] = useState(1);

  // Modal para registro de gestión humana
  const [selectedHumanCase, setSelectedHumanCase] = useState(null);
  const [humanNotes, setHumanNotes] = useState('');
  const [humanOutcome, setHumanOutcome] = useState('contactado_exitoso');

  // Modal de Transcripción de llamada
  const [selectedTranscriptItem, setSelectedTranscriptItem] = useState(null);
  const [showTranscriptModal, setShowTranscriptModal] = useState(false);

  // Motor real de lanzamiento de llamadas de la Resolución 3280 (producción y pruebas)
  const dispatchRunningRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const scheduleDataRef = useRef(scheduleData);
  useEffect(() => {
    scheduleDataRef.current = scheduleData;
  }, [scheduleData]);

  const [resolutionDispatchState, setResolutionDispatchState] = useState({
    running: false,
    total: 0,
    completed: 0,
    confirmed: 0,
    retried: 0,
    humanEscalated: 0,
    currentPatientName: '',
    currentPatientDoc: '',
    currentPhase: '',
    slotHora: '',
    lastRunSummary: null,
  });

  // Modal de vista previa en vivo del Plan Clínico Res. 3280 (Núcleo SADI)
  const [planPreviewModalOpen, setPlanPreviewModalOpen] = useState(false);
  const [planPreviewLoading, setPlanPreviewLoading] = useState(false);
  const [planPreviewData, setPlanPreviewData] = useState(null);
  const [planPreviewError, setPlanPreviewError] = useState(null);

  // Puestos futuros asignados automáticamente tras una consulta Res. 3280
  const [upcomingFollowups, setUpcomingFollowups] = useState([]);

  const loadUpcomingFollowups = async () => {
    try {
      const hospId = user?.hospitalId || user?.hospital_id || null;
      const singleDoc = getLocalSinglePatientDoc();
      let q = supabase
        .from('patient_res3280_followups')
        .select('*')
        .eq('status', 'programado')
        .order('scheduled_date', { ascending: true })
        .limit(12);
      if (singleDoc) {
        q = q.eq('patient_document', singleDoc);
      } else if (hospId) {
        q = q.eq('hospital_id', hospId);
      }
      const { data, error } = await q;
      if (!error && Array.isArray(data)) {
        setUpcomingFollowups(data);
      }
    } catch { /* tabla opcional si no ha migrado */ }
  };

  const dailyQuota = useDailyCallQuota(user?.hospitalId || user?.hospital_id || null);

  useEffect(() => {
    loadRoadmapData(selectedYear, selectedMonth);
    loadDailySchedule();
    loadUpcomingFollowups();

    // Sincronización en tiempo real: si vapi-webhook registra corte anti-buzón, reencola la tanda en vivo
    const channel = supabase
      .channel('sadi-vapi-cuts-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'vapi_agent_sessions' },
        async (payload) => {
          const row = payload?.new;
          if (!row) return;
          const isCutoff =
            row.deteccion_buzon === true ||
            row.estado_llamada === 'cancelada_pre_cobro' ||
            row.estado_llamada === 'buzon_cortado';
          if (!isCutoff) return;

          try {
            const res = await ivrScheduleService.applyVoicemailCutoffToSchedule(
              row.patient_id || row.telefono_llamado,
              {
                capaDeteccion: row.capa_deteccion || 'pre_answer_sip_183',
                reason: row.motivo_corte || row.estado_llamada
              }
            );
            if (res?.schedule) {
              setScheduleData(res.schedule);
            }
          } catch {
            // No interrumpir interfaz si no aplica a cohorte actual
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel).catch(() => null);
    };
  }, []);

  // Auto-recuperación si el usuario entra a Tandas o SMS/E-Mail y la cola aún no se había cargado (o vino vacía)
  useEffect(() => {
    if ((activeTab === 'tandas' || activeTab === 'sms_email_r1_r2') && !loadingDaily) {
      if (!scheduleData || !Array.isArray(scheduleData.items) || scheduleData.items.length === 0) {
        loadDailySchedule(true);
      }
    }
  }, [activeTab, user?.id, user?.hospitalId]);

  const loadRoadmapData = async (year = selectedYear, month = selectedMonth) => {
    setLoadingRoadmap(true);
    try {
      const [campData, indivData] = await Promise.all([
        roadmapService.getCampaignsRoadmap(null, year, month),
        roadmapService.getIndividualCallsRoadmap(null, year, month)
      ]);
      setCampaignsRoadmap(campData);
      setIndividualRoadmap(indivData);
    } catch (e) {
      console.error('Error cargando roadmap:', e);
      toast({
        title: "Error cargando roadmap",
        description: e.message,
        variant: "destructive"
      });
    } finally {
      setLoadingRoadmap(false);
    }
  };

  const loadDailySchedule = async (force = false) => {
    setLoadingDaily(true);
    try {
      const hospId = user?.hospitalId || user?.hospital_id || null;
      const rawData = await ivrScheduleService.getDailySchedule(hospId, force);
      const rolled = rolloverPastPendingSlots(rawData, new Date());
      const finalData = rolled.schedule || rawData;
      setScheduleData(finalData);
      scheduleDataRef.current = finalData;

      if (rolled.movedCount > 0 && finalData?.fecha && rolled.targetSlotId) {
        const cleanedCfg = ivrScheduleService.clearSlotDispatched(finalData.fecha, rolled.targetSlotId);
        setConfig(cleanedCfg);
      }

      // Seleccionar automáticamente la tanda activa/próxima con pacientes pendientes
      const firstActiveWithPending = IVR_TIME_SLOTS.find((slot) =>
        (finalData?.items || []).some(
          (it) => it.slotId === slot.id && (it.estado === 'programada' || it.estado === 'en_reintento')
        )
      );
      if (firstActiveWithPending) {
        setSelectedSlotId(firstActiveWithPending.id);
      } else if (rolled.targetSlotId) {
        setSelectedSlotId(rolled.targetSlotId);
      }
    } catch (e) {
      console.error('Error cargando cronograma diario:', e);
    } finally {
      setLoadingDaily(false);
    }
  };

  // Reloj en vivo + motor automático continuo de la Resolución 3280 (solo cuando está ACTIVA)
  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(new Date());
    }, 15000);
    return () => clearInterval(timer);
  }, []);

  const nextSlotInfo = useMemo(() => getNextTandaSlotForTime(nowTick), [nowTick]);
  // El inicio es siempre inamovible: automáticamente la siguiente tanda hábil
  const selectedStartSlotId = config.resolutionActive
    ? config.resolutionStartSlotId || nextSlotInfo.slot.id
    : nextSlotInfo.slot.id;
  const selectedStartSlot =
    IVR_TIME_SLOTS.find((s) => s.id === selectedStartSlotId) || nextSlotInfo.slot;

  /**
   * Lanza llamadas REALES salientes de la Resolución 3280 en orden P1 -> P5
   * a través de `liveCallLifecycleService.executeLiveCall` -> Edge Function `vapi-outbound-call`
   * (con filtro por edad/sexo, memoria persistente del Núcleo SADI, IVR 1/2/3 y agendamiento real).
   */
  const dispatchResolutionBatch = async ({
    preferredSlotId = null,
    allowRelaunch = false,
    trigger = 'manual',
  } = {}) => {
    if (dispatchRunningRef.current) {
      toast({
        title: 'Lanzamiento en curso',
        description: 'Ya hay un lanzamiento activo de la Resolución 3280 ejecutándose en este momento.',
      });
      return { started: false, reason: 'already_running' };
    }

    const hospId = user?.hospitalId || user?.hospital_id || null;
    let activeSchedule = scheduleDataRef.current;
    if (!activeSchedule || !Array.isArray(activeSchedule.items) || activeSchedule.items.length === 0) {
      activeSchedule = await ivrScheduleService.getDailySchedule(hospId, true);
    }
    // Reubicar automáticamente cualquier paciente sin contacto que hubiera quedado en una tanda pasada
    if (trigger !== 'auto_schedule' && activeSchedule?.items?.length) {
      const rolledBefore = rolloverPastPendingSlots(activeSchedule, new Date());
      activeSchedule = rolledBefore.schedule || activeSchedule;
      if (rolledBefore.movedCount > 0 && activeSchedule?.fecha && rolledBefore.targetSlotId) {
        const cleanedCfg = ivrScheduleService.clearSlotDispatched(activeSchedule.fecha, rolledBefore.targetSlotId);
        setConfig(cleanedCfg);
      }
    }
    setScheduleData(activeSchedule);
    scheduleDataRef.current = activeSchedule;

    const rawList = Array.isArray(activeSchedule?.items) ? activeSchedule.items : [];
    const scopedList = doctorAccess.restricted
      ? doctorAccess.keys.length === 0
        ? []
        : rawList.filter((it) => isPatientAssignedToDoctor(it, user))
      : rawList;

    const latestQuota = liveCallLifecycleService.getQuotaSnapshot();
    const remainingCap = latestQuota?.loaded
      ? Number(latestQuota.remainingToday ?? DAILY_CALL_CAPACITY)
      : Number(dailyQuota?.remainingToday ?? DAILY_CALL_CAPACITY);

    const batch = selectResolutionBatchToDispatch(scopedList, {
      preferredSlotId,
      maxBatchSize: config.batchSize || MAX_PATIENTS_PER_BATCH,
      remainingQuota: remainingCap,
      allowAlreadyContactedFallback: allowRelaunch,
    });

    if (batch.quotaExhausted) {
      toast({
        title: 'Cupo diario de llamadas agotado',
        description: `Se alcanzó el tope operativo de ${DAILY_CALL_CAPACITY} llamadas exitosas para hoy.`,
        variant: 'destructive',
      });
      return { started: false, reason: 'quota_exhausted' };
    }

    if (!batch.items.length) {
      if (trigger !== 'auto_schedule') {
        toast({
          title: 'Sin pacientes pendientes por llamar',
          description:
            scopedList.length > 0
              ? 'Todos los pacientes programados de hoy ya fueron contactados. Usa "Relanzar Verificación" si deseas volver a marcar.'
              : 'No hay pacientes con teléfono válido cargados en el cronograma de hoy.',
        });
      }
      return { started: false, reason: 'empty_batch' };
    }

    dispatchRunningRef.current = true;
    stopRequestedRef.current = false;
    setSelectedSlotId(batch.slotId);

    const total = batch.items.length;
    let completed = 0;
    let confirmed = 0;
    let retried = 0;
    let humanEscalated = 0;
    let lastFailureReason = '';
    let lastRetrySlotId = null;
    let lastRetrySlotHora = null;

    const formatFailureReasonEs = (rawReason) => {
      const r = String(rawReason || '').trim();
      if (!r) return 'Sin respuesta del destino';
      const low = r.toLowerCase();
      if (low.includes('silence-timed-out')) return 'Línea en silencio sin respuesta del paciente (reintento programado)';
      if (low.includes('408')) return 'Timeout SIP 408 en troncal Issabel / OpenVox (se aplicó failover GSM)';
      if (low.includes('503')) return 'Troncal SIP / OpenVox devolvió SIP 503 (se intentó failover GSM; verificar Issabel/SIM)';
      if (low.includes('failed-to-connect')) return 'Troncal SIP no logró enlazar la llamada (Issabel -> OpenVox)';
      if (low.includes('486') || low.includes('busy')) return 'Línea del paciente ocupada o rechazada';
      if (low.includes('voicemail') || low.includes('machine') || low.includes('buzon')) return 'Buzón de voz detectado';
      if (low.includes('did-not-answer') || low.includes('no-answer') || low.includes('timeout')) return 'Paciente no contestó';
      return r;
    };

    // Secuencia inteligente de salida:
    // 1) OpenVox Puerto 13 (principal $0 GSM) -> 2) Puerto 12 (respaldo SIM si solo 13 está ocupado)
    // -> 3) Troncal SADI Cloud (+12762765146) si el gateway Issabel/OpenVox no conecta
    const failoverPorts = [
      ...OPENVOX_VOICE_FAILOVER_POOL.slice(0, 2),
      SADI_CLOUD_VOICE_BACKUP,
    ];

    setResolutionDispatchState((prev) => ({
      ...prev,
      running: true,
      total,
      completed: 0,
      confirmed: 0,
      retried: 0,
      humanEscalated: 0,
      currentPatientName: batch.items[0]?.nombre || '',
      currentPatientDoc: batch.items[0]?.documento || '',
      currentPhase: 'Iniciando llamada Res. 3280...',
      slotHora: batch.slotHora || '',
    }));

    try {
      for (let i = 0; i < batch.items.length; i++) {
        if (stopRequestedRef.current) break;
        const item = batch.items[i];

        let callRes = null;
        let winningPortLabel = failoverPorts[0].label;

        for (let pIdx = 0; pIdx < failoverPorts.length; pIdx++) {
          if (stopRequestedRef.current) break;
          const portCfg = failoverPorts[pIdx];
          winningPortLabel = portCfg.label;
          const isFailoverAttempt = pIdx > 0;
          const hasNextTrunk = pIdx < failoverPorts.length - 1;

          setResolutionDispatchState((prev) => ({
            ...prev,
            currentPatientName: item.nombre || 'Paciente',
            currentPatientDoc: item.documento || '',
            currentPhase: portCfg.isCloudBackup
              ? `Failover automático → Marcando por ${portCfg.label} (${portCfg.callerNumber})...`
              : isFailoverAttempt
                ? `Failover SIP → Reintentando por ${portCfg.label} (${portCfg.callerNumber})...`
                : `Marcando (${i + 1}/${total}) por ${portCfg.label}...`,
          }));

          callRes = await liveCallLifecycleService.executeLiveCall({
            targetKey: isFailoverAttempt ? `${item.id}-p${portCfg.port}` : item.id,
            phoneNumber: item.telefono,
            antiVoicemailConfig: config,
            openLogWindow: false,
            suppressFailoverSideEffects: hasNextTrunk,
            autoCloudBackupFailover: false,
            uiOrigin: `Cronograma Res. 3280 (${portCfg.label}${isFailoverAttempt ? ' · Failover' : ''})`,
            buttonLabel: 'Activar y Lanzar Resolución 3280',
            patientData: {
              patientId: item.patientId || item.pacienteId || null,
              hospitalId: item.hospitalId || hospId || null,
              doctorId: item.doctorId || item.doctor_id || user?.doctor_id || null,
              slotTanda: item.slotId || batch.slotId || null,
              gsmPort: portCfg.port,
              callerNumber: portCfg.callerNumber,
              phoneNumberId: portCfg.vapiPhoneNumberId,
              isCloudBackup: Boolean(portCfg.isCloudBackup),
              routeMode: portCfg.isCloudBackup ? 'vapi_cloud_backup' : `vapi_issabel_port${portCfg.port}`,
              nombre: item.nombre,
              cedula: item.documento,
              documento: item.documento,
              programa3280: item.programa3280 || item.programaPrincipal || item.programa || 'Demanda Inducida Res. 3280',
              hitoClinico: item.accion3280 || item.hitoClinico || 'Valoración Integral Res. 3280',
              motivoLlamada: item.programa3280 || item.accion3280 || 'Demanda Inducida Res. 3280',
              cursoVida: item.cursoVida || item.curso_vida,
              curso_vida: item.curso_vida || item.cursoVida,
              cursoVidaId: item.cursoVidaId || item.curso_vida_key,
              birthdate: item.birthdate || item.fecha_nacimiento || null,
              sex: item.sex || item.sexo || null,
              edad: item.edad ?? null,
              direccion: item.direccion || 'Santiago de Cali',
            },
            onStateChange: (st) => {
              const phaseLabels = {
                calling: `Marcando por ${portCfg.label} (${portCfg.callerNumber})...`,
                in_call: `En llamada activa por ${portCfg.label} (IVR Res. 3280)...`,
                ending: 'Finalizando, guardando memoria y asignando próximo puesto...',
                failed: `Sin contacto en ${portCfg.label}`,
              };
              setResolutionDispatchState((prev) => ({
                ...prev,
                currentPhase: phaseLabels[st?.phase] || prev.currentPhase,
              }));
            },
          });

          if (callRes?.blockedByRecallGuard || (callRes?.ok && callRes?.outcome === 'success')) {
            break;
          }
          const rawErr = String(callRes?.endedReason || callRes?.reason || callRes?.message || '');
          // Hacer failover a otro puerto/troncal SOLO si falló el transporte SIP (408, 503, failed-to-connect)
          if (!isSipTrunkTransportFailure(rawErr)) {
            break;
          }
          // Si todo el gateway Issabel/OpenVox no pudo conectar (failed-to-connect), saltar directo a Troncal Cloud Backup
          if (
            !portCfg.isCloudBackup &&
            rawErr.toLowerCase().includes('failed-to-connect') &&
            pIdx < failoverPorts.length - 1
          ) {
            const cloudIdx = failoverPorts.findIndex((p) => p.isCloudBackup);
            if (cloudIdx > pIdx) {
              pIdx = cloudIdx - 1; // El for incrementará a cloudIdx en la siguiente iteración
            }
          }
        }

        if (callRes && winningPortLabel) {
          callRes = { ...callRes, winningPortLabel };
        }

        const applied = applyRealCallOutcomeToSchedule(
          scheduleDataRef.current,
          item.id,
          callRes,
          config,
          new Date()
        );
        if (applied?.schedule) {
          scheduleDataRef.current = applied.schedule;
          setScheduleData(applied.schedule);
        }

        completed += 1;
        if (applied.outcomeType === 'confirmed') {
          confirmed += 1;
        } else {
          lastFailureReason = formatFailureReasonEs(callRes?.endedReason || callRes?.reason || callRes?.message);
          if (applied.outcomeType === 'reassigned') {
            retried += 1;
            const movedItem = applied.schedule?.items?.find((it) => it.id === item.id);
            if (movedItem?.slotId) {
              lastRetrySlotId = movedItem.slotId;
              lastRetrySlotHora = movedItem.slotHora || applied.nextRetrySlotHora || null;
              if (applied.schedule?.fecha) {
                const clearedCfg = ivrScheduleService.clearSlotDispatched(applied.schedule.fecha, movedItem.slotId);
                setConfig(clearedCfg);
              }
            }
          } else if (applied.outcomeType === 'human') {
            humanEscalated += 1;
          }
        }

        setResolutionDispatchState((prev) => ({
          ...prev,
          completed,
          confirmed,
          retried,
          humanEscalated,
        }));
      }

      const todayIso = scheduleDataRef.current?.fecha;
      if (todayIso && batch.slotId && !stopRequestedRef.current) {
        const updatedCfg = ivrScheduleService.markSlotDispatched(todayIso, batch.slotId);
        setConfig(updatedCfg);
      }
      if (lastRetrySlotId && confirmed === 0) {
        setSelectedSlotId(lastRetrySlotId);
      }
      // Refrescar puestos futuros Res. 3280 asignados durante la llamada
      loadUpcomingFollowups();

      const finishedTime = new Date().toLocaleTimeString('es-CO', {
        hour: '2-digit',
        minute: '2-digit',
      });
      const retryNote = lastRetrySlotHora ? ` (reprogramado a ${lastRetrySlotHora})` : '';
      const failureNote = confirmed === 0 && lastFailureReason ? ` · Motivo: ${lastFailureReason}` : '';
      const summaryText = stopRequestedRef.current
        ? `Detenido a las ${finishedTime}: ${completed}/${total} procesados · ${confirmed} exitosas · ${retried} a reintento${retryNote}`
        : `Tanda ${batch.slotHora || ''} (${finishedTime}): ${completed}/${total} procesados · ${confirmed} exitosas · ${retried} reintento${retryNote} · ${humanEscalated} gestión humana${failureNote}`;

      setResolutionDispatchState((prev) => ({
        ...prev,
        running: false,
        currentPhase: '',
        lastRunSummary: summaryText,
      }));

      toast({
        title: stopRequestedRef.current
          ? '⏹️ Lanzamiento Resolución 3280 detenido'
          : confirmed > 0
          ? `✅ Resolución 3280 ejecutada (${confirmed}/${completed} exitosas)`
          : `⚠️ Sin contacto en tanda ${batch.slotHora || ''} (${completed}/${total})`,
        description: summaryText,
        variant: !stopRequestedRef.current && confirmed === 0 && completed > 0 ? 'destructive' : 'default',
      });

      return { started: true, completed, confirmed, retried, humanEscalated };
    } catch (err) {
      console.error('Error ejecutando lanzamiento real de Resolución 3280:', err);
      setResolutionDispatchState((prev) => ({
        ...prev,
        running: false,
        currentPhase: '',
        lastRunSummary: `Error en lanzamiento: ${err?.message || 'Error inesperado'}`,
      }));
      toast({
        title: 'Error en lanzamiento de Resolución 3280',
        description: err?.message || 'No se pudo completar el despacho saliente.',
        variant: 'destructive',
      });
      return { started: false, error: err?.message };
    } finally {
      dispatchRunningRef.current = false;
      stopRequestedRef.current = false;
    }
  };

  // Mantener la cola siempre al día (ningún paciente sin contacto queda atrapado en tandas pasadas)
  // y ejecutar tandas REALES automáticamente cuando la Resolución 3280 esté ACTIVA.
  useEffect(() => {
    if (!scheduleData?.items?.length) return;
    if (dispatchRunningRef.current) return;

    // Si cambió el día operativo (monitor abierto de un día para otro), recargar cola automáticamente
    const currentOpDate = resolveOperationalDateISO(nowTick);
    if (scheduleData.fecha && scheduleData.fecha !== currentOpDate) {
      loadDailySchedule(true);
      loadUpcomingFollowups();
      return;
    }

    const todayIso = scheduleData.fecha;
    const nowMin = nowTick.getHours() * 60 + nowTick.getMinutes();

    if (!canLaunchResolution || !config.resolutionActive) {
      const rolled = rolloverPastPendingSlots(scheduleData, nowTick);
      if (rolled.movedCount > 0 && rolled.schedule) {
        scheduleDataRef.current = rolled.schedule;
        setScheduleData(rolled.schedule);
        if (todayIso && rolled.targetSlotId) {
          const cleanedCfg = ivrScheduleService.clearSlotDispatched(todayIso, rolled.targetSlotId);
          setConfig(cleanedCfg);
        }
      }
      return;
    }

    const dispatchedToday = Array.isArray(config.resolutionDispatchedByDate?.[todayIso])
      ? config.resolutionDispatchedByDate[todayIso]
      : [];

    // Revisar CUALQUIER tanda vencida o en curso (sin excluir tandas anteriores con pacientes pendientes)
    const dueSlot = IVR_TIME_SLOTS.find((slot) => {
      if (nowMin < slot.minutesFromMidnight) return false;
      if (dispatchedToday.includes(slot.id)) return false;
      return scheduleData.items.some(
        (it) => it.slotId === slot.id && (it.estado === 'programada' || it.estado === 'en_reintento')
      );
    });

    if (!dueSlot) {
      // Si había algún paciente pendiente en una tanda ya marcada como enviada del pasado, reubicarlo a la próxima tanda futura
      const rolled = rolloverPastPendingSlots(scheduleData, nowTick);
      if (rolled.movedCount > 0 && rolled.schedule) {
        scheduleDataRef.current = rolled.schedule;
        setScheduleData(rolled.schedule);
        if (todayIso && rolled.targetSlotId) {
          const cleanedCfg = ivrScheduleService.clearSlotDispatched(todayIso, rolled.targetSlotId);
          setConfig(cleanedCfg);
        }
      }
      return;
    }

    const updatedCfg = ivrScheduleService.markSlotDispatched(todayIso, dueSlot.id);
    setConfig(updatedCfg);
    dispatchResolutionBatch({
      preferredSlotId: dueSlot.id,
      allowRelaunch: false,
      trigger: 'auto_schedule',
    });
  }, [
    canLaunchResolution,
    config.resolutionActive,
    config.resolutionStartSlotId,
    config.resolutionDispatchedByDate,
    nowTick,
    scheduleData,
  ]);

  const handleYearMonthChange = (newYear, newMonth) => {
    setSelectedYear(newYear);
    setSelectedMonth(newMonth);
    loadRoadmapData(newYear, newMonth);
  };

  const handleDownloadExcel = async () => {
    try {
      let fullRes = resolutionRoadmap;
      if (!Array.isArray(fullRes) || fullRes.length === 0) {
        toast({
          title: "Preparando Exportación Completa (100% BD)...",
          description: "Descargando todo el universo de pacientes sin tope de 1.000 filas."
        });
        fullRes = await roadmapService.getResolutionRoadmap(null, selectedYear, selectedMonth);
        setResolutionRoadmap(fullRes);
      }
      const resForExport = doctorAccess.restricted
        ? (doctorAccess.keys.length === 0 ? [] : fullRes.filter(item => isPatientAssignedToDoctor(item, user)))
        : fullRes;
      const fileName = roadmapService.exportRoadmapToExcel(
        resForExport,
        visibleCampaignsRoadmap,
        visibleIndividualRoadmap,
        selectedYear,
        selectedMonth
      );
      toast({
        title: "📥 Descarga Completa",
        description: `Se ha descargado el archivo Excel "${fileName}" con 3 hojas dedicadas.`
      });
    } catch (e) {
      console.error('Error al exportar:', e);
      toast({
        title: "Error al exportar Excel",
        description: e.message,
        variant: "destructive"
      });
    }
  };

  const handleMakeLiveCall = async (item) => {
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
        doctorId: item.doctorId || item.doctor_id || user?.doctor_id || null,
        slotTanda: item.slotId || null,
        nombre: item.nombre,
        cedula: item.documento,
        documento: item.documento,
        programa3280: item.programa3280 || item.programaPrincipal || item.programa,
        hitoClinico: item.accion3280 || item.hitoClinico,
        motivoLlamada: item.programa3280 || item.programaPrincipal || item.programa || 'Demanda Inducida Res. 3280',
        cursoVida: item.cursoVida || item.curso_vida,
        curso_vida: item.curso_vida || item.cursoVida,
        cursoVidaId: item.cursoVidaId || item.curso_vida_key,
        birthdate: item.birthdate || item.fecha_nacimiento || null,
        sex: item.sex || item.sexo || null,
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
          title: "🟢 Llamada Exitosa y Registrada (Puerto 13)",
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
          description: res?.message || `No se logró contactar a ${item.nombre} por Puerto 13.`,
          variant: "destructive",
        });
      },
    });
  };

  const handleStopResolutionDispatch = () => {
    stopRequestedRef.current = true;
    const hospId = user?.hospitalId || user?.hospital_id || null;
    const updated = ivrScheduleService.deactivateResolution(hospId);
    setConfig(updated);
    toast({
      title: '⏹️ Resolución 3280 apagada',
      description: dispatchRunningRef.current
        ? 'Se detendrán las llamadas pendientes en cola en cuanto finalice la llamada actual.'
        : 'Se ha detenido la ejecución automática de tandas de la Resolución 3280.',
    });
  };

  const handleToggleResolution = async () => {
    if (!canLaunchResolution) {
      toast({
        title: '🔒 Permiso Restringido por el Hospital',
        description: 'Tu perfil no tiene autorización para activar el lanzamiento de la Resolución 3280.',
        variant: 'destructive',
      });
      return;
    }

    if (config.resolutionActive || resolutionDispatchState.running) {
      handleStopResolutionDispatch();
      return;
    }

    const hospId = user?.hospitalId || user?.hospital_id || null;
    const startObj = getNextTandaSlotForTime(new Date()).slot;
    const updated = ivrScheduleService.activateResolution(startObj.id, hospId);
    setConfig(updated);
    setSelectedSlotId(startObj.id);
    toast({
      title: '🚀 Resolución 3280 ACTIVADA · Lanzando ahora',
      description: localSandboxActive
        ? 'Iniciando llamada real de verificación Res. 3280 (IVR 1/2/3 + Memoria VPS + Agendamiento).'
        : `Motor continuo activo desde ${startObj.hora} (P1 → P5). Despachando la primera tanda real de inmediato.`,
    });

    await dispatchResolutionBatch({
      preferredSlotId: null,
      allowRelaunch: localSandboxActive,
      trigger: 'manual_activate',
    });
  };

  const handleLaunchResolutionNow = async (forceRelaunch = false) => {
    if (!canLaunchResolution) {
      toast({
        title: '🔒 Permiso Restringido por el Hospital',
        description: 'Tu perfil no tiene autorización para emitir llamadas de la Resolución 3280.',
        variant: 'destructive',
      });
      return;
    }
    const hospId = user?.hospitalId || user?.hospital_id || null;
    if (!config.resolutionActive) {
      const startObj = getNextTandaSlotForTime(new Date()).slot;
      const updated = ivrScheduleService.activateResolution(startObj.id, hospId);
      setConfig(updated);
    }
    await dispatchResolutionBatch({
      preferredSlotId: activeTab === 'tandas' ? selectedSlotId : null,
      allowRelaunch: forceRelaunch || localSandboxActive,
      trigger: 'manual_now',
    });
  };

  const handlePreviewNextResolutionPlan = async () => {
    setPlanPreviewModalOpen(true);
    setPlanPreviewLoading(true);
    setPlanPreviewError(null);
    setPlanPreviewData(null);

    try {
      const hospId = user?.hospitalId || user?.hospital_id || null;
      let activeSchedule = scheduleDataRef.current;
      if (!activeSchedule || !Array.isArray(activeSchedule.items) || activeSchedule.items.length === 0) {
        activeSchedule = await ivrScheduleService.getDailySchedule(hospId, true);
        setScheduleData(activeSchedule);
        scheduleDataRef.current = activeSchedule;
      }

      const rawList = Array.isArray(activeSchedule?.items) ? activeSchedule.items : [];
      const scopedList = doctorAccess.restricted
        ? doctorAccess.keys.length === 0
          ? []
          : rawList.filter((it) => isPatientAssignedToDoctor(it, user))
        : rawList;

      const nextBatch = selectResolutionBatchToDispatch(scopedList, {
        preferredSlotId: activeTab === 'tandas' ? selectedSlotId : null,
        maxBatchSize: 1,
        remainingQuota: DAILY_CALL_CAPACITY,
        allowAlreadyContactedFallback: true,
      });

      const targetPatient = nextBatch.items[0];
      if (!targetPatient) {
        throw new Error('No hay pacientes disponibles en el cronograma de hoy para previsualizar el plan clínico.');
      }

      const preview = await vapiIntegrationService.previewResolution3280Plan({
        phoneNumber: targetPatient.telefono,
        patientId: targetPatient.patientId || targetPatient.pacienteId || null,
        hospitalId: targetPatient.hospitalId || hospId || null,
        patientData: {
          nombre: targetPatient.nombre,
          documento: targetPatient.documento,
          curso_vida: targetPatient.curso_vida || targetPatient.cursoVida,
          birthdate: targetPatient.birthdate || targetPatient.fecha_nacimiento || null,
          sex: targetPatient.sex || targetPatient.sexo || null,
        },
      });
      setPlanPreviewData({ ...preview, schedulePatient: targetPatient });
    } catch (err) {
      setPlanPreviewError(err?.message || 'No se pudo consultar el plan clínico Res. 3280.');
    } finally {
      setPlanPreviewLoading(false);
    }
  };

  const handleSaveHumanIntervention = async (e) => {
    e.preventDefault();
    if (!selectedHumanCase) return;

    try {
      const updated = await ivrScheduleService.recordHumanIntervention(selectedHumanCase.id, {
        responsable: 'Enfermería Hospital SADI',
        notas: humanNotes,
        resultado: humanOutcome
      });
      setScheduleData(updated);
      setSelectedHumanCase(null);
      setHumanNotes('');
      toast({
        title: "✅ Gestión Humana Registrada",
        description: `El caso de ${selectedHumanCase.nombre} ha sido gestionado y archivado.`
      });
    } catch (e) {
      toast({
        title: "Error al registrar",
        description: e.message,
        variant: "destructive"
      });
    }
  };

  const handleReset = async () => {
    if (window.confirm('¿Desea reiniciar el cronograma y devolver todos los pacientes al estado inicial?')) {
      const fresh = await ivrScheduleService.resetSchedule();
      setScheduleData(fresh);
      toast({
        title: "Cronograma reiniciado",
        description: "Se han recalculado las tandas de 32 pacientes para el día de hoy."
      });
    }
  };

  const handleToggleEngine = () => {
    const updated = ivrScheduleService.saveConfig(
      { ...config, isLiveEnabled: !config.isLiveEnabled },
      user?.hospital_id || null
    );
    setConfig(updated);
    toast({
      title: updated.isLiveEnabled ? "🟢 Motor IVR EN VIVO Activado" : "🟡 Motor IVR en Modo Standby Seguro",
      description: updated.isLiveEnabled
        ? "El sistema comenzará a lanzar llamadas por tandas a la hora programada."
        : "El sistema no realizará llamadas reales salientes hasta que se reactive."
    });
  };

  const handleToggleRetryUntilAnswered = () => {
    const updated = ivrScheduleService.saveConfig(
      { ...config, retryUntilAnswered: !config.retryUntilAnswered },
      user?.hospital_id || null
    );
    setConfig(updated);
    toast({
      title: updated.retryUntilAnswered ? "🔄 Reintentar hasta que conteste: ACTIVADO" : "⏸️ Reintento limitado",
      description: updated.retryUntilAnswered
        ? "Las llamadas no contestadas pasarán automáticamente a la tanda siguiente a lo largo de las 24 tandas del día (08:30 AM a 08:00 PM)."
        : "Los reintentos se detendrán según el límite configurado."
    });
  };

  const handleUpdateAntiVoicemail = (patch, titleMsg) => {
    const updated = ivrScheduleService.saveConfig(
      { ...config, ...patch },
      user?.hospital_id || null
    );
    setConfig(updated);
    if (titleMsg) {
      toast({
        title: titleMsg,
        description: 'Configuración anti-buzón y pre-cobro carrier actualizada para las tandas y llamadas en vivo.'
      });
    }
  };

  // Vistas del Roadmap filtradas por Cursos de Vida asignados al doctor
  const visibleResolutionRoadmap = useMemo(() => {
    if (!doctorAccess.restricted) return resolutionRoadmap;
    if (doctorAccess.keys.length === 0) return [];
    return resolutionRoadmap.filter(item => isPatientAssignedToDoctor(item, user));
  }, [resolutionRoadmap, doctorAccess, user]);

  const visibleCampaignsRoadmap = useMemo(() => {
    if (!doctorAccess.restricted) return campaignsRoadmap;
    if (doctorAccess.keys.length === 0) return [];
    return campaignsRoadmap.filter(c => isCampaignAllowedForUser(c, user));
  }, [campaignsRoadmap, doctorAccess, user]);

  const rawItems = scheduleData?.items || [];
  const items = useMemo(() => {
    if (!doctorAccess.restricted) return rawItems;
    if (doctorAccess.keys.length === 0) return [];
    return rawItems.filter(it => isPatientAssignedToDoctor(it, user));
  }, [rawItems, doctorAccess, user]);

  const visibleIndividualRoadmap = useMemo(() => {
    if (!doctorAccess.restricted) return individualRoadmap;
    if (doctorAccess.keys.length === 0) return [];
    const allowedIds = new Set();
    const allowedDocs = new Set();
    visibleResolutionRoadmap.forEach(r => {
      if (r.pacienteId) allowedIds.add(String(r.pacienteId));
      if (r.documento) allowedDocs.add(String(r.documento).trim());
    });
    items.forEach(it => {
      if (it.patientId) allowedIds.add(String(it.patientId));
      if (it.documento) allowedDocs.add(String(it.documento).trim());
    });
    return individualRoadmap.filter(log => {
      const cKey = canonicalizeCursoKey(log.curso_vida);
      if (cKey && doctorAccess.keySet.has(cKey)) return true;
      if (log.patient_id && allowedIds.has(String(log.patient_id))) return true;
      if (log.documento && allowedDocs.has(String(log.documento).trim())) return true;
      return false;
    });
  }, [individualRoadmap, doctorAccess, visibleResolutionRoadmap, items]);

  // Filtrado de pacientes de la sección Resolución del Roadmap
  const filteredResolutionItems = visibleResolutionRoadmap.filter(item => {
    const matchesCourse = filterCursoVida === 'todos' || item.cursoVida === filterCursoVida;
    const matchesSearch = roadmapSearch === '' ||
      item.nombre.toLowerCase().includes(roadmapSearch.toLowerCase()) ||
      item.documento.includes(roadmapSearch) ||
      item.telefono.includes(roadmapSearch) ||
      item.programaPrincipal.toLowerCase().includes(roadmapSearch.toLowerCase());
    return matchesCourse && matchesSearch;
  });

  // Métricas calculadas para Tandas Diarias
  const totalPacientes = items.length;
  const confirmados = items.filter(i => i.estado === 'confirmada').length;
  const reagendados = items.filter(i => i.estado === 'reagendada').length;
  const enReintento = items.filter(i => i.estado === 'en_reintento').length;
  const casosHumanos = items.filter(i => i.estado === 'caso_aislado_humano' || i.gestionHumana?.requerida).length;
  const programados = items.filter(i => i.estado === 'programada').length;

  const currentSlotPatients = items
    .filter((i) => {
      if (activeTab === 'casos_humanos') {
        return i.gestionHumana?.requerida || i.estado === 'caso_aislado_humano';
      }
      const matchSlot = i.slotId === selectedSlotId;
      const matchSearch =
        searchTerm === '' ||
        i.nombre.toLowerCase().includes(searchTerm.toLowerCase()) ||
        i.documento.includes(searchTerm) ||
        i.telefono.includes(searchTerm);
      const matchStatus = filterStatus === 'todos' || i.estado === filterStatus;

      return matchSlot && matchSearch && matchStatus;
    })
    .sort((a, b) => (a.prioridad || 5) - (b.prioridad || 5) || (a.ordenCola || 0) - (b.ordenCola || 0));

  // Datos filtrados para el segmento SMS y E-Mail (R1 / R2)
  const rawAlternateItems = scheduleData?.alternateChannelItems || [];
  const visibleAlternateItems = useMemo(() => {
    if (!doctorAccess.restricted) return rawAlternateItems;
    if (doctorAccess.keys.length === 0) return [];
    return rawAlternateItems.filter((it) => isPatientAssignedToDoctor(it, user));
  }, [rawAlternateItems, doctorAccess, user]);

  const filteredAlternateItems = useMemo(() => {
    const q = altSearch.trim().toLowerCase();
    return visibleAlternateItems.filter((it) => {
      if (altFilterMode === 'desborde' && !it.isOverflow) return false;
      if (altFilterMode === 'p5' && Number(it.prioridad) !== 5) return false;
      if (altFilterMode === 'p4' && Number(it.prioridad) !== 4) return false;
      if (altFilterMode === 'con_email' && !it.hasValidEmail) return false;
      if (q) {
        const hit =
          String(it.nombre || '').toLowerCase().includes(q) ||
          String(it.documento || '').toLowerCase().includes(q) ||
          String(it.telefono || '').toLowerCase().includes(q) ||
          String(it.email || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [visibleAlternateItems, altFilterMode, altSearch]);

  const altStats = useMemo(() => {
    const desborde = visibleAlternateItems.filter((i) => i.isOverflow).length;
    const p5 = visibleAlternateItems.filter((i) => Number(i.prioridad) === 5).length;
    const p4 = visibleAlternateItems.filter((i) => Number(i.prioridad) === 4).length;
    const conEmail = visibleAlternateItems.filter((i) => i.hasValidEmail).length;
    return { desborde, p5, p4, conEmail, total: visibleAlternateItems.length };
  }, [visibleAlternateItems]);

  const ALT_PAGE_SIZE = 25;
  const altTotalPages = Math.max(1, Math.ceil(filteredAlternateItems.length / ALT_PAGE_SIZE));
  const paginatedAlternateItems = useMemo(() => {
    const safeP = Math.min(altPage, altTotalPages);
    const start = (safeP - 1) * ALT_PAGE_SIZE;
    return filteredAlternateItems.slice(start, start + ALT_PAGE_SIZE);
  }, [filteredAlternateItems, altPage, altTotalPages]);

  const dailyPriorityCounts = useMemo(() => {
    const c = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    items.forEach((it) => {
      const p = Number(it.prioridad || 5);
      c[p] = (c[p] || 0) + 1;
    });
    return c;
  }, [items]);

  const selectedSlot = IVR_TIME_SLOTS.find(s => s.id === selectedSlotId) || IVR_TIME_SLOTS[0];
  const nombreMesSeleccionado = MESES_DEL_ANIO.find(m => m.id === Number(selectedMonth))?.nombre || `Mes ${selectedMonth}`;

  return (
    <Layout>
      <Helmet>
        <title>Cronograma y Roadmap 3280 • SADI</title>
      </Helmet>

      <div className="w-full min-w-0 space-y-6">

        {/* ========================================================================= */}
        {/* ENCABEZADO PRINCIPAL */}
        {/* ========================================================================= */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-blue-900 via-indigo-900 to-cyan-900 text-white p-6 rounded-3xl shadow-xl">
          <div>
            <div className="flex items-center gap-3">
              <span className="p-2.5 bg-blue-500/20 rounded-2xl backdrop-blur-md border border-blue-400/30">
                <Calendar className="w-7 h-7 text-cyan-300" />
              </span>
              <div>
                <h1 className="text-2xl font-black tracking-tight">Cronograma & Roadmap Mensual SADI</h1>
                <p className="text-xs text-cyan-200 mt-0.5">
                  Planificación inamovible de llamadas Res. 3280, Campañas y Trazabilidad de Atenciones Particulares
                </p>
                {doctorAccess.restricted && (
                  <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/15 border border-white/25 text-[11px] font-bold text-white">
                    <ShieldCheck className="w-3.5 h-3.5 text-cyan-300" />
                    <span>Cursos de Vida autorizados: {formatCursosVidaLabel(user?.cursos_vida_asignados)}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={handleDownloadExcel}
              className="bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs rounded-2xl shadow-lg gap-2 py-2.5"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Descargar Excel (3 Hojas)
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <DailyQuotaBadge
                quota={dailyQuota}
                testId="ivr-daily-quota-badge"
                variant="hero"
                className="py-1.5 px-3"
              />
              <span className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ${
                config.resolutionActive || config.isLiveEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' 
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
              }`}>
                <span className={`w-2 h-2 rounded-full ${config.resolutionActive || config.isLiveEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                {config.resolutionActive ? `RESOLUCIÓN ACTIVA (DESDE ${selectedStartSlot.hora})` : config.isLiveEnabled ? 'EN VIVO AUTOMÁTICO' : 'MODO STANDBY SEGURO'}
              </span>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* CONTROL MAESTRO UNIFICADO: LANZAMIENTO DE LA RESOLUCIÓN 3280 (PRODUCCIÓN) */}
        {/* Visible directamente en el Cronograma (sin duplicar en pestañas)          */}
        {/* ========================================================================= */}
        <div
          data-testid="resolution-activation-bar"
          className={`p-5 rounded-3xl border shadow-sm transition-colors flex flex-col gap-3.5 ${
            resolutionDispatchState.running
              ? 'bg-emerald-50/90 dark:bg-emerald-950/45 border-emerald-400 dark:border-emerald-600'
              : config.resolutionActive
              ? 'bg-emerald-50/75 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-700/70'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div
                className={`p-3 rounded-2xl shrink-0 ${
                  resolutionDispatchState.running || config.resolutionActive
                    ? 'bg-emerald-600 text-white shadow-md'
                    : 'bg-blue-600/10 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                }`}
              >
                {resolutionDispatchState.running ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Power className="w-5 h-5" />
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                    Lanzamiento de la Resolución 3280 (Producción · IVR 1/2/3 + Memoria VPS)
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                      resolutionDispatchState.running
                        ? 'bg-emerald-600 text-white animate-pulse'
                        : config.resolutionActive
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {resolutionDispatchState.running
                      ? 'Lanzando en Vivo'
                      : config.resolutionActive
                      ? 'Activa en Producción'
                      : 'Apagada'}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                    {loadingDaily
                      ? 'Cargando cola...'
                      : `${programados + enReintento} pendientes · ${totalPacientes} en cola hoy`}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {resolutionDispatchState.running ? (
                    <>
                      Ejecutando llamada real por Puerto 13 ({resolutionDispatchState.completed + 1}/{resolutionDispatchState.total}):{' '}
                      <strong>{resolutionDispatchState.currentPatientName}</strong>{' '}
                      {resolutionDispatchState.currentPatientDoc ? `(CC ${resolutionDispatchState.currentPatientDoc})` : ''} ·{' '}
                      <span className="font-bold text-emerald-700 dark:text-emerald-300">
                        {resolutionDispatchState.currentPhase}
                      </span>
                    </>
                  ) : config.resolutionActive ? (
                    <>
                      Motor continuo <strong>ACTIVO</strong> en orden <strong>P1 → P5</strong> (filtro edad/sexo, memoria persistente del Núcleo SADI y agendamiento automático). Próxima tanda automática:{' '}
                      <strong>{nextSlotInfo.slot.hora}</strong>
                      {nextSlotInfo.isNextWorkday ? ' (siguiente día hábil)' : ` (en ${nextSlotInfo.minutesUntil} min)`}.
                    </>
                  ) : (
                    <>
                      Activa el lanzamiento real de la <strong>Resolución 3280</strong> para salir a producción: marca inmediatamente la cola activa por Puerto 13 con verificación por curso de vida, sexo, memoria en VPS, opciones <strong>IVR 1/2/3</strong> y agendamiento real de citas, y continúa automáticamente tanda por tanda (desde{' '}
                      <strong>{selectedStartSlot.hora}</strong>) hasta apagarlo.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <div
                data-testid="resolution-fixed-start-indicator"
                className="hidden 2xl:flex items-center gap-2 bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 rounded-2xl px-3 py-2 select-none"
                title="Próxima tanda programada automáticamente"
              >
                <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  Próxima tanda:
                </span>
                <span className="text-xs font-black text-slate-900 dark:text-white whitespace-nowrap">
                  {selectedStartSlot.hora}
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                data-testid="btn-preview-res3280-plan"
                disabled={loadingDaily || totalPacientes === 0}
                onClick={handlePreviewNextResolutionPlan}
                className="rounded-2xl font-bold text-xs px-3.5 py-2.5 gap-1.5 border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50"
                title="Consulta en vivo el plan clínico personalizado Res. 3280 (pendientes, omitidos por sexo/edad y memoria VPS) sin realizar la llamada"
              >
                <ClipboardList className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Ver Plan Clínico 3280
              </Button>

              {!canLaunchResolution ? (
                <Button
                  type="button"
                  disabled
                  data-testid="btn-launch-resolution-3280"
                  className="rounded-2xl font-bold text-xs px-5 py-2.5 gap-2 bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  title="Tu perfil es de Solo Lectura y no tiene permisos para lanzar llamadas de la Resolución 3280."
                >
                  <Ban className="w-4 h-4" />
                  Lanzamiento Restringido
                </Button>
              ) : resolutionDispatchState.running ? (
                <Button
                  type="button"
                  data-testid="btn-toggle-resolution"
                  onClick={handleStopResolutionDispatch}
                  className="rounded-2xl font-black text-xs px-5 py-2.5 shadow-md gap-2 bg-rose-600 hover:bg-rose-700 text-white"
                >
                  <Square className="w-4 h-4" />
                  Detener Lanzamiento
                </Button>
              ) : config.resolutionActive ? (
                <>
                  <Button
                    type="button"
                    data-testid="btn-launch-resolution-3280"
                    disabled={loadingDaily || totalPacientes === 0}
                    onClick={() => handleLaunchResolutionNow(programados + enReintento === 0)}
                    className="rounded-2xl font-black text-xs px-4 py-2.5 shadow-md gap-2 bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                  >
                    <Play className="w-4 h-4" />
                    {programados + enReintento > 0
                      ? 'Lanzar Tanda Ahora'
                      : 'Relanzar Verificación 3280'}
                  </Button>
                  <Button
                    type="button"
                    data-testid="btn-toggle-resolution"
                    onClick={handleStopResolutionDispatch}
                    className="rounded-2xl font-black text-xs px-4 py-2.5 shadow-md gap-2 bg-rose-600 hover:bg-rose-700 text-white"
                  >
                    <Power className="w-4 h-4" />
                    Apagar Resolución 3280
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  data-testid="btn-launch-resolution-3280"
                  disabled={loadingDaily || totalPacientes === 0}
                  onClick={handleToggleResolution}
                  className="rounded-2xl font-black text-xs px-5 py-2.5 shadow-lg gap-2 bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  Activar y Lanzar Resolución 3280
                </Button>
              )}
            </div>
          </div>

          {upcomingFollowups.length > 0 && (
            <div
              data-testid="res3280-upcoming-followups-strip"
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-violet-200/80 dark:border-violet-800/60 text-[11px]"
            >
              <div className="flex items-start sm:items-center gap-2 text-violet-900 dark:text-violet-200 min-w-0">
                <Calendar className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0 mt-0.5 sm:mt-0" />
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-black">
                    Próximo puesto futuro Res. 3280 ({upcomingFollowups.length}):
                  </span>
                  {upcomingFollowups.slice(0, 3).map((fup, idx) => (
                    <span
                      key={fup.id || idx}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-800 dark:text-violet-200 border border-violet-200 dark:border-violet-800/60 font-semibold"
                    >
                      <span>{String(fup.scheduled_date).slice(0, 10)} ({fup.slot_hora || '10:00 AM'})</span>
                      <span>·</span>
                      <span className="truncate max-w-[220px]" title={fup.procedure_name}>{fup.procedure_name}</span>
                      {fup.doctor_name ? <span className="opacity-75">· {fup.doctor_name}</span> : null}
                    </span>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={handlePreviewNextResolutionPlan}
                className="text-[10px] font-bold text-violet-700 dark:text-violet-300 hover:underline shrink-0 self-start sm:self-center"
              >
                Ver detalle →
              </button>
            </div>
          )}

          {(resolutionDispatchState.running || resolutionDispatchState.lastRunSummary) && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-200/80 dark:border-slate-700/70 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-200">
                {resolutionDispatchState.running ? (
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                    <PhoneCall className="w-3.5 h-3.5 animate-pulse" />
                    Progreso: {resolutionDispatchState.completed}/{resolutionDispatchState.total} completadas ·{' '}
                    {resolutionDispatchState.confirmed} exitosas · {resolutionDispatchState.retried} a reintento
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Última ejecución: {resolutionDispatchState.lastRunSummary}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!resolutionDispatchState.running && resolutionDispatchState.lastRunSummary && (
                  <button
                    type="button"
                    data-testid="btn-copy-resolution-log"
                    onClick={async () => {
                      const clip = await callTraceLoggerService.copyTraceToClipboard();
                      toast({
                        title: clip?.ok ? '📋 Log copiado al portapapeles' : 'No se pudo copiar el log',
                        description: clip?.ok
                          ? 'El reporte técnico completo del último lanzamiento Res. 3280 ya está en tu portapapeles.'
                          : clip?.error || 'Intenta nuevamente.',
                        variant: clip?.ok ? 'default' : 'destructive',
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[10px] font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors"
                    title="Copia al portapapeles el último reporte de trazabilidad sin abrir pestañas"
                  >
                    <Copy className="w-3 h-3" />
                    Copiar último log
                  </button>
                )}
                {localSandboxActive && (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                    Modo Pruebas Local (1 paciente único · Puerto 13 real)
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ========================================================================= */}
        {/* NAVEGACIÓN PRINCIPAL: ROADMAP VS TANDAS DIARIAS VS CASOS AISLADOS */}
        {/* ========================================================================= */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 dark:border-slate-800 pb-3">
          <button
            onClick={() => setActiveTab('roadmap')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'roadmap'
                ? 'bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <Layers className="w-4 h-4" />
            Cronograma Anual Res. 3280
          </button>

          <button
            data-testid="tab-tandas"
            onClick={() => setActiveTab('tandas')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'tandas'
                ? 'bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <Clock className="w-4 h-4" />
            Monitor de Tandas Diarias (30 min)
          </button>

          <button
            data-testid="tab-sms-email-r1-r2"
            onClick={() => {
              setAltPage(1);
              setActiveTab('sms_email_r1_r2');
            }}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'sms_email_r1_r2'
                ? 'bg-teal-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <Mail className="w-4 h-4" />
            SMS y E-Mail (R1 / R2)
            {altStats.total > 0 && (
              <span className={`px-2 py-0.5 text-[10px] rounded-full font-black ${
                activeTab === 'sms_email_r1_r2'
                  ? 'bg-white/20 text-white'
                  : 'bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300'
              }`}>
                {altStats.total.toLocaleString('es-CO')}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('casos_humanos')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'casos_humanos'
                ? 'bg-red-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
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

          <button
            onClick={() => setActiveTab('inasistentes')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'inasistentes'
                ? 'bg-amber-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <UserX className="w-4 h-4" />
            Inasistentes
          </button>

          <button
            onClick={() => setActiveTab('config')}
            className={`px-5 py-2.5 text-xs font-bold rounded-2xl transition-all flex items-center gap-2 ${
              activeTab === 'config'
                ? 'bg-gray-900 dark:bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <Settings className="w-4 h-4" />
            Parámetros de Automatización
          </button>
        </div>

        {/* ========================================================================= */}
        {/* PESTAÑA 1: CRONOGRAMA ANUAL RESOLUCIÓN 3280 (MATRIZ COMPLETA)            */}
        {/* ========================================================================= */}
        {activeTab === 'roadmap' && (
          <div className="w-full">
            <ResolutionAnnualMatrix
              selectedYear={selectedYear}
              upcomingFollowups={upcomingFollowups}
              onYearChange={(y) => {
                setSelectedYear(y);
                loadRoadmapData(y, selectedMonth);
              }}
              onDownloadExcel={handleDownloadExcel}
            />
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 2: MONITOR DE TANDAS DIARIAS (08:00 AM - 06:00 PM · P1 -> P5)     */}
        {/* ========================================================================= */}
        {activeTab === 'tandas' && (
          <div className="space-y-6">
            {/* CARDS DE MÉTRICAS */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm">
                <div className="flex items-center justify-between text-gray-500 dark:text-slate-400 text-xs font-medium">
                  <span>Programados Hoy</span>
                  <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                </div>
                <p className="text-2xl font-black text-gray-900 dark:text-white mt-2">{totalPacientes.toLocaleString('es-CO')}</p>
                <span className="text-[11px] text-gray-500 dark:text-slate-400">
                  {programados} en cola ({scheduleData?.fecha || 'Hoy'}) • Censo {Number(scheduleData?.totalUniversoBD || 0).toLocaleString('es-CO')} BD
                </span>
              </div>

              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-100 dark:border-emerald-800/50 shadow-sm bg-emerald-50/20 dark:bg-emerald-950/20">
                <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400 text-xs font-medium">
                  <span>Confirmados (Tecla 1)</span>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <p className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-2">{confirmados}</p>
                <span className="text-[11px] text-emerald-600 dark:text-emerald-300">Asistencia garantizada</span>
              </div>

              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-blue-100 dark:border-blue-800/50 shadow-sm bg-blue-50/20 dark:bg-blue-950/20">
                <div className="flex items-center justify-between text-blue-700 dark:text-blue-400 text-xs font-medium">
                  <span>Reagendados (Tecla 2)</span>
                  <PhoneCall className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                </div>
                <p className="text-2xl font-black text-blue-700 dark:text-blue-400 mt-2">{reagendados}</p>
                <span className="text-[11px] text-blue-600 dark:text-blue-300">Piden nueva fecha</span>
              </div>

              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-amber-100 dark:border-amber-800/50 shadow-sm bg-amber-50/20 dark:bg-amber-950/20">
                <div className="flex items-center justify-between text-amber-700 dark:text-amber-400 text-xs font-medium">
                  <span>En Reintento (Tanda Sig.)</span>
                  <RotateCw className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                </div>
                <p className="text-2xl font-black text-amber-700 dark:text-amber-400 mt-2">{enReintento}</p>
                <span className="text-[11px] text-amber-600 dark:text-amber-300">Pasan a próx. intervalo</span>
              </div>

              <div
                onClick={() => setActiveTab('casos_humanos')}
                className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-red-200 dark:border-red-800/60 shadow-sm bg-red-50/30 dark:bg-red-950/20 cursor-pointer hover:border-red-300 dark:hover:border-red-700 transition-colors"
              >
                <div className="flex items-center justify-between text-red-700 dark:text-red-400 text-xs font-medium">
                  <span>Casos Aislados (Humano)</span>
                  <UserX className="w-4 h-4 text-red-600 dark:text-red-400" />
                </div>
                <p className="text-2xl font-black text-red-700 dark:text-red-400 mt-2">{casosHumanos}</p>
                <span className="text-[11px] text-red-600 dark:text-red-300 font-bold flex items-center gap-1">
                  Requieren llamada manual <ChevronRight className="w-3 h-3" />
                </span>
              </div>
            </div>

            {/* CARRUSEL DE HORARIOS DE TANDAS (20 INTERVALOS DE 30 MIN · ORDEN P1 -> P5) */}
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-gray-800 dark:text-slate-100">
                    Tandas Operativas por Prioridad ({IVR_TIME_SLOTS.length} Intervalos de 30 min • 08:00 AM a 06:00 PM • Tope {DAILY_CALL_CAPACITY}/día):
                  </span>
                  <span className="text-[11px] text-blue-600 dark:text-blue-300 font-semibold bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 rounded-md border border-blue-200 dark:border-blue-800/60">
                    Tanda seleccionada: {selectedSlot.hora}
                  </span>
                  <DailyQuotaBadge
                    quota={dailyQuota}
                    testId="tandas-daily-quota-pill"
                    variant="soft"
                    className="text-[11px] py-0.5 rounded-md"
                  />
                </div>

                {/* BOTÓN / SWITCH DE REINTENTAR HASTA QUE CONTESTE */}
                <button
                  type="button"
                  onClick={handleToggleRetryUntilAnswered}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs ${
                    config.retryUntilAnswered
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-300 dark:border-slate-700'
                  }`}
                  title="Si está activo, las llamadas no contestadas o con buzón se reasignan a la tanda siguiente hasta que el paciente conteste."
                >
                  <RotateCw className={`w-3.5 h-3.5 ${config.retryUntilAnswered ? 'animate-spin' : ''}`} style={{ animationDuration: '6s' }} />
                  <span>{config.retryUntilAnswered ? '✓ Reintentar hasta que conteste (Por tandas)' : 'Reintento limitado'}</span>
                </button>
              </div>

              {/* Resumen de orden estricto P1 -> P5 de la cola de hoy */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 rounded-xl px-3 py-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-slate-600 dark:text-slate-300 mr-1">Orden estricto del día:</span>
                  {[1, 2, 3, 4, 5].map((pNum) => {
                    const pm = getPriorityMeta(pNum);
                    return (
                      <span key={pNum} className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${pm.badgeClass}`}>
                        {pm.shortLabel}: {dailyPriorityCounts[pNum] || 0}
                      </span>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('sms_email_r1_r2')}
                  className="text-[11px] font-bold text-teal-700 dark:text-teal-300 hover:underline flex items-center gap-1"
                >
                  Ver respaldo SMS y E-Mail (R1/R2) <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin">
                {IVR_TIME_SLOTS.map((slot) => {
                  const slotItems = items.filter((i) => i.slotId === slot.id);
                  const isSelected = selectedSlotId === slot.id;
                  const prios = slotItems.map((i) => Number(i.prioridad || 5));
                  const minP = prios.length > 0 ? Math.min(...prios) : null;
                  const maxP = prios.length > 0 ? Math.max(...prios) : null;
                  const prioRange =
                    minP === null ? 'Libre' : minP === maxP ? `P${minP}` : `P${minP}–P${maxP}`;
                  const isStartMarker = config.resolutionActive && config.resolutionStartSlotId === slot.id;
                  const isDispatched = Boolean(
                    scheduleData?.fecha &&
                      Array.isArray(config.resolutionDispatchedByDate?.[scheduleData.fecha]) &&
                      config.resolutionDispatchedByDate[scheduleData.fecha].includes(slot.id)
                  );

                  return (
                    <button
                      key={slot.id}
                      onClick={() => setSelectedSlotId(slot.id)}
                      className={`flex-shrink-0 px-3.5 py-2.5 rounded-xl text-left border transition-all ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-600 ring-2 ring-blue-500/20'
                          : isStartMarker
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-400 dark:border-emerald-700'
                          : 'bg-gray-50 dark:bg-slate-800/80 border-gray-200 dark:border-slate-700 hover:bg-gray-100 dark:hover:bg-slate-800 text-gray-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className={`text-xs font-bold ${isSelected ? 'text-blue-900 dark:text-blue-200' : 'text-gray-900 dark:text-white'}`}>
                          {slot.hora}
                        </span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${
                          slotItems.length >= MAX_PATIENTS_PER_BATCH
                            ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300'
                            : slotItems.length > 0
                            ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300'
                            : 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300'
                        }`}>
                          {slotItems.length}/{MAX_PATIENTS_PER_BATCH}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1">
                        <span className={`text-[10px] font-black ${
                          minP === 1 ? 'text-rose-600 dark:text-rose-400'
                          : minP === 2 ? 'text-purple-600 dark:text-purple-400'
                          : minP === 3 ? 'text-orange-600 dark:text-orange-400'
                          : minP === 4 ? 'text-blue-600 dark:text-blue-400'
                          : minP === 5 ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-gray-400 dark:text-slate-500'
                        }`}>
                          {prioRange}
                        </span>
                        {isDispatched ? (
                          <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400">✓ Enviada</span>
                        ) : isStartMarker ? (
                          <span className="text-[9px] font-bold text-emerald-700 dark:text-emerald-300">Inicio</span>
                        ) : (
                          <span className="text-[9px] text-gray-400 dark:text-slate-500">Tanda {slot.id.replace('t', '')}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* TABLA DE PACIENTES DE LA TANDA (ORDENADA ESTRICTAMENTE P1 -> P5, SIN BOTÓN LANZAR TANDA) */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gray-50/50 dark:bg-slate-900">
                <div>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white">
                    Pacientes Asignados a la Tanda de las {selectedSlot.hora}
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-slate-400">
                    {currentSlotPatients.length} paciente(s) en esta franja · Ordenados por prioridad clínica (P1 → P5)
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Buscar paciente o cédula..."
                    className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <span className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                    {config.resolutionActive ? 'Ejecución automática activa' : 'En espera de activación'}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-semibold border-b border-gray-100 dark:border-slate-800">
                    <tr>
                      <th className="p-3">Prioridad</th>
                      <th className="p-3">Paciente / Cédula</th>
                      <th className="p-3">Teléfono</th>
                      <th className="p-3">Curso de Vida &amp; Grupos de Riesgo</th>
                      <th className="p-3">Ruta 3280</th>
                      <th className="p-3">Estado</th>
                      <th className="p-3">Intentos</th>
                      <th className="p-3 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                    {loadingDaily ? (
                      <tr>
                        <td colSpan={8} className="text-center p-8 text-gray-500 dark:text-slate-400">
                          Cargando cola priorizada (P1 → P5) desde BD SADI...
                        </td>
                      </tr>
                    ) : currentSlotPatients.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="text-center p-8 text-gray-400 dark:text-slate-500">
                          No hay pacientes programados en la tanda de las {selectedSlot.hora}.
                        </td>
                      </tr>
                    ) : (
                      currentSlotPatients.map((patient) => {
                        const prio = getPriorityMeta(patient.prioridad || 5);
                        return (
                          <tr key={patient.id} className="hover:bg-gray-50/60 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="p-3 whitespace-nowrap">
                              <span
                                data-testid="tanda-row-priority"
                                data-priority={patient.prioridad || 5}
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black border ${prio.badgeClass}`}
                              >
                                {prio.shortLabel}
                              </span>
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-gray-900 dark:text-white">{patient.nombre}</div>
                              <div className="text-[11px] text-gray-500 dark:text-slate-400">{patient.documento}</div>
                            </td>
                            <td className="p-3 font-mono text-gray-700 dark:text-slate-300">{patient.telefono}</td>
                            <td className="p-3 max-w-[230px]">
                              <div className="flex flex-col items-start gap-1">
                                <CursoVidaBadge patient={{ curso_vida: patient.cursoVida || patient.curso_vida }} />
                                <GruposRiesgoBadges patient={{ grupo_riesgo: patient.grupoRiesgo || patient.grupo_riesgo, grupos_riesgo: patient.gruposRiesgo || patient.grupos_riesgo }} maxVisible={2} />
                              </div>
                            </td>
                            <td className="p-3">
                              <div className="font-semibold text-gray-900 dark:text-slate-100">{patient.programa3280 || patient.programa}</div>
                              <div className="text-[10px] text-blue-700 dark:text-blue-400 font-bold mt-0.5">
                                {patient.cups ? `CUPS ${patient.cups}` : patient.accion3280}
                              </div>
                              {patient.script && (
                                <div className="text-[10px] text-gray-600 dark:text-slate-300 mt-1 italic bg-blue-50/70 dark:bg-blue-950/40 p-1.5 rounded-lg border border-blue-100 dark:border-blue-800/50 max-w-md">
                                  <span className="font-bold text-blue-900 dark:text-blue-200 block not-italic">Motivo: {patient.script.motivo}</span>
                                  "{patient.script.saludo ? `${patient.script.saludo} ` : ''}{patient.script.mensaje}"
                                </div>
                              )}
                            </td>
                            <td className="p-3">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                patient.resultadoDTMF === 'buzon'
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                  : patient.estado === 'confirmada'
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                                  : 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300'
                              }`}>
                                {patient.resultadoDTMF === 'buzon'
                                  ? `${patient.estado} · Buzón $0 COP`
                                  : patient.estado}
                              </span>
                            </td>
                            <td className="p-3 text-gray-700 dark:text-slate-300 font-semibold">{patient.intentos || 0}</td>
                            <td className="p-3 text-right">
                              <LiveCallButton
                                callKey={patient.id}
                                idleLabel="Llamar"
                                testId="tanda-call-btn"
                                onClick={() => handleMakeLiveCall(patient)}
                                size="sm"
                                variant="outline"
                                className="text-xs font-bold rounded-xl gap-1.5"
                                idleClassName="bg-white dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-slate-700"
                                iconClassName="w-3.5 h-3.5 shrink-0"
                                title={`Llamar a ${patient.nombre} (${patient.telefono}) por Puerto 13`}
                              />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 2B (NUEVA): SMS Y E-MAIL (REGLAS R1 / R2 · RESPALDO NO PRIORITARIOS) */}
        {/* ========================================================================= */}
        {activeTab === 'sms_email_r1_r2' && (
          <div data-testid="panel-sms-email-r1-r2" className="space-y-5">
            {/* Encabezado simple e intuitivo */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-teal-200/80 dark:border-teal-800/60 shadow-sm p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 rounded-2xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60 shrink-0">
                    <Mail className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      Envíos Alternos por SMS y E-Mail (Reglas R1 y R2)
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                      Pacientes de menor prioridad en la cola de llamadas (<strong>P5 sin grupo de riesgo</strong> y <strong>P4 crónicos estables</strong>) que se contactan por <strong>SMS (R1)</strong> y <strong>Correo Electrónico (R2)</strong> en caso de que el cupo diario de {DAILY_CALL_CAPACITY} llamadas se llene con pacientes de mayor riesgo (P1–P3), evitando dejar a nadie por fuera.
                    </p>
                  </div>
                </div>
                <span className="shrink-0 inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60">
                  Fecha operativa: {scheduleData?.fecha || 'Hoy'}
                </span>
              </div>

              {/* 3 Indicadores simples */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div className="p-4 rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/30">
                  <div className="text-[11px] font-bold uppercase text-amber-800 dark:text-amber-300">
                    En Desborde Hoy (&gt;{DAILY_CALL_CAPACITY} llam. · R1-04)
                  </div>
                  <div className="text-2xl font-black text-amber-900 dark:text-amber-200 mt-1">
                    {altStats.desborde.toLocaleString('es-CO')}
                  </div>
                  <div className="text-[11px] text-amber-800/80 dark:text-amber-300/80 mt-0.5">
                    {altStats.desborde > 0
                      ? 'Derivados hoy automáticamente a SMS / E-Mail'
                      : `Hoy la demanda (${totalPacientes}) cabe en el cupo de ${DAILY_CALL_CAPACITY} llamadas`}
                  </div>
                </div>

                <div className="p-4 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/30">
                  <div className="text-[11px] font-bold uppercase text-emerald-800 dark:text-emerald-300">
                    Prioridad P5 (Sin Riesgo · R1 / R2)
                  </div>
                  <div className="text-2xl font-black text-emerald-900 dark:text-emerald-200 mt-1">
                    {altStats.p5.toLocaleString('es-CO')}
                  </div>
                  <div className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
                    Primeros en pasar a SMS/E-Mail si falta cupo de voz
                  </div>
                </div>

                <div className="p-4 rounded-2xl border border-indigo-200/80 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/30">
                  <div className="text-[11px] font-bold uppercase text-indigo-800 dark:text-indigo-300">
                    Prioridad P4 + Cobertura E-Mail (R2)
                  </div>
                  <div className="text-2xl font-black text-indigo-900 dark:text-indigo-200 mt-1">
                    {altStats.p4.toLocaleString('es-CO')}{' '}
                    <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                      ({altStats.conEmail.toLocaleString('es-CO')} con correo)
                    </span>
                  </div>
                  <div className="text-[11px] text-indigo-800/80 dark:text-indigo-300/80 mt-0.5">
                    Respaldo secundario si P1–P3 saturan el canal de voz
                  </div>
                </div>
              </div>
            </div>

            {/* Tabla limpia de candidatos R1 / R2 */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-gray-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'todos', label: `Todos (${altStats.total})` },
                    { id: 'desborde', label: `Desborde >${DAILY_CALL_CAPACITY} (${altStats.desborde})` },
                    { id: 'p5', label: `P5 Sin Riesgo (${altStats.p5})` },
                    { id: 'p4', label: `P4 Crónicos (${altStats.p4})` },
                    { id: 'con_email', label: `Con E-Mail R2 (${altStats.conEmail})` },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setAltFilterMode(f.id);
                        setAltPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                        altFilterMode === f.id
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full md:w-64">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    value={altSearch}
                    onChange={(e) => {
                      setAltSearch(e.target.value);
                      setAltPage(1);
                    }}
                    placeholder="Buscar nombre, CC, tel o correo..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-semibold border-b border-gray-100 dark:border-slate-800">
                    <tr>
                      <th className="p-3">Prioridad</th>
                      <th className="p-3">Paciente / Cédula</th>
                      <th className="p-3">Teléfono (SMS) &amp; Correo (E-Mail)</th>
                      <th className="p-3">Curso de Vida &amp; Grupos de Riesgo</th>
                      <th className="p-3">Canal Alterno (R1 / R2)</th>
                      <th className="p-3">Condición en Cupo de Voz</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                    {paginatedAlternateItems.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center p-8 text-gray-400 dark:text-slate-500">
                          No hay pacientes en este filtro para la fecha operativa actual.
                        </td>
                      </tr>
                    ) : (
                      paginatedAlternateItems.map((pat) => {
                        const prio = getPriorityMeta(pat.prioridad || 5);
                        return (
                          <tr key={`alt-${pat.id}`} className="hover:bg-gray-50/60 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="p-3 whitespace-nowrap">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black border ${prio.badgeClass}`}>
                                {prio.shortLabel}
                              </span>
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-gray-900 dark:text-white">{pat.nombre}</div>
                              <div className="text-[11px] text-gray-500 dark:text-slate-400">
                                {pat.tipo_documento || 'CC'}: {pat.documento} · {pat.edad} años
                              </div>
                            </td>
                            <td className="p-3">
                              <div className="font-mono text-gray-800 dark:text-slate-200 flex items-center gap-1">
                                <Smartphone className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                                <span>{pat.telefono}</span>
                              </div>
                              <div className="text-[11px] text-gray-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                                <Mail className="w-3 h-3 text-indigo-500 shrink-0" />
                                <span>{pat.hasValidEmail ? pat.email : 'Sin correo registrado (solo SMS)'}</span>
                              </div>
                            </td>
                            <td className="p-3 max-w-[230px]">
                              <div className="flex flex-col items-start gap-1">
                                <CursoVidaBadge patient={{ curso_vida: pat.cursoVida || pat.curso_vida }} />
                                <GruposRiesgoBadges patient={{ grupo_riesgo: pat.grupo_riesgo, grupos_riesgo: pat.grupos_riesgo }} maxVisible={2} />
                              </div>
                            </td>
                            <td className="p-3 whitespace-nowrap">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                pat.hasValidEmail
                                  ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                                  : 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                              }`}>
                                {pat.canalAlterno}
                              </span>
                            </td>
                            <td className="p-3">
                              {pat.isOverflow ? (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                                  Desborde &gt;{DAILY_CALL_CAPACITY} → Envío automático R1/R2
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-600 dark:text-slate-300">
                                  Respaldo activo · Tanda {pat.slotHora || 'final'} (pasa a SMS/E-Mail si falta cupo)
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {filteredAlternateItems.length > ALT_PAGE_SIZE && (
                <div className="p-4 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <span>
                    Página <strong>{Math.min(altPage, altTotalPages)}</strong> de <strong>{altTotalPages}</strong> (
                    {filteredAlternateItems.length.toLocaleString('es-CO')} pacientes)
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={altPage <= 1}
                      onClick={() => setAltPage((p) => Math.max(1, p - 1))}
                      className="h-7 text-xs rounded-lg"
                    >
                      Anterior
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={altPage >= altTotalPages}
                      onClick={() => setAltPage((p) => Math.min(altTotalPages, p + 1))}
                      className="h-7 text-xs rounded-lg"
                    >
                      Siguiente
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 3: BANDEJA CASOS AISLADOS (GESTIÓN HUMANA) */}
        {/* ========================================================================= */}
        {activeTab === 'casos_humanos' && (
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-black text-gray-900 dark:text-white">
                  Bandeja de Casos Aislados para Gestión Humana
                </h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">
                  Pacientes que no contestaron en ninguna de las tandas del día. Requieren contacto telefónico o domiciliario directo por el personal de enfermería.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-semibold border-b border-gray-100 dark:border-slate-800">
                  <tr>
                    <th className="p-3">Paciente</th>
                    <th className="p-3">Documento</th>
                    <th className="p-3">Curso de Vida &amp; Grupos de Riesgo</th>
                    <th className="p-3">Teléfono</th>
                    <th className="p-3">Programa Res. 3280</th>
                    <th className="p-3">Intentos del Agente</th>
                    <th className="p-3 text-right">Gestión</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                  {items.filter(i => i.gestionHumana?.requerida || i.estado === 'caso_aislado_humano').length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center p-8 text-gray-400 dark:text-slate-500">
                        No hay casos aislados pendientes. Todos los pacientes del día fueron contactados o están en reintento programado.
                      </td>
                    </tr>
                  ) : (
                    items.filter(i => i.gestionHumana?.requerida || i.estado === 'caso_aislado_humano').map((c) => (
                      <tr key={c.id} className="hover:bg-red-50/20 dark:hover:bg-red-950/20">
                        <td className="p-3 font-bold text-gray-900 dark:text-white">{c.nombre}</td>
                        <td className="p-3 text-gray-600 dark:text-slate-400">{c.documento}</td>
                        <td className="p-3 max-w-[220px]">
                          <div className="flex flex-col items-start gap-1">
                            <CursoVidaBadge patient={{ curso_vida: c.cursoVida || c.curso_vida }} />
                            <GruposRiesgoBadges patient={{ grupo_riesgo: c.grupoRiesgo || c.grupo_riesgo, grupos_riesgo: c.gruposRiesgo || c.grupos_riesgo }} maxVisible={2} />
                          </div>
                        </td>
                        <td className="p-3 font-mono text-gray-700 dark:text-slate-300">{c.telefono}</td>
                        <td className="p-3 text-gray-700 dark:text-slate-300">{c.programa}</td>
                        <td className="p-3 text-red-600 dark:text-red-400 font-bold">{c.intentos} intentos fallidos</td>
                        <td className="p-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <LiveCallButton
                              callKey={c.id}
                              idleLabel="Llamar"
                              testId="human-case-call-btn"
                              onClick={() => handleMakeLiveCall(c)}
                              size="sm"
                              variant="outline"
                              className="text-xs font-bold rounded-xl gap-1"
                              idleClassName="bg-white dark:bg-slate-800 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                              iconClassName="w-3.5 h-3.5 shrink-0"
                              title={`Reintentar llamada a ${c.nombre} (${c.telefono}) por Puerto 13`}
                            />
                            <Button
                              size="sm"
                              onClick={() => setSelectedHumanCase(c)}
                              className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl"
                            >
                              Registrar Gestión
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 4: SEGUIMIENTO INASISTENTES (+3d SMS -> +2d SMS + EMAIL)           */}
        {/* ========================================================================= */}
        {activeTab === 'inasistentes' && (
          <NoShowFollowupPanel hospitalId={user?.hospitalId || user?.hospital_id || null} />
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 5: CONFIGURACIÓN & PARÁMETROS */}
        {/* ========================================================================= */}
        {activeTab === 'config' && (
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-6">
            <div>
              <h3 className="text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
                <Settings className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                Configuración del Motor de Automatización IVR & Campañas
              </h3>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Ajustes de intervalos de tandas (08:00 AM a 06:00 PM), política de reintentos y tope operativo de {DAILY_CALL_CAPACITY} llamadas IA/día.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 bg-blue-50/50 dark:bg-blue-950/30 rounded-2xl border border-blue-200 dark:border-blue-800/50">
                <span className="font-bold text-blue-950 dark:text-blue-200 block mb-1">Capacidad Instalada Hospitalaria:</span>
                <span className="text-blue-800 dark:text-blue-300 leading-relaxed block">
                  <strong>{IVR_TIME_SLOTS.length} Tandas de 30 minutos</strong> (08:00 AM a 06:00 PM · {MAX_PATIENTS_PER_BATCH} llam/tanda). Tope diario oficial de <strong>{DAILY_CALL_CAPACITY} llamadas IA/día</strong> (50/h) con priorización P1→P5 y desborde a <strong>SMS/E-Mail (R1/R2)</strong>.
                </span>
              </div>

              <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/30 rounded-2xl border border-emerald-200 dark:border-emerald-800/50">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-emerald-950 dark:text-emerald-200">Política de Reintentos:</span>
                  <button
                    type="button"
                    onClick={handleToggleRetryUntilAnswered}
                    className={`text-[10px] px-2 py-0.5 rounded-full font-bold transition-colors ${
                      config.retryUntilAnswered ? 'bg-emerald-600 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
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

              <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/30 rounded-2xl border border-indigo-200 dark:border-indigo-800/50">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-indigo-950 dark:text-indigo-200">Gateway GSM 32 Canales:</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-indigo-600 text-white">
                    {config.earlyMediaPreAnswer ? 'SIP 183 ACTIVO' : 'SOLO VAPI'}
                  </span>
                </div>
                <span className="text-indigo-800 dark:text-indigo-300 leading-relaxed block">
                  OpenVox GSM conectado vía Asterisk PJSIP/ARI + Vapi. Cancela Early Media (<code>SIP 183</code>) antes del <code>200 OK</code> con $0 COP de cobro carrier.
                </span>
              </div>
            </div>

            {/* BLOQUE DUAL ANTI-BUZÓN Y PRE-COBRO CARRIER */}
            <div className="p-5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-700 pb-3">
                <div>
                  <h4 className="font-black text-slate-900 dark:text-white text-sm flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    Sistema Dual Anti-Buzón &amp; Cero Cobro Carrier (Pre-Answer SIP 183 + Vapi AMD)
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Corta locuciones tempranas de Claro/Movistar/Tigo antes del SIP 200 OK y activa respaldo acústico silencioso en Vapi.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleUpdateAntiVoicemail(
                    { antiVoicemail: !config.antiVoicemail },
                    !config.antiVoicemail ? '🛡️ Anti-Buzón Dual Activado' : '⚠️ Anti-Buzón Desactivado'
                  )}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    config.antiVoicemail ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                  }`}
                >
                  {config.antiVoicemail ? '✓ Protección Dual ACTIVA' : 'Protección Inactiva'}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800 dark:text-slate-100">Capa 1 · SIP 183 Pre-200 OK</span>
                    <button
                      type="button"
                      onClick={() => handleUpdateAntiVoicemail(
                        { earlyMediaPreAnswer: !config.earlyMediaPreAnswer, sipCancelOn183Voicemail: !config.earlyMediaPreAnswer },
                        !config.earlyMediaPreAnswer ? 'SIP 183 Early Media Activado' : 'SIP 183 Early Media Desactivado'
                      )}
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                        config.earlyMediaPreAnswer ? 'bg-blue-600 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                      }`}
                    >
                      {config.earlyMediaPreAnswer ? 'ACTIVO' : 'OFF'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Analiza RTP en fase 183 vía Asterisk ARI/OpenVox y envía <code>SIP CANCEL</code> antes de iniciar cobro carrier.
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <label className="font-bold text-slate-800 dark:text-slate-100 block">
                    Timeout Pre-Buzón ({config.preAnswerRingTimeoutSec || 19}s)
                  </label>
                  <select
                    value={config.preAnswerRingTimeoutSec || 19}
                    onChange={(e) => handleUpdateAntiVoicemail(
                      { preAnswerRingTimeoutSec: Number(e.target.value) },
                      `Timeout pre-buzón fijado en ${e.target.value}s`
                    )}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100"
                  >
                    <option value={15}>15 seg (Agresivo anti-desvío)</option>
                    <option value={17}>17 seg (Conservador alto)</option>
                    <option value={19}>19 seg (Óptimo Claro/Movistar/Tigo)</option>
                    <option value={21}>21 seg (Extendido)</option>
                  </select>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Corta el repique antes de que la operadora transfiera al correo de voz (~22–25s).
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <label className="font-bold text-slate-800 dark:text-slate-100 block">
                    Capa 2 · Proveedor AMD Vapi
                  </label>
                  <select
                    value={config.voicemailProvider || 'vapi'}
                    onChange={(e) => handleUpdateAntiVoicemail(
                      { voicemailProvider: e.target.value },
                      `Motor Vapi AMD cambiado a ${e.target.value.toUpperCase()}`
                    )}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100"
                  >
                    <option value="vapi">Vapi Nativo (Recomendado · Baja latencia)</option>
                    <option value="google">Google Audio Classifier</option>
                    <option value="openai">OpenAI Audio Classifier</option>
                  </select>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Corte silencioso (<code>beepMaxAwait: 0s</code>) si el carrier abre <code>200 OK</code> directo.
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800 dark:text-slate-100">Respaldo SMS OpenVox</span>
                    <button
                      type="button"
                      onClick={() => handleUpdateAntiVoicemail(
                        { autoSmsFallbackOnExhausted: !config.autoSmsFallbackOnExhausted },
                        !config.autoSmsFallbackOnExhausted ? 'Respaldo SMS OpenVox ACTIVADO' : 'Respaldo SMS OpenVox desactivado'
                      )}
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                        config.autoSmsFallbackOnExhausted ? 'bg-emerald-600 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                      }`}
                    >
                      {config.autoSmsFallbackOnExhausted ? 'ACTIVO' : 'OFF'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Reasigna a la siguiente tanda a $0 COP; al agotar jornada dispara SMS directo por SIM Cards OpenVox (failover puerto X→Y→Z con purga automática de cola).
                  </p>
                </div>
              </div>
            </div>

            <div className="p-4 bg-gray-50 dark:bg-slate-800/60 rounded-2xl border border-gray-200 dark:border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-bold text-gray-900 dark:text-white block">Modo de Operación del Motor:</span>
                <span className="text-gray-500 dark:text-slate-400">
                  {config.isLiveEnabled ? 'Las tandas programadas se emiten automáticamente al Gateway GSM.' : 'Modo Standby Seguro activo para validación clínica previa.'}
                </span>
              </div>
              <Button
                size="sm"
                onClick={handleToggleEngine}
                className={config.isLiveEnabled ? 'bg-amber-600 hover:bg-amber-700 text-white' : 'bg-emerald-600 hover:bg-emerald-700 text-white'}
              >
                {config.isLiveEnabled ? 'Pasar a Standby Seguro' : 'Activar Modo En Vivo'}
              </Button>
            </div>
          </div>
        )}

      </div>

      {/* MODAL DE TRANSCRIPCIÓN COMPLETA */}
      <Dialog open={showTranscriptModal} onOpenChange={setShowTranscriptModal}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-gray-900 dark:text-white flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Transcripción y Registro de Llamada Particular
            </DialogTitle>
            <DialogDescription>
              {selectedTranscriptItem?.pacienteNombre} • {selectedTranscriptItem?.telefono} • {selectedTranscriptItem?.fechaHora}
            </DialogDescription>
          </DialogHeader>

          {selectedTranscriptItem && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-3 bg-gray-50 dark:bg-slate-800/70 p-3 rounded-2xl border border-gray-200 dark:border-slate-700 text-xs">
                <div>
                  <span className="text-gray-500 dark:text-slate-400 block">Motivo / Protocolo:</span>
                  <span className="font-bold text-gray-900 dark:text-white">{selectedTranscriptItem.motivoContacto}</span>
                </div>
                <div>
                  <span className="text-gray-500 dark:text-slate-400 block">Resultado:</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">{selectedTranscriptItem.resultado} ({selectedTranscriptItem.duracionSegundos} seg)</span>
                </div>
              </div>

              <div>
                <span className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-1">Resumen Clínico IA:</span>
                <p className="text-xs text-gray-700 dark:text-slate-200 bg-blue-50/70 dark:bg-blue-950/40 p-3 rounded-xl border border-blue-100 dark:border-blue-800/60">
                  {selectedTranscriptItem.resumenClinico}
                </p>
              </div>

              <div>
                <span className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-2">Diálogo Completo:</span>
                <div className="bg-slate-900 dark:bg-slate-950 text-slate-100 p-4 rounded-2xl text-xs font-sans whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto border border-slate-800">
                  {selectedTranscriptItem.transcripcion}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* MODAL: VISTA PREVIA EN VIVO DEL PLAN CLÍNICO RES. 3280 (NÚCLEO SADI) */}
      <Dialog open={planPreviewModalOpen} onOpenChange={setPlanPreviewModalOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ClipboardList className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Plan Clínico Resolución 3280 en Vivo (Núcleo SADI)
            </DialogTitle>
            <DialogDescription>
              Verificación en tiempo real de lo que preguntará el agente IA según curso de vida, edad, sexo y memoria guardada en el VPS (sin realizar cobro ni marcación).
            </DialogDescription>
          </DialogHeader>

          {planPreviewLoading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-7 h-7 animate-spin text-blue-600 dark:text-blue-400" />
              <span className="text-xs font-semibold">Consultando perfil clínico, memoria del VPS y doctores asignados...</span>
            </div>
          ) : planPreviewError ? (
            <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300 font-semibold">
              {planPreviewError}
            </div>
          ) : planPreviewData?.res3280Plan ? (
            <div className="space-y-4 pt-1 text-xs">
              {/* Perfil demográfico */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-slate-50 dark:bg-slate-800/70 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700">
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Paciente</span>
                  <span className="font-black text-slate-900 dark:text-white">{planPreviewData.patient?.name}</span>
                  <span className="block text-[10px] text-slate-500 dark:text-slate-400">CC {planPreviewData.patient?.document}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Edad / Etapa</span>
                  <span className="font-black text-slate-900 dark:text-white">{planPreviewData.res3280Plan.effectiveAge} años</span>
                  <span className="block text-[10px] text-blue-700 dark:text-blue-300 font-semibold">{planPreviewData.res3280Plan.cursoLabel}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Sexo Registrado</span>
                  <span className="font-black text-slate-900 dark:text-white">{planPreviewData.res3280Plan.sexLabel}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Profesionales</span>
                  <span className="font-black text-slate-900 dark:text-white">
                    {Array.isArray(planPreviewData.assignedDoctors) ? planPreviewData.assignedDoctors.length : 0} asignado(s)
                  </span>
                </div>
              </div>

              {planPreviewData.res3280Plan.upcomingBirthdayNote && (
                <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 font-semibold flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>{planPreviewData.res3280Plan.upcomingBirthdayNote}</span>
                </div>
              )}

              {/* Saludo IVR exacto */}
              {planPreviewData.firstMessage && (
                <div className="p-3.5 rounded-2xl bg-blue-50/80 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/60">
                  <span className="text-[10px] font-black uppercase text-blue-800 dark:text-blue-300 block mb-1">
                    Saludo Inicial IVR (1 = Sí · 2 = No · 3 = Cancelar)
                  </span>
                  <p className="italic text-slate-800 dark:text-slate-200 leading-relaxed">
                    "{planPreviewData.firstMessage}"
                  </p>
                </div>
              )}

              {/* Lista 1: Pendientes obligatorios */}
              <div>
                <h4 className="font-black text-slate-900 dark:text-white mb-1.5 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  Procedimientos Pendientes que Preguntará el Agente ({planPreviewData.res3280Plan.pendingMandatory?.length || 0})
                </h4>
                {planPreviewData.res3280Plan.pendingMandatory?.length > 0 ? (
                  <div className="space-y-1.5">
                    {planPreviewData.res3280Plan.pendingMandatory.map((proc) => (
                      <div key={proc.code} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{proc.name}</div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            CUPS {proc.cups || 'N/A'} ·{' '}
                            {proc.recurrenceType === 'periodic' && proc.periodMonths
                              ? `Periódico cada ${proc.periodMonths} meses`
                              : 'Único en esta etapa'}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 shrink-0">
                          Preguntar Sí/No
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 font-semibold">
                    Todos los procedimientos obligatorios de esta etapa ya figuran cumplidos en memoria.
                  </p>
                )}
              </div>

              {/* Lista 2: Ya cumplidos en memoria Núcleo SADI */}
              <div>
                <h4 className="font-black text-slate-900 dark:text-white mb-1.5 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  Ya Cumplidos en Memoria (Núcleo SADI · No se vuelven a preguntar) ({planPreviewData.res3280Plan.completedValidInMemory?.length || 0})
                </h4>
                {planPreviewData.res3280Plan.completedValidInMemory?.length > 0 ? (
                  <div className="space-y-1.5">
                    {planPreviewData.res3280Plan.completedValidInMemory.map((item) => (
                      <div key={item.code} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
                        <div>
                          <div className="font-bold text-emerald-900 dark:text-emerald-200">{item.name}</div>
                          <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                            {item.nextDueAt
                              ? `Periódico vigente hasta ${String(item.nextDueAt).slice(0, 10)}`
                              : 'Cumplido permanentemente para esta etapa'}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white shrink-0">
                          ✓ En Memoria
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-slate-500 dark:text-slate-400 italic">
                    Aún no hay procedimientos marcados como cumplidos en el VPS para este paciente.
                  </p>
                )}
              </div>

              {/* Lista 3: Omitidos por sexo o edad */}
              <div>
                <h4 className="font-black text-slate-900 dark:text-white mb-1.5 flex items-center gap-1.5">
                  <Ban className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  Omitidos Automáticamente por Sexo o Edad ({planPreviewData.res3280Plan.omittedBySexOrAge?.length || 0})
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {(planPreviewData.res3280Plan.omittedBySexOrAge || []).map((om) => (
                    <span
                      key={om.code}
                      className="px-2.5 py-1 rounded-xl text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                      title={om.reason}
                    >
                      {om.name}
                    </span>
                  ))}
                </div>
              </div>

              {/* Doctores asignados */}
              {Array.isArray(planPreviewData.upcomingFollowups) && planPreviewData.upcomingFollowups.length > 0 && (
                <div>
                  <h4 className="font-black text-slate-900 dark:text-white mb-1.5 flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                    Puesto Futuro Asignado en Cronograma (Siguiente Procedimiento Res. 3280)
                  </h4>
                  <div className="space-y-1.5">
                    {planPreviewData.upcomingFollowups.map((fup, idx) => (
                      <div key={fup.id || idx} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-violet-50/80 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/60">
                        <div>
                          <div className="font-bold text-violet-950 dark:text-violet-100">{fup.procedure_name}</div>
                          <div className="text-[10px] text-violet-700 dark:text-violet-300">
                            Fecha asignada: <strong>{String(fup.scheduled_date).slice(0, 10)}</strong> · Tanda {fup.slot_hora || '10:00 AM'}
                            {fup.cups ? ` · CUPS ${fup.cups}` : ''}
                            {fup.doctor_name ? ` · Prof.: ${fup.doctor_name}` : ''}
                          </div>
                          {fup.reason && (
                            <div className="text-[10px] text-violet-600/90 dark:text-violet-300/80 mt-0.5">{fup.reason}</div>
                          )}
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-violet-600 text-white shrink-0 self-start sm:self-center">
                          Programado
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Doctores asignados */}
              {Array.isArray(planPreviewData.assignedDoctors) && planPreviewData.assignedDoctors.length > 0 && (
                <div>
                  <h4 className="font-black text-slate-900 dark:text-white mb-1.5 flex items-center gap-1.5">
                    <Stethoscope className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    Profesionales Disponibles para Agendamiento Automático
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {planPreviewData.assignedDoctors.map((doc) => (
                      <span
                        key={doc.doctor_id}
                        className={`px-2.5 py-1 rounded-xl text-[10px] font-bold border ${
                          doc.isPrimaryAssigned
                            ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border-indigo-300 dark:border-indigo-700'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {doc.doctor_name} · {doc.doctor_specialty}
                        {doc.isPrimaryAssigned ? ' (Principal)' : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Acción directa desde la vista previa */}
              {canLaunchResolution && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-700 flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPlanPreviewModalOpen(false)}
                    className="rounded-xl text-xs font-bold"
                  >
                    Cerrar
                  </Button>
                  <Button
                    type="button"
                    disabled={resolutionDispatchState.running}
                    onClick={() => {
                      setPlanPreviewModalOpen(false);
                      handleLaunchResolutionNow(true);
                    }}
                    className="rounded-xl text-xs font-black gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Lanzar Llamada Res. 3280 Ahora
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* MODAL DE GESTIÓN HUMANA */}
      {selectedHumanCase && (
        <Dialog open={!!selectedHumanCase} onOpenChange={() => setSelectedHumanCase(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="text-base font-bold text-gray-900 dark:text-white">
                Registrar Gestión Humana para {selectedHumanCase.nombre}
              </DialogTitle>
              <DialogDescription>
                Paciente no contactado tras agotar las tandas del día.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSaveHumanIntervention} className="space-y-4 pt-2">
              <div>
                <label className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-1">Resultado de la Intervención:</label>
                <select
                  value={humanOutcome}
                  onChange={(e) => setHumanOutcome(e.target.value)}
                  className="w-full text-xs p-2.5 border border-gray-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100"
                >
                  <option value="contactado_exitoso">Contactado y Cita Confirmada</option>
                  <option value="reagendado_manual">Reagendado Manualmente para otra fecha</option>
                  <option value="visita_domiciliaria_requerida">Requiere Visita Domiciliaria</option>
                  <option value="numero_erroneo">Número Erróneo o Inexistente</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-1">Notas de la Auxiliar de Enfermería:</label>
                <textarea
                  rows={3}
                  value={humanNotes}
                  onChange={(e) => setHumanNotes(e.target.value)}
                  placeholder="Detalles del contacto humano con el paciente o familiar..."
                  className="w-full text-xs p-2.5 border border-gray-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500"
                  required
                />
              </div>

              <Button type="submit" className="w-full bg-red-600 hover:bg-red-700 text-white font-bold text-xs py-2.5 rounded-xl">
                Guardar y Cerrar Caso Aislado
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      )}

    </Layout>
  );
}
