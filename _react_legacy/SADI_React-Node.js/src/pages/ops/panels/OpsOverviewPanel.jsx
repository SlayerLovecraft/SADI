import React from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Cpu,
  Database,
  HardDrive,
  PhoneCall,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  Wifi,
  XCircle,
} from 'lucide-react';
import { formatBytes, formatOpsDate, formatUptime } from '@/services/opsNocService';

function StatusBadge({ status }) {
  const s = String(status || '').toLowerCase();
  if (s === 'ok' || s === 'healthy' || s === 'active') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
        <CheckCircle2 className="h-3 w-3" /> Operativo
      </span>
    );
  }
  if (s === 'degraded' || s === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-300">
        <AlertTriangle className="h-3 w-3" /> Degradado
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-300">
      <XCircle className="h-3 w-3" /> Caído
    </span>
  );
}

export default function OpsOverviewPanel({
  overview,
  diagnostics,
  runningDiagnostics,
  onRunDiagnostics,
  onNavigateTab,
}) {
  const sys = overview?.system;
  const db = overview?.database;
  const tls = overview?.tls;
  const ast = overview?.vpsAsterisk;
  const ports = overview?.portsSummary || {};
  const alerts = overview?.alertsSummary || {};
  const activity = overview?.activity24h || {};
  const services = overview?.services || [];

  const hasAlerts =
    Number(ports.blocked_gsm || 0) > 0 ||
    Number(alerts.stuck_vapi_calls || 0) > 0 ||
    Number(alerts.failed_or_stuck_sms || 0) > 0 ||
    Number(alerts.open_incidents || 0) > 0;

  return (
    <div className="space-y-5">
      {/* Alertas accionables */}
      {hasAlerts && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-amber-200">
                  Atención Operativa Requerida
                </h3>
                <p className="text-xs text-amber-200/80">
                  Detectamos alertas activas en infraestructura o colas omnicanal que requieren revisión.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {Number(ports.blocked_gsm || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('telephony')}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  {ports.blocked_gsm} puerto(s) SIM bloqueado(s)
                </button>
              )}
              {Number(alerts.stuck_vapi_calls || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('queues')}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  {alerts.stuck_vapi_calls} llamada(s) IA trabada(s)
                </button>
              )}
              {Number(alerts.failed_or_stuck_sms || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('queues')}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  {alerts.failed_or_stuck_sms} SMS con fallo/enviando (24h)
                </button>
              )}
              {Number(alerts.open_incidents || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('incidents')}
                  className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
                >
                  {alerts.open_incidents} incidente(s) abierto(s)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* KPIs VPS & Infraestructura */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>CPU & Carga VPS</span>
            <Cpu className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {sys?.loadAvg?.m1 ?? '—'}
            </span>
            <span className="font-mono text-xs text-slate-400">
              / {sys?.cpuCount ?? '—'} vCPU
            </span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-slate-400">
            Load 1/5/15m: {sys?.loadAvg?.m1 ?? 0} · {sys?.loadAvg?.m5 ?? 0} · {sys?.loadAvg?.m15 ?? 0}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Uptime host: {formatUptime(sys?.hostUptimeSeconds)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Memoria RAM</span>
            <Server className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {sys?.memory?.usePercent ?? 0}%
            </span>
            <span className="font-mono text-xs text-slate-400">
              {formatBytes(sys?.memory?.usedBytes)} / {formatBytes(sys?.memory?.totalBytes)}
            </span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full rounded-full transition-all ${
                (sys?.memory?.usePercent || 0) > 85 ? 'bg-rose-500' : 'bg-indigo-500'
              }`}
              style={{ width: `${Math.min(100, sys?.memory?.usePercent || 0)}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            API uptime: {formatUptime(sys?.apiUptimeSeconds)} · Node {sys?.nodeVersion}
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Disco & PostgreSQL 17</span>
            <Database className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {formatBytes(db?.sizeBytes)}
            </span>
            <span className="font-mono text-xs text-slate-400">
              BD {db?.name || 'sadi'}
            </span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-slate-400">
            Disco /: {sys?.disk?.usePercent ?? 0}% ({formatBytes(sys?.disk?.availBytes)} libres)
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {Number(db?.totalPatients || 0).toLocaleString('es-CO')} pacientes · {db?.activeConnections ?? 0} conexiones
          </p>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Telefonía & Certificado TLS</span>
            <Radio className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {ports.healthy_gsm ?? 0}/{ports.total_gsm ?? 32}
            </span>
            <span className="text-xs text-slate-400">SIM activas BD</span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-slate-400">
            Troncal Issabel:{' '}
            <span className={ast?.issabelTrunk?.status === 'Avail' ? 'text-emerald-400' : 'text-rose-400'}>
              {ast?.issabelTrunk ? `${ast.issabelTrunk.status} (${ast.issabelTrunk.rttMs ?? '-'} ms)` : 'Sin contacto'}
            </span>
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            TLS WSS/API:{' '}
            <span className={tls?.ok ? 'text-emerald-400' : 'text-amber-400'}>
              {tls?.daysRemaining != null ? `${tls.daysRemaining} días vigentes` : 'Verificar'}
            </span>
          </p>
        </div>
      </div>

      {/* Acceso rápido a Gestión de Hospitales (APROPIATIC) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/30 bg-gradient-to-r from-slate-900 via-[#0d192b] to-slate-900 p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-100">
                Gestión Centralizada de Hospitales / Clientes (APROPIATIC)
              </h3>
              <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                {db?.activeHospitals ?? 0}/{db?.totalHospitals ?? 0} activos
              </span>
              {Number(db?.whatsappAddonRequests || 0) > 0 && (
                <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                  {db.whatsappAddonRequests} solicitud(es) WhatsApp
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Edita datos institucionales, NIT, localidad, servicios domiciliarios/WhatsApp, contraseñas, sesiones y personal de cada hospital.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigateTab('hospitals')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
        >
          <Building2 className="h-4 w-4" /> Administrar Hospitales
        </button>
      </div>

      {/* Diagnóstico Completo 360° */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
              <Stethoscope className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100">
                Diagnóstico Activo 360° de Infraestructura SADI
              </h2>
              <p className="text-xs text-slate-400">
                Verifica en vivo PostgreSQL, Puente OpenVox, Asterisk WebRTC, Issabel PBX, Gateway GSM 3032, Vapi IA, SMTP y TLS.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {diagnostics?.checkedAt && (
              <span className="font-mono text-[11px] text-slate-400">
                Último: {formatOpsDate(diagnostics.checkedAt)} ({diagnostics.durationMs} ms)
              </span>
            )}
            <button
              type="button"
              onClick={onRunDiagnostics}
              disabled={runningDiagnostics}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${runningDiagnostics ? 'animate-spin' : ''}`} />
              {runningDiagnostics ? 'Ejecutando Sondas...' : 'Ejecutar Diagnóstico 360°'}
            </button>
          </div>
        </div>

        {!diagnostics ? (
          <div className="py-8 text-center">
            <Wifi className="mx-auto h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm text-slate-300">
              Pulsa <span className="font-semibold text-cyan-300">Ejecutar Diagnóstico 360°</span> para sondear en tiempo real los 8 eslabones críticos de SADI.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {(diagnostics.checks || []).map((chk) => (
              <div
                key={chk.id}
                className={`rounded-lg border p-3.5 ${
                  chk.status === 'ok'
                    ? 'border-emerald-500/25 bg-emerald-950/15'
                    : chk.status === 'degraded'
                      ? 'border-amber-500/35 bg-amber-950/20'
                      : 'border-rose-500/40 bg-rose-950/20'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-100">{chk.name}</div>
                    <p className="mt-1 font-mono text-[11px] leading-relaxed text-slate-300">
                      {chk.summary}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <StatusBadge status={chk.status} />
                    {chk.latencyMs != null && (
                      <span className="font-mono text-[10px] text-slate-400">
                        {chk.latencyMs} ms
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Servicios + Actividad 24h */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Estado de Servicios Críticos del VPS
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('services')}
              className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              Gestionar / Reiniciar →
            </button>
          </div>
          <div className="divide-y divide-slate-800/80">
            {services.map((svc) => (
              <div key={svc.name} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <div className="font-semibold text-slate-200">{svc.label}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    unit: {svc.name} · PID: {svc.pid || '—'} · RAM: {svc.memoryBytes ? formatBytes(svc.memoryBytes) : '—'} · Reinicios: {svc.restarts}
                  </div>
                </div>
                <StatusBadge status={svc.healthy ? 'active' : 'down'} />
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-100">
            <Activity className="h-4 w-4 text-cyan-400" />
            Actividad Operativa (24h)
          </h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-300">
                <PhoneCall className="h-3.5 w-3.5 text-blue-400" /> Llamadas Voz IA (Res. 3280)
              </span>
              <span className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                {activity.vapiCalls ?? 0}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-300">
                <Radio className="h-3.5 w-3.5 text-cyan-400" /> Llamadas Softphone PC (13, 30-32)
              </span>
              <span className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                {activity.softphoneCalls ?? 0}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-300">
                <HardDrive className="h-3.5 w-3.5 text-amber-400" /> Despachos SMS OpenVox
              </span>
              <span className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                {activity.smsDispatches ?? 0}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-300">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Citas Agendadas
              </span>
              <span className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                {activity.appointments ?? 0}
              </span>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-[11px] text-slate-400">
              <div className="font-semibold text-slate-300">Último respaldo PostgreSQL</div>
              <div className="mt-1 font-mono text-slate-400">
                {db?.latestBackup
                  ? `${db.latestBackup.filename} (${formatBytes(db.latestBackup.sizeBytes)})`
                  : 'Sin respaldo manual aún · Cron diario 02:00 AM activo'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
