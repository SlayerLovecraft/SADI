-- ==============================================================================
-- SADI · MEMORIA PERSISTENTE DE CUMPLIMIENTO RESOLUCIÓN 3280 DE 2018
-- Guarda por paciente qué procedimientos de su curso de vida / etapa ya cumplió
-- (permanentes por etapa o periódicos con fecha `next_due_at`), cuáles están
-- pendientes, agendados o cancelados, para que el Agente IA nunca vuelva a
-- preguntar por procedimientos ya cumplidos vigentes.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.patient_res3280_procedures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES public.patients(patient_id) ON DELETE CASCADE,
  hospital_id UUID NULL REFERENCES public.hospitals(hospital_id) ON DELETE SET NULL,
  patient_document TEXT NULL,
  curso_vida TEXT NOT NULL,
  stage_key TEXT NOT NULL,
  procedure_code TEXT NOT NULL,
  procedure_name TEXT NOT NULL,
  cups TEXT NULL,
  recurrence_type TEXT NOT NULL DEFAULT 'once_per_stage'
    CHECK (recurrence_type IN ('once_per_stage', 'once_lifetime', 'periodic', 'on_demand')),
  period_months INTEGER NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('completed', 'pending', 'scheduled', 'declined', 'not_applicable')),
  completed_at TIMESTAMPTZ NULL,
  next_due_at TIMESTAMPTZ NULL,
  appointment_id UUID NULL REFERENCES public.appointments(id) ON DELETE SET NULL,
  source_call_id TEXT NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT patient_res3280_unique_stage UNIQUE (patient_id, procedure_code, stage_key)
);

CREATE INDEX IF NOT EXISTS idx_patient_res3280_patient_status
  ON public.patient_res3280_procedures(patient_id, status);

CREATE INDEX IF NOT EXISTS idx_patient_res3280_doc
  ON public.patient_res3280_procedures(patient_document);

CREATE INDEX IF NOT EXISTS idx_patient_res3280_hospital_updated
  ON public.patient_res3280_procedures(hospital_id, updated_at DESC);

ALTER TABLE public.patient_res3280_procedures ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read patient_res3280_procedures" ON public.patient_res3280_procedures;
CREATE POLICY "Allow read patient_res3280_procedures"
  ON public.patient_res3280_procedures
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow service_role all patient_res3280_procedures" ON public.patient_res3280_procedures;
CREATE POLICY "Allow service_role all patient_res3280_procedures"
  ON public.patient_res3280_procedures
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated write patient_res3280_procedures" ON public.patient_res3280_procedures;
CREATE POLICY "Allow authenticated write patient_res3280_procedures"
  ON public.patient_res3280_procedures
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);
