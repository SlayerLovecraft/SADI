import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { PgEngine } from "../db/pgEngine.ts";
import { execFileSafe, runIssabelSsh, runOpenVoxSsh } from "./opsSecurity.ts";

export const MANAGED_SERVICES = [
  { name: "sadi-core-api", label: "Núcleo API SADI (:8095)", restartable: true, critical: true },
  { name: "sadi-openvox-bridge", label: "Puente OpenVox AMD/SMS/SMTP (:8090)", restartable: true, critical: true },
  { name: "asterisk", label: "Asterisk 20 WebRTC PJSIP (:8088)", restartable: true, critical: true },
  { name: "coturn", label: "Servidor TURN/TURNS WebRTC (:3478/:5349)", restartable: true, critical: true },
  { name: "nginx", label: "Proxy TLS & WebSocket Nginx (:443)", restartable: true, critical: true },
  { name: "postgresql@17-main", label: "PostgreSQL 17 Clúster Principal (:5432)", restartable: false, critical: true },
] as const;

export type ManagedServiceName = (typeof MANAGED_SERVICES)[number]["name"];

export const LOG_SOURCES = [
  { id: "sadi-core-api", label: "Núcleo API (sadi-core-api)", node: "VPS" },
  { id: "sadi-openvox-bridge", label: "Puente OpenVox / SMS / Correo", node: "VPS" },
  { id: "asterisk-vps", label: "Asterisk 20 WebRTC (VPS)", node: "VPS" },
  { id: "coturn", label: "Servidor TURN/TURNS (coturn)", node: "VPS" },
  { id: "issabel-asterisk", label: "Asterisk 11 / SIP (Issabel PBX)", node: "Issabel" },
  { id: "nginx-error", label: "Nginx Errores HTTP/WSS", node: "VPS" },
  { id: "nginx-access", label: "Nginx Accesos Recientes", node: "VPS" },
  { id: "postgresql", label: "PostgreSQL 17 Motor BD", node: "VPS" },
] as const;

export type LogSourceId = (typeof LOG_SOURCES)[number]["id"];

export async function getSystemMetrics() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const load = os.loadavg();
  const cpus = os.cpus();

  let disk = { totalBytes: 0, usedBytes: 0, availBytes: 0, usePercent: 0, mount: "/" };
  const df = await execFileSafe("df", ["-B1", "--output=size,used,avail,pcent", "/"], { timeoutMs: 4000 });
  if (df.ok) {
    const lines = df.stdout.trim().split(/\r?\n/);
    if (lines.length >= 2) {
      const parts = lines[1].trim().split(/\s+/);
      if (parts.length >= 4) {
        disk = {
          totalBytes: Number(parts[0] || 0),
          usedBytes: Number(parts[1] || 0),
          availBytes: Number(parts[2] || 0),
          usePercent: Number(String(parts[3] || "0").replace("%", "")) || 0,
          mount: "/",
        };
      }
    }
  }

  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    cpuCount: cpus.length,
    cpuModel: cpus[0]?.model || "CPU",
    loadAvg: {
      m1: Number(load[0]?.toFixed(2) || 0),
      m5: Number(load[1]?.toFixed(2) || 0),
      m15: Number(load[2]?.toFixed(2) || 0),
    },
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
      usePercent: totalMem > 0 ? Number(((usedMem / totalMem) * 100).toFixed(1)) : 0,
    },
    disk,
    hostUptimeSeconds: Math.round(os.uptime()),
    apiUptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    timestamp: new Date().toISOString(),
  };
}

export async function getManagedServicesStatus() {
  const results = await Promise.all(
    MANAGED_SERVICES.map(async (svc) => {
      const res = await execFileSafe(
        "systemctl",
        [
          "show",
          svc.name,
          "--property=ActiveState,SubState,MainPID,MemoryCurrent,ActiveEnterTimestamp,NRestarts",
        ],
        { timeoutMs: 4000 },
      );
      const map: Record<string, string> = {};
      for (const line of res.stdout.split(/\r?\n/)) {
        const idx = line.indexOf("=");
        if (idx > 0) {
          map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }
      const memNum = Number(map.MemoryCurrent || 0);
      return {
        name: svc.name,
        label: svc.label,
        restartable: svc.restartable,
        critical: svc.critical,
        activeState: map.ActiveState || "unknown",
        subState: map.SubState || "unknown",
        pid: Number(map.MainPID || 0) || null,
        memoryBytes: Number.isFinite(memNum) && memNum < 1e15 ? memNum : null,
        activeSince: map.ActiveEnterTimestamp || null,
        restarts: Number(map.NRestarts || 0) || 0,
        healthy: map.ActiveState === "active",
      };
    }),
  );
  return results;
}

export async function getTlsCertificateStatus() {
  const certPath = "/etc/letsencrypt/live/openvox.apropiatic.com.co/fullchain.pem";
  const res = await execFileSafe("openssl", ["x509", "-enddate", "-subject", "-noout", "-in", certPath], {
    timeoutMs: 4000,
  });
  if (!res.ok) {
    return { ok: false, domain: "openvox.apropiatic.com.co", daysRemaining: null, expiresAt: null, error: res.stderr.trim() };
  }
  const notAfterMatch = res.stdout.match(/notAfter=(.+)/i);
  const expiresAt = notAfterMatch ? new Date(notAfterMatch[1].trim()).toISOString() : null;
  const daysRemaining = expiresAt
    ? Math.floor((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;
  return {
    ok: daysRemaining !== null && daysRemaining > 7,
    domain: "openvox.apropiatic.com.co",
    daysRemaining,
    expiresAt,
    error: null,
  };
}

export async function getVpsAsteriskSnapshot() {
  const [epRes, contactRes, chanRes] = await Promise.all([
    execFileSafe("asterisk", ["-rx", "pjsip show endpoints"], { timeoutMs: 5000 }),
    execFileSafe("asterisk", ["-rx", "pjsip show contacts"], { timeoutMs: 5000 }),
    execFileSafe("asterisk", ["-rx", "core show channels concise"], { timeoutMs: 5000 }),
  ]);

  const endpoints: Array<{ name: string; state: string; channels: string }> = [];
  for (const line of epRes.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*Endpoint:\s+([^\s/]+)(?:\/\S*)?\s+(Unavailable|Not in use|In use|Invalid|Busy|Ringing|Unchecked)\s+(\d+\s+of\s+\S+)/i);
    if (m) {
      endpoints.push({ name: m[1].trim(), state: m[2].trim(), channels: m[3].trim() });
    }
  }

  const contacts: Array<{ endpoint: string; uri: string; status: string; rttMs: number | null }> = [];
  for (const line of contactRes.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*Contact:\s+([^/\s]+)\/(\S+)\s+\S+\s+(Avail|Unavail|NonQual|Created)\s+([\d.]+|nan)?/i);
    if (m) {
      const rtt = m[4] && m[4].toLowerCase() !== "nan" ? Number(m[4]) : null;
      contacts.push({
        endpoint: m[1].trim(),
        uri: m[2].trim(),
        status: m[3].trim(),
        rttMs: Number.isFinite(rtt) ? rtt : null,
      });
    }
  }

  const channels: Array<{
    channel: string;
    context: string;
    exten: string;
    state: string;
    application: string;
    callerId: string;
    durationSec: number;
  }> = [];
  for (const line of chanRes.stdout.split(/\r?\n/)) {
    if (!line.includes("!")) continue;
    const parts = line.split("!");
    if (parts.length >= 12) {
      channels.push({
        channel: parts[0],
        context: parts[1],
        exten: parts[2],
        state: parts[4],
        application: parts[5],
        callerId: parts[7],
        durationSec: Number(parts[11] || 0) || 0,
      });
    }
  }

  return {
    ok: epRes.ok,
    endpoints,
    contacts,
    activeChannels: channels,
    rawError: epRes.ok ? null : epRes.stderr.trim(),
  };
}

export async function getIssabelSnapshot() {
  const cmd = 'asterisk -rx "sip show peers"; echo "---CHANS---"; asterisk -rx "core show channels concise"';
  const res = await runIssabelSsh(cmd, 18000);
  if (!res.ok) {
    return {
      ok: false,
      host: process.env.ISSABEL_SSH_HOST || "69.30.247.178",
      peers: [],
      activeChannels: [],
      error: res.stderr.trim() || "No se pudo conectar por SSH a Issabel PBX",
      latencyMs: res.durationMs,
    };
  }

  const [peersRaw, chansRaw = ""] = res.stdout.split("---CHANS---");
  const peers: Array<{ name: string; host: string; status: string; rttMs: number | null; healthy: boolean }> = [];
  for (const line of peersRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Name/username") || trimmed.includes("sip peers")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const name = parts[0].split("/")[0];
    const host = parts[1];
    const okMatch = trimmed.match(/OK\s*\((\d+)\s*ms\)/i);
    const isUnreachable = /UNREACHABLE/i.test(trimmed);
    const isUnknown = /UNKNOWN/i.test(trimmed);
    const isUnmonitored = /Unmonitored/i.test(trimmed);
    const status = okMatch
      ? `OK (${okMatch[1]} ms)`
      : isUnreachable
        ? "UNREACHABLE"
        : isUnmonitored
          ? "Unmonitored"
          : isUnknown
            ? "UNKNOWN"
            : parts[parts.length - 1];
    peers.push({
      name,
      host,
      status,
      rttMs: okMatch ? Number(okMatch[1]) : null,
      healthy: Boolean(okMatch),
    });
  }

  const activeChannels: Array<{
    channel: string;
    context: string;
    exten: string;
    state: string;
    application: string;
    callerId: string;
    durationSec: number;
  }> = [];
  for (const line of chansRaw.split(/\r?\n/)) {
    if (!line.includes("!")) continue;
    const parts = line.split("!");
    if (parts.length >= 12) {
      activeChannels.push({
        channel: parts[0],
        context: parts[1],
        exten: parts[2],
        state: parts[4],
        application: parts[5],
        callerId: parts[7],
        durationSec: Number(parts[11] || 0) || 0,
      });
    }
  }

  return {
    ok: true,
    host: process.env.ISSABEL_SSH_HOST || "69.30.247.178",
    peers,
    activeChannels,
    error: null,
    latencyMs: res.durationMs,
  };
}

export async function getOpenVoxLiveStatus() {
  const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
  const bridgeSecret = process.env.ASTERISK_BRIDGE_SECRET || "";
  const started = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6500);
    const resp = await fetch(`${bridgeUrl}/sadi/openvox-ports-status`, {
      headers: bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {},
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    const json: any = await resp.json().catch(() => ({}));
    const portsObj = json?.ports && typeof json.ports === "object" ? json.ports : {};
    const portCount = Object.keys(portsObj).length;
    return {
      ok: resp.ok && portCount > 0,
      reachable: portCount > 0,
      gatewayHost: process.env.OPENVOX_SSH_HOST || process.env.OPENVOX_GATEWAY_HOST || "190.90.52.5",
      detectedPortsCount: portCount,
      ports: portsObj,
      latencyMs: Date.now() - started,
      error: portCount === 0 ? "Gateway OpenVox sin respuesta en gsm show spans (verificar enlace físico o VPN)" : null,
    };
  } catch (err: any) {
    return {
      ok: false,
      reachable: false,
      gatewayHost: process.env.OPENVOX_SSH_HOST || process.env.OPENVOX_GATEWAY_HOST || "190.90.52.5",
      detectedPortsCount: 0,
      ports: {},
      latencyMs: Date.now() - started,
      error: err?.message || "Timeout consultando puente OpenVox",
    };
  }
}

export async function probeTcpPort(host: string, port: number, timeoutMs = 4000): Promise<{ ok: boolean; latencyMs: number; error: string | null }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve({ ok, latencyMs: Date.now() - started, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true, null));
    socket.once("timeout", () => finish(false, `Timeout TCP (${timeoutMs} ms)`));
    socket.once("error", (err) => finish(false, err.message));
    socket.connect(port, host);
  });
}

export async function probeVapiHealth() {
  const apiKey = String(process.env.VAPI_PRIVATE_KEY || process.env.VAPI_API_KEY || "").trim();
  const assistantId = String(process.env.VAPI_ASSISTANT_ID || "").trim();
  const phoneId = String(process.env.VAPI_PHONE_NUMBER_ID || "").trim();
  if (!apiKey) {
    return { ok: false, configured: false, assistantName: null, phoneNumber: null, webhookUrl: null, latencyMs: 0, error: "VAPI_PRIVATE_KEY no configurado" };
  }
  const started = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const [asstRes, phoneRes] = await Promise.all([
      assistantId
        ? fetch(`https://api.vapi.ai/assistant/${assistantId}`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: ctrl.signal,
          })
        : Promise.resolve(null),
      phoneId
        ? fetch(`https://api.vapi.ai/phone-number/${phoneId}`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: ctrl.signal,
          })
        : Promise.resolve(null),
    ]).finally(() => clearTimeout(timer));

    const asstJson: any = asstRes && asstRes.ok ? await asstRes.json().catch(() => null) : null;
    const phoneJson: any = phoneRes && phoneRes.ok ? await phoneRes.json().catch(() => null) : null;
    const ok = Boolean(asstRes?.ok);
    return {
      ok,
      configured: true,
      assistantId,
      assistantName: asstJson?.name || null,
      phoneNumberId: phoneId,
      phoneNumber: phoneJson?.number || phoneJson?.sipUri || null,
      webhookUrl: asstJson?.server?.url || asstJson?.serverUrl || null,
      latencyMs: Date.now() - started,
      error: ok ? null : `HTTP ${asstRes?.status || "ERR"} consultando Vapi`,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      assistantId,
      assistantName: null,
      phoneNumberId: phoneId,
      phoneNumber: null,
      webhookUrl: null,
      latencyMs: Date.now() - started,
      error: err?.message || "Error consultando Vapi API",
    };
  }
}

export async function runFull360Diagnostics(engine: PgEngine) {
  const started = Date.now();
  const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
  const smtpHost = String(process.env.SMTP_HOST || "mail.apropiatic.com.co").trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);

  const [pgProbe, bridgeProbe, tlsProbe, vpsAst, issabel, openvox, vapi, smtpTcp] = await Promise.all([
    (async () => {
      const t0 = Date.now();
      try {
        const { rows } = await engine.pool.query(
          "SELECT current_database() AS db, pg_database_size(current_database()) AS db_bytes, (SELECT count(*)::int FROM pg_stat_activity) AS conns",
        );
        return { ok: true, latencyMs: Date.now() - t0, detail: rows[0], error: null };
      } catch (e: any) {
        return { ok: false, latencyMs: Date.now() - t0, detail: null, error: e?.message || "PG error" };
      }
    })(),
    (async () => {
      const t0 = Date.now();
      try {
        const [hRes, eRes, mRes] = await Promise.all([
          fetch(`${bridgeUrl}/health`),
          fetch(`${bridgeUrl}/sadi/email-status`),
          fetch(`${bridgeUrl}/sadi/res3280-memory/stats`),
        ]);
        return {
          ok: hRes.ok,
          latencyMs: Date.now() - t0,
          health: await hRes.json().catch(() => null),
          email: await eRes.json().catch(() => null),
          memory: await mRes.json().catch(() => null),
          error: hRes.ok ? null : `HTTP ${hRes.status}`,
        };
      } catch (e: any) {
        return { ok: false, latencyMs: Date.now() - t0, health: null, email: null, memory: null, error: e?.message || "Bridge offline" };
      }
    })(),
    getTlsCertificateStatus(),
    getVpsAsteriskSnapshot(),
    getIssabelSnapshot(),
    getOpenVoxLiveStatus(),
    probeVapiHealth(),
    probeTcpPort(smtpHost, smtpPort, 4000),
  ]);

  const issabelTrunk = vpsAst.contacts.find(
    (c) => c.endpoint === "issabel-pbx" || c.endpoint === "issabel-pbx-aor",
  );
  const issabelGsmPeer = issabel.peers.find((p) => p.name === "gsm-gw" || p.name === "VOIP_X32");
  const issabelWebRtcPeer = issabel.peers.find((p) => p.name === "sadi-webrtc");

  const checks = [
    {
      id: "postgresql",
      name: "PostgreSQL 17 (BD sadi)",
      status: pgProbe.ok ? "ok" : "down",
      latencyMs: pgProbe.latencyMs,
      summary: pgProbe.ok
        ? `BD ${pgProbe.detail.db} activa · ${pgProbe.detail.conns} conexiones · ${(Number(pgProbe.detail.db_bytes) / (1024 * 1024)).toFixed(1)} MB`
        : pgProbe.error,
    },
    {
      id: "openvox_bridge",
      name: "Puente OpenVox AMD / SMS / Memoria 3280",
      status: bridgeProbe.ok ? "ok" : "down",
      latencyMs: bridgeProbe.latencyMs,
      summary: bridgeProbe.ok
        ? `Activo (:8090) · Memoria 3280: ${bridgeProbe.memory?.memoryRecords ?? 0} reg · Citas: ${bridgeProbe.memory?.appointments ?? 0}`
        : bridgeProbe.error,
    },
    {
      id: "asterisk_vps",
      name: "Asterisk 20 WebRTC PJSIP (VPS)",
      status: vpsAst.ok && issabelTrunk?.status === "Avail" ? "ok" : vpsAst.ok ? "degraded" : "down",
      latencyMs: issabelTrunk?.rttMs ?? null,
      summary: vpsAst.ok
        ? `Endpoints: ${vpsAst.endpoints.length} · Troncal Issabel: ${issabelTrunk ? `${issabelTrunk.status} (${issabelTrunk.rttMs ?? "-"} ms)` : "Sin contacto"}`
        : vpsAst.rawError || "Asterisk VPS no responde",
    },
    {
      id: "issabel_pbx",
      name: `Central Issabel PBX (${issabel.host})`,
      status: !issabel.ok ? "down" : issabelGsmPeer?.healthy ? "ok" : "degraded",
      latencyMs: issabel.latencyMs,
      summary: !issabel.ok
        ? issabel.error
        : `Peer sadi-webrtc: ${issabelWebRtcPeer?.status || "N/D"} · Gateway GSM (${issabelGsmPeer?.name || "gsm-gw"}): ${issabelGsmPeer?.status || "N/D"}`,
    },
    {
      id: "openvox_gsm",
      name: `Gateway Físico OpenVox GSM 3032 (${openvox.gatewayHost})`,
      status: openvox.reachable ? "ok" : "down",
      latencyMs: openvox.latencyMs,
      summary: openvox.reachable
        ? `En línea · ${openvox.detectedPortsCount} spans detectados`
        : openvox.error || "Inalcanzable (revisar energía/internet en sede del OpenVox)",
    },
    {
      id: "vapi_voice",
      name: "Agente de Voz IA (Vapi)",
      status: vapi.ok ? "ok" : "down",
      latencyMs: vapi.latencyMs,
      summary: vapi.ok
        ? `Asistente "${vapi.assistantName || vapi.assistantId}" operativo · Webhook: ${vapi.webhookUrl || "N/D"}`
        : vapi.error,
    },
    {
      id: "smtp_mail",
      name: `Correo Corporativo SMTP (${smtpHost}:${smtpPort})`,
      status: smtpTcp.ok && bridgeProbe.email?.configured ? "ok" : "degraded",
      latencyMs: smtpTcp.latencyMs,
      summary: smtpTcp.ok
        ? `Puerto ${smtpPort} alcanzable (${smtpTcp.latencyMs} ms) · Remitente: ${bridgeProbe.email?.fromEmail || process.env.SMTP_FROM || "N/D"}`
        : smtpTcp.error,
    },
    {
      id: "tls_cert",
      name: "Certificado TLS Let's Encrypt (WSS/API)",
      status: tlsProbe.ok ? "ok" : tlsProbe.daysRemaining !== null && tlsProbe.daysRemaining > 0 ? "degraded" : "down",
      latencyMs: null,
      summary: tlsProbe.daysRemaining !== null
        ? `${tlsProbe.domain} · Vence en ${tlsProbe.daysRemaining} días (${tlsProbe.expiresAt?.slice(0, 10)})`
        : tlsProbe.error || "No se pudo leer certificado TLS",
    },
  ];

  const downCount = checks.filter((c) => c.status === "down").length;
  const degradedCount = checks.filter((c) => c.status === "degraded").length;
  return {
    ok: true,
    overallStatus: downCount > 0 ? "critical" : degradedCount > 0 ? "degraded" : "healthy",
    durationMs: Date.now() - started,
    checkedAt: new Date().toISOString(),
    checks,
  };
}

export async function readServiceLogs(
  source: LogSourceId,
  opts: { lines?: number; search?: string; level?: "all" | "error" | "warn" },
) {
  const safeLines = Math.max(20, Math.min(1000, Number(opts.lines || 200)));
  const search = String(opts.search || "").trim().toLowerCase();
  const level = opts.level || "all";

  let rawOutput = "";
  let error: string | null = null;

  if (source === "sadi-core-api" || source === "sadi-openvox-bridge" || source === "postgresql" || source === "coturn") {
    const unit = source === "postgresql" ? "postgresql@17-main" : source;
    const res = await execFileSafe("journalctl", ["-u", unit, "-n", String(safeLines), "--no-pager", "-o", "short-iso"], {
      timeoutMs: 8000,
    });
    rawOutput = res.stdout || res.stderr;
    if (!res.ok && !res.stdout) error = res.stderr.trim();
  } else if (source === "asterisk-vps") {
    const res = await execFileSafe("journalctl", ["-u", "asterisk", "-n", String(safeLines), "--no-pager", "-o", "short-iso"], {
      timeoutMs: 8000,
    });
    const fileTail = await execFileSafe("tail", ["-n", String(Math.min(safeLines, 300)), "/var/log/asterisk/messages.log"], {
      timeoutMs: 5000,
    });
    rawOutput = [res.stdout.trim(), fileTail.ok && fileTail.stdout.trim() ? "--- /var/log/asterisk/messages.log ---\n" + fileTail.stdout.trim() : ""]
      .filter(Boolean)
      .join("\n");
    if (!rawOutput) error = res.stderr.trim() || fileTail.stderr.trim();
  } else if (source === "nginx-error") {
    const res = await execFileSafe("tail", ["-n", String(safeLines), "/var/log/nginx/error.log"], { timeoutMs: 5000 });
    rawOutput = res.stdout;
    if (!res.ok) error = res.stderr.trim();
  } else if (source === "nginx-access") {
    const res = await execFileSafe("tail", ["-n", String(safeLines), "/var/log/nginx/access.log"], { timeoutMs: 5000 });
    rawOutput = res.stdout;
    if (!res.ok) error = res.stderr.trim();
  } else if (source === "issabel-asterisk") {
    const res = await runIssabelSsh(`tail -n ${safeLines} /var/log/asterisk/full 2>/dev/null || tail -n ${safeLines} /var/log/asterisk/messages`, 10000);
    rawOutput = res.stdout;
    if (!res.ok) error = res.stderr.trim() || "No se pudo leer log de Issabel PBX";
  }

  const allLines = rawOutput.split(/\r?\n/).filter((l) => l.length > 0);
  const errorRegex = /(error|err|fatal|critical|exception|failed|unreachable|refused|timeout|denied|500|502|503|401|403)/i;
  const warnRegex = /(warn|warning|retry|cooldown|blocked|degraded|slow|unavail)/i;

  let errorCount = 0;
  let warnCount = 0;
  for (const l of allLines) {
    if (errorRegex.test(l)) errorCount++;
    else if (warnRegex.test(l)) warnCount++;
  }

  const filtered = allLines.filter((l) => {
    if (level === "error" && !errorRegex.test(l)) return false;
    if (level === "warn" && !errorRegex.test(l) && !warnRegex.test(l)) return false;
    if (search && !l.toLowerCase().includes(search)) return false;
    return true;
  });

  return {
    ok: !error,
    source,
    totalLines: allLines.length,
    matchedLines: filtered.length,
    errorCount,
    warnCount,
    lines: filtered.slice(-safeLines),
    error,
    fetchedAt: new Date().toISOString(),
  };
}

export async function listDatabaseBackups() {
  const backupDir = "/opt/sadi/backups";
  try {
    const files = await fs.readdir(backupDir);
    const items = await Promise.all(
      files
        .filter((f) => /^sadi_pg17_[0-9_]+\.sql\.gz$/.test(f))
        .map(async (f) => {
          const st = await fs.stat(path.join(backupDir, f));
          return {
            filename: f,
            sizeBytes: st.size,
            createdAt: st.mtime.toISOString(),
          };
        }),
    );
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return items;
  } catch {
    return [];
  }
}

export async function repairOpenVoxHardwarePort(port: number) {
  const safePort = Math.max(1, Math.min(32, Math.round(port)));
  const cleanRes = await runOpenVoxSsh(`asterisk -rx "gsm clean sms ${safePort}"`, 8000);
  const resetRes = await runOpenVoxSsh(`asterisk -rx "gsm power reset ${safePort}"`, 10000);
  return {
    hardwareReachable: cleanRes.ok || resetRes.ok,
    smsQueuePurged: cleanRes.ok,
    modemResetAttempted: true,
    modemResetOk: resetRes.ok,
    rawOutput: [cleanRes.stdout.trim(), resetRes.stdout.trim()].filter(Boolean).join(" | ") || null,
    error: !cleanRes.ok && !resetRes.ok ? (cleanRes.stderr.trim() || resetRes.stderr.trim() || "OpenVox fuera de línea") : null,
  };
}
