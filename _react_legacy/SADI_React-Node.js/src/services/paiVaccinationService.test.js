import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PAI_30_DOSE_CODES,
  PAI_ALLOWED_CHANNELS,
  formatExactPaiAge,
  parsePaiwebCsvText,
  resolvePaiwebDoseCode,
  paiVaccinationService,
} from './paiVaccinationService';

describe('paiVaccinationService · Motor Esquema PAI 2026 (30 Dosis)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('mantiene exactamente las 30 dosis oficiales del Esquema PAI 2026 y canales exclusivos SMS/Email', () => {
    expect(PAI_30_DOSE_CODES).toHaveLength(30);
    expect(new Set(PAI_30_DOSE_CODES).size).toBe(30);
    expect(PAI_ALLOWED_CHANNELS).toEqual(['sms', 'email']);
    expect(PAI_ALLOWED_CHANNELS).not.toContain('call_ia');
  });

  it('mapea nombres reales de PAIWEB a los códigos canónicos pai_01..pai_30', () => {
    expect(resolvePaiwebDoseCode('BCG', 'Única')).toBe('pai_01_rn_bcg');
    expect(resolvePaiwebDoseCode('Hepatitis B', 'Recién nacido')).toBe('pai_02_rn_hepb');
    expect(resolvePaiwebDoseCode('Pentavalente', '1ra dosis', '1.5 meses')).toBe('pai_03_1_5m_penta1');
    expect(resolvePaiwebDoseCode('Pentavalente', '2da dosis', '3 meses')).toBe('pai_07_3m_penta2');
    expect(resolvePaiwebDoseCode('Pentavalente', '3ra dosis', '4.5 meses')).toBe('pai_11_4_5m_penta3');
    expect(resolvePaiwebDoseCode('Pentavalente', 'Refuerzo', '18 meses')).toBe('pai_19_18m_penta_ref1');
    expect(resolvePaiwebDoseCode('Antipolio VIP', '1ra', '2 meses')).toBe('pai_04_2m_vip1');
    expect(resolvePaiwebDoseCode('Antipolio VIP', '2do refuerzo', '5 años')).toBe('pai_24_5a_vip_ref2');
    expect(resolvePaiwebDoseCode('Rotavirus', '2da', '4 meses')).toBe('pai_09_4m_rota2');
    expect(resolvePaiwebDoseCode('Neumococo', 'Refuerzo', '12 meses')).toBe('pai_17_12m_neumo_ref');
    expect(resolvePaiwebDoseCode('Triple Viral (SRP)', 'Refuerzo', '18 meses')).toBe('pai_22_18m_srp_ref');
    expect(resolvePaiwebDoseCode('Varicela', '2da dosis', '5 años')).toBe('pai_25_5a_varicela_ref');
    expect(resolvePaiwebDoseCode('Fiebre Amarilla', 'Única')).toBe('pai_21_18m_fa');
    expect(resolvePaiwebDoseCode('VPH', 'Única', '11 años')).toBe('pai_26_9_17a_vph');
    expect(resolvePaiwebDoseCode('Toxoide Tetánico Td', 'Td2')).toBe('pai_27_mef_td');
    expect(resolvePaiwebDoseCode('Influenza estacional', 'Única', 'Gestante sem 16')).toBe('pai_28_gest_influenza');
    expect(resolvePaiwebDoseCode('TdaP', 'Gestante')).toBe('pai_29_gest_tdap_vsr');
    expect(resolvePaiwebDoseCode('VSR Virus Sincitial Respiratorio')).toBe('pai_29_gest_tdap_vsr');
    expect(resolvePaiwebDoseCode('Influenza estacional', 'Anual', '65 años')).toBe('pai_30_60m_influenza');
  });

  it('parsea CSV de PAIWEB con comas o punto y coma y normaliza fechas DD/MM/YYYY', () => {
    const csv = [
      'documento;vacuna;dosis;fecha_aplicacion;observacion',
      '1006010518;VPH;Única;15/03/2026;Lote A12',
      '1111797340;Toxoide Tetánico Td;Td1;2026-04-10;Carné IPS',
      '9999999;DesconocidaXYZ;1;2026-01-01;',
    ].join('\n');

    const parsed = parsePaiwebCsvText(csv);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.skipped).toBe(1);
    expect(parsed.records[0]).toMatchObject({
      document: '1006010518',
      dose_code: 'pai_26_9_17a_vph',
      applied_at: '2026-03-15',
      status: 'applied',
    });
    expect(parsed.records[1]).toMatchObject({
      document: '1111797340',
      dose_code: 'pai_27_mef_td',
      applied_at: '2026-04-10',
      status: 'applied',
    });
  });

  it('bloquea estrictamente llamadas de voz para vacunaciones PAI y formatea edades exactas', async () => {
    expect(formatExactPaiAge(12)).toBe('12 días');
    expect(formatExactPaiAge(60)).toBe('2 meses');
    expect(formatExactPaiAge(1830)).toBe('5 años');
    expect(formatExactPaiAge(9125, 28)).toBe('24 años · Sem. 28');

    await expect(
      paiVaccinationService.sendDirectivePaiReminder({
        row: { patient_id: 'p1', name: 'Prueba', phone: '+573101112233', dose_code: 'pai_26_9_17a_vph' },
        channel: 'call_ia',
        hospitalId: 'h1',
      }),
    ).rejects.toThrow(/exclusivamente por SMS o Correo/i);
  });
});
