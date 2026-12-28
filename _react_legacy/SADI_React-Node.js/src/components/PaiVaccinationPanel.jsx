import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Mail,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Syringe,
  Upload,
  Baby,
  Calendar,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  PAI_AGE_GROUPS,
  formatExactPaiAge,
  normalizePaiwebRawRows,
  paiVaccinationService,
  parsePaiwebCsvText,
} from '@/services/paiVaccinationService';

export default function PaiVaccinationPanel({ onReminderSent }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const hospitalId = user?.hospitalId || user?.hospital_id || null;
  const operatorLabel = user?.name || user?.doctor_name || user?.email || 'enfermeria_pai';

  const [catalog, setCatalog] = useState([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [selectedAgeGroup, setSelectedAgeGroup] = useState('todos');
  const [selectedDoseCode, setSelectedDoseCode] = useState('');
  const [statusFilter, setStatusFilter] = useState('pendiente'); // pendiente | recordada | aplicada | todos
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [cohort, setCohort] = useState({ rows: [], total_count: 0, total_pages: 1, page: 1 });
  const [loadingCohort, setLoadingCohort] = useState(true);
  const [busyRowKey, setBusyRowKey] = useState('');

  // Modal editar semana gestacional (RIAMP)
  const [gestModalRow, setGestModalRow] = useState(null);
  const [gestWeekInput, setGestWeekInput] = useState('');
  const [gestFumInput, setGestFumInput] = useState('');
  const [savingGest, setSavingGest] = useState(false);

  // Modal importador PAIWEB (CSV/Excel)
  const [showImportModal, setShowImportModal] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadCatalog = useCallback(async () => {
    if (!hospitalId) return;
    setLoadingCatalog(true);
    try {
      const rows = await paiVaccinationService.getCatalog(hospitalId);
      setCatalog(rows);
    } catch (err) {
      toast({ title: 'Error cargando catálogo PAI 2026', description: err?.message, variant: 'destructive' });
    } finally {
      setLoadingCatalog(false);
    }
  }, [hospitalId, toast]);

  const loadCohort = useCallback(async () => {
    if (!hospitalId) return;
    setLoadingCohort(true);
    try {
      const data = await paiVaccinationService.getDueCohortPaginated({
        hospitalId,
        doseCode: selectedDoseCode || null,
        ageGroup: selectedAgeGroup,
        status: statusFilter,
        search: debouncedSearch,
        page,
        pageSize,
      });
      setCohort(data);
    } catch (err) {
      toast({ title: 'Error consultando pacientes PAI', description: err?.message, variant: 'destructive' });
    } finally {
      setLoadingCohort(false);
    }
  }, [hospitalId, selectedDoseCode, selectedAgeGroup, statusFilter, debouncedSearch, page, toast]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    loadCohort();
  }, [loadCohort]);

  const visibleCatalogDoses = useMemo(() => {
    if (selectedAgeGroup === 'todos') return catalog;
    return catalog.filter((d) => d.age_group_key === selectedAgeGroup);
  }, [catalog, selectedAgeGroup]);

  const kpis = useMemo(() => {
    return catalog.reduce(
      (acc, d) => {
        acc.eligible += Number(d.eligible_count || 0);
        acc.applied += Number(d.applied_count || 0);
        acc.reminded += Number(d.reminded_count || 0);
        acc.pending += Number(d.pending_count || 0);
        return acc;
      },
      { eligible: 0, applied: 0, reminded: 0, pending: 0 },
    );
  }, [catalog]);

  const handleSendReminder = async (row, channel) => {
    const key = `${row.patient_id}:${row.dose_code}:${channel}`;
    setBusyRowKey(key);
    try {
      await paiVaccinationService.sendDirectivePaiReminder({
        row,
        channel,
        hospitalId,
        recordedBy: operatorLabel,
      });
      toast({
        title: channel === 'sms' ? 'SMS directivo PAI enviado' : 'Correo directivo PAI enviado',
        description: `${row.name} — ${row.vaccine_name} (${row.dose_label}). Carné actualizado (anti-duplicado 30 días).`,
      });
      await Promise.all([loadCohort(), loadCatalog()]);
      if (typeof onReminderSent === 'function') onReminderSent();
    } catch (err) {
      toast({
        title: `No se pudo enviar ${channel === 'sms' ? 'SMS' : 'Correo'}`,
        description: err?.message,
        variant: 'destructive',
      });
    } finally {
      setBusyRowKey('');
    }
  };

  const handleMarkApplied = async (row) => {
    const key = `${row.patient_id}:${row.dose_code}:apply`;
    setBusyRowKey(key);
    try {
      const res = await paiVaccinationService.markVaccination({
        hospitalId,
        patientId: row.patient_id,
        doseCode: row.dose_code,
        status: 'applied',
        source: 'enfermeria_pai',
        notes: `Aplicada registrada desde Consola PAI 2026 (${row.vaccine_name} · ${row.dose_label})`,
        recordedBy: operatorLabel,
      });
      const nextMsg = res?.next_due_at
        ? ` Próxima dosis programada automáticamente para ${res.next_due_at}.`
        : ' Esquema de esta dosis completado.';
      toast({
        title: 'Vacuna marcada como aplicada',
        description: `${row.name} — ${row.vaccine_name} (${row.dose_label}).${nextMsg}`,
      });
      await Promise.all([loadCohort(), loadCatalog()]);
    } catch (err) {
      toast({ title: 'Error registrando aplicación', description: err?.message, variant: 'destructive' });
    } finally {
      setBusyRowKey('');
    }
  };

  const openGestModal = (row) => {
    setGestModalRow(row);
    setGestWeekInput(row.semana_gestacional != null ? String(row.semana_gestacional) : '');
    setGestFumInput(row.fecha_ultima_menstruacion ? String(row.fecha_ultima_menstruacion).slice(0, 10) : '');
  };

  const handleSaveGestational = async (e) => {
    e.preventDefault();
    if (!gestModalRow) return;
    setSavingGest(true);
    try {
      await paiVaccinationService.updateGestationalInfo({
        hospitalId,
        patientId: gestModalRow.patient_id,
        semanaGestacional: gestWeekInput ? Number(gestWeekInput) : null,
        fechaUltimaMenstruacion: gestFumInput || null,
      });
      toast({
        title: 'Semana gestacional actualizada',
        description: `Se recalculó el esquema materno PAI 2026 de ${gestModalRow.name}.`,
      });
      setGestModalRow(null);
      await Promise.all([loadCohort(), loadCatalog()]);
    } catch (err) {
      toast({ title: 'Error guardando semana gestacional', description: err?.message, variant: 'destructive' });
    } finally {
      setSavingGest(false);
    }
  };

  const handleDownloadTemplateCsv = () => {
    const csv = [
      'documento,vacuna,dosis,fecha_aplicacion,estado,observacion',
      '1006010518,VPH,Unica,2026-03-15,applied,Carné PAIWEB',
      '1111797340,Toxoide Tetanico Td,Td1,2026-04-10,applied,IPS Central',
      '16889490,Influenza estacional,Anual 60+,2026-05-01,applied,Jornada PAI',
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla_importacion_PAIWEB_SADI.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileSelected = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportSummary(null);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
        const text = await file.text();
        setImportPreview({ fileName: file.name, ...parsePaiwebCsvText(text) });
      } else {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
        setImportPreview({ fileName: file.name, ...normalizePaiwebRawRows(rawRows) });
      }
    } catch (err) {
      toast({ title: 'No se pudo leer el archivo PAIWEB', description: err?.message, variant: 'destructive' });
    }
  };

  const handleExecuteImport = async () => {
    if (!importPreview?.records?.length) return;
    setImporting(true);
    try {
      const summary = await paiVaccinationService.bulkImportPaiweb({
        hospitalId,
        records: importPreview.records,
        recordedBy: operatorLabel,
      });
      setImportSummary(summary);
      toast({
        title: 'Importación PAIWEB completada',
        description: `${summary.imported_records} dosis cargadas en el carné vacunal (${summary.matched_patients} pacientes encontrados).`,
      });
      await Promise.all([loadCohort(), loadCatalog()]);
    } catch (err) {
      toast({ title: 'Error importando PAIWEB', description: err?.message, variant: 'destructive' });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Banner Ejecutivo PAI 2026 (30 Dosis) */}
      <div className="rounded-3xl border border-teal-200/80 dark:border-teal-800/60 bg-gradient-to-br from-teal-700 via-teal-800 to-slate-900 p-5 text-white shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-teal-200">
              <Syringe className="h-4 w-4" />
              Esquema Nacional PAI 2026 · {catalog.length || 30} Dosis Oficiales · Enfoque Directivo (SMS y Correo)
            </div>
            <h2 className="text-xl font-black mt-1">
              Motor Vacunal por Edad Exacta, Semana Gestacional y Carné PAIWEB
            </h2>
            <p className="text-xs text-teal-100/90 mt-1 max-w-3xl">
              Asume automáticamente los hitos previos cumplidos (salvo puesta al día importada de PAIWEB) e indica directamente a cada paciente qué vacuna y dosis le corresponde hoy — siempre por <strong>SMS o Correo Electrónico</strong>, sin llamadas de voz.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setImportPreview(null);
                setImportSummary(null);
                setShowImportModal(true);
              }}
              className="rounded-xl bg-white/10 hover:bg-white/20 text-white border-white/25 text-xs font-bold gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" />
              Importar PAIWEB (CSV/Excel)
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => Promise.all([loadCatalog(), loadCohort()])}
              disabled={loadingCatalog || loadingCohort}
              className="rounded-xl bg-white/10 hover:bg-white/20 text-white border-white/25 text-xs font-bold gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingCatalog || loadingCohort ? 'animate-spin' : ''}`} />
              Actualizar
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          <div className="rounded-2xl bg-white/10 border border-white/15 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase text-teal-200">Dosis en Catálogo PAI</div>
            <div className="text-xl font-black mt-0.5">{catalog.length || 30}</div>
            <div className="text-[10px] text-teal-100/80">RN a 60+ años y Gestantes</div>
          </div>
          <div className="rounded-2xl bg-white/10 border border-white/15 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase text-amber-200">Pendientes por Recordar</div>
            <div className="text-xl font-black mt-0.5">{kpis.pending.toLocaleString('es-CO')}</div>
            <div className="text-[10px] text-teal-100/80">Según edad exacta / gestación hoy</div>
          </div>
          <div className="rounded-2xl bg-white/10 border border-white/15 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase text-cyan-200">Recordados (30 días)</div>
            <div className="text-xl font-black mt-0.5">{kpis.reminded.toLocaleString('es-CO')}</div>
            <div className="text-[10px] text-teal-100/80">Protección anti-duplicado activa</div>
          </div>
          <div className="rounded-2xl bg-white/10 border border-white/15 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase text-emerald-200">Aplicadas en Carné</div>
            <div className="text-xl font-black mt-0.5">{kpis.applied.toLocaleString('es-CO')}</div>
            <div className="text-[10px] text-teal-100/80">PAIWEB + Enfermería PAI</div>
          </div>
        </div>
      </div>

      {/* Selector de Etapa Etaria / Gestacional */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-gray-200/80 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {PAI_AGE_GROUPS.map((g) => {
            const active = selectedAgeGroup === g.key;
            return (
              <button
                key={g.key}
                type="button"
                onClick={() => {
                  setSelectedAgeGroup(g.key);
                  setSelectedDoseCode('');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all ${
                  active
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'bg-gray-50 dark:bg-slate-800 text-gray-700 dark:text-slate-300 border border-gray-200 dark:border-slate-700 hover:bg-gray-100 dark:hover:bg-slate-700'
                }`}
              >
                {g.label}
              </button>
            );
          })}
        </div>

        {/* Matriz de las 30 Vacunas / Dosis con conteo real */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-2 max-h-56 overflow-y-auto pr-1">
          {visibleCatalogDoses.map((d) => {
            const isSel = selectedDoseCode === d.dose_code;
            return (
              <button
                key={d.dose_code}
                type="button"
                onClick={() => {
                  setSelectedDoseCode(isSel ? '' : d.dose_code);
                  setPage(1);
                }}
                className={`text-left p-2.5 rounded-2xl border transition-all ${
                  isSel
                    ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-500 ring-1 ring-teal-500'
                    : 'bg-gray-50/70 dark:bg-slate-800/60 border-gray-200/80 dark:border-slate-700/80 hover:border-teal-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-mono font-bold text-teal-700 dark:text-teal-300">
                    #{String(d.row_order).padStart(2, '0')} · {d.age_label}
                  </span>
                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-teal-600/15 text-teal-800 dark:text-teal-200">
                    {Number(d.pending_count || 0).toLocaleString('es-CO')}
                  </span>
                </div>
                <div className="text-xs font-bold text-gray-900 dark:text-white truncate mt-0.5" title={d.vaccine_name}>
                  {d.vaccine_name}
                </div>
                <div className="text-[10px] text-gray-500 dark:text-slate-400 truncate" title={d.dose_label}>
                  {d.dose_label}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filtros de Estado + Buscador + Tabla Paginada de Pacientes */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-gray-200/80 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'pendiente', label: 'Pendientes hoy' },
              { id: 'recordada', label: 'Recordados (30d)' },
              { id: 'aplicada', label: 'Aplicadas' },
              { id: 'todos', label: 'Todos' },
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => {
                  setStatusFilter(st.id);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  statusFilter === st.id
                    ? 'bg-slate-900 dark:bg-teal-600 text-white'
                    : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 hover:bg-gray-200 dark:hover:bg-slate-700'
                }`}
              >
                {st.label}
              </button>
            ))}
            {selectedDoseCode && (
              <button
                type="button"
                onClick={() => {
                  setSelectedDoseCode('');
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-800"
              >
                Filtro activo: {catalog.find((c) => c.dose_code === selectedDoseCode)?.vaccine_name || selectedDoseCode} ×
              </button>
            )}
          </div>

          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400 dark:text-slate-500" />
            <input
              type="text"
              placeholder="Buscar paciente por nombre, cédula, teléfono o barrio..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-semibold border-b border-gray-100 dark:border-slate-800">
              <tr>
                <th className="p-3">Paciente &amp; Edad Exacta</th>
                <th className="p-3">Vacuna y Dosis Exacta (PAI 2026)</th>
                <th className="p-3">Mensaje Directivo (SMS / Correo)</th>
                <th className="p-3">Estado Carné</th>
                <th className="p-3 text-right">Acciones (Solo SMS / Correo / Carné)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
              {loadingCohort ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-gray-400 dark:text-slate-500">
                    Calculando cohorte PAI 2026 en base de datos...
                  </td>
                </tr>
              ) : (cohort.rows || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-gray-400 dark:text-slate-500">
                    No hay registros para el filtro seleccionado. Prueba otra dosis o estado.
                  </td>
                </tr>
              ) : (
                cohort.rows.map((row) => {
                  const rowId = `${row.patient_id}:${row.dose_code}`;
                  const busySms = busyRowKey === `${rowId}:sms`;
                  const busyEmail = busyRowKey === `${rowId}:email`;
                  const busyApply = busyRowKey === `${rowId}:apply`;
                  const hasEmail = String(row.email || '').includes('@');

                  return (
                    <tr key={rowId} className="hover:bg-gray-50/70 dark:hover:bg-slate-800/40 transition-colors">
                      <td className="p-3 align-top">
                        <div className="font-bold text-gray-900 dark:text-white">{row.name}</div>
                        <div className="text-[11px] text-gray-500 dark:text-slate-400 font-mono">
                          CC {row.document} · {row.phone || 'Sin tel.'}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                            {formatExactPaiAge(row.age_days, row.semana_gestacional)}
                          </span>
                          {row.is_gestante && (
                            <button
                              type="button"
                              onClick={() => openGestModal(row)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-800 hover:bg-rose-200 dark:hover:bg-rose-900/60"
                            >
                              <Baby className="h-3 w-3" />
                              {row.semana_gestacional ? `Sem. ${row.semana_gestacional} (editar)` : 'Registrar sem. gest.'}
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="p-3 align-top">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-200 border border-teal-200 dark:border-teal-800">
                          #{String(row.row_order).padStart(2, '0')} · {row.age_label}
                        </span>
                        <div className="font-bold text-gray-900 dark:text-white mt-1">{row.vaccine_name}</div>
                        <div className="text-[11px] text-teal-700 dark:text-teal-300 font-semibold">{row.dose_label}</div>
                      </td>

                      <td className="p-3 align-top max-w-sm">
                        <p className="text-[11px] text-gray-700 dark:text-slate-300 leading-relaxed bg-gray-50 dark:bg-slate-800/70 p-2 rounded-xl border border-gray-200/70 dark:border-slate-700/70">
                          {row.directive_sms}
                        </p>
                      </td>

                      <td className="p-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                            row.status === 'aplicada'
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800'
                              : row.status === 'recordada'
                                ? 'bg-cyan-100 dark:bg-cyan-950/60 text-cyan-800 dark:text-cyan-200 border-cyan-300 dark:border-cyan-800'
                                : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-800'
                          }`}
                        >
                          {row.status === 'aplicada'
                            ? 'Aplicada'
                            : row.status === 'recordada'
                              ? `Recordada (${(row.reminder_channel || 'SMS').toUpperCase()})`
                              : 'Pendiente'}
                        </span>
                        {row.applied_at && (
                          <div className="text-[10px] text-gray-500 dark:text-slate-400 mt-1">
                            Aplicada: {String(row.applied_at).slice(0, 10)}
                          </div>
                        )}
                        {row.next_due_at && (
                          <div className="text-[10px] font-semibold text-teal-700 dark:text-teal-300 mt-0.5 flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            Próx.: {String(row.next_due_at).slice(0, 10)}
                          </div>
                        )}
                      </td>

                      <td className="p-3 align-top text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busyRowKey) || !row.phone}
                            onClick={() => handleSendReminder(row, 'sms')}
                            className="h-7 px-2.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold gap-1"
                          >
                            <Send className="h-3 w-3" />
                            {busySms ? 'Enviando...' : 'SMS'}
                          </Button>

                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busyRowKey) || !hasEmail}
                            title={hasEmail ? row.email : 'Paciente sin correo registrado'}
                            onClick={() => handleSendReminder(row, 'email')}
                            className="h-7 px-2.5 rounded-lg text-[11px] font-bold gap-1 border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/50"
                          >
                            <Mail className="h-3 w-3" />
                            {busyEmail ? 'Enviando...' : 'Correo'}
                          </Button>

                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busyRowKey)}
                            onClick={() => handleMarkApplied(row)}
                            className="h-7 px-2.5 rounded-lg text-[11px] font-bold gap-1 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            {busyApply ? 'Guardando...' : 'Aplicada'}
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

        {/* Paginación */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-gray-100 dark:border-slate-800 text-xs text-gray-500 dark:text-slate-400">
          <span>
            Mostrando página <strong>{cohort.page || page}</strong> de <strong>{cohort.total_pages || 1}</strong> ·{' '}
            <strong>{Number(cohort.total_count || 0).toLocaleString('es-CO')}</strong> registros coincidentes
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page <= 1 || loadingCohort}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 px-2.5 rounded-xl text-xs"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page >= (cohort.total_pages || 1) || loadingCohort}
              onClick={() => setPage((p) => p + 1)}
              className="h-8 px-2.5 rounded-xl text-xs"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* MODAL SEMANA GESTACIONAL / FUM */}
      <Dialog open={Boolean(gestModalRow)} onOpenChange={(o) => !o && setGestModalRow(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-black flex items-center gap-2">
              <Baby className="h-5 w-5 text-rose-500" />
              Semana Gestacional · PAI Materno
            </DialogTitle>
            <DialogDescription>
              {gestModalRow?.name} (CC {gestModalRow?.document}). Con la semana gestacional o FUM, SADI asigna automáticamente Influenza (sem. 14+), TdaP (sem. 20–36) y VSR (sem. 28–36).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveGestational} className="space-y-3 pt-2">
            <div>
              <label className="block text-xs font-bold mb-1 text-gray-700 dark:text-slate-300">
                Semana Gestacional actual (1 a 42)
              </label>
              <input
                type="number"
                min={1}
                max={42}
                value={gestWeekInput}
                onChange={(e) => setGestWeekInput(e.target.value)}
                placeholder="Ej: 28"
                className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1 text-gray-700 dark:text-slate-300">
                Fecha de Última Menstruación (FUM — opcional, calcula la semana automáticamente cada día)
              </label>
              <input
                type="date"
                value={gestFumInput}
                onChange={(e) => setGestFumInput(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setGestModalRow(null)}>
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={savingGest} className="bg-teal-600 hover:bg-teal-700 text-white">
                {savingGest ? 'Guardando...' : 'Guardar y Recalcular'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL IMPORTADOR PAIWEB (CSV / EXCEL) */}
      <Dialog open={showImportModal} onOpenChange={setShowImportModal}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-base font-black flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-teal-600" />
              Importar Carné Vacunal desde PAIWEB / Hospital
            </DialogTitle>
            <DialogDescription>
              Sube un archivo CSV o Excel (.xlsx) con columnas <strong>documento</strong>, <strong>vacuna</strong> (o <code>dose_code</code>), <strong>dosis</strong> y <strong>fecha_aplicacion</strong> para actualizar el carné y evitar recordatorios de vacunas ya aplicadas.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={handleFileSelected}
                className="hidden"
              />
              <Button
                type="button"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold gap-1.5"
              >
                <Upload className="h-3.5 w-3.5" />
                Seleccionar CSV / Excel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleDownloadTemplateCsv}
                className="rounded-xl text-xs font-bold gap-1.5"
              >
                <Download className="h-3.5 w-3.5" />
                Descargar Plantilla CSV
              </Button>
            </div>

            {importPreview && (
              <div className="rounded-2xl border border-teal-200 dark:border-teal-800 bg-teal-50/50 dark:bg-teal-950/30 p-3 text-xs space-y-2">
                <div className="font-bold text-teal-900 dark:text-teal-200">
                  Archivo: {importPreview.fileName} — {importPreview.records.length} filas válidas ({importPreview.skipped} omitidas)
                </div>
                {importPreview.errors?.length > 0 && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5 max-h-24 overflow-y-auto">
                    {importPreview.errors.map((err, i) => (
                      <div key={i}>• {err}</div>
                    ))}
                  </div>
                )}
                {importPreview.records.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={importing}
                    onClick={handleExecuteImport}
                    className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    {importing ? 'Importando en PostgreSQL...' : `Importar ${importPreview.records.length} registros al Carné PAI`}
                  </Button>
                )}
              </div>
            )}

            {importSummary && (
              <div className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-3 text-xs space-y-1 text-emerald-900 dark:text-emerald-200">
                <div className="font-black">Resultado de la Importación PAIWEB:</div>
                <div>• Filas procesadas: <strong>{importSummary.total_rows}</strong></div>
                <div>• Pacientes encontrados en el hospital: <strong>{importSummary.matched_patients}</strong></div>
                <div>• Dosis registradas/actualizadas: <strong>{importSummary.imported_records}</strong></div>
                {importSummary.unmatched_count > 0 && (
                  <div className="text-amber-700 dark:text-amber-300">
                    • Documentos no encontrados en BD: <strong>{importSummary.unmatched_count}</strong>
                    {importSummary.unmatched_sample?.length > 0 && (
                      <span> (ej.: {importSummary.unmatched_sample.slice(0, 5).join(', ')})</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
