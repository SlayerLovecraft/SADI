import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

const COMPONENTS = [
  { id: 'openvox_gsm', label: 'Gateway OpenVox GSM 3032' },
  { id: 'issabel_pbx', label: 'Central Issabel PBX' },
  { id: 'asterisk_webrtc', label: 'Asterisk 20 WebRTC' },
  { id: 'vapi_voice', label: 'Agente Voz IA (Vapi)' },
  { id: 'sms_gateway', label: 'Canal SMS Failover' },
  { id: 'smtp_email', label: 'Correo Corporativo SMTP' },
  { id: 'postgresql', label: 'PostgreSQL 17' },
  { id: 'sadi_core_api', label: 'Núcleo API SADI' },
  { id: 'nginx_tls', label: 'Nginx / TLS WSS' },
  { id: 'frontend', label: 'Aplicación Web' },
  { id: 'general', label: 'General' },
];

const STATUS_LABELS = {
  open: { label: 'Abierto', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  investigating: { label: 'Investigando', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  mitigated: { label: 'Mitigado', cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  resolved: { label: 'Resuelto', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
};

export default function OpsIncidentsPanel({ incidents, loading, canOperate, onRefresh, notify }) {
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [component, setComponent] = useState('openvox_gsm');
  const [severity, setSeverity] = useState('P2');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editNotes, setEditNotes] = useState({ status: 'investigating', root_cause: '', resolution_notes: '' });

  const handleCreate = async (e) => {
    e.preventDefault();
    setCreating(true);
    try {
      await opsNocService.createIncident({ title, component, severity, description });
      setTitle('');
      setDescription('');
      setShowForm(false);
      notify('ok', 'Incidente NOC registrado en bitácora interna.');
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error creando incidente');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async (id) => {
    try {
      await opsNocService.updateIncident(id, editNotes);
      setEditingId(null);
      notify('ok', 'Incidente actualizado.');
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error actualizando incidente');
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <ClipboardList className="h-5 w-5 text-cyan-400" />
              Bitácora Interna de Incidentes y Soporte NOC
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Registra caídas, causa raíz, mitigaciones y trazabilidad técnica del equipo de soporte SADI (100% interno).
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refrescar
            </button>
            {canOperate && (
              <button
                type="button"
                onClick={() => setShowForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
              >
                <Plus className="h-3.5 w-3.5" />
                Nuevo Incidente
              </button>
            )}
          </div>
        </div>

        {showForm && (
          <form onSubmit={handleCreate} className="mt-4 space-y-3 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-6">
                <label className="block text-[11px] font-semibold text-slate-400">Título del incidente</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ej: Gateway OpenVox 190.90.52.5 UNREACHABLE desde Issabel"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-[11px] font-semibold text-slate-400">Componente afectado</label>
                <select
                  value={component}
                  onChange={(e) => setComponent(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  {COMPONENTS.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-400">Severidad</label>
                <select
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
                >
                  <option value="P1">P1 · Crítico</option>
                  <option value="P2">P2 · Alto</option>
                  <option value="P3">P3 · Medio</option>
                  <option value="P4">P4 · Bajo</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-400">Descripción técnica / síntomas</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detalle de logs, puertos afectados o diagnóstico inicial..."
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating}
                className="rounded-lg bg-cyan-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                {creating ? 'Registrando...' : 'Registrar Incidente'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Lista de incidentes */}
      <div className="space-y-3">
        {(incidents || []).length === 0 ? (
          <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 py-12 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500/70" />
            <p className="mt-2 text-sm text-slate-300">No hay incidentes registrados en la bitácora NOC.</p>
          </div>
        ) : (
          incidents.map((inc) => {
            const st = STATUS_LABELS[inc.status] || STATUS_LABELS.open;
            const isEditing = editingId === inc.id;
            return (
              <div key={inc.id} className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-cyan-300">{inc.code}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          inc.severity === 'P1'
                            ? 'bg-rose-600 text-white'
                            : inc.severity === 'P2'
                              ? 'bg-amber-500/25 text-amber-300'
                              : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {inc.severity}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase ${st.cls}`}>
                        {st.label}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                        {inc.component}
                      </span>
                    </div>
                    <h3 className="mt-1.5 text-sm font-bold text-slate-100">{inc.title}</h3>
                    {inc.description && <p className="mt-1 text-xs text-slate-300">{inc.description}</p>}
                    {inc.root_cause && (
                      <p className="mt-1.5 text-xs text-amber-200/90">
                        <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                        <strong>Causa raíz:</strong> {inc.root_cause}
                      </p>
                    )}
                    {inc.resolution_notes && (
                      <p className="mt-1 text-xs text-emerald-300/90">
                        <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                        <strong>Resolución:</strong> {inc.resolution_notes}
                      </p>
                    )}
                    <div className="mt-2 font-mono text-[10px] text-slate-500">
                      Creado: {formatOpsDate(inc.created_at)} por {inc.created_by_name || 'NOC'}
                      {inc.resolved_at ? ` · Resuelto: ${formatOpsDate(inc.resolved_at)} por ${inc.resolved_by_name || 'NOC'}` : ''}
                    </div>
                  </div>
                  {canOperate && !isEditing && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(inc.id);
                        setEditNotes({
                          status: inc.status,
                          root_cause: inc.root_cause || '',
                          resolution_notes: inc.resolution_notes || '',
                        });
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                    >
                      Gestionar / Cerrar
                    </button>
                  )}
                </div>

                {isEditing && (
                  <div className="mt-3 space-y-2.5 rounded-lg border border-slate-700 bg-slate-950/80 p-3">
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                      <select
                        value={editNotes.status}
                        onChange={(e) => setEditNotes((n) => ({ ...n, status: e.target.value }))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      >
                        <option value="open">Abierto</option>
                        <option value="investigating">Investigando</option>
                        <option value="mitigated">Mitigado</option>
                        <option value="resolved">Resuelto</option>
                      </select>
                      <input
                        type="text"
                        value={editNotes.root_cause}
                        onChange={(e) => setEditNotes((n) => ({ ...n, root_cause: e.target.value }))}
                        placeholder="Causa raíz identificada..."
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 md:col-span-2"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={editNotes.resolution_notes}
                      onChange={(e) => setEditNotes((n) => ({ ...n, resolution_notes: e.target.value }))}
                      placeholder="Notas de resolución o acciones ejecutadas..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdate(inc.id)}
                        className="rounded-lg bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        Guardar Cambios
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
