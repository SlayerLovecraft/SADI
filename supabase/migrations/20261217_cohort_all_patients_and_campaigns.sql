-- ==============================================================================
-- SADI Migration: 20261217_cohort_all_patients_and_campaigns.sql
-- Permite consultar TODOS los pacientes del segmento en BD al crear campañas
-- (incluyendo pacientes recién registrados como Jimmy Romero sin restringirlos
-- únicamente al mes de cumpleaños o periodicidad quinquenal Res. 3280), con
-- modo opcional p_only_res3280_month = TRUE para vista normativa estricta.
-- ==============================================================================

DROP FUNCTION IF EXISTS public.get_cronograma_cohort_paginated(
  uuid, text, text, integer, text[], text[], text, integer, integer,
  text, text, text, text, text, text, integer
);

DROP FUNCTION IF EXISTS public.get_cronograma_cohort_paginated(
  uuid, text, text, integer, text[], text[], text, integer, integer,
  text, text, text, text, text, text, integer, boolean
);

CREATE OR REPLACE FUNCTION public.get_cronograma_cohort_paginated(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_type text DEFAULT 'curso_vida'::text,
  p_item_key text DEFAULT 'A'::text,
  p_month integer DEFAULT NULL::integer,
  p_cross_items text[] DEFAULT NULL::text[],
  p_doctor_cursos text[] DEFAULT NULL::text[],
  p_search text DEFAULT NULL::text,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25,
  p_zona text DEFAULT NULL::text,
  p_comuna text DEFAULT NULL::text,
  p_barrio text DEFAULT NULL::text,
  p_corregimiento text DEFAULT NULL::text,
  p_vereda text DEFAULT NULL::text,
  p_centro_poblado text DEFAULT NULL::text,
  p_year integer DEFAULT 2026,
  p_only_res3280_month boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_year INT := COALESCE(p_year, EXTRACT(YEAR FROM CURRENT_DATE)::INT);
  v_all_cursos BOOLEAN := (p_doctor_cursos IS NULL OR 'todos' = ANY(p_doctor_cursos));
  v_empty_cursos BOOLEAN := (p_doctor_cursos IS NOT NULL AND NOT ('todos' = ANY(p_doctor_cursos)) AND COALESCE(array_length(p_doctor_cursos, 1), 0) = 0);
  v_search TEXT := NULLIF(trim(COALESCE(p_search, '')), '');
  v_search_norm TEXT := NULLIF(trim(regexp_replace(public.sadi_norm_search(COALESCE(p_search, '')), '\s+', ' ', 'g')), '');
  v_search_tokens TEXT[] := CASE
    WHEN v_search_norm IS NOT NULL THEN regexp_split_to_array(v_search_norm, '\s+')
    ELSE ARRAY[]::TEXT[]
  END;
  v_search_digits TEXT := regexp_replace(COALESCE(p_search, ''), '[^0-9]', '', 'g');
  v_zona TEXT := NULLIF(trim(COALESCE(p_zona, '')), '');
  v_comuna TEXT := NULLIF(trim(COALESCE(p_comuna, '')), '');
  v_barrio TEXT := NULLIF(trim(COALESCE(p_barrio, '')), '');
  v_corr TEXT := NULLIF(trim(COALESCE(p_corregimiento, '')), '');
  v_vereda TEXT := NULLIF(trim(COALESCE(p_vereda, '')), '');
  v_cp TEXT := NULLIF(trim(COALESCE(p_centro_poblado, '')), '');
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_page_size, 25), 500));
  v_offset INT := (GREATEST(1, COALESCE(p_page, 1)) - 1) * v_limit;
  v_primary_cursos TEXT[] := public.code_to_curso_keys_3280(p_item_key);
  v_primary_rid INT := COALESCE(NULLIF(regexp_replace(COALESCE(p_item_key, ''), '\D', '', 'g'), '')::INT, 0);
  v_all_primary_cursos BOOLEAN := (lower(COALESCE(p_item_key, '')) IN ('all', 'todos', ''));
  v_only_res3280 BOOLEAN := COALESCE(p_only_res3280_month, FALSE);
  v_cross_rids INT[] := NULL;
  v_cross_cursos TEXT[] := NULL;
  v_total BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_empty_cursos THEN
    RETURN jsonb_build_object('total_count', 0, 'rows', '[]'::jsonb);
  END IF;

  IF lower(COALESCE(v_zona, '')) IN ('todas', 'todos', '') THEN v_zona := NULL; END IF;
  IF lower(COALESCE(v_comuna, '')) IN ('todas', 'todos', '') THEN v_comuna := NULL; END IF;
  IF lower(COALESCE(v_barrio, '')) IN ('todas', 'todos', '') THEN v_barrio := NULL; END IF;
  IF lower(COALESCE(v_corr, '')) IN ('todas', 'todos', '') THEN v_corr := NULL; END IF;
  IF lower(COALESCE(v_vereda, '')) IN ('todas', 'todos', '') THEN v_vereda := NULL; END IF;
  IF lower(COALESCE(v_cp, '')) IN ('todas', 'todos', '') THEN v_cp := NULL; END IF;

  IF p_cross_items IS NOT NULL AND array_length(p_cross_items, 1) > 0 THEN
    IF p_type = 'curso_vida' THEN
      SELECT array_agg(DISTINCT rid)
      INTO v_cross_rids
      FROM (
        SELECT public.classify_riesgo_id_3280(x, NULL) AS rid
        FROM unnest(p_cross_items) AS x
      ) s
      WHERE rid > 0;
    ELSE
      SELECT array_agg(DISTINCT ck)
      INTO v_cross_cursos
      FROM unnest(p_cross_items) AS x
      CROSS JOIN unnest(public.code_to_curso_keys_3280(x)) AS ck;
    END IF;
  END IF;

  WITH matched AS (
    SELECT
      p.patient_id,
      p.name,
      p.document,
      COALESCE(p.tipo_documento, 'CC') AS tipo_documento,
      p.phone,
      p.email,
      p.birthdate,
      CASE
        WHEN p.birthdate IS NULL THEN NULL
        ELSE GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT)
      END AS edad,
      p.sex,
      p.city,
      p.zona,
      p.comuna,
      p.barrio,
      p.corregimiento,
      p.vereda,
      p.centro_poblado,
      p.program,
      COALESCE(p.curso_vida, 'adultez') AS curso_vida,
      p.grupo_riesgo,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      p.doctor_id,
      p.created_at,
      public.is_patient_eligible_res3280(p.birthdate, p.sex, p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, v_year) AS is_eligible_res3280,
      public.get_patient_priority_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo) AS prioridad_llamada
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR p.curso_vida = ANY(p_doctor_cursos))
      AND (
        NOT v_only_res3280
        OR (
          public.is_patient_eligible_res3280(p.birthdate, p.sex, p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, v_year)
          AND (p_month IS NULL OR COALESCE(EXTRACT(MONTH FROM p.birthdate)::INT, 1) = p_month)
        )
      )
      AND (
        (p_type = 'curso_vida'
          AND (v_all_primary_cursos OR COALESCE(p.curso_vida, 'adultez') = ANY(v_primary_cursos))
          AND (v_cross_rids IS NULL OR public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program) && v_cross_rids))
        OR
        (p_type <> 'curso_vida'
          AND v_primary_rid = ANY(public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program))
          AND (v_cross_cursos IS NULL OR COALESCE(p.curso_vida, 'adultez') = ANY(v_cross_cursos)))
      )
      AND (v_zona IS NULL OR lower(COALESCE(p.zona, 'Urbana')) = lower(v_zona))
      AND (v_comuna IS NULL OR lower(COALESCE(p.comuna, '')) = lower(v_comuna))
      AND (v_barrio IS NULL OR lower(COALESCE(p.barrio, '')) = lower(v_barrio))
      AND (v_corr IS NULL OR lower(COALESCE(p.corregimiento, '')) = lower(v_corr))
      AND (v_vereda IS NULL OR lower(COALESCE(p.vereda, '')) = lower(v_vereda))
      AND (v_cp IS NULL OR lower(COALESCE(p.centro_poblado, '')) = lower(v_cp))
      AND (
        v_search IS NULL
        OR (
          length(v_search_digits) >= 3
          AND (
            p.document LIKE '%' || v_search_digits || '%'
            OR p.phone LIKE '%' || v_search_digits || '%'
          )
        )
        OR NOT EXISTS (
          SELECT 1
          FROM unnest(v_search_tokens) AS tok
          WHERE public.sadi_norm_search(
            COALESCE(p.name, '') || ' ' ||
            COALESCE(p.document, '') || ' ' ||
            COALESCE(p.phone, '') || ' ' ||
            COALESCE(p.email, '') || ' ' ||
            COALESCE(p.barrio, '') || ' ' ||
            COALESCE(p.comuna, '')
          ) NOT LIKE '%' || tok || '%'
        )
      )
  ),
  paged_core AS (
    SELECT m.*
    FROM matched m
    ORDER BY
      CASE WHEN m.created_at >= (now() - interval '30 days') THEN 0 ELSE 1 END ASC,
      m.created_at DESC NULLS LAST,
      m.prioridad_llamada ASC,
      m.name ASC,
      m.patient_id ASC
    LIMIT v_limit OFFSET v_offset
  ),
  paged AS (
    SELECT
      pc.*,
      act.accion AS accion_3280,
      act.cups AS cups_3280
    FROM paged_core pc
    CROSS JOIN LATERAL public.get_patient_res3280_action(pc.birthdate, pc.sex, pc.curso_vida, pc.grupos_riesgo, pc.grupo_riesgo, v_year) AS act
  )
  SELECT
    (SELECT count(*)::BIGINT FROM matched),
    COALESCE((
      SELECT jsonb_agg(
        row_to_json(pg)
        ORDER BY
          CASE WHEN pg.created_at >= (now() - interval '30 days') THEN 0 ELSE 1 END ASC,
          pg.created_at DESC NULLS LAST,
          pg.prioridad_llamada ASC,
          pg.name ASC,
          pg.patient_id ASC
      )
      FROM paged pg
    ), '[]'::jsonb)
  INTO v_total, v_rows;

  RETURN jsonb_build_object('total_count', v_total, 'rows', v_rows);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_cronograma_cohort_paginated(
  uuid, text, text, integer, text[], text[], text, integer, integer,
  text, text, text, text, text, text, integer, boolean
) TO sadi_app, postgres;
