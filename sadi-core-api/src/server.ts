import "dotenv/config";
import "./lib/runtimeCompat.ts";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { PgEngine } from "./db/pgEngine.ts";
import { createLocalDbClient } from "./db/localDbClient.ts";
import { registerRuntimeDbClient } from "./lib/runtimeCompat.ts";
import { createAuthRouter, verifyAccessTokenAsync } from "./auth/authRouter.ts";
import { createFunctionsRouter } from "./functionsRouter.ts";
import { createOpsRouter } from "./ops/opsRouter.ts";
import { registerCoordinatorEngine } from "./ops/coordinator/promptRegistry.ts";
import { startCoordinatorWorker } from "./ops/coordinator/coordinatorWorker.ts";
import { requireOpsAuth, requireOpsRole } from "./ops/opsSecurity.ts";
import {
  consumeRealtimeTicket,
  createStrictCorsOptions,
  generateTraceId,
  getRequiredJwtSecret,
  securityHeadersMiddleware,
} from "./security/securityMiddleware.ts";

const PORT = Number(process.env.PORT || 8095);
const HOST = process.env.HOST || "127.0.0.1";

const engine = new PgEngine();
const localDb = createLocalDbClient(engine);
registerRuntimeDbClient(localDb);
registerCoordinatorEngine(engine);

const app = express();
app.set("trust proxy", true);
app.disable("x-powered-by");

// CFG-001: Cabeceras de seguridad HTTP + CORS estricto por lista blanca
app.use(securityHeadersMiddleware());
app.use(cors(createStrictCorsOptions()));

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

// Health check & Núcleo SADI status (sin exponer detalles internos de errores SQL)
app.get("/health", async (_req, res) => {
  try {
    const [{ rows: verRows }, { rows: patRows }] = await Promise.all([
      engine.pool.query("SELECT version() AS version, current_database() AS db"),
      engine.pool.query("SELECT count(*)::bigint AS total_patients FROM public.patients"),
    ]);
    const catalog = engine.getCatalogSummary();
    return res.json({
      ok: true,
      service: "sadi-core-api",
      architecture: "nucleo-sadi-pg17",
      database: verRows[0]?.db || "sadi",
      postgresVersion: String(verRows[0]?.version || "").split(" ").slice(0, 2).join(" "),
      totalPatients: Number(patRows[0]?.total_patients || 0),
      catalog,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    const traceId = generateTraceId("SADI-HLTH");
    console.error(`[${traceId}] /health error:`, err);
    return res.status(503).json({ ok: false, error: `Servicio temporalmente no disponible. Referencia: ${traceId}` });
  }
});

// BAC-001: Recarga en caliente del catálogo protegida estrictamente por NOC Superadmin
app.post(
  "/admin/reload-catalog",
  requireOpsAuth(engine),
  requireOpsRole(engine, "noc_superadmin"),
  async (_req, res) => {
    try {
      await engine.loadCatalog();
      return res.json({ ok: true, catalog: engine.getCatalogSummary() });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-CAT");
      console.error(`[${traceId}] /admin/reload-catalog error:`, err);
      return res.status(500).json({ ok: false, error: `Error recargando catálogo. Referencia: ${traceId}` });
    }
  },
);

// Auth JWT nativo sobre auth.users / public.staff / auth.sessions
app.use("/auth", createAuthRouter(engine));

// BAC-001: Motor de consultas de tablas — exige JWT válido, aislamiento multi-hospital y protección de columnas
app.post("/rest/:table", async (req, res) => {
  const claims = await verifyAccessTokenAsync(engine, req.headers.authorization);
  if (!claims?.sub) {
    return res.status(401).json({
      data: null,
      error: { message: "Sesión inválida o expirada.", code: "401", status: 401 },
    });
  }
  const spec = {
    ...(req.body || {}),
    table: req.params.table,
  };
  const result = await engine.executeTableQuery(spec, claims, { enforceClientPolicy: true });
  const status = result.error ? Number(result.error.status || 400) : 200;
  return res.status(status >= 400 && status < 600 ? status : 200).json(result);
});

// BAC-001: Motor de RPCs PostgreSQL — exige JWT válido y pinning de tenant hospital_id
app.post("/rpc/:fn", async (req, res) => {
  const claims = await verifyAccessTokenAsync(engine, req.headers.authorization);
  if (!claims?.sub) {
    return res.status(401).json({
      data: null,
      error: { message: "Sesión inválida o expirada.", code: "401", status: 401 },
    });
  }
  const args = req.body && typeof req.body === "object" ? req.body : {};
  const result = await engine.executeRpc(req.params.fn, args, claims, { enforceClientPolicy: true });
  const status = result.error ? Number(result.error.status || 400) : 200;
  return res.status(status >= 400 && status < 600 ? status : 200).json(result);
});

// BAC-003: Funciones omnicanal con verificación criptográfica de JWT centralizada
app.use("/functions", createFunctionsRouter(engine));

// Panel Interno SADI NOC (Gestión, Infraestructura, Puertos SIM, Logs y Soporte — 100% aislado de hospitales)
app.use("/ops", createOpsRouter(engine));

// BAC-004: Stream SSE en tiempo real autenticado por ticket efímero y aislado por hospital_id
app.get("/realtime", async (req, res) => {
  const ticket = String(req.query.ticket || "").trim();
  const claims =
    (ticket ? consumeRealtimeTicket(ticket) : null) ||
    (await verifyAccessTokenAsync(engine, req.headers.authorization));

  if (!claims?.sub) {
    return res.status(401).json({ ok: false, error: "Autenticación requerida para canal en tiempo real." });
  }

  const tableFilter = String(req.query.table || "").trim();
  const allowedHospitalId = claims.hospital_id ? String(claims.hospital_id) : null;
  const isSuperAdmin = claims.appRole === "super_admin";

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, table: tableFilter || "*" })}\n\n`);

  const onEvent = (evt: any) => {
    if (tableFilter && evt.table !== tableFilter) return;
    if (!isSuperAdmin) {
      const evtHosp = evt?.new?.hospital_id ? String(evt.new.hospital_id) : null;
      if (!allowedHospitalId || !evtHosp || evtHosp !== allowedHospitalId) return;
    }
    res.write(`event: db_change\ndata: ${JSON.stringify(evt)}\n\n`);
  };

  engine.events.on("db_change", onEvent);
  const heartbeat = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    engine.events.off("db_change", onEvent);
  });
});

// DATA-003: Middleware global de errores (nunca exponer stack traces ni detalles internos)
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    return res.status(400).json({ ok: false, error: { message: "Cuerpo JSON inválido." } });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ ok: false, error: { message: "La solicitud excede el tamaño máximo permitido." } });
  }
  const traceId = generateTraceId("SADI-HTTP");
  console.error(`[${traceId}] Unhandled Express error:`, err);
  return res.status(500).json({
    ok: false,
    error: { message: `Error interno procesando la solicitud. Referencia: ${traceId}` },
  });
});

async function start() {
  // AUTH-001: Fallar de inmediato al arrancar si falta SADI_JWT_SECRET robusto (>= 32 caracteres)
  getRequiredJwtSecret();

  await engine.loadCatalog();
  startCoordinatorWorker(engine);
  const summary = engine.getCatalogSummary();
  app.listen(PORT, HOST, () => {
    console.log(
      `[sadi-core-api] Núcleo SADI seguro escuchando en http://${HOST}:${PORT} (${summary.tablesCount} tablas/vistas, ${summary.rpcsCount} RPCs PostgreSQL 17)`,
    );
  });
}

start().catch((err) => {
  console.error("[sadi-core-api] Error fatal al iniciar:", err);
  process.exit(1);
});
