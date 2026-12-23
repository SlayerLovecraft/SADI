// ==============================================================================
// DoctorManualCallerPage.jsx — SOFTPHONE VIRTUAL WEBRTC EN PC (SIM 29–32)
// Ubicación: Portal de Auxiliares de Enfermería (`/doctor/callers`)
// Funcionalidades 100% reales (sin teléfono físico ni apps externas):
//   1. Softphone WebRTC SIP-over-WSS directo desde el micrófono y parlantes del PC
//      hacia Asterisk 20 PJSIP -> Issabel PBX -> Gateway OpenVox GSM 3032 (SIM 29–32).
//   2. Selección en vivo del puerto SIM virtual (29, 30, 31 o 32) como línea Softphone.
//   3. Marcador libre (Dialpad) + prueba de micrófono/audio Eco (*43) + Mute + DTMF.
//   4. Buscador instantáneo de pacientes y bandeja de Sin Respuesta Res. 3280.
//   5. Registro automático de duración, resultado clínico y notas en PostgreSQL.
// ==============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet';
import { useSearchParams } from 'react-router-dom';
import Layout from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { DEFAULT_HOSPITAL_ID, OPENVOX_MANUAL_CALLER_PORTS, sanitizeUuid } from '@/lib/sadiCore';
import { manualCallerService } from '@/services/manualCallerService';
import {
  SadiWebRtcSoftphone,
  buildSimDialExtension,
  listComputerAudioDevices,
} from '@/services/webrtcSoftphoneService';
import { CursoVidaBadge } from '@/components/PatientClinicalBadges';
import {
  PhoneCall,
  PhoneOff,
  Search,
  Radio,
  UserCheck,
  AlertTriangle,
  Settings,
  RefreshCw,
  History,
  CheckCircle2,
  Clock,
  Loader2,
  Volume2,
  MicOff,
  Mic,
  Headphones,
  Wifi,
  WifiOff,
  Delete,
  X,
  Hash,
} from 'lucide-react';

const OUTCOME_OPTIONS = [
  { value: 'contactado', label: 'Contactado · Orientación realizada' },
  { value: 'cita_agendada', label: 'Cita agendada / Confirmada' },
  { value: 'no_contesta', label: 'No contestó' },
  { value: 'buzon', label: 'Buzón de voz' },
  { value: 'reprogramar', label: 'Solicita volver a llamar' },
  { value: 'numero_equivocado', label: 'Número equivocado / fuera de servicio' },
];

const DIALPAD_KEYS = [
  { digit: '1', sub: '' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*', sub: '' },
  { digit: '0', sub: '+' },
  { digit: '#', sub: '' },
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
  const [searchParams, setSearchParams] = useSearchParams();

  const doctorId = useMemo(() => sanitizeUuid(user?.doctor_id || user?.id), [user]);
  const hospitalId = useMemo(
    () => sanitizeUuid(user?.hospitalId || user?.hospital_id || user?.Hospital_ID) || DEFAULT_HOSPITAL_ID,
    [user]
  );
  const doctorDisplayName = useMemo(
    () => user?.nombre || user?.name || user?.doctor_name || 'Auxiliar de Enfermería',
    [user]
  );

  // Estado de los 4 puertos SIM Softphone (13, 30, 31, 32)
  const [ports, setPorts] = useState([]);
  const [loadingPorts, setLoadingPorts] = useState(true);
  const [activeSimPort, setActiveSimPort] = useState(13);

  // Estado del Softphone Virtual WebRTC
  const softphoneRef = useRef(null);
  const [regState, setRegState] = useState('disconnected'); // disconnected | registering | registered | error
  const [regError, setRegError] = useState('');
  const [webrtcCfg, setWebrtcCfg] = useState(null);
  const [callState, setCallState] = useState('idle'); // idle | requesting_mic | dialing | ringing | connected | ending | ended
  const [micMuted, setMicMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [showDtmfPad, setShowDtmfPad] = useState(false);

  // Dispositivos de audio del computador
  const [audioInputs, setAudioInputs] = useState([]);
  const [audioOutputs, setAudioOutputs] = useState([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedOutId, setSelectedOutId] = useState('');
  const [showAudioSettings, setShowAudioSettings] = useState(false);

  // Marcación manual libre
  const [dialInput, setDialInput] = useState('');
  const [prefilledPatient, setPrefilledPatient] = useState(null);

  // Pestañas derecha: 'unanswered_res3280' | 'search' | 'history'
  const [activeTab, setActiveTab] = useState('unanswered_res3280');

  // Buscador de pacientes
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyAssigned, setOnlyAssigned] = useState(false);
  const [patients, setPatients] = useState([]);
  const [searchingPatients, setSearchingPatients] = useState(false);

  // Bandeja de sin respuesta Res. 3280
  const [escalations, setEscalations] = useState([]);
  const [loadingEscalations, setLoadingEscalations] = useState(true);

  // Historial de llamadas manuales
  const [historyCalls, setHistoryCalls] = useState([]);

  // Metadata de la llamada activa / recién finalizada (para guardar notas)
  const [activeCallMeta, setActiveCallMeta] = useState(null);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [finishOutcome, setFinishOutcome] = useState('contactado');
  const [finishNotes, setFinishNotes] = useState('');
  const [savingFinish, setSavingFinish] = useState(false);

  // Modal de configuración de número SIM para puertos 13, 30-32
  const [showPortConfig, setShowPortConfig] = useState(false);
  const [portNumbersDraft, setPortNumbersDraft] = useState({ 13: '', 30: '', 31: '', 32: '' });
  const [savingPortNum, setSavingPortNum] = useState(null);

  const activeCallMetaRef = useRef(null);
  const liveSecondsRef = useRef(0);
  const clockTimerRef = useRef(null);

  useEffect(() => {
    activeCallMetaRef.current = activeCallMeta;
  }, [activeCallMeta]);

  useEffect(() => {
    liveSecondsRef.current = liveSeconds;
  }, [liveSeconds]);

  // Leer parámetros opcionales (?dial=...&name=...&doc=...&patientId=...) desde Pacientes
  useEffect(() => {
    const qDial = searchParams.get('dial');
    if (qDial) {
      setDialInput(qDial);
      setPrefilledPatient({
        patientId: searchParams.get('patientId') || null,
        name: searchParams.get('name') || 'Paciente',
        document: searchParams.get('doc') || '',
        phone: qDial,
      });
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const loadPorts = useCallback(async () => {
    setLoadingPorts(true);
    const res = await manualCallerService.fetchManualPorts();
    if (res.ok && Array.isArray(res.ports)) {
      setPorts(res.ports);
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

  const refreshAudioDevices = useCallback(async () => {
    const { inputs, outputs } = await listComputerAudioDevices();
    setAudioInputs(inputs);
    setAudioOutputs(outputs);
  }, []);

  // Inicializar controlador WebRTC Softphone
  const connectSoftphonePort = useCallback(async (portNumber = 13, { silent = false } = {}) => {
    if (callState === 'dialing' || callState === 'ringing' || callState === 'connected') {
      toast({
        title: 'Llamada en curso',
        description: 'Cuelga la llamada activa antes de cambiar de puerto SIM.',
        variant: 'destructive',
      });
      return;
    }

    setRegState('registering');
    setRegError('');

    const cfg = await manualCallerService.getWebRtcConfig({
      port: portNumber,
      doctorName: doctorDisplayName,
    });

    if (!cfg.ok || !cfg.wssUrl || !cfg.password) {
      setRegState('error');
      setRegError(cfg.error || 'No se pudo obtener la configuración del Softphone WebRTC.');
      if (!silent) {
        toast({
          title: 'Error de conexión Softphone',
          description: cfg.error || 'Verifica la conexión con el Núcleo SADI.',
          variant: 'destructive',
        });
      }
      return;
    }

    setWebrtcCfg(cfg);
    setActiveSimPort(Number(cfg.portNumber || portNumber));
    if (Array.isArray(cfg.ports)) setPorts(cfg.ports);

    if (!softphoneRef.current) {
      softphoneRef.current = new SadiWebRtcSoftphone({
        onEvent: (type, payload) => {
          if (type === 'registration') {
            setRegState(payload.state || 'disconnected');
            if (payload.error) setRegError(payload.error);
          } else if (type === 'micLevel') {
            setMicLevel(Number(payload.level || 0));
          } else if (type === 'mute') {
            setMicMuted(Boolean(payload.muted));
          } else if (type === 'callState') {
            setCallState(payload.state || 'idle');
            if (payload.state === 'connected') {
              setLiveSeconds(0);
              if (clockTimerRef.current) clearInterval(clockTimerRef.current);
              clockTimerRef.current = setInterval(() => {
                setLiveSeconds((s) => s + 1);
              }, 1000);
            } else if (payload.state === 'ended') {
              if (clockTimerRef.current) {
                clearInterval(clockTimerRef.current);
                clockTimerRef.current = null;
              }
              const meta = activeCallMetaRef.current;
              if (meta && !meta.isEchoTest) {
                manualCallerService
                  .releaseWebRtcPort({
                    simPort: meta.simPort,
                    callRecordId: meta.manualCallId,
                    durationSeconds: liveSecondsRef.current,
                  })
                  .then(() => {
                    loadPorts();
                    loadHistory();
                  });
              }
            }
          } else if (type === 'callRejected') {
            toast({
              title: 'Llamada no conectada',
              description: payload.message || 'No fue posible establecer la llamada.',
              variant: 'destructive',
            });
          }
        },
      });
    }

    try {
      await softphoneRef.current.connect(cfg);
      await refreshAudioDevices();
      if (!silent) {
        toast({
          title: `Softphone Virtual listo · Puerto SIM ${cfg.portNumber}`,
          description: `Línea virtual ${cfg.username} registrada por WebRTC. Puedes hablar directamente desde el micrófono de tu computador.`,
        });
      }
    } catch (err) {
      setRegState('error');
      const msg = err?.message || 'No se pudo registrar el Softphone WebRTC.';
      setRegError(msg);
      if (!silent) {
        toast({
          title: 'No se pudo conectar el Softphone',
          description: msg,
          variant: 'destructive',
        });
      }
    }
  }, [callState, doctorDisplayName, loadHistory, loadPorts, refreshAudioDevices, toast]);

  useEffect(() => {
    loadPorts();
    loadEscalations();
    loadHistory();
    refreshAudioDevices();
    connectSoftphonePort(13, { silent: true });

    return () => {
      if (clockTimerRef.current) clearInterval(clockTimerRef.current);
      if (softphoneRef.current) {
        softphoneRef.current.disconnect().catch(() => null);
        softphoneRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      runPatientSearch(searchQuery);
    }, 300);
    return () => clearTimeout(t);
  }, [searchQuery, runPatientSearch]);

  // Iniciar llamada REAL desde el micrófono del PC
  const handleStartWebRtcCall = async ({
    phone,
    patientName = 'Marcación libre',
    patientDocument = '',
    patientId = null,
    sourceEscalationId = null,
    isEchoTest = false,
  }) => {
    if (regState !== 'registered' || !softphoneRef.current) {
      toast({
        title: 'Softphone desconectado',
        description: 'Espera a que el puerto SIM quede en estado "Conectado" o haz clic en Reconectar.',
        variant: 'destructive',
      });
      return;
    }

    let dialExt = '';
    try {
      dialExt = isEchoTest ? '*43' : buildSimDialExtension(phone, activeSimPort);
    } catch (err) {
      toast({
        title: 'Número inválido',
        description: err.message,
        variant: 'destructive',
      });
      return;
    }

    if (!isEchoTest) {
      const activePortObj = ports.find((p) => Number(p.port_number) === Number(activeSimPort));
      const ownSimDigits = String(activePortObj?.caller_number || webrtcCfg?.callerNumber || '')
        .replace(/\D/g, '')
        .slice(-10);
      const targetDigits = String(dialExt || '').slice(3).replace(/\D/g, '').slice(-10);
      if (ownSimDigits && targetDigits && ownSimDigits === targetDigits) {
        toast({
          title: `No puedes llamar a la misma SIM del Puerto ${activeSimPort}`,
          description: `El número ${activePortObj?.caller_number || webrtcCfg?.callerNumber} pertenece al propio Puerto SIM ${activeSimPort}. Marca un teléfono distinto o cambia de puerto SIM.`,
          variant: 'destructive',
        });
        return;
      }
    }

    setLiveSeconds(0);
    setFinishOutcome('contactado');
    setFinishNotes('');
    setShowDtmfPad(false);

    // 1. Registrar inicio y bloquear puerto SIM en BD (excepto prueba eco *43)
    let manualCallId = null;
    if (!isEchoTest) {
      const startRes = await manualCallerService.startWebRtcCall({
        port: activeSimPort,
        patientPhone: phone,
        patientName,
        patientDocument,
        patientId,
        doctorId,
        doctorName: doctorDisplayName,
        hospitalId,
        sourceEscalationId,
      });
      if (!startRes.ok) {
        toast({
          title: 'No se pudo iniciar la llamada',
          description: startRes.error || 'Error reservando el puerto SIM.',
          variant: 'destructive',
        });
        return;
      }
      manualCallId = startRes.manualCallId || null;
      dialExt = startRes.dialTarget || dialExt;
      loadPorts();
    }

    setActiveCallMeta({
      manualCallId,
      simPort: activeSimPort,
      callerNumber: webrtcCfg?.callerNumber || null,
      patientName: isEchoTest ? 'Prueba de Micrófono y Audio (Eco *43)' : patientName,
      patientDocument,
      patientPhone: isEchoTest ? '*43' : phone,
      patientId,
      sourceEscalationId,
      isEchoTest,
      dialTarget: dialExt,
    });

    try {
      if (selectedMicId) softphoneRef.current.setInputDevice(selectedMicId);
      if (selectedOutId) await softphoneRef.current.setOutputDevice(selectedOutId);
      await softphoneRef.current.dial(dialExt);
      await refreshAudioDevices();
    } catch (err) {
      setCallState('idle');
      if (!isEchoTest) {
        await manualCallerService.releaseWebRtcPort({
          simPort: activeSimPort,
          callRecordId: manualCallId,
          durationSeconds: 0,
        });
        loadPorts();
      }
      const msg = err?.name === 'NotAllowedError'
        ? 'Permiso de micrófono denegado. Permite el acceso al micrófono en la barra de direcciones del navegador y vuelve a intentar.'
        : err?.message || 'No se pudo establecer la llamada WebRTC.';
      toast({
        title: 'Error iniciando llamada desde PC',
        description: msg,
        variant: 'destructive',
      });
    }
  };

  const handleHangup = async () => {
    if (softphoneRef.current) {
      await softphoneRef.current.hangup();
    }
    if (clockTimerRef.current) {
      clearInterval(clockTimerRef.current);
      clockTimerRef.current = null;
    }
    setCallState('ended');
  };

  const handleToggleMute = () => {
    if (!softphoneRef.current) return;
    softphoneRef.current.setMuted(!micMuted);
  };

  const handleDialpadPress = (digit) => {
    const isLive = callState === 'connected' || callState === 'ringing' || callState === 'dialing';
    if (isLive && softphoneRef.current) {
      softphoneRef.current.sendDtmf(digit);
      toast({ title: `Tono enviado: ${digit}` });
    } else {
      setDialInput((prev) => `${prev}${digit}`);
    }
  };

  const handleSaveFinishNotes = async () => {
    if (!activeCallMeta || activeCallMeta.isEchoTest) {
      setActiveCallMeta(null);
      setCallState('idle');
      return;
    }
    setSavingFinish(true);
    const res = await manualCallerService.finishCall({
      callRecordId: activeCallMeta.manualCallId,
      sourceEscalationId: activeCallMeta.sourceEscalationId,
      simPort: activeCallMeta.simPort,
      outcome: finishOutcome,
      clinicalNotes: finishNotes,
      durationSeconds: liveSeconds,
      doctorId,
    });
    setSavingFinish(false);
    if (res.ok) {
      toast({
        title: 'Gestión clínica registrada',
        description: `Puerto SIM ${activeCallMeta.simPort} libre y resultado guardado en SADI.`,
      });
      setActiveCallMeta(null);
      setCallState('idle');
      setFinishNotes('');
      setLiveSeconds(0);
      loadPorts();
      loadEscalations();
      loadHistory();
    } else {
      toast({
        title: 'No se pudo guardar el cierre',
        description: res.error || 'Intenta nuevamente.',
        variant: 'destructive',
      });
    }
  };

  const handleSavePortNumber = async (portNumber) => {
    const rawNum = String(portNumbersDraft[portNumber] || '').trim();
    if (!rawNum) {
      toast({ title: 'Número vacío', description: 'Ingresa el número celular de la SIM.', variant: 'destructive' });
      return;
    }
    setSavingPortNum(portNumber);
    const res = await manualCallerService.configureManualPort({
      portNumber,
      callerNumber: rawNum,
      registerInVapi: false,
    });
    setSavingPortNum(null);
    if (res.ok) {
      toast({
        title: `Puerto SIM ${portNumber} actualizado`,
        description: `Número registrado: ${res.callerNumber}`,
      });
      await loadPorts();
    } else {
      toast({ title: 'Error guardando puerto', description: res.error, variant: 'destructive' });
    }
  };

  const isInCall = callState === 'requesting_mic' || callState === 'dialing' || callState === 'ringing' || callState === 'connected' || callState === 'ending';

  const statusMeta = useMemo(() => {
    if (callState === 'requesting_mic') return { label: 'Solicitando micrófono del PC...', cls: 'bg-amber-500 text-white' };
    if (callState === 'dialing') return { label: `Marcando por SIM ${activeSimPort}...`, cls: 'bg-blue-600 text-white animate-pulse' };
    if (callState === 'ringing') return { label: `Timbrando por SIM ${activeSimPort}...`, cls: 'bg-indigo-600 text-white animate-pulse' };
    if (callState === 'connected') return { label: 'En conversación (Micrófono activo)', cls: 'bg-emerald-600 text-white' };
    if (callState === 'ending') return { label: 'Finalizando llamada...', cls: 'bg-slate-600 text-white' };
    if (callState === 'ended') return { label: 'Llamada finalizada', cls: 'bg-slate-700 text-white' };
    return { label: 'Listo para llamar', cls: 'bg-slate-200 text-slate-700' };
  }, [callState, activeSimPort]);

  return (
    <Layout>
      <Helmet>
        <title>Teléfono Virtual desde PC - SADI</title>
      </Helmet>

      <div className="space-y-6">
        {/* ================================================================= */}
        {/* CABECERA SOFTPHONE VIRTUAL WEBRTC (MICRÓFONO DEL COMPUTADOR)      */}
        {/* ================================================================= */}
        <div className="rounded-3xl bg-gradient-to-r from-[#0F2744] via-[#154266] to-[#0E6D7D] text-white p-6 shadow-md">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-white/15 border border-white/20">
                  <Headphones className="w-3.5 h-3.5 text-cyan-200" />
                  SOFTPHONE VIRTUAL WEBRTC · SIN TELÉFONO FÍSICO
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                    regState === 'registered'
                      ? 'bg-emerald-500/25 text-emerald-100 border border-emerald-400/50'
                      : regState === 'registering'
                        ? 'bg-amber-500/25 text-amber-100 border border-amber-400/50'
                        : 'bg-rose-500/25 text-rose-100 border border-rose-400/50'
                  }`}
                >
                  {regState === 'registered' ? (
                    <>
                      <Wifi className="w-3.5 h-3.5 text-emerald-300" />
                      Conectado · SIM {activeSimPort} ({webrtcCfg?.username || `caller${activeSimPort}`})
                    </>
                  ) : regState === 'registering' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Registrando puerto SIM {activeSimPort}...
                    </>
                  ) : (
                    <>
                      <WifiOff className="w-3.5 h-3.5 text-rose-300" />
                      Desconectado
                    </>
                  )}
                </span>
              </div>
              <h1 className="text-2xl font-black tracking-tight">
                Teléfono de Auxiliares de Enfermería
              </h1>
              <p className="text-xs sm:text-sm text-sky-100/90 max-w-2xl">
                Habla directamente con tus pacientes desde el <strong>micrófono y parlantes de tu computador</strong> a través del sistema de telefonía integrada SADI.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={regState !== 'registered' || isInCall}
                onClick={() => handleStartWebRtcCall({ phone: '*43', isEchoTest: true })}
                className="bg-emerald-500/20 hover:bg-emerald-500/30 text-white border-emerald-300/40 rounded-xl text-xs font-bold gap-1.5"
              >
                <Mic className="w-3.5 h-3.5" />
                Probar Micrófono (Eco)
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowAudioSettings((v) => !v)}
                className="bg-white/10 hover:bg-white/20 text-white border-white/25 rounded-xl text-xs font-bold gap-1.5"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Audio PC
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowPortConfig(true)}
                className="bg-white/10 hover:bg-white/20 text-white border-white/25 rounded-xl text-xs font-bold gap-1.5"
              >
                <Settings className="w-3.5 h-3.5" />
                SIMs 13, 30–32
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isInCall}
                onClick={() => {
                  loadPorts();
                  connectSoftphonePort(activeSimPort);
                }}
                className="bg-white/10 hover:bg-white/20 text-white border-white/25 rounded-xl text-xs font-bold gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reconectar
              </Button>
            </div>
          </div>

          {regError && regState === 'error' && (
            <div className="mt-4 p-3 rounded-2xl bg-rose-500/20 border border-rose-300/40 text-xs text-rose-100 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-200" />
              <span>{regError}</span>
            </div>
          )}

          {/* Panel desplegable de micrófono y parlantes del computador */}
          {showAudioSettings && (
            <div className="mt-4 p-4 rounded-2xl bg-slate-950/35 border border-white/15 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-cyan-200 mb-1">
                  Micrófono del Computador
                </label>
                <select
                  value={selectedMicId}
                  onChange={(e) => {
                    setSelectedMicId(e.target.value);
                    softphoneRef.current?.setInputDevice(e.target.value);
                  }}
                  className="w-full rounded-xl bg-white/10 border border-white/20 px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="" className="text-slate-900">Micrófono predeterminado del sistema</option>
                  {audioInputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId} className="text-slate-900">
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-cyan-200 mb-1">
                  Parlantes / Diadema de Salida
                </label>
                <select
                  value={selectedOutId}
                  onChange={(e) => {
                    setSelectedOutId(e.target.value);
                    softphoneRef.current?.setOutputDevice(e.target.value);
                  }}
                  className="w-full rounded-xl bg-white/10 border border-white/20 px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="" className="text-slate-900">Salida predeterminada del sistema</option>
                  {audioOutputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId} className="text-slate-900">
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* ================================================================= */}
        {/* SELECTOR DE LOS 4 PUERTOS SIM VIRTUALES (13, 30, 31, 32)          */}
        {/* ================================================================= */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {(ports.length > 0 ? ports : OPENVOX_MANUAL_CALLER_PORTS.map((n) => ({ port_number: n, label: `Puerto ${n}`, busy: false }))).map((p) => {
            const pNum = Number(p.port_number);
            const isSelected = activeSimPort === pNum;
            const isBusyOther = Boolean(p.busy) && !(isSelected && isInCall);
            return (
              <button
                key={pNum}
                type="button"
                disabled={isInCall || isBusyOther}
                onClick={() => connectSoftphonePort(pNum)}
                className={`text-left rounded-2xl p-4 border-2 transition-all ${
                  isSelected
                    ? 'bg-blue-50/90 dark:bg-blue-950/40 border-blue-600 shadow-md'
                    : isBusyOther
                      ? 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-300 opacity-75 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-blue-400 hover:shadow-sm'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="inline-flex items-center gap-1.5 font-black text-sm text-slate-900 dark:text-white">
                    <Radio className={`w-4 h-4 ${isSelected && regState === 'registered' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    Puerto SIM {pNum}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                      isSelected && regState === 'registered'
                        ? 'bg-emerald-600 text-white'
                        : isBusyOther
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {isSelected && regState === 'registered'
                      ? 'ACTIVO EN PC'
                      : isBusyOther
                        ? 'EN USO'
                        : 'LIBRE'}
                  </span>
                </div>
                <p className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {p.caller_number || `SIM Puerto ${pNum} (prefijo 9${pNum})`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
                  {isBusyOther
                    ? `En llamada: ${p.active_doctor_name || 'Otro auxiliar'}`
                    : isSelected
                      ? `Softphone virtual caller${pNum} seleccionado`
                      : `Clic para usar SIM ${pNum} en tu PC`}
                </p>
              </button>
            );
          })}
        </div>

        {/* ================================================================= */}
        {/* CONSOLA PRINCIPAL: SOFTPHONE PC (IZQ) + PACIENTES Y COLA (DER)    */}
        {/* ================================================================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* IZQUIERDA (5 cols): Softphone Virtual PC + Dialpad + Llamada en Vivo */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Headphones className="w-4 h-4 text-cyan-300" />
                <span className="font-extrabold text-sm">Softphone Virtual · SIM {activeSimPort}</span>
              </div>
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${statusMeta.cls}`}>
                {statusMeta.label}
              </span>
            </div>

            <div className="p-5 space-y-4">
              {/* BLOQUE LLAMADA ACTIVA O CIERRE PENDIENTE */}
              {activeCallMeta && (isInCall || callState === 'ended') ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-center space-y-1.5">
                    <p className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                      {activeCallMeta.isEchoTest ? 'Prueba de Audio' : `Línea Directa · Puerto SIM ${activeCallMeta.simPort}`}
                    </p>
                    <h3 className="text-lg font-black text-slate-900 dark:text-white">
                      {activeCallMeta.patientName}
                    </h3>
                    <p className="font-mono text-sm font-semibold text-slate-600 dark:text-slate-300">
                      {activeCallMeta.patientPhone}
                    </p>
                    <div className="text-3xl font-black font-mono text-emerald-600 dark:text-emerald-400 pt-1">
                      {formatTimer(liveSeconds)}
                    </div>

                    {/* Medidor de voz del micrófono del computador */}
                    {isInCall && (
                      <div className="pt-2 space-y-1">
                        <div className="flex items-center justify-between text-[10px] font-bold text-slate-500">
                          <span className="inline-flex items-center gap-1">
                            {micMuted ? <MicOff className="w-3 h-3 text-rose-500" /> : <Mic className="w-3 h-3 text-emerald-600" />}
                            {micMuted ? 'Micrófono silenciado' : 'Nivel de tu micrófono'}
                          </span>
                          <span>{micLevel}%</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-75 ${micMuted ? 'bg-rose-400' : 'bg-emerald-500'}`}
                            style={{ width: `${Math.max(micLevel > 0 ? 5 : 0, micLevel)}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Controles de llamada activa */}
                  {isInCall && (
                    <div className="grid grid-cols-3 gap-2.5">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleToggleMute}
                        className={`rounded-2xl py-5 flex flex-col items-center gap-1 h-auto text-xs font-bold ${
                          micMuted
                            ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300'
                            : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                        }`}
                      >
                        {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                        {micMuted ? 'Activar Mic' : 'Silenciar'}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setShowDtmfPad((v) => !v)}
                        className={`rounded-2xl py-5 flex flex-col items-center gap-1 h-auto text-xs font-bold ${
                          showDtmfPad
                            ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300'
                            : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                        }`}
                      >
                        <Hash className="w-5 h-5" />
                        Teclado
                      </Button>

                      <Button
                        type="button"
                        onClick={handleHangup}
                        className="rounded-2xl py-5 flex flex-col items-center gap-1 h-auto text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white"
                      >
                        <PhoneOff className="w-5 h-5" />
                        Colgar
                      </Button>
                    </div>
                  )}

                  {/* Teclado DTMF durante llamada */}
                  {isInCall && showDtmfPad && (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {DIALPAD_KEYS.map((k) => (
                        <button
                          key={k.digit}
                          type="button"
                          onClick={() => handleDialpadPress(k.digit)}
                          className="py-2.5 rounded-xl bg-slate-100 hover:bg-blue-100 dark:bg-slate-800 dark:hover:bg-slate-700 font-black text-sm text-slate-900 dark:text-white transition-colors"
                        >
                          {k.digit}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Formulario de cierre / notas al colgar */}
                  {!isInCall && (
                    <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                      {activeCallMeta.isEchoTest ? (
                        <Button
                          type="button"
                          onClick={() => {
                            setActiveCallMeta(null);
                            setCallState('idle');
                          }}
                          className="w-full rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold"
                        >
                          Volver al Marcador
                        </Button>
                      ) : (
                        <>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                              Resultado de la llamada
                            </label>
                            <select
                              value={finishOutcome}
                              onChange={(e) => setFinishOutcome(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs font-semibold"
                            >
                              {OUTCOME_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                              Notas clínicas / seguimiento
                            </label>
                            <textarea
                              rows={3}
                              value={finishNotes}
                              onChange={(e) => setFinishNotes(e.target.value)}
                              placeholder="Escribe acuerdos, fecha de cita u observaciones del contacto..."
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-xs"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              disabled={savingFinish}
                              onClick={handleSaveFinishNotes}
                              className="flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5"
                            >
                              {savingFinish ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                              Guardar Gestión y Liberar
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => {
                                setActiveCallMeta(null);
                                setCallState('idle');
                              }}
                              className="rounded-xl text-xs"
                            >
                              Omitir
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                /* MARCADOR LIBRE DEL COMPUTADOR (DIALPAD) */
                <div className="space-y-4">
                  {prefilledPatient && (
                    <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold uppercase text-blue-600 block">Paciente seleccionado</span>
                        <span className="font-extrabold text-slate-900 dark:text-white truncate block">
                          {prefilledPatient.name} {prefilledPatient.document ? `(CC ${prefilledPatient.document})` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setPrefilledPatient(null);
                          setDialInput('');
                        }}
                        className="p-1 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  <div className="relative">
                    <input
                      type="tel"
                      value={dialInput}
                      onChange={(e) => setDialInput(e.target.value)}
                      placeholder="Ej. 3232052148 o +573232052148"
                      className="w-full text-center font-mono text-xl font-black tracking-wider py-3.5 pl-4 pr-11 rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:border-blue-500 focus:outline-none"
                    />
                    {dialInput && (
                      <button
                        type="button"
                        onClick={() => setDialInput((p) => p.slice(0, -1))}
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
                        title="Borrar último dígito"
                      >
                        <Delete className="w-5 h-5" />
                      </button>
                    )}
                  </div>

                  {/* Teclado numérico */}
                  <div className="grid grid-cols-3 gap-2">
                    {DIALPAD_KEYS.map((k) => (
                      <button
                        key={k.digit}
                        type="button"
                        onClick={() => handleDialpadPress(k.digit)}
                        className="py-2.5 rounded-2xl bg-slate-100 hover:bg-blue-50 active:scale-95 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200/80 dark:border-slate-700 transition-all flex flex-col items-center justify-center"
                      >
                        <span className="text-base font-black text-slate-900 dark:text-white leading-none">{k.digit}</span>
                        {k.sub && <span className="text-[9px] font-bold text-slate-400 mt-0.5">{k.sub}</span>}
                      </button>
                    ))}
                  </div>

                  <Button
                    type="button"
                    disabled={!dialInput.trim() || regState !== 'registered'}
                    onClick={() =>
                      handleStartWebRtcCall({
                        phone: dialInput,
                        patientName: prefilledPatient?.name || `Marcación libre (${dialInput})`,
                        patientDocument: prefilledPatient?.document || '',
                        patientId: prefilledPatient?.patientId || null,
                      })
                    }
                    className="w-full py-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow-md gap-2"
                  >
                    <PhoneCall className="w-5 h-5" />
                    Llamar desde mi PC
                  </Button>

                  <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                    Conexión de voz directa cifrada desde el micrófono de tu computador a través de SADI.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* DERECHA (7 cols): Bandeja Sin Respuesta Res. 3280 + Buscador + Historial */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            {/* Pestañas */}
            <div className="p-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('unanswered_res3280')}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 ${
                  activeTab === 'unanswered_res3280'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Sin Respuesta Res. 3280
                <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-black/15">
                  {escalations.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('search')}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 ${
                  activeTab === 'search'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
                Buscar Paciente
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 ${
                  activeTab === 'history'
                    ? 'bg-slate-900 dark:bg-cyan-600 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                Historial ({historyCalls.length})
              </button>
            </div>

            <div className="p-4">
              {/* TAB 1: SIN RESPUESTA RES. 3280 */}
              {activeTab === 'unanswered_res3280' && (
                <div className="space-y-3">
                  {loadingEscalations ? (
                    <div className="py-12 text-center text-slate-400">
                      <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
                      <span className="text-xs font-semibold">Cargando pacientes pendientes...</span>
                    </div>
                  ) : escalations.length === 0 ? (
                    <div className="py-12 text-center space-y-2">
                      <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                      <p className="text-sm font-bold text-slate-800 dark:text-white">
                        No hay pacientes sin respuesta de Res. 3280 pendientes
                      </p>
                      <p className="text-xs text-slate-500">
                        Usa la pestaña <strong>Buscar Paciente</strong> o el <strong>Marcador libre</strong> para llamar a cualquier paciente desde tu PC.
                      </p>
                    </div>
                  ) : (
                    escalations.map((esc) => (
                      <div
                        key={esc.id}
                        className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                              {esc.patient_name}
                            </span>
                            <CursoVidaBadge patient={{ curso_vida: esc.curso_vida }} />
                          </div>
                          <p className="text-xs font-mono text-slate-600 dark:text-slate-300">
                            CC {esc.patient_document || 'N/A'} · {esc.patient_phone || 'Sin teléfono'}
                          </p>
                          <p className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold">
                            {esc.motivo_llamada || 'Demanda Inducida Res. 3280'} · {esc.attempt_count || 1} intento(s) sin respuesta
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={!esc.patient_phone || isInCall || regState !== 'registered'}
                          onClick={() =>
                            handleStartWebRtcCall({
                              phone: esc.patient_phone,
                              patientName: esc.patient_name,
                              patientDocument: esc.patient_document,
                              patientId: esc.patient_id,
                              sourceEscalationId: esc.id,
                            })
                          }
                          className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl gap-1.5 shrink-0"
                        >
                          <PhoneCall className="w-3.5 h-3.5" />
                          Llamar PC (SIM {activeSimPort})
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* TAB 2: BUSCADOR DE PACIENTES */}
              {activeTab === 'search' && (
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Buscar por nombre, cédula o teléfono..."
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs"
                      />
                    </div>
                    <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={onlyAssigned}
                        onChange={(e) => setOnlyAssigned(e.target.checked)}
                        className="rounded text-blue-600"
                      />
                      Solo mi curso
                    </label>
                  </div>

                  {searchingPatients ? (
                    <div className="py-10 text-center text-slate-400">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1 text-blue-600" />
                      <span className="text-xs">Buscando en el censo SADI...</span>
                    </div>
                  ) : patients.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-500">
                      No se encontraron pacientes con ese criterio.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[460px] overflow-y-auto">
                      {patients.map((p) => {
                        const phone = p.phone || p.telefono || '';
                        const name = p.name || p.nombre || 'Paciente';
                        const doc = p.document || p.documento || p.cc || '';
                        return (
                          <div key={p.patient_id || p.id} className="py-2.5 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-xs text-slate-900 dark:text-white truncate">{name}</span>
                                <CursoVidaBadge patient={p} />
                              </div>
                              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                {p.tipo_documento || 'CC'} {doc} · {phone || 'Sin teléfono'}
                              </p>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              disabled={!phone || isInCall || regState !== 'registered'}
                              onClick={() =>
                                handleStartWebRtcCall({
                                  phone,
                                  patientName: name,
                                  patientDocument: doc,
                                  patientId: p.patient_id || p.id,
                                })
                              }
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] rounded-xl gap-1 shrink-0"
                            >
                              <PhoneCall className="w-3.5 h-3.5" />
                              Llamar PC
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: HISTORIAL */}
              {activeTab === 'history' && (
                <div className="space-y-2.5 max-h-[480px] overflow-y-auto">
                  {historyCalls.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-500">
                      Aún no hay llamadas manuales registradas.
                    </div>
                  ) : (
                    historyCalls.map((call) => (
                      <div
                        key={call.id}
                        className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-slate-900 dark:text-white">
                            {call.patient_name || 'Paciente'}
                          </span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300">
                            SIM {call.sim_port || '—'} · {formatTimer(call.duration_seconds || 0)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span className="font-mono">{call.patient_phone}</span>
                          <span>{formatShortDate(call.started_at || call.created_at)}</span>
                        </div>
                        {(call.outcome || call.clinical_notes) && (
                          <p className="text-[11px] text-slate-700 dark:text-slate-300 pt-1">
                            <strong>{call.outcome || 'Registrada'}:</strong> {call.clinical_notes || 'Sin observaciones'}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* MODAL CONFIGURACIÓN DE NÚMEROS SIM 13, 30–32 */}
      {showPortConfig && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowPortConfig(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-2xl w-full max-w-lg p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  Líneas de Salida del Teléfono Virtual
                </h3>
                <p className="text-xs text-slate-500">
                  Administra los números de salida asignados a las líneas de atención de enfermería.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPortConfig(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              {OPENVOX_MANUAL_CALLER_PORTS.map((pNum) => (
                <div key={pNum} className="flex items-center gap-2">
                  <span className="w-24 text-xs font-extrabold text-slate-700 dark:text-slate-200 shrink-0">
                    Puerto {pNum}
                  </span>
                  <input
                    type="tel"
                    value={portNumbersDraft[pNum] || ''}
                    onChange={(e) => setPortNumbersDraft((prev) => ({ ...prev, [pNum]: e.target.value }))}
                    placeholder="+573XXXXXXXXX"
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-xs font-mono"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingPortNum === pNum}
                    onClick={() => handleSavePortNumber(pNum)}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl"
                  >
                    {savingPortNum === pNum ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Guardar'}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
