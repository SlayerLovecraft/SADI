import React from 'react';
import {
  Phone,
  Mail,
  MapPin,
  Edit,
  Trash2,
  User,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CursoVidaBadge, GruposRiesgoBadges } from '@/components/PatientClinicalBadges';
import LiveCallButton from '@/components/LiveCallButton';

/**
 * Determina estrictamente si el paciente declaró al menos un dispositivo
 * de telemetría domiciliaria en sus datos (`dispositivos_caseros`).
 */
export function hasHomeTelemetryDevice(patient = {}) {
  const raw =
    Array.isArray(patient.dispositivos_caseros) && patient.dispositivos_caseros.length > 0
      ? patient.dispositivos_caseros
      : Array.isArray(patient.dispositivos)
        ? patient.dispositivos
        : [];
  return raw.some((item) => {
    if (!item) return false;
    if (typeof item === 'string') return item.trim().length > 0;
    if (typeof item === 'object') return Object.keys(item).length > 0;
    return false;
  });
}

function formatSexLabel(patient = {}) {
  const raw = String(patient.sex || patient.sexo || '').trim().toLowerCase();
  if (!raw) return '—';
  if (raw === 'f' || raw.startsWith('fem') || raw === 'mujer') return 'Femenino';
  if (raw === 'm' || raw.startsWith('masc') || raw === 'hombre') return 'Masculino';
  return patient.sex || patient.sexo;
}

function formatAgeLabel(patient = {}) {
  if (patient.edad !== null && patient.edad !== undefined && !Number.isNaN(Number(patient.edad))) {
    return `${Number(patient.edad)} años`;
  }
  const bdate = patient.fechaNacimiento || patient.birthdate || patient.fecha_nacimiento;
  if (!bdate) return '—';
  const d = new Date(bdate);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age -= 1;
  return age >= 0 ? `${age} años` : '—';
}

function formatBarrioComuna(patient = {}) {
  const barrio = String(patient.barrio || patient.vereda || patient.centro_poblado || '').trim();
  const comuna = String(patient.comuna || patient.corregimiento || '').trim();
  if (barrio && comuna) {
    return { primary: barrio, secondary: comuna };
  }
  if (barrio) {
    return { primary: barrio, secondary: String(patient.zona || patient.ciudad || '').trim() };
  }
  if (comuna) {
    return { primary: comuna, secondary: String(patient.zona || patient.ciudad || '').trim() };
  }
  const fallback = String(patient.direccion || patient.address || patient.ciudad || patient.city || '').trim();
  return { primary: fallback || 'Sin registro', secondary: '' };
}

export default function PatientTelemetryTable({
  patients = [],
  onCallPatient,
  callingPatientId = null,
  onEditPatient,
  onDeletePatient,
  selectedPatientIds = [],
  onToggleSelect,
  selectable = false,
  emptyMessage = 'No hay pacientes registrados para este criterio.',
}) {
  const hasActions = Boolean(onCallPatient || onEditPatient || onDeletePatient);
  const totalCols = 10 + (selectable ? 1 : 0) + (hasActions ? 1 : 0);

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
              <th className="p-2.5 whitespace-nowrap">Paciente</th>
              <th className="p-2.5 whitespace-nowrap">Cédula</th>
              <th className="p-2.5 whitespace-nowrap text-center">Edad</th>
              <th className="p-2.5 whitespace-nowrap text-center">Sexo</th>
              <th className="p-2.5 whitespace-nowrap">Grupo de Vida</th>
              <th className="p-2.5 whitespace-nowrap">Grupos de Riesgo</th>
              <th className="p-2.5 whitespace-nowrap">Contacto</th>
              <th className="p-2.5 whitespace-nowrap">E-mail</th>
              <th className="p-2.5 whitespace-nowrap">Barrio / Comuna</th>
              <th className="p-2.5 whitespace-nowrap text-center">Telemetría</th>
              {hasActions && (
                <th className="p-2.5 text-right whitespace-nowrap">Acciones</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {patients.length === 0 ? (
              <tr>
                <td colSpan={totalCols} className="text-center py-12 text-gray-400 dark:text-slate-500">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <User className="w-8 h-8 text-gray-300 dark:text-slate-600" />
                    <p className="text-xs font-semibold">{emptyMessage}</p>
                  </div>
                </td>
              </tr>
            ) : (
              patients.map((patient) => {
                const isSelected = selectedPatientIds.includes(patient.id);
                const docType = patient.tipo_documento || 'CC';
                const docNum = patient.cc || patient.cedula || patient.documento || patient.document || 'N/A';
                const ageText = formatAgeLabel(patient);
                const sexText = formatSexLabel(patient);
                const phoneText = String(patient.telefono || patient.phone || '').trim();
                const emailText = String(patient.email || '').trim();
                const location = formatBarrioComuna(patient);
                const hasTelemetry = hasHomeTelemetryDevice(patient);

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
                        <div className="w-7 h-7 rounded-full bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 flex items-center justify-center font-bold text-[11px] shrink-0">
                          {patient.nombre ? patient.nombre.charAt(0).toUpperCase() : 'P'}
                        </div>
                        <div className="max-w-[190px]">
                          <div className="font-bold text-gray-900 dark:text-white text-xs truncate" title={patient.nombre}>
                            {patient.nombre || 'Sin nombre'}
                          </div>
                          {patient.family_label && (
                            <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.2 rounded text-[9.5px] font-bold border ${
                                  patient.family_member_role === 'acudiente_principal'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                    : patient.family_member_role === 'menor_a_cargo'
                                      ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                                      : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                                }`}
                                title={
                                  patient.family_guardian_name
                                    ? `${patient.family_label} (${patient.family_member_count || 2} int.) · Acudiente: ${patient.family_guardian_name}`
                                    : `${patient.family_label} (${patient.family_member_count || 2} int.)`
                                }
                              >
                                {patient.family_label}
                                {patient.family_member_role === 'acudiente_principal'
                                  ? ' · Acudiente'
                                  : patient.family_member_role === 'menor_a_cargo'
                                    ? ' · Menor'
                                    : ''}
                              </span>
                            </div>
                          )}
                          {patient.doctor_nombre && (
                            <div
                              className="text-[10px] text-slate-500 dark:text-slate-400 truncate"
                              title={`Responsable asignado: ${patient.doctor_nombre}`}
                            >
                              {patient.doctor_nombre}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* 2. Cédula */}
                    <td className="p-2.5 whitespace-nowrap font-mono text-[11px] text-slate-800 dark:text-slate-200">
                      <span className="font-bold text-slate-500 dark:text-slate-400 mr-1">{docType}</span>
                      <span className="font-semibold">{docNum}</span>
                    </td>

                    {/* 3. Edad */}
                    <td className="p-2.5 whitespace-nowrap text-center font-semibold text-slate-800 dark:text-slate-200">
                      {ageText}
                    </td>

                    {/* 4. Sexo */}
                    <td className="p-2.5 whitespace-nowrap text-center">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          sexText === 'Femenino'
                            ? 'bg-pink-50 dark:bg-pink-950/50 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
                            : sexText === 'Masculino'
                              ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {sexText}
                      </span>
                    </td>

                    {/* 5. Grupo de Vida */}
                    <td className="p-2.5 whitespace-nowrap">
                      <CursoVidaBadge patient={patient} />
                    </td>

                    {/* 6. Grupos de Riesgo */}
                    <td className="p-2.5 max-w-[210px]">
                      <GruposRiesgoBadges patient={patient} maxVisible={3} />
                    </td>

                    {/* 7. Contacto */}
                    <td className="p-2.5 whitespace-nowrap">
                      {phoneText ? (
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                          <Phone className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          {phoneText}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 italic">Sin registro</span>
                      )}
                    </td>

                    {/* 8. E-mail */}
                    <td className="p-2.5 max-w-[185px]">
                      {emailText ? (
                        <span
                          className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-200 max-w-[175px]"
                          title={emailText}
                        >
                          <Mail className="w-3 h-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
                          <span className="truncate">{emailText}</span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 italic">Sin registro</span>
                      )}
                    </td>

                    {/* 9. Barrio / Comuna */}
                    <td className="p-2.5 max-w-[190px]">
                      <div className="flex items-start gap-1.5" title={`${location.primary}${location.secondary ? ` · ${location.secondary}` : ''}`}>
                        <MapPin className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {location.primary}
                          </div>
                          {location.secondary && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {location.secondary}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* 10. Telemetría (estrictamente Sí o No) */}
                    <td className="p-2.5 whitespace-nowrap text-center">
                      <span
                        className={`inline-flex items-center justify-center min-w-[38px] px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${
                          hasTelemetry
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {hasTelemetry ? 'Sí' : 'No'}
                      </span>
                    </td>

                    {/* Acciones */}
                    {hasActions && (
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          {onCallPatient && (
                            <LiveCallButton
                              callKey={patient.id}
                              idleLabel="Llamar"
                              testId="patient-call-btn"
                              disabled={!phoneText}
                              onClick={() => onCallPatient(patient)}
                              className="h-7 px-2 gap-1 rounded-lg font-bold text-[11px] disabled:opacity-40"
                              idleClassName="bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/70"
                              title={phoneText ? `Llamar individualmente a ${patient.nombre} (${phoneText})` : 'Paciente sin teléfono registrado'}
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
    </div>
  );
}
