import { describe, it, expect } from 'vitest';
import {
  CURSO_VIDA_CONFIG,
  ALL_7_CURSOS_IDS,
  ALL_8_CURSOS_IDS,
  classifyPatientCursoVidaKey,
  getPatientCursoVidaKeys,
  isPatientInPreventivoMujer,
  patientBelongsToCurso,
  getAllowedCursoKeysForUser,
  canonicalizeCursoKey,
  VACUNACIONES_ALLOWED_CHANNELS,
} from './cursoVidaConfig';
import { CURSOS_DE_VIDA_3280, PROGRAMAS_Y_TAMIZAJES_3280 } from './rias3280Catalog';
import { getPatientCursosVida, getPatientCallPriority } from './callCapacityService';
import { isPatientAssignedToDoctor } from '@/pages/doctor/doctorUtils';

describe('Res. 3280 · Vacunaciones (PAI) transversal + RIAMP multi-curso por edad', () => {
  it('incluye el curso de vida H. Vacunaciones para TODOS los pacientes desde Primera Infancia hasta Vejez', () => {
    expect(CURSO_VIDA_CONFIG.vacunaciones.letra).toBe('H');
    expect(ALL_8_CURSOS_IDS).toContain('vacunaciones');
    expect(ALL_7_CURSOS_IDS).not.toContain('vacunaciones');

    const ages = [
      { birthdate: '2024-03-10', expected: 'primera_infancia' },
      { birthdate: '2018-05-15', expected: 'infancia' },
      { birthdate: '2011-08-20', expected: 'adolescencia' },
      { birthdate: '2001-01-12', expected: 'juventud' },
      { birthdate: '1986-07-04', expected: 'adultez' },
      { birthdate: '1955-11-30', expected: 'vejez' },
    ];

    for (const sample of ages) {
      const pat = { birthdate: sample.birthdate, sex: 'M', grupos_riesgo: [] };
      expect(classifyPatientCursoVidaKey(pat)).toBe(sample.expected);
      const keys = getPatientCursoVidaKeys(pat);
      expect(keys).toEqual([sample.expected, 'vacunaciones']);
      expect(patientBelongsToCurso(pat, 'vacunaciones')).toBe(true);
      expect(patientBelongsToCurso(pat, 'H')).toBe(true);
    }
  });

  it('catálogo Demanda Res. 3280 incluye apartado Vacunaciones con canales exclusivos SMS y Correo Electrónico', () => {
    const vacCurso = CURSOS_DE_VIDA_3280.find((c) => c.id === 'vacunaciones');
    expect(vacCurso).toBeTruthy();
    expect(vacCurso.nombre).toBe('Vacunaciones');
    expect(vacCurso.canales_permitidos).toEqual(['sms', 'email']);

    const vacPrograms = PROGRAMAS_Y_TAMIZAJES_3280.filter((p) => p.curso_vida === 'vacunaciones');
    expect(vacPrograms.length).toBeGreaterThanOrEqual(6);
    for (const prog of vacPrograms) {
      expect(VACUNACIONES_ALLOWED_CHANNELS).toContain(prog.canal_recomendado);
      expect(prog.canales_permitidos).toEqual(['sms', 'email']);
      expect(prog.canal_recomendado).not.toBe('call_ia');
    }
  });

  it('mujer de 25 años en G. Preventivo de la Mujer / RIAMP pertenece simultáneamente a Juventud, RIAMP y Vacunaciones', () => {
    const mujer25 = {
      name: 'Camila Gestante Prueba',
      sex: 'F',
      birthdate: '2001-06-15',
      curso_vida: 'preventivo_mujer',
      grupos_riesgo: ['Población Materno-Perinatal'],
    };

    expect(isPatientInPreventivoMujer(mujer25)).toBe(true);
    expect(classifyPatientCursoVidaKey(mujer25)).toBe('juventud');
    expect(getPatientCursoVidaKeys(mujer25)).toEqual(['juventud', 'preventivo_mujer', 'vacunaciones']);
    expect(patientBelongsToCurso(mujer25, 'juventud')).toBe(true);
    expect(patientBelongsToCurso(mujer25, 'preventivo_mujer')).toBe(true);
    expect(patientBelongsToCurso(mujer25, 'materno_perinatal')).toBe(true);
    expect(patientBelongsToCurso(mujer25, 'vacunaciones')).toBe(true);

    // Mantiene prioridad P1 (Materno-Perinatal) y muestra los 3 badges (D, G, H)
    expect(getPatientCallPriority(mujer25)).toBe(1);
    const palettes = getPatientCursosVida(mujer25);
    expect(palettes.map((p) => p.id)).toEqual(['D', 'G', 'H']);
  });

  it('enfermero exclusivo de Vacunaciones accede a todos los pacientes y "todos" no roba Vacunaciones', () => {
    const vacNurse = { role: 'doctor', cursos_vida_asignados: ['vacunaciones'] };
    const coordNurse = { role: 'doctor', cursos_vida_asignados: ['todos'] };
    const juventudNurse = { role: 'doctor', cursos_vida_asignados: ['juventud'] };

    const vacAccess = getAllowedCursoKeysForUser(vacNurse);
    expect(vacAccess.isVacunacionesOnly).toBe(true);
    expect(vacAccess.hasVacunaciones).toBe(true);
    expect(vacAccess.keys).toEqual(['vacunaciones']);

    const coordAccess = getAllowedCursoKeysForUser(coordNurse);
    expect(coordAccess.hasVacunaciones).toBe(false);
    expect(coordAccess.keys).toEqual(ALL_7_CURSOS_IDS);

    const elder = { birthdate: '1950-01-01', sex: 'M', grupos_riesgo: [] };
    const mujer25Riamp = { birthdate: '2001-06-15', sex: 'F', grupos_riesgo: ['Población Materno-Perinatal'] };

    expect(isPatientAssignedToDoctor(elder, vacNurse)).toBe(true);
    expect(isPatientAssignedToDoctor(mujer25Riamp, vacNurse)).toBe(true);
    expect(isPatientAssignedToDoctor(mujer25Riamp, juventudNurse)).toBe(true);
    expect(isPatientAssignedToDoctor(elder, juventudNurse)).toBe(false);
    expect(canonicalizeCursoKey('H. Vacunaciones')).toBe('vacunaciones');
  });
});
