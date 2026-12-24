-- ==============================================================================
-- SADI · RESOLUCIÓN 3280:
--   1. Nuevo Curso de Vida transversal H ("Vacunaciones" · PAI):
--      - Incluye al 100% de los pacientes (Primera Infancia hasta Vejez).
--      - Canal exclusivo de recordatorio: SMS y Correo Electrónico (no consume cupo voz).
--   2. Asignación exclusiva de 1 solo Enfermero o Enfermera a "Vacunaciones" por hospital
--      (con trigger de integridad en public.staff + asignación a Valeria Restrepo Mejía).
--   3. Membresía multi-curso para Ruta Materno Perinatal (RIAMP / G. Preventivo de la Mujer):
--      - Las mujeres en G. Preventivo de la Mujer / RIAMP conservan también su Curso de
--        Vida cronológico según su edad (ej. 25 años -> Juventud + RIAMP + Vacunaciones).
-- ==============================================================================

-- 1. Helpers inmutables de clasificación multi-curso (optimizados O(1) sin subqueries por fila)
CREATE OR REPLACE FUNCTION public.is_patient_riamp_3280(
  p_curso_vida text,
  p_grupos_riesgo text[],
  p_grupo_riesgo text DEFAULT NULL::text,
  p_program text DEFAULT NULL::text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT (
    lower(coalesce(p_curso_vida, '')) IN ('preventivo_mujer', 'materno_perinatal', 'g')
    OR (
      p_grupos_riesgo IS NOT NULL
      AND cardinality(p_grupos_riesgo) > 0
      AND (
        'Población Materno-Perinatal' = ANY(p_grupos_riesgo)
        OR array_to_string(p_grupos_riesgo, ' ') ~* '(materno|gestan|prenatal|riamp|preventivo de la mujer)'
      )
    )
    OR (
      p_grupo_riesgo IS NOT NULL
      AND p_grupo_riesgo <> ''
      AND p_grupo_riesgo ~* '(materno|gestan|prenatal|riamp|preventivo de la mujer)'
    )
    OR (
      p_program IS NOT NULL
      AND p_program <> ''
      AND p_program ~* '(embarazo|materno|gestan|preeclampsia|riamp|preventivo de la mujer)'
    )
  );
$$;

-- Curso de Vida cronológico principal (A-F): SIEMPRE basado en la edad cuando existe birthdate
CREATE OR REPLACE FUNCTION public.classify_curso_vida_3280(
  p_birthdate date,
  p_program text DEFAULT NULL::text,
  p_curso_vida text DEFAULT NULL::text
)
RETURNS character varying
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
  v_curso TEXT := lower(trim(coalesce(p_curso_vida, '')));
  v_age INT;
BEGIN
  -- Clasificación cronológica estricta por fecha de nacimiento (A - F)
  -- (Las mujeres en RIAMP/Preventivo de la Mujer conservan aquí su curso real por edad)
  IF p_birthdate IS NOT NULL THEN
    v_age := EXTRACT(YEAR FROM age(CURRENT_DATE, p_birthdate))::INT;
    IF v_age <= 5 THEN RETURN 'primera_infancia'; END IF;
    IF v_age <= 11 THEN RETURN 'infancia'; END IF;
    IF v_age <= 17 THEN RETURN 'adolescencia'; END IF;
    IF v_age <= 28 THEN RETURN 'juventud'; END IF;
    IF v_age <= 59 THEN RETURN 'adultez'; END IF;
    RETURN 'vejez';
  END IF;

  -- Respaldo por texto explícito de curso de vida cronológico (A - F)
  IF v_curso ~ 'primera' OR v_curso = 'a' THEN RETURN 'primera_infancia'; END IF;
  IF v_curso ~ 'infan' OR v_curso = 'b' THEN RETURN 'infancia'; END IF;
  IF v_curso ~ 'adolesc' OR v_curso = 'c' THEN RETURN 'adolescencia'; END IF;
  IF v_curso ~ 'juven' OR v_curso = 'd' THEN RETURN 'juventud'; END IF;
  IF v_curso ~ '(vej|mayor|geriatr)' OR v_curso = 'f' THEN RETURN 'vejez'; END IF;

  RETURN 'adultez';
END;
$function$;

CREATE OR REPLACE FUNCTION public.code_to_curso_keys_3280(p_code text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $function$
  SELECT CASE upper(trim(coalesce(p_code, '')))
    WHEN 'A' THEN ARRAY['primera_infancia']
    WHEN 'PRIMERA_INFANCIA' THEN ARRAY['primera_infancia']
    WHEN 'B' THEN ARRAY['infancia']
    WHEN 'INFANCIA' THEN ARRAY['infancia']
    WHEN 'C' THEN ARRAY['adolescencia']
    WHEN 'ADOLESCENCIA' THEN ARRAY['adolescencia']
    WHEN 'D' THEN ARRAY['juventud']
    WHEN 'JUVENTUD' THEN ARRAY['juventud']
    WHEN 'E' THEN ARRAY['adultez']
    WHEN 'ADULTEZ' THEN ARRAY['adultez']
    WHEN 'F' THEN ARRAY['vejez']
    WHEN 'VEJEZ' THEN ARRAY['vejez']
    WHEN 'G' THEN ARRAY['preventivo_mujer', 'materno_perinatal']
    WHEN 'PREVENTIVO_MUJER' THEN ARRAY['preventivo_mujer', 'materno_perinatal']
    WHEN 'MATERNO_PERINATAL' THEN ARRAY['preventivo_mujer', 'materno_perinatal']
    WHEN 'H' THEN ARRAY['vacunaciones']
    WHEN 'VACUNACIONES' THEN ARRAY['vacunaciones']
    WHEN 'PAI' THEN ARRAY['vacunaciones']
    ELSE ARRAY[lower(trim(coalesce(p_code, 'adultez')))]
  END;
$function$;

CREATE OR REPLACE FUNCTION public.curso_key_to_code_3280(p_curso text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $function$
  SELECT CASE lower(trim(coalesce(p_curso, '')))
    WHEN 'primera_infancia' THEN 'A'
    WHEN 'a' THEN 'A'
    WHEN 'infancia' THEN 'B'
    WHEN 'b' THEN 'B'
    WHEN 'adolescencia' THEN 'C'
    WHEN 'c' THEN 'C'
    WHEN 'juventud' THEN 'D'
    WHEN 'd' THEN 'D'
    WHEN 'adultez' THEN 'E'
    WHEN 'e' THEN 'E'
    WHEN 'vejez' THEN 'F'
    WHEN 'f' THEN 'F'
    WHEN 'preventivo_mujer' THEN 'G'
    WHEN 'materno_perinatal' THEN 'G'
    WHEN 'g' THEN 'G'
    WHEN 'vacunaciones' THEN 'H'
    WHEN 'vacunacion' THEN 'H'
    WHEN 'pai' THEN 'H'
    WHEN 'h' THEN 'H'
    ELSE 'E'
  END;
$function$;

CREATE OR REPLACE FUNCTION public.patient_cursos_vida_3280(
  p_birthdate date,
  p_curso_vida text,
  p_grupos_riesgo text[],
  p_grupo_riesgo text DEFAULT NULL::text,
  p_program text DEFAULT NULL::text
)
RETURNS text[]
LANGUAGE sql
STABLE
AS $$
  SELECT ARRAY_REMOVE(ARRAY[
    CASE
      WHEN lower(coalesce(p_curso_vida, '')) IN ('primera_infancia', 'infancia', 'adolescencia', 'juventud', 'adultez', 'vejez')
        THEN lower(p_curso_vida)
      ELSE public.classify_curso_vida_3280(p_birthdate, p_program, p_curso_vida)::text
    END,
    CASE
      WHEN public.is_patient_riamp_3280(p_curso_vida, p_grupos_riesgo, p_grupo_riesgo, p_program)
        THEN 'preventivo_mujer'
      ELSE NULL
    END,
    'vacunaciones'
  ], NULL);
$$;

CREATE OR REPLACE FUNCTION public.patient_matches_cursos_3280(
  p_curso_vida text,
  p_grupos_riesgo text[],
  p_grupo_riesgo text,
  p_program text,
  p_cursos text[]
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_cursos IS NULL THEN TRUE
    WHEN COALESCE(array_length(p_cursos, 1), 0) = 0 THEN FALSE
    WHEN 'todos' = ANY(p_cursos)
      OR 'vacunaciones' = ANY(p_cursos)
      OR 'H' = ANY(p_cursos)
      OR 'h' = ANY(p_cursos)
      THEN TRUE
    ELSE (
      COALESCE(p_curso_vida, 'adultez') = ANY(p_cursos)
      OR (
        (
          'preventivo_mujer' = ANY(p_cursos)
          OR 'materno_perinatal' = ANY(p_cursos)
          OR 'G' = ANY(p_cursos)
          OR 'g' = ANY(p_cursos)
        )
        AND public.is_patient_riamp_3280(p_curso_vida, p_grupos_riesgo, p_grupo_riesgo, p_program)
      )
    )
  END;
$$;

-- 2. Trigger de paciente: preserva membresía RIAMP en grupos_riesgo y almacena curso_vida real por edad (A-F)
CREATE OR REPLACE FUNCTION public.trg_patients_classify_and_assign_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_new_curso VARCHAR(40);
  v_is_riamp BOOLEAN := FALSE;
BEGIN
  IF NEW.grupos_riesgo IS NULL THEN
    NEW.grupos_riesgo := '{}'::text[];
  END IF;

  -- Preservar pertenencia a G. Preventivo de la Mujer / RIAMP antes de normalizar curso_vida por edad
  v_is_riamp := public.is_patient_riamp_3280(NEW.curso_vida, NEW.grupos_riesgo, NEW.grupo_riesgo, NEW.program);
  IF v_is_riamp AND NOT ('Población Materno-Perinatal' = ANY(NEW.grupos_riesgo)) THEN
    NEW.grupos_riesgo := array_append(NEW.grupos_riesgo, 'Población Materno-Perinatal');
  END IF;

  -- Curso de vida cronológico según edad (A - F), para que las gestantes también estén en Adolescencia/Juventud/Adultez
  v_new_curso := public.classify_curso_vida_3280(NEW.birthdate, NEW.program, NEW.curso_vida);
  NEW.curso_vida := v_new_curso;

  -- Normalización de grupo_riesgo sin etiquetas falsas
  IF COALESCE(array_length(NEW.grupos_riesgo, 1), 0) = 0
     AND NEW.grupo_riesgo IS NOT NULL
     AND public.classify_riesgo_id_3280(NEW.grupo_riesgo, NULL) > 0 THEN
    NEW.grupos_riesgo := ARRAY[NEW.grupo_riesgo];
  ELSIF COALESCE(array_length(NEW.grupos_riesgo, 1), 0) > 0
        AND (NEW.grupo_riesgo IS NULL OR public.classify_riesgo_id_3280(NEW.grupo_riesgo, NULL) = 0) THEN
    NEW.grupo_riesgo := NEW.grupos_riesgo[1];
  ELSIF COALESCE(array_length(NEW.grupos_riesgo, 1), 0) = 0
        AND NEW.grupo_riesgo IS NOT NULL
        AND public.classify_riesgo_id_3280(NEW.grupo_riesgo, NULL) = 0 THEN
    NEW.grupo_riesgo := NULL;
  END IF;

  IF TG_OP = 'INSERT' AND NEW.doctor_id IS NULL THEN
    NEW.doctor_id := public.pick_doctor_for_patient_3280(
      NEW.hospital_id,
      v_new_curso,
      COALESCE(NULLIF(NEW.document, ''), NEW.patient_id::text)
    );
  ELSIF TG_OP = 'UPDATE' AND (NEW.birthdate IS DISTINCT FROM OLD.birthdate OR NEW.program IS DISTINCT FROM OLD.program) THEN
    IF NEW.doctor_id IS NOT DISTINCT FROM OLD.doctor_id THEN
      NEW.doctor_id := public.pick_doctor_for_patient_3280(
        NEW.hospital_id,
        v_new_curso,
        COALESCE(NULLIF(NEW.document, ''), NEW.patient_id::text)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Backfill seguro y ultrarrápido de los ~573 pacientes con curso_vida = 'preventivo_mujer' / 'materno_perinatal'
--    (Paso A: asegurar 'Población Materno-Perinatal' en grupos_riesgo; Paso B: restaurar curso_vida por edad)
--    Se deshabilita temporalmente el trigger de grupos familiares durante el backfill masivo y
--    se asegura índice sin predicado parcial para que recompute_family_group_for_phone sea < 1 ms.
DROP INDEX IF EXISTS public.idx_patients_hosp_phone10;
CREATE INDEX idx_patients_hosp_phone10
  ON public.patients (hospital_id, public.sadi_norm_phone10(phone));

ALTER TABLE public.patients DISABLE TRIGGER trg_patients_sync_family_group;

UPDATE public.patients p
SET
  grupos_riesgo = CASE
    WHEN NOT ('Población Materno-Perinatal' = ANY(COALESCE(p.grupos_riesgo, ARRAY[]::text[])))
      THEN array_append(COALESCE(p.grupos_riesgo, ARRAY[]::text[]), 'Población Materno-Perinatal')
    ELSE p.grupos_riesgo
  END,
  grupo_riesgo = COALESCE(NULLIF(trim(coalesce(p.grupo_riesgo, '')), ''), 'Población Materno-Perinatal'),
  curso_vida = public.classify_curso_vida_3280(p.birthdate, p.program, NULL)
WHERE lower(coalesce(p.curso_vida, '')) IN ('preventivo_mujer', 'materno_perinatal');

ALTER TABLE public.patients ENABLE TRIGGER trg_patients_sync_family_group;

-- 4. Regla estricta: SOLO 1 Enfermero o Enfermera por hospital a cargo de "Vacunaciones" (PAI)
CREATE OR REPLACE FUNCTION public.trg_staff_single_vacunaciones_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF NEW.hospital_id IS NOT NULL
     AND NEW.cursos_vida_asignados IS NOT NULL
     AND jsonb_typeof(NEW.cursos_vida_asignados) = 'array'
     AND (NEW.cursos_vida_asignados ? 'vacunaciones') THEN
    -- Retirar 'vacunaciones' de cualquier otro profesional del mismo hospital
    UPDATE public.staff s
    SET cursos_vida_asignados = COALESCE(
      (
        SELECT jsonb_agg(elem)
        FROM jsonb_array_elements(s.cursos_vida_asignados) AS elem
        WHERE elem::text <> '"vacunaciones"'
      ),
      '[]'::jsonb
    )
    WHERE s.hospital_id = NEW.hospital_id
      AND s.doctor_id <> NEW.doctor_id
      AND jsonb_typeof(COALESCE(s.cursos_vida_asignados, '[]'::jsonb)) = 'array'
      AND (s.cursos_vida_asignados ? 'vacunaciones');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_staff_single_vacunaciones ON public.staff;
CREATE TRIGGER trg_staff_single_vacunaciones
AFTER INSERT OR UPDATE OF cursos_vida_asignados
ON public.staff
FOR EACH ROW
EXECUTE FUNCTION public.trg_staff_single_vacunaciones_fn();

-- Asignar EXCLUSIVAMENTE a Valeria Restrepo Mejía (Inmunización PAI & Rutas de Vacunación) al curso "Vacunaciones"
-- y asegurar que la coordinadora Sandra Milena Duque Ríos mantenga los 7 cursos A-G sin duplicar Vacunaciones.
UPDATE public.staff
SET
  cursos_vida_asignados = '["primera_infancia","infancia","adolescencia","juventud","adultez","vejez","preventivo_mujer"]'::jsonb
WHERE doctor_id = '11ff6741-81a8-4fbf-8566-67639fe33cfb'
  AND hospital_id = 'def18888-4d62-4ba8-ac78-19b9f5f2a6a8';

UPDATE public.staff
SET
  cursos_vida_asignados = '["vacunaciones"]'::jsonb,
  puede_enviar_mensajes = TRUE,
  solo_lectura = FALSE
WHERE doctor_id = 'e4000000-0000-0000-0000-000000000004'
  AND hospital_id = 'def18888-4d62-4ba8-ac78-19b9f5f2a6a8';

-- 5. pick_doctor_for_patient_3280 & auto_assign_patients_doctors:
--    Excluyen al responsable exclusivo de 'vacunaciones' del reparto 1:1 de atención primaria A-F
CREATE OR REPLACE FUNCTION public.pick_doctor_for_patient_3280(
  p_hospital_id uuid,
  p_curso_vida text,
  p_seed_key text
)
RETURNS uuid
LANGUAGE sql
STABLE
AS $function$
  WITH specific_pool AS (
    SELECT s.doctor_id,
           row_number() OVER (
             ORDER BY
               CASE s.rol
                 WHEN 'Especialista' THEN 1
                 WHEN 'Médico General' THEN 2
                 WHEN 'Enfermera' THEN 3
                 WHEN 'Enfermero' THEN 3
                 ELSE 4
               END,
               s.doctor_id
           ) AS rn,
           count(*) OVER () AS cnt
    FROM public.staff s
    WHERE (p_hospital_id IS NULL OR s.hospital_id = p_hospital_id)
      AND s.is_active = TRUE
      AND btrim(coalesce(s.doctor_name, '')) <> ''
      AND jsonb_typeof(COALESCE(s.cursos_vida_asignados, '[]'::jsonb)) = 'array'
      AND (s.cursos_vida_asignados ? p_curso_vida)
      AND NOT (s.cursos_vida_asignados ? 'todos')
  ),
  fallback_pool AS (
    SELECT s.doctor_id,
           row_number() OVER (ORDER BY s.doctor_id) AS rn,
           count(*) OVER () AS cnt
    FROM public.staff s
    WHERE (p_hospital_id IS NULL OR s.hospital_id = p_hospital_id)
      AND s.is_active = TRUE
      AND btrim(coalesce(s.doctor_name, '')) <> ''
      AND jsonb_typeof(COALESCE(s.cursos_vida_asignados, '[]'::jsonb)) = 'array'
      AND ((s.cursos_vida_asignados ? 'todos') OR jsonb_array_length(s.cursos_vida_asignados) >= 7)
      AND NOT (s.cursos_vida_asignados = '["vacunaciones"]'::jsonb)
      AND NOT EXISTS (SELECT 1 FROM specific_pool)
  ),
  combined AS (
    SELECT doctor_id, rn, cnt FROM specific_pool
    UNION ALL
    SELECT doctor_id, rn, cnt FROM fallback_pool
  )
  SELECT doctor_id
  FROM combined
  WHERE rn = (abs(hashtextextended(COALESCE(NULLIF(p_seed_key, ''), 'default'), 0)) % cnt)::INT + 1
  LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.auto_assign_patients_doctors(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_only_unassigned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_updated INT := 0;
  v_by_curso JSONB;
  v_by_doctor JSONB;
BEGIN
  -- Asegurar que curso_vida almacene siempre el curso cronológico (A-F) preservando RIAMP en grupos_riesgo
  UPDATE public.patients p
  SET
    grupos_riesgo = CASE
      WHEN public.is_patient_riamp_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program)
           AND NOT ('Población Materno-Perinatal' = ANY(COALESCE(p.grupos_riesgo, ARRAY[]::text[])))
        THEN array_append(COALESCE(p.grupos_riesgo, ARRAY[]::text[]), 'Población Materno-Perinatal')
      ELSE p.grupos_riesgo
    END,
    curso_vida = public.classify_curso_vida_3280(p.birthdate, p.program, p.curso_vida)
  WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    AND p.curso_vida IS DISTINCT FROM public.classify_curso_vida_3280(p.birthdate, p.program, p.curso_vida);

  WITH course_keys AS (
    SELECT unnest(ARRAY[
      'primera_infancia','infancia','adolescencia','juventud','adultez','vejez'
    ]) AS ckey
  ),
  pools AS (
    SELECT
      s.hospital_id,
      ck.ckey,
      s.doctor_id,
      row_number() OVER (
        PARTITION BY s.hospital_id, ck.ckey
        ORDER BY
          CASE s.rol WHEN 'Especialista' THEN 1 WHEN 'Médico General' THEN 2 WHEN 'Enfermera' THEN 3 WHEN 'Enfermero' THEN 3 ELSE 4 END,
          s.doctor_id
      ) AS rn,
      count(*) OVER (PARTITION BY s.hospital_id, ck.ckey) AS cnt
    FROM public.staff s
    CROSS JOIN course_keys ck
    WHERE (p_hospital_id IS NULL OR s.hospital_id = p_hospital_id)
      AND s.is_active = TRUE
      AND btrim(coalesce(s.doctor_name, '')) <> ''
      AND jsonb_typeof(COALESCE(s.cursos_vida_asignados, '[]'::jsonb)) = 'array'
      AND (s.cursos_vida_asignados ? ck.ckey)
      AND NOT (s.cursos_vida_asignados ? 'todos')
  ),
  computed AS (
    SELECT
      p.patient_id,
      COALESCE(
        pl.doctor_id,
        (
          SELECT s2.doctor_id
          FROM public.staff s2
          WHERE s2.hospital_id = p.hospital_id
            AND s2.is_active = TRUE
            AND btrim(coalesce(s2.doctor_name, '')) <> ''
            AND ((s2.cursos_vida_asignados ? 'todos') OR jsonb_array_length(COALESCE(s2.cursos_vida_asignados, '[]'::jsonb)) >= 7)
            AND NOT (s2.cursos_vida_asignados = '["vacunaciones"]'::jsonb)
          ORDER BY s2.doctor_id
          LIMIT 1
        )
      ) AS target_doctor_id
    FROM public.patients p
    LEFT JOIN pools pl
      ON pl.hospital_id = p.hospital_id
     AND pl.ckey = p.curso_vida
     AND pl.rn = (abs(hashtextextended(COALESCE(NULLIF(p.document, ''), p.patient_id::text), 0)) % pl.cnt)::INT + 1
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (NOT p_only_unassigned OR p.doctor_id IS NULL)
  ),
  upd AS (
    UPDATE public.patients p
    SET doctor_id = c.target_doctor_id
    FROM computed c
    WHERE p.patient_id = c.patient_id
      AND p.doctor_id IS DISTINCT FROM c.target_doctor_id
    RETURNING p.patient_id
  )
  SELECT count(*) INTO v_updated FROM upd;

  SELECT (public.get_staff_assignment_stats(p_hospital_id)->'by_curso') INTO v_by_curso;

  SELECT COALESCE(jsonb_agg(row_to_json(d)), '[]'::jsonb)
  INTO v_by_doctor
  FROM (
    SELECT s.doctor_id, s.doctor_name, s.doctor_email, count(p.patient_id) AS assigned_count
    FROM public.staff s
    LEFT JOIN public.patients p ON p.doctor_id = s.doctor_id AND (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    WHERE (p_hospital_id IS NULL OR s.hospital_id = p_hospital_id)
      AND btrim(coalesce(s.doctor_name, '')) <> ''
    GROUP BY s.doctor_id, s.doctor_name, s.doctor_email
    ORDER BY assigned_count DESC
  ) d;

  RETURN jsonb_build_object(
    'success', TRUE,
    'updated', v_updated,
    'by_curso_vida', v_by_curso,
    'by_doctor', v_by_doctor
  );
END;
$function$;

-- 6. get_staff_assignment_stats: reporta A-F + G (RIAMP transversal) + H (Vacunaciones = 100%)
CREATE OR REPLACE FUNCTION public.get_staff_assignment_stats(p_hospital_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
  WITH base AS (
    SELECT
      COALESCE(curso_vida, 'adultez') AS ckey,
      public.is_patient_riamp_3280(curso_vida, grupos_riesgo, grupo_riesgo, program) AS is_riamp,
      doctor_id
    FROM public.patients
    WHERE (p_hospital_id IS NULL OR hospital_id = p_hospital_id)
  ),
  age_counts AS (
    SELECT ckey, count(*)::BIGINT AS cnt
    FROM base
    GROUP BY 1
  ),
  total_pts AS (
    SELECT count(*)::BIGINT AS total,
           count(*) FILTER (WHERE is_riamp)::BIGINT AS riamp_total
    FROM base
  ),
  all_cursos AS (
    SELECT ckey, cnt FROM age_counts WHERE ckey NOT IN ('preventivo_mujer', 'materno_perinatal', 'vacunaciones')
    UNION ALL
    SELECT 'preventivo_mujer'::text, riamp_total FROM total_pts
    UNION ALL
    SELECT 'vacunaciones'::text, total FROM total_pts
  ),
  direct_counts AS (
    SELECT doctor_id, count(*)::BIGINT AS cnt
    FROM base
    WHERE doctor_id IS NOT NULL
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'total_patients', (SELECT total FROM total_pts),
    'by_curso', (SELECT COALESCE(jsonb_object_agg(ckey, cnt), '{}'::jsonb) FROM all_cursos),
    'by_doctor_direct', (SELECT COALESCE(jsonb_object_agg(doctor_id::text, cnt), '{}'::jsonb) FROM direct_counts)
  );
$function$;

-- 7. get_doctor_assigned_patients_paginated: soporta multi-curso (A-F, G RIAMP y H Vacunaciones)
CREATE OR REPLACE FUNCTION public.get_doctor_assigned_patients_paginated(
  p_doctor_id uuid DEFAULT NULL::uuid,
  p_cursos text[] DEFAULT NULL::text[],
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_search text DEFAULT NULL::text,
  p_mode text DEFAULT 'scope'::text,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 50
)
RETURNS TABLE(
  patient_id uuid, hospital_id uuid, name text, document character varying, tipo_documento character varying,
  phone character varying, email character varying, birthdate date, sex character varying, city character varying,
  address character varying, program text, curso_vida character varying, grupo_riesgo character varying,
  grupos_riesgo text[], zona character varying, barrio character varying, comuna character varying,
  corregimiento character varying, vereda character varying, centro_poblado character varying, eps character varying,
  ips_asignada character varying, tipo_usuario character varying, dispositivos_caseros jsonb,
  valores_criticos jsonb, historial_medidas jsonb, conteo_canales jsonb, doctor_id uuid,
  created_at timestamp with time zone, total_count bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_cursos TEXT[] := p_cursos;
  v_norm TEXT := NULLIF(trim(regexp_replace(public.sadi_norm_search(COALESCE(p_search, '')), '\s+', ' ', 'g')), '');
  v_digits TEXT := regexp_replace(COALESCE(p_search, ''), '[^0-9]', '', 'g');
  v_is_numeric BOOLEAN := FALSE;
  v_tokens TEXT[] := ARRAY[]::TEXT[];
  v_lead_tok TEXT := NULL;
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_page_size, 50), 1000));
  v_offset INT := (GREATEST(1, COALESCE(p_page, 1)) - 1) * v_limit;
BEGIN
  IF v_cursos IS NULL AND p_doctor_id IS NOT NULL THEN
    SELECT ARRAY(SELECT jsonb_array_elements_text(COALESCE(s.cursos_vida_asignados, '[]'::jsonb)))
    INTO v_cursos
    FROM public.staff s
    WHERE s.doctor_id = p_doctor_id;
  END IF;

  IF p_mode <> 'direct' AND (v_cursos IS NULL OR array_length(v_cursos, 1) IS NULL OR array_length(v_cursos, 1) = 0) THEN
    RETURN;
  END IF;

  IF p_mode = 'direct' AND p_doctor_id IS NULL THEN
    RETURN;
  END IF;

  v_is_numeric := (v_norm IS NOT NULL AND v_norm ~ '^[0-9\.\-\+\s]+$' AND length(v_digits) >= 3);
  IF v_norm IS NOT NULL AND NOT v_is_numeric THEN
    v_tokens := regexp_split_to_array(v_norm, '\s+');
    SELECT tok INTO v_lead_tok FROM unnest(v_tokens) AS tok ORDER BY length(tok) DESC LIMIT 1;
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT
      p.patient_id, p.hospital_id, p.name, p.document, p.tipo_documento,
      p.phone, p.email, p.birthdate, p.sex, p.city, p.address, p.program,
      COALESCE(p.curso_vida, 'adultez'::varchar) AS curso_vida,
      p.grupo_riesgo, COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      p.zona, p.barrio, p.comuna, p.corregimiento, p.vereda, p.centro_poblado,
      p.eps, p.ips_asignada, p.tipo_usuario,
      p.dispositivos_caseros, p.valores_criticos, p.historial_medidas, p.conteo_canales,
      p.doctor_id, p.created_at,
      count(*) OVER()::BIGINT AS total_count
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (
        (p_mode = 'direct' AND p.doctor_id = p_doctor_id)
        OR (p_mode <> 'direct' AND public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos))
      )
      AND (
        v_norm IS NULL
        OR (
          v_is_numeric AND (
            p.document = v_digits
            OR p.document ILIKE '%' || v_digits || '%'
            OR p.phone ILIKE '%' || v_digits || '%'
          )
        )
        OR (
          NOT v_is_numeric
          AND public.sadi_norm_search(
            COALESCE(p.name, '') || ' ' ||
            COALESCE(p.document, '') || ' ' ||
            COALESCE(p.phone, '') || ' ' ||
            COALESCE(p.barrio, '') || ' ' ||
            COALESCE(p.city, '') || ' ' ||
            COALESCE(p.curso_vida, '')
          ) LIKE '%' || v_lead_tok || '%'
          AND (
            array_length(v_tokens, 1) <= 1
            OR NOT EXISTS (
              SELECT 1 FROM unnest(v_tokens) AS t
              WHERE public.sadi_norm_search(
                COALESCE(p.name, '') || ' ' ||
                COALESCE(p.document, '') || ' ' ||
                COALESCE(p.phone, '') || ' ' ||
                COALESCE(p.barrio, '') || ' ' ||
                COALESCE(p.city, '') || ' ' ||
                COALESCE(p.curso_vida, '')
              ) NOT LIKE '%' || t || '%'
            )
          )
        )
      )
  )
  SELECT
    m.patient_id, m.hospital_id, m.name, m.document, m.tipo_documento,
    m.phone, m.email, m.birthdate, m.sex, m.city, m.address, m.program,
    m.curso_vida, m.grupo_riesgo, m.grupos_riesgo,
    m.zona, m.barrio, m.comuna, m.corregimiento, m.vereda, m.centro_poblado,
    m.eps, m.ips_asignada, m.tipo_usuario,
    m.dispositivos_caseros, m.valores_criticos, m.historial_medidas, m.conteo_canales,
    m.doctor_id, m.created_at, m.total_count
  FROM matched m
  ORDER BY m.created_at DESC NULLS LAST, m.patient_id
  LIMIT v_limit
  OFFSET v_offset;
END;
$function$;

-- 8. get_patients_paginated y get_patients_filtered_paginated: soportan Vacunaciones (todos) y RIAMP multi-curso
CREATE OR REPLACE FUNCTION public.get_patients_paginated(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_search text DEFAULT NULL::text,
  p_curso_vida text DEFAULT 'todos'::text,
  p_doctor_id uuid DEFAULT NULL::uuid,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 50
)
RETURNS TABLE(
  patient_id uuid, hospital_id uuid, name text, document character varying, tipo_documento character varying,
  llave character varying, phone character varying, email character varying, birthdate date, sex character varying,
  city character varying, address character varying, program text, curso_vida character varying,
  grupo_riesgo character varying, grupos_riesgo text[], zona character varying, barrio character varying,
  comuna character varying, corregimiento character varying, vereda character varying, centro_poblado character varying,
  eps character varying, ips_asignada character varying, tipo_usuario character varying, dispositivos_caseros jsonb,
  valores_criticos jsonb, historial_medidas jsonb, conteo_canales jsonb, doctor_id uuid, doctor_name text,
  doctor_email text, doctor_specialty text, created_at timestamp with time zone, total_count bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_norm TEXT := NULLIF(trim(regexp_replace(public.sadi_norm_search(COALESCE(p_search, '')), '\s+', ' ', 'g')), '');
  v_digits TEXT := regexp_replace(COALESCE(p_search, ''), '[^0-9]', '', 'g');
  v_is_numeric BOOLEAN := FALSE;
  v_tokens TEXT[] := ARRAY[]::TEXT[];
  v_lead_tok TEXT := NULL;
  v_curso TEXT := NULLIF(lower(trim(COALESCE(p_curso_vida, ''))), '');
  v_cursos_arr TEXT[] := NULL;
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_page_size, 50), 1000));
  v_offset INT := (GREATEST(1, COALESCE(p_page, 1)) - 1) * v_limit;
  v_total BIGINT := 0;
BEGIN
  IF v_curso IN ('todos', 'vacunaciones', 'h') THEN
    v_cursos_arr := NULL;
  ELSIF v_curso IS NOT NULL THEN
    v_cursos_arr := public.code_to_curso_keys_3280(v_curso);
  END IF;

  IF v_norm IS NULL THEN
    SELECT count(*)::BIGINT
    INTO v_total
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
      AND (v_cursos_arr IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos_arr));

    RETURN QUERY
    SELECT
      p.patient_id, p.hospital_id, p.name, p.document, p.tipo_documento, p.llave,
      p.phone, p.email, p.birthdate, p.sex, p.city, p.address, p.program,
      COALESCE(p.curso_vida, 'adultez'::varchar) AS curso_vida,
      p.grupo_riesgo, COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      p.zona, p.barrio, p.comuna, p.corregimiento, p.vereda, p.centro_poblado,
      p.eps, p.ips_asignada, p.tipo_usuario,
      p.dispositivos_caseros, p.valores_criticos, p.historial_medidas, p.conteo_canales,
      p.doctor_id, s.doctor_name, s.doctor_email, s.doctor_specialty, p.created_at, v_total
    FROM public.patients p
    LEFT JOIN public.staff s ON s.doctor_id = p.doctor_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
      AND (v_cursos_arr IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos_arr))
    ORDER BY p.created_at DESC NULLS LAST, p.patient_id
    LIMIT v_limit
    OFFSET v_offset;
    RETURN;
  END IF;

  v_is_numeric := (v_norm ~ '^[0-9\.\-\+\s]+$' AND length(v_digits) >= 3);
  IF v_is_numeric THEN
    RETURN QUERY
    WITH matched AS (
      SELECT
        p.patient_id, p.hospital_id, p.name, p.document, p.tipo_documento, p.llave,
        p.phone, p.email, p.birthdate, p.sex, p.city, p.address, p.program,
        COALESCE(p.curso_vida, 'adultez'::varchar) AS curso_vida,
        p.grupo_riesgo, COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
        p.zona, p.barrio, p.comuna, p.corregimiento, p.vereda, p.centro_poblado,
        p.eps, p.ips_asignada, p.tipo_usuario,
        p.dispositivos_caseros, p.valores_criticos, p.historial_medidas, p.conteo_canales,
        p.doctor_id, p.created_at,
        CASE WHEN p.document = v_digits THEN 0 ELSE 1 END AS exact_rank,
        count(*) OVER()::BIGINT AS total_count
      FROM public.patients p
      WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
        AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
        AND (v_cursos_arr IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos_arr))
        AND (p.document = v_digits OR p.document ILIKE '%' || v_digits || '%' OR p.phone ILIKE '%' || v_digits || '%')
    )
    SELECT
      m.patient_id, m.hospital_id, m.name, m.document, m.tipo_documento, m.llave,
      m.phone, m.email, m.birthdate, m.sex, m.city, m.address, m.program,
      m.curso_vida, m.grupo_riesgo, m.grupos_riesgo,
      m.zona, m.barrio, m.comuna, m.corregimiento, m.vereda, m.centro_poblado,
      m.eps, m.ips_asignada, m.tipo_usuario,
      m.dispositivos_caseros, m.valores_criticos, m.historial_medidas, m.conteo_canales,
      m.doctor_id, s.doctor_name, s.doctor_email, s.doctor_specialty, m.created_at, m.total_count
    FROM matched m
    LEFT JOIN public.staff s ON s.doctor_id = m.doctor_id
    ORDER BY m.exact_rank ASC, m.created_at DESC NULLS LAST, m.patient_id
    LIMIT v_limit
    OFFSET v_offset;
    RETURN;
  END IF;

  v_tokens := regexp_split_to_array(v_norm, '\s+');
  SELECT tok INTO v_lead_tok FROM unnest(v_tokens) AS tok ORDER BY length(tok) DESC LIMIT 1;

  RETURN QUERY
  WITH matched AS (
    SELECT
      p.patient_id, p.hospital_id, p.name, p.document, p.tipo_documento, p.llave,
      p.phone, p.email, p.birthdate, p.sex, p.city, p.address, p.program,
      COALESCE(p.curso_vida, 'adultez'::varchar) AS curso_vida,
      p.grupo_riesgo, COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      p.zona, p.barrio, p.comuna, p.corregimiento, p.vereda, p.centro_poblado,
      p.eps, p.ips_asignada, p.tipo_usuario,
      p.dispositivos_caseros, p.valores_criticos, p.historial_medidas, p.conteo_canales,
      p.doctor_id, p.created_at,
      count(*) OVER()::BIGINT AS total_count
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
      AND (v_cursos_arr IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos_arr))
      AND public.sadi_norm_search(
        COALESCE(p.name, '') || ' ' || COALESCE(p.document, '') || ' ' ||
        COALESCE(p.phone, '') || ' ' || COALESCE(p.barrio, '') || ' ' ||
        COALESCE(p.city, '') || ' ' || COALESCE(p.curso_vida, '')
      ) LIKE '%' || v_lead_tok || '%'
      AND (
        array_length(v_tokens, 1) <= 1
        OR NOT EXISTS (
          SELECT 1 FROM unnest(v_tokens) AS t
          WHERE public.sadi_norm_search(
            COALESCE(p.name, '') || ' ' || COALESCE(p.document, '') || ' ' ||
            COALESCE(p.phone, '') || ' ' || COALESCE(p.barrio, '') || ' ' ||
            COALESCE(p.city, '') || ' ' || COALESCE(p.curso_vida, '')
          ) NOT LIKE '%' || t || '%'
        )
      )
  )
  SELECT
    m.patient_id, m.hospital_id, m.name, m.document, m.tipo_documento, m.llave,
    m.phone, m.email, m.birthdate, m.sex, m.city, m.address, m.program,
    m.curso_vida, m.grupo_riesgo, m.grupos_riesgo,
    m.zona, m.barrio, m.comuna, m.corregimiento, m.vereda, m.centro_poblado,
    m.eps, m.ips_asignada, m.tipo_usuario,
    m.dispositivos_caseros, m.valores_criticos, m.historial_medidas, m.conteo_canales,
    m.doctor_id, s.doctor_name, s.doctor_email, s.doctor_specialty, m.created_at, m.total_count
  FROM matched m
  LEFT JOIN public.staff s ON s.doctor_id = m.doctor_id
  ORDER BY m.created_at DESC NULLS LAST, m.patient_id
  LIMIT v_limit
  OFFSET v_offset;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_patients_filtered_paginated(
  p_hospital_id uuid,
  p_search text DEFAULT NULL,
  p_curso_vida text DEFAULT 'todos',
  p_doctor_id uuid DEFAULT NULL,
  p_department text DEFAULT NULL,
  p_city text DEFAULT NULL,
  p_zona text DEFAULT NULL,
  p_comuna text DEFAULT NULL,
  p_barrio text DEFAULT NULL,
  p_corregimiento text DEFAULT NULL,
  p_grupo_riesgo text DEFAULT NULL,
  p_family_filter text DEFAULT 'todos',
  p_family_id uuid DEFAULT NULL,
  p_sex text DEFAULT NULL,
  p_age_group text DEFAULT 'todos',
  p_eps text DEFAULT NULL,
  p_telemetry text DEFAULT 'todos',
  p_contact_channel text DEFAULT 'todos',
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 50
)
RETURNS TABLE (
  patient_id uuid, hospital_id uuid, name text, document character varying, tipo_documento character varying,
  llave character varying, phone character varying, email character varying, birthdate date, sex character varying,
  city character varying, department_name text, address character varying, program text, curso_vida character varying,
  grupo_riesgo character varying, grupos_riesgo text[], zona character varying, barrio character varying,
  comuna character varying, corregimiento character varying, vereda character varying, centro_poblado character varying,
  eps character varying, ips_asignada character varying, tipo_usuario character varying, dispositivos_caseros jsonb,
  valores_criticos jsonb, historial_medidas jsonb, conteo_canales jsonb, doctor_id uuid, doctor_name text,
  doctor_email text, doctor_specialty text, family_id uuid, family_label text, family_member_role text,
  family_member_count integer, family_guardian_name text, family_guardian_status text,
  created_at timestamp with time zone, total_count bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
AS $$
DECLARE
  v_page int := GREATEST(1, coalesce(p_page, 1));
  v_size int := GREATEST(1, LEAST(500, coalesce(p_page_size, 50)));
  v_offset int := (v_page - 1) * v_size;
  v_search text := NULLIF(btrim(coalesce(p_search, '')), '');
  v_search_norm text := CASE WHEN v_search IS NOT NULL THEN translate(lower(v_search), 'áéíóúüñ', 'aeiouun') ELSE NULL END;
  v_curso text := lower(btrim(coalesce(p_curso_vida, 'todos')));
  v_cursos_arr text[] := CASE
    WHEN v_curso IN ('', 'todos', 'vacunaciones', 'h') THEN NULL
    ELSE public.code_to_curso_keys_3280(v_curso)
  END;
  v_dept text := NULLIF(btrim(coalesce(p_department, '')), '');
  v_city text := NULLIF(btrim(coalesce(p_city, '')), '');
  v_zona text := NULLIF(btrim(coalesce(p_zona, '')), '');
  v_comuna text := NULLIF(btrim(coalesce(p_comuna, '')), '');
  v_barrio text := NULLIF(btrim(coalesce(p_barrio, '')), '');
  v_correg text := NULLIF(btrim(coalesce(p_corregimiento, '')), '');
  v_riesgo text := NULLIF(btrim(coalesce(p_grupo_riesgo, '')), '');
  v_fam text := lower(btrim(coalesce(p_family_filter, 'todos')));
  v_sex text := upper(NULLIF(btrim(coalesce(p_sex, '')), ''));
  v_age text := lower(btrim(coalesce(p_age_group, 'todos')));
  v_eps text := NULLIF(btrim(coalesce(p_eps, '')), '');
  v_tel text := lower(btrim(coalesce(p_telemetry, 'todos')));
  v_ch text := lower(btrim(coalesce(p_contact_channel, 'todos')));
BEGIN
  RETURN QUERY
  WITH base AS (
    SELECT
      p.patient_id, p.hospital_id, p.name, p.document, p.tipo_documento, p.llave,
      p.phone, p.email, p.birthdate, p.sex, p.city,
      public.sadi_dane_department_name(p.cod_departamento_dane) AS department_name,
      p.address, p.program, p.curso_vida, p.grupo_riesgo, p.grupos_riesgo,
      p.zona, p.barrio, p.comuna, p.corregimiento, p.vereda, p.centro_poblado,
      p.eps, p.ips_asignada, p.tipo_usuario, p.dispositivos_caseros, p.valores_criticos,
      p.historial_medidas, p.conteo_canales, p.doctor_id, s.doctor_name, s.doctor_email,
      s.doctor_specialty, fm.family_id, fg.family_label, fm.member_role AS family_member_role,
      fg.member_count AS family_member_count, fg.primary_guardian_name AS family_guardian_name,
      fg.guardian_status AS family_guardian_status, p.created_at
    FROM public.patients p
    LEFT JOIN public.staff s ON s.doctor_id = p.doctor_id
    LEFT JOIN public.patient_family_members fm ON fm.patient_id = p.patient_id
    LEFT JOIN public.patient_family_groups fg ON fg.family_id = fm.family_id
    WHERE p.hospital_id = p_hospital_id
      AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
      AND (v_cursos_arr IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cursos_arr))
      AND (v_dept IS NULL OR lower(coalesce(public.sadi_dane_department_name(p.cod_departamento_dane), '')) = lower(v_dept) OR p.cod_departamento_dane = v_dept)
      AND (v_city IS NULL OR lower(btrim(coalesce(p.city, ''))) = lower(v_city))
      AND (v_zona IS NULL OR lower(btrim(coalesce(p.zona, 'Urbana'))) = lower(v_zona))
      AND (v_comuna IS NULL OR lower(btrim(coalesce(p.comuna, ''))) = lower(v_comuna))
      AND (v_barrio IS NULL OR lower(btrim(coalesce(p.barrio, ''))) = lower(v_barrio))
      AND (v_correg IS NULL OR lower(btrim(coalesce(p.corregimiento, ''))) = lower(v_correg))
      AND (v_eps IS NULL OR lower(btrim(coalesce(p.eps, ''))) = lower(v_eps))
      AND (
        v_riesgo IS NULL
        OR (v_riesgo = '__con_riesgo__' AND (coalesce(array_length(p.grupos_riesgo, 1), 0) > 0 OR NULLIF(btrim(coalesce(p.grupo_riesgo, '')), '') IS NOT NULL))
        OR (v_riesgo = '__sin_riesgo__' AND coalesce(array_length(p.grupos_riesgo, 1), 0) = 0 AND NULLIF(btrim(coalesce(p.grupo_riesgo, '')), '') IS NULL)
        OR EXISTS (SELECT 1 FROM unnest(coalesce(p.grupos_riesgo, ARRAY[]::text[])) gr WHERE lower(gr) LIKE '%' || lower(v_riesgo) || '%')
        OR lower(coalesce(p.grupo_riesgo, '')) LIKE '%' || lower(v_riesgo) || '%'
      )
      AND (p_family_id IS NULL OR fm.family_id = p_family_id)
      AND (
        v_fam IN ('', 'todos')
        OR (v_fam = 'en_grupo_familiar' AND fm.family_id IS NOT NULL)
        OR (v_fam = 'sin_grupo_familiar' AND fm.family_id IS NULL)
        OR (v_fam = 'con_acudiente' AND fg.guardian_status = 'con_acudiente')
        OR (v_fam = 'menor_sin_acudiente' AND (
          fg.guardian_status = 'menor_sin_acudiente'
          OR (fm.family_id IS NULL AND p.birthdate IS NOT NULL AND age(current_date, p.birthdate) < interval '18 years')
        ))
        OR (v_fam = 'acudientes' AND fm.member_role = 'acudiente_principal')
      )
      AND (
        v_sex IS NULL
        OR (v_sex = 'M' AND upper(left(btrim(coalesce(p.sex, '')), 1)) = 'M')
        OR (v_sex = 'F' AND upper(left(btrim(coalesce(p.sex, '')), 1)) = 'F')
      )
      AND (
        v_age IN ('', 'todos')
        OR (v_age = 'menores' AND p.birthdate IS NOT NULL AND age(current_date, p.birthdate) < interval '18 years')
        OR (v_age = 'adultos' AND p.birthdate IS NOT NULL AND age(current_date, p.birthdate) >= interval '18 years' AND age(current_date, p.birthdate) < interval '60 years')
        OR (v_age = 'adulto_mayor' AND p.birthdate IS NOT NULL AND age(current_date, p.birthdate) >= interval '60 years')
      )
      AND (
        v_tel IN ('', 'todos')
        OR (v_tel = 'si' AND p.dispositivos_caseros IS NOT NULL AND jsonb_typeof(p.dispositivos_caseros) = 'array' AND jsonb_array_length(p.dispositivos_caseros) > 0)
        OR (v_tel = 'no' AND (p.dispositivos_caseros IS NULL OR jsonb_typeof(p.dispositivos_caseros) <> 'array' OR jsonb_array_length(p.dispositivos_caseros) = 0))
      )
      AND (
        v_ch IN ('', 'todos')
        OR (v_ch = 'con_telefono' AND public.sadi_norm_phone10(p.phone) IS NOT NULL)
        OR (v_ch = 'con_email' AND NULLIF(btrim(coalesce(p.email, '')), '') IS NOT NULL AND p.email LIKE '%@%')
        OR (v_ch = 'sin_email' AND (NULLIF(btrim(coalesce(p.email, '')), '') IS NULL OR p.email NOT LIKE '%@%'))
      )
      AND (
        v_search_norm IS NULL
        OR translate(lower(coalesce(p.name, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
        OR lower(coalesce(p.document, '')) LIKE '%' || v_search_norm || '%'
        OR lower(coalesce(p.phone, '')) LIKE '%' || v_search_norm || '%'
        OR translate(lower(coalesce(p.barrio, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
        OR translate(lower(coalesce(p.comuna, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
        OR translate(lower(coalesce(fg.family_label, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
      )
  )
  SELECT b.*, count(*) OVER() AS total_count
  FROM base b
  ORDER BY b.created_at DESC NULLS LAST, b.name ASC
  LIMIT v_size
  OFFSET v_offset;
END;
$$;

-- 9. Demanda mensual y opciones de filtro: multi-curso (incluye Vacunaciones y RIAMP)
CREATE OR REPLACE FUNCTION public.get_demanda_filter_options(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_cursos text[] DEFAULT NULL::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_all_cursos BOOLEAN := (p_cursos IS NULL OR 'todos' = ANY(p_cursos) OR 'vacunaciones' = ANY(p_cursos));
  v_empty_cursos BOOLEAN := (p_cursos IS NOT NULL AND NOT v_all_cursos AND COALESCE(array_length(p_cursos, 1), 0) = 0);
  v_cache_key TEXT;
  v_cached JSONB;
  v_res JSONB;
  v_total_cohort BIGINT := 0;
  v_conteo_tipo JSONB := '{"Activo":0,"Nuevo":0,"Inactivo":0}'::jsonb;
  v_comunas JSONB := '[]'::jsonb;
  v_barrios_map JSONB := '{}'::jsonb;
  v_cps JSONB := '[]'::jsonb;
  v_corrs JSONB := '[]'::jsonb;
  v_veredas JSONB := '[]'::jsonb;
  v_veredas_por_corr JSONB := '{}'::jsonb;
  v_cps_por_corr JSONB := '{}'::jsonb;
BEGIN
  v_cache_key := 'dem_opts_v3:' || COALESCE(p_hospital_id::text, 'ALL') || ':' ||
    CASE WHEN v_all_cursos THEN 'ALL' ELSE COALESCE(array_to_string(ARRAY(SELECT unnest(p_cursos) ORDER BY 1), ','), 'EMPTY') END;

  SELECT payload INTO v_cached FROM public.cronograma_summary_cache WHERE cache_key = v_cache_key;
  IF v_cached IS NOT NULL THEN
    RETURN v_cached;
  END IF;

  IF v_empty_cursos THEN
    RETURN jsonb_build_object(
      'total_cohort', 0,
      'conteo_por_tipo', v_conteo_tipo,
      'comunas', '[]'::jsonb,
      'barrios_por_comuna', '{}'::jsonb,
      'centros_poblados', '[]'::jsonb,
      'corregimientos', '[]'::jsonb,
      'veredas', '[]'::jsonb,
      'veredas_por_corregimiento', '{}'::jsonb,
      'centros_poblados_por_corregimiento', '{}'::jsonb
    );
  END IF;

  SELECT
    count(*)::BIGINT,
    jsonb_build_object(
      'Activo', count(*) FILTER (WHERE COALESCE(p.tipo_usuario, 'Activo') = 'Activo'),
      'Nuevo', count(*) FILTER (WHERE p.tipo_usuario = 'Nuevo'),
      'Inactivo', count(*) FILTER (WHERE p.tipo_usuario = 'Inactivo')
    )
  INTO v_total_cohort, v_conteo_tipo
  FROM public.patients p
  WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_cursos));

  WITH urban AS (
    SELECT p.comuna, p.barrio
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_cursos))
      AND COALESCE(p.zona, 'Urbana') = 'Urbana'
      AND p.comuna IS NOT NULL AND p.comuna <> ''
    GROUP BY p.comuna, p.barrio
  ),
  barrios_grouped AS (
    SELECT comuna, jsonb_agg(barrio ORDER BY barrio) AS barrios
    FROM urban
    WHERE barrio IS NOT NULL AND barrio <> ''
    GROUP BY comuna
  )
  SELECT
    COALESCE((SELECT jsonb_agg(DISTINCT comuna ORDER BY comuna) FROM urban), '[]'::jsonb),
    COALESCE((SELECT jsonb_object_agg(comuna, barrios) FROM barrios_grouped), '{}'::jsonb)
  INTO v_comunas, v_barrios_map;

  WITH rural AS (
    SELECT
      NULLIF(trim(p.corregimiento), '') AS corr,
      NULLIF(trim(p.vereda), '') AS ver,
      NULLIF(trim(p.centro_poblado), '') AS cp
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_cursos))
      AND p.zona = 'Rural'
    GROUP BY 1, 2, 3
  ),
  v_by_c AS (
    SELECT corr, jsonb_agg(DISTINCT ver ORDER BY ver) AS arr FROM rural WHERE corr IS NOT NULL AND ver IS NOT NULL GROUP BY corr
  ),
  cp_by_c AS (
    SELECT corr, jsonb_agg(DISTINCT cp ORDER BY cp) AS arr FROM rural WHERE corr IS NOT NULL AND cp IS NOT NULL GROUP BY corr
  )
  SELECT
    COALESCE((SELECT jsonb_agg(DISTINCT cp ORDER BY cp) FROM rural WHERE cp IS NOT NULL), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(DISTINCT corr ORDER BY corr) FROM rural WHERE corr IS NOT NULL), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(DISTINCT ver ORDER BY ver) FROM rural WHERE ver IS NOT NULL), '[]'::jsonb),
    COALESCE((SELECT jsonb_object_agg(corr, arr) FROM v_by_c), '{}'::jsonb),
    COALESCE((SELECT jsonb_object_agg(corr, arr) FROM cp_by_c), '{}'::jsonb)
  INTO v_cps, v_corrs, v_veredas, v_veredas_por_corr, v_cps_por_corr;

  v_res := jsonb_build_object(
    'total_cohort', v_total_cohort,
    'conteo_por_tipo', v_conteo_tipo,
    'comunas', v_comunas,
    'barrios_por_comuna', v_barrios_map,
    'centros_poblados', v_cps,
    'corregimientos', v_corrs,
    'veredas', v_veredas,
    'veredas_por_corregimiento', v_veredas_por_corr,
    'centros_poblados_por_corregimiento', v_cps_por_corr
  );

  INSERT INTO public.cronograma_summary_cache (cache_key, payload, updated_at)
  VALUES (v_cache_key, v_res, NOW())
  ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW();

  RETURN v_res;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_demanda_monthly_page(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_cursos text[] DEFAULT NULL::text[],
  p_zona text DEFAULT 'todas'::text,
  p_comuna text DEFAULT 'todas'::text,
  p_barrio text DEFAULT 'todos'::text,
  p_centro_poblado text DEFAULT 'todos'::text,
  p_corregimiento text DEFAULT 'todos'::text,
  p_vereda text DEFAULT 'todos'::text,
  p_grupo_riesgo text DEFAULT 'todos'::text,
  p_tipo_usuario text DEFAULT 'todos'::text,
  p_search text DEFAULT NULL::text,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_all_cursos BOOLEAN := (p_cursos IS NULL OR 'todos' = ANY(p_cursos) OR 'vacunaciones' = ANY(p_cursos));
  v_empty_cursos BOOLEAN := (p_cursos IS NOT NULL AND NOT v_all_cursos AND COALESCE(array_length(p_cursos, 1), 0) = 0);
  v_search TEXT := NULLIF(trim(COALESCE(p_search, '')), '');
  v_riesgo_txt TEXT := NULLIF(trim(COALESCE(p_grupo_riesgo, '')), '');
  v_riesgo_id INT := NULL;
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_page_size, 25), 500));
  v_offset INT := (GREATEST(1, COALESCE(p_page, 1)) - 1) * v_limit;
  v_filtered_count BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_empty_cursos THEN
    RETURN jsonb_build_object('filtered_count', 0, 'rows', '[]'::jsonb);
  END IF;

  IF v_riesgo_txt IS NOT NULL AND lower(v_riesgo_txt) NOT IN ('todos', 'todas') THEN
    v_riesgo_id := COALESCE(
      NULLIF(substring(v_riesgo_txt FROM '^\s*([0-9]+)\.'), '')::INT,
      NULLIF(public.classify_riesgo_id_3280(v_riesgo_txt, NULL), 0)
    );
  END IF;

  SELECT count(*)::BIGINT
  INTO v_filtered_count
  FROM public.patients p
  WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_cursos))
    AND (p_zona IS NULL OR lower(p_zona) IN ('todas', 'todos', '') OR COALESCE(p.zona, 'Urbana') = p_zona)
    AND (p_comuna IS NULL OR lower(p_comuna) IN ('todas', 'todos', '') OR p.comuna = p_comuna)
    AND (p_barrio IS NULL OR lower(p_barrio) IN ('todas', 'todos', '') OR p.barrio = p_barrio)
    AND (p_centro_poblado IS NULL OR lower(p_centro_poblado) IN ('todas', 'todos', '') OR p.centro_poblado = p_centro_poblado)
    AND (p_corregimiento IS NULL OR lower(p_corregimiento) IN ('todas', 'todos', '') OR p.corregimiento = p_corregimiento)
    AND (p_vereda IS NULL OR lower(p_vereda) IN ('todas', 'todos', '') OR p.vereda = p_vereda)
    AND (
      v_riesgo_txt IS NULL OR lower(v_riesgo_txt) IN ('todos', 'todas', '')
      OR (v_riesgo_id IS NOT NULL AND v_riesgo_id = ANY(public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program)))
      OR (v_riesgo_id IS NULL AND (
          lower(COALESCE(p.grupo_riesgo, '')) ILIKE '%' || lower(v_riesgo_txt) || '%'
          OR EXISTS (SELECT 1 FROM unnest(COALESCE(p.grupos_riesgo, '{}'::text[])) g WHERE lower(g) ILIKE '%' || lower(v_riesgo_txt) || '%')
      ))
    )
    AND (p_tipo_usuario IS NULL OR lower(p_tipo_usuario) IN ('todos', 'todas', '') OR COALESCE(p.tipo_usuario, 'Activo') = p_tipo_usuario)
    AND (
      v_search IS NULL
      OR p.name ILIKE '%' || v_search || '%'
      OR p.document ILIKE '%' || v_search || '%'
      OR p.phone ILIKE '%' || v_search || '%'
      OR p.historia_clinica_num ILIKE '%' || v_search || '%'
    );

  WITH paged AS (
    SELECT
      p.patient_id, p.name, p.document, COALESCE(p.tipo_documento, 'CC') AS tipo_documento,
      p.historia_clinica_num, p.phone, p.email, p.birthdate, p.sex, p.program,
      COALESCE(p.curso_vida, 'adultez') AS curso_vida,
      p.grupo_riesgo,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      COALESCE(p.zona, 'Urbana') AS zona,
      p.comuna, p.barrio, p.centro_poblado, p.corregimiento, p.vereda,
      COALESCE(p.tipo_usuario, 'Activo') AS tipo_usuario,
      p.total_visitas_hospital, p.fecha_ingreso_hospital, p.ultima_visita_hospital,
      p.doctor_id,
      public.get_patient_priority_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo) AS prioridad_llamada,
      LEAST(GREATEST(COALESCE(EXTRACT(DAY FROM p.birthdate)::INT, 1), 1), 28) AS day_num
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_cursos))
      AND (p_zona IS NULL OR lower(p_zona) IN ('todas', 'todos', '') OR COALESCE(p.zona, 'Urbana') = p_zona)
      AND (p_comuna IS NULL OR lower(p_comuna) IN ('todas', 'todos', '') OR p.comuna = p_comuna)
      AND (p_barrio IS NULL OR lower(p_barrio) IN ('todas', 'todos', '') OR p.barrio = p_barrio)
      AND (p_centro_poblado IS NULL OR lower(p_centro_poblado) IN ('todas', 'todos', '') OR p.centro_poblado = p_centro_poblado)
      AND (p_corregimiento IS NULL OR lower(p_corregimiento) IN ('todas', 'todos', '') OR p.corregimiento = p_corregimiento)
      AND (p_vereda IS NULL OR lower(p_vereda) IN ('todas', 'todos', '') OR p.vereda = p_vereda)
      AND (
        v_riesgo_txt IS NULL OR lower(v_riesgo_txt) IN ('todos', 'todas', '')
        OR (v_riesgo_id IS NOT NULL AND v_riesgo_id = ANY(public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program)))
        OR (v_riesgo_id IS NULL AND (
            lower(COALESCE(p.grupo_riesgo, '')) ILIKE '%' || lower(v_riesgo_txt) || '%'
            OR EXISTS (SELECT 1 FROM unnest(COALESCE(p.grupos_riesgo, '{}'::text[])) g WHERE lower(g) ILIKE '%' || lower(v_riesgo_txt) || '%')
        ))
      )
      AND (p_tipo_usuario IS NULL OR lower(p_tipo_usuario) IN ('todos', 'todas', '') OR COALESCE(p.tipo_usuario, 'Activo') = p_tipo_usuario)
      AND (
        v_search IS NULL
        OR p.name ILIKE '%' || v_search || '%'
        OR p.document ILIKE '%' || v_search || '%'
        OR p.phone ILIKE '%' || v_search || '%'
        OR p.historia_clinica_num ILIKE '%' || v_search || '%'
      )
    ORDER BY (LEAST(GREATEST(COALESCE(EXTRACT(DAY FROM p.birthdate)::INT, 1), 1), 28)) ASC, p.patient_id ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT COALESCE(jsonb_agg(row_to_json(pg)), '[]'::jsonb)
  INTO v_rows
  FROM paged pg;

  RETURN jsonb_build_object(
    'filtered_count', v_filtered_count,
    'rows', v_rows
  );
END;
$function$;

-- 10. Cronograma Res. 3280: añade H (Vacunaciones PAI · SMS y Correo) y G (RIAMP multi-curso junto a edad A-F)
CREATE OR REPLACE FUNCTION public.get_cronograma_res3280_summary(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_doctor_cursos text[] DEFAULT NULL::text[],
  p_year integer DEFAULT 2026
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_year INT := COALESCE(p_year, 2026);
  v_daily_cap INT := 500;
  v_all_cursos BOOLEAN := (p_doctor_cursos IS NULL OR 'todos' = ANY(p_doctor_cursos) OR 'vacunaciones' = ANY(p_doctor_cursos));
  v_empty_cursos BOOLEAN := (p_doctor_cursos IS NOT NULL AND NOT v_all_cursos AND COALESCE(array_length(p_doctor_cursos, 1), 0) = 0);
  v_cache_key TEXT;
  v_cached JSONB;
  v_result JSONB;
  v_total_censo BIGINT := 0;
  v_total_eligible BIGINT := 0;
  v_no_risk_count BIGINT := 0;
  v_censo_by_curso JSONB := '{}'::jsonb;
  v_censo_by_riesgo JSONB := '{}'::jsonb;
  v_cursos_matrix JSONB := '{}'::jsonb;
  v_riesgos_matrix JSONB := '{}'::jsonb;
  v_priority_matrix JSONB := '{}'::jsonb;
  v_daily_breakdown JSONB := '{}'::jsonb;
  v_holidays JSONB := '[]'::jsonb;
BEGIN
  v_cache_key := 'crono_v3:' || COALESCE(p_hospital_id::text, 'ALL') || ':' || v_year::text || ':' ||
    CASE WHEN v_all_cursos THEN 'ALL' ELSE COALESCE(array_to_string(ARRAY(SELECT unnest(p_doctor_cursos) ORDER BY 1), ','), 'EMPTY') END;

  SELECT payload INTO v_cached
  FROM public.cronograma_summary_cache
  WHERE cache_key = v_cache_key;

  IF v_cached IS NOT NULL THEN
    RETURN v_cached;
  END IF;

  SELECT COALESCE(jsonb_agg(to_char(d::date, 'YYYY-MM-DD') ORDER BY d::date), '[]'::jsonb)
  INTO v_holidays
  FROM generate_series(make_date(v_year, 1, 1), make_date(v_year, 12, 31), INTERVAL '1 day') AS d
  WHERE public.is_colombia_holiday(d::date);

  IF v_empty_cursos THEN
    RETURN jsonb_build_object(
      'year', v_year, 'daily_cap', v_daily_cap,
      'total_patients', 0, 'total_eligible_year', 0, 'no_risk_count', 0,
      'censo_by_curso', '{}'::jsonb, 'censo_by_riesgo', '{}'::jsonb,
      'cursos_matrix', '{}'::jsonb, 'riesgos_matrix', '{}'::jsonb,
      'priority_matrix', '{}'::jsonb, 'daily_breakdown', '{}'::jsonb,
      'holidays', v_holidays
    );
  END IF;

  WITH month_wd AS MATERIALIZED (
    SELECT m AS mnum,
           public.get_month_workdays_3280(v_year, m) AS wdays,
           GREATEST(1, COALESCE(array_length(public.get_month_workdays_3280(v_year, m), 1), 1)) AS wlen
    FROM generate_series(1, 12) AS m
  ),
  scoped AS MATERIALIZED (
    SELECT
      p.patient_id,
      CASE p.curso_vida
        WHEN 'primera_infancia' THEN 'A'
        WHEN 'infancia' THEN 'B'
        WHEN 'adolescencia' THEN 'C'
        WHEN 'juventud' THEN 'D'
        WHEN 'adultez' THEN 'E'
        WHEN 'vejez' THEN 'F'
        ELSE 'E'
      END AS ccode,
      public.is_patient_riamp_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program) AS is_riamp,
      (
        CASE WHEN p.grupos_riesgo IS NOT NULL AND cardinality(p.grupos_riesgo) > 0 THEN
          (CASE WHEN 'Población Materno-Perinatal' = ANY(p.grupos_riesgo) THEN 1 ELSE 0 END)
          | (CASE WHEN 'Riesgo Cardiovascular, Metabólico y Renal' = ANY(p.grupos_riesgo) THEN 2 ELSE 0 END)
          | (CASE WHEN 'Cáncer (Detección temprana y seguimiento)' = ANY(p.grupos_riesgo) OR 'Cáncer' = ANY(p.grupos_riesgo) THEN 4 ELSE 0 END)
          | (CASE WHEN 'Enfermedades Respiratorias Crónicas' = ANY(p.grupos_riesgo) THEN 8 ELSE 0 END)
          | (CASE WHEN 'Salud Mental y Sustancias Psicoactivas' = ANY(p.grupos_riesgo) THEN 16 ELSE 0 END)
          | (CASE WHEN 'Enfermedades Infecciosas y Zoonóticas' = ANY(p.grupos_riesgo) THEN 32 ELSE 0 END)
          | (CASE WHEN 'Alteraciones Nutricionales y del Crecimiento' = ANY(p.grupos_riesgo) THEN 64 ELSE 0 END)
          | (CASE WHEN 'Enfermedades Huérfanas y Neurológicas' = ANY(p.grupos_riesgo) THEN 128 ELSE 0 END)
          | (CASE WHEN 'Planificación Familiar' = ANY(p.grupos_riesgo) THEN 256 ELSE 0 END)
          | (CASE WHEN 'Vacunación PAI' = ANY(p.grupos_riesgo) THEN 512 ELSE 0 END)
          | (CASE WHEN 'Salud Oral' = ANY(p.grupos_riesgo) THEN 1024 ELSE 0 END)
        ELSE 0 END
      ) AS rmask,
      COALESCE(EXTRACT(MONTH FROM p.birthdate)::INT, 1) AS mnum,
      p.birthdate,
      p.sex
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_doctor_cursos))
  ),
  scoped_dated AS MATERIALIZED (
    SELECT
      s.*,
      mw.wdays[(abs(hashtext(s.patient_id::text)) % mw.wlen) + 1] AS assigned_date
    FROM scoped s
    JOIN month_wd mw ON mw.mnum = s.mnum
  ),
  elig AS MATERIALIZED (
    SELECT
      s.ccode,
      s.is_riamp,
      s.rmask,
      s.mnum,
      CASE
        WHEN s.is_riamp OR (s.rmask & 1) <> 0 THEN 1
        WHEN (s.rmask & 4) <> 0 THEN 2
        WHEN s.ccode = 'A' AND s.rmask <> 0 THEN 3
        WHEN s.rmask <> 0 THEN 4
        ELSE 5
      END AS prio,
      s.assigned_date
    FROM scoped_dated s
    WHERE s.ccode IN ('A','B','C')
       OR s.is_riamp
       OR s.rmask <> 0
       OR (
         s.birthdate IS NOT NULL AND (
           (s.ccode = 'D' AND (
             GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) IN (20, 26)
             OR (upper(left(coalesce(s.sex, ''), 1)) = 'F' AND GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) IN (25, 28))
           ))
           OR (s.ccode = 'E' AND (
             GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) IN (29, 34, 39, 44, 49, 52, 55, 58)
             OR (GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) >= 50 AND GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) % 2 = 0)
           ))
           OR (s.ccode = 'F' AND GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) >= 60 AND ((GREATEST(0, v_year - EXTRACT(YEAR FROM s.birthdate)::INT) - 60) % 3 = 0))
         )
       )
  ),
  censo_c AS (
    SELECT ccode, count(*)::BIGINT AS cnt FROM scoped GROUP BY ccode
    UNION ALL
    SELECT 'G'::text, count(*) FILTER (WHERE is_riamp)::BIGINT FROM scoped
    UNION ALL
    SELECT 'H'::text, count(*)::BIGINT FROM scoped
  ),
  censo_r_row AS (
    SELECT
      count(*) FILTER (WHERE is_riamp OR (rmask & 1) <> 0)::BIGINT AS r1,
      count(*) FILTER (WHERE (rmask & 2) <> 0)::BIGINT AS r2,
      count(*) FILTER (WHERE (rmask & 4) <> 0)::BIGINT AS r3,
      count(*) FILTER (WHERE (rmask & 8) <> 0)::BIGINT AS r4,
      count(*) FILTER (WHERE (rmask & 16) <> 0)::BIGINT AS r5,
      count(*) FILTER (WHERE (rmask & 32) <> 0)::BIGINT AS r6,
      count(*) FILTER (WHERE (rmask & 64) <> 0)::BIGINT AS r7,
      count(*) FILTER (WHERE (rmask & 128) <> 0)::BIGINT AS r8,
      count(*) FILTER (WHERE (rmask & 256) <> 0)::BIGINT AS r9,
      count(*) FILTER (WHERE (rmask & 512) <> 0)::BIGINT AS r10,
      count(*) FILTER (WHERE (rmask & 1024) <> 0)::BIGINT AS r11
    FROM scoped
  ),
  c_month AS (
    SELECT ccode, mnum, count(*)::BIGINT AS cnt FROM elig GROUP BY ccode, mnum
    UNION ALL
    SELECT 'G'::text AS ccode, mnum, count(*)::BIGINT AS cnt FROM elig WHERE is_riamp GROUP BY mnum
    UNION ALL
    SELECT 'H'::text AS ccode, mnum, count(*)::BIGINT AS cnt FROM scoped_dated GROUP BY mnum
  ),
  r_month_wide AS (
    SELECT
      mnum,
      count(*) FILTER (WHERE is_riamp OR (rmask & 1) <> 0)::BIGINT AS r1,
      count(*) FILTER (WHERE (rmask & 2) <> 0)::BIGINT AS r2,
      count(*) FILTER (WHERE (rmask & 4) <> 0)::BIGINT AS r3,
      count(*) FILTER (WHERE (rmask & 8) <> 0)::BIGINT AS r4,
      count(*) FILTER (WHERE (rmask & 16) <> 0)::BIGINT AS r5,
      count(*) FILTER (WHERE (rmask & 32) <> 0)::BIGINT AS r6,
      count(*) FILTER (WHERE (rmask & 64) <> 0)::BIGINT AS r7,
      count(*) FILTER (WHERE (rmask & 128) <> 0)::BIGINT AS r8,
      count(*) FILTER (WHERE (rmask & 256) <> 0)::BIGINT AS r9,
      count(*) FILTER (WHERE (rmask & 512) <> 0)::BIGINT AS r10,
      count(*) FILTER (WHERE (rmask & 1024) <> 0)::BIGINT AS r11
    FROM elig
    GROUP BY mnum
  ),
  p_month AS (
    SELECT prio, mnum, count(*)::BIGINT AS cnt FROM elig GROUP BY prio, mnum
  ),
  day_vac AS (
    SELECT assigned_date, count(*)::INT AS vac_cnt
    FROM scoped_dated
    GROUP BY assigned_date
  ),
  day_elig AS (
    SELECT
      assigned_date,
      count(*)::INT AS total_cnt,
      count(*) FILTER (WHERE ccode='A')::INT AS c_a,
      count(*) FILTER (WHERE ccode='B')::INT AS c_b,
      count(*) FILTER (WHERE ccode='C')::INT AS c_c,
      count(*) FILTER (WHERE ccode='D')::INT AS c_d,
      count(*) FILTER (WHERE ccode='E')::INT AS c_e,
      count(*) FILTER (WHERE ccode='F')::INT AS c_f,
      count(*) FILTER (WHERE is_riamp)::INT AS c_g,
      count(*) FILTER (WHERE is_riamp OR (rmask & 1) <> 0)::INT AS r1,
      count(*) FILTER (WHERE (rmask & 2) <> 0)::INT AS r2,
      count(*) FILTER (WHERE (rmask & 4) <> 0)::INT AS r3,
      count(*) FILTER (WHERE (rmask & 8) <> 0)::INT AS r4,
      count(*) FILTER (WHERE (rmask & 16) <> 0)::INT AS r5,
      count(*) FILTER (WHERE (rmask & 32) <> 0)::INT AS r6,
      count(*) FILTER (WHERE (rmask & 64) <> 0)::INT AS r7,
      count(*) FILTER (WHERE (rmask & 128) <> 0)::INT AS r8,
      count(*) FILTER (WHERE (rmask & 256) <> 0)::INT AS r9,
      count(*) FILTER (WHERE (rmask & 512) <> 0)::INT AS r10,
      count(*) FILTER (WHERE (rmask & 1024) <> 0)::INT AS r11,
      count(*) FILTER (WHERE prio=1)::INT AS p1,
      count(*) FILTER (WHERE prio=2)::INT AS p2,
      count(*) FILTER (WHERE prio=3)::INT AS p3,
      count(*) FILTER (WHERE prio=4)::INT AS p4,
      count(*) FILTER (WHERE prio=5)::INT AS p5
    FROM elig
    GROUP BY assigned_date
  ),
  day_agg AS (
    SELECT
      dv.assigned_date,
      jsonb_build_object(
        'total', COALESCE(de.total_cnt, 0),
        'llamadas', LEAST(COALESCE(de.total_cnt, 0), v_daily_cap),
        'sms', GREATEST(0, COALESCE(de.total_cnt, 0) - v_daily_cap),
        'vacunaciones_sms_email', dv.vac_cnt,
        'cursos', jsonb_strip_nulls(jsonb_build_object(
          'A', NULLIF(COALESCE(de.c_a, 0), 0),
          'B', NULLIF(COALESCE(de.c_b, 0), 0),
          'C', NULLIF(COALESCE(de.c_c, 0), 0),
          'D', NULLIF(COALESCE(de.c_d, 0), 0),
          'E', NULLIF(COALESCE(de.c_e, 0), 0),
          'F', NULLIF(COALESCE(de.c_f, 0), 0),
          'G', NULLIF(COALESCE(de.c_g, 0), 0),
          'H', NULLIF(dv.vac_cnt, 0)
        )),
        'riesgos', jsonb_strip_nulls(jsonb_build_object(
          '1', NULLIF(COALESCE(de.r1, 0), 0),
          '2', NULLIF(COALESCE(de.r2, 0), 0),
          '3', NULLIF(COALESCE(de.r3, 0), 0),
          '4', NULLIF(COALESCE(de.r4, 0), 0),
          '5', NULLIF(COALESCE(de.r5, 0), 0),
          '6', NULLIF(COALESCE(de.r6, 0), 0),
          '7', NULLIF(COALESCE(de.r7, 0), 0),
          '8', NULLIF(COALESCE(de.r8, 0), 0),
          '9', NULLIF(COALESCE(de.r9, 0), 0),
          '10', NULLIF(COALESCE(de.r10, 0), 0),
          '11', NULLIF(COALESCE(de.r11, 0), 0)
        )),
        'priorities', jsonb_strip_nulls(jsonb_build_object(
          '1', NULLIF(COALESCE(de.p1, 0), 0),
          '2', NULLIF(COALESCE(de.p2, 0), 0),
          '3', NULLIF(COALESCE(de.p3, 0), 0),
          '4', NULLIF(COALESCE(de.p4, 0), 0),
          '5', NULLIF(COALESCE(de.p5, 0), 0)
        ))
      ) AS day_obj
    FROM day_vac dv
    LEFT JOIN day_elig de ON de.assigned_date = dv.assigned_date
  )
  SELECT
    (SELECT count(*)::BIGINT FROM scoped),
    (SELECT count(*)::BIGINT FROM elig),
    (SELECT count(*)::BIGINT FROM scoped WHERE rmask = 0 AND NOT is_riamp),
    COALESCE((SELECT jsonb_object_agg(ccode, cnt) FROM censo_c), '{}'::jsonb),
    (SELECT jsonb_build_object(
      '1', r1, '2', r2, '3', r3, '4', r4, '5', r5, '6', r6,
      '7', r7, '8', r8, '9', r9, '10', r10, '11', r11
    ) FROM censo_r_row),
    COALESCE((SELECT jsonb_object_agg(ccode, months_arr) FROM (
      SELECT c.c_val AS ccode, jsonb_agg(COALESCE(cm.cnt, 0) ORDER BY m.m_val) AS months_arr
      FROM unnest(ARRAY['A','B','C','D','E','F','G','H']) AS c(c_val)
      CROSS JOIN generate_series(1, 12) AS m(m_val)
      LEFT JOIN c_month cm ON cm.ccode = c.c_val AND cm.mnum = m.m_val
      GROUP BY c.c_val
    ) x), '{}'::jsonb),
    (SELECT jsonb_build_object(
      '1',  (SELECT jsonb_agg(COALESCE(rw.r1,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '2',  (SELECT jsonb_agg(COALESCE(rw.r2,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '3',  (SELECT jsonb_agg(COALESCE(rw.r3,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '4',  (SELECT jsonb_agg(COALESCE(rw.r4,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '5',  (SELECT jsonb_agg(COALESCE(rw.r5,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '6',  (SELECT jsonb_agg(COALESCE(rw.r6,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '7',  (SELECT jsonb_agg(COALESCE(rw.r7,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '8',  (SELECT jsonb_agg(COALESCE(rw.r8,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '9',  (SELECT jsonb_agg(COALESCE(rw.r9,  0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '10', (SELECT jsonb_agg(COALESCE(rw.r10, 0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val),
      '11', (SELECT jsonb_agg(COALESCE(rw.r11, 0) ORDER BY m.m_val) FROM generate_series(1,12) m(m_val) LEFT JOIN r_month_wide rw ON rw.mnum = m.m_val)
    )),
    COALESCE((SELECT jsonb_object_agg(pkey, months_arr) FROM (
      SELECT pr.p_val::text AS pkey, jsonb_agg(COALESCE(pm.cnt, 0) ORDER BY m.m_val) AS months_arr
      FROM generate_series(1, 5) AS pr(p_val)
      CROSS JOIN generate_series(1, 12) AS m(m_val)
      LEFT JOIN p_month pm ON pm.prio = pr.p_val AND pm.mnum = m.m_val
      GROUP BY pr.p_val
    ) z), '{}'::jsonb),
    COALESCE((SELECT jsonb_object_agg(to_char(assigned_date, 'YYYY-MM-DD'), day_obj) FROM day_agg), '{}'::jsonb)
  INTO
    v_total_censo, v_total_eligible, v_no_risk_count,
    v_censo_by_curso, v_censo_by_riesgo, v_cursos_matrix,
    v_riesgos_matrix, v_priority_matrix, v_daily_breakdown;

  v_result := jsonb_build_object(
    'year', v_year, 'daily_cap', v_daily_cap,
    'total_patients', v_total_censo, 'total_eligible_year', v_total_eligible, 'no_risk_count', v_no_risk_count,
    'censo_by_curso', v_censo_by_curso, 'censo_by_riesgo', v_censo_by_riesgo,
    'cursos_matrix', v_cursos_matrix, 'riesgos_matrix', v_riesgos_matrix,
    'priority_matrix', v_priority_matrix, 'daily_breakdown', v_daily_breakdown,
    'holidays', v_holidays
  );

  INSERT INTO public.cronograma_summary_cache (cache_key, payload, updated_at)
  VALUES (v_cache_key, v_result, NOW())
  ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW();

  RETURN v_result;
END;
$function$;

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
  v_all_cursos BOOLEAN := (p_doctor_cursos IS NULL OR 'todos' = ANY(p_doctor_cursos) OR 'vacunaciones' = ANY(p_doctor_cursos));
  v_empty_cursos BOOLEAN := (p_doctor_cursos IS NOT NULL AND NOT v_all_cursos AND COALESCE(array_length(p_doctor_cursos, 1), 0) = 0);
  v_search TEXT := NULLIF(trim(COALESCE(p_search, '')), '');
  v_search_norm TEXT := NULLIF(trim(regexp_replace(public.sadi_norm_search(COALESCE(p_search, '')), '\s+', ' ', 'g')), '');
  v_search_tokens TEXT[] := CASE WHEN v_search_norm IS NOT NULL THEN regexp_split_to_array(v_search_norm, '\s+') ELSE ARRAY[]::TEXT[] END;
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
  v_is_vac_cohort BOOLEAN := (p_type = 'curso_vida' AND lower(trim(COALESCE(p_item_key, ''))) IN ('h', 'vacunaciones', 'pai'));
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
      FROM (SELECT public.classify_riesgo_id_3280(x, NULL) AS rid FROM unnest(p_cross_items) AS x) s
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
      p.patient_id, p.name, p.document, COALESCE(p.tipo_documento, 'CC') AS tipo_documento,
      p.phone, p.email, p.birthdate,
      CASE WHEN p.birthdate IS NULL THEN NULL ELSE GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) END AS edad,
      p.sex, p.city, p.zona, p.comuna, p.barrio, p.corregimiento, p.vereda, p.centro_poblado,
      p.program,
      COALESCE(p.curso_vida, 'adultez') AS curso_vida,
      p.grupo_riesgo,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      p.doctor_id, p.created_at,
      CASE WHEN v_is_vac_cohort THEN TRUE ELSE public.is_patient_eligible_res3280(p.birthdate, p.sex, p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, v_year) END AS is_eligible_res3280,
      public.get_patient_priority_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo) AS prioridad_llamada
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_doctor_cursos))
      AND (
        NOT v_only_res3280
        OR (
          (v_is_vac_cohort OR public.is_patient_eligible_res3280(p.birthdate, p.sex, p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, v_year))
          AND (p_month IS NULL OR COALESCE(EXTRACT(MONTH FROM p.birthdate)::INT, 1) = p_month)
        )
      )
      AND (
        (p_type = 'curso_vida'
          AND (v_all_primary_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_primary_cursos))
          AND (v_cross_rids IS NULL OR public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program) && v_cross_rids))
        OR
        (p_type <> 'curso_vida'
          AND v_primary_rid = ANY(public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program))
          AND (v_cross_cursos IS NULL OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, v_cross_cursos)))
      )
      AND (v_zona IS NULL OR lower(COALESCE(p.zona, 'Urbana')) = lower(v_zona))
      AND (v_comuna IS NULL OR lower(COALESCE(p.comuna, '')) = lower(v_comuna))
      AND (v_barrio IS NULL OR lower(COALESCE(p.barrio, '')) = lower(v_barrio))
      AND (v_corr IS NULL OR lower(COALESCE(p.corregimiento, '')) = lower(v_corr))
      AND (v_vereda IS NULL OR lower(COALESCE(p.vereda, '')) = lower(v_vereda))
      AND (v_cp IS NULL OR lower(COALESCE(p.centro_poblado, '')) = lower(v_cp))
      AND (
        v_search IS NULL
        OR (length(v_search_digits) >= 3 AND (p.document LIKE '%' || v_search_digits || '%' OR p.phone LIKE '%' || v_search_digits || '%'))
        OR NOT EXISTS (
          SELECT 1 FROM unnest(v_search_tokens) AS tok
          WHERE public.sadi_norm_search(
            COALESCE(p.name, '') || ' ' || COALESCE(p.document, '') || ' ' ||
            COALESCE(p.phone, '') || ' ' || COALESCE(p.email, '') || ' ' ||
            COALESCE(p.barrio, '') || ' ' || COALESCE(p.comuna, '')
          ) NOT LIKE '%' || tok || '%'
        )
      )
  ),
  paged_core AS (
    SELECT m.*
    FROM matched m
    ORDER BY
      CASE WHEN m.created_at >= (now() - interval '30 days') THEN 0 ELSE 1 END ASC,
      m.created_at DESC NULLS LAST, m.prioridad_llamada ASC, m.name ASC, m.patient_id ASC
    LIMIT v_limit OFFSET v_offset
  ),
  paged AS (
    SELECT
      pc.*,
      CASE WHEN v_is_vac_cohort THEN 'Recordatorio Vacunación PAI (SMS y Correo Electrónico)'::text ELSE act.accion END AS accion_3280,
      CASE WHEN v_is_vac_cohort THEN '993120'::text ELSE act.cups END AS cups_3280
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
          pg.created_at DESC NULLS LAST, pg.prioridad_llamada ASC, pg.name ASC, pg.patient_id ASC
      )
      FROM paged pg
    ), '[]'::jsonb)
  INTO v_total, v_rows;

  RETURN jsonb_build_object('total_count', v_total, 'rows', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_cronograma_day_patients_paginated(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_date date DEFAULT CURRENT_DATE,
  p_filter_type text DEFAULT 'all'::text,
  p_item_key text DEFAULT NULL::text,
  p_doctor_cursos text[] DEFAULT NULL::text[],
  p_search text DEFAULT NULL::text,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_year INT := EXTRACT(YEAR FROM p_date)::INT;
  v_month INT := EXTRACT(MONTH FROM p_date)::INT;
  v_wdays DATE[] := public.get_month_workdays_3280(v_year, v_month);
  v_wlen INT := COALESCE(array_length(v_wdays, 1), 0);
  v_day_pos INT := COALESCE(array_position(v_wdays, p_date), 0);
  v_daily_cap INT := 500;
  v_all_cursos BOOLEAN := (p_doctor_cursos IS NULL OR 'todos' = ANY(p_doctor_cursos) OR 'vacunaciones' = ANY(p_doctor_cursos));
  v_empty_cursos BOOLEAN := (p_doctor_cursos IS NOT NULL AND NOT v_all_cursos AND COALESCE(array_length(p_doctor_cursos, 1), 0) = 0);
  v_search TEXT := NULLIF(trim(COALESCE(p_search, '')), '');
  v_limit INT := GREATEST(1, LEAST(COALESCE(p_page_size, 25), 200));
  v_offset INT := (GREATEST(1, COALESCE(p_page, 1)) - 1) * v_limit;
  v_is_vac_filter BOOLEAN := (p_filter_type = 'curso_vida' AND lower(trim(COALESCE(p_item_key, ''))) IN ('h', 'vacunaciones', 'pai'));
  v_filter_cursos TEXT[] := CASE WHEN p_filter_type = 'curso_vida' AND p_item_key IS NOT NULL AND NOT v_is_vac_filter THEN public.code_to_curso_keys_3280(p_item_key) ELSE NULL END;
  v_filter_rid INT := CASE WHEN p_filter_type = 'grupo_riesgo' AND p_item_key IS NOT NULL THEN COALESCE(NULLIF(regexp_replace(p_item_key, '\D', '', 'g'), '')::INT, 0) ELSE 0 END;
  v_day_total_all INT := 0;
  v_filtered_total BIGINT := 0;
  v_prio_counts JSONB := '{}'::jsonb;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_empty_cursos OR v_wlen = 0 OR v_day_pos = 0 THEN
    RETURN jsonb_build_object(
      'date', to_char(p_date, 'YYYY-MM-DD'), 'daily_cap', v_daily_cap,
      'day_total_all', 0, 'llamadas_ia', 0, 'sms_respaldo', 0,
      'total_count', 0, 'priority_counts', '{}'::jsonb, 'rows', '[]'::jsonb
    );
  END IF;

  WITH day_pool AS MATERIALIZED (
    SELECT
      p.patient_id, p.name, p.document, COALESCE(p.tipo_documento, 'CC') AS tipo_documento,
      p.phone, p.email, p.birthdate,
      GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) AS edad,
      p.sex, p.city, p.zona, p.comuna, p.barrio, p.corregimiento, p.vereda, p.centro_poblado,
      p.program,
      COALESCE(p.curso_vida, 'adultez') AS curso_vida,
      public.curso_key_to_code_3280(COALESCE(p.curso_vida, 'adultez')) AS curso_code,
      public.is_patient_riamp_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program) AS is_riamp,
      p.grupo_riesgo,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
      public.patient_riesgo_ids_3280(p.grupos_riesgo, p.grupo_riesgo, p.program) AS riesgo_ids,
      public.get_patient_priority_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo) AS prioridad_llamada
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND (v_all_cursos OR public.patient_matches_cursos_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program, p_doctor_cursos))
      AND COALESCE(EXTRACT(MONTH FROM p.birthdate)::INT, 1) = v_month
      AND ((abs(hashtext(p.patient_id::text)) % v_wlen) + 1) = v_day_pos
      AND (
        v_is_vac_filter
        OR p.curso_vida IN ('primera_infancia', 'infancia', 'adolescencia')
        OR public.is_patient_riamp_3280(p.curso_vida, p.grupos_riesgo, p.grupo_riesgo, p.program)
        OR (p.grupos_riesgo IS NOT NULL AND cardinality(p.grupos_riesgo) > 0)
        OR (
          p.birthdate IS NOT NULL AND (
            (p.curso_vida = 'juventud' AND (
              GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) IN (20, 26)
              OR (upper(left(coalesce(p.sex, ''), 1)) = 'F' AND GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) IN (25, 28))
            ))
            OR (p.curso_vida = 'adultez' AND (
              GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) IN (29, 34, 39, 44, 49, 52, 55, 58)
              OR (GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) >= 50 AND GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) % 2 = 0)
            ))
            OR (p.curso_vida = 'vejez' AND GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) >= 60 AND ((GREATEST(0, v_year - EXTRACT(YEAR FROM p.birthdate)::INT) - 60) % 3 = 0))
          )
        )
      )
  ),
  ranked AS MATERIALIZED (
    SELECT dp.*, row_number() OVER (ORDER BY dp.prioridad_llamada ASC, dp.patient_id ASC) AS global_rank
    FROM day_pool dp
  ),
  filtered AS MATERIALIZED (
    SELECT
      r.*,
      CASE
        WHEN v_is_vac_filter THEN 'SMS y Correo Electrónico (PAI)'
        WHEN r.global_rank <= v_daily_cap THEN 'Llamada IA (Voz)'
        ELSE 'SMS Respaldo (R1-04)'
      END AS canal_asignado,
      CASE
        WHEN v_is_vac_filter THEN 'Recordatorio Vacunación PAI (SMS y Correo Electrónico)'::text
        ELSE act.accion
      END AS accion_3280,
      CASE
        WHEN v_is_vac_filter THEN '993120'::text
        ELSE act.cups
      END AS cups_3280
    FROM ranked r
    CROSS JOIN LATERAL public.get_patient_res3280_action(r.birthdate, r.sex, r.curso_vida, r.grupos_riesgo, r.grupo_riesgo, v_year) AS act
    WHERE (v_filter_cursos IS NULL OR public.patient_matches_cursos_3280(r.curso_vida, r.grupos_riesgo, r.grupo_riesgo, r.program, v_filter_cursos))
      AND (v_filter_rid = 0 OR v_filter_rid = ANY(r.riesgo_ids))
      AND (
        v_search IS NULL
        OR r.name ILIKE '%' || v_search || '%'
        OR r.document ILIKE '%' || v_search || '%'
        OR r.phone ILIKE '%' || v_search || '%'
      )
  ),
  prio_agg AS (
    SELECT COALESCE(jsonb_object_agg(prioridad_llamada::text, cnt), '{}'::jsonb) AS obj
    FROM (SELECT prioridad_llamada, count(*)::INT AS cnt FROM filtered GROUP BY prioridad_llamada) x
  ),
  paged AS (
    SELECT *
    FROM filtered
    ORDER BY prioridad_llamada ASC, global_rank ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT
    (SELECT count(*)::INT FROM ranked),
    (SELECT count(*)::BIGINT FROM filtered),
    (SELECT obj FROM prio_agg),
    COALESCE((SELECT jsonb_agg(row_to_json(pg) ORDER BY pg.prioridad_llamada ASC, pg.global_rank ASC) FROM paged pg), '[]'::jsonb)
  INTO v_day_total_all, v_filtered_total, v_prio_counts, v_rows;

  RETURN jsonb_build_object(
    'date', to_char(p_date, 'YYYY-MM-DD'),
    'daily_cap', v_daily_cap,
    'day_total_all', v_day_total_all,
    'llamadas_ia', CASE WHEN v_is_vac_filter THEN 0 ELSE LEAST(v_day_total_all, v_daily_cap) END,
    'sms_respaldo', CASE WHEN v_is_vac_filter THEN v_day_total_all ELSE GREATEST(0, v_day_total_all - v_daily_cap) END,
    'total_count', v_filtered_total,
    'priority_counts', v_prio_counts,
    'rows', v_rows
  );
END;
$function$;

-- 11. Reportes: incluir G (RIAMP) y H (Vacunaciones = 100% censo) manteniendo total_patients deduplicado
CREATE OR REPLACE FUNCTION public.get_reports_demanda_summary(
  p_hospital_id uuid DEFAULT NULL::uuid,
  p_curso_vida text DEFAULT 'todos'::text,
  p_grupo_riesgo text DEFAULT 'todos'::text,
  p_zona text DEFAULT 'todos'::text,
  p_comuna text DEFAULT 'todos'::text,
  p_barrio text DEFAULT 'todos'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_cache_key TEXT;
  v_cached JSONB;
  v_res JSONB;
  v_curso_upper TEXT := upper(trim(COALESCE(p_curso_vida, 'todos')));
BEGIN
  v_cache_key := 'reports_v4:' || COALESCE(p_hospital_id::text, 'ALL') || ':' ||
    COALESCE(p_curso_vida, 'todos') || ':' || COALESCE(p_grupo_riesgo, 'todos') || ':' ||
    COALESCE(p_zona, 'todos') || ':' || COALESCE(p_comuna, 'todos') || ':' || COALESCE(p_barrio, 'todos');

  SELECT payload INTO v_cached FROM public.cronograma_summary_cache WHERE cache_key = v_cache_key;
  IF v_cached IS NOT NULL THEN
    RETURN v_cached;
  END IF;

  WITH vapi_events AS MATERIALIZED (
    SELECT
      v.id::text AS event_id, 'vapi_agent_sessions'::text AS source_table, v.patient_id,
      'call'::text AS canal,
      COALESCE(v.motivo_llamada, 'Llamada IA Vapi')::text AS motivo,
      COALESCE(v.estado_llamada, CASE WHEN COALESCE(v.deteccion_buzon, FALSE) THEN 'buzon' ELSE 'registrada' END)::text AS resultado,
      (NOT COALESCE(v.deteccion_buzon, FALSE) AND (lower(COALESCE(v.estado_llamada, '')) IN ('completada', 'completed', 'exitosa', 'answered') OR COALESCE(v.duracion_segundos, 0) > 0)) AS efectiva,
      COALESCE(v.duracion_segundos, 0)::INT AS duracion_segundos, v.created_at
    FROM public.vapi_agent_sessions v
    JOIN public.patients p ON p.patient_id = v.patient_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id OR v.hospital_id = p_hospital_id)
  ),
  evidence_events AS MATERIALIZED (
    SELECT
      e.id::text AS event_id, 'ai_contact_evidence'::text AS source_table, e.patient_id,
      CASE
        WHEN lower(COALESCE(e.canal, '')) ~ 'sms' THEN 'sms'
        WHEN lower(COALESCE(e.canal, '')) ~ '(email|mail|correo)' THEN 'email'
        WHEN lower(COALESCE(e.canal, '')) ~ '(what|wpp)' THEN 'whatsapp'
        WHEN lower(COALESCE(e.canal, '')) ~ '(call|llamada|voz|vapi|tel)' THEN 'call'
        ELSE NULL
      END AS canal,
      COALESCE(e.motivo_contacto, 'Contacto IA Res. 3280')::text AS motivo,
      COALESCE(e.resultado_contacto, 'registrado')::text AS resultado,
      (NOT COALESCE(e.deteccion_buzon, FALSE) AND lower(COALESCE(e.resultado_contacto, '')) IN ('contactado_exitoso', 'exitoso', 'completado', 'confirmada', 'entregado')) AS efectiva,
      COALESCE(e.duracion_segundos, 0)::INT AS duracion_segundos, e.created_at
    FROM public.ai_contact_evidence e
    JOIN public.patients p ON p.patient_id = e.patient_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND NOT (
        lower(COALESCE(e.canal, '')) ~ '(call|llamada|voz|vapi|tel)'
        AND EXISTS (SELECT 1 FROM vapi_events ve WHERE ve.patient_id = e.patient_id AND abs(EXTRACT(EPOCH FROM (ve.created_at - e.created_at))) <= 120)
      )
  ),
  sms_events AS MATERIALIZED (
    SELECT
      s.id::text AS event_id, 'openvox_sms_dispatches'::text AS source_table, s.patient_id,
      'sms'::text AS canal, 'SMS OpenVox'::text AS motivo,
      COALESCE(s.status, 'pendiente')::text AS resultado,
      (lower(COALESCE(s.status, '')) IN ('sent', 'delivered', 'enviado', 'entregado')) AS efectiva,
      0::INT AS duracion_segundos, s.created_at
    FROM public.openvox_sms_dispatches s
    JOIN public.patients p ON p.patient_id = s.patient_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id OR s.hospital_id = p_hospital_id)
  ),
  interaction_channel_events AS MATERIALIZED (
    SELECT
      i.id::text AS event_id, 'interactions'::text AS source_table, i.patient_id,
      CASE
        WHEN lower(COALESCE(i.tipo, '')) ~ 'sms' THEN 'sms'
        WHEN lower(COALESCE(i.tipo, '')) ~ '(email|mail|correo)' THEN 'email'
        WHEN lower(COALESCE(i.tipo, '')) ~ '(what|wpp)' THEN 'whatsapp'
        WHEN lower(COALESCE(i.tipo, '')) ~ '(call|llamada|voz|vapi|tel)' THEN 'call'
        ELSE NULL
      END AS canal,
      COALESCE(i.asunto, i.tipo, 'Comunicación')::text AS motivo,
      COALESCE(i.estado, 'registrado')::text AS resultado,
      (lower(COALESCE(i.estado, '')) NOT IN ('fallido', 'failed', 'error', 'rechazado', 'no_contesta')) AS efectiva,
      0::INT AS duracion_segundos, i.created_at
    FROM public.interactions i
    JOIN public.patients p ON p.patient_id = i.patient_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND lower(COALESCE(i.tipo, '')) ~ '(sms|email|mail|correo|what|wpp|call|llamada|voz|vapi|tel)'
  ),
  patient_events AS MATERIALIZED (
    SELECT * FROM vapi_events WHERE canal IS NOT NULL
    UNION ALL SELECT * FROM evidence_events WHERE canal IS NOT NULL
    UNION ALL SELECT * FROM sms_events WHERE canal IS NOT NULL
    UNION ALL SELECT * FROM interaction_channel_events WHERE canal IS NOT NULL
  ),
  patient_events_agg AS MATERIALIZED (
    SELECT
      pe.patient_id,
      count(*) FILTER (WHERE pe.canal = 'sms' AND (pe.source_table <> 'openvox_sms_dispatches' OR pe.efectiva))::BIGINT AS ev_sms,
      count(*) FILTER (WHERE pe.canal = 'email')::BIGINT AS ev_email,
      count(*) FILTER (WHERE pe.canal = 'call')::BIGINT AS ev_call,
      count(*) FILTER (WHERE pe.canal = 'whatsapp')::BIGINT AS ev_whatsapp
    FROM patient_events pe
    GROUP BY pe.patient_id
  ),
  event_deltas AS MATERIALIZED (
    SELECT
      COALESCE(p.curso_vida, 'adultez') AS raw_curso,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS raw_riesgos,
      COALESCE(p.grupo_riesgo, '') AS raw_riesgo,
      COALESCE(p.program, '') AS raw_program,
      CASE WHEN lower(COALESCE(p.zona, '')) LIKE 'rural%' THEN 'Rural' WHEN lower(COALESCE(p.zona, '')) LIKE 'urban%' THEN 'Urbana' ELSE '' END AS zona_norm,
      trim(COALESCE(NULLIF(p.comuna, ''), p.corregimiento, '')) AS comuna_lbl,
      trim(COALESCE(NULLIF(p.barrio, ''), p.vereda, '')) AS barrio_lbl,
      0::BIGINT AS cnt,
      GREATEST(pea.ev_sms - COALESCE((p.conteo_canales->>'sms')::INT, 0), 0)::BIGINT AS stored_sms,
      GREATEST(pea.ev_email - COALESCE((p.conteo_canales->>'email')::INT, 0), 0)::BIGINT AS stored_email,
      GREATEST(pea.ev_call - COALESCE((p.conteo_canales->>'call')::INT, 0), 0)::BIGINT AS stored_call,
      GREATEST(pea.ev_whatsapp - COALESCE((p.conteo_canales->>'whatsapp')::INT, 0), 0)::BIGINT AS stored_whatsapp
    FROM patient_events_agg pea
    JOIN public.patients p ON p.patient_id = pea.patient_id
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
  ),
  grouped AS MATERIALIZED (
    SELECT
      COALESCE(p.curso_vida, 'adultez') AS raw_curso,
      COALESCE(p.grupos_riesgo, '{}'::text[]) AS raw_riesgos,
      COALESCE(p.grupo_riesgo, '') AS raw_riesgo,
      COALESCE(p.program, '') AS raw_program,
      CASE WHEN lower(COALESCE(p.zona, '')) LIKE 'rural%' THEN 'Rural' WHEN lower(COALESCE(p.zona, '')) LIKE 'urban%' THEN 'Urbana' ELSE '' END AS zona_norm,
      trim(COALESCE(NULLIF(p.comuna, ''), p.corregimiento, '')) AS comuna_lbl,
      trim(COALESCE(NULLIF(p.barrio, ''), p.vereda, '')) AS barrio_lbl,
      count(*)::BIGINT AS cnt,
      COALESCE(sum(CASE WHEN p.conteo_canales IS NOT NULL THEN COALESCE((p.conteo_canales->>'sms')::INT, 0) ELSE 0 END), 0)::BIGINT AS stored_sms,
      COALESCE(sum(CASE WHEN p.conteo_canales IS NOT NULL THEN COALESCE((p.conteo_canales->>'email')::INT, 0) ELSE 0 END), 0)::BIGINT AS stored_email,
      COALESCE(sum(CASE WHEN p.conteo_canales IS NOT NULL THEN COALESCE((p.conteo_canales->>'call')::INT, 0) ELSE 0 END), 0)::BIGINT AS stored_call,
      COALESCE(sum(CASE WHEN p.conteo_canales IS NOT NULL THEN COALESCE((p.conteo_canales->>'whatsapp')::INT, 0) ELSE 0 END), 0)::BIGINT AS stored_whatsapp
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    GROUP BY 1, 2, 3, 4, 5, 6, 7
  ),
  combined_groups AS (
    SELECT * FROM grouped
    UNION ALL
    SELECT * FROM event_deltas
    WHERE stored_sms > 0 OR stored_email > 0 OR stored_call > 0 OR stored_whatsapp > 0
  ),
  base_pts AS MATERIALIZED (
    SELECT
      public.curso_key_to_code_3280(g.raw_curso) AS curso_code,
      public.is_patient_riamp_3280(g.raw_curso, g.raw_riesgos, g.raw_riesgo, g.raw_program) AS is_riamp,
      public.patient_riesgo_ids_3280(g.raw_riesgos, g.raw_riesgo, g.raw_program) AS riesgo_ids,
      g.zona_norm, g.comuna_lbl, g.barrio_lbl, g.cnt,
      g.stored_sms, g.stored_email, g.stored_call, g.stored_whatsapp
    FROM combined_groups g
  ),
  por_curso AS (
    SELECT curso_code AS id, sum(cnt)::BIGINT AS total_censo, sum(stored_sms)::BIGINT AS sms, sum(stored_email)::BIGINT AS email, sum(stored_call)::BIGINT AS call, sum(stored_whatsapp)::BIGINT AS whatsapp
    FROM base_pts
    GROUP BY curso_code
    UNION ALL
    SELECT 'G'::text AS id, sum(cnt)::BIGINT AS total_censo, sum(stored_sms)::BIGINT AS sms, sum(stored_email)::BIGINT AS email, sum(stored_call)::BIGINT AS call, sum(stored_whatsapp)::BIGINT AS whatsapp
    FROM base_pts
    WHERE is_riamp
    UNION ALL
    SELECT 'H'::text AS id, sum(cnt)::BIGINT AS total_censo, sum(stored_sms)::BIGINT AS sms, sum(stored_email)::BIGINT AS email, 0::BIGINT AS call, 0::BIGINT AS whatsapp
    FROM base_pts
  ),
  por_riesgo AS (
    SELECT rid AS id, sum(bp.cnt)::BIGINT AS total_censo, sum(bp.stored_sms)::BIGINT AS sms, sum(bp.stored_email)::BIGINT AS email, sum(bp.stored_call)::BIGINT AS call, sum(bp.stored_whatsapp)::BIGINT AS whatsapp
    FROM base_pts bp
    CROSS JOIN unnest(bp.riesgo_ids) AS rid
    WHERE rid BETWEEN 1 AND 11
    GROUP BY rid
  ),
  filtered AS (
    SELECT *
    FROM base_pts
    WHERE (
      p_curso_vida IS NULL OR v_curso_upper IN ('TODOS', 'H', 'VACUNACIONES')
      OR (v_curso_upper IN ('G', 'PREVENTIVO_MUJER', 'MATERNO_PERINATAL') AND is_riamp)
      OR curso_code = v_curso_upper
    )
      AND (p_grupo_riesgo IS NULL OR p_grupo_riesgo = 'todos' OR NULLIF(regexp_replace(p_grupo_riesgo, '\D', '', 'g'), '')::INT = ANY(riesgo_ids))
      AND (p_zona IS NULL OR p_zona = 'todos' OR lower(zona_norm) = lower(trim(p_zona)))
      AND (p_comuna IS NULL OR p_comuna = 'todos' OR p_comuna LIKE 'Todas%' OR comuna_lbl = p_comuna)
      AND (p_barrio IS NULL OR p_barrio = 'todos' OR p_barrio LIKE 'Todos%' OR barrio_lbl = p_barrio)
  ),
  comunas_list AS (
    SELECT COALESCE(jsonb_agg(comuna_lbl ORDER BY comuna_lbl), '[]'::jsonb) AS arr
    FROM (SELECT DISTINCT comuna_lbl FROM base_pts WHERE comuna_lbl <> '' LIMIT 300) s
  ),
  barrios_list AS (
    SELECT COALESCE(jsonb_agg(barrio_lbl ORDER BY barrio_lbl), '[]'::jsonb) AS arr
    FROM (SELECT DISTINCT barrio_lbl FROM base_pts WHERE barrio_lbl <> '' LIMIT 500) s
  ),
  campaign_eff AS (
    SELECT COALESCE(sum(COALESCE(entregados, 0)), 0)::BIGINT AS efectivas, COALESCE(sum(COALESCE(fallidos, 0)), 0)::BIGINT AS fallidas
    FROM public.campaigns
    WHERE (p_hospital_id IS NULL OR hospital_id = p_hospital_id)
  ),
  event_eff AS (
    SELECT count(*) FILTER (WHERE efectiva)::BIGINT AS efectivas, count(*) FILTER (WHERE NOT efectiva)::BIGINT AS fallidas
    FROM patient_events
  ),
  total_eff AS (
    SELECT ((SELECT efectivas FROM campaign_eff) + (SELECT efectivas FROM event_eff))::BIGINT AS efectivas,
           ((SELECT fallidas FROM campaign_eff) + (SELECT fallidas FROM event_eff))::BIGINT AS fallidas
  ),
  recent_comms AS (
    SELECT COALESCE(jsonb_agg(row_to_json(rc)), '[]'::jsonb) AS arr
    FROM (
      SELECT
        pe.event_id AS id, pe.source_table, pe.canal, pe.patient_id,
        p.name AS patient_name, p.document AS patient_document, COALESCE(p.tipo_documento, 'CC') AS tipo_documento,
        public.curso_key_to_code_3280(COALESCE(p.curso_vida, 'adultez')) AS curso_code,
        COALESCE(p.curso_vida, 'adultez') AS curso_vida,
        COALESCE(p.grupos_riesgo, '{}'::text[]) AS grupos_riesgo,
        p.grupo_riesgo, COALESCE(p.zona, '') AS zona,
        trim(COALESCE(NULLIF(p.comuna, ''), p.corregimiento, p.city, '')) AS ubicacion,
        pe.motivo, pe.resultado, pe.efectiva, pe.duracion_segundos, pe.created_at
      FROM patient_events pe
      JOIN public.patients p ON p.patient_id = pe.patient_id
      ORDER BY pe.created_at DESC NULLS LAST
      LIMIT 30
    ) rc
  )
  SELECT jsonb_build_object(
    'total_patients', COALESCE((SELECT sum(cnt)::BIGINT FROM base_pts), 0),
    'filtered_patients', COALESCE((SELECT sum(cnt)::BIGINT FROM filtered), 0),
    'por_curso', (SELECT COALESCE(jsonb_agg(row_to_json(c)), '[]'::jsonb) FROM por_curso c),
    'por_riesgo', (SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb) FROM por_riesgo r),
    'comunas', (SELECT arr FROM comunas_list),
    'barrios', (SELECT arr FROM barrios_list),
    'filtered_channels', jsonb_build_object(
      'sms', COALESCE((SELECT sum(stored_sms)::BIGINT FROM filtered), 0),
      'email', COALESCE((SELECT sum(stored_email)::BIGINT FROM filtered), 0),
      'call', CASE WHEN v_curso_upper IN ('H', 'VACUNACIONES') THEN 0 ELSE COALESCE((SELECT sum(stored_call)::BIGINT FROM filtered), 0) END,
      'whatsapp', CASE WHEN v_curso_upper IN ('H', 'VACUNACIONES') THEN 0 ELSE COALESCE((SELECT sum(stored_whatsapp)::BIGINT FROM filtered), 0) END
    ),
    'event_totals', jsonb_build_object('sms', 0, 'email', 0, 'call', 0, 'whatsapp', 0),
    'effectiveness', jsonb_build_object(
      'total', (SELECT efectivas + fallidas FROM total_eff),
      'efectivas', (SELECT efectivas FROM total_eff),
      'fallidas', (SELECT fallidas FROM total_eff),
      'pct_efectivas', (SELECT CASE WHEN (efectivas + fallidas) > 0 THEN round((efectivas::numeric * 100.0) / (efectivas + fallidas), 1) ELSE 0.0 END FROM total_eff),
      'pct_fallidas', (SELECT CASE WHEN (efectivas + fallidas) > 0 THEN round((fallidas::numeric * 100.0) / (efectivas + fallidas), 1) ELSE 0.0 END FROM total_eff)
    ),
    'recent_communications', (SELECT arr FROM recent_comms)
  ) INTO v_res;

  INSERT INTO public.cronograma_summary_cache (cache_key, payload, updated_at)
  VALUES (v_cache_key, v_res, NOW())
  ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW();

  RETURN v_res;
END;
$function$;

-- 12. Limpiar caché del cronograma/reportes para refresco inmediato con los 8 cursos (A-H)
TRUNCATE TABLE public.cronograma_summary_cache;
