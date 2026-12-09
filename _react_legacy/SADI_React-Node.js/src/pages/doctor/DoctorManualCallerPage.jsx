// ==============================================================================
// DoctorManualCallerPage.jsx - CENTRAL DE LLAMADAS MANUALES DE ENFERMERÍA (SIM 29–32)
// Ubicación: Panel de Doctores / Enfermería (`/doctor/callers`)
// Funcionalidades estrictamente reales:
//   1. Estado en vivo y selección de puertos SIM 29, 30, 31 y 32 (exclusivos Callers).
//   2. Buscador instantáneo de pacientes para llamadas manuales guiadas libremente.
//   3. Bandeja de pacientes sin respuesta a LLAMADAS DE RESOLUCIÓN 3280 enviados
//      desde el Panel de Hospitales (o escalados automáticamente) para la enfermera/o
//      o doctor a cargo.
//   4. Consola de llamada activa (timbrado real, transferencia a celular de enfermera,
//      envío de mensajes hablados libres en tiempo real, colgado y notas clínicas).
// ==============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { DEFAULT_HOSPITAL_ID, sanitizeUuid } from '@/lib/sadiCore';
import {
  manualCallerService,
  getSavedNursePhone,
  saveNursePhone,
} from '@/services/manualCallerService';
import { CursoVidaBadge } from '@/components/PatientClinicalBadges';
import {
  PhoneCall,
  PhoneOff,
  PhoneForwarded,
  Search,
  Radio,
  UserCheck,
  AlertTriangle,
  Settings,
  RefreshCw,
  Send,
  History,
  CheckCircle2,
  Clock,
  Loader2,
  Volume2,
  MicOff,
  Mic,
  X,
} from 'lucide-react';

const OUTCOME_OPTIONS = [
  { value: 'contactado', label: 'Contactado · Orientación realizada' },
  { value: 'cita_agendada', label: 'Cita agendada / Confirmada' },
  { value: 'no_contesta', label: 'No contestó' },
  { value: 'buzon', label: 'Buzón de voz' },
  { value: 'reprogramar', label: 'Solicita volver a llamar' },
  { value: 'numero_equivocado', label: 'Número equivocado / fuera de servicio' },
];

function formatTimer(sec = 0) {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function formatShortDate(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function DoctorManualCallerPage() {
  const { user } = useAuth();
  const { toast } = useToast();

  const doctorId = useMemo(() => sanitizeUuid(user?.doctor_id || user?.id), [user]);
  const hospitalId = useMemo(
    () => sanitizeUuid(user?.hospitalId || user?.hospital_id || user?.Hospital_ID) || DEFAULT_HOSPITAL_ID,
    [user]
  );

  // Estado de los 4 puertos SIM (29, 30, 31, 32)
  const [ports, setPorts] = useState([]);
  const [bridgeReachable, setBridgeReachable] = useState(false);
  const [loadingPorts, setLoadingPorts] = useState(true);
  const [selectedPort, setSelectedPort] = useState('auto'); // 'auto' | 29 | 30 | 31 | 32

  // Configuración de línea de la enfermera
  const [nursePhone, setNursePhone] = useState(() => getSavedNursePhone(doctorId));
  const [callMode, setCallMode] = useState(() => (getSavedNursePhone(doctorId) ? 'transfer_to_nurse' : 'live_guided'));
  const [customGreeting, setCustomGreeting] = useState('');

  // Pestañas: 'search' | 'unanswered_res3280' | 'history'
  const [activeTab, setActiveTab] = useState('unanswered_res3280');

  // Buscador de pacientes
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyAssigned, setOnlyAssigned] = useState(false);
  const [patients, setPatients] = useState([]);
  const [searchingPatients, setSearchingPatients] = useState(false);

  // Bandeja de sin respuesta Res. 3280 (solo llamadas!)
  const [escalations, setEscalations] = useState([]);
  const [loadingEscalations, setLoadingEscalations] = useState(true);

  // Historial de llamadas manuales
  const [historyCalls, setHistoryCalls] = useState([]);

  // Llamada activa en vivo
  const [activeCall, setActiveCall] = useState(null);
  const [dialingTargetId, setDialingTargetId] = useState(null);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [livePhrase, setLivePhrase] = useState('');
  const [sendingControl, setSendingControl] = useState(false);
  const [assistantMuted, setAssistantMuted] = useState(false);

  // Cierre y notas libres de enfermería
  const [finishOutcome, setFinishOutcome] = useState('contactado');
  const [finishNotes, setFinishNotes] = useState('');
  const [savingFinish, setSavingFinish] = useState(false);

  // Modal de configuración de SIM 29-32 (para registrar número SIM de puertos 31 y 32)
  const [showPortConfig, setShowPortConfig] = useState(false);
  const [portNumbersDraft, setPortNumbersDraft] = useState({ 29: '', 30: '', 31: '', 32: '' });
  const [savingPortNum, setSavingPortNum] = useState(null);

  const pollTimerRef = useRef(null);
  const clockTimerRef = useRef(null);

  useEffect(() => {
    const saved = getSavedNursePhone(doctorId);
    if (saved) setNursePhone(saved);
  }, [doctorId]);

  const loadPorts = useCallback(async () => {
    setLoadingPorts(true);
    const res = await manualCallerService.fetchManualPorts();
    if (res.ok && Array.isArray(res.ports)) {
      setPorts(res.ports);
      setBridgeReachable(Boolean(res.bridgeReachable));
      setPortNumbersDraft((prev) => {
        const next = { ...prev };
        for (const p of res.ports) {
          if (p.caller_number) next[p.port_number] = p.caller_number;
        }
        return next;
      });
    }
    setLoadingPorts(false);
  }, []);

  const loadEscalations = useCallback(async () => {
    setLoadingEscalations(true);
    const rows = await manualCallerService.fetchDoctorUnansweredResolutionQueue({
      doctorUser: user,
      hospitalId,
      includeResolved: false,
    });
    setEscalations(rows);
    setLoadingEscalations(false);
  }, [user, hospitalId]);

  const loadHistory = useCallback(async () => {
    const rows = await manualCallerService.fetchRecentManualCalls({
      hospitalId,
      doctorId,
      limit: 30,
    });
    setHistoryCalls(rows);
  }, [hospitalId, doctorId]);

  const runPatientSearch = useCallback(async (qStr) => {
    setSearchingPatients(true);
    const res = await manualCallerService.searchPatients({
      hospitalId,
      doctorUser: user,
      query: qStr,
      onlyAssigned,
      limit: 35,
    });
    if (res.ok) setPatients(res.patients);
    setSearchingPatients(false);
  }, [hospitalId, user, onlyAssigned]);

  useEffect(() => {
    loadPorts();
    loadEscalations();
    loadHistory();
  }, [loadPorts, loadEscalations, loadHistory]);

  // Búsqueda con debounce en buscador de pacientes
  useEffect(() => {
    const t = setTimeout(() => {
      runPatientSearch(searchQuery);
    }, 300);
    return () => clearTimeout(t);
  }, [searchQuery, onlyAssigned, runPatientSearch]);

  // Cronómetro + polling real mientras haya una llamada activa
  useEffect(() => {
    if (!activeCall || activeCall.status === 'ended') {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (clockTimerRef.current) clearInterval(clockTimerRef.current);
      return undefined;
    }

    clockTimerRef.current = setInterval(() => {
      setLiveSeconds((s) => s + 1);
    }, 1000);

    pollTimerRef.current = setInterval(async () => {
      const st = await manualCallerService.getCallStatus({
        externalCallId: activeCall.externalCallId,
        simPort: activeCall.simPort,
        callRecordId: activeCall.callRecordId,
      });
      if (st?.ok) {
        setActiveCall((prev) =>
          prev
            ? {
                ...prev,
                status: st.status || prev.status,
                endedReason: st.endedReason || prev.endedReason,
                controlUrl: st.controlUrl || prev.controlUrl,
                listenUrl: st.listenUrl || prev.listenUrl,
                transcript: st.transcript || prev.transcript,
                durationSeconds: st.durationSeconds || prev.durationSeconds,
              }
            : prev
        );
        if (st.status === 'ended') {
          loadPorts();
        }
      }
    }, 3500);

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (clockTimerRef.current) clearInterval(clockTimerRef.current);
    };
  }, [activeCall?.externalCallId, activeCall?.status, activeCall?.simPort, activeCall?.callRecordId, loadPorts]);

  const handleSaveNursePhone = (val) => {
    setNursePhone(val);
    saveNursePhone(doctorId, val);
  };

  /**
   * Dispara la LLAMADA REAL al presionar el botón "Llamar"
   */
  const handleDialPatient = async (patientObj, sourceEscalationId = null) => {
    if (activeCall && activeCall.status !== 'ended') {
      toast({
        title: 'Ya tienes una llamada activa',
        description: `Finaliza o cuelga la llamada actual en el Puerto ${activeCall.simPort} antes de iniciar otra.`,
        variant: 'destructive',
      });
      return;
    }

    const phone = patientObj?.phone || patientObj?.patient_phone || '';
    if (!phone) {
      toast({
        title: 'Paciente sin teléfono',
        description: 'Este paciente no tiene un número de contacto válido registrado.',
        variant: 'destructive',
      });
      return;
    }

    if (callMode === 'transfer_to_nurse' && !nursePhone.trim()) {
      toast({
        title: 'Ingresa tu número de enfermería',
        description: 'Para el enlace directo a tu teléfono escribe tu número o cambia a modo "Llamada guiada en vivo desde consola".',
        variant: 'destructive',
      });
      return;
    }

    const targetId = String(patientObj.patient_id || patientObj.id || phone);
    setDialingTargetId(targetId);

    const chosenPortParam = selectedPort === 'auto' ? null : Number(selectedPort);
    const res = await manualCallerService.dialPatient({
      port: chosenPortParam,
      patient: patientObj,
      doctorUser: user,
      nursePhone: nursePhone.trim(),
      callMode,
      customGreeting: customGreeting.trim(),
      sourceEscalationId,
      hospitalName: user?.hospitalName || 'su IPS SADI',
    });

    setDialingTargetId(null);

    if (!res?.ok) {
      toast({
        title: 'No se pudo conectar la llamada real',
        description: res?.error || 'Revisa el estado de los puertos SIM 29–32.',
        variant: 'destructive',
      });
      if (res?.code === 'PORT_NOT_REGISTERED_IN_VAPI') {
        setShowPortConfig(true);
      }
      loadPorts();
      return;
    }

    setLiveSeconds(0);
    setAssistantMuted(false);
    setFinishOutcome('contactado');
    setFinishNotes('');
    setActiveCall({
      callRecordId: res.callRecordId,
      externalCallId: res.externalCallId,
      simPort: res.simPort,
      callerNumber: res.callerNumber,
      patientId: patientObj.patient_id || patientObj.id || null,
      patientName: patientObj.name || patientObj.patient_name || 'Paciente',
      patientDocument: patientObj.document || patientObj.patient_document || '',
      patientPhone: res.patientPhone,
      routeUsed: res.routeUsed,
      status: res.status || 'ringing_patient',
      controlUrl: res.controlUrl || null,
      listenUrl: res.listenUrl || null,
      sourceEscalationId,
      transcript: '',
      durationSeconds: 0,
    });

    toast({
      title: `📞 Marcando por SIM Puerto ${res.simPort}`,
      description: `Llamando a ${patientObj.name || patientObj.patient_name} (${res.patientPhone}) desde ${res.callerNumber || `SIM P.${res.simPort}`}.`,
    });
    loadPorts();
  };

  const handleSendLivePhrase = async () => {
    if (!activeCall || !livePhrase.trim()) return;
    setSendingControl(true);
    const res = await manualCallerService.controlLiveCall({
      command: 'say',
      controlUrl: activeCall.controlUrl,
      externalCallId: activeCall.externalCallId,
      simPort: activeCall.simPort,
      message: livePhrase.trim(),
    });
    setSendingControl(false);
    if (res?.ok) {
      setLivePhrase('');
      toast({ title: '🔊 Mensaje enviado en vivo al paciente' });
    } else {
      toast({
        title: 'No se pudo enviar mensaje en vivo',
        description: res?.error || 'Espera a que el paciente conteste la llamada.',
        variant: 'destructive',
      });
    }
  };

  const handleTransferToNurseNow = async () => {
    if (!activeCall) return;
    if (!nursePhone.trim()) {
      toast({
        title: 'Escribe tu teléfono de enfermería',
        description: 'Ingresa primero tu número celular/extensión en la barra superior para recibir la transferencia.',
        variant: 'destructive',
      });
      return;
    }
    setSendingControl(true);
    const res = await manualCallerService.controlLiveCall({
      command: 'transfer',
      controlUrl: activeCall.controlUrl,
      externalCallId: activeCall.externalCallId,
      simPort: activeCall.simPort,
      destinationPhone: nursePhone.trim(),
    });
    setSendingControl(false);
    if (res?.ok) {
      toast({
        title: '📲 Transfiriendo llamada a tu teléfono',
        description: `Contestando en ${nursePhone.trim()} para hablar directamente con ${activeCall.patientName}.`,
      });
    } else {
      toast({
        title: 'Error transfiriendo llamada',
        description: res?.error || 'Espera a que el paciente responda antes de transferir.',
        variant: 'destructive',
      });
    }
  };

  const handleToggleMute = async () => {
    if (!activeCall) return;
    const nextMuted = !assistantMuted;
    const res = await manualCallerService.controlLiveCall({
      command: nextMuted ? 'mute' : 'unmute',
      controlUrl: activeCall.controlUrl,
      externalCallId: activeCall.externalCallId,
      simPort: activeCall.simPort,
    });
    if (res?.ok) setAssistantMuted(nextMuted);
  };

  const handleHangup = async () => {
    if (!activeCall) return;
    setSendingControl(true);
    await manualCallerService.controlLiveCall({
      command: 'end-call',
      controlUrl: activeCall.controlUrl,
      externalCallId: activeCall.externalCallId,
      simPort: activeCall.simPort,
    });
    setSendingControl(false);
    setActiveCall((prev) => (prev ? { ...prev, status: 'ended' } : prev));
    loadPorts();
    toast({ title: 'Llamada colgada', description: 'Registra el resultado y tus notas libres de enfermería.' });
  };

  const handleSaveFinish = async () => {
    if (!activeCall) return;
    setSavingFinish(true);
    await manualCallerService.finishCall({
      callRecordId: activeCall.callRecordId,
      sourceEscalationId: activeCall.sourceEscalationId,
      simPort: activeCall.simPort,
      outcome: finishOutcome,
      clinicalNotes: finishNotes,
      durationSeconds: Math.max(liveSeconds, Number(activeCall.durationSeconds || 0)),
      doctorId,
    });
    setSavingFinish(false);
    setActiveCall(null);
    setLiveSeconds(0);
    toast({
      title: '✅ Gestión de llamada guardada',
      description: 'Se liberó el puerto SIM y se actualizó el seguimiento del paciente.',
    });
    loadPorts();
    loadEscalations();
    loadHistory();
  };

  const handleSavePortConfig = async (portNum) => {
    const simNum = String(portNumbersDraft[portNum] || '').trim();
    if (!simNum) {
      toast({ title: 'Ingresa el número de la SIM', variant: 'destructive' });
      return;
    }
    setSavingPortNum(portNum);
    const res = await manualCallerService.configureManualPort({
      portNumber: portNum,
      callerNumber: simNum,
      registerInVapi: true,
    });
    setSavingPortNum(null);
    if (res?.ok) {
      toast({
        title: `✅ Puerto ${portNum} activado como Caller`,
        description: `SIM ${res.callerNumber} registrada y lista para llamadas manuales.`,
      });
      loadPorts();
    } else {
      toast({
        title: `Error configurando Puerto ${portNum}`,
        description: res?.error || 'Verifica el número de la SIM.',
        variant: 'destructive',
      });
    }
  };

  return (
    <Layout>
      <Helmet>
        <title>Central de Llamadas Manuales (SIM 29–32) | Panel Doctores SADI</title>
      </Helmet>

      <div className="space-y-5 pb-10">
        {/* Cabecera */}
        <div className="rounded-3xl bg-gradient-to-r from-[#1F3A5F] via-[#154A6B] to-[#0F7C8C] p-6 text-white shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-white/15 border border-white/25">
                SIM Puertos 29 · 30 · 31 · 32 · Exclusivo Callers Enfermería
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400/20 text-emerald-200 border border-emerald-300/30">
                Llamadas Manuales Guiadas Libres
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black tracking-tight flex items-center gap-2.5">
              <PhoneCall className="w-6 h-6 text-cyan-300 shrink-0" />
              Central de Llamadas de Enfermería (SIM 29–32)
            </h1>
            <p className="text-xs sm:text-sm text-sky-100 max-w-3xl">
              Marca manualmente a cualquier paciente desde las SIM dedicadas de los puertos <strong>29, 30, 31 y 32</strong> y atiende a los pacientes sin respuesta de <strong>Llamadas de la Resolución 3280</strong> asignados a tu cargo.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowPortConfig((v) => !v)}
              className="h-9 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold gap-1.5"
            >
              <Settings className="w-3.5 h-3.5" />
              Configurar SIM 29–32
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                loadPorts();
                loadEscalations();
                loadHistory();
              }}
              className="h-9 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingPorts || loadingEscalations ? 'animate-spin' : ''}`} />
              Actualizar
            </Button>
          </div>
        </div>

        {/* Estado en vivo de los 4 Puertos SIM 29, 30, 31 y 32 */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#0F7C8C]" />
              <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Puertos Caller Disponibles (SIM 29, 30, 31 y 32)
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedPort('auto')}
                className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                  selectedPort === 'auto'
                    ? 'bg-[#1F3A5F] text-white border-[#1F3A5F]'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                Auto (elegir SIM libre)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {ports.map((p) => {
              const isSelected = selectedPort === p.port_number;
              const isReady = Boolean(p.ready);
              const isBusy = Boolean(p.busy);
              return (
                <button
                  key={p.port_number}
                  type="button"
                  onClick={() => setSelectedPort(isSelected ? 'auto' : p.port_number)}
                  className={`text-left p-3 rounded-xl border-2 transition-all ${
                    isSelected
                      ? 'border-[#0F7C8C] bg-[#EAF2F8]/70 dark:bg-cyan-950/40 shadow-sm'
                      : isBusy
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20'
                        : isReady
                          ? 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900 hover:border-[#0F7C8C]/60'
                          : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-900/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-[#1F3A5F] dark:text-white">
                      SIM Puerto {p.port_number}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                        isBusy
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                          : isReady
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                            : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {isBusy ? 'En llamada' : isReady ? 'Libre · Listo' : 'Configurar SIM'}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] font-mono font-bold text-slate-700 dark:text-slate-300">
                    {p.caller_number || 'Sin número SIM asignado'}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {isBusy
                      ? `Ocupado por ${p.active_doctor_name || 'enfermería'} → ${p.active_patient_name || ''}`
                      : isReady
                        ? p.transport_mode === 'bridge_and_vapi'
                          ? 'OpenVox Directo + SIP activo'
                          : 'Troncal SIP Issabel/OpenVox activa'
                        : bridgeReachable
                          ? 'Listo por puente OpenVox'
                          : 'Registra su número en "Configurar SIM"'}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Configuración inline de SIM 29-32 */}
          {showPortConfig && (
            <div className="mt-2 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-black text-slate-800 dark:text-white">
                    Registrar números de SIM para los Callers 29, 30, 31 y 32
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Los puertos 29 y 30 ya están activos en Vapi/Issabel. Para activar 31 y 32 ingresa el número celular de cada SIM y presiona Guardar y Activar.
                  </p>
                </div>
                <button type="button" onClick={() => setShowPortConfig(false)} className="text-slate-400 hover:text-slate-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {[29, 30, 31, 32].map((pn) => (
                  <div key={pn} className="flex items-center gap-2 bg-white dark:bg-slate-900 p-2 rounded-lg border border-slate-200 dark:border-slate-700">
                    <span className="text-xs font-black text-[#1F3A5F] dark:text-white w-20 shrink-0">
                      Puerto {pn}
                    </span>
                    <input
                      type="text"
                      value={portNumbersDraft[pn] || ''}
                      onChange={(e) => setPortNumbersDraft((prev) => ({ ...prev, [pn]: e.target.value }))}
                      placeholder="+573XXXXXXXXX"
                      className="flex-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingPortNum === pn}
                      onClick={() => handleSavePortConfig(pn)}
                      className="h-8 px-3 rounded-lg bg-[#0F7C8C] hover:bg-[#0B6270] text-white text-[11px] font-bold"
                    >
                      {savingPortNum === pn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Guardar y Activar'}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Barra de configuración de audio/línea de la enfermera */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
            <div className="lg:col-span-4 space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Tu teléfono o extensión (para recibir la voz directa)
              </label>
              <input
                type="tel"
                value={nursePhone}
                onChange={(e) => handleSaveNursePhone(e.target.value)}
                placeholder="Ej: 3101234567 o +573101234567"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-white"
              />
            </div>

            <div className="lg:col-span-4 space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Modo de llamada guiada
              </label>
              <select
                value={callMode}
                onChange={(e) => setCallMode(e.target.value)}
                className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-white"
              >
                <option value="transfer_to_nurse">Enlace directo a mi teléfono (voz humana libre)</option>
                <option value="live_guided">Llamada guiada en vivo desde consola (sin celular)</option>
              </select>
            </div>

            <div className="lg:col-span-4 space-y-1">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Saludo / guía inicial libre (opcional)
              </label>
              <input
                type="text"
                value={customGreeting}
                onChange={(e) => setCustomGreeting(e.target.value)}
                placeholder="Ej: Hola, te llama enfermería para confirmar tu control..."
                className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>

        {/* CONSOLA DE LLAMADA ACTIVA EN TIEMPO REAL */}
        {activeCall && (
          <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30 p-5 shadow-md space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white ${activeCall.status === 'ended' ? 'bg-slate-600' : 'bg-emerald-600 animate-pulse'}`}>
                  <PhoneCall className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-black text-slate-900 dark:text-white">
                      {activeCall.patientName}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[#1F3A5F] text-white text-[10px] font-extrabold">
                      SIM Puerto {activeCall.simPort} {activeCall.callerNumber ? `(${activeCall.callerNumber})` : ''}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 font-mono">
                    {activeCall.patientPhone} ·{' '}
                    <strong className="text-emerald-700 dark:text-emerald-300">
                      {activeCall.status === 'ringing_nurse'
                        ? 'Timbrando a tu teléfono de enfermería...'
                        : activeCall.status === 'ringing_patient'
                          ? 'Timbrando al paciente...'
                          : activeCall.status === 'in_call'
                            ? 'En llamada en vivo'
                            : 'Llamada finalizada — guarda tus notas'}
                    </strong>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="px-3 py-1.5 rounded-xl bg-slate-900 text-emerald-400 font-mono text-sm font-black">
                  {formatTimer(liveSeconds)}
                </span>
                {activeCall.status !== 'ended' && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={sendingControl}
                      onClick={handleTransferToNurseNow}
                      className="h-9 rounded-xl text-xs font-bold gap-1.5 border-blue-300 text-blue-800 bg-white hover:bg-blue-50"
                    >
                      <PhoneForwarded className="w-3.5 h-3.5" />
                      Pasar a mi teléfono
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleToggleMute}
                      className="h-9 rounded-xl text-xs font-bold gap-1.5 bg-white"
                    >
                      {assistantMuted ? <MicOff className="w-3.5 h-3.5 text-rose-600" /> : <Mic className="w-3.5 h-3.5 text-emerald-600" />}
                      {assistantMuted ? 'Silenciado' : 'Audio activo'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={sendingControl}
                      onClick={handleHangup}
                      className="h-9 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold gap-1.5"
                    >
                      <PhoneOff className="w-3.5 h-3.5" />
                      Colgar
                    </Button>
                  </>
                )}
              </div>
            </div>

            {/* Control libre en vivo: dictar mensaje al paciente en tiempo real */}
            {activeCall.status !== 'ended' && activeCall.controlUrl && (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={livePhrase}
                  onChange={(e) => setLivePhrase(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSendLivePhrase();
                  }}
                  placeholder="Escribe cualquier indicación libre para decirle al paciente en vivo..."
                  className="flex-1 h-9 px-3 rounded-xl border border-emerald-300 bg-white dark:bg-slate-900 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={sendingControl || !livePhrase.trim()}
                  onClick={handleSendLivePhrase}
                  className="h-9 px-4 rounded-xl bg-[#0F7C8C] hover:bg-[#0B6270] text-white text-xs font-bold gap-1.5"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  Hablar al paciente
                </Button>
              </div>
            )}

            {activeCall.transcript && (
              <div className="p-3 rounded-xl bg-white/90 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 max-h-28 overflow-y-auto whitespace-pre-wrap">
                {activeCall.transcript}
              </div>
            )}

            {/* Registro libre de resultado y notas clínicas de enfermería */}
            <div className="pt-3 border-t border-emerald-200 dark:border-emerald-800/60 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4 space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  Resultado de la llamada
                </label>
                <select
                  value={finishOutcome}
                  onChange={(e) => setFinishOutcome(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                >
                  {OUTCOME_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-6 space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  Notas libres de enfermería / acuerdos con el paciente
                </label>
                <input
                  type="text"
                  value={finishNotes}
                  onChange={(e) => setFinishNotes(e.target.value)}
                  placeholder="Ej: Paciente confirmó asistencia el viernes 9:00 AM, se orientó preparación..."
                  className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <div className="md:col-span-2">
                <Button
                  type="button"
                  disabled={savingFinish}
                  onClick={handleSaveFinish}
                  className="w-full h-9 rounded-xl bg-[#1F3A5F] hover:bg-[#162C49] text-white text-xs font-bold gap-1.5"
                >
                  {savingFinish ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  Guardar
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* PESTAÑAS PRINCIPALES */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('unanswered_res3280')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
              activeTab === 'unanswered_res3280'
                ? 'bg-rose-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="w-4 h-4" />
            Sin Respuesta · Llamadas Res. 3280
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${activeTab === 'unanswered_res3280' ? 'bg-white/20 text-white' : 'bg-rose-100 text-rose-700'}`}>
              {escalations.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
              activeTab === 'search'
                ? 'bg-[#1F3A5F] text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            <Search className="w-4 h-4" />
            Buscador de Pacientes (Llamada Manual Libre)
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
              activeTab === 'history'
                ? 'bg-[#0F7C8C] text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            <History className="w-4 h-4" />
            Historial Manual ({historyCalls.length})
          </button>
        </div>

        {/* ===================================================================== */}
        {/* TAB 1: PACIENTES SIN RESPUESTA (EXCLUSIVO LLAMADAS RESOLUCIÓN 3280)   */}
        {/* ===================================================================== */}
        {activeTab === 'unanswered_res3280' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 bg-rose-50/70 dark:bg-rose-950/30 border-b border-rose-200/70 dark:border-rose-900/50 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-black text-rose-900 dark:text-rose-200">
                  Pacientes a tu cargo que NO atendieron Llamadas de la Resolución 3280
                </h2>
                <p className="text-[11px] text-rose-700 dark:text-rose-300">
                  Enviados desde el Panel de Hospitales o escalados automáticamente tras llamada no contestada de Res. 3280 (excluye campañas, SMS y correos).
                </p>
              </div>
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
                Profesional: {user?.name || 'Enfermería'}
              </span>
            </div>

            {loadingEscalations ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                Cargando pacientes sin respuesta de Resolución 3280...
              </div>
            ) : escalations.length === 0 ? (
              <div className="py-12 px-6 text-center space-y-2">
                <UserCheck className="w-9 h-9 mx-auto text-emerald-500" />
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                  No tienes pacientes pendientes por llamadas no atendidas de Resolución 3280
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Cuando un paciente no conteste una llamada de la Resolución 3280 o el Panel de Hospitales te lo remita, aparecerá aquí listo para llamar por SIM 29–32.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-extrabold">Paciente</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Teléfono</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Curso / Motivo Res. 3280</th>
                      <th className="px-3 py-2.5 text-center font-extrabold">Intentos</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Último intento</th>
                      <th className="px-4 py-2.5 text-right font-extrabold">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {escalations.map((esc) => {
                      const isDialing = dialingTargetId === String(esc.patient_id);
                      return (
                        <tr key={esc.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3">
                            <div className="font-extrabold text-slate-900 dark:text-white">{esc.patient_name}</div>
                            <div className="text-[10.5px] text-slate-500 font-mono">
                              CC {esc.patient_document || '—'}
                              {esc.sent_from_hospital_by ? ` · Remitido por ${esc.sent_from_hospital_by}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-3 font-mono font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {esc.patient_phone || 'Sin teléfono'}
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {esc.curso_vida && <CursoVidaBadge cursoVida={esc.curso_vida} />}
                              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {esc.motivo_llamada || 'Resolución 3280'}
                              </span>
                            </div>
                            <div className="text-[10px] text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                              Motivo: {esc.failed_reason || 'no_contesta'}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-center">
                            <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 font-black text-[11px]">
                              {esc.attempt_count || 1}x
                            </span>
                          </td>
                          <td className="px-3 py-3 text-[11px] text-slate-500 whitespace-nowrap">
                            {formatShortDate(esc.last_attempt_at)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Button
                              type="button"
                              size="sm"
                              disabled={isDialing || !esc.patient_phone}
                              onClick={() => handleDialPatient(esc, esc.id)}
                              data-testid={`btn-call-escalation-${esc.id}`}
                              className="h-8 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold gap-1.5"
                            >
                              {isDialing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PhoneCall className="w-3.5 h-3.5" />}
                              Llamar
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 2: BUSCADOR DE PACIENTES PARA LLAMADA MANUAL LIBRE (SIM 29-32)    */}
        {/* ===================================================================== */}
        {activeTab === 'search' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-xl">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  data-testid="input-manual-caller-search"
                  placeholder="Buscar paciente por nombre, cédula/documento o número de teléfono..."
                  className="w-full h-10 pl-9 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-white"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyAssigned}
                  onChange={(e) => setOnlyAssigned(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Solo mis cursos asignados
              </label>
            </div>

            {searchingPatients ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                Buscando pacientes...
              </div>
            ) : patients.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No se encontraron pacientes con teléfono que coincidan con &quot;{searchQuery}&quot;.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-extrabold">Paciente</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Documento</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Teléfono</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Curso de Vida / Municipio</th>
                      <th className="px-4 py-2.5 text-right font-extrabold">Marcar por SIM {selectedPort === 'auto' ? '29–32' : selectedPort}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {patients.map((pat) => {
                      const isDialing = dialingTargetId === String(pat.patient_id);
                      return (
                        <tr key={pat.patient_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 font-extrabold text-slate-900 dark:text-white">
                            {pat.name || 'Paciente'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                            {pat.document || '—'}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {pat.phone}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {pat.curso_vida && <CursoVidaBadge cursoVida={pat.curso_vida} />}
                              <span className="text-[10.5px] text-slate-500">
                                {[pat.comuna, pat.city].filter(Boolean).join(' · ')}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Button
                              type="button"
                              size="sm"
                              disabled={isDialing}
                              onClick={() => handleDialPatient(pat, null)}
                              data-testid={`btn-manual-call-${pat.patient_id}`}
                              className="h-8 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold gap-1.5"
                            >
                              {isDialing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PhoneCall className="w-3.5 h-3.5" />}
                              Llamar
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 3: HISTORIAL DE LLAMADAS MANUALES DE ENFERMERÍA                   */}
        {/* ===================================================================== */}
        {activeTab === 'history' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
            {historyCalls.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Aún no se han registrado llamadas manuales desde los puertos SIM 29–32.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-extrabold">Fecha</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Paciente</th>
                      <th className="px-3 py-2.5 text-center font-extrabold">SIM Puerto</th>
                      <th className="px-3 py-2.5 text-center font-extrabold">Duración</th>
                      <th className="px-3 py-2.5 text-left font-extrabold">Resultado</th>
                      <th className="px-4 py-2.5 text-left font-extrabold">Notas de Enfermería</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {historyCalls.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 text-[11px] text-slate-500 whitespace-nowrap">
                          {formatShortDate(c.started_at || c.created_at)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-slate-900 dark:text-white">{c.patient_name}</div>
                          <div className="text-[10.5px] font-mono text-slate-500">{c.patient_phone}</div>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <span className="px-2 py-0.5 rounded-md bg-[#EAF2F8] text-[#1F3A5F] font-mono font-black text-[10.5px]">
                            P.{c.sim_port}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono font-bold text-slate-700 dark:text-slate-300">
                          {formatTimer(c.duration_seconds)}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                            {c.outcome || c.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 max-w-md truncate" title={c.clinical_notes || ''}>
                          {c.clinical_notes || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Layout>
  );
}
