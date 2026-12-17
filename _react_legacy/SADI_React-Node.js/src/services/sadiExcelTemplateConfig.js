// ==============================================================================
// sadiExcelTemplateConfig.js - CONSTANTES EXACTAS DE documents/Tablero_SADI_Campanas.xlsx
// Fuente única de verdad compartida entre:
//   1. Histograma / Cronogramas (Campañas, Resolución 3280 y Consolidado)
//   2. Exportación Excel de la sección de Campañas (36 columnas A..AJ)
//   3. Mapa de Campañas (tablero exacto de la hoja "Mapa de campañas" + Excel)
// ==============================================================================

export const EXCEL_PALETTE = Object.freeze({
  NAVY: '#1F3A5F',
  NAVY_ARGB: 'FF1F3A5F',
  TEAL: '#0F7C8C',
  TEAL_ARGB: 'FF0F7C8C',
  SUBTITLE: '#5A6B7B',
  SUBTITLE_ARGB: 'FF5A6B7B',
  EDIT_BG: '#FFF7D6',
  EDIT_BG_ARGB: 'FFFFF7D6',
  EDIT_FG: '#0000FF',
  EDIT_FG_ARGB: 'FF0000FF',
  LINK_FG: '#008000',
  LINK_FG_ARGB: 'FF008000',
  MANDATORY_BG: '#EAF2F8',
  MANDATORY_BG_ARGB: 'FFEAF2F8',
  MANDATORY_FG: '#1F3A5F',
  ADDITIONAL_HDR: '#B4651E',
  ADDITIONAL_HDR_ARGB: 'FFB4651E',
  ADDITIONAL_BG: '#FDF0E6',
  ADDITIONAL_BG_ARGB: 'FFFDF0E6',
  ADDITIONAL_FG: '#9A4A0B',
  ADDITIONAL_FG_ARGB: 'FF9A4A0B',
  CUTOFF_HDR: '#E8833A',
  CUTOFF_HDR_ARGB: 'FFE8833A',
  CUTOFF_BG: '#FFE3C7',
  CUTOFF_BG_ARGB: 'FFFFE3C7',
  BORDER: '#D6DEE6',
  BORDER_ARGB: 'FFD6DEE6',
  ZEBRA: '#F7FAFC',
  ZEBRA_ARGB: 'FFF7FAFC',
  WHITE: '#FFFFFF',
  WHITE_ARGB: 'FFFFFFFF',
});

/**
 * Los 6 canales exactos de la hoja Catálogos / Cronograma / Mapa de campañas
 * con sus colores hex exactos de documents/Tablero_SADI_Campanas.xlsx.
 */
export const EXCEL_CHANNELS = Object.freeze([
  {
    key: 'vapi',
    internalKey: 'call',
    label: 'Llamada agente IA (VAPI)',
    shortLabel: 'Llamada IA',
    usesGateway: true,
    usesGatewayLabel: 'Sí',
    color: '#2E6FD8',
    argb: 'FF2E6FD8',
    unit: 'por minuto',
    rateCop: 1500,
    billedMinutes: 1.95,
    costPerContact: 2925,
    sourceNote: 'Dato del usuario: $1.500 por minuto. Minutos = duración máxima facturable (1,95 min).',
  },
  {
    key: 'agent_call',
    internalKey: 'agent_call',
    label: 'Llamada con agente',
    shortLabel: 'Agente humano',
    usesGateway: true,
    usesGatewayLabel: 'Sí',
    color: '#0F7C8C',
    argb: 'FF0F7C8C',
    unit: 'por minuto',
    rateCop: 0,
    billedMinutes: 3,
    costPerContact: 0,
    sourceNote: 'Llamada manual guiada por enfermería (puertos SIM 29-32).',
  },
  {
    key: 'whatsapp',
    internalKey: 'whatsapp',
    label: 'WhatsApp',
    shortLabel: 'WhatsApp',
    usesGateway: false,
    usesGatewayLabel: 'No',
    color: '#25A55F',
    argb: 'FF25A55F',
    unit: 'por mensaje',
    rateCop: 3,
    billedMinutes: null,
    costPerContact: 3,
    sourceNote: 'Dato del usuario: $3 por mensaje de WhatsApp.',
  },
  {
    key: 'sms',
    internalKey: 'sms',
    label: 'SMS',
    shortLabel: 'SMS',
    usesGateway: false,
    usesGatewayLabel: 'No',
    color: '#E8833A',
    argb: 'FFE8833A',
    unit: 'por mensaje',
    rateCop: 6,
    billedMinutes: null,
    costPerContact: 6,
    sourceNote: 'Dato del usuario: $6 por SMS.',
  },
  {
    key: 'email',
    internalKey: 'email',
    label: 'Correo electrónico',
    shortLabel: 'Correo',
    usesGateway: false,
    usesGatewayLabel: 'No',
    color: '#8E6CC9',
    argb: 'FF8E6CC9',
    unit: 'por mensaje',
    rateCop: 4,
    billedMinutes: null,
    costPerContact: 4,
    sourceNote: 'Dato del usuario: $4 por correo.',
  },
  {
    key: 'home_visit',
    internalKey: 'home_visit',
    label: 'Visita domiciliaria',
    shortLabel: 'Visita dom.',
    usesGateway: false,
    usesGatewayLabel: 'No',
    color: '#7F8C8D',
    argb: 'FF7F8C8D',
    unit: 'por visita',
    rateCop: 0,
    billedMinutes: null,
    costPerContact: 0,
    sourceNote: 'Sin tarifa suministrada.',
  },
]);

export const EXCEL_CHANNEL_BY_LABEL = Object.freeze(
  EXCEL_CHANNELS.reduce((acc, ch) => {
    acc[ch.label] = ch;
    return acc;
  }, {})
);

export function formatChannelUiLabel(label) {
  return String(label || '').replace(/\s*\(VAPI\)/gi, '').trim();
}

export const EXCEL_CURSOS_VIDA = Object.freeze([
  'Primera infancia (0-5 años)',
  'Infancia (6-11 años)',
  'Adolescencia (12-17 años)',
  'Juventud (18-28 años)',
  'Adultez (29-59 años)',
  'Vejez (60 años y más)',
  'Todos los cursos de vida',
]);

export const EXCEL_GRUPOS_RIESGO = Object.freeze([
  'Población general (sin riesgo)',
  'Gestantes (materno perinatal)',
  'Riesgo cardiovascular y metabólico',
  'Cáncer (tamizaje y detección temprana)',
  'Alteraciones nutricionales y anemia',
  'Salud bucal',
  'Salud mental y consumo de sustancias',
  'Enfermedades transmisibles e ITS',
  'Enfermedades respiratorias crónicas',
  'Inasistentes a controles',
]);

export const EXCEL_ESTADOS = Object.freeze([
  'Planeada',
  'En curso',
  'Finalizada',
  'Suspendida',
]);

export const EXCEL_TIPOS_CAMPANA = Object.freeze([
  'Obligatoria (Res. 3280)',
  'Adicional',
]);

/**
 * 22 reglas oficiales de la hoja "Frecuencias de contacto" (filas 6..27).
 */
export const EXCEL_FREQUENCY_RULES = Object.freeze([
  { key: 'R1-01 · Intervención por vencer sin cita', rule: 'R1 · Recordatorio y reprogramación', motivo: 'Intervención por vencer sin cita', momento: 'Al cumplirse la periodicidad de la Res. 3280', tipo: 'Mensual', intervaloDias: 30, maxContactos: 3, canales: 'SMS', gateway: 'No', prioridad: 'No aplica', obs: 'Máximo 3 envíos hasta que agende.' },
  { key: 'R1-02 · Cita agendada', rule: 'R1 · Recordatorio y reprogramación', motivo: 'Cita agendada', momento: '7 días antes y 1 día antes', tipo: 'Por evento', intervaloDias: null, maxContactos: 2, canales: 'SMS', gateway: 'No', prioridad: 'No aplica', obs: 'La víspera de las citas del lunes se envía el domingo.' },
  { key: 'R1-03 · Cita del día', rule: 'R1 · Recordatorio y reprogramación', motivo: 'Cita del día', momento: 'Mañana del día de la cita', tipo: 'Por evento', intervaloDias: null, maxContactos: 1, canales: 'SMS', gateway: 'No', prioridad: 'No aplica', obs: 'Opcional.' },
  { key: 'R1-04 · Cita incumplida o vencida', rule: 'R1 · Recordatorio y reprogramación', motivo: 'Cita incumplida o vencida', momento: 'Días 1, 7 y 15 después', tipo: 'Por evento', intervaloDias: null, maxContactos: 3, canales: 'SMS', gateway: 'No', prioridad: 'No aplica', obs: 'Sin respuesta, pasa a R3-01.' },
  { key: 'R1-05 · Gestante con control incumplido', rule: 'R1 · Recordatorio y reprogramación', motivo: 'Gestante con control incumplido', momento: 'El mismo día y el día siguiente', tipo: 'Diaria', intervaloDias: null, maxContactos: 2, canales: 'SMS', gateway: 'No', prioridad: 'No aplica', obs: 'Luego pasa a R3-01.' },
  { key: 'R2-01 · Preparación para un procedimiento', rule: 'R2 · Educación en salud', motivo: 'Preparación para un procedimiento', momento: '3 días antes y 1 día antes', tipo: 'Por evento', intervaloDias: null, maxContactos: 2, canales: 'WhatsApp, SMS', gateway: 'No', prioridad: 'No aplica', obs: 'Ayuno, citología, sangre oculta, etc.' },
  { key: 'R2-02 · Cuidados después del procedimiento', rule: 'R2 · Educación en salud', motivo: 'Cuidados después del procedimiento', momento: '1 día después', tipo: 'Por evento', intervaloDias: null, maxContactos: 1, canales: 'WhatsApp, SMS', gateway: 'No', prioridad: 'No aplica', obs: '' },
  { key: 'R2-03 · Educación a gestantes', rule: 'R2 · Educación en salud', motivo: 'Educación a gestantes', momento: 'Según semana de gestación', tipo: 'Semanal', intervaloDias: 7, maxContactos: 36, canales: 'WhatsApp, SMS', gateway: 'No', prioridad: 'No aplica', obs: '' },
  { key: 'R2-04 · Educación a grupos de riesgo', rule: 'R2 · Educación en salud', motivo: 'Educación a grupos de riesgo', momento: 'Contenido propio del grupo', tipo: 'Quincenal', intervaloDias: 15, maxContactos: null, canales: 'WhatsApp, Correo electrónico, SMS', gateway: 'No', prioridad: 'No aplica', obs: '' },
  { key: 'R2-05 · Educación a población general', rule: 'R2 · Educación en salud', motivo: 'Educación a población general', momento: 'Contenido por curso de vida', tipo: 'Mensual', intervaloDias: 30, maxContactos: null, canales: 'Correo electrónico, WhatsApp, SMS', gateway: 'No', prioridad: 'No aplica', obs: '' },
  { key: 'R2-06 · Educación a cuidadores de primera infancia', rule: 'R2 · Educación en salud', motivo: 'Educación a cuidadores de primera infancia', momento: 'Lactancia, alimentación, crianza y signos de alarma', tipo: 'Quincenal', intervaloDias: 15, maxContactos: null, canales: 'WhatsApp, SMS', gateway: 'No', prioridad: 'No aplica', obs: '' },
  { key: 'R3-01 · Inasistencia a la cita', rule: 'R3 · Llamada con agente de IA', motivo: 'Inasistencia a la cita', momento: '24 a 48 horas después', tipo: 'Por evento', intervaloDias: null, maxContactos: 3, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 3, obs: 'Hasta 3 intentos en 5 días hábiles.' },
  { key: 'R3-02 · Evolución después de un procedimiento', rule: 'R3 · Llamada con agente de IA', motivo: 'Evolución después de un procedimiento', momento: '3 días y 7 días después', tipo: 'Por evento', intervaloDias: null, maxContactos: 2, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 4, obs: '' },
  { key: 'R3-03 · Tamizaje con resultado alterado', rule: 'R3 · Llamada con agente de IA', motivo: 'Tamizaje con resultado alterado', momento: 'Al recibir el resultado', tipo: 'Semanal', intervaloDias: 7, maxContactos: 4, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 2, obs: 'Hasta confirmar la cita de diagnóstico.' },
  { key: 'R3-04 · Seguimiento de gestantes', rule: 'R3 · Llamada con agente de IA', motivo: 'Seguimiento de gestantes', momento: 'Entre controles prenatales', tipo: 'Quincenal', intervaloDias: 15, maxContactos: 18, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 1, obs: '' },
  { key: 'R3-05 · Gestantes de alto riesgo', rule: 'R3 · Llamada con agente de IA', motivo: 'Gestantes de alto riesgo', momento: 'Entre controles prenatales', tipo: 'Semanal', intervaloDias: 7, maxContactos: 36, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 1, obs: '' },
  { key: 'R3-06 · Puerperio', rule: 'R3 · Llamada con agente de IA', motivo: 'Puerperio', momento: 'Días 3 y 7 posparto', tipo: 'Por evento', intervaloDias: null, maxContactos: 2, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 1, obs: '' },
  { key: 'R3-07 · Riesgo cardiovascular y metabólico', rule: 'R3 · Llamada con agente de IA', motivo: 'Riesgo cardiovascular y metabólico', momento: 'Adherencia y cuidado', tipo: 'Mensual', intervaloDias: 30, maxContactos: null, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 5, obs: '' },
  { key: 'R3-08 · Alteraciones nutricionales y anemia infantil', rule: 'R3 · Llamada con agente de IA', motivo: 'Alteraciones nutricionales y anemia infantil', momento: 'Seguimiento al cuidador', tipo: 'Quincenal', intervaloDias: 15, maxContactos: 12, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 5, obs: '' },
  { key: 'R3-09 · Salud mental y consumo', rule: 'R3 · Llamada con agente de IA', motivo: 'Salud mental y consumo', momento: 'Seguimiento de asistencia', tipo: 'Mensual', intervaloDias: 30, maxContactos: null, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 5, obs: 'Paso obligatorio a un humano ante cualquier señal de riesgo.' },
  { key: 'R3-10 · Recién nacido con tamizaje neonatal pendiente', rule: 'R3 · Llamada con agente de IA', motivo: 'Recién nacido con tamizaje neonatal pendiente', momento: 'Antes del primer mes (auditivo antes de 3 meses)', tipo: 'Por evento', intervaloDias: null, maxContactos: 3, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 1, obs: 'Hasta 3 intentos.' },
  { key: 'R3-11 · Gestante sin control prenatal (captación temprana)', rule: 'R3 · Llamada con agente de IA', motivo: 'Gestante sin control prenatal (captación temprana)', momento: 'Al identificarla; ideal antes de la semana 10', tipo: 'Por evento', intervaloDias: null, maxContactos: 3, canales: 'Llamada agente IA (VAPI), Llamada con agente', gateway: 'Sí', prioridad: 1, obs: 'Hasta 3 intentos.' },
]);

/**
 * Festivos de Colombia (2026-2027) exactamente como en hoja "Festivos".
 */
export const COLOMBIA_HOLIDAYS = Object.freeze([
  { date: '2026-01-01', name: 'Año Nuevo' },
  { date: '2026-01-12', name: 'Reyes Magos' },
  { date: '2026-03-23', name: 'San José' },
  { date: '2026-04-02', name: 'Jueves Santo' },
  { date: '2026-04-03', name: 'Viernes Santo' },
  { date: '2026-05-01', name: 'Día del Trabajo' },
  { date: '2026-05-18', name: 'Ascensión del Señor' },
  { date: '2026-06-08', name: 'Corpus Christi' },
  { date: '2026-06-15', name: 'Sagrado Corazón' },
  { date: '2026-06-29', name: 'San Pedro y San Pablo' },
  { date: '2026-07-20', name: 'Independencia' },
  { date: '2026-08-07', name: 'Batalla de Boyacá' },
  { date: '2026-08-17', name: 'Asunción de la Virgen' },
  { date: '2026-10-12', name: 'Día de la Raza' },
  { date: '2026-11-02', name: 'Todos los Santos' },
  { date: '2026-11-16', name: 'Independencia de Cartagena' },
  { date: '2026-12-08', name: 'Inmaculada Concepción' },
  { date: '2026-12-25', name: 'Navidad' },
  { date: '2027-01-01', name: 'Año Nuevo' },
  { date: '2027-01-11', name: 'Reyes Magos' },
  { date: '2027-03-22', name: 'San José' },
  { date: '2027-03-25', name: 'Jueves Santo' },
  { date: '2027-03-26', name: 'Viernes Santo' },
  { date: '2027-05-01', name: 'Día del Trabajo' },
  { date: '2027-05-10', name: 'Ascensión del Señor' },
  { date: '2027-05-31', name: 'Corpus Christi' },
  { date: '2027-06-07', name: 'Sagrado Corazón' },
  { date: '2027-07-05', name: 'San Pedro y San Pablo' },
  { date: '2027-07-20', name: 'Independencia' },
  { date: '2027-08-07', name: 'Batalla de Boyacá' },
  { date: '2027-08-16', name: 'Asunción de la Virgen' },
  { date: '2027-10-18', name: 'Día de la Raza' },
  { date: '2027-11-01', name: 'Todos los Santos' },
  { date: '2027-11-15', name: 'Independencia de Cartagena' },
  { date: '2027-12-08', name: 'Inmaculada Concepción' },
  { date: '2027-12-25', name: 'Navidad' },
]);

export const COLOMBIA_HOLIDAY_SET = new Set(COLOMBIA_HOLIDAYS.map((h) => h.date));

export const EXCEL_PARAMS = Object.freeze({
  gsmChannels: 32,
  automatedGsmChannels: 28,
  manualCallerChannels: 4,
  maxCallMin: 3,
  cooldownMin: 2,
  dailyGatewayCap: 3024,
  dailyOperationalCap: 500,
  expectedEffectiveRate: 0.45,
  dailyBudgetCop: 1500000,
  vapiCostPerCallCop: 2925,
  backupChannel: 'SMS',
  backupCostCop: 6,
  alertThreshold: 0.9,
});

const MONTHS_LOWER_ES = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
];

export function formatExcelDayMonth(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return clean;
  const [, m, d] = parts;
  return `${String(d).padStart(2, '0')}-${MONTHS_LOWER_ES[Math.max(0, Math.min(11, m - 1))]}`;
}

export function formatExcelDateSlash(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return clean || '—';
  const [y, m, d] = parts;
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

export function formatExcelMonthShort(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || !Number.isFinite(parts[1])) return '';
  return MONTHS_LOWER_ES[Math.max(0, Math.min(11, parts[1] - 1))];
}

/**
 * Mapea cualquier identificador interno o texto de canal SADI al canal exacto del Excel.
 */
export function resolveExcelChannel(rawChannel) {
  const txt = String(rawChannel || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (txt.includes('visita') || txt.includes('domicili')) return EXCEL_CHANNELS[5];
  if (txt.includes('agente humano') || txt.includes('llamada con agente') || txt.includes('enfermer') || txt === 'agent_call' || txt === 'manual_call') {
    return EXCEL_CHANNELS[1];
  }
  if (txt.includes('vapi') || txt.includes('llamada') || txt.includes('call') || txt.includes('voz') || txt.includes('ivr')) {
    return EXCEL_CHANNELS[0];
  }
  if (txt.includes('whatsapp') || txt.includes('wpp') || txt === 'wa') return EXCEL_CHANNELS[2];
  if (txt.includes('email') || txt.includes('correo') || txt.includes('mail')) return EXCEL_CHANNELS[4];
  if (txt.includes('sms') || txt.includes('texto')) return EXCEL_CHANNELS[3];
  return EXCEL_CHANNELS[3];
}

/**
 * Normaliza un curso de vida interno (primera_infancia, juventud, etc.) al texto oficial del Excel.
 */
export function mapToExcelCursoVida(raw) {
  const txt = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!txt || txt.includes('todos') || txt === 'general' || txt === 'mixto') return 'Todos los cursos de vida';
  if (txt.includes('primera') || txt.includes('0-5') || txt.includes('0 a 5')) return 'Primera infancia (0-5 años)';
  if (txt.includes('infancia') || txt.includes('6-11') || txt.includes('6 a 11')) return 'Infancia (6-11 años)';
  if (txt.includes('adolesc') || txt.includes('12-17') || txt.includes('12 a 17')) return 'Adolescencia (12-17 años)';
  if (txt.includes('juvent') || txt.includes('18-28') || txt.includes('18 a 28')) return 'Juventud (18-28 años)';
  if (txt.includes('adult') || txt.includes('29-59') || txt.includes('29 a 59')) return 'Adultez (29-59 años)';
  if (txt.includes('vejez') || txt.includes('60') || txt.includes('mayor')) return 'Vejez (60 años y más)';
  if (txt.includes('materno') || txt.includes('gestan') || txt.includes('preventivo_mujer') || txt.includes('mujer')) {
    return 'Todos los cursos de vida';
  }
  return 'Todos los cursos de vida';
}

/**
 * Normaliza un grupo de riesgo interno al catálogo oficial de la hoja Catálogos / Mapa de campañas.
 */
export function mapToExcelGrupoRiesgo(raw) {
  const txt = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!txt || txt.includes('general') || txt.includes('sin riesgo') || txt === 'todos') {
    return 'Población general (sin riesgo)';
  }
  if (txt.includes('gestan') || txt.includes('materno') || txt.includes('prenatal') || txt.includes('riamp') || txt.includes('puerper')) {
    return 'Gestantes (materno perinatal)';
  }
  if (txt.includes('cardio') || txt.includes('hipert') || txt.includes('diabet') || txt.includes('metab') || txt.includes('renal') || /\bhta\b/.test(txt)) {
    return 'Riesgo cardiovascular y metabólico';
  }
  if (txt.includes('cancer') || txt.includes('oncol') || txt.includes('mamograf') || txt.includes('citolog') || txt.includes('vph') || txt.includes('psa') || txt.includes('prostata') || txt.includes('colon')) {
    return 'Cáncer (tamizaje y detección temprana)';
  }
  if (txt.includes('nutric') || txt.includes('anemia') || txt.includes('desnutr') || txt.includes('hemoglobin') || txt.includes('micronutr')) {
    return 'Alteraciones nutricionales y anemia';
  }
  if (txt.includes('bucal') || txt.includes('oral') || txt.includes('odont') || txt.includes('fluor') || txt.includes('profilax')) {
    return 'Salud bucal';
  }
  if (txt.includes('mental') || txt.includes('psico') || txt.includes('sustanc') || txt.includes('depres') || txt.includes('ansied') || /\bspa\b/.test(txt)) {
    return 'Salud mental y consumo de sustancias';
  }
  if (txt.includes('transmis') || txt.includes('infec') || txt.includes('its') || /\bvih\b/.test(txt) || txt.includes('sifilis') || txt.includes('hepatit') || txt.includes('tubercul') || txt.includes('dengue')) {
    return 'Enfermedades transmisibles e ITS';
  }
  if (txt.includes('respira') || txt.includes('asma') || txt.includes('epoc') || txt.includes('bronqu')) {
    return 'Enfermedades respiratorias crónicas';
  }
  if (txt.includes('inasist') || txt.includes('incumpl') || txt.includes('no asist') || txt.includes('vencid') || txt.includes('deser')) {
    return 'Inasistentes a controles';
  }
  return 'Población general (sin riesgo)';
}

/**
 * Normaliza el estado de una campaña al catálogo del Excel.
 */
export function mapToExcelEstado(raw) {
  const txt = String(raw || '').toLowerCase().trim();
  if (txt.includes('curso') || txt.includes('activ') || txt.includes('enviand')) return 'En curso';
  if (txt.includes('finaliz') || txt.includes('complet')) return 'Finalizada';
  if (txt.includes('suspend') || txt.includes('paus') || txt.includes('cancel')) return 'Suspendida';
  return 'Planeada';
}

/**
 * Clasifica si una campaña es Obligatoria (Res. 3280) o Adicional.
 */
export function mapToExcelTipoCampana(campaign = {}) {
  const explicit = String(campaign.tipo_campana || campaign.tipoCampana || campaign.packageType || campaign.paquete || '').toLowerCase();
  if (explicit.includes('adicional') || explicit.includes('extra') || explicit.includes('paquete 2') || explicit.includes('paquete_2') || explicit.includes('demanda_adicional') || explicit.includes('libre')) {
    return 'Adicional';
  }
  if (explicit.includes('obligator') || explicit.includes('3280') || explicit.includes('paquete 1') || explicit.includes('paquete_1') || explicit.includes('rias')) {
    return 'Obligatoria (Res. 3280)';
  }
  if (campaign.es_resolucion_3280 === false || campaign.isAdditional === true) {
    return 'Adicional';
  }
  return 'Obligatoria (Res. 3280)';
}

/**
 * Sugiere la regla R1/R2/R3 compatible con el canal y el motivo/grupo de riesgo.
 */
export function suggestFrequencyRuleKey(channelLabel, { grupoRiesgo = '', nombre = '', cursoVida = '' } = {}) {
  const txt = `${nombre} ${grupoRiesgo} ${cursoVida}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (channelLabel === 'Llamada agente IA (VAPI)' || channelLabel === 'Llamada con agente') {
    if (txt.includes('puerper')) return 'R3-06 · Puerperio';
    if (txt.includes('alto riesgo') && txt.includes('gestan')) return 'R3-05 · Gestantes de alto riesgo';
    if (txt.includes('sin control') && txt.includes('gestan')) return 'R3-11 · Gestante sin control prenatal (captación temprana)';
    if (txt.includes('gestan') || txt.includes('prenatal') || txt.includes('materno')) return 'R3-04 · Seguimiento de gestantes';
    if (txt.includes('neonat') || txt.includes('recien nacido')) return 'R3-10 · Recién nacido con tamizaje neonatal pendiente';
    if (txt.includes('alterad') || txt.includes('positiv') || txt.includes('colposcop') || txt.includes('tamizaj')) return 'R3-03 · Tamizaje con resultado alterado';
    if (txt.includes('cardio') || txt.includes('hipert') || txt.includes('diabet') || txt.includes('metab')) return 'R3-07 · Riesgo cardiovascular y metabólico';
    if (txt.includes('nutric') || txt.includes('anemia')) return 'R3-08 · Alteraciones nutricionales y anemia infantil';
    if (txt.includes('mental') || txt.includes('sustanc') || txt.includes('psico')) return 'R3-09 · Salud mental y consumo';
    if (txt.includes('evolucion') || txt.includes('post') || txt.includes('despues')) return 'R3-02 · Evolución después de un procedimiento';
    return 'R3-01 · Inasistencia a la cita';
  }

  if (channelLabel === 'Correo electrónico') {
    if (grupoRiesgo && grupoRiesgo !== 'Población general (sin riesgo)') {
      return 'R2-04 · Educación a grupos de riesgo';
    }
    return 'R2-05 · Educación a población general';
  }

  if (channelLabel === 'WhatsApp') {
    if (txt.includes('gestan') || txt.includes('prenatal')) return 'R2-03 · Educación a gestantes';
    if (txt.includes('primera infancia') || txt.includes('cuidador') || txt.includes('lactancia')) {
      return 'R2-06 · Educación a cuidadores de primera infancia';
    }
    if (txt.includes('preparac') || txt.includes('ayuno')) return 'R2-01 · Preparación para un procedimiento';
    if (txt.includes('cuidado') || txt.includes('despues')) return 'R2-02 · Cuidados después del procedimiento';
    if (grupoRiesgo && grupoRiesgo !== 'Población general (sin riesgo)') return 'R2-04 · Educación a grupos de riesgo';
    return 'R2-05 · Educación a población general';
  }

  // SMS (por defecto)
  if (txt.includes('gestan') && (txt.includes('incumpl') || txt.includes('inasist'))) {
    return 'R1-05 · Gestante con control incumplido';
  }
  if (txt.includes('inasist') || txt.includes('incumpl')) return 'R1-04 · Cita incumplida o vencida';
  if (txt.includes('cita agend') || txt.includes('recordatorio de cita')) return 'R1-02 · Cita agendada';
  if (txt.includes('cita del dia')) return 'R1-03 · Cita del día';
  if (txt.includes('preparac')) return 'R2-01 · Preparación para un procedimiento';
  if (txt.includes('educac')) {
    if (grupoRiesgo && grupoRiesgo !== 'Población general (sin riesgo)') return 'R2-04 · Educación a grupos de riesgo';
    return 'R2-05 · Educación a población general';
  }
  return 'R1-01 · Intervención por vencer sin cita';
}

/**
 * Cuenta días hábiles de contacto (lunes a sábado) excluyendo domingos y festivos de Colombia.
 * Replica exactamente la fórmula de columna M de la hoja "Campañas".
 */
export function countContactDaysMonSat(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  const s = new Date(`${String(startIso).slice(0, 10)}T12:00:00Z`);
  const e = new Date(`${String(endIso).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 0;
  let count = 0;
  const cur = new Date(s.getTime());
  while (cur <= e) {
    const dow = cur.getUTCDay(); // 0 = domingo
    const iso = cur.toISOString().slice(0, 10);
    if (dow !== 0 && !COLOMBIA_HOLIDAY_SET.has(iso)) {
      count += 1;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return count;
}

export function countCalendarDaysInclusive(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  const s = new Date(`${String(startIso).slice(0, 10)}T12:00:00Z`);
  const e = new Date(`${String(endIso).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 0;
  return Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
}

/**
 * Genera 51 lunes consecutivos para un año de planeación (tal cual S1..S51 en documents/Tablero_SADI_Campanas.xlsx).
 * Ej. para 2027 empieza el lunes 2026-12-28 (semana que contiene el 1 de enero de 2027).
 */
export function buildAnnualMondayWeeks(year, count = 51) {
  const jan1 = new Date(Date.UTC(Number(year) || new Date().getFullYear(), 0, 1, 12, 0, 0));
  const dow = jan1.getUTCDay(); // 0=dom, 1=lun..6=sab
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const firstMon = new Date(jan1.getTime() + diffToMon * 86400000);
  const weeks = [];
  for (let i = 0; i < count; i += 1) {
    const start = new Date(firstMon.getTime() + i * 7 * 86400000);
    const end = new Date(start.getTime() + 6 * 86400000);
    const startIso = start.toISOString().slice(0, 10);
    const endIso = end.toISOString().slice(0, 10);
    weeks.push({
      index: i,
      code: `S${i + 1}`,
      key: startIso,
      startIso,
      endIso,
      dayNum: String(start.getUTCDate()).padStart(2, '0'),
      monthShort: formatExcelMonthShort(startIso),
      ddMmm: formatExcelDayMonth(startIso),
      year: start.getUTCFullYear(),
    });
  }
  return weeks;
}

/**
 * Convierte una lista de campañas de SADI (BD SADI + localStorage) en filas
 * normalizadas 1-a-1 con las 36 columnas A..AJ de la hoja "Campañas".
 * Si una campaña multicanal activa varios canales (ej. SMS + Llamada + Correo),
 * opcionalmente la desdobla en 1 fila por canal para que cada barra y costo
 * corresponda exactamente al canal (como en documents/Tablero_SADI_Campanas.xlsx).
 */
export function expandCampaignsToExcelRows(campaigns = [], { splitMultiChannel = true, defaultYear = null } = {}) {
  const yr = defaultYear || new Date().getFullYear();
  const rows = [];
  let seq = 1;

  for (const camp of campaigns || []) {
    if (!camp) continue;
    const rawName = String(camp.nombre || camp.name || camp.titulo || camp.title || 'Campaña SADI').trim();
    const rawStart = String(
      camp.fecha_inicio || camp.fecha_programada || camp.start_date || camp.startDate || camp.fecha_envio || camp.created_at || `${yr}-01-04`
    ).slice(0, 10);
    const rawEndCandidate = String(
      camp.fecha_fin || camp.end_date || camp.endDate || ''
    ).slice(0, 10);
    const rawEnd = rawEndCandidate && rawEndCandidate >= rawStart ? rawEndCandidate : rawStart;

    const cursoVida = mapToExcelCursoVida(
      camp.curso_vida || camp.cursoVida || camp.etapa_vida || camp.programa_curso || camp.segment?.programa
    );
    const grupoRiesgo = mapToExcelGrupoRiesgo(
      camp.grupo_riesgo || camp.grupoRiesgo || (Array.isArray(camp.grupos_riesgo) ? camp.grupos_riesgo[0] : '') || camp.programa || camp.proposito || rawName
    );
    const intervencion = String(
      camp.intervencion || camp.servicio || camp.proposito || camp.descripcion || camp.programa || rawName
    ).trim();
    const poblacion = Math.max(
      0,
      Math.round(Number(camp.poblacion_objetivo ?? camp.pacientes_asignados ?? camp.destinatarios ?? camp.target_count ?? camp.enviados ?? 0))
    );
    const customContacts = camp.contactos_por_persona != null && camp.contactos_por_persona !== ''
      ? Number(camp.contactos_por_persona)
      : null;
    const estado = mapToExcelEstado(camp.estado || camp.status);
    const tipoCampana = mapToExcelTipoCampana(camp);

    // Determinar canales activos
    let channelLabels = [];
    if (camp.canales_detalle && typeof camp.canales_detalle === 'object' && splitMultiChannel) {
      const det = camp.canales_detalle;
      if (det.call || det.vapi || det.llamada) channelLabels.push('Llamada agente IA (VAPI)');
      if (det.agent_call || det.manual_call) channelLabels.push('Llamada con agente');
      if (det.sms) channelLabels.push('SMS');
      if (det.email || det.correo) channelLabels.push('Correo electrónico');
      if (det.whatsapp) channelLabels.push('WhatsApp');
      if (det.home_visit || det.visita) channelLabels.push('Visita domiciliaria');
    }
    if (channelLabels.length === 0 && Array.isArray(camp.canales) && camp.canales.length > 0) {
      channelLabels = [...new Set(camp.canales.map((c) => resolveExcelChannel(c).label))];
      if (!splitMultiChannel) channelLabels = [channelLabels[0]];
    }
    if (channelLabels.length === 0) {
      channelLabels = [resolveExcelChannel(camp.canal || camp.channel || camp.tipo || 'SMS').label];
    }

    for (let idx = 0; idx < channelLabels.length; idx += 1) {
      const canalLabel = channelLabels[idx];
      const chCfg = EXCEL_CHANNEL_BY_LABEL[canalLabel] || EXCEL_CHANNELS[3];
      const codeId = camp.excel_id || camp.codigo || `C${String(seq).padStart(3, '0')}`;
      const ruleKey = camp.regla_contacto && EXCEL_FREQUENCY_RULES.some((r) => r.key === camp.regla_contacto)
        ? camp.regla_contacto
        : suggestFrequencyRuleKey(canalLabel, { grupoRiesgo, nombre: rawName, cursoVida });
      const ruleObj = EXCEL_FREQUENCY_RULES.find((r) => r.key === ruleKey) || EXCEL_FREQUENCY_RULES[0];

      const durCalendario = countCalendarDaysInclusive(rawStart, rawEnd);
      const diasContacto = countContactDaysMonSat(rawStart, rawEnd);

      let contactosSugeridos = 1;
      if (ruleObj.intervaloDias == null) {
        contactosSugeridos = Number(ruleObj.maxContactos || 1);
      } else if (ruleObj.maxContactos == null) {
        contactosSugeridos = Math.max(1, Math.ceil(Math.max(1, durCalendario) / ruleObj.intervaloDias));
      } else {
        contactosSugeridos = Math.min(
          ruleObj.maxContactos,
          Math.max(1, Math.ceil(Math.max(1, durCalendario) / ruleObj.intervaloDias))
        );
      }

      const contactosAplicados = Number.isFinite(customContacts) && customContacts > 0
        ? customContacts
        : contactosSugeridos;
      const contactosTotales = poblacion * contactosAplicados;
      const usaGateway = chCfg.usesGateway;
      const llamadasGateway = usaGateway ? contactosTotales : 0;
      const llamadasDia = usaGateway && diasContacto > 0 && estado !== 'Suspendida'
        ? llamadasGateway / diasContacto
        : 0;
      const pctTope = llamadasDia > 0 ? llamadasDia / EXCEL_PARAMS.dailyOperationalCap : null;
      const efectivosEsperados = Math.round(poblacion * EXCEL_PARAMS.expectedEffectiveRate);
      const prioridad = usaGateway && typeof ruleObj.prioridad === 'number' ? ruleObj.prioridad : '';
      const contactosDia = diasContacto > 0 && estado !== 'Suspendida' && contactosTotales > 0
        ? contactosTotales / diasContacto
        : 0;
      const costoUnit = chCfg.costPerContact;
      const costoVariable = estado === 'Suspendida' ? 0 : contactosTotales * costoUnit;

      // Asignación con tope diario de 500 llamadas (las excedentes se derivan a respaldo SMS)
      const llamadasAsignadas = usaGateway && estado !== 'Suspendida'
        ? Math.min(llamadasGateway, Math.round(EXCEL_PARAMS.dailyOperationalCap * Math.max(1, diasContacto)))
        : null;
      const llamadasDerivadas = llamadasAsignadas != null
        ? Math.max(0, llamadasGateway - llamadasAsignadas)
        : null;
      const costoPropioAjustado = usaGateway
        ? Number(llamadasAsignadas || 0) * costoUnit
        : costoVariable;
      const costoRespaldo = usaGateway
        ? Number(llamadasDerivadas || 0) * EXCEL_PARAMS.backupCostCop
        : 0;
      const costoTotalAjustado = costoPropioAjustado + costoRespaldo;
      const smsVisperaDia = ruleKey.startsWith('R1-02') && estado !== 'Suspendida' && contactosAplicados > 0
        ? contactosDia / contactosAplicados
        : 0;

      // Validación idéntica a columna S
      let validacion = 'OK';
      if (!rawStart || !rawEnd) validacion = 'Faltan fechas';
      else if (rawEnd < rawStart) validacion = 'Fecha fin anterior al inicio';
      else if (!ruleKey) validacion = 'Falta regla de contacto';
      else if (!tipoCampana) validacion = 'Falta tipo de campaña';
      else if (!ruleObj.canales.toLowerCase().includes(canalLabel.toLowerCase())) {
        validacion = 'Canal no permitido por la regla';
      } else if (llamadasDia > EXCEL_PARAMS.dailyOperationalCap) {
        validacion = 'Pide más llamadas que las disponibles: el excedente se deriva';
      }

      rows.push({
        sourceId: camp.id || codeId,
        id: channelLabels.length > 1 && camp.excel_id ? `${codeId}-${idx + 1}` : codeId,
        nombre: rawName,
        cursoVida,
        grupoRiesgo,
        intervencion,
        canal: canalLabel,
        channelColor: chCfg.color,
        channelKey: chCfg.key,
        fechaInicio: rawStart,
        fechaFin: rawEnd,
        poblacion,
        contactosManual: Number.isFinite(customContacts) && customContacts > 0 ? customContacts : null,
        estado,
        usaGateway: chCfg.usesGatewayLabel,
        diasContacto,
        llamadasGateway,
        llamadasDia,
        pctTope,
        efectivosEsperados,
        duracionDias: durCalendario,
        validacion,
        reglaClave: ruleKey,
        reglaCodigo: ruleKey.slice(0, 2),
        tipoFrecuencia: ruleObj.tipo,
        contactosSugeridos,
        contactosAplicados,
        contactosTotales,
        prioridad,
        contactosDia,
        costoUnit,
        costoVariable,
        llamadasAsignadas,
        llamadasDerivadas,
        costoPropioAjustado,
        costoRespaldo,
        costoTotalAjustado,
        smsVisperaDia,
        tipoCampana,
        // Métricas reales de trazabilidad si existen
        realEnviados: Number(camp.enviados || 0),
        realEntregados: Number(camp.entregados || 0),
        realFallidos: Number(camp.fallidos || 0),
      });
      seq += 1;
    }
  }

  return rows;
}

export function formatCopCompactMillions(value) {
  const num = Number(value || 0);
  if (num >= 1_000_000) {
    return `$${(num / 1_000_000).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M`;
  }
  if (num >= 1_000) {
    return `$${Math.round(num).toLocaleString('es-CO')}`;
  }
  return `$${Math.round(num)}`;
}
