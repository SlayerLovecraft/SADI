-- ==============================================================================
-- SADI · GRUPOS FAMILIARES (MISMO TELÉFONO + >=1 APELLIDO COMPARTIDO)
-- + DETECCIÓN AUTOMÁTICA DE ACUDIENTES PARA MENORES DE EDAD
-- + FILTRO AGRUPADO MULTI-FACETA SOBRE 125k+ PACIENTES (< 100 ms)
-- ==============================================================================

-- 1. Funciones auxiliares inmutables para normalización de teléfono, apellidos y DANE
CREATE OR REPLACE FUNCTION public.sadi_norm_phone10(raw_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN raw_phone IS NULL THEN NULL
    ELSE (
      SELECT CASE
        WHEN length(d) < 7 THEN NULL
        WHEN norm IN (
          '0000000000', '1111111111', '2222222222', '3000000000', '3000000031',
          '3111111111', '1234567890', '1234567891', '3123456789', '3001234567',
          '9999999999'
        ) OR norm ~ '^([0-9])\1{6,}$' THEN NULL
        ELSE norm
      END
      FROM (
        SELECT d, CASE WHEN length(d) >= 10 THEN right(d, 10) ELSE d END AS norm
        FROM (SELECT regexp_replace(raw_phone, '[^0-9]', '', 'g') AS d) s0
      ) s1
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.sadi_extract_surnames(raw_name text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT COALESCE((
    SELECT ARRAY(
      SELECT DISTINCT tok
      FROM unnest(
        CASE
          WHEN array_length(vt, 1) >= 4 THEN vt[array_length(vt, 1) - 1 : array_length(vt, 1)]
          WHEN array_length(vt, 1) = 3 THEN vt[2 : 3]
          WHEN array_length(vt, 1) = 2 THEN vt[2 : 2]
          ELSE ARRAY[]::text[]
        END
      ) AS tok
      WHERE length(tok) >= 3
    )
    FROM (
      SELECT ARRAY(
        SELECT t
        FROM unnest(
          regexp_split_to_array(
            btrim(regexp_replace(translate(lower(coalesce(raw_name, '')), 'áéíóúüñàèìòù', 'aeiouunaeiou'), '[^a-z\s]', ' ', 'g')),
            '\s+'
          )
        ) AS t
        WHERE length(t) >= 2
          AND t NOT IN ('none', 'null', 'de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa', 'mc', 'mac')
      ) AS vt
    ) x
  ), ARRAY[]::text[]);
$$;

CREATE OR REPLACE FUNCTION public.sadi_dane_department_name(cod_dept text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE lpad(regexp_replace(coalesce(cod_dept, ''), '[^0-9]', '', 'g'), 2, '0')
    WHEN '05' THEN 'Antioquia'
    WHEN '08' THEN 'Atlántico'
    WHEN '11' THEN 'Bogotá D.C.'
    WHEN '13' THEN 'Bolívar'
    WHEN '15' THEN 'Boyacá'
    WHEN '17' THEN 'Caldas'
    WHEN '18' THEN 'Caquetá'
    WHEN '19' THEN 'Cauca'
    WHEN '20' THEN 'Cesar'
    WHEN '23' THEN 'Córdoba'
    WHEN '25' THEN 'Cundinamarca'
    WHEN '27' THEN 'Chocó'
    WHEN '41' THEN 'Huila'
    WHEN '44' THEN 'La Guajira'
    WHEN '47' THEN 'Magdalena'
    WHEN '50' THEN 'Meta'
    WHEN '52' THEN 'Nariño'
    WHEN '54' THEN 'Norte de Santander'
    WHEN '63' THEN 'Quindío'
    WHEN '66' THEN 'Risaralda'
    WHEN '68' THEN 'Santander'
    WHEN '70' THEN 'Sucre'
    WHEN '73' THEN 'Tolima'
    WHEN '76' THEN 'Valle del Cauca'
    WHEN '81' THEN 'Arauca'
    WHEN '85' THEN 'Casanare'
    WHEN '86' THEN 'Putumayo'
    WHEN '88' THEN 'San Andrés y Providencia'
    WHEN '91' THEN 'Amazonas'
    WHEN '94' THEN 'Guainía'
    WHEN '95' THEN 'Guaviare'
    WHEN '97' THEN 'Vaupés'
    WHEN '99' THEN 'Vichada'
    ELSE NULLIF(btrim(coalesce(cod_dept, '')), '')
  END;
$$;

-- 2. Tablas indexadas de Grupos Familiares e Integrantes (100% en tiempo real)
CREATE TABLE IF NOT EXISTS public.patient_family_groups (
  family_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id UUID NOT NULL REFERENCES public.hospitals(hospital_id) ON DELETE CASCADE,
  phone10 TEXT NOT NULL,
  family_label TEXT NOT NULL,
  shared_surnames TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  member_count INTEGER NOT NULL DEFAULT 0,
  adults_count INTEGER NOT NULL DEFAULT 0,
  minors_count INTEGER NOT NULL DEFAULT 0,
  primary_guardian_patient_id UUID REFERENCES public.patients(patient_id) ON DELETE SET NULL,
  primary_guardian_name TEXT,
  guardian_status TEXT NOT NULL DEFAULT 'solo_adultos'
    CHECK (guardian_status IN ('con_acudiente', 'menor_sin_acudiente', 'solo_adultos')),
  comunas TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  barrios TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  cities TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  departments TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  cursos_vida TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  grupos_riesgo TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, phone10)
);

CREATE TABLE IF NOT EXISTS public.patient_family_members (
  patient_id UUID PRIMARY KEY REFERENCES public.patients(patient_id) ON DELETE CASCADE,
  family_id UUID NOT NULL REFERENCES public.patient_family_groups(family_id) ON DELETE CASCADE,
  hospital_id UUID NOT NULL,
  phone10 TEXT NOT NULL,
  member_role TEXT NOT NULL DEFAULT 'adulto_familiar'
    CHECK (member_role IN ('acudiente_principal', 'adulto_familiar', 'menor_a_cargo')),
  is_minor BOOLEAN NOT NULL DEFAULT false,
  age_years INTEGER,
  matched_surnames TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Índices de alto rendimiento para 125k+ pacientes y filtros agrupados
CREATE INDEX IF NOT EXISTS idx_patients_hosp_phone10
  ON public.patients (hospital_id, public.sadi_norm_phone10(phone))
  WHERE phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_patients_hosp_comuna
  ON public.patients (hospital_id, comuna);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_barrio
  ON public.patients (hospital_id, barrio);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_comuna_barrio
  ON public.patients (hospital_id, comuna, barrio);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_city
  ON public.patients (hospital_id, city);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_dept
  ON public.patients (hospital_id, cod_departamento_dane);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_eps
  ON public.patients (hospital_id, eps);

CREATE INDEX IF NOT EXISTS idx_patients_hosp_zona
  ON public.patients (hospital_id, zona);

CREATE INDEX IF NOT EXISTS idx_family_groups_hosp_status
  ON public.patient_family_groups (hospital_id, guardian_status, member_count DESC);

CREATE INDEX IF NOT EXISTS idx_family_groups_surnames_gin
  ON public.patient_family_groups USING GIN (shared_surnames);

CREATE INDEX IF NOT EXISTS idx_family_groups_comunas_gin
  ON public.patient_family_groups USING GIN (comunas);

CREATE INDEX IF NOT EXISTS idx_family_groups_barrios_gin
  ON public.patient_family_groups USING GIN (barrios);

CREATE INDEX IF NOT EXISTS idx_family_groups_riesgos_gin
  ON public.patient_family_groups USING GIN (grupos_riesgo);

CREATE INDEX IF NOT EXISTS idx_family_members_family_id
  ON public.patient_family_members (family_id);

CREATE INDEX IF NOT EXISTS idx_family_members_hosp_role
  ON public.patient_family_members (hospital_id, member_role);

-- 4. Función incremental ultrarrápida (< 2 ms): recalcula un solo (hospital_id, phone10)
CREATE OR REPLACE FUNCTION public.recompute_family_group_for_phone(
  p_hospital_id uuid,
  p_phone10 text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_family_id uuid;
  v_shared_surnames text[];
  v_label text;
  v_member_count int := 0;
  v_adults_count int := 0;
  v_minors_count int := 0;
  v_guardian_id uuid;
  v_guardian_name text;
  v_guardian_status text;
  v_comunas text[];
  v_barrios text[];
  v_cities text[];
  v_departments text[];
  v_cursos text[];
  v_riesgos text[];
BEGIN
  IF p_hospital_id IS NULL OR p_phone10 IS NULL OR btrim(p_phone10) = '' THEN
    RETURN;
  END IF;

  -- Limpiar grupo anterior de este teléfono antes de recalcular
  DELETE FROM public.patient_family_groups
  WHERE hospital_id = p_hospital_id AND phone10 = p_phone10;

  -- Evaluar candidatos con el mismo teléfono normalizado (máximo 25 para evitar números institucionales)
  WITH cand AS (
    SELECT
      p.patient_id,
      p.name,
      p.birthdate,
      p.curso_vida,
      p.comuna,
      p.barrio,
      p.city,
      public.sadi_dane_department_name(p.cod_departamento_dane) AS dept_name,
      p.grupos_riesgo,
      p.grupo_riesgo,
      CASE
        WHEN p.birthdate IS NOT NULL THEN EXTRACT(YEAR FROM age(current_date, p.birthdate))::int
        ELSE NULL
      END AS age_years,
      CASE
        WHEN p.birthdate IS NOT NULL THEN (age(current_date, p.birthdate) < interval '18 years')
        ELSE lower(coalesce(p.curso_vida, '')) IN ('primera_infancia', 'infancia', 'adolescencia')
      END AS is_minor,
      public.sadi_extract_surnames(p.name) AS surnames
    FROM public.patients p
    WHERE p.hospital_id = p_hospital_id
      AND public.sadi_norm_phone10(p.phone) = p_phone10
  ),
  guard_cnt AS (
    SELECT count(*) AS total_on_phone FROM cand
  ),
  per_surname AS (
    SELECT c.*, s AS surname
    FROM cand c
    CROSS JOIN guard_cnt g
    CROSS JOIN LATERAL unnest(c.surnames) AS s
    WHERE g.total_on_phone BETWEEN 2 AND 25
  ),
  matched_surnames AS (
    SELECT surname, count(DISTINCT patient_id) AS freq
    FROM per_surname
    GROUP BY surname
    HAVING count(DISTINCT patient_id) >= 2
  ),
  qualified_members AS (
    SELECT
      c.patient_id,
      c.name,
      c.age_years,
      c.is_minor,
      c.comuna,
      c.barrio,
      c.city,
      c.dept_name,
      c.curso_vida,
      c.grupos_riesgo,
      c.grupo_riesgo,
      ARRAY_AGG(DISTINCT initcap(ms.surname) ORDER BY initcap(ms.surname)) AS matched_surnames
    FROM per_surname c
    JOIN matched_surnames ms ON ms.surname = c.surname
    GROUP BY c.patient_id, c.name, c.age_years, c.is_minor, c.comuna, c.barrio, c.city, c.dept_name, c.curso_vida, c.grupos_riesgo, c.grupo_riesgo
  )
  SELECT
    count(*)::int,
    count(*) FILTER (WHERE NOT is_minor)::int,
    count(*) FILTER (WHERE is_minor)::int,
    (SELECT ARRAY_AGG(initcap(surname) ORDER BY freq DESC, surname ASC) FROM matched_surnames),
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(comuna), '')), NULL),
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(barrio), '')), NULL),
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(city), '')), NULL),
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(dept_name), '')), NULL),
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(curso_vida), '')), NULL)
  INTO
    v_member_count,
    v_adults_count,
    v_minors_count,
    v_shared_surnames,
    v_comunas,
    v_barrios,
    v_cities,
    v_departments,
    v_cursos
  FROM qualified_members;

  IF coalesce(v_member_count, 0) < 2 OR coalesce(array_length(v_shared_surnames, 1), 0) = 0 THEN
    RETURN;
  END IF;

  -- Calcular riesgos únicos y acudiente principal
  WITH cand AS (
    SELECT
      p.patient_id,
      p.name,
      p.grupos_riesgo,
      p.grupo_riesgo,
      CASE WHEN p.birthdate IS NOT NULL THEN EXTRACT(YEAR FROM age(current_date, p.birthdate))::int ELSE NULL END AS age_years,
      CASE
        WHEN p.birthdate IS NOT NULL THEN (age(current_date, p.birthdate) < interval '18 years')
        ELSE lower(coalesce(p.curso_vida, '')) IN ('primera_infancia', 'infancia', 'adolescencia')
      END AS is_minor,
      public.sadi_extract_surnames(p.name) AS surnames
    FROM public.patients p
    WHERE p.hospital_id = p_hospital_id
      AND public.sadi_norm_phone10(p.phone) = p_phone10
  ),
  per_surname AS (
    SELECT c.*, s AS surname
    FROM cand c
    CROSS JOIN LATERAL unnest(c.surnames) AS s
  ),
  matched_surnames AS (
    SELECT surname FROM per_surname GROUP BY surname HAVING count(DISTINCT patient_id) >= 2
  ),
  qm AS (
    SELECT DISTINCT c.patient_id, c.name, c.age_years, c.is_minor, c.grupos_riesgo, c.grupo_riesgo
    FROM per_surname c
    JOIN matched_surnames ms ON ms.surname = c.surname
  )
  SELECT
    (
      SELECT q.patient_id
      FROM qm q
      WHERE NOT q.is_minor
      ORDER BY
        CASE WHEN q.age_years BETWEEN 20 AND 65 THEN 0 ELSE 1 END ASC,
        abs(coalesce(q.age_years, 38) - 38) ASC,
        q.patient_id ASC
      LIMIT 1
    ),
    (
      SELECT q.name
      FROM qm q
      WHERE NOT q.is_minor
      ORDER BY
        CASE WHEN q.age_years BETWEEN 20 AND 65 THEN 0 ELSE 1 END ASC,
        abs(coalesce(q.age_years, 38) - 38) ASC,
        q.patient_id ASC
      LIMIT 1
    ),
    COALESCE((
      SELECT ARRAY_AGG(DISTINCT r ORDER BY r)
      FROM (
        SELECT unnest(q.grupos_riesgo) AS r FROM qm q WHERE q.grupos_riesgo IS NOT NULL
        UNION
        SELECT q.grupo_riesgo AS r FROM qm q WHERE q.grupo_riesgo IS NOT NULL AND btrim(q.grupo_riesgo) <> ''
      ) t
      WHERE r IS NOT NULL AND btrim(r) <> ''
    ), ARRAY[]::text[])
  INTO v_guardian_id, v_guardian_name, v_riesgos;

  v_label := 'Familia ' || array_to_string(v_shared_surnames[1:2], ' ');
  IF v_minors_count > 0 AND v_adults_count > 0 THEN
    v_guardian_status := 'con_acudiente';
  ELSIF v_minors_count > 0 AND v_adults_count = 0 THEN
    v_guardian_status := 'menor_sin_acudiente';
  ELSE
    v_guardian_status := 'solo_adultos';
  END IF;

  INSERT INTO public.patient_family_groups (
    hospital_id, phone10, family_label, shared_surnames,
    member_count, adults_count, minors_count,
    primary_guardian_patient_id, primary_guardian_name, guardian_status,
    comunas, barrios, cities, departments, cursos_vida, grupos_riesgo, updated_at
  )
  VALUES (
    p_hospital_id, p_phone10, v_label, coalesce(v_shared_surnames, ARRAY[]::text[]),
    v_member_count, v_adults_count, v_minors_count,
    v_guardian_id, v_guardian_name, v_guardian_status,
    coalesce(v_comunas, ARRAY[]::text[]),
    coalesce(v_barrios, ARRAY[]::text[]),
    coalesce(v_cities, ARRAY[]::text[]),
    coalesce(v_departments, ARRAY[]::text[]),
    coalesce(v_cursos, ARRAY[]::text[]),
    coalesce(v_riesgos, ARRAY[]::text[]),
    now()
  )
  RETURNING family_id INTO v_family_id;

  -- Insertar integrantes del grupo
  WITH cand AS (
    SELECT
      p.patient_id,
      CASE WHEN p.birthdate IS NOT NULL THEN EXTRACT(YEAR FROM age(current_date, p.birthdate))::int ELSE NULL END AS age_years,
      CASE
        WHEN p.birthdate IS NOT NULL THEN (age(current_date, p.birthdate) < interval '18 years')
        ELSE lower(coalesce(p.curso_vida, '')) IN ('primera_infancia', 'infancia', 'adolescencia')
      END AS is_minor,
      public.sadi_extract_surnames(p.name) AS surnames
    FROM public.patients p
    WHERE p.hospital_id = p_hospital_id
      AND public.sadi_norm_phone10(p.phone) = p_phone10
  ),
  per_surname AS (
    SELECT c.*, s AS surname
    FROM cand c
    CROSS JOIN LATERAL unnest(c.surnames) AS s
  ),
  matched_surnames AS (
    SELECT surname FROM per_surname GROUP BY surname HAVING count(DISTINCT patient_id) >= 2
  ),
  qm AS (
    SELECT
      c.patient_id,
      c.age_years,
      c.is_minor,
      ARRAY_AGG(DISTINCT initcap(ms.surname) ORDER BY initcap(ms.surname)) AS matched_surnames
    FROM per_surname c
    JOIN matched_surnames ms ON ms.surname = c.surname
    GROUP BY c.patient_id, c.age_years, c.is_minor
  )
  INSERT INTO public.patient_family_members (
    patient_id, family_id, hospital_id, phone10, member_role, is_minor, age_years, matched_surnames, updated_at
  )
  SELECT
    q.patient_id,
    v_family_id,
    p_hospital_id,
    p_phone10,
    CASE
      WHEN q.is_minor THEN 'menor_a_cargo'
      WHEN q.patient_id = v_guardian_id THEN 'acudiente_principal'
      ELSE 'adulto_familiar'
    END,
    q.is_minor,
    q.age_years,
    q.matched_surnames,
    now()
  FROM qm q
  ON CONFLICT (patient_id) DO UPDATE SET
    family_id = EXCLUDED.family_id,
    hospital_id = EXCLUDED.hospital_id,
    phone10 = EXCLUDED.phone10,
    member_role = EXCLUDED.member_role,
    is_minor = EXCLUDED.is_minor,
    age_years = EXCLUDED.age_years,
    matched_surnames = EXCLUDED.matched_surnames,
    updated_at = now();
END;
$$;

-- 5. Reconstrucción masiva O(N) con tablas temporales analizadas (evita Nested Loops en CTEs -> ~4-8s en 125k+)
CREATE OR REPLACE FUNCTION public.rebuild_all_patient_family_groups(p_hospital_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_groups int := 0;
  v_members int := 0;
BEGIN
  IF p_hospital_id IS NOT NULL THEN
    DELETE FROM public.patient_family_groups WHERE hospital_id = p_hospital_id;
  ELSE
    TRUNCATE TABLE public.patient_family_groups CASCADE;
  END IF;

  DROP TABLE IF EXISTS pg_temp._fg_base;
  DROP TABLE IF EXISTS pg_temp._fg_cand;
  DROP TABLE IF EXISTS pg_temp._fg_per_surname;
  DROP TABLE IF EXISTS pg_temp._fg_matched;
  DROP TABLE IF EXISTS pg_temp._fg_qm;
  DROP TABLE IF EXISTS pg_temp._fg_ins_groups;

  -- Paso 1: normalizar teléfonos una sola vez
  CREATE TEMP TABLE _fg_base ON COMMIT DROP AS
  SELECT
    p.patient_id,
    p.hospital_id,
    p.name,
    p.birthdate,
    p.curso_vida,
    p.comuna,
    p.barrio,
    p.city,
    public.sadi_dane_department_name(p.cod_departamento_dane) AS dept_name,
    p.grupos_riesgo,
    p.grupo_riesgo,
    public.sadi_norm_phone10(p.phone) AS phone10,
    CASE WHEN p.birthdate IS NOT NULL THEN EXTRACT(YEAR FROM age(current_date, p.birthdate))::int ELSE NULL END AS age_years,
    CASE
      WHEN p.birthdate IS NOT NULL THEN (age(current_date, p.birthdate) < interval '18 years')
      ELSE lower(coalesce(p.curso_vida, '')) IN ('primera_infancia', 'infancia', 'adolescencia')
    END AS is_minor
  FROM public.patients p
  WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
    AND p.phone IS NOT NULL
    AND length(p.phone) >= 7;

  ANALYZE _fg_base;

  -- Paso 2: filtrar solo teléfonos compartidos por 2..25 personas y extraer apellidos
  CREATE TEMP TABLE _fg_cand ON COMMIT DROP AS
  WITH dup_phones AS (
    SELECT hospital_id, phone10
    FROM _fg_base
    WHERE phone10 IS NOT NULL
    GROUP BY hospital_id, phone10
    HAVING count(*) BETWEEN 2 AND 25
  )
  SELECT b.*, public.sadi_extract_surnames(b.name) AS surnames
  FROM _fg_base b
  JOIN dup_phones d ON d.hospital_id = b.hospital_id AND d.phone10 = b.phone10;

  ANALYZE _fg_cand;

  -- Paso 3: expandir apellidos y encontrar apellidos compartidos (>=2 personas en el mismo teléfono)
  CREATE TEMP TABLE _fg_per_surname ON COMMIT DROP AS
  SELECT c.*, s AS surname
  FROM _fg_cand c
  CROSS JOIN LATERAL unnest(c.surnames) AS s;

  ANALYZE _fg_per_surname;

  CREATE TEMP TABLE _fg_matched ON COMMIT DROP AS
  SELECT hospital_id, phone10, surname, count(DISTINCT patient_id)::int AS freq
  FROM _fg_per_surname
  GROUP BY hospital_id, phone10, surname
  HAVING count(DISTINCT patient_id) >= 2;

  ANALYZE _fg_matched;

  -- Paso 4: miembros calificados (mismo teléfono + >=1 apellido compartido)
  CREATE TEMP TABLE _fg_qm ON COMMIT DROP AS
  SELECT
    c.hospital_id,
    c.phone10,
    c.patient_id,
    c.name,
    c.age_years,
    c.is_minor,
    c.comuna,
    c.barrio,
    c.city,
    c.dept_name,
    c.curso_vida,
    c.grupos_riesgo,
    c.grupo_riesgo,
    ARRAY_AGG(DISTINCT initcap(ms.surname) ORDER BY initcap(ms.surname)) AS matched_surnames
  FROM _fg_per_surname c
  JOIN _fg_matched ms
    ON ms.hospital_id = c.hospital_id
   AND ms.phone10 = c.phone10
   AND ms.surname = c.surname
  GROUP BY c.hospital_id, c.phone10, c.patient_id, c.name, c.age_years, c.is_minor, c.comuna, c.barrio, c.city, c.dept_name, c.curso_vida, c.grupos_riesgo, c.grupo_riesgo;

  ANALYZE _fg_qm;

  -- Paso 5: insertar grupos familiares
  CREATE TEMP TABLE _fg_ins_groups (
    family_id uuid,
    hospital_id uuid,
    phone10 text,
    primary_guardian_patient_id uuid
  ) ON COMMIT DROP;

  WITH group_surnames AS (
    SELECT
      hospital_id,
      phone10,
      ARRAY_AGG(initcap(surname) ORDER BY freq DESC, surname ASC) AS shared_surnames
    FROM _fg_matched
    GROUP BY hospital_id, phone10
  ),
  guardians AS (
    SELECT DISTINCT ON (hospital_id, phone10)
      hospital_id,
      phone10,
      patient_id AS primary_guardian_patient_id,
      name AS primary_guardian_name
    FROM _fg_qm
    WHERE NOT is_minor
    ORDER BY
      hospital_id,
      phone10,
      CASE WHEN age_years BETWEEN 20 AND 65 THEN 0 ELSE 1 END ASC,
      abs(coalesce(age_years, 38) - 38) ASC,
      patient_id ASC
  ),
  risk_agg AS (
    SELECT
      hospital_id,
      phone10,
      ARRAY_AGG(DISTINCT r ORDER BY r) AS riesgos
    FROM (
      SELECT hospital_id, phone10, unnest(grupos_riesgo) AS r FROM _fg_qm WHERE grupos_riesgo IS NOT NULL
      UNION
      SELECT hospital_id, phone10, grupo_riesgo AS r FROM _fg_qm WHERE grupo_riesgo IS NOT NULL AND btrim(grupo_riesgo) <> ''
    ) t
    WHERE r IS NOT NULL AND btrim(r) <> ''
    GROUP BY hospital_id, phone10
  ),
  grouped AS (
    SELECT
      q.hospital_id,
      q.phone10,
      'Familia ' || array_to_string(gs.shared_surnames[1:2], ' ') AS family_label,
      gs.shared_surnames,
      count(*)::int AS member_count,
      count(*) FILTER (WHERE NOT q.is_minor)::int AS adults_count,
      count(*) FILTER (WHERE q.is_minor)::int AS minors_count,
      g.primary_guardian_patient_id,
      g.primary_guardian_name,
      CASE
        WHEN count(*) FILTER (WHERE q.is_minor) > 0 AND count(*) FILTER (WHERE NOT q.is_minor) > 0 THEN 'con_acudiente'
        WHEN count(*) FILTER (WHERE q.is_minor) > 0 AND count(*) FILTER (WHERE NOT q.is_minor) = 0 THEN 'menor_sin_acudiente'
        ELSE 'solo_adultos'
      END AS guardian_status,
      COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(q.comuna), '')), NULL), ARRAY[]::text[]) AS comunas,
      COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(q.barrio), '')), NULL), ARRAY[]::text[]) AS barrios,
      COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(q.city), '')), NULL), ARRAY[]::text[]) AS cities,
      COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(q.dept_name), '')), NULL), ARRAY[]::text[]) AS departments,
      COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(btrim(q.curso_vida), '')), NULL), ARRAY[]::text[]) AS cursos_vida,
      COALESCE(ra.riesgos, ARRAY[]::text[]) AS grupos_riesgo
    FROM _fg_qm q
    JOIN group_surnames gs ON gs.hospital_id = q.hospital_id AND gs.phone10 = q.phone10
    LEFT JOIN guardians g ON g.hospital_id = q.hospital_id AND g.phone10 = q.phone10
    LEFT JOIN risk_agg ra ON ra.hospital_id = q.hospital_id AND ra.phone10 = q.phone10
    GROUP BY q.hospital_id, q.phone10, gs.shared_surnames, g.primary_guardian_patient_id, g.primary_guardian_name, ra.riesgos
    HAVING count(*) >= 2
  ),
  inserted AS (
    INSERT INTO public.patient_family_groups (
      hospital_id, phone10, family_label, shared_surnames,
      member_count, adults_count, minors_count,
      primary_guardian_patient_id, primary_guardian_name, guardian_status,
      comunas, barrios, cities, departments, cursos_vida, grupos_riesgo, updated_at
    )
    SELECT
      hospital_id, phone10, family_label, shared_surnames,
      member_count, adults_count, minors_count,
      primary_guardian_patient_id, primary_guardian_name, guardian_status,
      comunas, barrios, cities, departments, cursos_vida, grupos_riesgo, now()
    FROM grouped
    RETURNING family_id, hospital_id, phone10, primary_guardian_patient_id
  )
  INSERT INTO _fg_ins_groups
  SELECT family_id, hospital_id, phone10, primary_guardian_patient_id FROM inserted;

  GET DIAGNOSTICS v_groups = ROW_COUNT;
  ANALYZE _fg_ins_groups;

  -- Paso 6: insertar miembros con Hash Join exacto
  INSERT INTO public.patient_family_members (
    patient_id, family_id, hospital_id, phone10, member_role, is_minor, age_years, matched_surnames, updated_at
  )
  SELECT
    q.patient_id,
    ig.family_id,
    q.hospital_id,
    q.phone10,
    CASE
      WHEN q.is_minor THEN 'menor_a_cargo'
      WHEN q.patient_id = ig.primary_guardian_patient_id THEN 'acudiente_principal'
      ELSE 'adulto_familiar'
    END,
    q.is_minor,
    q.age_years,
    q.matched_surnames,
    now()
  FROM _fg_qm q
  JOIN _fg_ins_groups ig ON ig.hospital_id = q.hospital_id AND ig.phone10 = q.phone10
  ON CONFLICT (patient_id) DO NOTHING;

  GET DIAGNOSTICS v_members = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'groups', v_groups, 'members', v_members);
END;
$$;

-- 6. Trigger incremental automático al crear/editar/eliminar un paciente
CREATE OR REPLACE FUNCTION public.trg_patients_sync_family_group_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_old_p10 text;
  v_new_p10 text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_old_p10 := public.sadi_norm_phone10(OLD.phone);
    IF v_old_p10 IS NOT NULL THEN
      PERFORM public.recompute_family_group_for_phone(OLD.hospital_id, v_old_p10);
    END IF;
    RETURN OLD;
  END IF;

  v_new_p10 := public.sadi_norm_phone10(NEW.phone);
  IF TG_OP = 'UPDATE' THEN
    v_old_p10 := public.sadi_norm_phone10(OLD.phone);
    IF v_old_p10 IS NOT NULL AND (v_old_p10 IS DISTINCT FROM v_new_p10 OR OLD.hospital_id IS DISTINCT FROM NEW.hospital_id) THEN
      PERFORM public.recompute_family_group_for_phone(OLD.hospital_id, v_old_p10);
    END IF;
  END IF;

  IF v_new_p10 IS NOT NULL AND NEW.hospital_id IS NOT NULL THEN
    PERFORM public.recompute_family_group_for_phone(NEW.hospital_id, v_new_p10);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_patients_sync_family_group ON public.patients;
CREATE TRIGGER trg_patients_sync_family_group
AFTER INSERT OR UPDATE OF name, phone, birthdate, hospital_id, comuna, barrio, city, cod_departamento_dane, curso_vida, grupos_riesgo, grupo_riesgo OR DELETE
ON public.patients
FOR EACH ROW
EXECUTE FUNCTION public.trg_patients_sync_family_group_fn();

-- 7. RPC 1: Consultar Grupos Familiares paginados con integrantes y acudientes
CREATE OR REPLACE FUNCTION public.get_family_groups_paginated(
  p_hospital_id uuid,
  p_search text DEFAULT NULL,
  p_guardian_status text DEFAULT 'todos',
  p_comuna text DEFAULT NULL,
  p_barrio text DEFAULT NULL,
  p_city text DEFAULT NULL,
  p_department text DEFAULT NULL,
  p_grupo_riesgo text DEFAULT NULL,
  p_min_members integer DEFAULT 2,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 20
)
RETURNS TABLE (
  family_id uuid,
  hospital_id uuid,
  phone10 text,
  family_label text,
  shared_surnames text[],
  member_count integer,
  adults_count integer,
  minors_count integer,
  primary_guardian_patient_id uuid,
  primary_guardian_name text,
  guardian_status text,
  comunas text[],
  barrios text[],
  cities text[],
  departments text[],
  cursos_vida text[],
  grupos_riesgo text[],
  members jsonb,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_page int := GREATEST(1, coalesce(p_page, 1));
  v_size int := GREATEST(1, LEAST(100, coalesce(p_page_size, 20)));
  v_offset int := (v_page - 1) * v_size;
  v_search text := NULLIF(btrim(coalesce(p_search, '')), '');
  v_search_norm text := CASE WHEN v_search IS NOT NULL THEN translate(lower(v_search), 'áéíóúüñ', 'aeiouun') ELSE NULL END;
  v_status text := lower(btrim(coalesce(p_guardian_status, 'todos')));
  v_comuna text := NULLIF(btrim(coalesce(p_comuna, '')), '');
  v_barrio text := NULLIF(btrim(coalesce(p_barrio, '')), '');
  v_city text := NULLIF(btrim(coalesce(p_city, '')), '');
  v_dept text := NULLIF(btrim(coalesce(p_department, '')), '');
  v_riesgo text := NULLIF(btrim(coalesce(p_grupo_riesgo, '')), '');
  v_min int := GREATEST(2, coalesce(p_min_members, 2));
BEGIN
  RETURN QUERY
  WITH filtered AS (
    SELECT fg.*
    FROM public.patient_family_groups fg
    WHERE fg.hospital_id = p_hospital_id
      AND fg.member_count >= v_min
      AND (
        v_status IN ('', 'todos')
        OR (v_status = 'con_menores' AND fg.minors_count > 0)
        OR fg.guardian_status = v_status
      )
      AND (v_comuna IS NULL OR v_comuna = ANY(fg.comunas))
      AND (v_barrio IS NULL OR v_barrio = ANY(fg.barrios))
      AND (v_city IS NULL OR v_city = ANY(fg.cities))
      AND (v_dept IS NULL OR v_dept = ANY(fg.departments))
      AND (
        v_riesgo IS NULL
        OR (v_riesgo = '__con_riesgo__' AND coalesce(array_length(fg.grupos_riesgo, 1), 0) > 0)
        OR (v_riesgo = '__sin_riesgo__' AND coalesce(array_length(fg.grupos_riesgo, 1), 0) = 0)
        OR EXISTS (SELECT 1 FROM unnest(fg.grupos_riesgo) gr WHERE lower(gr) LIKE '%' || lower(v_riesgo) || '%')
      )
      AND (
        v_search_norm IS NULL
        OR translate(lower(fg.family_label), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
        OR fg.phone10 LIKE '%' || regexp_replace(v_search, '[^0-9]', '', 'g') || '%'
        OR translate(lower(coalesce(fg.primary_guardian_name, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
        OR EXISTS (
          SELECT 1
          FROM public.patient_family_members fm
          JOIN public.patients pt ON pt.patient_id = fm.patient_id
          WHERE fm.family_id = fg.family_id
            AND (
              translate(lower(coalesce(pt.name, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
              OR lower(coalesce(pt.document, '')) LIKE '%' || v_search_norm || '%'
              OR translate(lower(coalesce(pt.barrio, '')), 'áéíóúüñ', 'aeiouun') LIKE '%' || v_search_norm || '%'
            )
        )
      )
  ),
  counted AS (
    SELECT f.*, count(*) OVER() AS total_cnt
    FROM filtered f
    ORDER BY
      CASE WHEN f.guardian_status = 'menor_sin_acudiente' THEN 0
           WHEN f.guardian_status = 'con_acudiente' THEN 1
           ELSE 2 END ASC,
      f.minors_count DESC,
      f.member_count DESC,
      f.family_label ASC
    LIMIT v_size OFFSET v_offset
  )
  SELECT
    c.family_id,
    c.hospital_id,
    c.phone10,
    c.family_label,
    c.shared_surnames,
    c.member_count,
    c.adults_count,
    c.minors_count,
    c.primary_guardian_patient_id,
    c.primary_guardian_name,
    c.guardian_status,
    c.comunas,
    c.barrios,
    c.cities,
    c.departments,
    c.cursos_vida,
    c.grupos_riesgo,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'patient_id', pt.patient_id,
          'name', pt.name,
          'document', pt.document,
          'tipo_documento', coalesce(pt.tipo_documento, 'CC'),
          'phone', pt.phone,
          'email', pt.email,
          'birthdate', pt.birthdate,
          'age_years', fm.age_years,
          'sex', pt.sex,
          'curso_vida', pt.curso_vida,
          'grupos_riesgo', coalesce(pt.grupos_riesgo, ARRAY[]::text[]),
          'barrio', pt.barrio,
          'comuna', pt.comuna,
          'city', pt.city,
          'department', public.sadi_dane_department_name(pt.cod_departamento_dane),
          'address', pt.address,
          'eps', pt.eps,
          'member_role', fm.member_role,
          'is_minor', fm.is_minor,
          'matched_surnames', fm.matched_surnames
        )
        ORDER BY
          CASE fm.member_role
            WHEN 'acudiente_principal' THEN 0
            WHEN 'adulto_familiar' THEN 1
            ELSE 2
          END ASC,
          fm.age_years DESC NULLS LAST,
          pt.name ASC
      )
      FROM public.patient_family_members fm
      JOIN public.patients pt ON pt.patient_id = fm.patient_id
      WHERE fm.family_id = c.family_id
    ), '[]'::jsonb) AS members,
    c.total_cnt AS total_count
  FROM counted c;
END;
$$;

-- 8. RPC 2: Facetas dinámicas reales por hospital (optimizada con Index-Only Scans < 300 ms)
CREATE OR REPLACE FUNCTION public.get_patient_filter_facets(p_hospital_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'departamentos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', dept, 'count', cnt) ORDER BY cnt DESC, dept ASC)
      FROM (
        SELECT public.sadi_dane_department_name(cod_dept) AS dept, sum(cnt)::int AS cnt
        FROM (
          SELECT cod_departamento_dane AS cod_dept, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id AND cod_departamento_dane IS NOT NULL
          GROUP BY cod_departamento_dane
        ) raw_d
        WHERE btrim(cod_dept) <> ''
        GROUP BY 1
      ) t WHERE dept IS NOT NULL
    ), '[]'::jsonb),
    'ciudades', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', city, 'count', cnt) ORDER BY cnt DESC, city ASC)
      FROM (
        SELECT btrim(city) AS city, sum(cnt)::int AS cnt
        FROM (
          SELECT city, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id AND city IS NOT NULL
          GROUP BY city
        ) raw_c
        WHERE btrim(city) <> ''
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        LIMIT 80
      ) t
    ), '[]'::jsonb),
    'zonas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', zona, 'count', cnt) ORDER BY cnt DESC)
      FROM (
        SELECT coalesce(NULLIF(btrim(zona), ''), 'Urbana') AS zona, sum(cnt)::int AS cnt
        FROM (
          SELECT zona, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id
          GROUP BY zona
        ) raw_z
        GROUP BY 1
      ) t
    ), '[]'::jsonb),
    'comunas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', comuna, 'count', cnt) ORDER BY cnt DESC, comuna ASC)
      FROM (
        SELECT btrim(comuna) AS comuna, sum(cnt)::int AS cnt
        FROM (
          SELECT comuna, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id AND comuna IS NOT NULL
          GROUP BY comuna
        ) raw_co
        WHERE btrim(comuna) <> ''
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        LIMIT 80
      ) t
    ), '[]'::jsonb),
    'barrios', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', barrio, 'comuna', comuna, 'count', cnt) ORDER BY cnt DESC, barrio ASC)
      FROM (
        SELECT btrim(barrio) AS barrio, btrim(coalesce(comuna, '')) AS comuna, sum(cnt)::int AS cnt
        FROM (
          SELECT comuna, barrio, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id AND barrio IS NOT NULL
          GROUP BY comuna, barrio
        ) raw_b
        WHERE btrim(barrio) <> ''
        GROUP BY 1, 2
        ORDER BY 3 DESC, 1 ASC
        LIMIT 500
      ) t
    ), '[]'::jsonb),
    'corregimientos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', corregimiento, 'count', cnt) ORDER BY cnt DESC, corregimiento ASC)
      FROM (
        SELECT btrim(corregimiento) AS corregimiento, count(*)::int AS cnt
        FROM public.patients
        WHERE hospital_id = p_hospital_id AND corregimiento IS NOT NULL AND btrim(corregimiento) <> ''
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        LIMIT 80
      ) t
    ), '[]'::jsonb),
    'eps', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', eps, 'count', cnt) ORDER BY cnt DESC, eps ASC)
      FROM (
        SELECT btrim(eps) AS eps, sum(cnt)::int AS cnt
        FROM (
          SELECT eps, count(*)::int AS cnt
          FROM public.patients
          WHERE hospital_id = p_hospital_id AND eps IS NOT NULL
          GROUP BY eps
        ) raw_e
        WHERE btrim(eps) <> ''
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        LIMIT 60
      ) t
    ), '[]'::jsonb),
    'grupos_riesgo', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('value', gr, 'count', cnt) ORDER BY cnt DESC, gr ASC)
      FROM (
        SELECT btrim(r) AS gr, count(*)::int AS cnt
        FROM (
          SELECT unnest(grupos_riesgo) AS r FROM public.patients WHERE hospital_id = p_hospital_id AND grupos_riesgo IS NOT NULL
        ) raw_r
        WHERE r IS NOT NULL AND btrim(r) <> ''
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        LIMIT 50
      ) t
    ), '[]'::jsonb),
    'family_summary', COALESCE((
      SELECT jsonb_build_object(
        'total_groups', count(*)::int,
        'total_members', coalesce(sum(member_count), 0)::int,
        'groups_with_minors', count(*) FILTER (WHERE minors_count > 0)::int,
        'groups_with_guardian', count(*) FILTER (WHERE guardian_status = 'con_acudiente')::int,
        'groups_missing_guardian', count(*) FILTER (WHERE guardian_status = 'menor_sin_acudiente')::int,
        'groups_adults_only', count(*) FILTER (WHERE guardian_status = 'solo_adultos')::int,
        'minors_in_families', coalesce(sum(minors_count), 0)::int,
        'adults_in_families', coalesce(sum(adults_count), 0)::int
      )
      FROM public.patient_family_groups
      WHERE hospital_id = p_hospital_id
    ), jsonb_build_object('total_groups', 0, 'total_members', 0, 'groups_with_minors', 0, 'groups_with_guardian', 0, 'groups_missing_guardian', 0, 'groups_adults_only', 0, 'minors_in_families', 0, 'adults_in_families', 0))
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- 9. RPC 3: Consulta paginada de Pacientes con TODOS los filtros agrupados combinables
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
  patient_id uuid,
  hospital_id uuid,
  name text,
  document character varying,
  tipo_documento character varying,
  llave character varying,
  phone character varying,
  email character varying,
  birthdate date,
  sex character varying,
  city character varying,
  department_name text,
  address character varying,
  program text,
  curso_vida character varying,
  grupo_riesgo character varying,
  grupos_riesgo text[],
  zona character varying,
  barrio character varying,
  comuna character varying,
  corregimiento character varying,
  vereda character varying,
  centro_poblado character varying,
  eps character varying,
  ips_asignada character varying,
  tipo_usuario character varying,
  dispositivos_caseros jsonb,
  valores_criticos jsonb,
  historial_medidas jsonb,
  conteo_canales jsonb,
  doctor_id uuid,
  doctor_name text,
  doctor_email text,
  doctor_specialty text,
  family_id uuid,
  family_label text,
  family_member_role text,
  family_member_count integer,
  family_guardian_name text,
  family_guardian_status text,
  created_at timestamp with time zone,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_page int := GREATEST(1, coalesce(p_page, 1));
  v_size int := GREATEST(1, LEAST(500, coalesce(p_page_size, 50)));
  v_offset int := (v_page - 1) * v_size;
  v_search text := NULLIF(btrim(coalesce(p_search, '')), '');
  v_search_norm text := CASE WHEN v_search IS NOT NULL THEN translate(lower(v_search), 'áéíóúüñ', 'aeiouun') ELSE NULL END;
  v_curso text := lower(btrim(coalesce(p_curso_vida, 'todos')));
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
      p.patient_id,
      p.hospital_id,
      p.name,
      p.document,
      p.tipo_documento,
      p.llave,
      p.phone,
      p.email,
      p.birthdate,
      p.sex,
      p.city,
      public.sadi_dane_department_name(p.cod_departamento_dane) AS department_name,
      p.address,
      p.program,
      p.curso_vida,
      p.grupo_riesgo,
      p.grupos_riesgo,
      p.zona,
      p.barrio,
      p.comuna,
      p.corregimiento,
      p.vereda,
      p.centro_poblado,
      p.eps,
      p.ips_asignada,
      p.tipo_usuario,
      p.dispositivos_caseros,
      p.valores_criticos,
      p.historial_medidas,
      p.conteo_canales,
      p.doctor_id,
      s.doctor_name,
      s.doctor_email,
      s.doctor_specialty,
      fm.family_id,
      fg.family_label,
      fm.member_role AS family_member_role,
      fg.member_count AS family_member_count,
      fg.primary_guardian_name AS family_guardian_name,
      fg.guardian_status AS family_guardian_status,
      p.created_at
    FROM public.patients p
    LEFT JOIN public.staff s ON s.doctor_id = p.doctor_id
    LEFT JOIN public.patient_family_members fm ON fm.patient_id = p.patient_id
    LEFT JOIN public.patient_family_groups fg ON fg.family_id = fm.family_id
    WHERE p.hospital_id = p_hospital_id
      AND (p_doctor_id IS NULL OR p.doctor_id = p_doctor_id)
      AND (
        v_curso IN ('', 'todos')
        OR lower(coalesce(p.curso_vida, '')) = v_curso
      )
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

-- 10. Poblar de inmediato los Grupos Familiares sobre la población real existente
SELECT public.rebuild_all_patient_family_groups(NULL);
ANALYZE public.patient_family_groups;
ANALYZE public.patient_family_members;
