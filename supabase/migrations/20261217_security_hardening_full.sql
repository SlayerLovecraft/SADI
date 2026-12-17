-- ==============================================================================
-- SADI · Migración Integral de Seguridad y Endurecimiento (P0 + P1 + P2)
-- Fecha: 2026-12-17
-- Cubre:
--   - AUTH-001 / DATA-001: Eliminación de public.patients.password (texto plano),
--     hash bcrypt in-place de public.staff.doctor_password + trigger automático,
--     y retiro de contraseñas maestras en doctor_login().
--   - AUTH-003: Tabla auth.recovery_tokens (enlaces de recuperación de un solo uso).
--   - AUTH-004: Tabla auth.sessions (sesiones revocables + rotación de refresh token).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ------------------------------------------------------------------------------
-- 1. Sesiones revocables y tokens de recuperación de un solo uso (auth.*)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  user_type TEXT NOT NULL DEFAULT 'hospital' CHECK (user_type IN ('hospital', 'doctor', 'patient')),
  app_role TEXT NOT NULL DEFAULT 'hospital_admin',
  hospital_id UUID NULL,
  refresh_jti TEXT NOT NULL,
  ip_address TEXT NULL,
  user_agent TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth.sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_refresh_jti ON auth.sessions (refresh_jti);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_active ON auth.sessions (id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS auth.recovery_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  token_jti TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_recovery_user_id ON auth.recovery_tokens (user_id);

GRANT USAGE ON SCHEMA auth TO sadi_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.sessions TO sadi_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.recovery_tokens TO sadi_app;

-- ------------------------------------------------------------------------------
-- 2. DATA-001: Migrar contraseñas de pacientes a password_hash (bcrypt) y
--    eliminar completamente la columna en texto plano public.patients.password
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'patients' AND column_name = 'password'
  ) THEN
    -- Respaldar como bcrypt cualquier fila que solo tuviera password en claro
    UPDATE public.patients
    SET password_hash = CASE
      WHEN password LIKE '$2%' THEN password
      ELSE crypt(password, gen_salt('bf', 10))
    END
    WHERE (password_hash IS NULL OR trim(password_hash) = '')
      AND password IS NOT NULL
      AND trim(password) <> '';
  END IF;
END $$;

-- Reescribir funciones heredadas de pacientes para usar exclusivamente password_hash (bcrypt)
DROP FUNCTION IF EXISTS public.patient_login(text, text);
CREATE OR REPLACE FUNCTION public.patient_login(p_identifier text, p_password text)
RETURNS TABLE(
  success boolean,
  message text,
  patient_id uuid,
  email text,
  name text,
  document text,
  phone text,
  hospital_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  p RECORD;
  v_norm TEXT := lower(trim(coalesce(p_identifier, '')));
BEGIN
  IF v_norm = '' OR coalesce(p_password, '') = '' THEN
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID;
    RETURN;
  END IF;

  SELECT pt.patient_id, pt.email, pt.name, pt.document, pt.phone, pt.hospital_id, pt.password_hash
  INTO p
  FROM public.patients pt
  WHERE lower(coalesce(pt.email, '')) = v_norm
     OR trim(coalesce(pt.document, '')) = trim(coalesce(p_identifier, ''))
  LIMIT 1;

  IF p.patient_id IS NULL OR coalesce(p.password_hash, '') = '' THEN
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID;
    RETURN;
  END IF;

  IF crypt(p_password, p.password_hash) <> p.password_hash THEN
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    TRUE,
    'OK'::TEXT,
    p.patient_id,
    p.email::TEXT,
    p.name::TEXT,
    p.document::TEXT,
    p.phone::TEXT,
    p.hospital_id;
END;
$function$;

DROP FUNCTION IF EXISTS public.patient_change_password(uuid, text, text);
CREATE OR REPLACE FUNCTION public.patient_change_password(
  p_patient_id uuid,
  p_current_password text,
  p_new_password text
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN QUERY SELECT * FROM public.change_patient_password(p_patient_id, p_current_password, p_new_password);
END;
$function$;

DROP FUNCTION IF EXISTS public.reset_patient_password(uuid, character varying);
CREATE OR REPLACE FUNCTION public.reset_patient_password(
  p_patient_id uuid,
  p_new_password character varying DEFAULT NULL::character varying
)
RETURNS TABLE(success boolean, temporary_password character varying, message character varying)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_doc TEXT;
  v_final_password VARCHAR(100);
  v_hashed TEXT;
BEGIN
  SELECT document INTO v_doc FROM public.patients WHERE patient_id = p_patient_id LIMIT 1;
  IF v_doc IS NULL THEN
    RETURN QUERY SELECT FALSE, NULL::VARCHAR(100), 'Paciente no encontrado'::VARCHAR(200);
    RETURN;
  END IF;

  v_final_password := COALESCE(NULLIF(trim(coalesce(p_new_password, '')), ''), encode(gen_random_bytes(9), 'base64'));
  v_hashed := crypt(v_final_password, gen_salt('bf', 10));

  UPDATE public.patients
  SET password_hash = v_hashed,
      must_change_password = TRUE,
      password_changed_at = now(),
      updated_at = now()
  WHERE patient_id = p_patient_id;

  RETURN QUERY SELECT TRUE, v_final_password, 'Contraseña restablecida de forma segura'::VARCHAR(200);
END;
$function$;

DROP FUNCTION IF EXISTS public.create_patient_with_auth(uuid, character varying, character varying, character varying, character varying, date, character varying, text, character varying, character varying, character varying, character varying, character varying);
CREATE OR REPLACE FUNCTION public.create_patient_with_auth(
  p_hospital_id uuid,
  p_document character varying,
  p_name character varying,
  p_email character varying,
  p_phone character varying,
  p_birth_date date,
  p_gender character varying,
  p_address text DEFAULT NULL::text,
  p_city character varying DEFAULT NULL::character varying,
  p_emergency_contact character varying DEFAULT NULL::character varying,
  p_emergency_phone character varying DEFAULT NULL::character varying,
  p_blood_type character varying DEFAULT NULL::character varying,
  p_password character varying DEFAULT NULL::character varying
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_patient_id UUID;
  v_final_password TEXT;
BEGIN
  v_final_password := COALESCE(NULLIF(trim(coalesce(p_password, '')), ''), encode(gen_random_bytes(10), 'base64'));

  INSERT INTO public.patients (
    hospital_id, document, name, email, phone, birthdate, sex,
    address, city, password_hash, must_change_password
  ) VALUES (
    p_hospital_id,
    trim(p_document),
    trim(p_name),
    NULLIF(lower(trim(coalesce(p_email, ''))), ''),
    p_phone,
    p_birth_date,
    p_gender,
    p_address,
    p_city,
    crypt(v_final_password, gen_salt('bf', 10)),
    TRUE
  )
  RETURNING patient_id INTO v_patient_id;

  RETURN v_patient_id;
END;
$function$;

-- Reescribir triggers de public.patients para eliminar referencias a NEW.password y fallbacks hardcodeados
CREATE OR REPLACE FUNCTION public.set_default_password()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.password_hash IS NULL OR TRIM(NEW.password_hash) = '' THEN
    NEW.password_hash := crypt(
      COALESCE(NULLIF(TRIM(COALESCE(NEW.document, '')), ''), encode(gen_random_bytes(10), 'hex')),
      gen_salt('bf', 10)
    );
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auto_create_patient_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hashed_password TEXT;
BEGIN
  IF NEW.email IS NOT NULL AND TRIM(NEW.email) <> '' THEN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE user_id = NEW.patient_id) THEN
      v_hashed_password := COALESCE(
        NULLIF(TRIM(COALESCE(NEW.password_hash, '')), ''),
        crypt(COALESCE(NULLIF(TRIM(COALESCE(NEW.document, '')), ''), encode(gen_random_bytes(10), 'hex')), gen_salt('bf', 10))
      );
      INSERT INTO public.users (
        user_id, email, password, role, is_active, created_at
      ) VALUES (
        NEW.patient_id, LOWER(TRIM(NEW.email)), v_hashed_password, 'patient', true, NOW()
      )
      ON CONFLICT (email) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- Eliminar definitivamente la columna en texto plano public.patients.password
ALTER TABLE public.patients DROP COLUMN IF EXISTS password;

-- ------------------------------------------------------------------------------
-- 3. AUTH-001 / DATA-001: Hash bcrypt de public.staff.doctor_password + trigger
--    y eliminación de contraseñas maestras en doctor_login()
-- ------------------------------------------------------------------------------
UPDATE public.staff
SET doctor_password = crypt(doctor_password, gen_salt('bf', 10)),
    updated_at = now()
WHERE doctor_password IS NOT NULL
  AND trim(doctor_password) <> ''
  AND doctor_password NOT LIKE '$2a$%'
  AND doctor_password NOT LIKE '$2b$%'
  AND doctor_password NOT LIKE '$2y$%';

CREATE OR REPLACE FUNCTION public.fn_hash_staff_password()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.doctor_password IS NOT NULL
     AND trim(NEW.doctor_password) <> ''
     AND NEW.doctor_password NOT LIKE '$2a$%'
     AND NEW.doctor_password NOT LIKE '$2b$%'
     AND NEW.doctor_password NOT LIKE '$2y$%' THEN
    NEW.doctor_password := crypt(NEW.doctor_password, gen_salt('bf', 10));
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_hash_staff_password ON public.staff;
CREATE TRIGGER trg_hash_staff_password
  BEFORE INSERT OR UPDATE OF doctor_password ON public.staff
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_hash_staff_password();

DROP FUNCTION IF EXISTS public.doctor_login(text, text);
CREATE OR REPLACE FUNCTION public.doctor_login(p_email text, p_password text)
RETURNS TABLE(
  success boolean,
  message text,
  doctor_id uuid,
  doctor_email text,
  doctor_name text,
  doctor_specialty text,
  hospital_id uuid,
  hospital_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  d RECORD;
BEGIN
  IF trim(coalesce(p_email, '')) = '' OR coalesce(p_password, '') = '' THEN
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT
    s.doctor_id,
    s.doctor_email::TEXT AS doctor_email,
    s.doctor_name::TEXT AS doctor_name,
    s.doctor_specialty::TEXT AS doctor_specialty,
    s.hospital_id,
    s.doctor_password::TEXT AS doctor_password,
    s.is_active,
    coalesce(h.name::TEXT, 'EPS SADI Salud')::TEXT AS hospital_name
  INTO d
  FROM public.staff s
  LEFT JOIN public.hospitals h ON h.hospital_id = s.hospital_id
  WHERE lower(s.doctor_email) = lower(trim(p_email))
  LIMIT 1;

  IF d.doctor_id IS NULL OR d.is_active IS FALSE OR coalesce(d.doctor_password, '') = '' THEN
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF d.doctor_password LIKE '$2%' THEN
    IF crypt(p_password, d.doctor_password) <> d.doctor_password THEN
      RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT;
      RETURN;
    END IF;
  ELSE
    -- Solo compatibilidad transitoria imposible tras trigger
    RETURN QUERY SELECT FALSE, 'Credenciales inválidas'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  UPDATE public.staff s
  SET last_login_at = now(), updated_at = now()
  WHERE s.doctor_id = d.doctor_id;

  RETURN QUERY SELECT
    TRUE,
    'OK'::TEXT,
    d.doctor_id,
    d.doctor_email::TEXT,
    d.doctor_name::TEXT,
    d.doctor_specialty::TEXT,
    d.hospital_id,
    d.hospital_name::TEXT;
END;
$function$;
