// ==============================================================================
// authService.js — Autenticación 100% delegada al servidor (Núcleo SADI JWT)
// Cero contraseñas hardcodeadas, cero consultas pre-login y cero fallbacks locales.
// ==============================================================================

import { supabase } from '../lib/supabase.js';
import { DEFAULT_HOSPITAL_ID } from '../lib/sadiCore.js';
import { normalizeCursosArray } from './cursoVidaConfig.js';

function mapHospitalUser(authUser, hospital) {
  const meta = authUser?.user_metadata || {};
  let userRole = authUser?.role || authUser?.app_metadata?.role || meta?.role || 'hospital_admin';
  if (userRole === 'hospital' || userRole === 'authenticated') {
    userRole = 'hospital_admin';
  }
  const resolvedHospitalId =
    hospital?.hospital_id ||
    authUser?.hospitalId ||
    meta?.hospital_id ||
    authUser?.id ||
    null;

  return {
    id: authUser?.id || resolvedHospitalId,
    email: authUser?.email || hospital?.email || '',
    role: userRole,
    nombre: hospital?.name || meta?.hospital_name || meta?.nombre || authUser?.email || 'Administración PyP',
    hospitalId: resolvedHospitalId,
    hospital_name: hospital?.name || meta?.hospital_name || null,
    nit: hospital?.nit || null,
    reps_code: hospital?.reps_code || null,
    institution_type: hospital?.institution_type || null,
    complexity_level: hospital?.complexity_level || null,
    pais: hospital?.country || 'Colombia',
    departamento: hospital?.department || null,
    ciudad: hospital?.city || null,
    direccion: hospital?.address || null,
    telefono: hospital?.phone || null,
    contact_name: hospital?.contact_name || null,
    offers_home_care: Boolean(hospital?.offers_home_care),
    offers_whatsapp: Boolean(hospital?.offers_whatsapp),
    wants_whatsapp_addon: hospital?.wants_whatsapp_addon ?? null,
    whatsapp_number: hospital?.whatsapp_number || null,
  };
}

export const authService = {
  /**
   * Login para Administración PyP / Hospitales — validación estricta en servidor vía JWT.
   */
  async loginHospital(email, password) {
    try {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');

      if (!normalizedEmail.includes('@')) {
        return { success: false, error: 'Debe ingresar un correo electrónico válido.' };
      }
      if (!rawPassword) {
        return { success: false, error: 'Debe ingresar su contraseña.' };
      }

      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: rawPassword,
      });

      if (authError || !authData?.session || !authData?.user) {
        return {
          success: false,
          error: authError?.message || 'Credenciales inválidas',
        };
      }

      if (authData.session.access_token) {
        try {
          localStorage.setItem('authToken', authData.session.access_token);
        } catch {
          // ignore storage quota errors
        }
      }

      const hospital = authData.hospital || null;
      const userData = mapHospitalUser(authData.user, hospital);

      return {
        success: true,
        user: userData,
        session: authData.session,
      };
    } catch (error) {
      console.error('Error en loginHospital:', error);
      return { success: false, error: 'No fue posible conectar con el servidor de autenticación.' };
    }
  },

  /**
   * Login para Auxiliares de Enfermería / Personal Asistencial — emite JWT real firmado.
   */
  async loginDoctor(email, password) {
    try {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const rawPassword = String(password || '');

      if (!normalizedEmail.includes('@')) {
        return { success: false, error: 'Debe ingresar un correo electrónico válido.' };
      }
      if (!rawPassword) {
        return { success: false, error: 'Debe ingresar su contraseña.' };
      }

      const { data: authData, error: authError } = await supabase.auth.signInDoctor({
        email: normalizedEmail,
        password: rawPassword,
      });

      if (authError || !authData?.session || !authData?.staff) {
        return {
          success: false,
          error: authError?.message || 'Credenciales inválidas',
        };
      }

      if (authData.session.access_token) {
        try {
          localStorage.setItem('authToken', authData.session.access_token);
        } catch {
          // ignore storage quota errors
        }
      }

      const staffDoc = authData.staff;
      return {
        success: true,
        session: authData.session,
        user: {
          id: staffDoc.doctor_id,
          doctor_id: staffDoc.doctor_id,
          email: staffDoc.doctor_email,
          role: 'doctor',
          rol: staffDoc.rol || 'Enfermera',
          nombre: staffDoc.doctor_name || staffDoc.doctor_email,
          doctor_specialty: staffDoc.doctor_specialty || 'Atención Primaria y Demanda 3280',
          cursos_vida_asignados: normalizeCursosArray(staffDoc.cursos_vida_asignados),
          grupos_riesgo_asignados: Array.isArray(staffDoc.grupos_riesgo_asignados)
            ? staffDoc.grupos_riesgo_asignados
            : [],
          solo_lectura: staffDoc.solo_lectura !== undefined ? Boolean(staffDoc.solo_lectura) : true,
          puede_lanzar_llamadas: Boolean(staffDoc.puede_lanzar_llamadas),
          puede_enviar_mensajes: Boolean(staffDoc.puede_enviar_mensajes),
          puede_crear_campanas: Boolean(staffDoc.puede_crear_campanas),
          puede_editar_pacientes: Boolean(staffDoc.puede_editar_pacientes),
          hospitalId: staffDoc.hospital_id || DEFAULT_HOSPITAL_ID,
          hospital_name: staffDoc.hospital_name || 'EPS SADI Salud',
        },
      };
    } catch (error) {
      console.error('Error en loginDoctor:', error);
      return { success: false, error: 'No fue posible conectar con el servidor de autenticación.' };
    }
  },

  /**
   * Login para Pacientes (compatibilidad móvil / API) — validación bcrypt en servidor.
   */
  async loginPatient(identifier, password) {
    try {
      const norm = String(identifier || '').trim();
      const rawPassword = String(password || '');
      if (!norm || !rawPassword) {
        return { success: false, error: 'Ingrese su documento o correo y contraseña.' };
      }

      const { data: authData, error: authError } = await supabase.auth.signInPatient({
        identifier: norm,
        password: rawPassword,
      });

      if (authError || !authData?.session || !authData?.patient) {
        return { success: false, error: authError?.message || 'Credenciales inválidas' };
      }

      const pat = authData.patient;
      return {
        success: true,
        session: authData.session,
        user: {
          id: pat.patient_id || pat.id,
          email: pat.email,
          role: 'patient',
          nombre: pat.nombre,
          documento: pat.documento,
          telefono: pat.telefono,
          hospitalId: pat.hospitalId,
        },
      };
    } catch (error) {
      console.error('Error en loginPatient:', error);
      return { success: false, error: 'No fue posible conectar con el servidor de autenticación.' };
    }
  },

  async login(identifier, password) {
    const clean = String(identifier || '').trim();
    if (clean.includes('@')) {
      return this.loginHospital(clean, password);
    }
    return this.loginPatient(clean, password);
  },

  async logout() {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error?.message || 'Error al cerrar sesión' };
    }
  },

  /**
   * Registrar NUEVO HOSPITAL (flujo transaccional en Núcleo SADI)
   */
  async registerHospital(hospitalData) {
    try {
      const normalizedEmail = String(hospitalData?.email || '').trim().toLowerCase();
      if (!normalizedEmail || !normalizedEmail.includes('@')) {
        return { success: false, error: 'Debe ingresar un correo electrónico institucional válido.' };
      }
      if (!hospitalData?.password || String(hospitalData.password).length < 8) {
        return { success: false, error: 'La contraseña debe tener al menos 8 caracteres.' };
      }

      const payload = {
        name: String(hospitalData.name || '').trim(),
        nit: String(hospitalData.nit || '').trim(),
        reps_code: String(hospitalData.reps_code || '').trim() || null,
        institution_type: String(hospitalData.institution_type || 'ESE Municipal').trim(),
        complexity_level: String(hospitalData.complexity_level || '').trim() || null,
        country: String(hospitalData.country || 'Colombia').trim(),
        department: String(hospitalData.department || '').trim(),
        city: String(hospitalData.city || '').trim(),
        address: String(hospitalData.address || '').trim(),
        phone: String(hospitalData.phone || '').trim() || null,
        contact_name: String(hospitalData.contact_name || '').trim() || null,
        estimated_population: hospitalData.estimated_population ? Number(hospitalData.estimated_population) : null,
        offers_home_care: Boolean(hospitalData.offers_home_care),
        offers_whatsapp: Boolean(hospitalData.offers_whatsapp),
        wants_whatsapp_addon: hospitalData.offers_whatsapp ? null : Boolean(hospitalData.wants_whatsapp_addon),
        whatsapp_number: hospitalData.offers_whatsapp ? (String(hospitalData.whatsapp_number || '').trim() || null) : null,
        email: normalizedEmail,
        password: String(hospitalData.password),
      };

      const { data, error } = await supabase.auth.registerHospital(payload);
      if (error || !data?.hospital) {
        return {
          success: false,
          error: error?.message || 'No se pudo completar el registro del hospital.',
        };
      }

      if (data.session?.access_token) {
        try {
          localStorage.setItem('authToken', data.session.access_token);
        } catch {
          // ignore
        }
      }

      const hosp = data.hospital;
      const userData = mapHospitalUser(data.user || { id: hosp.hospital_id, email: hosp.email, role: 'hospital_admin' }, hosp);

      return {
        success: true,
        message: `Institución "${hosp.name}" registrada correctamente. Bienvenido a SADI.`,
        data: hosp,
        user: userData,
      };
    } catch (error) {
      console.error('Error en registerHospital:', error);
      return { success: false, error: error?.message || 'Error inesperado registrando la institución.' };
    }
  },

  async getCurrentSession() {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data?.session) {
        return { success: true, session: null };
      }
      const { data: userRes, error: userErr } = await supabase.auth.getUser();
      if (userErr || !userRes?.user) {
        return { success: false, session: null, error: userErr?.message || 'Sesión expirada' };
      }
      return {
        success: true,
        session: data.session,
        user: userRes.user,
        hospital: userRes.hospital || null,
      };
    } catch (error) {
      return { success: false, error: error?.message || 'Error validando sesión' };
    }
  },

  async forgotPasswordHospital(email) {
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        return { success: false, error: error.message };
      }
      return {
        success: true,
        message: 'Si el correo está registrado, recibirás un enlace de recuperación válido por 30 minutos.',
      };
    } catch (error) {
      return { success: false, error: error?.message || 'Error enviando correo de recuperación' };
    }
  },

  async forgotPasswordPatient() {
    return {
      success: true,
      message: 'Por favor contacte a su institución de salud para recuperar su acceso.',
    };
  },

  async forgotPassword(email, userType) {
    if (userType === 'staff' || userType === 'hospital') {
      return this.forgotPasswordHospital(email);
    }
    return this.forgotPasswordPatient();
  },

  async updatePassword(newPassword) {
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error?.message || 'Error actualizando contraseña' };
    }
  },
};

export default authService;
