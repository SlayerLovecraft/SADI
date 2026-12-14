import React, { useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Server,
  Sparkles,
  Square,
  XCircle,
} from 'lucide-react';
import { formatBytes, formatOpsDate, opsNocService } from '@/services/opsNocService';

export default function OpsServicesDbPanel({
  servicesData,
  dbData,
  loading,
  canOperate,
  onRefresh,
  notify,
}) {
  const [busy, setBusy] = useState(null);

  const runAction = async (key, fn, msg) => {
    setBusy(key);
    try {
      const res = await fn();
      notify('ok', res?.message || msg);
      if (key === 'restart_sadi-core-api') {
        setTimeout(() => onRefresh(), 3500);
      } else {
        await onRefresh();
      }
    } catch (err) {
      notify('error', err?.message || 'Error ejecutando operación de servidor/BD');
    } finally {
      setBusy(null);
    }
  };

  const services = servicesData?.services || [];
  const dbInfo = dbData?.info || {};
  const tables = dbData?.tables || [];
  const activeQueries = dbData?.activeQueries || [];
  const backups = dbData?.backups || [];

  return (
    <div className="space-y-5">
      {/* Control de Servicios Systemd */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Server className="h-5 w-5 text-cyan-400" />
              Control de Servicios del VPS (Systemd)
            </h2>
            <p className="text-xs text-slate-400">
              Supervisa estado, memoria y reinicios controlados de los demonios principales de SADI.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refrescar
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {services.map((svc) => (
            <div
              key={svc.name}
              className={`rounded-xl border p-4 ${
                svc.healthy
                  ? 'border-slate-700/90 bg-slate-950/60'
                  : 'border-rose-500/50 bg-rose-950/20'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-100">{svc.label}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">{svc.name}</div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                    svc.healthy
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-rose-500/20 text-rose-300'
                  }`}
                >
                  {svc.healthy ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                  {svc.activeState}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-slate-800 bg-slate-900/80 p-2 font-mono text-[10px]">
                <div>
                  <div className="text-slate-500">PID</div>
                  <div className="text-slate-200">{svc.pid || '—'}</div>
                </div>
                <div>
                  <div className="text-slate-500">RAM</div>
                  <div className="text-slate-200">{svc.memoryBytes ? formatBytes(svc.memoryBytes) : '—'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Reinicios</div>
                  <div className="text-slate-200">{svc.restarts}</div>
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[10px] text-slate-500" title={svc.activeSince || ''}>
                  {svc.subState}
                </span>
                {canOperate && svc.restartable ? (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      if (!window.confirm(`¿Confirmas reiniciar el servicio ${svc.name}?`)) return;
                      runAction(
                        `restart_${svc.name}`,
                        () => opsNocService.restartService(svc.name),
                        `Servicio ${svc.name} reiniciado correctamente.`,
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <RotateCcw className={`h-3 w-3 ${busy === `restart_${svc.name}` ? 'animate-spin' : ''}`} />
                    {busy === `restart_${svc.name}` ? 'Reiniciando...' : 'Reiniciar'}
                  </button>
                ) : (
                  <span className="text-[10px] font-semibold text-slate-500">Protegido</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Base de datos PostgreSQL 17 & Respaldos */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Database className="h-5 w-5 text-emerald-400" />
              PostgreSQL 17 ({dbInfo.db_name || 'sadi'}) · Mantenimiento y Respaldos
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              Tamaño: {formatBytes(dbInfo.db_bytes)} · Conexiones: {dbInfo.active_conns ?? 0} activas / {dbInfo.total_conns ?? 0} totales ·
              Catálogo API: {dbData?.catalog?.tablesCount ?? 0} tablas, {dbData?.catalog?.rpcsCount ?? 0} RPCs
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canOperate && (
              <>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    runAction('backup_create', () => opsNocService.createDbBackup(), 'Respaldo comprimido pg_dump creado.')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Archive className="h-3.5 w-3.5" />
                  {busy === 'backup_create' ? 'Generando respaldo...' : 'Crear Respaldo Ahora'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    runAction('reload_cat', () => opsNocService.reloadDbCatalog(), 'Catálogo de tablas y RPCs recargado.')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Recargar Catálogo
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    runAction('refresh_caches', () => opsNocService.refreshDbCaches(), 'Cachés limpiadas para recálculo.')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Limpiar Cachés
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => runAction('analyze', () => opsNocService.analyzeDb(), 'ANALYZE ejecutado.')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  ANALYZE
                </button>
              </>
            )}
            <a
              href="https://openvox.apropiatic.com.co/sadi-db/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              Adminer SQL <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        {/* Respaldos & Cron */}
        <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-300">
                Respaldos PostgreSQL (/opt/sadi/backups)
              </h3>
              <span className="font-mono text-[10px] text-emerald-400">
                {dbData?.backupCronLine ? 'Cron diario activo (02:00 AM COT)' : 'Sin cron'}
              </span>
            </div>
            {backups.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">
                Aún no hay archivos en /opt/sadi/backups. Pulsa "Crear Respaldo Ahora" para generar el primer snapshot comprimido.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {backups.map((b) => (
                  <div key={b.filename} className="flex items-center justify-between gap-2 py-2 text-xs">
                    <div>
                      <div className="font-mono text-[11px] font-semibold text-slate-200">{b.filename}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {formatOpsDate(b.createdAt)} · {formatBytes(b.sizeBytes)}
                      </div>
                    </div>
                    {canOperate && (
                      <button
                        type="button"
                        onClick={() =>
                          opsNocService.downloadDbBackup(b.filename).catch((e) => notify('error', e.message))
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-slate-700"
                      >
                        <Download className="h-3 w-3" /> Descargar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Consultas Activas */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-300">
              Conexiones y Consultas Activas (pg_stat_activity)
            </h3>
            <div className="max-h-60 space-y-2 overflow-auto">
              {activeQueries.length === 0 ? (
                <p className="py-4 text-xs text-slate-500">Sin consultas concurrentes activas.</p>
              ) : (
                activeQueries.map((q) => (
                  <div key={q.pid} className="rounded border border-slate-800 bg-slate-900/70 p-2.5 font-mono text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-300">
                        PID <strong>{q.pid}</strong> · {q.usename} ·{' '}
                        <span className={q.state === 'active' ? 'text-emerald-400' : 'text-slate-500'}>
                          {q.state || 'idle'}
                        </span>{' '}
                        ({q.duration_sec ?? 0}s)
                      </span>
                      {canOperate && q.state === 'active' && (
                        <button
                          type="button"
                          onClick={() =>
                            runAction(`cancel_${q.pid}`, () => opsNocService.cancelDbQuery(q.pid), `Consulta PID ${q.pid} cancelada.`)
                          }
                          className="inline-flex items-center gap-1 rounded bg-rose-600/90 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-rose-500"
                        >
                          <Square className="h-2.5 w-2.5" /> Cancelar
                        </button>
                      )}
                    </div>
                    {q.query_preview && (
                      <div className="mt-1 truncate text-[10px] text-slate-400" title={q.query_preview}>
                        {q.query_preview}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Top Tablas */}
        <div className="mt-5 overflow-x-auto">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-300">
            Tablas Principales por Peso en Disco
          </h3>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <th className="py-2 pr-3">Tabla</th>
                <th className="py-2 pr-3 text-right">Filas Vivas</th>
                <th className="py-2 pr-3 text-right">Tuplas Muertas</th>
                <th className="py-2 pr-3 text-right">Tamaño Total</th>
                <th className="py-2">Último Analyze</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
              {tables.map((t) => (
                <tr key={`${t.schema_name}.${t.table_name}`}>
                  <td className="py-2 pr-3 text-slate-200">
                    <span className="text-slate-500">{t.schema_name}.</span>
                    <strong>{t.table_name}</strong>
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-slate-200">
                    {Number(t.live_rows || 0).toLocaleString('es-CO')}
                  </td>
                  <td className={`py-2 pr-3 text-right tabular-nums ${Number(t.dead_rows) > 10000 ? 'text-amber-400' : 'text-slate-400'}`}>
                    {Number(t.dead_rows || 0).toLocaleString('es-CO')}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-cyan-300">
                    {formatBytes(t.total_bytes)}
                  </td>
                  <td className="py-2 text-slate-400">
                    {formatOpsDate(t.last_analyze || t.last_autoanalyze)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
