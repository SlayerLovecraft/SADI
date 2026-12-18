import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { PgEngine, JwtClaims } from "../db/pgEngine.ts";
import {
  DUMMY_BCRYPT_HASH,
  createRateLimiter,
  extractRequestIp,
  generateTraceId,
  getRequiredJwtSecret,
  issueRealtimeTicket,
  maskEmail,
  resolveSafeResetRedirectUrl,
  sanitizeUserSelfMetadata,
} from "../security/securityMiddleware.ts";

const SADI_JWT_ISSUER = "sadi-core-auth";
const SADI_JWT_AUDIENCE = "sadi-platform";

const getJwtTtl = () => {
  const raw = Number(process.env.SADI_JWT_TTL_SECONDS || 28800); // 8h por defecto
  if (!Number.isFinite(raw) || raw < 900) return 28800;
  return Math.min(86400, Math.round(raw));
};

const getRefreshTtl = () => Number(process.env.SADI_REFRESH_TTL_SECONDS || 14 * 86400);

// Caché corta (5s) de sesiones revocadas/activas para evitar latencia innecesaria en ráfagas
const sessionStatusCache = new Map<string, { valid: boolean; expiresAt: number }>();

export function invalidateSessionCache(sid?: string | null) {
  if (sid) sessionStatusCache.delete(sid);
}

/**
 * Verificación síncrona de firma criptográfica JWT (HS256 exclusivamente).
 * Rechaza tokens de recuperación (`kind === "recovery"`) salvo que se permita explícitamente.
 */
export function verifyAccessToken(
  authHeader?: string | null,
  opts?: { allowRecovery?: boolean },
): JwtClaims | null {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, getRequiredJwtSecret(), {
      algorithms: ["HS256"],
    }) as JwtClaims;
    if (!decoded || typeof decoded !== "object" || !decoded.sub) return null;
    if (decoded.kind === "refresh") return null;
    if (decoded.kind === "recovery" && !opts?.allowRecovery) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Verificación completa (firma criptográfica + validación de sesión activa en auth.sessions).
 */
export async function verifyAccessTokenAsync(
  engine: PgEngine,
  authHeader?: string | null,
  opts?: { allowRecovery?: boolean },
): Promise<JwtClaims | null> {
  const claims = verifyAccessToken(authHeader, opts);
  if (!claims) return null;

  // Los tokens de recuperación se validan contra auth.recovery_tokens (un solo uso)
  if (claims.kind === "recovery") {
    if (!opts?.allowRecovery || !claims.jti) return null;
    try {
      const { rows } = await engine.pool.query(
        `SELECT id, used_at, expires_at FROM auth.recovery_tokens
         WHERE token_jti = $1 AND user_id = $2 LIMIT 1`,
        [claims.jti, claims.sub],
      );
      const rec = rows[0];
      if (!rec || rec.used_at || new Date(rec.expires_at).getTime() <= Date.now()) {
        return null;
      }
      return claims;
    } catch {
      return null;
    }
  }

  // Verificar que la sesión no fue revocada en auth.sessions
  if (claims.sid) {
    const cached = sessionStatusCache.get(claims.sid);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.valid ? claims : null;
    }
    try {
      const { rows } = await engine.pool.query(
        `SELECT id, revoked_at, expires_at FROM auth.sessions WHERE id = $1 LIMIT 1`,
        [claims.sid],
      );
      const row = rows[0];
      const valid = Boolean(row && !row.revoked_at && new Date(row.expires_at).getTime() > Date.now());
      sessionStatusCache.set(claims.sid, { valid, expiresAt: Date.now() + 5000 });
      return valid ? claims : null;
    } catch {
      return null;
    }
  }

  return claims;
}

function resolveAuthoritativeHospitalRole(userRow: any, hospitalRow: any): "super_admin" | "hospital_admin" | "operator" {
  const appRole = String(userRow?.raw_app_meta_data?.role || "").trim().toLowerCase();
  if (appRole === "super_admin") return "super_admin";
  if (appRole === "operator") return "operator";
  // Compatibilidad con cuenta maestra existente si está marcada en app_metadata o tabla hospitals
  if (hospitalRow?.hospital_id === "a0000000-0000-0000-0000-000000000001") {
    return appRole === "hospital_admin" ? "hospital_admin" : "super_admin";
  }
  return "hospital_admin";
}

function stripHospitalSecrets(hospRow: any) {
  if (!hospRow || typeof hospRow !== "object") return null;
  const copy = { ...hospRow };
  delete copy.password_hash;
  delete copy.password;
  delete copy.support_notes;
  return copy;
}

async function createPersistedSession(
  engine: PgEngine,
  req: Request,
  params: {
    userId: string;
    userType: "hospital" | "doctor" | "patient";
    appRole: "super_admin" | "hospital_admin" | "operator" | "doctor" | "patient";
    email: string;
    hospitalId: string | null;
    doctorId?: string | null;
    patientId?: string | null;
    userMeta: Record<string, unknown>;
    appMeta: Record<string, unknown>;
    existingSessionId?: string | null;
    userRowExtras?: Record<string, unknown>;
  },
) {
  const secret = getRequiredJwtSecret();
  const ttl = getJwtTtl();
  const refreshTtl = getRefreshTtl();
  const expiresAtSec = Math.floor(Date.now() / 1000) + ttl;
  const refreshExpiresIso = new Date(Date.now() + refreshTtl * 1000).toISOString();
  const sessionId = params.existingSessionId || crypto.randomUUID();
  const refreshJti = crypto.randomUUID();
  const accessJti = crypto.randomUUID();
  const ip = extractRequestIp(req);
  const ua = String(req.headers["user-agent"] || "").slice(0, 280);

  if (params.existingSessionId) {
    await engine.pool.query(
      `UPDATE auth.sessions
       SET refresh_jti = $1, last_seen_at = now(), expires_at = $2, ip_address = $3
       WHERE id = $4`,
      [refreshJti, refreshExpiresIso, ip, sessionId],
    );
  } else {
    await engine.pool.query(
      `INSERT INTO auth.sessions
         (id, user_id, user_type, app_role, hospital_id, refresh_jti, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        sessionId,
        params.userId,
        params.userType,
        params.appRole,
        params.hospitalId,
        refreshJti,
        ip,
        ua,
        refreshExpiresIso,
      ],
    );
  }
  invalidateSessionCache(sessionId);

  const safeUserMeta = {
    ...params.userMeta,
    role: params.appRole,
    hospital_id: params.hospitalId,
    hospitalId: params.hospitalId,
  };

  const claims: JwtClaims = {
    sub: params.userId,
    email: params.email,
    role: "authenticated",
    appRole: params.appRole,
    aud: SADI_JWT_AUDIENCE,
    sid: sessionId,
    jti: accessJti,
    kind: "access",
    hospital_id: params.hospitalId,
    doctor_id: params.doctorId || null,
    patient_id: params.patientId || null,
    user_metadata: safeUserMeta,
    app_metadata: {
      ...params.appMeta,
      role: params.appRole,
      user_type: params.userType,
      hospital_id: params.hospitalId,
    },
  };

  const accessToken = jwt.sign(claims, secret, {
    expiresIn: ttl,
    algorithm: "HS256",
    issuer: SADI_JWT_ISSUER,
  });

  const refreshToken = jwt.sign(
    {
      sub: params.userId,
      email: params.email,
      sid: sessionId,
      jti: refreshJti,
      user_type: params.userType,
      kind: "refresh",
    },
    secret,
    {
      expiresIn: refreshTtl,
      algorithm: "HS256",
      issuer: SADI_JWT_ISSUER,
    },
  );

  const user = {
    id: params.userId,
    aud: SADI_JWT_AUDIENCE,
    role: params.appRole,
    email: params.email,
    user_metadata: safeUserMeta,
    app_metadata: claims.app_metadata,
    ...(params.userRowExtras || {}),
  };

  return {
    user,
    session: {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: ttl,
      expires_at: expiresAtSec,
      user,
    },
  };
}

export function createAuthRouter(engine: PgEngine): Router {
  const router = Router();

  const loginRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.SADI_AUTH_LOGIN_RATE_MAX || 20),
    keyPrefix: "auth_login",
    keyFn: (req) => `${extractRequestIp(req)}:${String(req.body?.email || req.body?.identifier || "").trim().toLowerCase()}`,
    message: "Demasiados intentos de inicio de sesión. Intenta nuevamente en unos minutos.",
  });

  const sensitiveAuthRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.SADI_AUTH_SENSITIVE_RATE_MAX || 10),
    keyPrefix: "auth_sensitive",
    message: "Demasiadas solicitudes desde esta dirección. Intenta nuevamente en unos minutos.",
  });

  // --------------------------------------------------------------------------
  // POST /auth/login — Login administrativo hospitalario (bcrypt estricto, cero claves maestras)
  // --------------------------------------------------------------------------
  router.post("/login", loginRateLimit, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (!email || !password) {
        return res.status(400).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "Correo y contraseña requeridos." },
        });
      }

      const [userRes, hospRes] = await Promise.all([
        engine.pool.query(
          `SELECT id, aud, role, email, encrypted_password, email_confirmed_at,
                  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
           FROM auth.users WHERE lower(email) = $1 LIMIT 1`,
          [email],
        ),
        engine.pool.query(
          `SELECT * FROM public.hospitals WHERE lower(email) = $1 LIMIT 1`,
          [email],
        ),
      ]);

      const userRow = userRes.rows[0] || null;
      const hospitalRow = hospRes.rows[0] || null;

      // Comparación en tiempo constante (AUTH-002): siempre ejecutar bcrypt.compare
      const hashToCheck =
        userRow?.encrypted_password ||
        (hospitalRow?.password_hash && String(hospitalRow.password_hash).startsWith("$2")
          ? String(hospitalRow.password_hash)
          : DUMMY_BCRYPT_HASH);

      const passwordMatches = await bcrypt.compare(password, hashToCheck);
      const hasAccount = Boolean(userRow || (hospitalRow && String(hospitalRow.password_hash || "").startsWith("$2")));

      if (!hasAccount || !passwordMatches) {
        console.warn("[auth.login_failed]", { email: maskEmail(email), ip: extractRequestIp(req), reason: hasAccount ? "bad_password" : "unknown_user" });
        return res.status(401).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "Credenciales inválidas" },
        });
      }

      if (hospitalRow && hospitalRow.is_active === false) {
        console.warn("[auth.login_hospital_suspended]", {
          email: maskEmail(email),
          hospitalId: hospitalRow.hospital_id,
          ip: extractRequestIp(req),
        });
        return res.status(403).json({
          data: { user: null, session: null, hospital: null },
          error: {
            message: "La cuenta de este hospital se encuentra suspendida temporalmente. Contacta a soporte técnico de APROPIATIC.",
          },
        });
      }

      // Asegurar existencia de fila en auth.users si solo existía hash bcrypt en public.hospitals
      let effectiveUser = userRow;
      if (!effectiveUser && hospitalRow) {
        const hid = hospitalRow.hospital_id || crypto.randomUUID();
        const ins = await engine.pool.query(
          `INSERT INTO auth.users
             (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
           VALUES ($1, 'authenticated', 'authenticated', $2, $3, now(), $4::jsonb, $5::jsonb, now(), now())
           ON CONFLICT (email) DO UPDATE SET updated_at = now()
           RETURNING *`,
          [
            hid,
            email,
            hospitalRow.password_hash,
            JSON.stringify({ provider: "email", providers: ["email"], role: "hospital_admin" }),
            JSON.stringify({ sub: hid, email, hospital_id: hid, hospital_name: hospitalRow.name }),
          ],
        );
        effectiveUser = ins.rows[0];
      }

      const appRole = resolveAuthoritativeHospitalRole(effectiveUser, hospitalRow);
      const resolvedHospitalId =
        hospitalRow?.hospital_id ||
        effectiveUser?.raw_app_meta_data?.hospital_id ||
        effectiveUser?.raw_user_meta_data?.hospital_id ||
        effectiveUser?.id ||
        null;

      const payload = await createPersistedSession(engine, req, {
        userId: effectiveUser.id,
        userType: "hospital",
        appRole,
        email: effectiveUser.email,
        hospitalId: resolvedHospitalId,
        userMeta: {
          ...(effectiveUser.raw_user_meta_data || {}),
          hospital_name: hospitalRow?.name || effectiveUser.raw_user_meta_data?.hospital_name || null,
        },
        appMeta: effectiveUser.raw_app_meta_data || { provider: "email", providers: ["email"] },
        userRowExtras: {
          email_confirmed_at: effectiveUser.email_confirmed_at,
          created_at: effectiveUser.created_at,
          updated_at: effectiveUser.updated_at,
        },
      });

      return res.json({
        data: {
          ...payload,
          hospital: stripHospitalSecrets(hospitalRow),
        },
        error: null,
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/login error:`, err);
      return res.status(500).json({
        data: { user: null, session: null, hospital: null },
        error: { message: `Error interno procesando la solicitud. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/doctor-login — Login seguro de Auxiliares de Enfermería / Médicos (con JWT real)
  // --------------------------------------------------------------------------
  router.post("/doctor-login", loginRateLimit, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (!email || !password) {
        return res.status(400).json({
          data: { user: null, session: null, staff: null },
          error: { message: "Correo y contraseña requeridos." },
        });
      }

      const { rows } = await engine.pool.query(
        `SELECT s.doctor_id, s.doctor_name, s.doctor_email, s.doctor_password,
                s.doctor_specialty, s.rol, s.cursos_vida_asignados, s.grupos_riesgo_asignados,
                s.solo_lectura, s.puede_lanzar_llamadas, s.puede_enviar_mensajes,
                s.puede_crear_campanas, s.puede_editar_pacientes, s.hospital_id, s.is_active,
                h.name AS hospital_name,
                COALESCE(h.is_active, true) AS hospital_is_active
         FROM public.staff s
         LEFT JOIN public.hospitals h ON h.hospital_id = s.hospital_id
         WHERE lower(s.doctor_email) = $1
         LIMIT 1`,
        [email],
      );
      const staff = rows[0] || null;
      const storedPass = String(staff?.doctor_password || "");
      const isBcrypt = storedPass.startsWith("$2a$") || storedPass.startsWith("$2b$") || storedPass.startsWith("$2y$");
      const hashToCheck = isBcrypt ? storedPass : DUMMY_BCRYPT_HASH;
      const valid = await bcrypt.compare(password, hashToCheck);

      if (!staff || staff.is_active === false || !isBcrypt || !valid) {
        console.warn("[auth.doctor_login_failed]", {
          email: maskEmail(email),
          ip: extractRequestIp(req),
          reason: !staff ? "unknown_staff" : staff.is_active === false ? "inactive_staff" : "bad_password",
        });
        return res.status(401).json({
          data: { user: null, session: null, staff: null },
          error: { message: "Credenciales inválidas" },
        });
      }

      if (staff.hospital_is_active === false) {
        console.warn("[auth.doctor_login_hospital_suspended]", {
          email: maskEmail(email),
          hospitalId: staff.hospital_id,
          ip: extractRequestIp(req),
        });
        return res.status(403).json({
          data: { user: null, session: null, staff: null },
          error: {
            message: "El portal del hospital al que perteneces se encuentra suspendido temporalmente. Contacta a soporte técnico de APROPIATIC.",
          },
        });
      }

      await engine.pool
        .query("UPDATE public.staff SET last_login_at = now(), updated_at = now() WHERE doctor_id = $1", [staff.doctor_id])
        .catch(() => null);

      const safeStaff = {
        doctor_id: staff.doctor_id,
        doctor_name: staff.doctor_name,
        doctor_email: staff.doctor_email,
        doctor_specialty: staff.doctor_specialty,
        rol: staff.rol || "Enfermera",
        cursos_vida_asignados: Array.isArray(staff.cursos_vida_asignados) ? staff.cursos_vida_asignados : [],
        grupos_riesgo_asignados: Array.isArray(staff.grupos_riesgo_asignados) ? staff.grupos_riesgo_asignados : [],
        solo_lectura: staff.solo_lectura !== undefined ? Boolean(staff.solo_lectura) : true,
        puede_lanzar_llamadas: Boolean(staff.puede_lanzar_llamadas),
        puede_enviar_mensajes: Boolean(staff.puede_enviar_mensajes),
        puede_crear_campanas: Boolean(staff.puede_crear_campanas),
        puede_editar_pacientes: Boolean(staff.puede_editar_pacientes),
        hospital_id: staff.hospital_id,
        hospital_name: staff.hospital_name || "EPS SADI Salud",
      };

      const payload = await createPersistedSession(engine, req, {
        userId: staff.doctor_id,
        userType: "doctor",
        appRole: "doctor",
        email: staff.doctor_email,
        hospitalId: staff.hospital_id || null,
        doctorId: staff.doctor_id,
        userMeta: {
          nombre: safeStaff.doctor_name,
          doctor_id: safeStaff.doctor_id,
          doctor_specialty: safeStaff.doctor_specialty,
          rol: safeStaff.rol,
          hospital_name: safeStaff.hospital_name,
          cursos_vida_asignados: safeStaff.cursos_vida_asignados,
          solo_lectura: safeStaff.solo_lectura,
          puede_lanzar_llamadas: safeStaff.puede_lanzar_llamadas,
          puede_enviar_mensajes: safeStaff.puede_enviar_mensajes,
          puede_crear_campanas: safeStaff.puede_crear_campanas,
          puede_editar_pacientes: safeStaff.puede_editar_pacientes,
        },
        appMeta: {
          provider: "staff",
          doctor_id: safeStaff.doctor_id,
          puede_lanzar_llamadas: safeStaff.puede_lanzar_llamadas,
          puede_enviar_mensajes: safeStaff.puede_enviar_mensajes,
          puede_crear_campanas: safeStaff.puede_crear_campanas,
          puede_editar_pacientes: safeStaff.puede_editar_pacientes,
        },
      });

      return res.json({
        data: {
          ...payload,
          staff: safeStaff,
        },
        error: null,
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/doctor-login error:`, err);
      return res.status(500).json({
        data: { user: null, session: null, staff: null },
        error: { message: `Error interno procesando la solicitud. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/patient-login — Login seguro de pacientes (para App Móvil SADI)
  // --------------------------------------------------------------------------
  router.post("/patient-login", loginRateLimit, async (req: Request, res: Response) => {
    try {
      const identifier = String(req.body?.identifier || req.body?.email || req.body?.document || "").trim();
      const password = String(req.body?.password || "");
      if (!identifier || !password) {
        return res.status(400).json({
          data: { user: null, session: null, patient: null },
          error: { message: "Documento o correo y contraseña requeridos." },
        });
      }

      const normLower = identifier.toLowerCase();
      const { rows } = await engine.pool.query(
        `SELECT patient_id, hospital_id, name, email, document, phone, password_hash
         FROM public.patients
         WHERE lower(coalesce(email, '')) = $1 OR trim(coalesce(document, '')) = $2
         LIMIT 1`,
        [normLower, identifier],
      );
      const patient = rows[0] || null;
      const storedHash = String(patient?.password_hash || "");
      const isBcrypt = storedHash.startsWith("$2a$") || storedHash.startsWith("$2b$") || storedHash.startsWith("$2y$");
      const valid = await bcrypt.compare(password, isBcrypt ? storedHash : DUMMY_BCRYPT_HASH);

      if (!patient || !isBcrypt || !valid) {
        return res.status(401).json({
          data: { user: null, session: null, patient: null },
          error: { message: "Credenciales inválidas" },
        });
      }

      const safePatient = {
        id: patient.patient_id,
        patient_id: patient.patient_id,
        email: patient.email,
        nombre: patient.name,
        documento: patient.document,
        telefono: patient.phone,
        hospitalId: patient.hospital_id,
      };

      const payload = await createPersistedSession(engine, req, {
        userId: patient.patient_id,
        userType: "patient",
        appRole: "patient",
        email: patient.email || `${patient.document}@paciente.sadi`,
        hospitalId: patient.hospital_id || null,
        patientId: patient.patient_id,
        userMeta: {
          nombre: patient.name,
          documento: patient.document,
          telefono: patient.phone,
        },
        appMeta: { provider: "patient", patient_id: patient.patient_id },
      });

      return res.json({
        data: {
          ...payload,
          patient: safePatient,
        },
        error: null,
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/patient-login error:`, err);
      return res.status(500).json({
        data: { user: null, session: null, patient: null },
        error: { message: `Error interno procesando la solicitud. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/signup — Registro estándar con anti-enumeración y sanitización de metadata
  // --------------------------------------------------------------------------
  router.post("/signup", sensitiveAuthRateLimit, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      const rawMeta = req.body?.options?.data || req.body?.data || {};
      if (!email || !email.includes("@") || password.length < 8) {
        return res.status(400).json({
          data: { user: null, session: null },
          error: { message: "Correo válido y contraseña (mín. 8 caracteres) requeridos." },
        });
      }

      const existing = await engine.pool.query("SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1", [email]);
      if (existing.rows.length > 0) {
        return res.status(409).json({
          data: { user: null, session: null },
          error: { message: "No fue posible completar el registro con este correo electrónico." },
        });
      }

      const { sanitized } = sanitizeUserSelfMetadata(rawMeta);
      const id = crypto.randomUUID();
      const hash = await bcrypt.hash(password, 12);
      const userMeta = { ...sanitized, sub: id, email, email_verified: true };
      const { rows } = await engine.pool.query(
        `INSERT INTO auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
         VALUES ($1, 'authenticated', 'authenticated', $2, $3, now(), $4::jsonb, $5::jsonb, now(), now())
         RETURNING *`,
        [id, email, hash, JSON.stringify({ provider: "email", providers: ["email"], role: "hospital_admin" }), JSON.stringify(userMeta)],
      );

      const payload = await createPersistedSession(engine, req, {
        userId: rows[0].id,
        userType: "hospital",
        appRole: "hospital_admin",
        email: rows[0].email,
        hospitalId: null,
        userMeta,
        appMeta: rows[0].raw_app_meta_data || { provider: "email" },
      });
      return res.status(201).json({ data: payload, error: null });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/signup error:`, err);
      return res.status(500).json({
        data: { user: null, session: null },
        error: { message: `Error interno procesando la solicitud. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/register-hospital — Registro transaccional con mensaje 409 unificado (AUTH-002)
  // --------------------------------------------------------------------------
  router.post("/register-hospital", sensitiveAuthRateLimit, async (req: Request, res: Response) => {
    const client = await engine.pool.connect();
    try {
      const body = req.body || {};
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const name = String(body.name || "").trim();
      const nit = String(body.nit || "").trim();
      const repsCode = String(body.reps_code || "").trim() || null;
      const institutionType = String(body.institution_type || "ESE Municipal").trim();
      const complexityLevel = String(body.complexity_level || "").trim() || null;
      const country = String(body.country || "Colombia").trim();
      const department = String(body.department || "").trim();
      const city = String(body.city || "").trim();
      const address = String(body.address || "").trim();
      const phone = String(body.phone || "").trim() || null;
      const contactName = String(body.contact_name || "").trim() || null;
      const estimatedPopulationRaw = body.estimated_population;
      const estimatedPopulation =
        estimatedPopulationRaw !== null && estimatedPopulationRaw !== undefined && String(estimatedPopulationRaw).trim() !== ""
          ? Math.max(0, Math.round(Number(estimatedPopulationRaw)))
          : null;
      const offersHomeCare = Boolean(body.offers_home_care);
      const offersWhatsapp = Boolean(body.offers_whatsapp);
      const wantsWhatsappAddon = offersWhatsapp
        ? null
        : body.wants_whatsapp_addon === null || body.wants_whatsapp_addon === undefined
          ? null
          : Boolean(body.wants_whatsapp_addon);
      const whatsappNumber = offersWhatsapp ? (String(body.whatsapp_number || "").trim() || null) : null;

      if (!name || !nit || !address || !country || !department || !city) {
        return res.status(400).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "Nombre, NIT, dirección y localidad (país, departamento y ciudad) son obligatorios." },
        });
      }
      if (!email || !email.includes("@")) {
        return res.status(400).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "Ingresa un correo electrónico institucional válido." },
        });
      }
      if (password.length < 8) {
        return res.status(400).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "La contraseña debe tener al menos 8 caracteres." },
        });
      }
      if (!offersWhatsapp && wantsWhatsappAddon === null) {
        return res.status(400).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "Indica si deseas habilitar el servicio de atención por WhatsApp con SADI." },
        });
      }

      const [dupHosp, dupAuth, dupStaff] = await Promise.all([
        client.query("SELECT hospital_id FROM public.hospitals WHERE lower(email) = $1 LIMIT 1", [email]),
        client.query("SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1", [email]),
        client.query("SELECT doctor_id FROM public.staff WHERE lower(doctor_email) = $1 LIMIT 1", [email]),
      ]);

      // AUTH-002: Mensaje 409 unificado sin revelar si el correo pertenece a hospital o enfermería
      if (dupHosp.rows.length > 0 || dupAuth.rows.length > 0 || dupStaff.rows.length > 0) {
        console.warn("[auth.register_hospital_conflict]", {
          email: maskEmail(email),
          inHospitals: dupHosp.rows.length > 0,
          inAuth: dupAuth.rows.length > 0,
          inStaff: dupStaff.rows.length > 0,
        });
        return res.status(409).json({
          data: { user: null, session: null, hospital: null },
          error: { message: "No fue posible completar el registro con este correo electrónico." },
        });
      }

      const hospitalId = crypto.randomUUID();
      const hash = await bcrypt.hash(password, 12);
      const userMeta = {
        sub: hospitalId,
        email,
        role: "hospital_admin",
        hospital_id: hospitalId,
        hospital_name: name,
        nit,
        country,
        department,
        city,
        email_verified: true,
      };
      const appMeta = {
        provider: "email",
        providers: ["email"],
        role: "hospital_admin",
        hospital_id: hospitalId,
      };

      await client.query("BEGIN");

      const authIns = await client.query(
        `INSERT INTO auth.users (
           id, aud, role, email, encrypted_password, email_confirmed_at,
           raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         )
         VALUES ($1, 'authenticated', 'authenticated', $2, $3, now(), $4::jsonb, $5::jsonb, now(), now())
         RETURNING *`,
        [hospitalId, email, hash, JSON.stringify(appMeta), JSON.stringify(userMeta)],
      );

      const hospIns = await client.query(
        `INSERT INTO public.hospitals (
           hospital_id, name, email, password_hash, nit, reps_code,
           institution_type, complexity_level, country, department, city, address,
           phone, contact_name, estimated_population,
           offers_home_care, offers_whatsapp, wants_whatsapp_addon, whatsapp_number,
           created_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12,
           $13, $14, $15,
           $16, $17, $18, $19,
           now(), now()
         )
         RETURNING *`,
        [
          hospitalId, name, email, hash, nit, repsCode,
          institutionType, complexityLevel, country, department, city, address,
          phone, contactName, Number.isFinite(estimatedPopulation) ? estimatedPopulation : null,
          offersHomeCare, offersWhatsapp, wantsWhatsappAddon, whatsappNumber,
        ],
      );

      await client.query("COMMIT");

      const payload = await createPersistedSession(engine, req, {
        userId: authIns.rows[0].id,
        userType: "hospital",
        appRole: "hospital_admin",
        email,
        hospitalId,
        userMeta,
        appMeta,
      });

      return res.status(201).json({
        data: {
          ...payload,
          hospital: stripHospitalSecrets(hospIns.rows[0]),
        },
        error: null,
      });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => null);
      const traceId = generateTraceId("SADI-REG");
      console.error(`[${traceId}] /auth/register-hospital error:`, err);
      return res.status(500).json({
        data: { user: null, session: null, hospital: null },
        error: { message: `Error interno registrando la institución. Referencia: ${traceId}` },
      });
    } finally {
      client.release();
    }
  });

  // --------------------------------------------------------------------------
  // GET /auth/user — Rehidratación autoritativa desde servidor (AUTH-005)
  // --------------------------------------------------------------------------
  router.get("/user", async (req: Request, res: Response) => {
    try {
      const claims = await verifyAccessTokenAsync(engine, req.headers.authorization);
      if (!claims?.sub) {
        return res.status(401).json({ data: { user: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }

      if (claims.appRole === "doctor") {
        const { rows } = await engine.pool.query(
          `SELECT s.doctor_id, s.doctor_name, s.doctor_email, s.doctor_specialty, s.rol,
                  s.cursos_vida_asignados, s.grupos_riesgo_asignados, s.solo_lectura,
                  s.puede_lanzar_llamadas, s.puede_enviar_mensajes, s.puede_crear_campanas,
                  s.puede_editar_pacientes, s.hospital_id, s.is_active, h.name AS hospital_name,
                  COALESCE(h.is_active, true) AS hospital_is_active
           FROM public.staff s
           LEFT JOIN public.hospitals h ON h.hospital_id = s.hospital_id
           WHERE s.doctor_id = $1 LIMIT 1`,
          [claims.doctor_id || claims.sub],
        );
        const st = rows[0];
        if (!st || st.is_active === false || st.hospital_is_active === false) {
          return res.status(401).json({ data: { user: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
        }
        return res.json({
          data: {
            user: {
              id: st.doctor_id,
              doctor_id: st.doctor_id,
              email: st.doctor_email,
              role: "doctor",
              appRole: "doctor",
              nombre: st.doctor_name,
              doctor_specialty: st.doctor_specialty,
              rol: st.rol || "Enfermera",
              hospitalId: st.hospital_id,
              hospital_name: st.hospital_name || "EPS SADI Salud",
              cursos_vida_asignados: Array.isArray(st.cursos_vida_asignados) ? st.cursos_vida_asignados : [],
              grupos_riesgo_asignados: Array.isArray(st.grupos_riesgo_asignados) ? st.grupos_riesgo_asignados : [],
              solo_lectura: st.solo_lectura !== undefined ? Boolean(st.solo_lectura) : true,
              puede_lanzar_llamadas: Boolean(st.puede_lanzar_llamadas),
              puede_enviar_mensajes: Boolean(st.puede_enviar_mensajes),
              puede_crear_campanas: Boolean(st.puede_crear_campanas),
              puede_editar_pacientes: Boolean(st.puede_editar_pacientes),
            },
          },
          error: null,
        });
      }

      if (claims.appRole === "patient") {
        const { rows } = await engine.pool.query(
          `SELECT patient_id, hospital_id, name, email, document, phone FROM public.patients WHERE patient_id = $1 LIMIT 1`,
          [claims.patient_id || claims.sub],
        );
        const pt = rows[0];
        if (!pt) {
          return res.status(401).json({ data: { user: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
        }
        return res.json({
          data: {
            user: {
              id: pt.patient_id,
              email: pt.email,
              role: "patient",
              appRole: "patient",
              nombre: pt.name,
              documento: pt.document,
              telefono: pt.phone,
              hospitalId: pt.hospital_id,
            },
          },
          error: null,
        });
      }

      const { rows } = await engine.pool.query(
        `SELECT id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         FROM auth.users WHERE id = $1 LIMIT 1`,
        [claims.sub],
      );
      if (!rows[0]) {
        return res.status(401).json({ data: { user: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }
      const r = rows[0];
      const hospRes = await engine.pool.query(
        `SELECT * FROM public.hospitals WHERE hospital_id = $1 OR lower(email) = lower($2) LIMIT 1`,
        [claims.hospital_id || r.id, r.email],
      );
      const hosp = stripHospitalSecrets(hospRes.rows[0] || null);
      if (hosp && hosp.is_active === false) {
        return res.status(401).json({ data: { user: null }, error: { message: "Cuenta institucional suspendida", status: 401 } });
      }
      const appRole = resolveAuthoritativeHospitalRole(r, hosp);

      return res.json({
        data: {
          user: {
            id: r.id,
            aud: r.aud,
            role: appRole,
            appRole,
            email: r.email,
            email_confirmed_at: r.email_confirmed_at,
            hospitalId: hosp?.hospital_id || claims.hospital_id || r.id,
            hospital_name: hosp?.name || r.raw_user_meta_data?.hospital_name || null,
            user_metadata: {
              ...(r.raw_user_meta_data || {}),
              role: appRole,
              hospital_id: hosp?.hospital_id || claims.hospital_id || r.id,
            },
            app_metadata: r.raw_app_meta_data || {},
            created_at: r.created_at,
            updated_at: r.updated_at,
          },
          hospital: hosp,
        },
        error: null,
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/user error:`, err);
      return res.status(500).json({ data: { user: null }, error: { message: `Error interno. Referencia: ${traceId}` } });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/refresh — Rotación segura de refresh token validada en auth.sessions (AUTH-004)
  // --------------------------------------------------------------------------
  router.post("/refresh", async (req: Request, res: Response) => {
    try {
      const token = String(req.body?.refresh_token || "").trim();
      if (!token) {
        return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }
      const decoded = jwt.verify(token, getRequiredJwtSecret(), { algorithms: ["HS256"] }) as any;
      if (!decoded?.sub || decoded?.kind !== "refresh" || !decoded?.sid || !decoded?.jti) {
        return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }

      const sessRes = await engine.pool.query(
        `SELECT id, user_id, user_type, app_role, hospital_id, refresh_jti, revoked_at, expires_at
         FROM auth.sessions WHERE id = $1 LIMIT 1`,
        [decoded.sid],
      );
      const sess = sessRes.rows[0];
      if (
        !sess ||
        sess.revoked_at ||
        sess.refresh_jti !== decoded.jti ||
        new Date(sess.expires_at).getTime() <= Date.now()
      ) {
        // Si se intenta reutilizar un refresh token antiguo ya rotado, revocar toda la sesión
        if (sess && !sess.revoked_at && sess.refresh_jti !== decoded.jti) {
          await engine.pool.query("UPDATE auth.sessions SET revoked_at = now() WHERE id = $1", [sess.id]).catch(() => null);
          invalidateSessionCache(sess.id);
        }
        return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }

      if (sess.user_type === "doctor") {
        const { rows } = await engine.pool.query(
          `SELECT s.doctor_id, s.doctor_name, s.doctor_email, s.doctor_specialty, s.rol,
                  s.cursos_vida_asignados, s.solo_lectura, s.puede_lanzar_llamadas,
                  s.puede_enviar_mensajes, s.puede_crear_campanas, s.puede_editar_pacientes,
                  s.hospital_id, s.is_active, h.name AS hospital_name
           FROM public.staff s LEFT JOIN public.hospitals h ON h.hospital_id = s.hospital_id
           WHERE s.doctor_id = $1 LIMIT 1`,
          [sess.user_id],
        );
        const st = rows[0];
        if (!st || st.is_active === false) {
          return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
        }
        const payload = await createPersistedSession(engine, req, {
          userId: st.doctor_id,
          userType: "doctor",
          appRole: "doctor",
          email: st.doctor_email,
          hospitalId: st.hospital_id,
          doctorId: st.doctor_id,
          existingSessionId: sess.id,
          userMeta: { nombre: st.doctor_name, doctor_id: st.doctor_id, hospital_name: st.hospital_name },
          appMeta: { provider: "staff", doctor_id: st.doctor_id },
        });
        return res.json({ data: payload, error: null });
      }

      const { rows } = await engine.pool.query(
        `SELECT id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         FROM auth.users WHERE id = $1 LIMIT 1`,
        [sess.user_id],
      );
      if (!rows[0]) {
        return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }
      const hospRes = await engine.pool.query(
        `SELECT hospital_id, name FROM public.hospitals WHERE hospital_id = $1 OR lower(email) = lower($2) LIMIT 1`,
        [sess.hospital_id || rows[0].id, rows[0].email],
      );
      const hosp = hospRes.rows[0] || null;
      const appRole = resolveAuthoritativeHospitalRole(rows[0], hosp);

      const payload = await createPersistedSession(engine, req, {
        userId: rows[0].id,
        userType: "hospital",
        appRole,
        email: rows[0].email,
        hospitalId: hosp?.hospital_id || sess.hospital_id || rows[0].id,
        existingSessionId: sess.id,
        userMeta: rows[0].raw_user_meta_data || {},
        appMeta: rows[0].raw_app_meta_data || { provider: "email" },
      });
      return res.json({ data: payload, error: null });
    } catch {
      return res.status(401).json({ data: { user: null, session: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/update-user — Lista blanca estricta de metadatos (BAC-002) + recovery 1 solo uso (AUTH-003)
  // --------------------------------------------------------------------------
  router.post("/update-user", async (req: Request, res: Response) => {
    try {
      const claims = await verifyAccessTokenAsync(engine, req.headers.authorization, { allowRecovery: true });
      if (!claims?.sub) {
        return res.status(401).json({ data: { user: null }, error: { message: "Sesión inválida o expirada", status: 401 } });
      }
      const newPassword = req.body?.password ? String(req.body.password) : null;
      const rawMeta = req.body?.data && typeof req.body.data === "object" ? req.body.data : null;

      // Un token de recuperación SOLO puede cambiar la contraseña, jamás metadatos
      if (claims.kind === "recovery" && rawMeta) {
        return res.status(403).json({
          data: { user: null },
          error: { message: "El enlace de recuperación solo permite restablecer la contraseña.", status: 403 },
        });
      }

      // BAC-002: Rechazar cualquier intento de modificar role, hospital_id u otros atributos de privilegio
      let sanitizedMeta: Record<string, unknown> | null = null;
      if (rawMeta) {
        const check = sanitizeUserSelfMetadata(rawMeta);
        if (!check.ok) {
          console.warn("[security.privilege_escalation_attempt]", {
            sub: claims.sub,
            ip: extractRequestIp(req),
            blockedKeys: check.blockedKeys,
          });
          return res.status(400).json({
            data: { user: null },
            error: { message: "No está permitido modificar atributos de autorización desde el perfil.", status: 400 },
          });
        }
        if (Object.keys(check.sanitized).length > 0) {
          sanitizedMeta = check.sanitized;
        }
      }

      if (newPassword) {
        if (newPassword.length < 8) {
          return res.status(400).json({
            data: { user: null },
            error: { message: "La contraseña debe tener al menos 8 caracteres.", status: 400 },
          });
        }

        // Si viene de recuperación, consumir el JTI atómicamente (un solo uso)
        if (claims.kind === "recovery" && claims.jti) {
          const consumed = await engine.pool.query(
            `UPDATE auth.recovery_tokens SET used_at = now()
             WHERE token_jti = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()
             RETURNING id`,
            [claims.jti, claims.sub],
          );
          if (consumed.rows.length === 0) {
            return res.status(401).json({
              data: { user: null },
              error: { message: "El enlace de recuperación ya fue utilizado o expiró.", status: 401 },
            });
          }
        }

        const hash = await bcrypt.hash(newPassword, 12);
        if (claims.appRole === "doctor") {
          await engine.pool.query(
            "UPDATE public.staff SET doctor_password = $1, must_change_password = false, updated_at = now() WHERE doctor_id = $2",
            [hash, claims.doctor_id || claims.sub],
          );
        } else {
          await engine.pool.query(
            "UPDATE auth.users SET encrypted_password = $1, updated_at = now() WHERE id = $2",
            [hash, claims.sub],
          );
          await engine.pool
            .query("UPDATE public.hospitals SET password_hash = $1, updated_at = now() WHERE hospital_id = $2", [
              hash,
              claims.hospital_id || claims.sub,
            ])
            .catch(() => null);
        }

        // Revocar todas las sesiones previas del usuario tras cambio de contraseña
        const rev = await engine.pool.query(
          "UPDATE auth.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id",
          [claims.sub],
        );
        for (const r of rev.rows) invalidateSessionCache(r.id);
      }

      if (sanitizedMeta && claims.appRole !== "doctor") {
        await engine.pool.query(
          "UPDATE auth.users SET raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || $1::jsonb, updated_at = now() WHERE id = $2",
          [JSON.stringify(sanitizedMeta), claims.sub],
        );
      }

      const { rows } = await engine.pool.query(
        `SELECT id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         FROM auth.users WHERE id = $1 LIMIT 1`,
        [claims.sub],
      );
      const r = rows[0];
      return res.json({
        data: {
          user: r
            ? {
                id: r.id,
                email: r.email,
                role: claims.appRole || "hospital_admin",
                user_metadata: r.raw_user_meta_data || {},
                app_metadata: r.raw_app_meta_data || {},
              }
            : { id: claims.sub, email: claims.email, role: claims.appRole },
        },
        error: null,
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/update-user error:`, err);
      return res.status(500).json({
        data: { user: null },
        error: { message: `Error interno actualizando usuario. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/reset-password — Allowlist estricta de redirectTo + token 1 solo uso (AUTH-003)
  // --------------------------------------------------------------------------
  router.post("/reset-password", sensitiveAuthRateLimit, async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      if (!email) {
        return res.status(400).json({ data: null, error: { message: "Correo electrónico requerido." } });
      }

      const { url: safeRedirect, rejected } = resolveSafeResetRedirectUrl(req.body?.redirectTo);
      if (rejected) {
        console.warn("[security.invalid_redirect_attempt]", {
          ip: extractRequestIp(req),
          rawRedirect: String(req.body?.redirectTo || "").slice(0, 200),
        });
      }

      const { rows } = await engine.pool.query("SELECT id, email FROM auth.users WHERE lower(email) = $1 LIMIT 1", [email]);
      if (rows[0]) {
        const recoveryJti = crypto.randomUUID();
        const ttlSec = 1800; // 30 minutos
        const expiresAtIso = new Date(Date.now() + ttlSec * 1000).toISOString();

        // Invalidar tokens de recuperación previos no usados del mismo usuario
        await engine.pool.query(
          "UPDATE auth.recovery_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
          [rows[0].id],
        );
        await engine.pool.query(
          "INSERT INTO auth.recovery_tokens (user_id, token_jti, expires_at) VALUES ($1, $2, $3)",
          [rows[0].id, recoveryJti, expiresAtIso],
        );

        const recoveryToken = jwt.sign(
          { sub: rows[0].id, email: rows[0].email, role: "authenticated", jti: recoveryJti, kind: "recovery" },
          getRequiredJwtSecret(),
          { expiresIn: ttlSec, algorithm: "HS256", issuer: SADI_JWT_ISSUER },
        );
        const resetLink = `${safeRedirect}#access_token=${recoveryToken}&type=recovery`;
        const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
        const bridgeSecret = process.env.ASTERISK_BRIDGE_SECRET || "";
        await fetch(`${bridgeUrl}/sadi/send-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
          },
          body: JSON.stringify({
            to: rows[0].email,
            subject: "SADI · Recuperación de contraseña",
            text: `Solicitaste restablecer tu contraseña de SADI. Ingresa aquí (válido 30 minutos, un solo uso): ${resetLink}`,
            html: `<p>Solicitaste restablecer tu contraseña en <strong>SADI Salud</strong>.</p><p><a href="${resetLink}" style="display:inline-block;padding:10px 18px;background:#1d4ed8;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold;">Restablecer contraseña</a></p><p style="font-size:12px;color:#64748b;">Enlace válido por 30 minutos y de un solo uso.</p>`,
          }),
        }).catch(() => null);
      }
      return res.json({ data: {}, error: null });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-AUTH");
      console.error(`[${traceId}] /auth/reset-password error:`, err);
      return res.status(500).json({
        data: null,
        error: { message: `Error interno enviando recuperación. Referencia: ${traceId}` },
      });
    }
  });

  // --------------------------------------------------------------------------
  // POST /auth/realtime-ticket — Ticket SSE efímero autenticado (BAC-004)
  // --------------------------------------------------------------------------
  router.post("/realtime-ticket", async (req: Request, res: Response) => {
    const claims = await verifyAccessTokenAsync(engine, req.headers.authorization);
    if (!claims?.sub) {
      return res.status(401).json({ ok: false, error: "Sesión inválida o expirada" });
    }
    const { ticket, expiresIn } = issueRealtimeTicket(claims, 60);
    return res.json({ ok: true, ticket, expiresIn });
  });

  // --------------------------------------------------------------------------
  // POST /auth/logout — Revocación efectiva en auth.sessions (AUTH-004)
  // --------------------------------------------------------------------------
  router.post("/logout", async (req: Request, res: Response) => {
    try {
      const sidsToRevoke = new Set<string>();
      const accessClaims = verifyAccessToken(req.headers.authorization);
      if (accessClaims?.sid) sidsToRevoke.add(accessClaims.sid);

      const refreshTok = String(req.body?.refresh_token || "").trim();
      if (refreshTok) {
        try {
          const dec = jwt.verify(refreshTok, getRequiredJwtSecret(), { algorithms: ["HS256"] }) as any;
          if (dec?.sid) sidsToRevoke.add(String(dec.sid));
        } catch {
          // ignore expired refresh token on logout
        }
      }

      for (const sid of sidsToRevoke) {
        await engine.pool
          .query("UPDATE auth.sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [sid])
          .catch(() => null);
        invalidateSessionCache(sid);
      }
      return res.json({ error: null });
    } catch {
      return res.json({ error: null });
    }
  });

  return router;
}
