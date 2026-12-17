import { describe, it, expect } from 'vitest';
import {
  geolocateClustersInsideMunicipality,
  summarizeTopPopulationAreas,
  isPointInRing,
  computeCircleDiameterMeters,
  formatDiameterMeters,
} from '@/services/campaignMapService';
import { formatChannelUiLabel } from '@/services/sadiExcelTemplateConfig';

const CALI_BOUNDARY = {
  slug: 'cali',
  displayName: 'Santiago de Cali',
  center: [3.4372, -76.5225],
  bbox: [3.305, -76.67, 3.555, -76.45],
  rings: [[
    [3.545, -76.59], [3.538, -76.54], [3.51, -76.485], [3.482, -76.468],
    [3.44, -76.456], [3.395, -76.459], [3.35, -76.472], [3.314, -76.495],
    [3.308, -76.538], [3.318, -76.585], [3.332, -76.645], [3.385, -76.662],
    [3.448, -76.665], [3.498, -76.648], [3.536, -76.624], [3.545, -76.59],
  ]],
};

describe('campaignMapService · spatial dispersion & hover metadata', () => {
  it('subdivides dense clusters into separated sectors inside the municipality preserving exact totals', () => {
    const clusters = [
      {
        city: 'Santiago de Cali',
        zona: 'Urbana',
        comuna: 'Comuna 10',
        barrio: 'Por Georreferenciar',
        count: 19987,
        cursosVida: {
          primera_infancia: 766,
          infancia: 1420,
          adolescencia: 1524,
          juventud: 3704,
          adultez: 9142,
          vejez: 3346,
          preventivo_mujer: 85,
        },
        riesgoCount: 3669,
        telemetriaCount: 12,
        femaleCount: 10071,
        maleCount: 9916,
        distinctAddresses: 18055,
        comunas: ['Comuna 10'],
      },
      {
        city: 'Santiago de Cali',
        zona: 'Urbana',
        comuna: 'Comuna 10',
        barrio: 'Santa Elena',
        count: 1085,
        cursosVida: { adultez: 600, vejez: 300, juventud: 185 },
        riesgoCount: 210,
        telemetriaCount: 2,
        femaleCount: 580,
        maleCount: 505,
        distinctAddresses: 940,
        comunas: ['Comuna 10'],
      },
    ];

    const pts = geolocateClustersInsideMunicipality(clusters, CALI_BOUNDARY);
    expect(pts.length).toBeGreaterThan(10);

    // Exact total conservation
    const totalCount = pts.reduce((s, p) => s + p.count, 0);
    expect(totalCount).toBe(19987 + 1085);

    const totalAdultez = pts.reduce((s, p) => s + (p.cursosVida?.adultez || 0), 0);
    expect(totalAdultez).toBe(9142 + 600);

    // Never leaves ugly "Por Georreferenciar" as label & stays inside municipality ring
    for (const pt of pts) {
      expect(pt.label.toLowerCase()).not.toContain('por georreferenciar');
      expect(pt.comunas).toContain('Comuna 10');
      expect(isPointInRing(pt.lat, pt.lng, CALI_BOUNDARY.rings[0])).toBe(true);
    }

    // Distinct coordinates (not stacked on 1 house)
    const coordKeys = new Set(pts.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`));
    expect(coordKeys.size).toBe(pts.length);
  });

  it('summarizes Top population areas by comuna/corregimiento without duplicating sub-sectors', () => {
    const summary = summarizeTopPopulationAreas([
      { zona: 'Urbana', comuna: 'Comuna 10', barrio: 'Santa Elena', count: 1085 },
      { zona: 'Urbana', comuna: 'Comuna 10', barrio: 'El Guabal', count: 1040 },
      { zona: 'Urbana', comuna: 'Comuna 9', barrio: 'Obrero', count: 1827 },
    ]);
    expect(summary).toHaveLength(2);
    expect(summary[0].label).toBe('Comuna 10');
    expect(summary[0].count).toBe(2125);
    expect(summary[0].subtitle).toContain('2 barrios');
  });

  it('strips internal (VAPI) tag from UI channel labels', () => {
    expect(formatChannelUiLabel('Llamada agente IA (VAPI)')).toBe('Llamada agente IA');
    expect(formatChannelUiLabel('SMS')).toBe('SMS');
  });

  it('computes accurate Web Mercator circle diameter in meters at given latitude and zoom', () => {
    // At Cali lat ~3.43° and zoom 13, 1 px ≈ 19.07 m -> radius 12 px (24 px diameter) ≈ 458 m
    const d13 = computeCircleDiameterMeters(3.4372, 13, 12);
    expect(d13).toBeGreaterThan(440);
    expect(d13).toBeLessThan(475);
    expect(formatDiameterMeters(d13)).toMatch(/45[0-9]\s*m/);

    // At zoom 22 (max zoom), diameter shrinks to < 1 m
    const d22 = computeCircleDiameterMeters(3.4372, 22, 10);
    expect(d22).toBeLessThan(1);
    expect(formatDiameterMeters(d22)).toMatch(/m$/);
  });
});
