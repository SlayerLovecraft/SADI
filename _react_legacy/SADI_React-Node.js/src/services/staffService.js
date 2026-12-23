import { supabase } from '@/lib/supabase';
import { STORAGE_KEYS, sanitizeUuid } from '@/lib/sadiCore';
import { runWithSupabaseAuthRecovery } from '@/lib/utils';
import { normalizeCursosArray } from './cursoVidaConfig';

const LEGACY_STAFF_SNAPSHOT_KEY = 'sadi_staff_snapshot_v1';
const STAFF_SNAPSHOT_PREFIX = 'sadi_staff_snapshot_v2_';

const purgeLegacyStaffSnapshot = () => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_STAFF_SNAPSHOT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
};

const getHospitalSnapshotKey = (hospitalId) => {
  const safeId = sanitizeUuid(hospitalId);
  return safeId ? `${STAFF_SNAPSHOT_PREFIX}${safeId}` : null;
};

const saveStaffSnapshot = (hospitalId, staffList) => {
  purgeLegacyStaffSnapshot();
  try {
    if (typeof localStorage === 'undefined') return;
    const key = getHospitalSnapshotKey(hospitalId);
    if (!key) return;
    if (!Array.isArray(staffList) || staffList.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    const scoped = staffList.filter((s) => sanitizeUuid(s?.hospitalId || s?.hospital_id) === sanitizeUuid(hospitalId));
    if (scoped.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(scoped));
  } catch {
    // Ignore storage quota errors
  }
};

const loadStaffSnapshot = (hospitalId) => {
  purgeLegacyStaffSnapshot();
  try {
    if (typeof localStorage === 'undefined') return null;
    const safeId = sanitizeUuid(hospitalId);
    const key = getHospitalSnapshotKey(safeId);
    if (!key) return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const scoped = parsed.filter((s) => sanitizeUuid(s?.hospitalId || s?.hospital_id) === safeId);
    return scoped.length > 0 ? scoped : null;
  } catch {
    return null;
  }
};

const updateSnapshotAndActiveDoctor = (updatedStaff) => {
  try {
    if (typeof localStorage === 'undefined' || !updatedStaff) return;
    const hospId = sanitizeUuid(updatedStaff.hospitalId || updatedStaff.hospital_id);
    if (hospId) {
      const current = loadStaffSnapshot(hospId);
      if (current) {
        const next = current.map((s) =>
          (s.id === updatedStaff.id || s.doctor_id === updatedStaff.doctor_id) ? { ...s, ...updatedStaff } : s
        );
        saveStaffSnapshot(hospId, next);
      }
    }

    const rawUser = localStorage.getItem(STORAGE_KEYS.USER);
    if (rawUser) {
      const parsedUser = JSON.parse(rawUser);
      const isSameDoctor =
        parsedUser?.role === 'doctor' &&
        (
          (parsedUser.doctor_id && parsedUser.doctor_id === updatedStaff.doctor_id) ||
          (parsedUser.id && parsedUser.id === updatedStaff.id) ||
          (parsedUser.email && updatedStaff.email && parsedUser.email.toLowerCase() === updatedStaff.email.toLowerCase())
        );
      if (isSameDoctor) {
        const merged = {
          ...parsedUser,
          nombre: updatedStaff.nombre || parsedUser.nombre,
          doctor_specialty: updatedStaff.especialidad || parsedUser.doctor_specialty,
          rol: updatedStaff.rol || parsedUser.rol,
          cursos_vida_asignados: updatedStaff.cursos_vida_asignados,
          solo_lectura: updatedStaff.solo_lectura,
          puede_lanzar_llamadas: updatedStaff.puede_lanzar_llamadas,
          puede_enviar_mensajes: updatedStaff.puede_enviar_mensajes,
          puede_crear_campanas: updatedStaff.puede_crear_campanas,
          puede_editar_pacientes: updatedStaff.puede_editar_pacientes,
        };
        localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(merged));
      }
    }
  } catch {
    // Ignore storage errors
  }
};

const MALE_FIRST_NAMES = new Set([
  'alejandro', 'andres', 'carlos', 'daniel', 'david', 'diego', 'eduardo',
  'felipe', 'fernando', 'francisco', 'gabriel', 'german', 'gustavo', 'hector',
  'hernan', 'ivan', 'jaime', 'javier', 'jesus', 'jhon', 'jhonatan', 'jimmy',
  'jorge', 'jose', 'juan', 'julian', 'luis', 'manuel', 'mario', 'martin',
  'mateo', 'mauricio', 'miguel', 'nelson', 'nicolas', 'oscar', 'pablo',
  'pedro', 'rafael', 'raul', 'ricardo', 'roberto', 'rodrigo', 'ruben',
  'samuel', 'santiago', 'sebastian', 'sergio', 'victor', 'william', 'wilson',
]);

export const stripStaffTitlePrefix = (rawName = '') => {
  const clean = String(rawName || '')
    .trim()
    .replace(/^(?:(?:dr|dra|doctor|doctora|enf|enfermero|enfermera|jefe|lic)\.?\s+)+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean;
};

export const normalizeStaffRole = (rol, name = '') => {
  const r = String(rol || '').trim().toLowerCase();
  if (r === 'enfermero' || r.startsWith('enfermero ')) return 'Enfermero';

  const cleanFirst = stripStaffTitlePrefix(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s+/)[0];

  if (r === 'enfermera' || r === 'enfermera asistencial') {
    if (cleanFirst && MALE_FIRST_NAMES.has(cleanFirst)) return 'Enfermero';
    return 'Enfermera';
  }
  if (cleanFirst && MALE_FIRST_NAMES.has(cleanFirst)) return 'Enfermero';
  if (/^dr\.\s/i.test(String(name || '').trim())) return 'Enfermero';
  return 'Enfermera';
};

const mapSupabaseToFrontend = (doctor) => {
  const cleanName = stripStaffTitlePrefix(doctor.doctor_name || '');
  return {
    id: doctor.doctor_id,
    doctor_id: doctor.doctor_id,
    nombre: cleanName,
    email: doctor.doctor_email || '',
    especialidad: doctor.doctor_specialty || '',
    rol: normalizeStaffRole(doctor.rol, cleanName || doctor.doctor_name),
    cursos_vida_asignados: normalizeCursosArray(doctor.cursos_vida_asignados),
    grupos_riesgo_asignados: Array.isArray(doctor.grupos_riesgo_asignados) ? doctor.grupos_riesgo_asignados : [],
    solo_lectura: doctor.solo_lectura !== undefined ? Boolean(doctor.solo_lectura) : true,
    puede_lanzar_llamadas: Boolean(doctor.puede_lanzar_llamadas),
    puede_enviar_mensajes: Boolean(doctor.puede_enviar_mensajes),
    puede_crear_campanas: Boolean(doctor.puede_crear_campanas),
    puede_editar_pacientes: Boolean(doctor.puede_editar_pacientes),
    hospitalId: doctor.hospital_id || null,
    is_active: doctor.is_active,
    created_at: doctor.created_at,
    updated_at: doctor.updated_at,
  };
};

const getCurrentUserContext = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.USER);
    if (!raw) return { role: null, hospitalId: null };
    const user = JSON.parse(raw);
    return { role: user?.role || null, hospitalId: user?.hospitalId || null };
  } catch {
    return { role: null, hospitalId: null };
  }
};

export const staffService = {
  async getAll(overrideHospitalId = null) {
    purgeLegacyStaffSnapshot();
    const { role, hospitalId: storedHospitalId } = getCurrentUserContext();
    const isSuperAdmin = role === 'super_admin';
    const effectiveHospitalId =
      sanitizeUuid(overrideHospitalId) ||
      (isSuperAdmin ? null : sanitizeUuid(storedHospitalId));

    if (!isSuperAdmin && !effectiveHospitalId) {
      return {
        success: false,
        error: 'No se pudo identificar el hospital activo para consultar su personal.',
        data: [],
      };
    }

    try {
      // 1. Consulta principal directa al Núcleo SADI estrictamente filtrada por hospital_id
      const { data: allStaff, error: allErr } = await runWithSupabaseAuthRecovery(
        supabase,
        () => {
          let query = supabase
            .from('staff')
            .select('doctor_id, doctor_name, doctor_email, doctor_specialty, rol, cursos_vida_asignados, grupos_riesgo_asignados, solo_lectura, puede_lanzar_llamadas, puede_enviar_mensajes, puede_crear_campanas, puede_editar_pacientes, hospital_id, is_active, created_at, updated_at')
            .not('doctor_name', 'is', null)
            .order('created_at', { ascending: false });

          if (!isSuperAdmin && effectiveHospitalId) {
            query = query.eq('hospital_id', effectiveHospitalId);
          } else if (isSuperAdmin && effectiveHospitalId) {
            query = query.eq('hospital_id', effectiveHospitalId);
          }
          return query;
        },
        15000,
        'Tiempo de espera agotado al consultar el personal'
      );

      if (!allErr && Array.isArray(allStaff)) {
        let mapped = allStaff.map(mapSupabaseToFrontend);
        // Defensa en profundidad multi-hospital: nunca mezclar personal de otro hospital
        if (effectiveHospitalId) {
          mapped = mapped.filter((s) => sanitizeUuid(s.hospitalId) === effectiveHospitalId);
        }
        saveStaffSnapshot(effectiveHospitalId, mapped);
        return { success: true, data: mapped };
      }

      const snapshot = effectiveHospitalId ? loadStaffSnapshot(effectiveHospitalId) : null;
      return {
        success: false,
        fromFallback: Boolean(snapshot),
        error: allErr?.message || 'No se pudo sincronizar el personal con la base de datos',
        data: snapshot || [],
      };
    } catch (error) {
      const snapshot = effectiveHospitalId ? loadStaffSnapshot(effectiveHospitalId) : null;
      return {
        success: false,
        fromFallback: Boolean(snapshot),
        error: error?.message || 'Error al consultar personal',
        data: snapshot || [],
      };
    }
  },

  async createBulk(doctors, options = {}) {
    try {
      const { role, hospitalId } = getCurrentUserContext();
      const insertHospitalId = role === 'super_admin' ? null : hospitalId;

      if (role !== 'super_admin' && !insertHospitalId) {
        return {
          success: false,
          error: 'No se pudo identificar el hospital',
          successCount: 0,
          data: [],
          failed: [],
        };
      }

      const batchSize = options.batchSize || 50;

      const supabaseDoctors = (doctors || []).map((d) => {
        const cleanName = d?.nombre ? stripStaffTitlePrefix(d.nombre) : null;
        return {
          doctor_name: cleanName,
          doctor_email: String(d?.email || '').trim().toLowerCase(),
          doctor_password: String(d?.password || ''),
          doctor_specialty: String(d?.especialidad || '').trim().toLowerCase(),
          rol: normalizeStaffRole(d?.rol, cleanName || ''),
          hospital_id: role === 'super_admin' ? (d?.hospitalId || null) : insertHospitalId,
          is_active: d?.is_active ?? true,
        };
      });

      const results = {
        success: true,
        successCount: 0,
        data: [],
        failed: [],
      };

      for (let start = 0; start < supabaseDoctors.length; start += batchSize) {
        const batch = supabaseDoctors.slice(start, start + batchSize);
        const originalIndexes = Array.from({ length: batch.length }, (_, i) => start + i);

        const { data, error } = await supabase
          .from('staff')
          .insert(batch)
          .select('doctor_id, doctor_name, doctor_email, doctor_specialty, hospital_id, is_active, created_at, updated_at');

        if (!error && data) {
          results.successCount += data.length;
          results.data.push(...(data || []).map(mapSupabaseToFrontend));
          if (typeof options.onProgress === 'function') {
            options.onProgress(Math.min(start + batch.length, supabaseDoctors.length), supabaseDoctors.length);
          }
          continue;
        }

        for (let j = 0; j < batch.length; j++) {
          const idx = originalIndexes[j];
          const row = batch[j];

          try {
            const { data: rowData, error: rowError } = await supabase
              .from('staff')
              .insert([row])
              .select('doctor_id, doctor_name, doctor_email, doctor_specialty, hospital_id, is_active, created_at, updated_at');

            if (rowError || !rowData?.[0]) {
              results.failed.push({
                index: idx,
                doctor: doctors[idx],
                error: rowError?.message || 'Error desconocido',
              });
            } else {
              results.successCount += 1;
              results.data.push(mapSupabaseToFrontend(rowData[0]));
            }
          } catch (e) {
            results.failed.push({
              index: idx,
              doctor: doctors[idx],
              error: e?.message || 'Error desconocido',
            });
          }

          if (typeof options.onProgress === 'function') {
            options.onProgress(Math.min(start + j + 1, supabaseDoctors.length), supabaseDoctors.length);
          }
        }
      }

      if (results.failed.length > 0) {
        return {
          success: false,
          successCount: results.successCount,
          data: results.data,
          failed: results.failed,
          error: `${results.failed.length} filas fallaron`,
        };
      }

      return {
        success: true,
        successCount: results.successCount,
        data: results.data,
        failed: [],
      };
    } catch (error) {
      return {
        success: false,
        error: error?.message || 'Error en carga masiva',
        successCount: 0,
        data: [],
        failed: [],
      };
    }
  },

  async create(doctor) {
    try {
      const { role, hospitalId } = getCurrentUserContext();

      const insertHospitalId = role === 'super_admin' ? doctor?.hospitalId || null : hospitalId;
      if (role !== 'super_admin' && !insertHospitalId) {
        return { success: false, error: 'No se pudo identificar el hospital. Inicie sesión nuevamente.' };
      }

      const cleanName = doctor?.nombre ? stripStaffTitlePrefix(doctor.nombre) : null;
      const payload = {
        doctor_name: cleanName,
        doctor_email: String(doctor?.email || '').trim().toLowerCase(),
        doctor_password: String(doctor?.password || ''),
        doctor_specialty: String(doctor?.especialidad || '').trim().toLowerCase(),
        rol: normalizeStaffRole(doctor?.rol, cleanName || ''),
        cursos_vida_asignados: normalizeCursosArray(doctor?.cursos_vida_asignados),
        grupos_riesgo_asignados: Array.isArray(doctor?.grupos_riesgo_asignados) ? doctor.grupos_riesgo_asignados : [],
        solo_lectura: doctor?.solo_lectura !== undefined ? Boolean(doctor.solo_lectura) : true,
        puede_lanzar_llamadas: Boolean(doctor?.puede_lanzar_llamadas),
        puede_enviar_mensajes: Boolean(doctor?.puede_enviar_mensajes),
        puede_crear_campanas: Boolean(doctor?.puede_crear_campanas),
        puede_editar_pacientes: Boolean(doctor?.puede_editar_pacientes),
        hospital_id: insertHospitalId,
        is_active: doctor?.is_active ?? true,
      };

      if (!payload.doctor_email || !payload.doctor_password || !payload.doctor_specialty) {
        return { success: false, error: 'Email, contraseña y especialidad son obligatorios' };
      }

      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () =>
          supabase
            .from('staff')
            .insert([payload])
            .select('doctor_id, doctor_name, doctor_email, doctor_specialty, rol, cursos_vida_asignados, grupos_riesgo_asignados, solo_lectura, puede_lanzar_llamadas, puede_enviar_mensajes, puede_crear_campanas, puede_editar_pacientes, hospital_id, is_active, created_at, updated_at')
            .single(),
        15000,
        'Tiempo de espera agotado al crear personal'
      );

      if (error) return { success: false, error: error.message };

      const mapped = mapSupabaseToFrontend(data);
      const targetHosp = sanitizeUuid(mapped.hospitalId || insertHospitalId);
      if (targetHosp) {
        const current = loadStaffSnapshot(targetHosp) || [];
        saveStaffSnapshot(targetHosp, [mapped, ...current.filter((s) => s.id !== mapped.id)]);
      }
      return { success: true, data: mapped };
    } catch (error) {
      return { success: false, error: error?.message || 'Error creando doctor' };
    }
  },

  async update(doctorId, changes) {
    try {
      const id = String(doctorId || '').trim();
      if (!id) return { success: false, error: 'ID de doctor inválido' };

      const payload = {};
      const cleanName = changes?.nombre !== undefined ? (changes.nombre ? stripStaffTitlePrefix(changes.nombre) : null) : undefined;
      if (cleanName !== undefined) payload.doctor_name = cleanName;
      if (changes?.email) payload.doctor_email = String(changes.email).trim().toLowerCase();
      if (changes?.especialidad) payload.doctor_specialty = String(changes.especialidad).trim().toLowerCase();
      if (changes?.password) payload.doctor_password = String(changes.password);
      if (changes?.is_active !== undefined) payload.is_active = Boolean(changes.is_active);
      if (changes?.rol) payload.rol = normalizeStaffRole(changes.rol, cleanName || '');
      if (changes?.cursos_vida_asignados !== undefined) payload.cursos_vida_asignados = normalizeCursosArray(changes.cursos_vida_asignados);
      if (changes?.grupos_riesgo_asignados !== undefined) payload.grupos_riesgo_asignados = Array.isArray(changes.grupos_riesgo_asignados) ? changes.grupos_riesgo_asignados : [];
      if (changes?.solo_lectura !== undefined) payload.solo_lectura = Boolean(changes.solo_lectura);
      if (changes?.puede_lanzar_llamadas !== undefined) payload.puede_lanzar_llamadas = Boolean(changes.puede_lanzar_llamadas);
      if (changes?.puede_enviar_mensajes !== undefined) payload.puede_enviar_mensajes = Boolean(changes.puede_enviar_mensajes);
      if (changes?.puede_crear_campanas !== undefined) payload.puede_crear_campanas = Boolean(changes.puede_crear_campanas);
      if (changes?.puede_editar_pacientes !== undefined) payload.puede_editar_pacientes = Boolean(changes.puede_editar_pacientes);
      payload.updated_at = new Date().toISOString();

      const { role, hospitalId } = getCurrentUserContext();
      const safeHospitalId = sanitizeUuid(hospitalId);

      // doctor_id es la clave primaria UUID única del registro; restringido siempre al hospital activo
      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () => {
          let query = supabase
            .from('staff')
            .update(payload)
            .eq('doctor_id', id);
          if (role !== 'super_admin' && safeHospitalId) {
            query = query.eq('hospital_id', safeHospitalId);
          }
          return query
            .select('doctor_id, doctor_name, doctor_email, doctor_specialty, rol, cursos_vida_asignados, grupos_riesgo_asignados, solo_lectura, puede_lanzar_llamadas, puede_enviar_mensajes, puede_crear_campanas, puede_editar_pacientes, hospital_id, is_active, created_at, updated_at')
            .single();
        },
        15000,
        'Tiempo de espera agotado al guardar permisos en base de datos'
      );

      if (error || !data) {
        return { success: false, error: error?.message || 'La base de datos no confirmó la actualización del registro' };
      }

      const mapped = mapSupabaseToFrontend(data);
      updateSnapshotAndActiveDoctor(mapped);
      return { success: true, data: mapped };
    } catch (error) {
      return { success: false, error: error?.message || 'Error actualizando doctor' };
    }
  },

  async delete(doctorId) {
    try {
      const { role, hospitalId } = getCurrentUserContext();
      const id = String(doctorId || '').trim();
      if (!id) return { success: false, error: 'ID de doctor inválido' };

      const runDelete = () => {
        let query = supabase.from('staff').delete().eq('doctor_id', id);
        if (role !== 'super_admin') {
          if (!hospitalId) return Promise.resolve({ error: { message: 'No se pudo identificar el hospital del usuario' } });
          query = query.eq('hospital_id', hospitalId);
        }
        return query;
      };

      const { error } = await runWithSupabaseAuthRecovery(
        supabase,
        runDelete,
        15000,
        'Tiempo de espera agotado al eliminar doctor'
      );

      if (error) return { success: false, error: error.message };
      const safeHospitalId = sanitizeUuid(hospitalId);
      if (safeHospitalId) {
        const current = loadStaffSnapshot(safeHospitalId);
        if (current) {
          saveStaffSnapshot(safeHospitalId, current.filter((s) => s.id !== id && s.doctor_id !== id));
        }
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error?.message || 'Error eliminando doctor' };
    }
  },

  async getAssignmentStats(overrideHospitalId = null) {
    try {
      const { role, hospitalId } = getCurrentUserContext();
      const targetHospital =
        sanitizeUuid(overrideHospitalId) ||
        (role === 'super_admin' ? null : sanitizeUuid(hospitalId));
      if (role !== 'super_admin' && !targetHospital) {
        return { success: true, totalPatients: 0, byCurso: {}, byDoctorDirect: {} };
      }
      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () =>
          supabase.rpc('get_staff_assignment_stats', {
            p_hospital_id: targetHospital,
          }),
        15000,
        'Tiempo de espera agotado al consultar estadísticas de asignación'
      );
      if (error || !data) {
        return { success: false, error: error?.message || 'Sin estadísticas' };
      }
      return {
        success: true,
        totalPatients: Number(data.total_patients || 0),
        byCurso: data.by_curso || {},
        byDoctorDirect: data.by_doctor_direct || {},
      };
    } catch (error) {
      return { success: false, error: error?.message || 'Error obteniendo conteos de personal' };
    }
  },

  async getAssignedPatientsPaginated({
    doctorId = null,
    cursos = null,
    hospitalId: overrideHospitalId = null,
    search = '',
    mode = 'scope',
    page = 1,
    pageSize = 25,
  } = {}) {
    try {
      const { role, hospitalId } = getCurrentUserContext();
      const targetHospital =
        sanitizeUuid(overrideHospitalId) ||
        (role === 'super_admin' ? null : sanitizeUuid(hospitalId));
      if (role !== 'super_admin' && !targetHospital) {
        return { success: true, data: [], totalCount: 0 };
      }
      const { data, error } = await runWithSupabaseAuthRecovery(
        supabase,
        () =>
          supabase.rpc('get_doctor_assigned_patients_paginated', {
            p_doctor_id: doctorId || null,
            p_cursos: Array.isArray(cursos) ? cursos : null,
            p_hospital_id: targetHospital,
            p_search: search?.trim() || null,
            p_mode: mode,
            p_page: Math.max(1, Number(page) || 1),
            p_page_size: Math.max(1, Math.min(250, Number(pageSize) || 25)),
          }),
        15000,
        'Tiempo de espera agotado al consultar pacientes asignados'
      );

      if (error) {
        return { success: false, error: error.message, data: [], totalCount: 0 };
      }
      const rows = Array.isArray(data) ? data : [];
      const totalCount = rows.length > 0 ? Number(rows[0].total_count || 0) : 0;
      const mapped = rows.map((p) => {
        const bdate = p.birthdate;
        let age = null;
        if (bdate) {
          const b = new Date(bdate);
          if (!isNaN(b.getTime())) {
            const now = new Date();
            age = now.getFullYear() - b.getFullYear();
            const m = now.getMonth() - b.getMonth();
            if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
          }
        }
        return {
          ...p,
          id: p.patient_id,
          nombre: p.name || '',
          documento: p.document || '',
          cc: p.document || '',
          telefono: p.phone || '',
          fechaNacimiento: p.birthdate,
          fecha_nacimiento: p.birthdate,
          edad: age,
          sexo: p.sex === 'Femenino' || p.sex === 'F' ? 'F' : 'M',
          curso_vida: p.curso_vida || 'adultez',
          grupo_vida: p.curso_vida || 'adultez',
          grupo_riesgo: p.grupo_riesgo || null,
          grupos_riesgo: Array.isArray(p.grupos_riesgo) ? p.grupos_riesgo : [],
          dispositivos: Array.isArray(p.dispositivos_caseros) ? p.dispositivos_caseros : [],
          dispositivos_caseros: Array.isArray(p.dispositivos_caseros) ? p.dispositivos_caseros : [],
          conteo_canales: p.conteo_canales || { sms: 0, call: 0, email: 0, whatsapp: 0 },
        };
      });
      return { success: true, data: mapped, totalCount };
    } catch (error) {
      return { success: false, error: error?.message || 'Error consultando cohorte asignada', data: [], totalCount: 0 };
    }
  },
};
