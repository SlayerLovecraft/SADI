import { Router, type Request, type Response } from "express";
import type { PgEngine } from "../../db/pgEngine.ts";
import { recordOpsAudit, requireOpsAuth, requireOpsRole, type OpsRequest } from "../opsSecurity.ts";
import { buildLineDiffSummary, clampHardMaxCallDuration, validateScriptGuardrails } from "./guardrails.ts";
import { getTodayLlmCallCount, isGeminiConfigured } from "./llmClient.ts";
import {
  approveAndActivatePromptVersion,
  createPromptVersionProposal,
  getCoordinatorConfig,
  invalidateConfigCache,
  invalidatePromptCache,
  rollbackToPromptVersion,
} from "./promptRegistry.ts";
import {
  backfillRecentEvaluations,
  generateOptimizedScriptProposal,
  runInfraWatchdogSweep,
} from "./coordinatorWorker.ts";
import type { AutonomyMode, PromptScope } from "./types.ts";

const VALID_MODES = new Set<AutonomyMode>(["observador", "supervisado", "autonomo_con_guardrails"]);
const VALID_SCOPES = new Set<PromptScope>([
  "voice_res3280",
  "voice_campaign",
  "sms_res3280_fallback",
  "sms_campaign_default",
  "email_campaign_default",
  "whatsapp_default",
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createCoordinatorRouter(engine: PgEngine): Router {
  const router = Router();
  const auth = requireOpsAuth(engine);
  const canOperate = requireOpsRole(engine, "noc_superadmin", "noc_engineer");

  // ============================================================================
  // 1. RESUMEN 360° DEL AGENTE IA COORDINADOR
  // ============================================================================
  router.get("/overview", auth, async (_req: Request, res: Response) => {
    try {
      const [cfg, llmUsedToday, kpiRes, trendRes, channelRes, draftsRes, jobsRes, lastRunRes] = await Promise.all([
        getCoordinatorConfig(engine),
        getTodayLlmCallCount(engine),
        engine.pool.query(`
          SELECT
            count(*)::int AS total_evals,
            count(*) FILTER (WHERE channel = 'call_ia')::int AS total_calls_eval,
            ROUND(AVG(quality_score)::numeric, 1) AS avg_qa_score,
            ROUND(AVG(brevity_score)::numeric, 1) AS avg_brevity_score,
            ROUND(AVG(duration_seconds) FILTER (WHERE channel = 'call_ia' AND duration_seconds > 0)::numeric, 1) AS avg_call_duration_sec,
            COALESCE(SUM(estimated_saveable_seconds) FILTER (WHERE channel = 'call_ia'), 0)::int AS total_saveable_sec,
            count(*) FILTER (WHERE exceeded_hard_limit = true)::int AS hard_limit_violations,
            count(*) FILTER (WHERE severity IN ('high', 'critical'))::int AS high_defects_count
          FROM sadi_ops.qa_evaluations
          WHERE created_at >= now() - interval '30 days'
        `),
        engine.pool.query(`
          SELECT
            to_char(date_trunc('day', created_at AT TIME ZONE 'America/Bogota'), 'YYYY-MM-DD') AS day,
            count(*)::int AS calls,
            ROUND(AVG(duration_seconds)::numeric, 1) AS avg_duration_sec,
            ROUND(AVG(quality_score)::numeric, 1) AS avg_qa_score
          FROM sadi_ops.qa_evaluations
          WHERE channel = 'call_ia' AND duration_seconds > 0 AND created_at >= now() - interval '14 days'
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        engine.pool.query(`
          SELECT
            channel,
            count(*)::int AS evals,
            ROUND(AVG(quality_score)::numeric, 1) AS avg_qa_score,
            ROUND(AVG(CASE WHEN outcome_success THEN 100.0 ELSE 0.0 END)::numeric, 1) AS success_rate,
            count(*) FILTER (WHERE severity IN ('high', 'critical'))::int AS alerts
          FROM sadi_ops.qa_evaluations
          WHERE created_at >= now() - interval '30 days'
          GROUP BY channel
        `),
        engine.pool.query(`
          SELECT count(*) FILTER (WHERE status = 'draft')::int AS pending_drafts,
                 count(*) FILTER (WHERE status = 'active')::int AS active_versions,
                 count(*) FILTER (WHERE status = 'rolled_back')::int AS rollbacks
          FROM sadi_ops.prompt_versions
        `),
        engine.pool.query(`
          SELECT
            count(*) FILTER (WHERE status = 'queued')::int AS queued,
            count(*) FILTER (WHERE status = 'processing')::int AS processing,
            count(*) FILTER (WHERE status = 'done' AND created_at >= now() - interval '24 hours')::int AS done_24h,
            count(*) FILTER (WHERE status = 'failed' AND created_at >= now() - interval '24 hours')::int AS failed_24h
          FROM sadi_ops.qa_jobs
        `),
        engine.pool.query(`
          SELECT id, run_type, status, trigger_source, engine_used, summary, findings, actions_taken, duration_ms, created_at
          FROM sadi_ops.coordinator_runs
          ORDER BY created_at DESC
          LIMIT 5
        `),
      ]);

      const chMap = new Map<string, any>();
      for (const r of channelRes.rows) chMap.set(String(r.channel), r);

      const channels = [
        {
          id: "call_ia",
          label: "Agente de Llamadas IA",
          active: true,
          mode: cfg.mode_voice,
          evals: Number(chMap.get("call_ia")?.evals || 0),
          avgQaScore: chMap.get("call_ia")?.avg_qa_score != null ? Number(chMap.get("call_ia").avg_qa_score) : null,
          successRate: chMap.get("call_ia")?.success_rate != null ? Number(chMap.get("call_ia").success_rate) : null,
          alerts: Number(chMap.get("call_ia")?.alerts || 0),
        },
        {
          id: "sms",
          label: "SMS (Gateway GSM)",
          active: true,
          mode: cfg.mode_sms,
          evals: Number(chMap.get("sms")?.evals || 0),
          avgQaScore: chMap.get("sms")?.avg_qa_score != null ? Number(chMap.get("sms").avg_qa_score) : null,
          successRate: chMap.get("sms")?.success_rate != null ? Number(chMap.get("sms").success_rate) : null,
          alerts: Number(chMap.get("sms")?.alerts || 0),
        },
        {
          id: "email",
          label: "Correos Electrónicos",
          active: true,
          mode: cfg.mode_email,
          evals: Number(chMap.get("email")?.evals || 0),
          avgQaScore: chMap.get("email")?.avg_qa_score != null ? Number(chMap.get("email").avg_qa_score) : null,
          successRate: chMap.get("email")?.success_rate != null ? Number(chMap.get("email").success_rate) : null,
          alerts: Number(chMap.get("email")?.alerts || 0),
        },
        {
          id: "whatsapp",
          label: "WhatsApp (Pendiente de habilitación)",
          active: false,
          mode: cfg.mode_whatsapp,
          evals: Number(chMap.get("whatsapp")?.evals || 0),
          avgQaScore: null,
          successRate: null,
          alerts: 0,
        },
      ];

      return res.json({
        ok: true,
        config: cfg,
        llm: {
          provider: cfg.llm_provider,
          geminiConfigured: isGeminiConfigured(),
          auditModel: cfg.audit_model,
          optimizerModel: cfg.optimizer_model,
          usedToday: llmUsedToday,
          dailyBudget: cfg.daily_llm_budget_calls,
        },
        kpis: {
          totalEvaluations: Number(kpiRes.rows[0]?.total_evals || 0),
          totalCallsEvaluated: Number(kpiRes.rows[0]?.total_calls_eval || 0),
          avgQaScore: kpiRes.rows[0]?.avg_qa_score != null ? Number(kpiRes.rows[0].avg_qa_score) : null,
          avgBrevityScore: kpiRes.rows[0]?.avg_brevity_score != null ? Number(kpiRes.rows[0].avg_brevity_score) : null,
          avgCallDurationSec: kpiRes.rows[0]?.avg_call_duration_sec != null ? Number(kpiRes.rows[0].avg_call_duration_sec) : null,
          totalSaveableSec: Number(kpiRes.rows[0]?.total_saveable_sec || 0),
          hardLimitViolations: Number(kpiRes.rows[0]?.hard_limit_violations || 0),
          highDefectsCount: Number(kpiRes.rows[0]?.high_defects_count || 0),
          pendingDrafts: Number(draftsRes.rows[0]?.pending_drafts || 0),
          activeVersions: Number(draftsRes.rows[0]?.active_versions || 0),
          rollbacks: Number(draftsRes.rows[0]?.rollbacks || 0),
        },
        queue: jobsRes.rows[0] || { queued: 0, processing: 0, done_24h: 0, failed_24h: 0 },
        channels,
        dailyDurationTrend: trendRes.rows,
        recentRuns: lastRunRes.rows,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando resumen del Coordinador IA" });
    }
  });

  // ============================================================================
  // 2. CONFIGURACIÓN, MODOS DE AUTONOMÍA, METAS Y GUARDRAILS
  // ============================================================================
  router.get("/config", auth, async (_req: Request, res: Response) => {
    const cfg = await getCoordinatorConfig(engine);
    return res.json({ ok: true, config: cfg, geminiConfigured: isGeminiConfigured() });
  });

  router.patch("/config", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const body = req.body || {};
      const sets: string[] = ["updated_by = $1", "updated_at = now()"];
      const vals: any[] = [op.username];
      let idx = 2;

      if (typeof body.enabled === "boolean") {
        sets.push(`enabled = $${idx++}`);
        vals.push(body.enabled);
      }
      if (typeof body.allow_safe_auto_remediation === "boolean") {
        sets.push(`allow_safe_auto_remediation = $${idx++}`);
        vals.push(body.allow_safe_auto_remediation);
      }
      for (const field of ["mode_voice", "mode_sms", "mode_email", "mode_whatsapp"] as const) {
        if (body[field] !== undefined) {
          const val = String(body[field]) as AutonomyMode;
          if (!VALID_MODES.has(val)) {
            return res.status(400).json({ ok: false, error: `Modo inválido para ${field}: ${val}` });
          }
          sets.push(`${field} = $${idx++}`);
          vals.push(val);
        }
      }
      if (body.hard_max_call_duration_sec !== undefined) {
        // Límite duro infranqueable: máximo 180s
        sets.push(`hard_max_call_duration_sec = $${idx++}`);
        vals.push(clampHardMaxCallDuration(Number(body.hard_max_call_duration_sec)));
      }
      if (body.target_res3280_duration_sec !== undefined) {
        const v = Math.max(25, Math.min(170, Math.round(Number(body.target_res3280_duration_sec))));
        sets.push(`target_res3280_duration_sec = $${idx++}`);
        vals.push(v);
      }
      if (body.target_campaign_duration_sec !== undefined) {
        const v = Math.max(15, Math.min(150, Math.round(Number(body.target_campaign_duration_sec))));
        sets.push(`target_campaign_duration_sec = $${idx++}`);
        vals.push(v);
      }
      if (body.log_watch_interval_minutes !== undefined) {
        const v = Math.max(5, Math.min(180, Math.round(Number(body.log_watch_interval_minutes))));
        sets.push(`log_watch_interval_minutes = $${idx++}`);
        vals.push(v);
      }
      if (body.optimize_every_n_samples !== undefined) {
        const v = Math.max(2, Math.min(100, Math.round(Number(body.optimize_every_n_samples))));
        sets.push(`optimize_every_n_samples = $${idx++}`);
        vals.push(v);
      }
      if (body.daily_llm_budget_calls !== undefined) {
        const v = Math.max(20, Math.min(5000, Math.round(Number(body.daily_llm_budget_calls))));
        sets.push(`daily_llm_budget_calls = $${idx++}`);
        vals.push(v);
      }
      if (typeof body.audit_model === "string" && body.audit_model.trim()) {
        sets.push(`audit_model = $${idx++}`);
        vals.push(body.audit_model.trim().slice(0, 80));
      }
      if (typeof body.optimizer_model === "string" && body.optimizer_model.trim()) {
        sets.push(`optimizer_model = $${idx++}`);
        vals.push(body.optimizer_model.trim().slice(0, 80));
      }
      if (Array.isArray(body.forbidden_phrases)) {
        const cleaned = body.forbidden_phrases
          .map((x: unknown) => String(x || "").trim())
          .filter(Boolean)
          .slice(0, 80);
        sets.push(`forbidden_phrases = $${idx++}::jsonb`);
        vals.push(JSON.stringify(cleaned));
      }

      const { rows } = await engine.pool.query(
        `UPDATE sadi_ops.coordinator_config SET ${sets.join(", ")} WHERE id = 1 RETURNING *`,
        vals,
      );
      invalidateConfigCache();

      await recordOpsAudit(engine, req, {
        action: "coordinator.config_updated",
        target: "coordinator_config",
        severity: "info",
        details: {
          enabled: rows[0]?.enabled,
          mode_voice: rows[0]?.mode_voice,
          hard_max_call_duration_sec: rows[0]?.hard_max_call_duration_sec,
          allow_safe_auto_remediation: rows[0]?.allow_safe_auto_remediation,
        },
      });

      return res.json({ ok: true, config: rows[0] });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error actualizando configuración del Coordinador" });
    }
  });

  // ============================================================================
  // 3. EVALUACIONES POST-EVENTO (LLAMADAS, SMS, CORREOS, WHATSAPP)
  // ============================================================================
  router.get("/evaluations", auth, async (req: Request, res: Response) => {
    try {
      const channel = String(req.query.channel || "all").trim();
      const severity = String(req.query.severity || "all").trim();
      const limit = Math.max(10, Math.min(200, Number(req.query.limit || 60)));

      const where: string[] = [];
      const params: any[] = [];
      if (["call_ia", "sms", "email", "whatsapp"].includes(channel)) {
        params.push(channel);
        where.push(`e.channel = $${params.length}`);
      }
      if (["low", "medium", "high", "critical"].includes(severity)) {
        params.push(severity);
        where.push(`e.severity = $${params.length}`);
      }
      params.push(limit);

      const { rows } = await engine.pool.query(
        `SELECT e.*, pv.version_number AS prompt_version_number, pv.title AS prompt_version_title
         FROM sadi_ops.qa_evaluations e
         LEFT JOIN sadi_ops.prompt_versions pv ON pv.id = e.prompt_version_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY e.created_at DESC
         LIMIT $${params.length}`,
        params,
      );
      return res.json({ ok: true, evaluations: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error listando evaluaciones QA" });
    }
  });

  router.post("/evaluations/backfill", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const limit = Math.max(1, Math.min(30, Number(req.body?.limit || 15)));
      const result = await backfillRecentEvaluations(engine, limit);
      await recordOpsAudit(engine, req, {
        action: "coordinator.backfill_triggered",
        target: "qa_evaluations",
        details: result,
      });
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error ejecutando auditoría retrospectiva" });
    }
  });

  // ============================================================================
  // 4. VERSIONES DE GUIONES, DIFFS, APROBACIÓN 1-CLIC Y ROLLBACK
  // ============================================================================
  router.get("/prompts", auth, async (req: Request, res: Response) => {
    try {
      const scopeFilter = String(req.query.scope || "all").trim();
      const params: any[] = [];
      const where = VALID_SCOPES.has(scopeFilter as PromptScope) ? (params.push(scopeFilter), "WHERE scope = $1") : "";
      const { rows } = await engine.pool.query(
        `SELECT * FROM sadi_ops.prompt_versions ${where} ORDER BY scope ASC, version_number DESC LIMIT 150`,
        params,
      );

      // Enriquecer borradores con diff frente a la versión activa de su ámbito
      const activeByScope = new Map<string, any>();
      for (const r of rows) {
        if (r.status === "active" && !activeByScope.has(r.scope)) activeByScope.set(r.scope, r);
      }
      const enriched = rows.map((r) => {
        const act = activeByScope.get(r.scope);
        const diff = act && act.id !== r.id ? buildLineDiffSummary(act.content, r.content) : null;
        return { ...r, live_diff: diff, active_reference_content: act && act.id !== r.id ? act.content : null };
      });
      return res.json({ ok: true, versions: enriched });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error consultando versiones de guiones" });
    }
  });

  router.post("/prompts/optimize", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const scope = String(req.body?.scope || "voice_res3280").trim() as PromptScope;
      if (!VALID_SCOPES.has(scope)) {
        return res.status(400).json({ ok: false, error: "Ámbito de guión inválido." });
      }
      const result = await generateOptimizedScriptProposal(engine, scope, "manual_noc");
      await recordOpsAudit(engine, req, {
        action: "coordinator.prompt_optimize",
        target: scope,
        status: result.ok ? "ok" : "error",
        details: { ok: result.ok, activated: result.activated, engineUsed: result.engineUsed, error: result.error },
      });
      if (!result.ok) {
        return res.status(400).json(result);
      }
      return res.status(201).json(result);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error generando propuesta de guión" });
    }
  });

  router.post("/prompts/manual", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const scope = String(req.body?.scope || "").trim() as PromptScope;
      const title = String(req.body?.title || "").trim();
      const content = String(req.body?.content || "").trim();
      const rationale = String(req.body?.rationale || "Edición directa desde SADI NOC").trim();
      if (!VALID_SCOPES.has(scope) || !content) {
        return res.status(400).json({ ok: false, error: "Ámbito y contenido son obligatorios." });
      }
      const created = await createPromptVersionProposal(engine, {
        scope,
        title: title || `Borrador NOC ${scope}`,
        content,
        rationale,
        createdBy: op.username,
        autoActivateIfAllowed: false,
      });
      if (!created.ok) return res.status(400).json(created);
      await recordOpsAudit(engine, req, {
        action: "coordinator.prompt_manual_draft",
        target: `${scope}:v${created.version?.version_number}`,
      });
      return res.status(201).json(created);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error creando borrador manual" });
    }
  });

  router.post("/prompts/:id/approve", auth, canOperate, async (req: Request, res: Response) => {
    const id = String(req.params.id || "").trim();
    if (!UUID_RE.test(id)) return res.status(400).json({ ok: false, error: "ID de versión inválido." });
    const op = (req as OpsRequest).opsOperator!;
    const result = await approveAndActivatePromptVersion(engine, id, op.username);
    if (!result.ok) return res.status(400).json(result);
    await recordOpsAudit(engine, req, {
      action: "coordinator.prompt_approved",
      target: `${result.version?.scope}:v${result.version?.version_number}`,
      severity: "warning",
      details: { versionId: id },
    });
    return res.json(result);
  });

  router.post("/prompts/:id/reject", auth, canOperate, async (req: Request, res: Response) => {
    const id = String(req.params.id || "").trim();
    if (!UUID_RE.test(id)) return res.status(400).json({ ok: false, error: "ID de versión inválido." });
    const reason = String(req.body?.reason || "Rechazado por operador NOC").trim().slice(0, 400);
    const { rows } = await engine.pool.query(
      `UPDATE sadi_ops.prompt_versions
       SET status = 'rejected', rollback_reason = $1, updated_at = now()
       WHERE id = $2::uuid AND status = 'draft'
       RETURNING id, scope, version_number`,
      [reason, id],
    );
    if (!rows[0]) return res.status(404).json({ ok: false, error: "Borrador no encontrado." });
    invalidatePromptCache(rows[0].scope);
    await recordOpsAudit(engine, req, {
      action: "coordinator.prompt_rejected",
      target: `${rows[0].scope}:v${rows[0].version_number}`,
      details: { reason },
    });
    return res.json({ ok: true, rejected: rows[0] });
  });

  router.post("/prompts/:id/rollback", auth, canOperate, async (req: Request, res: Response) => {
    const id = String(req.params.id || "").trim();
    if (!UUID_RE.test(id)) return res.status(400).json({ ok: false, error: "ID de versión inválido." });
    const op = (req as OpsRequest).opsOperator!;
    const reason = String(req.body?.reason || `Rollback manual solicitado por ${op.username}`).trim();
    const result = await rollbackToPromptVersion(engine, id, op.username, reason);
    if (!result.ok) return res.status(400).json(result);
    await recordOpsAudit(engine, req, {
      action: "coordinator.prompt_rollback",
      target: `${result.restored?.scope}:v${result.restored?.version_number}`,
      severity: "warning",
      details: { restoredId: id, rolledBackId: result.rolledBackId, reason },
    });
    return res.json(result);
  });

  // Validador en vivo de guardrails (preview sin guardar)
  router.post("/prompts/validate", auth, async (req: Request, res: Response) => {
    const cfg = await getCoordinatorConfig(engine);
    const scope = String(req.body?.scope || "voice_res3280") as PromptScope;
    const content = String(req.body?.content || "");
    if (!VALID_SCOPES.has(scope)) return res.status(400).json({ ok: false, error: "Ámbito inválido." });
    const report = validateScriptGuardrails({
      scope,
      content,
      forbiddenPhrases: cfg.forbidden_phrases,
    });
    return res.json({ ok: true, report });
  });

  // ============================================================================
  // 5. VIGÍA DE LOGS, AUTO-REMEDIACIONES Y BITÁCORA DE EJECUCIONES
  // ============================================================================
  router.get("/runs", auth, async (req: Request, res: Response) => {
    try {
      const limit = Math.max(10, Math.min(150, Number(req.query.limit || 40)));
      const { rows } = await engine.pool.query(
        `SELECT * FROM sadi_ops.coordinator_runs ORDER BY created_at DESC LIMIT $1`,
        [limit],
      );
      return res.json({ ok: true, runs: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error consultando ejecuciones del Vigía" });
    }
  });

  router.post("/watchdog/run", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const result = await runInfraWatchdogSweep(engine, `manual_noc:${op.username}`);
      await recordOpsAudit(engine, req, {
        action: "coordinator.watchdog_manual_run",
        target: "infra_360",
        severity: result.findings.length > 0 ? "warning" : "info",
        details: { findingsCount: result.findings.length, actionsCount: result.actionsTaken.length },
      });
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error ejecutando barrido del Vigía" });
    }
  });

  return router;
}
