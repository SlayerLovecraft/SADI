import "dotenv/config";
import "./lib/runtimeCompat.ts";
import express from "express";
import cors from "cors";
import { PgEngine } from "./db/pgEngine.ts";
import { createLocalDbClient } from "./db/localDbClient.ts";
import { registerRuntimeDbClient } from "./lib/runtimeCompat.ts";
import { createAuthRouter, verifyAccessToken } from "./auth/authRouter.ts";
import { createFunctionsRouter } from "./functionsRouter.ts";
import { createOpsRouter } from "./ops/opsRouter.ts";

const PORT = Number(process.env.PORT || 8095);
const HOST = process.env.HOST || "127.0.0.1";

const engine = new PgEngine();
const localDb = createLocalDbClient(engine);
registerRuntimeDbClient(localDb);

const app = express();
app.set("trust proxy", true);

app.use(
  cors({
    origin: true,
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
  }),
);

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

// Health check & Núcleo SADI status (alineado al monitoreo de arquitectura)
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
    return res.status(500).json({ ok: false, error: err?.message || "Database health check failed" });
  }
});

// Recarga en caliente del catálogo de tablas/RPCs si se crean objetos nuevos
app.post("/admin/reload-catalog", async (_req, res) => {
  try {
    await engine.loadCatalog();
    return res.json({ ok: true, catalog: engine.getCatalogSummary() });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || "Failed to reload catalog" });
  }
});

// Auth JWT nativo sobre auth.users local
app.use("/auth", createAuthRouter(engine));

// Motor de consultas de tablas (reemplaza PostgREST / supabase.from)
app.post("/rest/:table", async (req, res) => {
  const claims = verifyAccessToken(req.headers.authorization);
  const spec = {
    ...(req.body || {}),
    table: req.params.table,
  };
  const result = await engine.executeTableQuery(spec, claims);
  const status = result.error ? Number(result.error.status || 400) : 200;
  return res.status(status >= 400 && status < 600 ? status : 200).json(result);
});

// Motor de RPCs PostgreSQL nativos (reemplaza supabase.rpc)
app.post("/rpc/:fn", async (req, res) => {
  const claims = verifyAccessToken(req.headers.authorization);
  const args = req.body && typeof req.body === "object" ? req.body : {};
  const result = await engine.executeRpc(req.params.fn, args, claims);
  const status = result.error ? Number(result.error.status || 400) : 200;
  return res.status(status >= 400 && status < 600 ? status : 200).json(result);
});

// Funciones omnicanal migradas (vapi-outbound-call, vapi-webhook, send-sms, send-campaign-email, sync-campaign-responses, manual-caller, create-patient)
app.use("/functions", createFunctionsRouter());

// Panel Interno SADI NOC (Gestión, Infraestructura, Puertos SIM, Logs y Soporte — 100% aislado de hospitales)
app.use("/ops", createOpsRouter(engine));

// Stream SSE en tiempo real para cortes anti-buzón (reemplaza supabase.channel postgres_changes)
app.get("/realtime", (req, res) => {
  const tableFilter = String(req.query.table || "").trim();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, table: tableFilter || "*" })}\n\n`);

  const onEvent = (evt: any) => {
    if (tableFilter && evt.table !== tableFilter) return;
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

async function start() {
  await engine.loadCatalog();
  const summary = engine.getCatalogSummary();
  app.listen(PORT, HOST, () => {
    console.log(
      `[sadi-core-api] Núcleo SADI escuchando en http://${HOST}:${PORT} (${summary.tablesCount} tablas/vistas, ${summary.rpcsCount} RPCs PostgreSQL 17)`,
    );
  });
}

start().catch((err) => {
  console.error("[sadi-core-api] Error fatal al iniciar:", err);
  process.exit(1);
});
