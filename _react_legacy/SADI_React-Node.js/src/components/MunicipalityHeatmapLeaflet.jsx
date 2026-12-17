// ==============================================================================
// MunicipalityHeatmapLeaflet.jsx - MAPA LEAFLET POR SECTORES Y CÍRCULOS
// Características:
//   - Detecta y fija el mapa EXCLUSIVAMENTE al municipio de los pacientes del
//     hospital (máscara invertida + maxBoundsViscosity = 1.0 + minZoom bloqueado).
//   - Zoom ampliado hasta nivel 22 (máximo estable sobre OpenStreetMap con
//     maxNativeZoom = 19) para separar visualmente cada sector y calle.
//   - Sin sensor de calor: muestra círculos nítidos dispersos por sector/barrio
//     que al posar el cursor muestran una tabla compacta con Cursos de Vida,
//     Cantidad, Comunas abarcadas, Riesgo, Direcciones y Telemetría.
// ==============================================================================

import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ZoomIn, ZoomOut, LocateFixed, MapPin, Layers, CircleDot } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  MAP_CURSOS_CATALOG,
  computeCircleDiameterMeters,
  formatDiameterMeters,
} from '@/services/campaignMapService';

const MAX_SAFE_LEAFLET_ZOOM = 22;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCompactCircleTooltipHtml(pt, totalPatients, diameterMeters = 0) {
  const count = Number(pt.count || 0);
  const pctTotal = totalPatients > 0 ? ((count / totalPatients) * 100).toFixed(1) : '0.0';
  const comunasList = Array.isArray(pt.comunas) && pt.comunas.length > 0
    ? pt.comunas.join(', ')
    : (pt.comuna || pt.corregimiento || pt.zona || 'Cabecera');
  const riesgoCount = Number(pt.riesgoCount || 0);
  const riesgoPct = count > 0 ? Math.round((riesgoCount / count) * 100) : 0;
  const telemetriaCount = Number(pt.telemetriaCount || 0);
  const distinctAddresses = Number(pt.distinctAddresses || 0);
  const fem = Number(pt.femaleCount || 0);
  const masc = Number(pt.maleCount || 0);
  const sexTotal = fem + masc;
  const femPct = sexTotal > 0 ? Math.round((fem / sexTotal) * 100) : 0;
  const mascPct = sexTotal > 0 ? 100 - femPct : 0;
  const diameterLabel = formatDiameterMeters(diameterMeters);

  const cursos = pt.cursosVida && typeof pt.cursosVida === 'object' ? pt.cursosVida : {};
  const cursoRows = MAP_CURSOS_CATALOG
    .map((c) => ({
      ...c,
      val: Number(cursos[c.key] || 0),
    }))
    .filter((c) => c.val > 0);

  const tableRowsHtml = cursoRows.length > 0
    ? cursoRows
        .map((c) => {
          const share = count > 0 ? Math.round((c.val / count) * 100) : 0;
          return `<tr>
            <td style="padding:2px 4px 2px 0;color:#334155;white-space:nowrap;">
              <span style="display:inline-block;width:6px;height:6px;border-radius:9999px;background:${c.color};margin-right:4px;vertical-align:middle;"></span>${escapeHtml(c.label)}
            </td>
            <td style="padding:2px 4px;text-align:right;font-weight:700;color:#0F172A;font-variant-numeric:tabular-nums;">${c.val.toLocaleString('es-CO')}</td>
            <td style="padding:2px 0 2px 4px;text-align:right;color:#64748B;font-variant-numeric:tabular-nums;">${share}%</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="3" style="padding:3px 0;color:#64748B;font-style:italic;">Distribución general (${escapeHtml(pt.topCurso || 'Todos los cursos')})</td></tr>`;

  return `<div style="font-family:system-ui,-apple-system,sans-serif;width:252px;font-size:10px;line-height:1.3;color:#0F172A;">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;border-bottom:1px solid #E2E8F0;padding-bottom:4px;margin-bottom:5px;">
      <div style="font-weight:800;font-size:11px;color:#1F3A5F;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(pt.label)}</div>
      <span style="flex-shrink:0;padding:1px 6px;border-radius:9999px;font-size:9px;font-weight:700;background:#E0F2FE;color:#0369A1;">${escapeHtml(pt.zona || 'Urbana')}</span>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:3px 8px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;padding:4px 6px;margin-bottom:6px;">
      <div><span style="color:#64748B;">Población:</span> <strong style="color:#0F7C8C;">${count.toLocaleString('es-CO')}</strong> <span style="color:#64748B;">(${pctTotal}%)</span></div>
      <div><span style="color:#64748B;">En riesgo:</span> <strong style="color:#B45309;">${riesgoCount.toLocaleString('es-CO')}</strong> <span style="color:#64748B;">(${riesgoPct}%)</span></div>
      <div style="grid-column:span 2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><span style="color:#64748B;">Comunas:</span> <strong style="color:#1E293B;">${escapeHtml(comunasList)}</strong></div>
      <div style="grid-column:span 2;"><span style="color:#64748B;">Diámetro del punto:</span> <strong style="color:#0369A1;">${escapeHtml(diameterLabel)}</strong></div>
      ${distinctAddresses > 0 ? `<div><span style="color:#64748B;">Direcciones:</span> <strong>${distinctAddresses.toLocaleString('es-CO')}</strong></div>` : ''}
      <div><span style="color:#64748B;">Telemetría:</span> <strong>${telemetriaCount > 0 ? `Sí (${telemetriaCount})` : 'No (0)'}</strong></div>
      ${sexTotal > 0 ? `<div style="grid-column:span 2;color:#475569;">Sexo: <strong>${femPct}% F</strong> · <strong>${mascPct}% M</strong></div>` : ''}
    </div>

    <table style="width:100%;border-collapse:collapse;font-size:9.5px;">
      <thead>
        <tr style="border-bottom:1px solid #CBD5E1;color:#475569;">
          <th style="text-align:left;padding:0 4px 2px 0;font-weight:700;">Curso de Vida</th>
          <th style="text-align:right;padding:0 4px 2px 4px;font-weight:700;">Cant.</th>
          <th style="text-align:right;padding:0 0 2px 4px;font-weight:700;">%</th>
        </tr>
      </thead>
      <tbody>${tableRowsHtml}</tbody>
    </table>
  </div>`;
}

export default function MunicipalityHeatmapLeaflet({
  boundary,
  points = [],
  totalPatients = 0,
  hospitalName = '',
  loading = false,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersLayerRef = useRef(null);
  const baseZoomRef = useRef(11);
  const lockedBoundsRef = useRef(null);

  const [currentZoom, setCurrentZoom] = useState(11);
  const [minZoomState, setMinZoomState] = useState(10);
  const [maxZoomState, setMaxZoomState] = useState(MAX_SAFE_LEAFLET_ZOOM);
  const [viewportTick, setViewportTick] = useState(0);
  const [selectedPoint, setSelectedPoint] = useState(null);

  // 1. Inicializar / recrear el mapa bloqueado al municipio cuando cambia `boundary`
  useEffect(() => {
    if (!containerRef.current || !boundary || !Array.isArray(boundary.rings) || boundary.rings.length === 0) {
      return undefined;
    }

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center: boundary.center,
      zoom: 12,
      zoomControl: false,
      attributionControl: true,
      maxBoundsViscosity: 1.0,
      worldCopyJump: false,
      bounceAtZoomLimits: true,
      preferCanvas: true,
    });

    // maxNativeZoom=19 + maxZoom=22 permite acercar al máximo estable sobre calles/manzanas sin perder tiles
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap · SADI Georreferenciación',
      maxNativeZoom: 19,
      maxZoom: MAX_SAFE_LEAFLET_ZOOM,
    }).addTo(map);

    const allLatLngs = boundary.rings.flat();
    const bounds = L.latLngBounds(allLatLngs);
    lockedBoundsRef.current = bounds;

    map.fitBounds(bounds, { padding: [18, 18], animate: false });
    const fittedZoom = map.getZoom();
    baseZoomRef.current = fittedZoom;
    const lockedMinZoom = Math.max(9, fittedZoom);
    const lockedMaxZoom = MAX_SAFE_LEAFLET_ZOOM;

    map.setMinZoom(lockedMinZoom);
    map.setMaxZoom(lockedMaxZoom);
    map.setMaxBounds(bounds.pad(0.06));

    setMinZoomState(lockedMinZoom);
    setMaxZoomState(lockedMaxZoom);
    setCurrentZoom(fittedZoom);

    // Máscara invertida: resalta únicamente el municipio del hospital
    const worldRing = [
      [85, -180],
      [85, 180],
      [-85, 180],
      [-85, -180],
    ];
    L.polygon([worldRing, ...boundary.rings], {
      color: 'transparent',
      fillColor: '#0F172A',
      fillOpacity: 0.68,
      interactive: false,
    }).addTo(map);

    // Perímetro institucional del municipio
    boundary.rings.forEach((ring) => {
      L.polygon(ring, {
        color: '#0F7C8C',
        weight: 2.5,
        fillColor: 'transparent',
        fillOpacity: 0,
        interactive: false,
      }).addTo(map);
    });

    const markersGroup = L.layerGroup().addTo(map);
    markersLayerRef.current = markersGroup;

    const handleViewportUpdate = () => {
      setCurrentZoom(map.getZoom());
      setViewportTick((t) => t + 1);
    };
    map.on('zoomend moveend', handleViewportUpdate);

    mapRef.current = map;

    return () => {
      map.off('zoomend moveend', handleViewportUpdate);
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
    };
  }, [boundary]);

  // 2. Renderizar círculos interactivos dispersos (con culling por viewport para 60 FPS)
  useEffect(() => {
    const map = mapRef.current;
    const group = markersLayerRef.current;
    if (!map || !group) return;

    group.clearLayers();
    if (!points || points.length === 0) return;

    const dz = currentZoom - baseZoomRef.current;
    const viewBounds = map.getBounds().pad(0.25);
    const maxCount = Math.max(1, ...points.map((p) => Number(p.count || 0)));

    // En zoom cercano mostrar todos los sectores visibles (hasta 450); en vista panorámica hasta 160 para claridad
    const maxVisible = dz >= 3 ? 450 : dz >= 1 ? 260 : 160;
    const visiblePoints = [];
    for (const pt of points) {
      if (visiblePoints.length >= maxVisible) break;
      if (viewBounds.contains([pt.lat, pt.lng])) {
        visiblePoints.push(pt);
      }
    }

    // Dibujar los círculos más grandes debajo y los más pequeños encima para que todos sean alcanzables con hover
    const ordered = [...visiblePoints].sort((a, b) => Number(b.count || 0) - Number(a.count || 0));

    ordered.forEach((pt) => {
      const ratio = Math.sqrt(Number(pt.count || 0) / maxCount);
      // Radio compacto y proporcional: al acercar se mantienen nítidos y separados entre calles
      const baseRadius = dz >= 6 ? 7 : dz >= 3 ? 6 : 5;
      const dotRadius = Math.max(5, Math.min(18, Math.round(baseRadius + ratio * (dz >= 4 ? 9 : 11))));

      const fillColor =
        ratio >= 0.72 ? '#DC2626'
          : ratio >= 0.48 ? '#EA580C'
            : ratio >= 0.28 ? '#0F7C8C'
              : '#2563EB';

      const circle = L.circleMarker([pt.lat, pt.lng], {
        radius: dotRadius,
        color: '#FFFFFF',
        weight: 2,
        fillColor,
        fillOpacity: 0.62,
      });

      const diameterMeters = computeCircleDiameterMeters(pt.lat, currentZoom, dotRadius);

      circle.bindTooltip(buildCompactCircleTooltipHtml(pt, totalPatients, diameterMeters), {
        direction: 'auto',
        offset: [0, -dotRadius],
        opacity: 0.98,
        sticky: false,
      });

      circle.on('mouseover', () => {
        circle.setStyle({ fillOpacity: 0.9, weight: 3, color: '#0F172A' });
      });
      circle.on('mouseout', () => {
        circle.setStyle({ fillOpacity: 0.62, weight: 2, color: '#FFFFFF' });
      });
      circle.on('click', () => setSelectedPoint({ ...pt, dotRadius, diameterMeters }));
      circle.addTo(group);
    });
  }, [points, currentZoom, viewportTick, totalPatients]);

  const handleZoomIn = () => {
    mapRef.current?.zoomIn();
  };

  const handleZoomOut = () => {
    mapRef.current?.zoomOut();
  };

  const handleResetBounds = () => {
    if (mapRef.current && lockedBoundsRef.current) {
      mapRef.current.fitBounds(lockedBoundsRef.current, { padding: [18, 18], animate: true });
    }
  };

  const dz = currentZoom - baseZoomRef.current;
  const zoomDetailLabel =
    currentZoom >= 18
      ? 'Detalle a nivel de calle y manzana'
      : dz >= 3
        ? 'Detalle micro-territorial (barrios y sectores)'
        : dz >= 1
          ? 'Detalle intermedio (comunas y sectores)'
          : 'Vista municipal completa';

  const selectedCursos = selectedPoint
    ? MAP_CURSOS_CATALOG
        .map((c) => ({ ...c, val: Number(selectedPoint.cursosVida?.[c.key] || 0) }))
        .filter((c) => c.val > 0)
    : [];

  return (
    <div className="relative rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      {/* Barra superior del mapa */}
      <div className="px-4 py-3 bg-[#1F3A5F] text-white flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-white/10 shrink-0">
            <CircleDot className="w-4 h-4 text-cyan-300" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black tracking-tight truncate">
              Mapa Poblacional por Sectores · {boundary?.displayName || 'Detectando municipio...'}
            </h2>
            <p className="text-[11px] text-slate-200 truncate">
              {hospitalName ? `${hospitalName} · ` : ''}
              {totalPatients.toLocaleString('es-CO')} pacientes distribuidos en {points.length} sectores georreferenciados
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 text-[11px] font-bold">
            <Layers className="w-3.5 h-3.5 text-cyan-300" />
            Zoom {currentZoom}/{maxZoomState} · {zoomDetailLabel}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleZoomIn}
            disabled={currentZoom >= maxZoomState}
            title="Acercar (+Zoom hasta nivel 22)"
            className="h-8 w-8 p-0 bg-white/15 hover:bg-white/25 text-white rounded-lg"
          >
            <ZoomIn className="w-4 h-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleZoomOut}
            disabled={currentZoom <= minZoomState}
            title="Alejar (-Zoom)"
            className="h-8 w-8 p-0 bg-white/15 hover:bg-white/25 text-white rounded-lg"
          >
            <ZoomOut className="w-4 h-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleResetBounds}
            title="Centrar municipio"
            className="h-8 px-2.5 bg-white/15 hover:bg-white/25 text-white rounded-lg text-[11px] font-bold gap-1"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Municipio</span>
          </Button>
        </div>
      </div>

      {/* Contenedor Leaflet */}
      <div className="relative h-[430px] sm:h-[470px] w-full bg-slate-900">
        <div ref={containerRef} className="w-full h-full z-0" />

        {loading && (
          <div className="absolute inset-0 z-[500] bg-slate-950/45 backdrop-blur-[1px] flex items-center justify-center">
            <div className="px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 shadow-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100">
              Georreferenciando población y delimitando municipio...
            </div>
          </div>
        )}

        {/* Leyenda compacta de círculos */}
        <div className="absolute bottom-3 left-3 z-[450] bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 shadow-md space-y-1.5 max-w-[260px]">
          <div className="text-[10px] font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <CircleDot className="w-3 h-3 text-[#0F7C8C]" />
            Población por Sector (Hover = Tabla)
          </div>
          <div className="flex items-center gap-2.5 text-[9.5px] font-semibold text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#2563EB] inline-block" /> Baja</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#0F7C8C] inline-block" /> Media</span>
            <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-[#EA580C] inline-block" /> Alta</span>
            <span className="inline-flex items-center gap-1"><span className="w-3.5 h-3.5 rounded-full bg-[#DC2626] inline-block" /> Máx.</span>
          </div>
        </div>

        {/* Tarjeta flotante fija al hacer clic en un círculo */}
        {selectedPoint && (
          <div className="absolute top-3 right-3 z-[450] bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200 dark:border-slate-700 rounded-xl p-3 shadow-lg w-64 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-black text-[#1F3A5F] dark:text-white min-w-0">
                <MapPin className="w-3.5 h-3.5 text-[#0F7C8C] shrink-0" />
                <span className="truncate">{selectedPoint.label}</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPoint(null)}
                className="text-slate-400 hover:text-slate-700 text-xs font-bold shrink-0"
              >
                ✕
              </button>
            </div>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              Comunas: <strong className="text-slate-700 dark:text-slate-200">{(selectedPoint.comunas || []).join(', ') || selectedPoint.zona}</strong>
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              Diámetro del punto:{' '}
              <strong className="text-[#0369A1] dark:text-cyan-300">
                {formatDiameterMeters(
                  computeCircleDiameterMeters(selectedPoint.lat, currentZoom, selectedPoint.dotRadius || 10)
                )}
              </strong>
            </p>
            <div className="pt-1 flex items-baseline justify-between border-t border-slate-100 dark:border-slate-800 text-[10.5px]">
              <span className="font-semibold text-slate-500">Población del sector</span>
              <span className="text-sm font-black text-[#0F7C8C] dark:text-cyan-400">
                {selectedPoint.count.toLocaleString('es-CO')}
              </span>
            </div>
            {selectedCursos.length > 0 && (
              <div className="pt-1 border-t border-slate-100 dark:border-slate-800 space-y-0.5 text-[10px]">
                {selectedCursos.map((c) => (
                  <div key={c.key} className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                      {c.label}
                    </span>
                    <strong className="tabular-nums text-slate-900 dark:text-white">{c.val.toLocaleString('es-CO')}</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
