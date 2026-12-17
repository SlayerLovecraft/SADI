# AVISO DE SEGURIDAD Y OBSOLESCENCIA (`CFG-003`)

Las Edge Functions espejadas en `supabase/functions/` pertenecen a la arquitectura heredada previa a la migración total al **Núcleo SADI en VPS (`sadi-core-api/src/functions/`)**.

- **Política:** No desplegar en Supabase Edge Functions; todo tráfico omnicanal productivo (`vapi-outbound-call`, `vapi-webhook`, `send-sms`, `send-campaign-email`, `sync-campaign-responses`, `manual-caller`, `create-patient`) se ejecuta exclusivamente en `sadi-core-api/src/functions/` bajo verificación criptográfica de JWT y control de cuotas.
