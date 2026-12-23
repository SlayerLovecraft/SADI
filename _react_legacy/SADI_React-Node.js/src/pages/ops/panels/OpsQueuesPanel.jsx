import React, { useState } from 'react';
import {
  AlertOctagon,
  Headphones,
  Layers,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

export default function OpsQueuesPanel({ data, loading, canOperate, onRefresh, notify }) {
  const [subtab, setSubtab] = useState('vapi');
  const [busy, setBusy] = useState(null);

  const runAction = async (key, fn, msg) => {
    setBusy(key);
    try {
      const res = await fn();
      notify('ok', res?.message || msg);
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error operando cola');
    } finally {
      setBusy(null);
    }
  };

  const vapiSessions = data?.vapiSessions || [];
  const smsDispatches = data?.smsDispatches || [];
  const manualCalls = data?.manualCalls || [];
  const failedCampaignMessages = data?.failedCampaignMessages || [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Layers className="h-5 w-5 text-cyan-400" />
              Colas Omnicanal, Llamadas Trabadas y Fallos de Despacho
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Desbloquea sesiones de voz atascadas, reintenta o purga SMS fallidos e inspecciona llamadas de Softphone PC.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canOperate && (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() =>
                  runAction(
                    'cleanup_vapi',
                    () => opsNocService.cleanupStuckVapiSessions(15),
                    'Limpieza de sesiones de voz atascadas (>15 min) ejecutada.',
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                Cerrar Llamadas Trabadas (&gt;15m)
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {[
            { id: 'vapi', label: `Llamadas Voz IA (${vapiSessions.length})`, icon: PhoneCall },
            { id: 'sms', label: `Despachos SMS (${smsDispatches.length})`, icon: MessageSquare },
            { id: 'manual', label: `Softphone PC (${manualCalls.length})`, icon: Headphones },
            { id: 'camp_err', label: `Fallos Campaña (${failedCampaignMessages.length})`, icon: XCircle },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubtab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  subtab === t.id
                    ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                    : 'border-slate-700 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tabla Voz IA */}
      {subtab === 'vapi' && (
        <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          {vapiSessions.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">Sin sesiones de voz IA registradas.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Paciente / Teléfono</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">SIP / Duración</th>
                  <th className="py-2 pr-3">Motivo Corte / Tanda</th>
                  <th className="py-2 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-[11px]">
                {vapiSessions.map((v) => {
                  const stuck = v.estado_llamada === 'en_curso' || v.estado_llamada === 'programada';
                  return (
                    <tr key={v.id}>
                      <td className="py-2 pr-3 font-mono text-slate-400">{formatOpsDate(v.created_at)}</td>
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-slate-200">{v.patient_name || '—'}</div>
                        <div className="font-mono text-[10px] text-slate-400">{v.telefono_llamado}</div>
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                            v.estado_llamada === 'completada'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : stuck
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {v.estado_llamada}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-mono text-slate-300">
                        SIP {v.sip_codigo_respuesta || '—'} · {v.duracion_segundos ?? 0}s
                      </td>
                      <td className="py-2 pr-3 text-slate-400">
                        {v.motivo_corte || v.capa_deteccion || '—'} {v.slot_tanda ? `(${v.slot_tanda})` : ''}
                      </td>
                      <td className="py-2 text-right">
                        {canOperate && stuck && (
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() =>
                              runAction(
                                `close_${v.id}`,
                                () => opsNocService.forceCloseVapiSession(v.id),
                                'Sesión Vapi cerrada manualmente.',
                              )
                            }
                            className="rounded bg-rose-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-rose-500"
                          >
                            Forzar Cierre
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Tabla SMS */}
      {subtab === 'sms' && (
        <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          {smsDispatches.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">Sin despachos SMS registrados.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Destino</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Puertos</th>
                  <th className="py-2 pr-3">Error / Mensaje</th>
                  <th className="py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-[11px]">
                {smsDispatches.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2 pr-3 font-mono text-slate-400">{formatOpsDate(s.created_at)}</td>
                    <td className="py-2 pr-3 font-mono text-slate-200">{s.to_phone}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                          s.status === 'sent'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : s.status === 'sending'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {s.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-400">
                      Ganador: {s.winning_port || '—'} · Int: {(s.ports_attempted || []).join(',') || '—'}
                    </td>
                    <td className="max-w-xs truncate py-2 pr-3 text-slate-400" title={s.error_reason || s.message_preview}>
                      {s.error_reason || s.message_preview}
                    </td>
                    <td className="py-2 text-right">
                      {canOperate && s.status !== 'sent' && (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() =>
                              runAction(`retry_${s.id}`, () => opsNocService.retrySmsDispatch(s.id), 'Reintento SMS ejecutado.')
                            }
                            className="inline-flex items-center gap-1 rounded bg-cyan-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-cyan-500"
                          >
                            <RotateCcw className="h-3 w-3" /> Reintentar
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() =>
                              runAction(`abort_${s.id}`, () => opsNocService.abortSmsDispatch(s.id), 'SMS marcado como abortado/purgado.')
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-slate-700"
                          >
                            <Trash2 className="h-3 w-3" /> Purgar
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Tabla Softphone PC */}
      {subtab === 'manual' && (
        <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          {manualCalls.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">Sin llamadas de Softphone PC registradas.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">SIM</th>
                  <th className="py-2 pr-3">Responsable de Enfermería</th>
                  <th className="py-2 pr-3">Paciente / Teléfono</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-[11px]">
                {manualCalls.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 pr-3 font-mono text-slate-400">{formatOpsDate(m.created_at)}</td>
                    <td className="py-2 pr-3 font-mono font-bold text-cyan-300">SIM {m.port_number}</td>
                    <td className="py-2 pr-3 text-slate-200">{m.doctor_name || '—'}</td>
                    <td className="py-2 pr-3 text-slate-300">
                      {m.patient_name || '—'} <span className="font-mono text-slate-500">({m.phone_number})</span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-slate-300">
                      {m.status} ({m.duration_seconds ?? 0}s)
                    </td>
                    <td className="py-2 text-slate-400">{m.outcome || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Fallos Campaña */}
      {subtab === 'camp_err' && (
        <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
          {failedCampaignMessages.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">Sin fallos registrados en campaign_messages.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Canal</th>
                  <th className="py-2 pr-3">Destino</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-[11px]">
                {failedCampaignMessages.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-3 font-mono text-slate-400">{formatOpsDate(c.created_at)}</td>
                    <td className="py-2 pr-3 uppercase text-cyan-300">{c.channel}</td>
                    <td className="py-2 pr-3 font-mono text-slate-200">{c.recipient_contact}</td>
                    <td className="py-2 pr-3 font-mono text-rose-300">{c.status}</td>
                    <td className="py-2 text-slate-400">{c.error_message || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
