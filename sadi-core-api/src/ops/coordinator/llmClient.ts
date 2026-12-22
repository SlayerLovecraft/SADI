import type { PgEngine } from "../../db/pgEngine.ts";

export interface GeminiCallOptions {
  model: string;
  systemInstruction: string;
  userPrompt: string;
  temperature?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
}

export interface GeminiJsonResult<T> {
  ok: boolean;
  data: T | null;
  model: string;
  latencyMs: number;
  error: string | null;
  skippedReason?: "missing_api_key" | "budget_exceeded";
}

export function getGeminiApiKey(): string {
  return String(
    process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      "",
  ).trim();
}

export function isGeminiConfigured(): boolean {
  return getGeminiApiKey().length >= 16;
}

export async function getTodayLlmCallCount(engine: PgEngine): Promise<number> {
  try {
    const { rows } = await engine.pool.query(
      `SELECT
         COALESCE((SELECT count(*)::int FROM sadi_ops.qa_evaluations WHERE created_at >= date_trunc('day', now()) AND engine_used LIKE 'gemini:%'), 0)
         + COALESCE((SELECT sum(llm_calls_used)::int FROM sadi_ops.coordinator_runs WHERE created_at >= date_trunc('day', now())), 0) AS total`,
    );
    return Number(rows[0]?.total || 0);
  } catch {
    return 0;
  }
}

export const DEFAULT_GEMINI_AUDIT_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_OPTIMIZER_MODEL = "gemini-3-flash-preview";

const GEMINI_FALLBACK_CHAIN = [
  "gemini-3-flash-preview",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

/**
 * Extrae el texto JSON final de la respuesta de Gemini ignorando partes internas
 * de razonamiento (`thought: true`) que emiten los modelos Gemini 3.x.
 */
export function extractGeminiJsonText(parsedOuter: any): string {
  const parts = Array.isArray(parsedOuter?.candidates?.[0]?.content?.parts)
    ? parsedOuter.candidates[0].content.parts
    : [];
  const nonThought = parts.filter((p: any) => !p?.thought && typeof p?.text === "string");
  const raw = (nonThought.length > 0 ? nonThought : parts)
    .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
    .join("")
    .trim();

  return raw
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

async function invokeSingleGeminiModel<T>(
  apiKey: string,
  model: string,
  opts: GeminiCallOptions,
): Promise<{ ok: boolean; data: T | null; status: number; error: string | null }> {
  const controller = new AbortController();
  const timeoutMs = Math.max(4000, Math.min(45000, Number(opts.timeoutMs || 24000)));
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: opts.systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: opts.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: opts.temperature ?? 0.2,
          maxOutputTokens: opts.maxOutputTokens ?? 2048,
          responseMimeType: "application/json",
        },
      }),
    });

    const rawText = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        data: null,
        status: res.status,
        error: `Gemini HTTP ${res.status} (${model}): ${rawText.slice(0, 240)}`,
      };
    }

    const parsedOuter = JSON.parse(rawText);
    const cleanedJson = extractGeminiJsonText(parsedOuter);
    if (!cleanedJson) {
      return {
        ok: false,
        data: null,
        status: 200,
        error: `Gemini (${model}) devolvió una respuesta vacía.`,
      };
    }

    const parsedInner = JSON.parse(cleanedJson) as T;
    return { ok: true, data: parsedInner, status: 200, error: null };
  } catch (err: any) {
    return {
      ok: false,
      data: null,
      status: err?.name === "AbortError" ? 504 : 0,
      error:
        err?.name === "AbortError"
          ? `Timeout llamando a Gemini (${model}, ${timeoutMs} ms)`
          : err?.message || `Error conectando con Gemini (${model})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Llama a Google Gemini API en modo JSON estricto sin dependencias externas.
 * Respeta presupuesto diario, timeout y realiza fallback automático si el modelo
 * primario devuelve 404/429/503 o timeout por pico de demanda.
 */
export async function callGeminiJson<T>(
  engine: PgEngine,
  dailyBudget: number,
  opts: GeminiCallOptions,
): Promise<GeminiJsonResult<T>> {
  const apiKey = getGeminiApiKey();
  const primaryModel = String(opts.model || DEFAULT_GEMINI_AUDIT_MODEL).trim();
  const started = Date.now();

  if (!apiKey) {
    return {
      ok: false,
      data: null,
      model: primaryModel,
      latencyMs: 0,
      error: "GEMINI_API_KEY no configurada en /opt/sadi/sadi-core-api/.env (operando con motor heurístico determinístico).",
      skippedReason: "missing_api_key",
    };
  }

  const usedToday = await getTodayLlmCallCount(engine);
  if (usedToday >= dailyBudget) {
    return {
      ok: false,
      data: null,
      model: primaryModel,
      latencyMs: 0,
      error: `Presupuesto diario de llamadas IA alcanzado (${usedToday}/${dailyBudget}).`,
      skippedReason: "budget_exceeded",
    };
  }

  // Modelo primario + hasta 1 respaldo verificado en caso de 404/429/503/504
  const fallback = GEMINI_FALLBACK_CHAIN.find((m) => m !== primaryModel) || DEFAULT_GEMINI_AUDIT_MODEL;
  const modelsToTry = primaryModel === fallback ? [primaryModel] : [primaryModel, fallback];

  let lastErr = "Error llamando a Gemini";
  for (let i = 0; i < modelsToTry.length; i++) {
    const currentModel = modelsToTry[i];
    const attempt = await invokeSingleGeminiModel<T>(apiKey, currentModel, opts);
    if (attempt.ok && attempt.data) {
      return {
        ok: true,
        data: attempt.data,
        model: currentModel,
        latencyMs: Date.now() - started,
        error: null,
      };
    }
    lastErr = attempt.error || lastErr;
    const retryable = [404, 429, 500, 502, 503, 504].includes(attempt.status);
    if (!retryable) break;
  }

  return {
    ok: false,
    data: null,
    model: primaryModel,
    latencyMs: Date.now() - started,
    error: lastErr,
  };
}
