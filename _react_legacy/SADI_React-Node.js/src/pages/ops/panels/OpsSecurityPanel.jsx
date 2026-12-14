import React, { useState } from 'react';
import {
  Download,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  Unlock,
  UserCheck,
  Users,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

export default function OpsSecurityPanel({
  operator,
  auditLogs,
  sessions,
  operators,
  loading,
  onRefresh,
  notify,
}) {
  const isSuper = operator?.role === 'noc_superadmin';
  const canOperate = isSuper || operator?.role === 'noc_engineer';

  const [auditSearch, setAuditSearch] = useState('');
  const [newOp, setNewOp] = useState({ username: '', displayName: '', email: '', role: 'noc_engineer', password: '' });
  const [showNewOp, setShowNewOp] = useState(false);
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [busy, setBusy] = useState(false);

  const filteredAudit = (auditLogs || []).filter((l) => {
    if (!auditSearch.trim()) return true;
    const q = auditSearch.toLowerCase();
    return (
      String(l.action || '').toLowerCase().includes(q) ||
      String(l.operator_username || '').toLowerCase().includes(q) ||
      String(l.target || '').toLowerCase().includes(q) ||
      String(l.ip_address || '').toLowerCase().includes(q)
    );
  });

  const handleExportAudit = () => {
    const header = 'fecha,operador,accion,objetivo,severidad,estado,ip,detalles\n';
    const body = filteredAudit
      .map((r) =>
        [
          r.created_at,
          r.operator_username,
          r.action,
          r.target || '',
          r.severity,
          r.status,
          r.ip_address || '',
          JSON.stringify(r.details || {}).replace(/"/g, '""'),
        ]
          .map((v) => `"${String(v)}"`)
          .join(','),
      )
      .join('\n');
    const blob = new Blob([header + body], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sadi-noc-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const handleCreateOperator = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await opsNocService.createOperator(newOp);
      setNewOp({ username: '', displayName: '', email: '', role: 'noc_engineer', password: '' });
      setShowNewOp(false);
      notify('ok', 'Nuevo operador NOC creado correctamente.');
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error creando operador');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeOwnPassword = async (e) => {
    e.preventDefault();
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      notify('error', 'La confirmación de contraseña no coincide.');
      return;
    }
    setBusy(true);
    try {
      await opsNocService.changePassword(pwForm.currentPassword, pwForm.newPassword);
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      notify('ok', 'Contraseña NOC actualizada correctamente.');
    } catch (err) {
      notify('error', err?.message || 'Error actualizando contraseña');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Operadores internos (Solo Superadmin) */}
      {isSuper && (
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
                <Users className="h-5 w-5 text-cyan-400" />
                Operadores Internos SADI NOC (Aislados de Clientes/Hospital)
              </h2>
              <p className="text-xs text-slate-400">
                Gestiona cuentas exclusivas del equipo de soporte e ingeniería (esquema PostgreSQL <code className="text-cyan-300">sadi_ops</code>).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowNewOp((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              <Plus className="h-3.5 w-3.5" /> Agregar Operador NOC
            </button>
          </div>

          {showNewOp && (
            <form onSubmit={handleCreateOperator} className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-4 md:grid-cols-5">
              <input
                type="text"
                required
                value={newOp.username}
                onChange={(e) => setNewOp((o) => ({ ...o, username: e.target.value }))}
                placeholder="usuario (ej. soporte.luis)"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
              />
              <input
                type="text"
                required
                value={newOp.displayName}
                onChange={(e) => setNewOp((o) => ({ ...o, displayName: e.target.value }))}
                placeholder="Nombre completo"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              />
              <select
                value={newOp.role}
                onChange={(e) => setNewOp((o) => ({ ...o, role: e.target.value }))}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="noc_engineer">Ingeniero Soporte (Operar)</option>
                <option value="noc_viewer">Auditor / Monitor (Solo lectura)</option>
                <option value="noc_superadmin">Superadmin NOC</option>
              </select>
              <input
                type="password"
                required
                minLength={10}
                value={newOp.password}
                onChange={(e) => setNewOp((o) => ({ ...o, password: e.target.value }))}
                placeholder="Contraseña (mín. 10 car.)"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Crear Cuenta
              </button>
            </form>
          )}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Usuario</th>
                  <th className="py-2 pr-3">Rol</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Último Acceso</th>
                  <th className="py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-[11px]">
                {(operators || []).map((op) => {
                  const locked = op.locked_until && new Date(op.locked_until).getTime() > Date.now();
                  return (
                    <tr key={op.id}>
                      <td className="py-2 pr-3">
                        <div className="font-mono font-bold text-slate-100">{op.username}</div>
                        <div className="text-[10px] text-slate-400">{op.display_name}</div>
                      </td>
                      <td className="py-2 pr-3 font-mono text-cyan-300">{op.role}</td>
                      <td className="py-2 pr-3">
                        {locked ? (
                          <span className="rounded bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                            Bloqueado ({op.failed_attempts} fallos)
                          </span>
                        ) : op.is_active ? (
                          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                            Activo
                          </span>
                        ) : (
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                            Suspendido
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[10px] text-slate-400">
                        {formatOpsDate(op.last_login_at)} {op.last_login_ip ? `(${op.last_login_ip})` : ''}
                      </td>
                      <td className="py-2 text-right">
                        <div className="inline-flex gap-1.5">
                          {locked && (
                            <button
                              type="button"
                              onClick={() =>
                                opsNocService
                                  .updateOperator(op.id, { unlock: true })
                                  .then(() => {
                                    notify('ok', `Cuenta ${op.username} desbloqueada.`);
                                    onRefresh();
                                  })
                                  .catch((e) => notify('error', e.message))
                              }
                              className="inline-flex items-center gap-1 rounded bg-amber-600 px-2 py-1 text-[10px] font-bold text-white"
                            >
                              <Unlock className="h-3 w-3" /> Desbloquear
                            </button>
                          )}
                          {op.id !== operator?.id && (
                            <button
                              type="button"
                              onClick={() =>
                                opsNocService
                                  .updateOperator(op.id, { is_active: !op.is_active })
                                  .then(() => {
                                    notify('ok', `Operador ${op.username} ${op.is_active ? 'suspendido' : 'reactivado'}.`);
                                    onRefresh();
                                  })
                                  .catch((e) => notify('error', e.message))
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700"
                            >
                              {op.is_active ? <Lock className="h-3 w-3" /> : <UserCheck className="h-3 w-3" />}
                              {op.is_active ? 'Suspender' : 'Activar'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Sesiones activas + Cambio de contraseña propia */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <Shield className="h-4 w-4 text-emerald-400" />
              Sesiones Activas NOC ({(sessions || []).length})
            </h3>
            {isSuper && (
              <button
                type="button"
                onClick={() => {
                  if (!window.confirm('¿Revocar todas las demás sesiones activas de operadores NOC?')) return;
                  opsNocService
                    .revokeAllSessions(false)
                    .then((r) => {
                      notify('ok', `${r.revokedCount} sesión(es) revocada(s).`);
                      onRefresh();
                    })
                    .catch((e) => notify('error', e.message));
                }}
                className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                <LogOut className="h-3 w-3" /> Cerrar Otras Sesiones
              </button>
            )}
          </div>
          <div className="max-h-64 space-y-2 overflow-auto">
            {(sessions || []).map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-bold text-slate-200">
                    {s.username}{' '}
                    {s.id === operator?.sessionId && (
                      <span className="ml-1 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] text-cyan-300">Actual</span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-500">
                    IP: {s.ip_address || '—'} · Activa: {formatOpsDate(s.last_seen_at)}
                  </div>
                </div>
                {canOperate && s.id !== operator?.sessionId && (
                  <button
                    type="button"
                    onClick={() =>
                      opsNocService
                        .revokeSession(s.id)
                        .then(() => {
                          notify('ok', 'Sesión revocada.');
                          onRefresh();
                        })
                        .catch((e) => notify('error', e.message))
                    }
                    className="rounded border border-rose-500/40 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
                  >
                    Revocar
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        <form onSubmit={handleChangeOwnPassword} className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <KeyRound className="h-4 w-4 text-amber-400" />
            Rotar Mi Contraseña NOC ({operator?.username})
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Recomendación corporativa: usa una contraseña exclusiva de mínimo 10 caracteres.
          </p>
          <div className="mt-3 space-y-2.5">
            <input
              type="password"
              required
              value={pwForm.currentPassword}
              onChange={(e) => setPwForm((p) => ({ ...p, currentPassword: e.target.value }))}
              placeholder="Contraseña actual"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <input
              type="password"
              required
              minLength={10}
              value={pwForm.newPassword}
              onChange={(e) => setPwForm((p) => ({ ...p, newPassword: e.target.value }))}
              placeholder="Nueva contraseña (mínimo 10 caracteres)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <input
              type="password"
              required
              minLength={10}
              value={pwForm.confirmPassword}
              onChange={(e) => setPwForm((p) => ({ ...p, confirmPassword: e.target.value }))}
              placeholder="Confirmar nueva contraseña"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="mt-3 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            Actualizar Contraseña
          </button>
        </form>
      </div>

      {/* Bitácora Inmutable de Auditoría */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              Bitácora Inmutable de Auditoría NOC ({filteredAudit.length})
            </h3>
            <p className="text-[11px] text-slate-400">
              Cada inicio de sesión, reparación de puerto, reinicio de servicio, respaldo o cambio queda registrado con IP y operador.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              placeholder="Filtrar acción, operador, IP..."
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
            />
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleExportAudit}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              <Download className="h-3.5 w-3.5" /> Exportar CSV
            </button>
          </div>
        </div>

        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <th className="py-2 pr-3">Fecha</th>
                <th className="py-2 pr-3">Operador</th>
                <th className="py-2 pr-3">Acción</th>
                <th className="py-2 pr-3">Objetivo</th>
                <th className="py-2 pr-3">Estado</th>
                <th className="py-2">IP / Detalle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
              {filteredAudit.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 text-slate-400">{formatOpsDate(row.created_at)}</td>
                  <td className="py-2 pr-3 font-semibold text-slate-200">{row.operator_username}</td>
                  <td className="py-2 pr-3 text-cyan-300">{row.action}</td>
                  <td className="py-2 pr-3 text-slate-300">{row.target || '—'}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        row.status === 'ok'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : row.status === 'denied'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="max-w-xs truncate py-2 text-[10px] text-slate-400" title={JSON.stringify(row.details || {})}>
                    {row.ip_address} · {JSON.stringify(row.details || {})}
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
