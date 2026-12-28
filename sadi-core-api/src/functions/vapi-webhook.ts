import { createClient } from "../lib/runtimeCompat.ts";
import {
  classifyCallVoicemail,
  corsHeaders,
  extractUserUtterancesFromVapiMessage,
  isVapiStatusVoicemailEvent,
  jsonResponse,
  matchColombianVoicemailPhrase,
} from "./_shared/voicemailClassifier.ts";
import { dispatchOpenVoxSmsWithFailover } from "./_shared/openvoxSms.ts";
import { classifyAttendanceResponse } from "./_shared/attendanceClassifier.ts";
import {
  calculateAgeDetails,
  evaluatePatientRes3280Plan,
  resolveCursoVidaFromAge,
} from "./_shared/res3280Catalog.ts";
import {
  bookRes3280Appointment,
  loadPatientRes3280Memory,
  recordRes3280Cancellation,
  savePatientRes3280Memory,
  scheduleNextRes3280FollowupSlot,
} from "./_shared/res3280Memory.ts";
import {
  generateTraceId,
  isAllowedVapiControlUrl,
  timingSafeEqualString,
} from "../security/securityMiddleware.ts";
import { enqueuePostEventQaJob } from "../ops/coordinator/coordinatorWorker.ts";
import { getActivePromptVersion } from "../ops/coordinator/promptRegistry.ts";

async function terminateVapiCallImmediately(controlUrl: string) {
  // TEL-001: Protección SSRF estricta — solo dominios oficiales https://*.vapi.ai
  if (!isAllowedVapiControlUrl(controlUrl)) {
    console.warn("[security.ssrf_blocked] controlUrl rechazado:", String(controlUrl).slice(0, 120));
    return false;
  }
  try {
    const res = await fetch(controlUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "end-call" }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendOpenVoxFallbackSms(params: {
  supabaseAdmin: ReturnType<typeof createClient>;
  callId: string;
  patientId?: string | null;
  hospitalId?: string | null;
  phoneNumber?: string | null;
  motivo?: string | null;
}): Promise<boolean> {
  if (!params.patientId || !params.phoneNumber || params.phoneNumber === "desconocido") return false;

  const { data: pat } = await params.supabaseAdmin
    .from("patients")
    .select("name, sms_opt_in")
    .eq("patient_id", params.patientId)
    .maybeSingle();

  if (pat?.sms_opt_in === false) return false;
  const firstName = String(pat?.name || "Paciente").split(" ")[0];
  const activeSmsTpl = await getActivePromptVersion("sms_res3280_fallback").catch(() => null);
  const rawTpl = activeSmsTpl?.content || "Hola {nombre}, intentamos comunicarnos desde {hospital} para coordinar tu cita medica de {motivo}. Responde SI para agendar.";
  const body = rawTpl
    .replaceAll("{nombre}", firstName)
    .replaceAll("{hospital}", "tu IPS SADI")
    .replaceAll("{motivo}", String(params.motivo || "control preventivo"));

  const gw = await dispatchOpenVoxSmsWithFailover({
    supabaseAdmin: params.supabaseAdmin,
    phoneNumber: params.phoneNumber,
    message: body,
    idempotencyKey: `vapi-fallback-${params.callId}-${params.patientId}`,
    patientId: params.patientId,
    hospitalId: params.hospitalId || null,
  });

  enqueuePostEventQaJob({
    jobType: "sms_qa",
    channel: "sms",
    dedupeKey: `sms_fallback:${params.callId}`,
    payload: {
      refId: `fallback-${params.callId}`,
      hospitalId: params.hospitalId || null,
      isFallback: true,
      messageText: body,
      sent: gw.ok ? 1 : 0,
      failed: gw.ok ? 0 : 1,
    },
  });
  return gw.ok;
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders(req) });
  if (req.method !== "POST") return jsonResponse(req, 405, { error: "Method not allowed" });

  try {
    // TEL-001: Fail-closed obligatorio con comparación en tiempo constante (timingSafeEqual)
    const expectedSecret = (Deno.env.get("VAPI_WEBHOOK_SECRET") || "").trim();
    if (!expectedSecret) {
      console.error("[security.webhook_misconfigured] VAPI_WEBHOOK_SECRET no configurado en el entorno.");
      return jsonResponse(req, 503, { ok: false, error: "Webhook no configurado correctamente." });
    }
    const provided = (
      req.headers.get("x-vapi-secret") ||
      req.headers.get("x-sadi-webhook-secret") ||
      ""
    ).trim();
    if (!provided || !timingSafeEqualString(provided, expectedSecret)) {
      return jsonResponse(req, 401, { ok: false, error: "Autenticación de webhook inválida." });
    }

    const supabaseAdmin = createClient();

    const rawBody = (await req.json().catch(() => ({}))) as Record<string, any>;
    const msg = rawBody?.message ? rawBody.message : rawBody;
    const msgType = String(msg?.type || rawBody?.phase || "unknown");

    // -------------------------------------------------------------------------
    // CASO A: Evento Pre-Answer SIP 183 / Ring Timeout enviado por Asterisk ARI + OpenVox
    // Ocurre ANTES del SIP 200 OK -> Cero cobro del carrier y cero cobro a la IPS
    // -------------------------------------------------------------------------
    if (rawBody?.phase === "pre_answer_sip_183" || rawBody?.phase === "ring_timeout_before_200ok") {
      const phase = String(rawBody.phase);
      const classification = classifyCallVoicemail({
        phase,
        endedReason: rawBody.reason || phase,
        transcript: rawBody.transcript || "",
      });

      const sessionPayload = {
        vapi_call_id: rawBody.callId || `ari-${Date.now()}`,
        patient_id: rawBody.patientId || null,
        doctor_id: rawBody.doctorId || null,
        hospital_id: rawBody.hospitalId || null,
        telefono_llamado: String(rawBody.phoneNumber || "desconocido"),
        motivo_llamada: String(rawBody.motivoLlamada || "Demanda Inducida Res. 3280"),
        estado_llamada: "cancelada_pre_cobro",
        duracion_segundos: 0,
        deteccion_buzon: true,
        capa_deteccion: classification.capa,
        cobro_carrier_evitado: true,
        sip_codigo_respuesta: Number(rawBody.sipCode || 183),
        motivo_corte: String(rawBody.reason || classification.reason || phase),
        confianza_amd: rawBody.confidence != null ? Number(rawBody.confidence) : 0.96,
        facturable_ips: false,
        costo_sadi_cop: 0,
        slot_tanda: rawBody.slotTanda || null,
        transcripcion_completa: rawBody.transcript || null,
        resumen_ia: `Llamada cancelada antes de 200 OK (${classification.capa}). Cobro del carrier evitado ($0 COP).`,
        updated_at: new Date().toISOString(),
      };

      let fallbackSmsSent = false;
      if (rawBody.exhaustedTandas === true && sessionPayload.patient_id) {
        fallbackSmsSent = await sendOpenVoxFallbackSms({
          supabaseAdmin,
          callId: String(sessionPayload.vapi_call_id),
          patientId: sessionPayload.patient_id,
          hospitalId: sessionPayload.hospital_id,
          phoneNumber: sessionPayload.telefono_llamado,
          motivo: sessionPayload.motivo_llamada,
        });
      }

      const finalSessionPayload = {
        ...sessionPayload,
        fallback_sms_enviado: fallbackSmsSent,
      };

      if (finalSessionPayload.patient_id) {
        await Promise.resolve(
          supabaseAdmin
            .from("vapi_agent_sessions")
            .upsert(finalSessionPayload as any, { onConflict: "vapi_call_id" }),
        ).catch(() => null);

        await Promise.resolve(
          supabaseAdmin
            .from("ai_contact_evidence")
            .insert({
              patient_id: finalSessionPayload.patient_id,
              canal: "call_ia",
              motivo_contacto: "recordatorio_demanda_3280",
              telefono_destino: finalSessionPayload.telefono_llamado,
              duracion_segundos: 0,
              transcripcion_dialogo: rawBody.transcript ? [{ role: "carrier_early_media", text: rawBody.transcript }] : [],
              resumen_clinico_ia: finalSessionPayload.resumen_ia,
              resultado_contacto: "cancelada_pre_cobro",
              deteccion_buzon: true,
              capa_deteccion: classification.capa,
              cobro_carrier_evitado: true,
              sip_codigo_respuesta: finalSessionPayload.sip_codigo_respuesta,
              facturable_ips: false,
            } as any),
        ).catch(() => null);
      }

      return jsonResponse(req, 200, {
        ok: true,
        handled: phase,
        carrierBilled: false,
        facturableIps: false,
        fallbackSmsSent,
        action: rawBody.exhaustedTandas ? "caso_aislado_humano" : "requeue_next_tanda",
      });
    }

    // -------------------------------------------------------------------------
    // CASO B0: Herramientas Server-Side en vivo de Vapi (tool-calls / function-call)
    // - registrar_estado_procedimientos_3280: guarda Sí/No en PostgreSQL SADI + VPS
    // - agendar_cita_res3280: agenda cita real con doctor asignado en public.appointments + VPS
    // - cancelar_o_rechazar_cita_3280: registra opción 3 (cancelar) o 2 (no desea cita)
    // -------------------------------------------------------------------------
    if (msgType === "tool-calls" || msgType === "function-call") {
      const callObj = msg?.call || rawBody?.call || {};
      const callId = String(callObj?.id || "");
      const metadata = (callObj?.metadata || msg?.metadata || {}) as Record<string, any>;

      // Resolver contexto clínico real del paciente desde BD (para garantizar 100% precisión)
      let patRow: Record<string, any> | null = null;
      if (metadata?.patientId) {
        const { data } = await supabaseAdmin
          .from("patients")
          .select("patient_id, hospital_id, doctor_id, name, document, sex, birthdate, curso_vida, phone")
          .eq("patient_id", metadata.patientId)
          .maybeSingle();
        patRow = (data as Record<string, any> | null) || null;
      }
      if (!patRow && callObj?.customer?.number) {
        const last10 = String(callObj.customer.number).replace(/\D/g, "").slice(-10);
        if (last10.length === 10) {
          const { data } = await supabaseAdmin
            .from("patients")
            .select("patient_id, hospital_id, doctor_id, name, document, sex, birthdate, curso_vida, phone")
            .ilike("phone", `%${last10}%`)
            .limit(1)
            .maybeSingle();
          patRow = (data as Record<string, any> | null) || null;
        }
      }

      const resolvedPatientId = String(patRow?.patient_id || metadata?.patientId || "").trim() || null;
      const resolvedHospitalId = String(patRow?.hospital_id || metadata?.hospitalId || "").trim() || null;
      const resolvedDoctorId = String(patRow?.doctor_id || metadata?.doctorId || "").trim() || null;
      const resolvedDoc = String(patRow?.document || metadata?.patientDocument || "").trim() || null;
      const resolvedName = String(patRow?.name || callObj?.customer?.name || "Paciente").trim();

      let hospitalName = String(metadata?.hospitalName || "EPS SADI Salud").trim();
      if (resolvedHospitalId && hospitalName === "EPS SADI Salud") {
        const { data: hRow } = await supabaseAdmin
          .from("hospitals")
          .select("name")
          .eq("hospital_id", resolvedHospitalId)
          .maybeSingle();
        if (hRow?.name) hospitalName = String(hRow.name);
      }

      const ageInfo = calculateAgeDetails(patRow?.birthdate || metadata?.birthdate || null);
      const cursoVida = resolveCursoVidaFromAge(ageInfo.ageYears, patRow?.curso_vida || metadata?.cursoVida);
      const effectiveAge = ageInfo.ageYears ?? (cursoVida === "juventud" ? 24 : 30);

      const rawToolList: Array<{ id: string; name: string; args: Record<string, any> }> = [];
      if (Array.isArray(msg?.toolCallList) && msg.toolCallList.length > 0) {
        for (const tc of msg.toolCallList) {
          const fnName = String(tc?.function?.name || tc?.name || "").trim();
          let fnArgs: Record<string, any> = {};
          const rawA = tc?.function?.arguments ?? tc?.arguments ?? {};
          if (typeof rawA === "string") {
            try { fnArgs = JSON.parse(rawA); } catch { fnArgs = {}; }
          } else if (rawA && typeof rawA === "object") {
            fnArgs = rawA;
          }
          rawToolList.push({ id: String(tc?.id || `tc-${Date.now()}`), name: fnName, args: fnArgs });
        }
      } else if (msg?.functionCall?.name) {
        const rawA = msg.functionCall.parameters || msg.functionCall.arguments || {};
        rawToolList.push({
          id: `fc-${Date.now()}`,
          name: String(msg.functionCall.name),
          args: typeof rawA === "string" ? (() => { try { return JSON.parse(rawA); } catch { return {}; } })() : rawA,
        });
      }

      const results: Array<{ name: string; toolCallId: string; result: string }> = [];

      for (const tc of rawToolList) {
        if (tc.name === "registrar_estado_procedimientos_3280") {
          const items = Array.isArray(tc.args?.items) ? tc.args.items : [];
          const saveRes = await savePatientRes3280Memory(supabaseAdmin, {
            patientId: resolvedPatientId,
            hospitalId: resolvedHospitalId,
            patientDocument: resolvedDoc,
            cursoVida,
            effectiveAge,
            sourceCallId: callId || null,
            items,
          });
          const updatedMemory = await loadPatientRes3280Memory(supabaseAdmin, {
            patientId: resolvedPatientId,
            patientDocument: resolvedDoc,
          });
          const planAfter = evaluatePatientRes3280Plan({
            birthdate: patRow?.birthdate || metadata?.birthdate,
            sex: patRow?.sex || metadata?.sex,
            cursoVida,
            memoryRows: updatedMemory,
          });
          const pendingList = planAfter.pendingMandatory.map((p) => ({
            code: p.code,
            name: p.spokenName,
            frequency: p.frequencyLabel,
          }));
          // Asignar automáticamente un puesto futuro en el Cronograma para el siguiente procedimiento Res. 3280
          const autoFollowup = await scheduleNextRes3280FollowupSlot(supabaseAdmin, {
            patientId: resolvedPatientId,
            patientDocument: resolvedDoc,
            hospitalId: resolvedHospitalId,
            patientDoctorId: resolvedDoctorId,
            cursoVida,
            planAfter,
            sourceCallId: callId || null,
          });
          results.push({
            name: tc.name,
            toolCallId: tc.id,
            result: JSON.stringify({
              ok: true,
              guardadosBd: saveRes.savedDb,
              guardadosVps: saveRes.savedVps,
              pendientesRestantes: pendingList,
              siguientePuestoFuturo: autoFollowup.scheduled && autoFollowup.followup
                ? {
                  procedureCode: autoFollowup.followup.procedure_code,
                  procedureName: autoFollowup.followup.procedure_name,
                  cups: autoFollowup.followup.cups,
                  scheduledDate: autoFollowup.followup.scheduled_date,
                  slotHora: autoFollowup.followup.slot_hora,
                  dateSpoken: autoFollowup.followup.dateSpoken,
                  doctorName: autoFollowup.followup.doctor_name,
                  reason: autoFollowup.followup.reason,
                }
                : null,
              instruccion: pendingList.length > 0
                ? "PROHIBIDO repetir o enumerar los procedimientos pendientes como relleno. Diga directamente y en español exacto: 'Para continuar, por favor indíqueme si desea agendar una cita para alguno de esos temas que tiene pendiente.' SOLO si el paciente pregunta cuáles eran, menciónelos en español natural fluido sin números ni otros idiomas. Luego, cuando elija cuál tema desea, haga la pregunta de agendamiento con opción de teclado: '¿Desea asignar una cita con uno de nuestros profesionales? Marque 1 para Sí, 2 para No, o 3 para cancelar.'"
                : autoFollowup.scheduled && autoFollowup.followup
                  ? `El paciente ya cumplió todos los procedimientos obligatorios vigentes de su etapa. Felicítelo en español, indíquele que quedó reservado un puesto futuro de renovación para ${autoFollowup.followup.spokenProcedure} el ${autoFollowup.followup.dateSpoken}, despídase en español y ejecute endCall sin decir palabras en inglés.`
                  : "El paciente ya cumplió todos los procedimientos obligatorios vigentes de su etapa. Felicítelo brevemente en español, despídase educadamente y ejecute endCall sin decir palabras en inglés.",
            }),
          });
          continue;
        }

        if (tc.name === "agendar_cita_res3280") {
          if (!resolvedPatientId) {
            results.push({
              name: tc.name,
              toolCallId: tc.id,
              result: JSON.stringify({
                ok: false,
                error: "No se pudo identificar el patient_id en base de datos para crear la cita.",
              }),
            });
            continue;
          }
          const procArg = String(
            tc.args?.procedure_code ||
              tc.args?.procedure_name ||
              tc.args?.procedimiento ||
              "Valoración Integral Resolución 3280",
          ).trim();
          const bookRes = await bookRes3280Appointment(supabaseAdmin, {
            patientId: resolvedPatientId,
            hospitalId: resolvedHospitalId,
            hospitalName,
            patientDocument: resolvedDoc,
            patientName: resolvedName,
            patientDoctorId: resolvedDoctorId,
            cursoVida,
            effectiveAge,
            procedureCodeOrName: procArg,
            preferredDoctor: tc.args?.preferred_doctor || tc.args?.doctor_id || null,
            preferredPeriod: tc.args?.preferred_period || null,
            sourceCallId: callId || null,
          });
          // Tras agendar este procedimiento, asignar puesto en un día futuro para OTRO procedimiento de su ciclo de vida
          let nextFollowupSummary: Record<string, unknown> | null = null;
          let followupSpokenNote = "";
          if (bookRes.ok) {
            const memAfterBook = await loadPatientRes3280Memory(supabaseAdmin, {
              patientId: resolvedPatientId,
              patientDocument: resolvedDoc,
            });
            const planAfterBook = evaluatePatientRes3280Plan({
              birthdate: patRow?.birthdate || metadata?.birthdate,
              sex: patRow?.sex || metadata?.sex,
              cursoVida,
              memoryRows: memAfterBook,
            });
            const anchorIso = bookRes.startAt
              ? new Date(new Date(String(bookRes.startAt)).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10)
              : null;
            const fupRes = await scheduleNextRes3280FollowupSlot(supabaseAdmin, {
              patientId: resolvedPatientId,
              patientDocument: resolvedDoc,
              hospitalId: resolvedHospitalId,
              patientDoctorId: resolvedDoctorId,
              cursoVida,
              planAfter: planAfterBook,
              excludeProcedureCode: procArg,
              anchorDateIso: anchorIso,
              workdaysOffset: 5,
              sourceCallId: callId || null,
            });
            if (fupRes.scheduled && fupRes.followup) {
              nextFollowupSummary = {
                procedureCode: fupRes.followup.procedure_code,
                procedureName: fupRes.followup.procedure_name,
                cups: fupRes.followup.cups,
                scheduledDate: fupRes.followup.scheduled_date,
                slotHora: fupRes.followup.slot_hora,
                dateSpoken: fupRes.followup.dateSpoken,
                doctorName: fupRes.followup.doctor_name,
                reason: fupRes.followup.reason,
              };
              followupSpokenNote = ` Además, le hemos reservado un puesto de seguimiento el ${fupRes.followup.dateSpoken} para coordinar su siguiente atención preventiva: ${fupRes.followup.spokenProcedure}.`;
            }
          }
          results.push({
            name: tc.name,
            toolCallId: tc.id,
            result: JSON.stringify({
              ...bookRes,
              spokenConfirmation: bookRes.ok && bookRes.spokenConfirmation
                ? `${bookRes.spokenConfirmation}${followupSpokenNote}`
                : bookRes.spokenConfirmation,
              siguientePuestoFuturo: nextFollowupSummary,
              instruccion: "Lea en español de Colombia claro y pausado la confirmación de la cita (fecha, hora, enfermero o enfermera responsable y E P S Sádi Salud), repita brevemente el día y la hora, diga 'Muchas gracias por su tiempo, que tenga un excelente día.' y ejecute endCall inmediatamente sin pronunciar ninguna palabra en inglés.",
            }),
          });
          continue;
        }

        if (tc.name === "cancelar_o_rechazar_cita_3280") {
          const reason = String(tc.args?.reason || "presiono_3_cancelar").trim();
          const notes = tc.args?.notes ? String(tc.args.notes).trim() : null;
          await recordRes3280Cancellation(supabaseAdmin, {
            patientId: resolvedPatientId,
            patientDocument: resolvedDoc,
            hospitalId: resolvedHospitalId,
            sourceCallId: callId || null,
            reason,
            notes,
          });
          results.push({
            name: tc.name,
            toolCallId: tc.id,
            result: JSON.stringify({
              ok: true,
              status: reason,
              instruccion: "Despídase de forma breve y cordial 100% en español ('Muchas gracias por su tiempo, que tenga un excelente día.') y ejecute endCall inmediatamente sin pronunciar ninguna palabra en inglés.",
            }),
          });
          continue;
        }

        results.push({
          name: tc.name,
          toolCallId: tc.id,
          result: JSON.stringify({ ok: false, error: `Herramienta desconocida: ${tc.name}` }),
        });
      }

      return jsonResponse(req, 200, { results });
    }

    // -------------------------------------------------------------------------
    // CASO B: Detección en vivo de Buzón de Voz (status-update, transcript
    // parcial/final, conversation-update, speech-update, voicemail-detected)
    // Corta la llamada de inmediato vía controlUrl y evita cobro/facturación.
    // -------------------------------------------------------------------------
    if (
      msgType === "transcript" ||
      msgType === "conversation-update" ||
      msgType === "status-update" ||
      msgType === "speech-update" ||
      msgType.includes("voicemail")
    ) {
      const controlUrl = msg?.call?.monitor?.controlUrl || rawBody?.call?.monitor?.controlUrl;
      const liveCallId = msg?.call?.id || rawBody?.call?.id || null;

      let matchedReason: string | null = isVapiStatusVoicemailEvent(msg);
      if (!matchedReason) {
        const utterances = extractUserUtterancesFromVapiMessage(msg);
        for (const text of utterances) {
          const hit = matchColombianVoicemailPhrase(text);
          if (hit) {
            matchedReason = `transcript:${hit}`;
            break;
          }
        }
      }

      if (matchedReason && controlUrl) {
        const terminated = await terminateVapiCallImmediately(String(controlUrl));
        if (liveCallId) {
          await Promise.resolve(
            supabaseAdmin
              .from("vapi_agent_sessions")
              .update({
                estado_llamada: "buzon_cortado",
                deteccion_buzon: true,
                capa_deteccion: "vapi_amd_live_webhook",
                motivo_corte: matchedReason,
                facturable_ips: false,
                costo_sadi_cop: 0,
                updated_at: new Date().toISOString(),
              } as any)
              .eq("vapi_call_id", String(liveCallId)),
          ).catch(() => null);
        }
        return jsonResponse(req, 200, {
          ok: true,
          action: "live_voicemail_hangup",
          eventType: msgType,
          matchedPhrase: matchedReason,
          terminated,
        });
      }
      return jsonResponse(req, 200, { ok: true, ignored: true });
    }

    // -------------------------------------------------------------------------
    // CASO C: Reporte definitivo de Vapi (end-of-call-report)
    // -------------------------------------------------------------------------
    if (msgType === "end-of-call-report") {
      const callObj = msg?.call || rawBody?.call || {};
      const callId = callObj?.id || null;
      const metadata = callObj?.metadata || msg?.metadata || {};
      const endedReason = String(msg?.endedReason || callObj?.endedReason || "");
      const transcript = String(msg?.transcript || msg?.artifact?.transcript || "");
      const summary = String(msg?.summary || msg?.analysis?.summary || "");
      const rawDuration = Math.max(0, Math.round(Number(msg?.durationSeconds || callObj?.durationSeconds || 0)));

      const classification = classifyCallVoicemail({
        endedReason,
        transcript,
      });

      const hasUserTurn = /\buser\s*:/i.test(transcript);
      const isSipTrunkFailure =
        !hasUserTurn &&
        rawDuration === 0 &&
        /(sip-outbound-call-failed-to-connect|failed-to-connect|sip-503|503-service-unavailable|sip-408|408-request-timeout|error-get-transport|error-sip-register|error-providerfault)/i.test(endedReason);
      const isSilentNoAnswer =
        !classification.isVoicemail &&
        !isSipTrunkFailure &&
        /silence-timed-out/i.test(endedReason) &&
        !hasUserTurn;

      // Fallo puro de transporte SIP antes de establecer timbre con el paciente:
      // marcar como 'fallida' ($0 COP), NO como 'no_contesta' y NO escalar falsamente a enfermería.
      if (isSipTrunkFailure) {
        if (callId) {
          await Promise.resolve(
            supabaseAdmin
              .from("vapi_agent_sessions")
              .update({
                estado_llamada: "fallida",
                duracion_segundos: 0,
                deteccion_buzon: false,
                capa_deteccion: "none",
                cobro_carrier_evitado: true,
                sip_codigo_respuesta: /503/i.test(endedReason) ? 503 : /408/i.test(endedReason) ? 408 : 502,
                motivo_corte: endedReason || "sip-outbound-call-failed-to-connect",
                facturable_ips: false,
                costo_sadi_cop: 0,
                resumen_ia: "Fallo de troncal SIP antes de timbrar al paciente (se aplica failover automático).",
                updated_at: new Date().toISOString(),
              } as any)
              .eq("vapi_call_id", callId),
          ).catch(() => null);
        }
        return jsonResponse(req, 200, {
          ok: true,
          callId,
          isSipTrunkFailure: true,
          facturableIps: false,
          costoSadiCop: 0,
        });
      }

      const billableDuration = classification.isVoicemail || isSilentNoAnswer ? 0 : rawDuration;
      const costoCalculado = classification.isVoicemail || isSilentNoAnswer ? 0 : billableDuration * 12;

      const updateFields: Record<string, unknown> = {
        estado_llamada: classification.isVoicemail
          ? "buzon_cortado"
          : isSilentNoAnswer
            ? "no_contesta"
            : "completada",
        duracion_segundos: billableDuration,
        transcripcion_completa: transcript || null,
        resumen_ia:
          summary ||
          (classification.isVoicemail
            ? "Contestador/buzón de voz detectado y cortado sin facturación."
            : isSilentNoAnswer
              ? "Línea en silencio sin respuesta del paciente (silence-timed-out); reencolada para reintento."
              : null),
        deteccion_buzon: classification.isVoicemail,
        capa_deteccion: classification.isVoicemail ? classification.capa : (isSilentNoAnswer ? "none" : "dtmf_human"),
        cobro_carrier_evitado: false,
        sip_codigo_respuesta: isSilentNoAnswer ? 480 : 200,
        motivo_corte: classification.isVoicemail
          ? (classification.reason || endedReason)
          : isSilentNoAnswer
            ? "silence-timed-out-no-response"
            : endedReason || "completed",
        facturable_ips: !classification.isVoicemail && !isSilentNoAnswer && billableDuration > 0,
        costo_sadi_cop: costoCalculado,
        updated_at: new Date().toISOString(),
      };

      let fallbackSmsSent = false;
      if (
        classification.isVoicemail &&
        (metadata?.exhaustedTandas === true || rawBody?.exhaustedTandas === true) &&
        metadata?.patientId
      ) {
        fallbackSmsSent = await sendOpenVoxFallbackSms({
          supabaseAdmin,
          callId: String(callId || `vapi-${Date.now()}`),
          patientId: metadata.patientId,
          hospitalId: metadata.hospitalId || null,
          phoneNumber: String(callObj?.customer?.number || ""),
          motivo: String(metadata.motivoLlamada || "Demanda Inducida Res. 3280"),
        });
      }

      updateFields.fallback_sms_enviado = fallbackSmsSent;

      const isSuccessCall = !classification.isVoicemail && !isSilentNoAnswer && billableDuration > 0 &&
        !/(did-not-answer|busy|failed|error|rejected)/i.test(endedReason);

      if (callId || metadata?.patientId) {
        await Promise.resolve(
          supabaseAdmin.rpc("record_call_lifecycle_outcome", {
            p_hospital_id: metadata?.hospitalId || null,
            p_patient_id: metadata?.patientId || null,
            p_doctor_id: metadata?.doctorId || null,
            p_vapi_call_id: callId || `vapi-${Date.now()}`,
            p_phone: String(callObj?.customer?.number || "desconocido"),
            p_motivo: String(metadata?.motivoLlamada || "Demanda Inducida Res. 3280"),
            p_duracion_segundos: billableDuration,
            p_outcome: isSuccessCall ? "success" : "failed",
            p_ended_reason: String(updateFields.motivo_corte || endedReason || ""),
            p_transcript: transcript || null,
            p_summary: String(updateFields.resumen_ia || ""),
            p_slot_tanda: metadata?.slotTanda || null,
          }),
        ).catch(() => null);
      }

      if (metadata?.patientId) {
        await Promise.resolve(
          supabaseAdmin
            .from("ai_contact_evidence")
            .insert({
              patient_id: metadata.patientId,
              canal: "call_ia",
              motivo_contacto: String(metadata?.motivoLlamada || "Demanda Inducida Res. 3280"),
              telefono_destino: String(callObj?.customer?.number || "desconocido"),
              duracion_segundos: billableDuration,
              transcripcion_dialogo: transcript ? [{ role: "transcript", text: transcript }] : [],
              resumen_clinico_ia: String(updateFields.resumen_ia || "Contacto telefónico procesado"),
              resultado_contacto: isSuccessCall ? "contactado_exitoso" : (classification.isVoicemail ? "buzon_cortado_sin_cobro" : "no_contesta"),
              deteccion_buzon: classification.isVoicemail,
              capa_deteccion: updateFields.capa_deteccion,
              cobro_carrier_evitado: false,
              sip_codigo_respuesta: isSuccessCall ? 200 : 480,
              facturable_ips: Boolean(isSuccessCall),
            } as any),
        ).catch(() => null);
      }

      // Auditoría post-llamada 100% asíncrona (cero interferencia en vivo)
      if (callId) {
        enqueuePostEventQaJob({
          jobType: "call_qa",
          channel: "call_ia",
          dedupeKey: `call_qa:${callId}`,
          priority: 25,
          payload: {
            vapiCallId: callId,
            hospitalId: metadata?.hospitalId || null,
            patientId: metadata?.patientId || null,
            motivoLlamada: String(metadata?.motivoLlamada || ""),
            estado: String(updateFields.estado_llamada || "completada"),
            durationSeconds: rawDuration,
            endedReason: String(updateFields.motivo_corte || endedReason || ""),
            transcript,
          },
        });
      }

      // Escalamiento automático al Panel de Doctores / Enfermería EXCLUSIVO para
      // llamadas NO atendidas de la Resolución 3280 (nunca Campañas ni llamadas manuales)
      const motivoStr = String(metadata?.motivoLlamada || "Demanda Inducida Res. 3280").trim();
      const isCampaignCall =
        Boolean(metadata?.campaignId || metadata?.campaignName) ||
        /^campa[nñ]a\s*:/i.test(motivoStr) ||
        /\bcampa[nñ]a\b/i.test(motivoStr);
      const isManualCallerCall = Boolean(metadata?.sadiManualCaller || metadata?.mode === "manual_nurse_caller");

      if (!isSuccessCall && metadata?.patientId && !isCampaignCall && !isManualCallerCall) {
        try {
          const { data: patRow } = await supabaseAdmin
            .from("patients")
            .select("patient_id, hospital_id, doctor_id, name, document, phone, curso_vida")
            .eq("patient_id", metadata.patientId)
            .maybeSingle();

          const hospForEsc = metadata?.hospitalId || (patRow as any)?.hospital_id || null;
          let assignedDocId = metadata?.doctorId || (patRow as any)?.doctor_id || null;
          let assignedDocName: string | null = null;
          let assignedDocRole: string | null = null;

          if (hospForEsc) {
            const { data: staffRows } = await supabaseAdmin
              .from("staff")
              .select("doctor_id, doctor_name, rol, cursos_vida_asignados, is_active")
              .eq("hospital_id", hospForEsc)
              .eq("is_active", true);
            const activeStaff = (staffRows || []).filter((s: any) => s?.doctor_id && s?.doctor_name);
            const direct = assignedDocId ? activeStaff.find((s: any) => String(s.doctor_id) === String(assignedDocId)) : null;
            const cursoKey = String((patRow as any)?.curso_vida || "").toLowerCase();
            const matchByCurso = activeStaff.find((s: any) => {
              const arr = Array.isArray(s.cursos_vida_asignados) ? s.cursos_vida_asignados.map((x: any) => String(x).toLowerCase()) : [];
              return /enferm/i.test(String(s.rol || s.doctor_name || "")) && (arr.includes("todos") || (cursoKey && arr.includes(cursoKey)));
            }) || activeStaff.find((s: any) => {
              const arr = Array.isArray(s.cursos_vida_asignados) ? s.cursos_vida_asignados.map((x: any) => String(x).toLowerCase()) : [];
              return arr.includes("todos") || (cursoKey && arr.includes(cursoKey));
            });
            const chosen = direct || matchByCurso || activeStaff[0] || null;
            if (chosen) {
              assignedDocId = chosen.doctor_id;
              assignedDocName = chosen.doctor_name;
              assignedDocRole = chosen.rol || null;
            }
          }

          const escNow = new Date().toISOString();
          const { data: existingEsc } = await supabaseAdmin
            .from("res3280_unanswered_call_escalations")
            .select("id, attempt_count")
            .eq("patient_id", metadata.patientId)
            .in("status", ["pendiente", "en_llamada"])
            .maybeSingle();

          if ((existingEsc as any)?.id) {
            await supabaseAdmin
              .from("res3280_unanswered_call_escalations")
              .update({
                assigned_doctor_id: assignedDocId,
                assigned_doctor_name: assignedDocName,
                assigned_doctor_role: assignedDocRole,
                vapi_call_id: callId || null,
                motivo_llamada: motivoStr,
                failed_reason: classification.isVoicemail ? "buzon_cortado" : "no_contesta",
                attempt_count: Number((existingEsc as any).attempt_count || 1) + 1,
                last_attempt_at: escNow,
                sent_from_hospital_at: escNow,
                sent_from_hospital_by: "Automático · Resolución 3280",
                updated_at: escNow,
              } as any)
              .eq("id", (existingEsc as any).id);
          } else {
            await supabaseAdmin
              .from("res3280_unanswered_call_escalations")
              .insert({
                hospital_id: hospForEsc,
                patient_id: metadata.patientId,
                patient_name: (patRow as any)?.name || String(callObj?.customer?.name || "Paciente"),
                patient_document: (patRow as any)?.document || null,
                patient_phone: (patRow as any)?.phone || String(callObj?.customer?.number || ""),
                curso_vida: (patRow as any)?.curso_vida || null,
                assigned_doctor_id: assignedDocId,
                assigned_doctor_name: assignedDocName,
                assigned_doctor_role: assignedDocRole,
                vapi_call_id: callId || null,
                source_channel: "call",
                is_resolution_3280: true,
                motivo_llamada: motivoStr,
                failed_reason: classification.isVoicemail ? "buzon_cortado" : "no_contesta",
                attempt_count: 1,
                last_attempt_at: escNow,
                sent_from_hospital_at: escNow,
                sent_from_hospital_by: "Automático · Resolución 3280",
                status: "pendiente",
              } as any);
          }
        } catch {
          // Best-effort: nunca interrumpir respuesta 200 del webhook Vapi
        }
      }

      // Actualizar trazabilidad de respuesta de campaña para llamadas IA
      if (callId) {
        const attendance = isSuccessCall && transcript
          ? classifyAttendanceResponse(transcript, { isTranscript: true })
          : { status: "pendiente" as const, matchedExcerpt: "" };
        const nowIso = new Date().toISOString();
        await Promise.resolve(
          supabaseAdmin
            .from("campaign_channel_traceability")
            .update({
              delivery_status: isSuccessCall ? "delivered" : (classification.isVoicemail ? "voicemail" : "failed"),
              response_status: attendance.status,
              response_raw: attendance.matchedExcerpt || summary || null,
              received_at: isSuccessCall ? nowIso : null,
              responded_at: attendance.status !== "pendiente" ? nowIso : null,
              updated_at: nowIso,
            } as any)
            .eq("channel", "call")
            .eq("external_ref_id", String(callId)),
        ).catch(() => null);
      }

      return jsonResponse(req, 200, {
        ok: true,
        callId,
        isVoicemail: classification.isVoicemail,
        capa: updateFields.capa_deteccion,
        facturableIps: updateFields.facturable_ips,
        costoSadiCop: costoCalculado,
      });
    }

    return jsonResponse(req, 200, { ok: true, receivedType: msgType });
  } catch (e) {
    const traceId = generateTraceId("SADI-WH");
    console.error(`[${traceId}] vapi-webhook error:`, e);
    return jsonResponse(req, 500, {
      ok: false,
      error: `Error interno procesando webhook. Referencia: ${traceId}`,
    });
  }
};
