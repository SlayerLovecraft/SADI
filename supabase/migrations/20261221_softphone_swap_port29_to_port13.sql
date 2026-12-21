-- ==============================================================================
-- SADI · Cambio temporal de Puerto Softphone 29 -> Puerto 13 (Pruebas)
-- Fecha: 2026-12-21
-- Amplía constraints CHECK para permitir Puerto 13 junto a 29-32 (conservando
-- historial previo de llamadas en Puerto 29) y reemplaza el slot 29 por el
-- Puerto 13 (+573106783338, prefijo Issabel 913) en manual_caller_ports.
-- ==============================================================================

ALTER TABLE public.manual_caller_ports
  DROP CONSTRAINT IF EXISTS manual_caller_ports_port_number_check;

ALTER TABLE public.manual_caller_ports
  ADD CONSTRAINT manual_caller_ports_port_number_check
  CHECK (port_number = ANY (ARRAY[13, 29, 30, 31, 32]));

ALTER TABLE public.manual_nurse_calls
  DROP CONSTRAINT IF EXISTS manual_nurse_calls_sim_port_check;

ALTER TABLE public.manual_nurse_calls
  ADD CONSTRAINT manual_nurse_calls_sim_port_check
  CHECK (sim_port = ANY (ARRAY[13, 29, 30, 31, 32]));

DELETE FROM public.manual_caller_ports WHERE port_number = 29;

INSERT INTO public.manual_caller_ports (
  port_number,
  label,
  role,
  caller_number,
  vapi_phone_number_id,
  vapi_credential_id,
  sip_dial_prefix,
  is_active,
  busy,
  updated_at
)
VALUES (
  13,
  'Puerto 13 · Caller Enfermería 1',
  'manual_caller',
  '+573106783338',
  '3e836f48-6110-410d-a340-fd625598b324',
  'bd4a91b1-fa96-4729-9c2a-fe9bbdc8d4ae',
  '913',
  true,
  false,
  now()
)
ON CONFLICT (port_number) DO UPDATE
SET label = EXCLUDED.label,
    role = EXCLUDED.role,
    caller_number = EXCLUDED.caller_number,
    vapi_phone_number_id = EXCLUDED.vapi_phone_number_id,
    vapi_credential_id = EXCLUDED.vapi_credential_id,
    sip_dial_prefix = EXCLUDED.sip_dial_prefix,
    is_active = true,
    busy = false,
    updated_at = now();
