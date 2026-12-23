import { describe, it, expect } from 'vitest';
import {
  normalizePhone10,
  extractColombianSurnames,
  groupPatientsIntoFamilies,
} from './familyGroupService';

describe('familyGroupService · Grupos Familiares (mismo teléfono + >=1 apellido)', () => {
  it('normaliza teléfonos colombianos y descarta teléfonos genéricos/placeholder', () => {
    expect(normalizePhone10('+57 314-620-8876')).toBe('3146208876');
    expect(normalizePhone10('3105043060')).toBe('3105043060');
    expect(normalizePhone10('3000000031')).toBeNull();
    expect(normalizePhone10('1234567890')).toBeNull();
    expect(normalizePhone10('3111111111')).toBeNull();
    expect(normalizePhone10('12345')).toBeNull();
  });

  it('extrae apellidos colombianos ignorando tildes y partículas', () => {
    expect(extractColombianSurnames('Anggi Daniela Morales Sánchez')).toEqual(['morales', 'sanchez']);
    expect(extractColombianSurnames('Gabriela Quenguan Morales')).toEqual(['quenguan', 'morales']);
    expect(extractColombianSurnames('Flor Del Carmen Cortés')).toEqual(['carmen', 'cortes']);
    expect(extractColombianSurnames('Mabel None Montoya Botina')).toEqual(['montoya', 'botina']);
  });

  it('agrupa menores con su acudiente adulto si comparten teléfono y al menos 1 apellido, y excluye personas sin apellido en común', () => {
    const refDate = new Date('2026-12-23T12:00:00Z');
    const patients = [
      // Familia 1: madre + 2 hijas comparten teléfono y apellido "Morales", + 1 persona ajena con el mismo teléfono
      {
        patient_id: 'p1',
        name: 'Anggi Daniela Morales Sánchez',
        phone: '+573146208876',
        birthdate: '1996-04-04',
        comuna: 'Comuna 10',
        barrio: 'El Prado',
      },
      {
        patient_id: 'p2',
        name: 'Gabriela Quenguan Morales',
        phone: '3146208876',
        birthdate: '2017-01-23',
        comuna: 'Comuna 10',
        barrio: 'El Prado',
      },
      {
        patient_id: 'p3',
        name: 'Mariana Quenguan Morales',
        phone: '+57 314 620 8876',
        birthdate: '2018-10-25',
        comuna: 'Comuna 10',
        barrio: 'El Prado',
      },
      {
        patient_id: 'p4',
        name: 'Pedro Antonio Pérez Gómez',
        phone: '3146208876',
        birthdate: '1980-05-10',
        comuna: 'Comuna 10',
        barrio: 'El Prado',
      },
      // Familia 2: dos hermanos menores sin adulto acudiente registrado en el teléfono
      {
        patient_id: 'p5',
        name: 'Elsimar Susej Colmenarez Martínez',
        phone: '+573001091531',
        birthdate: '2020-01-13',
        comuna: 'Comuna 8',
        barrio: 'Santa Fe',
      },
      {
        patient_id: 'p6',
        name: 'Elsybell Marviannys Colmenarez Martínez',
        phone: '3001091531',
        birthdate: '2022-12-31',
        comuna: 'Comuna 8',
        barrio: 'Santa Fe',
      },
    ];

    const groups = groupPatientsIntoFamilies(patients, refDate);
    expect(groups).toHaveLength(2);

    const famMorales = groups.find((g) => g.phone10 === '3146208876');
    expect(famMorales).toBeTruthy();
    expect(famMorales.member_count).toBe(3); // Excluyó a Pedro Pérez Gómez
    expect(famMorales.adults_count).toBe(1);
    expect(famMorales.minors_count).toBe(2);
    expect(famMorales.guardian_status).toBe('con_acudiente');
    expect(famMorales.primary_guardian_patient_id).toBe('p1');
    expect(famMorales.members[0].member_role).toBe('acudiente_principal');
    expect(famMorales.members[1].member_role).toBe('menor_a_cargo');
    expect(famMorales.members[2].member_role).toBe('menor_a_cargo');

    const famColmenarez = groups.find((g) => g.phone10 === '3001091531');
    expect(famColmenarez).toBeTruthy();
    expect(famColmenarez.member_count).toBe(2);
    expect(famColmenarez.adults_count).toBe(0);
    expect(famColmenarez.minors_count).toBe(2);
    expect(famColmenarez.guardian_status).toBe('menor_sin_acudiente');
    expect(famColmenarez.primary_guardian_patient_id).toBeNull();
  });
});
