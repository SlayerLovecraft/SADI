// ==============================================================================
// UnansweredResolutionCallsPanel.jsx - PANEL HOSPITALES -> PANEL ENFERMERÍA
// Muestra EXCLUSIVAMENTE usuarios que NO atendieron LLAMADAS de la Resolución
// 3280 (excluye Campañas, SMS, E-mail y WhatsApp) y permite remitirlos con su
// nombre, teléfono y motivo al auxiliar de enfermería o doctor a cargo.
// Al enviar, el paciente desaparece de "Pendientes por enviar" y pasa a la
// pestaña "Remitidos a Enfermería" con confirmación visual inmediata.
// ==============================================================================

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PhoneMissed,
  Send,
  RefreshCw,
  CheckCircle2,
  UserCheck,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { manualCallerService } from '@/services/manualCallerService';
import { stripStaffTitlePrefix, normalizeStaffRole } from '@/services/staffService';

function cleanMotivoDisplay(raw) {
  return String(raw || 'Atención Integral Res. 3280')
    .replace(/\s*\(?Puerto\s*\d+\)?/gi, '')
    .replace(/\s*OpenVox\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export default function UnansweredResolutionCallsPanel({ hospitalId = null }) {
  const { user } = useAuth();
  const { toast } = useToast();

  const [items, setItems] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [selectedDoctorMap, setSelectedDoctorMap] = useState({});
  const [activeTab, setActiveTab] = useState('pending'); // 'pending' | 'sent'
  const [loading, setLoading] = useState(true);
  const [sendingId, setSendingId] = useState(null);
  const [sendingBulk, setSendingBulk] = useState(false);
  const [statusBanner, setStatusBanner] = useState(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const { items: list, staffList: staff } = await manualCallerService.fetchHospitalUnansweredResolutionCalls(
        hospitalId
      );
      setItems(list || []);
      setStaffList(staff || []);
    } finally {
      setLoading(false);
    }
  }, [hospitalId]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const unsentItems = useMemo(
    () => items.filter((it) => !(it.sent_to_doctor || it.already_sent) && it.status !== 'resuelto'),
    [items]
  );

  const sentItems = useMemo(
    () => items.filter((it) => Boolean(it.sent_to_doctor || it.already_sent) && it.status !== 'resuelto'),
    [items]
  );

  const visibleItems = activeTab === 'sent' ? sentItems : unsentItems;

  const handleSendOne = async (item) => {
    setSendingId(item.patient_id);
    setStatusBanner(null);
    try {
      const chosenDocId = selectedDoctorMap[item.patient_id] || item.assigned_doctor_id;
      const chosenDoc = staffList.find((s) => String(s.doctor_id) === String(chosenDocId)) || null;
      const targetDocName = chosenDoc?.doctor_name || item.assigned_doctor_name || 'Enfermería a cargo';

      const res = await manualCallerService.escalateUnansweredResolutionCall({
        hospitalId: item.hospital_id || hospitalId,
        patient: {
          patient_id: item.patient_id,
          name: item.patient_name,
          document: item.patient_document,
          phone: item.patient_phone,
          curso_vida: item.curso_vida,
          doctor_id: chosenDoc?.doctor_id || item.assigned_doctor_id,
        },
        sessionId: item.source_session_id,
        vapiCallId: item.vapi_call_id,
        motivoLlamada: cleanMotivoDisplay(item.motivo_llamada),
        failedReason: item.failed_reason,
        assignedDoctorId: chosenDoc?.doctor_id || item.assigned_doctor_id || null,
        assignedDoctorName: targetDocName,
        assignedDoctorRole: chosenDoc?.rol || item.assigned_doctor_role || 'Enfermera',
        sentFromHospitalBy: user?.nombre || user?.name || user?.email || 'Administración PyP',
        sourceChannel: 'call',
      });

      if (res.ok) {
        const nowIso = new Date().toISOString();
        // Actualización optimista inmediata para que salga de "Pendientes" al instante
        setItems((prev) =>
          prev.map((row) =>
            row.patient_id === item.patient_id
              ? {
                  ...row,
                  sent_to_doctor: true,
                  already_sent: true,
                  status: 'pendiente',
                  escalation_id: res.data?.id || row.escalation_id,
                  assigned_doctor_id: chosenDoc?.doctor_id || row.assigned_doctor_id,
                  assigned_doctor_name: targetDocName,
                  assigned_doctor_role: chosenDoc?.rol || row.assigned_doctor_role,
                  sent_from_hospital_at: nowIso,
                }
              : row
          )
        );
        const msg = `${item.patient_name} fue remitido a ${targetDocName} y ya aparece en su panel de Auxiliares de Enfermería.`;
        setStatusBanner({ tone: 'success', text: msg });
        toast({
          title: 'Paciente remitido a Enfermería',
          description: msg,
        });
        await loadList();
      } else {
        const errMsg = res.error || res.reason || 'Error registrando escalamiento.';
        setStatusBanner({ tone: 'error', text: errMsg });
        toast({
          title: 'No se pudo remitir el paciente',
          description: errMsg,
          variant: 'destructive',
        });
      }
    } catch (err) {
      const errMsg = err?.message || 'Error inesperado al remitir paciente.';
      setStatusBanner({ tone: 'error', text: errMsg });
      toast({
        title: 'Error al remitir paciente',
        description: errMsg,
        variant: 'destructive',
      });
    } finally {
      setSendingId(null);
    }
  };

  const handleSendAllPending = async () => {
    if (unsentItems.length === 0) return;
    setSendingBulk(true);
    setStatusBanner(null);
    let sent = 0;
    const total = unsentItems.length;
    try {
      for (const item of unsentItems) {
        const chosenDocId = selectedDoctorMap[item.patient_id] || item.assigned_doctor_id;
        const chosenDoc = staffList.find((s) => String(s.doctor_id) === String(chosenDocId)) || null;
        const targetDocName = chosenDoc?.doctor_name || item.assigned_doctor_name || 'Enfermería a cargo';

        const res = await manualCallerService.escalateUnansweredResolutionCall({
          hospitalId: item.hospital_id || hospitalId,
          patient: {
            patient_id: item.patient_id,
            name: item.patient_name,
            document: item.patient_document,
            phone: item.patient_phone,
            curso_vida: item.curso_vida,
            doctor_id: chosenDoc?.doctor_id || item.assigned_doctor_id,
          },
          sessionId: item.source_session_id,
          vapiCallId: item.vapi_call_id,
          motivoLlamada: cleanMotivoDisplay(item.motivo_llamada),
          failedReason: item.failed_reason,
          assignedDoctorId: chosenDoc?.doctor_id || item.assigned_doctor_id || null,
          assignedDoctorName: targetDocName,
          assignedDoctorRole: chosenDoc?.rol || item.assigned_doctor_role || 'Enfermera',
          sentFromHospitalBy: user?.nombre || user?.name || user?.email || 'Administración PyP',
          sourceChannel: 'call',
        });
        if (res.ok) sent += 1;
      }

      const msg =
        sent > 0
          ? `Se remitieron ${sent} de ${total} paciente(s) al Panel de Auxiliares de Enfermería.`
          : 'No se pudo remitir ningún paciente en este intento.';
      setStatusBanner({ tone: sent > 0 ? 'success' : 'error', text: msg });
      toast({
        title: `Remisión masiva completada (${sent}/${total})`,
        description: msg,
        variant: sent > 0 ? 'default' : 'destructive',
      });
      await loadList();
    } finally {
      setSendingBulk(false);
    }
  };

  return (
    <div
      data-testid="hospital-unanswered-res3280-panel"
      className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-300 dark:border-slate-700 shadow-[0_3px_12px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.45)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-gradient-to-r from-[#1F3A5F] to-[#0F7C8C] text-white flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <PhoneMissed className="w-4 h-4 text-amber-300" />
            <h3 className="text-sm font-black tracking-tight">
              Usuarios Sin Respuesta — Exclusivo Llamadas de Resolución 3280 → Panel de Auxiliares de Enfermería
            </h3>
          </div>
          <p className="text-[11.5px] text-sky-100/90">
            Detecta únicamente pacientes que no contestaron <strong>llamadas de la Resolución 3280</strong> (excluye campañas, SMS, correos y WhatsApp) y los envía al enfermero/a o auxiliar a cargo para llamada directa desde su <strong>computador</strong>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={loadList}
            disabled={loading}
            className="h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white border-white/25 text-xs font-bold gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={sendingBulk || unsentItems.length === 0}
            onClick={handleSendAllPending}
            className="h-8 px-3.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-extrabold gap-1.5 disabled:opacity-50"
          >
            {sendingBulk ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            Enviar pendientes ({unsentItems.length})
          </Button>
        </div>
      </div>

      {/* Pestañas Pendientes por enviar vs Ya remitidos a Enfermería */}
      <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('pending')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
              activeTab === 'pending'
                ? 'bg-[#1F3A5F] text-white shadow-xs'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
            }`}
          >
            Pendientes por enviar ({unsentItems.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sent')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors inline-flex items-center gap-1.5 ${
              activeTab === 'sent'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Remitidos a Enfermería ({sentItems.length})
          </button>
        </div>

        {statusBanner && (
          <div
            className={`px-3 py-1 rounded-lg text-[11px] font-bold ${
              statusBanner.tone === 'success'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-rose-50 text-rose-800 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
            }`}
          >
            {statusBanner.text}
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-[#0F7C8C]" />
          Analizando llamadas no atendidas de Resolución 3280...
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-10 px-6 text-center space-y-1.5">
          <ShieldAlert className="w-8 h-8 mx-auto text-emerald-500" />
          <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
            {activeTab === 'pending'
              ? sentItems.length > 0
                ? `Todos los pacientes sin respuesta (${sentItems.length}) ya fueron remitidos a Enfermería.`
                : 'No hay llamadas de Resolución 3280 sin respuesta pendientes de remisión.'
              : 'Aún no hay pacientes remitidos pendientes de contacto en Enfermería.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                <th className="px-4 py-2.5 text-left font-extrabold">Paciente</th>
                <th className="px-3 py-2.5 text-left font-extrabold">Teléfono</th>
                <th className="px-3 py-2.5 text-left font-extrabold">Motivo Res. 3280 / Intentos</th>
                <th className="px-3 py-2.5 text-left font-extrabold">Responsable de Enfermería</th>
                <th className="px-4 py-2.5 text-right font-extrabold">Estado / Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {visibleItems.slice(0, 25).map((item) => {
                const isSending = sendingId === item.patient_id;
                const currentDocId = selectedDoctorMap[item.patient_id] ?? item.assigned_doctor_id ?? '';
                const isSent = Boolean(item.sent_to_doctor || item.already_sent);
                const isResolved = item.status === 'resuelto';
                const cleanMotivo = cleanMotivoDisplay(item.motivo_llamada);

                return (
                  <tr key={item.patient_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5">
                      <div className="font-bold text-slate-900 dark:text-white">{item.patient_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {item.patient_document ? `CC ${item.patient_document}` : ''}
                        {item.curso_vida ? ` · ${item.curso_vida}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono font-bold text-[#0F7C8C] dark:text-cyan-400 whitespace-nowrap">
                      {item.patient_phone || 'Sin teléfono'}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-700 dark:text-slate-200 max-w-[230px] truncate" title={cleanMotivo}>
                        {cleanMotivo}
                      </div>
                      <div className="text-[10.5px] text-rose-600 dark:text-rose-400 font-bold">
                        {item.failed_reason} · {item.attempt_count} intento(s) · {new Date(item.last_attempt_at).toLocaleDateString('es-CO')}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {staffList.length > 0 ? (
                        <select
                          value={currentDocId}
                          onChange={(e) =>
                            setSelectedDoctorMap((prev) => ({ ...prev, [item.patient_id]: e.target.value }))
                          }
                          className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-100 max-w-[215px]"
                        >
                          {staffList.map((st) => {
                            const cleanName = stripStaffTitlePrefix(st.doctor_name);
                            const cleanRol = normalizeStaffRole(st.rol, cleanName);
                            return (
                              <option key={st.doctor_id} value={st.doctor_id}>
                                {cleanName} ({cleanRol})
                              </option>
                            );
                          })}
                        </select>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1">
                          <UserCheck className="w-3.5 h-3.5 text-[#0F7C8C]" />
                          {item.assigned_doctor_name}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {isResolved ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Contactado
                        </span>
                      ) : isSent ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Enviado
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            disabled={isSending}
                            onClick={() => handleSendOne(item)}
                            className="h-7 px-2.5 rounded-lg text-[10.5px] font-bold bg-sky-100 hover:bg-sky-200 text-[#1F3A5F] border border-sky-200"
                          >
                            {isSending ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Reasignar'}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isSending}
                          onClick={() => handleSendOne(item)}
                          className="h-8 px-3 rounded-lg text-[11px] font-bold gap-1.5 bg-[#1F3A5F] hover:bg-[#162C49] text-white"
                        >
                          {isSending ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          Enviar a Enfermería
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
