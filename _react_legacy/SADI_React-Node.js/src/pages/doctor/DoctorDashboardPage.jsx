import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet';
import { Link } from 'react-router-dom';
import { 
  Users, Stethoscope, RefreshCw, Activity, CalendarDays, CalendarCheck,
  ShieldCheck, AlertTriangle, ChevronRight, Phone, PhoneCall, CheckCircle2, HeartPulse, HardDrive
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import Layout from '@/components/Layout';
import LiveCallButton from '@/components/LiveCallButton';
import { useAuth } from '@/contexts/AuthContext';
import { telemonitoringService } from '@/services/telemonitoringService';
import { staffService } from '@/services/staffService';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import { ivrScheduleService } from '@/services/ivrScheduleService';
import { 
  getDoctorLifeCourseTheme, 
  formatCursosVidaLabel, 
  CURSO_VIDA_CONFIG,
  canonicalizeCursoKey
} from '@/services/cursoVidaConfig';
import { isPatientAssignedToDoctor } from './doctorUtils';
import { manualCallerService } from '@/services/manualCallerService';

const DoctorDashboardPage = () => {
  const { user, refreshProfile } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [callingPatientId, setCallingPatientId] = useState(null);
  const [error, setError] = useState(null);
  const [doctorProfile, setDoctorProfile] = useState(null);
  const [assignedPatients, setAssignedPatients] = useState([]);
  const [assignedTotalCount, setAssignedTotalCount] = useState(0);
  const [directAssignedCount, setDirectAssignedCount] = useState(0);
  const [alertsCount, setAlertsCount] = useState(0);
  const [unansweredRes3280Count, setUnansweredRes3280Count] = useState(0);
  const lastProfileSyncRef = useRef(0);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      // Sincronizar sesión del doctor con public.staff (evitando bucle por re-render)
      const now = Date.now();
      if (refreshProfile && now - lastProfileSyncRef.current > 2000) {
        lastProfileSyncRef.current = now;
        await refreshProfile();
      }

      // 1. Obtener perfil del doctor desde BD SADI / Servicio aislado al hospital del doctor
      const doctors = await telemonitoringService.getDoctors(user?.hospitalId || user?.hospital_id || null);
      const currentDoc = doctors.find(d => 
        (d.email && user?.email && d.email.toLowerCase() === user.email.toLowerCase()) ||
        d.id === user?.id || 
        d.doctor_id === user?.doctor_id
      ) || {
        id: user?.id || user?.doctor_id,
        doctor_id: user?.doctor_id || user?.id,
        name: user?.nombre || 'Personal de Enfermería',
        email: user?.email,
        rol: user?.rol || 'Enfermera',
        specialty: user?.doctor_specialty || 'Atención Primaria y Demanda 3280',
        area_3280: 'Sin Asignación',
        cursos_vida_asignados: user?.cursos_vida_asignados || [],
        telefono: '+57 300 000 0000'
      };
      setDoctorProfile(currentDoc);

      // 2. Obtener estadísticas reales y muestra de pacientes asignados desde RPC SQL (soporta 142k+)
      const docCursos = Array.isArray(currentDoc?.cursos_vida_asignados) ? currentDoc.cursos_vida_asignados : [];
      const docId = currentDoc?.doctor_id || currentDoc?.id || null;
      const hospId = currentDoc?.hospital_id || currentDoc?.hospitalId || user?.hospitalId || null;

      const [statsRes, pageRes, allAlerts] = await Promise.all([
        staffService.getAssignmentStats(hospId),
        staffService.getAssignedPatientsPaginated({
          doctorId: docId,
          cursos: docCursos,
          hospitalId: hospId,
          mode: 'scope',
          page: 1,
          pageSize: 10,
        }),
        telemonitoringService.getAlerts().catch(() => []),
      ]);

      let scopeTotal = Number(pageRes?.totalCount || 0);
      if (statsRes?.success) {
        const totalPop = Number(statsRes.totalPatients || 0);
        if (docCursos.length === 0) scopeTotal = 0;
        else if (docCursos.includes('todos') || docCursos.includes('vacunaciones')) scopeTotal = totalPop;
        else if (scopeTotal === 0) {
          const seen = new Set();
          let sum = 0;
          docCursos.forEach((rk) => {
            const ck = canonicalizeCursoKey(rk);
            if (ck && !seen.has(ck)) {
              seen.add(ck);
              sum += Number(statsRes.byCurso?.[ck] || 0);
            }
          });
          scopeTotal = totalPop > 0 ? Math.min(sum, totalPop) : sum;
        }
        setDirectAssignedCount(Number(statsRes.byDoctorDirect?.[String(docId)] || 0));
      } else {
        setDirectAssignedCount(0);
      }

      const myPatients = Array.isArray(pageRes?.data) ? pageRes.data : [];
      setAssignedTotalCount(scopeTotal);
      setAssignedPatients(myPatients);

      // 3. Alertas de estos pacientes + conteo de pacientes sin respuesta a Llamadas Res. 3280
      const myAlerts = (allAlerts || []).filter(a => myPatients.some(p => p.patient_id === a.patient_id || p.id === a.patient_id));
      setAlertsCount(myAlerts.length);

      manualCallerService
        .fetchDoctorUnansweredResolutionQueue({
          doctorUser: { ...user, doctor_id: docId, cursos_vida_asignados: docCursos },
          hospitalId: hospId,
          includeResolved: false,
        })
        .then((escList) => setUnansweredRes3280Count(Array.isArray(escList) ? escList.length : 0))
        .catch(() => setUnansweredRes3280Count(0));

    } catch (e) {
      setError(e?.message || 'Error cargando panel del doctor');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const deviceCount = useMemo(() => {
    return assignedPatients.filter(p => p.dispositivos_caseros && p.dispositivos_caseros.length > 0).length;
  }, [assignedPatients]);

  const theme = useMemo(() => {
    return getDoctorLifeCourseTheme(doctorProfile?.cursos_vida_asignados);
  }, [doctorProfile?.cursos_vida_asignados]);

  const cursosLabel = useMemo(() => {
    return formatCursosVidaLabel(doctorProfile?.cursos_vida_asignados);
  }, [doctorProfile?.cursos_vida_asignados]);

  const isSinAsignacion = useMemo(() => {
    return !doctorProfile?.cursos_vida_asignados || doctorProfile.cursos_vida_asignados.length === 0;
  }, [doctorProfile?.cursos_vida_asignados]);

  return (
    <Layout>
      <Helmet>
        <title>Mi Panel de Enfermería - SADI</title>
      </Helmet>

      <div className="space-y-6">
        {/* Banner de Bienvenida y Perfil Clínico con Color Psicológico del Curso de Vida */}
        <div className={`bg-gradient-to-r ${theme.gradient} rounded-3xl p-6 md:p-8 text-white shadow-xl relative overflow-hidden transition-all duration-300 border ${theme.bannerBorder || 'border-white/10'}`}>
          <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-white/15 backdrop-blur-md rounded-full text-xs font-semibold text-white/90 mb-3 border border-white/20">
                <ShieldCheck className="h-4 w-4 text-emerald-300" />
                <span>Portal de Enfermería • Gestión Preventiva</span>
                <span className="bg-black/25 text-white px-2.5 py-0.5 rounded-full text-[10px] font-bold">
                  {isSinAsignacion ? '⚪ Sin Asignación' : `● ${cursosLabel}`}
                </span>
              </div>
              <h1 className="text-2xl md:text-3xl font-black tracking-tight">
                {doctorProfile?.name || user?.nombre}
              </h1>
              <p className="text-white/95 text-sm font-bold mt-0.5">
                {(doctorProfile?.rol || user?.rol) === 'Enfermero' ? 'Enfermero' : 'Enfermera'}
              </p>
              <p className="text-white/85 text-xs mt-1 max-w-xl font-medium">
                {doctorProfile?.specialty || user?.doctor_specialty || 'Atención Primaria y Demanda 3280'} •{' '}
                <span className="font-extrabold underline decoration-white/40">
                  {isSinAsignacion ? 'Sin Asignación' : cursosLabel}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <Button
                variant="outline"
                size="sm"
                onClick={loadData}
                disabled={loading}
                className="bg-white/15 hover:bg-white/25 text-white border-white/30 rounded-xl text-xs backdrop-blur-md"
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
                Actualizar Datos
              </Button>
            </div>
          </div>
        </div>

        {/* Notificación informativa si el doctor está Sin Asignación */}
        {isSinAsignacion && (
          <div className="bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
            <AlertTriangle className="h-5 w-5 text-slate-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-bold text-slate-900 dark:text-white text-sm">Estado Actual: Sin Curso de Vida Asignado</h4>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                Actualmente tu usuario no tiene asignado ningún Curso de Vida en la plataforma (0 pacientes).
                Una vez la administración asigne tu Curso de Vida en el módulo de personal, este panel adoptará automáticamente su color oficial y se habilitará el acceso a tu población asignada.
              </p>
            </div>
          </div>
        )}

        {/* Tarjetas KPI de Enfermería */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Mis Pacientes</p>
              <p className="text-2xl font-black text-gray-900 dark:text-white mt-1">{assignedTotalCount.toLocaleString('es-CO')}</p>
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
                {assignedTotalCount === 0
                  ? '0 bajo custodia'
                  : directAssignedCount > 0
                  ? `${directAssignedCount.toLocaleString('es-CO')} asignados 1:1 directo`
                  : 'Bajo su custodia'}
              </p>
            </div>
            <div className="h-12 w-12 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold">
              <Users className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Telemonitoreo</p>
              <p className="text-2xl font-black text-indigo-600 dark:text-indigo-400 mt-1">{deviceCount}</p>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 font-medium mt-0.5">Con equipos caseros</p>
            </div>
            <div className="h-12 w-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold">
              <Activity className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Alertas Clínicas</p>
              <p className="text-2xl font-black text-rose-600 dark:text-rose-400 mt-1">{alertsCount}</p>
              <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium mt-0.5">En su población asignada</p>
            </div>
            <div className="h-12 w-12 rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center font-bold">
              <HeartPulse className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Rescate Res. 3280</p>
              <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1">{unansweredRes3280Count.toLocaleString('es-CO')}</p>
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium mt-0.5">Pendientes de citación</p>
            </div>
            <div className="h-12 w-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
              <CalendarCheck className="h-6 w-6" />
            </div>
          </div>
        </div>

        {/* Accesos Rápidos a Módulos Médicos Autorizados */}
        <div className="rounded-2xl bg-gradient-to-r from-[#1F3A5F] to-[#0F7C8C] p-4 sm:p-5 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="h-11 w-11 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Phone className="h-5 w-5 text-cyan-200" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-black text-sm sm:text-base">
                  Llamadas Directas desde PC · Atención PyP
                </h3>
                {unansweredRes3280Count > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-rose-500 text-white">
                    {unansweredRes3280Count} sin respuesta asignado(s)
                  </span>
                )}
              </div>
              <p className="text-xs text-sky-100/90 mt-0.5">
                Llama directamente desde el micrófono de tu computador a través de SADI y gestiona los pacientes remitidos que no contestaron llamadas automáticas.
              </p>
            </div>
          </div>
          <Link
            to="/doctor/callers"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold shadow-xs shrink-0 transition-colors"
          >
            <Phone className="h-4 w-4" />
            Abrir Teléfono desde PC
            <ChevronRight className="h-4 w-4" />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Link
            to="/doctor/patients"
            className="group bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm hover:border-blue-300 dark:hover:border-blue-700 hover:shadow-md transition-all flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 flex items-center justify-center font-bold group-hover:bg-blue-600 group-hover:text-white transition-colors">
                <Users className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-white text-sm">Mis Pacientes</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">{assignedTotalCount.toLocaleString('es-CO')} pacientes</p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-gray-400 dark:text-slate-500 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors" />
          </Link>

          <Link
            to="/cronograma"
            className="group bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm hover:border-amber-300 dark:hover:border-amber-700 hover:shadow-md transition-all flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 flex items-center justify-center font-bold group-hover:bg-amber-600 group-hover:text-white transition-colors">
                <CalendarDays className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-white text-sm">Cronograma 3280</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Roadmap de llamadas y agenda</p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-gray-400 dark:text-slate-500 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors" />
          </Link>

          <Link
            to="/doctor/telemonitoring"
            className="group bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm hover:border-indigo-300 dark:hover:border-indigo-700 hover:shadow-md transition-all flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                <Activity className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-white text-sm">Telemonitoreo</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Signos y equipos caseros</p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-gray-400 dark:text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors" />
          </Link>

          <Link
            to="/doctor/schedule"
            className="group bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm hover:border-emerald-300 dark:hover:border-emerald-700 hover:shadow-md transition-all flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-bold group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                <CalendarCheck className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-white text-sm">Agenda de Citas</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Actualización de citas</p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-gray-400 dark:text-slate-500 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors" />
          </Link>
        </div>

        {/* Tabla / Lista de Pacientes Asignados Recientes */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm transition-colors">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-black text-gray-900 dark:text-white flex items-center gap-2">
                <Users className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                Población Asignada a {doctorProfile?.name || 'su perfil'}
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Gestión de citación y llamadas preventivas (datos clínicos del ERP protegidos y privados)
              </p>
            </div>
            <Link
              to="/doctor/patients"
              className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1"
            >
              Ver todos ({assignedTotalCount.toLocaleString('es-CO')}) <ChevronRight className="h-4 w-4" />
            </Link>
          </div>

          {assignedPatients.length === 0 ? (
            <div className="py-12 text-center text-slate-400 dark:text-slate-500">
              <Users className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">No hay pacientes asignados bajo su custodia</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                {isSinAsignacion 
                  ? 'Su cuenta se encuentra actualmente en estado "Sin Asignación". Espere a que la coordinación le asigne un Curso de Vida.'
                  : 'No se encontraron pacientes para su Curso de Vida asignado en este momento.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-slate-800">
              {assignedPatients.slice(0, 6).map((patient) => (
                <div key={patient.id || patient.patient_id} className="py-3.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-bold flex items-center justify-center shrink-0">
                      {(patient.nombre || patient.name || 'P')[0]}
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-gray-900 dark:text-white text-sm truncate">
                        {patient.nombre || patient.name}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-slate-400 truncate">
                        {patient.tipo_documento || 'CC'}: {patient.documento || patient.document} • {patient.telefono || 'Sin teléfono'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      to={`/doctor/callers?dial=${encodeURIComponent(patient.telefono || patient.phone || '')}&name=${encodeURIComponent(patient.nombre || patient.name || '')}&doc=${encodeURIComponent(patient.documento || patient.document || '')}&patientId=${encodeURIComponent(patient.id || patient.patient_id || '')}`}
                      className={`px-3 py-1.5 font-semibold text-xs rounded-lg transition-colors inline-flex items-center gap-1 ${
                        patient.telefono || patient.phone
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 pointer-events-none'
                      }`}
                      title="Llamar desde el micrófono de tu computador"
                    >
                      <PhoneCall className="h-3.5 w-3.5" />
                      Llamar desde PC
                    </Link>
                    <LiveCallButton
                      callKey={patient.id || patient.patient_id}
                      idleLabel="Llamar con Agente"
                      disabled={!(patient.telefono || patient.phone) || callingPatientId === (patient.id || patient.patient_id)}
                      variant="default"
                      size="sm"
                      className="h-7 px-3 font-semibold text-xs rounded-lg inline-flex items-center gap-1"
                      idleClassName="bg-blue-600 hover:bg-blue-700 text-white border-0"
                      title="Llamar con Agente de Voz IA"
                      onClick={async () => {
                        if (user?.solo_lectura && !user?.puede_lanzar_llamadas) {
                          toast({
                            title: 'Permiso Restringido',
                            description: 'Su usuario está en modo Solo Lectura y no puede lanzar llamadas.',
                            variant: 'destructive',
                          });
                          return;
                        }
                        const pid = patient.id || patient.patient_id;
                        setCallingPatientId(pid);
                        try {
                          const execRes = await liveCallLifecycleService.executeLiveCall({
                            targetKey: pid,
                            phoneNumber: patient.telefono || patient.phone,
                            uiOrigin: 'Auxiliares de Enfermería · Panel Principal',
                            buttonLabel: 'Llamar con Agente',
                            patientData: {
                              patientId: pid,
                              hospitalId: patient.hospital_id || user?.hospitalId || null,
                              doctorId: doctorProfile?.doctor_id || doctorProfile?.id || user?.doctor_id || null,
                              nombre: patient.nombre || patient.name,
                              documento: patient.documento || patient.document || '',
                              programa3280: patient.program || 'Valoración Preventiva Res. 3280',
                              motivoLlamada: `Llamada Agente IA · ${patient.curso_vida || 'Atención Preventiva'}`,
                              cursoVida: patient.curso_vida || patient.grupo_vida || '',
                              curso_vida: patient.curso_vida || patient.grupo_vida || '',
                              birthdate: patient.fecha_nacimiento || patient.birthdate || null,
                              edad: patient.edad ?? null,
                              sex: patient.sex || patient.sexo || null,
                              sexo: patient.sex || patient.sexo || null,
                              gsmPort: 13,
                            },
                            antiVoicemailConfig: ivrScheduleService.getConfig(),
                            onSuccess: (res) => {
                              toast({
                                title: 'Llamada con Agente completada',
                                description: `${patient.nombre || patient.name} atendido (${res.durationSeconds}s).`,
                              });
                            },
                            onFailure: (err) => {
                              toast({
                                title: 'Fallo al Contactar',
                                description: err?.message || `No se logró contactar a ${patient.nombre || patient.name}.`,
                                variant: 'destructive',
                              });
                            },
                          });
                          if (execRes?.blockedByRecallGuard) {
                            toast({
                              title: 'Control de citación activo',
                              description: execRes.message || `${patient.nombre || patient.name} ya cuenta con cita agendada o llamada atendida.`,
                            });
                          }
                        } finally {
                          setCallingPatientId(null);
                        }
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
};

export default DoctorDashboardPage;
