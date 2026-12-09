// ==============================================================================
// campaignTraceabilityService.js - SERVICIO DE TRAZABILIDAD OMNICANAL & EXCEL
// ==============================================================================
// Consulta y sincroniza respuestas reales de SMS (OpenVox Puerto 13), Llamadas IA
// (Vapi), Correos E-mail y WhatsApp desde `public.campaign_channel_traceability`
// y la Edge Function `sync-campaign-responses`, clasifica estados y genera Excel.
// ==============================================================================

import { exportCampaignsTemplateExcel } from '@/services/campaignExcelExportService';
import { resolveExcelChannel } from '@/services/sadiExcelTemplateConfig';
import { supabase } from '@/lib/supabase';
import { getLocalSinglePatientDoc } from '@/lib/localSinglePatientSandbox';
import {
  normalizeSpanishText,
  formatColombiaDateTime,
  CHANNEL_AVAILABILITY,
} from '@/lib/sadiCore';

export { normalizeSpanishText, formatColombiaDateTime, CHANNEL_AVAILABILITY };

export const CHANNEL_META = {
  sms: {
    key: 'sms',
    label: 'SMS (OpenVox Puerto 13)',
    shortLabel: 'SMS',
    excelFilePrefix: 'Trazabilidad_SMS_Campanas',
  },
  call: {
    key: 'call',
    label: 'Llamadas IA (Vapi · Puerto 13)',
    shortLabel: 'Llamada IA',
    excelFilePrefix: 'Trazabilidad_Llamadas_Campanas',
  },
  email: {
    key: 'email',
    label: 'Correos Electrónicos (E-mail)',
    shortLabel: 'Correo E-mail',
    excelFilePrefix: 'Trazabilidad_Correos_Campanas',
  },
  whatsapp: {
    key: 'whatsapp',
    label: 'WhatsApp',
    shortLabel: 'WhatsApp',
    excelFilePrefix: 'Trazabilidad_WhatsApp_Campanas',
  },
};

export const RESPONSE_STATUS_LABELS = {
  confirma_asistencia: 'Confirma Asistencia',
  no_puede_asistir: 'No Puede Asistir',
  pendiente: 'Pendiente por Confirmación',
};

const NEGATIVE_RX = [
  /\bno\s+puedo(\s+ir|\s+asistir)?\b/,
  /\bno\s+voy\b/,
  /\bno\s+asisto\b/,
  /\bno\s+asistire\b/,
  /\bno\s+ire\b/,
  /\bno\s+estare\b/,
  /\bno\s+acepto\b/,
  /\bno\s+confirmo\b/,
  /\bno\s+me\s+sirve\b/,
  /\bno\s+gracias\b/,
  /\bcancel[oa]r?\b/,
  /\breprogram\w*\b/,
  /\breagend\w*\b/,
  /\botro\s+dia\b/,
  /\bimposible\b/,
  /\bocupad[oa]\b/,
  /\bnegativo\b/,
  /\brechaz[oa]\b/,
  /\bdeclin[oa]\b/,
  /^2$/,
  /^dos$/,
  /^no$/,
];

const POSITIVE_RX = [
  /\bconfirmo(\s+asistencia|\s+mi\s+asistencia)?\b/,
  /\bconfirmad[oa]\b/,
  /\bacepto\b/,
  /\bpuedo\s+ir\b/,
  /\bsi\s+puedo\b/,
  /\bsi\s+voy\b/,
  /\bsi\s+asisto\b/,
  /\bsi\s+asistire\b/,
  /\basisto\b/,
  /\basistire\b/,
  /\balli\s+estare\b/,
  /\bahi\s+estare\b/,
  /\bclaro(\s+que\s+si)?\b/,
  /\bpor\s+supuesto\b/,
  /\bcon\s+gusto\b/,
  /\bde\s+acuerdo\b/,
  /\bcuenten\s+conmigo\b/,
  /\bafirmativo\b/,
  /\bpositivo\b/,
  /\bperfecto\b/,
  /\blisto\b/,
  /\bvale\b/,
  /\bok\b/,
  /\byes\b/,
  /^1$/,
  /^uno$/,
  /^si$/,
  /\bsi\b/,
  /\bvoy\b/,
];

export function classifyAttendanceText(rawText) {
  const norm = normalizeSpanishText(rawText);
  if (!norm) return 'pendiente';
  for (const rx of NEGATIVE_RX) {
    if (rx.test(norm)) return 'no_puede_asistir';
  }
  for (const rx of POSITIVE_RX) {
    if (rx.test(norm)) return 'confirma_asistencia';
  }
  return 'pendiente';
}

export function summarizeTraceabilityByChannel(records = []) {
  const initBucket = () => ({
    total: 0,
    confirma_asistencia: 0,
    no_puede_asistir: 0,
    pendiente: 0,
    records: [],
  });

  const summary = {
    sms: initBucket(),
    call: initBucket(),
    email: initBucket(),
    whatsapp: initBucket(),
  };

  for (const row of records || []) {
    const ch = String(row?.channel || '').toLowerCase();
    if (!summary[ch]) continue;
    const status = ['confirma_asistencia', 'no_puede_asistir', 'pendiente'].includes(row.response_status)
      ? row.response_status
      : 'pendiente';
    summary[ch].total += 1;
    summary[ch][status] += 1;
    summary[ch].records.push(row);
  }

  return summary;
}

function resolveCampaignDisplayName(row, campaignsById = new Map()) {
  const camp = campaignsById.get(String(row.campaign_id || ''));
  if (camp?.nombre) return camp.nombre;
  const raw = String(row.campaign_name || '').trim();
  if (raw && !raw.startsWith('Campaña camp_')) return raw;
  return raw || row.campaign_id || 'Campaña SADI';
}

export async function exportChannelTraceabilityExcel({
  records = [],
  channel = 'all',
  campaignsList = [],
}) {
  const campaignsById = new Map((campaignsList || []).map((c) => [String(c.id), c]));
  const filtered = channel === 'all'
    ? records
    : (records || []).filter((r) => String(r.channel || '').toLowerCase() === channel);

  const traceRows = filtered.map((r, idx) => {
    const chKey = String(r.channel || '').toLowerCase();
    const chLabel = CHANNEL_META[chKey]?.shortLabel || chKey.toUpperCase();
    const statusLabel = RESPONSE_STATUS_LABELS[r.response_status] || 'Pendiente por Confirmación';
    const horaRecibido = r.responded_at || r.received_at || r.sent_at || null;
    return {
      '#': idx + 1,
      Paciente: r.patient_name || 'Paciente',
      Documento: r.patient_document || '',
      Campaña: resolveCampaignDisplayName(r, campaignsById),
      'Medio de Contacto': chLabel,
      'Destino (Teléfono / Correo)': r.contact_destination || '',
      'Estado de Respuesta': statusLabel,
      'Detalle / Respuesta Recibida': r.response_raw || (r.response_status === 'pendiente' ? 'Sin respuesta aún' : statusLabel),
      'Hora de Envío (CO)': formatColombiaDateTime(r.sent_at),
      'Hora de Recibido (CO)': formatColombiaDateTime(horaRecibido),
    };
  });

  // Preparar campañas con el formato exacto de la hoja "Campañas" (A..AJ)
  let targetCampaigns = Array.isArray(campaignsList) ? [...campaignsList] : [];
  if (channel !== 'all') {
    const expectedLabel = resolveExcelChannel(channel).label;
    targetCampaigns = targetCampaigns
      .map((c) => ({ ...c, canal: expectedLabel, canales: [expectedLabel], canales_detalle: null }))
      .filter((c) => {
        if (filtered.length === 0) return true;
        return filtered.some(
          (r) => String(r.campaign_id) === String(c.id) || String(r.campaign_name || '').toLowerCase() === String(c.nombre || c.name || '').toLowerCase()
        ) || targetCampaigns.length > 0;
      });
  }

  // Si hubo envíos reales de campañas que no estaban en `campaignsList`, incluirlas también
  if (targetCampaigns.length === 0 && filtered.length > 0) {
    const grouped = new Map();
    for (const r of filtered) {
      const name = resolveCampaignDisplayName(r, campaignsById);
      const chLbl = resolveExcelChannel(r.channel).label;
      const k = `${name}::${chLbl}`;
      if (!grouped.has(k)) {
        const d = String(r.sent_at || r.created_at || new Date().toISOString()).slice(0, 10);
        grouped.set(k, {
          id: r.campaign_id || k,
          nombre: name,
          canal: chLbl,
          fecha_inicio: d,
          fecha_fin: d,
          destinatarios: 0,
          estado: 'En curso',
        });
      }
      const g = grouped.get(k);
      g.destinatarios += 1;
      const d = String(r.sent_at || r.created_at || '').slice(0, 10);
      if (d && d < g.fecha_inicio) g.fecha_inicio = d;
      if (d && d > g.fecha_fin) g.fecha_fin = d;
    }
    targetCampaigns = [...grouped.values()];
  }

  const prefix = channel === 'all'
    ? 'SADI_Campanas_Tablero_Omnicanal'
    : (CHANNEL_META[channel]?.excelFilePrefix || `SADI_Campanas_${channel}`);

  const result = await exportCampaignsTemplateExcel({
    campaigns: targetCampaigns,
    traceabilityRows: traceRows,
    traceabilitySheetTitle: `Trazabilidad de Respuestas · ${channel === 'all' ? 'Todos los canales' : (CHANNEL_META[channel]?.shortLabel || channel)}`,
    filePrefix: prefix,
    splitMultiChannel: channel === 'all',
  });

  return { filename: result.fileName, count: Math.max(result.rowCount, filtered.length) };
}

export const campaignTraceabilityService = {
  /**
   * Sincroniza en vivo respuestas reales de OpenVox Puerto 13 (SMS entrantes)
   * y transcripciones de Vapi (Llamadas), y retorna todos los registros consolidados.
   */
  async syncAndFetch({ hospitalId = null, campaignId = 'todas' } = {}) {
    const onlyDoc = getLocalSinglePatientDoc();
    try {
      const { data, error } = await supabase.functions.invoke('sync-campaign-responses', {
        body: {
          action: 'sync',
          hospitalId: hospitalId || undefined,
          campaignId: campaignId && campaignId !== 'todas' ? campaignId : undefined,
          onlyDocument: onlyDoc || undefined,
        },
      });
      if (!error && data?.ok && Array.isArray(data.records)) {
        return {
          success: true,
          syncedSmsReplies: Number(data.syncedSmsReplies || 0),
          syncedCalls: Number(data.syncedCalls || 0),
          inboundSmsScanned: Number(data.inboundSmsScanned || 0),
          records: data.records,
        };
      }
    } catch (e) {
      console.warn('Fallback a lectura directa de campaign_channel_traceability:', e?.message);
    }

    // Fallback directo a tablal Núcleo SADI si el invoke falla momentáneamente
    let q = supabase
      .from('campaign_channel_traceability')
      .select('*')
      .order('sent_at', { ascending: false })
      .limit(500);
    if (onlyDoc) q = q.eq('patient_document', onlyDoc);
    if (campaignId && campaignId !== 'todas') q = q.eq('campaign_id', campaignId);
    const { data: rows, error: dbErr } = await q;
    return {
      success: !dbErr,
      syncedSmsReplies: 0,
      syncedCalls: 0,
      inboundSmsScanned: 0,
      records: Array.isArray(rows) ? rows : [],
      error: dbErr?.message || null,
    };
  },

  /**
   * Registra en BD un envío efectuado por relay local (ej. SMTP local Vite)
   * para que también quede reflejado en los paneles de trazabilidad.
   */
  async recordLocalDispatchRow({
    hospitalId = null,
    campaignId,
    campaignName,
    patientId = null,
    patientName = 'Paciente',
    patientDocument = '',
    contactDestination = '',
    channel,
    externalRefId = null,
  }) {
    const nowIso = new Date().toISOString();
    try {
      await supabase.from('campaign_channel_traceability').insert({
        hospital_id: hospitalId || null,
        campaign_id: String(campaignId || `local_${Date.now()}`),
        campaign_name: String(campaignName || 'Campaña SADI'),
        patient_id: patientId || null,
        patient_name: patientName,
        patient_document: String(patientDocument || ''),
        contact_destination: String(contactDestination || ''),
        channel,
        delivery_status: 'delivered',
        response_status: 'pendiente',
        external_ref_id: externalRefId || `${channel}-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sent_at: nowIso,
        received_at: nowIso,
      });
    } catch { /* best-effort */ }
  },

  summarizeTraceabilityByChannel,
  exportChannelTraceabilityExcel,
};
