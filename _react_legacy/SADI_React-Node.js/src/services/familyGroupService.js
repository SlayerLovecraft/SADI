// ==============================================================================
// familyGroupService.js — GRUPOS FAMILIARES & FACETAS AGRUPADAS DE PACIENTES
// Regla de agrupación familiar SADI:
//   1. Mismo número telefónico normalizado (últimos 10 dígitos válidos).
//   2. Al menos 1 apellido en común (normalizado sin tildes ni partículas).
//   3. Detección automática del Acudiente Principal (adulto >= 18 años) para
//      pacientes menores de edad (< 18 años) dentro del mismo grupo familiar.
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { UUID_REGEX, getStrictStoredHospitalUuid, sanitizeUuid } from '@/lib/sadiCore';
import { runWithSupabaseAuthRecovery } from '@/lib/utils';

const PLACEHOLDER_PHONES = new Set([
  '0000000000',
  '1111111111',
  '2222222222',
  '3000000000',
  '3000000031',
  '3111111111',
  '1234567890',
  '1234567891',
  '3123456789',
  '3001234567',
  '9999999999',
]);

const SURNAME_STOPWORDS = new Set([
  'none', 'null', 'de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa', 'mc', 'mac',
]);

export function normalizePhone10(rawPhone) {
  if (!rawPhone) return null;
  const digits = String(rawPhone).replace(/[^0-9]/g, '');
  if (digits.length < 7) return null;
  const norm = digits.length >= 10 ? digits.slice(-10) : digits;
  if (PLACEHOLDER_PHONES.has(norm) || /^([0-9])\1{6,}$/.test(norm)) return null;
  return norm;
}

export function extractColombianSurnames(rawName) {
  if (!rawName) return [];
  const cleaned = String(rawName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim();
  if (!cleaned) return [];
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !SURNAME_STOPWORDS.has(t));

  let slice = [];
  if (tokens.length >= 4) {
    slice = tokens.slice(tokens.length - 2);
  } else if (tokens.length === 3) {
    slice = tokens.slice(1, 3);
  } else if (tokens.length === 2) {
    slice = tokens.slice(1, 2);
  }

  const unique = [];
  for (const t of slice) {
    if (t.length >= 3 && !unique.includes(t)) {
      unique.push(t);
    }
  }
  return unique;
}

function capitalizeWord(word) {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

export function computePatientAgeYears(birthdate, refDate = new Date()) {
  if (!birthdate) return null;
  const d = new Date(birthdate);
  if (Number.isNaN(d.getTime())) return null;
  let age = refDate.getFullYear() - d.getFullYear();
  const m = refDate.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && refDate.getDate() < d.getDate())) age -= 1;
  return age >= 0 ? age : null;
}

/**
 * Agrupación determinística en cliente (espejo exacto de la función SQL
 * `rebuild_all_patient_family_groups`) para pruebas unitarias y fallback local.
 */
export function groupPatientsIntoFamilies(patients = [], refDate = new Date()) {
  const byPhone = new Map();
  for (const p of patients || []) {
    const phone10 = normalizePhone10(p?.phone || p?.telefono);
    if (!phone10) continue;
    const surnames = extractColombianSurnames(p?.name || p?.nombre);
    if (surnames.length === 0) continue;
    if (!byPhone.has(phone10)) byPhone.set(phone10, []);
    byPhone.get(phone10).push({ patient: p, surnames, phone10 });
  }

  const groups = [];
  for (const [phone10, bucket] of byPhone.entries()) {
    if (bucket.length < 2 || bucket.length > 25) continue;

    // Contar cuántos pacientes distintos comparten cada apellido dentro del mismo teléfono
    const surnameFreq = new Map();
    for (const item of bucket) {
      for (const s of item.surnames) {
        surnameFreq.set(s, (surnameFreq.get(s) || 0) + 1);
      }
    }

    const sharedSurnamesRaw = Array.from(surnameFreq.entries())
      .filter(([, cnt]) => cnt >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([s]) => s);

    if (sharedSurnamesRaw.length === 0) continue;
    const sharedSet = new Set(sharedSurnamesRaw);

    const qualified = [];
    for (const item of bucket) {
      const matched = item.surnames.filter((s) => sharedSet.has(s)).map(capitalizeWord);
      if (matched.length === 0) continue;
      const p = item.patient;
      const age = computePatientAgeYears(p.birthdate || p.fechaNacimiento, refDate);
      const isMinor =
        age !== null
          ? age < 18
          : ['primera_infancia', 'infancia', 'adolescencia'].includes(String(p.curso_vida || '').toLowerCase());
      qualified.push({
        patient_id: p.patient_id || p.id,
        name: p.name || p.nombre || '',
        document: p.document || p.cc || '',
        tipo_documento: p.tipo_documento || 'CC',
        phone: p.phone || p.telefono || '',
        email: p.email || '',
        birthdate: p.birthdate || p.fechaNacimiento || null,
        age_years: age,
        sex: p.sex || p.sexo || '',
        curso_vida: p.curso_vida || '',
        grupos_riesgo: Array.isArray(p.grupos_riesgo) ? p.grupos_riesgo : [],
        barrio: p.barrio || '',
        comuna: p.comuna || '',
        city: p.city || p.ciudad || '',
        is_minor: isMinor,
        matched_surnames: matched,
      });
    }

    if (qualified.length < 2) continue;

    const adults = qualified.filter((m) => !m.is_minor);
    const minors = qualified.filter((m) => m.is_minor);

    adults.sort((a, b) => {
      const aInRange = a.age_years !== null && a.age_years >= 20 && a.age_years <= 65 ? 0 : 1;
      const bInRange = b.age_years !== null && b.age_years >= 20 && b.age_years <= 65 ? 0 : 1;
      if (aInRange !== bInRange) return aInRange - bInRange;
      return Math.abs((a.age_years ?? 38) - 38) - Math.abs((b.age_years ?? 38) - 38);
    });

    const primaryGuardian = adults[0] || null;
    const sharedSurnames = sharedSurnamesRaw.map(capitalizeWord);
    const guardianStatus =
      minors.length > 0 && adults.length > 0
        ? 'con_acudiente'
        : minors.length > 0
          ? 'menor_sin_acudiente'
          : 'solo_adultos';

    const members = qualified
      .map((m) => ({
        ...m,
        member_role: m.is_minor
          ? 'menor_a_cargo'
          : primaryGuardian && m.patient_id === primaryGuardian.patient_id
            ? 'acudiente_principal'
            : 'adulto_familiar',
      }))
      .sort((a, b) => {
        const order = { acudiente_principal: 0, adulto_familiar: 1, menor_a_cargo: 2 };
        if (order[a.member_role] !== order[b.member_role]) return order[a.member_role] - order[b.member_role];
        return (b.age_years ?? -1) - (a.age_years ?? -1);
      });

    groups.push({
      family_id: `fam-${phone10}`,
      phone10,
      family_label: `Familia ${sharedSurnames.slice(0, 2).join(' ')}`,
      shared_surnames: sharedSurnames,
      member_count: members.length,
      adults_count: adults.length,
      minors_count: minors.length,
      primary_guardian_patient_id: primaryGuardian?.patient_id || null,
      primary_guardian_name: primaryGuardian?.name || null,
      guardian_status: guardianStatus,
      comunas: [...new Set(members.map((m) => m.comuna).filter(Boolean))],
      barrios: [...new Set(members.map((m) => m.barrio).filter(Boolean))],
      cities: [...new Set(members.map((m) => m.city).filter(Boolean))],
      members,
    });
  }

  return groups;
}

function resolveHospitalId(overrideHospitalId = null) {
  const s = String(overrideHospitalId || '').trim();
  if (s && s !== 'hosp-001' && UUID_REGEX.test(s)) return sanitizeUuid(s);
  return getStrictStoredHospitalUuid();
}

export const familyGroupService = {
  async getFilterFacets(overrideHospitalId = null) {
    const hospitalId = resolveHospitalId(overrideHospitalId);
    if (!hospitalId) {
      return { success: false, error: 'Hospital no identificado', data: null };
    }
    try {
      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () => supabase.rpc('get_patient_filter_facets', { p_hospital_id: hospitalId }),
        15000,
        'Tiempo de espera agotado al consultar facetas de filtros'
      );
      if (error || !data) {
        return { success: false, error: error?.message || 'Sin facetas disponibles', data: null };
      }
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Error consultando facetas', data: null };
    }
  },

  async getFamilyGroupsPaginated({
    search = '',
    guardianStatus = 'todos',
    comuna = '',
    barrio = '',
    city = '',
    department = '',
    grupoRiesgo = '',
    minMembers = 2,
    page = 1,
    pageSize = 18,
    hospitalId: overrideHospitalId = null,
  } = {}) {
    const hospitalId = resolveHospitalId(overrideHospitalId);
    if (!hospitalId) {
      return { success: false, error: 'Hospital no identificado', data: [], totalCount: 0 };
    }
    try {
      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () =>
          supabase.rpc('get_family_groups_paginated', {
            p_hospital_id: hospitalId,
            p_search: search?.trim() || null,
            p_guardian_status: guardianStatus || 'todos',
            p_comuna: comuna?.trim() || null,
            p_barrio: barrio?.trim() || null,
            p_city: city?.trim() || null,
            p_department: department?.trim() || null,
            p_grupo_riesgo: grupoRiesgo?.trim() || null,
            p_min_members: Math.max(2, Number(minMembers) || 2),
            p_page: Math.max(1, Number(page) || 1),
            p_page_size: Math.max(1, Math.min(100, Number(pageSize) || 18)),
          }),
        20000,
        'Tiempo de espera agotado al consultar grupos familiares'
      );
      if (error) {
        return { success: false, error: error.message || 'Error consultando grupos familiares', data: [], totalCount: 0 };
      }
      const rows = Array.isArray(data) ? data : [];
      const totalCount = rows.length > 0 ? Number(rows[0].total_count || 0) : 0;
      const mapped = rows.map((r) => ({
        ...r,
        members: Array.isArray(r.members) ? r.members : [],
        shared_surnames: Array.isArray(r.shared_surnames) ? r.shared_surnames : [],
        comunas: Array.isArray(r.comunas) ? r.comunas : [],
        barrios: Array.isArray(r.barrios) ? r.barrios : [],
        cities: Array.isArray(r.cities) ? r.cities : [],
        departments: Array.isArray(r.departments) ? r.departments : [],
        grupos_riesgo: Array.isArray(r.grupos_riesgo) ? r.grupos_riesgo : [],
      }));
      return { success: true, data: mapped, totalCount };
    } catch (err) {
      return { success: false, error: err?.message || 'Error consultando grupos familiares', data: [], totalCount: 0 };
    }
  },
};
