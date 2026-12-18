-- ==============================================================================
-- SADI NOC · Gestión de Hospitales y Clientes (APROPIATIC)
-- Fecha: 2026-12-18
-- Agrega control de estado institucional (is_active) y notas internas de soporte
-- (support_notes, visibles exclusivamente en SADI NOC).
-- Idempotente y seguro para producción.
-- ==============================================================================

ALTER TABLE public.hospitals
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.hospitals
  ADD COLUMN IF NOT EXISTS support_notes TEXT;

CREATE INDEX IF NOT EXISTS idx_hospitals_is_active
  ON public.hospitals (is_active);

CREATE INDEX IF NOT EXISTS idx_hospitals_nit
  ON public.hospitals (nit)
  WHERE nit IS NOT NULL;
