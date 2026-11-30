import React, { useState, useEffect, useRef } from 'react';
import {
  Phone, MessageSquare, Mail, Smartphone, Play, Pause,
  FileText, User, Search, Copy, Check, Headphones,
  ChevronLeft, ChevronRight
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/lib/supabase';
import {
  CHANNEL_AVAILABILITY,
  EMPTY_CHANNEL_COUNTS,
  OPENVOX_PORT_13,
  formatColombiaDateTime,
} from '@/lib/sadiCore';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';

/**
 * Normaliza la transcripción real proveniente de Supabase (`vapi_agent_sessions`)
 * a una lista homogénea de turnos `{ emisor, tiempo, texto }`.
 * Nunca inventa ni fabrica diálogos ficticios.
 */
function parseRealTranscriptTurns(session) {
  if (!session) return [];
  const raw = session.transcripcion_dialogo;
  if (Array.isArray(raw)) {
    return raw
      .map((item, idx) => ({
        emisor: item?.emisor || item?.speaker || item?.role || `Turno ${idx + 1}`,
        tiempo: item?.tiempo || item?.time || '',
        texto: String(item?.texto || item?.text || item?.message || '').trim(),
      }))
      .filter((t) => t.texto.length > 0);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parseRealTranscriptTurns({ transcripcion_dialogo: parsed });
      }
    } catch { /* texto plano */ }
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = line.match(/^([^:]{2,30}):\s*(.+)$/);
        if (match) {
          return { emisor: match[1].trim(), tiempo: '', texto: match[2].trim() };
        }
        return { emisor: 'Registro', tiempo: '', texto: line };
      });
  }
  return [];
}

function formatDurationSeconds(sec) {
  const total = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

export default function StaffPatientInteractionsTable({
  patients = [],
  staff = null,
  emptyMessage = "No se encontraron pacientes para este personal.",
  totalCount = null,
  page = 1,
  pageSize = 25,
  onPageChange = null,
  searchTerm: controlledSearch = null,
  onSearchChange = null,
  loading = false,
}) {
  const [selectedTranscript, setSelectedTranscript] = useState(null);
  const [activeAudioPatient, setActiveAudioPatient] = useState(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [internalSearchTerm, setInternalSearchTerm] = useState('');
  const [realSessionsByPatient, setRealSessionsByPatient] = useState({});
  const audioRef = useRef(null);

  const isServerControlled = typeof onSearchChange === 'function' && typeof onPageChange === 'function';
  const searchTerm = isServerControlled ? (controlledSearch ?? '') : internalSearchTerm;
  const staffName = staff?.nombre || 'Enfermera Asistencial';

  // Consultar sesiones REALES de Vapi en Supabase para los pacientes visibles (cero diálogos de cartón)
  useEffect(() => {
    let active = true;
    const ids = (patients || [])
      .map((p) => p?.patient_id || p?.id)
      .filter(Boolean);

    if (ids.length === 0) {
      setRealSessionsByPatient({});
      return () => { active = false; };
    }

    (async () => {
      try {
        const { data, error } = await supabase
          .from('vapi_agent_sessions')
          .select('id, patient_id, created_at, duracion_segundos, resultado_llamada, resumen_clinico_ia, transcripcion_dialogo, grabacion_audio_url, telefono_destino')
          .in('patient_id', ids.slice(0, 100))
          .order('created_at', { ascending: false })
          .limit(300);

        if (!active || error || !Array.isArray(data)) return;

        const map = {};
        for (const row of data) {
          const pid = row.patient_id;
          if (!pid) continue;
          if (!map[pid]) {
            map[pid] = { count: 0, latest: row, latestWithTranscript: null, latestWithAudio: null };
          }
          map[pid].count += 1;
          const hasTrans = parseRealTranscriptTurns(row).length > 0 || Boolean(String(row.resumen_clinico_ia || '').trim());
          if (hasTrans && !map[pid].latestWithTranscript) {
            map[pid].latestWithTranscript = row;
          }
          if (row.grabacion_audio_url && !map[pid].latestWithAudio) {
            map[pid].latestWithAudio = row;
          }
        }
        setRealSessionsByPatient(map);
      } catch {
        /* mantener estado vacío si falla consulta */
      }
    })();

    return () => { active = false; };
  }, [patients]);

  // Reproducción exclusiva de grabaciones REALES (sin window.speechSynthesis)
  const stopCurrentAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setIsPlayingAudio(false);
    setActiveAudioPatient(null);
  };

  const handleToggleAudio = (patient, audioUrl) => {
    if (!audioUrl) return;
    if (activeAudioPatient?.id === patient.id && isPlayingAudio) {
      stopCurrentAudio();
      return;
    }

    stopCurrentAudio();
    const audio = new Audio(audioUrl);
    audioRef.current = audio;
    setActiveAudioPatient(patient);
    setIsPlayingAudio(true);

    audio.onended = () => {
      setIsPlayingAudio(false);
      setActiveAudioPatient(null);
    };
    audio.onerror = () => {
      setIsPlayingAudio(false);
      setActiveAudioPatient(null);
    };
    audio.play().catch(() => {
      setIsPlayingAudio(false);
      setActiveAudioPatient(null);
    });
  };

  useEffect(() => () => stopCurrentAudio(), []);

  const handleCopyTranscript = (text) => {
    navigator.clipboard.writeText(text);
    setCopiedTranscript(true);
    setTimeout(() => setCopiedTranscript(false), 2000);
  };

  const filteredPatients = isServerControlled
    ? patients
    : patients.filter(p => {
        if (!searchTerm.trim()) return true;
        const term = searchTerm.toLowerCase();
        return (
          (p.nombre || '').toLowerCase().includes(term) ||
          (p.cc || '').includes(term) ||
          (p.telefono || '').includes(term)
        );
      });
  const displayTotal = isServerControlled && totalCount !== null ? Number(totalCount) : filteredPatients.length;
  const totalPages = Math.max(1, Math.ceil(displayTotal / Math.max(1, Number(pageSize) || 25)));

  return (
    <div className="w-full space-y-3">
      {/* Barra de Filtro Rápido */}
      <div className="flex items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-2xs">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-gray-400 dark:text-slate-500" />
          <input
            type="text"
            placeholder="Buscar paciente por nombre o documento..."
            value={searchTerm}
            onChange={(e) => (isServerControlled ? onSearchChange(e.target.value) : setInternalSearchTerm(e.target.value))}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
          />
        </div>
        <div className="text-xs font-bold text-gray-500 dark:text-slate-400">
          Total: <span className="text-blue-600 dark:text-blue-400 font-black">{displayTotal.toLocaleString('es-CO')}</span> pacientes
        </div>
      </div>

      {/* TABLA PRINCIPAL DE LLAMADAS Y MENSAJES REALES */}
      <div className="overflow-x-auto rounded-2xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
        <table className="w-full text-left text-xs border-collapse">
          <thead className="bg-slate-900 dark:bg-slate-950 text-white font-bold text-[11px] tracking-wider uppercase border-b dark:border-slate-800">
            <tr>
              <th className="p-3.5 whitespace-nowrap">Nombre del Paciente</th>
              <th className="p-3.5 whitespace-nowrap">Curso de Vida</th>
              <th className="p-3.5 whitespace-nowrap">Grupos de Riesgo</th>
              <th className="p-3.5 whitespace-nowrap">Mensajes Enviados (SMS · E-mail · WhatsApp)</th>
              <th className="p-3.5 text-center whitespace-nowrap">Llamadas Realizadas</th>
              <th className="p-3.5 text-center whitespace-nowrap">Grabaciones de Audio</th>
              <th className="p-3.5 text-center whitespace-nowrap">Transcripciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {filteredPatients.length === 0 ? (
              <tr>
                <td colSpan={7} className="text-center py-12 text-gray-400 dark:text-slate-500">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <User className="w-8 h-8 text-gray-300 dark:text-slate-600" />
                    <p className="text-xs font-semibold">{emptyMessage}</p>
                  </div>
                </td>
              </tr>
            ) : (
              filteredPatients.map((patient) => {
                const pid = patient.patient_id || patient.id;
                const sessionBundle = realSessionsByPatient[pid] || null;
                const conteo = patient.conteo_canales || EMPTY_CHANNEL_COUNTS();
                const realCallCount = Math.max(Number(conteo.call || 0), Number(sessionBundle?.count || 0));

                const realAudioUrl = sessionBundle?.latestWithAudio?.grabacion_audio_url || null;
                const realTranscriptSession = sessionBundle?.latestWithTranscript || null;
                const realTurns = parseRealTranscriptTurns(realTranscriptSession);
                const hasRealTranscript = Boolean(
                  realTranscriptSession && (realTurns.length > 0 || String(realTranscriptSession.resumen_clinico_ia || '').trim())
                );
                const isPlayingThis = (activeAudioPatient?.id === patient.id) && isPlayingAudio;
                const waUnavailable = !CHANNEL_AVAILABILITY.whatsapp && Number(conteo.whatsapp || 0) === 0;

                return (
                  <tr key={pid} className="hover:bg-blue-50/40 dark:hover:bg-slate-800/50 transition-colors">

                    {/* 1. Nombre del Paciente */}
                    <td className="p-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 flex items-center justify-center font-bold text-xs shrink-0">
                          {patient.nombre ? patient.nombre.charAt(0).toUpperCase() : 'P'}
                        </div>
                        <div>
                          <div className="font-bold text-gray-900 dark:text-white text-xs flex items-center gap-1.5">
                            {patient.nombre}
                          </div>
                          <div className="text-[10px] text-gray-500 dark:text-slate-400 font-mono">
                            CC: {patient.cc || patient.cedula || 'N/A'} {patient.telefono ? `· ${patient.telefono}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* 2. Curso de Vida */}
                    <td className="p-3.5 whitespace-nowrap">
                      <CursoVidaBadge patient={patient} />
                    </td>

                    {/* 3. Grupos de Riesgo Clínicos Reales */}
                    <td className="p-3.5 max-w-[230px]">
                      <GruposRiesgoBadges patient={patient} maxVisible={2} />
                    </td>

                    {/* 4. Mensajes Enviados Reales */}
                    <td className="p-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {/* SMS */}
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                          <Smartphone className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                          <span>{conteo.sms || 0} SMS</span>
                        </span>

                        {/* E-mail */}
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                          <Mail className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                          <span>{conteo.email || 0} E-mails</span>
                        </span>

                        {/* WhatsApp (gris si canal aún no está disponible) */}
                        <span
                          title={waUnavailable ? 'Canal WhatsApp aún no disponible' : 'Mensajes WhatsApp'}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                            waUnavailable
                              ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-700'
                              : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                          }`}
                        >
                          <MessageSquare className={`w-3 h-3 ${waUnavailable ? 'text-slate-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
                          <span>{waUnavailable ? 'WhatsApp N/D' : `${conteo.whatsapp || 0} WhatsApp`}</span>
                        </span>
                      </div>
                    </td>

                    {/* 5. Llamadas Realizadas */}
                    <td className="p-3.5 text-center whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-[11px] font-bold ${
                        realCallCount > 0
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                      }`}>
                        <Phone className={`w-3.5 h-3.5 ${realCallCount > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'}`} />
                        <span>{realCallCount} Llamadas</span>
                      </span>
                    </td>

                    {/* 6. Grabaciones de Audio Reales (gris deshabilitado si no existe grabación real) */}
                    <td className="p-3.5 text-center whitespace-nowrap">
                      {realAudioUrl ? (
                        <button
                          type="button"
                          onClick={() => handleToggleAudio(patient, realAudioUrl)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all shadow-xs ${
                            isPlayingThis
                              ? 'bg-red-600 text-white animate-pulse shadow-md shadow-red-200 dark:shadow-none'
                              : 'bg-emerald-600 hover:bg-emerald-700 text-white hover:shadow-md'
                          }`}
                          title="Reproducir grabación real de la llamada del Agente IA"
                        >
                          {isPlayingThis ? (
                            <>
                              <Pause className="w-3.5 h-3.5" />
                              <span>Detener Audio</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" />
                              <span>Reproducir Audio</span>
                            </>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled
                          title="No existe grabación de audio real registrada para este paciente"
                          className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500 font-semibold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-not-allowed opacity-70"
                        >
                          Sin grabación
                        </button>
                      )}
                    </td>

                    {/* 7. Transcripciones Reales (gris deshabilitado si no existe llamada con transcripción real) */}
                    <td className="p-3.5 text-center whitespace-nowrap">
                      {hasRealTranscript ? (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTranscript({
                              patient,
                              data: {
                                fechaHora: formatColombiaDateTime(realTranscriptSession.created_at),
                                duracion: formatDurationSeconds(realTranscriptSession.duracion_segundos),
                                resultado: realTranscriptSession.resultado_llamada || 'Registrada',
                                resumen: realTranscriptSession.resumen_clinico_ia || 'Llamada registrada en SADI.',
                                dialogo: realTurns,
                              },
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white border border-transparent dark:border-slate-700 transition-all shadow-xs hover:shadow-md"
                          title="Ver transcripción real registrada en Supabase"
                        >
                          <FileText className="w-3.5 h-3.5 text-blue-400" />
                          <span>Ver Transcripción</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled
                          title="Este paciente aún no tiene transcripción real registrada"
                          className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500 font-semibold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-not-allowed opacity-70"
                        >
                          Sin transcripción
                        </button>
                      )}
                    </td>

                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {isServerControlled && displayTotal > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-2 py-1 text-xs text-slate-500 dark:text-slate-400">
          <div>
            Mostrando{' '}
            <span className="font-bold text-slate-900 dark:text-white">
              {((page - 1) * pageSize + 1).toLocaleString('es-CO')}
            </span>
            {' – '}
            <span className="font-bold text-slate-900 dark:text-white">
              {Math.min(page * pageSize, displayTotal).toLocaleString('es-CO')}
            </span>
            {' de '}
            <span className="font-bold text-blue-600 dark:text-blue-400">
              {displayTotal.toLocaleString('es-CO')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onPageChange(Math.max(1, page - 1))}
              disabled={page <= 1 || loading}
              className="h-7 px-2.5 text-xs bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700"
            >
              <ChevronLeft className="h-3.5 w-3.5 mr-1" />
              Anterior
            </Button>
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              Pág. {page.toLocaleString('es-CO')} / {totalPages.toLocaleString('es-CO')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              disabled={page >= totalPages || loading}
              className="h-7 px-2.5 text-xs bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700"
            >
              Siguiente
              <ChevronRight className="h-3.5 w-3.5 ml-1" />
            </Button>
          </div>
        </div>
      )}

      {/* REPRODUCTOR FLOTANTE ACTIVO (SOLO GRABACIÓN REAL) */}
      {isPlayingAudio && activeAudioPatient && (
        <div className="bg-slate-950 text-white p-3.5 rounded-2xl flex items-center justify-between shadow-lg border border-slate-800 animate-in fade-in slide-in-from-bottom duration-200">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-red-600 flex items-center justify-center animate-pulse">
              <Headphones className="w-4 h-4 text-white" />
            </div>
            <div>
              <span className="text-[10px] text-gray-400 font-bold uppercase block">
                Reproduciendo Grabación Real · GSM {OPENVOX_PORT_13.label}
              </span>
              <p className="text-xs font-bold text-gray-100">
                Llamada con: {activeAudioPatient.nombre} · Coordinada por: {staffName}
              </p>
            </div>
          </div>

          <Button
            size="sm"
            onClick={stopCurrentAudio}
            className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs h-7 px-2.5 rounded-lg"
          >
            Detener
          </Button>
        </div>
      )}

      {/* MODAL: VISOR DE TRANSCRIPCIÓN REAL DE LLAMADA */}
      <Dialog open={!!selectedTranscript} onOpenChange={() => setSelectedTranscript(null)}>
        <DialogContent className="max-w-2xl bg-white dark:bg-slate-900 rounded-3xl p-6 max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center">
                  <FileText className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <DialogTitle className="text-base font-black text-gray-900 dark:text-white">
                    Transcripción Real de Llamada Asistencial
                  </DialogTitle>
                  <DialogDescription className="text-xs text-gray-500 dark:text-slate-400">
                    Registro real en Supabase para <strong>{selectedTranscript?.patient?.nombre}</strong>
                  </DialogDescription>
                </div>
              </div>
            </div>
          </DialogHeader>

          {selectedTranscript && (
            <div className="mt-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 dark:bg-slate-800/70 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <CursoVidaBadge patient={selectedTranscript.patient} />
                <GruposRiesgoBadges patient={selectedTranscript.patient} maxVisible={4} />
              </div>

              <div className="grid grid-cols-3 gap-2 bg-slate-50 dark:bg-slate-800/70 p-3 rounded-2xl border border-slate-200 dark:border-slate-700">
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block">FECHA Y HORA</span>
                  <span className="font-bold text-gray-800 dark:text-slate-100">{selectedTranscript.data.fechaHora}</span>
                </div>
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block">DURACIÓN</span>
                  <span className="font-bold text-blue-700 dark:text-blue-400">{selectedTranscript.data.duracion}</span>
                </div>
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block">ENFERMERA A CARGO</span>
                  <span className="font-bold text-emerald-800 dark:text-emerald-400 truncate block">{staffName}</span>
                </div>
              </div>

              <div className="bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 p-3 rounded-2xl">
                <span className="text-[10px] font-black uppercase text-blue-800 dark:text-blue-300 block mb-1">
                  Resumen de la Interacción:
                </span>
                <p className="text-xs text-blue-950 dark:text-slate-200 font-medium leading-relaxed">
                  {selectedTranscript.data.resumen}
                </p>
              </div>

              {selectedTranscript.data.dialogo.length > 0 && (
                <div className="space-y-2.5 bg-slate-900 dark:bg-slate-950 text-slate-100 p-4 rounded-2xl max-h-72 overflow-y-auto font-mono text-[11px] border border-transparent dark:border-slate-800">
                  <div className="text-[10px] text-slate-400 font-bold pb-2 border-b border-slate-800 flex items-center justify-between">
                    <span>LOG AUDITABLE DE DIÁLOGO REAL</span>
                    <span>CANAL: GSM {OPENVOX_PORT_13.label.toUpperCase()}</span>
                  </div>

                  {selectedTranscript.data.dialogo.map((d, dIdx) => {
                    const isAgent = /agente|sadi|assistant|bot/i.test(d.emisor || '');
                    return (
                      <div
                        key={dIdx}
                        className={`p-2 rounded-xl ${
                          isAgent ? 'bg-slate-800/80 border-l-3 border-blue-500' : 'bg-slate-800/40 border-l-3 border-emerald-500'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] mb-1">
                          <span className={`font-bold ${isAgent ? 'text-blue-400' : 'text-emerald-400'}`}>
                            {d.emisor}
                          </span>
                          {d.tiempo && <span className="text-slate-400">{d.tiempo}</span>}
                        </div>
                        <p className="text-slate-200 leading-relaxed font-sans text-xs">
                          {d.texto}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-gray-200 dark:border-slate-800">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const fullText = selectedTranscript.data.dialogo.length > 0
                      ? selectedTranscript.data.dialogo.map(d => `${d.tiempo ? `[${d.tiempo}] ` : ''}${d.emisor}: ${d.texto}`).join('\n')
                      : selectedTranscript.data.resumen;
                    handleCopyTranscript(fullText);
                  }}
                  className="text-xs font-bold gap-1.5 bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                >
                  {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedTranscript ? '¡Copiado!' : 'Copiar Transcripción'}</span>
                </Button>

                <Button
                  onClick={() => setSelectedTranscript(null)}
                  className="bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white text-xs font-bold"
                >
                  Cerrar
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
