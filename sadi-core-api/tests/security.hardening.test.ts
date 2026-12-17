import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";
import {
  consumeRealtimeTicket,
  createRateLimiter,
  getRequiredJwtSecret,
  isAllowedVapiControlUrl,
  isOriginAllowed,
  isValidColombianPhoneE164,
  issueRealtimeTicket,
  mapDbErrorToSafeClientError,
  resolveSafeResetRedirectUrl,
  sanitizeUserSelfMetadata,
  timingSafeEqualString,
} from "../src/security/securityMiddleware.ts";
import { verifyAccessToken } from "../src/auth/authRouter.ts";

const TEST_SECRET = "sadi-unit-test-strong-secret-key-2026-0123456789abcdef";

test("[AUTH-001] getRequiredJwtSecret rechaza vacío, corto o fallback dev", () => {
  const prev = process.env.SADI_JWT_SECRET;
  try {
    delete process.env.SADI_JWT_SECRET;
    assert.throws(() => getRequiredJwtSecret(), /SADI_JWT_SECRET/);

    process.env.SADI_JWT_SECRET = "short-key";
    assert.throws(() => getRequiredJwtSecret(), /SADI_JWT_SECRET/);

    process.env.SADI_JWT_SECRET = "sadi-local-dev-secret-change-me";
    assert.throws(() => getRequiredJwtSecret(), /SADI_JWT_SECRET/);

    process.env.SADI_JWT_SECRET = TEST_SECRET;
    assert.equal(getRequiredJwtSecret(), TEST_SECRET);
  } finally {
    if (prev === undefined) delete process.env.SADI_JWT_SECRET;
    else process.env.SADI_JWT_SECRET = prev;
  }
});

test("[AUTH-001] authRouter.ts no contiene contraseñas maestras ni fallback JWT", () => {
  const src = fs.readFileSync(path.resolve("src/auth/authRouter.ts"), "utf8");
  assert.equal(src.includes("hospitalAdminPasswords"), false);
  assert.equal(src.includes("password123"), false);
  assert.equal(src.includes("Admin123!"), false);
  assert.equal(src.includes("sadi-local-dev-secret-change-me"), false);
});

test("[AUTH-003] resolveSafeResetRedirectUrl bloquea Open Redirect y esquemas peligrosos", () => {
  const ok = resolveSafeResetRedirectUrl("https://sadi.apropiatic.com.co/reset-password");
  assert.equal(ok.rejected, false);
  assert.equal(ok.url, "https://sadi.apropiatic.com.co/reset-password");

  for (const bad of [
    "https://evil.example/steal",
    "https://sadi.apropiatic.com.co.evil.com/reset-password",
    "javascript:alert(1)",
    "https://user:pass@sadi.apropiatic.com.co/reset-password",
    "https://sadi.apropiatic.com.co/otra-ruta",
  ]) {
    const res = resolveSafeResetRedirectUrl(bad);
    assert.equal(res.rejected, true, `Debió rechazar: ${bad}`);
    assert.equal(res.url, "https://sadi.apropiatic.com.co/reset-password");
  }
});

test("[AUTH-004] createRateLimiter devuelve 429 + Retry-After al superar el umbral", () => {
  const limiter = createRateLimiter({ windowMs: 60000, max: 3, keyPrefix: "test_rl" });
  const mockReq = { method: "POST", headers: {}, ip: "10.0.0.99" } as any;

  for (let i = 0; i < 3; i++) {
    let nextCalled = false;
    const headers: Record<string, string> = {};
    const mockRes = {
      setHeader: (k: string, v: string) => { headers[k] = v; },
      status: () => { throw new Error("No debió bloquear antes del límite"); },
    } as any;
    limiter(mockReq, mockRes, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }

  let statusCode = 0;
  const headers: Record<string, string> = {};
  let jsonBody: any = null;
  const mockRes429 = {
    setHeader: (k: string, v: string) => { headers[k] = v; },
    status: (code: number) => { statusCode = code; return mockRes429; },
    json: (body: any) => { jsonBody = body; return mockRes429; },
  } as any;
  limiter(mockReq, mockRes429, () => { throw new Error("No debió permitir la 4ta petición"); });
  assert.equal(statusCode, 429);
  assert.ok(Number(headers["Retry-After"]) >= 1);
  assert.equal(jsonBody?.error?.status, 429);
});

test("[BAC-002] sanitizeUserSelfMetadata bloquea auto-escalación de privilegios", () => {
  const attack = sanitizeUserSelfMetadata({
    role: "super_admin",
    hospital_id: "00000000-0000-0000-0000-000000000000",
    cursos_vida_asignados: ["todos"],
    display_name: "Atacante",
  });
  assert.equal(attack.ok, false);
  assert.ok(attack.blockedKeys.includes("role"));
  assert.ok(attack.blockedKeys.includes("hospital_id"));
  assert.ok(attack.blockedKeys.includes("cursos_vida_asignados"));

  const legit = sanitizeUserSelfMetadata({ display_name: "Enf. Ana", phone: "+573001112233", theme: "light" });
  assert.equal(legit.ok, true);
  assert.deepEqual(legit.blockedKeys, []);
  assert.equal(legit.sanitized.display_name, "Enf. Ana");
});

test("[BAC-003] verifyAccessToken rechaza firmas forjadas, refresh tokens y recovery tokens en API normal", () => {
  const prev = process.env.SADI_JWT_SECRET;
  process.env.SADI_JWT_SECRET = TEST_SECRET;
  try {
    // Token con firma falsa
    const forged = "eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjMiLCJyb2xlIjoic3VwZXJfYWRtaW4ifQ.invalida";
    assert.equal(verifyAccessToken(`Bearer ${forged}`), null);

    // Token firmado con otro secreto
    const wrongKey = jwt.sign({ sub: "u1", kind: "access" }, "otro-secreto-diferente-de-32-caracteres!!");
    assert.equal(verifyAccessToken(`Bearer ${wrongKey}`), null);

    // Refresh token no puede usarse como access token
    const refreshTok = jwt.sign({ sub: "u1", kind: "refresh" }, TEST_SECRET, { algorithm: "HS256" });
    assert.equal(verifyAccessToken(`Bearer ${refreshTok}`), null);

    // Recovery token bloqueado en API normal, permitido solo con allowRecovery
    const recTok = jwt.sign({ sub: "u1", kind: "recovery", jti: "j1" }, TEST_SECRET, { algorithm: "HS256" });
    assert.equal(verifyAccessToken(`Bearer ${recTok}`), null);
    assert.equal(verifyAccessToken(`Bearer ${recTok}`, { allowRecovery: true })?.sub, "u1");

    // Access token legítimo HS256
    const okTok = jwt.sign({ sub: "u1", kind: "access", appRole: "hospital_admin" }, TEST_SECRET, { algorithm: "HS256" });
    assert.equal(verifyAccessToken(`Bearer ${okTok}`)?.appRole, "hospital_admin");
  } finally {
    if (prev === undefined) delete process.env.SADI_JWT_SECRET;
    else process.env.SADI_JWT_SECRET = prev;
  }
});

test("[BAC-004] Tickets SSE de /realtime son de un solo uso", () => {
  const issued = issueRealtimeTicket({ sub: "u1", hospital_id: "h1", appRole: "hospital_admin" }, 60);
  const first = consumeRealtimeTicket(issued.ticket);
  assert.equal(first?.hospital_id, "h1");
  const second = consumeRealtimeTicket(issued.ticket);
  assert.equal(second, null);
});

test("[DATA-003] mapDbErrorToSafeClientError oculta detalles SQL crudos y devuelve traceId", () => {
  const dup = mapDbErrorToSafeClientError({ code: "23505", message: "duplicate key value violates unique constraint unique_patient_cc", detail: "Key (document)=(123) already exists" });
  assert.equal(dup.status, 409);
  assert.equal(dup.message.includes("unique_patient_cc"), false);
  assert.equal(dup.message.includes("123"), false);

  const raw500 = mapDbErrorToSafeClientError({ message: "relation public.secret_internal_table does not exist at /opt/sadi" });
  assert.equal(raw500.status, 500);
  assert.equal(raw500.message.includes("/opt/sadi"), false);
  assert.ok(raw500.message.includes(raw500.traceId));
});

test("[TEL-001] Protección SSRF en controlUrl de Vapi y comparación en tiempo constante", () => {
  assert.equal(isAllowedVapiControlUrl("https://api.vapi.ai/call/123/control"), true);
  assert.equal(isAllowedVapiControlUrl("https://aws-us-west-2.vapi.ai/control"), true);
  assert.equal(isAllowedVapiControlUrl("http://127.0.0.1:8095/ops/overview"), false);
  assert.equal(isAllowedVapiControlUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(isAllowedVapiControlUrl("https://api.vapi.ai.attacker.tld/control"), false);
  assert.equal(isAllowedVapiControlUrl("http://api.vapi.ai/insecure"), false);

  assert.equal(timingSafeEqualString("super-secret-123", "super-secret-123"), true);
  assert.equal(timingSafeEqualString("super-secret-123", "super-secret-124"), false);
  assert.equal(timingSafeEqualString("", ""), false);
});

test("[TEL-002] Validación estricta de telefonía Colombia (+57) y ausencia de smtpOverride en send-campaign-email", () => {
  assert.equal(isValidColombianPhoneE164("+573057120876"), true);
  assert.equal(isValidColombianPhoneE164("+576025551234"), true);
  assert.equal(isValidColombianPhoneE164("+15551234567"), false);
  assert.equal(isValidColombianPhoneE164("+447911123456"), false);
  assert.equal(isValidColombianPhoneE164("3057120876"), false);

  const mailSrc = fs.readFileSync(path.resolve("src/functions/send-campaign-email.ts"), "utf8");
  assert.equal(mailSrc.includes("body.smtpOverride"), false);
});

test("[CFG-001] CORS estricto bloquea orígenes no autorizados", () => {
  assert.equal(isOriginAllowed("https://sadi.apropiatic.com.co"), true);
  assert.equal(isOriginAllowed("https://sitio-malicioso.tld"), false);
  assert.equal(isOriginAllowed("https://sadi.apropiatic.com.co.evil.tld"), false);
});
