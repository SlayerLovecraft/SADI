// src/services/campaignService.js
import { supabase } from '@/lib/supabase.js';
import { getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import {
  DEFAULT_HOSPITAL_ID,
  UUID_REGEX,
  getColombiaTodayIso,
  sanitizeUuid,
} from '@/lib/sadiCore';
import { segmentService } from './segmentService.js';
import { isSupabaseAuthError, withTimeout } from '@/lib/utils';

const VALID_DB_ESTADOS = ['Programada', 'Activa', 'Completada', 'Cancelada'];

export function normalizeCampaignStatusForDb(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'activa' || s === 'active' || s === 'enviando' || s === 'en progreso') return 'Activa';
  if (s === 'completada' || s === 'completed' || s === 'finalizada') return 'Completada';
  if (s === 'cancelada' || s === 'cancelled' || s === 'canceled') return 'Cancelada';
  return 'Programada';
}

export function normalizeCampaignTimeForDb(rawTime) {
  const str = String(rawTime || '').trim();
  if (!str) return '08:30:00';
  if (/^\d{2}:\d{2}:\d{2}$/.test(str)) return str;
  if (/^\d{2}:\d{2}$/.test(str)) return `${str}:00`;
  const m = str.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m) {
    let hh = Number(m[1]);
    const mm = m[2];
    const ampm = m[3].toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    if (ampm === 'AM' && hh === 12) hh = 0;
    return `${String(hh).padStart(2, '0')}:${mm}:00`;
  }
  return '08:30:00';
}

function sanitizePatientDetailForStorage(p) {
  if (!p || typeof p !== 'object') return null;
  const pid = p.patient_id || p.patientId || p.id || null;
  return {
    id: pid,
    patient_id: pid,
    nombre: p.nombre || p.name || 'Paciente',
    documento: p.documento || p.document || p.cc || '',
    telefono: p.telefono || p.phone || '',
    email: p.email || null,
    edad: p.edad ?? null,
    curso_vida: p.curso_vida || p.grupo_vida || '',
    grupo_riesgo: p.grupo_riesgo || null,
    grupos_riesgo: Array.isArray(p.grupos_riesgo) ? p.grupos_riesgo.slice(0, 6) : [],
  };
}

export function buildRichCampaignDbPayload(campaign = {}, hospitalId = null) {
  const resolvedHospId =
    sanitizeUuid(hospitalId) ||
    sanitizeUuid(campaign.hospital_id) ||
    sanitizeUuid(campaign.hospitalId) ||
    DEFAULT_HOSPITAL_ID;

  const rawDates = Array.isArray(campaign.fechas_ejecucion) && campaign.fechas_ejecucion.length > 0
    ? campaign.fechas_ejecucion
    : Array.isArray(campaign.config_frecuencia?.selectedDates) && campaign.config_frecuencia.selectedDates.length > 0
    ? campaign.config_frecuencia.selectedDates
    : campaign.fecha_programada
    ? [String(campaign.fecha_programada).slice(0, 10)]
    : [getColombiaTodayIso()];

  const fechasEjecucion = [...new Set(
    rawDates.map((d) => String(d || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
  )].sort();

  const firstDate = fechasEjecucion[0] || getColombiaTodayIso();
  const [yStr, mStr, dStr] = firstDate.split('-');
  const anio = Number(campaign.ano ?? campaign.anio ?? yStr) || Number(yStr);
  const mes = Number(campaign.mes ?? (Number.isFinite(Number(campaign.mes_index)) ? Number(campaign.mes_index) + 1 : Number(mStr))) || Number(mStr);
  const diaInicio = Number(campaign.dia_inicio ?? campaign.diaInicio ?? dStr) || Number(dStr);

  const rawHora =
    campaign.hora_programada ||
    campaign.hora_lanzamiento ||
    (Array.isArray(campaign.horarios) && campaign.horarios[0]) ||
    '08:30:00';

  const destinatarios = Math.max(
    0,
    Number(campaign.destinatarios ?? campaign.pacientes_asignados ?? campaign.pacientes_detalle?.length ?? 0) || 0
  );
  const enviados = Math.max(0, Number(campaign.enviados || 0) || 0);
  const entregados = Math.max(0, Number(campaign.entregados || 0) || 0);
  const fallidos = Math.max(0, Number(campaign.fallidos || 0) || 0);
  const pendientes = Math.max(0, destinatarios - entregados - fallidos);

  const detailList = Array.isArray(campaign.pacientes_detalle)
    ? campaign.pacientes_detalle.slice(0, 500).map(sanitizePatientDetailForStorage).filter(Boolean)
    : [];
  const idList = Array.isArray(campaign.pacientes_ids) && campaign.pacientes_ids.length > 0
    ? campaign.pacientes_ids.slice(0, 500).filter(Boolean)
    : detailList.map((p) => p.patient_id || p.id).filter(Boolean);

  const existingParticipantes =
    campaign.participantes && typeof campaign.participantes === 'object'
      ? campaign.participantes
      : {};

  const rawDet = campaign.canales_detalle || existingParticipantes._sadi_meta?.canales_detalle || {
    call: true,
    sms: true,
    email: true,
    whatsapp: false,
  };
  const normalizedCanalesDetalle = {
    call: Boolean(rawDet.call),
    sms: Boolean(rawDet.sms),
    email: Boolean(rawDet.email),
    whatsapp: false,
  };
  const normalizedCanalStr = Object.keys(normalizedCanalesDetalle)
    .filter((k) => normalizedCanalesDetalle[k])
    .join(', ');

  const rawDirectriz =
    campaign.directriz_ia !== undefined
      ? campaign.directriz_ia
      : campaign.contexto_agente !== undefined
      ? campaign.contexto_agente
      : (existingParticipantes._sadi_meta?.directriz_ia ?? '');
  const rawSms =
    campaign.mensaje_sms !== undefined
      ? campaign.mensaje_sms
      : (existingParticipantes._sadi_meta?.mensaje_sms ?? '');
  const rawEmailSubject =
    campaign.asunto_email !== undefined
      ? campaign.asunto_email
      : (existingParticipantes._sadi_meta?.asunto_email ?? '');
  const rawEmailBody =
    campaign.mensaje_email !== undefined
      ? campaign.mensaje_email
      : (existingParticipantes._sadi_meta?.mensaje_email ?? '');

  const sadiMeta = {
    tipo_origen: campaign.tipo_origen || existingParticipantes._sadi_meta?.tipo_origen || 'curso_vida',
    origen_id: campaign.origen_id ?? existingParticipantes._sadi_meta?.origen_id ?? null,
    origen_nombre: campaign.origen_nombre || existingParticipantes._sadi_meta?.origen_nombre || 'Cursos de Vida Res. 3280',
    mes_objetivo: campaign.mes_objetivo || existingParticipantes._sadi_meta?.mes_objetivo || null,
    mes_index: Number.isFinite(Number(campaign.mes_index)) ? Number(campaign.mes_index) : Math.max(0, mes - 1),
    ano: anio,
    canal: normalizedCanalStr || campaign.canal || '',
    canales_detalle: normalizedCanalesDetalle,
    horarios: Array.isArray(campaign.horarios) && campaign.horarios.length > 0
      ? campaign.horarios
      : [campaign.hora_lanzamiento || '08:30 AM'],
    hora_lanzamiento: campaign.hora_lanzamiento || '08:30 AM',
    reintentos: normalizedCanalesDetalle.call
      ? (Number.isFinite(Number(campaign.reintentos)) ? Number(campaign.reintentos) : 3)
      : 0,
    politica_inasistencia: campaign.politica_inasistencia || existingParticipantes._sadi_meta?.politica_inasistencia || null,
    lugar: campaign.lugar || existingParticipantes._sadi_meta?.lugar || 'Hospital Central SADI',
    filtro_ubicacion: campaign.filtro_ubicacion || existingParticipantes._sadi_meta?.filtro_ubicacion || null,
    directriz_ia: normalizedCanalesDetalle.call ? String(rawDirectriz || '').trim() : '',
    mensaje_sms: normalizedCanalesDetalle.sms ? String(rawSms || '').trim() : '',
    asunto_email: normalizedCanalesDetalle.email ? String(rawEmailSubject || '').trim() : '',
    mensaje_email: normalizedCanalesDetalle.email ? String(rawEmailBody || '').trim() : '',
    config_frecuencia: campaign.config_frecuencia || {
      frecuencia: 'diaria',
      selectedDates: fechasEjecucion,
      summary: `${fechasEjecucion.length} fecha(s) programada(s)`,
    },
    fechas_ejecucion: fechasEjecucion,
    segmento_cursos: Array.isArray(campaign.segmento_cursos) ? campaign.segmento_cursos : (existingParticipantes._sadi_meta?.segmento_cursos || []),
    segmento_riesgos: Array.isArray(campaign.segmento_riesgos) ? campaign.segmento_riesgos : (existingParticipantes._sadi_meta?.segmento_riesgos || []),
    creado_por_id: campaign.creado_por_id ?? existingParticipantes._sadi_meta?.creado_por_id ?? null,
    creado_por_email: campaign.creado_por_email ?? existingParticipantes._sadi_meta?.creado_por_email ?? null,
    creado_por_nombre: campaign.creado_por_nombre ?? existingParticipantes._sadi_meta?.creado_por_nombre ?? null,
    pacientes_asignados: destinatarios,
    llamadas_ia_asignadas: normalizedCanalesDetalle.call ? (Number(campaign.llamadas_ia_asignadas || 0) || 0) : 0,
    sms_respaldo_asignados: normalizedCanalesDetalle.call ? (Number(campaign.sms_respaldo_asignados || 0) || 0) : 0,
    pacientes_ids: idList,
    pacientes_detalle: detailList,
    cohort_scope: campaign.cohort_scope || existingParticipantes._sadi_meta?.cohort_scope || 'all_segment',
    fecha_relanzamiento: campaign.fecha_relanzamiento || existingParticipantes._sadi_meta?.fecha_relanzamiento || null,
    auto_dispatched_dates: campaign.auto_dispatched_dates || existingParticipantes._sadi_meta?.auto_dispatched_dates || {},
    last_dispatch_report: campaign.last_dispatch_report || existingParticipantes._sadi_meta?.last_dispatch_report || null,
  };

  const participantes = {
    hombres: Number(existingParticipantes.hombres || 0),
    mujeres: Number(existingParticipantes.mujeres || 0),
    ninos: Number(existingParticipantes.ninos || 0),
    ninas: Number(existingParticipantes.ninas || 0),
    ...existingParticipantes,
    _sadi_meta: sadiMeta,
  };

  const estado = normalizeCampaignStatusForDb(campaign.estado);

  return {
    nombre: String(campaign.nombre || 'Campaña Preventiva SADI').trim(),
    hospital_id: resolvedHospId,
    template_id: sanitizeUuid(campaign.template_id || campaign.templateId) || null,
    segment_id: sanitizeUuid(campaign.segment_id || campaign.segmentId) || null,
    estado: VALID_DB_ESTADOS.includes(estado) ? estado : 'Programada',
    fecha_programada: firstDate,
    hora_programada: normalizeCampaignTimeForDb(rawHora),
    destinatarios,
    enviados,
    entregados,
    fallidos,
    pendientes,
    participantes,
    anio,
    mes,
    dia_inicio: diaInicio,
    edad_tipo: campaign.edad_tipo || campaign.edadTipo || (sadiMeta.tipo_origen === 'curso_vida' ? 'curso_vida' : 'cualquiera'),
    edad_curso_vida: campaign.edad_curso_vida || campaign.edadCursoVida || sadiMeta.origen_nombre || null,
    modo_reintento: campaign.modo_reintento || campaign.modoReintento || (sadiMeta.reintentos > 0 ? 'hasta_responder' : 'sin_reintento'),
    contexto_agente: sadiMeta.directriz_ia || '',
  };
}

export function hydrateCampaignRow(row) {
  if (!row || typeof row !== 'object') return row;
  const part = row.participantes && typeof row.participantes === 'object' ? row.participantes : {};
  const meta = part._sadi_meta && typeof part._sadi_meta === 'object' ? part._sadi_meta : {};
  const fechaProg = row.fecha_programada ? String(row.fecha_programada).slice(0, 10) : null;
  const fechasEjecucion = Array.isArray(meta.fechas_ejecucion) && meta.fechas_ejecucion.length > 0
    ? meta.fechas_ejecucion
    : (fechaProg ? [fechaProg] : []);

  return {
    ...meta,
    ...row,
    id: row.id,
    hospital_id: row.hospital_id,
    nombre: row.nombre,
    estado: row.estado || meta.estado || 'Programada',
    destinatarios: Number(row.destinatarios ?? meta.pacientes_asignados ?? 0) || 0,
    pacientes_asignados: Number(row.destinatarios ?? meta.pacientes_asignados ?? 0) || 0,
    enviados: Number(row.enviados ?? 0) || 0,
    entregados: Number(row.entregados ?? 0) || 0,
    fallidos: Number(row.fallidos ?? 0) || 0,
    pendientes: Number(row.pendientes ?? 0) || 0,
    fecha_programada: fechaProg,
    fechas_ejecucion: fechasEjecucion,
    fecha_creacion: row.created_at || meta.fecha_creacion || new Date().toISOString(),
    ano: Number(row.anio ?? meta.ano ?? (fechaProg ? Number(fechaProg.slice(0, 4)) : new Date().getFullYear())),
    mes_index: Number.isFinite(Number(meta.mes_index))
      ? Number(meta.mes_index)
      : (row.mes ? Math.max(0, Number(row.mes) - 1) : (fechaProg ? Math.max(0, Number(fechaProg.slice(5, 7)) - 1) : 0)),
    directriz_ia:
      meta.canales_detalle?.call === false
        ? ''
        : (meta.directriz_ia !== undefined ? meta.directriz_ia : (row.contexto_agente || '')),
    mensaje_sms: meta.canales_detalle?.sms === false ? '' : (meta.mensaje_sms || ''),
    asunto_email: meta.canales_detalle?.email === false ? '' : (meta.asunto_email || ''),
    mensaje_email: meta.canales_detalle?.email === false ? '' : (meta.mensaje_email || ''),
    canales_detalle: meta.canales_detalle || row.canales_detalle || { call: true, sms: true, email: true, whatsapp: false },
    canal: meta.canal || row.canal || 'call, sms, email',
    tipo_origen: meta.tipo_origen || row.tipo_origen || 'curso_vida',
    origen_id: meta.origen_id ?? row.origen_id ?? null,
    origen_nombre: meta.origen_nombre || row.origen_nombre || row.edad_curso_vida || 'Cursos de Vida Res. 3280',
    lugar: meta.lugar || row.lugar || 'Hospital Central SADI',
    segmento_cursos: Array.isArray(meta.segmento_cursos) ? meta.segmento_cursos : [],
    segmento_riesgos: Array.isArray(meta.segmento_riesgos) ? meta.segmento_riesgos : [],
    pacientes_ids: Array.isArray(meta.pacientes_ids) ? meta.pacientes_ids : [],
    pacientes_detalle: Array.isArray(meta.pacientes_detalle) ? meta.pacientes_detalle : [],
    _origin: 'sadi_db',
  };
}

export const campaignService = {
  /**
   * Obtener todas las campañas de un hospital
   * ✅ OPTIMIZADO: Mejor manejo de errores
   */
  async getAll(hospitalId) {
    try {
      console.log('📊 Obteniendo campañas para hospital:', hospitalId);
      
      const makeQuery = () => {
        let query = supabase
          .from('campaigns')
          .select('*')
          .order('created_at', { ascending: false });
        
        if (hospitalId) {
          query = query.eq('hospital_id', hospitalId);
        }

        return query;
      };

      const run = async () => withTimeout(makeQuery(), 12000, 'Tiempo de espera agotado al cargar campañas');
      let { data, error } = await run();
      if (error && isSupabaseAuthError(error)) {
        await supabase.auth.refreshSession().catch(() => null);
        ({ data, error } = await run());
      }

      if (error) {
        console.error('❌ Error obteniendo campañas:', error);
        
        // Manejar error de recursión
        if (error.message?.includes('infinite recursion')) {
          console.warn('⚠️ Error de recursión detectado, retornando array vacío');
          return { success: true, data: [] };
        }
        
        throw error;
      }

      const hydrated = (data || []).map(hydrateCampaignRow);
      console.log('✅ Campañas obtenidas:', hydrated.length);
      return { success: true, data: hydrated };
    } catch (error) {
      console.error('💥 Error en getAll:', error);
      return { success: false, error: error.message, data: [] };
    }
  },

  /**
   * Obtener una campaña por ID
   */
  async getById(id) {
    try {
      console.log('🔍 Obteniendo campaña:', id);
      
      const { data, error } = await supabase
        .from('campaigns')
        .select('*')
        .eq('id', id)
        .single();

      if (error) {
        console.error('❌ Error obteniendo campaña:', error);
        throw error;
      }

      const hydrated = hydrateCampaignRow(data);
      console.log('✅ Campaña encontrada:', hydrated?.nombre);
      return { success: true, data: hydrated };
    } catch (error) {
      console.error('💥 Error en getById:', error);
      return { success: false, error: error.message };
    }
  },

  /**
   * Crear una nueva campaña
   * ✅ OPTIMIZADO: Mejor cálculo de participantes
   */
  async create(campaignData) {
    try {
      console.log('📝 Creando nueva campaña:', campaignData);
      
      // Validar datos requeridos
      if (!campaignData.hospitalId) {
        campaignData.hospitalId = DEFAULT_HOSPITAL_ID;
      }
      if (!campaignData.nombre) {
        throw new Error('nombre es requerido');
      }

      // Si no viene templateId, buscar la primera disponible o usar UUID por defecto
      let templateId = campaignData.templateId;
      if (!templateId) {
        const { data: defaultTemplates } = await supabase.from('templates').select('id').limit(1);
        templateId = defaultTemplates?.[0]?.id || '10000000-0000-0000-0000-000000000001';
      }

      // Si no viene segmentId, buscar el primero disponible
      let segmentId = campaignData.segmentId;
      if (!segmentId) {
        const { data: defaultSegments } = await supabase.from('segments').select('id').limit(1);
        segmentId = defaultSegments?.[0]?.id || '30000000-0000-0000-0000-000000000001';
      }

      // Calcular destinatarios y demografía exacta en PostgreSQL sobre el 100% de pacientes (142k+)
      let destinatarios = 0;
      const participantes = {
        hombres: 0,
        mujeres: 0,
        ninos: 0,
        ninas: 0,
        edad_tipo: campaignData.edadTipo || 'cualquiera',
        edad_curso_vida: campaignData.edadCursoVida || null,
        edad_custom: campaignData.edadCustom || null,
        modo_reintento: campaignData.modoReintento || 'hasta_responder',
        contexto_agente: campaignData.contextoAgente || ''
      };

      if (segmentId) {
        const res = await segmentService.getPatientsInSegmentPaginated(segmentId, 1, 1);
        if (res.success) {
          destinatarios = Number(res.totalCount || 0);
          participantes.hombres = Number(res.demografia?.hombres || 0);
          participantes.mujeres = Number(res.demografia?.mujeres || 0);
          participantes.ninos = Number(res.demografia?.ninos || 0);
          participantes.ninas = Number(res.demografia?.ninas || 0);
        }
      } else {
        const { data: demoRows } = await supabase.rpc('get_dashboard_patient_demography', {
          p_hospital_id: campaignData.hospitalId || null,
        });
        const row = Array.isArray(demoRows) ? demoRows[0] : demoRows;
        if (row) {
          destinatarios = Number(row.total_patients || 0);
          participantes.hombres = Number(row.hombres || 0);
          participantes.mujeres = Number(row.mujeres || 0);
          participantes.ninos = Number(row.ninos || 0);
          participantes.ninas = Number(row.ninas || 0);
        }
      }

      const anio = campaignData.anio ? Number(campaignData.anio) : new Date().getFullYear();
      const mes = campaignData.mes ? Number(campaignData.mes) : (new Date().getMonth() + 1);
      const diaInicio = campaignData.diaInicio ? Number(campaignData.diaInicio) : 1;
      const mm = String(mes).padStart(2, '0');
      const dd = String(diaInicio).padStart(2, '0');
      const fechaProgramada = campaignData.fechaProgramada || `${anio}-${mm}-${dd}`;
      const horaProgramada = campaignData.horaProgramada || '10:00:00';

      // Preparar datos para insertar
      const insertData = {
        nombre: campaignData.nombre,
        template_id: templateId,
        segment_id: segmentId,
        hospital_id: campaignData.hospitalId,
        fecha_programada: fechaProgramada,
        hora_programada: horaProgramada,
        estado: 'Programada',
        destinatarios: destinatarios,
        enviados: 0,
        entregados: 0,
        fallidos: 0,
        participantes: participantes,
        anio: anio,
        mes: mes,
        dia_inicio: diaInicio,
        edad_tipo: campaignData.edadTipo || 'cualquiera',
        edad_curso_vida: campaignData.edadCursoVida || null,
        edad_custom: campaignData.edadCustom || null,
        modo_reintento: campaignData.modoReintento || 'hasta_responder',
        contexto_agente: campaignData.contextoAgente || ''
      };

      console.log('📤 Datos a insertar:', insertData);

      const runInsert = () => supabase
        .from('campaigns')
        .insert([insertData])
        .select('*')
        .single();

      const { data, error } = await withTimeout(runInsert(), 15000, 'Tiempo de espera agotado al crear campaña');

      if (error) {
        console.error('❌ Error al crear campaña:', error);
        throw error;
      }

      console.log('✅ Campaña creada exitosamente:', data);
      return { success: true, data };
    } catch (error) {
      console.error('💥 Error en create:', error);
      
      // Manejar errores específicos
      if (error.message?.includes('infinite recursion')) {
        return { 
          success: false, 
          error: 'Error de permisos en la base de datos. Verifica las políticas RLS.' 
        };
      }
      
      if (error.code === '42501') {
        return { 
          success: false, 
          error: 'No tienes permisos para crear campañas. Contacta al administrador.' 
        };
      }

      return { success: false, error: error.message };
    }
  },

  /**
   * Actualizar una campaña existente
   */
  async update(id, campaignData) {
    try {
      console.log('✏️ Actualizando campaña:', id);
      
      const updateData = {
        nombre: campaignData.nombre,
        template_id: campaignData.templateId,
        segment_id: campaignData.segmentId,
        fecha_programada: campaignData.fechaProgramada,
        hora_programada: campaignData.horaProgramada,
        updated_at: new Date().toISOString()
      };

      // Si se cambió el segmento, recalcular destinatarios
      if (campaignData.segmentId) {
        const { data: patientsData } = await segmentService.getPatientsInSegment(
          campaignData.segmentId
        );
        
        const destinatarios = patientsData?.length || 0;
        updateData.destinatarios = destinatarios;

        // Recalcular participantes
        const participantes = {
          hombres: 0,
          mujeres: 0,
          ninos: 0,
          ninas: 0
        };

        if (patientsData && patientsData.length > 0) {
          patientsData.forEach(patient => {
            let edad = patient.edad || 0;
            if (!edad && patient.fecha_nacimiento) {
              const birthDate = new Date(patient.fecha_nacimiento);
              const today = new Date();
              edad = today.getFullYear() - birthDate.getFullYear();
            }
            
            const sexo = (patient.sex || patient.sexo || '').toLowerCase();
            const esHombre = ['masculino', 'm', 'male', 'hombre'].includes(sexo);
            const esMujer = ['femenino', 'f', 'female', 'mujer'].includes(sexo);
            
            if (esHombre) {
              if (edad < 18) participantes.ninos++;
              else participantes.hombres++;
            } else if (esMujer) {
              if (edad < 18) participantes.ninas++;
              else participantes.mujeres++;
            }
          });
        }

        updateData.participantes = participantes;
      }

      console.log('📤 Datos a actualizar:', updateData);

      const { data, error } = await supabase
        .from('campaigns')
        .update(updateData)
        .eq('id', id)
        .select('*')
        .single();

      if (error) {
        console.error('❌ Error al actualizar campaña:', error);
        throw error;
      }

      console.log('✅ Campaña actualizada exitosamente');
      return { success: true, data };
    } catch (error) {
      console.error('💥 Error en update:', error);
      return { success: false, error: error.message };
    }
  },

  /**
   * Eliminar una campaña
   */
  async delete(id) {
    try {
      console.log('🗑️ Eliminando campaña:', id);
      
      const runDelete = () => supabase
        .from('campaigns')
        .delete()
        .eq('id', id);

      const { error } = await withTimeout(runDelete(), 15000, 'Tiempo de espera agotado al eliminar campaña');

      if (error) {
        console.error('❌ Error al eliminar campaña:', error);
        throw error;
      }

      console.log('✅ Campaña eliminada exitosamente');
      return { success: true };
    } catch (error) {
      console.error('💥 Error en delete:', error);
      return { success: false, error: error.message };
    }
  },

  /**
   * Cambiar el estado de una campaña
   */
  async updateStatus(id, newStatus) {
    try {
      console.log('🔄 Actualizando estado de campaña:', id, 'a', newStatus);
      
      const updateData = {
        estado: newStatus,
        updated_at: new Date().toISOString()
      };

      // Si se cambia a 'Activa', registrar fecha de envío
      if (newStatus === 'Activa') {
        updateData.fecha_envio = new Date().toISOString();
      }

      // Si se cambia a 'Completada', registrar fecha de completado
      if (newStatus === 'Completada') {
        updateData.fecha_completado = new Date().toISOString();
      }

      const runUpdateStatus = () => supabase
        .from('campaigns')
        .update(updateData)
        .eq('id', id)
        .select()
        .single();
      const { data, error } = await withTimeout(runUpdateStatus(), 15000, 'Tiempo de espera agotado al actualizar estado');

      if (error) {
        console.error('❌ Error al actualizar estado:', error);
        throw error;
      }

      console.log('✅ Estado actualizado exitosamente');
      return { success: true, data };
    } catch (error) {
      console.error('💥 Error en updateStatus:', error);
      return { success: false, error: error.message };
    }
  },

  /**
   * Enviar campaña inmediatamente usando Edge Function
   * ✅ MANTIENE TU VERSIÓN OPTIMIZADA
   */
  async sendNow(campaignId) {
    try {
      console.log('🚀 [sendNow] Iniciando envío de campaña:', campaignId);

      if (!campaignId) {
        throw new Error('ID de campaña es requerido');
      }

      console.log('📡 [sendNow] Llamando a Edge Function...');

      const onlyDoc = getLocalSinglePatientDoc();
      const invokePromise = supabase.functions.invoke('send-sms', {
        body: {
          campaignId: campaignId,
          ...(onlyDoc ? { onlyDocument: onlyDoc } : {}),
        }
      });

      const timeoutMs = 45000;
      const { data, error } = await Promise.race([
        invokePromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`timeout_after_${timeoutMs}ms`)), timeoutMs)
        ),
      ]);

      console.log('📥 [sendNow] Respuesta de Edge Function:', { data, error });

      if (error) {
        console.error('❌ [sendNow] Error de Edge Function:', error);
        
        if (error.message?.includes('FunctionsHttpError')) {
          throw new Error('La función de envío no está disponible. Verifica el servicio en el Núcleo SADI.');
        }
        
        if (error.message?.includes('timeout')) {
          throw new Error('El envío está tomando más tiempo del esperado. La campaña continuará en segundo plano.');
        }

        throw new Error(error.message || 'Error desconocido al enviar campaña');
      }

      if (!data) {
        throw new Error('No se recibió respuesta de la función de envío');
      }

      console.log('✅ [sendNow] Campaña procesada exitosamente:', data);

      if (data.queued === true) {
        return {
          success: true,
          data: data,
          mensaje: `Envío iniciado (${data.procesados || 0} mensajes en cola). Actualiza en unos segundos.`
        };
      }

      return {
        success: true,
        data: data,
        mensaje: `${data.enviados || 0} mensajes enviados, ${data.entregados || 0} entregados, ${data.fallidos || 0} fallidos`
      };

    } catch (error) {
      console.error('💥 [sendNow] Error general:', error);

      if (String(error?.message || '').includes('timeout_after_')) {
        return {
          success: true,
          data: { queued: true },
          mensaje: 'Envío iniciado. Está tardando más de lo normal; revisa el progreso en unos segundos.'
        };
      }

      return {
        success: false,
        error: error.message || 'Error desconocido al enviar campaña',
        detalles: error
      };
    }
  },

  /**
   * Obtener estadísticas de campañas
   * ✅ OPTIMIZADO: Sin consultas recursivas
   */
  async getStats(hospitalId) {
    try {
      console.log('📈 Obteniendo estadísticas de campañas');
      
      const { data, error } = await supabase
        .from('campaigns')
        .select('estado, destinatarios, enviados, entregados, fallidos')
        .eq('hospital_id', hospitalId);

      if (error) {
        // Si hay error de recursión, retornar stats vacías
        if (error.message?.includes('infinite recursion')) {
          console.warn('⚠️ Error de recursión, retornando stats vacías');
          return {
            success: true,
            data: {
              total: 0,
              programadas: 0,
              activas: 0,
              completadas: 0,
              totalDestinatarios: 0,
              totalEnviados: 0,
              totalEntregados: 0,
              totalFallidos: 0,
              tasaExito: '0.00'
            }
          };
        }
        throw error;
      }

      const stats = {
        total: data?.length || 0,
        programadas: data?.filter(c => c.estado === 'Programada').length || 0,
        activas: data?.filter(c => c.estado === 'Activa').length || 0,
        completadas: data?.filter(c => c.estado === 'Completada').length || 0,
        totalDestinatarios: data?.reduce((sum, c) => sum + (c.destinatarios || 0), 0) || 0,
        totalEnviados: data?.reduce((sum, c) => sum + (c.enviados || 0), 0) || 0,
        totalEntregados: data?.reduce((sum, c) => sum + (c.entregados || 0), 0) || 0,
        totalFallidos: data?.reduce((sum, c) => sum + (c.fallidos || 0), 0) || 0,
        tasaExito: '0.00'
      };

      if (stats.totalEnviados > 0) {
        stats.tasaExito = ((stats.totalEntregados / stats.totalEnviados) * 100).toFixed(2);
      }

      console.log('✅ Estadísticas calculadas:', stats);
      return { success: true, data: stats };
    } catch (error) {
      console.error('💥 Error en getStats:', error);
      return { 
        success: false, 
        error: error.message,
        data: {
          total: 0,
          programadas: 0,
          activas: 0,
          completadas: 0,
          totalDestinatarios: 0,
          totalEnviados: 0,
          totalEntregados: 0,
          totalFallidos: 0,
          tasaExito: '0.00'
        }
      };
    }
  },

  /**
   * Obtener campañas programadas para hoy
   */
  async getScheduledForToday(hospitalId) {
    try {
      const today = new Date().toISOString().split('T')[0];
      
      const { data, error } = await supabase
        .from('campaigns')
        .select('*')
        .eq('hospital_id', hospitalId)
        .eq('estado', 'Programada')
        .eq('fecha_programada', today)
        .order('hora_programada', { ascending: true });

      if (error) throw error;

      return { success: true, data: (data || []).map(hydrateCampaignRow) };
    } catch (error) {
      console.error('💥 Error en getScheduledForToday:', error);
      return { success: false, error: error.message, data: [] };
    }
  },

  /**
   * Persistir una campaña completa (Cronograma Res. 3280, Campaña Rápida o Relanzamiento)
   * directamente en PostgreSQL `public.campaigns` en el VPS.
   */
  async createRichCampaign(campaignPayload, hospitalId = null) {
    try {
      const dbRow = buildRichCampaignDbPayload(campaignPayload, hospitalId);
      const runInsert = () =>
        supabase
          .from('campaigns')
          .insert([dbRow])
          .select('*')
          .single();

      let { data, error } = await withTimeout(
        runInsert(),
        15000,
        'Tiempo de espera agotado al guardar campaña en PostgreSQL SADI'
      );
      if (error && isSupabaseAuthError(error)) {
        await supabase.auth.refreshSession().catch(() => null);
        ({ data, error } = await withTimeout(
          runInsert(),
          15000,
          'Tiempo de espera agotado al guardar campaña en PostgreSQL SADI'
        ));
      }
      if (error) {
        console.error('❌ Error persistiendo campaña en BD SADI:', error);
        return { success: false, error: error.message || 'No se pudo guardar la campaña en BD SADI' };
      }
      return { success: true, data: hydrateCampaignRow(data) };
    } catch (error) {
      console.error('💥 Error en createRichCampaign:', error);
      return { success: false, error: error?.message || 'Error inesperado al guardar campaña' };
    }
  },

  /**
   * Actualizar campaña completa (mensajes, canales, estado, métricas de despacho) en PostgreSQL VPS.
   */
  async updateRichCampaign(id, updates = {}, existingCampaign = null) {
    if (!UUID_REGEX.test(String(id || ''))) {
      return { success: false, skipped: true, error: 'Campaña local sin UUID de BD' };
    }
    try {
      let base = existingCampaign;
      if (!base) {
        const fetched = await this.getById(id);
        base = fetched.success ? fetched.data : { id };
      }

      const merged = { ...base, ...updates, id };
      const dbPayload = buildRichCampaignDbPayload(merged, merged.hospital_id || merged.hospitalId || null);
      const patch = {
        nombre: dbPayload.nombre,
        estado: dbPayload.estado,
        fecha_programada: dbPayload.fecha_programada,
        hora_programada: dbPayload.hora_programada,
        destinatarios: dbPayload.destinatarios,
        enviados: dbPayload.enviados,
        entregados: dbPayload.entregados,
        fallidos: dbPayload.fallidos,
        pendientes: dbPayload.pendientes,
        participantes: dbPayload.participantes,
        contexto_agente: dbPayload.contexto_agente,
        updated_at: new Date().toISOString(),
      };
      if (patch.estado === 'Activa' && !base?.fecha_envio) {
        patch.fecha_envio = new Date().toISOString();
      }
      if (patch.estado === 'Completada' && !base?.fecha_completado) {
        patch.fecha_completado = new Date().toISOString();
      }

      const runUpdate = () =>
        supabase
          .from('campaigns')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();

      let { data, error } = await withTimeout(runUpdate(), 15000, 'Tiempo de espera agotado al actualizar campaña');
      if (error && isSupabaseAuthError(error)) {
        await supabase.auth.refreshSession().catch(() => null);
        ({ data, error } = await withTimeout(runUpdate(), 15000, 'Tiempo de espera agotado al actualizar campaña'));
      }
      if (error) {
        console.error('❌ Error actualizando campaña en BD SADI:', error);
        return { success: false, error: error.message };
      }
      return { success: true, data: hydrateCampaignRow(data) };
    } catch (error) {
      console.error('💥 Error en updateRichCampaign:', error);
      return { success: false, error: error?.message || 'Error actualizando campaña' };
    }
  }
};
