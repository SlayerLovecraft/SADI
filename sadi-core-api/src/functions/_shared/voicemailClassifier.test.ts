import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyCallVoicemail,
  extractUserUtterancesFromVapiMessage,
  isVapiStatusVoicemailEvent,
  matchColombianVoicemailPhrase,
} from "./voicemailClassifier.ts";
import { evaluatePatientRes3280Plan } from "./res3280Catalog.ts";

test("[AMD-001] Detecta fragmentos de buzón colombiano como 'La numeral' de Claro sin falsos positivos en direcciones", () => {
  assert.ok(matchColombianVoicemailPhrase("La numeral"));
  assert.ok(matchColombianVoicemailPhrase("User: La numeral"));
  assert.ok(matchColombianVoicemailPhrase("Al escuchar el tono deje su mensaje y presione la numeral"));
  assert.ok(matchColombianVoicemailPhrase("El número que usted marcó se encuentra apagado o fuera del área"));
  assert.ok(matchColombianVoicemailPhrase("Su llamada está siendo transferida al buzón de voz"));

  // No debe dar falsos positivos en conversaciones humanas reales ni direcciones
  assert.equal(matchColombianVoicemailPhrase("Sí, habla Leysa Torres"), null);
  assert.equal(matchColombianVoicemailPhrase("Aló, buenas tardes, ¿quién habla?"), null);
  assert.equal(matchColombianVoicemailPhrase("Mi dirección es Calle 5 numeral 26-49"), null);
  assert.equal(matchColombianVoicemailPhrase("No, todavía no me la he hecho"), null);
});

test("[AMD-002] extractUserUtterancesFromVapiMessage extrae turnos de transcript y conversation-update", () => {
  const fromConv = extractUserUtterancesFromVapiMessage({
    type: "conversation-update",
    conversation: [
      { role: "assistant", content: "Hola, buenas tardes" },
      { role: "user", content: "La numeral" },
    ],
  });
  assert.deepEqual(fromConv, ["La numeral"]);

  const fromPartial = extractUserUtterancesFromVapiMessage({
    type: "transcript",
    role: "user",
    transcriptType: "partial",
    transcript: "después del pito",
  });
  assert.deepEqual(fromPartial, ["después del pito"]);
  assert.ok(matchColombianVoicemailPhrase(fromPartial[0]));
});

test("[AMD-003] isVapiStatusVoicemailEvent y classifyCallVoicemail detectan eventos Vapi y PBX AMD", () => {
  assert.ok(isVapiStatusVoicemailEvent({ type: "status-update", status: "voicemail" }));
  assert.ok(isVapiStatusVoicemailEvent({ type: "voicemail-detected" }));
  assert.equal(isVapiStatusVoicemailEvent({ type: "status-update", status: "in-progress" }), null);

  const clsTranscript = classifyCallVoicemail({
    endedReason: "silence-timed-out",
    transcript: "AI: Hola buenas tardes\nUser: La numeral\nAI: ¿Hablo con Leysa?",
  });
  assert.equal(clsTranscript.isVoicemail, true);
  assert.match(String(clsTranscript.reason), /la numeral/);

  const clsPbx = classifyCallVoicemail({
    endedReason: "asterisk-amd-machine",
    transcript: "",
  });
  assert.equal(clsPbx.isVoicemail, true);
  assert.equal(clsPbx.capa, "pbx_amd_pre_bridge");
});

test("[PAI-VOICE-001] Llamadas de voz nunca preguntan por vacunación vigente (gestionado directivamente en PAI 2026)", () => {
  const sampleBirthdates = ["2024-06-01", "2016-05-10", "2011-08-20", "2001-03-15", "1990-07-01", "1955-02-12"];
  for (const bd of sampleBirthdates) {
    const plan = evaluatePatientRes3280Plan({ birthdate: bd, sex: "F" });
    const hasVacQuestion = plan.pendingMandatory.some((p) => p.code.includes("vacunacion"));
    assert.equal(hasVacQuestion, false, `No debe preguntar vacunación por voz para birthdate=${bd}`);
  }
});
