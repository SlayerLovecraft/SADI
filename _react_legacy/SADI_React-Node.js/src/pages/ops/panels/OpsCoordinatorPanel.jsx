import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FileCode2,
  Mail,
  MessageSquare,
  PhoneCall,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

const MODE_OPTIONS = [
  { value: 'supervisado', label: 'Supervisado (1 clic)', tone: 'text-amber-300 border-amber-500/40 bg-amber-500/10' },
  { value: 'autonomo_con_guardrails', label: 'Autónomo + Guardrails', tone: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10' },
  { value: 'observador', label: 'Solo Observador', tone: 'text-slate-300 border-slate-600 bg-slate-800/70' },
];

const SCOPE_META = {
  voice_res3280: { label: 'Voz IA · Controles Preventivos', channel: 'call_ia' },
  voice_campaign: { label: 'Voz IA · Campañas', channel: 'call_ia' },
  sms_res3280_fallback: { label: 'SMS · Respaldo Sin Contacto', channel: 'sms' },
  sms_campaign_default: { label: 'SMS · Campañas', channel: 'sms' },
  email_campaign_default: { label: 'Correo Electrónico · Campañas', channel: 'email' },
  whatsapp_default: { label: 'WhatsApp (En espera)', channel: 'whatsapp' },
};

const SEVERITY_BADGE = {
  critical: 'border-rose-500/50 bg-rose-950/60 text-rose-200',
  high: 'border-orange-500/50 bg-orange-950/60 text-orange-200',
  medium: 'border-amber-500/50 bg-amber-950/50 text-amber-200',
  low: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200',
};

const STATUS_BADGE = {
  active: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
  draft: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  rolled_back: 'border-rose-500/50 bg-rose-500/15 text-rose-200',
  archived: 'border-slate-600 bg-slate-800 text-slate-300',
  rejected: 'border-slate-700 bg-slate-900 text-slate-400',
};

function ChannelIcon({ channel, className = 'h-4 w-4' }) {
  if (channel === 'call_ia') return <PhoneCall className={className} />;
  if (channel === 'sms') return <MessageSquare className={className} />;
  if (channel === 'email') return <Mail className={className} />;
  return <MessageSquare className={`${className} opacity-50`} />;
}

export default function OpsCoordinatorPanel({ canOperate, notify }) {
  const [subTab, setSubTab] = useState('overview'); // overview | audits | prompts | watchdog | config
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');

  const [overview, setOverview] = useState(null);
  const [evaluations, setEvaluations] = useState([]);
  const [evalChannelFilter, setEvalChannelFilter] = useState('all');
  const [evalSeverityFilter, setEvalSeverityFilter] = useState('all');
  const [selectedEval, setSelectedEval] = useState(null);

  const [prompts, setPrompts] = useState([]);
  const [selectedScope, setSelectedScope] = useState('voice_res3280');
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [manualRationale, setManualRationale] = useState('');
  const [showManualEditor, setShowManualEditor] = useState(false);

  const [runs, setRuns] = useState([]);
  const [configDraft, setConfigDraft] = useState(null);
  const [forbiddenText, setForbiddenText] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, evs, prs, rns] = await Promise.all([
        opsNocService.getCoordinatorOverview(),
        opsNocService.getCoordinatorEvaluations({
          channel: evalChannelFilter,
          severity: evalSeverityFilter,
          limit: 80,
        }),
        opsNocService.getCoordinatorPrompts('all'),
        opsNocService.getCoordinatorRuns(50),
      ]);
      setOverview(ov);
      setEvaluations(evs.evaluations || []);
      setPrompts(prs.versions || []);
      setRuns(rns.runs || []);
      if (ov?.config) {
        setConfigDraft(ov.config);
        setForbiddenText((ov.config.forbidden_phrases || []).join(', '));
      }
    } catch (err) {
      notify('error', err?.message || 'Error cargando módulo IA Coordinadora');
    } finally {
      setLoading(false);
    }
  }, [evalChannelFilter, evalSeverityFilter, notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const scopedPrompts = useMemo(
    () => prompts.filter((p) => p.scope === selectedScope),
    [prompts, selectedScope],
  );

  const pendingDrafts = useMemo(
    () => prompts.filter((p) => p.status === 'draft'),
    [prompts],
  );

  const handleToggleEnabled = async () => {
    if (!canOperate || !overview?.config) return;
    setBusyAction('toggle');
    try {
      const next = !overview.config.enabled;
      await opsNocService.updateCoordinatorConfig({ enabled: next });
      notify('ok', next ? 'Agente IA Coordinador ACTIVADO (modo post-evento).' : 'Agente IA Coordinador PAUSADO.');
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error cambiando estado del Coordinador');
    } finally {
      setBusyAction('');
    }
  };

  const handleRunBackfill = async () => {
    setBusyAction('backfill');
    try {
      const res = await opsNocService.backfillCoordinatorEvaluations(15);
      notify('ok', `Auditoría post-llamada ejecutada: ${res.queuedCalls} encoladas, ${res.processedNow} evaluadas ahora.`);
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error ejecutando auditoría retrospectiva');
    } finally {
      setBusyAction('');
    }
  };

  const handleRunWatchdog = async () => {
    setBusyAction('watchdog');
    try {
      const res = await opsNocService.runCoordinatorWatchdog();
      notify(
        res.findings?.length > 0 ? 'error' : 'ok',
        `${res.summary} (${res.durationMs} ms)`,
      );
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error ejecutando Vigía 360°');
    } finally {
      setBusyAction('');
    }
  };

  const handleOptimizeScope = async (scope) => {
    setBusyAction(`opt:${scope}`);
    try {
      const res = await opsNocService.optimizeCoordinatorPrompt(scope);
      notify(
        'ok',
        res.activated
          ? `Nueva versión v${res.version?.version_number} de ${SCOPE_META[scope]?.label || scope} validada y activada.`
          : `Borrador v${res.version?.version_number} generado para aprobación en 1 clic (${res.engineUsed}).`,
      );
      setSelectedScope(scope);
      setSubTab('prompts');
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'No se pudo generar propuesta de mejora');
    } finally {
      setBusyAction('');
    }
  };

  const handleApproveDraft = async (version) => {
    setBusyAction(`approve:${version.id}`);
    try {
      await opsNocService.approveCoordinatorPrompt(version.id);
      notify('ok', `Guión v${version.version_number} (${SCOPE_META[version.scope]?.label}) aprobado y activo en producción.`);
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error aprobando versión');
    } finally {
      setBusyAction('');
    }
  };

  const handleRejectDraft = async (version) => {
    setBusyAction(`reject:${version.id}`);
    try {
      await opsNocService.rejectCoordinatorPrompt(version.id, 'Descartado por operador NOC');
      notify('ok', `Borrador v${version.version_number} rechazado.`);
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error rechazando borrador');
    } finally {
      setBusyAction('');
    }
  };

  const handleRollbackVersion = async (version) => {
    setBusyAction(`rollback:${version.id}`);
    try {
      await opsNocService.rollbackCoordinatorPrompt(version.id, 'Rollback manual en 1 clic desde SADI NOC');
      notify('ok', `Rollback completado: restaurada versión v${version.version_number} en ${SCOPE_META[version.scope]?.label}.`);
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error ejecutando rollback');
    } finally {
      setBusyAction('');
    }
  };

  const handleCreateManualDraft = async (e) => {
    e.preventDefault();
    if (!manualContent.trim()) return;
    setBusyAction('manual_draft');
    try {
      const res = await opsNocService.createManualCoordinatorPrompt({
        scope: selectedScope,
        title: manualTitle.trim() || `Edición NOC · ${SCOPE_META[selectedScope]?.label}`,
        content: manualContent.trim(),
        rationale: manualRationale.trim() || 'Ajuste manual revisado con guardrails desde SADI NOC',
      });
      notify('ok', `Borrador v${res.version?.version_number} creado y validado por guardrails.`);
      setShowManualEditor(false);
      setManualTitle('');
      setManualContent('');
      setManualRationale('');
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Bloqueado por guardrails de seguridad');
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    if (!configDraft) return;
    setBusyAction('save_cfg');
    try {
      const phrases = forbiddenText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await opsNocService.updateCoordinatorConfig({
        enabled: configDraft.enabled,
        mode_voice: configDraft.mode_voice,
        mode_sms: configDraft.mode_sms,
        mode_email: configDraft.mode_email,
        mode_whatsapp: configDraft.mode_whatsapp,
        hard_max_call_duration_sec: Math.min(240, Number(configDraft.hard_max_call_duration_sec || 240)),
        target_res3280_duration_sec: Number(configDraft.target_res3280_duration_sec || 65),
        target_campaign_duration_sec: Number(configDraft.target_campaign_duration_sec || 35),
        allow_safe_auto_remediation: Boolean(configDraft.allow_safe_auto_remediation),
        log_watch_interval_minutes: Number(configDraft.log_watch_interval_minutes || 15),
        optimize_every_n_samples: Number(configDraft.optimize_every_n_samples || 5),
        daily_llm_budget_calls: Number(configDraft.daily_llm_budget_calls || 400),
        audit_model: configDraft.audit_model,
        optimizer_model: configDraft.optimizer_model,
        forbidden_phrases: phrases,
      });
      notify('ok', 'Políticas y guardrails del Agente IA Coordinador guardados.');
      await loadAll();
    } catch (err) {
      notify('error', err?.message || 'Error guardando configuración');
    } finally {
      setBusyAction('');
    }
  };

  const cfg = overview?.config;
  const kpis = overview?.kpis || {};
  const llm = overview?.llm || {};

  return (
    <div className="space-y-5">
      {/* Encabezado Ejecutivo del Agente IA Coordinador */}
      <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5 shadow-lg">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-300">
              <Bot className="h-6 w-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-100">
                  IA Coordinadora · Vigía de Calidad Omnicanal
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                    cfg?.enabled
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-slate-600 bg-slate-800 text-slate-400'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${cfg?.enabled ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                  {cfg?.enabled ? 'VIGÍA ACTIVO · POST-EVENTO' : 'PAUSADO'}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-cyan-200">
                  <Clock className="h-3 w-3" />
                  TOPE DURO LLAMADA: {cfg?.hard_max_call_duration_sec ?? 240}s
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Supervisa post-llamada y post-envío (0 ms en vivo) · Optimiza guiones con Gemini para acortar llamadas ·
                Auto-remediaciones seguras sobre servicios y logs.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>

            {canOperate && (
              <>
                <button
                  type="button"
                  onClick={handleRunBackfill}
                  disabled={Boolean(busyAction)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busyAction === 'backfill' ? 'Auditando...' : 'Auditar Llamadas Recientes'}
                </button>

                <button
                  type="button"
                  onClick={handleRunWatchdog}
                  disabled={Boolean(busyAction)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  {busyAction === 'watchdog' ? 'Ejecutando Vigía...' : 'Vigía Logs 360° Ahora'}
                </button>

                <button
                  type="button"
                  onClick={handleToggleEnabled}
                  disabled={Boolean(busyAction)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold ${
                    cfg?.enabled
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
                      : 'border-emerald-500/40 bg-emerald-600 text-white hover:bg-emerald-500'
                  }`}
                >
                  {cfg?.enabled ? 'Pausar Vigía' : 'Activar Vigía'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Aviso si falta GEMINI_API_KEY en el VPS */}
        {overview && !llm.geminiConfigured && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <strong className="font-bold">GEMINI_API_KEY pendiente en el VPS:</strong> el motor determinístico de
              calidad, guardrails de 240s y auto-remediaciones de logs ya está activo. Para habilitar el razonamiento
              profundo con <code className="font-mono text-amber-100">{llm.auditModel}</code> y redacción de guiones con{' '}
              <code className="font-mono text-amber-100">{llm.optimizerModel}</code>, añade{' '}
              <code className="font-mono text-amber-100">GEMINI_API_KEY=...</code> en{' '}
              <code className="font-mono text-amber-100">/opt/sadi/sadi-core-api/.env</code> y reinicia{' '}
              <code className="font-mono text-amber-100">sadi-core-api</code>.
            </div>
          </div>
        )}

        {/* Sub-navegación del módulo */}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800 pt-4">
          {[
            { id: 'overview', label: 'Resumen Vigía 360°', icon: Activity },
            { id: 'audits', label: `Auditoría Omnicanal (${evaluations.length})`, icon: ShieldCheck },
            {
              id: 'prompts',
              label: `Guiones y Versiones${pendingDrafts.length > 0 ? ` (${pendingDrafts.length} por aprobar)` : ''}`,
              icon: FileCode2,
            },
            { id: 'watchdog', label: `Vigía Logs & Remediaciones (${runs.length})`, icon: Wrench },
            { id: 'config', label: 'Políticas y Guardrails', icon: Sliders },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ================================================================= */}
      {/* SUBTAB 1: RESUMEN VIGÍA 360°                                      */}
      {/* ================================================================= */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* KPIs principales */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-700/90 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Duración Promedio Llamada</span>
                <Clock className="h-4 w-4 text-cyan-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-2xl font-bold text-slate-100">
                  {kpis.avgCallDurationSec != null ? `${kpis.avgCallDurationSec}s` : '—'}
                </span>
                <span className="text-[11px] text-slate-400">
                  meta ≤ {cfg?.target_res3280_duration_sec ?? 65}s · tope {cfg?.hard_max_call_duration_sec ?? 240}s
                </span>
              </div>
              <div className="mt-2 text-[11px] text-emerald-300">
                {kpis.hardLimitViolations === 0
                  ? `0 violaciones del tope de ${cfg?.hard_max_call_duration_sec ?? 240}s`
                  : `${kpis.hardLimitViolations} llamada(s) > ${cfg?.hard_max_call_duration_sec ?? 240}s detectadas`}
              </div>
            </div>

            <div className="rounded-xl border border-slate-700/90 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Score Calidad IA (30d)</span>
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-2xl font-bold text-slate-100">
                  {kpis.avgQaScore != null ? `${kpis.avgQaScore}/100` : '—'}
                </span>
                <span className="text-[11px] text-slate-400">
                  Brevedad: {kpis.avgBrevityScore != null ? `${kpis.avgBrevityScore}/100` : '—'}
                </span>
              </div>
              <div className="mt-2 text-[11px] text-slate-400">
                {kpis.totalEvaluations || 0} auditorías · ~{kpis.totalSaveableSec || 0}s ahorrables detectados
              </div>
            </div>

            <div className="rounded-xl border border-slate-700/90 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Guiones por Aprobar (1 Clic)</span>
                <FileCode2 className="h-4 w-4 text-amber-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-2xl font-bold text-amber-300">
                  {kpis.pendingDrafts || 0}
                </span>
                <span className="text-[11px] text-slate-400">
                  {kpis.activeVersions || 0} activos · {kpis.rollbacks || 0} rollbacks
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('prompts')}
                className="mt-2 text-[11px] font-semibold text-cyan-300 hover:underline"
              >
                Revisar versiones y diffs →
              </button>
            </div>

            <div className="rounded-xl border border-slate-700/90 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Motor Gemini & Presupuesto</span>
                <Sparkles className="h-4 w-4 text-violet-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-lg font-bold text-slate-100">
                  {llm.geminiConfigured ? 'Gemini Activo' : 'Heurístico'}
                </span>
              </div>
              <div className="mt-2 font-mono text-[11px] text-slate-400">
                Hoy: {llm.usedToday || 0}/{llm.dailyBudget || 400} llamadas IA · Cola: {overview?.queue?.queued || 0}
              </div>
              {llm.geminiConfigured && (
                <div className="mt-1 truncate font-mono text-[10px] text-violet-300/90" title={`${llm.auditModel} · ${llm.optimizerModel}`}>
                  {llm.auditModel} · {llm.optimizerModel}
                </div>
              )}
            </div>
          </div>

          {/* Estado por Canal Omnicanal (Voz IA, SMS, Correo, WhatsApp en gris) */}
          <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5">
            <h3 className="text-sm font-bold text-slate-100">Estado de Vigilancia por Canal</h3>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              {(overview?.channels || []).map((ch) => {
                const modeInfo = MODE_OPTIONS.find((m) => m.value === ch.mode) || MODE_OPTIONS[0];
                return (
                  <div
                    key={ch.id}
                    className={`rounded-xl border p-4 ${
                      ch.active
                        ? 'border-slate-700 bg-slate-950/70'
                        : 'border-slate-800 bg-slate-950/40 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                        <ChannelIcon channel={ch.id} className="h-4 w-4 text-cyan-400" />
                        <span>{ch.label}</span>
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between">
                      <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${modeInfo.tone}`}>
                        {ch.active ? modeInfo.label : 'INACTIVO (EN ESPERA)'}
                      </span>
                      <span className="font-mono text-xs text-slate-300">
                        {ch.avgQaScore != null ? `${ch.avgQaScore}/100` : '—'}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                      <span>{ch.evals} auditorías</span>
                      <span>{ch.alerts > 0 ? `${ch.alerts} alerta(s)` : 'Sin alertas'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Tendencia diaria de duración de llamadas + Últimos barridos */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-100">Evolución Diaria · Duración de Llamadas</h3>
                <span className="font-mono text-[10px] text-slate-400">Meta ≤ {cfg?.target_res3280_duration_sec ?? 65}s</span>
              </div>
              {overview?.dailyDurationTrend?.length > 0 ? (
                <div className="mt-4 space-y-2.5">
                  {overview.dailyDurationTrend.map((d) => {
                    const dur = Number(d.avg_duration_sec || 0);
                    const maxCeiling = cfg?.hard_max_call_duration_sec ?? 240;
                    const pct = Math.min(100, Math.round((dur / maxCeiling) * 100));
                    const barColor =
                      dur > maxCeiling
                        ? 'bg-rose-500'
                        : dur > (cfg?.target_res3280_duration_sec ?? 65)
                          ? 'bg-amber-400'
                          : 'bg-emerald-400';
                    return (
                      <div key={d.day} className="space-y-1">
                        <div className="flex items-center justify-between font-mono text-[11px] text-slate-300">
                          <span>{d.day} ({d.calls} llam.)</span>
                          <span>{dur}s · QA {d.avg_qa_score}/100</span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                          <div className={`h-full rounded-full ${barColor}`} style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-6 text-xs text-slate-400">
                  Aún no hay evaluaciones de llamadas completadas. Pulsa <strong>Auditar Llamadas Recientes</strong> o espera la próxima llamada.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5">
              <h3 className="text-sm font-bold text-slate-100">Actividad Reciente del Vigía</h3>
              <div className="mt-3 space-y-2.5">
                {(overview?.recentRuns || []).length === 0 ? (
                  <p className="text-xs text-slate-400">Sin barridos registrados aún.</p>
                ) : (
                  overview.recentRuns.map((r) => (
                    <div key={r.id} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-bold uppercase text-cyan-300">{r.run_type}</span>
                        <span className="font-mono text-[10px] text-slate-500">{formatOpsDate(r.created_at)}</span>
                      </div>
                      <p className="mt-1 text-slate-200">{r.summary}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUBTAB 2: AUDITORÍA POST-EVENTO OMNICANAL                         */}
      {/* ================================================================= */}
      {subTab === 'audits' && (
        <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-slate-100">Auditorías Post-Llamada, SMS y Correo</h3>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={evalChannelFilter}
                onChange={(e) => setEvalChannelFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="all">Todos los canales</option>
                <option value="call_ia">Llamadas IA</option>
                <option value="sms">SMS</option>
                <option value="email">Correos</option>
                <option value="whatsapp">WhatsApp</option>
              </select>
              <select
                value={evalSeverityFilter}
                onChange={(e) => setEvalSeverityFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="all">Todas las severidades</option>
                <option value="critical">Crítica</option>
                <option value="high">Alta</option>
                <option value="medium">Media</option>
                <option value="low">Baja / Limpia</option>
              </select>
            </div>
          </div>

          {evaluations.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-8 text-center text-xs text-slate-400">
              No hay auditorías registradas con este filtro. Usa <strong>Auditar Llamadas Recientes</strong> para analizar sesiones previas.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/90 font-mono text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Fecha</th>
                    <th className="px-3 py-2.5">Canal / Ámbito</th>
                    <th className="px-3 py-2.5">QA / Brevedad</th>
                    <th className="px-3 py-2.5">Duración</th>
                    <th className="px-3 py-2.5">Severidad</th>
                    <th className="px-3 py-2.5">Resumen</th>
                    <th className="px-3 py-2.5 text-right">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {evaluations.map((ev) => (
                    <tr key={ev.id} className="hover:bg-slate-800/40">
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-400">
                        {formatOpsDate(ev.created_at)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                          <ChannelIcon channel={ev.channel} className="h-3.5 w-3.5 text-cyan-400" />
                          <span>{SCOPE_META[ev.scope]?.label || ev.channel}</span>
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">{ev.engine_used}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono">
                        <span className="font-bold text-slate-100">{ev.quality_score}</span>
                        <span className="text-slate-500"> / {ev.brevity_score}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                        {ev.channel === 'call_ia' ? (
                          <span className={ev.exceeded_hard_limit ? 'font-bold text-rose-400' : 'text-slate-200'}>
                            {ev.duration_seconds}s
                            {ev.estimated_saveable_seconds > 0 ? ` (-${ev.estimated_saveable_seconds}s)` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${SEVERITY_BADGE[ev.severity] || SEVERITY_BADGE.low}`}>
                          {ev.severity}
                        </span>
                      </td>
                      <td className="max-w-md truncate px-3 py-2.5 text-slate-300">{ev.summary}</td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedEval(selectedEval?.id === ev.id ? null : ev)}
                          className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-slate-700"
                        >
                          {selectedEval?.id === ev.id ? 'Cerrar' : 'Ver'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selectedEval && (
            <div className="rounded-xl border border-cyan-500/40 bg-slate-950/90 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-cyan-200">
                  Detalle de Auditoría · Ref: <span className="font-mono">{selectedEval.source_ref_id}</span>
                </div>
                {canOperate && selectedEval.scope && (
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleOptimizeScope(selectedEval.scope)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Generar Mejora de Guión
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                  <div className="font-mono text-[10px] font-bold uppercase text-rose-300">Hallazgos Detectados</div>
                  {(selectedEval.defects || []).length === 0 ? (
                    <p className="mt-1.5 text-xs text-emerald-300">Sin defectos detectados.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5 text-xs text-slate-200">
                      {selectedEval.defects.map((d, idx) => (
                        <li key={idx} className="rounded border border-slate-800 bg-slate-950/70 p-2">
                          <span className="font-mono text-[10px] font-bold text-amber-300">[{d.code}]</span> {d.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                  <div className="font-mono text-[10px] font-bold uppercase text-emerald-300">Correcciones Sugeridas</div>
                  {(selectedEval.suggested_fixes || []).length === 0 ? (
                    <p className="mt-1.5 text-xs text-slate-400">Sin ajustes pendientes.</p>
                  ) : (
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-200">
                      {selectedEval.suggested_fixes.map((fix, idx) => (
                        <li key={idx}>{fix}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {selectedEval.raw_excerpt && (
                <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                  <div className="font-mono text-[10px] font-bold uppercase text-slate-400">Extracto Auditado</div>
                  <pre className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                    {selectedEval.raw_excerpt}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUBTAB 3: VERSIONES DE GUIONES, DIFFS, APROBACIÓN 1-CLIC Y ROLLBACK */}
      {/* ================================================================= */}
      {subTab === 'prompts' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap gap-2">
                {Object.entries(SCOPE_META).map(([sc, meta]) => {
                  const draftCnt = prompts.filter((p) => p.scope === sc && p.status === 'draft').length;
                  return (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setSelectedScope(sc)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                        selectedScope === sc
                          ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <ChannelIcon channel={meta.channel} className="h-3.5 w-3.5" />
                      <span>{meta.label}</span>
                      {draftCnt > 0 && (
                        <span className="rounded-full bg-amber-500/25 px-1.5 py-0.2 font-mono text-[10px] font-bold text-amber-300">
                          {draftCnt}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {canOperate && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowManualEditor((v) => !v)}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    {showManualEditor ? 'Cerrar Editor' : 'Nuevo Borrador Manual'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleOptimizeScope(selectedScope)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-600 px-3 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {busyAction === `opt:${selectedScope}` ? 'Optimizando con Gemini...' : 'Optimizar Guión Ahora'}
                  </button>
                </div>
              )}
            </div>

            {showManualEditor && canOperate && (
              <form onSubmit={handleCreateManualDraft} className="mt-4 space-y-3 rounded-xl border border-slate-700 bg-slate-950/90 p-4">
                <div className="text-xs font-bold text-cyan-200">
                  Crear Borrador Validado por Guardrails ({SCOPE_META[selectedScope]?.label})
                </div>
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="Título descriptivo de la versión..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                />
                <textarea
                  rows={5}
                  required
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  placeholder="Escribe las directrices o plantilla exacta (debe cumplir guardrails de brevedad, sin palabras prohibidas y con endCall/marcadores)..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={manualRationale}
                  onChange={(e) => setManualRationale(e.target.value)}
                  placeholder="Motivo del ajuste..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                />
                <button
                  type="submit"
                  disabled={busyAction === 'manual_draft'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  Validar Guardrails y Guardar Borrador
                </button>
              </form>
            )}

            <div className="mt-5 space-y-4">
              {scopedPrompts.map((pv) => (
                <div
                  key={pv.id}
                  className={`rounded-xl border p-4 ${
                    pv.status === 'active'
                      ? 'border-emerald-500/50 bg-emerald-950/15'
                      : pv.status === 'draft'
                        ? 'border-amber-500/50 bg-amber-950/15'
                        : 'border-slate-800 bg-slate-950/60'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-cyan-300">v{pv.version_number}</span>
                        <span className="text-sm font-bold text-slate-100">{pv.title}</span>
                        <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${STATUS_BADGE[pv.status] || STATUS_BADGE.archived}`}>
                          {pv.status}
                        </span>
                        {pv.guardrail_passed && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                            <ShieldCheck className="h-3 w-3" />
                            Guardrails OK
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                        <span>Creado por: {pv.created_by}</span>
                        <span>Muestras: {pv.sample_count || 0}</span>
                        {pv.avg_duration_sec != null && <span>Duración media: {pv.avg_duration_sec}s</span>}
                        {pv.avg_qa_score != null && <span>QA medio: {pv.avg_qa_score}/100</span>}
                        {pv.diff_summary && <span className="text-cyan-300">{pv.diff_summary}</span>}
                      </div>
                    </div>

                    {canOperate && (
                      <div className="flex flex-wrap items-center gap-2">
                        {pv.status === 'draft' && (
                          <>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => handleApproveDraft(pv)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Aprobar y Activar (1 Clic)
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => handleRejectDraft(pv)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Rechazar
                            </button>
                          </>
                        )}
                        {pv.status !== 'active' && pv.status !== 'rejected' && (
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => handleRollbackVersion(pv)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Restaurar esta Versión
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {pv.rationale && (
                    <p className="mt-2 text-xs text-slate-300">
                      <strong className="text-slate-200">Justificación:</strong> {pv.rationale}
                    </p>
                  )}

                  {pv.rollback_reason && (
                    <p className="mt-1.5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-1.5 text-xs text-rose-200">
                      <strong>Motivo de reversión/rechazo:</strong> {pv.rollback_reason}
                    </p>
                  )}

                  {/* Comparador Antes vs Después para borradores */}
                  {pv.status === 'draft' && pv.active_reference_content ? (
                    <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
                        <div className="font-mono text-[10px] font-bold uppercase text-slate-400">
                          Antes (Versión Activa Actual)
                        </div>
                        <pre className="mt-1.5 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-400">
                          {pv.active_reference_content}
                        </pre>
                      </div>
                      <div className="rounded-lg border border-amber-500/40 bg-slate-950/90 p-3">
                        <div className="font-mono text-[10px] font-bold uppercase text-amber-300">
                          Después (Propuesta v{pv.version_number})
                        </div>
                        <pre className="mt-1.5 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-emerald-200">
                          {pv.content}
                        </pre>
                      </div>
                    </div>
                  ) : (
                    <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-200">
                      {pv.content}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUBTAB 4: VIGÍA DE LOGS Y AUTO-REMEDIACIONES SEGURAS              */}
      {/* ================================================================= */}
      {subTab === 'watchdog' && (
        <div className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-100">Bitácora del Vigía 360° y Auto-Remediaciones Seguras</h3>
              <p className="text-xs text-slate-400">
                Acciones permitidas automáticamente (con cooldown y sin cortar llamadas): reinicio de{' '}
                <code className="font-mono text-slate-300">sadi-openvox-bridge</code> /{' '}
                <code className="font-mono text-slate-300">coturn</code> si caen, limpieza de cola SMS OpenVox,
                liberación de candados SIM huérfanos y refresco SIP Issabel.
              </p>
            </div>
            {canOperate && (
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={handleRunWatchdog}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {busyAction === 'watchdog' ? 'Ejecutando...' : 'Ejecutar Barrido Ahora'}
              </button>
            )}
          </div>

          <div className="space-y-3">
            {runs.length === 0 ? (
              <p className="rounded-xl border border-slate-800 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
                Aún no hay ejecuciones registradas. Pulsa <strong>Ejecutar Barrido Ahora</strong> para realizar la primera inspección.
              </p>
            ) : (
              runs.map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-800 bg-slate-950/75 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          r.status === 'ok'
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                            : r.status === 'warning'
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                              : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                        }`}
                      >
                        {r.run_type} · {r.status}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Origen: {r.trigger_source} · {r.duration_ms || 0} ms
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500">{formatOpsDate(r.created_at)}</span>
                  </div>
                  <p className="text-xs font-medium text-slate-200">{r.summary}</p>
                  {Array.isArray(r.actions_taken) && r.actions_taken.length > 0 && (
                    <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-2.5 text-[11px] text-cyan-200 space-y-1">
                      <div className="font-mono text-[10px] font-bold uppercase text-cyan-300">Acciones Ejecutadas</div>
                      {r.actions_taken.map((a, idx) => (
                        <div key={idx} className="font-mono">
                          • {a.action} ({a.target || a.code || a.versionId}) {a.detail ? `— ${a.detail}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUBTAB 5: POLÍTICAS, METAS Y GUARDRAILS                           */}
      {/* ================================================================= */}
      {subTab === 'config' && configDraft && (
        <form onSubmit={handleSaveConfig} className="rounded-2xl border border-slate-700/90 bg-slate-900/90 p-5 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-100">Políticas de Autonomía, Límites y Guardrails</h3>
              <p className="text-xs text-slate-400">
                Modo inicial configurado en <strong>Supervisado (1 clic)</strong>. Puedes escalar cualquier canal a{' '}
                <strong>Autónomo + Guardrails</strong> cuando lo consideres oportuno.
              </p>
            </div>
            {canOperate && (
              <button
                type="submit"
                disabled={busyAction === 'save_cfg'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {busyAction === 'save_cfg' ? 'Guardando...' : 'Guardar Políticas'}
              </button>
            )}
          </div>

          {/* Modos por canal */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { key: 'mode_voice', label: 'Modo · Llamadas IA' },
              { key: 'mode_sms', label: 'Modo · SMS' },
              { key: 'mode_email', label: 'Modo · Correo Electrónico' },
              { key: 'mode_whatsapp', label: 'Modo · WhatsApp (En espera)' },
            ].map((item) => (
              <div key={item.key} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                  {item.label}
                </label>
                <select
                  disabled={!canOperate}
                  value={configDraft[item.key] || 'supervisado'}
                  onChange={(e) => setConfigDraft((p) => ({ ...p, [item.key]: e.target.value }))}
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                >
                  {MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {/* Metas de duración y límites duros */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/15 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-rose-300">
                Límite Duro Absoluto de Llamada (máx 240s)
              </label>
              <input
                type="number"
                min={60}
                max={240}
                disabled={!canOperate}
                value={configDraft.hard_max_call_duration_sec ?? 240}
                onChange={(e) =>
                  setConfigDraft((p) => ({
                    ...p,
                    hard_max_call_duration_sec: Math.min(240, Math.max(60, Number(e.target.value || 240))),
                  }))
                }
                className="mt-2 w-full rounded-lg border border-rose-500/40 bg-slate-950 px-3 py-2 font-mono text-sm font-bold text-rose-200"
              />
              <p className="mt-1 text-[10px] text-rose-200/80">
                Se inyecta directamente en Vapi (<code className="font-mono">maxDurationSeconds</code>). Jamás supera 240s.
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Meta Brevedad · Controles (segundos)
              </label>
              <input
                type="number"
                min={25}
                max={220}
                disabled={!canOperate}
                value={configDraft.target_res3280_duration_sec ?? 65}
                onChange={(e) => setConfigDraft((p) => ({ ...p, target_res3280_duration_sec: Number(e.target.value) }))}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Meta Brevedad · Campañas (segundos)
              </label>
              <input
                type="number"
                min={15}
                max={150}
                disabled={!canOperate}
                value={configDraft.target_campaign_duration_sec ?? 35}
                onChange={(e) => setConfigDraft((p) => ({ ...p, target_campaign_duration_sec: Number(e.target.value) }))}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
              />
            </div>
          </div>

          {/* Modelos Gemini + Auto-remediación */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Modelo Gemini Auditoría
              </label>
              <input
                type="text"
                disabled={!canOperate}
                value={configDraft.audit_model || 'gemini-3.5-flash-lite'}
                onChange={(e) => setConfigDraft((p) => ({ ...p, audit_model: e.target.value }))}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Modelo Gemini Guiones
              </label>
              <input
                type="text"
                disabled={!canOperate}
                value={configDraft.optimizer_model || 'gemini-3-flash-preview'}
                onChange={(e) => setConfigDraft((p) => ({ ...p, optimizer_model: e.target.value }))}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Tope Diario Llamadas Gemini
              </label>
              <input
                type="number"
                min={20}
                max={5000}
                disabled={!canOperate}
                value={configDraft.daily_llm_budget_calls ?? 400}
                onChange={(e) => setConfigDraft((p) => ({ ...p, daily_llm_budget_calls: Number(e.target.value) }))}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label className="block font-mono text-[10px] font-bold uppercase text-slate-400">
                Auto-Remediaciones Seguras
              </label>
              <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                <input
                  type="checkbox"
                  disabled={!canOperate}
                  checked={Boolean(configDraft.allow_safe_auto_remediation)}
                  onChange={(e) => setConfigDraft((p) => ({ ...p, allow_safe_auto_remediation: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-500"
                />
                <span>Permitidas (pre-aprobadas)</span>
              </label>
            </div>
          </div>

          {/* Lista de frases prohibidas */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
            <label className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase text-slate-400">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              Frases y Términos Prohibidos (separados por coma)
            </label>
            <textarea
              rows={2}
              disabled={!canOperate}
              value={forbiddenText}
              onChange={(e) => setForbiddenText(e.target.value)}
              className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
        </form>
      )}
    </div>
  );
}
