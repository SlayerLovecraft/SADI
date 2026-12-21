import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Headphones,
  PhoneOff,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Signal,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

export default function OpsTelephonyPanel({ data, loading, canOperate, onRefresh, notify }) {
  const [filter, setFilter] = useState('all');
  const [busyAction, setBusyAction] = useState(null);

  const ports = data?.ports || [];
  const softphonePorts = useMemo(() => ports.filter((p) => p.port_number >= 29), [ports]);
  const automatedPorts = useMemo(() => {
    const base = ports.filter((p) => p.port_number <= 28);
    if (filter === 'active') return base.filter((p) => p.is_active && !p.is_blocked);
    if (filter === 'blocked') return base.filter((p) => p.is_blocked || Number(p.consecutive_failures) > 0 || p.cooldown_until);
    if (filter === 'inactive') return base.filter((p) => !p.is_active);
    return base;
  }, [ports, filter]);

  const runAction = async (key, fn, successMsg) => {
    setBusyAction(key);
    try {
      const res = await fn();
      notify('ok', res?.message || successMsg);
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error ejecutando operación de telefonía');
    } finally {
      setBusyAction(null);
    }
  };

  const issabel = data?.issabel;
  const vpsAst = data?.vpsAsterisk;
  const openvox = data?.openvox;

  return (
    <div className="space-y-5">
      {/* Barra de acciones globales de telefonía */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Radio className="h-5 w-5 text-cyan-400" />
              Gestión de Gateway OpenVox (32 SIMs), Asterisk WebRTC e Issabel PBX
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Repara puertos caídos/bloqueados, libera líneas Softphone trabadas (SIM 13, 30–32), purga colas SMS y recarga troncales SIP.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
            {canOperate && (
              <>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    runAction('sync_hw', () => opsNocService.syncHardwarePorts(), 'Estado de SIMs sincronizado desde OpenVox.')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                >
                  <Signal className="h-3.5 w-3.5" />
                  Sincronizar OpenVox
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    runAction(
                      'repair_all',
                      () => opsNocService.repairAllBlockedPorts(),
                      'Todos los puertos bloqueados o en cooldown fueron reparados.',
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  Reparar Bloqueados
                </button>
              </>
            )}
          </div>
        </div>

        {/* Estado físico OpenVox banner */}
        <div
          className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            openvox?.reachable
              ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/25 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {openvox?.reachable ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
            )}
            <span>
              <strong>Gateway Físico OpenVox ({openvox?.gatewayHost || '190.90.52.5'}):</strong>{' '}
              {openvox?.reachable
                ? `En línea · ${openvox.detectedPortsCount} spans detectados (${openvox.latencyMs} ms)`
                : openvox?.error || 'Sin respuesta SSH/SIP. Verifica alimentación eléctrica, internet local o IP pública del OpenVox.'}
            </span>
          </div>
          {canOperate && (
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'vps_pjsip', label: 'Recargar PJSIP VPS' },
                { id: 'vps_dialplan', label: 'Dialplan VPS' },
                { id: 'issabel_sip', label: 'Recargar SIP Issabel' },
                { id: 'issabel_dialplan', label: 'Dialplan Issabel' },
              ].map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    runAction(`reload_${btn.id}`, () => opsNocService.reloadPbx(btn.id), `Recarga ${btn.label} completada.`)
                  }
                  className="rounded border border-slate-600/80 bg-slate-900/90 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-cyan-400 hover:text-cyan-200 disabled:opacity-50"
                >
                  {busyAction === `reload_${btn.id}` ? 'Recargando...' : btn.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Centrales Asterisk VPS + Issabel PBX */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Asterisk 20 VPS */}
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-100">
              Asterisk 20 WebRTC PJSIP (VPS)
            </h3>
            <span className="font-mono text-[11px] text-slate-400">
              Canales activos: {vpsAst?.activeChannels?.length ?? 0}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Endpoint</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Contacto / RTT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                {(vpsAst?.endpoints || []).map((ep) => {
                  const contact = (vpsAst?.contacts || []).find(
                    (c) => c.endpoint === ep.name || c.endpoint === `${ep.name}-aor`,
                  );
                  return (
                    <tr key={ep.name}>
                      <td className="py-2 pr-3 font-semibold text-slate-200">{ep.name}</td>
                      <td className="py-2 pr-3">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            ep.state === 'Not in use' || ep.state === 'In use'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {ep.state}
                        </span>
                      </td>
                      <td className="py-2 text-slate-400">
                        {contact ? `${contact.status}${contact.rttMs != null ? ` (${contact.rttMs} ms)` : ''}` : 'Sin registro activo'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {(vpsAst?.activeChannels || []).length > 0 && (
            <div className="mt-4 rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-3">
              <div className="mb-2 text-xs font-bold text-cyan-200">Canales Activos en VPS</div>
              <div className="space-y-2">
                {vpsAst.activeChannels.map((ch) => (
                  <div key={ch.channel} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="truncate text-slate-200">
                      {ch.channel} → {ch.exten} ({ch.state}, {ch.durationSec}s)
                    </span>
                    {canOperate && (
                      <button
                        type="button"
                        onClick={() =>
                          runAction(`hg_vps_${ch.channel}`, () => opsNocService.hangupChannel('vps', ch.channel), `Canal ${ch.channel} colgado.`)
                        }
                        className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-500"
                      >
                        <PhoneOff className="h-3 w-3" /> Colgar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Issabel PBX */}
        <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-100">
              Central Issabel PBX ({issabel?.host || '69.30.247.178'})
            </h3>
            <span className="font-mono text-[11px] text-slate-400">
              Canales activos: {issabel?.activeChannels?.length ?? 0}
            </span>
          </div>
          {!issabel?.ok ? (
            <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-3 text-xs text-rose-200">
              <XCircle className="mr-1.5 inline h-4 w-4 text-rose-400" />
              {issabel?.error || 'No se pudo consultar Issabel PBX'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                    <th className="py-2 pr-3">Peer SIP</th>
                    <th className="py-2 pr-3">IP / Host</th>
                    <th className="py-2">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                  {(issabel.peers || []).map((peer) => (
                    <tr key={peer.name}>
                      <td className="py-2 pr-3 font-semibold text-slate-200">{peer.name}</td>
                      <td className="py-2 pr-3 text-slate-400">{peer.host}</td>
                      <td className="py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            peer.healthy
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : peer.status === 'UNREACHABLE'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {peer.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(issabel?.activeChannels || []).length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
              <div className="mb-2 text-xs font-bold text-amber-200">Canales Activos en Issabel</div>
              <div className="space-y-2">
                {issabel.activeChannels.map((ch) => (
                  <div key={ch.channel} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="truncate text-slate-200">
                      {ch.channel} → {ch.exten} ({ch.state}, {ch.durationSec}s)
                    </span>
                    {canOperate && (
                      <button
                        type="button"
                        onClick={() =>
                          runAction(`hg_pbx_${ch.channel}`, () => opsNocService.hangupChannel('issabel', ch.channel), `Canal Issabel ${ch.channel} colgado.`)
                        }
                        className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-500"
                      >
                        <PhoneOff className="h-3 w-3" /> Colgar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Pool Softphone PC Auxiliares (SIM 13, 30-32) */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Headphones className="h-4 w-4 text-cyan-400" />
            Puertos Softphone PC — Auxiliares de Enfermería (SIM 13, 30–32)
          </h3>
          <span className="text-[11px] text-slate-400">
            Prefijos Issabel: 913 · 930 · 931 · 932
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {softphonePorts.map((p) => {
            const soft = p.softphone;
            const isBusy = Boolean(soft?.busy);
            const isReg = p.pjsipContact?.status === 'Avail' || p.pjsipEndpoint?.state === 'Not in use';
            return (
              <div
                key={p.port_number}
                className={`rounded-xl border p-4 ${
                  isBusy
                    ? 'border-amber-500/50 bg-amber-950/20'
                    : p.is_active && !p.is_blocked
                      ? 'border-slate-700 bg-slate-950/70'
                      : 'border-rose-500/40 bg-rose-950/20'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-bold text-cyan-300">
                    SIM {p.port_number} · caller{p.port_number}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                      isBusy
                        ? 'bg-amber-500/20 text-amber-300'
                        : p.is_active
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {isBusy ? 'En llamada' : p.is_active ? 'Disponible' : 'Desactivado'}
                  </span>
                </div>
                <div className="mt-2 space-y-1 text-[11px] text-slate-400">
                  <div>Línea: <span className="font-mono text-slate-200">{soft?.caller_number || 'Sin número'}</span></div>
                  <div>WebRTC SIP: <span className={isReg ? 'text-emerald-400' : 'text-slate-400'}>{p.pjsipEndpoint?.state || 'Offline'}</span></div>
                  {isBusy && (
                    <div className="rounded bg-amber-500/10 p-1.5 text-amber-200">
                      Ocupado por: <strong>{soft?.active_doctor_name || 'Auxiliar'}</strong>
                      {soft?.active_patient_name ? ` → ${soft.active_patient_name}` : ''}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-500">Última llamada: {formatOpsDate(soft?.last_call_at)}</div>
                </div>
                {canOperate && (
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction(
                          `rep_${p.port_number}`,
                          () => opsNocService.repairPort(p.port_number, true),
                          `Puerto Softphone SIM ${p.port_number} reparado y liberado.`,
                        )
                      }
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {busyAction === `rep_${p.port_number}` ? 'Reparando...' : 'Reparar / Liberar'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction(
                          `tog_${p.port_number}`,
                          () => opsNocService.togglePort(p.port_number, { is_active: !p.is_active }),
                          `SIM ${p.port_number} ${p.is_active ? 'desactivado' : 'activado'}.`,
                        )
                      }
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                      title={p.is_active ? 'Desactivar puerto' : 'Activar puerto'}
                    >
                      <Power className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Matriz completa de Puertos 1-28 */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              Pool Automatizado OpenVox GSM 3032 (Puertos SIM 1–28 · Voz IA y Failover SMS)
            </h3>
            <p className="text-[11px] text-slate-400">
              Puerto 13 opera como canal principal de Voz IA Res. 3280. Cualquier puerto con fallos o bloqueo puede repararse en 1 clic.
            </p>
          </div>
          <div className="flex gap-1.5">
            {[
              { id: 'all', label: 'Todos (28)' },
              { id: 'active', label: 'Activos' },
              { id: 'blocked', label: 'Bloqueados / Fallos' },
              { id: 'inactive', label: 'Inactivos' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                  filter === f.id
                    ? 'bg-cyan-600 text-white'
                    : 'border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {automatedPorts.map((p) => {
            const hasIssue = p.is_blocked || Number(p.consecutive_failures || 0) > 0 || Boolean(p.cooldown_until);
            const isPrimary = p.port_number === 13;
            return (
              <div
                key={p.port_number}
                className={`rounded-xl border p-3.5 transition ${
                  hasIssue
                    ? 'border-rose-500/50 bg-rose-950/20'
                    : isPrimary
                      ? 'border-cyan-500/50 bg-cyan-950/20'
                      : p.is_active
                        ? 'border-slate-700/80 bg-slate-950/60'
                        : 'border-slate-800 bg-slate-950/30 opacity-75'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono text-xs font-bold text-slate-100">
                    SIM {String(p.port_number).padStart(2, '0')}
                    {isPrimary && (
                      <span className="ml-1.5 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-cyan-300">
                        Principal
                      </span>
                    )}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      p.is_blocked
                        ? 'bg-rose-500/20 text-rose-300'
                        : p.is_active
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {p.is_blocked ? 'Bloqueado' : p.is_active ? 'Activo' : 'Inactivo'}
                  </span>
                </div>

                <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                  <div className="truncate text-slate-300">{p.operator_name || 'GSM'}</div>
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span>RSSI: {p.liveHardware?.rssi ?? p.signal_rssi ?? 0}</span>
                    <span className={Number(p.consecutive_failures) > 0 ? 'text-rose-300 font-bold' : ''}>
                      Fallos: {p.consecutive_failures ?? 0}
                    </span>
                  </div>
                  {p.last_error && (
                    <div className="mt-1 truncate rounded bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300" title={p.last_error}>
                      <AlertTriangle className="mr-1 inline h-3 w-3" />
                      {p.last_error}
                    </div>
                  )}
                </div>

                {canOperate && (
                  <div className="mt-3 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction(
                          `rep_${p.port_number}`,
                          () => opsNocService.repairPort(p.port_number, true),
                          `SIM ${p.port_number} reparada.`,
                        )
                      }
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-slate-800 border border-slate-600 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:border-cyan-400 hover:bg-slate-700 disabled:opacity-50"
                    >
                      <Wrench className="h-3 w-3" />
                      {busyAction === `rep_${p.port_number}` ? '...' : 'Reparar'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction(
                          `purge_${p.port_number}`,
                          () => opsNocService.purgePortSms(p.port_number),
                          `Cola SMS purgada en SIM ${p.port_number}.`,
                        )
                      }
                      className="rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-amber-300 disabled:opacity-50"
                      title="Purgar cola SMS retenida"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction(
                          `tog_${p.port_number}`,
                          () => opsNocService.togglePort(p.port_number, { is_active: !p.is_active, is_blocked: false }),
                          `SIM ${p.port_number} ${p.is_active ? 'desactivada' : 'activada'}.`,
                        )
                      }
                      className="rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-emerald-300 disabled:opacity-50"
                      title={p.is_active ? 'Desactivar puerto' : 'Activar puerto'}
                    >
                      <Power className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
