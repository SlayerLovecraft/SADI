import React, { useEffect, useState } from 'react';
import {
  Mail,
  MessageSquare,
  Save,
  Send,
  Shield,
  Sliders,
} from 'lucide-react';
import { opsNocService } from '@/services/opsNocService';

export default function OpsAutomationPanel({ data, canOperate, onRefresh, notify }) {
  const [form, setForm] = useState({
    anti_voicemail_enabled: true,
    early_media_pre_answer: false,
    pre_answer_ring_timeout_sec: 19,
    sip_cancel_on_183_voicemail: true,
    voicemail_provider: 'vapi',
    backoff_start_seconds: 1.5,
    backoff_frequency_seconds: 2.5,
    backoff_max_retries: 3,
    beep_max_await_seconds: 0,
    voicemail_action: 'hangup_silent',
    auto_requeue_next_tanda: true,
    auto_sms_fallback_exhausted: true,
    ari_gateway_host: '',
  });
  const [saving, setSaving] = useState(false);

  // Pruebas de canal
  const [smsPhone, setSmsPhone] = useState('');
  const [smsPort, setSmsPort] = useState('');
  const [smsBody, setSmsBody] = useState('Prueba técnica SADI NOC · Verificación de salida SMS OpenVox.');
  const [smsTesting, setSmsTesting] = useState(false);
  const [smsResult, setSmsResult] = useState(null);

  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState('SADI NOC · Prueba de conectividad SMTP corporativo');
  const [emailTesting, setEmailTesting] = useState(false);
  const [emailResult, setEmailResult] = useState(null);

  useEffect(() => {
    if (data?.config) {
      setForm({
        anti_voicemail_enabled: Boolean(data.config.anti_voicemail_enabled),
        early_media_pre_answer: Boolean(data.config.early_media_pre_answer),
        pre_answer_ring_timeout_sec: Number(data.config.pre_answer_ring_timeout_sec ?? 19),
        sip_cancel_on_183_voicemail: Boolean(data.config.sip_cancel_on_183_voicemail),
        voicemail_provider: data.config.voicemail_provider || 'vapi',
        backoff_start_seconds: Number(data.config.backoff_start_seconds ?? 1.5),
        backoff_frequency_seconds: Number(data.config.backoff_frequency_seconds ?? 2.5),
        backoff_max_retries: Number(data.config.backoff_max_retries ?? 3),
        beep_max_await_seconds: Number(data.config.beep_max_await_seconds ?? 0),
        voicemail_action: data.config.voicemail_action || 'hangup_silent',
        auto_requeue_next_tanda: Boolean(data.config.auto_requeue_next_tanda),
        auto_sms_fallback_exhausted: Boolean(data.config.auto_sms_fallback_exhausted),
        ari_gateway_host: data.config.ari_gateway_host || '',
      });
    }
  }, [data]);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await opsNocService.updateAutomationConfig(form);
      notify('ok', 'Parámetros internos del motor Res. 3280 guardados y auditados.');
      await onRefresh();
    } catch (err) {
      notify('error', err?.message || 'Error guardando parámetros');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSms = async (e) => {
    e.preventDefault();
    setSmsTesting(true);
    setSmsResult(null);
    try {
      const res = await opsNocService.testSmsChannel({
        phoneNumber: smsPhone,
        message: smsBody,
        port: smsPort ? Number(smsPort) : null,
      });
      setSmsResult(res);
      notify(res.ok ? 'ok' : 'error', res.ok ? `SMS enviado por puerto ${res.result?.winningPort}` : 'Fallo en envío SMS de prueba');
    } catch (err) {
      setSmsResult(err?.payload || { ok: false, error: err?.message });
      notify('error', err?.message || 'Fallo en envío SMS');
    } finally {
      setSmsTesting(false);
    }
  };

  const handleTestEmail = async (e) => {
    e.preventDefault();
    setEmailTesting(true);
    setEmailResult(null);
    try {
      const res = await opsNocService.testEmailChannel({ to: emailTo, subject: emailSubject });
      setEmailResult(res);
      notify('ok', `Correo SMTP enviado correctamente a ${emailTo}.`);
    } catch (err) {
      setEmailResult(err?.payload || { ok: false, error: err?.message });
      notify('error', err?.message || 'Error enviando correo de prueba');
    } finally {
      setEmailTesting(false);
    }
  };

  const env = data?.runtimeEnvSummary || {};

  return (
    <div className="space-y-5">
      {/* Parámetros internos de automatización */}
      <form onSubmit={handleSave} className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Sliders className="h-5 w-5 text-cyan-400" />
              Parámetros Internos del Motor de Automatización Res. 3280 & Anti-Buzón
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Control exclusivo de ingeniería SADI (oculto al portal del hospital para proteger reglas de negocio y tarifas).
            </p>
          </div>
          {canOperate && (
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Guardando...' : 'Guardar Parámetros'}
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[
            { key: 'anti_voicemail_enabled', label: 'Sistema Dual Anti-Buzón Activo', desc: 'Protege contra cobro de buzón de voz en operadores GSM.' },
            { key: 'early_media_pre_answer', label: 'Capa 1 · SIP 183 Pre-200 OK', desc: 'Analiza audio temprano RTP antes del answer del carrier.' },
            { key: 'sip_cancel_on_183_voicemail', label: 'SIP CANCEL en Locución 183', desc: 'Aborta la llamada antes del 200 OK si detecta buzón.' },
            { key: 'auto_requeue_next_tanda', label: 'Reintento Automático en Siguiente Tanda', desc: 'Reasigna no contestados al próximo bloque de 30 min.' },
            { key: 'auto_sms_fallback_exhausted', label: 'Respaldo SMS OpenVox al Agotar Jornada', desc: 'Dispara SMS con failover y purga si no hubo contacto.' },
          ].map((item) => (
            <label
              key={item.key}
              className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5"
            >
              <div>
                <div className="text-xs font-semibold text-slate-200">{item.label}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">{item.desc}</div>
              </div>
              <input
                type="checkbox"
                disabled={!canOperate}
                checked={Boolean(form[item.key])}
                onChange={(e) => setForm((f) => ({ ...f, [item.key]: e.target.checked }))}
                className="mt-0.5 h-4 w-4 accent-cyan-500"
              />
            </label>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400">Timeout Pre-Buzón (10–30s)</label>
            <input
              type="number"
              min={10}
              max={30}
              disabled={!canOperate}
              value={form.pre_answer_ring_timeout_sec}
              onChange={(e) => setForm((f) => ({ ...f, pre_answer_ring_timeout_sec: Number(e.target.value) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400">Proveedor AMD Capa 2</label>
            <select
              disabled={!canOperate}
              value={form.voicemail_provider}
              onChange={(e) => setForm((f) => ({ ...f, voicemail_provider: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            >
              <option value="vapi">Vapi Nativo (Recomendado)</option>
              <option value="google">Google AMD</option>
              <option value="openai">OpenAI AMD</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400">Acción ante Buzón</label>
            <select
              disabled={!canOperate}
              value={form.voicemail_action}
              onChange={(e) => setForm((f) => ({ ...f, voicemail_action: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            >
              <option value="hangup_silent">Colgar en silencio (hangup_silent)</option>
              <option value="drop_message_last_try">Dejar mensaje solo en último intento</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400">Reintentos Backoff (1–6)</label>
            <input
              type="number"
              min={1}
              max={6}
              disabled={!canOperate}
              value={form.backoff_max_retries}
              onChange={(e) => setForm((f) => ({ ...f, backoff_max_retries: Number(e.target.value) }))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
        </div>

        {/* Resumen de variables de entorno runtime (solo lectura, sin secretos) */}
        <div className="mt-5 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
            <Shield className="h-3.5 w-3.5 text-cyan-400" />
            Entorno Activo del Núcleo VPS (Solo lectura · Secretos ocultos)
          </div>
          <div className="grid grid-cols-1 gap-2 font-mono text-[11px] text-slate-300 sm:grid-cols-2 lg:grid-cols-4">
            <div>Vapi Assistant: <span className="text-cyan-300">{env.vapiAssistantId || '—'}</span></div>
            <div>WebRTC WSS: <span className="text-cyan-300">{env.webrtcWssUrl || '—'}</span></div>
            <div>Issabel PBX: <span className="text-cyan-300">{env.issabelHost || '—'}</span></div>
            <div>OpenVox GSM: <span className="text-cyan-300">{env.openvoxGatewayHost || '—'}</span></div>
            <div>SMTP Host: <span className="text-slate-200">{env.smtpHost || '—'}</span></div>
            <div>SMTP From: <span className="text-slate-200">{env.smtpFrom || '—'}</span></div>
            <div>Tope Envío Campaña: <span className="text-slate-200">{env.campaignSendMax ?? 200}</span></div>
            <div>Phone Number ID: <span className="text-slate-200">{env.vapiPhoneNumberId || '—'}</span></div>
          </div>
        </div>
      </form>

      {/* Herramientas de Prueba de Canales en Vivo */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <form onSubmit={handleTestSms} className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <MessageSquare className="h-4 w-4 text-amber-400" />
            Prueba Real de Canal SMS (OpenVox GSM 3032)
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Envía un SMS real por un puerto específico (1–28) o por failover automático para validar señal y entrega.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] text-slate-400">Celular destino</label>
              <input
                type="text"
                required
                value={smsPhone}
                onChange={(e) => setSmsPhone(e.target.value)}
                placeholder="3001234567"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400">Puerto SIM (opcional)</label>
              <input
                type="number"
                min={1}
                max={28}
                value={smsPort}
                onChange={(e) => setSmsPort(e.target.value)}
                placeholder="Auto (13)"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
          <div className="mt-3">
            <label className="block text-[11px] text-slate-400">Mensaje</label>
            <textarea
              rows={2}
              value={smsBody}
              onChange={(e) => setSmsBody(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={!canOperate || smsTesting}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {smsTesting ? 'Enviando SMS...' : 'Enviar SMS de Prueba'}
          </button>
          {smsResult && (
            <pre className="mt-3 max-h-40 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[10px] text-slate-300">
              {JSON.stringify(smsResult, null, 2)}
            </pre>
          )}
        </form>

        <form onSubmit={handleTestEmail} className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Mail className="h-4 w-4 text-indigo-400" />
            Prueba Real de Correo Corporativo (SMTP)
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Valida entrega saliente desde {env.smtpFrom || 'sadi@apropiatic.com.co'} vía {env.smtpHost || 'mail.apropiatic.com.co'}.
          </p>
          <div className="mt-3 space-y-3">
            <div>
              <label className="block text-[11px] text-slate-400">Correo destino</label>
              <input
                type="email"
                required
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
                placeholder="ingenieria@apropiatic.com.co"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400">Asunto</label>
              <input
                type="text"
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={!canOperate || emailTesting}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {emailTesting ? 'Enviando correo...' : 'Enviar Correo de Prueba'}
          </button>
          {emailResult && (
            <pre className="mt-3 max-h-40 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[10px] text-slate-300">
              {JSON.stringify(emailResult, null, 2)}
            </pre>
          )}
        </form>
      </div>
    </div>
  );
}
