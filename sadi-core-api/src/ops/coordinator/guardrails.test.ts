import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLineDiffSummary,
  clampHardMaxCallDuration,
  estimateSmsSegments,
  evaluateAutoRollbackDecision,
  validateScriptGuardrails,
} from "./guardrails.ts";
import { extractGeminiJsonText } from "./llmClient.ts";

test("[COORD-001] clampHardMaxCallDuration impone tope duro infranqueable de 240 segundos", () => {
  assert.equal(clampHardMaxCallDuration(240), 240);
  assert.equal(clampHardMaxCallDuration(300), 240);
  assert.equal(clampHardMaxCallDuration(9999), 240);
  assert.equal(clampHardMaxCallDuration(null), 240);
  assert.equal(clampHardMaxCallDuration(180), 180);
  assert.equal(clampHardMaxCallDuration(120), 120);
  assert.equal(clampHardMaxCallDuration(10), 60);
});

test("[COORD-002] validateScriptGuardrails rechaza idioma extranjero, Resolución 3280 y falta de endCall", () => {
  const badForeign = validateScriptGuardrails({
    scope: "voice_res3280",
    content: "Hola, dime Hold on mientras verifico tu Resolución 3280 y luego cuelga.",
  });
  assert.equal(badForeign.ok, false);
  assert.ok(badForeign.errors.some((e) => /Resolución 3280/i.test(e)));
  assert.ok(badForeign.errors.some((e) => /Hold on/i.test(e)));
  assert.ok(badForeign.errors.some((e) => /endCall/i.test(e)));

  const goodVoice = validateScriptGuardrails({
    scope: "voice_res3280",
    content:
      "- Sé breve y directo en español de Colombia. Meta <= 65 segundos y máximo absoluto 240 segundos.\n- PROHIBIDO decir 'Hold on' o 'Resolución 3280'.\n- Despídete cordialmente y ejecuta endCall de inmediato.",
  });
  assert.equal(goodVoice.ok, true, `Errores inesperados: ${goodVoice.errors.join("; ")}`);
});

test("[COORD-003] validateScriptGuardrails rechaza borradores que alargan el guión de voz o emiten diagnósticos", () => {
  const base = "- Sé breve en español y ejecuta endCall al terminar la confirmación.";
  const bloated = `${base}\n${"Agregando discurso innecesario largo que extiende la llamada. ".repeat(12)}`;
  const resBloat = validateScriptGuardrails({
    scope: "voice_campaign",
    content: bloated,
    previousContent: base,
  });
  assert.equal(resBloat.ok, false);
  assert.ok(resBloat.errors.some((e) => /alarga el guión/i.test(e)));

  const unsafeClinical = validateScriptGuardrails({
    scope: "voice_res3280",
    content: "Tome dosis de 500 mg de ibuprofeno y ejecute endCall.",
  });
  assert.equal(unsafeClinical.ok, false);
  assert.ok(unsafeClinical.errors.some((e) => /formulación|medicamentos/i.test(e)));
});

test("[COORD-004] validateScriptGuardrails valida SMS <= 160 chars, segmentos GSM-7 y placeholders", () => {
  const longSms = validateScriptGuardrails({
    scope: "sms_campaign_default",
    content: `Hola {nombre}, te invitamos a {campana} ${"con mucho texto adicional ".repeat(8)}`,
  });
  assert.equal(longSms.ok, false);
  assert.ok(longSms.errors.some((e) => /160 caracteres/i.test(e)));

  const missingPh = validateScriptGuardrails({
    scope: "sms_campaign_default",
    content: "Hola paciente, te esperamos manana en la sede central para tu control medico.",
  });
  assert.equal(missingPh.ok, false);
  assert.ok(missingPh.errors.some((e) => /\{nombre\}/.test(e)));

  const cleanSms = validateScriptGuardrails({
    scope: "sms_campaign_default",
    content: 'Hola {nombre}, te invitamos a "{campana}" el {fecha} en {sede}. Responde SI para confirmar.',
  });
  assert.equal(cleanSms.ok, true);
  assert.equal(estimateSmsSegments(cleanSms.charLength ? 'Hola {nombre}, responde SI.' : '').segments, 1);
});

test("[COORD-005] evaluateAutoRollbackDecision revierte automáticamente si duración sube >15% o éxito cae >15 pts", () => {
  const regressDur = evaluateAutoRollbackDecision({
    activeVersion: { sample_count: 6, avg_duration_sec: 92, success_rate: 80, avg_qa_score: 85 },
    previousVersion: { sample_count: 10, avg_duration_sec: 70, success_rate: 80, avg_qa_score: 86 },
    maxDurationRegressionPct: 15,
    maxSuccessDropPct: 15,
  });
  assert.equal(regressDur.shouldRollback, true);
  assert.match(String(regressDur.reason), /Regresión de duración/);

  const regressSuccess = evaluateAutoRollbackDecision({
    activeVersion: { sample_count: 6, avg_duration_sec: 60, success_rate: 55, avg_qa_score: 80 },
    previousVersion: { sample_count: 10, avg_duration_sec: 70, success_rate: 78, avg_qa_score: 82 },
    maxDurationRegressionPct: 15,
    maxSuccessDropPct: 15,
  });
  assert.equal(regressSuccess.shouldRollback, true);
  assert.match(String(regressSuccess.reason), /Caída de efectividad/);

  const healthy = evaluateAutoRollbackDecision({
    activeVersion: { sample_count: 8, avg_duration_sec: 58, success_rate: 84, avg_qa_score: 92 },
    previousVersion: { sample_count: 10, avg_duration_sec: 72, success_rate: 80, avg_qa_score: 85 },
    maxDurationRegressionPct: 15,
    maxSuccessDropPct: 15,
  });
  assert.equal(healthy.shouldRollback, false);

  const diff = buildLineDiffSummary("Linea A\nLinea B", "Linea A\nLinea C");
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
});

test("[COORD-006] extractGeminiJsonText ignora bloques thought de Gemini 3.x y limpia cercas markdown", () => {
  const payload = {
    candidates: [
      {
        content: {
          parts: [
            { thought: true, text: "Analizando brevedad de la llamada paso a paso..." },
            { thought: false, text: '```json\n{"qualityScore": 94, "summary": "OK"}\n```' },
          ],
        },
      },
    ],
  };
  const extracted = extractGeminiJsonText(payload);
  const parsed = JSON.parse(extracted);
  assert.equal(parsed.qualityScore, 94);
  assert.equal(parsed.summary, "OK");
});
