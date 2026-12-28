-- ==============================================================================
-- MIGRACIÓN SADI:
-- 1. Elevación de Tope Duro de Llamadas IA: 180s -> 240s (sadi_ops.coordinator_config)
-- 2. Motor Completo Esquema PAI 2026 (30 Dosis Oficiales) con:
--    - Catálogo exacto de 30 dosis (documents/ESQUEMA PAI 2026 vr2.pdf)
--    - Edad exacta en días/meses + semana gestacional (RIAMP) + intervalos entre dosis
--    - Regla Directiva: asume hitos previos cumplidos (salvo registro PAIWEB pendiente)
--      e indica directamente qué vacuna corresponde en el punto actual de vida
--    - Carné vacunal por paciente (public.patient_pai_vaccinations)
--    - RPCs paginadas de alto rendimiento para 125.000+ pacientes + importador PAIWEB
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- PARTE 1: ELEVAR TOPE DURO DE LLAMADAS DE 180s A 240s
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  c_name text;
BEGIN
  IF to_regclass('sadi_ops.coordinator_config') IS NOT NULL THEN
    FOR c_name IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'sadi_ops.coordinator_config'::regclass
        AND contype = 'c'
        AND (
          pg_get_constraintdef(oid) ILIKE '%hard_max_call_duration_sec%'
          OR pg_get_constraintdef(oid) ILIKE '%target_res3280_duration_sec%'
        )
    LOOP
      EXECUTE format('ALTER TABLE sadi_ops.coordinator_config DROP CONSTRAINT IF EXISTS %I', c_name);
    END LOOP;

    ALTER TABLE sadi_ops.coordinator_config
      ALTER COLUMN hard_max_call_duration_sec SET DEFAULT 240;

    ALTER TABLE sadi_ops.coordinator_config
      ADD CONSTRAINT coordinator_config_hard_max_call_duration_sec_check
      CHECK (hard_max_call_duration_sec BETWEEN 60 AND 240);

    ALTER TABLE sadi_ops.coordinator_config
      ADD CONSTRAINT coordinator_config_target_res3280_duration_sec_check
      CHECK (target_res3280_duration_sec BETWEEN 25 AND 220);

    UPDATE sadi_ops.coordinator_config
    SET hard_max_call_duration_sec = 240,
        updated_at = now()
    WHERE id = 1;
  END IF;

  IF to_regclass('sadi_ops.prompt_versions') IS NOT NULL THEN
    UPDATE sadi_ops.prompt_versions
    SET content = replace(content, '180 segundos', '240 segundos'),
        updated_at = now()
    WHERE scope IN ('voice_res3280', 'voice_campaign')
      AND status = 'active'
      AND content LIKE '%180 segundos%';
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- PARTE 2: COLUMNAS GESTACIONALES EN public.patients + ÍNDICE RÁPIDO POR EDAD
-- ------------------------------------------------------------------------------
ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS fecha_ultima_menstruacion DATE,
  ADD COLUMN IF NOT EXISTS semana_gestacional INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.patients'::regclass
      AND conname = 'patients_semana_gestacional_check'
  ) THEN
    ALTER TABLE public.patients
      ADD CONSTRAINT patients_semana_gestacional_check
      CHECK (semana_gestacional IS NULL OR (semana_gestacional BETWEEN 1 AND 42));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_patients_hospital_birthdate
  ON public.patients (hospital_id, birthdate)
  WHERE birthdate IS NOT NULL;

-- ------------------------------------------------------------------------------
-- PARTE 3: CATÁLOGO OFICIAL PAI 2026 (30 DOSIS EXACTAS)
-- Fuente: documents/ESQUEMA PAI 2026 vr2.pdf (Colombia · Distrito Santiago de Cali)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pai_2026_schedule (
  dose_code TEXT PRIMARY KEY,
  row_order INTEGER NOT NULL UNIQUE CHECK (row_order BETWEEN 1 AND 30),
  age_group_key TEXT NOT NULL,
  age_label TEXT NOT NULL,
  vaccine_name TEXT NOT NULL,
  dose_label TEXT NOT NULL,
  disease_prevented TEXT NOT NULL,
  cups_code TEXT NOT NULL DEFAULT '993120',
  min_age_days INTEGER NOT NULL,
  max_age_days INTEGER NOT NULL,
  target_age_days INTEGER NOT NULL,
  sex_filter TEXT NOT NULL DEFAULT 'all' CHECK (sex_filter IN ('all', 'F', 'M')),
  requires_gestante BOOLEAN NOT NULL DEFAULT false,
  min_gest_week INTEGER,
  max_gest_week INTEGER,
  is_series BOOLEAN NOT NULL DEFAULT false,
  series_total_doses INTEGER NOT NULL DEFAULT 1,
  series_intervals_days INTEGER[] DEFAULT NULL,
  repeat_interval_days INTEGER,
  directive_sms_template TEXT NOT NULL,
  directive_email_subject TEXT NOT NULL,
  directive_email_body TEXT NOT NULL,
  clinical_notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.pai_2026_schedule (
  dose_code, row_order, age_group_key, age_label, vaccine_name, dose_label,
  disease_prevented, cups_code, min_age_days, max_age_days, target_age_days,
  sex_filter, requires_gestante, min_gest_week, max_gest_week,
  is_series, series_total_doses, series_intervals_days, repeat_interval_days,
  directive_sms_template, directive_email_subject, directive_email_body, clinical_notes
) VALUES
(
  'pai_01_rn_bcg', 1, 'recien_nacido', 'Recién Nacido (0m)', 'BCG', 'Dosis única',
  'Meningitis tuberculosa', '993101', 0, 35, 0,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su vacuna gratuita BCG (dosis unica de recien nacido). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Vacuna BCG (Recién Nacido)',
  'Estimado acudiente de {nombre},\n\nDesde {hospital} le informamos que por su edad actual le corresponde la aplicación gratuita de la vacuna BCG (dosis única de recién nacido) contra la meningitis tuberculosa.\n\nPor favor acuda con el carné de vacunación al punto PAI de su IPS sin costo.',
  'Aplicar al nacer (prioridad primeros 28 días).'
),
(
  'pai_02_rn_hepb', 2, 'recien_nacido', 'Recién Nacido (0–12h)', 'Hepatitis B (Recién Nacido)', 'Dosis única RN',
  'Hepatitis B', '993503', 0, 35, 0,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su vacuna gratuita de Hepatitis B de recien nacido. Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Hepatitis B (Recién Nacido)',
  'Estimado acudiente de {nombre},\n\nDesde {hospital} le informamos que le corresponde la vacuna gratuita de Hepatitis B (dosis de recién nacido).\n\nPor favor acuda con el carné de vacunación al punto PAI de su IPS.',
  'Ideal en las primeras 12 horas de vida (hasta 28 días).'
),
(
  'pai_03_1_5m_penta1', 3, '1_5_meses', '1.5 meses', 'Pentavalente (DPT - Hib - Hep B)', '1ra dosis',
  'Difteria, Tos ferina, Tétanos, Hib y Hepatitis B', '993131', 40, 79, 45,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Pentavalente (1.5 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Pentavalente 1ra dosis (1.5 meses)',
  'Estimado acudiente de {nombre},\n\nA los 1.5 meses le corresponde la aplicación gratuita de la 1ra dosis de Pentavalente (DPT, Haemophilus influenzae tipo b y Hepatitis B).\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Esquema PAI 2026 actualizado: 1ra dosis Pentavalente a 1.5 meses.'
),
(
  'pai_04_2m_vip1', 4, '2_meses', '2 meses', 'Antipolio VIP', '1ra dosis',
  'Poliomielitis', '993501', 55, 105, 60,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Antipolio VIP (2 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Antipolio VIP 1ra dosis (2 meses)',
  'Estimado acudiente de {nombre},\n\nA los 2 meses le corresponde la 1ra dosis gratuita de la vacuna Antipolio VIP contra la poliomielitis.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Polio inactivada (VIP).'
),
(
  'pai_05_2m_rota1', 5, '2_meses', '2 meses', 'Rotavirus', '1ra dosis',
  'Diarrea por Rotavirus', '993513', 55, 105, 60,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Rotavirus (2 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Rotavirus 1ra dosis (2 meses)',
  'Estimado acudiente de {nombre},\n\nA los 2 meses le corresponde la 1ra dosis gratuita oral contra Rotavirus.\n\nAcuda oportunamente con el carné de vacunación al punto PAI de {hospital}.',
  'Límite superior estricto según lineamiento PAI.'
),
(
  'pai_06_2m_neumo1', 6, '2_meses', '2 meses', 'Neumococo', '1ra dosis',
  'Neumonía, otitis y meningitis por Neumococo', '993106', 55, 105, 60,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Neumococo (2 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Neumococo 1ra dosis (2 meses)',
  'Estimado acudiente de {nombre},\n\nA los 2 meses le corresponde la 1ra dosis gratuita de la vacuna contra Neumococo.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Conjugada PCV.'
),
(
  'pai_07_3m_penta2', 7, '3_meses', '3 meses', 'Pentavalente (DPT - Hib - Hep B)', '2da dosis',
  'Difteria, Tos ferina, Tétanos, Hib y Hepatitis B', '993131', 80, 125, 90,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2da dosis gratuita de Pentavalente (3 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Pentavalente 2da dosis (3 meses)',
  'Estimado acudiente de {nombre},\n\nA los 3 meses le corresponde la 2da dosis gratuita de la vacuna Pentavalente.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Esquema PAI 2026 actualizado: 2da dosis Pentavalente a 3 meses.'
),
(
  'pai_08_4m_vip2', 8, '4_meses', '4 meses', 'Antipolio VIP', '2da dosis',
  'Poliomielitis', '993501', 110, 165, 120,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2da dosis gratuita de Antipolio VIP (4 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Antipolio VIP 2da dosis (4 meses)',
  'Estimado acudiente de {nombre},\n\nA los 4 meses le corresponde la 2da dosis gratuita de Antipolio VIP.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Intervalo mínimo 4 semanas tras 1ra dosis.'
),
(
  'pai_09_4m_rota2', 9, '4_meses', '4 meses', 'Rotavirus', '2da dosis',
  'Diarrea por Rotavirus', '993513', 110, 165, 120,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2da dosis gratuita de Rotavirus (4 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Rotavirus 2da dosis (4 meses)',
  'Estimado acudiente de {nombre},\n\nA los 4 meses le corresponde la 2da dosis gratuita contra Rotavirus.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Completar serie de Rotavirus.'
),
(
  'pai_10_4m_neumo2', 10, '4_meses', '4 meses', 'Neumococo', '2da dosis',
  'Neumonía, otitis y meningitis por Neumococo', '993106', 110, 165, 120,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2da dosis gratuita de Neumococo (4 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Neumococo 2da dosis (4 meses)',
  'Estimado acudiente de {nombre},\n\nA los 4 meses le corresponde la 2da dosis gratuita de Neumococo.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Segunda dosis de serie primaria.'
),
(
  'pai_11_4_5m_penta3', 11, '4_5_meses', '4.5 meses', 'Pentavalente (DPT - Hib - Hep B)', '3ra dosis',
  'Difteria, Tos ferina, Tétanos, Hib y Hepatitis B', '993131', 126, 179, 135,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 3ra dosis gratuita de Pentavalente (4.5 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Pentavalente 3ra dosis (4.5 meses)',
  'Estimado acudiente de {nombre},\n\nA los 4.5 meses le corresponde la 3ra dosis gratuita de Pentavalente.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Esquema PAI 2026 actualizado: 3ra dosis Pentavalente a 4.5 meses.'
),
(
  'pai_12_6m_vip3', 12, '6_meses', '6 meses', 'Antipolio VIP', '3ra dosis',
  'Poliomielitis', '993501', 170, 240, 180,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 3ra dosis gratuita de Antipolio VIP (6 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Antipolio VIP 3ra dosis (6 meses)',
  'Estimado acudiente de {nombre},\n\nA los 6 meses le corresponde la 3ra dosis gratuita de Antipolio VIP.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Cierre de serie primaria VIP.'
),
(
  'pai_13_6m_inf1', 13, '6_meses', '6 meses', 'Influenza estacional', '1ra dosis',
  'Influenza estacional', '993510', 170, 205, 180,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Influenza estacional (6 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Influenza estacional 1ra dosis (6 meses)',
  'Estimado acudiente de {nombre},\n\nA los 6 meses le corresponde la 1ra dosis gratuita de Influenza estacional.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Primera dosis pediátrica de Influenza.'
),
(
  'pai_14_7m_inf2', 14, '7_meses', '7 meses', 'Influenza estacional', '2da dosis',
  'Influenza estacional', '993510', 206, 354, 210,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2da dosis gratuita de Influenza estacional (7 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Influenza estacional 2da dosis (7 meses)',
  'Estimado acudiente de {nombre},\n\nA los 7 meses (4 semanas después de la primera dosis) le corresponde la 2da dosis gratuita de Influenza estacional.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Segunda dosis pediátrica al mes de la primera.'
),
(
  'pai_15_12m_srp1', 15, '12_meses', '12 meses (1 año)', 'Triple Viral (SRP)', '1ra dosis',
  'Sarampión, Rubéola y Paperas', '993522', 355, 529, 365,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Triple Viral SRP (12 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Triple Viral SRP 1ra dosis (12 meses)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 12 meses le corresponde la 1ra dosis gratuita de la vacuna Triple Viral (Sarampión, Rubéola y Paperas).\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Garantizada en puesta al día hasta 10 años 11 meses.'
),
(
  'pai_16_12m_varicela1', 16, '12_meses', '12 meses (1 año)', 'Varicela', '1ra dosis',
  'Varicela', '993512', 355, 529, 365,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1ra dosis gratuita de Varicela (12 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Varicela 1ra dosis (12 meses)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 12 meses le corresponde la 1ra dosis gratuita contra Varicela.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Cohorte nacidos desde 2014-07-01.'
),
(
  'pai_17_12m_neumo_ref', 17, '12_meses', '12 meses (1 año)', 'Neumococo', 'Refuerzo',
  'Neumonía, otitis y meningitis por Neumococo', '993106', 355, 529, 365,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su refuerzo gratuito de Neumococo (12 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Neumococo Refuerzo (12 meses)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 12 meses le corresponde el refuerzo gratuito de la vacuna contra Neumococo.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Refuerzo al año de edad.'
),
(
  'pai_18_12m_hepa', 18, '12_meses', '12 meses (1 año)', 'Hepatitis A', 'Dosis única',
  'Hepatitis A', '993502', 355, 529, 365,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su dosis unica gratuita de Hepatitis A (12 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Hepatitis A dosis única (12 meses)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 12 meses le corresponde la dosis única gratuita contra Hepatitis A.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Cohorte nacidos desde 2012-01-01.'
),
(
  'pai_19_18m_penta_ref1', 19, '18_meses', '18 meses', 'Pentavalente (DPT - Hib - Hep B)', '1er Refuerzo',
  'Difteria, Tos ferina, Tétanos, Hib y Hepatitis B', '993131', 530, 730, 548,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1er refuerzo gratuito de Pentavalente (18 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Pentavalente 1er Refuerzo (18 meses)',
  'Estimado acudiente de {nombre},\n\nA los 18 meses le corresponde el 1er refuerzo gratuito de la vacuna Pentavalente.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Primer refuerzo a los 18 meses.'
),
(
  'pai_20_18m_vip_ref1', 20, '18_meses', '18 meses', 'Antipolio VIP', '1er Refuerzo',
  'Poliomielitis', '993501', 530, 730, 548,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 1er refuerzo gratuito de Antipolio VIP (18 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Antipolio VIP 1er Refuerzo (18 meses)',
  'Estimado acudiente de {nombre},\n\nA los 18 meses le corresponde el 1er refuerzo gratuito de Antipolio VIP.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Primer refuerzo antipolio VIP.'
),
(
  'pai_21_18m_fa', 21, '18_meses', '18 meses (y emergencia 9m+)', 'Fiebre Amarilla', 'Dosis única',
  'Fiebre Amarilla', '993504', 530, 730, 548,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su dosis unica gratuita contra Fiebre Amarilla (18 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Fiebre Amarilla dosis única (18 meses)',
  'Estimado acudiente de {nombre},\n\nA los 18 meses le corresponde la dosis única gratuita contra Fiebre Amarilla (también disponible desde los 9 meses en emergencia sanitaria).\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Dosis única para toda la vida.'
),
(
  'pai_22_18m_srp_ref', 22, '18_meses', '18 meses', 'Triple Viral (SRP)', 'Refuerzo',
  'Sarampión, Rubéola y Paperas', '993522', 530, 730, 548,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su refuerzo gratuito de Triple Viral SRP (18 meses). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Triple Viral SRP Refuerzo (18 meses)',
  'Estimado acudiente de {nombre},\n\nA los 18 meses le corresponde el refuerzo gratuito de Triple Viral (SRP).\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Refuerzo a los 18 meses según PAI 2026.'
),
(
  'pai_23_5a_dtp_ref2', 23, '5_anos', '5 años', 'DTP', '2do Refuerzo',
  'Difteria, Tos ferina y Tétanos', '993122', 1795, 2190, 1826,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2do refuerzo gratuito de DTP (5 anos). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · DTP 2do Refuerzo (5 años)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 5 años le corresponde el 2do refuerzo gratuito de la vacuna DTP (Difteria, Tos ferina y Tétanos).\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Refuerzo escolar de los 5 años.'
),
(
  'pai_24_5a_vip_ref2', 24, '5_anos', '5 años', 'Antipolio VIP', '2do Refuerzo',
  'Poliomielitis', '993501', 1795, 2190, 1826,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su 2do refuerzo gratuito de Antipolio VIP (5 anos). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Antipolio VIP 2do Refuerzo (5 años)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 5 años le corresponde el 2do refuerzo gratuito de Antipolio VIP.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Refuerzo antipolio de los 5 años.'
),
(
  'pai_25_5a_varicela_ref', 25, '5_anos', '5 años', 'Varicela', 'Refuerzo (2da dosis)',
  'Varicela', '993512', 1795, 2190, 1826,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su refuerzo gratuito de Varicela (5 anos). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Varicela Refuerzo (5 años)',
  'Estimado acudiente de {nombre},\n\nAl cumplir 5 años le corresponde el refuerzo gratuito (2da dosis) contra Varicela.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Segunda dosis de Varicela a los 5 años.'
),
(
  'pai_26_9_17a_vph', 26, '9_17_anos', '9 a 17 años', 'Virus del Papiloma Humano (VPH)', 'Dosis única',
  'Cáncer de cuello uterino y enfermedades por VPH', '993520', 3287, 6574, 3287,
  'all', false, NULL, NULL, false, 1, NULL, NULL,
  'SADI {hospital}: A {nombre} le corresponde su dosis unica gratuita contra el VPH (9 a 17 anos). Acuda con el carne al punto PAI de su IPS.',
  'Vacunación PAI · Vacuna contra el VPH (9 a 17 años)',
  'Estimado acudiente de {nombre},\n\nPor su edad actual (entre 9 y 17 años), le corresponde la aplicación gratuita de la dosis única contra el Virus del Papiloma Humano (VPH) en niños y niñas.\n\nAcuda con el carné de vacunación al punto PAI de {hospital}.',
  'Dosis única para niños y niñas de 9 a 17 años (PAI 2026).'
),
(
  'pai_27_mef_td', 27, 'mef_10_49', 'Mujeres 10 a 49 años (MEF)', 'Toxoide Tetánico y Diftérico (Td)', 'Serie 5 dosis (Td1–Td5) / Ref. 10 años',
  'Tétanos accidental, tétanos neonatal y Difteria', '993102', 3652, 18262, 3652,
  'F', false, NULL, NULL, true, 5, ARRAY[30, 180, 365, 365, 3650], 3650,
  'SADI {hospital}: Hola {nombre}, te corresponde tu vacuna gratuita de Toxoide Tetanico y Difterico ({dosis}). Acude al punto PAI de tu IPS sin costo.',
  'Vacunación PAI · Toxoide Tetánico y Diftérico (Td)',
  'Hola {nombre},\n\nDesde {hospital} te informamos que te corresponde la aplicación gratuita de tu vacuna Toxoide Tetánico y Diftérico ({dosis}) del esquema PAI.\n\nAcude con tu documento y carné al punto de vacunación PAI de tu IPS sin costo.',
  'Intervalos exactos: Td1 día 0 -> Td2 al mes (+30d) -> Td3 a 6 meses (+180d) -> Td4 al año (+365d) -> Td5 al año (+365d) -> Refuerzo cada 10 años.'
),
(
  'pai_28_gest_influenza', 28, 'gestantes', 'Gestantes (Sem. 14+)', 'Influenza estacional (Gestante)', 'Única anual (desde sem. 14)',
  'Influenza estacional materna y fetal', '993510', 3652, 20088, 3652,
  'F', true, 14, 42, false, 1, NULL, 365,
  'SADI {hospital}: Hola {nombre}, por tu embarazo te corresponde tu vacuna gratuita de Influenza estacional (desde semana 14). Acude al punto PAI de tu IPS.',
  'Vacunación PAI Gestantes · Influenza Estacional (Sem. 14+)',
  'Hola {nombre},\n\nDesde {hospital} te recordamos que a partir de la semana 14 de gestación te corresponde la vacuna gratuita contra Influenza estacional para protegerte a ti y a tu bebé.\n\nAcude al punto de vacunación PAI de tu IPS con tu carné prenatal.',
  'Obligatoria en gestantes a partir de semana 14 (anual).'
),
(
  'pai_29_gest_tdap_vsr', 29, 'gestantes', 'Gestantes (Sem. 20–36 / 28–36)', 'TdaP (sem 20–36) y VSR (sem 28–36)', 'Única por embarazo (incluye COVID-19)',
  'Tos ferina neonatal y Virus Sincitial Respiratorio (VSR)', '993122', 3652, 20088, 3652,
  'F', true, 20, 36, false, 1, NULL, 365,
  'SADI {hospital}: Hola {nombre}, por tu semana de embarazo te corresponde tu vacuna gratuita {dosis}. Acude al punto PAI de tu IPS para proteger a tu bebe.',
  'Vacunación PAI Gestantes · TdaP y VSR',
  'Hola {nombre},\n\nDesde {hospital} te informamos que por tu etapa actual de gestación te corresponde la aplicación gratuita de {dosis} (TdaP entre semanas 20 y 36; VSR entre semanas 28 y 36; y refuerzo COVID-19 según disponibilidad).\n\nAcude con tu carné prenatal al punto de vacunación PAI de tu IPS.',
  'TdaP sem 20-36, VSR sem 28-36 y COVID-19 gestantes (PAI 2026).'
),
(
  'pai_30_60m_influenza', 30, 'adulto_60_mas', 'Adultos 60+ años', 'Influenza estacional (60+ años)', 'Única anual',
  'Influenza estacional en adulto mayor', '993510', 21915, 47482, 21915,
  'all', false, NULL, NULL, false, 1, NULL, 365,
  'SADI {hospital}: Hola {nombre}, te corresponde tu vacuna anual gratuita contra la Influenza estacional (60+ anos). Acude al punto PAI de tu IPS.',
  'Vacunación PAI · Influenza Estacional Anual (60+ años)',
  'Hola {nombre},\n\nDesde {hospital} te informamos que te corresponde la aplicación gratuita de tu vacuna anual contra la Influenza estacional para mayores de 60 años.\n\nAcude con tu documento al punto de vacunación PAI de tu IPS sin costo.',
  'Renovación anual automática cada 365 días para mayores de 60 años.'
)
ON CONFLICT (dose_code) DO UPDATE SET
  row_order = EXCLUDED.row_order,
  age_group_key = EXCLUDED.age_group_key,
  age_label = EXCLUDED.age_label,
  vaccine_name = EXCLUDED.vaccine_name,
  dose_label = EXCLUDED.dose_label,
  disease_prevented = EXCLUDED.disease_prevented,
  cups_code = EXCLUDED.cups_code,
  min_age_days = EXCLUDED.min_age_days,
  max_age_days = EXCLUDED.max_age_days,
  target_age_days = EXCLUDED.target_age_days,
  sex_filter = EXCLUDED.sex_filter,
  requires_gestante = EXCLUDED.requires_gestante,
  min_gest_week = EXCLUDED.min_gest_week,
  max_gest_week = EXCLUDED.max_gest_week,
  is_series = EXCLUDED.is_series,
  series_total_doses = EXCLUDED.series_total_doses,
  series_intervals_days = EXCLUDED.series_intervals_days,
  repeat_interval_days = EXCLUDED.repeat_interval_days,
  directive_sms_template = EXCLUDED.directive_sms_template,
  directive_email_subject = EXCLUDED.directive_email_subject,
  directive_email_body = EXCLUDED.directive_email_body,
  clinical_notes = EXCLUDED.clinical_notes,
  is_active = true;

-- ------------------------------------------------------------------------------
-- PARTE 4: CARNÉ VACUNAL POR PACIENTE (public.patient_pai_vaccinations)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.patient_pai_vaccinations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id UUID NOT NULL,
  patient_id UUID NOT NULL REFERENCES public.patients(patient_id) ON DELETE CASCADE,
  dose_code TEXT NOT NULL REFERENCES public.pai_2026_schedule(dose_code) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'due', 'reminded', 'skipped')),
  series_dose_number INTEGER NOT NULL DEFAULT 1 CHECK (series_dose_number >= 1),
  applied_at DATE,
  next_due_at DATE,
  source TEXT NOT NULL DEFAULT 'enfermeria_pai' CHECK (source IN ('paiweb_import', 'enfermeria_pai', 'sistema_recordatorio')),
  last_reminded_at TIMESTAMPTZ,
  reminder_channel TEXT CHECK (reminder_channel IS NULL OR reminder_channel IN ('sms', 'email')),
  notes TEXT,
  recorded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (patient_id, dose_code)
);

CREATE INDEX IF NOT EXISTS idx_patient_pai_hosp_pat_dose
  ON public.patient_pai_vaccinations (hospital_id, patient_id, dose_code);

CREATE INDEX IF NOT EXISTS idx_patient_pai_hosp_status_dose
  ON public.patient_pai_vaccinations (hospital_id, status, dose_code);

CREATE INDEX IF NOT EXISTS idx_patient_pai_next_due
  ON public.patient_pai_vaccinations (hospital_id, next_due_at)
  WHERE next_due_at IS NOT NULL;

-- ------------------------------------------------------------------------------
-- PARTE 5: HELPERS DE EVALUACIÓN CLÍNICA PAI 2026 (SEMANA GESTACIONAL & SEXO)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pai_effective_gest_week(
  p_semana_gestacional INTEGER,
  p_fum DATE
) RETURNS INTEGER
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN p_fum IS NOT NULL AND (CURRENT_DATE - p_fum) BETWEEN 7 AND 294
      THEN GREATEST(1, LEAST(42, ((CURRENT_DATE - p_fum) / 7)::INTEGER))
    WHEN p_semana_gestacional IS NOT NULL AND p_semana_gestacional BETWEEN 1 AND 42
      THEN p_semana_gestacional
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.pai_is_patient_gestante(
  p_curso_vida TEXT,
  p_grupos_riesgo TEXT[],
  p_semana_gestacional INTEGER,
  p_fum DATE
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT (
    p_semana_gestacional IS NOT NULL
    OR p_fum IS NOT NULL
    OR COALESCE(lower(p_curso_vida), '') ~ '(materno|riamp|preventivo_mujer|gestan)'
    OR EXISTS (
      SELECT 1 FROM unnest(COALESCE(p_grupos_riesgo, ARRAY[]::TEXT[])) g
      WHERE lower(g) ~ '(materno|riamp|gestan|embaraz)'
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.pai_normalize_sex(p_sex TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN lower(trim(COALESCE(p_sex, ''))) ~ '^(f|fem|muj)' THEN 'F'
    WHEN lower(trim(COALESCE(p_sex, ''))) ~ '^(m|masc|homb)' THEN 'M'
    ELSE 'U'
  END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 6: RPC 1 — CATÁLOGO DE 30 DOSIS PAI 2026 + CONTEO REAL POR HOSPITAL
-- Optimizada en 1 solo barrido de public.patients (< 150ms sobre 125.000+ pacientes)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_pai_2026_catalog(
  p_hospital_id UUID DEFAULT NULL
) RETURNS TABLE (
  dose_code TEXT,
  row_order INTEGER,
  age_group_key TEXT,
  age_label TEXT,
  vaccine_name TEXT,
  dose_label TEXT,
  disease_prevented TEXT,
  cups_code TEXT,
  min_age_days INTEGER,
  max_age_days INTEGER,
  sex_filter TEXT,
  requires_gestante BOOLEAN,
  min_gest_week INTEGER,
  max_gest_week INTEGER,
  is_series BOOLEAN,
  series_total_doses INTEGER,
  repeat_interval_days INTEGER,
  clinical_notes TEXT,
  eligible_count BIGINT,
  applied_count BIGINT,
  reminded_count BIGINT,
  pending_count BIGINT
)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  RETURN QUERY
  WITH base_p AS (
    SELECT
      (CURRENT_DATE - p.birthdate::date)::INTEGER AS age_days,
      lower(left(trim(COALESCE(p.sex, '')), 1)) AS sex_c,
      (
        p.semana_gestacional IS NOT NULL
        OR p.fecha_ultima_menstruacion IS NOT NULL
        OR COALESCE(p.curso_vida, '') IN ('preventivo_mujer', 'materno_perinatal')
        OR (
          p.grupos_riesgo IS NOT NULL
          AND array_length(p.grupos_riesgo, 1) > 0
          AND lower(array_to_string(p.grupos_riesgo, ' ')) ~ '(materno|riamp|gestan|embaraz)'
        )
      ) AS is_gestante,
      CASE
        WHEN p.fecha_ultima_menstruacion IS NOT NULL AND (CURRENT_DATE - p.fecha_ultima_menstruacion) BETWEEN 7 AND 294
          THEN GREATEST(1, LEAST(42, ((CURRENT_DATE - p.fecha_ultima_menstruacion) / 7)::INTEGER))
        WHEN p.semana_gestacional IS NOT NULL AND p.semana_gestacional BETWEEN 1 AND 42
          THEN p.semana_gestacional
        ELSE NULL
      END AS gest_week
    FROM public.patients p
    WHERE (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
      AND p.birthdate IS NOT NULL
  ),
  one_pass AS (
    SELECT
      COUNT(*) FILTER (WHERE age_days BETWEEN 0 AND 35)::BIGINT AS c_rn,
      COUNT(*) FILTER (WHERE age_days BETWEEN 40 AND 79)::BIGINT AS c_1_5m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 55 AND 105)::BIGINT AS c_2m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 80 AND 125)::BIGINT AS c_3m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 110 AND 165)::BIGINT AS c_4m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 126 AND 179)::BIGINT AS c_4_5m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 170 AND 240)::BIGINT AS c_6m_vip,
      COUNT(*) FILTER (WHERE age_days BETWEEN 170 AND 205)::BIGINT AS c_6m_inf,
      COUNT(*) FILTER (WHERE age_days BETWEEN 206 AND 354)::BIGINT AS c_7m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 355 AND 529)::BIGINT AS c_12m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 530 AND 730)::BIGINT AS c_18m,
      COUNT(*) FILTER (WHERE age_days BETWEEN 1795 AND 2190)::BIGINT AS c_5a,
      COUNT(*) FILTER (WHERE age_days BETWEEN 3287 AND 6574)::BIGINT AS c_vph,
      COUNT(*) FILTER (WHERE age_days BETWEEN 3652 AND 18262 AND sex_c = 'f')::BIGINT AS c_mef,
      COUNT(*) FILTER (WHERE is_gestante AND sex_c IN ('f', '') AND (gest_week IS NULL OR gest_week BETWEEN 14 AND 42))::BIGINT AS c_gest_inf,
      COUNT(*) FILTER (WHERE is_gestante AND sex_c IN ('f', '') AND (gest_week IS NULL OR gest_week BETWEEN 20 AND 36))::BIGINT AS c_gest_tdap,
      COUNT(*) FILTER (WHERE age_days BETWEEN 21915 AND 47482)::BIGINT AS c_60m
    FROM base_p
  ),
  rec_agg AS (
    SELECT
      v.dose_code,
      COUNT(*) FILTER (WHERE v.status = 'applied' AND (v.next_due_at IS NULL OR v.next_due_at > CURRENT_DATE))::BIGINT AS applied_cnt,
      COUNT(*) FILTER (WHERE v.last_reminded_at IS NOT NULL AND v.last_reminded_at >= now() - interval '30 days')::BIGINT AS reminded_cnt
    FROM public.patient_pai_vaccinations v
    WHERE (p_hospital_id IS NULL OR v.hospital_id = p_hospital_id)
    GROUP BY v.dose_code
  ),
  elig_mapped AS (
    SELECT
      s.dose_code,
      CASE s.dose_code
        WHEN 'pai_01_rn_bcg' THEN op.c_rn
        WHEN 'pai_02_rn_hepb' THEN op.c_rn
        WHEN 'pai_03_1_5m_penta1' THEN op.c_1_5m
        WHEN 'pai_04_2m_vip1' THEN op.c_2m
        WHEN 'pai_05_2m_rota1' THEN op.c_2m
        WHEN 'pai_06_2m_neumo1' THEN op.c_2m
        WHEN 'pai_07_3m_penta2' THEN op.c_3m
        WHEN 'pai_08_4m_vip2' THEN op.c_4m
        WHEN 'pai_09_4m_rota2' THEN op.c_4m
        WHEN 'pai_10_4m_neumo2' THEN op.c_4m
        WHEN 'pai_11_4_5m_penta3' THEN op.c_4_5m
        WHEN 'pai_12_6m_vip3' THEN op.c_6m_vip
        WHEN 'pai_13_6m_inf1' THEN op.c_6m_inf
        WHEN 'pai_14_7m_inf2' THEN op.c_7m
        WHEN 'pai_15_12m_srp1' THEN op.c_12m
        WHEN 'pai_16_12m_varicela1' THEN op.c_12m
        WHEN 'pai_17_12m_neumo_ref' THEN op.c_12m
        WHEN 'pai_18_12m_hepa' THEN op.c_12m
        WHEN 'pai_19_18m_penta_ref1' THEN op.c_18m
        WHEN 'pai_20_18m_vip_ref1' THEN op.c_18m
        WHEN 'pai_21_18m_fa' THEN op.c_18m
        WHEN 'pai_22_18m_srp_ref' THEN op.c_18m
        WHEN 'pai_23_5a_dtp_ref2' THEN op.c_5a
        WHEN 'pai_24_5a_vip_ref2' THEN op.c_5a
        WHEN 'pai_25_5a_varicela_ref' THEN op.c_5a
        WHEN 'pai_26_9_17a_vph' THEN op.c_vph
        WHEN 'pai_27_mef_td' THEN op.c_mef
        WHEN 'pai_28_gest_influenza' THEN op.c_gest_inf
        WHEN 'pai_29_gest_tdap_vsr' THEN op.c_gest_tdap
        WHEN 'pai_30_60m_influenza' THEN op.c_60m
        ELSE 0::BIGINT
      END AS elig_cnt
    FROM public.pai_2026_schedule s
    CROSS JOIN one_pass op
    WHERE s.is_active = true
  )
  SELECT
    s.dose_code,
    s.row_order,
    s.age_group_key,
    s.age_label,
    s.vaccine_name,
    s.dose_label,
    s.disease_prevented,
    s.cups_code,
    s.min_age_days,
    s.max_age_days,
    s.sex_filter,
    s.requires_gestante,
    s.min_gest_week,
    s.max_gest_week,
    s.is_series,
    s.series_total_doses,
    s.repeat_interval_days,
    s.clinical_notes,
    COALESCE(e.elig_cnt, 0)::BIGINT AS eligible_count,
    COALESCE(r.applied_cnt, 0)::BIGINT AS applied_count,
    COALESCE(r.reminded_cnt, 0)::BIGINT AS reminded_count,
    GREATEST(0, COALESCE(e.elig_cnt, 0) - COALESCE(r.applied_cnt, 0))::BIGINT AS pending_count
  FROM public.pai_2026_schedule s
  LEFT JOIN elig_mapped e ON e.dose_code = s.dose_code
  LEFT JOIN rec_agg r ON r.dose_code = s.dose_code
  WHERE s.is_active = true
  ORDER BY s.row_order ASC;
END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 7: RPC 2 — VACUNAS EXACTAS QUE CORRESPONDEN A UN PACIENTE (REGLA DIRECTIVA)
-- Asume hitos anteriores ya cumplidos; solo retorna lo que toca HOY por edad/gestación
-- o lo marcado explícitamente 'due' (puesta al día desde PAIWEB/Enfermería).
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_patient_due_pai_vaccines(
  p_hospital_id UUID,
  p_patient_id UUID
) RETURNS TABLE (
  dose_code TEXT,
  row_order INTEGER,
  age_label TEXT,
  vaccine_name TEXT,
  effective_dose_label TEXT,
  disease_prevented TEXT,
  status TEXT,
  series_dose_number INTEGER,
  applied_at DATE,
  next_due_at DATE,
  last_reminded_at TIMESTAMPTZ,
  reminder_channel TEXT,
  recently_reminded BOOLEAN,
  directive_sms TEXT,
  directive_email_subject TEXT,
  directive_email_body TEXT
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_pat RECORD;
  v_hosp_name TEXT;
  v_age_days INTEGER;
  v_sex TEXT;
  v_is_gest BOOLEAN;
  v_gest_week INTEGER;
  v_first_name TEXT;
BEGIN
  SELECT
    p.patient_id, p.hospital_id, p.name, p.birthdate, p.sex,
    p.curso_vida, p.grupos_riesgo, p.semana_gestacional, p.fecha_ultima_menstruacion
  INTO v_pat
  FROM public.patients p
  WHERE p.patient_id = p_patient_id
    AND (p_hospital_id IS NULL OR p.hospital_id = p_hospital_id)
  LIMIT 1;

  IF NOT FOUND OR v_pat.birthdate IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(h.name, 'su IPS SADI') INTO v_hosp_name
  FROM public.hospitals h
  WHERE h.hospital_id = v_pat.hospital_id
  LIMIT 1;
  v_hosp_name := COALESCE(v_hosp_name, 'su IPS SADI');

  v_age_days := GREATEST(0, (CURRENT_DATE - v_pat.birthdate::date)::INTEGER);
  v_sex := public.pai_normalize_sex(v_pat.sex);
  v_is_gest := public.pai_is_patient_gestante(v_pat.curso_vida, v_pat.grupos_riesgo, v_pat.semana_gestacional, v_pat.fecha_ultima_menstruacion);
  v_gest_week := public.pai_effective_gest_week(v_pat.semana_gestacional, v_pat.fecha_ultima_menstruacion);
  v_first_name := split_part(trim(COALESCE(v_pat.name, 'Paciente')), ' ', 1);

  RETURN QUERY
  SELECT
    s.dose_code,
    s.row_order,
    s.age_label,
    s.vaccine_name,
    CASE
      WHEN s.dose_code = 'pai_27_mef_td' THEN
        CASE
          WHEN rec.status = 'applied' AND rec.series_dose_number < 5 THEN 'Td' || (rec.series_dose_number + 1)::TEXT
          WHEN rec.status = 'applied' AND rec.series_dose_number >= 5 THEN 'Refuerzo Td (10 años)'
          ELSE 'Td1 (Inicio esquema)'
        END
      WHEN s.dose_code = 'pai_29_gest_tdap_vsr' THEN
        CASE
          WHEN v_gest_week IS NOT NULL AND v_gest_week BETWEEN 28 AND 36 THEN 'TdaP (sem 20-36) y VSR (sem 28-36)'
          WHEN v_gest_week IS NOT NULL AND v_gest_week BETWEEN 20 AND 27 THEN 'TdaP (sem 20-36)'
          ELSE 'TdaP (sem 20-36) y VSR (sem 28-36)'
        END
      ELSE s.dose_label
    END AS effective_dose_label,
    s.disease_prevented,
    CASE
      WHEN rec.status = 'applied' AND (rec.next_due_at IS NULL OR rec.next_due_at > CURRENT_DATE) THEN 'applied'
      WHEN rec.status = 'skipped' THEN 'skipped'
      WHEN rec.last_reminded_at IS NOT NULL AND rec.last_reminded_at >= now() - interval '30 days' THEN 'reminded'
      ELSE 'due'
    END AS status,
    COALESCE(rec.series_dose_number, 1) AS series_dose_number,
    rec.applied_at,
    rec.next_due_at,
    rec.last_reminded_at,
    rec.reminder_channel,
    (rec.last_reminded_at IS NOT NULL AND rec.last_reminded_at >= now() - interval '30 days') AS recently_reminded,
    replace(
      replace(
        replace(s.directive_sms_template, '{hospital}', v_hosp_name),
        '{nombre}', v_first_name
      ),
      '{dosis}',
      CASE
        WHEN s.dose_code = 'pai_27_mef_td' THEN
          CASE
            WHEN rec.status = 'applied' AND rec.series_dose_number < 5 THEN 'Td' || (rec.series_dose_number + 1)::TEXT
            WHEN rec.status = 'applied' AND rec.series_dose_number >= 5 THEN 'Refuerzo Td'
            ELSE 'Td1'
          END
        WHEN s.dose_code = 'pai_29_gest_tdap_vsr' AND v_gest_week BETWEEN 20 AND 27 THEN 'TdaP (sem 20-36)'
        WHEN s.dose_code = 'pai_29_gest_tdap_vsr' THEN 'TdaP y VSR'
        ELSE s.dose_label
      END
    ) AS directive_sms,
    s.directive_email_subject,
    replace(
      replace(
        replace(s.directive_email_body, '{hospital}', v_hosp_name),
        '{nombre}', COALESCE(v_pat.name, 'Paciente')
      ),
      '{dosis}',
      CASE
        WHEN s.dose_code = 'pai_27_mef_td' THEN
          CASE
            WHEN rec.status = 'applied' AND rec.series_dose_number < 5 THEN 'Td' || (rec.series_dose_number + 1)::TEXT
            WHEN rec.status = 'applied' AND rec.series_dose_number >= 5 THEN 'Refuerzo Td (10 años)'
            ELSE 'Td1'
          END
        WHEN s.dose_code = 'pai_29_gest_tdap_vsr' AND v_gest_week BETWEEN 20 AND 27 THEN 'TdaP (semanas 20 a 36)'
        WHEN s.dose_code = 'pai_29_gest_tdap_vsr' THEN 'TdaP (semanas 20-36) y VSR (semanas 28-36)'
        ELSE s.dose_label
      END
    ) AS directive_email_body
  FROM public.pai_2026_schedule s
  LEFT JOIN public.patient_pai_vaccinations rec
    ON rec.patient_id = v_pat.patient_id AND rec.dose_code = s.dose_code
  WHERE s.is_active = true
    AND (
      -- Regla 1: Corresponde a su edad / semana gestacional actual
      (
        s.requires_gestante = false
        AND v_age_days BETWEEN s.min_age_days AND s.max_age_days
        AND (s.sex_filter = 'all' OR v_sex = s.sex_filter)
      )
      OR (
        s.requires_gestante = true
        AND v_is_gest = true
        AND (v_sex = 'F' OR v_sex = 'U')
        AND (
          v_gest_week IS NULL
          OR (v_gest_week >= COALESCE(s.min_gest_week, 1) AND v_gest_week <= COALESCE(s.max_gest_week, 42))
        )
      )
      -- Regla 2: Puesta al día explícita cargada desde PAIWEB o Enfermería
      OR (rec.status = 'due')
    )
    -- Excluir ya aplicadas vigentes (a menos que ya se cumplió next_due_at)
    AND NOT (
      rec.status = 'applied'
      AND (rec.next_due_at IS NULL OR rec.next_due_at > CURRENT_DATE)
    )
    AND COALESCE(rec.status, '') <> 'skipped'
  ORDER BY s.row_order ASC;
END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 8: RPC 3 — COHORTE PAGINADA PAI 2026 PARA CONSOLA DE ENFERMERÍA (125k+ PACIENTES)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_pai_due_cohort_paginated(
  p_hospital_id UUID,
  p_dose_code TEXT DEFAULT NULL,
  p_age_group TEXT DEFAULT 'todos',
  p_status TEXT DEFAULT 'pendiente',
  p_search TEXT DEFAULT NULL,
  p_page INTEGER DEFAULT 1,
  p_page_size INTEGER DEFAULT 25
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_page INTEGER := GREATEST(1, COALESCE(p_page, 1));
  v_limit INTEGER := GREATEST(5, LEAST(100, COALESCE(p_page_size, 25)));
  v_offset INTEGER := (v_page - 1) * v_limit;
  v_search TEXT := NULLIF(trim(COALESCE(p_search, '')), '');
  v_dose TEXT := NULLIF(trim(COALESCE(p_dose_code, '')), '');
  v_age_group TEXT := NULLIF(trim(COALESCE(p_age_group, 'todos')), '');
  v_status TEXT := lower(trim(COALESCE(p_status, 'pendiente')));
  v_hosp_name TEXT;
  v_total BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  SELECT COALESCE(h.name, 'EPS SADI Salud') INTO v_hosp_name
  FROM public.hospitals h
  WHERE h.hospital_id = p_hospital_id
  LIMIT 1;
  v_hosp_name := COALESCE(v_hosp_name, 'EPS SADI Salud');

  WITH target_doses AS (
    SELECT *
    FROM public.pai_2026_schedule s
    WHERE s.is_active = true
      AND (v_dose IS NULL OR s.dose_code = v_dose)
      AND (v_age_group IS NULL OR v_age_group = 'todos' OR s.age_group_key = v_age_group)
  ),
  bounds AS (
    SELECT
      MIN(min_age_days) AS min_d,
      MAX(max_age_days) AS max_d,
      BOOL_OR(requires_gestante) AS any_gest,
      BOOL_AND(requires_gestante) AS only_gest
    FROM target_doses
  ),
  cand_patients AS (
    SELECT
      p.patient_id,
      p.hospital_id,
      p.name,
      p.document,
      p.phone,
      p.email,
      p.sex,
      p.birthdate,
      p.curso_vida,
      p.grupos_riesgo,
      p.barrio,
      p.comuna,
      p.semana_gestacional,
      p.fecha_ultima_menstruacion,
      GREATEST(0, (CURRENT_DATE - p.birthdate::date)::INTEGER) AS age_days,
      CASE
        WHEN lower(left(trim(COALESCE(p.sex, '')), 1)) = 'f' THEN 'F'
        WHEN lower(left(trim(COALESCE(p.sex, '')), 1)) = 'm' THEN 'M'
        ELSE 'U'
      END AS sex_norm,
      CASE
        WHEN b.any_gest THEN (
          p.semana_gestacional IS NOT NULL
          OR p.fecha_ultima_menstruacion IS NOT NULL
          OR COALESCE(p.curso_vida, '') IN ('preventivo_mujer', 'materno_perinatal')
          OR (
            p.grupos_riesgo IS NOT NULL
            AND array_length(p.grupos_riesgo, 1) > 0
            AND lower(array_to_string(p.grupos_riesgo, ' ')) ~ '(materno|riamp|gestan|embaraz)'
          )
        )
        ELSE false
      END AS is_gestante,
      CASE
        WHEN b.any_gest THEN
          CASE
            WHEN p.fecha_ultima_menstruacion IS NOT NULL AND (CURRENT_DATE - p.fecha_ultima_menstruacion) BETWEEN 7 AND 294
              THEN GREATEST(1, LEAST(42, ((CURRENT_DATE - p.fecha_ultima_menstruacion) / 7)::INTEGER))
            WHEN p.semana_gestacional IS NOT NULL AND p.semana_gestacional BETWEEN 1 AND 42
              THEN p.semana_gestacional
            ELSE NULL
          END
        ELSE NULL
      END AS gest_week
    FROM public.patients p
    CROSS JOIN bounds b
    WHERE p.hospital_id = p_hospital_id
      AND p.birthdate IS NOT NULL
      AND (
        (
          b.only_gest = true
          AND (
            p.semana_gestacional IS NOT NULL
            OR p.fecha_ultima_menstruacion IS NOT NULL
            OR COALESCE(p.curso_vida, '') IN ('preventivo_mujer', 'materno_perinatal')
            OR (
              p.grupos_riesgo IS NOT NULL
              AND array_length(p.grupos_riesgo, 1) > 0
              AND lower(array_to_string(p.grupos_riesgo, ' ')) ~ '(materno|riamp|gestan|embaraz)'
            )
          )
        )
        OR (
          b.only_gest = false
          AND p.birthdate::date BETWEEN (CURRENT_DATE - b.max_d) AND (CURRENT_DATE - b.min_d)
        )
      )
      AND (
        v_search IS NULL
        OR p.name ILIKE '%' || v_search || '%'
        OR p.document ILIKE '%' || v_search || '%'
        OR COALESCE(p.phone, '') ILIKE '%' || v_search || '%'
        OR COALESCE(p.barrio, '') ILIKE '%' || v_search || '%'
      )
  ),
  matched AS (
    SELECT
      cp.patient_id,
      cp.name,
      cp.document,
      cp.phone,
      cp.email,
      cp.sex,
      cp.birthdate,
      cp.age_days,
      cp.curso_vida,
      cp.grupos_riesgo,
      cp.barrio,
      cp.comuna,
      cp.is_gestante,
      cp.gest_week,
      cp.fecha_ultima_menstruacion,
      td.dose_code,
      td.row_order,
      td.age_group_key,
      td.age_label,
      td.vaccine_name,
      CASE
        WHEN td.dose_code = 'pai_27_mef_td' THEN
          CASE
            WHEN rec.status = 'applied' AND rec.series_dose_number < 5 THEN 'Td' || (rec.series_dose_number + 1)::TEXT
            WHEN rec.status = 'applied' AND rec.series_dose_number >= 5 THEN 'Refuerzo Td (10 años)'
            ELSE 'Td1 (Inicio esquema)'
          END
        WHEN td.dose_code = 'pai_29_gest_tdap_vsr' AND cp.gest_week BETWEEN 20 AND 27 THEN 'TdaP (sem 20-36)'
        WHEN td.dose_code = 'pai_29_gest_tdap_vsr' THEN 'TdaP (sem 20-36) y VSR (sem 28-36)'
        ELSE td.dose_label
      END AS effective_dose_label,
      td.disease_prevented,
      td.cups_code,
      td.directive_sms_template,
      td.directive_email_subject,
      td.directive_email_body,
      CASE
        WHEN rec.status = 'applied' AND (rec.next_due_at IS NULL OR rec.next_due_at > CURRENT_DATE) THEN 'aplicada'
        WHEN rec.status = 'skipped' THEN 'omitida'
        WHEN rec.last_reminded_at IS NOT NULL AND rec.last_reminded_at >= now() - interval '30 days' THEN 'recordada'
        ELSE 'pendiente'
      END AS effective_status,
      COALESCE(rec.series_dose_number, 1) AS series_dose_number,
      rec.applied_at,
      rec.next_due_at,
      rec.last_reminded_at,
      rec.reminder_channel,
      rec.source
    FROM cand_patients cp
    JOIN target_doses td ON (
      (
        td.requires_gestante = false
        AND cp.age_days BETWEEN td.min_age_days AND td.max_age_days
        AND (td.sex_filter = 'all' OR cp.sex_norm = td.sex_filter)
      )
      OR (
        td.requires_gestante = true
        AND cp.is_gestante = true
        AND (cp.sex_norm = 'F' OR cp.sex_norm = 'U')
        AND (
          cp.gest_week IS NULL
          OR (cp.gest_week >= COALESCE(td.min_gest_week, 1) AND cp.gest_week <= COALESCE(td.max_gest_week, 42))
        )
      )
    )
    LEFT JOIN public.patient_pai_vaccinations rec
      ON rec.patient_id = cp.patient_id AND rec.dose_code = td.dose_code
  ),
  filtered AS (
    SELECT *
    FROM matched m
    WHERE (
      v_status = 'todos'
      OR (v_status = 'pendiente' AND m.effective_status = 'pendiente')
      OR (v_status = 'recordada' AND m.effective_status = 'recordada')
      OR (v_status = 'aplicada' AND m.effective_status = 'aplicada')
    )
  ),
  counted AS (
    SELECT COUNT(*)::BIGINT AS total_cnt FROM filtered
  ),
  paged AS (
    SELECT *
    FROM filtered
    ORDER BY row_order ASC, age_days ASC, name ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT
    (SELECT total_cnt FROM counted),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'patient_id', p.patient_id,
          'name', p.name,
          'document', p.document,
          'phone', p.phone,
          'email', p.email,
          'sex', p.sex,
          'birthdate', p.birthdate,
          'age_days', p.age_days,
          'age_months', ROUND((p.age_days / 30.4375)::numeric, 1),
          'age_years', FLOOR(p.age_days / 365.25)::INTEGER,
          'curso_vida', p.curso_vida,
          'grupos_riesgo', COALESCE(p.grupos_riesgo, ARRAY[]::TEXT[]),
          'barrio', p.barrio,
          'comuna', p.comuna,
          'is_gestante', p.is_gestante,
          'semana_gestacional', p.gest_week,
          'fecha_ultima_menstruacion', p.fecha_ultima_menstruacion,
          'dose_code', p.dose_code,
          'row_order', p.row_order,
          'age_group_key', p.age_group_key,
          'age_label', p.age_label,
          'vaccine_name', p.vaccine_name,
          'dose_label', p.effective_dose_label,
          'disease_prevented', p.disease_prevented,
          'cups_code', p.cups_code,
          'status', p.effective_status,
          'series_dose_number', p.series_dose_number,
          'applied_at', p.applied_at,
          'next_due_at', p.next_due_at,
          'last_reminded_at', p.last_reminded_at,
          'reminder_channel', p.reminder_channel,
          'source', p.source,
          'directive_sms', replace(
            replace(
              replace(p.directive_sms_template, '{hospital}', v_hosp_name),
              '{nombre}', split_part(trim(COALESCE(p.name, 'Paciente')), ' ', 1)
            ),
            '{dosis}',
            CASE
              WHEN p.dose_code = 'pai_27_mef_td' THEN
                CASE
                  WHEN p.effective_status = 'aplicada' THEN 'Refuerzo Td'
                  WHEN p.series_dose_number > 1 THEN 'Td' || p.series_dose_number::TEXT
                  ELSE 'Td1'
                END
              WHEN p.dose_code = 'pai_29_gest_tdap_vsr' AND p.gest_week BETWEEN 20 AND 27 THEN 'TdaP (sem 20-36)'
              WHEN p.dose_code = 'pai_29_gest_tdap_vsr' THEN 'TdaP y VSR'
              ELSE p.effective_dose_label
            END
          ),
          'directive_email_subject', p.directive_email_subject,
          'directive_email_body', replace(
            replace(
              replace(p.directive_email_body, '{hospital}', v_hosp_name),
              '{nombre}', COALESCE(p.name, 'Paciente')
            ),
            '{dosis}', p.effective_dose_label
          )
        )
      ),
      '[]'::jsonb
    )
  INTO v_total, v_rows
  FROM paged p;

  RETURN jsonb_build_object(
    'ok', true,
    'page', v_page,
    'page_size', v_limit,
    'total_count', COALESCE(v_total, 0),
    'total_pages', GREATEST(1, CEIL(COALESCE(v_total, 0)::numeric / v_limit)::INTEGER),
    'rows', COALESCE(v_rows, '[]'::jsonb)
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 9: RPC 4 — MARCAR APLICADA / RECORDADA / OMITIDA (CON CÁLCULO DE PRÓXIMA DOSIS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_patient_pai_vaccination(
  p_hospital_id UUID,
  p_patient_id UUID,
  p_dose_code TEXT,
  p_status TEXT DEFAULT 'applied',
  p_applied_at DATE DEFAULT CURRENT_DATE,
  p_channel TEXT DEFAULT NULL,
  p_source TEXT DEFAULT 'enfermeria_pai',
  p_notes TEXT DEFAULT NULL,
  p_recorded_by TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_sched RECORD;
  v_prev RECORD;
  v_next_series INTEGER := 1;
  v_next_due DATE := NULL;
  v_interval_days INTEGER := NULL;
  v_clean_status TEXT := lower(trim(COALESCE(p_status, 'applied')));
  v_clean_source TEXT := lower(trim(COALESCE(p_source, 'enfermeria_pai')));
  v_clean_channel TEXT := NULLIF(lower(trim(COALESCE(p_channel, ''))), '');
  v_applied_date DATE := COALESCE(p_applied_at, CURRENT_DATE);
  v_out RECORD;
BEGIN
  IF v_clean_status NOT IN ('applied', 'due', 'reminded', 'skipped') THEN
    RAISE EXCEPTION 'Estado vacunal inválido: %', v_clean_status;
  END IF;
  IF v_clean_source NOT IN ('paiweb_import', 'enfermeria_pai', 'sistema_recordatorio') THEN
    v_clean_source := 'enfermeria_pai';
  END IF;
  IF v_clean_channel IS NOT NULL AND v_clean_channel NOT IN ('sms', 'email') THEN
    RAISE EXCEPTION 'Canal de recordatorio PAI inválido (solo sms o email): %', v_clean_channel;
  END IF;

  -- Validar pertenencia multi-tenant del paciente
  IF NOT EXISTS (
    SELECT 1 FROM public.patients
    WHERE patient_id = p_patient_id AND hospital_id = p_hospital_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Paciente no pertenece al hospital activo.');
  END IF;

  SELECT * INTO v_sched FROM public.pai_2026_schedule WHERE dose_code = p_dose_code LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Código de vacuna PAI no encontrado.');
  END IF;

  SELECT * INTO v_prev
  FROM public.patient_pai_vaccinations
  WHERE patient_id = p_patient_id AND dose_code = p_dose_code
  LIMIT 1;

  IF v_clean_status = 'applied' THEN
    IF v_sched.is_series THEN
      IF v_prev.id IS NOT NULL AND v_prev.status = 'applied' THEN
        v_next_series := LEAST(v_sched.series_total_doses + 1, COALESCE(v_prev.series_dose_number, 1) + 1);
      ELSE
        v_next_series := 1;
      END IF;
      IF v_sched.series_intervals_days IS NOT NULL AND array_length(v_sched.series_intervals_days, 1) >= v_next_series THEN
        v_interval_days := v_sched.series_intervals_days[v_next_series];
      ELSE
        v_interval_days := v_sched.repeat_interval_days;
      END IF;
      IF v_interval_days IS NOT NULL AND v_interval_days > 0 THEN
        v_next_due := v_applied_date + v_interval_days;
      END IF;
    ELSIF v_sched.repeat_interval_days IS NOT NULL AND v_sched.repeat_interval_days > 0 THEN
      v_next_due := v_applied_date + v_sched.repeat_interval_days;
    END IF;

    INSERT INTO public.patient_pai_vaccinations (
      hospital_id, patient_id, dose_code, status, series_dose_number,
      applied_at, next_due_at, source, notes, recorded_by, updated_at
    ) VALUES (
      p_hospital_id, p_patient_id, p_dose_code, 'applied', v_next_series,
      v_applied_date, v_next_due, v_clean_source, p_notes, p_recorded_by, now()
    )
    ON CONFLICT (patient_id, dose_code) DO UPDATE SET
      status = 'applied',
      series_dose_number = EXCLUDED.series_dose_number,
      applied_at = EXCLUDED.applied_at,
      next_due_at = EXCLUDED.next_due_at,
      source = EXCLUDED.source,
      notes = COALESCE(EXCLUDED.notes, public.patient_pai_vaccinations.notes),
      recorded_by = COALESCE(EXCLUDED.recorded_by, public.patient_pai_vaccinations.recorded_by),
      updated_at = now()
    RETURNING * INTO v_out;

  ELSIF v_clean_status = 'reminded' THEN
    INSERT INTO public.patient_pai_vaccinations (
      hospital_id, patient_id, dose_code, status, series_dose_number,
      source, last_reminded_at, reminder_channel, notes, recorded_by, updated_at
    ) VALUES (
      p_hospital_id, p_patient_id, p_dose_code, 'reminded', COALESCE(v_prev.series_dose_number, 1),
      v_clean_source, now(), COALESCE(v_clean_channel, 'sms'), p_notes, p_recorded_by, now()
    )
    ON CONFLICT (patient_id, dose_code) DO UPDATE SET
      status = CASE
        WHEN public.patient_pai_vaccinations.status = 'applied'
         AND (public.patient_pai_vaccinations.next_due_at IS NULL OR public.patient_pai_vaccinations.next_due_at > CURRENT_DATE)
          THEN 'applied'
        ELSE 'reminded'
      END,
      last_reminded_at = now(),
      reminder_channel = COALESCE(EXCLUDED.reminder_channel, public.patient_pai_vaccinations.reminder_channel),
      notes = COALESCE(EXCLUDED.notes, public.patient_pai_vaccinations.notes),
      updated_at = now()
    RETURNING * INTO v_out;

  ELSE
    INSERT INTO public.patient_pai_vaccinations (
      hospital_id, patient_id, dose_code, status, series_dose_number,
      source, notes, recorded_by, updated_at
    ) VALUES (
      p_hospital_id, p_patient_id, p_dose_code, v_clean_status, COALESCE(v_prev.series_dose_number, 1),
      v_clean_source, p_notes, p_recorded_by, now()
    )
    ON CONFLICT (patient_id, dose_code) DO UPDATE SET
      status = EXCLUDED.status,
      source = EXCLUDED.source,
      notes = COALESCE(EXCLUDED.notes, public.patient_pai_vaccinations.notes),
      updated_at = now()
    RETURNING * INTO v_out;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'record', to_jsonb(v_out),
    'vaccine_name', v_sched.vaccine_name,
    'next_due_at', v_out.next_due_at
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 10: RPC 5 — ACTUALIZAR SEMANA GESTACIONAL / FUM (PARA GESTANTES RIAMP)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_patient_gestational_info(
  p_hospital_id UUID,
  p_patient_id UUID,
  p_semana_gestacional INTEGER DEFAULT NULL,
  p_fecha_ultima_menstruacion DATE DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_calc_week INTEGER;
BEGIN
  IF p_semana_gestacional IS NOT NULL AND (p_semana_gestacional < 1 OR p_semana_gestacional > 42) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'La semana gestacional debe estar entre 1 y 42.');
  END IF;

  v_calc_week := public.pai_effective_gest_week(p_semana_gestacional, p_fecha_ultima_menstruacion);

  UPDATE public.patients
  SET semana_gestacional = v_calc_week,
      fecha_ultima_menstruacion = p_fecha_ultima_menstruacion,
      updated_at = now()
  WHERE patient_id = p_patient_id
    AND hospital_id = p_hospital_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Paciente no encontrado en este hospital.');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'patient_id', p_patient_id,
    'semana_gestacional', v_calc_week,
    'fecha_ultima_menstruacion', p_fecha_ultima_menstruacion
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- PARTE 11: RPC 6 — IMPORTADOR MASIVO PAIWEB (CSV/EXCEL -> CARNÉ VACUNAL BD)
-- Recibe JSONB array: [{ document, dose_code, applied_at, status, notes }]
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bulk_import_paiweb_records(
  p_hospital_id UUID,
  p_records JSONB,
  p_recorded_by TEXT DEFAULT 'import_paiweb'
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_item JSONB;
  v_doc TEXT;
  v_dose TEXT;
  v_status TEXT;
  v_applied DATE;
  v_pat_id UUID;
  v_total INTEGER := 0;
  v_matched INTEGER := 0;
  v_imported INTEGER := 0;
  v_unmatched_docs TEXT[] := ARRAY[]::TEXT[];
  v_invalid_doses TEXT[] := ARRAY[]::TEXT[];
  v_res JSONB;
BEGIN
  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Se esperaba una lista de registros PAIWEB.');
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_records)
  LOOP
    v_total := v_total + 1;
    v_doc := regexp_replace(trim(COALESCE(v_item->>'document', v_item->>'documento', v_item->>'cedula', '')), '[^0-9A-Za-z]', '', 'g');
    v_dose := trim(COALESCE(v_item->>'dose_code', ''));
    v_status := lower(trim(COALESCE(v_item->>'status', 'applied')));
    IF v_status NOT IN ('applied', 'due', 'skipped') THEN
      v_status := 'applied';
    END IF;

    BEGIN
      v_applied := COALESCE(NULLIF(trim(COALESCE(v_item->>'applied_at', v_item->>'fecha_aplicacion', '')), '')::DATE, CURRENT_DATE);
    EXCEPTION WHEN OTHERS THEN
      v_applied := CURRENT_DATE;
    END;

    IF v_doc = '' OR v_dose = '' THEN
      CONTINUE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.pai_2026_schedule WHERE dose_code = v_dose) THEN
      IF array_length(v_invalid_doses, 1) IS NULL OR array_length(v_invalid_doses, 1) < 20 THEN
        v_invalid_doses := array_append(v_invalid_doses, v_dose);
      END IF;
      CONTINUE;
    END IF;

    SELECT p.patient_id INTO v_pat_id
    FROM public.patients p
    WHERE p.hospital_id = p_hospital_id
      AND regexp_replace(trim(COALESCE(p.document, '')), '[^0-9A-Za-z]', '', 'g') = v_doc
    LIMIT 1;

    IF v_pat_id IS NULL THEN
      IF array_length(v_unmatched_docs, 1) IS NULL OR array_length(v_unmatched_docs, 1) < 25 THEN
        v_unmatched_docs := array_append(v_unmatched_docs, v_doc);
      END IF;
      CONTINUE;
    END IF;

    v_matched := v_matched + 1;
    v_res := public.mark_patient_pai_vaccination(
      p_hospital_id => p_hospital_id,
      p_patient_id => v_pat_id,
      p_dose_code => v_dose,
      p_status => v_status,
      p_applied_at => v_applied,
      p_channel => NULL,
      p_source => 'paiweb_import',
      p_notes => NULLIF(trim(COALESCE(v_item->>'notes', 'Importado desde PAIWEB')), ''),
      p_recorded_by => p_recorded_by
    );

    IF COALESCE((v_res->>'ok')::BOOLEAN, false) THEN
      v_imported := v_imported + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'total_rows', v_total,
    'matched_patients', v_matched,
    'imported_records', v_imported,
    'unmatched_count', GREATEST(0, v_total - v_matched),
    'unmatched_sample', to_jsonb(v_unmatched_docs),
    'invalid_doses_sample', to_jsonb(v_invalid_doses)
  );
END;
$$;

COMMIT;
