-- ==============================================================================
-- SADI NOC · Esquema Aislado de Gestión Interna, Infraestructura y Soporte
-- ==============================================================================
-- COMPLETAMENTE AISLADO de public.* y auth.users (hospitales / auxiliares).
-- PgEngine solo expone table_schema = 'public' en /rest/:table, por lo que
-- ninguna sesión del portal hospitalario puede leer ni modificar sadi_ops.*.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS sadi_ops;

-- 1. Operadores internos de ingeniería y soporte SADI (NO existen en auth.users ni staff)
CREATE TABLE IF NOT EXISTS sadi_ops.operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  email text,
  role text NOT NULL DEFAULT 'noc_engineer'
    CHECK (role IN ('noc_superadmin', 'noc_engineer', 'noc_viewer')),
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  must_rotate_password boolean NOT NULL DEFAULT false,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamp with time zone,
  last_login_at timestamp with time zone,
  last_login_ip text,
  created_by uuid REFERENCES sadi_ops.operators(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sadi_ops_operators_username
  ON sadi_ops.operators (lower(username));

-- 2. Sesiones activas de operadores NOC (revocables individual o masivamente)
CREATE TABLE IF NOT EXISTS sadi_ops.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES sadi_ops.operators(id) ON DELETE CASCADE,
  token_jti text NOT NULL UNIQUE,
  ip_address text,
  user_agent text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  last_seen_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  revoked_at timestamp with time zone
);

CREATE INDEX IF NOT EXISTS idx_sadi_ops_sessions_operator
  ON sadi_ops.sessions (operator_id, revoked_at, expires_at DESC);

-- 3. Bitácora inmutable de auditoría de soporte e infraestructura
CREATE TABLE IF NOT EXISTS sadi_ops.audit_logs (
  id bigserial PRIMARY KEY,
  operator_id uuid REFERENCES sadi_ops.operators(id) ON DELETE SET NULL,
  operator_username text NOT NULL,
  action text NOT NULL,
  target text,
  severity text NOT NULL DEFAULT 'info'
    CHECK (severity IN ('info', 'warning', 'critical')),
  status text NOT NULL DEFAULT 'ok'
    CHECK (status IN ('ok', 'error', 'denied')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sadi_ops_audit_created
  ON sadi_ops.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sadi_ops_audit_action
  ON sadi_ops.audit_logs (action, created_at DESC);

-- 4. Gestor interno de incidentes y bitácora operativa NOC
CREATE TABLE IF NOT EXISTS sadi_ops.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  title text NOT NULL,
  component text NOT NULL DEFAULT 'general'
    CHECK (component IN (
      'openvox_gsm', 'issabel_pbx', 'asterisk_webrtc', 'vapi_voice',
      'sms_gateway', 'smtp_email', 'postgresql', 'sadi_core_api',
      'nginx_tls', 'frontend', 'general'
    )),
  severity text NOT NULL DEFAULT 'P3'
    CHECK (severity IN ('P1', 'P2', 'P3', 'P4')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'investigating', 'mitigated', 'resolved')),
  description text,
  root_cause text,
  resolution_notes text,
  created_by uuid REFERENCES sadi_ops.operators(id) ON DELETE SET NULL,
  created_by_name text,
  resolved_by uuid REFERENCES sadi_ops.operators(id) ON DELETE SET NULL,
  resolved_by_name text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  resolved_at timestamp with time zone
);

CREATE INDEX IF NOT EXISTS idx_sadi_ops_incidents_status
  ON sadi_ops.incidents (status, created_at DESC);

-- 5. Garantizar permisos al usuario de aplicación sadi_app exclusivamente para el backend
GRANT USAGE ON SCHEMA sadi_ops TO sadi_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sadi_ops TO sadi_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA sadi_ops TO sadi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA sadi_ops
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sadi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA sadi_ops
  GRANT USAGE, SELECT ON SEQUENCES TO sadi_app;

-- 6. Inicializar los 32 puertos SIM del Gateway OpenVox GSM 3032 en public.openvox_gsm_ports
-- para el hospital operativo principal (EPS SADI Salud) si aún no existen filas.
INSERT INTO public.openvox_gsm_ports (
  hospital_id, port_number, operator_name, signal_rssi, is_active, is_blocked, consecutive_failures
)
SELECT
  'def18888-4d62-4ba8-ac78-19b9f5f2a6a8'::uuid,
  gs.p,
  CASE
    WHEN gs.p = 13 THEN 'Claro (Puerto Principal Voz IA / SMS)'
    WHEN gs.p BETWEEN 29 AND 32 THEN 'Claro / Softphone PC Enfermería'
    ELSE 'GSM Pool Automatizado'
  END,
  CASE WHEN gs.p IN (13, 29, 30, 31, 32) THEN 24 ELSE 0 END,
  CASE WHEN gs.p IN (13, 29, 30, 31, 32) THEN true ELSE false END,
  false,
  0
FROM generate_series(1, 32) AS gs(p)
ON CONFLICT (hospital_id, port_number) DO NOTHING;
