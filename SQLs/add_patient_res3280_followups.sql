-- ==============================================================================
-- add_patient_res3280_followups.sql
-- Puestos futuros asignados automáticamente tras una llamada/consulta Res. 3280
-- para continuar con el siguiente procedimiento del curso de vida del paciente.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.patient_res3280_followups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL,
  patient_document TEXT,
  hospital_id UUID,
  doctor_id UUID,
  doctor_name TEXT,
  doctor_specialty TEXT,
  curso_vida TEXT NOT NULL,
  procedure_code TEXT NOT NULL,
  procedure_name TEXT NOT NULL,
  cups TEXT,
  scheduled_date DATE NOT NULL,
  slot_id TEXT NOT NULL DEFAULT 't5',
  slot_hora TEXT NOT NULL DEFAULT '10:00 AM',
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'programado' CHECK (status IN ('programado', 'completado', 'cancelado', 'reprogramado')),
  source_call_id TEXT,
  previous_procedure_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_res3280_followups_patient_status
  ON public.patient_res3280_followups (patient_id, status, scheduled_date);

CREATE INDEX IF NOT EXISTS idx_res3280_followups_hospital_date
  ON public.patient_res3280_followups (hospital_id, scheduled_date)
  WHERE status = 'programado';

CREATE UNIQUE INDEX IF NOT EXISTS uq_res3280_followups_active_proc
  ON public.patient_res3280_followups (patient_id, procedure_code)
  WHERE status = 'programado';

ALTER TABLE public.patient_res3280_followups ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'patient_res3280_followups'
      AND policyname = 'allow_read_res3280_followups'
  ) THEN
    CREATE POLICY allow_read_res3280_followups
      ON public.patient_res3280_followups
      FOR SELECT
      TO anon, authenticated
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'patient_res3280_followups'
      AND policyname = 'allow_service_write_res3280_followups'
  ) THEN
    CREATE POLICY allow_service_write_res3280_followups
      ON public.patient_res3280_followups
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

GRANT SELECT ON public.patient_res3280_followups TO anon, authenticated;
GRANT ALL ON public.patient_res3280_followups TO service_role;
