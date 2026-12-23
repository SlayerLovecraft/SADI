import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  Home,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

const COUNTRIES_LIST = [
  'Colombia',
  'Ecuador',
  'Perú',
  'Panamá',
  'México',
  'Chile',
  'Argentina',
  'Costa Rica',
  'República Dominicana',
  'Otro',
];

const COLOMBIA_DEPARTMENTS = [
  'Amazonas', 'Antioquia', 'Arauca', 'Atlántico', 'Bogotá, D.C.', 'Bolívar',
  'Boyacá', 'Caldas', 'Caquetá', 'Casanare', 'Cauca', 'Cesar', 'Chocó',
  'Córdoba', 'Cundinamarca', 'Guainía', 'Guaviare', 'Huila', 'La Guajira',
  'Magdalena', 'Meta', 'Nariño', 'Norte de Santander', 'Putumayo', 'Quindío',
  'Risaralda', 'San Andrés y Providencia', 'Santander', 'Sucre', 'Tolima',
  'Valle del Cauca', 'Vaupés', 'Vichada',
];

const INSTITUTION_TYPES = [
  'ESE Municipal',
  'Hospital Departamental',
  'IPS Privada',
  'EPS',
  'Clínica',
  'Centro de Salud',
];

const COMPLEXITY_LEVELS = [
  'Nivel I (Baja Complejidad)',
  'Nivel II (Mediana Complejidad)',
  'Nivel III (Alta Complejidad)',
  'Nivel IV (Especializada)',
];

const STAFF_ROLES = [
  'Enfermera',
  'Enfermero',
];

function generateStrongPassword(len = 14) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*';
  const buf = new Uint32Array(len);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < len; i += 1) buf[i] = Math.floor(Math.random() * chars.length);
  }
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

function buildEditFormFromHospital(h) {
  return {
    name: h?.name || '',
    nit: h?.nit || '',
    reps_code: h?.reps_code || '',
    institution_type: h?.institution_type || 'ESE Municipal',
    complexity_level: h?.complexity_level || '',
    country: h?.country || 'Colombia',
    department: h?.department || '',
    city: h?.city || '',
    address: h?.address || '',
    phone: h?.phone || '',
    contact_name: h?.contact_name || '',
    estimated_population:
      h?.estimated_population !== null && h?.estimated_population !== undefined
        ? String(h.estimated_population)
        : '',
    email: h?.email || '',
    offers_home_care: Boolean(h?.offers_home_care),
    offers_whatsapp: Boolean(h?.offers_whatsapp),
    wants_whatsapp_addon:
      h?.wants_whatsapp_addon === true
        ? 'si'
        : h?.wants_whatsapp_addon === false
          ? 'no'
          : '',
    whatsapp_number: h?.whatsapp_number || '',
    is_active: h?.is_active !== false,
    support_notes: h?.support_notes || '',
  };
}

const EMPTY_CREATE_FORM = {
  name: '',
  nit: '',
  reps_code: '',
  institution_type: 'ESE Municipal',
  complexity_level: 'Nivel I (Baja Complejidad)',
  country: 'Colombia',
  department: 'Valle del Cauca',
  city: '',
  address: '',
  phone: '',
  contact_name: '',
  estimated_population: '',
  email: '',
  password: '',
  offers_home_care: false,
  offers_whatsapp: false,
  wants_whatsapp_addon: '',
  whatsapp_number: '',
  support_notes: '',
};

export default function OpsHospitalsPanel({
  data,
  loading,
  canOperate,
  onRefresh,
  notify,
}) {
  const hospitals = data?.hospitals || [];
  const summary = data?.summary || {
    total: hospitals.length,
    active: hospitals.filter((h) => h.is_active !== false).length,
    suspended: hospitals.filter((h) => h.is_active === false).length,
    withHomeCare: 0,
    withWhatsapp: 0,
    wantsWhatsappAddon: 0,
    totalPatients: 0,
    totalStaff: 0,
  };

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'active' | 'suspended' | 'whatsapp_addon'

  // Modal gestión de hospital seleccionado
  const [selectedHospital, setSelectedHospital] = useState(null);
  const [drawerTab, setDrawerTab] = useState('profile'); // 'profile' | 'security' | 'staff'
  const [editForm, setEditForm] = useState(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Acceso & seguridad del hospital
  const [newPassword, setNewPassword] = useState('');
  const [showNewPass, setShowNewPass] = useState(false);
  const [revokeOnReset, setRevokeOnReset] = useState(true);
  const [busySecurity, setBusySecurity] = useState(false);

  // Personal del hospital
  const [staffData, setStaffData] = useState({ staff: [], total: 0, active: 0 });
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const [editingStaffId, setEditingStaffId] = useState(null);
  const [staffEditForm, setStaffEditForm] = useState({
    doctor_name: '',
    doctor_email: '',
    doctor_specialty: '',
    rol: 'Enfermera',
    is_active: true,
    resetPassword: '',
  });
  const [savingStaff, setSavingStaff] = useState(false);

  // Modal crear nuevo hospital
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);
  const [showCreatePass, setShowCreatePass] = useState(false);
  const [creatingHospital, setCreatingHospital] = useState(false);

  const filteredHospitals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hospitals.filter((h) => {
      if (statusFilter === 'active' && h.is_active === false) return false;
      if (statusFilter === 'suspended' && h.is_active !== false) return false;
      if (statusFilter === 'whatsapp_addon' && !(!h.offers_whatsapp && h.wants_whatsapp_addon === true)) {
        return false;
      }
      if (!q) return true;
      return (
        String(h.name || '').toLowerCase().includes(q) ||
        String(h.email || '').toLowerCase().includes(q) ||
        String(h.nit || '').toLowerCase().includes(q) ||
        String(h.reps_code || '').toLowerCase().includes(q) ||
        String(h.city || '').toLowerCase().includes(q) ||
        String(h.department || '').toLowerCase().includes(q) ||
        String(h.contact_name || '').toLowerCase().includes(q) ||
        String(h.hospital_id || '').toLowerCase().includes(q)
      );
    });
  }, [hospitals, search, statusFilter]);

  const loadHospitalStaff = useCallback(
    async (hospitalId) => {
      if (!hospitalId) return;
      setLoadingStaff(true);
      try {
        const res = await opsNocService.getHospitalStaff(hospitalId);
        if (res?.ok) {
          setStaffData({
            staff: res.staff || [],
            total: Number(res.total || 0),
            active: Number(res.active || 0),
          });
        }
      } catch (err) {
        notify('error', err?.message || 'Error consultando personal del hospital');
      } finally {
        setLoadingStaff(false);
      }
    },
    [notify],
  );

  const openHospitalDrawer = (hospital, initialTab = 'profile') => {
    setSelectedHospital(hospital);
    setEditForm(buildEditFormFromHospital(hospital));
    setDrawerTab(initialTab);
    setNewPassword('');
    setShowNewPass(false);
    setRevokeOnReset(true);
    setStaffSearch('');
    setEditingStaffId(null);
    if (initialTab === 'staff') {
      loadHospitalStaff(hospital.hospital_id);
    }
  };

  useEffect(() => {
    if (selectedHospital && drawerTab === 'staff') {
      loadHospitalStaff(selectedHospital.hospital_id);
    }
  }, [selectedHospital, drawerTab, loadHospitalStaff]);

  // Mantener sincronizado el hospital abierto cuando se refresca la lista
  useEffect(() => {
    if (!selectedHospital) return;
    const fresh = hospitals.find((h) => h.hospital_id === selectedHospital.hospital_id);
    if (fresh) {
      setSelectedHospital(fresh);
    }
  }, [hospitals]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSaveHospitalProfile = async (e) => {
    e.preventDefault();
    if (!selectedHospital || !editForm || !canOperate) return;
    setSavingProfile(true);
    try {
      const payload = {
        name: editForm.name.trim(),
        nit: editForm.nit.trim(),
        reps_code: editForm.reps_code.trim(),
        institution_type: editForm.institution_type,
        complexity_level: editForm.complexity_level,
        country: editForm.country,
        department: editForm.department.trim(),
        city: editForm.city.trim(),
        address: editForm.address.trim(),
        phone: editForm.phone.trim(),
        contact_name: editForm.contact_name.trim(),
        estimated_population: editForm.estimated_population.trim(),
        email: editForm.email.trim().toLowerCase(),
        offers_home_care: Boolean(editForm.offers_home_care),
        offers_whatsapp: Boolean(editForm.offers_whatsapp),
        wants_whatsapp_addon: editForm.offers_whatsapp
          ? null
          : editForm.wants_whatsapp_addon === 'si'
            ? true
            : editForm.wants_whatsapp_addon === 'no'
              ? false
              : null,
        whatsapp_number: editForm.offers_whatsapp ? editForm.whatsapp_number.trim() : null,
        is_active: Boolean(editForm.is_active),
        support_notes: editForm.support_notes.trim(),
      };

      const res = await opsNocService.updateHospital(selectedHospital.hospital_id, payload);
      if (res?.ok) {
        const extra =
          res.revokedSessions > 0
            ? ` (${res.revokedSessions} sesión(es) activa(s) revocada(s) automáticamente)`
            : '';
        notify(
          'ok',
          `Hospital "${res.hospital?.name || editForm.name}" actualizado (${res.changedFieldsCount || 0} campo(s) modificado(s))${extra}.`,
        );
        if (res.hospital) {
          setEditForm(buildEditFormFromHospital(res.hospital));
        }
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error guardando cambios del hospital');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResetHospitalPassword = async (e) => {
    e.preventDefault();
    if (!selectedHospital || !canOperate) return;
    if (newPassword.length < 8) {
      notify('error', 'La nueva contraseña debe tener mínimo 8 caracteres.');
      return;
    }
    setBusySecurity(true);
    try {
      const res = await opsNocService.resetHospitalPassword(
        selectedHospital.hospital_id,
        newPassword,
        revokeOnReset,
      );
      if (res?.ok) {
        notify(
          'ok',
          `Contraseña de "${selectedHospital.name}" restablecida correctamente.${
            res.revokedSessions > 0 ? ` ${res.revokedSessions} sesión(es) cerrada(s).` : ''
          }`,
        );
        setNewPassword('');
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error restableciendo contraseña del hospital');
    } finally {
      setBusySecurity(false);
    }
  };

  const handleRevokeHospitalSessions = async () => {
    if (!selectedHospital || !canOperate) return;
    setBusySecurity(true);
    try {
      const res = await opsNocService.revokeHospitalSessions(selectedHospital.hospital_id);
      if (res?.ok) {
        notify(
          'ok',
          `Se cerraron ${res.revokedCount || 0} sesión(es) activa(s) de "${selectedHospital.name}".`,
        );
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error revocando sesiones del hospital');
    } finally {
      setBusySecurity(false);
    }
  };

  const handleToggleHospitalActive = async (targetHospital) => {
    if (!canOperate || !targetHospital) return;
    const nextActive = targetHospital.is_active === false;
    setBusySecurity(true);
    try {
      const res = await opsNocService.updateHospital(targetHospital.hospital_id, {
        is_active: nextActive,
      });
      if (res?.ok) {
        notify(
          'ok',
          nextActive
            ? `Hospital "${targetHospital.name}" reactivado correctamente.`
            : `Hospital "${targetHospital.name}" suspendido y ${res.revokedSessions || 0} sesión(es) revocada(s).`,
        );
        if (editForm && selectedHospital?.hospital_id === targetHospital.hospital_id) {
          setEditForm((prev) => ({ ...prev, is_active: nextActive }));
        }
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error cambiando el estado del hospital');
    } finally {
      setBusySecurity(false);
    }
  };

  const handleCreateHospital = async (e) => {
    e.preventDefault();
    if (!canOperate) return;
    setCreatingHospital(true);
    try {
      const payload = {
        ...createForm,
        name: createForm.name.trim(),
        email: createForm.email.trim().toLowerCase(),
        nit: createForm.nit.trim(),
        reps_code: createForm.reps_code.trim(),
        department: createForm.department.trim(),
        city: createForm.city.trim(),
        address: createForm.address.trim(),
        phone: createForm.phone.trim(),
        contact_name: createForm.contact_name.trim(),
        estimated_population: createForm.estimated_population.trim(),
        offers_home_care: Boolean(createForm.offers_home_care),
        offers_whatsapp: Boolean(createForm.offers_whatsapp),
        wants_whatsapp_addon: createForm.offers_whatsapp
          ? null
          : createForm.wants_whatsapp_addon === 'si'
            ? true
            : createForm.wants_whatsapp_addon === 'no'
              ? false
              : null,
        whatsapp_number: createForm.offers_whatsapp ? createForm.whatsapp_number.trim() : null,
        support_notes: createForm.support_notes.trim(),
      };
      const res = await opsNocService.createHospital(payload);
      if (res?.ok) {
        notify('ok', `Hospital "${res.hospital?.name || payload.name}" creado exitosamente.`);
        setShowCreateModal(false);
        setCreateForm(EMPTY_CREATE_FORM);
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error registrando nuevo hospital');
    } finally {
      setCreatingHospital(false);
    }
  };

  const startEditStaff = (member) => {
    setEditingStaffId(member.doctor_id);
    setStaffEditForm({
      doctor_name: member.doctor_name || '',
      doctor_email: member.doctor_email || '',
      doctor_specialty: member.doctor_specialty || '',
      rol: member.rol || 'Enfermera',
      is_active: member.is_active !== false,
      resetPassword: '',
    });
  };

  const handleSaveStaffMember = async (doctorId) => {
    if (!selectedHospital || !canOperate) return;
    setSavingStaff(true);
    try {
      const payload = {
        doctor_name: staffEditForm.doctor_name.trim(),
        doctor_email: staffEditForm.doctor_email.trim().toLowerCase(),
        doctor_specialty: staffEditForm.doctor_specialty.trim(),
        rol: staffEditForm.rol,
        is_active: Boolean(staffEditForm.is_active),
      };
      if (staffEditForm.resetPassword.trim()) {
        payload.resetPassword = staffEditForm.resetPassword.trim();
      }
      const res = await opsNocService.updateHospitalStaff(
        selectedHospital.hospital_id,
        doctorId,
        payload,
      );
      if (res?.ok) {
        notify(
          'ok',
          `Profesional "${res.staff?.doctor_name || payload.doctor_name}" actualizado correctamente.`,
        );
        setEditingStaffId(null);
        await loadHospitalStaff(selectedHospital.hospital_id);
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error actualizando profesional');
    } finally {
      setSavingStaff(false);
    }
  };

  const filteredStaff = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return staffData.staff;
    return staffData.staff.filter(
      (s) =>
        String(s.doctor_name || '').toLowerCase().includes(q) ||
        String(s.doctor_email || '').toLowerCase().includes(q) ||
        String(s.rol || '').toLowerCase().includes(q) ||
        String(s.doctor_specialty || '').toLowerCase().includes(q),
    );
  }, [staffData.staff, staffSearch]);

  const copyText = (txt, label) => {
    if (!txt) return;
    navigator.clipboard?.writeText(txt).then(
      () => notify('ok', `${label} copiado al portapapeles.`),
      () => {},
    );
  };

  return (
    <div className="space-y-5">
      {/* KPIs Institucionales */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Hospitales / Clientes</span>
            <Building2 className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {summary.total}
            </span>
            <span className="font-mono text-xs text-emerald-400">
              {summary.active} activos
            </span>
            {summary.suspended > 0 && (
              <span className="font-mono text-xs text-rose-400">
                · {summary.suspended} susp.
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Control centralizado exclusivo de APROPIATIC
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Censo & Personal Total</span>
            <Users className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {Number(summary.totalPatients || 0).toLocaleString('es-CO')}
            </span>
            <span className="font-mono text-xs text-slate-400">pacientes</span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-slate-400">
            {Number(summary.totalStaff || 0).toLocaleString('es-CO')} auxiliares / médicos vinculados
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Servicio Domiciliario</span>
            <Home className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {summary.withHomeCare}
            </span>
            <span className="font-mono text-xs text-slate-400">
              de {summary.total} instituciones
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Hospitales con ruta extramural / visitas activas
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Canal WhatsApp & Add-on</span>
            <MessageSquare className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {summary.withWhatsapp}
            </span>
            <span className="font-mono text-xs text-emerald-400">con WA</span>
            {summary.wantsWhatsappAddon > 0 && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                +{summary.wantsWhatsappAddon} solicita(n) add-on
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Oportunidades de activación comercial APROPIATIC
          </p>
        </div>
      </div>

      {/* Barra de búsqueda, filtros y creación */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2.5">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar hospital por nombre, NIT, REPS, correo o ciudad..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'all', label: `Todos (${summary.total})` },
                { id: 'active', label: `Activos (${summary.active})` },
                { id: 'suspended', label: `Suspendidos (${summary.suspended})` },
                { id: 'whatsapp_addon', label: `Solicitan WA (${summary.wantsWhatsappAddon})` },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    statusFilter === f.id
                      ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {canOperate && (
            <button
              type="button"
              onClick={() => {
                setCreateForm({
                  ...EMPTY_CREATE_FORM,
                  password: generateStrongPassword(12),
                });
                setShowCreatePass(true);
                setShowCreateModal(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" /> Registrar Hospital
            </button>
          )}
        </div>
      </div>

      {/* Tabla principal de Hospitales */}
      <div className="overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900/90">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wide text-slate-400">
                <th className="px-4 py-3">Institución / Identificación</th>
                <th className="px-4 py-3">Acceso & Contacto</th>
                <th className="px-4 py-3">Ubicación & Servicios</th>
                <th className="px-4 py-3">Operación en BD</th>
                <th className="px-4 py-3">Estado</th>
                <th className="px-4 py-3 text-right">Gestión APROPIATIC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading && hospitals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
                      Cargando instituciones registradas...
                    </div>
                  </td>
                </tr>
              ) : filteredHospitals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    No se encontraron hospitales con los criterios seleccionados.
                  </td>
                </tr>
              ) : (
                filteredHospitals.map((h) => {
                  const isActive = h.is_active !== false;
                  return (
                    <tr
                      key={h.hospital_id}
                      className="transition hover:bg-slate-800/40"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-start gap-2.5">
                          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
                            <Building2 className="h-4 w-4" />
                          </div>
                          <div>
                            <div className="font-bold text-slate-100">{h.name}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              <span>{h.institution_type || 'ESE Municipal'}</span>
                              {h.complexity_level && (
                                <span className="text-slate-500">· {h.complexity_level}</span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10px] text-slate-500">
                              <span>NIT: {h.nit || 'Sin registrar'}</span>
                              {h.reps_code && <span>REPS: {h.reps_code}</span>}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-600">
                              ID: {h.hospital_id}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-center gap-1.5 font-mono text-[11px] text-cyan-300">
                          <Mail className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          <span>{h.email}</span>
                        </div>
                        {h.contact_name && (
                          <div className="mt-1 text-[11px] text-slate-300">
                            Contacto: {h.contact_name}
                          </div>
                        )}
                        {h.phone && (
                          <div className="mt-0.5 flex items-center gap-1 font-mono text-[11px] text-slate-400">
                            <Phone className="h-3 w-3 text-slate-500" />
                            <span>{h.phone}</span>
                          </div>
                        )}
                        <div className="mt-1 text-[10px] text-slate-500">
                          Sesiones activas: <span className="font-mono text-slate-300">{h.active_sessions_count}</span>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-start gap-1.5 text-[11px] text-slate-300">
                          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                          <div>
                            <div>
                              {[h.city, h.department, h.country].filter(Boolean).join(', ') || 'Sin localidad'}
                            </div>
                            {h.address && (
                              <div className="text-[10px] text-slate-500">{h.address}</div>
                            )}
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              h.offers_home_care
                                ? 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                                : 'border border-slate-700 bg-slate-950 text-slate-500'
                            }`}
                          >
                            <Home className="h-3 w-3" />
                            {h.offers_home_care ? 'Domiciliario: Sí' : 'Domiciliario: No'}
                          </span>
                          {h.offers_whatsapp ? (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <MessageSquare className="h-3 w-3" />
                              WA: Sí {h.whatsapp_number ? `(${h.whatsapp_number})` : ''}
                            </span>
                          ) : h.wants_whatsapp_addon === true ? (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              <MessageSquare className="h-3 w-3" /> Solicita Add-on WA
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                              <MessageSquare className="h-3 w-3" /> WA: No
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top font-mono text-[11px]">
                        <div className="text-slate-200">
                          {Number(h.patients_count || 0).toLocaleString('es-CO')}{' '}
                          <span className="text-slate-500">pacientes</span>
                        </div>
                        <div className="mt-0.5 text-slate-300">
                          {Number(h.active_staff_count || 0)}/{Number(h.staff_count || 0)}{' '}
                          <span className="text-slate-500">personal activo</span>
                        </div>
                        <div className="mt-0.5 text-slate-400">
                          {Number(h.campaigns_count || 0)}{' '}
                          <span className="text-slate-500">campañas ·</span>{' '}
                          {Number(h.calls_today || 0)} <span className="text-slate-500">llam. hoy</span>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" /> Activo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-300">
                            <ShieldAlert className="h-3 w-3" /> Suspendido
                          </span>
                        )}
                        {h.support_notes && (
                          <div className="mt-1.5 max-w-[180px] truncate rounded border border-amber-500/25 bg-amber-950/30 px-1.5 py-0.5 text-[10px] text-amber-200/90" title={h.support_notes}>
                            Nota: {h.support_notes}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openHospitalDrawer(h, 'profile')}
                            className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500"
                          >
                            <Edit3 className="h-3.5 w-3.5" /> Editar Datos
                          </button>
                          <button
                            type="button"
                            onClick={() => openHospitalDrawer(h, 'staff')}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                          >
                            <Users className="h-3.5 w-3.5" /> Personal
                          </button>
                          <button
                            type="button"
                            onClick={() => openHospitalDrawer(h, 'security')}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                            title="Contraseña y sesiones del hospital"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                          </button>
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

      {/* ===================================================================== */}
      {/* MODAL DE GESTIÓN INTEGRAL DEL HOSPITAL SELECCIONADO                   */}
      {/* ===================================================================== */}
      {selectedHospital && editForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0b1322] shadow-2xl">
            {/* Cabecera modal */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 bg-slate-950/80 px-6 py-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Building2 className="h-5 w-5 text-cyan-400" />
                  <h3 className="text-base font-bold text-slate-100">
                    {selectedHospital.name}
                  </h3>
                  {selectedHospital.is_active !== false ? (
                    <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                      ACTIVO
                    </span>
                  ) : (
                    <span className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300">
                      SUSPENDIDO
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                  <span>{selectedHospital.email}</span>
                  <button
                    type="button"
                    onClick={() => copyText(selectedHospital.hospital_id, 'Hospital ID')}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-cyan-300"
                    title="Copiar UUID del Hospital"
                  >
                    <span>UUID: {selectedHospital.hospital_id}</span>
                    <Copy className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedHospital(null)}
                className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Pestañas internas del hospital */}
            <div className="flex flex-wrap gap-1.5 border-b border-slate-800 bg-slate-900/70 px-6 py-2.5">
              {[
                { id: 'profile', label: 'Datos Institucionales & Servicios', icon: Building2 },
                { id: 'security', label: 'Acceso, Contraseña & Sesiones', icon: KeyRound },
                { id: 'staff', label: `Personal del Hospital (${selectedHospital.staff_count || 0})`, icon: Users },
              ].map((t) => {
                const Icon = t.icon;
                const active = drawerTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDrawerTab(t.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Cuerpo scrollable */}
            <div className="flex-1 overflow-y-auto p-6">
              {/* TAB 1: DATOS INSTITUCIONALES */}
              {drawerTab === 'profile' && (
                <form onSubmit={handleSaveHospitalProfile} className="space-y-5">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="md:col-span-2">
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Nombre de la Institución / Hospital *
                      </label>
                      <input
                        type="text"
                        required
                        disabled={!canOperate}
                        value={editForm.name}
                        onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        NIT
                      </label>
                      <input
                        type="text"
                        disabled={!canOperate}
                        value={editForm.nit}
                        onChange={(e) => setEditForm((f) => ({ ...f, nit: e.target.value }))}
                        placeholder="Ej. 890300123-4"
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Código de Habilitación REPS
                      </label>
                      <input
                        type="text"
                        disabled={!canOperate}
                        value={editForm.reps_code}
                        onChange={(e) => setEditForm((f) => ({ ...f, reps_code: e.target.value }))}
                        placeholder="Código REPS MinSalud"
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Tipo de Institución
                      </label>
                      <select
                        disabled={!canOperate}
                        value={editForm.institution_type}
                        onChange={(e) => setEditForm((f) => ({ ...f, institution_type: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      >
                        {INSTITUTION_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Nivel de Complejidad
                      </label>
                      <select
                        disabled={!canOperate}
                        value={editForm.complexity_level}
                        onChange={(e) => setEditForm((f) => ({ ...f, complexity_level: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      >
                        <option value="">Sin especificar</option>
                        {COMPLEXITY_LEVELS.map((lvl) => (
                          <option key={lvl} value={lvl}>{lvl}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Correo Electrónico de Acceso Institucional *
                      </label>
                      <input
                        type="email"
                        required
                        disabled={!canOperate}
                        value={editForm.email}
                        onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-cyan-200 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      />
                      <p className="mt-1 text-[10px] text-slate-500">
                        Cambiar este correo sincroniza automáticamente el login y revoca sesiones activas.
                      </p>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Población Estimada (Afiliados / Usuarios)
                      </label>
                      <input
                        type="number"
                        min={0}
                        disabled={!canOperate}
                        value={editForm.estimated_population}
                        onChange={(e) => setEditForm((f) => ({ ...f, estimated_population: e.target.value }))}
                        placeholder="Ej. 50000"
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                      />
                    </div>
                  </div>

                  {/* Localidad y contacto */}
                  <div className="border-t border-slate-800 pt-4">
                    <h4 className="mb-3 text-xs font-bold uppercase tracking-wide text-cyan-300">
                      Localidad y Contacto Principal
                    </h4>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          País
                        </label>
                        <select
                          disabled={!canOperate}
                          value={editForm.country}
                          onChange={(e) => setEditForm((f) => ({ ...f, country: e.target.value }))}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        >
                          {COUNTRIES_LIST.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Departamento / Estado
                        </label>
                        {editForm.country === 'Colombia' ? (
                          <select
                            disabled={!canOperate}
                            value={editForm.department}
                            onChange={(e) => setEditForm((f) => ({ ...f, department: e.target.value }))}
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                          >
                            <option value="">Seleccionar departamento...</option>
                            {COLOMBIA_DEPARTMENTS.map((d) => (
                              <option key={d} value={d}>{d}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            disabled={!canOperate}
                            value={editForm.department}
                            onChange={(e) => setEditForm((f) => ({ ...f, department: e.target.value }))}
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                          />
                        )}
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Ciudad / Municipio
                        </label>
                        <input
                          type="text"
                          disabled={!canOperate}
                          value={editForm.city}
                          onChange={(e) => setEditForm((f) => ({ ...f, city: e.target.value }))}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        />
                      </div>

                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Dirección Física Sede Principal
                        </label>
                        <input
                          type="text"
                          disabled={!canOperate}
                          value={editForm.address}
                          onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Nombre del Responsable / Contacto Administrativo
                        </label>
                        <input
                          type="text"
                          disabled={!canOperate}
                          value={editForm.contact_name}
                          onChange={(e) => setEditForm((f) => ({ ...f, contact_name: e.target.value }))}
                          placeholder="Ej. Jefe de PyP o Gerente Administrativo"
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Teléfono Institucional
                        </label>
                        <input
                          type="text"
                          disabled={!canOperate}
                          value={editForm.phone}
                          onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                          placeholder="+57 300 000 0000"
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Servicios contratados y notas internas */}
                  <div className="border-t border-slate-800 pt-4">
                    <h4 className="mb-3 text-xs font-bold uppercase tracking-wide text-cyan-300">
                      Servicios, Canales y Notas Internas APROPIATIC
                    </h4>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          ¿Ofrece Servicio Domiciliario?
                        </label>
                        <select
                          disabled={!canOperate}
                          value={editForm.offers_home_care ? 'si' : 'no'}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, offers_home_care: e.target.value === 'si' }))
                          }
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        >
                          <option value="no">No ofrece servicio domiciliario</option>
                          <option value="si">Sí ofrece servicio domiciliario</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          ¿Ofrece Atención por WhatsApp?
                        </label>
                        <select
                          disabled={!canOperate}
                          value={editForm.offers_whatsapp ? 'si' : 'no'}
                          onChange={(e) => {
                            const hasWa = e.target.value === 'si';
                            setEditForm((f) => ({
                              ...f,
                              offers_whatsapp: hasWa,
                              wants_whatsapp_addon: hasWa ? '' : f.wants_whatsapp_addon,
                              whatsapp_number: hasWa ? f.whatsapp_number : '',
                            }));
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        >
                          <option value="no">No cuenta con atención por WhatsApp</option>
                          <option value="si">Sí ofrece atención por WhatsApp</option>
                        </select>
                      </div>

                      {editForm.offers_whatsapp ? (
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                            Línea Oficial de WhatsApp
                          </label>
                          <input
                            type="text"
                            disabled={!canOperate}
                            value={editForm.whatsapp_number}
                            onChange={(e) => setEditForm((f) => ({ ...f, whatsapp_number: e.target.value }))}
                            placeholder="+57 3XX XXX XXXX"
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                          />
                        </div>
                      ) : (
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                            ¿Desea habilitar Add-on WhatsApp con SADI?
                          </label>
                          <select
                            disabled={!canOperate}
                            value={editForm.wants_whatsapp_addon}
                            onChange={(e) =>
                              setEditForm((f) => ({ ...f, wants_whatsapp_addon: e.target.value }))
                            }
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                          >
                            <option value="">Sin definir</option>
                            <option value="si">Sí, solicitó habilitar WhatsApp con SADI</option>
                            <option value="no">No interesado por ahora</option>
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Estado de Cuenta Institucional
                        </label>
                        <select
                          disabled={!canOperate}
                          value={editForm.is_active ? 'active' : 'suspended'}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, is_active: e.target.value === 'active' }))
                          }
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        >
                          <option value="active">Activo (acceso habilitado)</option>
                          <option value="suspended">Suspendido (bloquea login y revoca sesiones)</option>
                        </select>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          Notas Internas de Soporte APROPIATIC (Privado · Nunca visible para el Hospital)
                        </label>
                        <textarea
                          rows={3}
                          disabled={!canOperate}
                          value={editForm.support_notes}
                          onChange={(e) => setEditForm((f) => ({ ...f, support_notes: e.target.value }))}
                          placeholder="Acuerdos comerciales, tickets abiertos, solicitudes de cambio de datos, SLA, observaciones de facturación..."
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                        />
                      </div>
                    </div>
                  </div>

                  {canOperate && (
                    <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-4">
                      <button
                        type="button"
                        onClick={() => setEditForm(buildEditFormFromHospital(selectedHospital))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                      >
                        Descartar Cambios
                      </button>
                      <button
                        type="submit"
                        disabled={savingProfile}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                      >
                        <Save className="h-4 w-4" />
                        {savingProfile ? 'Guardando...' : 'Guardar Cambios en BD'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* TAB 2: ACCESO, CONTRASEÑA Y SESIONES */}
              {drawerTab === 'security' && (
                <div className="space-y-5">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-5">
                    <h4 className="flex items-center gap-2 text-sm font-bold text-slate-100">
                      <KeyRound className="h-4 w-4 text-cyan-400" />
                      Restablecer Contraseña del Portal Administrativo PyP
                    </h4>
                    <p className="mt-1 text-xs text-slate-400">
                      Actualiza la credencial con <code className="text-cyan-300">bcrypt (12 rounds)</code> en{' '}
                      <code className="text-cyan-300">auth.users</code> y <code className="text-cyan-300">public.hospitals</code> de forma sincronizada.
                    </p>

                    <form onSubmit={handleResetHospitalPassword} className="mt-4 space-y-3">
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <div className="relative flex-1">
                          <input
                            type={showNewPass ? 'text' : 'password'}
                            required
                            minLength={8}
                            disabled={!canOperate}
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="Nueva contraseña segura (mín. 8 caracteres)"
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-3 pr-16 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                          />
                          <div className="absolute right-2 top-1.5 flex items-center gap-1">
                            {newPassword && (
                              <button
                                type="button"
                                onClick={() => copyText(newPassword, 'Contraseña')}
                                className="rounded p-1 text-slate-400 hover:text-cyan-300"
                                title="Copiar contraseña"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setShowNewPass((v) => !v)}
                              className="rounded p-1 text-slate-400 hover:text-slate-200"
                            >
                              {showNewPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!canOperate}
                          onClick={() => {
                            setNewPassword(generateStrongPassword(14));
                            setShowNewPass(true);
                          }}
                          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                        >
                          Generar Segura
                        </button>
                      </div>

                      <label className="flex items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={revokeOnReset}
                          onChange={(e) => setRevokeOnReset(e.target.checked)}
                          className="rounded border-slate-600 bg-slate-900"
                        />
                        Cerrar inmediatamente todas las sesiones activas de este hospital al aplicar la nueva clave
                      </label>

                      {canOperate && (
                        <button
                          type="submit"
                          disabled={busySecurity}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                        >
                          <ShieldCheck className="h-4 w-4" />
                          {busySecurity ? 'Aplicando...' : 'Aplicar Nueva Contraseña'}
                        </button>
                      )}
                    </form>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                      <h5 className="text-xs font-bold uppercase tracking-wide text-slate-200">
                        Control de Sesiones Activas
                      </h5>
                      <p className="mt-1 text-xs text-slate-400">
                        Sesiones vigentes actuales:{' '}
                        <span className="font-mono font-bold text-cyan-300">
                          {selectedHospital.active_sessions_count || 0}
                        </span>
                        {selectedHospital.last_session_at && (
                          <span className="block text-[11px] text-slate-500">
                            Última actividad: {formatOpsDate(selectedHospital.last_session_at)}
                          </span>
                        )}
                      </p>
                      {canOperate && (
                        <button
                          type="button"
                          disabled={busySecurity}
                          onClick={handleRevokeHospitalSessions}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          Forzar Cierre de Todas las Sesiones
                        </button>
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                      <h5 className="text-xs font-bold uppercase tracking-wide text-slate-200">
                        Suspensión / Reactivación del Servicio
                      </h5>
                      <p className="mt-1 text-xs text-slate-400">
                        Al suspender un hospital, se bloquea inmediatamente el acceso al portal PyP y al portal de sus Auxiliares de Enfermería sin borrar datos clínicos.
                      </p>
                      {canOperate && (
                        <button
                          type="button"
                          disabled={busySecurity}
                          onClick={() => handleToggleHospitalActive(selectedHospital)}
                          className={`mt-3 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                            selectedHospital.is_active !== false
                              ? 'bg-rose-600 hover:bg-rose-500'
                              : 'bg-emerald-600 hover:bg-emerald-500'
                          }`}
                        >
                          {selectedHospital.is_active !== false ? (
                            <>
                              <Lock className="h-3.5 w-3.5" /> Suspender Hospital
                            </>
                          ) : (
                            <>
                              <Unlock className="h-3.5 w-3.5" /> Reactivar Hospital
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: PERSONAL DEL HOSPITAL */}
              {drawerTab === 'staff' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative min-w-[240px] flex-1 max-w-md">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                      <input
                        type="text"
                        value={staffSearch}
                        onChange={(e) => setStaffSearch(e.target.value)}
                        placeholder="Filtrar personal por nombre, correo, rol o especialidad..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-400">
                      <span className="font-mono">
                        {staffData.active} activos / {staffData.total} totales
                      </span>
                      <button
                        type="button"
                        onClick={() => loadHospitalStaff(selectedHospital.hospital_id)}
                        disabled={loadingStaff}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingStaff ? 'animate-spin' : ''}`} />
                        Recargar
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 bg-slate-950/80 text-[10px] uppercase tracking-wide text-slate-400">
                          <th className="px-3 py-2.5">Profesional</th>
                          <th className="px-3 py-2.5">Rol / Especialidad</th>
                          <th className="px-3 py-2.5">Estado</th>
                          <th className="px-3 py-2.5 text-right">Acciones Soporte</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {loadingStaff ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                              Cargando personal del hospital...
                            </td>
                          </tr>
                        ) : filteredStaff.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                              Este hospital no tiene personal registrado {staffSearch ? 'que coincida con el filtro' : 'todavía'}.
                            </td>
                          </tr>
                        ) : (
                          filteredStaff.slice(0, 150).map((m) => {
                            const isEditing = editingStaffId === m.doctor_id;
                            return (
                              <tr key={m.doctor_id} className="hover:bg-slate-800/30">
                                <td className="px-3 py-2.5 align-top">
                                  {isEditing ? (
                                    <div className="space-y-1.5">
                                      <input
                                        type="text"
                                        value={staffEditForm.doctor_name}
                                        onChange={(e) =>
                                          setStaffEditForm((s) => ({ ...s, doctor_name: e.target.value }))
                                        }
                                        className="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                      />
                                      <input
                                        type="email"
                                        value={staffEditForm.doctor_email}
                                        onChange={(e) =>
                                          setStaffEditForm((s) => ({ ...s, doctor_email: e.target.value }))
                                        }
                                        className="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 font-mono text-[11px] text-cyan-200"
                                      />
                                      <input
                                        type="text"
                                        value={staffEditForm.resetPassword}
                                        onChange={(e) =>
                                          setStaffEditForm((s) => ({ ...s, resetPassword: e.target.value }))
                                        }
                                        placeholder="Nueva clave opcional (mín. 8 car.)"
                                        className="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 font-mono text-[11px] text-amber-200 placeholder:text-slate-500"
                                      />
                                    </div>
                                  ) : (
                                    <div>
                                      <div className="font-semibold text-slate-100">{m.doctor_name || 'Sin nombre'}</div>
                                      <div className="mt-0.5 flex items-center gap-2">
                                        <span className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                                          m.rol === 'Enfermero'
                                            ? 'bg-sky-500/20 text-sky-300'
                                            : 'bg-emerald-500/20 text-emerald-300'
                                        }`}>
                                          {m.rol === 'Enfermero' ? 'Enfermero' : 'Enfermera'}
                                        </span>
                                        <span className="font-mono text-[11px] text-cyan-300/90">{m.doctor_email}</span>
                                      </div>
                                    </div>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 align-top">
                                  {isEditing ? (
                                    <div className="space-y-1.5">
                                      <select
                                        value={staffEditForm.rol}
                                        onChange={(e) =>
                                          setStaffEditForm((s) => ({ ...s, rol: e.target.value }))
                                        }
                                        className="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                      >
                                        {STAFF_ROLES.map((r) => (
                                          <option key={r} value={r}>{r}</option>
                                        ))}
                                      </select>
                                      <input
                                        type="text"
                                        value={staffEditForm.doctor_specialty}
                                        onChange={(e) =>
                                          setStaffEditForm((s) => ({ ...s, doctor_specialty: e.target.value }))
                                        }
                                        className="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                                      />
                                    </div>
                                  ) : (
                                    <div>
                                      <div className="font-semibold text-slate-200">{m.rol || 'Enfermera'}</div>
                                      <div className="text-[11px] text-slate-400">{m.doctor_specialty}</div>
                                    </div>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 align-top">
                                  {isEditing ? (
                                    <select
                                      value={staffEditForm.is_active ? 'active' : 'inactive'}
                                      onChange={(e) =>
                                        setStaffEditForm((s) => ({ ...s, is_active: e.target.value === 'active' }))
                                      }
                                      className="rounded border border-slate-600 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                    >
                                      <option value="active">Activo</option>
                                      <option value="inactive">Inactivo</option>
                                    </select>
                                  ) : m.is_active !== false ? (
                                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                      <UserCheck className="h-3 w-3" /> Activo
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                                      <Lock className="h-3 w-3" /> Inactivo
                                    </span>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 align-top text-right">
                                  {canOperate &&
                                    (isEditing ? (
                                      <div className="inline-flex gap-1.5">
                                        <button
                                          type="button"
                                          disabled={savingStaff}
                                          onClick={() => handleSaveStaffMember(m.doctor_id)}
                                          className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                        >
                                          Guardar
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingStaffId(null)}
                                          className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                                        >
                                          Cancelar
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => startEditStaff(m)}
                                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                                      >
                                        <Edit3 className="h-3 w-3" /> Editar / Clave
                                      </button>
                                    ))}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                    {filteredStaff.length > 150 && (
                      <div className="border-t border-slate-800 bg-slate-950/60 px-3 py-2 text-center text-[11px] text-slate-400">
                        Mostrando los primeros 150 de {filteredStaff.length} resultados. Usa el buscador para encontrar un profesional específico.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL CREAR NUEVO HOSPITAL DESDE APROPIATIC NOC                       */}
      {/* ===================================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0b1322] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-6 py-4">
              <div className="flex items-center gap-2">
                <Plus className="h-5 w-5 text-cyan-400" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">
                    Registrar Nuevo Hospital / Cliente SADI
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Aprovisionamiento institucional directo desde SADI NOC (APROPIATIC)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateHospital} className="flex-1 space-y-4 overflow-y-auto p-6">
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">
                    Nombre del Hospital / IPS / EPS *
                  </label>
                  <input
                    type="text"
                    required
                    value={createForm.name}
                    onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Ej. ESE Hospital San Rafael"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">NIT</label>
                  <input
                    type="text"
                    value={createForm.nit}
                    onChange={(e) => setCreateForm((f) => ({ ...f, nit: e.target.value }))}
                    placeholder="890300123-4"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Código REPS</label>
                  <input
                    type="text"
                    value={createForm.reps_code}
                    onChange={(e) => setCreateForm((f) => ({ ...f, reps_code: e.target.value }))}
                    placeholder="Opcional"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Tipo de Institución</label>
                  <select
                    value={createForm.institution_type}
                    onChange={(e) => setCreateForm((f) => ({ ...f, institution_type: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  >
                    {INSTITUTION_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Nivel de Complejidad</label>
                  <select
                    value={createForm.complexity_level}
                    onChange={(e) => setCreateForm((f) => ({ ...f, complexity_level: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  >
                    {COMPLEXITY_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>{lvl}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">País</label>
                  <select
                    value={createForm.country}
                    onChange={(e) => setCreateForm((f) => ({ ...f, country: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  >
                    {COUNTRIES_LIST.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Departamento</label>
                  {createForm.country === 'Colombia' ? (
                    <select
                      value={createForm.department}
                      onChange={(e) => setCreateForm((f) => ({ ...f, department: e.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                    >
                      {COLOMBIA_DEPARTMENTS.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={createForm.department}
                      onChange={(e) => setCreateForm((f) => ({ ...f, department: e.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Ciudad / Municipio *</label>
                  <input
                    type="text"
                    required
                    value={createForm.city}
                    onChange={(e) => setCreateForm((f) => ({ ...f, city: e.target.value }))}
                    placeholder="Ej. Santiago de Cali"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Dirección *</label>
                  <input
                    type="text"
                    required
                    value={createForm.address}
                    onChange={(e) => setCreateForm((f) => ({ ...f, address: e.target.value }))}
                    placeholder="Calle / Carrera"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Correo de Acceso *</label>
                  <input
                    type="email"
                    required
                    value={createForm.email}
                    onChange={(e) => setCreateForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="admin@hospital.gov.co"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-cyan-200"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Contraseña Inicial *</label>
                  <div className="relative mt-1">
                    <input
                      type={showCreatePass ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={createForm.password}
                      onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-3 pr-14 font-mono text-xs text-slate-100"
                    />
                    <div className="absolute right-2 top-1.5 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => copyText(createForm.password, 'Contraseña inicial')}
                        className="rounded p-1 text-slate-400 hover:text-cyan-300"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCreatePass((v) => !v)}
                        className="rounded p-1 text-slate-400 hover:text-slate-200"
                      >
                        {showCreatePass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Servicio Domiciliario</label>
                  <select
                    value={createForm.offers_home_care ? 'si' : 'no'}
                    onChange={(e) => setCreateForm((f) => ({ ...f, offers_home_care: e.target.value === 'si' }))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  >
                    <option value="no">No</option>
                    <option value="si">Sí</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">Atención por WhatsApp</label>
                  <select
                    value={createForm.offers_whatsapp ? 'si' : 'no'}
                    onChange={(e) =>
                      setCreateForm((f) => ({
                        ...f,
                        offers_whatsapp: e.target.value === 'si',
                        wants_whatsapp_addon: e.target.value === 'si' ? '' : f.wants_whatsapp_addon,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  >
                    <option value="no">No</option>
                    <option value="si">Sí</option>
                  </select>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold uppercase text-slate-400">
                    Notas Internas APROPIATIC (Opcional)
                  </label>
                  <textarea
                    rows={2}
                    value={createForm.support_notes}
                    onChange={(e) => setCreateForm((f) => ({ ...f, support_notes: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingHospital}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  {creatingHospital ? 'Creando...' : 'Crear Hospital'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
