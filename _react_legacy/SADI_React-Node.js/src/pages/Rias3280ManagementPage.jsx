import React, { useState, useEffect, useMemo } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { useAuth } from '@/contexts/AuthContext';
import {
  getAllowedCursoKeysForUser,
  canonicalizeCursoKey,
  formatCursosVidaLabel,
  isMinorCursoVidaABC,
  getTimeOfDayGreeting,
  buildMinorAcudienteOpening,
  patientBelongsToCurso,
  VACUNACIONES_ALLOWED_CHANNELS,
} from '@/services/cursoVidaConfig';
import { isPatientAssignedToDoctor } from '@/pages/doctor/doctorUtils';
import { 
  ShieldCheck, Send, PhoneCall, MessageSquare, Mail, Users, 
  Sparkles, CheckCircle2, Calendar, FileText, ArrowRight, HeartPulse,
  Filter, Search, User, Baby, Activity, BookOpen, Stethoscope,
  Clock, CheckCircle, AlertCircle, Eye, PhoneForwarded, History,
  FileCheck2, Check, ListOrdered, Syringe
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { telemonitoringService } from '@/services/telemonitoringService';
import { patientService } from '@/services/patientService';
import { staffService } from '@/services/staffService';
import { CURSOS_DE_VIDA_3280, PROGRAMAS_Y_TAMIZAJES_3280 } from '@/services/rias3280Catalog';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import { campaignDispatchService } from '@/services/campaignDispatchService';
import { CHANNEL_AVAILABILITY } from '@/lib/sadiCore';
import LiveCallButton, { useDailyCallQuota, DailyQuotaBadge } from '@/components/LiveCallButton';
import { roadmapService } from '@/services/roadmapService';
import MonthlyInteractionsListTable from '@/components/MonthlyInteractionsListTable';
import PaiVaccinationPanel from '@/components/PaiVaccinationPanel';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';

export default function Rias3280ManagementPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const doctorAccess = useMemo(() => getAllowedCursoKeysForUser(user), [user]);
  const canViewPaiConsole = !doctorAccess.restricted || doctorAccess.hasVacunaciones;

  // Tab activa en Demanda Res. 3280 (si es la enfermera exclusiva PAI, abre directo en Vacunaciones PAI)
  const [activeTab, setActiveTab] = useState(() =>
    doctorAccess.isVacunacionesOnly ? 'vacunaciones_pai' : 'lista_mensual'
  ); // 'lista_mensual' | 'vacunaciones_pai' | 'disparo_individual' | 'logs'
  
  const [patients, setPatients] = useState([]);
  const [patientSearchQuery, setPatientSearchQuery] = useState('');
  const [debouncedPatientQuery, setDebouncedPatientQuery] = useState('');
  const [realCohortTotal, setRealCohortTotal] = useState(0);
  const [selectedCourseFilter, setSelectedCourseFilter] = useState('todos');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedProgram, setSelectedProgram] = useState(PROGRAMAS_Y_TAMIZAJES_3280[0]);
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [selectedChannel, setSelectedChannel] = useState('call_ia');
  const [sending, setSending] = useState(false);
  const dailyQuota = useDailyCallQuota(user?.hospitalId || user?.hospital_id || null);

  // LOGs de llamadas individuales
  const [callLogs, setCallLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [selectedLogForModal, setSelectedLogForModal] = useState(null);
  const [showLogModal, setShowLogModal] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedPatientQuery(patientSearchQuery), 300);
    return () => clearTimeout(t);
  }, [patientSearchQuery]);

  useEffect(() => {
    async function init() {
      const statsPromise = staffService.getAssignmentStats(user?.hospitalId).catch(() => null);
      let list = [];
      if (doctorAccess.restricted) {
        const docRes = await staffService.getAssignedPatientsPaginated({
          doctorId: user?.doctor_id || user?.id,
          cursos: doctorAccess.keys,
          hospitalId: user?.hospitalId,
          search: debouncedPatientQuery,
          mode: 'scope',
          page: 1,
          pageSize: 200,
        }).catch(() => ({ data: [], totalCount: 0 }));
        list = docRes?.data || [];
      } else {
        const pageRes = await patientService.getPaginated({
          hospitalId: user?.hospitalId || null,
          search: debouncedPatientQuery,
          page: 1,
          pageSize: 200,
        }).catch(() => ({ data: [], totalCount: 0 }));
        list = (pageRes?.data || []).map((p) => ({
          ...p,
          id: p.patient_id || p.id,
          nombre: p.nombre || p.name,
          documento: p.cc || p.documento || p.document,
          tipo_documento: p.tipo_documento || 'CC',
          telefono: p.telefono || p.phone,
          fecha_nacimiento: p.fechaNacimiento || p.birthdate,
          curso_vida: p.curso_vida_key || p.curso_vida || 'adultez',
        }));
      }
      const statsRes = await statsPromise;
      if (statsRes?.success) {
        if (!doctorAccess.restricted || doctorAccess.keys.includes('vacunaciones')) {
          setRealCohortTotal(Number(statsRes.totalPatients || list.length));
        } else {
          const sum = doctorAccess.keys.reduce((acc, k) => acc + Number(statsRes.byCurso?.[k] || 0), 0);
          setRealCohortTotal(Math.min(sum, Number(statsRes.totalPatients || sum)));
        }
      } else {
        setRealCohortTotal(list.length);
      }
      setPatients(list);
      if (list.length > 0 && !selectedPatient) {
        setSelectedPatient(list[0]);
      } else if (debouncedPatientQuery && list.length > 0) {
        setSelectedPatient(list[0]);
      }
      if (!debouncedPatientQuery) loadLogs();
    }
    init();
  }, [user, debouncedPatientQuery]);

  const loadLogs = async () => {
    setLoadingLogs(true);
    try {
      const today = new Date();
      const logs = await roadmapService.getIndividualCallsRoadmap(null, today.getFullYear(), today.getMonth() + 1);
      setCallLogs(logs);
    } catch (e) {
      console.warn('Error cargando logs:', e);
    } finally {
      setLoadingLogs(false);
    }
  };

  const isVacunacionesProgram = useMemo(() => {
    if (!selectedProgram) return false;
    return (
      canonicalizeCursoKey(selectedProgram.curso_vida) === 'vacunaciones' ||
      (Array.isArray(selectedProgram.canales_permitidos) &&
        selectedProgram.canales_permitidos.every((c) => VACUNACIONES_ALLOWED_CHANNELS.includes(c)))
    );
  }, [selectedProgram]);

  // Cambiar canal sugerido al cambiar de programa (Vacunaciones SIEMPRE SMS o Correo Electrónico)
  useEffect(() => {
    if (!selectedProgram) return;
    const isVac =
      canonicalizeCursoKey(selectedProgram.curso_vida) === 'vacunaciones' ||
      (Array.isArray(selectedProgram.canales_permitidos) && !selectedProgram.canales_permitidos.includes('call_ia'));
    if (isVac) {
      setSelectedChannel((prev) => (prev === 'email' ? 'email' : 'sms'));
      return;
    }
    const rec = selectedProgram.canal_recomendado || 'call_ia';
    setSelectedChannel(rec === 'whatsapp' && !CHANNEL_AVAILABILITY.whatsapp ? 'call_ia' : rec);
  }, [selectedProgram]);

  // Población, Cursos, Programas y LOGs restringidos por Cursos de Vida asignados al doctor
  const visiblePatients = useMemo(() => {
    if (!doctorAccess.restricted) return patients;
    if (doctorAccess.keys.length === 0) return [];
    return patients.filter(p => isPatientAssignedToDoctor(p, user));
  }, [patients, doctorAccess, user]);

  const visibleCursos = useMemo(() => {
    if (!doctorAccess.restricted) return CURSOS_DE_VIDA_3280;
    if (doctorAccess.keys.length === 0) return [];
    return CURSOS_DE_VIDA_3280.filter(curso => {
      const cKey = canonicalizeCursoKey(curso.id);
      return cKey && doctorAccess.keySet.has(cKey);
    });
  }, [doctorAccess]);

  const visibleAllPrograms = useMemo(() => {
    if (!doctorAccess.restricted) return PROGRAMAS_Y_TAMIZAJES_3280;
    if (doctorAccess.keys.length === 0) return [];
    return PROGRAMAS_Y_TAMIZAJES_3280.filter(prog => {
      const pKey = canonicalizeCursoKey(prog.curso_vida);
      return pKey && doctorAccess.keySet.has(pKey);
    });
  }, [doctorAccess]);

  const visibleCallLogs = useMemo(() => {
    if (!doctorAccess.restricted) return callLogs;
    if (doctorAccess.keys.length === 0) return [];
    const allowedIds = new Set(visiblePatients.map(p => String(p.id || p.patient_id)));
    const allowedDocs = new Set(visiblePatients.map(p => String(p.documento || p.document || '').trim()).filter(Boolean));
    return callLogs.filter(log => {
      const cKey = canonicalizeCursoKey(log.curso_vida);
      if (cKey && doctorAccess.keySet.has(cKey)) return true;
      if (log.patient_id && allowedIds.has(String(log.patient_id))) return true;
      if (log.documento && allowedDocs.has(String(log.documento).trim())) return true;
      return false;
    });
  }, [callLogs, doctorAccess, visiblePatients]);

  // Mantener selecciones activas dentro del subconjunto permitido
  useEffect(() => {
    if (!doctorAccess.restricted) return;
    if (visibleAllPrograms.length === 0) {
      setSelectedProgram(null);
    } else if (!selectedProgram || !visibleAllPrograms.some(p => p.id === selectedProgram.id)) {
      setSelectedProgram(visibleAllPrograms[0]);
    }
    if (visiblePatients.length === 0) {
      setSelectedPatient(null);
    } else if (!selectedPatient || !visiblePatients.some(p => p.id === selectedPatient.id)) {
      setSelectedPatient(visiblePatients[0]);
    }
  }, [doctorAccess.restricted, visibleAllPrograms, visiblePatients, selectedProgram, selectedPatient]);

  // Si cambia el programa y hay pacientes, sugerir uno del curso de vida del programa (soporta multi-curso RIAMP y Vacunaciones)
  useEffect(() => {
    if (!selectedProgram || visiblePatients.length === 0) return;
    if (canonicalizeCursoKey(selectedProgram.curso_vida) === 'vacunaciones') {
      if (!selectedPatient) setSelectedPatient(visiblePatients[0]);
      return;
    }
    const match = visiblePatients.find((p) => patientBelongsToCurso(p, selectedProgram.curso_vida));
    if (match) {
      setSelectedPatient(match);
    }
  }, [selectedProgram, visiblePatients]);

  // Filtrado de programas
  const filteredPrograms = visibleAllPrograms.filter(p => {
    const matchesCourse = selectedCourseFilter === 'todos' || p.curso_vida === selectedCourseFilter;
    const matchesSearch = p.nombre.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.descripcion.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.profesional.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.id.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesCourse && matchesSearch;
  });

  // Reemplazo dinámico de variables para el paciente seleccionado
  const compileDynamicScript = () => {
    if (!selectedProgram) return '';
    const name = selectedPatient?.nombre || 'Paciente';
    const rawFn = selectedPatient?.fecha_nacimiento || selectedPatient?.birthdate;
    const parsedFn = rawFn ? new Date(rawFn) : null;
    const age = parsedFn && !isNaN(parsedFn.getTime()) ? (new Date().getFullYear() - parsedFn.getFullYear()) : 'su';
    const sem = selectedPatient?.semana_gestacional || '28';

    const compiledBody = selectedProgram.guion_ia_base
      .replace(/{paciente}/g, name)
      .replace(/{edad}/g, `${age}`)
      .replace(/{semana_gestacional}/g, `${sem}`);

    const isMinorABC = isMinorCursoVidaABC(
      selectedPatient
        ? { ...selectedPatient, curso_vida: selectedPatient.curso_vida || selectedProgram.curso_vida }
        : selectedProgram.curso_vida
    );
    if (isMinorABC) {
      return `${buildMinorAcudienteOpening(name)} ${compiledBody}`;
    }
    return compiledBody;
  };

  const handleDispatch = async () => {
    if (!selectedPatient) {
      toast({
        title: "Selecciona un paciente",
        description: "Debes seleccionar un paciente de la lista para emitir la atención.",
        variant: "destructive"
      });
      return;
    }
    if (doctorAccess.restricted && (!selectedProgram || !isPatientAssignedToDoctor(selectedPatient, user))) {
      toast({
        title: "Acceso Restringido",
        description: "Solo puedes emitir atenciones para pacientes dentro de tus Cursos de Vida asignados.",
        variant: "destructive"
      });
      return;
    }
    if (user?.role === 'doctor' && user?.solo_lectura && !user?.puede_lanzar_llamadas) {
      toast({
        title: "🔒 Permiso Restringido por el Hospital",
        description: "Su usuario tiene permisos de 'Solo Lectura'. No está autorizada para emitir llamadas salientes.",
        variant: "destructive"
      });
      return;
    }

    const patientCallPayload = {
      patientId: selectedPatient.id,
      hospitalId: user?.hospitalId || user?.hospital_id || null,
      doctorId: user?.doctor_id || null,
      nombre: selectedPatient.nombre,
      cedula: selectedPatient.documento,
      programa: selectedProgram.nombre,
      programa3280: selectedProgram.nombre,
      motivoLlamada: `${selectedProgram.id} - ${selectedProgram.nombre}`,
      hitoClinico: selectedProgram.descripcion,
      cursoVida: selectedPatient.curso_vida || selectedProgram.curso_vida,
      curso_vida: selectedPatient.curso_vida || selectedProgram.curso_vida,
      birthdate: selectedPatient.fecha_nacimiento || selectedPatient.birthdate || null,
      direccion: selectedPatient.direccion || 'Santiago de Cali, Valle del Cauca'
    };

    // Vacunaciones (PAI): siempre recordatorio por SMS o Correo Electrónico (nunca llamada)
    if (isVacunacionesProgram && selectedChannel === 'call_ia') {
      toast({
        title: 'Canal exclusivo de Vacunaciones (PAI)',
        description: 'Las atenciones de Vacunaciones se envían siempre por SMS o Correo Electrónico como recordatorio.',
        variant: 'destructive',
      });
      setSelectedChannel('sms');
      return;
    }

    // Llamada real por voz (Puerto 13) con máquina de estados completa y descuento exacto en cupo de 500/día
    if (selectedChannel === 'call_ia') {
      await liveCallLifecycleService.executeLiveCall({
        targetKey: selectedPatient.id,
        phoneNumber: selectedPatient.telefono,
        patientData: patientCallPayload,
        onSuccess: async (res) => {
          try {
            await roadmapService.registerIndividualCall({
              patientId: selectedPatient.id,
              pacienteNombre: selectedPatient.nombre,
              documento: selectedPatient.documento,
              telefono: selectedPatient.telefono,
              canal: 'Llamada Saliente IA',
              motivoContacto: `${selectedProgram.id} - ${selectedProgram.nombre}`,
              resultado: 'Efectiva',
              duracionSegundos: res.durationSeconds || 1,
              aceptoCita: true,
              resumenClinico: res.summary || `Paciente ${selectedPatient.nombre} contactado exitosamente para ${selectedProgram.nombre} (Resolución 3280).`,
              transcripcion: res.transcript || `Llamada completada (${res.durationSeconds || 1}s). Guión aplicado: ${compileDynamicScript()}`
            });
            await loadLogs();
          } catch (logErr) {
            console.warn('No se pudo actualizar historial local de LOGs:', logErr?.message);
          }

          const rem = res?.quota?.remaining_today ?? res?.quota?.remainingToday ?? dailyQuota.remainingToday;
          const cap = res?.quota?.daily_cap ?? res?.quota?.dailyCap ?? dailyQuota.dailyCap;
          toast({
            title: "Llamada Individual Efectiva y Registrada",
            description: `${selectedPatient.nombre} fue contactado correctamente. Cupo diario restante: ${rem} / ${cap}.`
          });
        },
        onFailure: (res) => {
          toast({
            title: "Fallo al Contactar",
            description: res?.message || `No se logró contactar a ${selectedPatient.nombre}.`,
            variant: "destructive"
          });
        }
      });
      return;
    }

    // Canales de mensajería reales (SMS / Correo E-mail). WhatsApp no disponible aún -> bloqueado.
    if (selectedChannel === 'whatsapp' && !CHANNEL_AVAILABILITY.whatsapp) {
      toast({
        title: 'Canal WhatsApp no disponible',
        description: 'La integración de WhatsApp aún no está habilitada. Usa Llamada IA, SMS o Correo E-mail.',
        variant: 'destructive',
      });
      return;
    }

    setSending(true);
    try {
      const compiledMsg = compileDynamicScript();

      if (selectedChannel === 'sms') {
        const smsRes = await campaignDispatchService.sendIndividualSms({
          patientId: selectedPatient.id,
          name: selectedPatient.nombre,
          document: selectedPatient.documento,
          phone: selectedPatient.telefono,
          message: compiledMsg,
          hospitalId: user?.hospitalId || user?.hospital_id || null,
          forceResend: true,
        });

        if (!smsRes.success) {
          throw new Error(smsRes.error || 'No se pudo despachar el SMS en este momento');
        }

        await roadmapService.registerIndividualCall({
          patientId: selectedPatient.id,
          pacienteNombre: selectedPatient.nombre,
          documento: selectedPatient.documento,
          telefono: selectedPatient.telefono,
          canal: 'SMS',
          motivoContacto: `${selectedProgram.id} - ${selectedProgram.nombre}`,
          resultado: 'Enviado',
          duracionSegundos: 0,
          aceptoCita: false,
          resumenClinico: `SMS despachado a ${selectedPatient.nombre} (${selectedPatient.telefono}).`,
          transcripcion: compiledMsg
        });

        toast({
          title: 'SMS Enviado',
          description: `SMS entregado a ${selectedPatient.nombre} (${selectedPatient.telefono}).`
        });
        await loadLogs();
        return;
      }

      if (selectedChannel === 'email') {
        const targetEmail = String(selectedPatient.email || '').trim();
        if (!targetEmail || !targetEmail.includes('@')) {
          throw new Error(`El paciente ${selectedPatient.nombre} no tiene un correo electrónico válido registrado.`);
        }

        const emailRes = await campaignDispatchService.sendIndividualEmail({
          patientId: selectedPatient.id,
          name: selectedPatient.nombre,
          document: selectedPatient.documento,
          email: targetEmail,
          subject: `Demanda Inducida Res. 3280 · ${selectedProgram.nombre}`,
          textBody: compiledMsg,
          sede: 'Hospital Central SADI',
          hospitalId: user?.hospitalId || user?.hospital_id || null,
        });

        if (!emailRes.success) {
          throw new Error(emailRes.error || 'No se pudo enviar el correo electrónico corporativo');
        }

        await roadmapService.registerIndividualCall({
          patientId: selectedPatient.id,
          pacienteNombre: selectedPatient.nombre,
          documento: selectedPatient.documento,
          telefono: selectedPatient.telefono,
          canal: 'Correo E-mail (sadi@apropiatic.com.co)',
          motivoContacto: `${selectedProgram.id} - ${selectedProgram.nombre}`,
          resultado: 'Enviado',
          duracionSegundos: 0,
          aceptoCita: false,
          resumenClinico: `Correo E-mail REAL enviado a ${selectedPatient.nombre} (${targetEmail}). Proveedor: ${emailRes.provider || 'SMTP Corporativo'}.`,
          transcripcion: compiledMsg
        });

        toast({
          title: '✅ Correo E-mail Enviado',
          description: `Correo entregado a ${selectedPatient.nombre} (${targetEmail}).`
        });
        await loadLogs();
        return;
      }
    } catch (e) {
      console.error('Error al despachar:', e);
      toast({
        title: "Error en despacho",
        description: e.message,
        variant: "destructive"
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <Layout>
      <Helmet>
        <title>SADI - Demanda Inducida y Llamadas Individuales Res. 3280</title>
      </Helmet>

      <div className="space-y-6">

        {/* Cabecera Principal */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest">
              <ShieldCheck className="h-4 w-4" />
              Resolución 3280 de 2018 • Cobertura Total de Cursos de Vida & RIAMP
            </div>
            <h1 className="text-2xl font-black text-gray-900 dark:text-white mt-1">
              Catálogo de Demanda Inducida y Llamadas Individuales
            </h1>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
              Ejecución de llamadas particulares con trazabilidad en vivo, grabación, transcripción de diálogo y registro inmediato en el Roadmap.
            </p>
          </div>

          <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/60 rounded-2xl p-3 flex items-center gap-3">
            <BookOpen className="h-8 w-8 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <div>
              <p className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                {visibleAllPrograms.length} Protocolos Clínicos Indexados
              </p>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                {(realCohortTotal || visiblePatients.length).toLocaleString('es-CO')} pacientes reales y variables dinámicas en vivo
              </p>
              <DailyQuotaBadge
                quota={dailyQuota}
                testId="rias-daily-quota-badge"
                variant="inline"
              />
              {doctorAccess.restricted && (
                <p className="text-[10px] font-bold text-amber-800 dark:text-amber-300 mt-0.5">
                  Acceso limitado a: {formatCursosVidaLabel(user?.cursos_vida_asignados)}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Selector de Pestañas de Demanda Res. 3280 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 dark:border-slate-800 pb-2">
          <button
            onClick={() => setActiveTab('lista_mensual')}
            className={`px-4 py-2.5 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 ${
              activeTab === 'lista_mensual'
                ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <ListOrdered className="w-4 h-4 text-emerald-400" />
            <span>Lista Mensual de Interacciones</span>
            <span className="text-[10px] bg-emerald-500/20 text-emerald-300 font-extrabold px-2 py-0.5 rounded-full border border-emerald-400/30">
              En Vivo (60s)
            </span>
          </button>

          {canViewPaiConsole && (
            <button
              onClick={() => setActiveTab('vacunaciones_pai')}
              className={`px-4 py-2.5 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 ${
                activeTab === 'vacunaciones_pai'
                  ? 'bg-teal-700 text-white shadow-md'
                  : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
              }`}
            >
              <Syringe className="w-4 h-4 text-teal-400" />
              <span>Vacunaciones PAI</span>
              <span className="text-[10px] bg-teal-500/20 text-teal-700 dark:text-teal-200 font-extrabold px-2 py-0.5 rounded-full border border-teal-400/40">
                30 Dosis · SMS/Correo
              </span>
            </button>
          )}

          <button
            onClick={() => setActiveTab('disparo_individual')}
            className={`px-4 py-2.5 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 ${
              activeTab === 'disparo_individual'
                ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <PhoneForwarded className="w-4 h-4 text-blue-400" />
            <span>Catálogo y Llamadas Individuales</span>
            <span className="text-[10px] bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-200 font-bold px-1.5 py-0.2 rounded-full">
              {visibleAllPrograms.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('logs')}
            className={`px-4 py-2.5 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 ${
              activeTab === 'logs'
                ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
            }`}
          >
            <History className="w-4 h-4 text-purple-400" />
            <span>Historial y LOGs Clínicos</span>
            <span className="text-[10px] bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-200 font-bold px-1.5 py-0.2 rounded-full">
              {visibleCallLogs.length}
            </span>
          </button>
        </div>

        {/* ========================================================================= */}
        {/* PESTAÑA 1: LISTA MENSUAL UNIFICADA CON FILTROS DE UBICACIÓN, RIESGO Y USUARIO */}
        {/* ========================================================================= */}
        {activeTab === 'lista_mensual' && (
          <MonthlyInteractionsListTable onExecuteCallSuccess={loadLogs} />
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 1B: CONSOLA ESQUEMA PAI 2026 (30 DOSIS · EDAD EXACTA · PAIWEB)    */}
        {/* ========================================================================= */}
        {activeTab === 'vacunaciones_pai' && canViewPaiConsole && (
          <PaiVaccinationPanel onReminderSent={loadLogs} />
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 2: CATÁLOGO Y LLAMADAS INDIVIDUALES RES. 3280 */}
        {/* ========================================================================= */}
        {activeTab === 'disparo_individual' && (
          <div className="space-y-6">
            {/* Barra de Filtros por Curso de Vida */}
            <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
              <button
                onClick={() => setSelectedCourseFilter('todos')}
                className={`px-4 py-2 rounded-2xl text-xs font-bold transition-all shrink-0 ${
                  selectedCourseFilter === 'todos'
                    ? 'bg-emerald-600 text-white shadow-md'
                    : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
                }`}
              >
                Todos ({visibleAllPrograms.length})
              </button>

              {visibleCursos.map(curso => {
                const count = visibleAllPrograms.filter(p => p.curso_vida === curso.id).length;
                const isSelected = selectedCourseFilter === curso.id;
                return (
                  <button
                    key={curso.id}
                    onClick={() => setSelectedCourseFilter(curso.id)}
                    className={`px-4 py-2 rounded-2xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 ${
                      isSelected
                        ? 'bg-emerald-600 text-white shadow-md'
                        : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
                    }`}
                  >
                    <span>{curso.nombre}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                      isSelected ? 'bg-emerald-700 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300'
                    }`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Buscador de Programas */}
            <div className="relative">
              <Search className="absolute left-3.5 top-3 h-4 w-4 text-gray-400 dark:text-slate-500" />
              <input
                type="text"
                placeholder="Buscar por nombre de programa, tamizaje, código CUPS o profesional requerido..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 text-xs rounded-2xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-sm"
              />
            </div>

            {/* Contenido Grid: Lista de programas a la izquierda / Panel de disparo individual a la derecha */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

              {/* COLUMNA IZQUIERDA: LISTA EXHAUSTIVA DE PROGRAMAS */}
              <div className="lg:col-span-7 space-y-3 max-h-[820px] overflow-y-auto pr-2">
                {filteredPrograms.map((prog) => {
                  const isSelected = selectedProgram?.id === prog.id;

                  return (
                    <div
                      key={prog.id}
                      onClick={() => setSelectedProgram(prog)}
                      className={`p-4 rounded-3xl border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-500 ring-2 ring-emerald-200 dark:ring-emerald-800/60 shadow-sm'
                          : 'bg-white dark:bg-slate-900 hover:border-gray-300 dark:hover:border-slate-700 border-gray-200/80 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] font-mono font-bold bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 px-2 py-0.5 rounded">
                              {prog.id}
                            </span>
                            <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100/70 dark:bg-emerald-950/60 px-2 py-0.5 rounded uppercase">
                              {prog.categoria}
                            </span>
                            <span className="text-[10px] text-gray-400 dark:text-slate-500">Pág. {prog.pagina_resolucion}</span>
                          </div>

                          <h3 className="font-black text-xs text-gray-900 dark:text-white mt-1">
                            {prog.nombre}
                          </h3>
                        </div>

                        <span className="text-[11px] font-bold text-gray-500 dark:text-slate-300 capitalize shrink-0 bg-gray-50 dark:bg-slate-800 px-2 py-1 rounded-xl">
                          {prog.curso_vida.replace('_', ' ')}
                        </span>
                      </div>

                      <p className="text-xs text-gray-600 dark:text-slate-400 mt-1.5 line-clamp-2">
                        {prog.descripcion}
                      </p>

                      <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-gray-500 dark:text-slate-400 pt-2 border-t border-gray-100 dark:border-slate-800">
                        <span><strong className="dark:text-slate-200">Frecuencia:</strong> {prog.frecuencia}</span>
                        <span>•</span>
                        <span><strong className="dark:text-slate-200">Profesional:</strong> {prog.profesional}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* COLUMNA DERECHA: CONFIGURACIÓN DINÁMICA Y LLAMADA INDIVIDUAL */}
              <div className="lg:col-span-5 space-y-5">

                {selectedProgram && (
                  <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm space-y-4">
                    <div className="border-b border-gray-100 dark:border-slate-800 pb-3">
                      <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest flex items-center gap-1.5">
                        <PhoneForwarded className="w-3.5 h-3.5" />
                        Llamada Individual o Particular Res. 3280
                      </span>
                      <h2 className="text-base font-black text-gray-900 dark:text-white mt-0.5">
                        {selectedProgram.nombre}
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                        CUPS: {selectedProgram.codigo_procedimiento} • Resolución 3280 de 2018
                      </p>
                    </div>

                    {/* Selección del Paciente Real de Prueba */}
                    <div>
                      <label className="block text-xs font-bold text-gray-700 dark:text-slate-300 mb-1 flex items-center gap-1.5">
                        <User className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        Paciente Destinatario ({(realCohortTotal || visiblePatients.length).toLocaleString('es-CO')} en BD):
                      </label>
                      <input
                        type="text"
                        placeholder="Buscar en toda la BD por nombre, CC o teléfono..."
                        value={patientSearchQuery}
                        onChange={(e) => setPatientSearchQuery(e.target.value)}
                        className="w-full mb-1.5 px-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      <select
                        value={selectedPatient?.id || ''}
                        onChange={(e) => {
                          const p = visiblePatients.find(pat => pat.id === e.target.value);
                          if (p) setSelectedPatient(p);
                        }}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      >
                        {visiblePatients.length === 0 ? (
                          <option value="">Sin pacientes asignados</option>
                        ) : (
                          visiblePatients.map(p => (
                            <option key={p.id} value={p.id}>
                              {p.nombre} ({p.tipo_documento} {p.documento}) - {(p.curso_vida || '').replace('_', ' ')}
                            </option>
                          ))
                        )}
                      </select>

                      {selectedPatient && (
                        <div className="mt-2 p-3 bg-blue-50/60 dark:bg-blue-950/40 rounded-xl border border-blue-100 dark:border-blue-800/60 text-[11px] text-blue-900 dark:text-blue-200 space-y-1.5">
                          <div>
                            <p className="font-bold">{selectedPatient.nombre}</p>
                            <p className="text-[10px] text-blue-700 dark:text-blue-300">
                              {selectedPatient.eps || 'SADI EPS'} • Tel: {selectedPatient.telefono} • Dir: {selectedPatient.direccion || 'Santiago de Cali'}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-blue-200/60 dark:border-blue-800/50">
                            <CursoVidaBadge patient={selectedPatient} />
                            <GruposRiesgoBadges patient={selectedPatient} maxVisible={4} />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Canal de Despacho */}
                    <div>
                      <label className="block text-xs font-bold text-gray-700 dark:text-slate-300 mb-1">
                        Canal Automatizado:
                      </label>
                      {isVacunacionesProgram && (
                        <div className="mb-2 px-3 py-2 rounded-xl bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800/70 text-[11px] font-semibold text-teal-900 dark:text-teal-200 flex items-center gap-2">
                          <Send className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                          <span>
                            <strong>Vacunaciones (PAI):</strong> aplica a todos los cursos (Primera Infancia a Vejez) exclusivamente por <strong>SMS y Correo Electrónico</strong> como recordatorio.
                          </span>
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          {
                            id: 'call_ia',
                            label: isVacunacionesProgram ? 'Llamada IA (Solo SMS/Correo)' : 'Llamada IA',
                            icon: PhoneCall,
                            available: CHANNEL_AVAILABILITY.call && !isVacunacionesProgram,
                          },
                          { id: 'sms', label: 'SMS', icon: Send, available: CHANNEL_AVAILABILITY.sms },
                          { id: 'email', label: 'Correo E-mail', icon: Mail, available: CHANNEL_AVAILABILITY.email },
                          { id: 'whatsapp', label: 'WhatsApp (N/D)', icon: MessageSquare, available: CHANNEL_AVAILABILITY.whatsapp },
                        ].map(ch => {
                          const Icon = ch.icon;
                          const isSel = selectedChannel === ch.id;
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              disabled={!ch.available}
                              title={
                                ch.id === 'call_ia' && isVacunacionesProgram
                                  ? 'Vacunaciones (PAI) opera exclusivamente por SMS y Correo Electrónico como recordatorio'
                                  : !ch.available
                                    ? 'Canal aún no disponible en esta versión de SADI'
                                    : ch.label
                              }
                              onClick={() => ch.available && setSelectedChannel(ch.id)}
                              className={`p-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                                !ch.available
                                  ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-800 cursor-not-allowed opacity-60'
                                  : isSel 
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm' 
                                    : 'bg-gray-50 dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-700 border-gray-200 dark:border-slate-700'
                              }`}
                            >
                              <Icon className="h-3.5 w-3.5" />
                              {ch.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Vista Previa del Guión */}
                    <div>
                      <label className="block text-xs font-bold text-gray-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                        Guión Dinámico del Agente IA (Res. 3280 de 2018):
                      </label>
                      <div className="bg-slate-900 dark:bg-slate-950 text-emerald-300 p-3.5 rounded-2xl font-mono text-xs border border-slate-800 leading-relaxed max-h-36 overflow-y-auto">
                        "{compileDynamicScript()}"
                      </div>
                      <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">
                        Variables inyectadas: <code>{`{paciente}`}</code> = <strong>{selectedPatient?.nombre}</strong>
                      </p>
                    </div>

                    {/* Botón de Disparo Funcional */}
                    {selectedChannel === 'call_ia' ? (
                      <LiveCallButton
                        callKey={selectedPatient?.id || 'rias-individual-dispatch'}
                        idleLabel={`Llamar a ${selectedPatient?.nombre?.split(' ')[0] || 'Paciente'}`}
                        testId="rias-individual-call-btn"
                        onClick={handleDispatch}
                        disabled={!selectedProgram || !selectedPatient}
                        size="default"
                        variant="default"
                        className="w-full rounded-2xl font-bold text-xs py-3 gap-2 shadow-md"
                        idleClassName="bg-emerald-600 hover:bg-emerald-700 text-white"
                        iconClassName="h-4 w-4 shrink-0"
                      />
                    ) : (
                      <Button
                        onClick={handleDispatch}
                        disabled={
                          sending ||
                          !selectedProgram ||
                          !selectedPatient ||
                          (selectedChannel === 'email' && !String(selectedPatient?.email || '').includes('@'))
                        }
                        className="w-full rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-3 gap-2 shadow-md transition-all disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
                      >
                        {selectedChannel === 'email' ? <Mail className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                        {sending
                          ? 'Enviando mensaje...'
                          : selectedChannel === 'email'
                            ? (!String(selectedPatient?.email || '').includes('@')
                                ? 'Paciente sin correo electrónico registrado'
                                : `Enviar Correo E-mail a ${selectedPatient?.nombre?.split(' ')[0] || 'Paciente'}`)
                            : `Enviar SMS a ${selectedPatient?.nombre?.split(' ')[0] || 'Paciente'}`}
                      </Button>
                    )}

                    <div className="bg-blue-50/70 dark:bg-blue-950/40 p-2.5 rounded-xl border border-blue-200/80 dark:border-blue-800/60 text-[11px] text-blue-900 dark:text-blue-200 flex items-center gap-2">
                      <CheckCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>
                        Esta llamada se registrará inmediatamente en el historial de <strong>LOGs</strong> y en la <strong>Sección 3: Individual o Particular</strong> del Roadmap Mensual.
                      </span>
                    </div>
                  </div>
                )}

              </div>

            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* PESTAÑA 3: SECCIÓN DE LOGS DE LLAMADAS INDIVIDUALES Y TRAZABILIDAD */}
        {/* ========================================================================= */}
        {activeTab === 'logs' && (
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 dark:border-slate-800 pb-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-blue-600 dark:text-blue-400 uppercase tracking-widest">
                <History className="h-4 w-4" />
                Historial de Salidas Particulares
              </div>
              <h2 className="text-lg font-black text-gray-900 dark:text-white mt-0.5">
                Sistema de LOGs de Llamadas Individuales Res. 3280
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Auditoría en tiempo real con efectividad de contacto, duración en segundos y transcripción íntegra del diálogo.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-bold bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 px-3 py-1.5 rounded-xl border border-blue-200 dark:border-blue-800/60">
                {visibleCallLogs.length} llamadas registradas
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={loadLogs}
                disabled={loadingLogs}
                className="text-xs font-bold rounded-xl bg-white dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-800 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700"
              >
                Actualizar LOGs
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-semibold border-b border-gray-100 dark:border-slate-800">
                <tr>
                  <th className="p-3">Fecha y Hora</th>
                  <th className="p-3">Paciente / Documento</th>
                  <th className="p-3">Curso de Vida &amp; Riesgo</th>
                  <th className="p-3">Teléfono</th>
                  <th className="p-3">Motivo / Protocolo 3280</th>
                  <th className="p-3">Resultado</th>
                  <th className="p-3">Duración</th>
                  <th className="p-3 text-right">Transcripción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {visibleCallLogs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center p-8 text-gray-400 dark:text-slate-500">
                      No hay llamadas individuales registradas aún. Emite una llamada desde el panel superior para generar el primer LOG.
                    </td>
                  </tr>
                ) : (
                  visibleCallLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-gray-50/60 dark:hover:bg-slate-800/50 transition-colors">
                      <td className="p-3 font-semibold text-gray-900 dark:text-slate-100 whitespace-nowrap">
                        {log.fechaHora}
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-gray-900 dark:text-white">{log.pacienteNombre}</div>
                        <div className="text-[11px] text-gray-500 dark:text-slate-400">{log.documento}</div>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-col items-start gap-1">
                          <CursoVidaBadge patient={{ curso_vida: log.cursoVida || log.curso_vida, program: log.motivoContacto }} />
                          <GruposRiesgoBadges patient={{ grupo_riesgo: log.grupoRiesgo || log.grupo_riesgo, grupos_riesgo: log.gruposRiesgo || log.grupos_riesgo }} maxVisible={2} />
                        </div>
                      </td>
                      <td className="p-3 font-mono text-gray-700 dark:text-slate-300">
                        {log.telefono}
                      </td>
                      <td className="p-3 max-w-xs truncate text-gray-700 dark:text-slate-300" title={log.motivoContacto}>
                        {log.motivoContacto}
                      </td>
                      <td className="p-3">
                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 ${
                          log.resultado === 'Efectiva'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                        }`}>
                          <Check className="w-3 h-3" />
                          {log.resultado}
                        </span>
                      </td>
                      <td className="p-3 text-gray-600 dark:text-slate-400 whitespace-nowrap">
                        {log.duracionSegundos} seg
                      </td>
                      <td className="p-3 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setSelectedLogForModal(log);
                            setShowLogModal(true);
                          }}
                          className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/50 text-xs font-bold gap-1 p-1.5"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Ver Transcripción
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        )}

      </div>

      {/* DIÁLOGO / MODAL DE TRANSCRIPCIÓN COMPLETA */}
      <Dialog open={showLogModal} onOpenChange={setShowLogModal}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-gray-900 dark:text-white flex items-center gap-2">
              <FileCheck2 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Auditoría y Transcripción de Llamada Individual
            </DialogTitle>
            <DialogDescription>
              {selectedLogForModal?.pacienteNombre} • {selectedLogForModal?.telefono} • {selectedLogForModal?.fechaHora}
            </DialogDescription>
          </DialogHeader>

          {selectedLogForModal && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-3 bg-gray-50 dark:bg-slate-800/70 p-3 rounded-2xl border border-gray-200 dark:border-slate-700 text-xs">
                <div>
                  <span className="text-gray-500 dark:text-slate-400 block">Protocolo Clínico:</span>
                  <span className="font-bold text-gray-900 dark:text-white">{selectedLogForModal.motivoContacto}</span>
                </div>
                <div>
                  <span className="text-gray-500 dark:text-slate-400 block">Resultado:</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">{selectedLogForModal.resultado} ({selectedLogForModal.duracionSegundos} seg)</span>
                </div>
              </div>

              <div>
                <span className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-1">Resumen Clínico IA SADI:</span>
                <p className="text-xs text-gray-700 dark:text-slate-200 bg-blue-50/70 dark:bg-blue-950/40 p-3 rounded-xl border border-blue-100 dark:border-blue-800/60 leading-relaxed">
                  {selectedLogForModal.resumenClinico}
                </p>
              </div>

              <div>
                <span className="text-xs font-bold text-gray-700 dark:text-slate-300 block mb-2">Transcripción Completa del Diálogo:</span>
                <div className="bg-slate-900 dark:bg-slate-950 text-slate-100 p-4 rounded-2xl text-xs font-sans whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto border border-slate-800">
                  {selectedLogForModal.transcripcion}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Layout>
  );
}
