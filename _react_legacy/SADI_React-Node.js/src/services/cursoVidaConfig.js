// ==============================================================================
// cursoVidaConfig.js - CONFIGURACIÓN CENTRALIZADA DE 8 CURSOS DE VIDA RES. 3280
// - 6 Cursos cronológicos por edad (A-F): Primera Infancia, Infancia, Adolescencia,
//   Juventud, Adultez, Vejez (NUNCA sobrescritos por gestación o RIAMP).
// - 2 Cursos transversales multi-membresía (G y H):
//     G. Preventivo de la Mujer / Ruta Materno Perinatal (RIAMP): toda mujer en
//        RIAMP permanece simultáneamente en su curso de vida según su edad.
//     H. Vacunaciones (PAI): TODOS los pacientes desde Primera Infancia hasta
//        Vejez; siempre recordatorios por SMS y Correo Electrónico, a cargo de
//        1 solo Enfermero o Enfermera exclusivo por hospital.
// ==============================================================================

export const CURSO_VIDA_CONFIG = {
  sin_asignacion: {
    id: 'sin_asignacion',
    key: 'sin_asignacion',
    letra: '—',
    nombre: 'Sin Asignación',
    rango: 'Pendiente de asignación',
    colorHex: '#64748B',
    gradient: 'from-slate-700 via-slate-800 to-slate-900',
    bannerBorder: 'border-slate-500/40',
    badge: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    pill: 'bg-white/10 text-slate-200 border-white/20',
  },
  todos: {
    id: 'todos',
    key: 'todos',
    letra: '★',
    nombre: 'Todos los Cursos de Vida',
    rango: 'Acceso Total Institucional (7 Cursos · A - G)',
    colorHex: '#2563EB',
    gradient: 'from-blue-700 via-indigo-700 to-slate-900',
    bannerBorder: 'border-blue-400/40',
    badge: 'bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950 dark:text-blue-200 dark:border-blue-800',
    pill: 'bg-white/20 text-blue-100 border-white/30',
  },
  primera_infancia: {
    id: 'primera_infancia',
    key: 'primera_infancia',
    letra: 'A',
    nombre: 'Primera Infancia',
    rango: '7 días a 5 años',
    colorHex: '#EC4899',
    gradient: 'from-pink-600 via-pink-700 to-rose-900',
    bannerBorder: 'border-pink-400/40',
    badge: 'bg-pink-100 text-pink-900 border-pink-300 dark:bg-pink-950 dark:text-pink-200 dark:border-pink-800',
    pill: 'bg-white/20 text-pink-100 border-white/30',
  },
  infancia: {
    id: 'infancia',
    key: 'infancia',
    letra: 'B',
    nombre: 'Infancia',
    rango: '6 a 11 años',
    colorHex: '#F59E0B',
    gradient: 'from-amber-600 via-amber-700 to-orange-900',
    bannerBorder: 'border-amber-400/40',
    badge: 'bg-amber-100 text-amber-950 border-amber-300 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800',
    pill: 'bg-white/20 text-amber-100 border-white/30',
  },
  adolescencia: {
    id: 'adolescencia',
    key: 'adolescencia',
    letra: 'C',
    nombre: 'Adolescencia',
    rango: '12 a 17 años',
    colorHex: '#EA580C',
    gradient: 'from-orange-600 via-orange-700 to-red-900',
    bannerBorder: 'border-orange-400/40',
    badge: 'bg-orange-100 text-orange-950 border-orange-300 dark:bg-orange-950 dark:text-orange-200 dark:border-orange-800',
    pill: 'bg-white/20 text-orange-100 border-white/30',
  },
  juventud: {
    id: 'juventud',
    key: 'juventud',
    letra: 'D',
    nombre: 'Juventud',
    rango: '18 a 28 años',
    colorHex: '#10B981',
    gradient: 'from-emerald-600 via-emerald-700 to-teal-900',
    bannerBorder: 'border-emerald-400/40',
    badge: 'bg-emerald-100 text-emerald-950 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-200 dark:border-emerald-800',
    pill: 'bg-white/20 text-emerald-100 border-white/30',
  },
  adultez: {
    id: 'adultez',
    key: 'adultez',
    letra: 'E',
    nombre: 'Adultez',
    rango: '29 a 59 años',
    colorHex: '#2563EB',
    gradient: 'from-blue-600 via-blue-700 to-indigo-900',
    bannerBorder: 'border-blue-400/40',
    badge: 'bg-blue-100 text-blue-950 border-blue-300 dark:bg-blue-950 dark:text-blue-200 dark:border-blue-800',
    pill: 'bg-white/20 text-blue-100 border-white/30',
  },
  vejez: {
    id: 'vejez',
    key: 'vejez',
    letra: 'F',
    nombre: 'Vejez',
    rango: '60+ años',
    colorHex: '#6366F1',
    gradient: 'from-indigo-600 via-indigo-700 to-purple-900',
    bannerBorder: 'border-indigo-400/40',
    badge: 'bg-indigo-100 text-indigo-950 border-indigo-300 dark:bg-indigo-950 dark:text-indigo-200 dark:border-indigo-800',
    pill: 'bg-white/20 text-indigo-100 border-white/30',
  },
  preventivo_mujer: {
    id: 'preventivo_mujer',
    key: 'preventivo_mujer',
    letra: 'G',
    nombre: 'Preventivo de la Mujer',
    rango: 'Ruta Materno Perinatal (RIAMP) · + Curso por edad',
    colorHex: '#E11D48',
    gradient: 'from-rose-600 via-rose-700 to-pink-900',
    bannerBorder: 'border-rose-400/40',
    badge: 'bg-rose-100 text-rose-950 border-rose-300 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-800',
    pill: 'bg-white/20 text-rose-100 border-white/30',
    isTransversal: true,
  },
  materno_perinatal: {
    id: 'materno_perinatal',
    key: 'preventivo_mujer',
    letra: 'G',
    nombre: 'Preventivo de la Mujer',
    rango: 'Ruta Materno Perinatal (RIAMP) · + Curso por edad',
    colorHex: '#E11D48',
    gradient: 'from-rose-600 via-rose-700 to-pink-900',
    bannerBorder: 'border-rose-400/40',
    badge: 'bg-rose-100 text-rose-950 border-rose-300 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-800',
    pill: 'bg-white/20 text-rose-100 border-white/30',
    isTransversal: true,
  },
  vacunaciones: {
    id: 'vacunaciones',
    key: 'vacunaciones',
    letra: 'H',
    nombre: 'Vacunaciones',
    rango: 'PAI · Todos los cursos (SMS y Correo)',
    colorHex: '#0D9488',
    gradient: 'from-teal-600 via-teal-700 to-emerald-900',
    bannerBorder: 'border-teal-400/40',
    badge: 'bg-teal-100 text-teal-950 border-teal-300 dark:bg-teal-950 dark:text-teal-200 dark:border-teal-800',
    pill: 'bg-white/20 text-teal-100 border-white/30',
    isTransversal: true,
    channelsOnly: ['sms', 'email'],
    exclusiveSingleNurse: true,
  },
};

export const CURSOS_VIDA_LIST = [
  CURSO_VIDA_CONFIG.todos,
  CURSO_VIDA_CONFIG.primera_infancia,
  CURSO_VIDA_CONFIG.infancia,
  CURSO_VIDA_CONFIG.adolescencia,
  CURSO_VIDA_CONFIG.juventud,
  CURSO_VIDA_CONFIG.adultez,
  CURSO_VIDA_CONFIG.vejez,
  CURSO_VIDA_CONFIG.preventivo_mujer,
  CURSO_VIDA_CONFIG.vacunaciones,
];

export const ALL_7_CURSOS_IDS = [
  'primera_infancia',
  'infancia',
  'adolescencia',
  'juventud',
  'adultez',
  'vejez',
  'preventivo_mujer',
];

export const ALL_8_CURSOS_IDS = [
  ...ALL_7_CURSOS_IDS,
  'vacunaciones',
];

export const TRANSVERSAL_CURSOS_IDS = ['preventivo_mujer', 'vacunaciones'];
export const VACUNACIONES_ALLOWED_CHANNELS = ['sms', 'email'];

export const CURSO_KEY_TO_CODE = {
  primera_infancia: 'A',
  infancia: 'B',
  adolescencia: 'C',
  juventud: 'D',
  adultez: 'E',
  vejez: 'F',
  preventivo_mujer: 'G',
  vacunaciones: 'H',
};

export const CURSO_CODE_TO_KEY = {
  A: 'primera_infancia',
  B: 'infancia',
  C: 'adolescencia',
  D: 'juventud',
  E: 'adultez',
  F: 'vejez',
  G: 'preventivo_mujer',
  H: 'vacunaciones',
};

export function normalizeCursosArray(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '{}' || trimmed === '[]') return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      const cleaned = trimmed.replace(/^\{|\}$/g, '');
      list = cleaned.split(',').map((s) => s.replace(/^["']|["']$/g, '').trim());
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const v = String(item || '').trim().toLowerCase();
    if (v && v !== 'sin_asignacion' && !seen.has(v)) {
      if (v === 'todos' || CURSO_KEY_TO_CODE[v] || v === 'materno_perinatal' || v === 'vacunacion' || v === 'pai') {
        const mapped =
          v === 'materno_perinatal'
            ? 'preventivo_mujer'
            : v === 'vacunacion' || v === 'pai'
              ? 'vacunaciones'
              : v;
        if (!seen.has(mapped)) {
          seen.add(mapped);
          out.push(mapped);
        }
      }
    }
  }
  return out;
}

export function getDoctorLifeCourseTheme(cursosAsignados) {
  const cursos = normalizeCursosArray(cursosAsignados);
  if (cursos.length === 0) {
    return CURSO_VIDA_CONFIG.sin_asignacion;
  }
  const coreCursos = cursos.filter((c) => c !== 'todos' && c !== 'sin_asignacion' && c !== 'vacunaciones');
  if (cursos.includes('todos') || coreCursos.length >= 7) {
    return CURSO_VIDA_CONFIG.todos;
  }
  const first = cursos.find((c) => c !== 'todos' && c !== 'sin_asignacion') || cursos[0];
  return CURSO_VIDA_CONFIG[first] || CURSO_VIDA_CONFIG.sin_asignacion;
}

export function formatCursosVidaLabel(cursosAsignados) {
  const cursos = normalizeCursosArray(cursosAsignados);
  if (cursos.length === 0) {
    return 'Sin Asignación';
  }
  const hasVac = cursos.includes('vacunaciones');
  const coreCursos = cursos.filter((c) => c !== 'todos' && c !== 'sin_asignacion' && c !== 'vacunaciones');
  if (cursos.includes('todos') || coreCursos.length >= 7) {
    return hasVac
      ? 'Todos los Cursos (A - G) + H. Vacunaciones (PAI)'
      : 'Todos los Cursos de Vida (A - G)';
  }
  return cursos
    .filter((c) => c !== 'todos' && c !== 'sin_asignacion')
    .map((cId) => {
      const cfg = CURSO_VIDA_CONFIG[cId];
      return cfg ? `${cfg.letra}. ${cfg.nombre}` : cId;
    })
    .join(', ');
}

export function canonicalizeCursoKey(raw) {
  if (raw === null || raw === undefined) return null;
  const norm = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (!norm || norm === 'sin_asignacion' || norm === 'general') return null;
  if (norm === 'todos' || norm.includes('todos los cursos')) return 'todos';

  const upper = norm.toUpperCase();
  if (CURSO_CODE_TO_KEY[upper]) return CURSO_CODE_TO_KEY[upper];

  const codePrefixMatch = norm.match(/^([a-h])(?:\.| -|:|\s|$)/);
  if (codePrefixMatch) {
    const code = codePrefixMatch[1].toUpperCase();
    if (CURSO_CODE_TO_KEY[code]) return CURSO_CODE_TO_KEY[code];
  }

  const snake = norm.replace(/[\s-]+/g, '_');
  if (CURSO_KEY_TO_CODE[snake]) return snake;
  if (snake === 'materno_perinatal') return 'preventivo_mujer';
  if (snake === 'vacunacion' || snake === 'pai' || snake === 'esquema_pai') return 'vacunaciones';

  if (norm.includes('vacun') || /\bpai\b/.test(norm) || norm.includes('inmuniz')) {
    return 'vacunaciones';
  }
  if (
    norm.includes('preventivo') ||
    norm.includes('mujer') ||
    norm.includes('materno') ||
    norm.includes('gestan') ||
    norm.includes('embaraz') ||
    norm.includes('riamp')
  ) {
    return 'preventivo_mujer';
  }
  if (norm.includes('primera') || norm.includes('0 a 5') || norm.includes('7 dias')) {
    return 'primera_infancia';
  }
  if (norm.includes('infancia') || norm.includes('6 a 11')) {
    return 'infancia';
  }
  if (norm.includes('adolesc') || norm.includes('12 a 17')) {
    return 'adolescencia';
  }
  if (norm.includes('juven') || norm.includes('18 a 28')) {
    return 'juventud';
  }
  if (norm.includes('adult') || norm.includes('29 a 59')) {
    return 'adultez';
  }
  if (norm.includes('vej') || norm.includes('mayor') || norm.includes('geriatr') || norm.includes('60')) {
    return 'vejez';
  }

  return null;
}

export function getAllowedCursoKeysForUser(user) {
  const allKeys = Object.keys(CURSO_KEY_TO_CODE);
  const allCodes = Object.values(CURSO_KEY_TO_CODE);

  if (!user) {
    return {
      restricted: true,
      hasAll: false,
      hasVacunaciones: false,
      isVacunacionesOnly: false,
      keys: [],
      keySet: new Set(),
      codeSet: new Set(),
    };
  }

  const role = String(user.role || '').toLowerCase().trim();
  const GLOBAL_PORTAL_ADMIN_ROLES = new Set(['super_admin', 'operator', 'hospital_admin']);
  if (GLOBAL_PORTAL_ADMIN_ROLES.has(role)) {
    return {
      restricted: false,
      hasAll: true,
      hasVacunaciones: true,
      isVacunacionesOnly: false,
      keys: allKeys,
      keySet: new Set(allKeys),
      codeSet: new Set(allCodes),
    };
  }

  const rawList = normalizeCursosArray(user.cursos_vida_asignados);
  const canonicalKeys = [];
  const seen = new Set();
  let hasTodosFlag = false;

  for (const item of rawList) {
    const canon = canonicalizeCursoKey(item);
    if (canon === 'todos') {
      hasTodosFlag = true;
      continue;
    }
    if (canon && CURSO_KEY_TO_CODE[canon] && !seen.has(canon)) {
      seen.add(canon);
      canonicalKeys.push(canon);
    }
  }

  if (hasTodosFlag) {
    // 'todos' habilita los 7 cursos A-G; H (Vacunaciones) es exclusivo de 1 solo enfermero/a si lo tiene asignado
    for (const k of ALL_7_CURSOS_IDS) {
      if (!seen.has(k)) {
        seen.add(k);
        canonicalKeys.push(k);
      }
    }
  }

  const hasVacunaciones = seen.has('vacunaciones');
  const isVacunacionesOnly = canonicalKeys.length === 1 && canonicalKeys[0] === 'vacunaciones';
  const hasAll = canonicalKeys.length >= ALL_8_CURSOS_IDS.length;

  const codeSet = new Set(canonicalKeys.map((k) => CURSO_KEY_TO_CODE[k]).filter(Boolean));
  return {
    restricted: !hasAll,
    hasAll,
    hasVacunaciones,
    isVacunacionesOnly,
    keys: canonicalKeys,
    keySet: new Set(canonicalKeys),
    codeSet,
  };
}

export function getCampaignCursoKeys(campaign) {
  if (!campaign) return [];
  const keys = [];
  const seen = new Set();

  const pushRaw = (val) => {
    const canon = canonicalizeCursoKey(val);
    if (canon && canon !== 'todos' && CURSO_KEY_TO_CODE[canon] && !seen.has(canon)) {
      seen.add(canon);
      keys.push(canon);
    }
  };

  if (Array.isArray(campaign.segmento_cursos)) {
    campaign.segmento_cursos.forEach(pushRaw);
  }
  if (Array.isArray(campaign.cursos_vida)) {
    campaign.cursos_vida.forEach(pushRaw);
  }

  pushRaw(campaign.curso_vida);
  pushRaw(campaign.curso_vida_id);
  pushRaw(campaign.edad_curso_vida);

  const tipoOrigen = String(campaign.tipo_origen || '').toLowerCase().trim();
  if (tipoOrigen !== 'grupo_riesgo') {
    pushRaw(campaign.origen_id);
    pushRaw(campaign.origen_nombre);
  }

  if (keys.length === 0 && Array.isArray(campaign.pacientes_detalle)) {
    campaign.pacientes_detalle.forEach((p) => {
      if (p) {
        pushRaw(p.curso_vida_key || p.curso_vida || p.program || p.programa);
      }
    });
  }

  return keys;
}

export function isCampaignAllowedForUser(campaign, user) {
  const access = getAllowedCursoKeysForUser(user);
  if (!access.restricted) return true;
  if (!campaign || access.keys.length === 0) return false;
  const campKeys = getCampaignCursoKeys(campaign);
  if (campKeys.length === 0) return false;
  return campKeys.some((k) => access.keySet.has(k));
}

function normalizePlainText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function computeAgeFromDate(birthdate) {
  if (!birthdate) return null;
  const b = new Date(birthdate);
  if (isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) {
    age--;
  }
  return age;
}

/**
 * Determina si el paciente pertenece a la Ruta Materno Perinatal (RIAMP) / G. Preventivo de la Mujer
 * (transversal: NO reemplaza su Curso de Vida por edad A-F).
 */
export function isPatientInPreventivoMujer(patient) {
  if (!patient) return false;
  if (patient.es_gestante === true || patient.is_riamp === true) return true;

  const explicitKey = canonicalizeCursoKey(patient.curso_vida_key || patient.cursoVidaId);
  if (explicitKey === 'preventivo_mujer') return true;

  const rawCurso = patient.curso_vida || patient.cursoVida || patient.ciclo_vida || patient.grupo_vida || '';
  const normCurso = normalizePlainText(rawCurso);
  if (
    normCurso.includes('mujer') ||
    normCurso.includes('materno') ||
    normCurso.includes('gestan') ||
    normCurso.includes('riamp') ||
    normCurso === 'g'
  ) {
    return true;
  }

  const pProg = normalizePlainText(patient.program || patient.programa || patient.program_raw || '');
  if (
    pProg &&
    (pProg.includes('embarazo') ||
      pProg.includes('materno') ||
      pProg.includes('gestan') ||
      pProg.includes('preeclampsia') ||
      pProg.includes('riamp') ||
      pProg.includes('preventivo de la mujer'))
  ) {
    return true;
  }

  const rawRiesgos = [];
  if (Array.isArray(patient.grupos_riesgo)) rawRiesgos.push(...patient.grupos_riesgo);
  if (Array.isArray(patient.gruposRiesgo)) rawRiesgos.push(...patient.gruposRiesgo);
  if (patient.grupo_riesgo) rawRiesgos.push(patient.grupo_riesgo);
  if (patient.grupoRiesgo) rawRiesgos.push(patient.grupoRiesgo);

  for (const r of rawRiesgos) {
    const rn = normalizePlainText(typeof r === 'object' ? (r?.nombre || r?.codigo || '') : r);
    if (
      rn &&
      (rn.includes('materno') ||
        rn.includes('gestan') ||
        rn.includes('prenatal') ||
        rn.includes('riamp') ||
        rn.includes('preventivo de la mujer'))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Clasifica el Curso de Vida cronológico principal del paciente (A - F) según su edad real.
 * Las mujeres en G. Preventivo de la Mujer (RIAMP) conservan SIEMPRE su curso de vida por edad
 * (ej. 25 años -> 'juventud'), y adicionalmente pertenecen a 'preventivo_mujer' y 'vacunaciones'.
 */
export function classifyPatientCursoVidaKey(patient) {
  if (!patient) return 'adultez';

  // 1. Cálculo prioritario por edad cronológica si hay fecha de nacimiento o edad explícita
  let age = computeAgeFromDate(
    patient.birthdate || patient.fecha_nacimiento || patient.birth_date || patient.fechaNacimiento
  );
  if ((age === null || age === undefined) && patient.edad !== undefined && patient.edad !== null && patient.edad !== '') {
    const numEdad = Number(patient.edad);
    if (Number.isFinite(numEdad)) age = numEdad;
  }
  if (age !== null && age !== undefined) {
    if (age <= 5) return 'primera_infancia';
    if (age <= 11) return 'infancia';
    if (age <= 17) return 'adolescencia';
    if (age <= 28) return 'juventud';
    if (age <= 59) return 'adultez';
    return 'vejez';
  }

  // 2. Respaldo por texto explícito de curso de vida cronológico si no existe fecha de nacimiento
  const rawCurso = patient.curso_vida || patient.cursoVida || patient.ciclo_vida || patient.grupo_vida || '';
  const normCurso = normalizePlainText(rawCurso);
  const pProg = normalizePlainText(patient.program || patient.programa || patient.program_raw || '');
  const lifeText = normCurso || pProg;

  if (lifeText.includes('primera') || lifeText === 'a' || lifeText.includes('0 a 5')) return 'primera_infancia';
  if ((lifeText.includes('infancia') && !lifeText.includes('primera')) || lifeText === 'b' || lifeText.includes('6 a 11')) return 'infancia';
  if (lifeText.includes('adolesc') || lifeText === 'c' || lifeText.includes('12 a 17')) return 'adolescencia';
  if (lifeText.includes('juven') || lifeText === 'd' || lifeText.includes('18 a 28')) return 'juventud';
  if (lifeText.includes('adult') || lifeText === 'e' || lifeText.includes('29 a 59')) return 'adultez';
  if (lifeText.includes('vej') || lifeText.includes('mayor') || lifeText.includes('geriatr') || lifeText === 'f' || lifeText.includes('60')) return 'vejez';

  if (isPatientInPreventivoMujer(patient)) return 'preventivo_mujer';

  return 'adultez';
}

/**
 * Retorna TODOS los Cursos de Vida a los que pertenece el paciente:
 *  1) Su Curso de Vida cronológico según edad (A - F).
 *  2) 'preventivo_mujer' (G · RIAMP) si es gestante o está en Preventivo de la Mujer.
 *  3) 'vacunaciones' (H · PAI) por defecto para TODOS los pacientes (Primera Infancia a Vejez).
 */
export function getPatientCursoVidaKeys(patient) {
  if (!patient) return ['adultez', 'vacunaciones'];
  const keys = [];
  const primary = classifyPatientCursoVidaKey(patient);
  if (primary && !keys.includes(primary)) {
    keys.push(primary);
  }
  if (isPatientInPreventivoMujer(patient) && !keys.includes('preventivo_mujer')) {
    keys.push('preventivo_mujer');
  }
  if (!keys.includes('vacunaciones')) {
    keys.push('vacunaciones');
  }
  return keys;
}

/**
 * Verifica si un paciente pertenece a un Curso de Vida dado (soporta A-F, G RIAMP y H Vacunaciones).
 */
export function patientBelongsToCurso(patient, cursoIdOrCode) {
  const canon = canonicalizeCursoKey(cursoIdOrCode);
  if (!canon) return false;
  if (canon === 'todos' || canon === 'vacunaciones') return true;
  return getPatientCursoVidaKeys(patient).includes(canon);
}

export const MINOR_CURSO_KEYS = new Set(['primera_infancia', 'infancia', 'adolescencia']);

/**
 * Devuelve el saludo horario exacto en hora Colombia (America/Bogota):
 * 'Buenos Días', 'Buenas Tardes' o 'Buena Noche'.
 */
export function getTimeOfDayGreeting(nowDate = new Date()) {
  let hour = nowDate.getHours();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Bogota',
      hour: 'numeric',
      hour12: false,
    }).formatToParts(nowDate);
    const hourPart = parts.find((p) => p.type === 'hour')?.value;
    const parsed = Number(hourPart);
    if (Number.isFinite(parsed)) {
      hour = parsed === 24 ? 0 : parsed;
    }
  } catch {
    // Fallback al reloj local si Intl no soporta timeZone
  }
  if (hour < 12) return 'Buenos Días';
  if (hour < 18) return 'Buenas Tardes';
  return 'Buena Noche';
}

/**
 * Determina si un paciente o clave de curso de vida pertenece a los Cursos A, B o C
 * (Primera Infancia, Infancia o Adolescencia).
 */
export function isMinorCursoVidaABC(patientOrCurso) {
  if (!patientOrCurso) return false;
  if (typeof patientOrCurso === 'string') {
    const k = canonicalizeCursoKey(patientOrCurso);
    return Boolean(k && MINOR_CURSO_KEYS.has(k));
  }
  const explicitKey = canonicalizeCursoKey(
    patientOrCurso.curso_vida_key || patientOrCurso.cursoVidaId || patientOrCurso.curso_code
  );
  if (explicitKey) {
    if (explicitKey === 'preventivo_mujer') return false;
    if (MINOR_CURSO_KEYS.has(explicitKey)) return true;
  }
  const resolved = classifyPatientCursoVidaKey(patientOrCurso);
  return MINOR_CURSO_KEYS.has(resolved);
}

/**
 * Saludo inicial obligatorio del Agente IA para pacientes de Cursos de Vida A, B y C:
 * "Hola! <tiempo>, me comunico con la persona o acudiente responsable de <nombre_paciente>."
 */
export function buildMinorAcudienteOpening(patientOrName, nowDate = new Date()) {
  const rawName =
    typeof patientOrName === 'string'
      ? patientOrName
      : patientOrName?.nombre || patientOrName?.name || patientOrName?.pacienteNombre || 'el paciente';
  const nombrePaciente = String(rawName || 'el paciente').trim() || 'el paciente';
  const tiempo = getTimeOfDayGreeting(nowDate);
  return `Hola! ${tiempo}, me comunico con la persona o acudiente responsable de ${nombrePaciente}.`;
}

/**
 * Devuelve la apertura obligatoria para A/B/C o el saludo fallback para otros cursos.
 */
export function getAgentCallOpening(patient, fallbackOpening = null, nowDate = new Date()) {
  if (isMinorCursoVidaABC(patient)) {
    return buildMinorAcudienteOpening(patient, nowDate);
  }
  if (fallbackOpening) return fallbackOpening;
  const rawName = patient?.nombre || patient?.name || patient?.pacienteNombre || 'Paciente';
  const tiempo = getTimeOfDayGreeting(nowDate);
  return `Hola! ${tiempo}, me comunico con ${String(rawName).trim()}.`;
}
