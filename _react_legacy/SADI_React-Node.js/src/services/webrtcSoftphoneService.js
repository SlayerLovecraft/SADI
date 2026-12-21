// ==============================================================================
// webrtcSoftphoneService.js — SOFTPHONE VIRTUAL WEBRTC EN EL NAVEGADOR (SIP.js)
// Conecta directamente el micrófono y parlantes del computador del Auxiliar o
// Médico con Asterisk 20 PJSIP (WSS) -> Issabel PBX -> Gateway OpenVox GSM 3032
// (Puertos SIM 29, 30, 31 y 32), sin teléfono físico ni apps externas.
// ==============================================================================

import {
  UserAgent,
  Registerer,
  RegistererState,
  Inviter,
  SessionState,
} from 'sip.js';
import { OPENVOX_MANUAL_CALLER_PORTS } from '@/lib/sadiCore';

/**
 * Normaliza un destino telefónico colombiano al prefijo de puerto SIM OpenVox.
 * - '*43' -> '*43' (prueba de eco y micrófono WebRTC en Asterisk)
 * - '+573232052148' o '3232052148' en puerto 13 -> '9133232052148'
 * - Fijo Cali 7 dígitos '4851717' o '6024851717' en puerto 13 -> '9136024851717'
 */
export function buildSimDialExtension(rawNumber, simPort = 13) {
  const clean = String(rawNumber || '').trim();
  if (clean === '*43') return '*43';
  const port = Number(simPort);
  if (!OPENVOX_MANUAL_CALLER_PORTS.includes(port)) {
    throw new Error(`Puerto SIM no autorizado (${simPort}). Usa ${OPENVOX_MANUAL_CALLER_PORTS.join(', ')}.`);
  }
  const digits = clean.replace(/\D/g, '');
  if (!digits) {
    throw new Error('Ingresa un número telefónico válido para marcar.');
  }
  // Ya trae prefijo 929/930/931/932
  if (new RegExp(`^9${port}\\d{7,10}$`).test(digits)) {
    return digits;
  }
  let national = digits;
  if (national.startsWith('57') && national.length === 12) {
    national = national.slice(2);
  } else if (national.startsWith('0') && national.length === 11 && national[1] === '3') {
    national = national.slice(1);
  } else if (national.length === 7) {
    national = `602${national}`;
  }
  if (national.length < 7 || national.length > 10) {
    throw new Error('Número inválido. Ingresa un celular de 10 dígitos (ej. 3232052148) o fijo de 7/10 dígitos.');
  }
  return `9${port}${national}`;
}

/**
 * Traduce códigos SIP a mensajes claros en español para el auxiliar.
 */
export function translateSipRejectReason(statusCode, reasonPhrase = '') {
  const code = Number(statusCode || 0);
  if (code === 486 || code === 600) return 'Línea del paciente ocupada (486).';
  if (code === 480) return 'Paciente no disponible o fuera de cobertura (480).';
  if (code === 408) return 'El paciente no contestó la llamada (408).';
  if (code === 487) return 'Llamada cancelada.';
  if (code === 404) return 'Número no encontrado o destino no habilitado en la troncal (404).';
  if (code === 503 || code === 502 || code === 504) {
    return 'Gateway OpenVox GSM / SIM sin conexión o canal ocupado en este momento (503). Verifica que el gateway esté en línea.';
  }
  if (code === 401 || code === 403) return 'Error de autenticación SIP del puerto virtual (401/403).';
  return reasonPhrase
    ? `Llamada finalizada (${code || 'SIP'}: ${reasonPhrase}).`
    : 'La llamada no pudo completarse.';
}

/**
 * Normaliza la lista de servidores ICE (STUN + TURN/TURNS con credenciales efímeras)
 * recibidos desde el backend para RTCPeerConnection.
 */
export function normalizeIceServers(cfg = {}) {
  const rawIce = Array.isArray(cfg?.iceServers) ? cfg.iceServers : null;
  if (rawIce && rawIce.length > 0) {
    const cleaned = rawIce
      .filter((entry) => entry && (typeof entry === 'string' || entry.urls))
      .map((entry) => {
        if (typeof entry === 'string') return { urls: entry };
        const out = { urls: entry.urls };
        if (entry.username) out.username = String(entry.username);
        if (entry.credential) out.credential = String(entry.credential);
        return out;
      });
    if (cleaned.length > 0) return cleaned;
  }

  const rawStun = Array.isArray(cfg?.stunServers) && cfg.stunServers.length > 0
    ? cfg.stunServers
    : ['stun:stun.l.google.com:19302'];
  return rawStun.filter(Boolean).map((u) => ({ urls: String(u) }));
}

/**
 * Enumera micrófonos y salidas de audio del computador del usuario.
 */
export async function listComputerAudioDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return { inputs: [], outputs: [] };
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Micrófono ${i + 1}`,
      }));
    const outputs = devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Parlantes / Audífonos ${i + 1}`,
      }));
    return { inputs, outputs };
  } catch {
    return { inputs: [], outputs: [] };
  }
}

/**
 * Controlador stateful del Softphone Virtual WebRTC (1 sesión activa por pestaña).
 */
export class SadiWebRtcSoftphone {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.userAgent = null;
    this.registerer = null;
    this.activeSession = null;
    this.config = null;
    this.remoteAudioEl = null;
    this.selectedMicId = '';
    this.selectedOutputId = '';
    this.muted = false;

    // VU meter de micrófono en vivo
    this._audioCtx = null;
    this._meterRaf = null;
    this._meterStream = null;
    this._ringbackCtx = null;
    this._ringbackInterval = null;
  }

  _emit(type, payload = {}) {
    if (typeof this.callbacks.onEvent === 'function') {
      try {
        this.callbacks.onEvent(type, payload);
      } catch { /* ignore listener errors */ }
    }
  }

  _ensureRemoteAudioElement() {
    if (typeof document === 'undefined') return null;
    if (!this.remoteAudioEl) {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.playsInline = true;
      el.style.display = 'none';
      document.body.appendChild(el);
      this.remoteAudioEl = el;
    }
    return this.remoteAudioEl;
  }

  async setOutputDevice(deviceId) {
    this.selectedOutputId = deviceId || '';
    const el = this._ensureRemoteAudioElement();
    if (el && typeof el.setSinkId === 'function' && this.selectedOutputId) {
      try {
        await el.setSinkId(this.selectedOutputId);
      } catch { /* browser may disallow sink change */ }
    }
  }

  setInputDevice(deviceId) {
    this.selectedMicId = deviceId || '';
  }

  _startRingbackTone() {
    this._stopRingbackTone();
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      this._ringbackCtx = ctx;
      const playBurst = () => {
        if (!this._ringbackCtx || this._ringbackCtx.state === 'closed') return;
        const now = ctx.currentTime;
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.frequency.value = 425;
        osc2.frequency.value = 440;
        gain.gain.setValueAtTime(0.035, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 1.15);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 1.2);
        osc2.stop(now + 1.2);
      };
      playBurst();
      this._ringbackInterval = setInterval(playBurst, 3800);
    } catch { /* ignore */ }
  }

  _stopRingbackTone() {
    if (this._ringbackInterval) {
      clearInterval(this._ringbackInterval);
      this._ringbackInterval = null;
    }
    if (this._ringbackCtx) {
      try {
        this._ringbackCtx.close();
      } catch { /* ignore */ }
      this._ringbackCtx = null;
    }
  }

  _startMicMeter(stream) {
    this._stopMicMeter();
    if (typeof window === 'undefined' || !stream) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      this._audioCtx = ctx;
      const tick = () => {
        if (!this._audioCtx) return;
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const level = this.muted ? 0 : Math.min(100, Math.round(rms * 320));
        this._emit('micLevel', { level });
        this._meterRaf = requestAnimationFrame(tick);
      };
      this._meterRaf = requestAnimationFrame(tick);
    } catch { /* ignore */ }
  }

  _stopMicMeter() {
    if (this._meterRaf) {
      cancelAnimationFrame(this._meterRaf);
      this._meterRaf = null;
    }
    if (this._audioCtx) {
      try {
        this._audioCtx.close();
      } catch { /* ignore */ }
      this._audioCtx = null;
    }
    if (this._meterStream) {
      this._meterStream.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
      this._meterStream = null;
    }
    this._emit('micLevel', { level: 0 });
  }

  /**
   * Solicita permiso de micrófono del computador y devuelve los dispositivos detectados.
   */
  async requestMicrophonePermission() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Tu navegador no soporta audio WebRTC (usa Chrome o Edge actualizado sobre HTTPS o localhost).');
    }
    const constraints = {
      audio: {
        ...(this.selectedMicId ? { deviceId: { exact: this.selectedMicId } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    stream.getTracks().forEach((t) => t.stop());
    return listComputerAudioDevices();
  }

  /**
   * Conecta y registra el Softphone Virtual del puerto SIM seleccionado contra Asterisk 20 WSS.
   */
  async connect(cfg) {
    await this.disconnect();
    this.config = cfg;
    const {
      wssUrl,
      sipDomain,
      username,
      password,
      displayName,
      portNumber,
    } = cfg;

    const uri = UserAgent.makeURI(`sip:${username}@${sipDomain}`);
    if (!uri) {
      throw new Error(`URI SIP inválida para ${username}@${sipDomain}`);
    }

    this._emit('registration', { state: 'registering', portNumber, username });

    const iceServers = normalizeIceServers(cfg);

    const ua = new UserAgent({
      uri,
      displayName: displayName || `SADI Puerto ${portNumber}`,
      authorizationUsername: username,
      authorizationPassword: password,
      transportOptions: {
        server: wssUrl,
        keepAliveInterval: 25,
        connectionTimeout: 10,
      },
      sessionDescriptionHandlerFactoryOptions: {
        iceGatheringTimeout: 2500,
        peerConnectionConfiguration: {
          iceServers,
          iceCandidatePoolSize: 2,
          rtcpMuxPolicy: 'require',
        },
        constraints: {
          audio: {
            ...(this.selectedMicId ? { deviceId: { ideal: this.selectedMicId } } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        },
      },
      logLevel: 'warn',
      delegate: {
        onConnect: () => {
          this._emit('transport', { connected: true });
        },
        onDisconnect: (err) => {
          this._emit('transport', { connected: false, error: err?.message || null });
        },
      },
    });

    this.userAgent = ua;
    await ua.start();

    const registerer = new Registerer(ua, {
      expires: 180,
      refreshFrequency: 75,
    });
    this.registerer = registerer;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this._emit('registration', { state: 'error', error: 'Tiempo agotado al registrar el Softphone SIP.' });
          reject(new Error('Tiempo agotado al registrar el Softphone Virtual en el servidor WebRTC.'));
        }
      }, 12000);

      registerer.stateChange.addListener((newState) => {
        if (newState === RegistererState.Registered) {
          this._emit('registration', { state: 'registered', portNumber, username });
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ ok: true, portNumber, username });
          }
        } else if (newState === RegistererState.Unregistered) {
          this._emit('registration', { state: 'disconnected', portNumber, username });
        } else if (newState === RegistererState.Terminated) {
          this._emit('registration', { state: 'disconnected', portNumber, username });
        }
      });

      registerer.register().catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this._emit('registration', { state: 'error', error: err?.message || 'Error registrando SIP' });
          reject(err);
        }
      });
    });
  }

  _bindRemoteAudio(session) {
    const sdh = session?.sessionDescriptionHandler;
    const pc = sdh?.peerConnection;
    if (!pc) return;

    const attachReceivers = () => {
      const remoteStream = new MediaStream();
      pc.getReceivers().forEach((receiver) => {
        if (receiver.track && receiver.track.kind === 'audio') {
          remoteStream.addTrack(receiver.track);
        }
      });
      const el = this._ensureRemoteAudioElement();
      if (el && remoteStream.getAudioTracks().length > 0) {
        el.muted = false;
        el.volume = 1.0;
        el.srcObject = remoteStream;
        el.play().catch(() => null);
        if (typeof el.setSinkId === 'function' && this.selectedOutputId) {
          el.setSinkId(this.selectedOutputId).catch(() => null);
        }
      }
    };

    if (!pc._sadiTrackListenerAttached) {
      pc._sadiTrackListenerAttached = true;
      pc.addEventListener('track', () => {
        attachReceivers();
      });
    }
    attachReceivers();

    // Conectar micrófono real de la sesión al VU meter
    const localStream = new MediaStream();
    pc.getSenders().forEach((sender) => {
      if (sender.track && sender.track.kind === 'audio') {
        sender.track.enabled = !this.muted;
        localStream.addTrack(sender.track);
      }
    });
    if (localStream.getAudioTracks().length > 0) {
      this._startMicMeter(localStream);
    }
  }

  /**
   * Inicia una llamada real desde el micrófono del PC por el puerto SIM conectado.
   */
  async dial(targetExtension) {
    if (!this.userAgent || !this.config) {
      throw new Error('El Softphone Virtual aún no está conectado. Selecciona un puerto SIM primero.');
    }
    if (this.activeSession) {
      throw new Error('Ya tienes una llamada activa en curso. Cuélgala antes de marcar otra.');
    }

    this._emit('callState', { state: 'requesting_mic', target: targetExtension });
    // Validar permiso de micrófono antes del INVITE para evitar fallos silenciosos
    await this.requestMicrophonePermission();

    const targetUri = UserAgent.makeURI(`sip:${targetExtension}@${this.config.sipDomain}`);
    if (!targetUri) {
      throw new Error(`Destino SIP inválido: ${targetExtension}`);
    }

    this.muted = false;
    this._emit('callState', { state: 'dialing', target: targetExtension });

    const inviter = new Inviter(this.userAgent, targetUri, {
      sessionDescriptionHandlerOptions: {
        constraints: {
          audio: {
            ...(this.selectedMicId ? { deviceId: { ideal: this.selectedMicId } } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        },
      },
    });
    this.activeSession = inviter;

    inviter.stateChange.addListener((state) => {
      if (state === SessionState.Establishing) {
        this._emit('callState', { state: 'dialing', target: targetExtension });
      } else if (state === SessionState.Established) {
        this._stopRingbackTone();
        this._bindRemoteAudio(inviter);
        this._emit('callState', { state: 'connected', target: targetExtension });
      } else if (state === SessionState.Terminating) {
        this._stopRingbackTone();
        this._emit('callState', { state: 'ending', target: targetExtension });
      } else if (state === SessionState.Terminated) {
        this._stopRingbackTone();
        this._stopMicMeter();
        if (this.remoteAudioEl) {
          this.remoteAudioEl.srcObject = null;
        }
        this.activeSession = null;
        this.muted = false;
        this._emit('callState', { state: 'ended', target: targetExtension });
      }
    });

    await inviter.invite({
      requestDelegate: {
        onProgress: (response) => {
          const code = response?.message?.statusCode || 180;
          this._bindRemoteAudio(inviter);
          if (code === 180) {
            this._startRingbackTone();
          } else if (code === 183) {
            // Early media real de operadora/gateway
            this._stopRingbackTone();
          }
          this._emit('callState', { state: 'ringing', sipCode: code, target: targetExtension });
        },
        onReject: (response) => {
          this._stopRingbackTone();
          const code = response?.message?.statusCode || 0;
          const phrase = response?.message?.reasonPhrase || '';
          this._emit('callRejected', {
            statusCode: code,
            reasonPhrase: phrase,
            message: translateSipRejectReason(code, phrase),
          });
        },
      },
    });

    return { ok: true, targetExtension };
  }

  setMuted(nextMuted) {
    this.muted = Boolean(nextMuted);
    const pc = this.activeSession?.sessionDescriptionHandler?.peerConnection;
    if (pc) {
      pc.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === 'audio') {
          sender.track.enabled = !this.muted;
        }
      });
    }
    this._emit('mute', { muted: this.muted });
    return this.muted;
  }

  sendDtmf(digit) {
    const tone = String(digit || '').trim();
    if (!tone || !this.activeSession) return false;
    const sdh = this.activeSession.sessionDescriptionHandler;
    if (sdh && typeof sdh.sendDtmf === 'function') {
      try {
        return Boolean(sdh.sendDtmf(tone));
      } catch { /* fallback below */ }
    }
    try {
      this.activeSession.info({
        requestOptions: {
          body: {
            contentDisposition: 'render',
            contentType: 'application/dtmf-relay',
            content: `Signal=${tone}\r\nDuration=160`,
          },
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  async hangup() {
    this._stopRingbackTone();
    const session = this.activeSession;
    if (!session) return;
    try {
      if (session.state === SessionState.Initial || session.state === SessionState.Establishing) {
        await session.cancel();
      } else if (session.state === SessionState.Established) {
        await session.bye();
      }
    } catch {
      // ignore hangup race conditions
    } finally {
      this._stopMicMeter();
      if (this.remoteAudioEl) this.remoteAudioEl.srcObject = null;
      this.activeSession = null;
    }
  }

  async disconnect() {
    await this.hangup();
    if (this.registerer) {
      try {
        await this.registerer.unregister();
      } catch { /* ignore */ }
      this.registerer = null;
    }
    if (this.userAgent) {
      try {
        await this.userAgent.stop();
      } catch { /* ignore */ }
      this.userAgent = null;
    }
    this._emit('registration', { state: 'disconnected' });
  }
}
