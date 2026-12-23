import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Users,
  ShieldCheck,
  AlertTriangle,
  Phone,
  MapPin,
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Baby,
  UserCheck,
  Filter,
  Table2,
  Home,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { familyGroupService } from '@/services/familyGroupService';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import LiveCallButton from '@/components/LiveCallButton';

const GUARDIAN_STATUS_OPTIONS = [
  { value: 'todos', label: 'Todos los grupos familiares' },
  { value: 'con_acudiente', label: 'Menores con Acudiente verificado' },
  { value: 'menor_sin_acudiente', label: 'Menores sin Acudiente adulto (alerta)' },
  { value: 'con_menores', label: 'Todos los grupos con Menores (< 18)' },
  { value: 'solo_adultos', label: 'Solo adultos familiares' },
];

export default function FamilyGroupsPanel({
  hospitalId = null,
  facets = null,
  onCallPatient = null,
  callingPatientId = null,
  onSelectFamilyInTable = null,
}) {
  const [groups, setGroups] = useState([]);
  const [totalGroups, setTotalGroups] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(12);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [guardianStatus, setGuardianStatus] = useState('todos');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [comunaFilter, setComunaFilter] = useState('');
  const [barrioFilter, setBarrioFilter] = useState('');
  const [riesgoFilter, setRiesgoFilter] = useState('');
  const [minMembers, setMinMembers] = useState(2);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(searchTerm.trim());
    }, 280);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await familyGroupService.getFamilyGroupsPaginated({
      hospitalId,
      search: debouncedSearch,
      guardianStatus,
      department: departmentFilter,
      city: cityFilter,
      comuna: comunaFilter,
      barrio: barrioFilter,
      grupoRiesgo: riesgoFilter,
      minMembers,
      page,
      pageSize,
    });
    if (res.success) {
      setGroups(res.data || []);
      setTotalGroups(Number(res.totalCount || 0));
    } else {
      setGroups([]);
      setTotalGroups(0);
      setError(res.error || 'No se pudieron consultar los grupos familiares.');
    }
    setLoading(false);
  }, [
    hospitalId,
    debouncedSearch,
    guardianStatus,
    departmentFilter,
    cityFilter,
    comunaFilter,
    barrioFilter,
    riesgoFilter,
    minMembers,
    page,
    pageSize,
  ]);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  const availableBarrios = useMemo(() => {
    const all = Array.isArray(facets?.barrios) ? facets.barrios : [];
    if (!comunaFilter) return all.slice(0, 180);
    return all.filter((b) => String(b.comuna || '').toLowerCase() === comunaFilter.toLowerCase());
  }, [facets?.barrios, comunaFilter]);

  const summary = facets?.family_summary || {
    total_groups: 0,
    total_members: 0,
    groups_with_minors: 0,
    groups_with_guardian: 0,
    groups_missing_guardian: 0,
    minors_in_families: 0,
    adults_in_families: 0,
  };

  const totalPages = Math.max(1, Math.ceil(totalGroups / pageSize));
  const hasActiveFilters = Boolean(
    debouncedSearch ||
      guardianStatus !== 'todos' ||
      departmentFilter ||
      cityFilter ||
      comunaFilter ||
      barrioFilter ||
      riesgoFilter ||
      minMembers > 2
  );

  const clearAllFilters = () => {
    setSearchTerm('');
    setDebouncedSearch('');
    setGuardianStatus('todos');
    setDepartmentFilter('');
    setCityFilter('');
    setComunaFilter('');
    setBarrioFilter('');
    setRiesgoFilter('');
    setMinMembers(2);
    setPage(1);
  };

  const selectCls =
    'px-3 py-2 text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none';

  return (
    <div className="space-y-5" data-testid="family-groups-panel">
      {/* KPI Resumen de Grupos Familiares y Acudientes */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setGuardianStatus('todos');
            setPage(1);
          }}
          className={`text-left rounded-2xl p-4 border transition-all ${
            guardianStatus === 'todos'
              ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-400 dark:border-blue-700 shadow-xs'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-800'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Grupos Familiares
            </span>
            <Home className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">
            {Number(summary.total_groups || 0).toLocaleString('es-CO')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Mismo teléfono + ≥ 1 apellido en común
          </p>
        </button>

        <div className="rounded-2xl p-4 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Integrantes Agrupados
            </span>
            <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">
            {Number(summary.total_members || 0).toLocaleString('es-CO')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {Number(summary.adults_in_families || 0).toLocaleString('es-CO')} adultos ·{' '}
            {Number(summary.minors_in_families || 0).toLocaleString('es-CO')} menores
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setGuardianStatus('con_acudiente');
            setPage(1);
          }}
          className={`text-left rounded-2xl p-4 border transition-all ${
            guardianStatus === 'con_acudiente'
              ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 shadow-xs'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-800'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              Menores con Acudiente
            </span>
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="text-2xl font-black text-emerald-700 dark:text-emerald-300 mt-1">
            {Number(summary.groups_with_guardian || 0).toLocaleString('es-CO')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Grupos con adulto responsable verificado
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setGuardianStatus('menor_sin_acudiente');
            setPage(1);
          }}
          className={`text-left rounded-2xl p-4 border transition-all ${
            guardianStatus === 'menor_sin_acudiente'
              ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700 shadow-xs'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-amber-300 dark:hover:border-amber-800'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Menores sin Acudiente Adulto
            </span>
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          </div>
          <p className="text-2xl font-black text-amber-700 dark:text-amber-300 mt-1">
            {Number(summary.groups_missing_guardian || 0).toLocaleString('es-CO')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Solo menores en el teléfono (requiere acudiente)
          </p>
        </button>
      </div>

      {/* Nota de regla clínica */}
      <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-3 text-xs text-blue-900 dark:text-blue-200 flex items-start gap-2.5">
        <UserCheck className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
        <span>
          <strong>Regla de Grupos Familiares y Acudientes:</strong> se agrupan automáticamente los pacientes que comparten el{' '}
          <strong>mismo número de teléfono</strong> y al menos <strong>1 apellido en común</strong>. Los pacientes menores de edad (&lt; 18 años) se vinculan al adulto acudiente del mismo grupo familiar para garantizar contacto responsable.
        </span>
      </div>

      {/* Barra de búsqueda y filtros agrupados de Grupos Familiares */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              data-testid="family-groups-search"
              placeholder="Buscar por apellido familiar, nombre de acudiente o menor, documento, teléfono o barrio..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-9 py-2 text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setDebouncedSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            value={guardianStatus}
            onChange={(e) => {
              setGuardianStatus(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrar por estado de acudiente"
            className={selectCls}
          >
            {GUARDIAN_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={minMembers}
            onChange={(e) => {
              setMinMembers(Number(e.target.value));
              setPage(1);
            }}
            aria-label="Mínimo de integrantes"
            className={selectCls}
          >
            <option value={2}>2+ integrantes</option>
            <option value={3}>3+ integrantes</option>
            <option value={4}>4+ integrantes</option>
            <option value={5}>5+ integrantes</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <select
            value={departmentFilter}
            onChange={(e) => {
              setDepartmentFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Departamento"
            className={selectCls}
          >
            <option value="">Todos los Departamentos</option>
            {(facets?.departamentos || []).map((d) => (
              <option key={d.value} value={d.value}>
                {d.value} ({Number(d.count).toLocaleString('es-CO')})
              </option>
            ))}
          </select>

          <select
            value={cityFilter}
            onChange={(e) => {
              setCityFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Ciudad"
            className={selectCls}
          >
            <option value="">Todas las Ciudades</option>
            {(facets?.ciudades || []).map((c) => (
              <option key={c.value} value={c.value}>
                {c.value} ({Number(c.count).toLocaleString('es-CO')})
              </option>
            ))}
          </select>

          <select
            value={comunaFilter}
            onChange={(e) => {
              setComunaFilter(e.target.value);
              setBarrioFilter('');
              setPage(1);
            }}
            aria-label="Comuna"
            className={selectCls}
          >
            <option value="">Todas las Comunas</option>
            {(facets?.comunas || []).map((c) => (
              <option key={c.value} value={c.value}>
                {c.value} ({Number(c.count).toLocaleString('es-CO')})
              </option>
            ))}
          </select>

          <select
            value={barrioFilter}
            onChange={(e) => {
              setBarrioFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Barrio"
            className={selectCls}
          >
            <option value="">Todos los Barrios</option>
            {availableBarrios.map((b) => (
              <option key={`${b.comuna}-${b.value}`} value={b.value}>
                {b.value} {b.comuna ? `(${b.comuna})` : ''} · {Number(b.count).toLocaleString('es-CO')}
              </option>
            ))}
          </select>

          <select
            value={riesgoFilter}
            onChange={(e) => {
              setRiesgoFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Grupo de Riesgo familiar"
            className={selectCls}
          >
            <option value="">Todos los Grupos de Riesgo</option>
            <option value="__con_riesgo__">Familias con algún Grupo de Riesgo</option>
            <option value="__sin_riesgo__">Familias sin Grupo de Riesgo</option>
            {(facets?.grupos_riesgo || []).map((rg) => (
              <option key={rg.value} value={rg.value}>
                {rg.value} ({Number(rg.count).toLocaleString('es-CO')})
              </option>
            ))}
          </select>
        </div>

        {hasActiveFilters && (
          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              {totalGroups.toLocaleString('es-CO')} grupo(s) familiar(es) encontrados
            </span>
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
            >
              <X className="h-3.5 w-3.5" />
              Limpiar filtros
            </button>
          </div>
        )}
      </div>

      {/* Listado de Tarjetas de Grupos Familiares */}
      {loading ? (
        <div className="py-16 text-center text-slate-500 dark:text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600 dark:text-blue-400 mx-auto mb-2" />
          <p className="text-xs font-semibold">Consultando grupos familiares y acudientes...</p>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 p-5 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2.5">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-2">
          <Users className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-bold text-slate-800 dark:text-white">
            No se encontraron grupos familiares con los filtros actuales
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Prueba limpiar algún filtro territorial o de estado de acudiente.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {groups.map((grp) => {
            const guardianMember =
              grp.members.find((m) => m.member_role === 'acudiente_principal') ||
              grp.members.find((m) => !m.is_minor) ||
              grp.members[0];

            const statusBadge =
              grp.guardian_status === 'con_acudiente'
                ? {
                    text: 'Acudiente Verificado',
                    cls: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
                  }
                : grp.guardian_status === 'menor_sin_acudiente'
                  ? {
                      text: 'Menor sin Acudiente Adulto',
                      cls: 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60',
                    }
                  : {
                      text: 'Grupo Adultos',
                      cls: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
                    };

            const locText = [
              grp.barrios?.[0],
              grp.comunas?.[0],
              grp.cities?.[0],
              grp.departments?.[0],
            ]
              .filter(Boolean)
              .join(' · ');

            return (
              <div
                key={grp.family_id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden flex flex-col"
              >
                {/* Cabecera del Grupo Familiar */}
                <div className="px-4 py-3.5 bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-black text-slate-900 dark:text-white">
                        {grp.family_label}
                      </h3>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${statusBadge.cls}`}>
                        {statusBadge.text}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1 font-mono font-bold text-blue-700 dark:text-blue-400">
                        <Phone className="h-3 w-3" />
                        +57 {grp.phone10}
                      </span>
                      <span>
                        <strong>{grp.member_count}</strong> integrantes ({grp.adults_count} adultos · {grp.minors_count} menores)
                      </span>
                      {locText && (
                        <span className="inline-flex items-center gap-1 truncate max-w-[260px]" title={locText}>
                          <MapPin className="h-3 w-3 shrink-0" />
                          <span className="truncate">{locText}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {onSelectFamilyInTable && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onSelectFamilyInTable(grp)}
                        className="h-7 px-2.5 text-[11px] font-bold rounded-lg bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                        title="Filtrar la tabla principal a este grupo familiar"
                      >
                        <Table2 className="h-3 w-3 mr-1" />
                        Ver en tabla
                      </Button>
                    )}
                    {onCallPatient && guardianMember && (
                      <LiveCallButton
                        callKey={guardianMember.patient_id}
                        idleLabel={grp.primary_guardian_name ? 'Llamar Acudiente' : 'Llamar'}
                        disabled={callingPatientId === guardianMember.patient_id}
                        size="sm"
                        className="h-7 px-2.5 text-[11px] font-bold rounded-lg"
                        idleClassName="bg-blue-600 hover:bg-blue-700 text-white border-0"
                        onClick={() =>
                          onCallPatient({
                            id: guardianMember.patient_id,
                            patient_id: guardianMember.patient_id,
                            nombre: guardianMember.name,
                            telefono: guardianMember.phone || `+57${grp.phone10}`,
                            cc: guardianMember.document,
                            curso_vida: guardianMember.curso_vida,
                            fechaNacimiento: guardianMember.birthdate,
                            sexo: guardianMember.sex,
                            barrio: guardianMember.barrio,
                            comuna: guardianMember.comuna,
                            direccion: guardianMember.address,
                            grupos_riesgo: guardianMember.grupos_riesgo,
                          })
                        }
                      />
                    )}
                  </div>
                </div>

                {/* Apellidos coincidentes + Acudiente Principal destacado */}
                <div className="px-4 py-2 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-slate-500 dark:text-slate-400 font-semibold">Apellido(s) en común:</span>
                    {grp.shared_surnames.map((sn) => (
                      <span
                        key={sn}
                        className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-bold"
                      >
                        {sn}
                      </span>
                    ))}
                  </div>
                  {grp.primary_guardian_name && (
                    <span className="text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Acudiente: {grp.primary_guardian_name}
                    </span>
                  )}
                </div>

                {/* Lista de Integrantes del Grupo */}
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {grp.members.map((m) => {
                    const isGuardian = m.member_role === 'acudiente_principal';
                    const isMinor = Boolean(m.is_minor);
                    return (
                      <div
                        key={m.patient_id}
                        className={`px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                          isGuardian
                            ? 'bg-emerald-50/35 dark:bg-emerald-950/15'
                            : isMinor
                              ? 'bg-sky-50/30 dark:bg-sky-950/15'
                              : ''
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-xs text-slate-900 dark:text-white">
                              {m.name}
                            </span>
                            {isGuardian ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                <UserCheck className="h-3 w-3" />
                                Acudiente Principal
                              </span>
                            ) : isMinor ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-100 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800">
                                <Baby className="h-3 w-3" />
                                Menor a cargo
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                                Adulto familiar
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="font-mono">
                              {m.tipo_documento || 'CC'} {m.document || 'N/A'}
                            </span>
                            <span>·</span>
                            <span>{m.age_years != null ? `${m.age_years} años` : 'Edad N/D'}</span>
                            <CursoVidaBadge patient={{ curso_vida: m.curso_vida, birthdate: m.birthdate }} />
                            {Array.isArray(m.grupos_riesgo) && m.grupos_riesgo.length > 0 && (
                              <GruposRiesgoBadges patient={{ grupos_riesgo: m.grupos_riesgo }} maxVisible={2} />
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Paginación de Grupos Familiares */}
      {totalGroups > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
          <div>
            Mostrando{' '}
            <span className="font-bold text-slate-900 dark:text-white">
              {((page - 1) * pageSize + 1).toLocaleString('es-CO')}
            </span>
            {' – '}
            <span className="font-bold text-slate-900 dark:text-white">
              {Math.min(page * pageSize, totalGroups).toLocaleString('es-CO')}
            </span>
            {' de '}
            <span className="font-bold text-blue-600 dark:text-blue-400">
              {totalGroups.toLocaleString('es-CO')}
            </span>
            {' grupos familiares'}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 h-8 px-3"
            >
              <ChevronLeft className="h-4 w-4 mr-1" />
              Anterior
            </Button>
            <span className="font-semibold px-2 text-slate-800 dark:text-slate-200">
              Página {page.toLocaleString('es-CO')} de {totalPages.toLocaleString('es-CO')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 h-8 px-3"
            >
              Siguiente
              <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
