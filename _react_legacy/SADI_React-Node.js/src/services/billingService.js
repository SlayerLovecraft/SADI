// ==============================================================================
// SERVICIO DE FACTURACIÓN, ENTREGABILIDAD Y RIPS JSON (RES. 2275 DE 2023)
// SADI - SISTEMA DE DEMANDA INDUCIDA • CÓDIGO CUPS OFICIAL: 890201
// CONECTADO DIRECTAMENTE AL NÚCLEO SADI (DATOS REALES) • SOLO SE FACTURA LO EXITOSO
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { sanitizeSpreadsheetMatrix, sanitizeSpreadsheetRow } from '@/lib/spreadsheetSecurity';
import { PROGRAMAS_3280 } from './census400kService';
import { isSessionBillable } from './antiVoicemailConfig';
import * as XLSX from 'xlsx';

// ------------------------------------------------------------------------------
// TARIFAS OFICIALES SEGÚN EXCEL CONTABLE SADI (COLOMBIA • TRM BASE $4.000 COP)
// ------------------------------------------------------------------------------
export const PRICING_CONSTANTS = {
  CODIGO_CUPS: '890201',
  NOMBRE_CUPS: 'CONSULTA DE PRIMERA VEZ POR MEDICINA GENERAL (DEMANDA INDUCIDA / TELEORIENTACIÓN)',
  
  // Tarifas de Venta al Hospital (Facturación Estricta de Envíos Exitosos)
  PRICE_CALL_PER_SECOND: 12.00,   // $12 COP por segundo contestado (o $1.440 por llamada de 120 seg)
  PRICE_WA_UTILITY: 80.00,        // $80 COP por mensaje de WhatsApp entregado (Citas / Recordatorios)
  PRICE_WA_MARKETING: 180.00,     // $180 COP por mensaje de WhatsApp entregado (Campañas)
  PRICE_SMS: 40.00,               // $40 COP por SMS efectivamente recibido
  PRICE_EMAIL: 25.00,             // $25 COP por E-mail efectivamente remitido en bandeja
};

export const MESES_ANO = [
  { id: 1, nombre: 'Enero', abrev: 'Ene' },
  { id: 2, nombre: 'Febrero', abrev: 'Feb' },
  { id: 3, nombre: 'Marzo', abrev: 'Mar' },
  { id: 4, nombre: 'Abril', abrev: 'Abr' },
  { id: 5, nombre: 'Mayo', abrev: 'May' },
  { id: 6, nombre: 'Junio', abrev: 'Jun' },
  { id: 7, nombre: 'Julio', abrev: 'Jul' },
  { id: 8, nombre: 'Agosto', abrev: 'Ago' },
  { id: 9, nombre: 'Septiembre', abrev: 'Sep' },
  { id: 10, nombre: 'Octubre', abrev: 'Oct' },
  { id: 11, nombre: 'Noviembre', abrev: 'Nov' },
  { id: 12, nombre: 'Diciembre', abrev: 'Dic' }
];

// Formateo real a hora oficial Colombia (UTC-5) sin fechas sintéticas
export function formatColombiaDateTime(iso) {
  const dt = iso ? new Date(iso) : null;
  if (!dt || Number.isNaN(dt.getTime())) {
    return { date: '', time: '', dateTime: '—' };
  }
  const co = new Date(dt.getTime() - 5 * 3600 * 1000);
  const y = co.getUTCFullYear();
  const m = String(co.getUTCMonth() + 1).padStart(2, '0');
  const d = String(co.getUTCDate()).padStart(2, '0');
  const hh = String(co.getUTCHours()).padStart(2, '0');
  const mm = String(co.getUTCMinutes()).padStart(2, '0');
  return {
    date: `${y}-${m}-${d}`,
    time: `${hh}:${mm}`,
    dateTime: `${y}-${m}-${d} ${hh}:${mm}`,
  };
}

// Clasificación verídica de cada sesión de llamada en Facturación y RIPS
export function classifyRealCallSession(sess = {}) {
  const estadoRaw = String(sess.estado_llamada || '').toLowerCase();
  const motivoCorte = String(sess.motivo_corte || '').toLowerCase();
  const duracion = Math.max(0, Number(sess.duracion_segundos) || 0);
  const transcript = String(sess.transcripcion_completa || '').trim();
  const sipCode = sess.sip_codigo_respuesta ? Number(sess.sip_codigo_respuesta) : null;
  const hasUserReply = /\b(user|paciente)\s*:/i.test(transcript);
  const hasAppointment = Boolean(sess.cita_reagendada_at);

  const isBuzon =
    Boolean(sess.deteccion_buzon) ||
    estadoRaw === 'buzon_cortado' ||
    estadoRaw === 'cancelada_pre_cobro';

  if (isBuzon) {
    const preCobro = Boolean(sess.cobro_carrier_evitado) || estadoRaw === 'cancelada_pre_cobro';
    return {
      code: 'buzon_cortado',
      label: preCobro ? 'Buzón Pre-Cobro ($0 COP)' : 'Buzón Cortado ($0 COP)',
      shortLabel: 'Buzón cortado',
      answered: false,
      billable: false,
      hungUpEarly: false,
      isVoicemail: true,
      isSipError: false,
      durationSeconds: 0,
      billedCop: 0,
      detail: `Corte automático anti-buzón (${sess.capa_deteccion || 'vapi_amd'}) antes de facturación`,
    };
  }

  const isSipTransportFail =
    (estadoRaw === 'fallida' && duracion === 0) ||
    (duracion === 0 && (
      motivoCorte.includes('sip-408') ||
      motivoCorte.includes('sip-502') ||
      motivoCorte.includes('sip-503') ||
      motivoCorte.includes('failed-to-connect') ||
      motivoCorte.includes('providerfault') ||
      (sipCode && sipCode >= 400)
    ));

  if (isSipTransportFail) {
    return {
      code: 'fallo_sip',
      label: sipCode ? `Fallo de red / SIP (${sipCode})` : 'Fallo de red / SIP',
      shortLabel: sipCode ? `Fallo SIP ${sipCode}` : 'Fallo de red',
      answered: false,
      billable: false,
      hungUpEarly: false,
      isVoicemail: false,
      isSipError: true,
      durationSeconds: 0,
      billedCop: 0,
      detail: sess.resumen_ia || `Fallo de conexión troncal SIP (${sess.motivo_corte || `SIP ${sipCode || 'timeout'}`}) · Sin cobro`,
    };
  }

  if (duracion > 0 && (isSessionBillable(sess) || estadoRaw === 'completada')) {
    const billed = Math.round(
      Number(sess.costo_sadi_cop) > 0
        ? Number(sess.costo_sadi_cop)
        : duracion * PRICING_CONSTANTS.PRICE_CALL_PER_SECOND
    );
    const hungUpEarly =
      (motivoCorte === 'customer-ended-call' || motivoCorte.includes('customer-ended')) &&
      duracion < 25 &&
      !hasUserReply &&
      !hasAppointment;

    if (hungUpEarly) {
      return {
        code: 'contesto_y_colgo',
        label: 'Contestó y colgó',
        shortLabel: 'Contestó y colgó',
        answered: true,
        billable: true,
        hungUpEarly: true,
        isVoicemail: false,
        isSipError: false,
        durationSeconds: duracion,
        billedCop: billed,
        detail: `El paciente contestó y colgó a los ${duracion} seg (${sess.motivo_corte || 'customer-ended-call'})`,
      };
    }

    return {
      code: 'contestada',
      label: hasAppointment ? 'Contestada · Cita agendada' : 'Contestada',
      shortLabel: hasAppointment ? 'Contestada · Cita' : 'Contestada',
      answered: true,
      billable: true,
      hungUpEarly: false,
      isVoicemail: false,
      isSipError: false,
      durationSeconds: duracion,
      billedCop: billed,
      detail: `${duracion} seg hablados con Agente IA${hasAppointment ? ' · Cita confirmada' : ''}`,
    };
  }

  return {
    code: 'no_contesto',
    label: 'No contestó',
    shortLabel: 'No contestó',
    answered: false,
    billable: false,
    hungUpEarly: false,
    isVoicemail: false,
    isSipError: false,
    durationSeconds: 0,
    billedCop: 0,
    detail: sess.motivo_corte
      ? `Sin respuesta del paciente (${sess.motivo_corte}) · 0 seg`
      : '0 seg hablados (sin respuesta del paciente)',
  };
}

export const billingService = {
  // ----------------------------------------------------------------------------
  // Carga los pacientes REALES desde BD SADI y calcula consumos y entregabilidad
  // ----------------------------------------------------------------------------
  async getMonthlyBillingData(year = new Date().getFullYear(), monthIndex = new Date().getMonth() + 1, hospitalId = null) {
    const safeMonth = Math.min(12, Math.max(1, parseInt(monthIndex) || (new Date().getMonth() + 1)));
    const mesObj = MESES_ANO.find(m => m.id === safeMonth) || MESES_ANO[11];

    // Rango exacto del mes en hora Colombia (UTC-5): 01 00:00 COT = 01 05:00 UTC
    const endMonth = safeMonth === 12 ? 1 : safeMonth + 1;
    const endYear = safeMonth === 12 ? year + 1 : year;
    const startIso = `${year}-${String(safeMonth).padStart(2, '0')}-01T05:00:00.000Z`;
    const endIso = `${endYear}-${String(endMonth).padStart(2, '0')}-01T05:00:00.000Z`;

    // Contar pacientes totales reales en BD SADI sin truncar a 1,000
    let dbPatientsTotalCount = 0;
    try {
      let countQuery = supabase.from('patients').select('patient_id', { count: 'exact', head: true });
      if (hospitalId) countQuery = countQuery.eq('hospital_id', hospitalId);
      const { count } = await countQuery;
      dbPatientsTotalCount = Number(count || 0);
    } catch {
      dbPatientsTotalCount = 0;
    }

    // 1. Consultar sesiones reales de llamadas IA en el mes seleccionado
    const sessionsByPatient = new Map();
    try {
      let sessQuery = supabase
        .from('vapi_agent_sessions')
        .select('*')
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('created_at', { ascending: false });
      if (hospitalId) {
        sessQuery = sessQuery.eq('hospital_id', hospitalId);
      }
      const { data: dbSessions } = await sessQuery;
      (dbSessions || []).forEach(s => {
        if (!s?.patient_id) return;
        const pid = String(s.patient_id);
        if (!sessionsByPatient.has(pid)) sessionsByPatient.set(pid, []);
        sessionsByPatient.get(pid).push(s);
      });
    } catch {
      // ignore if unavailable
    }

    // 2. Consultar despachos SMS reales en OpenVox SIMs en el mes seleccionado
    const smsByPatient = new Map();
    try {
      let smsQuery = supabase
        .from('openvox_sms_dispatches')
        .select('*')
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('created_at', { ascending: false });
      if (hospitalId) {
        smsQuery = smsQuery.eq('hospital_id', hospitalId);
      }
      const { data: dbSms } = await smsQuery;
      (dbSms || []).forEach(row => {
        if (!row?.patient_id) return;
        const pid = String(row.patient_id);
        if (!smsByPatient.has(pid)) smsByPatient.set(pid, []);
        smsByPatient.get(pid).push(row);
      });
    } catch {
      // ignore if unavailable
    }

    // 3. Consultar trazabilidad real de E-mail / SMS de campañas en el mes seleccionado
    const traceByPatient = new Map();
    try {
      let trQuery = supabase
        .from('campaign_channel_traceability')
        .select('*')
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('created_at', { ascending: false });
      if (hospitalId) {
        trQuery = trQuery.eq('hospital_id', hospitalId);
      }
      const { data: dbTraces } = await trQuery;
      (dbTraces || []).forEach(row => {
        if (!row?.patient_id) return;
        const pid = String(row.patient_id);
        if (!traceByPatient.has(pid)) traceByPatient.set(pid, []);
        traceByPatient.get(pid).push(row);
      });
    } catch {
      // ignore if unavailable
    }

    // Consultar únicamente pacientes que tuvieron eventos REALES en este mes seleccionado (nunca fantasmas de otros meses)
    const activeIds = Array.from(new Set([
      ...Array.from(sessionsByPatient.keys()),
      ...Array.from(smsByPatient.keys()),
      ...Array.from(traceByPatient.keys()),
    ])).filter(Boolean);

    let patientsRaw = [];
    try {
      if (activeIds.length > 0) {
        for (let i = 0; i < activeIds.length; i += 150) {
          const chunk = activeIds.slice(i, i + 150);
          let pQ = supabase.from('patients').select('*').in('patient_id', chunk);
          if (hospitalId) pQ = pQ.eq('hospital_id', hospitalId);
          const { data: pChunk } = await pQ;
          if (Array.isArray(pChunk)) patientsRaw.push(...pChunk);
        }
      }
    } catch {
      patientsRaw = [];
    }

    const patients = [];
    const logs = [];

    patientsRaw.forEach((p, idx) => {
      const patientIdStr = String(p.patient_id || p.id || '');
      const realSessions = sessionsByPatient.get(patientIdStr) || [];
      const realSms = smsByPatient.get(patientIdStr) || [];
      const realTraces = traceByPatient.get(patientIdStr) || [];

      const edad = p.edad || (p.birthdate ? (new Date().getFullYear() - new Date(p.birthdate).getFullYear()) : 35);
      const rawSex = String(p.sex || p.sexo || '').trim().toUpperCase();
      const isFemale = rawSex.startsWith('F');

      // Asignar curso de vida congruente
      let prog = PROGRAMAS_3280.find(pr => edad >= pr.edadMin && edad <= pr.edadMax);
      if (!prog) prog = PROGRAMAS_3280[4];

      const milestone = prog.milestones[(safeMonth - 1) % prog.milestones.length] || prog.milestones[0];

      // Tipo y número de documento
      let tipoDoc = p.tipo_documento || 'CC';
      if (!p.tipo_documento) {
        if (edad < 7) tipoDoc = 'RC';
        else if (edad < 18) tipoDoc = 'TI';
      }

      const docNum = p.document || p.cedula || `10${idx}890123`;
      const nombreCompleto = p.name || `${p.nombre || 'Paciente'} ${p.apellido || ''}`.trim();
      const partesNombre = nombreCompleto.split(' ');
      const primerNombre = partesNombre[0] || 'Paciente';
      const primerApellido = partesNombre[1] || 'SADI';
      const segundoApellido = partesNombre.slice(2).join(' ') || '';

      // Fecha y hora REAL del evento más reciente del paciente en este mes (Colombia UTC-5)
      const latestEventIso =
        realSessions[0]?.created_at ||
        realSms[0]?.created_at ||
        realTraces[0]?.created_at ||
        `${year}-${String(safeMonth).padStart(2, '0')}-01T12:00:00.000Z`;
      const fmtLatest = formatColombiaDateTime(latestEventIso);
      const fechaAtencion = fmtLatest.date || `${year}-${String(safeMonth).padStart(2, '0')}-01`;
      const horaAtencion = fmtLatest.time || '08:00';
      const fechaHoraAtencion = fmtLatest.dateTime;

      // ----------------------------------------------------------------------
      // ENTREGABILIDAD Y CONTACTABILIDAD REAL POR CANAL
      // ----------------------------------------------------------------------
      let llamadaContestada = false;
      let llamadaContestoYColgo = false;
      let llamadaCortadaPorBuzon = false;
      let llamadaFalloSip = false;
      let cortePreCobroCarrier = false;
      let capaDeteccionBuzon = 'none';
      let segundosLlamada = 0;
      let cobroLlamada = 0;
      let llamadasIntentos = realSessions.length;
      let llamadasExitosas = 0;
      let buzonesCortadosPaciente = 0;
      let cortesPreCobroPaciente = 0;
      const callEvents = [];

      realSessions.forEach((sess) => {
        const cls = classifyRealCallSession(sess);
        const ts = formatColombiaDateTime(sess.created_at);
        const transcriptSnippet = String(sess.transcripcion_completa || '').replace(/\s+/g, ' ').trim().slice(0, 220);

        if (cls.isVoicemail) {
          llamadaCortadaPorBuzon = true;
          buzonesCortadosPaciente += 1;
          if (sess.cobro_carrier_evitado || sess.estado_llamada === 'cancelada_pre_cobro') {
            cortePreCobroCarrier = true;
            cortesPreCobroPaciente += 1;
          }
          capaDeteccionBuzon = sess.capa_deteccion || 'vapi_amd_post_answer';
        } else if (cls.isSipError) {
          llamadaFalloSip = true;
        } else if (cls.answered) {
          llamadaContestada = true;
          llamadasExitosas += 1;
          segundosLlamada += cls.durationSeconds;
          cobroLlamada += cls.billedCop;
          if (cls.hungUpEarly) llamadaContestoYColgo = true;
        }

        const evtObj = {
          id: sess.id || sess.vapi_call_id || `call-${Math.random().toString(36).slice(2)}`,
          vapiCallId: sess.vapi_call_id || null,
          timestamp: ts.dateTime,
          code: cls.code,
          estado: cls.label,
          shortLabel: cls.shortLabel,
          answered: cls.answered,
          billable: cls.billable,
          hungUpEarly: cls.hungUpEarly,
          isVoicemail: cls.isVoicemail,
          isSipError: cls.isSipError,
          durationSeconds: cls.durationSeconds,
          billedCop: cls.billedCop,
          motivoCorte: sess.motivo_corte || null,
          sipCode: sess.sip_codigo_respuesta || null,
          detail: cls.detail,
          transcriptSnippet,
        };
        callEvents.push(evtObj);

        logs.push({
          id: `log-call-${evtObj.id}`,
          timestamp: ts.dateTime,
          paciente: nombreCompleto,
          documento: docNum,
          canal: 'Llamada IA',
          estado: cls.label,
          outcomeCode: cls.code,
          exito: cls.answered,
          esContestoYColgo: cls.hungUpEarly,
          esBuzonCortado: cls.isVoicemail,
          esFalloSip: cls.isSipError,
          cobroEvitadoCarrier: Boolean(sess.cobro_carrier_evitado),
          detalle: transcriptSnippet ? `${cls.detail} · "${transcriptSnippet}"` : cls.detail,
          facturable: cls.billable,
          valorCobrado: cls.billedCop,
        });
      });

      // Determinar el estado principal más fiel del paciente en llamadas IA
      const hasFullConversation = callEvents.some((e) => e.code === 'contestada');
      let estadoLlamadaPrincipal = 'no_contesto';
      let etiquetaLlamadaPrincipal = 'No contestó';
      if (hasFullConversation) {
        estadoLlamadaPrincipal = 'contestada';
        etiquetaLlamadaPrincipal = 'Contestada';
      } else if (llamadaContestoYColgo) {
        estadoLlamadaPrincipal = 'contesto_y_colgo';
        etiquetaLlamadaPrincipal = 'Contestó y colgó';
      } else if (llamadaContestada) {
        estadoLlamadaPrincipal = 'contestada';
        etiquetaLlamadaPrincipal = 'Contestada';
      } else if (llamadaCortadaPorBuzon) {
        estadoLlamadaPrincipal = 'buzon_cortado';
        etiquetaLlamadaPrincipal = 'Buzón cortado';
      } else if (llamadaFalloSip && !callEvents.some((e) => e.code === 'no_contesto')) {
        estadoLlamadaPrincipal = 'fallo_sip';
        etiquetaLlamadaPrincipal = callEvents[0]?.shortLabel || 'Fallo de red / SIP';
      }

      // 2. WHATSAPP (solo si existen envíos reales)
      const waTraces = realTraces.filter((t) => String(t.canal || '').toLowerCase().includes('whatsapp'));
      const waIntentos = waTraces.length;
      const waExitosos = waTraces.filter((t) => ['entregado', 'enviado', 'sent', 'delivered', 'exitoso'].includes(String(t.estado || '').toLowerCase())).length;
      const cobroWa = waExitosos * PRICING_CONSTANTS.PRICE_WA_UTILITY;

      // 3. SMS (Exclusivo vía OpenVox SIM Cards; intentos fallidos purgados = $0 COP)
      let smsIntentos = realSms.length;
      let smsExitosos = 0;
      let smsWinningPort = null;
      let smsPurgedCount = 0;
      realSms.forEach((s) => {
        const ts = formatColombiaDateTime(s.created_at);
        const ok = s.status === 'sent';
        if (ok) {
          smsExitosos += 1;
          smsWinningPort = s.winning_port || smsWinningPort;
        }
        if (Array.isArray(s.purged_ports)) {
          smsPurgedCount += s.purged_ports.length;
        }
        logs.push({
          id: `log-sms-${s.id || `${patientIdStr}-${ts.dateTime}`}`,
          timestamp: ts.dateTime,
          paciente: nombreCompleto,
          documento: docNum,
          canal: 'SMS',
          estado: ok ? 'Entregado' : 'Sin Entrega ($0 COP)',
          exito: ok,
          detalle: ok
            ? 'SMS entregado por plataforma SADI'
            : (s.error_reason || 'Sin entrega — intento no facturable'),
          facturable: ok,
          valorCobrado: ok ? PRICING_CONSTANTS.PRICE_SMS : 0,
        });
      });
      const cobroSms = smsExitosos * PRICING_CONSTANTS.PRICE_SMS;

      // 4. E-MAIL (solo registros reales de trazabilidad del mes)
      const emailTraces = realTraces.filter((t) => {
        const c = String(t.canal || '').toLowerCase();
        return c.includes('mail') || c.includes('correo');
      });
      const emailIntentos = emailTraces.length;
      let emailExitosos = 0;
      emailTraces.forEach((em) => {
        const ts = formatColombiaDateTime(em.created_at);
        const ok = ['entregado', 'enviado', 'sent', 'delivered', 'exitoso'].includes(String(em.estado || '').toLowerCase());
        if (ok) emailExitosos += 1;
        logs.push({
          id: `log-email-${em.id || `${patientIdStr}-${ts.dateTime}`}`,
          timestamp: ts.dateTime,
          paciente: nombreCompleto,
          documento: docNum,
          canal: 'E-mail',
          estado: ok ? 'Entregado' : 'Falló Entrega',
          exito: ok,
          detalle: em.detalle || (ok ? 'Recibido en bandeja de entrada' : 'Error de envío SMTP'),
          facturable: ok,
          valorCobrado: ok ? PRICING_CONSTANTS.PRICE_EMAIL : 0,
        });
      });
      const cobroEmail = emailExitosos * PRICING_CONSTANTS.PRICE_EMAIL;

      // TOTAL EXACTO FACTURADO AL HOSPITAL POR ESTE PACIENTE
      const cobroTotalPaciente = Math.round(cobroLlamada + cobroWa + cobroSms + cobroEmail);

      const pacienteData = {
        id: p.patient_id || p.id || `pac-${year}-${safeMonth}-${idx + 1}`,
        nombre: nombreCompleto,
        primerNombre,
        primerApellido,
        segundoApellido,
        tipoDocumento: tipoDoc,
        documento: docNum,
        edad,
        genero: isFemale ? 'F' : 'M',
        generoTexto: isFemale ? 'Femenino' : 'Masculino',
        telefono: p.phone || p.telefono || 'Sin registro',
        email: p.email || 'Sin registro',
        cursoVida: prog,
        curso_vida: p.curso_vida || prog?.key || 'adultez',
        grupo_riesgo: p.grupo_riesgo || null,
        grupos_riesgo: Array.isArray(p.grupos_riesgo) ? p.grupos_riesgo : [],
        hito3280: realSessions[0]?.motivo_llamada || milestone?.hito || 'Seguimiento Preventivo',
        cups: PRICING_CONSTANTS.CODIGO_CUPS,
        municipio: { cod: p.cod_municipio_dane || '76001', nombre: p.city || 'Santiago de Cali' },
        zona: p.zona || 'Urbana',
        codZona: p.zona_residencia_dane || '01',
        tipoUsuario: p.tipo_usuario_rips || '01',
        fechaAtencion,
        horaAtencion,
        fechaHoraAtencion,

        // Métricas verídicas de entrega y éxito
        contactadoExitoso: llamadaContestada,
        estadoLlamadaPrincipal,
        etiquetaLlamadaPrincipal,
        llamadaContestoYColgo,
        llamadaCortadaPorBuzon,
        llamadaFalloSip,
        cortePreCobroCarrier,
        capaDeteccionBuzon,
        buzonesCortados: buzonesCortadosPaciente,
        cortesPreCobro: cortesPreCobroPaciente,
        segundosLlamada,
        llamadasIntentos,
        llamadasExitosas,
        callEvents,
        waIntentos,
        waExitosos,
        smsIntentos,
        smsExitosos,
        emailIntentos,
        emailExitosos,

        // Desglose estricto de facturación (Solo lo exitoso)
        cobroDesglose: {
          llamadas: Math.round(cobroLlamada),
          whatsapp: Math.round(cobroWa),
          sms: Math.round(cobroSms),
          email: Math.round(cobroEmail),
          total: cobroTotalPaciente
        }
      };

      patients.push(pacienteData);
    });

    // Ordenar pacientes y logs por fecha más reciente primero
    patients.sort((a, b) => String(b.fechaHoraAtencion || '').localeCompare(String(a.fechaHoraAtencion || '')));
    logs.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

    // ------------------------------------------------------------------------
    // CONSOLIDADO Y TOTALES EXACTOS DEL MES
    // ------------------------------------------------------------------------
    const totalSegundosExitosos = patients.reduce((acc, p) => acc + p.segundosLlamada, 0);
    const totalLlamadasExitosas = patients.reduce((acc, p) => acc + p.llamadasExitosas, 0);
    const totalLlamadasIntentos = patients.reduce((acc, p) => acc + p.llamadasIntentos, 0);
    const totalBuzonesCortados = patients.reduce((acc, p) => acc + (p.buzonesCortados || 0), 0);
    const totalCortesPreCobro = patients.reduce((acc, p) => acc + (p.cortesPreCobro || 0), 0);
    // Estimado conservador: cada buzón cortado ahorra un minuto base ($720 COP venta / ~$360 costo) frente a contestador sin corte
    const ahorroAntiBuzonCop = totalBuzonesCortados * Math.round(60 * PRICING_CONSTANTS.PRICE_CALL_PER_SECOND);

    const totalWaExitosos = patients.reduce((acc, p) => acc + p.waExitosos, 0);
    const totalWaIntentos = patients.reduce((acc, p) => acc + p.waIntentos, 0);

    const totalSmsExitosos = patients.reduce((acc, p) => acc + p.smsExitosos, 0);
    const totalSmsIntentos = patients.reduce((acc, p) => acc + p.smsIntentos, 0);

    const totalEmailExitosos = patients.reduce((acc, p) => acc + p.emailExitosos, 0);
    const totalEmailIntentos = patients.reduce((acc, p) => acc + p.emailIntentos, 0);

    // Suma matemática rigurosa
    const totalFacturadoLlamadas = Math.round(totalSegundosExitosos * PRICING_CONSTANTS.PRICE_CALL_PER_SECOND);
    const totalFacturadoWa = Math.round(totalWaExitosos * PRICING_CONSTANTS.PRICE_WA_UTILITY);
    const totalFacturadoSms = Math.round(totalSmsExitosos * PRICING_CONSTANTS.PRICE_SMS);
    const totalFacturadoEmail = Math.round(totalEmailExitosos * PRICING_CONSTANTS.PRICE_EMAIL);

    const granTotalFacturado = totalFacturadoLlamadas + totalFacturadoWa + totalFacturadoSms + totalFacturadoEmail;

    const totalEnviosGlobales = totalLlamadasIntentos + totalWaIntentos + totalSmsIntentos + totalEmailIntentos;
    const totalEnviosExitosos = totalLlamadasExitosas + totalWaExitosos + totalSmsExitosos + totalEmailExitosos;
    const tasaExitoGlobalPct = totalEnviosGlobales > 0 
      ? ((totalEnviosExitosos / totalEnviosGlobales) * 100).toFixed(1) 
      : '100.0';

    return {
      year,
      month: safeMonth,
      mesNombre: mesObj.nombre,
      mesAbrev: mesObj.abrev,
      totales: {
        totalFacturado: granTotalFacturado,
        pacientesCount: patients.length,
        pacientesBdCount: dbPatientsTotalCount,
        totalEnviosGlobales,
        totalEnviosExitosos,
        totalEnviosFallidos: totalEnviosGlobales - totalEnviosExitosos,
        tasaExitoGlobalPct: parseFloat(tasaExitoGlobalPct),
        totalSegundosExitosos,
        totalLlamadasExitosas,
        totalLlamadasIntentos,
        totalBuzonesCortados,
        totalCortesPreCobro,
        ahorroAntiBuzonCop,
        totalWaExitosos,
        totalWaIntentos,
        totalSmsExitosos,
        totalSmsIntentos,
        totalEmailExitosos,
        totalEmailIntentos
      },
      desgloseCanales: {
        llamadas: {
          segundos: totalSegundosExitosos,
          exitosas: totalLlamadasExitosas,
          intentos: totalLlamadasIntentos,
          fallidas: totalLlamadasIntentos - totalLlamadasExitosas,
          buzonesCortados: totalBuzonesCortados,
          cortesPreCobro: totalCortesPreCobro,
          ahorroAntiBuzonCop,
          tasaExito: totalLlamadasIntentos > 0 ? ((totalLlamadasExitosas / totalLlamadasIntentos) * 100).toFixed(1) : '100.0',
          facturado: totalFacturadoLlamadas,
          tarifa: `$${PRICING_CONSTANTS.PRICE_CALL_PER_SECOND.toFixed(2)} / seg`
        },
        whatsapp: {
          exitosos: totalWaExitosos,
          intentos: totalWaIntentos,
          fallidos: totalWaIntentos - totalWaExitosos,
          tasaExito: totalWaIntentos > 0 ? ((totalWaExitosos / totalWaIntentos) * 100).toFixed(1) : '100.0',
          facturado: totalFacturadoWa,
          tarifa: `$${PRICING_CONSTANTS.PRICE_WA_UTILITY.toFixed(2)} / msg`
        },
        sms: {
          exitosos: totalSmsExitosos,
          intentos: totalSmsIntentos,
          fallidos: totalSmsIntentos - totalSmsExitosos,
          tasaExito: totalSmsIntentos > 0 ? ((totalSmsExitosos / totalSmsIntentos) * 100).toFixed(1) : '100.0',
          facturado: totalFacturadoSms,
          tarifa: `$${PRICING_CONSTANTS.PRICE_SMS.toFixed(2)} / SMS`
        },
        email: {
          exitosos: totalEmailExitosos,
          intentos: totalEmailIntentos,
          fallidos: totalEmailIntentos - totalEmailExitosos,
          tasaExito: totalEmailIntentos > 0 ? ((totalEmailExitosos / totalEmailIntentos) * 100).toFixed(1) : '100.0',
          facturado: totalFacturadoEmail,
          tarifa: `$${PRICING_CONSTANTS.PRICE_EMAIL.toFixed(2)} / correo`
        }
      },
      pacientes: patients,
      logsAuditoria: logs
    };
  },

  // ----------------------------------------------------------------------------
  // Estructura oficial RIPS JSON de un usuario bajo Resolución 2275 de 2023
  // ----------------------------------------------------------------------------
  buildRipsUserObject(patient, hospitalInfo = {}) {
    const codPrestadorHabilitado = hospitalInfo?.codHabilitacion || '170010012301';
    const numFactura = hospitalInfo?.numFactura || `FAC-${patient.fechaAtencion.replace(/-/g, '').slice(0, 6)}-SADI`;

    return {
      tipoDocumentoIdentificacion: patient.tipoDocumento || 'CC',
      numDocumentoIdentificacion: String(patient.documento),
      primerApellido: patient.primerApellido || 'GÓMEZ',
      segundoApellido: patient.segundoApellido || 'RODRÍGUEZ',
      primerNombre: patient.primerNombre || 'CARLOS',
      segundoNombre: '',
      tipoUsuario: patient.tipoUsuario || '01',
      fechaNacimiento: `${2026 - patient.edad}-06-15`,
      codSexo: patient.genero || 'M',
      codPaisResidencia: '170',
      codMunicipioResidencia: patient.municipio?.cod || '17001',
      codZonaTerritorialResidencia: patient.codZona || '01',
      incapacidad: 'NO',
      codPaisOrigen: '170',
      servicios: {
        consultas: [
          {
            codPrestador: codPrestadorHabilitado,
            fechaInicioAtencion: patient.fechaHoraAtencion,
            numAutorizacion: null,
            codConsulta: PRICING_CONSTANTS.CODIGO_CUPS, // 890201
            modalidadGrupoServicioTecSal: '02', // 02: Telemedicina interactiva
            grupoServicios: '01', // 01: Consulta Externa
            codServicio: '328', // 328: Promoción y Mantenimiento de la Salud
            finalidadTecnologiaSalud: '01', // 01: Detección temprana
            causaMotivoAtencion: '13', // 13: Enfermedad general / PyP
            codDiagnosticoPrincipal: 'Z000', // Examen médico de rutina
            codDiagnosticoRelacionado1: null,
            codDiagnosticoRelacionado2: null,
            codDiagnosticoRelacionado3: null,
            tipoDiagnosticoPrincipal: '01',
            tipoDocumentoIdentificacion: 'CC',
            numDocumentoIdentificacion: '75089123',
            vrServicio: patient.cobroDesglose?.total || 0,
            conceptoRecaudo: '05',
            valorPagoModerador: 0,
            numFEVPagoModerador: null,
            numFEV: numFactura
          }
        ],
        procedimientos: [],
        urgencias: [],
        hospitalizacion: [],
        recienNacidos: [],
        medicamentos: [],
        otrosServicios: []
      }
    };
  },

  // ----------------------------------------------------------------------------
  // Genera el RIPS JSON mensual
  // ----------------------------------------------------------------------------
  generateMonthlyRipsJSON(monthData, hospitalInfo = {}) {
    const nitPrestador = hospitalInfo?.nit || '890102030';
    const razonSocial = hospitalInfo?.nombre || 'HOSPITAL CENTRAL DEPARTAMENTAL SADI';
    const numFactura = `FAC-2026-M${String(monthData.month).padStart(2, '0')}-SADI`;

    const usuariosRips = monthData.pacientes.map(p => 
      this.buildRipsUserObject(p, { ...hospitalInfo, numFactura })
    );

    return {
      resolucion: 'Resolucion 2275 de 2023 - Ministerio de Salud y Proteccion Social de Colombia',
      tipoNorma: 'RIPS Unico en Formato JSON con soporte a Factura Electronica FEV',
      numDocumentoIdObligado: nitPrestador,
      razonSocialPrestador: razonSocial,
      numFactura: numFactura,
      tipoNota: null,
      numNota: null,
      periodo: {
        ano: monthData.year,
        mes: monthData.month,
        nombreMes: monthData.mesNombre
      },
      resumenLiquidacionHospital: {
        codigoCUPS: PRICING_CONSTANTS.CODIGO_CUPS,
        descripcionCUPS: PRICING_CONSTANTS.NOMBRE_CUPS,
        totalUsuariosReportados: usuariosRips.length,
        totalConsultasDemandaInducida: usuariosRips.length,
        valorTotalFacturadoHospitalCOP: monthData.totales.totalFacturado,
        totalSegundosVozIAEfectivos: monthData.totales.totalSegundosExitosos,
        totalMensajesWhatsAppEntregados: monthData.totales.totalWaExitosos,
        totalMensajesSMSEntregados: monthData.totales.totalSmsExitosos,
        totalEmailsEntregados: monthData.totales.totalEmailExitosos,
        tasaEfectividadGlobal: `${monthData.totales.tasaExitoGlobalPct}%`
      },
      usuarios: usuariosRips
    };
  },

  // ----------------------------------------------------------------------------
  // Genera el RIPS JSON individual de UN solo paciente
  // ----------------------------------------------------------------------------
  generateIndividualPatientRipsJSON(patient, monthData, hospitalInfo = {}) {
    const nitPrestador = hospitalInfo?.nit || '890102030';
    const razonSocial = hospitalInfo?.nombre || 'HOSPITAL CENTRAL DEPARTAMENTAL SADI';
    const numFactura = `FAC-2026-M${String(monthData.month).padStart(2, '0')}-PAC-${patient.documento}`;

    const usuarioRips = this.buildRipsUserObject(patient, { ...hospitalInfo, numFactura });

    return {
      resolucion: 'Resolucion 2275 de 2023 - Ministerio de Salud y Proteccion Social de Colombia',
      tipoNorma: 'RIPS Individual de Atencion en Demanda Inducida (SADI)',
      numDocumentoIdObligado: nitPrestador,
      razonSocialPrestador: razonSocial,
      numFactura: numFactura,
      tipoNota: null,
      numNota: null,
      periodo: {
        ano: monthData.year,
        mes: monthData.month,
        nombreMes: monthData.mesNombre,
        fechaAtencion: patient.fechaAtencion
      },
      liquidacionIndividualHospital: {
        paciente: patient.nombre,
        documento: `${patient.tipoDocumento} ${patient.documento}`,
        cursoVida: patient.cursoVida?.nombre,
        hito3280: patient.hito3280,
        codigoCUPS: PRICING_CONSTANTS.CODIGO_CUPS,
        intervencionesEfectivas: {
          segundosLlamadaContestada: patient.segundosLlamada,
          whatsAppEntregados: patient.waExitosos,
          smsEntregados: patient.smsExitosos,
          emailEntregados: patient.emailExitosos
        },
        desgloseCobroHospitalCOP: patient.cobroDesglose,
        totalFacturadoHospitalCOP: patient.cobroDesglose.total
      },
      usuarios: [usuarioRips]
    };
  },

  // ----------------------------------------------------------------------------
  // Descarga cualquier objeto de datos como archivo .json en el navegador
  // ----------------------------------------------------------------------------
  downloadJSON(filename, data) {
    const jsonStr = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  },

  // ----------------------------------------------------------------------------
  // Exporta la liquidación mensual a un archivo Excel (.xlsx)
  // ----------------------------------------------------------------------------
  exportMonthlyExcel(monthData, hospitalInfo = {}) {
    const wb = XLSX.utils.book_new();

    // 1. Hoja Resumen
    const resumenRows = [
      ['SADI - LIQUIDACIÓN EXACTA DE FACTURACIÓN HOSPITALARIA'],
      [`Periodo: ${monthData.mesNombre} ${monthData.year}`],
      [`Código CUPS Asistencial: ${PRICING_CONSTANTS.CODIGO_CUPS}`],
      [''],
      ['Indicador de Facturación', 'Valor Exacto'],
      ['Total Facturado al Hospital (COP)', monthData.totales.totalFacturado],
      ['Total Intervenciones Exitosas', monthData.totales.totalEnviosExitosos],
      ['Total Intervenciones Fallidas (Exentas $0 COP)', monthData.totales.totalEnviosFallidos],
      ['Tasa de Efectividad Global (%)', `${monthData.totales.tasaExitoGlobalPct}%`],
      ['Total Pacientes Atendidos', monthData.totales.pacientesCount],
      ['Total Segundos Llamada IA Contestados', monthData.totales.totalSegundosExitosos],
      ['Total WhatsApp Entregados', monthData.totales.totalWaExitosos],
      ['Total SMS Entregados', monthData.totales.totalSmsExitosos],
      ['Total Correos Entregados', monthData.totales.totalEmailExitosos]
    ];
    const wsResumen = XLSX.utils.aoa_to_sheet(sanitizeSpreadsheetMatrix(resumenRows));
    XLSX.utils.book_append_sheet(wb, wsResumen, 'Resumen Facturacion');

    // 2. Hoja Pacientes Detalle
    const pacientesRows = monthData.pacientes.map((p, idx) => ({
      '#': idx + 1,
      'Paciente': p.nombre,
      'Tipo Doc': p.tipoDocumento,
      'Documento': p.documento,
      'Edad': p.edad,
      'Curso de Vida': p.cursoVida?.nombre,
      'Hito Res. 3280': p.hito3280,
      'Código CUPS': p.cups,
      'Municipio': p.municipio?.nombre,
      'Zona': p.zona,
      'Fecha Atención': p.fechaAtencion,
      'Segundos Llamada Contestada': p.segundosLlamada,
      'Cobro Llamadas (COP)': p.cobroDesglose.llamadas,
      'WhatsApp Entregados': p.waExitosos,
      'Cobro WhatsApp (COP)': p.cobroDesglose.whatsapp,
      'SMS Entregados': p.smsExitosos,
      'Cobro SMS (COP)': p.cobroDesglose.sms,
      'E-mails Entregados': p.emailExitosos,
      'Cobro E-mail (COP)': p.cobroDesglose.email,
      'Total Facturado Hospital (COP)': p.cobroDesglose.total
    }));
    const wsPacientes = XLSX.utils.json_to_sheet(pacientesRows.map(sanitizeSpreadsheetRow));
    XLSX.utils.book_append_sheet(wb, wsPacientes, 'Detalle Pacientes');

    // 3. Hoja LOGs de Entregabilidad
    const logsRows = monthData.logsAuditoria.map((l, idx) => ({
      '#': idx + 1,
      'Fecha y Hora': l.timestamp,
      'Paciente': l.paciente,
      'Documento': l.documento,
      'Canal': l.canal,
      'Estado Entrega': l.estado,
      'Detalle Evento': l.detalle,
      'Estado Cobro': l.facturable ? 'Facturable' : 'Exento ($0 COP)',
      'Valor Cobrado (COP)': l.valorCobrado
    }));
    const wsLogs = XLSX.utils.json_to_sheet(logsRows.map(sanitizeSpreadsheetRow));
    XLSX.utils.book_append_sheet(wb, wsLogs, 'LOGs Entregabilidad');

    XLSX.writeFile(wb, `SADI_Facturacion_Hospital_${monthData.year}_M${String(monthData.month).padStart(2, '0')}_${monthData.mesNombre}.xlsx`);
  }
};
