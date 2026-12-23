import React, { useState, useEffect } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { 
  Activity, Heart, Droplet, AlertTriangle, PhoneCall, ShieldCheck, 
  Search, Filter, Plus, Eye, RefreshCw, Volume2, VolumeX, Stethoscope, Clock, CheckCircle2 
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { telemonitoringService } from '@/services/telemonitoringService';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import { patientService } from '@/services/patientService';
import { staffService } from '@/services/staffService';
import { supabase } from '@/lib/supabase';
import { Patient360Modal } from '@/components/telemonitoring/Patient360Modal';
import { AIEvidenceModal } from '@/components/telemonitoring/AIEvidenceModal';
import { NursingInterventionModal } from '@/components/telemonitoring/NursingInterventionModal';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';

import { useAuth } from '@/contexts/AuthContext';
import { isPatientAssignedToDoctor } from './doctor/doctorUtils';

const TelemonitoringDashboardPage = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [alerts, setAlerts] = useState([]);
  const [patients, setPatients] = useState([]);
  const [alertPatientsMap, setAlertPatientsMap] = useState({});
  const [totalMonitoredCount, setTotalMonitoredCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filterSeverity, setFilterSeverity] = useState('todas');
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Modales
  const [selectedPatient360, setSelectedPatient360] = useState(null);
  const [selectedEvidence, setSelectedEvidence] = useState(null);
  const [selectedAlertToIntervene, setSelectedAlertToIntervene] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  useEffect(() => {
    loadData(patients.length === 0);
    // Polling ligero para actualizar alertas cada 15 segundos sin descargar 142k pacientes
    const interval = setInterval(() => {
      loadData(false);
    }, 15000);
    return () => clearInterval(interval);
  }, [user, debouncedSearch]);

  const loadData = async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const hospId = user?.hospitalId || user?.hospital_id || null;
      const alertsData = await telemonitoringService.getAlerts();
      const alertIds = [...new Set((alertsData || []).map(a => a.patient_id).filter(Boolean))].slice(0, 100);

      let pageRows = [];
      let totalFound = 0;

      if (user?.role === 'doctor') {
        const docRes = await staffService.getAssignedPatientsPaginated({
          doctorId: user?.id || user?.doctor_id,
          cursos: Array.isArray(user?.cursos_vida_asignados) ? user.cursos_vida_asignados : [],
          hospitalId: hospId,
          search: debouncedSearch,
          mode: 'scope',
          page: 1,
          pageSize: 48,
        });
        pageRows = (docRes?.data || []).map((p) => telemonitoringService._mapTelePatientRow(p));
        totalFound = Number(docRes?.totalCount || docRes?.total || pageRows.length);
      } else {
        const [pageRes, statsRes] = await Promise.all([
          patientService.getPaginated({
            hospitalId: hospId,
            search: debouncedSearch,
            page: 1,
            pageSize: 48,
          }),
          staffService.getAssignmentStats(hospId).catch(() => null),
        ]);
        pageRows = (pageRes?.data || []).map((p) => telemonitoringService._mapTelePatientRow(p));
        totalFound = Number(statsRes?.totalPatients || pageRes?.totalCount || pageRes?.total || pageRows.length);
      }

      const mapById = {};
      pageRows.forEach((p) => {
        if (p?.patient_id) mapById[p.patient_id] = p;
        if (p?.id) mapById[p.id] = p;
      });

      const missingIds = alertIds.filter(id => !mapById[id]);
      if (missingIds.length > 0) {
        const { data: extraRows } = await supabase
          .from('patients')
          .select('*')
          .in('patient_id', missingIds);
        (extraRows || []).forEach((row) => {
          const mapped = telemonitoringService._mapTelePatientRow(row);
          if (mapped?.patient_id) mapById[mapped.patient_id] = mapped;
          if (mapped?.id) mapById[mapped.id] = mapped;
        });
      }

      setAlertPatientsMap(mapById);
      setTotalMonitoredCount(totalFound);
      setPatients(pageRows);

      if (user?.role === 'doctor') {
        const myAlerts = (alertsData || []).filter(a => {
          const pat = mapById[a.patient_id];
          return pat ? isPatientAssignedToDoctor(pat, user) : false;
        });
        setAlerts(myAlerts);
      } else {
        setAlerts(alertsData || []);
      }
    } catch (e) {
      console.error('Error cargando telemonitoreo:', e);
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  const handleOpenEvidence = async (alertItem) => {
    try {
      const evidences = await telemonitoringService.getAIEvidences(alertItem.patient_id);
      const match = evidences.find(e => e.id === alertItem.ia_contact_id || e.alert_id === alertItem.id) || evidences[0];
      if (match) {
        setSelectedEvidence(match);
      } else {
        toast({
          title: 'Sin evidencia registrada aún',
          description: 'No se encontró registro de llamada o grabación real para esta alerta.',
        });
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Filtrado
  const filteredAlerts = alerts.filter(a => {
    if (filterSeverity !== 'todas' && a.severidad !== filterSeverity) return false;
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      const patient = alertPatientsMap[a.patient_id] || patients.find(p => p.patient_id === a.patient_id);
      const name = (patient?.nombre || '').toLowerCase();
      const title = (a.titulo || '').toLowerCase();
      return name.includes(term) || title.includes(term);
    }
    return true;
  });

  const criticalCount = alerts.filter(a => a.severidad === 'critica_roja' && a.estado !== 'intervenida_enfermeria').length;
  const urgentCount = alerts.filter(a => a.severidad === 'urgente_naranja' && a.estado !== 'intervenida_enfermeria').length;
  const intervenedCount = alerts.filter(a => a.estado === 'intervenida_enfermeria').length;

  return (
    <Layout>
      <Helmet>
        <title>SADI - Telemonitoreo Casero & Alertas Res. 3280</title>
      </Helmet>

      <div className="space-y-6">
        
        {/* Encabezado Principal */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-widest">
              <Activity className="h-4 w-4" />
              SADI Care Telemonitoreo (RPM) • Resolución 3280 de 2018
            </div>
            <h1 className="text-2xl font-black text-gray-900 dark:text-white mt-1">
              Centro de Telemonitoreo & Alertas Clínicas
            </h1>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
              Captura continua de datos desde tensiómetros y glucómetros caseros. Activación automática del Agente IA y triage clínico de enfermería.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              disabled
              title="La integración directa con equipos IoT caseros físicos aún no está habilitada"
              className="bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-bold text-xs px-4 py-2.5 rounded-xl flex items-center gap-2 cursor-not-allowed opacity-70"
            >
              <Activity className="h-4 w-4" />
              Equipos IoT Caseros (No disponible aún)
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={() => loadData(true)}
              className="rounded-xl bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700"
              title="Refrescar datos"
            >
              <RefreshCw className={`h-4 w-4 text-gray-600 dark:text-slate-300 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        {/* Tarjetas de Métricas de Triage Clínico */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <span className="text-xs font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">Pacientes Monitoreados</span>
              <div className="text-2xl font-black text-gray-900 dark:text-white mt-1">{totalMonitoredCount.toLocaleString('es-CO')}</div>
              <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mt-1 block">
                Dispositivos caseros vinculados
              </span>
            </div>
            <div className="p-3 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 rounded-2xl">
              <Activity className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-gradient-to-br from-red-50 to-rose-50/50 dark:from-rose-950/50 dark:to-red-950/30 rounded-2xl p-5 border border-red-200 dark:border-rose-800/60 shadow-sm flex items-center justify-between">
            <div>
              <span className="text-xs font-bold text-red-600 dark:text-rose-300 uppercase tracking-wider flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-red-600 dark:bg-rose-400 animate-ping" />
                Alertas Críticas (Rojas)
              </span>
              <div className="text-2xl font-black text-red-900 dark:text-white mt-1">{criticalCount}</div>
              <span className="text-[11px] text-red-700 dark:text-rose-200 mt-1 block font-medium">
                Preeclampsia / Crisis HTA / Hipo &lt; 70
              </span>
            </div>
            <div className="p-3 bg-red-600 text-white rounded-2xl shadow-md shadow-red-600/30">
              <AlertTriangle className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-gradient-to-br from-orange-50 to-amber-50/50 dark:from-amber-950/50 dark:to-orange-950/30 rounded-2xl p-5 border border-orange-200 dark:border-amber-800/60 shadow-sm flex items-center justify-between">
            <div>
              <span className="text-xs font-bold text-orange-700 dark:text-amber-300 uppercase tracking-wider">Alertas Urgentes (Naranja)</span>
              <div className="text-2xl font-black text-orange-900 dark:text-white mt-1">{urgentCount}</div>
              <span className="text-[11px] text-orange-800 dark:text-amber-200 mt-1 block font-medium">
                Descompensación / Agente IA en marcha
              </span>
            </div>
            <div className="p-3 bg-orange-500 text-white rounded-2xl shadow-md shadow-orange-500/30">
              <PhoneCall className="h-6 w-6" />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between transition-colors">
            <div>
              <span className="text-xs font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">Intervenidas por Enfermería</span>
              <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-1">{intervenedCount}</div>
              <span className="text-[11px] font-semibold text-gray-500 dark:text-slate-400 mt-1 block">
                Casos auditados y resueltos
              </span>
            </div>
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 rounded-2xl">
              <Stethoscope className="h-6 w-6" />
            </div>
          </div>
        </div>

        {/* Bandeja de Alertas Clínicas en Tiempo Real */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200/80 dark:border-slate-800 shadow-sm overflow-hidden transition-colors">
          
          {/* Barra de Filtros */}
          <div className="p-5 border-b border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-slate-500" />
                <input
                  type="text"
                  placeholder="Buscar por paciente o alerta..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9 pr-4 py-2 text-xs font-medium border border-gray-200 dark:border-slate-700 rounded-xl bg-gray-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-indigo-500 w-64 transition-all"
                />
              </div>

              <div className="flex items-center gap-1 bg-gray-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
                <button
                  onClick={() => setFilterSeverity('todas')}
                  className={`px-3 py-1 rounded-lg transition-all ${
                    filterSeverity === 'todas'
                      ? 'bg-white dark:bg-slate-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-500 dark:text-slate-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Todas ({alerts.length})
                </button>
                <button
                  onClick={() => setFilterSeverity('critica_roja')}
                  className={`px-3 py-1 rounded-lg transition-all ${
                    filterSeverity === 'critica_roja' ? 'bg-red-600 text-white shadow-sm' : 'text-gray-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-rose-400'
                  }`}
                >
                  Críticas ({alerts.filter(a => a.severidad === 'critica_roja').length})
                </button>
                <button
                  onClick={() => setFilterSeverity('urgente_naranja')}
                  className={`px-3 py-1 rounded-lg transition-all ${
                    filterSeverity === 'urgente_naranja' ? 'bg-orange-500 text-white shadow-sm' : 'text-gray-500 dark:text-slate-400 hover:text-orange-600 dark:hover:text-amber-400'
                  }`}
                >
                  Urgentes ({alerts.filter(a => a.severidad === 'urgente_naranja').length})
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-gray-400 dark:text-slate-500">
              <Clock className="h-3.5 w-3.5" />
              Actualización en vivo cada 15 segundos
            </div>
          </div>

          {/* Tabla de Alertas */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50/80 dark:bg-slate-950/70 text-gray-500 dark:text-slate-400 font-bold uppercase tracking-wider border-b border-gray-100 dark:border-slate-800">
                <tr>
                  <th className="py-3.5 px-5">Paciente, Curso de Vida &amp; Grupos de Riesgo</th>
                  <th className="py-3.5 px-4">Alerta Clínica (Res. 3280)</th>
                  <th className="py-3.5 px-4">Severidad / Criterio</th>
                  <th className="py-3.5 px-4">Estado Agente IA</th>
                  <th className="py-3.5 px-4 text-right">Acciones Inmediatas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {filteredAlerts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-gray-400 dark:text-slate-500">
                      No se encontraron alertas para los filtros aplicados.
                    </td>
                  </tr>
                ) : (
                  filteredAlerts.map((alert) => {
                    const patient = alertPatientsMap[alert.patient_id] || patients.find(p => p.patient_id === alert.patient_id) || {
                      id: alert.patient_id,
                      patient_id: alert.patient_id,
                      nombre: 'Paciente no encontrado',
                      documento: '—',
                      telefono: '',
                      curso_vida: '',
                      grupos_riesgo: [],
                    };
                    const isCritical = alert.severidad === 'critica_roja';
                    const isUrgent = alert.severidad === 'urgente_naranja';
                    const isIntervened = alert.estado === 'intervenida_enfermeria';

                    return (
                      <tr 
                        key={alert.id} 
                        className={`hover:bg-gray-50/70 dark:hover:bg-slate-800/50 transition-colors ${
                          isCritical && !isIntervened ? 'bg-red-50/30 dark:bg-rose-950/20' : ''
                        }`}
                      >
                        {/* Paciente */}
                        <td className="py-4 px-5">
                          <div className="flex items-center gap-3">
                            <div className="h-9 w-9 rounded-xl bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-bold flex items-center justify-center text-xs">
                              {patient.nombre ? patient.nombre.split(' ').map(n => n[0]).slice(0, 2).join('') : 'P'}
                            </div>
                            <div>
                              <div className="font-bold text-gray-900 dark:text-white text-sm flex items-center gap-2">
                                {patient.nombre}
                                {patient.es_gestante && (
                                  <span className="text-[10px] bg-pink-100 dark:bg-pink-950/70 text-pink-700 dark:text-pink-300 font-bold px-1.5 py-0.5 rounded-full">
                                    Gestante (Sem {patient.semana_gestacional})
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-gray-500 dark:text-slate-400">
                                {patient.documento} • {patient.telefono}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1">
                                <CursoVidaBadge patient={patient} />
                                <GruposRiesgoBadges patient={patient} maxVisible={2} />
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Alerta */}
                        <td className="py-4 px-4 max-w-xs">
                          <div className="font-bold text-gray-900 dark:text-white">{alert.titulo}</div>
                          <div className="text-[11px] text-gray-500 dark:text-slate-400 line-clamp-2 mt-0.5">{alert.descripcion}</div>
                        </td>

                        {/* Severidad */}
                        <td className="py-4 px-4">
                          <div className="flex flex-col gap-1">
                            {isCritical ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-red-100 text-red-800 border border-red-300 w-fit">
                                <span className="h-2 w-2 rounded-full bg-red-600 animate-ping" />
                                CRÍTICA (CÓDIGO ROJO)
                              </span>
                            ) : isUrgent ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-orange-100 text-orange-800 border border-orange-300 w-fit">
                                URGENTE (PRIORITARIA)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 w-fit">
                                VIGILANCIA
                              </span>
                            )}
                            <span className="text-[10px] text-gray-400 font-mono">
                              {alert.criterio_res_3280}
                            </span>
                          </div>
                        </td>

                        {/* Estado IA */}
                        <td className="py-4 px-4">
                          {isIntervened ? (
                            <div className="flex items-center gap-1.5 text-emerald-700 font-semibold text-[11px] bg-emerald-50 px-2.5 py-1 rounded-lg w-fit border border-emerald-200">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Intervenida por Enfermería
                            </div>
                          ) : alert.ia_contact_disparado ? (
                            <div className="flex items-center gap-1.5 text-indigo-700 font-semibold text-[11px] bg-indigo-50 px-2.5 py-1 rounded-lg w-fit border border-indigo-200 animate-pulse">
                              <PhoneCall className="h-3.5 w-3.5" />
                              Llamada IA Ejecutada
                            </div>
                          ) : (
                            <div className="text-gray-400 text-[11px]">En cola</div>
                          )}
                          <div className="text-[10px] text-gray-400 mt-1">
                            {new Date(alert.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        </td>

                        {/* Acciones */}
                        <td className="py-4 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {alert.ia_contact_disparado && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleOpenEvidence(alert)}
                                className="text-xs text-indigo-700 border-indigo-200 hover:bg-indigo-50"
                                title="Escuchar llamada grabada y ver transcripción"
                              >
                                <PhoneCall className="h-3.5 w-3.5 mr-1" />
                                Evidencia IA
                              </Button>
                            )}

                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setSelectedPatient360(patient)}
                              className="text-xs"
                              title="Ver curvas de evolución y Ruta 3280"
                            >
                              <Eye className="h-3.5 w-3.5 mr-1" />
                              Curva 360
                            </Button>

                            <Button
                              size="sm"
                              onClick={() => setSelectedAlertToIntervene(alert)}
                              className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                            >
                              <Stethoscope className="h-3.5 w-3.5 mr-1" />
                              Intervenir
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Sección de Monitor de Pacientes con Equipos Caseros */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-gray-200/80 dark:border-slate-800 shadow-sm transition-colors">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-bold text-gray-900 dark:text-white text-base">Pacientes Registrados con Telemonitoreo Activo</h3>
              <p className="text-xs text-gray-500 dark:text-slate-400">Equipos de medición asignados y conectados a la plataforma SADI.</p>
            </div>
            <span className="text-xs font-semibold text-gray-500 dark:text-slate-300 bg-gray-100 dark:bg-slate-800 px-3 py-1 rounded-full">
              {totalMonitoredCount.toLocaleString('es-CO')} Pacientes en Seguimiento ({patients.length} en vista)
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {patients.map(p => {
              const hasDevices = Array.isArray(p.dispositivos_caseros) && p.dispositivos_caseros.length > 0;
              return (
              <div 
                key={p.patient_id || p.id} 
                onClick={() => setSelectedPatient360(p)}
                className="p-4 rounded-2xl border border-gray-200 dark:border-slate-800 hover:border-indigo-400 dark:hover:border-indigo-500 bg-gray-50/50 dark:bg-slate-800/60 hover:bg-white dark:hover:bg-slate-800 hover:shadow-md cursor-pointer transition-all"
              >
                <div className="flex items-center justify-between">
                  <div className="h-10 w-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-bold flex items-center justify-center text-sm">
                    {p.nombre ? p.nombre.split(' ').map(n => n[0]).slice(0, 2).join('') : 'P'}
                  </div>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    hasDevices ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                  }`}>
                    {hasDevices ? 'Vinculado' : 'Sin equipo IoT'}
                  </span>
                </div>

                <div className="font-bold text-gray-900 dark:text-white text-sm mt-3 truncate">{p.nombre}</div>
                <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                  {p.es_gestante ? `Gestante Sem ${p.semana_gestacional}` : p.es_diabetico ? 'Diabético' : 'Seguimiento 3280'}
                </div>

                <div className="mt-3 pt-3 border-t border-gray-200/80 dark:border-slate-700 text-[11px] text-gray-600 dark:text-slate-400 flex items-center justify-between">
                  <span>Equipos:</span>
                  <span className={`font-semibold truncate max-w-[130px] ${hasDevices ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'}`}>
                    {hasDevices ? p.dispositivos_caseros[0] : 'Sin equipo asignado'}
                  </span>
                </div>
              </div>
              );
            })}
          </div>
        </div>

      </div>

      {/* Modales */}
      {selectedPatient360 && (
        <Patient360Modal
          patient={selectedPatient360}
          onClose={() => setSelectedPatient360(null)}
          onTriggerAICall={async (p) => {
            if (!p?.telefono) {
              toast({
                title: 'Teléfono no registrado',
                description: `${p?.nombre || 'El paciente'} no tiene número telefónico registrado.`,
                variant: 'destructive',
              });
              return;
            }
            toast({
              title: 'Iniciando llamada',
              description: `Conectando con ${p.nombre} (${p.telefono}) mediante el Motor de Asistentes IA...`,
            });
            await liveCallLifecycleService.executeLiveCall({
              callKey: p.patient_id || p.id,
              patient: {
                id: p.patient_id || p.id,
                nombre: p.nombre,
                telefono: p.telefono,
                documento: p.documento || p.cc || '',
                curso_vida: p.curso_vida || p.grupo_vida || '',
                hospital_id: user?.hospitalId || user?.hospital_id || null,
              },
              motivo: 'Seguimiento Clínico Telemonitoreo Res. 3280',
              source: 'Telemonitoreo 360',
              onSuccess: () => {
                toast({ title: '✅ Llamada efectiva completada', description: `Contacto real registrado para ${p.nombre}.` });
                loadData(false);
              },
              onFailure: (res) => {
                toast({
                  title: 'Llamada no contestada',
                  description: res?.message || `No se logró contacto con ${p.nombre}.`,
                  variant: 'destructive',
                });
              },
            });
          }}
        />
      )}

      {selectedEvidence && (
        <AIEvidenceModal
          evidence={selectedEvidence}
          onClose={() => setSelectedEvidence(null)}
          onIntervene={() => {
            const relatedAlert = alerts.find(a => a.id === selectedEvidence.alert_id);
            if (relatedAlert) {
              setSelectedAlertToIntervene(relatedAlert);
            }
          }}
        />
      )}

      {selectedAlertToIntervene && (
        <NursingInterventionModal
          alert={selectedAlertToIntervene}
          onClose={() => setSelectedAlertToIntervene(null)}
          onInterventionSaved={() => {
            loadData(false);
          }}
        />
      )}
    </Layout>
  );
};

export default TelemonitoringDashboardPage;
