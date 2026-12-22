import type { PgEngine } from "../../db/pgEngine.ts";
import {
  DEFAULT_FORBIDDEN_PHRASES,
  buildLineDiffSummary,
  clampHardMaxCallDuration,
  evaluateAutoRollbackDecision,
  validateScriptGuardrails,
} from "./guardrails.ts";
import {
  HARD_CALL_DURATION_CEILING_SEC,
  SCOPE_TO_CHANNEL,
  type AutonomyMode,
  type CoordinatorConfig,
  type PromptScope,
  type PromptVersionRow,
} from "./types.ts";

let runtimeEngineRef: PgEngine | null = null;

const activePromptCache = new Map<PromptScope, { row: PromptVersionRow | null; expiresAt: number }>();
let configCache: { value: CoordinatorConfig; expiresAt: number } | null = null;

const PROMPT_CACHE_TTL_MS = 30_000;
const CONFIG_CACHE_TTL_MS = 15_000;

export const DEFAULT_COORDINATOR_CONFIG: CoordinatorConfig = {
  id: 1,
  enabled: true,
  llm_provider: "gemini",
  audit_model: "gemini-3.5-flash-lite",
  optimizer_model: "gemini-3-flash-preview",
  mode_voice: "supervisado",
  mode_sms: "supervisado",
  mode_email: "supervisado",
  mode_whatsapp: "observador",
  hard_max_call_duration_sec: HARD_CALL_DURATION_CEILING_SEC,
  target_res3280_duration_sec: 65,
  target_campaign_duration_sec: 35,
  allow_safe_auto_remediation: true,
  remediation_cooldown_minutes: 15,
  log_watch_interval_minutes: 15,
  optimize_every_n_samples: 5,
  rollback_duration_regression_pct: 15,
  rollback_success_drop_pct: 15,
  daily_llm_budget_calls: 400,
  forbidden_phrases: [...DEFAULT_FORBIDDEN_PHRASES],
  updated_by: null,
  updated_at: new Date().toISOString(),
};

export function registerCoordinatorEngine(engine: PgEngine): void {
  runtimeEngineRef = engine;
}

export function getCoordinatorEngine(): PgEngine | null {
  return runtimeEngineRef;
}

export function invalidatePromptCache(scope?: PromptScope): void {
  if (scope) activePromptCache.delete(scope);
  else activePromptCache.clear();
}

export function invalidateConfigCache(): void {
  configCache = null;
}

export async function getCoordinatorConfig(engine?: PgEngine | null): Promise<CoordinatorConfig> {
  const eng = engine || runtimeEngineRef;
  if (!eng) return { ...DEFAULT_COORDINATOR_CONFIG };
  if (configCache && configCache.expiresAt > Date.now()) {
    return configCache.value;
  }
  try {
    const { rows } = await eng.pool.query(
      `SELECT * FROM sadi_ops.coordinator_config WHERE id = 1 LIMIT 1`,
    );
    const row = rows[0];
    if (!row) return { ...DEFAULT_COORDINATOR_CONFIG };
    const parsed: CoordinatorConfig = {
      ...DEFAULT_COORDINATOR_CONFIG,
      ...row,
      hard_max_call_duration_sec: clampHardMaxCallDuration(row.hard_max_call_duration_sec),
      forbidden_phrases: Array.isArray(row.forbidden_phrases)
        ? row.forbidden_phrases.map((x: unknown) => String(x))
        : [...DEFAULT_FORBIDDEN_PHRASES],
    };
    configCache = { value: parsed, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
    return parsed;
  } catch {
    return { ...DEFAULT_COORDINATOR_CONFIG };
  }
}

export function getChannelAutonomyMode(cfg: CoordinatorConfig, scope: PromptScope): AutonomyMode {
  const ch = SCOPE_TO_CHANNEL[scope];
  if (ch === "call_ia") return cfg.mode_voice;
  if (ch === "sms") return cfg.mode_sms;
  if (ch === "email") return cfg.mode_email;
  return cfg.mode_whatsapp;
}

/**
 * Lectura ultrarrápida (caché 30s) del guión activo para un ámbito.
 * Si hay cualquier error de BD, devuelve null para que el canal use su fallback seguro en código.
 */
export async function getActivePromptVersion(
  scope: PromptScope,
  engine?: PgEngine | null,
): Promise<PromptVersionRow | null> {
  const cached = activePromptCache.get(scope);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.row;
  }
  const eng = engine || runtimeEngineRef;
  if (!eng) return null;

  try {
    const { rows } = await eng.pool.query(
      `SELECT * FROM sadi_ops.prompt_versions
       WHERE scope = $1 AND status = 'active'
       ORDER BY version_number DESC
       LIMIT 1`,
      [scope],
    );
    const row = (rows[0] as PromptVersionRow | undefined) || null;
    activePromptCache.set(scope, { row, expiresAt: Date.now() + PROMPT_CACHE_TTL_MS });
    return row;
  } catch {
    return null;
  }
}

export async function createPromptVersionProposal(
  engine: PgEngine,
  params: {
    scope: PromptScope;
    title: string;
    content: string;
    rationale: string;
    createdBy: string;
    autoActivateIfAllowed?: boolean;
  },
): Promise<{ ok: boolean; version?: PromptVersionRow; activated?: boolean; error?: string; guardrail?: ReturnType<typeof validateScriptGuardrails> }> {
  const cfg = await getCoordinatorConfig(engine);
  const currentActive = await getActivePromptVersion(params.scope, engine);
  const guardrail = validateScriptGuardrails({
    scope: params.scope,
    content: params.content,
    previousContent: currentActive?.content || null,
    forbiddenPhrases: cfg.forbidden_phrases,
  });

  if (!guardrail.ok) {
    return {
      ok: false,
      error: `Bloqueado por guardrails: ${guardrail.errors.join(" | ")}`,
      guardrail,
    };
  }

  const diff = buildLineDiffSummary(currentActive?.content || "", params.content);
  const mode = getChannelAutonomyMode(cfg, params.scope);
  const shouldActivate = Boolean(params.autoActivateIfAllowed && mode === "autonomo_con_guardrails");
  const channel = SCOPE_TO_CHANNEL[params.scope];

  const client = await engine.pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: maxRows } = await client.query(
      `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver FROM sadi_ops.prompt_versions WHERE scope = $1`,
      [params.scope],
    );
    const nextVersion = Number(maxRows[0]?.max_ver || 0) + 1;

    if (shouldActivate) {
      await client.query(
        `UPDATE sadi_ops.prompt_versions
         SET status = 'archived', updated_at = now()
         WHERE scope = $1 AND status = 'active'`,
        [params.scope],
      );
    }

    const { rows: insRows } = await client.query(
      `INSERT INTO sadi_ops.prompt_versions (
         scope, channel, version_number, status, title, content,
         diff_summary, rationale, guardrail_passed, guardrail_report,
         parent_version_id, promoted_from_mode, created_by, approved_by, activated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9::jsonb, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        params.scope,
        channel,
        nextVersion,
        shouldActivate ? "active" : "draft",
        String(params.title || `Guión ${params.scope} v${nextVersion}`).slice(0, 180),
        params.content.trim(),
        diff.summary,
        String(params.rationale || "").slice(0, 2000),
        JSON.stringify(guardrail),
        currentActive?.id || null,
        mode,
        params.createdBy,
        shouldActivate ? "ai_coordinator_auto" : null,
        shouldActivate ? new Date().toISOString() : null,
      ],
    );

    await client.query("COMMIT");
    invalidatePromptCache(params.scope);
    return {
      ok: true,
      version: insRows[0] as PromptVersionRow,
      activated: shouldActivate,
      guardrail,
    };
  } catch (err: any) {
    await client.query("ROLLBACK").catch(() => null);
    return { ok: false, error: err?.message || "Error guardando propuesta de guión", guardrail };
  } finally {
    client.release();
  }
}

export async function approveAndActivatePromptVersion(
  engine: PgEngine,
  versionId: string,
  approvedBy: string,
): Promise<{ ok: boolean; version?: PromptVersionRow; error?: string }> {
  const cfg = await getCoordinatorConfig(engine);
  const { rows } = await engine.pool.query(
    `SELECT * FROM sadi_ops.prompt_versions WHERE id = $1::uuid LIMIT 1`,
    [versionId],
  );
  const target = rows[0] as PromptVersionRow | undefined;
  if (!target) return { ok: false, error: "Versión de guión no encontrada." };

  const currentActive = await getActivePromptVersion(target.scope, engine);
  const guardrail = validateScriptGuardrails({
    scope: target.scope,
    content: target.content,
    previousContent: currentActive && currentActive.id !== target.id ? currentActive.content : null,
    forbiddenPhrases: cfg.forbidden_phrases,
  });
  if (!guardrail.ok) {
    return { ok: false, error: `No se puede activar porque viola guardrails: ${guardrail.errors.join(" | ")}` };
  }

  const client = await engine.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE sadi_ops.prompt_versions
       SET status = 'archived', updated_at = now()
       WHERE scope = $1 AND status = 'active' AND id <> $2::uuid`,
      [target.scope, target.id],
    );
    const { rows: upd } = await client.query(
      `UPDATE sadi_ops.prompt_versions
       SET status = 'active',
           approved_by = $1,
           activated_at = now(),
           guardrail_passed = true,
           guardrail_report = $2::jsonb,
           updated_at = now()
       WHERE id = $3::uuid
       RETURNING *`,
      [approvedBy, JSON.stringify(guardrail), target.id],
    );
    await client.query("COMMIT");
    invalidatePromptCache(target.scope);
    return { ok: true, version: upd[0] as PromptVersionRow };
  } catch (err: any) {
    await client.query("ROLLBACK").catch(() => null);
    return { ok: false, error: err?.message || "Error activando versión" };
  } finally {
    client.release();
  }
}

export async function rollbackToPromptVersion(
  engine: PgEngine,
  targetVersionId: string,
  actor: string,
  reason: string,
): Promise<{ ok: boolean; restored?: PromptVersionRow; rolledBackId?: string | null; error?: string }> {
  const { rows } = await engine.pool.query(
    `SELECT * FROM sadi_ops.prompt_versions WHERE id = $1::uuid LIMIT 1`,
    [targetVersionId],
  );
  const target = rows[0] as PromptVersionRow | undefined;
  if (!target) return { ok: false, error: "Versión destino de rollback no encontrada." };

  const client = await engine.pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: prevActiveRows } = await client.query(
      `UPDATE sadi_ops.prompt_versions
       SET status = 'rolled_back',
           rolled_back_at = now(),
           rollback_reason = $1,
           updated_at = now()
       WHERE scope = $2 AND status = 'active' AND id <> $3::uuid
       RETURNING id`,
      [reason.slice(0, 500), target.scope, target.id],
    );
    const { rows: restoredRows } = await client.query(
      `UPDATE sadi_ops.prompt_versions
       SET status = 'active',
           approved_by = $1,
           activated_at = now(),
           updated_at = now()
       WHERE id = $2::uuid
       RETURNING *`,
      [actor, target.id],
    );
    await client.query("COMMIT");
    invalidatePromptCache(target.scope);
    return {
      ok: true,
      restored: restoredRows[0] as PromptVersionRow,
      rolledBackId: prevActiveRows[0]?.id || null,
    };
  } catch (err: any) {
    await client.query("ROLLBACK").catch(() => null);
    return { ok: false, error: err?.message || "Error ejecutando rollback" };
  } finally {
    client.release();
  }
}

/**
 * Recalcula métricas acumuladas de una versión activa y ejecuta Auto-Rollback
 * si fue promovida en modo autónomo y empeoró duración o efectividad.
 */
export async function refreshPromptMetricsAndCheckRollback(
  engine: PgEngine,
  promptVersionId: string,
): Promise<{ rolledBack: boolean; reason: string | null }> {
  try {
    const { rows: aggRows } = await engine.pool.query(
      `SELECT
         count(*)::int AS sample_count,
         ROUND(AVG(duration_seconds)::numeric, 2) AS avg_duration_sec,
         ROUND(AVG(CASE WHEN outcome_success THEN 100.0 ELSE 0.0 END)::numeric, 2) AS success_rate,
         ROUND(AVG(quality_score)::numeric, 2) AS avg_qa_score
       FROM sadi_ops.qa_evaluations
       WHERE prompt_version_id = $1::uuid
         AND failure_domain <> 'infrastructure'`,
      [promptVersionId],
    );
    const agg = aggRows[0];
    if (!agg) return { rolledBack: false, reason: null };

    const { rows: curRows } = await engine.pool.query(
      `UPDATE sadi_ops.prompt_versions
       SET sample_count = $1,
           avg_duration_sec = $2,
           success_rate = $3,
           avg_qa_score = $4,
           updated_at = now()
       WHERE id = $5::uuid
       RETURNING *`,
      [
        Number(agg.sample_count || 0),
        agg.avg_duration_sec != null ? Number(agg.avg_duration_sec) : null,
        agg.success_rate != null ? Number(agg.success_rate) : null,
        agg.avg_qa_score != null ? Number(agg.avg_qa_score) : null,
        promptVersionId,
      ],
    );
    const cur = curRows[0] as PromptVersionRow | undefined;
    if (!cur || cur.status !== "active" || cur.promoted_from_mode !== "autonomo_con_guardrails" || !cur.parent_version_id) {
      return { rolledBack: false, reason: null };
    }

    const cfg = await getCoordinatorConfig(engine);
    const { rows: parentRows } = await engine.pool.query(
      `SELECT * FROM sadi_ops.prompt_versions WHERE id = $1::uuid LIMIT 1`,
      [cur.parent_version_id],
    );
    const parent = (parentRows[0] as PromptVersionRow | undefined) || null;

    const decision = evaluateAutoRollbackDecision({
      activeVersion: cur,
      previousVersion: parent,
      maxDurationRegressionPct: cfg.rollback_duration_regression_pct,
      maxSuccessDropPct: cfg.rollback_success_drop_pct,
      minSamplesForRollback: Math.max(5, cfg.optimize_every_n_samples),
    });

    if (decision.shouldRollback && parent && decision.reason) {
      await rollbackToPromptVersion(engine, parent.id, "ai_coordinator_rollback", decision.reason);
      await engine.pool.query(
        `INSERT INTO sadi_ops.coordinator_runs
           (run_type, status, trigger_source, engine_used, summary, findings, actions_taken)
         VALUES ('auto_rollback', 'warning', 'post_eval_guard', 'deterministic', $1, $2::jsonb, $3::jsonb)`,
        [
          `Auto-rollback en ${cur.scope}: v${cur.version_number} → v${parent.version_number}. ${decision.reason}`,
          JSON.stringify([{ scope: cur.scope, fromVersion: cur.version_number, toVersion: parent.version_number, reason: decision.reason }]),
          JSON.stringify([{ action: "rollback_prompt_version", restoredVersionId: parent.id }]),
        ],
      );
      return { rolledBack: true, reason: decision.reason };
    }

    return { rolledBack: false, reason: null };
  } catch {
    return { rolledBack: false, reason: null };
  }
}
