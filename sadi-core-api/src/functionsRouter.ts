import { Router, type Request as ExpressReq, type Response as ExpressRes } from "express";
import type { PgEngine, JwtClaims } from "./db/pgEngine.ts";
import { verifyAccessTokenAsync } from "./auth/authRouter.ts";
import {
  INTERNAL_VERIFIED_CLAIMS_HEADER,
  createRateLimiter,
  encodeVerifiedClaimsHeader,
  extractRequestIp,
  generateTraceId,
  timingSafeEqualString,
} from "./security/securityMiddleware.ts";
import { handler as vapiOutboundCallHandler } from "./functions/vapi-outbound-call.ts";
import { handler as vapiWebhookHandler } from "./functions/vapi-webhook.ts";
import { handler as sendSmsHandler } from "./functions/send-sms.ts";
import { handler as sendCampaignEmailHandler } from "./functions/send-campaign-email.ts";
import { handler as syncCampaignResponsesHandler } from "./functions/sync-campaign-responses.ts";
import { handler as manualCallerHandler } from "./functions/manual-caller.ts";
import { handler as createPatientHandler } from "./functions/create-patient.ts";

type WebHandler = (req: Request) => Promise<Response> | Response;

const FUNCTION_HANDLERS: Record<string, WebHandler> = {
  "vapi-outbound-call": vapiOutboundCallHandler,
  "vapi-webhook": vapiWebhookHandler,
  "send-sms": sendSmsHandler,
  "send-campaign-sms": sendSmsHandler,
  "send-campaign-email": sendCampaignEmailHandler,
  "sync-campaign-responses": syncCampaignResponsesHandler,
  "manual-caller": manualCallerHandler,
  "create-patient": createPatientHandler,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidBridgeSecret(req: ExpressReq): boolean {
  const expected = String(process.env.ASTERISK_BRIDGE_SECRET || process.env.OPENVOX_BRIDGE_SECRET || "").trim();
  if (!expected) return false;
  const provided = String(req.headers["x-sadi-bridge-secret"] || "").trim();
  if (!provided) return false;
  return timingSafeEqualString(provided, expected);
}

async function invokeWebHandler(
  handler: WebHandler,
  req: ExpressReq,
  res: ExpressRes,
  verifiedClaims: JwtClaims | null,
) {
  try {
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:8095";
    const fullUrl = `${proto}://${host}${req.originalUrl}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      // Nunca permitir que el cliente inyecte la cabecera interna de claims verificados
      if (k.toLowerCase() === INTERNAL_VERIFIED_CLAIMS_HEADER) continue;
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, String(v));
      }
    }

    if (verifiedClaims) {
      headers.set(INTERNAL_VERIFIED_CLAIMS_HEADER, encodeVerifiedClaimsHeader(verifiedClaims));
    }

    const method = req.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    let bodyStr: string | undefined;
    if (hasBody) {
      if (typeof req.body === "string") bodyStr = req.body;
      else if (Buffer.isBuffer(req.body)) bodyStr = req.body.toString("utf8");
      else if (req.body !== undefined) bodyStr = JSON.stringify(req.body);
    }

    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: hasBody ? bodyStr : undefined,
    });

    const webRes = await handler(webReq);
    res.status(webRes.status);
    webRes.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (lower === "transfer-encoding") return;
      // Delegar cabeceras CORS al middleware global de Express (evita reflejar orígenes arbitrarios)
      if (lower.startsWith("access-control-allow-")) return;
      res.setHeader(key, val);
    });

    if (webRes.status === 204 || webRes.status === 302) {
      return res.end();
    }
    const buf = Buffer.from(await webRes.arrayBuffer());
    return res.send(buf);
  } catch (err: any) {
    const traceId = generateTraceId("SADI-FN");
    console.error(`[${traceId}] [functionsRouter] Unhandled error:`, err);
    return res.status(500).json({
      ok: false,
      error: `Error interno procesando la solicitud. Referencia: ${traceId}`,
    });
  }
}

export function createFunctionsRouter(engine: PgEngine): Router {
  const router = Router();

  const publicConfirmLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 40,
    keyPrefix: "fn_public_confirm",
    message: "Demasiados intentos de confirmación. Intenta nuevamente en unos minutos.",
  });

  const outboundDispatchLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.SADI_DISPATCH_RATE_MAX || 120),
    keyPrefix: "fn_dispatch",
    keyFn: (req) => {
      const auth = String(req.headers.authorization || "").slice(-16);
      return `${extractRequestIp(req)}:${auth}`;
    },
    message: "Límite temporal de envíos/llamadas alcanzado. Espera unos minutos.",
  });

  router.all("/:name", async (req: ExpressReq, res: ExpressRes, next) => {
    if (req.method.toUpperCase() === "OPTIONS") {
      return res.status(204).end();
    }

    const fnName = String(req.params.name || "").trim();
    const handler = FUNCTION_HANDLERS[fnName];
    if (!handler) {
      return res.status(404).json({ ok: false, error: "Recurso no encontrado." });
    }

    // 1) Webhook proveedor externo (Vapi / Asterisk ARI): autenticado estrictamente
    //    por VAPI_WEBHOOK_SECRET (fail-closed + timingSafeEqual) dentro de vapi-webhook.ts
    if (fnName === "vapi-webhook") {
      return invokeWebHandler(handler, req, res, null);
    }

    // 2) Confirmación pública de asistencia desde enlace de correo electrónico
    //    (única excepción pública acotada a UUID traceId existente + rate-limited)
    if (fnName === "sync-campaign-responses") {
      const isGetConfirm = req.method.toUpperCase() === "GET";
      const bodyAction = String(req.body?.action || "").toLowerCase();
      const isEmailClick = req.method.toUpperCase() === "POST" && bodyAction === "email_click";
      if (isGetConfirm || isEmailClick) {
        const traceId = isGetConfirm
          ? String(req.query?.traceId || "").trim()
          : String(req.body?.traceId || "").trim();
        if (isEmailClick && !UUID_REGEX.test(traceId)) {
          return res.status(400).json({ ok: false, error: "Identificador de confirmación inválido." });
        }
        return publicConfirmLimiter(req, res, () => {
          void invokeWebHandler(handler, req, res, null);
        });
      }
      if (req.method.toUpperCase() === "POST" && bodyAction === "inbound_webhook" && isValidBridgeSecret(req)) {
        return invokeWebHandler(handler, req, res, null);
      }
    }

    // 3) BAC-003: Todas las demás funciones exigen JWT criptográficamente verificado y no revocado
    const claims = await verifyAccessTokenAsync(engine, req.headers.authorization);
    if (!claims?.sub) {
      return res.status(401).json({
        ok: false,
        success: false,
        error: "Sesión inválida o expirada. Inicia sesión nuevamente.",
      });
    }

    // Los pacientes no pueden disparar funciones administrativas ni omnicanal
    if (claims.appRole === "patient") {
      return res.status(403).json({
        ok: false,
        success: false,
        error: "No tienes permisos para realizar esta acción.",
      });
    }

    // Rate limit en funciones de envío/llamadas salientes (TEL-002)
    if (
      fnName === "send-sms" ||
      fnName === "send-campaign-sms" ||
      fnName === "send-campaign-email" ||
      fnName === "vapi-outbound-call"
    ) {
      return outboundDispatchLimiter(req, res, () => {
        void invokeWebHandler(handler, req, res, claims);
      });
    }

    return invokeWebHandler(handler, req, res, claims);
  });

  return router;
}
