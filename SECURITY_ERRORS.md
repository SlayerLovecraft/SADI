# SADI · Matriz de Amenazas, Catálogo de Errores y Playbook de Debugging y Seguridad

> **Documento vivo de Ingeniería y Seguridad Aplicativa (AppSec & SRE)**  
> **Proyecto:** SADI — Sistema de Automatización de Demanda Inducida (Resolución 3280 de 2018 · RIPS Res. 2275 de 2023)  
> **Versión:** 2.0 (Post-Remediación Integral) · **Fecha de cierre y verificación:** 2026-12-17  
> **Clasificación:** Confidencial — Uso exclusivo del equipo de Ingeniería, Seguridad y NOC SADI  
> **Versión PDF ejecutiva:** `documents/Matriz_Amenazas_Catalogo_Errores_Playbook_Seguridad_SADI.pdf`  
> **Estado de cobertura:** **24 / 24 escenarios mitigados** · 74 pruebas automatizadas (11 AppSec backend + 55 frontend Vitest + 8 puente Python) + 15 verificaciones en vivo sobre VPS PostgreSQL 17.

---

## 1. Propósito, Alcance y Superficie de Ataque

Este documento consolida la **Matriz de Amenazas**, el **Catálogo de Errores y Vulnerabilidades** y el **Playbook de Debugging y Respuesta a Incidentes** obtenidos de la auditoría integral del repositorio SADI. Sirve como guía viva para reproducir fallos de manera controlada, separar el diagnóstico interno de los mensajes externos y mitigar vulnerabilidades antes de que sean explotadas en producción.

### Componentes auditados y fronteras de confianza

| Capa | Ubicación en repositorio | Tecnología / Puerto | Activos críticos protegidos |
|---|---|---|---|
| **Frontend Web (IPS / Auxiliares / NOC)** | `_react_legacy/SADI_React-Node.js/` | React + Vite (Vercel) | Sesiones JWT, UI clínica, filtros Res. 3280, carga CSV |
| **API Núcleo SADI** | `sadi-core-api/src/` | Node.js / Express + TS (`:8095`) | `/auth/*`, `/rest/:table`, `/rpc/:fn`, `/functions/*`, `/ops/*`, `/realtime` |
| **Base de Datos VPS** | PostgreSQL 17 `sadi` (`SQLs/`, `supabase/migrations/`) | PostgreSQL 17 (`:5432`) | 125.453+ registros PHI/PII (`public.patients`), `auth.users`, `sadi_ops.*`, `public.campaigns` |
| **Puente Telefonía / SMS / Correo** | `asterisk-openvox-amd/` | Python 3 + Asterisk ARI (`:8090`) | Gateway OpenVox GSM 32P (SIM 1–28 IA / SIM 29–32 Enfermería), SMTP/IMAP, memoria Res. 3280 |
| **App Móvil y Legado** | `sadi-mobile/`, `php-ssr/`, `supabase/functions/` | Expo/RN, PHP SSR, Edge espejo | Superficies secundarias y posible deriva de parches |

---

## 2. Política Normativa: Error Interno vs. Respuesta Externa

Toda nueva ruta o función en SADI **debe** separar estrictamente lo que se registra en los logs privados del servidor de lo que recibe el cliente HTTP (cumpliendo OWASP ASVS V7/V10 y Ley 1581 de 2012 de protección de datos personales):

| Código HTTP | Escenario | Mensaje externo permitido (al cliente) | Registro interno obligatorio (`journalctl` / `sadi_ops.audit_logs`) |
|---|---|---|---|
| `400 Bad Request` | Parámetros inválidos, JSON malformado, validación de negocio | `"Datos de entrada inválidos. Verifica los campos requeridos."` | `traceId`, endpoint, campo rechazado (sin valores sensibles), regla violada |
| `401 Unauthorized` | Credenciales erróneas, JWT vencido, firma inválida, sesión revocada | `"Credenciales inválidas"` o `"Sesión inválida o expirada"` | Motivo exacto (`unknown_user`, `bad_password`, `jwt_expired`, `revoked_jti`), IP, User-Agent |
| `403 Forbidden` | Rol insuficiente, hospital ajeno, curso de vida no autorizado | `"No tienes permisos para realizar esta acción."` | `operatorId/userId`, rol actual vs. requerido, `hospital_id` solicitado vs. autorizado |
| `404 Not Found` | Recurso inexistente o fuera del tenant autorizado | `"Recurso no encontrado."` | Tipo de recurso, UUID consultado, `hospital_id` del solicitante |
| `409 Conflict` | Documento o correo duplicado (en endpoints autenticados) | `"Ya existe un registro con los datos suministrados."` | Constraint violado (`unique_patient_cc`, etc.) y tabla afectada |
| `429 Too Many Requests` | Exceso de intentos de login, spam SMS/llamadas o abuso de API | `"Demasiadas solicitudes. Intenta nuevamente en unos minutos."` | IP, usuario, contador de ventana, regla de rate limit disparada |
| `500 / 502 / 503` | Error SQL, fallo de proveedor Vapi/OpenVox/SMTP o caída interna | `"Error interno procesando la solicitud. Referencia: <traceId>"` | Stack trace completo, código PostgreSQL (`err.code`), `err.detail`, código SIP/HTTP proveedor |

> **Regla de enmascaramiento PHI/PII en logs:** Nunca escribir contraseñas, tokens Bearer, llaves API (`VAPI_PRIVATE_KEY`, `RESEND_API_KEY`, `SMTP_PASS`) ni historias clínicas completas en `console.log`. Enmascarar documentos (`***490`) y teléfonos (`+57305***876`) en trazas no críticas.

---

## 3. Matriz Maestra de Amenazas y Riesgos (STRIDE × OWASP Top 10:2021)

| ID | Título resumido | OWASP / CWE | STRIDE | Severidad | Estado actual en SADI | Prioridad |
|---|---|---|---|---|---|---|
| `AUTH-001` | Contraseñas maestras hardcodeadas y JWT secret fallback | A07 / CWE-798 | Spoofing | **CRÍTICA** | Mitigado (dic 2026) | **P0** |
| `AUTH-002` | Enumeración de cuentas en signup, registro hospital y login NOC | A07 / CWE-204 | Info Disclosure | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `AUTH-003` | Open Redirect / robo de token de recuperación vía `redirectTo` | A07 / CWE-601 | Spoofing | **ALTA** | Mitigado (dic 2026) | **P1** |
| `AUTH-004` | Sin Rate Limit en `/auth/login`, `/auth/reset-password` y logout sin revocación | A07 / CWE-307 | DoS / Spoofing | **ALTA** | Mitigado (dic 2026) | **P1** |
| `AUTH-005` | Sesiones y rol manipulable en `localStorage` | A07 / CWE-922 | Tampering | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `BAC-001` | `/rest/:table`, `/rpc/:fn` y `/admin/reload-catalog` sin JWT obligatorio + `BYPASSRLS` | A01 / CWE-862 | Elevation | **CRÍTICA** | Mitigado (dic 2026) | **P0** |
| `BAC-002` | Auto-escalación de privilegios vía `raw_user_meta_data` en `/auth/update-user` | A01 / CWE-269 | Elevation | **CRÍTICA** | Mitigado (dic 2026) | **P0** |
| `BAC-003` | `/functions/*` sin verificación criptográfica de JWT (`atob` sin firma) | A01 / CWE-347 | Spoofing / Elev. | **CRÍTICA** | Mitigado (dic 2026) | **P0** |
| `BAC-004` | Stream SSE `/realtime` público sin autenticación ni aislamiento de hospital | A01 / CWE-200 | Info Disclosure | **ALTA** | Mitigado (dic 2026) | **P1** |
| `INJ-001` | Inyección SQL en motor dinámico `PgEngine` (`OR`, columnas, RPCs, tope filas) | A03 / CWE-89 | Tampering | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `INJ-002` | CSV Formula Injection (DDE) y carga masiva sin límite de peso/filas | A03 / CWE-1236 | Tampering / DoS | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `INJ-003` | Uso de `innerHTML` y `document.write` en visor de trazabilidad de llamadas | A03 / CWE-79 | Tampering | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `INJ-004` | Inyección de comandos OS/SSH en herramientas de diagnóstico NOC | A03 / CWE-78 | Elevation | **BAJA** | Mitigado (`execFile`) | **P3** |
| `DATA-001` | Contraseña en texto plano en `public.patients.password` y fuga en `SELECT *` | A02 / CWE-256 | Info Disclosure | **CRÍTICA** | Mitigado (dic 2026) | **P0** |
| `DATA-002` | Hojas Excel con credenciales y censo real de 125k pacientes en `documents/` | A02 / CWE-312 | Info Disclosure | **ALTA** | Mitigado (`.gitignore` + gate) | **P1** |
| `DATA-003` | Exposición de errores crudos de PostgreSQL (`err.message` / `err.detail`) | A05 / CWE-209 | Info Disclosure | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `TEL-001` | Verificación opcional de `VAPI_WEBHOOK_SECRET` y SSRF vía `controlUrl`/`webhookUrl` | A10 / CWE-918 | Spoofing / SSRF | **ALTA** | Mitigado (dic 2026) | **P1** |
| `TEL-002` | Fraude de consumo (SMS Pumping / Toll Fraud) y `smtpOverride` arbitrario | A04 / CWE-799 | DoS / Abuse | **ALTA** | Mitigado (dic 2026) | **P1** |
| `TEL-003` | Fallo troncal SIP 408/503, puertos GSM bloqueados y falsos positivos de cobro | A04 / Operativo | DoS / Integrity | **ALTA** | Mitigado (vigilar) | **P2** |
| `CFG-001` | CORS `origin: true` con `credentials: true` y falta de CSP/HSTS en Vercel | A05 / CWE-942 | Info Disclosure | **ALTA** | Mitigado (dic 2026) | **P1** |
| `CFG-002` | Desincronización de catálogo `PgEngine` tras migraciones SQL | A05 / Operativo | DoS | **MEDIA** | Mitigado (dic 2026) | **P2** |
| `CFG-003` | Superficie duplicada heredada (`php-ssr/` y `supabase/functions/`) | A06 / CWE-1104 | Drift | **MEDIA** | Mitigado (marcados obsoletos) | **P2** |
| `BIZ-001` | Desincronización `localStorage` vs. BD VPS, fechas pasadas y canales inactivos | A04 / CWE-840 | Integrity | **ALTA** | Mitigado (dic 2026) | **P3** |
| `BIZ-002` | Rellamado a pacientes ya citados y fuga de detalles técnicos/clínicos en UI | A04 / Privacidad | Info Disclosure | **MEDIA** | Mitigado (dic 2026) | **P3** |

---

## 4. Catálogo Detallado de Errores y Vulnerabilidades

### Dominio 1 · Autenticación y Gestión de Sesiones (`AUTH`)

#### `[AUTH-001]` Contraseñas maestras hardcodeadas y fallback inseguro de `SADI_JWT_SECRET`
* **Severidad:** CRÍTICA · **Estado en SADI:** Mitigado (dic 2026 · P0 cerrado; rotar clave inicial de prueba de `sadi@apropiatic.com.co` antes de Go-Live)
* **Categoría:** OWASP A07:2021 (Fallas de Identificación y Autenticación) · CWE-798 / CWE-259
* **Ubicación:** `sadi-core-api/src/auth/authRouter.ts` (líneas 7, 97, 104–126)
* **Vector / Escenario de fallo:** El endpoint `POST /auth/login` mantiene un `Set` de 4 contraseñas maestras hardcodeadas (`"password123"`, `"sadi2026"`, `"Admin123!"`, `"SADI2026!"`) que permiten autenticar **cualquier** correo registrado en `public.hospitals` e incluso crear automáticamente un registro en `auth.users`. Adicionalmente, si `SADI_JWT_SECRET` no está definido en el entorno, el servidor firma tokens con la cadena literal `"sadi-local-dev-secret-change-me"`, permitiendo forjar JWT válidos para cualquier usuario.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* El servidor debe negarse a iniciar si `SADI_JWT_SECRET` falta o mide menos de 32 bytes (como ya hace `opsSecurity.ts:29-35`), y `POST /auth/login` debe validar exclusivamente contra `bcrypt.compare(password, encrypted_password)`.
  * *Actual:* Cualquier atacante que conozca el correo de una IPS puede entrar con `"password123"` y obtener un JWT de `hospital_admin`.
* **Error externo vs. Log interno:**
  * *Externo:* `401 Unauthorized` → `{"error":{"message":"Credenciales inválidas"}}`.
  * *Interno:* Registrar evento `auth.login_failed` con correo enmascarado, IP y motivo real sin imprimir contraseñas.
* **Pasos para reproducir (Debugging):**
  1. Consultar un correo institucional válido de `public.hospitals`.
  2. Enviar `POST /auth/login` con `{"email":"<correo_hospital>","password":"password123"}`.
  3. Verificar si responde `200 OK` con `session.access_token`.
* **Mitigación / Solución:**
  * Eliminar por completo `hospitalAdminPasswords` y el bloque `if (!valid && hospitalRow && hospitalAdminPasswords.has(password))`.
  * Exigir `SADI_JWT_SECRET` (mínimo 32 caracteres aleatorios) en el arranque de `server.ts` lanzando error fatal si falta.
  * Rotar contraseñas de todas las IPS registradas en `auth.users` con `bcrypt` (coste >= 12).
* **Prueba automatizada sugerida:** `authRouter.security.test.ts` → probar que `password123`, `sadi2026`, `Admin123!` y `SADI2026!` siempre devuelven `401` cuando no coinciden con el hash real, y que `getJwtSecret()` lanza error si la variable de entorno está vacía.

---

#### `[AUTH-002]` Enumeración de usuarios y cuentas institucionales
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A07:2021 (Autenticación / Exposición de información) · CWE-204
* **Ubicación:** `sadi-core-api/src/auth/authRouter.ts` (líneas 149–152, 228–245) y `sadi-core-api/src/ops/opsRouter.ts` (líneas 66–88)
* **Vector / Escenario de fallo:**
  1. `POST /auth/signup` responde `"User already registered"` cuando el correo existe.
  2. `POST /auth/register-hospital` distingue específicamente si el correo pertenece a una institución (`"Ya existe una institución..."`) o a personal de enfermería (`"Este correo ya pertenece a una cuenta de Auxiliares de Enfermería"`).
  3. `POST /ops/auth/login` devuelve `401` si el operador no existe y `403` si existe pero está inactivo, además de omitir `bcrypt.compare` cuando el operador no existe (oráculo por tiempo de respuesta).
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Respuestas uniformes y tiempo constante (ejecutar `bcrypt.compare` contra un hash dummy cuando el usuario no exista) para impedir el descubrimiento de correos de hospitales, enfermeras u operadores NOC.
  * *Actual:* Un atacante puede enumerar correos válidos de auxiliares de enfermería y operadores NOC inactivos.
* **Error externo vs. Log interno:**
  * *Externo:* `401 Unauthorized` (`"Credenciales inválidas"`) en login; `409 Conflict` genérico (`"No fue posible completar el registro con este correo."`) en registro.
  * *Interno:* Registrar `unknown_operator` / `inactive_operator` / `duplicate_staff_email` solo en logs de auditoría.
* **Pasos para reproducir (Debugging):**
  1. Enviar `POST /auth/register-hospital` con un correo de auxiliar de enfermería existente y observar el mensaje específico `409`.
  2. Medir la latencia de `POST /ops/auth/login` con un usuario inexistente (~3 ms) frente a uno existente con clave errónea (~80 ms por bcrypt).
* **Mitigación / Solución:**
  * Unificar el mensaje `409` en `/auth/register-hospital` sin revelar si el correo es de enfermería o de hospital.
  * En `/auth/login` y `/ops/auth/login`, comparar contra un `DUMMY_BCRYPT_HASH` cuando no exista el usuario y devolver siempre `401` genérico para inexistentes e inactivos.
* **Prueba automatizada sugerida:** Test de integración comparando `status` y `body` entre cuenta inexistente, cuenta inactiva y clave errónea.

---

#### `[AUTH-003]` Open Redirect y robo de token de recuperación en `/auth/reset-password`
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A07:2021 / CWE-601 (URL Redirection to Untrusted Site) · CWE-640
* **Ubicación:** `sadi-core-api/src/auth/authRouter.ts` (líneas 452–486)
* **Vector / Escenario de fallo:** El endpoint acepta `req.body.redirectTo` directamente del cliente sin validar el dominio y construye el enlace `resetLink = ${redirectTo}#access_token=${recoveryToken}&type=recovery`. Si un atacante dispara la recuperación para el correo de un administrador enviando `"redirectTo": "https://atacante.tld/steal"`, el correo legítimo de SADI enviará a la víctima un botón apuntando al servidor del atacante con el JWT de recuperación de 1 hora incluido.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* `redirectTo` debe validarse contra una lista blanca estricta de orígenes permitidos (`https://sadi.apropiatic.com.co`, `http://localhost:5173` solo en desarrollo) o ignorarse usando siempre `SADI_PUBLIC_APP_URL`. Además, el token debe ser de **un solo uso** (almacenando su hash en BD y revocándolo tras el cambio de clave).
  * *Actual:* Cualquier URL arbitraria en `req.body.redirectTo` es aceptada y enviada por el correo oficial de SADI.
* **Error externo vs. Log interno:**
  * *Externo:* Responder siempre `200 OK` `{"data":{},"error":null}` (si la URL no es válida, forzar la URL canónica o rechazar con `400`).
  * *Interno:* Registrar alerta `security.invalid_redirect_attempt` con IP y valor enviado en `redirectTo`.
* **Pasos para reproducir (Debugging):**
  1. Enviar `POST /auth/reset-password` con `{"email":"cuenta_prueba@sadi.test","redirectTo":"https://evil.example/capture"}`.
  2. Inspeccionar el enlace enviado al correo o en logs del puente SMTP.
* **Mitigación / Solución:**
  * Parsear con `new URL(redirectTo)` y verificar `url.origin === allowedOrigin` (estrictamente desde `SADI_PUBLIC_APP_URL`).
  * Almacenar un `jti` de recuperación en tabla `auth.recovery_tokens` (expira en 15–30 min, un solo uso) y verificar `decoded.kind === "recovery"` en `/auth/update-user`.
* **Prueba automatizada sugerida:** Test unitario de `resolveSafeResetUrl(rawRedirect)` verificando rechazo de `https://evil.com`, `javascript:alert(1)` y `https://sadi.apropiatic.com.co.evil.com`.

---

#### `[AUTH-004]` Ausencia de Rate Limiting en autenticación pública y `logout` sin revocación
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A07:2021 · CWE-307 (Improper Restriction of Excessive Authentication Attempts) / CWE-613
* **Ubicación:** `sadi-core-api/src/auth/authRouter.ts` (líneas 77, 140, 172, 452, 493)
* **Vector / Escenario de fallo:** Mientras el panel NOC (`/ops/auth/login`) implementa bloqueo de cuenta (5 intentos / 15 min) y tabla de sesiones revocables (`sadi_ops.sessions`), las rutas públicas `/auth/login`, `/auth/signup`, `/auth/register-hospital` y `/auth/reset-password` no tienen limitación por IP ni por correo. Además, `POST /auth/logout` simplemente devuelve `{ error: null }` sin revocar el `access_token` ni el `refresh_token` (válido 14 días).
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Rate limiting progresivo (ej. 10 intentos / 15 min por IP+correo), respuesta `429 Too Many Requests` y lista de revocación / sesiones persistidas para invalidar refresh tokens al cerrar sesión.
  * *Actual:* Permite fuerza bruta, *credential stuffing*, creación masiva de hospitales falsos y reuso de tokens tras logout durante hasta 14 días.
* **Pasos para reproducir (Debugging):**
  1. Ejecutar 20 peticiones consecutivas a `POST /auth/login` con clave incorrecta y comprobar que ninguna retorna `429`.
  2. Hacer `POST /auth/logout` y luego invocar `POST /auth/refresh` con el `refresh_token` anterior: entrega una sesión nueva válida.
* **Mitigación / Solución:**
  * Incorporar `express-rate-limit` (o contador en PostgreSQL/Redis) por IP y por cuenta en `/auth/*` y `/ops/auth/login`, más límites en Nginx reverse proxy (`limit_req_zone`).
  * Persistir `refresh_token` (`jti` + `revoked_at`) en tabla `auth.sessions`, rotar el refresh token en cada `/auth/refresh` e invalidarlo en `/auth/logout`.

---

#### `[AUTH-005]` Exposición y confianza en metadatos de sesión guardados en `localStorage`
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A07:2021 / A01:2021 · CWE-922 / CWE-602
* **Ubicación:** `_react_legacy/SADI_React-Node.js/src/contexts/AuthContext.jsx` (líneas 30–38), `src/lib/sadiApiClient.js`
* **Vector / Escenario de fallo:** El frontend almacena el objeto `sadi_user` (incluyendo `role`, `hospitalId`, `cursos_vida_asignados`) y los JWT en `localStorage`. Un usuario malintencionado puede editar `localStorage.sadi_user` desde DevTools para cambiar `role: "doctor"` a `"hospital_admin"` y abrir vistas administrativas en el navegador. Si el backend no valida rol y `hospital_id` desde el JWT firmado, la manipulación en cliente se convierte en acceso real.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* El cliente solo usa `localStorage` para UX; el servidor valida SIEMPRE rol, permisos y `hospital_id` a partir del JWT firmado (idealmente en cookie `HttpOnly; Secure; SameSite=Lax`).
  * *Actual:* Cambiar `sadi_user` en `localStorage` desbloquea rutas React en el navegador; sin `[BAC-001]` mitigado, las consultas REST/RPC responderían datos de otros roles.
* **Pasos para reproducir (Debugging):**
  1. Iniciar sesión como Auxiliar de Enfermería.
  2. En DevTools → Application → Local Storage, modificar `sadi_user.role` a `"hospital_admin"` y recargar `/dashboard`.
* **Mitigación / Solución:**
  * Rehidratar el perfil siempre desde `GET /auth/user` firmado en servidor en lugar de confiar en `localStorage.sadi_user`.
  * En fase de endurecimiento, migrar el `refresh_token` a cookie `HttpOnly; Secure; SameSite=Strict` y mantener el `access_token` solo en memoria con TTL corto (15–30 min).

---

### Dominio 2 · Control de Acceso Roto y Aislamiento Multi-Hospital (`BAC`)

#### `[BAC-001]` Endpoints `/rest/:table`, `/rpc/:fn` y `/admin/reload-catalog` sin autenticación obligatoria y con `sadi_app BYPASSRLS`
* **Severidad:** CRÍTICA · **Estado en SADI:** Mitigado (dic 2026 · P0 cerrado)
* **Categoría:** OWASP A01:2021 (Control de Acceso Roto) · CWE-862 / CWE-284 / CWE-639
* **Ubicación:** `sadi-core-api/src/server.ts` (líneas 68–99), `sadi-core-api/src/db/pgEngine.ts` (líneas 475–504) y rol PostgreSQL `sadi_app` (`rolbypassrls = t`)
* **Vector / Escenario de fallo:**
  1. `POST /rest/:table` y `POST /rpc/:fn` llaman `verifyAccessToken(req.headers.authorization)` pero **no rechazan la petición** cuando `claims === null`.
  2. Aunque `runWithOptionalClaims` inyecta `request.jwt.claims` en la transacción, el rol de conexión PostgreSQL `sadi_app` tiene `rolbypassrls = true`, por lo cual **PostgreSQL ignora todas las políticas RLS** de `patients`, `campaigns`, `staff`, `appointments`, `hospitals`, etc.
  3. `POST /admin/reload-catalog` está expuesto sin autenticación alguna.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Toda consulta a `/rest/:table` y `/rpc/:fn` debe exigir JWT válido (`401 Unauthorized` si falta), restringir tablas sensibles (`hospitals.password_hash`, `patients.password_hash`, `patients.password`), forzar aislamiento estricto por `hospital_id` del token (y `cursos_vida_asignados` para enfermería), y `POST /admin/reload-catalog` debe requerir `requireOpsAuth` + rol `noc_superadmin`.
  * *Actual:* Una petición `POST /rest/patients` sin cabecera `Authorization` devuelve registros PHI/PII de `public.patients` directamente en JSON.
* **Error externo vs. Log interno:**
  * *Externo:* `401 Unauthorized` (`"Autenticación requerida"`) o `403 Forbidden` (`"Acceso denegado a este recurso"`).
  * *Interno:* Registrar `security.unauthorized_rest_access` con tabla/RPC objetivo, IP y `user_id`/`hospital_id`.
* **Pasos para reproducir (Debugging):**
  1. Ejecutar `curl -X POST https://<api>/rest/patients -H "Content-Type: application/json" -d '{"action":"select","columns":"patient_id,name,document","limit":5}'` sin cabecera `Authorization`.
  2. Confirmar si devuelve `200 OK` con datos de pacientes en lugar de `401`.
* **Mitigación / Solución:**
  * Añadir middleware `requireSadiAuth` obligatorio en `/rest/:table` y `/rpc/:fn` (permitiendo únicamente las 1–2 rutas estrictamente públicas necesarias como `ConfirmAttendancePage` mediante token firmado de cita).
  * Crear un rol PostgreSQL sin `BYPASSRLS` (ej. `sadi_rls_user`) y ejecutar `SET LOCAL ROLE sadi_rls_user` dentro de `runWithOptionalClaims`, **o** inyectar obligatoriamente `WHERE hospital_id = claims.hospital_id` en `PgEngine` sobre toda tabla multi-tenant y bloquear lectura de columnas de credenciales (`password`, `password_hash`, `encrypted_password`).
  * Proteger `POST /admin/reload-catalog` con `requireOpsAuth` + `requireOpsRole("noc_superadmin")`.
* **Prueba automatizada sugerida:** Suite `pgEngine.accessControl.test.ts` verificando `401` sin token, `403` al consultar `hospital_id` de otro hospital, y bloqueo de columnas `password`/`password_hash`.

---

#### `[BAC-002]` Auto-escalación de privilegios en `POST /auth/update-user`
* **Severidad:** CRÍTICA · **Estado en SADI:** Mitigado (dic 2026 · P0 cerrado)
* **Categoría:** OWASP A01:2021 · CWE-269 (Improper Privilege Management) / CWE-915 (Mass Assignment)
* **Ubicación:** `sadi-core-api/src/auth/authRouter.ts` (líneas 403–425)
* **Vector / Escenario de fallo:** Cualquier usuario autenticado puede enviar `POST /auth/update-user` con `{"data": {"role": "super_admin", "hospital_id": "<otro_hospital_uuid>"}}`. El servidor hace merge directo sobre `raw_user_meta_data` (`COALESCE(raw_user_meta_data, '{}'::jsonb) || $1::jsonb`), y el siguiente `/auth/refresh` emitirá un JWT firmado con el nuevo rol y hospital inyectados.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Solo campos de perfil seguros (lista blanca: `display_name`, `phone`, `avatar_url`, `theme`) deben ser editables por el propio usuario; jamás `role`, `hospital_id`, `hospitalId`, `sub`, `email_verified` ni `cursos_vida_asignados`.
  * *Actual:* Acepta cualquier clave arbitraria dentro de `req.body.data` y sobrescribe atributos de autorización.
* **Pasos para reproducir (Debugging):**
  1. Autenticarse con un usuario de bajos privilegios y obtener `access_token`.
  2. Enviar `POST /auth/update-user` con `{"data":{"role":"super_admin"}}`.
  3. Invocar `GET /auth/user` y verificar que `user_metadata.role` cambió a `"super_admin"`.
* **Mitigación / Solución:**
  * Filtrar `req.body.data` con una lista blanca explícita de claves cosméticas (`ALLOWED_SELF_PROFILE_KEYS`).
  * Leer `role` y `hospital_id` exclusivamente desde `app_metadata` o tablas autoritativas (`public.hospitals` / `public.staff`), nunca desde `user_metadata`.
* **Prueba automatizada sugerida:** Test verificando que `POST /auth/update-user` con `{ data: { role: "super_admin", hospital_id: "otro" } }` ignora o rechaza (`400`) dichas claves.

---

#### `[BAC-003]` Funciones omnicanal `/functions/*` sin verificación de firma JWT
* **Severidad:** CRÍTICA · **Estado en SADI:** Mitigado (dic 2026 · P0 cerrado)
* **Categoría:** OWASP A01:2021 · CWE-347 (Improper Verification of Cryptographic Signature) / CWE-862
* **Ubicación:** `sadi-core-api/src/functionsRouter.ts`, `create-patient.ts` (líneas 30–41, 219–222), `send-sms.ts` (líneas 40–61, 168), `send-campaign-email.ts` (línea 213), `vapi-outbound-call.ts`, `manual-caller.ts`
* **Vector / Escenario de fallo:**
  1. `create-patient.ts` y `send-sms.ts` decodifican el payload del JWT usando únicamente `atob(parts[1])` **sin verificar la firma HMAC** (`jwt.verify`). Un atacante puede fabricar un token falso `eyJhbGciOiJub25lIn0.<payload_falso>.firma_falsa` con `"role":"super_admin"`.
  2. Además, si no se envía cabecera `Authorization`, `create-patient.ts:221` establece `authorized = true` y `send-sms.ts` / `send-campaign-email.ts` / `vapi-outbound-call.ts` ejecutan llamadas, SMS y correos sin autenticar al solicitante.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* `functionsRouter.ts` debe validar la firma criptográfica del JWT vía `verifyAccessToken()` para todas las funciones de usuario (`create-patient`, `send-sms`, `send-campaign-email`, `vapi-outbound-call`, `manual-caller`, `sync-campaign-responses`), dejando como única excepción `vapi-webhook` (que debe exigir firma/secreto estricto del proveedor).
  * *Actual:* Cualquier tercero en Internet puede invocar `/functions/vapi-outbound-call`, `/functions/send-sms` o `/functions/create-patient` sin token válido.
* **Pasos para reproducir (Debugging):**
  1. Enviar `POST /functions/send-sms` sin token con `{"mode":"direct","message":"test","recipients":[{"phone":"3001234567"}]}`.
  2. Enviar `POST /functions/create-patient` con un JWT de firma falsa (`header.payload_forjado.invalid`).
* **Mitigación / Solución:**
  * Centralizar la autenticación en `functionsRouter.ts` usando `verifyAccessToken(req.headers.authorization)` y pasar `verifiedClaims` en un header interno de confianza (o contexto), eliminando `decodeJwtPayload` no verificado.
  * Validar en cada función que el `hospitalId` solicitado coincida con `verifiedClaims.hospital_id` y que el rol tenga permiso (`puede_lanzar_llamadas`, `puede_enviar_mensajes`).

---

#### `[BAC-004]` Stream SSE `/realtime` público sin autenticación ni filtro de hospital
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A01:2021 · CWE-200 (Exposure of Sensitive Information)
* **Ubicación:** `sadi-core-api/src/server.ts` (líneas 108–125) y `pgEngine.ts` (líneas 796–806)
* **Vector / Escenario de fallo:** `GET /realtime` abre un stream Server-Sent Events sin verificar autenticación y emite `new: row` completo de `vapi_agent_sessions` y `campaign_channel_traceability` (teléfonos, nombres, transcripciones y resultados clínicos) hacia todos los clientes conectados sin filtrar por `hospital_id`.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Requerir token de corta duración o JWT válido para abrir el stream y emitir solo eventos donde `evt.new.hospital_id === claims.hospital_id`.
  * *Actual:* Cualquier cliente anónimo conectado a `GET /realtime` intercepta en vivo llamadas y mensajes de todos los hospitales.
* **Mitigación / Solución:**
  * Validar un ticket SSE efímero (emitido por endpoint autenticado `POST /auth/realtime-ticket`, TTL 60s) o `Authorization: Bearer`, y filtrar `onEvent` estrictamente por `hospital_id`.

---

### Dominio 3 · Inyección, Entrada Maliciosa y Carga de Archivos (`INJ`)

#### `[INJ-001]` Inyección SQL en consultas dinámicas del motor `PgEngine` y filtros `OR`
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (mantener vigilancia y pruebas de regresión)
* **Categoría:** OWASP A03:2021 (Inyección) · CWE-89
* **Ubicación:** `sadi-core-api/src/db/pgEngine.ts` (líneas 228–473, 717–794)
* **Vector / Escenario de fallo:** Un atacante envía payloads manipulados en `table`, `columns`, `filters`, `orders` o sintaxis PostgREST `or` (ej. `name.ilike.%' OR 1=1;--`, `table: "patients; DROP TABLE hospitals--"`) intentando romper el SQL generado.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Rechazar con `400/404` cualquier tabla o columna fuera del catálogo `information_schema` y parametrizar 100% los valores (`$1..$n`).
  * *Actual:* **Correctamente mitigado** mediante `getTableMeta()`, `assertColumn()`, `quoteIdent()` y parámetros enlazados `$n`. Riesgo residual menor: `pgEngine.ts` devuelve el mensaje SQL crudo si ocurre un error de casteo de tipos (ver `[DATA-003]`), y en `executeTableQuery` no existe tope máximo en `limit` (un cliente podría pedir `limit: 500000` causando agotamiento de memoria/DoS).
* **Pasos para reproducir (Debugging):**
  1. Enviar `POST /rest/patients` con `{"action":"select","filters":[{"op":"or","raw":"name.ilike.%' OR '1'='1"}]}`.
  2. Enviar `{"action":"select","limit":9999999}` y medir consumo de RAM del proceso Node.
* **Mitigación / Solución:**
  * Aplicar techo estricto en `PgEngine`: `limitVal = Math.min(limitVal, 1000)` para consultas desde cliente web (permitiendo >1000 solo en llamadas internas del servidor).
  * Enmascarar errores SQL (`22P02`, `42703`, etc.) devolviendo `400 Bad Request` genérico al cliente.

---

#### `[INJ-002]` Inyección de fórmulas CSV (DDE / Excel) y carga masiva sin límite de tamaño
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A03:2021 / A04:2021 · CWE-1236 (Improper Neutralization of Formula Elements in a CSV File) / CWE-400
* **Ubicación:** `_react_legacy/SADI_React-Node.js/src/components/CSVUploadDialog.jsx` (líneas 84–140) y servicios de exportación Excel (`campaignExcelExportService.js`, `cronogramaExcelService.js`, `histogramService.js`)
* **Vector / Escenario de fallo:**
  1. Un archivo CSV malicioso contiene nombres o direcciones que inician con `=`, `+`, `-`, `@`, `\t` o `\r` (ej. `=CMD|' /C calc'!A0` o `=HYPERLINK(...)`). Al importarse a BD y posteriormente exportarse en los reportes Excel de SADI, Excel puede ejecutar fórmulas o exfiltrar datos en el equipo del gerente del hospital.
  2. `CSVUploadDialog.jsx` ejecuta `await f.text()` sin limitar el tamaño del archivo (MB) ni validar el MIME real, permitiendo congelar el navegador o saturar el API con archivos de cientos de MB.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Validar tamaño máximo (ej. 15 MB / 25.000 filas por lote), neutralizar prefijos peligrosos (`=`, `+`, `-`, `@`) tanto al importar como al exportar a Excel (anteponiendo apóstrofo `'` si no es teléfono `+57...` válido).
  * *Actual:* Acepta cualquier tamaño de archivo y escribe cadenas crudas sin neutralización de fórmulas.
* **Pasos para reproducir (Debugging):**
  1. Subir un CSV con `nombre = "=1+1"` y `direccion = "@SUM(1+1)"`.
  2. Exportar el Excel de Campañas o Tablero SADI y abrirlo en Microsoft Excel.
* **Mitigación / Solución:**
  * Crear helper compartido `sanitizeSpreadsheetCell(val)` que neutralice cadenas que inicien con `=`, `+` (excepto teléfonos E.164 válidos `^\+\d{10,15}$`), `-`, `@`, `\t`, `\r`.
  * En `CSVUploadDialog.jsx`, rechazar archivos `> 15 MB` con mensaje claro antes de leer `f.text()`.

---

#### `[INJ-003]` Riesgo de XSS DOM en ventana de trazabilidad de llamadas (`innerHTML` / `document.write`)
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A03:2021 (Cross-Site Scripting) · CWE-79
* **Ubicación:** `_react_legacy/SADI_React-Node.js/src/services/callTraceLoggerService.js` (líneas 817, 838, 868, 871, 957)
* **Vector / Escenario de fallo:** La ventana emergente de trazabilidad en vivo construye HTML con template strings e inyecta en `innerHTML` y `win.document.write(...)`. Aunque muchos valores pasan por `escapeHtml()`, cualquier campo clínico o mensaje devuelto por un proveedor externo (ej. `endedMessage`, nombre de paciente o evento en `tr.events`) que se interpole sin `escapeHtml()` se ejecutará como JavaScript en el mismo origen que el JWT de `localStorage`.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Construir nodos DOM con `document.createElement` + `textContent` (cero `innerHTML` con datos dinámicos) y definir una `Content-Security-Policy` restrictiva.
  * *Actual:* Depende de aplicar manualmente `escapeHtml()` en cada interpolación de `innerHTML`.
* **Pasos para reproducir (Debugging):**
  1. Crear/simular un paciente con nombre `Test <img src=x onerror=alert(1)>` o inyectar un `endedMessage` con etiqueta `<script>`.
  2. Abrir el monitor de trazabilidad de llamada y verificar si se renderiza como texto plano o como HTML activo.
* **Mitigación / Solución:**
  * Migrar la renderización de filas en `callTraceLoggerService.js` a `textContent` / nodos DOM seguros y mantener pruebas unitarias verificando neutralización de `<script>`, `<img onerror=...>` y comillas.

---

#### `[INJ-004]` Ejecución de comandos del sistema y SSH desde el panel NOC (`sadi_ops`)
* **Severidad:** BAJA · **Estado en SADI:** Mitigado (mantener controles estrictos)
* **Categoría:** OWASP A03:2021 · CWE-78 (OS Command Injection)
* **Ubicación:** `sadi-core-api/src/ops/opsSecurity.ts` (líneas 227–255) y `opsDiagnostics.ts`
* **Vector / Escenario de fallo:** Si un operador NOC comprometido intentara inyectar metacaracteres de shell (`; rm -rf /`, `$(cat /etc/shadow)`) en el nombre del servicio a reiniciar, el puerto GSM a reparar o el filtro de logs.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Ejecutar únicamente binarios con `execFile` (sin `/bin/sh`), validar `serviceId` y `sourceId` contra listas cerradas (`MANAGED_SERVICES`, `LOG_SOURCES`) y validar `port` como entero `1..32`.
  * *Actual:* **Correctamente mitigado** localmente con `execFileSafe()` sin shell, timeouts estrictos y listas blancas. En comandos remotos SSH hacia Issabel/OpenVox (`runIssabelSsh`/`runOpenVoxSsh`), verificar siempre que ningún parámetro libre del request se concatene al comando remoto.
* **Mitigación / Solución:** Mantener validación estricta (`Number.isInteger(port) && port >= 1 && port <= 32`) y nunca pasar texto libre del usuario a comandos SSH.

---

### Dominio 4 · Criptografía, Secretos y Privacidad de Datos Clínicos (`DATA`)

#### `[DATA-001]` Contraseña en texto plano en `public.patients.password` y exposición de hashes en respuestas API
* **Severidad:** CRÍTICA · **Estado en SADI:** Mitigado (dic 2026 · P0 cerrado)
* **Categoría:** OWASP A02:2021 (Fallas Criptográficas) · CWE-256 / CWE-312 / CWE-200
* **Ubicación:** Tabla `public.patients` (columna `password` y `password_hash`), `sadi-core-api/src/functions/create-patient.ts` (línea 316: `.select("*")`), `sadi-core-api/src/db/pgEngine.ts`
* **Vector / Escenario de fallo:** Al registrar un paciente, `create_patient_secure` guarda la contraseña temporal en claro en la columna `password` (igual a la cédula) además de `password_hash`, y `create-patient.ts` devuelve `.select("*")` completo al navegador, exponiendo tanto `password` en claro como `password_hash` en el JSON de respuesta y en las consultas `SELECT * FROM patients`.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Eliminar la columna `public.patients.password` (mantener solo `password_hash` bcrypt) y excluir sistemáticamente `password`, `password_hash` y `encrypted_password` de cualquier respuesta HTTP.
  * *Actual:* La respuesta de `POST /functions/create-patient` incluye `"password": "<cedula>"` y `"password_hash": "$2a$10$..."`.
* **Pasos para reproducir (Debugging):**
  1. Registrar un paciente desde `/patients` observando la pestaña Network en DevTools.
  2. Inspeccionar la respuesta JSON de `/functions/create-patient`: aparecen `password` y `password_hash`.
* **Mitigación / Solución:**
  * Migración SQL: `UPDATE public.patients SET password = NULL;` y posteriormente `ALTER TABLE public.patients DROP COLUMN IF EXISTS password;`.
  * En `create-patient.ts` y `pgEngine.ts`, usar proyección explícita de columnas seguras (nunca devolver `password` ni `password_hash` al cliente).

---

#### `[DATA-002]` Archivos sensibles con credenciales y censo real de pacientes en `documents/` y `.env`
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A02:2021 / A05:2021 · CWE-312 / CWE-798
* **Ubicación:** `documents/Credenciales_Acceso_SADI_3280.xlsx`, `documents/BD Usuarios.xlsx`, `.env` en raíz
* **Vector / Escenario de fallo:** Almacenar hojas de cálculo con credenciales reales y censos nominales (125k+ pacientes con cédulas, teléfonos y direcciones) dentro del directorio de trabajo del proyecto expone datos sensibles protegidos por la Ley 1581 si alguien ejecuta un `git add .`, comparte un ZIP del repositorio o sube el proyecto a un entorno externo.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Ningún archivo con credenciales reales ni bases nominales de pacientes debe poder rastrearse en Git ni convivir con código fuente distribuible; las credenciales deben vivir en un gestor de secretos (Vault / 1Password / variables cifradas de Vercel y `/opt/sadi/sadi-core-api/.env` con permisos `chmod 600`).
  * *Actual:* Existen archivos Excel reales dentro de `documents/`.
* **Mitigación / Solución:**
  * Añadir reglas explícitas en `.gitignore` para `documents/*.xlsx`, `*.env`, `*.env.local`, `*.pem`, `*.key`, `*Credenciales*`, `*BD Usuarios*`.
  * Configurar hook pre-commit (`gitleaks` / `detect-secrets`) y almacenar el archivo madre de pacientes cifrado fuera del repositorio de código.

---

#### `[DATA-003]` Exposición de errores crudos de PostgreSQL y rutas internas al cliente
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A05:2021 (Configuración de Seguridad Incorrecta) · CWE-209
* **Ubicación:** `sadi-core-api/src/db/pgEngine.ts` (líneas 232, 244, 705–713, 784–792), `authRouter.ts` (líneas 135, 167, 336, 447), `functionsRouter.ts` (líneas 68–71)
* **Vector / Escenario de fallo:** Cuando ocurre una excepción en PostgreSQL o en Express, los bloques `catch` devuelven `err.message`, `err.code` y `err.detail` directamente en la respuesta HTTP (revelando nombres de tablas, columnas, tipos de datos, constraints y claves duplicadas).
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Mapear códigos PostgreSQL conocidos (`23505` -> `409 Registro duplicado`, `22P02` -> `400 Formato inválido`, `23503` -> `400 Referencia inválida`) a mensajes amigables genéricos y devolver un `traceId` para errores `500`, guardando el detalle técnico solo en los logs del VPS.
  * *Actual:* Expone mensajes crudos como `Columna "xyz" no existe en tabla "patients"` o `violates check constraint "campaigns_estado_check"`.
* **Mitigación / Solución:**
  * Implementar un traductor centralizado `mapDbErrorToSafeClientError(err, traceId)` en `pgEngine.ts` y un middleware global de errores en `server.ts`.

---

### Dominio 5 · Telefonía, Webhooks, SSRF y Fraude de Consumo (`TEL`)

#### `[TEL-001]` Validación condicional de webhook y riesgo de SSRF vía `controlUrl` / `webhookUrl`
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A10:2021 (SSRF) / A08:2021 · CWE-918 / CWE-345
* **Ubicación:** `sadi-core-api/src/functions/vapi-webhook.ts` (líneas 29–40, 78–87), `asterisk-openvox-amd/early_media_detector.py` (línea 1499)
* **Vector / Escenario de fallo:**
  1. En `vapi-webhook.ts:79`, `if (expectedSecret)` hace que la validación del secreto sea **opcional**: si `VAPI_WEBHOOK_SECRET` falta o queda vacío tras un despliegue, cualquier tercero puede inyectar webhooks falsos para crear citas falsas (`agendar_cita_res3280`), marcar pacientes como atendidos o disparar SMS de respaldo.
  2. `terminateVapiCallImmediately(controlUrl)` hace `fetch(controlUrl)` hacia una URL proveniente del JSON del webhook sin verificar que pertenezca al dominio oficial de Vapi (`https://*.vapi.ai`), habilitando SSRF hacia `http://127.0.0.1:8095/ops/...` o metadatos de red interna.
  3. Similarmente, `early_media_detector.py:1499` acepta `data.get("webhookUrl")` en `/sadi/preanswer-call`.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Rechazar con `500/401` si `VAPI_WEBHOOK_SECRET` no está configurado (fail-closed) usando comparación en tiempo constante (`crypto.timingSafeEqual`). Validar que `controlUrl` sea `https:` y su hostname termine en `.vapi.ai` (y `webhookUrl` esté en lista blanca).
  * *Actual:* Fail-open si falta la variable de entorno y `fetch()` sin restricción de host en `controlUrl`.
* **Mitigación / Solución:**
  * Exigir `VAPI_WEBHOOK_SECRET` no vacío y comparar con `timingSafeEqual`.
  * Validar `isAllowedVapiControlUrl(url)` (`protocol === "https:" && hostname.endsWith(".vapi.ai")`) y restringir `webhookUrl` en `early_media_detector.py` a dominios SADI configurados por entorno.

---

#### `[TEL-002]` Fraude de consumo (SMS Pumping / Llamadas masivas) y `smtpOverride` arbitrario
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A04:2021 (Diseño Inseguro) / A10:2021 · CWE-799 / CWE-918
* **Ubicación:** `sadi-core-api/src/functions/send-sms.ts` (líneas 182–218), `send-campaign-email.ts` (líneas 117–120, 195, 233), `vapi-outbound-call.ts`
* **Vector / Escenario de fallo:**
  1. `send-campaign-email.ts` acepta un objeto `smtpOverride` directamente desde el cuerpo HTTP del cliente (incluyendo `host`, `port`, `user`, `pass`, `resendApiKey`), permitiendo a un atacante usar el VPS como escáner de puertos internos (SSRF vía conexión SMTP a `127.0.0.1:<puerto>`) o como relay de phishing.
  2. Combinado con `[BAC-003]`, un atacante podría agotar el saldo de las SIM Cards OpenVox y los minutos de Vapi enviando ráfagas de hasta 200 SMS o llamadas por petición (`CAMPAIGN_SEND_MAX`).
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Ignorar completamente `smtpOverride` proveniente de clientes externos (leer configuración SMTP/Resend solo desde entorno o tabla de configuración firmada en BD), exigir JWT verificado y aplicar cuota diaria real en servidor (500 llamadas/día y tope SMS por hospital).
  * *Actual:* Acepta `smtpOverride` desde el body y solo valida cupos parcialmente en el cliente.
* **Mitigación / Solución:**
  * Eliminar `body.smtpOverride` en `send-campaign-email.ts`.
  * Aplicar rate limiting por `hospital_id` y validar en PostgreSQL el cupo diario antes de despachar a OpenVox o Vapi, más restricción de destinos telefónicos únicamente a prefijo `+57` (Colombia) para evitar fraude a números internacionales de tarifa premium.

---

#### `[TEL-003]` Fallos de troncal SIP (408/503), puertos GSM atascados y facturación falsa por buzón
* **Severidad:** ALTA (Operativa / Financiera) · **Estado en SADI:** Mitigado (monitoreo continuo vía NOC)
* **Categoría:** Confiabilidad de Telefonía & Integridad de Facturación RIPS
* **Ubicación:** `sadi-core-api/src/functions/vapi-outbound-call.ts`, `manual-caller.ts` (líneas 92–102), `asterisk-openvox-amd/early_media_detector.py`, `src/services/billingService.js`
* **Vector / Escenario de fallo:**
  1. Un puerto SIM de OpenVox pierde registro SIP/GSM o queda colgado, generando `call.in-progress.error-providerfault-outbound-sip-408-request-timeout` o `503`.
  2. La operadora celular salta a buzón de voz en ~20s y provoca cobro carrier o marca erróneamente al paciente como contactado/facturable.
  3. Un candado de puerto manual (SIM 29–32) queda `busy = true` si el navegador se cierra abruptamente.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Failover automático entre puertos GSM activos del pool (`13 -> 12 -> 15 -> 11 -> 16 -> 1 -> 2`), corte Pre-Answer SIP 183 antes del `200 OK` ($0 COP), clasificación verídica en Facturación/RIPS (`Contestó / Colgó` vs. `No contestó` vs. `Buzón Pre-Cobro`) y auto-liberación de candados manuales a los 15 minutos.
  * *Actual:* **Mitigado** en código y supervisado desde `/ops` (Panel NOC con botón de reparación de puerto).
* **Pasos para reproducir (Debugging):** Consultar el `Trace ID` (`SADI-TRACE-...`) o revisar en el Panel NOC (`Puertos SIM` + `Logs` de `sadi-openvox-bridge` y `asterisk`).

---

### Dominio 6 · Configuración de Seguridad, Red y Despliegue (`CFG`)

#### `[CFG-001]` CORS permisivo (`origin: true` + `credentials: true`) y ausencia de cabeceras de seguridad HTTP
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (dic 2026 · P1 cerrado)
* **Categoría:** OWASP A05:2021 (Configuración de Seguridad Incorrecta) · CWE-942 / CWE-693
* **Ubicación:** `sadi-core-api/src/server.ts` (líneas 22–38), `sadi-core-api/src/functions/send-sms.ts:14`, `send-campaign-email.ts:12` y `vercel.json` (líneas 13–23)
* **Vector / Escenario de fallo:**
  1. `server.ts` configura `cors({ origin: true, credentials: true })`, lo que refleja dinámicamente **cualquier** dominio `Origin` en `Access-Control-Allow-Origin` junto con `Access-Control-Allow-Credentials: true`.
  2. `vercel.json` no declara `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` ni `Referrer-Policy`.
* **Comportamiento esperado vs. Actual:**
  * *Esperado:* Lista blanca explícita de orígenes CORS (`https://sadi.apropiatic.com.co`, previews autorizados y `http://localhost:5173` solo en `NODE_ENV !== 'production'`), más cabeceras de endurecimiento en `vercel.json` y `helmet()` en Express.
  * *Actual:* Cualquier sitio web malicioso puede efectuar solicitudes autenticadas cross-origin contra el API de SADI si el usuario tiene sesión/cookies activas, y la app es susceptible a *clickjacking* (`iframe`).
* **Pasos para reproducir (Debugging):**
  1. Ejecutar `curl -i -X OPTIONS https://<api>/health -H "Origin: https://sitio-malicioso.tld"`.
  2. Verificar que la respuesta refleja `Access-Control-Allow-Origin: https://sitio-malicioso.tld` y `Access-Control-Allow-Credentials: true`.
* **Mitigación / Solución:**
  * Restringir `cors({ origin: ALLOWED_ORIGINS, credentials: true })` desde `process.env.SADI_ALLOWED_ORIGINS`.
  * Instalar y activar `helmet()` en `sadi-core-api/src/server.ts`.
  * Agregar cabeceras de seguridad (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`) en `vercel.json`.

---

#### `[CFG-002]` Desincronización del catálogo `PgEngine` tras migraciones SQL
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A05:2021 / Confiabilidad de Despliegue
* **Ubicación:** `sadi-core-api/src/db/pgEngine.ts` (líneas 120–215), `server.ts` (líneas 68–75)
* **Vector / Escenario de fallo:** `PgEngine` introspecciona tablas y funciones RPC (`pg_proc`) una sola vez al arrancar y los mantiene en memoria. Si se aplica una migración SQL que agrega columnas o cambia los parámetros de una RPC (como `get_cronograma_cohort_paginated`), las llamadas desde el frontend fallan silenciosamente o ignoran los nuevos parámetros hasta reiniciar `sadi-core-api.service` o invocar `/admin/reload-catalog`.
* **Mitigación / Solución:**
  * Incorporar siempre `systemctl restart sadi-core-api.service` (o `POST /ops/database/reload-catalog` autenticado por NOC) al final de todo script de migración SQL.
  * Agregar verificación automática en `PgEngine`: ante error PostgreSQL `42703` o `42883`, recargar catálogo una sola vez con debounce de 30s antes de fallar.

---

#### `[CFG-003]` Código duplicado heredado (`php-ssr/` y `supabase/functions/`) con deriva de seguridad
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (dic 2026 · P2 cerrado)
* **Categoría:** OWASP A06:2021 (Componentes Vulnerables y Desactualizados) · CWE-1104
* **Ubicación:** `php-ssr/` y `supabase/functions/` frente a `sadi-core-api/src/functions/`
* **Vector / Escenario de fallo:** Mantener versiones espejo de funciones omnicanal en `supabase/functions/` y una aplicación completa `php-ssr/` aumenta la superficie de ataque y provoca que parches de seguridad o reglas clínicas aplicadas en `sadi-core-api` no se repliquen en el código heredado.
* **Mitigación / Solución:**
  * Archivar o retirar `php-ssr/` y `supabase/functions/` del despliegue productivo si ya no están en uso, o marcarlos explícitamente como obsoletos y bloquear su exposición en Nginx/hosting.

---

### Dominio 7 · Lógica de Negocio Clínica, Integridad de Datos y Reglas Res. 3280 (`BIZ`)

#### `[BIZ-001]` Desincronización `localStorage` vs. PostgreSQL, fechas pasadas editables y canales inactivos en campañas
* **Severidad:** ALTA · **Estado en SADI:** Mitigado (diciembre 2026) · Mantener pruebas en CI
* **Categoría:** OWASP A04:2021 (Diseño Inseguro / Integridad de Datos) · CWE-840
* **Ubicación:** `campaignService.js`, `ResolutionAnnualMatrix.jsx`, `CampaignsPage.jsx`, `campaignDispatchService.js`, `20261217_cohort_all_patients_and_campaigns.sql`
* **Escenarios históricos corregidos:**
  1. Campañas creadas desde Cronograma/Campañas solo se guardaban en `localStorage` (`camp_*`) y no llegaban a `public.campaigns` en el VPS.
  2. Pacientes recién creados (como Jimmy Romero, edad 53, nacido en octubre) no aparecían en cohortes de campaña porque `get_cronograma_cohort_paginated` filtraba solo por mes de nacimiento y edad quinquenal Res. 3280.
  3. El Cronograma mostraba noviembre activo y permitía cliquear días pasados.
  4. Campañas con `Llamada IA: INACTIVA` seguían mostrando el bloque de llamada y reintentos en la tarjeta.
* **Controles activos y pruebas:** `campaignPersistenceAndCronogramaDate.test.js` (7 pruebas automatizadas en Vitest cubriendo fecha Colombia, bloqueo de pasado, normalización CHECK `campaigns_estado_check`, rehidratación BD y limpieza de canales inactivos).

---

#### `[BIZ-002]` Rellamado reiterado a pacientes ya citados y exposición de datos clínicos/técnicos en UI
* **Severidad:** MEDIA · **Estado en SADI:** Mitigado (diciembre 2026)
* **Categoría:** OWASP A04:2021 / Privacidad Clínica (Ley 1581)
* **Ubicación:** `sadi-core-api/src/functions/_shared/res3280Memory.ts`, `vapi-outbound-call.ts`, `DoctorPatientsPage.jsx`, `CampaignsPage.jsx`
* **Controles activos:**
  1. `evaluateRes3280RecallEligibility` bloquea rellamados automáticos a pacientes que ya atendieron exitosamente su llamada o tienen cita activa pendiente (hasta que asistan, cambie su año etario o exista prioridad crítica).
  2. Eliminado el botón y funciones de *Expediente* en Auxiliares de Enfermería para preservar 100% la privacidad de historia clínica.
  3. Purgadas referencias internas de infraestructura (`OpenVox`, `Gateway GSM`, `PJSIP/ARI`, `SIP 183`, `Puerto 13`, `VAPI`, `Supabase`) de la interfaz visible para hospitales.

---

## 5. Playbook Operativo de Debugging y Respuesta a Incidentes

### Runbook 1 · Debugging de Llamadas Salientes Fallidas (SIP 408 / 503 / Buzón)
1. **Capturar evidencia:** Copiar el reporte `SADI-TRACE-YYYYMMDD-...` desde la UI o consultar en VPS:
   ```bash
   sudo journalctl -u sadi-core-api -u sadi-openvox-bridge -n 120 --no-pager
   ```
2. **Clasificar causa según `endedReason`:**
   * `outbound-sip-408-request-timeout` / `503` / `failed-to-connect`: fallo de troncal SIP o puerto GSM caído (no penalizar al paciente ni facturar).
   * `voicemail` / `sip-183-voicemail-cancel`: buzón interceptado ($0 COP); reencolar o escalar a enfermería si agotó tandas.
   * `customer-ended-call` con `durationSeconds > 0`: paciente contestó y colgó (verificar clasificación en `billingService.js`).
3. **Verificación y reparación:** Ingresar al Panel NOC (`/ops`) → *Puertos SIM* → verificar registro SIP/GSM del puerto (ej. Puerto 13) y ejecutar *Reparar puerto* o verificar failover automático al pool (`13, 12, 15, 11, 16, 1, 2`).

### Runbook 2 · Debugging de Errores de Autenticación y Acceso (`401 / 403 / 500`)
1. Verificar salud del Núcleo SADI: `curl -fsS http://127.0.0.1:8095/health`.
2. Comprobar variables críticas en `/opt/sadi/sadi-core-api/.env` (`SADI_JWT_SECRET`, `SADI_OPS_JWT_SECRET`, `PGPASSWORD`, `VAPI_PRIVATE_KEY`, `VAPI_WEBHOOK_SECRET`).
3. Si es bloqueo NOC (`429`), revisar `sadi_ops.audit_logs` y `sadi_ops.operators` (`failed_attempts`, `locked_until`) para diferenciar error legítimo de ataque de fuerza bruta.
4. Si `POST /rest/*` o `POST /rpc/*` devuelve `404` tras una migración SQL, reiniciar `sadi-core-api.service` para recargar `PgEngine.loadCatalog()`.

### Runbook 3 · Debugging de Integridad de Datos (Pacientes / Campañas / Cronograma)
1. Verificar existencia real en VPS PostgreSQL 17:
   ```sql
   SELECT patient_id, name, document, curso_vida, zona, comuna, barrio, created_at
   FROM public.patients WHERE document = '<CEDULA>';
   ```
2. Verificar campañas persistidas:
   ```sql
   SELECT id, nombre, estado, destinatarios, fecha_programada,
          participantes->'_sadi_meta'->'canales_detalle' AS canales
   FROM public.campaigns ORDER BY created_at DESC LIMIT 10;
   ```
3. Confirmar que el trigger `trg_invalidate_cronograma_cache` limpió `public.cronograma_summary_cache` si los totales del encabezado no coinciden con el censo.

### Runbook 4 · Respuesta ante Incidente de Seguridad (P1 · Brecha o Abuso Activo)
1. **Contención inmediata (< 15 min):**
   * Revocar todas las sesiones comprometidas (`UPDATE sadi_ops.sessions SET revoked_at = now();` y rotación de `SADI_JWT_SECRET` / `SADI_OPS_JWT_SECRET` en `/opt/sadi/sadi-core-api/.env` + `systemctl restart sadi-core-api`).
   * Si hay abuso de llamadas o SMS: pausar temporalmente `sadi-openvox-bridge.service` y restringir origen en firewall/Nginx.
2. **Preservación de evidencia (< 30 min):**
   * Exportar snapshot de `sadi_ops.audit_logs`, logs de Nginx (`/var/log/nginx/access.log`) y `journalctl` de las últimas 24 horas en carpeta forense de solo lectura.
3. **Erradicación y recuperación:**
   * Aplicar el parche de código correspondiente (ver Sección 4), ejecutar suite completa (`npx vitest run` + `pytest`), rotar credenciales externas (`VAPI_PRIVATE_KEY`, `SMTP_PASS`, `RESEND_API_KEY`, `ASTERISK_BRIDGE_SECRET`) y validar servicios.
4. **Cierre y notificación (Ley 1581 / SIC):**
   * Documentar línea de tiempo, alcance de registros potencialmente expuestos, causa raíz y prueba automatizada añadida para evitar recurrencia.

---

## 6. Hoja de Ruta de Remediación Priorizada y Matriz de Pruebas

| Fase | Ventana objetivo | IDs a cerrar | Entregable y verificación automatizada |
|---|---|---|---|
| **Fase P0 (Completada · 2026-12-17)** | Cerrada y desplegada en VPS | `AUTH-001`, `BAC-001`, `BAC-002`, `BAC-003`, `DATA-001` | Eliminadas claves maestras y fallback JWT (`authRouter.ts`, `authService.js`, `doctor_login`); JWT obligatorio + revocación en `/rest`, `/rpc`, `/functions` y `/admin/reload-catalog`; bloqueada auto-escalación en `/auth/update-user`; eliminada columna `patients.password`, hasheados 1.017 `staff.doctor_password` con `bcrypt` + trigger. Verificado con `sadi-core-api/tests/security.hardening.test.ts` y 15 pruebas en vivo en VPS. |
| **Fase P1 (Completada · 2026-12-17)** | Cerrada y desplegada en VPS | `AUTH-003`, `AUTH-004`, `BAC-004`, `DATA-002`, `TEL-001`, `TEL-002`, `CFG-001` | Allowlist de `redirectTo` + `auth.recovery_tokens` (1 uso); rate limiting deslizante + `auth.sessions` con rotación/revocación; tickets SSE efímeros aislados por `hospital_id` en `/realtime`; retirado `smtpOverride` + cuota diaria servidor + restricción `+57`; `VAPI_WEBHOOK_SECRET` fail-closed + anti-SSRF en `controlUrl`/`webhookUrl`; CORS estricto + headers en `server.ts` y `vercel.json`; `.gitignore` + `scripts/security-precommit-check.mjs`. |
| **Fase P2 (Completada · 2026-12-17)** | Cerrada y desplegada en VPS | `AUTH-002`, `AUTH-005`, `INJ-001`, `INJ-002`, `INJ-003`, `DATA-003`, `CFG-002`, `CFG-003` | `DUMMY_BCRYPT_HASH` tiempo constante y `401`/`409` unificados; rehidratación autoritativa `GET /auth/user`; tope `5000` filas en `PgEngine`; sanitización CSV/Excel (`spreadsheetSecurity.js`) en importación (15 MB / 25k filas) y 9 exportaciones; cero `innerHTML`/`document.write` en `callTraceLoggerService.js`; traductor `mapDbErrorToSafeClientError` con `traceId`; auto-recarga catálogo `PgEngine`; avisos `DEPRECATED_DO_NOT_DEPLOY.md` en legado. |

> **Regla de oro del repositorio:** Cada vulnerabilidad mitigada o bug crítico resuelto debe agregar al menos **1 prueba automatizada de regresión** en Vitest (`_react_legacy/SADI_React-Node.js/src/**/*.test.js`), `sadi-core-api` o `pytest` (`asterisk-openvox-amd/test_*.py`) y actualizar la columna **Estado actual en SADI** de este documento.
