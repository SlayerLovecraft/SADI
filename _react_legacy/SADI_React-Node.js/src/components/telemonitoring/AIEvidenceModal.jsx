import React, { useEffect, useRef, useState } from 'react';
import {
  X, PhoneCall, ShieldCheck, Play, Pause
} from 'lucide-react';
import { Button } from '@/components/ui/button';

export const AIEvidenceModal = ({ evidence, onClose, onIntervene }) => {
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const audioRef = useRef(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  if (!evidence) return null;

  const realAudioUrl = evidence.grabacion_audio_url || evidence.audio_url || null;

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setIsPlayingAudio(false);
  };

  const handleToggleRealAudio = () => {
    if (!realAudioUrl) return;
    if (isPlayingAudio) {
      stopAudio();
      return;
    }
    const audio = new Audio(realAudioUrl);
    audioRef.current = audio;
    setIsPlayingAudio(true);
    audio.onended = () => setIsPlayingAudio(false);
    audio.onerror = () => setIsPlayingAudio(false);
    audio.play().catch(() => setIsPlayingAudio(false));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="relative w-full max-w-2xl bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-gray-100 dark:border-slate-800 overflow-hidden my-8">

        {/* Encabezado */}
        <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-blue-800 text-white p-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-white/10 rounded-xl backdrop-blur-md">
                <PhoneCall className="h-6 w-6 text-white" />
              </div>
              <div>
                <span className="text-xs uppercase tracking-wider font-semibold bg-white/20 px-2.5 py-0.5 rounded-full">
                  Evidencia Auditable de Contacto
                </span>
                <h3 className="text-xl font-bold mt-1">Llamada de Agente IA (Res. 3280)</h3>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                stopAudio();
                onClose();
              }}
              className="text-white/80 hover:text-white p-2 rounded-lg hover:bg-white/10 transition-colors"
            >
              <X className="h-6 w-6" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3 mt-4 pt-4 border-t border-white/10 text-xs">
            <div>
              <span className="text-blue-200">Destino:</span>
              <p className="font-semibold text-sm">{evidence.telefono_destino || 'N/A'}</p>
            </div>
            <div>
              <span className="text-blue-200">Duración:</span>
              <p className="font-semibold text-sm">{Number(evidence.duracion_segundos || 0)} segundos</p>
            </div>
            <div>
              <span className="text-blue-200">Fecha y Hora:</span>
              <p className="font-semibold text-sm">
                {evidence.created_at ? new Date(evidence.created_at).toLocaleString('es-CO') : 'Sin fecha'}
              </p>
            </div>
          </div>
        </div>

        {/* Reproductor de Grabación Real (deshabilitado en gris si no existe URL de audio real) */}
        <div className="bg-gray-50 dark:bg-slate-800/60 border-b border-gray-200 dark:border-slate-700 p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              onClick={handleToggleRealAudio}
              disabled={!realAudioUrl}
              size="sm"
              title={!realAudioUrl ? 'Esta llamada no tiene archivo de audio real almacenado' : 'Reproducir grabación real'}
              className={
                !realAudioUrl
                  ? 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-500 cursor-not-allowed'
                  : isPlayingAudio
                    ? 'bg-red-600 hover:bg-red-700 text-white'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
              }
            >
              {isPlayingAudio ? (
                <>
                  <Pause className="h-4 w-4 mr-2" />
                  Detener Audio
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 mr-2" />
                  {realAudioUrl ? 'Reproducir Grabación' : 'Sin Grabación Disponible'}
                </>
              )}
            </Button>
          </div>

          <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            Registro en Base de Datos SADI
          </div>
        </div>

        {/* Contenido / Transcripción */}
        <div className="p-6 max-h-[400px] overflow-y-auto space-y-4">
          <div>
            <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">
              Resumen Clínico Automático
            </h4>
            <div className="bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 rounded-xl p-3.5 text-sm text-blue-900 dark:text-blue-100 leading-relaxed">
              {evidence.resumen_clinico_ia || 'Sin resumen clínico disponible.'}
            </div>
          </div>

          <div>
            <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">
              Transcripción Completa del Diálogo
            </h4>
            <div className="space-y-3">
              {(evidence.transcripcion_dialogo || []).length === 0 ? (
                <p className="text-xs text-slate-400 italic">No se registró diálogo transcrito para esta llamada.</p>
              ) : (
                (evidence.transcripcion_dialogo || []).map((msg, index) => {
                  const isAI = String(msg.speaker || '').includes('IA') || String(msg.speaker || '').includes('SADI');
                  return (
                    <div
                      key={index}
                      className={`flex flex-col ${isAI ? 'items-start' : 'items-end'}`}
                    >
                      <div className="flex items-center gap-1.5 text-xs text-gray-500 mb-1">
                        {isAI ? (
                          <>
                            <div className="h-2 w-2 rounded-full bg-blue-500" />
                            <span className="font-semibold text-blue-700">Agente IA (SADI)</span>
                          </>
                        ) : (
                          <>
                            <span className="font-semibold text-gray-700 dark:text-slate-300">Paciente</span>
                            <div className="h-2 w-2 rounded-full bg-emerald-500" />
                          </>
                        )}
                      </div>
                      <div
                        className={`max-w-[85%] rounded-2xl p-3.5 text-sm leading-relaxed ${
                          isAI
                            ? 'bg-gray-100 dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-tl-none border border-gray-200/80 dark:border-slate-700'
                            : 'bg-blue-600 text-white rounded-tr-none shadow-sm'
                        }`}
                      >
                        {msg.text}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Pie de modal */}
        <div className="bg-gray-50 dark:bg-slate-800/60 p-4 border-t border-gray-200 dark:border-slate-700 flex items-center justify-between">
          <div className="text-xs text-gray-500">
            ID Evidencia: <span className="font-mono">{evidence.id}</span>
          </div>
          <div className="flex gap-2">
            {onIntervene && (
              <Button
                onClick={() => {
                  stopAudio();
                  onClose();
                  onIntervene();
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                Registrar Intervención de Enfermería
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                stopAudio();
                onClose();
              }}
            >
              Cerrar
            </Button>
          </div>
        </div>

      </div>
    </div>
  );
};
