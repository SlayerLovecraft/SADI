-- ==============================================================================
-- upgrade_hospitals_registration_and_geo_map.sql
-- 1. Agrega columnas institucionales completas a public.hospitals para registro
--    de Hospitales / ESE / IPS desde Login, RIPS 2275 y Mapa Territorial.
-- 2. Actualiza public.get_hospital_geo_population_heatmap para entregar desglose
--    real de Cursos de Vida, Comunas abarcadas, Direcciones únicas, Riesgo,
--    Telemetría y Sexo por cada sector del Mapa de Campañas.
-- ==============================================================================

ALTER TABLE public.hospitals
  ADD COLUMN IF NOT EXISTS nit VARCHAR(50),
  ADD COLUMN IF NOT EXISTS reps_code VARCHAR(30),
  ADD COLUMN IF NOT EXISTS institution_type VARCHAR(80) DEFAULT 'ESE Municipal',
  ADD COLUMN IF NOT EXISTS complexity_level VARCHAR(60),
  ADD COLUMN IF NOT EXISTS country VARCHAR(80) DEFAULT 'Colombia',
  ADD COLUMN IF NOT EXISTS department VARCHAR(100),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS contact_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS estimated_population INTEGER,
  ADD COLUMN IF NOT EXISTS offers_home_care BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS offers_whatsapp BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS wants_whatsapp_addon BOOLEAN,
  ADD COLUMN IF NOT EXISTS whatsapp_number VARCHAR(40);

UPDATE public.hospitals
SET
  country = COALESCE(NULLIF(BTRIM(country), ''), 'Colombia'),
  department = COALESCE(NULLIF(BTRIM(department), ''), 'Valle del Cauca')
WHERE country IS NULL OR department IS NULL;

-- RPC enriquecido del Mapa de Campañas: 1 sola pasada sobre public.patients
CREATE OR REPLACE FUNCTION public.get_hospital_geo_population_heatmap(
  p_hospital_id UUID DEFAULT NULL,
  p_curso_vida TEXT DEFAULT NULL,
  p_grupo_riesgo TEXT DEFAULT NULL,
  p_zona TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET statement_timeout TO '20s'
AS $function$
DECLARE
  v_dominant_city TEXT;
  v_total BIGINT;
  v_clusters JSONB;
BEGIN
  WITH grouped_raw AS (
    SELECT
      NULLIF(BTRIM(city), '') AS raw_city,
      COALESCE(NULLIF(BTRIM(zona), ''), 'Urbana') AS zona,
      NULLIF(BTRIM(comuna), '') AS comuna,
      NULLIF(BTRIM(barrio), '') AS barrio,
      NULLIF(BTRIM(corregimiento), '') AS corregimiento,
      NULLIF(BTRIM(COALESCE(vereda, centro_poblado)), '') AS vereda,
      COUNT(*)::BIGINT AS patient_count,
      COUNT(DISTINCT NULLIF(BTRIM(address), ''))::BIGINT AS distinct_addresses,
      COUNT(*) FILTER (WHERE curso_vida = 'primera_infancia')::BIGINT AS cv_primera_infancia,
      COUNT(*) FILTER (WHERE curso_vida = 'infancia')::BIGINT AS cv_infancia,
      COUNT(*) FILTER (WHERE curso_vida = 'adolescencia')::BIGINT AS cv_adolescencia,
      COUNT(*) FILTER (WHERE curso_vida = 'juventud')::BIGINT AS cv_juventud,
      COUNT(*) FILTER (WHERE curso_vida = 'adultez')::BIGINT AS cv_adultez,
      COUNT(*) FILTER (WHERE curso_vida = 'vejez')::BIGINT AS cv_vejez,
      COUNT(*) FILTER (WHERE curso_vida = 'preventivo_mujer')::BIGINT AS cv_preventivo_mujer,
      COUNT(*) FILTER (
        WHERE (
          (grupos_riesgo IS NOT NULL AND jsonb_typeof(to_jsonb(grupos_riesgo)) = 'array' AND jsonb_array_length(to_jsonb(grupos_riesgo)) > 0)
          OR (
            NULLIF(BTRIM(grupo_riesgo), '') IS NOT NULL
            AND LOWER(BTRIM(grupo_riesgo)) NOT LIKE '%sin grupo%'
            AND LOWER(BTRIM(grupo_riesgo)) NOT LIKE '%ningun%'
          )
        )
      )::BIGINT AS riesgo_count,
      COUNT(*) FILTER (
        WHERE COALESCE(BTRIM(dispositivos_caseros::text), '') NOT IN ('', '[]', 'null', '{}')
      )::BIGINT AS telemetria_count,
      COUNT(*) FILTER (
        WHERE LOWER(COALESCE(BTRIM(sex), '')) IN ('f', 'femenino', 'mujer')
           OR LOWER(COALESCE(BTRIM(sex), '')) LIKE 'fem%'
      )::BIGINT AS female_count,
      COUNT(*) FILTER (
        WHERE LOWER(COALESCE(BTRIM(sex), '')) IN ('m', 'masculino', 'hombre')
           OR LOWER(COALESCE(BTRIM(sex), '')) LIKE 'masc%'
      )::BIGINT AS male_count
    FROM public.patients
    WHERE (p_hospital_id IS NULL OR hospital_id = p_hospital_id)
      AND (p_curso_vida IS NULL OR curso_vida = p_curso_vida)
      AND (p_zona IS NULL OR zona = p_zona)
      AND (
        p_grupo_riesgo IS NULL
        OR LOWER(COALESCE(grupo_riesgo, '')) LIKE '%' || LOWER(p_grupo_riesgo) || '%'
        OR LOWER(COALESCE(grupos_riesgo::text, '')) LIKE '%' || LOWER(p_grupo_riesgo) || '%'
      )
    GROUP BY 1, 2, 3, 4, 5, 6
  ),
  dom_city AS (
    SELECT raw_city
    FROM grouped_raw
    WHERE raw_city IS NOT NULL
    GROUP BY raw_city
    ORDER BY SUM(patient_count) DESC
    LIMIT 1
  ),
  top_clusters AS (
    SELECT
      COALESCE(g.raw_city, (SELECT raw_city FROM dom_city), 'Santiago de Cali') AS city,
      g.zona,
      g.comuna,
      g.barrio,
      g.corregimiento,
      g.vereda,
      g.patient_count,
      g.distinct_addresses,
      g.riesgo_count,
      g.telemetria_count,
      g.female_count,
      g.male_count,
      jsonb_strip_nulls(jsonb_build_object(
        'primera_infancia', NULLIF(g.cv_primera_infancia, 0),
        'infancia', NULLIF(g.cv_infancia, 0),
        'adolescencia', NULLIF(g.cv_adolescencia, 0),
        'juventud', NULLIF(g.cv_juventud, 0),
        'adultez', NULLIF(g.cv_adultez, 0),
        'vejez', NULLIF(g.cv_vejez, 0),
        'preventivo_mujer', NULLIF(g.cv_preventivo_mujer, 0)
      )) AS cursos_vida,
      CASE GREATEST(
        g.cv_primera_infancia, g.cv_infancia, g.cv_adolescencia,
        g.cv_juventud, g.cv_adultez, g.cv_vejez, g.cv_preventivo_mujer
      )
        WHEN g.cv_adultez THEN 'Adultez'
        WHEN g.cv_vejez THEN 'Vejez'
        WHEN g.cv_juventud THEN 'Juventud'
        WHEN g.cv_adolescencia THEN 'Adolescencia'
        WHEN g.cv_infancia THEN 'Infancia'
        WHEN g.cv_primera_infancia THEN 'Primera Infancia'
        WHEN g.cv_preventivo_mujer THEN 'Materno / Mujer'
        ELSE 'Adultez'
      END AS top_curso
    FROM grouped_raw g
    ORDER BY g.patient_count DESC
    LIMIT 450
  )
  SELECT
    (SELECT raw_city FROM dom_city),
    COALESCE((SELECT SUM(patient_count) FROM grouped_raw), 0),
    COALESCE(
      (SELECT jsonb_agg(
        jsonb_build_object(
          'city', tc.city,
          'zona', tc.zona,
          'comuna', tc.comuna,
          'barrio', tc.barrio,
          'corregimiento', tc.corregimiento,
          'vereda', tc.vereda,
          'patient_count', tc.patient_count,
          'distinct_addresses', tc.distinct_addresses,
          'riesgo_count', tc.riesgo_count,
          'telemetria_count', tc.telemetria_count,
          'female_count', tc.female_count,
          'male_count', tc.male_count,
          'cursos_vida', tc.cursos_vida,
          'top_curso', tc.top_curso,
          'comunas', CASE
            WHEN tc.comuna IS NOT NULL THEN jsonb_build_array(tc.comuna)
            WHEN tc.corregimiento IS NOT NULL THEN jsonb_build_array(tc.corregimiento)
            ELSE '[]'::jsonb
          END
        )
      ) FROM top_clusters tc),
      '[]'::jsonb
    )
  INTO v_dominant_city, v_total, v_clusters;

  RETURN jsonb_build_object(
    'dominant_city', COALESCE(v_dominant_city, 'Santiago de Cali'),
    'total_patients', COALESCE(v_total, 0),
    'clusters', COALESCE(v_clusters, '[]'::jsonb)
  );
END;
$function$;
