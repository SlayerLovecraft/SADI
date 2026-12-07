import { Router, type Request as ExpressReq, type Response as ExpressRes } from "express";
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

async function invokeWebHandler(handler: WebHandler, req: ExpressReq, res: ExpressRes) {
  try {
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:8095";
    const fullUrl = `${proto}://${host}${req.originalUrl}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, String(v));
      }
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
      if (key.toLowerCase() === "transfer-encoding") return;
      res.setHeader(key, val);
    });

    if (webRes.status === 204 || webRes.status === 302) {
      return res.end();
    }
    const buf = Buffer.from(await webRes.arrayBuffer());
    return res.send(buf);
  } catch (err: any) {
    console.error("[functionsRouter] Unhandled error:", err);
    return res.status(500).json({
      ok: false,
      error: err?.message || "Error interno ejecutando función del Núcleo SADI",
    });
  }
}

export function createFunctionsRouter(): Router {
  const router = Router();

  router.all("/:name", async (req: ExpressReq, res: ExpressRes) => {
    const fnName = String(req.params.name || "").trim();
    const handler = FUNCTION_HANDLERS[fnName];
    if (!handler) {
      return res.status(404).json({ ok: false, error: `Función no encontrada: ${fnName}` });
    }
    return invokeWebHandler(handler, req, res);
  });

  return router;
}
