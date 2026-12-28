// ==============================================================================
// paiVaccinationService.js - MOTOR ESQUEMA NACIONAL PAI 2026 (30 DOSIS OFICIALES)
// Regla directiva:
//   - NUNCA pregunta al paciente "¿tiene su esquema de vacunación vigente al día?".
//   - Asume hitos etarios anteriores cumplidos (salvo puesta al día importada de
//     PAIWEB o registrada por enfermería) e indica DIRECTAMENTE la vacuna y dosis
//     que corresponde en su punto actual de vida / semana gestacional.
//   - Canales estrictamente permitidos: SMS y Correo Electrónico (nunca voz).
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { campaignDispatchService } from '@/services/campaignDispatchService';
import { roadmapService } from '@/services/roadmapService';

export const PAI_ALLOWED_CHANNELS = ['sms', 'email'];

export const PAI_AGE_GROUPS = [
  { key: 'todos', label: 'Todas las 30 dosis' },
  { key: 'recien_nacido', label: 'Recién Nacido' },
  { key: '1_5_meses', label: '1.5 meses' },
  { key: '2_meses', label: '2 meses' },
  { key: '3_meses', label: '3 meses' },
  { key: '4_meses', label: '4 meses' },
  { key: '4_5_meses', label: '4.5 meses' },
  { key: '6_meses', label: '6 meses' },
  { key: '7_meses', label: '7 meses' },
  { key: '12_meses', label: '12 meses' },
  { key: '18_meses', label: '18 meses' },
  { key: '5_anos', label: '5 años' },
  { key: '9_17_anos', label: '9–17 años (VPH)' },
  { key: 'mef_10_49', label: 'MEF 10–49a (Td)' },
  { key: 'gestantes', label: 'Gestantes (RIAMP)' },
  { key: 'adulto_60_mas', label: 'Adultos 60+ (Inf.)' },
];

export const PAI_30_DOSE_CODES = [
  'pai_01_rn_bcg',
  'pai_02_rn_hepb',
  'pai_03_1_5m_penta1',
  'pai_04_2m_vip1',
  'pai_05_2m_rota1',
  'pai_06_2m_neumo1',
  'pai_07_3m_penta2',
  'pai_08_4m_vip2',
  'pai_09_4m_rota2',
  'pai_10_4m_neumo2',
  'pai_11_4_5m_penta3',
  'pai_12_6m_vip3',
  'pai_13_6m_inf1',
  'pai_14_7m_inf2',
  'pai_15_12m_srp1',
  'pai_16_12m_varicela1',
  'pai_17_12m_neumo_ref',
  'pai_18_12m_hepa',
  'pai_19_18m_penta_ref1',
  'pai_20_18m_vip_ref1',
  'pai_21_18m_fa',
  'pai_22_18m_srp_ref',
  'pai_23_5a_dtp_ref2',
  'pai_24_5a_vip_ref2',
  'pai_25_5a_varicela_ref',
  'pai_26_9_17a_vph',
  'pai_27_mef_td',
  'pai_28_gest_influenza',
  'pai_29_gest_tdap_vsr',
  'pai_30_60m_influenza',
];

function normText(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normaliza nombres de vacuna + dosis + edad provenientes de archivos reales de PAIWEB
 * al código canónico `pai_01..pai_30`.
 */
export function resolvePaiwebDoseCode(rawVaccine, rawDose = '', rawAge = '') {
  const direct = String(rawVaccine || '').trim().toLowerCase();
  if (PAI_30_DOSE_CODES.includes(direct)) return direct;

  const v = normText(rawVaccine);
  const d = normText(rawDose);
  const a = normText(rawAge);
  const combined = `${v} ${d} ${a}`.trim();
  if (!v) return null;

  if (/\bbcg\b/.test(v)) return 'pai_01_rn_bcg';
  if (/hepatitis\s*b|\bhepb\b/.test(v) && !/penta/.test(v)) return 'pai_02_rn_hepb';
  if (/hepatitis\s*a|\bhepa\b/.test(v)) return 'pai_18_12m_hepa';
  if (/fiebre\s*amarilla|\bfa\b/.test(v)) return 'pai_21_18m_fa';
  if (/\bvph\b|papiloma/.test(v)) return 'pai_26_9_17a_vph';
  if (/tdap|dpta|\bvsr\b|sincitial|covid.*gest/.test(v)) return 'pai_29_gest_tdap_vsr';
  if (/\btd\b|toxoide\s*tetan/.test(v)) return 'pai_27_mef_td';
  if (/\bdtp\b/.test(v) && !/penta/.test(v)) return 'pai_23_5a_dtp_ref2';

  if (/penta/.test(v)) {
    if (/ref|cuarta|\b4\b/.test(d) || /18\s*m/.test(a)) return 'pai_19_18m_penta_ref1';
    if (/3|terc/.test(d) || /4[.,]5/.test(a)) return 'pai_11_4_5m_penta3';
    if (/2|seg/.test(d) || /\b3\s*m/.test(a)) return 'pai_07_3m_penta2';
    return 'pai_03_1_5m_penta1';
  }

  if (/polio|\bvip\b|\bvop\b/.test(v)) {
    if (/2.*ref|segundo\s*ref/.test(d) || /\b5\s*a/.test(a)) return 'pai_24_5a_vip_ref2';
    if (/ref/.test(d) || /18\s*m/.test(a)) return 'pai_20_18m_vip_ref1';
    if (/3|terc/.test(d) || /\b6\s*m/.test(a)) return 'pai_12_6m_vip3';
    if (/2|seg/.test(d) || /\b4\s*m/.test(a)) return 'pai_08_4m_vip2';
    return 'pai_04_2m_vip1';
  }

  if (/rotavirus|\brota\b/.test(v)) {
    if (/2|seg/.test(d) || /\b4\s*m/.test(a)) return 'pai_09_4m_rota2';
    return 'pai_05_2m_rota1';
  }

  if (/neumococo|\bpcv\b|neumo/.test(v)) {
    if (/ref|3|terc/.test(d) || /12\s*m|\b1\s*a/.test(a)) return 'pai_17_12m_neumo_ref';
    if (/2|seg/.test(d) || /\b4\s*m/.test(a)) return 'pai_10_4m_neumo2';
    return 'pai_06_2m_neumo1';
  }

  if (/triple\s*viral|\bsrp\b|sarampion/.test(v)) {
    if (/ref|2|seg/.test(d) || /18\s*m/.test(a)) return 'pai_22_18m_srp_ref';
    return 'pai_15_12m_srp1';
  }

  if (/varicela/.test(v)) {
    if (/ref|2|seg/.test(d) || /\b5\s*a/.test(a)) return 'pai_25_5a_varicela_ref';
    return 'pai_16_12m_varicela1';
  }

  if (/influenza|\binf\b/.test(v)) {
    if (/gest|embaraz|sem\s*14|riamp/.test(combined)) return 'pai_28_gest_influenza';
    if (/60|vejez|adulto\s*mayor|anual/.test(combined)) return 'pai_30_60m_influenza';
    if (/2|seg/.test(d) || /\b7\s*m/.test(a)) return 'pai_14_7m_inf2';
    return 'pai_13_6m_inf1';
  }

  return null;
}

/**
 * Formatea edad clínica exacta en días / meses / años para la consola PAI.
 */
export function formatExactPaiAge(ageDays, semanaGestacional = null) {
  const days = Number(ageDays);
  if (!Number.isFinite(days) || days < 0) return 'Sin fecha nac.';
  let base = '';
  if (days < 45) {
    base = `${days} día${days === 1 ? '' : 's'}`;
  } else if (days < 730) {
    const months = Math.round((days / 30.4375) * 10) / 10;
    base = `${months} mes${months === 1 ? '' : 'es'}`;
  } else {
    const years = Math.floor(days / 365.25);
    base = `${years} año${years === 1 ? '' : 's'}`;
  }
  if (semanaGestacional) {
    return `${base} · Sem. ${semanaGestacional}`;
  }
  return base;
}

/**
 * Parsea texto CSV (coma o punto y coma) exportado de PAIWEB o Excel del hospital.
 */
export function parsePaiwebCsvText(csvText) {
  const lines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return { records: [], skipped: 0, errors: ['El archivo debe incluir encabezado y al menos una fila de datos.'] };
  }

  const sep = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const splitLine = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === sep && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitLine(lines[0]).map((h) => normText(h));
  const rawObjects = lines.slice(1).map((line) => {
    const cols = splitLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? '';
    });
    return obj;
  });

  return normalizePaiwebRawRows(rawObjects);
}

/**
 * Convierte filas crudas (de CSV o de SheetJS .xlsx) en registros listos para `bulk_import_paiweb_records`.
 */
export function normalizePaiwebRawRows(rawRows) {
  const records = [];
  const errors = [];
  let skipped = 0;

  const pick = (obj, candidates) => {
    const entries = Object.entries(obj || {});
    for (const c of candidates) {
      for (const [k, val] of entries) {
        const nk = normText(k);
        if (nk === c || nk.includes(c)) {
          const s = String(val ?? '').trim();
          if (s) return s;
        }
      }
    }
    return '';
  };

  (rawRows || []).forEach((row, idx) => {
    const doc = pick(row, ['documento', 'cedula', 'document', 'identificacion', 'numero_documento', 'cc', 'ti', 'rc'])
      .replace(/[^0-9A-Za-z]/g, '');
    const explicitCode = pick(row, ['dose_code', 'codigo_pai', 'codigo_dosis']);
    const vaccine = pick(row, ['vacuna', 'biologico', 'vaccine', 'vaccine_name']);
    const dose = pick(row, ['dosis', 'dose', 'dose_label', 'esquema']);
    const age = pick(row, ['edad', 'grupo', 'etapa']);
    const rawDate = pick(row, ['fecha_aplicacion', 'applied_at', 'fecha', 'fecha_vacuna']);
    const rawStatus = normText(pick(row, ['estado', 'status']));
    const notes = pick(row, ['observacion', 'notas', 'notes', 'lote']);

    const doseCode = explicitCode
      ? resolvePaiwebDoseCode(explicitCode)
      : resolvePaiwebDoseCode(vaccine, dose, age);

    if (!doc || !doseCode) {
      skipped += 1;
      if (errors.length < 15) {
        errors.push(`Fila ${idx + 2}: ${!doc ? 'sin documento' : `vacuna no reconocida ("${vaccine || explicitCode}")`}`);
      }
      return;
    }

    let appliedAt = '';
    if (rawDate) {
      const isoMatch = rawDate.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      const dmyMatch = rawDate.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
      if (isoMatch) {
        appliedAt = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
      } else if (dmyMatch) {
        appliedAt = `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
      }
    }

    const status = rawStatus === 'pendiente' || rawStatus === 'due'
      ? 'due'
      : rawStatus === 'omitida' || rawStatus === 'skipped'
        ? 'skipped'
        : 'applied';

    records.push({
      document: doc,
      dose_code: doseCode,
      applied_at: appliedAt || new Date().toISOString().slice(0, 10),
      status,
      notes: notes || `Importado PAIWEB (${vaccine || doseCode}${dose ? ` · ${dose}` : ''})`,
    });
  });

  return { records, skipped, errors };
}

export const paiVaccinationService = {
  async getCatalog(hospitalId) {
    const { data, error } = await supabase.rpc('get_pai_2026_catalog', {
      p_hospital_id: hospitalId || null,
    });
    if (error) throw new Error(error.message || 'No se pudo cargar el catálogo PAI 2026');
    return Array.isArray(data) ? data : [];
  },

  async getDueCohortPaginated({
    hospitalId,
    doseCode = null,
    ageGroup = 'todos',
    status = 'pendiente',
    search = '',
    page = 1,
    pageSize = 25,
  }) {
    const { data, error } = await supabase.rpc('get_pai_due_cohort_paginated', {
      p_hospital_id: hospitalId,
      p_dose_code: doseCode || null,
      p_age_group: ageGroup || 'todos',
      p_status: status || 'pendiente',
      p_search: search || null,
      p_page: page,
      p_page_size: pageSize,
    });
    if (error) throw new Error(error.message || 'Error consultando cohorte PAI 2026');
    return data || { ok: true, page: 1, page_size: pageSize, total_count: 0, total_pages: 1, rows: [] };
  },

  async getPatientDueVaccines(hospitalId, patientId) {
    const { data, error } = await supabase.rpc('get_patient_due_pai_vaccines', {
      p_hospital_id: hospitalId,
      p_patient_id: patientId,
    });
    if (error) throw new Error(error.message || 'Error consultando vacunas del paciente');
    return Array.isArray(data) ? data : [];
  },

  async markVaccination({
    hospitalId,
    patientId,
    doseCode,
    status = 'applied',
    appliedAt = null,
    channel = null,
    source = 'enfermeria_pai',
    notes = null,
    recordedBy = null,
  }) {
    const { data, error } = await supabase.rpc('mark_patient_pai_vaccination', {
      p_hospital_id: hospitalId,
      p_patient_id: patientId,
      p_dose_code: doseCode,
      p_status: status,
      p_applied_at: appliedAt || new Date().toISOString().slice(0, 10),
      p_channel: channel || null,
      p_source: source,
      p_notes: notes,
      p_recorded_by: recordedBy,
    });
    if (error) throw new Error(error.message || 'No se pudo actualizar el carné vacunal');
    if (data && data.ok === false) throw new Error(data.error || 'Error guardando dosis PAI');
    return data;
  },

  async updateGestationalInfo({ hospitalId, patientId, semanaGestacional = null, fechaUltimaMenstruacion = null }) {
    const { data, error } = await supabase.rpc('update_patient_gestational_info', {
      p_hospital_id: hospitalId,
      p_patient_id: patientId,
      p_semana_gestacional: semanaGestacional != null && semanaGestacional !== '' ? Number(semanaGestacional) : null,
      p_fecha_ultima_menstruacion: fechaUltimaMenstruacion || null,
    });
    if (error) throw new Error(error.message || 'No se pudo guardar semana gestacional');
    if (data && data.ok === false) throw new Error(data.error || 'Semana gestacional inválida');
    return data;
  },

  async bulkImportPaiweb({ hospitalId, records, recordedBy = 'import_paiweb' }) {
    const chunkSize = 250;
    const summary = {
      total_rows: 0,
      matched_patients: 0,
      imported_records: 0,
      unmatched_count: 0,
      unmatched_sample: [],
      invalid_doses_sample: [],
    };
    for (let i = 0; i < records.length; i += chunkSize) {
      const slice = records.slice(i, i + chunkSize);
      const { data, error } = await supabase.rpc('bulk_import_paiweb_records', {
        p_hospital_id: hospitalId,
        p_records: slice,
        p_recorded_by: recordedBy,
      });
      if (error) throw new Error(error.message || 'Error importando lote PAIWEB');
      if (data && data.ok === false) throw new Error(data.error || 'Error en lote PAIWEB');
      summary.total_rows += Number(data?.total_rows || slice.length);
      summary.matched_patients += Number(data?.matched_patients || 0);
      summary.imported_records += Number(data?.imported_records || 0);
      summary.unmatched_count += Number(data?.unmatched_count || 0);
      if (Array.isArray(data?.unmatched_sample) && summary.unmatched_sample.length < 25) {
        summary.unmatched_sample.push(...data.unmatched_sample.slice(0, 25 - summary.unmatched_sample.length));
      }
      if (Array.isArray(data?.invalid_doses_sample) && summary.invalid_doses_sample.length < 20) {
        summary.invalid_doses_sample.push(...data.invalid_doses_sample.slice(0, 20 - summary.invalid_doses_sample.length));
      }
    }
    return { ok: true, ...summary };
  },

  /**
   * Envía recordatorio DIRECTIVO por SMS o Correo Electrónico (jamás llamada de voz),
   * registra marca anti-spam en `patient_pai_vaccinations` y deja evidencia en el Roadmap.
   */
  async sendDirectivePaiReminder({ row, channel, hospitalId, recordedBy = 'enfermeria_pai' }) {
    const cleanChannel = String(channel || '').toLowerCase();
    if (!PAI_ALLOWED_CHANNELS.includes(cleanChannel)) {
      throw new Error('Las vacunaciones PAI se envían exclusivamente por SMS o Correo Electrónico.');
    }

    if (cleanChannel === 'sms') {
      if (!row?.phone) throw new Error(`El paciente ${row?.name} no tiene teléfono registrado.`);
      const res = await campaignDispatchService.sendIndividualSms({
        patientId: row.patient_id,
        name: row.name,
        document: row.document,
        phone: row.phone,
        message: row.directive_sms,
        hospitalId,
        forceResend: true,
      });
      if (!res?.success) {
        throw new Error(res?.error || 'No se pudo enviar el SMS de vacunación.');
      }
    } else {
      const email = String(row?.email || '').trim();
      if (!email || !email.includes('@')) {
        throw new Error(`El paciente ${row?.name} no tiene correo electrónico válido registrado.`);
      }
      const res = await campaignDispatchService.sendIndividualEmail({
        patientId: row.patient_id,
        name: row.name,
        document: row.document,
        email,
        subject: row.directive_email_subject || `Vacunación PAI · ${row.vaccine_name}`,
        textBody: row.directive_email_body,
        sede: 'Punto de Vacunación PAI',
        hospitalId,
      });
      if (!res?.success) {
        throw new Error(res?.error || 'No se pudo enviar el correo de vacunación.');
      }
    }

    await this.markVaccination({
      hospitalId,
      patientId: row.patient_id,
      doseCode: row.dose_code,
      status: 'reminded',
      channel: cleanChannel,
      source: 'sistema_recordatorio',
      notes: `Recordatorio directivo ${cleanChannel.toUpperCase()} enviado para ${row.vaccine_name} (${row.dose_label}).`,
      recordedBy,
    });

    await roadmapService.registerIndividualCall({
      patientId: row.patient_id,
      pacienteNombre: row.name,
      documento: row.document,
      telefono: row.phone,
      canal: cleanChannel === 'sms' ? 'SMS' : 'Correo E-mail (sadi@apropiatic.com.co)',
      motivoContacto: `PAI 2026 · ${row.vaccine_name} (${row.dose_label})`,
      resultado: 'Enviado',
      duracionSegundos: 0,
      aceptoCita: false,
      resumenClinico: `Recordatorio directivo PAI enviado por ${cleanChannel.toUpperCase()} para ${row.vaccine_name} (${row.dose_label}).`,
      transcripcion: cleanChannel === 'sms' ? row.directive_sms : row.directive_email_body,
    }).catch(() => null);

    return { ok: true, channel: cleanChannel };
  },
};
