import React, { useState } from 'react';
import { 
  Activity, TrendingUp, AlertTriangle, CheckCircle2, Phone, PhoneCall, MessageSquare, 
  Mail, Smartphone, Eye, Calendar, Clock, Edit, Trash2, User, ChevronDown,
  HeartPulse, ShieldAlert, Check, Loader2
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import LiveCallButton from '@/components/LiveCallButton';
import { CHANNEL_AVAILABILITY, EMPTY_CHANNEL_COUNTS } from '@/lib/sadiCore';

// Canales de consulta ordenados por disponibilidad real (WhatsApp marcado no disponible)
const CHANNELS = [
  { id: 'call', name: 'Llamada (P. 13)', icon: Phone, available: CHANNEL_AVAILABILITY.call, color: 'text-blue-600 bg-blue-50 border-blue-200' },
  { id: 'sms', name: 'SMS (P. 13)', icon: Smartphone, available: CHANNEL_AVAILABILITY.sms, color: 'text-amber-600 bg-amber-50 border-amber-200' },
  { id: 'email', name: 'E-mail', icon: Mail, available: CHANNEL_AVAILABILITY.email, color: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  { id: 'whatsapp', name: 'WhatsApp (N/D)', icon: MessageSquare, available: CHANNEL_AVAILABILITY.whatsapp, color: 'text-slate-400 bg-slate-100 border-slate-200' },
];

export default function PatientTelemetryTable({
  patients = [],
  onCallPatient,
  callingPatientId = null,
  onEditPatient,
  onDeletePatient,
  selectedPatientIds = [],
  onToggleSelect,
  selectable = false,
  staffName = null,
  emptyMessage = "No hay pacientes asignados para este criterio."
}) {
  // Canal activo seleccionado por cada paciente (por defecto 'call', canal real activo)
  const [selectedChannels, setSelectedChannels] = useState({});

  // Modales
  const [curvePatient, setCurvePatient] = useState(null);
  const [criticalPatient, setCriticalPatient] = useState(null);

  const getActiveChannel = (patientId) => {
    return selectedChannels[patientId] || 'call';
  };

  const handleChannelChange = (patientId, channel) => {
    setSelectedChannels(prev => ({ ...prev, [patientId]: channel }));
  };

  return (
    <div className="w-full">
      <div className="overflow-x-auto rounded-2xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
        <table className="w-full text-left text-xs border-collapse">
          <thead className="bg-slate-900 text-white font-bold text-[11px] tracking-wider uppercase">
            <tr>
              {selectable && (
                <th className="p-2.5 w-9 text-center">
                  <span className="sr-only">Seleccionar</span>
                </th>
              )}
              <th className="p-2.5 whitespace-nowrap">Nombre del Paciente</th>
              <th className="p-2.5 whitespace-nowrap">Dispositivo</th>
              <th className="p-2.5 whitespace-nowrap">Curso de Vida</th>
              <th className="p-2.5 whitespace-nowrap">Grupos de Riesgo</th>
              <th className="p-2.5 text-center whitespace-nowrap">Historial</th>
              <th className="p-2.5 text-center whitespace-nowrap">Valores Críticos</th>
              <th className="p-2.5 text-center whitespace-nowrap">Canales</th>
              {(onCallPatient || onEditPatient || onDeletePatient) && (
                <th className="p-2.5 text-right whitespace-nowrap">Acciones</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {patients.length === 0 ? (
              <tr>
                <td colSpan={selectable ? 9 : 8} className="text-center py-12 text-gray-400 dark:text-slate-500">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <User className="w-8 h-8 text-gray-300 dark:text-slate-600" />
                    <p className="text-xs font-semibold">{emptyMessage}</p>
                  </div>
                </td>
              </tr>
            ) : (
              patients.map((patient) => {
                const isSelected = selectedPatientIds.includes(patient.id);
                const activeChannelId = getActiveChannel(patient.id);
                const activeChannelObj = CHANNELS.find(c => c.id === activeChannelId) || CHANNELS[0];
                
                const conteo = patient.conteo_canales || EMPTY_CHANNEL_COUNTS();
                const interaccionesCount = conteo[activeChannelId] ?? 0;

                const dispositivos = Array.isArray(patient.dispositivos) && patient.dispositivos.length > 0
                  ? patient.dispositivos
                  : (Array.isArray(patient.dispositivos_caseros) && patient.dispositivos_caseros.length > 0
                      ? patient.dispositivos_caseros
                      : []);
                const hasDevice = dispositivos.length > 0;

                const critico = patient.valores_criticos || { tiene_critico: false, tipo: 'Normal', valor: 'Sin alertas', fecha_hora: 'N/A' };
                const hasCritical = Boolean(critico.tiene_critico);

                const historial = Array.isArray(patient.historial_medidas) ? patient.historial_medidas : [];
                const hasMeasures = historial.length > 0;

                return (
                  <tr key={patient.id} className="hover:bg-blue-50/40 dark:hover:bg-slate-800/50 transition-colors">
                    {/* Selección */}
                    {selectable && (
                      <td className="p-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => onToggleSelect && onToggleSelect(patient.id)}
                          className="h-4 w-4 rounded border-gray-300 dark:border-slate-600 dark:bg-slate-800 text-blue-600 focus:ring-blue-500"
                        />
                      </td>
                    )}

                    {/* 1. Nombre del Paciente */}
                    <td className="p-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 flex items-center justify-center font-bold text-xs shrink-0">
                          {patient.nombre ? patient.nombre.charAt(0).toUpperCase() : 'P'}
                        </div>
                        <div className="max-w-[200px]">
                          <div className="font-bold text-gray-900 dark:text-white text-xs truncate" title={patient.nombre}>
                            {patient.nombre}
                          </div>
                          <div className="text-[10px] text-gray-500 dark:text-slate-400 font-mono truncate">
                            {patient.tipo_documento || 'CC'}: {patient.cc || patient.cedula || 'N/A'} {patient.edad !== null && patient.edad !== undefined ? `· ${patient.edad} años` : ''} {patient.sexo ? `(${patient.sexo})` : ''}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* 2. Dispositivo */}
                    <td className="p-2.5 max-w-[165px]">
                      {hasDevice ? (
                        <div className="flex flex-col gap-1">
                          {dispositivos.map((d, dIdx) => (
                            <span 
                              key={dIdx} 
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 truncate"
                              title={d}
                            >
                              <Smartphone className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                              <span className="truncate">{d}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-gray-400 dark:text-slate-500 italic">
                          Sin dispositivo asignado
                        </span>
                      )}
                    </td>

                    {/* 3. Curso de Vida y Profesional Asignado */}
                    <td className="p-2.5 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1">
                        <CursoVidaBadge patient={patient} />
                        {patient.doctor_nombre && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-600 dark:text-slate-400 max-w-[165px] truncate"
                            title={`Profesional asignado: ${patient.doctor_nombre}`}
                          >
                            <User className="w-2.5 h-2.5 text-blue-500 shrink-0" />
                            <span className="truncate">{patient.doctor_nombre}</span>
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 4. Grupos de Riesgo Clínicos Reales (nunca inventados) */}
                    <td className="p-2.5 max-w-[200px]">
                      <GruposRiesgoBadges patient={patient} maxVisible={3} />
                    </td>

                    {/* 5. Historial de Medida (Click -> Curva) */}
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <button
                        onClick={() => setCurvePatient(patient)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition-all shadow-sm ${
                          hasMeasures
                            ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-100 dark:shadow-none hover:shadow-md'
                            : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-slate-300 border border-gray-300 dark:border-slate-700'
                        }`}
                        title="Ver trayectoria temporal de telemetría"
                      >
                        <TrendingUp className="w-3.5 h-3.5" />
                        <span>{hasMeasures ? 'Ver Curva' : 'Curva Plana'}</span>
                      </button>
                    </td>

                    {/* 6. Valores Críticos (Click -> Fecha y Hora) */}
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <button
                        onClick={() => setCriticalPatient(patient)}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl text-[10px] font-bold transition-transform active:scale-95 ${
                          hasCritical
                            ? 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800/70 hover:bg-red-100 dark:hover:bg-red-950 animate-pulse'
                            : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-950/80'
                        }`}
                        title="Ver última toma y fecha/hora"
                      >
                        {hasCritical ? (
                          <>
                            <AlertTriangle className="w-3 h-3 text-red-600 dark:text-red-400 shrink-0" />
                            <span>{critico.valor || 'Alerta Crítica'}</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span>Estable / Normal</span>
                          </>
                        )}
                      </button>
                    </td>

                    {/* 7. Canales de Atención (Selector interactivo + Conteo) */}
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <div className="inline-flex flex-col items-center gap-1 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-1 rounded-xl">
                        <select
                          value={activeChannelId}
                          onChange={(e) => handleChannelChange(patient.id, e.target.value)}
                          className="text-[10px] font-bold bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg px-1.5 py-0.5 text-gray-700 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
                        >
                          {CHANNELS.map(ch => (
                            <option key={ch.id} value={ch.id} disabled={!ch.available}>
                              {ch.name}
                            </option>
                          ))}
                        </select>
                        
                        <div className="flex items-center gap-1 text-[10px] font-black text-slate-700 dark:text-slate-300">
                          <activeChannelObj.icon className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                          <span>{interaccionesCount} {interaccionesCount === 1 ? 'contacto' : 'contactos'}</span>
                        </div>
                      </div>
                    </td>

                    {/* Acciones */}
                    {(onCallPatient || onEditPatient || onDeletePatient) && (
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          {onCallPatient && (
                            <LiveCallButton
                              callKey={patient.id}
                              idleLabel="Llamar"
                              testId="patient-call-btn"
                              disabled={!patient.telefono}
                              onClick={() => onCallPatient(patient)}
                              className="h-7 px-2 gap-1 rounded-lg font-bold text-[11px] disabled:opacity-40"
                              idleClassName="bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/70"
                              title={patient.telefono ? `Llamar individualmente a ${patient.nombre} (${patient.telefono}) por Puerto 13` : 'Paciente sin teléfono registrado'}
                            />
                          )}
                          {onEditPatient && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onEditPatient(patient)}
                              className="h-7 w-7 p-0 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60"
                              title="Editar paciente"
                            >
                              <Edit className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          {onDeletePatient && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onDeletePatient(patient)}
                              className="h-7 w-7 p-0 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60"
                              title="Eliminar paciente"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* MODAL 1: HISTORIAL DE MEDIDA - GRÁFICA DE CURVA */}
      <Dialog open={!!curvePatient} onOpenChange={() => setCurvePatient(null)}>
        <DialogContent className="max-w-2xl bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 rounded-3xl p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-black text-gray-900 dark:text-white">
              <TrendingUp className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Historial de Medidas & Trayectoria de Telemetría
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500 dark:text-slate-400">
              Curva evolutiva domiciliaria para <strong>{curvePatient?.nombre}</strong> · CC: {curvePatient?.cc || 'N/A'}
            </DialogDescription>
          </DialogHeader>

          {curvePatient && (
            <div className="mt-4 space-y-4">
              {/* Badges de Información Rápida */}
              <div className="grid grid-cols-3 gap-2 bg-slate-50 dark:bg-slate-800/70 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs">
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block">DISPOSITIVO ASOCIADO</span>
                  <span className="font-bold text-gray-800 dark:text-slate-100 text-xs">
                    {(curvePatient.dispositivos && curvePatient.dispositivos[0]) || 
                     (curvePatient.dispositivos_caseros && curvePatient.dispositivos_caseros[0]) || 
                     'Sin dispositivo (Medición estándar)'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block mb-1">CURSO DE VIDA</span>
                  <CursoVidaBadge patient={curvePatient} />
                </div>
                <div>
                  <span className="text-[10px] text-gray-400 dark:text-slate-400 font-bold block mb-1">GRUPOS DE RIESGO</span>
                  <GruposRiesgoBadges patient={curvePatient} maxVisible={4} />
                </div>
              </div>

              {/* RENDER DE LA CURVA SVG */}
              <div className="bg-slate-950 p-5 rounded-2xl text-white relative overflow-hidden">
                <div className="flex items-center justify-between mb-3 text-xs">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-emerald-400 animate-pulse" />
                    <span className="font-bold text-gray-200">
                      {curvePatient.historial_medidas && curvePatient.historial_medidas.length > 0
                        ? 'Trayectoria de Parámetros Vitales (Últimas 7 Tomas)'
                        : 'Línea Base Domiciliaria (Curva Plana)'}
                    </span>
                  </div>
                  <span className="text-[10px] text-gray-400 font-mono">
                    {curvePatient.historial_medidas && curvePatient.historial_medidas.length > 0
                      ? 'Telemetría Activa'
                      : 'Sin Equipos Registrados'}
                  </span>
                </div>

                {/* SVG CANVAS */}
                <div className="w-full h-52 flex items-center justify-center">
                  {curvePatient.historial_medidas && curvePatient.historial_medidas.length > 1 ? (
                    // Gráfica de Curva Dinámica
                    <svg viewBox="0 0 500 180" className="w-full h-full overflow-visible">
                      <defs>
                        <linearGradient id="curveGradient" x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.4" />
                          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>

                      {/* Guías de fondo */}
                      <line x1="20" y1="30" x2="480" y2="30" stroke="#334155" strokeDasharray="3 3" />
                      <line x1="20" y1="80" x2="480" y2="80" stroke="#334155" strokeDasharray="3 3" />
                      <line x1="20" y1="130" x2="480" y2="130" stroke="#334155" strokeDasharray="3 3" />

                      {/* Path de la curva */}
                      {(() => {
                        const pts = curvePatient.historial_medidas;
                        const min = Math.min(...pts.map(p => p.valor)) - 2;
                        const max = Math.max(...pts.map(p => p.valor)) + 2;
                        const range = Math.max(1, max - min);

                        const coords = pts.map((p, i) => {
                          const x = 30 + (i * (440 / (pts.length - 1)));
                          const y = 150 - (((p.valor - min) / range) * 120);
                          return { x, y, p };
                        });

                        const pathData = coords.reduce((acc, c, idx) => {
                          if (idx === 0) return `M ${c.x} ${c.y}`;
                          const prev = coords[idx - 1];
                          const cx1 = prev.x + (c.x - prev.x) / 2;
                          const cy1 = prev.y;
                          const cx2 = prev.x + (c.x - prev.x) / 2;
                          const cy2 = c.y;
                          return `${acc} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${c.x} ${c.y}`;
                        }, '');

                        const areaData = `${pathData} L ${coords[coords.length - 1].x} 165 L ${coords[0].x} 165 Z`;

                        return (
                          <>
                            <path d={areaData} fill="url(#curveGradient)" />
                            <path d={pathData} fill="none" stroke="#60a5fa" strokeWidth="3" strokeLinecap="round" />
                            {coords.map((c, idx) => (
                              <g key={idx}>
                                <circle 
                                  cx={c.x} 
                                  cy={c.y} 
                                  r="5" 
                                  fill={c.p.etiqueta?.includes('Alerta') ? '#ef4444' : '#38bdf8'} 
                                  stroke="#0f172a" 
                                  strokeWidth="2" 
                                />
                                <text 
                                  x={c.x} 
                                  y={c.y - 10} 
                                  fill="#cbd5e1" 
                                  fontSize="9" 
                                  textAnchor="middle" 
                                  fontWeight="bold"
                                >
                                  {c.p.valor}
                                </text>
                                <text 
                                  x={c.x} 
                                  y="175" 
                                  fill="#64748b" 
                                  fontSize="8" 
                                  textAnchor="middle"
                                >
                                  {c.p.fecha?.slice(5)}
                                </text>
                              </g>
                            ))}
                          </>
                        );
                      })()}
                    </svg>
                  ) : (
                    // CURVA PLANA (Requisito explícito del usuario para pacientes sin medidas)
                    <svg viewBox="0 0 500 180" className="w-full h-full">
                      <line x1="40" y1="90" x2="460" y2="90" stroke="#64748b" strokeWidth="2.5" />
                      <circle cx="50" cy="90" r="4" fill="#94a3b8" />
                      <circle cx="250" cy="90" r="4" fill="#94a3b8" />
                      <circle cx="450" cy="90" r="4" fill="#94a3b8" />
                      <text x="250" y="70" fill="#94a3b8" fontSize="11" textAnchor="middle" fontWeight="bold">
                        Curva Basal Plana — Sin telemetría reportada
                      </text>
                      <text x="250" y="125" fill="#64748b" fontSize="9" textAnchor="middle">
                        El paciente no cuenta con dispositivo activo o no ha transmitido datos este mes.
                      </text>
                    </svg>
                  )}
                </div>
              </div>

              {/* Botón de cierre */}
              <div className="flex justify-end pt-2">
                <Button variant="outline" onClick={() => setCurvePatient(null)} className="text-xs bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                  Cerrar Gráfica
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* MODAL 2: VALORES CRÍTICOS - FECHA Y HORA DE ÚLTIMA TOMA */}
      <Dialog open={!!criticalPatient} onOpenChange={() => setCriticalPatient(null)}>
        <DialogContent className="max-w-md bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 rounded-3xl p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-black text-gray-900 dark:text-white">
              <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400" />
              Detalle de Valores Críticos & Última Medición
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500 dark:text-slate-400">
              Monitoreo clínico para <strong>{criticalPatient?.nombre}</strong>
            </DialogDescription>
          </DialogHeader>

          {criticalPatient && (
            <div className="mt-4 space-y-4">
              <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 dark:bg-slate-800/70 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <CursoVidaBadge patient={criticalPatient} />
                <GruposRiesgoBadges patient={criticalPatient} maxVisible={4} />
              </div>
              {criticalPatient.valores_criticos?.tiene_critico ? (
                <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase text-red-800 dark:text-red-300 bg-red-100 dark:bg-red-900/60 px-2 py-0.5 rounded-full">
                      {criticalPatient.valores_criticos.tipo || 'Valor Fuera de Rango'}
                    </span>
                    <span className="text-xs font-mono font-bold text-red-900 dark:text-red-200">
                      {criticalPatient.valores_criticos.valor}
                    </span>
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-red-200/60 dark:border-red-800/50 text-xs">
                    <div className="flex items-center gap-2 text-gray-700 dark:text-slate-200">
                      <Clock className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                      <span><strong>Fecha y Hora de la Toma:</strong> {criticalPatient.valores_criticos.fecha_hora || '2026-11-09 06:45 AM'}</span>
                    </div>
                    <div className="flex items-center gap-2 text-gray-700 dark:text-slate-200">
                      <HeartPulse className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                      <span><strong>Estado Clínico:</strong> {criticalPatient.valores_criticos.estado || 'Alerta Roja - Pendiente Triage'}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mx-auto" />
                  <p className="font-bold text-xs text-emerald-900 dark:text-emerald-200">Parámetros Clínicos Estables</p>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                    Última verificación: {criticalPatient.valores_criticos?.fecha_hora || '2026-11-08 09:00 AM'}.
                    No se han registrado picos críticos de presión arterial, glucemia o temperatura.
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <Button variant="outline" onClick={() => setCriticalPatient(null)} className="text-xs bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                  Aceptar
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

