// ============================================
// src/pages/PatientsPage.jsx - USANDO EDGE FUNCTION
// ============================================
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import CSVUploadDialog from '@/components/CSVUploadDialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Search, Plus, User, Users, Phone, MapPin, Edit, Trash2, Mail, ChevronLeft, ChevronRight, Sparkles, X, Loader2, ShieldCheck, Activity, Filter, Home, SlidersHorizontal } from 'lucide-react';
import { motion } from 'framer-motion';
import { useToast } from '@/components/ui/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { patientService } from '@/services/patientService';
import { familyGroupService } from '@/services/familyGroupService';
import { staffService } from '@/services/staffService';
import FamilyGroupsPanel from '@/components/FamilyGroupsPanel';
import { liveCallLifecycleService } from '@/services/liveCallLifecycleService';
import { useDailyCallQuota, DailyQuotaBadge } from '@/components/LiveCallButton';
import { ivrScheduleService } from '@/services/ivrScheduleService';
import { CURSOS_VIDA_LIST } from '@/services/cursoVidaConfig';
import { GRUPOS_RIESGO_CATALOG } from '@/services/gruposRiesgoCatalog';
import {
  CALI_IPS_SEDES,
  getCaliComunas,
  getCaliBarriosForComuna,
  getCaliCorregimientos,
  getCaliVeredasForCorregimiento,
  getCaliCentrosPobladosForCorregimiento,
} from '@/services/caliDivipola';
import { programToSpecialty, pickDoctorIdForPatient } from '@/pages/doctor/doctorUtils';
import PatientTelemetryTable from '@/components/PatientTelemetryTable';
import { getColombiaTodayIso, getStoredHospitalUuid } from '@/lib/sadiCore';
import { supabase } from '@/lib/supabase';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
} from "@/components/ui/alert-dialog";

const PatientsPage = () => {
  const [patients, setPatients] = useState([]);
  const [totalPatients, setTotalPatients] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [cursoFilter, setCursoFilter] = useState('todos');
  const [activeSectionTab, setActiveSectionTab] = useState('list'); // 'list' | 'families'
  const [showGroupedFilters, setShowGroupedFilters] = useState(false);
  const [filterFacets, setFilterFacets] = useState(null);
  const [groupedFilters, setGroupedFilters] = useState({
    department: '',
    city: '',
    zona: '',
    comuna: '',
    barrio: '',
    corregimiento: '',
    grupoRiesgo: '',
    familyFilter: 'todos',
    familyId: null,
    familyLabel: '',
    sex: '',
    ageGroup: 'todos',
    eps: '',
    telemetry: 'todos',
    contactChannel: 'todos',
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [patientToDelete, setPatientToDelete] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [creatingPatient, setCreatingPatient] = useState(false);
  const [selectedPatientIds, setSelectedPatientIds] = useState([]);
  const [showBulkDeleteDialog, setShowBulkDeleteDialog] = useState(false);
  const [showBulkAssignDialog, setShowBulkAssignDialog] = useState(false);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [doctors, setDoctors] = useState([]);
  const [loadingDoctors, setLoadingDoctors] = useState(false);
  const [bulkDoctorId, setBulkDoctorId] = useState('');
  const [callingPatientId, setCallingPatientId] = useState(null);
  const { user } = useAuth();
  const { toast } = useToast();
  const dailyQuota = useDailyCallQuota(user?.hospitalId || user?.hospital_id || null);
  const [syntheticLoading, setSyntheticLoading] = useState(false);
  const hasLoadedOnceRef = useRef(false);
  const requestSeqRef = useRef(0);

  const todayIso = useMemo(() => getColombiaTodayIso(new Date()), []);
  const caliComunasOptions = useMemo(() => getCaliComunas(), []);
  const caliCorregimientosOptions = useMemo(() => getCaliCorregimientos(), []);

  const RIPS_REGIMEN_OPTIONS = useMemo(() => ([
    { value: '01', label: '01 · Contributivo Cotizante' },
    { value: '02', label: '02 · Contributivo Beneficiario' },
    { value: '04', label: '04 · Subsidiado' },
    { value: '05', label: '05 · Sin Régimen / Vinculado' },
    { value: '06', label: '06 · Particular' },
    { value: '08', label: '08 · Especial / Excepción' },
  ]), []);

  const INITIAL_NEW_PATIENT = {
    nombre: '',
    apellido: '',
    tipo_documento: 'CC',
    cedula: '',
    telefono: '',
    email: '',
    fecha_nacimiento: '',
    genero: 'M',
    gestante: false,
    ciudad: 'Santiago de Cali',
    zona: 'Urbana',
    comuna: '',
    barrio: '',
    corregimiento: '',
    vereda: '',
    centro_poblado: '',
    direccion: '',
    eps: '',
    ips_asignada: '',
    tipo_usuario_rips: '01',
    grupos_riesgo: [],
    programa: '',
    telemetria: false,
    sms_opt_in: true,
  };

  // Estado para nuevo paciente
  const [newPatient, setNewPatient] = useState(INITIAL_NEW_PATIENT);

  // Vista previa automática de Edad y Curso de Vida Res. 3280 según Fecha de Nacimiento + Gestante
  const newPatientCursoPreview = useMemo(() => {
    if (newPatient.genero === 'F' && newPatient.gestante) {
      return { edad: null, curso: 'Materno-Perinatal / Preventivo de la Mujer', prioridad: 'Prioridad P1 (RIAMP)' };
    }
    if (!newPatient.fecha_nacimiento || !/^\d{4}-\d{2}-\d{2}$/.test(newPatient.fecha_nacimiento)) {
      return null;
    }
    const [by, bm, bd] = newPatient.fecha_nacimiento.split('-').map(Number);
    const [ty, tm, td] = todayIso.split('-').map(Number);
    let age = ty - by;
    if (tm < bm || (tm === bm && td < bd)) age -= 1;
    if (age < 0 || age > 125) return null;
    let curso = 'Adultez (29–59 años)';
    if (age <= 5) curso = 'Primera Infancia (0–5 años)';
    else if (age <= 11) curso = 'Infancia (6–11 años)';
    else if (age <= 17) curso = 'Adolescencia (12–17 años)';
    else if (age <= 28) curso = 'Juventud (18–28 años)';
    else if (age >= 60) curso = 'Vejez (60+ años)';
    return {
      edad: age,
      curso,
      prioridad: (newPatient.grupos_riesgo || []).length > 0 ? 'Prioridad Clínica P2–P4' : 'Ruta Preventiva Res. 3280',
    };
  }, [newPatient.fecha_nacimiento, newPatient.genero, newPatient.gestante, newPatient.grupos_riesgo, todayIso]);

  const newPatientBarriosOptions = useMemo(
    () => (newPatient.comuna ? getCaliBarriosForComuna(newPatient.comuna) : []),
    [newPatient.comuna]
  );
  const newPatientVeredasOptions = useMemo(
    () => (newPatient.corregimiento ? getCaliVeredasForCorregimiento(newPatient.corregimiento) : []),
    [newPatient.corregimiento]
  );
  const newPatientCentrosPobladosOptions = useMemo(
    () => (newPatient.corregimiento ? getCaliCentrosPobladosForCorregimiento(newPatient.corregimiento) : []),
    [newPatient.corregimiento]
  );

  // Estado para editar paciente
  const [editPatient, setEditPatient] = useState({
    nombre: '',
    telefono: '',
    fechaNacimiento: '',
    sexo: 'M',
    ciudad: '',
    zona: 'Urbana',
    barrio: '',
    comuna: '',
    corregimiento: '',
    vereda: '',
    centro_poblado: '',
    eps: '',
    ips_asignada: '',
    tipo_usuario_rips: '01',
    grupos_riesgo: [],
    telemetria: false,
    programa: '',
    email: '',
    cc: '',
    direccion: ''
  });

  useEffect(() => {
    const trimmed = searchTerm.trim();
    // Invalidar inmediatamente cualquier petición en vuelo previa al cambiar el texto
    if (trimmed !== debouncedSearch) {
      requestSeqRef.current += 1;
      if (hasLoadedOnceRef.current) setTableLoading(true);
    }
    const t = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(trimmed);
    }, 260);
    return () => clearTimeout(t);
  }, [searchTerm]);

  useEffect(() => {
    const hospId = user?.hospitalId || user?.hospital_id || null;
    if (!hospId) return;
    let active = true;
    familyGroupService.getFilterFacets(hospId).then((res) => {
      if (active && res.success && res.data) {
        setFilterFacets(res.data);
      }
    });
    return () => { active = false; };
  }, [user?.hospitalId, user?.hospital_id]);

  const activeGroupedFiltersCount = useMemo(() => {
    let cnt = 0;
    if (groupedFilters.department) cnt++;
    if (groupedFilters.city) cnt++;
    if (groupedFilters.zona) cnt++;
    if (groupedFilters.comuna) cnt++;
    if (groupedFilters.barrio) cnt++;
    if (groupedFilters.corregimiento) cnt++;
    if (groupedFilters.grupoRiesgo) cnt++;
    if (groupedFilters.familyFilter && groupedFilters.familyFilter !== 'todos') cnt++;
    if (groupedFilters.familyId) cnt++;
    if (groupedFilters.sex) cnt++;
    if (groupedFilters.ageGroup && groupedFilters.ageGroup !== 'todos') cnt++;
    if (groupedFilters.eps) cnt++;
    if (groupedFilters.telemetry && groupedFilters.telemetry !== 'todos') cnt++;
    if (groupedFilters.contactChannel && groupedFilters.contactChannel !== 'todos') cnt++;
    return cnt;
  }, [groupedFilters]);

  const facetBarriosForSelectedComuna = useMemo(() => {
    const all = Array.isArray(filterFacets?.barrios) ? filterFacets.barrios : [];
    if (!groupedFilters.comuna) return all.slice(0, 200);
    return all.filter((b) => String(b.comuna || '').toLowerCase() === groupedFilters.comuna.toLowerCase());
  }, [filterFacets?.barrios, groupedFilters.comuna]);

  const updateGroupedFilter = (patch) => {
    setGroupedFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  };

  const resetAllGroupedFilters = () => {
    setCursoFilter('todos');
    setSearchTerm('');
    setDebouncedSearch('');
    setGroupedFilters({
      department: '',
      city: '',
      zona: '',
      comuna: '',
      barrio: '',
      corregimiento: '',
      grupoRiesgo: '',
      familyFilter: 'todos',
      familyId: null,
      familyLabel: '',
      sex: '',
      ageGroup: 'todos',
      eps: '',
      telemetry: 'todos',
      contactChannel: 'todos',
    });
    setPage(1);
  };

  useEffect(() => {
    loadPatients(!hasLoadedOnceRef.current);
  }, [user, page, pageSize, cursoFilter, debouncedSearch, groupedFilters]);

  const loadPatients = async (showFullSpinner = false, overrides = {}) => {
    const reqId = ++requestSeqRef.current;
    const effectivePage = overrides.page ?? page;
    const effectiveSearch = overrides.search !== undefined ? overrides.search : debouncedSearch;
    const effectiveCurso = overrides.cursoVida ?? cursoFilter;
    const gf = overrides.groupedFilters || groupedFilters;

    if (showFullSpinner && !hasLoadedOnceRef.current) setLoading(true);
    else setTableLoading(true);
    try {
      const result = await patientService.getFilteredPaginated({
        page: effectivePage,
        pageSize,
        search: effectiveSearch,
        cursoVida: effectiveCurso,
        department: gf.department,
        city: gf.city,
        zona: gf.zona,
        comuna: gf.comuna,
        barrio: gf.barrio,
        corregimiento: gf.corregimiento,
        grupoRiesgo: gf.grupoRiesgo,
        familyFilter: gf.familyFilter,
        familyId: gf.familyId,
        sex: gf.sex,
        ageGroup: gf.ageGroup,
        eps: gf.eps,
        telemetry: gf.telemetry,
        contactChannel: gf.contactChannel,
      });

      // Descartar respuestas antiguas si el usuario ya lanzó una búsqueda más reciente
      if (reqId !== requestSeqRef.current) return;

      if (result.success && result.data) {
        hasLoadedOnceRef.current = true;
        setPatients(result.data);
        setTotalPatients(Number(result.totalCount ?? result.data.length));
      } else {
        hasLoadedOnceRef.current = true;
        toast({
          title: "Error al cargar pacientes",
          description: result.error || "No se pudieron cargar los datos",
          variant: "destructive"
        });
      }
    } catch (error) {
      if (reqId !== requestSeqRef.current) return;
      hasLoadedOnceRef.current = true;
      console.error('❌ Error loading patients:', error);
      toast({
        title: "Error de conexión",
        description: "No se pudo conectar con la base de datos",
        variant: "destructive"
      });
    } finally {
      if (reqId === requestSeqRef.current) {
        setLoading(false);
        setTableLoading(false);
      }
    }
  };

  const handleCallPatient = async (patient) => {
    if (!patient) return;
    setCallingPatientId(patient.id);
    try {
      await liveCallLifecycleService.executeLiveCall({
        targetKey: patient.id,
        phoneNumber: patient.telefono,
        patientData: {
          patientId: patient.patient_id || patient.id,
          hospitalId: patient.hospitalId || user?.hospitalId || user?.hospital_id || null,
          doctorId: user?.doctor_id || null,
          nombre: patient.nombre,
          documento: patient.cc || patient.documento || '',
          programa3280: patient.programa || patient.program || 'Valoración Preventiva Res. 3280',
          motivoLlamada: `Llamada Individual · ${patient.curso_vida || 'Atención Preventiva'}`,
          cursoVida: patient.curso_vida || patient.grupo_vida || '',
          curso_vida: patient.curso_vida || patient.grupo_vida || '',
          curso_vida_key: patient.curso_vida_key || null,
          birthdate: patient.fechaNacimiento || patient.birthdate || null,
          edad: patient.edad ?? null,
          direccion: patient.direccion || 'Santiago de Cali',
        },
        antiVoicemailConfig: ivrScheduleService.getConfig(),
        onSuccess: (res) => {
          toast({
            title: "Llamada exitosa registrada",
            description: `${patient.nombre} atendido (${res.durationSeconds}s). Cupo diario restante: ${res.quota?.remainingToday ?? dailyQuota.remainingToday} / ${res.quota?.dailyCap ?? 500}.`,
          });
          loadPatients(false);
        },
        onFailure: (err) => {
          toast({
            title: "Fallo al Contactar",
            description: err?.message || `No fue posible contactar a ${patient.nombre}.`,
            variant: "destructive",
          });
        },
      });
    } finally {
      setCallingPatientId(null);
    }
  };

  // Crear paciente usando la función del Núcleo SADI (create-patient)
  const handleAddPatient = async (e) => {
    e.preventDefault();
    setCreatingPatient(true);

    try {
      const nombreTrim = String(newPatient.nombre || '').trim();
      const apellidoTrim = String(newPatient.apellido || '').trim();
      const cedulaTrim = String(newPatient.cedula || '').trim();
      const telefonoRaw = String(newPatient.telefono || '').trim();
      const telefonoDigits = telefonoRaw.replace(/\D/g, '');
      const emailTrim = String(newPatient.email || '').trim().toLowerCase();
      const direccionTrim = String(newPatient.direccion || '').trim();
      const ciudadTrim = String(newPatient.ciudad || '').trim();
      const zonaVal = newPatient.zona === 'Rural' ? 'Rural' : 'Urbana';

      if (!nombreTrim || !apellidoTrim || !cedulaTrim) {
        toast({
          title: "Campos obligatorios",
          description: "Complete nombres, apellidos y número de documento del paciente.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (telefonoDigits.length < 10) {
        toast({
          title: "Teléfono inválido",
          description: "Ingresa un número celular válido de 10 dígitos (ej. 3001234567) para habilitar llamadas y SMS.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (!newPatient.fecha_nacimiento || newPatient.fecha_nacimiento > todayIso) {
        toast({
          title: "Fecha de nacimiento obligatoria",
          description: "Ingresa una fecha de nacimiento válida (no futura) para clasificar el Curso de Vida Res. 3280.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (!ciudadTrim || !direccionTrim) {
        toast({
          title: "Ubicación obligatoria",
          description: "Completa el municipio/ciudad y la dirección de residencia para el Mapa de Campañas y visitas.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (zonaVal === 'Urbana' && (!String(newPatient.comuna || '').trim() || !String(newPatient.barrio || '').trim())) {
        toast({
          title: "Comuna y barrio requeridos",
          description: "En zona Urbana, indica la Comuna y el Barrio para georreferenciar correctamente al paciente.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (zonaVal === 'Rural' && !String(newPatient.corregimiento || '').trim()) {
        toast({
          title: "Corregimiento requerido",
          description: "En zona Rural, selecciona el Corregimiento del paciente.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      if (emailTrim && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) {
        toast({
          title: "Correo electrónico inválido",
          description: "Verifique el formato del correo electrónico o déjelo vacío.",
          variant: "destructive"
        });
        setCreatingPatient(false);
        return;
      }

      const resolvedHospitalId =
        user?.hospitalId ||
        user?.hospital_id ||
        getStoredHospitalUuid();

      const timeoutMs = 25000;
      const invokePromise = supabase.functions.invoke('create-patient', {
        body: {
          email: emailTrim || null,
          nombre: nombreTrim,
          apellido: apellidoTrim,
          tipo_documento: newPatient.tipo_documento || 'CC',
          cedula: cedulaTrim,
          telefono: telefonoRaw,
          fecha_nacimiento: newPatient.fecha_nacimiento,
          genero: newPatient.genero || 'M',
          gestante: Boolean(newPatient.genero === 'F' && newPatient.gestante),
          ciudad: ciudadTrim,
          zona: zonaVal,
          comuna: zonaVal === 'Urbana' ? String(newPatient.comuna || '').trim() || null : null,
          barrio: zonaVal === 'Urbana' ? String(newPatient.barrio || '').trim() || null : null,
          corregimiento: zonaVal === 'Rural' ? String(newPatient.corregimiento || '').trim() || null : null,
          vereda: zonaVal === 'Rural' ? String(newPatient.vereda || '').trim() || null : null,
          centro_poblado: zonaVal === 'Rural' ? String(newPatient.centro_poblado || '').trim() || null : null,
          direccion: direccionTrim,
          eps: String(newPatient.eps || '').trim() || null,
          ips_asignada: String(newPatient.ips_asignada || '').trim() || null,
          tipo_usuario_rips: newPatient.tipo_usuario_rips || '01',
          grupos_riesgo: Array.isArray(newPatient.grupos_riesgo) ? newPatient.grupos_riesgo : [],
          programa: String(newPatient.programa || '').trim() || null,
          telemetria: Boolean(newPatient.telemetria),
          sms_opt_in: Boolean(newPatient.sms_opt_in),
          hospital_id: resolvedHospitalId,
          caller_email: user?.email || null,
        }
      });

      const { data, error } = await Promise.race([
        invokePromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs))
      ]);

      if (error) {
        throw new Error(error.message || 'Error al registrar paciente');
      }

      if (data && data.success) {
        const createdName = data.patient?.name || `${nombreTrim} ${apellidoTrim}`.trim();
        toast({
          title: "Paciente registrado",
          description: `${createdName} (${newPatient.tipo_documento || 'CC'} ${cedulaTrim}) fue agregado correctamente al censo SADI.`,
          duration: 6000,
        });

        setShowAddDialog(false);
        setNewPatient(INITIAL_NEW_PATIENT);
        setPage(1);
        await loadPatients(false, { page: 1 });
      } else {
        throw new Error(data?.error || 'Error desconocido al registrar paciente');
      }
    } catch (error) {
      console.error('Error adding patient:', error);

      if (error.message === 'timeout') {
        toast({
          title: "Tiempo de espera agotado",
          description: "El registro tardó más de lo esperado. Verifica si el paciente ya aparece en el listado.",
          variant: "destructive"
        });
        await loadPatients(false);
      } else {
        toast({
          title: "No se pudo registrar el paciente",
          description: error.message || "Ocurrió un error inesperado",
          variant: "destructive"
        });
      }
    } finally {
      setCreatingPatient(false);
    }
  };

  const handleEditPatient = async (e) => {
    e.preventDefault();
    
    if (!selectedPatient) return;
    
    try {
      const result = await patientService.update(selectedPatient.id, editPatient);
      
      if (result.success) {
        toast({
          title: "✅ Paciente actualizado",
          description: "Los datos se han actualizado exitosamente",
        });
        
        await loadPatients();
        setShowEditDialog(false);
        setSelectedPatient(null);
      } else {
        toast({
          title: "Error",
          description: result.error || "No se pudo actualizar el paciente",
          variant: "destructive"
        });
      }
    } catch (error) {
      console.error('Error updating patient:', error);
      toast({
        title: "Error",
        description: "Ocurrió un error al actualizar el paciente",
        variant: "destructive"
      });
    }
  };

  const handleDeletePatient = async () => {
    if (!patientToDelete) return;
    
    try {
      const result = await patientService.delete(patientToDelete.id);
      
      if (result.success) {
        toast({
          title: "✅ Paciente eliminado",
          description: "El paciente ha sido eliminado exitosamente",
        });
        
        await loadPatients();
        setPatientToDelete(null);
      } else {
        toast({
          title: "Error",
          description: result.error || "No se pudo eliminar el paciente",
          variant: "destructive"
        });
      }
    } catch (error) {
      console.error('Error deleting patient:', error);
      toast({
        title: "Error",
        description: "Ocurrió un error al eliminar el paciente",
        variant: "destructive"
      });
    }
  };

  const openEditDialog = (patient) => {
    setSelectedPatient(patient);
    const hasTelemetry =
      Array.isArray(patient.dispositivos_caseros) && patient.dispositivos_caseros.length > 0;
    setEditPatient({
      nombre: patient.nombre || '',
      telefono: patient.telefono || '',
      fechaNacimiento: patient.fechaNacimiento || '',
      sexo: patient.sexo || 'M',
      ciudad: patient.ciudad || 'Santiago de Cali',
      zona: patient.zona === 'Rural' ? 'Rural' : 'Urbana',
      barrio: patient.barrio || '',
      comuna: patient.comuna || '',
      corregimiento: patient.corregimiento || '',
      vereda: patient.vereda || '',
      centro_poblado: patient.centro_poblado || '',
      eps: patient.eps || '',
      ips_asignada: patient.ips_asignada || '',
      tipo_usuario_rips: patient.tipo_usuario_rips || '01',
      grupos_riesgo: Array.isArray(patient.grupos_riesgo) ? patient.grupos_riesgo : [],
      telemetria: hasTelemetry,
      programa: patient.programa || '',
      email: patient.email || '',
      cc: patient.cc || '',
      direccion: patient.direccion || ''
    });
    setShowEditDialog(true);
  };

  const filteredPatients = patients;
  const totalPages = Math.max(1, Math.ceil(totalPatients / pageSize));

  const filteredPatientIds = useMemo(() => filteredPatients.map((p) => p.id), [filteredPatients]);
  const selectedIdSet = useMemo(() => new Set(selectedPatientIds), [selectedPatientIds]);
  const selectedCount = selectedPatientIds.length;
  const allFilteredSelected = useMemo(() => {
    if (filteredPatientIds.length === 0) return false;
    return filteredPatientIds.every((id) => selectedIdSet.has(id));
  }, [filteredPatientIds, selectedIdSet]);
  const someFilteredSelected = useMemo(() => {
    if (filteredPatientIds.length === 0) return false;
    return filteredPatientIds.some((id) => selectedIdSet.has(id)) && !allFilteredSelected;
  }, [allFilteredSelected, filteredPatientIds, selectedIdSet]);

  const selectAllRef = useRef(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected]);

  const togglePatientSelection = (patientId) => {
    const id = String(patientId || '').trim();
    if (!id) return;
    setSelectedPatientIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return [...prev, id];
    });
  };

  const toggleSelectAllFiltered = () => {
    if (filteredPatientIds.length === 0) return;
    setSelectedPatientIds((prev) => {
      const prevSet = new Set(prev);
      const shouldSelectAll = !filteredPatientIds.every((id) => prevSet.has(id));
      if (shouldSelectAll) {
        const merged = new Set([...prevSet, ...filteredPatientIds]);
        return Array.from(merged);
      }
      const filteredSet = new Set(filteredPatientIds);
      return prev.filter((id) => !filteredSet.has(id));
    });
  };

  const clearSelection = () => setSelectedPatientIds([]);

  useEffect(() => {
    setDoctors([]);
    setBulkDoctorId('');
  }, [user?.hospitalId, user?.hospital_id]);

  const ensureDoctorsLoaded = async () => {
    if (loadingDoctors) return;
    if (doctors.length > 0) return;
    setLoadingDoctors(true);
    try {
      const res = await staffService.getAll(user?.hospitalId || user?.hospital_id || null);
      if (!res.success) {
        toast({
          title: "Error",
          description: res.error || "No se pudieron cargar los doctores",
          variant: "destructive",
        });
        setDoctors([]);
        return;
      }
      const active = (res.data || []).filter((d) => d?.is_active);
      setDoctors(active);
    } finally {
      setLoadingDoctors(false);
    }
  };

  const handleBulkDelete = async () => {
    const ids = selectedPatientIds.map((id) => String(id || '').trim()).filter(Boolean);
    if (ids.length === 0) {
      setShowBulkDeleteDialog(false);
      return;
    }

    setBulkProcessing(true);
    try {
      const settled = await Promise.allSettled(ids.map((id) => patientService.delete(id)));
      const failed = [];
      let successCount = 0;

      settled.forEach((res, i) => {
        if (res.status === 'fulfilled' && res.value?.success) {
          successCount += 1;
          return;
        }
        const reason =
          res.status === 'rejected'
            ? res.reason?.message || String(res.reason)
            : res.value?.error || 'No se pudo eliminar';
        failed.push({ id: ids[i], error: reason });
      });

      if (failed.length === 0) {
        toast({
          title: "✅ Eliminación completada",
          description: `Se eliminaron ${successCount} pacientes.`,
        });
        clearSelection();
      } else {
        toast({
          title: "Eliminación con errores",
          description: `Eliminados: ${successCount}. Fallidos: ${failed.length}.`,
          variant: "destructive",
        });
        setSelectedPatientIds(failed.map((f) => f.id));
      }

      await loadPatients(false);
    } catch (error) {
      toast({
        title: "Error",
        description: error?.message || "Ocurrió un error al eliminar pacientes",
        variant: "destructive",
      });
    } finally {
      setBulkProcessing(false);
      setShowBulkDeleteDialog(false);
    }
  };

  const handleBulkAssignDoctor = async () => {
    const ids = selectedPatientIds.map((id) => String(id || '').trim()).filter(Boolean);
    if (ids.length === 0) {
      setShowBulkAssignDialog(false);
      return;
    }

    const normalizedDoctorId = bulkDoctorId === '__none__' ? null : String(bulkDoctorId || '').trim();
    if (normalizedDoctorId !== null && !normalizedDoctorId) {
      toast({
        title: "Selecciona un doctor",
        description: "Elige un doctor para asignar o selecciona 'Sin doctor'.",
        variant: "destructive",
      });
      return;
    }

    setBulkProcessing(true);
    try {
      const res = await patientService.assignDoctorBulk(ids, normalizedDoctorId);
      if (!res.success) {
        const msg = String(res.error || '');
        const missingColumn =
          msg.toLowerCase().includes('column') &&
          msg.toLowerCase().includes('doctor_id') &&
          (msg.toLowerCase().includes('does not exist') || msg.toLowerCase().includes('no existe'));

        toast({
          title: "No se pudo asignar doctor",
          description: missingColumn
            ? 'Falta la columna doctor_id en la tabla patients. Agrega doctor_id UUID (FK a staff.doctor_id).'
            : (res.error || 'Error asignando doctor'),
          variant: "destructive",
          duration: 7000,
        });
        return;
      }

      toast({
        title: "✅ Doctores asignados",
        description: `Se actualizó la asignación en ${res.updated} pacientes.`,
      });

      clearSelection();
      setBulkDoctorId('');
      setShowBulkAssignDialog(false);
      await loadPatients(false);
    } catch (error) {
      toast({
        title: "Error",
        description: error?.message || "Ocurrió un error al asignar doctor",
        variant: "destructive",
      });
    } finally {
      setBulkProcessing(false);
    }
  };

  if (loading) {
    return (
      <Layout>
        <div className="flex items-center justify-center h-96">
          <div className="flex flex-col items-center gap-4">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 dark:border-blue-400"></div>
            <p className="text-gray-600 dark:text-slate-400">Cargando pacientes...</p>
          </div>
        </div>
      </Layout>
    );
  }

  const modalInputClass =
    'w-full mt-1 px-3 py-2 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500';

  return (
    <Layout>
      <Helmet>
        <title>Pacientes - SADI</title>
      </Helmet>

      <div className="space-y-6">
        {/* Cabecera Principal Homogénea SADI */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 transition-colors">
          <div>
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-blue-600 rounded-xl text-white shadow-md shadow-blue-500/20">
                <Users className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                  Pacientes
                </h1>
                <div className="text-sm text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                  <span>Censo oficial y telemonitoreo clínico de pacientes registrados en el hospital •</span>
                  <span className="font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800/60 text-xs">
                    {totalPatients.toLocaleString('es-CO')} pacientes vinculados
                  </span>
                  <DailyQuotaBadge
                    quota={dailyQuota}
                    testId="patients-daily-quota-badge"
                    variant="soft"
                    className="py-0.5"
                  />
                </div>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(user.role === 'hospital_admin' || user.role === 'operator') && (
              <CSVUploadDialog 
                hospitalId={user.hospitalId}
                onUploadComplete={() => loadPatients(false)}
              />
            )}
            
            <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
              <DialogTrigger asChild>
                <Button className="bg-blue-600 hover:bg-blue-700 text-white font-medium shadow-md shadow-blue-600/20 flex items-center gap-2">
                  <Plus className="h-4 w-4" />
                  <span>Agregar Paciente</span>
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Agregar Nuevo Paciente</DialogTitle>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                    Campos con <span className="text-red-500 font-bold">*</span> son requisitos mínimos para clasificación Res. 3280, llamadas/SMS, Mapa de Campañas y RIPS.
                  </p>
                </DialogHeader>
                <form onSubmit={handleAddPatient} className="space-y-5">
                  {/* SECCIÓN 1: IDENTIFICACIÓN Y CONTACTO */}
                  <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-900/40 p-4">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                      <User className="h-3.5 w-3.5" />
                      <span>1. Identificación y Contacto</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="nombre">Nombres *</Label>
                        <input
                          id="nombre"
                          type="text"
                          placeholder="Ej. María Camila"
                          value={newPatient.nombre}
                          onChange={(e) => setNewPatient({ ...newPatient, nombre: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                      <div>
                        <Label htmlFor="apellido">Apellidos *</Label>
                        <input
                          id="apellido"
                          type="text"
                          placeholder="Ej. Gómez Rivera"
                          value={newPatient.apellido}
                          onChange={(e) => setNewPatient({ ...newPatient, apellido: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <Label htmlFor="tipo_documento">Tipo Doc. *</Label>
                        <select
                          id="tipo_documento"
                          value={newPatient.tipo_documento}
                          onChange={(e) => setNewPatient({ ...newPatient, tipo_documento: e.target.value })}
                          className={modalInputClass}
                          required
                        >
                          <option value="CC">CC · Cédula de Ciudadanía</option>
                          <option value="TI">TI · Tarjeta de Identidad</option>
                          <option value="RC">RC · Registro Civil</option>
                          <option value="CE">CE · Cédula de Extranjería</option>
                          <option value="PPT">PPT · Permiso Protección Temporal</option>
                          <option value="PA">PA · Pasaporte</option>
                          <option value="CN">CN · Certificado Nacido Vivo</option>
                          <option value="MS">MS · Menor sin Identificación</option>
                          <option value="AS">AS · Adulto sin Identificación</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <Label htmlFor="cedula">Número de Documento *</Label>
                        <input
                          id="cedula"
                          type="text"
                          placeholder="Sin puntos ni espacios"
                          value={newPatient.cedula}
                          onChange={(e) => setNewPatient({ ...newPatient, cedula: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="telefono">Teléfono Celular (10 dígitos) *</Label>
                        <input
                          id="telefono"
                          type="tel"
                          placeholder="Ej. 3001234567"
                          value={newPatient.telefono}
                          onChange={(e) => setNewPatient({ ...newPatient, telefono: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                      <div>
                        <Label htmlFor="email">Correo Electrónico (habilita canal E-mail)</Label>
                        <div className="relative">
                          <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                          <input
                            id="email"
                            type="email"
                            value={newPatient.email}
                            onChange={(e) => setNewPatient({ ...newPatient, email: e.target.value })}
                            className={`${modalInputClass} pl-10`}
                            placeholder="paciente@correo.com"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="fecha_nacimiento">Fecha de Nacimiento *</Label>
                        <input
                          id="fecha_nacimiento"
                          type="date"
                          max={todayIso}
                          value={newPatient.fecha_nacimiento}
                          onChange={(e) => setNewPatient({ ...newPatient, fecha_nacimiento: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                      <div>
                        <Label htmlFor="genero">Sexo Biológico *</Label>
                        <select
                          id="genero"
                          value={newPatient.genero}
                          onChange={(e) =>
                            setNewPatient({
                              ...newPatient,
                              genero: e.target.value,
                              gestante: e.target.value === 'F' ? newPatient.gestante : false,
                            })
                          }
                          className={modalInputClass}
                          required
                        >
                          <option value="M">Masculino</option>
                          <option value="F">Femenino</option>
                        </select>
                      </div>
                    </div>

                    {newPatient.genero === 'F' && (
                      <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/30 cursor-pointer text-xs">
                        <input
                          type="checkbox"
                          checked={Boolean(newPatient.gestante)}
                          onChange={(e) => setNewPatient({ ...newPatient, gestante: e.target.checked })}
                          className="h-4 w-4 rounded text-rose-600 focus:ring-rose-500"
                        />
                        <span className="font-semibold text-rose-900 dark:text-rose-200">
                          Paciente gestante / en puerperio (activa automáticamente Ruta Materno-Perinatal RIAMP · Prioridad P1)
                        </span>
                      </label>
                    )}

                    {newPatientCursoPreview && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
                        <span>
                          <strong>Curso de Vida automático:</strong> {newPatientCursoPreview.curso}
                          {newPatientCursoPreview.edad !== null ? ` (${newPatientCursoPreview.edad} años)` : ''}
                        </span>
                        <span className="font-bold text-blue-700 dark:text-blue-300">
                          {newPatientCursoPreview.prioridad}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* SECCIÓN 2: UBICACIÓN TERRITORIAL (MAPA DE CAMPAÑAS Y FILTROS) */}
                  <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-900/40 p-4">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      <MapPin className="h-3.5 w-3.5" />
                      <span>2. Ubicación Territorial (Mapa y Campañas)</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="ciudad">Municipio / Ciudad *</Label>
                        <input
                          id="ciudad"
                          type="text"
                          value={newPatient.ciudad}
                          onChange={(e) => setNewPatient({ ...newPatient, ciudad: e.target.value })}
                          className={modalInputClass}
                          required
                        />
                      </div>
                      <div>
                        <Label htmlFor="zona">Zona de Residencia *</Label>
                        <select
                          id="zona"
                          value={newPatient.zona}
                          onChange={(e) =>
                            setNewPatient({
                              ...newPatient,
                              zona: e.target.value,
                              comuna: '',
                              barrio: '',
                              corregimiento: '',
                              vereda: '',
                              centro_poblado: '',
                            })
                          }
                          className={modalInputClass}
                          required
                        >
                          <option value="Urbana">Urbana (Comuna y Barrio)</option>
                          <option value="Rural">Rural (Corregimiento / Vereda)</option>
                        </select>
                      </div>
                    </div>

                    {newPatient.zona === 'Urbana' ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="comuna">Comuna *</Label>
                          <input
                            id="comuna"
                            type="text"
                            list="sadi-comunas-list"
                            placeholder="Ej. Comuna 10"
                            value={newPatient.comuna}
                            onChange={(e) => setNewPatient({ ...newPatient, comuna: e.target.value, barrio: '' })}
                            className={modalInputClass}
                            required
                          />
                          <datalist id="sadi-comunas-list">
                            {caliComunasOptions.map((c) => (
                              <option key={c} value={c} />
                            ))}
                          </datalist>
                        </div>
                        <div>
                          <Label htmlFor="barrio">Barrio *</Label>
                          <input
                            id="barrio"
                            type="text"
                            list="sadi-barrios-list"
                            placeholder="Ej. San Fernando"
                            value={newPatient.barrio}
                            onChange={(e) => setNewPatient({ ...newPatient, barrio: e.target.value })}
                            className={modalInputClass}
                            required
                          />
                          <datalist id="sadi-barrios-list">
                            {newPatientBarriosOptions.map((b) => (
                              <option key={b} value={b} />
                            ))}
                          </datalist>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <Label htmlFor="corregimiento">Corregimiento *</Label>
                          <input
                            id="corregimiento"
                            type="text"
                            list="sadi-corregimientos-list"
                            placeholder="Ej. La Buitrera"
                            value={newPatient.corregimiento}
                            onChange={(e) =>
                              setNewPatient({
                                ...newPatient,
                                corregimiento: e.target.value,
                                vereda: '',
                                centro_poblado: '',
                              })
                            }
                            className={modalInputClass}
                            required
                          />
                          <datalist id="sadi-corregimientos-list">
                            {caliCorregimientosOptions.map((c) => (
                              <option key={c} value={c} />
                            ))}
                          </datalist>
                        </div>
                        <div>
                          <Label htmlFor="vereda">Vereda</Label>
                          <input
                            id="vereda"
                            type="text"
                            list="sadi-veredas-list"
                            placeholder="Opcional"
                            value={newPatient.vereda}
                            onChange={(e) => setNewPatient({ ...newPatient, vereda: e.target.value })}
                            className={modalInputClass}
                          />
                          <datalist id="sadi-veredas-list">
                            {newPatientVeredasOptions.map((v) => (
                              <option key={v} value={v} />
                            ))}
                          </datalist>
                        </div>
                        <div>
                          <Label htmlFor="centro_poblado">Centro Poblado</Label>
                          <input
                            id="centro_poblado"
                            type="text"
                            list="sadi-cp-list"
                            placeholder="Opcional"
                            value={newPatient.centro_poblado}
                            onChange={(e) => setNewPatient({ ...newPatient, centro_poblado: e.target.value })}
                            className={modalInputClass}
                          />
                          <datalist id="sadi-cp-list">
                            {newPatientCentrosPobladosOptions.map((cp) => (
                              <option key={cp} value={cp} />
                            ))}
                          </datalist>
                        </div>
                      </div>
                    )}

                    <div>
                      <Label htmlFor="direccion">Dirección de Residencia *</Label>
                      <input
                        id="direccion"
                        type="text"
                        placeholder="Ej. Calle 5 # 38-25 Apto 201"
                        value={newPatient.direccion}
                        onChange={(e) => setNewPatient({ ...newPatient, direccion: e.target.value })}
                        className={modalInputClass}
                        required
                      />
                    </div>
                  </div>

                  {/* SECCIÓN 3: PERFIL CLÍNICO, ASEGURAMIENTO Y RIPS */}
                  <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-900/40 p-4">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
                      <Activity className="h-3.5 w-3.5" />
                      <span>3. Perfil Clínico, Aseguramiento y RIPS</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <Label htmlFor="eps">EPS / Asegurador</Label>
                        <input
                          id="eps"
                          type="text"
                          placeholder="Ej. Nueva EPS, Sura, Emssanar"
                          value={newPatient.eps}
                          onChange={(e) => setNewPatient({ ...newPatient, eps: e.target.value })}
                          className={modalInputClass}
                        />
                      </div>
                      <div>
                        <Label htmlFor="ips_asignada">IPS / Sede Primaria</Label>
                        <input
                          id="ips_asignada"
                          type="text"
                          list="sadi-ips-sedes-list"
                          placeholder="Sede de atención"
                          value={newPatient.ips_asignada}
                          onChange={(e) => setNewPatient({ ...newPatient, ips_asignada: e.target.value })}
                          className={modalInputClass}
                        />
                        <datalist id="sadi-ips-sedes-list">
                          {CALI_IPS_SEDES.map((s) => (
                            <option key={s} value={s} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <Label htmlFor="tipo_usuario_rips">Régimen (RIPS)</Label>
                        <select
                          id="tipo_usuario_rips"
                          value={newPatient.tipo_usuario_rips}
                          onChange={(e) => setNewPatient({ ...newPatient, tipo_usuario_rips: e.target.value })}
                          className={modalInputClass}
                        >
                          {RIPS_REGIMEN_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <Label className="text-xs font-semibold">
                          Grupos de Riesgo Clínicos (opcional · dejar vacío si es población general)
                        </Label>
                        {(newPatient.grupos_riesgo || []).length > 0 && (
                          <button
                            type="button"
                            onClick={() => setNewPatient({ ...newPatient, grupos_riesgo: [] })}
                            className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 underline"
                          >
                            Limpiar ({newPatient.grupos_riesgo.length})
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-2">
                        {GRUPOS_RIESGO_CATALOG.map((rg) => {
                          const checked = (newPatient.grupos_riesgo || []).includes(rg.nombre);
                          return (
                            <label
                              key={rg.id}
                              className={`flex items-start gap-2 p-1.5 rounded-md cursor-pointer text-[11px] transition-colors ${
                                checked
                                  ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200 font-semibold'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const curr = Array.isArray(newPatient.grupos_riesgo) ? newPatient.grupos_riesgo : [];
                                  const next = checked
                                    ? curr.filter((x) => x !== rg.nombre)
                                    : [...curr, rg.nombre];
                                  setNewPatient({ ...newPatient, grupos_riesgo: next });
                                }}
                                className="mt-0.5 h-3.5 w-3.5 rounded text-indigo-600 shrink-0"
                              />
                              <span className="leading-tight">{rg.nombre}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
                      <div>
                        <Label htmlFor="telemetria">Dispositivo de Telemetría en Hogar</Label>
                        <select
                          id="telemetria"
                          value={newPatient.telemetria ? 'si' : 'no'}
                          onChange={(e) => setNewPatient({ ...newPatient, telemetria: e.target.value === 'si' })}
                          className={modalInputClass}
                        >
                          <option value="no">No</option>
                          <option value="si">Sí</option>
                        </select>
                      </div>
                      <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 cursor-pointer text-xs mt-4 sm:mt-5">
                        <input
                          type="checkbox"
                          checked={Boolean(newPatient.sms_opt_in)}
                          onChange={(e) => setNewPatient({ ...newPatient, sms_opt_in: e.target.checked })}
                          className="mt-0.5 h-4 w-4 rounded text-emerald-600 shrink-0"
                        />
                        <span className="text-slate-700 dark:text-slate-300 leading-snug">
                          Autoriza contacto preventivo por Llamada, SMS y E-mail (Ley 1581).
                        </span>
                      </label>
                    </div>
                  </div>

                  <div className="bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60 rounded-lg p-3 flex items-start gap-2">
                    <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-blue-800 dark:text-blue-200">
                      <strong>Clasificación automática Res. 3280:</strong> Al guardar en la BD del servidor, SADI asigna automáticamente el Curso de Vida, el profesional responsable, el código DANE y los criterios de prioridad.
                    </p>
                  </div>

                  <Button type="submit" className="w-full" disabled={creatingPatient}>
                    {creatingPatient ? (
                      <span className="flex items-center gap-2">
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                        Registrando paciente...
                      </span>
                    ) : (
                      'Registrar Paciente'
                    )}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>

            <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
              <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Editar Paciente</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleEditPatient} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="edit-nombre">Nombre Completo *</Label>
                      <input
                        id="edit-nombre"
                        type="text"
                        value={editPatient.nombre}
                        onChange={(e) => setEditPatient({ ...editPatient, nombre: e.target.value })}
                        className={modalInputClass}
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-telefono">Teléfono *</Label>
                      <input
                        id="edit-telefono"
                        type="tel"
                        value={editPatient.telefono}
                        onChange={(e) => setEditPatient({ ...editPatient, telefono: e.target.value })}
                        className={modalInputClass}
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <Label htmlFor="edit-email">E-mail</Label>
                      <input
                        id="edit-email"
                        type="email"
                        value={editPatient.email}
                        onChange={(e) => setEditPatient({ ...editPatient, email: e.target.value })}
                        className={modalInputClass}
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-fecha">Fecha de Nacimiento *</Label>
                      <input
                        id="edit-fecha"
                        type="date"
                        max={todayIso}
                        value={editPatient.fechaNacimiento}
                        onChange={(e) => setEditPatient({ ...editPatient, fechaNacimiento: e.target.value })}
                        className={modalInputClass}
                        required
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-sexo">Sexo Biológico *</Label>
                      <select
                        id="edit-sexo"
                        value={editPatient.sexo}
                        onChange={(e) => setEditPatient({ ...editPatient, sexo: e.target.value })}
                        className={modalInputClass}
                        required
                      >
                        <option value="M">Masculino</option>
                        <option value="F">Femenino</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="edit-ciudad">Municipio / Ciudad</Label>
                      <input
                        id="edit-ciudad"
                        type="text"
                        value={editPatient.ciudad}
                        onChange={(e) => setEditPatient({ ...editPatient, ciudad: e.target.value })}
                        className={modalInputClass}
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-zona">Zona</Label>
                      <select
                        id="edit-zona"
                        value={editPatient.zona || 'Urbana'}
                        onChange={(e) => setEditPatient({ ...editPatient, zona: e.target.value })}
                        className={modalInputClass}
                      >
                        <option value="Urbana">Urbana</option>
                        <option value="Rural">Rural</option>
                      </select>
                    </div>
                  </div>

                  {editPatient.zona === 'Rural' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="edit-corregimiento">Corregimiento</Label>
                        <input
                          id="edit-corregimiento"
                          type="text"
                          list="sadi-corregimientos-list"
                          value={editPatient.corregimiento || ''}
                          onChange={(e) => setEditPatient({ ...editPatient, corregimiento: e.target.value })}
                          className={modalInputClass}
                        />
                      </div>
                      <div>
                        <Label htmlFor="edit-vereda">Vereda</Label>
                        <input
                          id="edit-vereda"
                          type="text"
                          value={editPatient.vereda || ''}
                          onChange={(e) => setEditPatient({ ...editPatient, vereda: e.target.value })}
                          className={modalInputClass}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="edit-comuna">Comuna</Label>
                        <input
                          id="edit-comuna"
                          type="text"
                          list="sadi-comunas-list"
                          value={editPatient.comuna}
                          onChange={(e) => setEditPatient({ ...editPatient, comuna: e.target.value })}
                          className={modalInputClass}
                        />
                      </div>
                      <div>
                        <Label htmlFor="edit-barrio">Barrio</Label>
                        <input
                          id="edit-barrio"
                          type="text"
                          value={editPatient.barrio}
                          onChange={(e) => setEditPatient({ ...editPatient, barrio: e.target.value })}
                          className={modalInputClass}
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <Label htmlFor="edit-direccion">Dirección</Label>
                    <input
                      id="edit-direccion"
                      type="text"
                      value={editPatient.direccion}
                      onChange={(e) => setEditPatient({ ...editPatient, direccion: e.target.value })}
                      className={modalInputClass}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <Label htmlFor="edit-eps">EPS / Asegurador</Label>
                      <input
                        id="edit-eps"
                        type="text"
                        value={editPatient.eps || ''}
                        onChange={(e) => setEditPatient({ ...editPatient, eps: e.target.value })}
                        className={modalInputClass}
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-ips">IPS / Sede Primaria</Label>
                      <input
                        id="edit-ips"
                        type="text"
                        list="sadi-ips-sedes-list"
                        value={editPatient.ips_asignada || ''}
                        onChange={(e) => setEditPatient({ ...editPatient, ips_asignada: e.target.value })}
                        className={modalInputClass}
                      />
                    </div>
                    <div>
                      <Label htmlFor="edit-telemetria">Telemetría</Label>
                      <select
                        id="edit-telemetria"
                        value={editPatient.telemetria ? 'si' : 'no'}
                        onChange={(e) => setEditPatient({ ...editPatient, telemetria: e.target.value === 'si' })}
                        className={modalInputClass}
                      >
                        <option value="no">No</option>
                        <option value="si">Sí</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <Label className="text-xs font-semibold block mb-1.5">Grupos de Riesgo Clínicos</Label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-2">
                      {GRUPOS_RIESGO_CATALOG.map((rg) => {
                        const checked = (editPatient.grupos_riesgo || []).includes(rg.nombre);
                        return (
                          <label key={rg.id} className="flex items-start gap-2 p-1 rounded cursor-pointer text-[11px]">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const curr = Array.isArray(editPatient.grupos_riesgo) ? editPatient.grupos_riesgo : [];
                                const next = checked ? curr.filter((x) => x !== rg.nombre) : [...curr, rg.nombre];
                                setEditPatient({ ...editPatient, grupos_riesgo: next });
                              }}
                              className="mt-0.5 h-3.5 w-3.5 rounded text-indigo-600 shrink-0"
                            />
                            <span className="leading-tight text-slate-700 dark:text-slate-300">{rg.nombre}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="edit-cc">Cédula/Documento</Label>
                    <input
                      id="edit-cc"
                      type="text"
                      value={editPatient.cc}
                      onChange={(e) => setEditPatient({ ...editPatient, cc: e.target.value })}
                      className={`${modalInputClass} opacity-70`}
                      readOnly
                      disabled
                    />
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">El documento no se puede editar</p>
                  </div>

                  <Button type="submit" className="w-full">
                    Guardar Cambios
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Pestañas de Sección: Listado de Pacientes vs Grupos Familiares */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 p-6 transition-colors">
          <div className="mb-5 pb-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="patients-tab-list"
                onClick={() => setActiveSectionTab('list')}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
                  activeSectionTab === 'list'
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/20'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Users className="h-4 w-4" />
                <span>Listado de Pacientes</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                  activeSectionTab === 'list'
                    ? 'bg-white/20 text-white'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                }`}>
                  {totalPatients.toLocaleString('es-CO')}
                </span>
              </button>

              <button
                type="button"
                data-testid="patients-tab-families"
                onClick={() => setActiveSectionTab('families')}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
                  activeSectionTab === 'families'
                    ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/20'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Home className="h-4 w-4" />
                <span>Grupos Familiares</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                  activeSectionTab === 'families'
                    ? 'bg-white/20 text-white'
                    : 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                }`}>
                  {Number(filterFacets?.family_summary?.total_groups || 0).toLocaleString('es-CO')}
                </span>
                {Number(filterFacets?.family_summary?.groups_missing_guardian || 0) > 0 && (
                  <span
                    className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-amber-400 text-slate-950"
                    title="Grupos de menores sin adulto acudiente registrado en el mismo teléfono"
                  >
                    {Number(filterFacets.family_summary.groups_missing_guardian).toLocaleString('es-CO')} sin acudiente
                  </span>
                )}
              </button>
            </div>

            {activeSectionTab === 'list' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="toggle-grouped-filters"
                onClick={() => setShowGroupedFilters((v) => !v)}
                className={`h-9 px-3.5 rounded-xl text-xs font-bold gap-2 transition-all ${
                  showGroupedFilters || activeGroupedFiltersCount > 0
                    ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-400 dark:border-blue-700 text-blue-700 dark:text-blue-300'
                    : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Filtros Agrupados</span>
                {activeGroupedFiltersCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-blue-600 text-white">
                    {activeGroupedFiltersCount}
                  </span>
                )}
              </Button>
            )}
          </div>

          {activeSectionTab === 'families' ? (
            <FamilyGroupsPanel
              hospitalId={user?.hospitalId || user?.hospital_id || null}
              facets={filterFacets}
              onCallPatient={handleCallPatient}
              callingPatientId={callingPatientId}
              onSelectFamilyInTable={(grp) => {
                setGroupedFilters((prev) => ({
                  ...prev,
                  familyId: grp.family_id,
                  familyLabel: grp.family_label,
                  familyFilter: 'todos',
                }));
                setPage(1);
                setActiveSectionTab('list');
                setShowGroupedFilters(true);
              }}
            />
          ) : (
            <>
          <div className="mb-6 space-y-4">
            <div className="flex flex-col md:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  data-testid="patients-search-input"
                  placeholder="Buscar en BD por nombre (con o sin tildes), CC, teléfono, barrio o grupo familiar..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const clean = searchTerm.trim();
                      setPage(1);
                      setDebouncedSearch(clean);
                      loadPatients(false, { page: 1, search: clean });
                    }
                  }}
                  className="w-full pl-10 pr-20 py-2.5 text-sm border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                />
                <div className="absolute right-3 top-1/2 transform -translate-y-1/2 flex items-center gap-1.5">
                  {tableLoading && (
                    <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
                  )}
                  {searchTerm && (
                    <button
                      type="button"
                      data-testid="patients-search-clear"
                      onClick={() => {
                        setSearchTerm('');
                        setPage(1);
                        setDebouncedSearch('');
                      }}
                      className="p-0.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors"
                      title="Limpiar búsqueda"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
              <select
                value={cursoFilter}
                onChange={(e) => {
                  setCursoFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filtrar por Curso de Vida"
                className="px-3.5 py-2.5 text-sm font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-blue-500"
              >
                <option value="todos">Todos los Cursos de Vida (Res. 3280)</option>
                {CURSOS_VIDA_LIST.filter((c) => c.id !== 'todos' && c.id !== 'sin_asignacion').map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.letra}. {c.nombre} ({c.rango})
                  </option>
                ))}
              </select>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Registros por página"
                className="px-3 py-2.5 text-sm font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-blue-500"
              >
                <option value={25}>25 / pág.</option>
                <option value={50}>50 / pág.</option>
                <option value={100}>100 / pág.</option>
                <option value={250}>250 / pág.</option>
                <option value={500}>500 / pág.</option>
              </select>
            </div>

            {/* PANEL DESPLEGABLE DE FILTROS AGRUPADOS (TERRITORIO · CLÍNICO · FAMILIA/DEMOGRAFÍA) */}
            {showGroupedFilters && (
              <div
                data-testid="grouped-filters-panel"
                className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/50 p-4 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    <Filter className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Búsqueda Agrupada de Pacientes (Combinable en Tiempo Real)</span>
                  </div>
                  {(activeGroupedFiltersCount > 0 || cursoFilter !== 'todos' || searchTerm) && (
                    <button
                      type="button"
                      onClick={resetAllGroupedFilters}
                      className="text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1"
                    >
                      <X className="h-3.5 w-3.5" />
                      Limpiar todos los filtros
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  {/* Bloque 1: Territorio */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/80 p-3.5 space-y-2.5">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5" />
                      Ubicación Territorial
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Departamento</label>
                        <select
                          value={groupedFilters.department}
                          onChange={(e) => updateGroupedFilter({ department: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="">Todos</option>
                          {(filterFacets?.departamentos || []).map((d) => (
                            <option key={d.value} value={d.value}>
                              {d.value} ({Number(d.count).toLocaleString('es-CO')})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Ciudad / Municipio</label>
                        <select
                          value={groupedFilters.city}
                          onChange={(e) => updateGroupedFilter({ city: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="">Todas</option>
                          {(filterFacets?.ciudades || []).map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.value} ({Number(c.count).toLocaleString('es-CO')})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Zona</label>
                        <select
                          value={groupedFilters.zona}
                          onChange={(e) => updateGroupedFilter({ zona: e.target.value, comuna: '', barrio: '', corregimiento: '' })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="">Urbana y Rural</option>
                          {(filterFacets?.zonas || [{ value: 'Urbana' }, { value: 'Rural' }]).map((z) => (
                            <option key={z.value} value={z.value}>
                              {z.value}{z.count ? ` (${Number(z.count).toLocaleString('es-CO')})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Comuna</label>
                        <select
                          value={groupedFilters.comuna}
                          onChange={(e) => updateGroupedFilter({ comuna: e.target.value, barrio: '' })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="">Todas las Comunas</option>
                          {(filterFacets?.comunas || []).map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.value} ({Number(c.count).toLocaleString('es-CO')})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                          {groupedFilters.zona === 'Rural' ? 'Corregimiento' : 'Barrio'}
                        </label>
                        {groupedFilters.zona === 'Rural' ? (
                          <select
                            value={groupedFilters.corregimiento}
                            onChange={(e) => updateGroupedFilter({ corregimiento: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="">Todos los Corregimientos</option>
                            {(filterFacets?.corregimientos || []).map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.value} ({Number(c.count).toLocaleString('es-CO')})
                              </option>
                            ))}
                          </select>
                        ) : (
                          <select
                            value={groupedFilters.barrio}
                            onChange={(e) => updateGroupedFilter({ barrio: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="">Todos los Barrios</option>
                            {facetBarriosForSelectedComuna.map((b) => (
                              <option key={`${b.comuna}-${b.value}`} value={b.value}>
                                {b.value}{b.comuna ? ` (${b.comuna})` : ''} · {Number(b.count).toLocaleString('es-CO')}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Bloque 2: Perfil Clínico, Riesgo y Aseguramiento */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/80 p-3.5 space-y-2.5">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 flex items-center gap-1.5">
                      <Activity className="h-3.5 w-3.5" />
                      Clínico, Riesgo y EPS
                    </div>
                    <div className="space-y-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Grupo de Riesgo</label>
                        <select
                          value={groupedFilters.grupoRiesgo}
                          onChange={(e) => updateGroupedFilter({ grupoRiesgo: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="">Todos los Grupos de Riesgo</option>
                          <option value="__con_riesgo__">Con algún Grupo de Riesgo</option>
                          <option value="__sin_riesgo__">Sin Grupo de Riesgo (Población general)</option>
                          {(filterFacets?.grupos_riesgo || []).map((rg) => (
                            <option key={rg.value} value={rg.value}>
                              {rg.value} ({Number(rg.count).toLocaleString('es-CO')})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">EPS / Asegurador</label>
                          <select
                            value={groupedFilters.eps}
                            onChange={(e) => updateGroupedFilter({ eps: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="">Todas las EPS</option>
                            {(filterFacets?.eps || []).map((ep) => (
                              <option key={ep.value} value={ep.value}>
                                {ep.value} ({Number(ep.count).toLocaleString('es-CO')})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Telemetría en Hogar</label>
                          <select
                            value={groupedFilters.telemetry}
                            onChange={(e) => updateGroupedFilter({ telemetry: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="todos">Todos</option>
                            <option value="si">Con dispositivo (Sí)</option>
                            <option value="no">Sin dispositivo (No)</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Disponibilidad de Contacto</label>
                        <select
                          value={groupedFilters.contactChannel}
                          onChange={(e) => updateGroupedFilter({ contactChannel: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="todos">Todos los canales</option>
                          <option value="con_telefono">Con teléfono válido</option>
                          <option value="con_email">Con correo electrónico</option>
                          <option value="sin_email">Sin correo electrónico</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Bloque 3: Grupos Familiares y Demografía */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/80 p-3.5 space-y-2.5">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-blue-700 dark:text-blue-400 flex items-center gap-1.5">
                      <Home className="h-3.5 w-3.5" />
                      Grupos Familiares y Demografía
                    </div>
                    <div className="space-y-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Agrupación Familiar / Acudiente</label>
                        <select
                          value={groupedFilters.familyFilter}
                          onChange={(e) => updateGroupedFilter({ familyFilter: e.target.value, familyId: null, familyLabel: '' })}
                          className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        >
                          <option value="todos">Todos los pacientes</option>
                          <option value="en_grupo_familiar">Pertenecen a un Grupo Familiar</option>
                          <option value="sin_grupo_familiar">Sin Grupo Familiar detectado</option>
                          <option value="con_acudiente">En grupo de Menor con Acudiente</option>
                          <option value="menor_sin_acudiente">Menores sin Acudiente adulto</option>
                          <option value="acudientes">Solo Acudientes Principales</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Rango de Edad</label>
                          <select
                            value={groupedFilters.ageGroup}
                            onChange={(e) => updateGroupedFilter({ ageGroup: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="todos">Todas las edades</option>
                            <option value="menores">Menores (&lt; 18 años)</option>
                            <option value="adultos">Adultos (18–59 años)</option>
                            <option value="adulto_mayor">Adultos Mayores (60+)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">Sexo</label>
                          <select
                            value={groupedFilters.sex}
                            onChange={(e) => updateGroupedFilter({ sex: e.target.value })}
                            className="w-full px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            <option value="">Todos</option>
                            <option value="F">Femenino</option>
                            <option value="M">Masculino</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Chips de Filtros Agrupados Activos */}
            {activeGroupedFiltersCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {groupedFilters.familyId && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-100 dark:bg-indigo-950/70 text-indigo-800 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-800">
                    Grupo: {groupedFilters.familyLabel || 'Familia seleccionada'}
                    <button type="button" onClick={() => updateGroupedFilter({ familyId: null, familyLabel: '' })}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {[
                  { key: 'department', label: 'Depto' },
                  { key: 'city', label: 'Ciudad' },
                  { key: 'zona', label: 'Zona' },
                  { key: 'comuna', label: 'Comuna' },
                  { key: 'barrio', label: 'Barrio' },
                  { key: 'corregimiento', label: 'Corregimiento' },
                  { key: 'grupoRiesgo', label: 'Riesgo', format: (v) => (v === '__con_riesgo__' ? 'Con riesgo' : v === '__sin_riesgo__' ? 'Sin riesgo' : v) },
                  { key: 'eps', label: 'EPS' },
                  { key: 'familyFilter', label: 'Familia', ignore: 'todos' },
                  { key: 'ageGroup', label: 'Edad', ignore: 'todos' },
                  { key: 'sex', label: 'Sexo', format: (v) => (v === 'F' ? 'Femenino' : 'Masculino') },
                  { key: 'telemetry', label: 'Telemetría', ignore: 'todos', format: (v) => (v === 'si' ? 'Sí' : 'No') },
                  { key: 'contactChannel', label: 'Canal', ignore: 'todos' },
                ].map((f) => {
                  const val = groupedFilters[f.key];
                  if (!val || (f.ignore && val === f.ignore)) return null;
                  return (
                    <span
                      key={f.key}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-800"
                    >
                      {f.label}: {f.format ? f.format(val) : val}
                      <button
                        type="button"
                        onClick={() => updateGroupedFilter({ [f.key]: f.ignore || '' })}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}
                <button
                  type="button"
                  onClick={resetAllGroupedFilters}
                  className="text-[11px] font-bold text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 underline ml-1"
                >
                  Limpiar todo
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
              <div className="flex items-center gap-3">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
                <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  Seleccionar todo (vista)
                </span>
                {selectedCount > 0 && (
                  <span className="text-xs font-semibold bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 px-2.5 py-1 rounded-md border border-blue-200 dark:border-blue-800/60">
                    Seleccionados: {selectedCount}
                  </span>
                )}
                {selectedCount > 0 && (
                  <Button variant="ghost" size="sm" onClick={clearSelection} className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white">
                    Limpiar
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    await ensureDoctorsLoaded();
                    setShowBulkAssignDialog(true);
                  }}
                  disabled={selectedCount === 0 || bulkProcessing}
                  className="text-xs bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 font-medium"
                >
                  Asignar responsable
                </Button>
                <Button
                  size="sm"
                  onClick={() => setShowBulkDeleteDialog(true)}
                  className="bg-red-600 hover:bg-red-700 text-white text-xs font-medium shadow-sm"
                  disabled={selectedCount === 0 || bulkProcessing}
                >
                  Eliminar seleccionados
                </Button>
              </div>
            </div>
          </div>

          <div className={`mt-4 transition-opacity ${tableLoading ? 'opacity-60' : 'opacity-100'}`}>
            <PatientTelemetryTable
              patients={filteredPatients}
              selectable={true}
              selectedPatientIds={selectedPatientIds}
              onToggleSelect={togglePatientSelection}
              onCallPatient={handleCallPatient}
              callingPatientId={callingPatientId}
              onEditPatient={openEditDialog}
              onDeletePatient={setPatientToDelete}
              emptyMessage={searchTerm || cursoFilter !== 'todos' ? 'No se encontraron pacientes que coincidan con la búsqueda o curso de vida.' : 'No hay pacientes registrados en este hospital.'}
            />
          </div>

          <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
            <div>
              Mostrando{' '}
              <span className="font-bold text-slate-900 dark:text-white">
                {totalPatients === 0 ? 0 : ((page - 1) * pageSize + 1).toLocaleString('es-CO')}
              </span>
              {' – '}
              <span className="font-bold text-slate-900 dark:text-white">
                {Math.min(page * pageSize, totalPatients).toLocaleString('es-CO')}
              </span>
              {' de '}
              <span className="font-bold text-blue-600 dark:text-blue-400">
                {totalPatients.toLocaleString('es-CO')}
              </span>
              {' pacientes'}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || tableLoading}
                className="bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 h-8 px-3"
              >
                <ChevronLeft className="h-4 w-4 mr-1" />
                Anterior
              </Button>
              <span className="font-semibold px-2 text-slate-800 dark:text-slate-200">
                Página {page.toLocaleString('es-CO')} de {totalPages.toLocaleString('es-CO')}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || tableLoading}
                className="bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 h-8 px-3"
              >
                Siguiente
                <ChevronRight className="h-4 w-4 ml-1" />
              </Button>
            </div>
          </div>
            </>
          )}
        </div>
      </div>

      {/* AlertDialog de eliminación permanece igual */}
      <AlertDialog open={!!patientToDelete} onOpenChange={() => setPatientToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Estás seguro?</AlertDialogTitle>
            <AlertDialogDescription>
              Esta acción eliminará permanentemente a <strong>{patientToDelete?.nombre}</strong>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeletePatient} className="bg-red-600 hover:bg-red-700">
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showBulkDeleteDialog} onOpenChange={setShowBulkDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar pacientes seleccionados?</AlertDialogTitle>
            <AlertDialogDescription>
              Esta acción eliminará permanentemente {selectedCount} pacientes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkProcessing}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleBulkDelete}
              className="bg-red-600 hover:bg-red-700"
              disabled={bulkProcessing}
            >
              {bulkProcessing ? 'Eliminando...' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={showBulkAssignDialog} onOpenChange={setShowBulkAssignDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Asignar responsable de enfermería</DialogTitle>
            <p className="text-sm text-gray-500 dark:text-slate-400 mt-2">
              Se asignará el mismo enfermero o enfermera a {selectedCount} pacientes seleccionados.
            </p>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <Label htmlFor="bulk-doctor">Responsable de Enfermería</Label>
              <select
                id="bulk-doctor"
                value={bulkDoctorId}
                onChange={(e) => setBulkDoctorId(e.target.value)}
                className={modalInputClass}
                disabled={loadingDoctors || bulkProcessing}
              >
                <option value="">Selecciona un responsable</option>
                <option value="__none__">Sin asignar (quitar asignación)</option>
                {(doctors || []).map((d) => {
                  const label = (d?.nombre || d?.email || 'Personal de Enfermería').trim();
                  const rolLabel = d?.rol === 'Enfermero' ? 'Enfermero' : 'Enfermera';
                  const extra = [rolLabel, d?.email ? String(d.email).trim() : null]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <option key={d.id} value={d.id}>
                      {extra ? `${label} · ${extra}` : label}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <DialogFooter className="mt-4">
            <Button
              variant="outline"
              onClick={() => setShowBulkAssignDialog(false)}
              disabled={bulkProcessing}
              className="bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 dark:text-slate-200"
            >
              Cancelar
            </Button>
            <Button onClick={handleBulkAssignDoctor} disabled={bulkProcessing || loadingDoctors}>
              {bulkProcessing ? 'Asignando...' : 'Asignar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Layout>
  );
};

export default PatientsPage;
