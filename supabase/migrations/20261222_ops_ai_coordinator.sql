-- ==============================================================================
-- SADI NOC · Agente IA Coordinador & Vigía de Calidad Omnicanal
-- Esquema estrictamente privado: sadi_ops (100% aislado de hospitales y /rest/*)
-- ==============================================================================
-- Regla de oro: 100% post-evento / asíncrono (cero interferencia en llamadas en vivo).
-- Configuración inicial aprobada:
--   * Proveedor LLM: Gemini (gemini-3.5-flash-lite auditoría + gemini-3-flash-preview guiones)
--   * Modo inicial: supervisado (aprobación en 1 clic desde el NOC)
--   * Tope duro absoluto de llamada: 180 segundos (de ninguna manera superable)
--   * Auto-remediaciones seguras pre-aprobadas: habilitadas con cooldown y auditoría
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS sadi_ops;

-- 1. Configuración global del Agente IA Coordinador (singleton id = 1)
CREATE TABLE IF NOT EXISTS sadi_ops.coordinator_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT true,
  llm_provider TEXT NOT NULL DEFAULT 'gemini' CHECK (llm_provider IN ('gemini', 'openai')),
  audit_model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  optimizer_model TEXT NOT NULL DEFAULT 'gemini-3-flash-preview',
  mode_voice TEXT NOT NULL DEFAULT 'supervisado' CHECK (mode_voice IN ('observador', 'supervisado', 'autonomo_con_guardrails')),
  mode_sms TEXT NOT NULL DEFAULT 'supervisado' CHECK (mode_sms IN ('observador', 'supervisado', 'autonomo_con_guardrails')),
  mode_email TEXT NOT NULL DEFAULT 'supervisado' CHECK (mode_email IN ('observador', 'supervisado', 'autonomo_con_guardrails')),
  mode_whatsapp TEXT NOT NULL DEFAULT 'observador' CHECK (mode_whatsapp IN ('observador', 'supervisado', 'autonomo_con_guardrails')),
  hard_max_call_duration_sec INTEGER NOT NULL DEFAULT 180 CHECK (hard_max_call_duration_sec BETWEEN 60 AND 180),
  target_res3280_duration_sec INTEGER NOT NULL DEFAULT 65 CHECK (target_res3280_duration_sec BETWEEN 25 AND 170),
  target_campaign_duration_sec INTEGER NOT NULL DEFAULT 35 CHECK (target_campaign_duration_sec BETWEEN 15 AND 150),
  allow_safe_auto_remediation BOOLEAN NOT NULL DEFAULT true,
  remediation_cooldown_minutes INTEGER NOT NULL DEFAULT 15 CHECK (remediation_cooldown_minutes BETWEEN 5 AND 240),
  log_watch_interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (log_watch_interval_minutes BETWEEN 5 AND 180),
  optimize_every_n_samples INTEGER NOT NULL DEFAULT 5 CHECK (optimize_every_n_samples BETWEEN 2 AND 100),
  rollback_duration_regression_pct INTEGER NOT NULL DEFAULT 15 CHECK (rollback_duration_regression_pct BETWEEN 5 AND 60),
  rollback_success_drop_pct INTEGER NOT NULL DEFAULT 15 CHECK (rollback_success_drop_pct BETWEEN 5 AND 60),
  daily_llm_budget_calls INTEGER NOT NULL DEFAULT 400 CHECK (daily_llm_budget_calls BETWEEN 20 AND 5000),
  forbidden_phrases JSONB NOT NULL DEFAULT '[
    "Resolución 3280",
    "Resolucion 3280",
    "resolución",
    "normativa",
    "demanda inducida",
    "curso de vida",
    "Hold on",
    "Just a sec",
    "Goodbye",
    "Wait a second",
    "trois",
    "quatre",
    "Sadí",
    "Dr.",
    "Dra."
  ]'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO sadi_ops.coordinator_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 2. Guiones y directrices versionadas por ámbito/canal
CREATE TABLE IF NOT EXISTS sadi_ops.prompt_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL CHECK (
    scope IN (
      'voice_res3280',
      'voice_campaign',
      'sms_res3280_fallback',
      'sms_campaign_default',
      'email_campaign_default',
      'whatsapp_default'
    )
  ),
  channel TEXT NOT NULL CHECK (channel IN ('call_ia', 'sms', 'email', 'whatsapp')),
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'rolled_back', 'archived', 'rejected')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  diff_summary TEXT,
  rationale TEXT,
  guardrail_passed BOOLEAN NOT NULL DEFAULT true,
  guardrail_report JSONB NOT NULL DEFAULT '{}'::jsonb,
  parent_version_id UUID REFERENCES sadi_ops.prompt_versions(id) ON DELETE SET NULL,
  promoted_from_mode TEXT,
  sample_count INTEGER NOT NULL DEFAULT 0,
  avg_duration_sec NUMERIC(8,2),
  success_rate NUMERIC(5,2),
  avg_qa_score NUMERIC(5,2),
  created_by TEXT NOT NULL DEFAULT 'system_seed',
  approved_by TEXT,
  activated_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  rollback_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (scope, version_number)
);

CREATE INDEX IF NOT EXISTS idx_ops_prompt_versions_scope_status
  ON sadi_ops.prompt_versions (scope, status, version_number DESC);

-- 3. Cola asíncrona post-evento (0 ms de impacto en vivo)
CREATE TABLE IF NOT EXISTS sadi_ops.qa_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL CHECK (job_type IN ('call_qa', 'sms_qa', 'email_qa', 'whatsapp_qa', 'infra_watch', 'script_optimize')),
  channel TEXT CHECK (channel IN ('call_ia', 'sms', 'email', 'whatsapp', 'infra')),
  dedupe_key TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  priority INTEGER NOT NULL DEFAULT 50,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_qa_jobs_dedupe_active
  ON sadi_ops.qa_jobs (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_ops_qa_jobs_poll
  ON sadi_ops.qa_jobs (status, priority ASC, scheduled_at ASC);

-- 4. Evaluaciones post-evento de calidad omnicanal
CREATE TABLE IF NOT EXISTS sadi_ops.qa_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel TEXT NOT NULL CHECK (channel IN ('call_ia', 'sms', 'email', 'whatsapp')),
  scope TEXT,
  source_ref_id TEXT NOT NULL,
  hospital_id UUID,
  patient_id UUID,
  prompt_version_id UUID REFERENCES sadi_ops.prompt_versions(id) ON DELETE SET NULL,
  quality_score INTEGER NOT NULL CHECK (quality_score BETWEEN 0 AND 100),
  brevity_score INTEGER NOT NULL CHECK (brevity_score BETWEEN 0 AND 100),
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  estimated_saveable_seconds INTEGER NOT NULL DEFAULT 0,
  exceeded_hard_limit BOOLEAN NOT NULL DEFAULT false,
  outcome_success BOOLEAN NOT NULL DEFAULT false,
  failure_domain TEXT NOT NULL DEFAULT 'none' CHECK (failure_domain IN ('none', 'script', 'infrastructure', 'patient', 'mixed')),
  severity TEXT NOT NULL DEFAULT 'low' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  engine_used TEXT NOT NULL DEFAULT 'heuristic',
  summary TEXT NOT NULL,
  defects JSONB NOT NULL DEFAULT '[]'::jsonb,
  suggested_fixes JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_excerpt TEXT,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_qa_eval_channel_ref
  ON sadi_ops.qa_evaluations (channel, source_ref_id);

CREATE INDEX IF NOT EXISTS idx_ops_qa_eval_created
  ON sadi_ops.qa_evaluations (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ops_qa_eval_channel_created
  ON sadi_ops.qa_evaluations (channel, created_at DESC);

-- 5. Bitácora de barridos del Vigía, auto-remediaciones seguras y decisiones autónomas
CREATE TABLE IF NOT EXISTS sadi_ops.coordinator_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_type TEXT NOT NULL CHECK (run_type IN ('infra_watch', 'auto_remediation', 'script_optimize', 'auto_rollback', 'backfill')),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'warning', 'error', 'skipped')),
  trigger_source TEXT NOT NULL DEFAULT 'scheduler',
  engine_used TEXT NOT NULL DEFAULT 'deterministic',
  summary TEXT NOT NULL,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  actions_taken JSONB NOT NULL DEFAULT '[]'::jsonb,
  llm_calls_used INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ops_coordinator_runs_created
  ON sadi_ops.coordinator_runs (created_at DESC);

-- 6. Semilla v1 de guiones base activos (solo si aún no existe versión 1 por ámbito)
INSERT INTO sadi_ops.prompt_versions (
  scope, channel, version_number, status, title, content, rationale,
  guardrail_passed, guardrail_report, created_by, approved_by, activated_at
)
VALUES
(
  'voice_res3280',
  'call_ia',
  1,
  'active',
  'Guión Base Directo · Controles Preventivos (v1)',
  E'- Sé directo, cálido y conciso en español de Colombia. Meta de duración: menos de 65 segundos y jamás superar 180 segundos.\n- Cero introducciones largas, cero menciones técnicas y cero repetición de listas al terminar las preguntas.\n- Formula cada pregunta de control pendiente de forma breve y clara abriendo con "¿" y cerrando con "?", aceptando solo Sí o No por voz.\n- Al terminar los controles pendientes, pregunta de inmediato: "Para continuar, por favor indíqueme si desea agendar una cita para alguno de esos temas que tiene pendiente."\n- Confirma la cita usando el profesional asignado, repite brevemente solo día y hora, despídete con "Muchas gracias por su tiempo, que tenga un excelente día." y ejecuta endCall de inmediato.',
  'Línea base inicial del asistente de voz directo SADI.',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
),
(
  'voice_campaign',
  'call_ia',
  1,
  'active',
  'Guión Base Directo · Campañas Preventivas (v1)',
  E'- Saluda en español de Colombia según la hora, confirma rápidamente si hablas con el titular por voz (Sí/No) y ve directo al propósito, sede y fecha de la campaña.\n- Meta de duración: menos de 35 segundos y jamás superar 180 segundos.\n- Confirma asistencia (voz Sí/No o teclado 1/2/3), agradece brevemente en español y ejecuta endCall de inmediato sin agregar preguntas adicionales.',
  'Línea base inicial para llamadas de campañas.',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
),
(
  'sms_res3280_fallback',
  'sms',
  1,
  'active',
  'Plantilla Base · SMS de Respaldo Sin Contacto (v1)',
  'Hola {nombre}, intentamos comunicarnos desde {hospital} para coordinar tu cita medica de {motivo}. Responde SI para agendar.',
  'Línea base GSM-7 (<160 caracteres, 1 solo segmento SMS).',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
),
(
  'sms_campaign_default',
  'sms',
  1,
  'active',
  'Plantilla Base · SMS Campañas (v1)',
  'Hola {nombre}, te invitamos a "{campana}" el {fecha} en {sede}. Responde SI para confirmar tu asistencia.',
  'Línea base GSM-7 (<160 caracteres, 1 solo segmento SMS).',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
),
(
  'email_campaign_default',
  'email',
  1,
  'active',
  'Plantilla Base · Correo Preventivo (v1)',
  E'Asunto: Invitacion a tu jornada preventiva: {campana}\n\nHola {paciente},\n\nTe invitamos a asistir a "{campana}" programada para el {fecha} en {sede}. Por favor confirma tu asistencia respondiendo este mensaje.',
  'Línea base concisa de correo clínico sin palabras spam.',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
),
(
  'whatsapp_default',
  'whatsapp',
  1,
  'active',
  'Plantilla Base · WhatsApp (Canal en Espera v1)',
  'Hola {nombre}, te saludamos desde {hospital}. Tienes una invitacion disponible para {campana} el {fecha} en {sede}. Responde SI para confirmar.',
  'Plantilla preparada para cuando se habilite el canal WhatsApp Business.',
  true,
  '{"ok":true,"errors":[],"warnings":[]}'::jsonb,
  'system_seed',
  'system_seed',
  now()
)
ON CONFLICT (scope, version_number) DO NOTHING;
