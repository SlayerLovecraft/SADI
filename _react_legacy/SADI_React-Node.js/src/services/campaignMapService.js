// ==============================================================================
// campaignMapService.js - SERVICIO DE MAPA DE CAMPAÑAS (LEAFLET + TABLERO EXCEL)
// 1. Detecta AUTOMÁTICAMENTE el municipio dominante de los pacientes del hospital
//    (aplicable a múltiples hospitales en distintos municipios de Colombia).
// 2. Obtiene el polígono oficial del municipio (Nominatim GeoJSON + caché local +
//    respaldos geométricos para municipios principales de Colombia) y genera la
//    máscara invertida para bloquear el mapa únicamente a ese municipio.
// 3. Agrega densidad poblacional real por comuna/barrio/corregimiento/vereda y
//    resuelve coordenadas estrictamente dentro del municipio.
// 4. Construye el modelo exacto de la hoja "Mapa de campañas" de
//    documents/Tablero_SADI_Campanas.xlsx (7 KPIs, 4 secciones, data bars y 51 semanas).
// ==============================================================================

import { supabase } from '@/lib/supabase';
import { getColombiaTodayIso, sanitizeUuid } from '@/lib/sadiCore';
import {
  EXCEL_PALETTE,
  EXCEL_CHANNELS,
  EXCEL_CURSOS_VIDA,
  EXCEL_GRUPOS_RIESGO,
  buildAnnualMondayWeeks,
  expandCampaignsToExcelRows,
} from '@/services/sadiExcelTemplateConfig';

// Centroides reales y precisos de las 22 Comunas y 15 Corregimientos de Santiago de Cali
export const CALI_GEO_CENTROIDS = Object.freeze({
  // Comunas Urbanas (1..22)
  'comuna 1': [3.4525, -76.5675],
  'comuna 2': [3.4740, -76.5290],
  'comuna 3': [3.4492, -76.5365],
  'comuna 4': [3.4685, -76.5120],
  'comuna 5': [3.4855, -76.5015],
  'comuna 6': [3.4920, -76.4895],
  'comuna 7': [3.4655, -76.4890],
  'comuna 8': [3.4480, -76.5125],
  'comuna 9': [3.4418, -76.5295],
  'comuna 10': [3.4215, -76.5305],
  'comuna 11': [3.4265, -76.5105],
  'comuna 12': [3.4375, -76.5020],
  'comuna 13': [3.4210, -76.4935],
  'comuna 14': [3.4265, -76.4765],
  'comuna 15': [3.4005, -76.4945],
  'comuna 16': [3.4090, -76.5145],
  'comuna 17': [3.3865, -76.5275],
  'comuna 18': [3.3895, -76.5515],
  'comuna 19': [3.4185, -76.5485],
  'comuna 20': [3.4215, -76.5615],
  'comuna 21': [3.4275, -76.4635],
  'comuna 22': [3.3465, -76.5350],
  // Corregimientos Rurales (15)
  'el hormiguero': [3.3210, -76.4980],
  'pance': [3.3270, -76.6250],
  'la buitrera': [3.3680, -76.5880],
  'villacarmelo': [3.3830, -76.6200],
  'los andes': [3.4220, -76.6120],
  'pichinde': [3.4390, -76.6260],
  'la leonera': [3.4570, -76.6470],
  'felidia': [3.4740, -76.6240],
  'el saladito': [3.4890, -76.6140],
  'la elvira': [3.5260, -76.6090],
  'la castilla': [3.4970, -76.5810],
  'la paz': [3.5160, -76.5720],
  'montebello': [3.4950, -76.5540],
  'golondrinas': [3.5170, -76.5420],
  'navarro': [3.3880, -76.4690],
  // Barrios frecuentes destacados
  'aguablanca': [3.4250, -76.4950],
  'siloe': [3.4225, -76.5610],
  'melendez': [3.3820, -76.5480],
  'ciudad jardin': [3.3560, -76.5340],
  'san fernando': [3.4305, -76.5465],
  'granada': [3.4575, -76.5355],
  'la flora': [3.4835, -76.5250],
  'chipichape': [3.4755, -76.5280],
  'alfonso lopez': [3.4640, -76.4910],
  'potrero grande': [3.4170, -76.4630],
  'llano verde': [3.3940, -76.4830],
  'el poblado': [3.4240, -76.4920],
  'ciudad cordoba': [3.4040, -76.5020],
  'valle del lili': [3.3740, -76.5240],
  'bochalema': [3.3620, -76.5250],
  'tequendama': [3.4200, -76.5450],
  'san antonio': [3.4480, -76.5410],
  'obrero': [3.4435, -76.5245],
  'alameda': [3.4385, -76.5350],
  'guabal': [3.4220, -76.5320],
  'santa elena': [3.4290, -76.5210],
  'mariano ramos': [3.4080, -76.5160],
  'caney': [3.3765, -76.5190],
  'el ingenio': [3.3875, -76.5310],
  'floralia': [3.4950, -76.4890],
  'petecuy': [3.4880, -76.4930],
  'chiminangos': [3.4860, -76.4995],
  'salomia': [3.4670, -76.5060],
  'desepaz': [3.4320, -76.4640],
});

// Respaldos geométricos de municipios principales de Colombia (para carga instantánea u offline)
const COLOMBIA_MUNICIPALITY_FALLBACKS = {
  cali: {
    displayName: 'Santiago de Cali',
    department: 'Valle del Cauca',
    center: [3.4372, -76.5225],
    bbox: [3.305, -76.670, 3.555, -76.450],
    // Polígono simplificado fiel al perímetro municipal de Santiago de Cali ([lat, lng])
    ring: [
      [3.545, -76.590], [3.538, -76.540], [3.510, -76.485], [3.482, -76.468],
      [3.440, -76.456], [3.395, -76.459], [3.350, -76.472], [3.314, -76.495],
      [3.308, -76.538], [3.318, -76.585], [3.332, -76.645], [3.385, -76.662],
      [3.448, -76.665], [3.498, -76.648], [3.536, -76.624], [3.545, -76.590],
    ],
  },
  palmira: {
    displayName: 'Palmira',
    department: 'Valle del Cauca',
    center: [3.5394, -76.3036],
    bbox: [3.44, -76.46, 3.66, -76.12],
    ring: [
      [3.65, -76.35], [3.63, -76.16], [3.52, -76.13], [3.45, -76.22],
      [3.46, -76.43], [3.55, -76.45], [3.65, -76.35],
    ],
  },
  yumbo: {
    displayName: 'Yumbo',
    department: 'Valle del Cauca',
    center: [3.5823, -76.4915],
    bbox: [3.51, -76.60, 3.67, -76.43],
    ring: [
      [3.66, -76.54], [3.65, -76.45], [3.55, -76.44], [3.52, -76.52],
      [3.54, -76.59], [3.62, -76.59], [3.66, -76.54],
    ],
  },
  jamundi: {
    displayName: 'Jamundí',
    department: 'Valle del Cauca',
    center: [3.2607, -76.5350],
    bbox: [3.14, -76.72, 3.33, -76.46],
    ring: [
      [3.32, -76.56], [3.31, -76.47], [3.21, -76.48], [3.15, -76.58],
      [3.18, -76.70], [3.28, -76.68], [3.32, -76.56],
    ],
  },
  buga: {
    displayName: 'Guadalajara de Buga',
    department: 'Valle del Cauca',
    center: [3.9009, -76.2978],
    bbox: [3.80, -76.42, 4.00, -76.08],
    ring: [
      [3.99, -76.32], [3.97, -76.10], [3.84, -76.12], [3.81, -76.36],
      [3.92, -76.41], [3.99, -76.32],
    ],
  },
  tulua: {
    displayName: 'Tuluá',
    department: 'Valle del Cauca',
    center: [4.0847, -76.1954],
    bbox: [3.98, -76.32, 4.18, -75.95],
    ring: [
      [4.17, -76.22], [4.15, -75.98], [4.01, -76.00], [3.99, -76.26],
      [4.09, -76.31], [4.17, -76.22],
    ],
  },
  buenaventura: {
    displayName: 'Buenaventura',
    department: 'Valle del Cauca',
    center: [3.8801, -77.0312],
    bbox: [3.65, -77.35, 4.05, -76.75],
    ring: [
      [4.02, -77.12], [3.98, -76.80], [3.72, -76.82], [3.68, -77.22],
      [3.88, -77.32], [4.02, -77.12],
    ],
  },
  bogota: {
    displayName: 'Bogotá, D.C.',
    department: 'Cundinamarca',
    center: [4.6533, -74.0836],
    bbox: [4.45, -74.24, 4.84, -73.99],
    ring: [
      [4.83, -74.06], [4.76, -74.00], [4.56, -74.02], [4.47, -74.12],
      [4.55, -74.22], [4.74, -74.16], [4.83, -74.06],
    ],
  },
  medellin: {
    displayName: 'Medellín',
    department: 'Antioquia',
    center: [6.2442, -75.5812],
    bbox: [6.15, -75.72, 6.37, -75.47],
    ring: [
      [6.36, -75.56], [6.31, -75.48], [6.18, -75.50], [6.16, -75.64],
      [6.25, -75.71], [6.34, -75.66], [6.36, -75.56],
    ],
  },
  barranquilla: {
    displayName: 'Barranquilla',
    department: 'Atlántico',
    center: [10.9685, -74.7813],
    bbox: [10.90, -74.88, 11.06, -74.74],
    ring: [
      [11.05, -74.81], [11.02, -74.75], [10.91, -74.76], [10.91, -74.85],
      [10.99, -74.87], [11.05, -74.81],
    ],
  },
  cartagena: {
    displayName: 'Cartagena de Indias',
    department: 'Bolívar',
    center: [10.3910, -75.4794],
    bbox: [10.30, -75.58, 10.52, -75.38],
    ring: [
      [10.50, -75.48], [10.46, -75.39], [10.32, -75.42], [10.32, -75.56],
      [10.43, -75.57], [10.50, -75.48],
    ],
  },
  popayan: {
    displayName: 'Popayán',
    department: 'Cauca',
    center: [2.4448, -76.6147],
    bbox: [2.36, -76.72, 2.54, -76.48],
    ring: [
      [2.53, -76.60], [2.49, -76.50], [2.38, -76.52], [2.37, -76.68],
      [2.46, -76.71], [2.53, -76.60],
    ],
  },
};

function normGeo(val) {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalMunicipalitySlug(rawCity) {
  const n = normGeo(rawCity);
  if (!n) return 'cali';
  if (n.includes('cali')) return 'cali';
  if (n.includes('palmira')) return 'palmira';
  if (n.includes('yumbo')) return 'yumbo';
  if (n.includes('jamundi')) return 'jamundi';
  if (n.includes('buga')) return 'buga';
  if (n.includes('tulua')) return 'tulua';
  if (n.includes('buenaventura')) return 'buenaventura';
  if (n.includes('bogota')) return 'bogota';
  if (n.includes('medellin')) return 'medellin';
  if (n.includes('barranquilla')) return 'barranquilla';
  if (n.includes('cartagena')) return 'cartagena';
  if (n.includes('popayan')) return 'popayan';
  return n.replace(/\s+/g, '_');
}

function stableHash01(seedStr) {
  let h = 2166136261;
  const s = String(seedStr || 'sadi');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * Ray-casting point-in-polygon para garantizar que ningún punto de calor
 * caiga fuera del polígono oficial del municipio.
 */
export function isPointInRing(lat, lng, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return true;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const yi = ring[i][0];
    const xi = ring[i][1];
    const yj = ring[j][0];
    const xj = ring[j][1];
    const intersect = (yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Convierte GeoJSON Polygon / MultiPolygon ([lng, lat]) en anillos Leaflet ([lat, lng]).
 */
export function extractLeafletRingsFromGeoJson(geojson) {
  if (!geojson || !geojson.type) return [];
  const toLatLngRing = (coords) =>
    (coords || [])
      .filter((p) => Array.isArray(p) && p.length >= 2)
      .map(([lng, lat]) => [Number(lat), Number(lng)]);

  if (geojson.type === 'Polygon' && Array.isArray(geojson.coordinates?.[0])) {
    return [toLatLngRing(geojson.coordinates[0])];
  }
  if (geojson.type === 'MultiPolygon' && Array.isArray(geojson.coordinates)) {
    const rings = geojson.coordinates
      .map((poly) => (Array.isArray(poly?.[0]) ? toLatLngRing(poly[0]) : []))
      .filter((r) => r.length >= 4);
    // Ordenar del polígono más grande al más pequeño
    rings.sort((a, b) => b.length - a.length);
    return rings;
  }
  return [];
}

/**
 * Obtiene el límite geométrico exacto del municipio (con caché en localStorage
 * y respaldo geométrico inmediato para que nunca se bloquee el render).
 */
export async function fetchMunicipalityBoundary(municipalityName) {
  const cleanName = String(municipalityName || 'Santiago de Cali').trim() || 'Santiago de Cali';
  const slug = canonicalMunicipalitySlug(cleanName);
  const cacheKey = `sadi_mun_boundary_v1_${slug}`;

  // 1. Caché localStorage (válida 14 días)
  if (typeof window !== 'undefined') {
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (cached && Array.isArray(cached.rings) && cached.rings.length > 0 && Date.now() - Number(cached.savedAt || 0) < 14 * 86400000) {
        return cached;
      }
    } catch { /* ignorar caché corrupta */ }
  }

  const fb = COLOMBIA_MUNICIPALITY_FALLBACKS[slug] || null;
  const queryName = fb ? `${fb.displayName}, ${fb.department}, Colombia` : `${cleanName}, Colombia`;

  // 2. Consulta oficial a OpenStreetMap Nominatim (polígono real del municipio en Colombia)
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&polygon_geojson=1&countrycodes=co&limit=4&q=${encodeURIComponent(queryName)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);

    if (res.ok) {
      const list = await res.json();
      const hit = (Array.isArray(list) ? list : []).find(
        (item) =>
          item?.geojson &&
          (item.geojson.type === 'Polygon' || item.geojson.type === 'MultiPolygon') &&
          (item.class === 'boundary' || item.type === 'administrative' || item.addresstype === 'city' || item.addresstype === 'municipality' || item.addresstype === 'town')
      ) || (Array.isArray(list) ? list : []).find(
        (item) => item?.geojson && (item.geojson.type === 'Polygon' || item.geojson.type === 'MultiPolygon')
      );

      if (hit) {
        const rings = extractLeafletRingsFromGeoJson(hit.geojson);
        if (rings.length > 0) {
          const bb = Array.isArray(hit.boundingbox) && hit.boundingbox.length === 4
            ? [Number(hit.boundingbox[0]), Number(hit.boundingbox[2]), Number(hit.boundingbox[1]), Number(hit.boundingbox[3])]
            : computeBoundsFromRings(rings);
          const payload = {
            slug,
            displayName: fb?.displayName || String(hit.name || cleanName),
            fullLabel: hit.display_name || queryName,
            center: [Number(hit.lat), Number(hit.lon)],
            bbox: bb, // [south, west, north, east]
            rings,
            source: 'nominatim',
            savedAt: Date.now(),
          };
          if (typeof window !== 'undefined') {
            try {
              localStorage.setItem(cacheKey, JSON.stringify(payload));
            } catch { /* quota */ }
          }
          return payload;
        }
      }
    }
  } catch { /* fallback silencioso */ }

  // 3. Respaldo geométrico local
  if (fb) {
    return {
      slug,
      displayName: fb.displayName,
      fullLabel: `${fb.displayName}, ${fb.department}, Colombia`,
      center: fb.center,
      bbox: fb.bbox,
      rings: [fb.ring],
      source: 'fallback_catalog',
      savedAt: Date.now(),
    };
  }

  // Último recurso para un municipio nuevo sin internet: polígono centrado en Colombia
  const cLat = 4.5709;
  const cLng = -74.2973;
  const d = 0.08;
  return {
    slug,
    displayName: cleanName,
    fullLabel: `${cleanName}, Colombia`,
    center: [cLat, cLng],
    bbox: [cLat - d, cLng - d, cLat + d, cLng + d],
    rings: [[
      [cLat + d, cLng - d],
      [cLat + d, cLng + d],
      [cLat - d, cLng + d],
      [cLat - d, cLng - d],
      [cLat + d, cLng - d],
    ]],
    source: 'fallback_generic',
    savedAt: Date.now(),
  };
}

function computeBoundsFromRings(rings) {
  let south = 90;
  let north = -90;
  let west = 180;
  let east = -180;
  for (const r of rings || []) {
    for (const [lat, lng] of r) {
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (lng < west) west = lng;
      if (lng > east) east = lng;
    }
  }
  return [south, west, north, east];
}

/**
 * Consulta la distribución poblacional real de los pacientes del hospital
 * (RPC rápido en PostgreSQL sobre los 142k+ pacientes, con fallback paginado
 * automático si el RPC aún no fue aplicado en remoto).
 */
export async function fetchHospitalPopulationGeoData({
  hospitalId = null,
  cursoVida = 'todos',
  grupoRiesgo = 'todos',
  zona = 'todas',
} = {}) {
  const safeHosp = sanitizeUuid(hospitalId);

  // 0. Leer metadatos del hospital (nombre y ciudad registrada como respaldo)
  let hospitalMeta = null;
  if (safeHosp) {
    try {
      const { data: hRow } = await supabase
        .from('hospitals')
        .select('hospital_id, name, city, address')
        .eq('hospital_id', safeHosp)
        .maybeSingle();
      hospitalMeta = hRow || null;
    } catch { /* ignorar */ }
  }

  // 1. Intentar RPC agregador del lado del servidor (instantáneo sobre 142k+ filas)
  try {
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('get_hospital_geo_population_heatmap', {
      p_hospital_id: safeHosp,
      p_curso_vida: cursoVida && cursoVida !== 'todos' ? cursoVida : null,
      p_grupo_riesgo: grupoRiesgo && grupoRiesgo !== 'todos' ? grupoRiesgo : null,
      p_zona: zona && zona !== 'todas' ? zona : null,
    });

    if (!rpcErr && rpcRes && typeof rpcRes === 'object' && Array.isArray(rpcRes.clusters)) {
      const detectedCity = rpcRes.dominant_city || rpcRes.dominant_municipality || hospitalMeta?.city || 'Santiago de Cali';
      return {
        source: 'rpc',
        hospitalName: hospitalMeta?.name || 'Hospital SADI',
        municipalityName: detectedCity,
        totalPatients: Number(rpcRes.total_patients || 0),
        cityBreakdown: Array.isArray(rpcRes.city_breakdown) ? rpcRes.city_breakdown : [],
        clusters: rpcRes.clusters.map((c) => ({
          city: c.city || detectedCity,
          zona: c.zona || 'Urbana',
          comuna: c.comuna || '',
          barrio: c.barrio || '',
          corregimiento: c.corregimiento || '',
          vereda: c.vereda || '',
          count: Number(c.patient_count || c.count || 0),
          topCurso: c.top_curso || '',
        })),
      };
    }
  } catch { /* usar fallback limpio */ }

  // 2. Fallback automático multi-lote (si el RPC aún no está creado en Postgres)
  // Usa el total real exacto con head:true y muestrea bloques reales para la densidad proporcional.
  let countQuery = supabase.from('patients').select('patient_id', { count: 'exact', head: true });
  if (safeHosp) countQuery = countQuery.eq('hospital_id', safeHosp);
  if (zona && zona !== 'todas') countQuery = countQuery.eq('zona', zona);
  if (cursoVida && cursoVida !== 'todos') countQuery = countQuery.eq('curso_vida', cursoVida);
  const { count: exactTotalCount } = await countQuery;

  const sampleRows = [];
  const PAGE = 1000;
  const MAX_PAGES = 6; // hasta 6.000 pacientes reales escalados al total exacto del hospital
  for (let p = 0; p < MAX_PAGES; p += 1) {
    let q = supabase
      .from('patients')
      .select('city, zona, comuna, barrio, corregimiento, vereda, curso_vida, grupo_riesgo')
      .range(p * PAGE, p * PAGE + PAGE - 1);
    if (safeHosp) q = q.eq('hospital_id', safeHosp);
    if (zona && zona !== 'todas') q = q.eq('zona', zona);
    if (cursoVida && cursoVida !== 'todos') q = q.eq('curso_vida', cursoVida);
    const { data, error } = await q;
    if (error || !Array.isArray(data) || data.length === 0) break;
    sampleRows.push(...data);
    if (data.length < PAGE) break;
  }

  const filteredRows = grupoRiesgo && grupoRiesgo !== 'todos'
    ? sampleRows.filter((r) => normGeo(r.grupo_riesgo).includes(normGeo(grupoRiesgo)))
    : sampleRows;

  const totalPatients = Number(exactTotalCount || filteredRows.length || 0);
  const scaleFactor = filteredRows.length > 0 && totalPatients > filteredRows.length
    ? totalPatients / filteredRows.length
    : 1;

  // Contar ciudad dominante REAL de los pacientes de ese hospital
  const cityCounts = new Map();
  const clusterMap = new Map();

  for (const row of filteredRows) {
    const cRaw = String(row.city || '').trim();
    if (cRaw) {
      cityCounts.set(cRaw, (cityCounts.get(cRaw) || 0) + 1);
    }
    const zVal = String(row.zona || '').trim() || (row.corregimiento ? 'Rural' : 'Urbana');
    const com = String(row.comuna || '').trim();
    const bar = String(row.barrio || '').trim();
    const corr = String(row.corregimiento || '').trim();
    const ver = String(row.vereda || '').trim();
    const labelKey = `${zVal}|${com || corr || 'Cabecera'}|${bar || ver || 'General'}`;
    if (!clusterMap.has(labelKey)) {
      clusterMap.set(labelKey, {
        city: cRaw,
        zona: zVal,
        comuna: com,
        barrio: bar,
        corregimiento: corr,
        vereda: ver,
        rawCount: 0,
        cursos: new Map(),
      });
    }
    const entry = clusterMap.get(labelKey);
    entry.rawCount += 1;
    if (row.curso_vida) {
      entry.cursos.set(row.curso_vida, (entry.cursos.get(row.curso_vida) || 0) + 1);
    }
  }

  const sortedCities = [...cityCounts.entries()].sort((a, b) => b[1] - a[1]);
  const dominantCity = sortedCities[0]?.[0] || hospitalMeta?.city || 'Santiago de Cali';

  const clusters = [...clusterMap.values()]
    .map((entry) => {
      const topCurso = [...entry.cursos.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      return {
        city: entry.city || dominantCity,
        zona: entry.zona,
        comuna: entry.comuna,
        barrio: entry.barrio,
        corregimiento: entry.corregimiento,
        vereda: entry.vereda,
        count: Math.max(1, Math.round(entry.rawCount * scaleFactor)),
        topCurso,
      };
    })
    .sort((a, b) => b.count - a.count);

  return {
    source: scaleFactor > 1 ? 'sampled_scaled' : 'direct',
    hospitalName: hospitalMeta?.name || 'Hospital SADI',
    municipalityName: dominantCity,
    totalPatients,
    cityBreakdown: sortedCities.map(([city, n]) => ({ city, count: Math.round(n * scaleFactor) })),
    clusters,
  };
}

/**
 * Resuelve latitud/longitud de cada clúster poblacional estrictamente DENTRO
 * del límite geométrico del municipio detectado.
 */
export function geolocateClustersInsideMunicipality(clusters = [], boundary) {
  if (!boundary || !Array.isArray(boundary.center)) return [];
  const mainRing = boundary.rings?.[0] || [];
  const [south, west, north, east] = boundary.bbox || computeBoundsFromRings(boundary.rings);
  const isCali = boundary.slug === 'cali';
  const spanLat = Math.max(0.02, north - south);
  const spanLng = Math.max(0.02, east - west);

  const resolved = [];

  for (const cl of clusters) {
    if (!cl || Number(cl.count || 0) <= 0) continue;
    const isRural = normGeo(cl.zona).startsWith('rural') || Boolean(cl.corregimiento);
    const areaName = isRural
      ? (cl.corregimiento || cl.vereda || 'Zona Rural')
      : (cl.barrio && !normGeo(cl.barrio).includes('por georreferenciar')
          ? cl.barrio
          : cl.comuna || 'Cabecera Municipal');

    let lat = null;
    let lng = null;

    if (isCali) {
      const candidates = [
        normGeo(cl.barrio),
        normGeo(cl.corregimiento),
        normGeo(cl.comuna),
      ].filter((k) => k && !k.includes('por georreferenciar'));

      for (const k of candidates) {
        if (CALI_GEO_CENTROIDS[k]) {
          [lat, lng] = CALI_GEO_CENTROIDS[k];
          break;
        }
        // Coincidencia parcial (ej. "comuna 10" dentro de "Comuna 10 - Guabal")
        const matchKey = Object.keys(CALI_GEO_CENTROIDS).find((ck) => k.includes(ck) || ck.includes(k));
        if (matchKey) {
          [lat, lng] = CALI_GEO_CENTROIDS[matchKey];
          break;
        }
      }
    }

    // Si tiene sub-barrio sobre el mismo centroide de comuna, aplicar micro-desplazamiento determinístico
    if (lat != null && lng != null) {
      const subSeed = `${cl.comuna}|${cl.barrio}|${cl.vereda}`;
      const jLat = (stableHash01(`${subSeed}:lat`) - 0.5) * 0.008;
      const jLng = (stableHash01(`${subSeed}:lng`) - 0.5) * 0.008;
      const candLat = lat + jLat;
      const candLng = lng + jLng;
      if (isPointInRing(candLat, candLng, mainRing)) {
        lat = candLat;
        lng = candLng;
      }
    } else {
      // Distribución determinística garantizada DENTRO del polígono del municipio (cualquier municipio de Colombia)
      const seed = `${boundary.slug}|${cl.zona}|${cl.comuna}|${cl.barrio}|${cl.corregimiento}|${cl.vereda}`;
      const radiusFactor = isRural ? 0.36 : 0.22;
      let placed = false;
      for (let attempt = 0; attempt < 24; attempt += 1) {
        const angle = stableHash01(`${seed}:a:${attempt}`) * Math.PI * 2;
        const r = Math.sqrt(stableHash01(`${seed}:r:${attempt}`)) * radiusFactor;
        const candLat = boundary.center[0] + Math.sin(angle) * spanLat * r;
        const candLng = boundary.center[1] + Math.cos(angle) * spanLng * r;
        if (isPointInRing(candLat, candLng, mainRing)) {
          lat = candLat;
          lng = candLng;
          placed = true;
          break;
        }
      }
      if (!placed) {
        [lat, lng] = boundary.center;
      }
    }

    resolved.push({
      id: `${cl.zona}:${cl.comuna}:${cl.barrio}:${cl.corregimiento}:${cl.vereda}`,
      label: areaName,
      subtitle: isRural
        ? [cl.corregimiento ? `Correg. ${cl.corregimiento}` : null, cl.vereda || null, 'Zona Rural'].filter(Boolean).join(' · ')
        : [cl.comuna || null, cl.barrio && !normGeo(cl.barrio).includes('por georreferenciar') ? cl.barrio : null, 'Zona Urbana'].filter(Boolean).join(' · '),
      zona: isRural ? 'Rural' : 'Urbana',
      comuna: cl.comuna || '',
      barrio: cl.barrio || '',
      corregimiento: cl.corregimiento || '',
      count: Number(cl.count || 0),
      topCurso: cl.topCurso || '',
      lat,
      lng,
    });
  }

  return resolved;
}

/**
 * Construye el modelo exacto del tablero de la hoja "Mapa de campañas" de
 * documents/Tablero_SADI_Campanas.xlsx:
 *   - 7 KPIs superiores (Obligatorias vs Adicionales + % participación costo)
 *   - 4 secciones exactas (OBLIGATORIAS/ADICIONALES x curso de vida / grupo de riesgo)
 *   - 51 columnas semanales con mes (mmm), día lunes (dd) y semana de corte naranja
 *   - Valores máximos de población y costo para renderizar barras de datos (Data Bars)
 */
export function buildCampaignMapBoardModel({
  campaigns = [],
  year = new Date().getFullYear(),
  cutoffIso = null,
} = {}) {
  const effectiveCutoff = String(cutoffIso || getColombiaTodayIso()).slice(0, 10);
  const weeks = buildAnnualMondayWeeks(year, 51);
  const cutoffWeekIdx = weeks.findIndex((w) => effectiveCutoff >= w.startIso && effectiveCutoff <= w.endIso);

  const expanded = expandCampaignsToExcelRows(campaigns, {
    splitMultiChannel: true,
    defaultYear: year,
  });

  // Agrupar semanas consecutivas por mes para el encabezado de 2 niveles (R8 = mes, R9 = día)
  const monthSpans = [];
  for (const w of weeks) {
    const last = monthSpans[monthSpans.length - 1];
    if (last && last.monthShort === w.monthShort && last.year === w.year) {
      last.span += 1;
    } else {
      monthSpans.push({ key: `${w.year}-${w.monthShort}-${w.index}`, monthShort: w.monthShort, year: w.year, span: 1 });
    }
  }

  // KPIs de cobertura y campañas (sin costos)
  const obligRows = expanded.filter((r) => r.tipoCampana === 'Obligatoria (Res. 3280)');
  const adicRows = expanded.filter((r) => r.tipoCampana !== 'Obligatoria (Res. 3280)');

  const obligCount = obligRows.length;
  const obligPop = obligRows.reduce((s, r) => s + Number(r.poblacion || 0), 0);

  const adicCount = adicRows.length;
  const adicPop = adicRows.reduce((s, r) => s + Number(r.poblacion || 0), 0);

  const maxPop = Math.max(1, ...expanded.map((r) => Number(r.poblacion || 0)));

  const buildSectionRows = (sectionName, isAdditional, sourceRows, dimensionKey, orderedCatalog) => {
    const result = [];
    let isFirstInSection = true;
    for (const lineName of orderedCatalog) {
      const matches = sourceRows.filter((r) => r[dimensionKey] === lineName);
      if (matches.length === 0) continue;
      const linePop = matches.reduce((s, r) => s + Number(r.poblacion || 0), 0);
      const lineSummary = `${matches.length} camp. · ${linePop.toLocaleString('es-CO')} pers.`;

      matches.forEach((m, idx) => {
        result.push({
          rowKey: `${sectionName}::${lineName}::${m.id}::${idx}`,
          sectionName,
          showSectionLabel: isFirstInSection,
          lineName,
          showLineLabel: idx === 0,
          lineSummary,
          isAdditional,
          ...m,
          activeWeeks: weeks.map((w) => m.fechaInicio <= w.endIso && m.fechaFin >= w.startIso),
        });
        isFirstInSection = false;
      });
    }
    return result;
  };

  const sections = [
    {
      id: 'oblig_curso',
      title: 'OBLIGATORIAS · curso de vida',
      isAdditional: false,
      rows: buildSectionRows('OBLIGATORIAS · curso de vida', false, obligRows, 'cursoVida', EXCEL_CURSOS_VIDA),
    },
    {
      id: 'oblig_riesgo',
      title: 'OBLIGATORIAS · grupo de riesgo',
      isAdditional: false,
      rows: buildSectionRows('OBLIGATORIAS · grupo de riesgo', false, obligRows, 'grupoRiesgo', EXCEL_GRUPOS_RIESGO),
    },
    {
      id: 'adic_curso',
      title: 'ADICIONALES · curso de vida',
      isAdditional: true,
      rows: buildSectionRows('ADICIONALES · curso de vida', true, adicRows, 'cursoVida', EXCEL_CURSOS_VIDA),
    },
    {
      id: 'adic_riesgo',
      title: 'ADICIONALES · grupo de riesgo',
      isAdditional: true,
      rows: buildSectionRows('ADICIONALES · grupo de riesgo', true, adicRows, 'grupoRiesgo', EXCEL_GRUPOS_RIESGO),
    },
  ];

  const flatRows = sections.flatMap((s) => s.rows);

  return {
    year,
    cutoffIso: effectiveCutoff,
    cutoffWeekIdx,
    weeks,
    monthSpans,
    kpis: {
      obligCount,
      obligPop,
      adicCount,
      adicPop,
    },
    maxPop,
    sections,
    flatRows,
    totalExpandedCampaigns: expanded.length,
  };
}

/**
 * Exporta el tablero "Mapa de campañas" exactamente igual a la hoja del Excel.
 */
export async function exportCampaignMapBoardExcel(boardModel, municipalityName = '') {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SADI · Mapa de Campañas';
  const ws = wb.addWorksheet('Mapa de campañas');
  ws.views = [{ state: 'frozen', xSplit: 9, ySplit: 9 }];

  const thin = {
    top: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    left: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    bottom: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
    right: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  };

  ws.getCell('A1').value = `Mapa de campañas: obligatorias y adicionales por curso de vida y grupo de riesgo${municipalityName ? ` · ${municipalityName}` : ''}`;
  ws.getCell('A1').font = { name: 'Calibri', size: 15, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ws.getCell('A2').value = 'Cada campaña aparece por curso de vida y por grupo de riesgo. Bloques semanales coloreados según el canal de contacto.';
  ws.getCell('A2').font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };

  // KPIs R4-R5 (sin costos)
  const kpiDefs = [
    ['A', 'Campañas obligatorias', boardModel.kpis.obligCount, '#,##0', EXCEL_PALETTE.NAVY_ARGB, EXCEL_PALETTE.MANDATORY_BG_ARGB],
    ['B', 'Personas o citas en obligatorias', boardModel.kpis.obligPop, '#,##0', EXCEL_PALETTE.NAVY_ARGB, EXCEL_PALETTE.MANDATORY_BG_ARGB],
    ['C', 'Campañas adicionales', boardModel.kpis.adicCount, '#,##0', EXCEL_PALETTE.ADDITIONAL_HDR_ARGB, EXCEL_PALETTE.ADDITIONAL_BG_ARGB],
    ['D', 'Personas o citas en adicionales', boardModel.kpis.adicPop, '#,##0', EXCEL_PALETTE.ADDITIONAL_HDR_ARGB, EXCEL_PALETTE.ADDITIONAL_BG_ARGB],
  ];
  kpiDefs.forEach(([col, lbl, val, fmt, hdrArgb, bgArgb]) => {
    const h = ws.getCell(`${col}4`);
    h.value = lbl;
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hdrArgb } };
    h.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    h.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    h.border = thin;
    const v = ws.getCell(`${col}5`);
    v.value = val;
    v.numFmt = fmt;
    v.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
    v.font = { name: 'Calibri', size: 11, bold: true, color: { argb: hdrArgb } };
    v.alignment = { horizontal: 'center', vertical: 'middle' };
    v.border = thin;
  });

  // Leyenda R7
  EXCEL_CHANNELS.forEach((ch, idx) => {
    const c = ws.getCell(7, idx + 1);
    c.value = ch.label;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ch.argb } };
    c.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  });

  // Cabeceras R8 (Mes) y R9 (Columnas + día lunes, sin costos)
  ws.getCell(8, 9).value = 'Mes / semana (lunes) →';
  ws.getCell(8, 9).font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
  const fixedHeaders = [
    ['Sección', 24],
    ['Línea', 28],
    ['Totales de la línea', 24],
    ['ID', 8],
    ['Campaña', 32],
    ['Canal', 20],
    ['Inicio', 11],
    ['Fin', 11],
    ['Población', 12],
  ];
  fixedHeaders.forEach(([h, w], idx) => {
    ws.getColumn(idx + 1).width = w;
    const c = ws.getCell(9, idx + 1);
    c.value = h;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = thin;
  });

  boardModel.weeks.forEach((w, wi) => {
    const colIdx = 10 + wi;
    ws.getColumn(colIdx).width = 3.2;
    const isCut = wi === boardModel.cutoffWeekIdx;
    const mCell = ws.getCell(8, colIdx);
    mCell.value = w.monthShort;
    mCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isCut ? EXCEL_PALETTE.CUTOFF_HDR_ARGB : EXCEL_PALETTE.NAVY_ARGB } };
    mCell.font = { name: 'Calibri', size: 7.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    mCell.alignment = { horizontal: 'center', vertical: 'middle' };
    const dCell = ws.getCell(9, colIdx);
    dCell.value = w.dayNum;
    dCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isCut ? EXCEL_PALETTE.CUTOFF_HDR_ARGB : EXCEL_PALETTE.TEAL_ARGB } };
    dCell.font = { name: 'Calibri', size: 8, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    dCell.alignment = { horizontal: 'center', vertical: 'middle' };
    dCell.border = thin;
  });

  // Filas R10+
  boardModel.flatRows.forEach((row, idx) => {
    const r = 10 + idx;
    const tintArgb = row.isAdditional ? EXCEL_PALETTE.ADDITIONAL_BG_ARGB : EXCEL_PALETTE.MANDATORY_BG_ARGB;
    const vals = [
      row.showSectionLabel ? row.sectionName : '',
      row.showLineLabel ? row.lineName : '',
      row.showLineLabel ? row.lineSummary : '',
      row.id,
      row.nombre,
      row.canal,
      row.fechaInicio ? new Date(`${row.fechaInicio}T00:00:00Z`) : '',
      row.fechaFin ? new Date(`${row.fechaFin}T00:00:00Z`) : '',
      row.poblacion,
    ];
    vals.forEach((val, ci) => {
      const c = ws.getCell(r, ci + 1);
      c.value = val;
      c.font = { name: 'Calibri', size: 8.5, bold: ci < 2 };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tintArgb } };
      c.border = thin;
      if (ci === 6 || ci === 7) c.numFmt = 'dd/mm/yyyy';
      if (ci === 8) c.numFmt = '#,##0';
    });

    const barArgb = (EXCEL_CHANNELS.find((ch) => ch.label === row.canal)?.argb) || 'FF2E6FD8';
    row.activeWeeks.forEach((isActive, wi) => {
      const cell = ws.getCell(r, 10 + wi);
      cell.border = thin;
      if (isActive) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: barArgb } };
      } else if (wi === boardModel.cutoffWeekIdx) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.CUTOFF_BG_ARGB } };
      }
    });
  });

  const buffer = await wb.xlsx.writeBuffer();
  const fileName = `SADI_Mapa_de_Campanas_${getColombiaTodayIso()}.xlsx`;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  return { ok: true, fileName };
}
