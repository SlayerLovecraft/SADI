// ==============================================================================
// OpsNocPage.jsx — SADI NOC · Panel Interno de Gestión, Infraestructura y Soporte
// ==============================================================================
// Completamente independiente del login y registros del hospital / pacientes.
// Acceso exclusivo vía ruta interna (/ops-sadi) con autenticación sadi_ops.*.
// ==============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet';
import {
  Activity,
  AlertCircle,
  Bot,
  Building2,
  CheckCircle2,
  ClipboardList,
  Eye,
  EyeOff,
  Layers,
  Lock,
  LogOut,
  Menu,
  Radio,
  RefreshCw,
  Server,
  Shield,
  Sliders,
  Stethoscope,
  Terminal,
  X,
} from 'lucide-react';
import {
  clearOpsSession,
  opsNocService,
  readStoredOpsSession,
} from '@/services/opsNocService';
import OpsOverviewPanel from './panels/OpsOverviewPanel';
import OpsCoordinatorPanel from './panels/OpsCoordinatorPanel';
import OpsHospitalsPanel from './panels/OpsHospitalsPanel';
import OpsTelephonyPanel from './panels/OpsTelephonyPanel';
import OpsLogsPanel from './panels/OpsLogsPanel';
import OpsServicesDbPanel from './panels/OpsServicesDbPanel';
import OpsAutomationPanel from './panels/OpsAutomationPanel';
import OpsQueuesPanel from './panels/OpsQueuesPanel';
import OpsIncidentsPanel from './panels/OpsIncidentsPanel';
import OpsSecurityPanel from './panels/OpsSecurityPanel';

const NAV_TABS = [
  { id: 'overview', label: 'Resumen & 360°', icon: Activity },
  { id: 'coordinator', label: 'IA Coordinadora', icon: Bot },
  { id: 'hospitals', label: 'Hospitales / Clientes', icon: Building2 },
  { id: 'telephony', label: 'Puertos SIM & PBX', icon: Radio },
  { id: 'logs', label: 'Logs en Vivo', icon: Terminal },
  { id: 'services', label: 'Servicios & BD', icon: Server },
  { id: 'automation', label: 'Motor 3280 & Test', icon: Sliders },
  { id: 'queues', label: 'Colas & Trabadas', icon: Layers },
  { id: 'incidents', label: 'Incidentes NOC', icon: ClipboardList },
  { id: 'security', label: 'Seguridad & Auditoría', icon: Shield },
];

const ROLE_LABELS = {
  noc_superadmin: 'SUPERADMIN NOC',
  noc_engineer: 'INGENIERO SOPORTE',
  noc_viewer: 'SOLO LECTURA',
};

function NocLoginView({ onAuthenticated }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await opsNocService.login(username.trim(), password);
      if (res?.ok && res?.operator) {
        onAuthenticated(res.operator);
      } else {
        setError('Credenciales inválidas.');
      }
    } catch (err) {
      setError(err?.message || 'Error conectando al servicio NOC.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060b14] text-slate-100 flex items-center justify-center p-4">
      <Helmet>
        <title>SADI NOC · Centro de Operaciones e Ingeniería</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>

      <div className="w-full max-w-md rounded-2xl border border-slate-700/90 bg-slate-900/95 p-7 shadow-2xl shadow-black/60">
        <div className="flex items-center gap-3 border-b border-slate-800 pb-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
            <Shield className="h-6 w-6" />
          </div>
          <div>
            <div className="font-mono text-[10px] font-bold uppercase tracking-widest text-cyan-400">
              Acceso Interno Restringido
            </div>
            <h1 className="text-lg font-bold text-slate-100">
              SADI NOC · Gestión y Soporte
            </h1>
          </div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-400">
          Consola corporativa de infraestructura, telefonía OpenVox/Issabel, logs en vivo,
          servicios VPS y auditoría. Aislada del acceso de IPS y auxiliares.
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Operador NOC
            </label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="sadi.noc"
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Contraseña
            </label>
            <div className="relative mt-1.5">
              <input
                type={showPass ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-3.5 pr-10 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-200"
                tabIndex={-1}
              >
                {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-600 py-2.5 text-sm font-bold text-white transition hover:bg-cyan-500 disabled:opacity-60"
          >
            <Lock className="h-4 w-4" />
            {loading ? 'Verificando sesión NOC...' : 'Ingresar a Consola NOC'}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-800 pt-4 font-mono text-[10px] text-slate-500">
          Sesión aislada en memoria de pestaña · Bloqueo automático tras 5 intentos fallidos · Toda acción queda auditada.
        </div>
      </div>
    </div>
  );
}

export default function OpsNocPage() {
  const [operator, setOperator] = useState(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notice, setNotice] = useState(null);

  // Estados de datos por módulo
  const [overview, setOverview] = useState(null);
  const [hospitalsData, setHospitalsData] = useState(null);
  const [diagnostics, setDiagnostics] = useState(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [telephonyData, setTelephonyData] = useState(null);
  const [servicesData, setServicesData] = useState(null);
  const [dbData, setDbData] = useState(null);
  const [automationData, setAutomationData] = useState(null);
  const [queuesData, setQueuesData] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [operators, setOperators] = useState([]);
  const [loadingTab, setLoadingTab] = useState(false);

  const notify = useCallback((kind, message) => {
    setNotice({ kind, message, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 5500);
    return () => clearTimeout(t);
  }, [notice]);

  // Verificar sesión NOC almacenada al arrancar
  useEffect(() => {
    const stored = readStoredOpsSession();
    if (!stored?.token) {
      setBooting(false);
      return;
    }
    opsNocService
      .me()
      .then((res) => {
        if (res?.ok && res?.operator) setOperator(res.operator);
        else clearOpsSession();
      })
      .catch(() => clearOpsSession())
      .finally(() => setBooting(false));
  }, []);

  const handleAuthError = useCallback(
    (err) => {
      if (err?.status === 401) {
        clearOpsSession();
        setOperator(null);
        notify('error', 'Tu sesión NOC expiró o fue revocada. Inicia sesión nuevamente.');
      } else {
        notify('error', err?.message || 'Error consultando el núcleo NOC');
      }
    },
    [notify],
  );

  const loadTabData = useCallback(
    async (tabId, currentOp = operator) => {
      if (!currentOp) return;
      setLoadingTab(true);
      try {
        if (tabId === 'overview') {
          const res = await opsNocService.getOverview();
          setOverview(res);
        } else if (tabId === 'hospitals') {
          const res = await opsNocService.getHospitals();
          setHospitalsData(res);
        } else if (tabId === 'telephony') {
          const res = await opsNocService.getTelephonyOverview();
          setTelephonyData(res);
        } else if (tabId === 'services') {
          const [svc, db] = await Promise.all([opsNocService.getServices(), opsNocService.getDbStats()]);
          setServicesData(svc);
          setDbData(db);
        } else if (tabId === 'automation') {
          const res = await opsNocService.getAutomationConfig();
          setAutomationData(res);
        } else if (tabId === 'queues') {
          const res = await opsNocService.getQueues();
          setQueuesData(res);
        } else if (tabId === 'incidents') {
          const res = await opsNocService.getIncidents('all');
          setIncidents(res.incidents || []);
        } else if (tabId === 'security') {
          const reqs = [opsNocService.getAuditLogs({ limit: 150 }), opsNocService.getSessions()];
          if (currentOp.role === 'noc_superadmin') {
            reqs.push(opsNocService.getOperators());
          }
          const [aud, sess, opsRes] = await Promise.all(reqs);
          setAuditLogs(aud.logs || []);
          setSessions(sess.sessions || []);
          if (opsRes) setOperators(opsRes.operators || []);
        }
      } catch (err) {
        handleAuthError(err);
      } finally {
        setLoadingTab(false);
      }
    },
    [operator, handleAuthError],
  );

  useEffect(() => {
    if (operator && activeTab !== 'logs' && activeTab !== 'coordinator') {
      loadTabData(activeTab, operator);
    }
  }, [operator, activeTab, loadTabData]);

  const handleRunDiagnostics = async () => {
    setRunningDiag(true);
    try {
      const report = await opsNocService.run360Diagnostics();
      setDiagnostics(report);
      notify(
        report.overallStatus === 'healthy' ? 'ok' : 'error',
        report.overallStatus === 'healthy'
          ? `Diagnóstico 360° completado en ${report.durationMs} ms: todos los sistemas operativos.`
          : `Diagnóstico 360° finalizado (${report.overallStatus.toUpperCase()}): revisa los componentes marcados.`,
      );
    } catch (err) {
      handleAuthError(err);
    } finally {
      setRunningDiag(false);
    }
  };

  const handleLogout = async () => {
    await opsNocService.logout();
    setOperator(null);
    setOverview(null);
    setDiagnostics(null);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#060b14] flex items-center justify-center text-slate-300">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-500 border-t-transparent" />
          <span className="font-mono text-xs text-slate-400">Verificando sesión SADI NOC...</span>
        </div>
      </div>
    );
  }

  if (!operator) {
    return <NocLoginView onAuthenticated={(op) => setOperator(op)} />;
  }

  const canOperate = operator.role === 'noc_superadmin' || operator.role === 'noc_engineer';
  const allServicesUp = (overview?.services || []).every((s) => s.healthy);

  return (
    <div className="min-h-screen bg-[#060b14] text-slate-100 flex">
      <Helmet>
        <title>SADI NOC · Gestión e Infraestructura</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>

      {/* Sidebar Desktop + Drawer Mobile */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 transform border-r border-slate-800 bg-[#09101d] transition-transform lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight text-slate-100">SADI NOC</div>
              <div className="font-mono text-[10px] text-cyan-400">OPERACIONES & SOPORTE</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded p-1 text-slate-400 hover:text-slate-100 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="space-y-1 p-3">
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-semibold transition ${
                  active
                    ? 'border border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                    : 'border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-cyan-400' : 'text-slate-500'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="absolute bottom-0 left-0 right-0 border-t border-slate-800 bg-[#070c16] p-3.5">
          <div className="font-mono text-[10px] font-bold uppercase text-cyan-400">
            {ROLE_LABELS[operator.role] || operator.role}
          </div>
          <div className="mt-0.5 truncate text-xs font-semibold text-slate-200">
            {operator.displayName}
          </div>
          <div className="truncate font-mono text-[10px] text-slate-500">{operator.username}</div>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 py-1.5 text-xs font-semibold text-slate-300 hover:border-rose-500/50 hover:text-rose-300"
          >
            <LogOut className="h-3.5 w-3.5" /> Cerrar Sesión NOC
          </button>
        </div>
      </aside>

      {/* Contenido principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-800 bg-[#080f1c]/95 px-4 backdrop-blur lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg border border-slate-700 p-2 text-slate-300 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-slate-100">
                  {NAV_TABS.find((t) => t.id === activeTab)?.label}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
                    allServicesUp
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${allServicesUp ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  VPS NÚCLEO SADI
                </span>
              </div>
              <div className="hidden font-mono text-[10px] text-slate-500 sm:block">
                Aislado de clientes · 69.197.142.64 ↔ Issabel 69.30.247.178 ↔ OpenVox 190.90.52.5
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab('overview');
                handleRunDiagnostics();
              }}
              disabled={runningDiag}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-60"
            >
              <Stethoscope className={`h-3.5 w-3.5 ${runningDiag ? 'animate-pulse' : ''}`} />
              {runningDiag ? 'Sondeando...' : 'Diagnóstico 360°'}
            </button>
            {activeTab !== 'logs' && (
              <button
                type="button"
                onClick={() => loadTabData(activeTab)}
                disabled={loadingTab}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingTab ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refrescar</span>
              </button>
            )}
          </div>
        </header>

        {/* Banner de notificación */}
        {notice && (
          <div className="px-4 pt-4 lg:px-6">
            <div
              className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium ${
                notice.kind === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {notice.kind === 'ok' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
                )}
                <span>{notice.message}</span>
              </div>
              <button type="button" onClick={() => setNotice(null)} className="text-slate-400 hover:text-slate-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Viewport del módulo activo */}
        <main className="flex-1 p-4 lg:p-6">
          {activeTab === 'overview' && (
            <OpsOverviewPanel
              overview={overview}
              diagnostics={diagnostics}
              runningDiagnostics={runningDiag}
              onRunDiagnostics={handleRunDiagnostics}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'coordinator' && (
            <OpsCoordinatorPanel canOperate={canOperate} notify={notify} />
          )}

          {activeTab === 'hospitals' && (
            <OpsHospitalsPanel
              data={hospitalsData}
              loading={loadingTab}
              canOperate={canOperate}
              onRefresh={() => loadTabData('hospitals')}
              notify={notify}
            />
          )}

          {activeTab === 'telephony' && (
            <OpsTelephonyPanel
              data={telephonyData}
              loading={loadingTab}
              canOperate={canOperate}
              onRefresh={() => loadTabData('telephony')}
              notify={notify}
            />
          )}

          {activeTab === 'logs' && <OpsLogsPanel notify={notify} />}

          {activeTab === 'services' && (
            <OpsServicesDbPanel
              servicesData={servicesData}
              dbData={dbData}
              loading={loadingTab}
              canOperate={canOperate}
              onRefresh={() => loadTabData('services')}
              notify={notify}
            />
          )}

          {activeTab === 'automation' && (
            <OpsAutomationPanel
              data={automationData}
              canOperate={canOperate}
              onRefresh={() => loadTabData('automation')}
              notify={notify}
            />
          )}

          {activeTab === 'queues' && (
            <OpsQueuesPanel
              data={queuesData}
              loading={loadingTab}
              canOperate={canOperate}
              onRefresh={() => loadTabData('queues')}
              notify={notify}
            />
          )}

          {activeTab === 'incidents' && (
            <OpsIncidentsPanel
              incidents={incidents}
              loading={loadingTab}
              canOperate={canOperate}
              onRefresh={() => loadTabData('incidents')}
              notify={notify}
            />
          )}

          {activeTab === 'security' && (
            <OpsSecurityPanel
              operator={operator}
              auditLogs={auditLogs}
              sessions={sessions}
              operators={operators}
              loading={loadingTab}
              onRefresh={() => loadTabData('security')}
              notify={notify}
            />
          )}
        </main>
      </div>
    </div>
  );
}
