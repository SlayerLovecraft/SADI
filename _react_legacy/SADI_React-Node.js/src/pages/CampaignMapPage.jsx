// ==============================================================================
// CampaignMapPage.jsx - SECCIÓN "Mapa de Campañas"
// Combina:
//   1. Mapa Leaflet fijo automáticamente al municipio donde se encuentran los
//      pacientes del hospital actual, con zonas de calor que varían dinámicamente
//      con +Zoom y -Zoom.
//   2. Tablero exacto de la hoja "Mapa de campañas" de documents/Tablero_SADI_Campanas.xlsx
//      debajo del mapa.
// ==============================================================================

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Helmet } from 'react-helmet';
import Layout from '@/components/Layout';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import { Button } from '@/components/ui/button';
import {
  DEFAULT_HOSPITAL_ID,
  getColombiaTodayIso,
  readLocalCampaigns,
  sanitizeUuid,
} from '@/lib/sadiCore';
import { campaignService } from '@/services/campaignService';
import {
  fetchHospitalPopulationGeoData,
  fetchMunicipalityBoundary,
  geolocateClustersInsideMunicipality,
  summarizeTopPopulationAreas,
  buildCampaignMapBoardModel,
  exportCampaignMapBoardExcel,
} from '@/services/campaignMapService';
import MunicipalityHeatmapLeaflet from '@/components/MunicipalityHeatmapLeaflet';
import CampaignMapBoardTable from '@/components/CampaignMapBoardTable';
import { MapPin, RefreshCw, Users, Filter, Layers } from 'lucide-react';

const CURSOS_FILTER = [
  { value: 'todos', label: 'Todos los cursos de vida' },
  { value: 'primera_infancia', label: 'Primera infancia (0-5)' },
  { value: 'infancia', label: 'Infancia (6-11)' },
  { value: 'adolescencia', label: 'Adolescencia (12-17)' },
  { value: 'juventud', label: 'Juventud (18-28)' },
  { value: 'adultez', label: 'Adultez (29-59)' },
  { value: 'vejez', label: 'Vejez (60+)' },
  { value: 'preventivo_mujer', label: 'Materno-Perinatal / Mujer' },
];

export default function CampaignMapPage() {
  const { user } = useAuth();
  const { toast } = useToast();

  const hospitalId = useMemo(
    () => sanitizeUuid(user?.hospitalId || user?.hospital_id) || DEFAULT_HOSPITAL_ID,
    [user]
  );

  const [geoLoading, setGeoLoading] = useState(true);
  const [geoData, setGeoData] = useState(null);
  const [boundary, setBoundary] = useState(null);
  const [zonaFilter, setZonaFilter] = useState('todas');
  const [cursoFilter, setCursoFilter] = useState('todos');

  const [campaigns, setCampaigns] = useState([]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [cutoffIso, setCutoffIso] = useState(() => getColombiaTodayIso());
  const [exporting, setExporting] = useState(false);

  const loadGeoAndCampaigns = useCallback(async () => {
    setGeoLoading(true);
    try {
      const [popGeo, campRes] = await Promise.all([
        fetchHospitalPopulationGeoData({
          hospitalId,
          cursoVida: cursoFilter,
          zona: zonaFilter,
        }),
        campaignService.getAll(hospitalId).catch(() => ({ data: [] })),
      ]);

      setGeoData(popGeo);

      const bound = await fetchMunicipalityBoundary(popGeo?.municipalityName || 'Santiago de Cali');
      setBoundary(bound);

      // Combinar campañas reales de BD SADI + campañas locales del hospital
      const dbList = Array.isArray(campRes?.data) ? campRes.data : [];
      const localList = readLocalCampaigns();
      const merged = [...dbList];
      const seenIds = new Set(dbList.map((c) => String(c.id || '')));
      for (const lc of localList) {
        const lid = String(lc?.id || '');
        if (lid && lid.startsWith('camp_') && !seenIds.has(lid)) {
          merged.push(lc);
          seenIds.add(lid);
        }
      }
      setCampaigns(merged);
    } catch (err) {
      toast({
        title: 'Error cargando Mapa de Campañas',
        description: err?.message || 'No se pudo cargar la información geográfica del hospital.',
        variant: 'destructive',
      });
    } finally {
      setGeoLoading(false);
    }
  }, [hospitalId, cursoFilter, zonaFilter, toast]);

  useEffect(() => {
    loadGeoAndCampaigns();
  }, [loadGeoAndCampaigns]);

  const heatPoints = useMemo(
    () => geolocateClustersInsideMunicipality(geoData?.clusters || [], boundary),
    [geoData, boundary]
  );

  const boardModel = useMemo(
    () => buildCampaignMapBoardModel({ campaigns, year, cutoffIso }),
    [campaigns, year, cutoffIso]
  );

  const topHotspots = useMemo(
    () => summarizeTopPopulationAreas(geoData?.clusters || []).slice(0, 5),
    [geoData]
  );

  const handleExportBoardExcel = async () => {
    setExporting(true);
    try {
      const res = await exportCampaignMapBoardExcel(boardModel, boundary?.displayName || geoData?.municipalityName || '');
      toast({
        title: 'Mapa de Campañas exportado',
        description: `Se descargó "${res.fileName}" con el formato exacto de la hoja "Mapa de campañas".`,
      });
    } catch (e) {
      toast({
        title: 'Error exportando Excel',
        description: e?.message || 'No se pudo exportar el tablero.',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Layout>
      <Helmet>
        <title>Mapa de Campañas | SADI</title>
      </Helmet>

      <div className="space-y-6 pb-12">
        {/* Cabecera institucional */}
        <div className="rounded-3xl bg-gradient-to-r from-[#1F3A5F] via-[#1B4B6B] to-[#0F7C8C] p-6 text-white shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-white/15 border border-white/20">
                <MapPin className="w-3.5 h-3.5 text-amber-300" />
                Municipio automático: {boundary?.displayName || geoData?.municipalityName || 'Detectando...'}
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-white/10 border border-white/15">
                <Users className="w-3.5 h-3.5 text-cyan-200" />
                {(geoData?.totalPatients || 0).toLocaleString('es-CO')} pacientes
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2.5">
              <Layers className="w-7 h-7 text-cyan-200" />
              Mapa de Campañas
            </h1>
            <p className="text-xs sm:text-sm text-slate-100/90 max-w-3xl">
              Visualización georreferenciada fija al municipio con sectores poblacionales interactivos (tabla de cursos de vida y comunas al pasar el cursor) y tablero maestro de campañas obligatorias y adicionales.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 bg-white/10 border border-white/20 rounded-xl px-2.5 py-1.5">
              <Filter className="w-3.5 h-3.5 text-cyan-200" />
              <select
                value={zonaFilter}
                onChange={(e) => setZonaFilter(e.target.value)}
                className="bg-transparent text-xs font-bold text-white outline-none"
              >
                <option value="todas" className="text-slate-900">Todas las zonas</option>
                <option value="Urbana" className="text-slate-900">Solo Urbana</option>
                <option value="Rural" className="text-slate-900">Solo Rural</option>
              </select>
            </div>

            <select
              value={cursoFilter}
              onChange={(e) => setCursoFilter(e.target.value)}
              className="h-9 px-3 rounded-xl bg-white/10 border border-white/20 text-xs font-bold text-white outline-none"
            >
              {CURSOS_FILTER.map((opt) => (
                <option key={opt.value} value={opt.value} className="text-slate-900">
                  {opt.label}
                </option>
              ))}
            </select>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={loadGeoAndCampaigns}
              disabled={geoLoading}
              className="h-9 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${geoLoading ? 'animate-spin' : ''}`} />
              Actualizar
            </Button>
          </div>
        </div>

        {/* Mapa Leaflet fijo al municipio + Top 5 focos de concentración */}
        <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
          <div className="xl:col-span-3">
            <MunicipalityHeatmapLeaflet
              boundary={boundary}
              points={heatPoints}
              totalPatients={geoData?.totalPatients || 0}
              hospitalName={geoData?.hospitalName || ''}
              loading={geoLoading}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <div>
                  <h3 className="text-xs font-black uppercase tracking-wider text-[#1F3A5F] dark:text-white">
                    Mayores Focos de Población
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {boundary?.displayName || 'Municipio actual'}
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/50 text-[#0F7C8C] dark:text-cyan-300 text-[10px] font-black">
                  Top {topHotspots.length}
                </span>
              </div>

              {topHotspots.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">
                  Sin concentraciones registradas para este filtro.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {topHotspots.map((pt, i) => {
                    const max = topHotspots[0]?.count || 1;
                    const pctBar = Math.max(8, Math.round((pt.count / max) * 100));
                    const share = geoData?.totalPatients
                      ? ((pt.count / geoData.totalPatients) * 100).toFixed(1)
                      : '0.0';
                    return (
                      <div key={pt.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                            {i + 1}. {pt.label}
                          </span>
                          <span className="font-black text-[#0F7C8C] dark:text-cyan-300 tabular-nums shrink-0">
                            {pt.count.toLocaleString('es-CO')}
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${pctBar}%`,
                              background: i === 0 ? '#DC2626' : i === 1 ? '#F97316' : i === 2 ? '#EAB308' : '#0F7C8C',
                            }}
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-slate-400">
                          <span className="truncate">{pt.subtitle || pt.zona}</span>
                          <span>{share}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
              <div className="font-extrabold text-[#1F3A5F] dark:text-white">
                Detección automática multi-hospital
              </div>
              <p className="leading-snug text-[10.5px]">
                El perímetro se ajusta automáticamente al municipio del hospital activo. Usa <strong>+Zoom</strong> (hasta nivel 22) para separar los sectores por calle y posa el cursor sobre cada círculo para ver su tabla de cursos de vida y comunas.
              </p>
            </div>
          </div>
        </div>

        {/* Tablero exacto de la hoja "Mapa de campañas" debajo del mapa */}
        <CampaignMapBoardTable
          boardModel={boardModel}
          cutoffIso={cutoffIso}
          onCutoffChange={setCutoffIso}
          year={year}
          onYearChange={setYear}
          onExportExcel={handleExportBoardExcel}
          exporting={exporting}
        />
      </div>
    </Layout>
  );
}
