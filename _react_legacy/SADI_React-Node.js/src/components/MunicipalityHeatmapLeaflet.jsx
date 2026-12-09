// ==============================================================================
// MunicipalityHeatmapLeaflet.jsx - MAPA LEAFLET FIJO AL MUNICIPIO + HEATMAP ZOOM
// Características:
//   - Detecta y fija el mapa EXCLUSIVAMENTE al municipio de los pacientes del
//     hospital (máscara invertida + maxBoundsViscosity = 1.0 + minZoom bloqueado).
//   - Zonas de calor Canvas (Gaussian KDE) que varían dinámicamente al hacer
//     +Zoom o -Zoom: al alejar (-Zoom) fusiona áreas en zonas macro de densidad;
//     al acercar (+Zoom) concentra y desagrega los focos por comuna/barrio/vereda
//     y muestra marcadores interactivos con el conteo real de población.
// ==============================================================================

import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ZoomIn, ZoomOut, LocateFixed, Flame, MapPin, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';

// Gradiente térmico clínico de 256 pasos (azul celeste -> cian -> verde -> amarillo -> naranja -> rojo intenso)
function buildHeatColorLut() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, 'rgba(30, 64, 175, 0)');
  grad.addColorStop(0.18, 'rgba(14, 165, 233, 0.55)');
  grad.addColorStop(0.38, 'rgba(16, 185, 129, 0.72)');
  grad.addColorStop(0.58, 'rgba(250, 204, 21, 0.84)');
  grad.addColorStop(0.78, 'rgba(249, 115, 22, 0.92)');
  grad.addColorStop(1.0, 'rgba(220, 38, 38, 0.97)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

/**
 * Capa Leaflet personalizada de Heatmap sobre Canvas que recalcula radio,
 * suavizado, agrupamiento y normalización en cada cambio de Zoom (+Zoom / -Zoom).
 */
function createZoomReactiveHeatLayer({ points = [], baseZoom = 11, municipalityRings = [] }) {
  const HeatCanvasLayer = L.Layer.extend({
    onAdd(map) {
      this._map = map;
      this._lut = buildHeatColorLut();
      this._canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated pointer-events-none');
      this._canvas.style.position = 'absolute';
      this._canvas.style.top = '0';
      this._canvas.style.left = '0';
      this._canvas.style.zIndex = '380';
      map.getPanes().overlayPane.appendChild(this._canvas);
      map.on('moveend zoomend viewreset resize', this._redraw, this);
      this._redraw();
    },

    onRemove(map) {
      map.off('moveend zoomend viewreset resize', this._redraw, this);
      if (this._canvas && this._canvas.parentNode) {
        this._canvas.parentNode.removeChild(this._canvas);
      }
      this._canvas = null;
      this._map = null;
    },

    setPoints(nextPoints, nextBaseZoom, nextRings) {
      this._points = Array.isArray(nextPoints) ? nextPoints : [];
      if (typeof nextBaseZoom === 'number') this._baseZoom = nextBaseZoom;
      if (Array.isArray(nextRings)) this._rings = nextRings;
      this._redraw();
    },

    _redraw() {
      const map = this._map;
      const canvas = this._canvas;
      if (!map || !canvas) return;

      const size = map.getSize();
      if (size.x <= 0 || size.y <= 0) return;

      const topLeft = map.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(canvas, topLeft);
      canvas.width = size.x;
      canvas.height = size.y;

      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size.x, size.y);

      const pts = this._points || [];
      if (pts.length === 0) return;

      const zoom = map.getZoom();
      const dz = zoom - (this._baseZoom || 11);

      // Dinámica real por zoom:
      // - Al hacer -Zoom (dz <= 0): radio amplio y suave que agrupa sectores en grandes zonas de calor.
      // - Al hacer +Zoom (dz > 0): radio se afina progresivamente para separar barrios/veredas y resaltar picos locales.
      const radiusPx = Math.max(18, Math.min(82, Math.round(46 * Math.pow(1.18, dz))));
      const blurBoost = dz >= 2 ? 0.92 : dz >= 1 ? 0.85 : 0.78;

      // Acumular intensidad en canvas de grises (alpha) con peso logarítmico-lineal para que tanto comunas grandes como barrios medianos brillen según población
      const alphaCanvas = document.createElement('canvas');
      alphaCanvas.width = size.x;
      alphaCanvas.height = size.y;
      const actx = alphaCanvas.getContext('2d');

      // Recorte estricto al polígono del municipio para que el halo de calor NUNCA se salga de la frontera municipal
      if (Array.isArray(this._rings) && this._rings.length > 0) {
        actx.save();
        actx.beginPath();
        for (const ring of this._rings) {
          ring.forEach(([lat, lng], idx) => {
            const p = map.latLngToContainerPoint([lat, lng]);
            if (idx === 0) actx.moveTo(p.x, p.y);
            else actx.lineTo(p.x, p.y);
          });
          actx.closePath();
        }
        actx.clip();
      }

      const maxCount = Math.max(1, ...pts.map((p) => Number(p.count || 0)));
      const logMax = Math.log10(maxCount + 1);

      for (const pt of pts) {
        const px = map.latLngToContainerPoint([pt.lat, pt.lng]);
        if (px.x < -radiusPx || px.x > size.x + radiusPx || px.y < -radiusPx || px.y > size.y + radiusPx) {
          continue;
        }
        const linearRatio = Number(pt.count || 0) / maxCount;
        const logRatio = logMax > 0 ? Math.log10(Number(pt.count || 0) + 1) / logMax : 0;
        const weight = Math.max(0.14, Math.min(1, (linearRatio * 0.55 + logRatio * 0.45) * blurBoost));

        const g = actx.createRadialGradient(px.x, px.y, 0, px.x, px.y, radiusPx);
        g.addColorStop(0, `rgba(0,0,0,${weight.toFixed(3)})`);
        g.addColorStop(0.45, `rgba(0,0,0,${(weight * 0.55).toFixed(3)})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        actx.fillStyle = g;
        actx.beginPath();
        actx.arc(px.x, px.y, radiusPx, 0, Math.PI * 2);
        actx.fill();
      }

      if (Array.isArray(this._rings) && this._rings.length > 0) {
        actx.restore();
      }

      // Colorear con el gradiente térmico LUT
      const img = actx.getImageData(0, 0, size.x, size.y);
      const data = img.data;
      const lut = this._lut;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        if (alpha > 4) {
          const idx = Math.min(255, Math.round(alpha * 1.15)) * 4;
          data[i] = lut[idx];
          data[i + 1] = lut[idx + 1];
          data[i + 2] = lut[idx + 2];
          data[i + 3] = Math.round(lut[idx + 3] * Math.min(1, alpha / 145));
        }
      }
      ctx.putImageData(img, 0, 0);
    },
  });

  const layer = new HeatCanvasLayer();
  layer._points = points;
  layer._baseZoom = baseZoom;
  layer._rings = municipalityRings;
  return layer;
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
  const heatLayerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const baseZoomRef = useRef(11);
  const lockedBoundsRef = useRef(null);

  const [currentZoom, setCurrentZoom] = useState(11);
  const [minZoomState, setMinZoomState] = useState(10);
  const [maxZoomState, setMaxZoomState] = useState(17);
  const [selectedPoint, setSelectedPoint] = useState(null);

  // 1. Inicializar / recrear el mapa bloqueado al municipio cuando cambia `boundary`
  useEffect(() => {
    if (!containerRef.current || !boundary || !Array.isArray(boundary.rings) || boundary.rings.length === 0) {
      return undefined;
    }

    // Limpiar instancia anterior si cambió el municipio/hospital
    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center: boundary.center,
      zoom: 11,
      zoomControl: false,
      attributionControl: true,
      maxBoundsViscosity: 1.0, // Impide arrastrar fuera del municipio
      worldCopyJump: false,
      bounceAtZoomLimits: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap · SADI Georreferenciación',
      maxZoom: 18,
    }).addTo(map);

    // Calcular bounds exactos del municipio y fijar minZoom / maxBounds
    const allLatLngs = boundary.rings.flat();
    const bounds = L.latLngBounds(allLatLngs);
    lockedBoundsRef.current = bounds;

    map.fitBounds(bounds, { padding: [18, 18], animate: false });
    const fittedZoom = map.getZoom();
    baseZoomRef.current = fittedZoom;
    const lockedMinZoom = Math.max(9, fittedZoom);
    const lockedMaxZoom = Math.min(17, lockedMinZoom + 6);

    map.setMinZoom(lockedMinZoom);
    map.setMaxZoom(lockedMaxZoom);
    map.setMaxBounds(bounds.pad(0.05));

    setMinZoomState(lockedMinZoom);
    setMaxZoomState(lockedMaxZoom);
    setCurrentZoom(fittedZoom);

    // Máscara invertida: cubre TODO el mundo excepto el polígono del municipio
    const worldRing = [
      [85, -180],
      [85, 180],
      [-85, 180],
      [-85, -180],
    ];
    L.polygon([worldRing, ...boundary.rings], {
      color: 'transparent',
      fillColor: '#0F172A',
      fillOpacity: 0.72,
      interactive: false,
    }).addTo(map);

    // Borde institucional nítido del municipio
    boundary.rings.forEach((ring) => {
      L.polygon(ring, {
        color: '#0F7C8C',
        weight: 2.5,
        fillColor: 'transparent',
        fillOpacity: 0,
        interactive: false,
      }).addTo(map);
    });

    // Capa de calor reactiva al zoom
    const heatLayer = createZoomReactiveHeatLayer({
      points,
      baseZoom: fittedZoom,
      municipalityRings: boundary.rings,
    });
    heatLayer.addTo(map);
    heatLayerRef.current = heatLayer;

    // Capa de marcadores interactivos por sector/comuna/barrio
    const markersGroup = L.layerGroup().addTo(map);
    markersLayerRef.current = markersGroup;

    const handleZoomChange = () => {
      const z = map.getZoom();
      setCurrentZoom(z);
    };
    map.on('zoomend', handleZoomChange);

    mapRef.current = map;

    return () => {
      map.off('zoomend', handleZoomChange);
      map.remove();
      mapRef.current = null;
      heatLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, [boundary]);

  // 2. Actualizar puntos de calor y marcadores interactivos cuando cambian `points` o `currentZoom`
  useEffect(() => {
    if (!mapRef.current || !heatLayerRef.current || !markersLayerRef.current) return;
    heatLayerRef.current.setPoints(points, baseZoomRef.current, boundary?.rings || []);

    const group = markersLayerRef.current;
    group.clearLayers();

    if (!points || points.length === 0) return;

    const dz = currentZoom - baseZoomRef.current;
    const maxCount = Math.max(1, ...points.map((p) => Number(p.count || 0)));
    // En zoom alejado mostrar top 14 focos más densos; al acercar (+Zoom) mostrar hasta 60 micro-sectores
    const maxMarkers = dz >= 3 ? 60 : dz >= 2 ? 40 : dz >= 1 ? 26 : 16;

    points.slice(0, maxMarkers).forEach((pt) => {
      const ratio = Number(pt.count || 0) / maxCount;
      const dotRadius = Math.max(5, Math.min(18, Math.round(6 + ratio * 11 + Math.max(0, dz) * 1.1)));
      const fillColor = ratio >= 0.72 ? '#DC2626' : ratio >= 0.45 ? '#F97316' : ratio >= 0.22 ? '#EAB308' : '#0EA5E9';

      const circle = L.circleMarker([pt.lat, pt.lng], {
        radius: dotRadius,
        color: '#FFFFFF',
        weight: 1.5,
        fillColor,
        fillOpacity: dz >= 2 ? 0.85 : 0.65,
      });

      const pct = totalPatients > 0 ? ((pt.count / totalPatients) * 100).toFixed(1) : '0.0';
      circle.bindTooltip(
        `<div style="font-family:system-ui,sans-serif;font-size:11px;line-height:1.35;">
          <div style="font-weight:800;color:#1F3A5F;">${pt.label}</div>
          <div style="color:#475569;font-size:10px;">${pt.subtitle || pt.zona}</div>
          <div style="margin-top:4px;font-weight:800;color:#0F7C8C;">${pt.count.toLocaleString('es-CO')} pacientes (${pct}%)</div>
        </div>`,
        { direction: 'top', offset: [0, -dotRadius] }
      );
      circle.on('click', () => setSelectedPoint(pt));
      circle.addTo(group);
    });
  }, [points, currentZoom, totalPatients, boundary]);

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
    dz >= 3
      ? 'Detalle micro-territorial (barrios y veredas)'
      : dz >= 1
        ? 'Detalle intermedio (comunas y sectores)'
        : 'Vista municipal completa (concentración macro)';

  return (
    <div className="relative rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      {/* Barra superior del mapa */}
      <div className="px-4 py-3 bg-[#1F3A5F] text-white flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-white/10 shrink-0">
            <Flame className="w-4 h-4 text-amber-300" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black tracking-tight truncate">
              Mapa de Calor Poblacional · {boundary?.displayName || 'Detectando municipio...'}
            </h2>
            <p className="text-[11px] text-slate-200 truncate">
              {hospitalName ? `${hospitalName} · ` : ''}
              Municipio fijado automáticamente ({totalPatients.toLocaleString('es-CO')} pacientes · {points.length} sectores)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 text-[11px] font-bold">
            <Layers className="w-3.5 h-3.5 text-cyan-300" />
            Zoom {currentZoom} · {zoomDetailLabel}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleZoomIn}
            disabled={currentZoom >= maxZoomState}
            title="Acercar (+Zoom)"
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

        {/* Leyenda térmica flotante */}
        <div className="absolute bottom-3 left-3 z-[450] bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 shadow-md space-y-1 max-w-[260px]">
          <div className="text-[10px] font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <Flame className="w-3 h-3 text-orange-500" />
            Densidad de Población
          </div>
          <div
            className="h-2.5 w-full rounded-full"
            style={{
              background:
                'linear-gradient(90deg, rgba(14,165,233,0.75) 0%, rgba(16,185,129,0.85) 30%, rgba(250,204,21,0.92) 55%, rgba(249,115,22,0.96) 78%, rgba(220,38,38,1) 100%)',
            }}
          />
          <div className="flex justify-between text-[9.5px] font-semibold text-slate-500 dark:text-slate-400">
            <span>Baja</span>
            <span>Media</span>
            <span>Alta concentración</span>
          </div>
        </div>

        {/* Tarjeta flotante del sector seleccionado */}
        {selectedPoint && (
          <div className="absolute top-3 right-3 z-[450] bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200 dark:border-slate-700 rounded-xl p-3 shadow-lg w-64 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-black text-[#1F3A5F] dark:text-white">
                <MapPin className="w-3.5 h-3.5 text-[#0F7C8C] shrink-0" />
                <span className="truncate">{selectedPoint.label}</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPoint(null)}
                className="text-slate-400 hover:text-slate-700 text-xs font-bold"
              >
                ✕
              </button>
            </div>
            <p className="text-[10.5px] text-slate-500 dark:text-slate-400">{selectedPoint.subtitle}</p>
            <div className="pt-1 flex items-baseline justify-between border-t border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-semibold text-slate-500">Población concentrada</span>
              <span className="text-sm font-black text-[#0F7C8C] dark:text-cyan-400">
                {selectedPoint.count.toLocaleString('es-CO')}
              </span>
            </div>
            {selectedPoint.topCurso && (
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                Curso dominante: <strong className="text-slate-700 dark:text-slate-200">{selectedPoint.topCurso}</strong>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
