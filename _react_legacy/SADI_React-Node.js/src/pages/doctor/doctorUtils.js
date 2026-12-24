import {
  normalizeCursosArray,
  classifyPatientCursoVidaKey,
  getPatientCursoVidaKeys,
  getAllowedCursoKeysForUser,
  canonicalizeCursoKey,
  CURSO_KEY_TO_CODE,
  CURSO_CODE_TO_KEY,
  getCampaignCursoKeys,
  isCampaignAllowedForUser,
} from '@/services/cursoVidaConfig';

export {
  getAllowedCursoKeysForUser,
  canonicalizeCursoKey,
  CURSO_KEY_TO_CODE,
  CURSO_CODE_TO_KEY,
  getCampaignCursoKeys,
  isCampaignAllowedForUser,
};

export const normalizeText = (value) => {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
};

export const calculateAgeFromBirthdate = (birthdate) => {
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
};

export const getCursoVidaFromPatient = (patient) => classifyPatientCursoVidaKey(patient);

export const GENERAL_DOCTORS = [
  {
    id: 'd0100000-0000-0000-0000-000000000001',
    name: 'Alejandro Morales Restrepo',
    rol: 'Enfermero',
    email: 'alejandro.morales@sadi.med.co',
    staff_email: 'doctor9@sadi.com.co',
    specialty: 'Atención Primaria y Seguimiento'
  },
  {
    id: 'd0200000-0000-0000-0000-000000000002',
    name: 'Valentina Gómez Salazar',
    rol: 'Enfermera',
    email: 'valentina.gomez@sadi.med.co',
    staff_email: 'doctor10@sadi.com.co',
    specialty: 'Atención Primaria y Triage'
  },
  {
    id: 'd0300000-0000-0000-0000-000000000003',
    name: 'Daniel Felipe Vargas Ruiz',
    rol: 'Enfermero',
    email: 'daniel.vargas@sadi.med.co',
    staff_email: 'doctor11@sadi.com.co',
    specialty: 'Atención Primaria y Demanda Inducida'
  }
];

export const GENERAL_DOCTORS_EMAILS = GENERAL_DOCTORS.map(d => d.email);

export const isPatientGeneralCharacter = (patient) => {
  if (!patient) return true;
  if (patient.es_general === true) return true;

  const prog = normalizeText(patient.program || patient.programa || '');
  if (!prog || prog === 'sin programa' || prog === 'general' || 
      prog.includes('consulta general') || prog.includes('medicina general') || 
      prog.includes('admision') || prog.includes('triage') || prog.includes('atencion primaria')) {
    return true;
  }

  // Si tiene un programa explícito de la 3280 o patología específica, no es de carácter general
  const is3280 = prog.includes('infan') || prog.includes('crecimiento') || prog.includes('adolesc') || 
                 prog.includes('sexual') || prog.includes('reprod') || prog.includes('hiperten') || 
                 prog.includes('cardio') || prog.includes('diabet') || prog.includes('vejez') || 
                 prog.includes('geriatr') || prog.includes('materno') || prog.includes('prenatal') || 
                 prog.includes('gestan') || prog.includes('oral') || prog.includes('odont') || 
                 prog.includes('onco') || prog.includes('cancer') || prog.includes('tamizaje') ||
                 prog.includes('asma') || prog.includes('3280');

  return !is3280;
};

export const getGeneralDoctorForPatient = (patient) => {
  if (!patient) return GENERAL_DOCTORS_EMAILS[0];

  const docId = String(patient.doctor_asignado_id || patient.doctor_id || '');
  if (docId === 'd0100000-0000-0000-0000-000000000001' || docId === 'd39515b8-39cb-41e7-b1f8-ceb5fa778371') return 'alejandro.morales@sadi.med.co';
  if (docId === 'd0200000-0000-0000-0000-000000000002') return 'valentina.gomez@sadi.med.co';
  if (docId === 'd0300000-0000-0000-0000-000000000003') return 'daniel.vargas@sadi.med.co';

  // Distribución balanceada entre los 3 médicos generales
  const key = String(patient.document || patient.documento || patient.patient_id || patient.id || '');
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % GENERAL_DOCTORS_EMAILS.length;
  return GENERAL_DOCTORS_EMAILS[idx];
};

/**
 * DETERMINACIÓN EXCLUSIVA Y DETERMINÍSTICA DE DOCTOR ASIGNADO
 * Regla: 1 Paciente pertenece a EXACTAMENTE 1 Doctor.
 * - Si es de carácter general: Se asigna a uno de los 3 Médicos Generales.
 * - Si ingresa/pertenece a un programa de la Res. 3280: Se asigna al especialista según edad/área clínica.
 */
export const getAssignedDoctorEmailForPatient = (patient) => {
  if (!patient) return null;

  // 1. Si el paciente ya tiene un ID explícito de doctor asignado
  if (patient.doctor_asignado_id || patient.doctor_id) {
    const targetId = patient.doctor_asignado_id || patient.doctor_id;
    const idMap = {
      'd1111111-1111-1111-1111-111111111111': 'paola.gil@sadi.med.co',
      'a9165a9c-ebb5-4419-8499-dfce0b5c9c0c': 'paola.gil@sadi.med.co',
      'd2222222-2222-2222-2222-222222222222': 'juan.bermudez@sadi.med.co',
      'd3333333-3333-3333-3333-333333333333': 'sandra.castano@sadi.med.co',
      'd4444444-4444-4444-4444-444444444444': 'fernando.rincon@sadi.med.co',
      'd5555555-5555-5555-5555-555555555555': 'beatriz.arango@sadi.med.co',
      'd6666666-6666-6666-6666-666666666666': 'mauricio.villa@sadi.med.co',
      'd7777777-7777-7777-7777-777777777777': 'natalia.ocampo@sadi.med.co',
      'd8888888-8888-8888-8888-888888888888': 'carlos.salazar@sadi.med.co',
      'd0100000-0000-0000-0000-000000000001': 'alejandro.morales@sadi.med.co',
      'd39515b8-39cb-41e7-b1f8-ceb5fa778371': 'alejandro.morales@sadi.med.co',
      'd0200000-0000-0000-0000-000000000002': 'valentina.gomez@sadi.med.co',
      'd0300000-0000-0000-0000-000000000003': 'daniel.vargas@sadi.med.co'
    };
    if (idMap[targetId]) {
      return idMap[targetId];
    }
  }

  // 2. Si es de carácter general (sin programa 3280 aún): va a un Médico General sin falta
  if (isPatientGeneralCharacter(patient)) {
    return getGeneralDoctorForPatient(patient);
  }

  // 3. Casos especiales transversales de la Resolución 3280
  const progNorm = normalizeText(patient.program || patient.programa || '');
  if (progNorm.includes('oral') || progNorm.includes('odont') || progNorm.includes('fluor') || progNorm.includes('bucal')) {
    return 'natalia.ocampo@sadi.med.co';
  }
  if (progNorm.includes('onco') || progNorm.includes('cancer') || progNorm.includes('tamizaje')) {
    return 'carlos.salazar@sadi.med.co';
  }
  if (patient.es_gestante === true || progNorm.includes('materno') || progNorm.includes('gestan') || progNorm.includes('prenatal')) {
    return 'mauricio.villa@sadi.med.co';
  }

  // 4. Por Curso de Vida y Criterio de Edad de la Resolución 3280 de 2018
  const curso = getCursoVidaFromPatient(patient);

  switch (curso) {
    case 'primera_infancia':
    case 'infancia':
      // Niños de 0 a 11 años: Pediatría y Puericultura
      return 'paola.gil@sadi.med.co';

    case 'adolescencia':
      // Jóvenes de 12 a 17 años: Hebiatría y Medicina Familiar
      return 'juan.bermudez@sadi.med.co';

    case 'juventud':
      // Adultos jóvenes de 18 a 28 años: Salud Sexual y Reproductiva
      return 'sandra.castano@sadi.med.co';

    case 'adultez':
      // Adultos de 29 a 59 años: Medicina Interna y Riesgo Cardiovascular
      return 'fernando.rincon@sadi.med.co';

    case 'vejez':
      // Adultos mayores de 60 años o más: Geriatría y Envejecimiento Activo
      return 'beatriz.arango@sadi.med.co';

    case 'materno_perinatal':
      return 'mauricio.villa@sadi.med.co';

    default:
      return getGeneralDoctorForPatient(patient);
  }
};

/**
 * Valida si un paciente pertenece a un doctor/enfermero según los Cursos de Vida asignados.
 * REGLA ESTRICTA SADI 3280:
 * - Si no tiene cursos de vida asignados (array vacío []): NO tiene ningún paciente asignado (0 pacientes).
 * - Si tiene 'todos': Acceso universal a todos los pacientes de todos los cursos.
 * - Si tiene cursos específicos: Acceso a todos los pacientes de esos cursos (cualquier grupo de riesgo).
 */
export const isPatientAssignedToDoctor = (patient, doctorUser) => {
  if (!patient || !doctorUser) return false;
  const access = getAllowedCursoKeysForUser(doctorUser);
  if (!access.restricted) return true;
  if (access.keys.length === 0) return false;
  if (access.keySet.has('vacunaciones')) return true;

  const patientCursos = getPatientCursoVidaKeys(patient);
  return patientCursos.some((k) => access.keySet.has(k));
};

export const isPatientUniquelyAssignedToDoctor = (patient, doctor) => {
  return isPatientAssignedToDoctor(patient, doctor);
};

export const programToSpecialty = (programName = '') => {
  const norm = normalizeText(programName);
  if (norm.includes('pediatr') || norm.includes('infan') || norm.includes('vacun') || norm.includes('crecimiento')) return 'pediatria';
  if (norm.includes('adolesc')) return 'adolescencia';
  if (norm.includes('sexual') || norm.includes('reprod') || norm.includes('planif')) return 'sexual';
  if (norm.includes('cardio') || norm.includes('hiperten') || norm.includes('diabet') || norm.includes('cronico')) return 'interna';
  if (norm.includes('geriatr') || norm.includes('vejez') || norm.includes('mayor')) return 'geriatria';
  if (norm.includes('materno') || norm.includes('parto') || norm.includes('prenatal') || norm.includes('gestan')) return 'materno';
  if (norm.includes('oral') || norm.includes('odont') || norm.includes('bucal')) return 'odontologia';
  if (norm.includes('onco') || norm.includes('cancer') || norm.includes('citolog') || norm.includes('mamograf')) return 'oncologia';
  return 'general';
};

export const pickDoctorIdForPatient = (patientId, doctorIds = []) => {
  if (!doctorIds || doctorIds.length === 0) return null;
  if (doctorIds.length === 1) return doctorIds[0];
  const str = String(patientId || '');
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % doctorIds.length;
  return doctorIds[idx];
};
