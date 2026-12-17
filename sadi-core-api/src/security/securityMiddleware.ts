import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { CorsOptions } from "cors";
import bcrypt from "bcryptjs";
import type { JwtClaims } from "../db/pgEngine.ts";

// ==============================================================================
// SADI · Módulo Centralizado de Seguridad Aplicativa (OWASP Top 10 / ASVS / CWE)
// Cubre: AUTH-001..004, BAC-002..004, DATA-003, TEL-001..002, CFG-001
// ==============================================================================

const DEFAULT_PRODUCTION_ORIGINS = [
  "https://sadi.apropiatic.com.co",
  "https://www.sadi.apropiatic.com.co",
  "https://openvox.apropiatic.com.co",
];

const DEV_LOCAL_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

// Hash precalculado para comparación en tiempo constante (anti-enumeración AUTH-002)
export const DUMMY_BCRYPT_HASH = bcrypt.hashSync("sadi-constant-time-dummy-password-2026!", 10);

// Lista blanca estricta de metadatos cosméticos editables por el propio usuario (BAC-002)
export const ALLOWED_SELF_PROFILE_KEYS = new Set([
  "display_name",
  "nombre",
  "phone",
  "telefono",
  "avatar_url",
  "theme",
  "language",
]);

export const FORBIDDEN_PRIVILEGE_KEYS = new Set([
  "role",
  "rol",
  "app_role",
  "appRole",
  "hospital_id",
  "hospitalId",
  "sub",
  "id",
  "aud",
  "email",
  "email_verified",
  "is_admin",
  "is_super_admin",
  "super_admin",
  "doctor_id",
  "patient_id",
  "cursos_vida_asignados",
  "grupos_riesgo_asignados",
  "solo_lectura",
  "puede_lanzar_llamadas",
  "puede_enviar_mensajes",
  "puede_crear_campanas",
  "puede_editar_pacientes",
]);

/**
 * AUTH-001: Exige SADI_JWT_SECRET robusto (>= 32 bytes). Sin fallback inseguro.
 */
export function getRequiredJwtSecret(): string {
  const secret = String(process.env.SADI_JWT_SECRET || "").trim();
  if (!secret || secret.length < 32 || secret === "sadi-local-dev-secret-change-me") {
    throw new Error(
      "FATAL [AUTH-001]: SADI_JWT_SECRET no está configurado, es demasiado corto (< 32 caracteres) o usa el valor de desarrollo prohibido.",
    );
  }
  return secret;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(String(a || ""), "utf8");
  const bBuf = Buffer.from(String(b || ""), "utf8");
  if (aBuf.length === 0 || aBuf.length !== bBuf.length) {
    // Mantener operación en tiempo constante aun con longitudes distintas
    const pad = Buffer.alloc(Math.max(aBuf.length, 32));
    crypto.timingSafeEqual(pad, pad);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function generateTraceId(prefix = "SADI-ERR"): string {
  const rnd = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rnd}`;
}

export function maskEmail(raw?: string | null): string {
  const s = String(raw || "").trim().toLowerCase();
  const idx = s.indexOf("@");
  if (idx <= 1) return "***";
  return `${s.slice(0, 2)}***${s.slice(idx)}`;
}

export function maskPhone(raw?: string | null): string {
  const s = String(raw || "").replace(/\s+/g, "");
  if (s.length <= 6) return "***";
  return `${s.slice(0, 6)}***${s.slice(-3)}`;
}

export function extractRequestIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  const xri = req.headers["x-real-ip"];
  if (typeof xri === "string" && xri.trim()) {
    return xri.trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

// ------------------------------------------------------------------------------
// CFG-001: CORS estricto con lista blanca explícita + cabeceras de endurecimiento
// ------------------------------------------------------------------------------
export function resolveAllowedOrigins(): Set<string> {
  const raw = String(process.env.SADI_ALLOWED_ORIGINS || "").trim();
  const list = raw
    ? raw
        .split(",")
        .map((s) => s.trim().replace(/\/$/, ""))
        .filter(Boolean)
    : [...DEFAULT_PRODUCTION_ORIGINS];

  const publicUrl = String(process.env.SADI_PUBLIC_APP_URL || "").trim().replace(/\/$/, "");
  if (publicUrl) list.push(publicUrl);

  const allowDevOrigins =
    process.env.NODE_ENV !== "production" ||
    String(process.env.SADI_ALLOW_LOCALHOST_CORS || "true").toLowerCase() === "true";
  if (allowDevOrigins) {
    list.push(...DEV_LOCAL_ORIGINS);
  }
  return new Set(list);
}

export function isOriginAllowed(origin?: string | null): boolean {
  if (!origin) return true; // Peticiones server-to-server / curl sin cabecera Origin
  const clean = String(origin).trim().replace(/\/$/, "");
  if (!clean) return true;
  const allowed = resolveAllowedOrigins();
  if (allowed.has(clean)) return true;
  // Permitir previews oficiales de Vercel del proyecto SADI únicamente si están habilitados
  if (
    String(process.env.SADI_ALLOW_VERCEL_PREVIEWS || "false").toLowerCase() === "true" &&
    /^https:\/\/sadi-[a-z0-9-]+\.vercel\.app$/i.test(clean)
  ) {
    return true;
  }
  return false;
}

export function createStrictCorsOptions(): CorsOptions {
  return {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "x-client-info",
      "x-sadi-webhook-secret",
      "x-vapi-secret",
      "x-sadi-bridge-secret",
      "x-sadi-ops-token",
      "apikey",
    ],
    maxAge: 86400,
  };
}

export function buildFunctionCorsHeaders(req: globalThis.Request, methods = "POST, OPTIONS"): Record<string, string> {
  const origin = req.headers.get("Origin");
  const allowedOrigin = origin && isOriginAllowed(origin) ? origin : "https://sadi.apropiatic.com.co";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-sadi-webhook-secret, x-vapi-secret",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function securityHeadersMiddleware() {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.removeHeader("X-Powered-By");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("X-Download-Options", "noopen");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    res.setHeader("Permissions-Policy", "camera=(), geolocation=(self), microphone=(self)");
    next();
  };
}

// ------------------------------------------------------------------------------
// AUTH-004 / TEL-002: Rate Limiter de ventana deslizante (cero dependencias)
// ------------------------------------------------------------------------------
interface RateBucket {
  timestamps: number[];
  lastTouch: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  keyFn?: (req: Request) => string;
  message?: string;
}

export function createRateLimiter(opts: RateLimiterOptions) {
  const buckets = new Map<string, RateBucket>();
  const windowMs = Math.max(1000, opts.windowMs);
  const max = Math.max(1, opts.max);
  const msg = opts.message || "Demasiadas solicitudes. Intenta nuevamente en unos minutos.";

  // Limpieza periódica de buckets expirados para evitar crecimiento de RAM
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, b] of buckets.entries()) {
      if (b.lastTouch < cutoff) buckets.delete(k);
    }
  }, Math.min(60000, windowMs));
  timer.unref?.();

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "OPTIONS") return next();
    const now = Date.now();
    const cutoff = now - windowMs;
    const rawKey = opts.keyFn ? opts.keyFn(req) : extractRequestIp(req);
    const key = `${opts.keyPrefix}:${rawKey}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [], lastTouch: now };
      buckets.set(key, bucket);
    }
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    bucket.lastTouch = now;

    if (bucket.timestamps.length >= max) {
      const oldest = bucket.timestamps[0] || now;
      const retrySec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retrySec));
      res.setHeader("X-RateLimit-Limit", String(max));
      res.setHeader("X-RateLimit-Remaining", "0");
      return res.status(429).json({
        ok: false,
        data: null,
        error: { message: msg, status: 429, retryAfterSeconds: retrySec },
      });
    }

    bucket.timestamps.push(now);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - bucket.timestamps.length)));
    return next();
  };
}

// ------------------------------------------------------------------------------
// AUTH-003: Validación estricta de redirectTo para recuperación de contraseña
// ------------------------------------------------------------------------------
export function resolveSafeResetRedirectUrl(rawRedirect?: string | null): {
  url: string;
  rejected: boolean;
} {
  const canonicalBase = (process.env.SADI_PUBLIC_APP_URL || "https://sadi.apropiatic.com.co")
    .trim()
    .replace(/\/$/, "");
  const canonical = `${canonicalBase}/reset-password`;

  if (!rawRedirect || !String(rawRedirect).trim()) {
    return { url: canonical, rejected: false };
  }

  try {
    const parsed = new URL(String(rawRedirect).trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { url: canonical, rejected: true };
    }
    if (parsed.username || parsed.password) {
      return { url: canonical, rejected: true };
    }
    const origin = parsed.origin.replace(/\/$/, "");
    if (!isOriginAllowed(origin)) {
      return { url: canonical, rejected: true };
    }
    const allowedPaths = new Set(["/reset-password", "/auth/callback"]);
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/";
    if (!allowedPaths.has(cleanPath)) {
      return { url: canonical, rejected: true };
    }
    return { url: `${origin}${cleanPath}`, rejected: false };
  } catch {
    return { url: canonical, rejected: true };
  }
}

// ------------------------------------------------------------------------------
// TEL-001: Protección SSRF en controlUrl de Vapi
// ------------------------------------------------------------------------------
export function isAllowedVapiControlUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(String(rawUrl).trim());
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === "api.vapi.ai" || host.endsWith(".vapi.ai");
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------
// TEL-002: Validación estricta de destino telefónico colombiano (+57)
// ------------------------------------------------------------------------------
export function isValidColombianPhoneE164(raw?: string | null): boolean {
  const clean = String(raw || "").trim();
  // Celular Colombia (+573XXXXXXXXX) o fijo nacional (+5760XXXXXXXX)
  return /^\+573\d{9}$/.test(clean) || /^\+5760\d{8}$/.test(clean);
}

// ------------------------------------------------------------------------------
// BAC-002: Saneamiento de metadatos editables por el usuario
// ------------------------------------------------------------------------------
export function sanitizeUserSelfMetadata(rawMeta: unknown): {
  ok: boolean;
  sanitized: Record<string, unknown>;
  blockedKeys: string[];
} {
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) {
    return { ok: true, sanitized: {}, blockedKeys: [] };
  }
  const sanitized: Record<string, unknown> = {};
  const blockedKeys: string[] = [];

  for (const [k, v] of Object.entries(rawMeta as Record<string, unknown>)) {
    if (FORBIDDEN_PRIVILEGE_KEYS.has(k) || !ALLOWED_SELF_PROFILE_KEYS.has(k)) {
      blockedKeys.push(k);
      continue;
    }
    if (v === null || typeof v === "string" || typeof v === "boolean") {
      sanitized[k] = typeof v === "string" ? v.slice(0, 200) : v;
    }
  }

  return {
    ok: blockedKeys.length === 0,
    sanitized,
    blockedKeys,
  };
}

// ------------------------------------------------------------------------------
// DATA-003: Traducción segura de errores PostgreSQL (error interno vs externo)
// ------------------------------------------------------------------------------
export function mapDbErrorToSafeClientError(
  err: any,
  context = "db",
): { message: string; code?: string; status: number; traceId: string } {
  const traceId = generateTraceId("SADI-DB");
  const pgCode = String(err?.code || "");
  const explicitStatus = Number(err?.status || 0);

  // Registrar detalle técnico completo SOLO en logs privados del servidor
  console.error(`[${traceId}] [${context}]`, {
    code: pgCode || undefined,
    status: explicitStatus || 500,
    message: err?.message,
    detail: err?.detail,
    constraint: err?.constraint,
  });

  if (pgCode === "23505") {
    return { message: "Ya existe un registro con los datos suministrados.", code: "23505", status: 409, traceId };
  }
  if (pgCode === "23503") {
    return { message: "Referencia de registro inválida o inexistente.", code: "23503", status: 400, traceId };
  }
  if (pgCode === "23514" || pgCode === "23502" || pgCode === "22P02" || pgCode === "22001") {
    return { message: "Datos de entrada inválidos. Verifica los campos requeridos.", code: pgCode, status: 400, traceId };
  }
  if (pgCode === "42P01" || pgCode === "42883") {
    return { message: "Recurso solicitado no disponible.", code: pgCode, status: 404, traceId };
  }
  if (pgCode === "42703") {
    return { message: "Parámetro o campo de consulta no válido.", code: pgCode, status: 400, traceId };
  }
  if (pgCode === "42501" || explicitStatus === 403) {
    return { message: "No tienes permisos para realizar esta acción.", code: "42501", status: 403, traceId };
  }
  if (explicitStatus === 401) {
    return { message: "Sesión inválida o expirada.", code: "401", status: 401, traceId };
  }
  if (explicitStatus === 400 || explicitStatus === 404 || explicitStatus === 406) {
    return {
      message:
        explicitStatus === 404
          ? "Recurso no encontrado."
          : explicitStatus === 406
            ? "No se encontró el registro solicitado."
            : "Solicitud inválida. Verifica los datos enviados.",
      code: pgCode || String(explicitStatus),
      status: explicitStatus,
      traceId,
    };
  }

  return {
    message: `Error interno procesando la solicitud. Referencia: ${traceId}`,
    code: "INTERNAL_ERROR",
    status: 500,
    traceId,
  };
}

// ------------------------------------------------------------------------------
// BAC-004: Tickets SSE efímeros de un solo uso (TTL 60s) para /realtime
// ------------------------------------------------------------------------------
interface RealtimeTicketRecord {
  claims: JwtClaims;
  expiresAt: number;
}

const realtimeTickets = new Map<string, RealtimeTicketRecord>();

const rtCleanup = setInterval(() => {
  const now = Date.now();
  for (const [k, rec] of realtimeTickets.entries()) {
    if (rec.expiresAt <= now) realtimeTickets.delete(k);
  }
}, 30000);
rtCleanup.unref?.();

export function issueRealtimeTicket(claims: JwtClaims, ttlSeconds = 60): { ticket: string; expiresIn: number } {
  const ticket = crypto.randomBytes(24).toString("base64url");
  realtimeTickets.set(ticket, {
    claims,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
  return { ticket, expiresIn: ttlSeconds };
}

export function consumeRealtimeTicket(ticket?: string | null): JwtClaims | null {
  const key = String(ticket || "").trim();
  if (!key) return null;
  const rec = realtimeTickets.get(key);
  if (!rec) return null;
  realtimeTickets.delete(key); // Un solo uso
  if (rec.expiresAt <= Date.now()) return null;
  return rec.claims;
}

// ------------------------------------------------------------------------------
// BAC-003: Traspaso interno confiable de claims verificados a /functions/*
// ------------------------------------------------------------------------------
export const INTERNAL_VERIFIED_CLAIMS_HEADER = "x-sadi-internal-verified-claims";

export function encodeVerifiedClaimsHeader(claims: JwtClaims): string {
  return Buffer.from(JSON.stringify(claims), "utf8").toString("base64");
}

export function parseVerifiedClaimsHeader(req: globalThis.Request): JwtClaims | null {
  const raw = req.headers.get(INTERNAL_VERIFIED_CLAIMS_HEADER);
  if (!raw) return null;
  try {
    const json = Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || !parsed.sub) return null;
    return parsed as JwtClaims;
  } catch {
    return null;
  }
}
