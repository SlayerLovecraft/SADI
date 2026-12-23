import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import type { PgEngine } from "../db/pgEngine.ts";
import {
  LOG_SOURCES,
  MANAGED_SERVICES,
  getIssabelSnapshot,
  getManagedServicesStatus,
  getOpenVoxLiveStatus,
  getSystemMetrics,
  getTlsCertificateStatus,
  getVpsAsteriskSnapshot,
  listDatabaseBackups,
  readServiceLogs,
  repairOpenVoxHardwarePort,
  runFull360Diagnostics,
  type LogSourceId,
} from "./opsDiagnostics.ts";
import {
  execFileSafe,
  extractClientIp,
  generateIncidentCode,
  recordOpsAudit,
  requireOpsAuth,
  requireOpsRole,
  runIssabelSsh,
  runOpenVoxSsh,
  signOpsToken,
  type OpsRequest,
  type OpsRole,
} from "./opsSecurity.ts";
import {
  DUMMY_BCRYPT_HASH,
  createRateLimiter,
  generateTraceId,
} from "../security/securityMiddleware.ts";
import { invalidateSessionCache } from "../auth/authRouter.ts";
import { createCoordinatorRouter } from "./coordinator/coordinatorRouter.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_HOSPITAL_ID = "def18888-4d62-4ba8-ac78-19b9f5f2a6a8";
const SOFTPHONE_PORTS = new Set([13, 30, 31, 32]);
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;

export function createOpsRouter(engine: PgEngine): Router {
  const router = Router();
  const auth = requireOpsAuth(engine);
  const canOperate = requireOpsRole(engine, "noc_superadmin", "noc_engineer");
  const superOnly = requireOpsRole(engine, "noc_superadmin");

  const opsLoginRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    keyPrefix: "ops_login",
    message: "Demasiados intentos de acceso NOC. Intenta nuevamente en unos minutos.",
  });

  // ============================================================================
  // 1. AUTENTICACIÓN EXCLUSIVA NOC (100% AISLADA DE auth.users / HOSPITALES)
  // ============================================================================
  router.post("/auth/login", opsLoginRateLimit, async (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (!username || !password) {
        return res.status(400).json({ ok: false, error: "Usuario y contraseña NOC requeridos" });
      }

      const { rows } = await engine.pool.query(
        `SELECT id, username, display_name, email, role, password_hash, is_active,
                must_rotate_password, failed_attempts, locked_until
         FROM sadi_ops.operators
         WHERE lower(username) = $1
         LIMIT 1`,
        [username],
      );
      const op = rows[0];
      if (!op) {
        // AUTH-002: Comparación en tiempo constante para evitar enumeración por latencia
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        await recordOpsAudit(engine, req, {
          operatorId: null,
          operatorUsername: username,
          action: "auth.login_failed",
          severity: "warning",
          status: "denied",
          details: { reason: "unknown_operator" },
        });
        return res.status(401).json({ ok: false, error: "Credenciales NOC inválidas" });
      }

      if (!op.is_active) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        await recordOpsAudit(engine, req, {
          operatorId: op.id,
          operatorUsername: op.username,
          action: "auth.login_blocked",
          severity: "warning",
          status: "denied",
          details: { reason: "inactive_operator" },
        });
        // AUTH-002: Devolver 401 genérico sin revelar estado de la cuenta
        return res.status(401).json({ ok: false, error: "Credenciales NOC inválidas" });
      }

      if (op.locked_until && new Date(op.locked_until).getTime() > Date.now()) {
        const minsLeft = Math.ceil((new Date(op.locked_until).getTime() - Date.now()) / 60000);
        await recordOpsAudit(engine, req, {
          operatorId: op.id,
          operatorUsername: op.username,
          action: "auth.login_locked",
          severity: "warning",
          status: "denied",
          details: { minsLeft },
        });
        return res.status(429).json({
          ok: false,
          error: `Cuenta bloqueada temporalmente por seguridad. Reintenta en ${minsLeft} min.`,
        });
      }

      const valid = await bcrypt.compare(password, op.password_hash);
      if (!valid) {
        const nextFails = Number(op.failed_attempts || 0) + 1;
        const lockUntil = nextFails >= MAX_FAILED_LOGINS
          ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString()
          : null;
        await engine.pool.query(
          `UPDATE sadi_ops.operators
           SET failed_attempts = $1, locked_until = $2, updated_at = now()
           WHERE id = $3`,
          [nextFails, lockUntil, op.id],
        );
        await recordOpsAudit(engine, req, {
          operatorId: op.id,
          operatorUsername: op.username,
          action: "auth.login_failed",
          severity: lockUntil ? "critical" : "warning",
          status: "denied",
          details: { failedAttempts: nextFails, locked: Boolean(lockUntil) },
        });
        return res.status(401).json({
          ok: false,
          error: lockUntil
            ? `Demasiados intentos fallidos. Cuenta bloqueada por ${LOCKOUT_MINUTES} minutos.`
            : "Credenciales NOC inválidas",
        });
      }

      const jti = crypto.randomUUID();
      const signed = signOpsToken({
        sub: op.id,
        username: op.username,
        role: op.role as OpsRole,
        jti,
      });
      const ip = extractClientIp(req);
      const ua = String(req.headers["user-agent"] || "").slice(0, 280);

      await engine.pool.query(
        `INSERT INTO sadi_ops.sessions (operator_id, token_jti, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [op.id, jti, ip, ua, signed.expiresAt],
      );
      await engine.pool.query(
        `UPDATE sadi_ops.operators
         SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), last_login_ip = $1, updated_at = now()
         WHERE id = $2`,
        [ip, op.id],
      );

      await recordOpsAudit(engine, req, {
        operatorId: op.id,
        operatorUsername: op.username,
        action: "auth.login_ok",
        severity: "info",
        status: "ok",
        details: { role: op.role },
      });

      return res.json({
        ok: true,
        token: signed.token,
        expiresIn: signed.expiresIn,
        expiresAt: signed.expiresAt,
        operator: {
          id: op.id,
          username: op.username,
          displayName: op.display_name,
          email: op.email,
          role: op.role,
          mustRotatePassword: Boolean(op.must_rotate_password),
        },
      });
    } catch (err: any) {
      const traceId = generateTraceId("SADI-OPS");
      console.error(`[${traceId}] /ops/auth/login error:`, err);
      return res.status(500).json({ ok: false, error: `Error interno de autenticación NOC. Referencia: ${traceId}` });
    }
  });

  router.get("/auth/me", auth, async (req: Request, res: Response) => {
    const op = (req as OpsRequest).opsOperator!;
    return res.json({ ok: true, operator: op });
  });

  router.post("/auth/logout", auth, async (req: Request, res: Response) => {
    const op = (req as OpsRequest).opsOperator!;
    await engine.pool.query("UPDATE sadi_ops.sessions SET revoked_at = now() WHERE id = $1", [op.sessionId]);
    await recordOpsAudit(engine, req, { action: "auth.logout", severity: "info", status: "ok" });
    return res.json({ ok: true });
  });

  router.post("/auth/change-password", auth, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const currentPassword = String(req.body?.currentPassword || "");
      const newPassword = String(req.body?.newPassword || "");
      if (newPassword.length < 10) {
        return res.status(400).json({ ok: false, error: "La nueva contraseña NOC debe tener al menos 10 caracteres." });
      }
      const { rows } = await engine.pool.query("SELECT password_hash FROM sadi_ops.operators WHERE id = $1", [op.id]);
      if (!rows[0] || !(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
        return res.status(400).json({ ok: false, error: "La contraseña actual es incorrecta." });
      }
      const nextHash = await bcrypt.hash(newPassword, 12);
      await engine.pool.query(
        "UPDATE sadi_ops.operators SET password_hash = $1, must_rotate_password = false, updated_at = now() WHERE id = $2",
        [nextHash, op.id],
      );
      await recordOpsAudit(engine, req, {
        action: "auth.password_changed",
        target: op.username,
        severity: "warning",
        status: "ok",
      });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cambiando contraseña" });
    }
  });

  // ============================================================================
  // 2. RESUMEN EJECUTIVO & DIAGNÓSTICO 360°
  // ============================================================================
  router.get("/overview", auth, async (_req: Request, res: Response) => {
    try {
      const [system, services, tls, vpsAst, dbRes, incidentsRes, portsRes, stuckRes] = await Promise.all([
        getSystemMetrics(),
        getManagedServicesStatus(),
        getTlsCertificateStatus(),
        getVpsAsteriskSnapshot(),
        engine.pool.query(`
          SELECT
            current_database() AS db_name,
            pg_database_size(current_database()) AS db_bytes,
            (SELECT count(*)::int FROM pg_stat_activity) AS active_connections,
            (SELECT count(*)::bigint FROM public.patients) AS total_patients,
            (SELECT count(*)::bigint FROM public.staff) AS total_staff,
            (SELECT count(*)::int FROM public.hospitals) AS total_hospitals,
            (SELECT count(*)::int FROM public.hospitals WHERE COALESCE(is_active, true) = true) AS active_hospitals,
            (SELECT count(*)::int FROM public.hospitals WHERE COALESCE(wants_whatsapp_addon, false) = true) AS whatsapp_addon_requests,
            (SELECT count(*)::bigint FROM public.appointments WHERE created_at >= now() - interval '24 hours') AS appointments_24h,
            (SELECT count(*)::bigint FROM public.vapi_agent_sessions WHERE created_at >= now() - interval '24 hours') AS vapi_calls_24h,
            (SELECT count(*)::bigint FROM public.openvox_sms_dispatches WHERE created_at >= now() - interval '24 hours') AS sms_24h,
            (SELECT count(*)::bigint FROM public.manual_nurse_calls WHERE created_at >= now() - interval '24 hours') AS softphone_calls_24h
        `),
        engine.pool.query(`
          SELECT
            count(*) FILTER (WHERE status IN ('open', 'investigating'))::int AS open_incidents,
            count(*) FILTER (WHERE status IN ('open', 'investigating') AND severity = 'P1')::int AS p1_incidents
          FROM sadi_ops.incidents
        `),
        engine.pool.query(`
          SELECT
            count(*)::int AS total_gsm,
            count(*) FILTER (WHERE is_active AND NOT is_blocked)::int AS healthy_gsm,
            count(*) FILTER (WHERE is_blocked)::int AS blocked_gsm,
            count(*) FILTER (WHERE cooldown_until IS NOT NULL AND cooldown_until > now())::int AS cooldown_gsm,
            (SELECT count(*)::int FROM public.manual_caller_ports WHERE busy = true) AS busy_softphones
          FROM public.openvox_gsm_ports
        `),
        engine.pool.query(`
          SELECT
            (SELECT count(*)::int FROM public.vapi_agent_sessions
             WHERE estado_llamada IN ('en_curso', 'programada') AND updated_at < now() - interval '15 minutes') AS stuck_vapi_calls,
            (SELECT count(*)::int FROM public.openvox_sms_dispatches
             WHERE status IN ('sending', 'failed_all_ports') AND created_at >= now() - interval '24 hours') AS failed_or_stuck_sms
        `),
      ]);

      const backups = await listDatabaseBackups();
      const dbRow = dbRes.rows[0] || {};
      const catalog = engine.getCatalogSummary();

      return res.json({
        ok: true,
        system,
        services,
        tls,
        vpsAsterisk: {
          ok: vpsAst.ok,
          endpointsCount: vpsAst.endpoints.length,
          activeChannelsCount: vpsAst.activeChannels.length,
          issabelTrunk:
            vpsAst.contacts.find((c) => c.endpoint === "issabel-pbx" || c.endpoint === "issabel-pbx-aor") || null,
          webrtcContacts: vpsAst.contacts.filter((c) => c.endpoint.startsWith("caller")),
        },
        database: {
          name: dbRow.db_name || "sadi",
          sizeBytes: Number(dbRow.db_bytes || 0),
          activeConnections: Number(dbRow.active_connections || 0),
          totalPatients: Number(dbRow.total_patients || 0),
          totalStaff: Number(dbRow.total_staff || 0),
          totalHospitals: Number(dbRow.total_hospitals || 0),
          activeHospitals: Number(dbRow.active_hospitals || 0),
          whatsappAddonRequests: Number(dbRow.whatsapp_addon_requests || 0),
          catalogTables: catalog.tablesCount,
          catalogRpcs: catalog.rpcsCount,
          latestBackup: backups[0] || null,
          backupCount: backups.length,
        },
        activity24h: {
          appointments: Number(dbRow.appointments_24h || 0),
          vapiCalls: Number(dbRow.vapi_calls_24h || 0),
          smsDispatches: Number(dbRow.sms_24h || 0),
          softphoneCalls: Number(dbRow.softphone_calls_24h || 0),
        },
        portsSummary: portsRes.rows[0] || {},
        alertsSummary: {
          ...(incidentsRes.rows[0] || {}),
          ...(stuckRes.rows[0] || {}),
        },
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando resumen NOC" });
    }
  });

  router.post("/diagnostics/run", auth, async (req: Request, res: Response) => {
    try {
      const report = await runFull360Diagnostics(engine);
      await recordOpsAudit(engine, req, {
        action: "diagnostics.run_360",
        severity: report.overallStatus === "critical" ? "warning" : "info",
        status: "ok",
        details: { overallStatus: report.overallStatus, durationMs: report.durationMs },
      });
      return res.json(report);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error ejecutando diagnóstico 360" });
    }
  });

  // ============================================================================
  // 3. GATEWAY OPENVOX 32 PUERTOS, SOFTPHONE 29-32, ASTERISK VPS E ISSABEL PBX
  // ============================================================================
  router.get("/telephony/overview", auth, async (_req: Request, res: Response) => {
    try {
      const [gsmRes, softRes, vpsAst, issabel, openvox] = await Promise.all([
        engine.pool.query(
          `SELECT id, hospital_id, port_number, operator_name, sim_iccid, signal_rssi,
                  is_active, is_blocked, consecutive_failures, cooldown_until, last_error,
                  last_sms_sent_at, updated_at
           FROM public.openvox_gsm_ports
           WHERE hospital_id = $1
           ORDER BY port_number ASC`,
          [DEFAULT_HOSPITAL_ID],
        ),
        engine.pool.query(
          `SELECT port_number, label, role, caller_number, sip_dial_prefix, operator_name,
                  is_active, busy, active_call_id, active_doctor_id, active_doctor_name,
                  active_patient_name, last_call_at, updated_at
           FROM public.manual_caller_ports
           ORDER BY port_number ASC`,
        ),
        getVpsAsteriskSnapshot(),
        getIssabelSnapshot(),
        getOpenVoxLiveStatus(),
      ]);

      const softMap = new Map<number, any>();
      for (const s of softRes.rows) softMap.set(Number(s.port_number), s);

      const ports = gsmRes.rows.map((p: any) => {
        const portNum = Number(p.port_number);
        const live = openvox.ports?.[String(portNum)] || null;
        const soft = softMap.get(portNum) || null;
        const isSoftphone = SOFTPHONE_PORTS.has(portNum);
        const pjsipEndpoint = isSoftphone
          ? vpsAst.endpoints.find((e) => e.name === `caller${portNum}`) || null
          : null;
        const pjsipContact = isSoftphone
          ? vpsAst.contacts.find((c) => c.endpoint === `caller${portNum}`) || null
          : null;
        return {
          ...p,
          port_number: portNum,
          pool: isSoftphone ? "softphone_pc" : "automated_ai_sms",
          liveHardware: live,
          softphone: soft,
          pjsipEndpoint,
          pjsipContact,
        };
      });

      return res.json({
        ok: true,
        ports,
        vpsAsterisk: vpsAst,
        issabel,
        openvox,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando telefonía" });
    }
  });

  // Reparación completa de un puerto específico (BD + Purga SMS + Reset módem OpenVox + Liberación WebRTC)
  router.post("/telephony/ports/:port/repair", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const port = Number(req.params.port);
      if (!Number.isInteger(port) || port < 1 || port > 32) {
        return res.status(400).json({ ok: false, error: "Número de puerto inválido (debe ser 1..32)" });
      }
      const includeHardwareReset = req.body?.hardwareReset !== false;

      // 1. Limpiar bloqueos, fallos y cooldown en BD
      await engine.pool.query(
        `UPDATE public.openvox_gsm_ports
         SET is_active = true, is_blocked = false, consecutive_failures = 0,
             cooldown_until = NULL, last_error = NULL, updated_at = now()
         WHERE hospital_id = $1 AND port_number = $2`,
        [DEFAULT_HOSPITAL_ID, port],
      );

      // 2. Si es puerto Softphone (13, 30-32), liberar lock y colgar canal huérfano si existe
      let softphoneReleased = false;
      const hungupChannels: string[] = [];
      if (SOFTPHONE_PORTS.has(port)) {
        await engine.pool.query(
          `UPDATE public.manual_caller_ports
           SET is_active = true, busy = false, active_call_id = NULL,
               active_doctor_id = NULL, active_doctor_name = NULL, active_patient_name = NULL,
               updated_at = now()
           WHERE port_number = $1`,
          [port],
        );
        softphoneReleased = true;
        const ast = await getVpsAsteriskSnapshot();
        for (const ch of ast.activeChannels) {
          if (ch.channel.toLowerCase().includes(`caller${port}`)) {
            await execFileSafe("asterisk", ["-rx", `channel request hangup ${ch.channel}`], { timeoutMs: 5000 });
            hungupChannels.push(ch.channel);
          }
        }
      }

      // 3. Intentar purga SMS + reset módem directamente en hardware OpenVox si está en línea
      const hardware = includeHardwareReset ? await repairOpenVoxHardwarePort(port) : null;

      await recordOpsAudit(engine, req, {
        action: "telephony.port_repaired",
        target: `SIM-${port}`,
        severity: "warning",
        status: "ok",
        details: { port, softphoneReleased, hungupChannels, hardware },
      });

      return res.json({
        ok: true,
        port,
        dbReset: true,
        softphoneReleased,
        hungupChannels,
        hardware,
        message: hardware?.hardwareReachable
          ? `Puerto SIM ${port} reparado en BD y reiniciado en hardware OpenVox.`
          : `Puerto SIM ${port} reparado y desbloqueado en BD${softphoneReleased ? " + Softphone liberado" : ""}. (OpenVox físico sin respuesta SSH en este momento).`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error reparando puerto" });
    }
  });

  router.post("/telephony/ports/:port/toggle", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const port = Number(req.params.port);
      if (!Number.isInteger(port) || port < 1 || port > 32) {
        return res.status(400).json({ ok: false, error: "Puerto inválido (1..32)" });
      }
      const isActive = typeof req.body?.is_active === "boolean" ? req.body.is_active : undefined;
      const isBlocked = typeof req.body?.is_blocked === "boolean" ? req.body.is_blocked : undefined;
      const operatorName = typeof req.body?.operator_name === "string" ? req.body.operator_name.trim().slice(0, 80) : undefined;

      const sets: string[] = ["updated_at = now()"];
      const vals: any[] = [];
      let idx = 1;
      if (isActive !== undefined) { sets.push(`is_active = $${idx++}`); vals.push(isActive); }
      if (isBlocked !== undefined) { sets.push(`is_blocked = $${idx++}`); vals.push(isBlocked); }
      if (operatorName !== undefined && operatorName.length > 0) { sets.push(`operator_name = $${idx++}`); vals.push(operatorName); }
      vals.push(DEFAULT_HOSPITAL_ID, port);

      await engine.pool.query(
        `UPDATE public.openvox_gsm_ports SET ${sets.join(", ")} WHERE hospital_id = $${idx++} AND port_number = $${idx}`,
        vals,
      );
      if (SOFTPHONE_PORTS.has(port) && isActive !== undefined) {
        await engine.pool.query(
          "UPDATE public.manual_caller_ports SET is_active = $1, updated_at = now() WHERE port_number = $2",
          [isActive, port],
        );
      }

      await recordOpsAudit(engine, req, {
        action: "telephony.port_toggled",
        target: `SIM-${port}`,
        severity: "info",
        status: "ok",
        details: { port, isActive, isBlocked, operatorName },
      });

      return res.json({ ok: true, port });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error actualizando puerto" });
    }
  });

  router.post("/telephony/ports/:port/purge-sms", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const port = Number(req.params.port);
      if (!Number.isInteger(port) || port < 1 || port > 32) {
        return res.status(400).json({ ok: false, error: "Puerto inválido (1..32)" });
      }
      const sshRes = await runOpenVoxSsh(`asterisk -rx "gsm clean sms ${port}"`, 8000);
      await recordOpsAudit(engine, req, {
        action: "telephony.port_sms_purged",
        target: `SIM-${port}`,
        severity: "info",
        status: sshRes.ok ? "ok" : "error",
        details: { stdout: sshRes.stdout.slice(0, 300), stderr: sshRes.stderr.slice(0, 300) },
      });
      return res.json({
        ok: sshRes.ok,
        port,
        output: sshRes.stdout.trim() || sshRes.stderr.trim(),
        error: sshRes.ok ? null : "OpenVox inaccesible por SSH para purga de cola SMS",
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error purgando SMS" });
    }
  });

  router.post("/telephony/ports/repair-all-blocked", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const { rowCount } = await engine.pool.query(
        `UPDATE public.openvox_gsm_ports
         SET is_blocked = false, consecutive_failures = 0, cooldown_until = NULL, last_error = NULL, updated_at = now()
         WHERE hospital_id = $1 AND (is_blocked = true OR consecutive_failures > 0 OR cooldown_until IS NOT NULL)`,
        [DEFAULT_HOSPITAL_ID],
      );
      await recordOpsAudit(engine, req, {
        action: "telephony.repair_all_blocked",
        target: "openvox_gsm_ports",
        severity: "warning",
        status: "ok",
        details: { repairedCount: rowCount || 0 },
      });
      return res.json({ ok: true, repairedCount: rowCount || 0 });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error en reparación masiva" });
    }
  });

  router.post("/telephony/ports/sync-hardware", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const live = await getOpenVoxLiveStatus();
      if (!live.reachable) {
        return res.status(502).json({ ok: false, error: live.error || "OpenVox no alcanzable" });
      }
      let synced = 0;
      for (const [pStr, info] of Object.entries<any>(live.ports || {})) {
        const p = Number(pStr);
        if (!Number.isInteger(p) || p < 1 || p > 32) continue;
        await engine.pool.query(
          `UPDATE public.openvox_gsm_ports
           SET signal_rssi = $1, operator_name = COALESCE(NULLIF($2, ''), operator_name),
               is_active = $3, updated_at = now()
           WHERE hospital_id = $4 AND port_number = $5`,
          [Number(info.rssi || 0), String(info.operator || ""), Boolean(info.registered), DEFAULT_HOSPITAL_ID, p],
        );
        synced++;
      }
      await recordOpsAudit(engine, req, {
        action: "telephony.sync_hardware",
        target: live.gatewayHost,
        severity: "info",
        status: "ok",
        details: { synced },
      });
      return res.json({ ok: true, synced, live });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error sincronizando hardware" });
    }
  });

  router.post("/telephony/pbx/reload", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const target = String(req.body?.target || "");
      let execRes;
      if (target === "vps_pjsip") {
        execRes = await execFileSafe("asterisk", ["-rx", "module reload res_pjsip.so"], { timeoutMs: 8000 });
      } else if (target === "vps_dialplan") {
        execRes = await execFileSafe("asterisk", ["-rx", "dialplan reload"], { timeoutMs: 8000 });
      } else if (target === "issabel_sip") {
        execRes = await runIssabelSsh('asterisk -rx "sip reload"', 10000);
      } else if (target === "issabel_dialplan") {
        execRes = await runIssabelSsh('asterisk -rx "dialplan reload"', 10000);
      } else {
        return res.status(400).json({ ok: false, error: "Destino de recarga no permitido" });
      }

      await recordOpsAudit(engine, req, {
        action: "telephony.pbx_reload",
        target,
        severity: "warning",
        status: execRes.ok ? "ok" : "error",
        details: { stdout: execRes.stdout.slice(0, 400), stderr: execRes.stderr.slice(0, 400) },
      });
      return res.json({
        ok: execRes.ok,
        target,
        output: execRes.stdout.trim() || execRes.stderr.trim(),
        error: execRes.ok ? null : execRes.stderr.trim(),
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error recargando PBX" });
    }
  });

  router.post("/telephony/pbx/hangup", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const node = String(req.body?.node || "");
      const channel = String(req.body?.channel || "").trim();
      if (!/^[A-Za-z0-9_./:@+-]{4,120}$/.test(channel)) {
        return res.status(400).json({ ok: false, error: "Identificador de canal Asterisk inválido" });
      }
      let execRes;
      if (node === "vps") {
        execRes = await execFileSafe("asterisk", ["-rx", `channel request hangup ${channel}`], { timeoutMs: 6000 });
      } else if (node === "issabel") {
        execRes = await runIssabelSsh(`asterisk -rx "channel request hangup ${channel}"`, 8000);
      } else {
        return res.status(400).json({ ok: false, error: "Nodo inválido (vps | issabel)" });
      }

      await recordOpsAudit(engine, req, {
        action: "telephony.channel_hangup",
        target: `${node}:${channel}`,
        severity: "warning",
        status: execRes.ok ? "ok" : "error",
        details: { output: execRes.stdout.slice(0, 300) },
      });
      return res.json({ ok: execRes.ok, node, channel, output: execRes.stdout.trim() || execRes.stderr.trim() });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error colgando canal" });
    }
  });

  // ============================================================================
  // 4. VISOR DE LOGS EN TIEMPO REAL
  // ============================================================================
  router.get("/logs", auth, async (req: Request, res: Response) => {
    try {
      const sourceRaw = String(req.query.source || "sadi-core-api") as LogSourceId;
      const validIds = new Set<string>(LOG_SOURCES.map((s) => s.id));
      if (!validIds.has(sourceRaw)) {
        return res.status(400).json({ ok: false, error: "Fuente de logs no permitida" });
      }
      const lines = Number(req.query.lines || 200);
      const search = String(req.query.search || "");
      const levelRaw = String(req.query.level || "all");
      const level = levelRaw === "error" || levelRaw === "warn" ? levelRaw : "all";

      const result = await readServiceLogs(sourceRaw, { lines, search, level });
      return res.json({ ...result, availableSources: LOG_SOURCES });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error leyendo logs" });
    }
  });

  // ============================================================================
  // 5. SERVICIOS DEL SERVIDOR, BASE DE DATOS POSTGRESQL 17 Y RESPALDOS
  // ============================================================================
  router.get("/services", auth, async (_req: Request, res: Response) => {
    try {
      const [services, system] = await Promise.all([getManagedServicesStatus(), getSystemMetrics()]);
      return res.json({ ok: true, services, system });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error leyendo servicios" });
    }
  });

  router.post("/services/:name/restart", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const name = String(req.params.name || "");
      const svc = MANAGED_SERVICES.find((s) => s.name === name);
      if (!svc) {
        return res.status(400).json({ ok: false, error: "Servicio no gestionado por SADI NOC" });
      }
      if (!svc.restartable) {
        return res.status(400).json({
          ok: false,
          error: `Por seguridad, ${svc.name} no admite reinicio remoto directo desde el panel.`,
        });
      }

      if (name === "sadi-core-api") {
        await recordOpsAudit(engine, req, {
          action: "service.restart_self",
          target: name,
          severity: "critical",
          status: "ok",
          details: { delayedMs: 700 },
        });
        res.json({
          ok: true,
          service: name,
          delayed: true,
          message: "Reinicio controlado de sadi-core-api programado (reconexión automática en ~3s).",
        });
        setTimeout(() => {
          execFileSafe("systemctl", ["restart", "sadi-core-api"], { timeoutMs: 15000 }).catch(() => null);
        }, 700);
        return;
      }

      const result = await execFileSafe("systemctl", ["restart", name], { timeoutMs: 15000 });
      await recordOpsAudit(engine, req, {
        action: "service.restart",
        target: name,
        severity: "critical",
        status: result.ok ? "ok" : "error",
        details: { durationMs: result.durationMs, stderr: result.stderr.slice(0, 400) },
      });
      return res.json({
        ok: result.ok,
        service: name,
        durationMs: result.durationMs,
        error: result.ok ? null : result.stderr.trim(),
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error reiniciando servicio" });
    }
  });

  router.get("/db/stats", auth, async (_req: Request, res: Response) => {
    try {
      const [dbInfo, tablesRes, activityRes, cacheRes, backups, cronRes] = await Promise.all([
        engine.pool.query(`
          SELECT current_database() AS db_name, version() AS pg_version,
                 pg_database_size(current_database()) AS db_bytes,
                 (SELECT count(*)::int FROM pg_stat_activity) AS total_conns,
                 (SELECT count(*)::int FROM pg_stat_activity WHERE state = 'active') AS active_conns
        `),
        engine.pool.query(`
          SELECT schemaname AS schema_name, relname AS table_name,
                 n_live_tup::bigint AS live_rows,
                 n_dead_tup::bigint AS dead_rows,
                 pg_total_relation_size(relid)::bigint AS total_bytes,
                 last_analyze, last_autoanalyze, last_autovacuum
          FROM pg_stat_user_tables
          ORDER BY pg_total_relation_size(relid) DESC
          LIMIT 25
        `),
        engine.pool.query(`
          SELECT pid, usename, state, wait_event_type, wait_event,
                 EXTRACT(EPOCH FROM (now() - query_start))::int AS duration_sec,
                 LEFT(query, 240) AS query_preview
          FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
          ORDER BY query_start ASC NULLS LAST
          LIMIT 25
        `),
        engine.pool.query(`
          SELECT
            (SELECT count(*)::int FROM public.dashboard_stats_cache) AS dashboard_cache_rows,
            (SELECT max(updated_at) FROM public.dashboard_stats_cache) AS dashboard_cache_updated_at,
            (SELECT count(*)::int FROM public.cronograma_summary_cache) AS cronograma_cache_rows,
            (SELECT max(updated_at) FROM public.cronograma_summary_cache) AS cronograma_cache_updated_at
        `).catch(() => ({ rows: [{}] })),
        listDatabaseBackups(),
        execFileSafe("crontab", ["-l"], { timeoutMs: 4000 }),
      ]);

      return res.json({
        ok: true,
        info: dbInfo.rows[0] || {},
        catalog: engine.getCatalogSummary(),
        tables: tablesRes.rows,
        activeQueries: activityRes.rows,
        caches: cacheRes.rows[0] || {},
        backups,
        backupCronLine:
          cronRes.stdout
            .split(/\r?\n/)
            .find((l) => l.includes("sadi_pg_backup.sh")) || null,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error leyendo estadísticas de PostgreSQL" });
    }
  });

  router.post("/db/reload-catalog", auth, canOperate, async (req: Request, res: Response) => {
    try {
      await engine.loadCatalog();
      const summary = engine.getCatalogSummary();
      await recordOpsAudit(engine, req, { action: "db.reload_catalog", target: "sadi-core-api", details: summary });
      return res.json({ ok: true, catalog: summary });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error recargando catálogo" });
    }
  });

  router.post("/db/refresh-caches", auth, canOperate, async (req: Request, res: Response) => {
    try {
      await engine.pool.query("TRUNCATE TABLE public.dashboard_stats_cache, public.cronograma_summary_cache");
      await recordOpsAudit(engine, req, {
        action: "db.refresh_caches",
        target: "dashboard_stats_cache,cronograma_summary_cache",
        severity: "info",
      });
      return res.json({ ok: true, message: "Cachés de analíticas y cronograma limpiadas para recálculo inmediato." });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error limpiando cachés" });
    }
  });

  router.post("/db/analyze", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const t0 = Date.now();
      await engine.pool.query("ANALYZE");
      const durationMs = Date.now() - t0;
      await recordOpsAudit(engine, req, { action: "db.analyze", target: "sadi", details: { durationMs } });
      return res.json({ ok: true, durationMs, message: `ANALYZE completado en ${durationMs} ms.` });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error ejecutando ANALYZE" });
    }
  });

  router.post("/db/cancel-query", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const pid = Number(req.body?.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        return res.status(400).json({ ok: false, error: "PID de PostgreSQL inválido" });
      }
      const { rows } = await engine.pool.query("SELECT pg_cancel_backend($1) AS cancelled", [pid]);
      await recordOpsAudit(engine, req, {
        action: "db.cancel_query",
        target: `pid:${pid}`,
        severity: "warning",
        details: { cancelled: Boolean(rows[0]?.cancelled) },
      });
      return res.json({ ok: true, pid, cancelled: Boolean(rows[0]?.cancelled) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cancelando consulta" });
    }
  });

  router.post("/db/backups/create", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const execRes = await execFileSafe("/opt/sadi/sadi_pg_backup.sh", [], { timeoutMs: 120000 });
      const backups = await listDatabaseBackups();
      await recordOpsAudit(engine, req, {
        action: "db.backup_create",
        target: backups[0]?.filename || "sadi",
        severity: "info",
        status: execRes.ok ? "ok" : "error",
        details: { durationMs: execRes.durationMs, output: execRes.stdout.trim() },
      });
      if (!execRes.ok) {
        return res.status(500).json({ ok: false, error: execRes.stderr.trim() || "Error generando respaldo" });
      }
      return res.json({ ok: true, durationMs: execRes.durationMs, latest: backups[0] || null, backups });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error creando respaldo" });
    }
  });

  router.get("/db/backups/:filename/download", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const safeName = path.basename(String(req.params.filename || ""));
      if (!/^sadi_pg17_[0-9_]+\.sql\.gz$/.test(safeName)) {
        return res.status(400).json({ ok: false, error: "Nombre de respaldo inválido" });
      }
      const fullPath = path.join("/opt/sadi/backups", safeName);
      if (!fs.existsSync(fullPath)) {
        return res.status(404).json({ ok: false, error: "Respaldo no encontrado" });
      }
      await recordOpsAudit(engine, req, {
        action: "db.backup_download",
        target: safeName,
        severity: "warning",
        status: "ok",
      });
      return res.download(fullPath, safeName);
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error descargando respaldo" });
    }
  });

  // ============================================================================
  // 6. PARÁMETROS DEL MOTOR DE AUTOMATIZACIÓN (EXCLUSIVO SADI) & PRUEBAS DE CANAL
  // ============================================================================
  router.get("/automation/config", auth, async (_req: Request, res: Response) => {
    try {
      const { rows } = await engine.pool.query(
        "SELECT * FROM public.ivr_anti_voicemail_config WHERE hospital_id = $1 LIMIT 1",
        [DEFAULT_HOSPITAL_ID],
      );
      return res.json({
        ok: true,
        config: rows[0] || null,
        runtimeEnvSummary: {
          vapiAssistantId: process.env.VAPI_ASSISTANT_ID || null,
          vapiPhoneNumberId: process.env.VAPI_PHONE_NUMBER_ID || null,
          webrtcWssUrl: process.env.SADI_WEBRTC_WSS_URL || null,
          smtpHost: process.env.SMTP_HOST || null,
          smtpFrom: process.env.SMTP_FROM || null,
          campaignSendMax: Number(process.env.CAMPAIGN_SEND_MAX || 200),
          openvoxGatewayHost: process.env.OPENVOX_SSH_HOST || process.env.OPENVOX_GATEWAY_HOST || null,
          issabelHost: process.env.ISSABEL_SSH_HOST || null,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error leyendo parámetros del motor" });
    }
  });

  router.put("/automation/config", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const timeoutSec = Math.max(10, Math.min(30, Math.round(Number(body.pre_answer_ring_timeout_sec ?? 19))));
      const provider = ["vapi", "google", "openai"].includes(String(body.voicemail_provider))
        ? String(body.voicemail_provider)
        : "vapi";
      const action = ["hangup_silent", "drop_message_last_try"].includes(String(body.voicemail_action))
        ? String(body.voicemail_action)
        : "hangup_silent";
      const backoffStart = Math.max(0.5, Math.min(10, Number(body.backoff_start_seconds ?? 1.5)));
      const backoffFreq = Math.max(2.5, Math.min(15, Number(body.backoff_frequency_seconds ?? 2.5)));
      const backoffRetries = Math.max(1, Math.min(6, Math.round(Number(body.backoff_max_retries ?? 3))));
      const beepMax = Math.max(0, Math.min(30, Math.round(Number(body.beep_max_await_seconds ?? 0))));

      const { rows } = await engine.pool.query(
        `INSERT INTO public.ivr_anti_voicemail_config (
           hospital_id, anti_voicemail_enabled, early_media_pre_answer, pre_answer_ring_timeout_sec,
           sip_cancel_on_183_voicemail, voicemail_provider, backoff_start_seconds, backoff_frequency_seconds,
           backoff_max_retries, beep_max_await_seconds, voicemail_action, auto_requeue_next_tanda,
           auto_sms_fallback_exhausted, ari_gateway_host, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
         ON CONFLICT (hospital_id) DO UPDATE SET
           anti_voicemail_enabled = EXCLUDED.anti_voicemail_enabled,
           early_media_pre_answer = EXCLUDED.early_media_pre_answer,
           pre_answer_ring_timeout_sec = EXCLUDED.pre_answer_ring_timeout_sec,
           sip_cancel_on_183_voicemail = EXCLUDED.sip_cancel_on_183_voicemail,
           voicemail_provider = EXCLUDED.voicemail_provider,
           backoff_start_seconds = EXCLUDED.backoff_start_seconds,
           backoff_frequency_seconds = EXCLUDED.backoff_frequency_seconds,
           backoff_max_retries = EXCLUDED.backoff_max_retries,
           beep_max_await_seconds = EXCLUDED.beep_max_await_seconds,
           voicemail_action = EXCLUDED.voicemail_action,
           auto_requeue_next_tanda = EXCLUDED.auto_requeue_next_tanda,
           auto_sms_fallback_exhausted = EXCLUDED.auto_sms_fallback_exhausted,
           ari_gateway_host = EXCLUDED.ari_gateway_host,
           updated_at = now()
         RETURNING *`,
        [
          DEFAULT_HOSPITAL_ID,
          Boolean(body.anti_voicemail_enabled ?? true),
          Boolean(body.early_media_pre_answer ?? false),
          timeoutSec,
          Boolean(body.sip_cancel_on_183_voicemail ?? true),
          provider,
          backoffStart,
          backoffFreq,
          backoffRetries,
          beepMax,
          action,
          Boolean(body.auto_requeue_next_tanda ?? true),
          Boolean(body.auto_sms_fallback_exhausted ?? true),
          String(body.ari_gateway_host || "").trim(),
        ],
      );

      await recordOpsAudit(engine, req, {
        action: "automation.config_updated",
        target: "ivr_anti_voicemail_config",
        severity: "warning",
        status: "ok",
        details: {
          anti_voicemail_enabled: rows[0].anti_voicemail_enabled,
          early_media_pre_answer: rows[0].early_media_pre_answer,
          pre_answer_ring_timeout_sec: rows[0].pre_answer_ring_timeout_sec,
          voicemail_provider: rows[0].voicemail_provider,
        },
      });
      return res.json({ ok: true, config: rows[0] });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error guardando parámetros del motor" });
    }
  });

  router.post("/channels/test-sms", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const phone = String(req.body?.phoneNumber || "").trim();
      const message = String(req.body?.message || "Prueba técnica SADI NOC · Canal SMS OpenVox operativo.").trim();
      const portNum = req.body?.port ? Number(req.body.port) : null;
      if (!phone || phone.replace(/\D/g, "").length < 10) {
        return res.status(400).json({ ok: false, error: "Número de celular inválido para prueba SMS" });
      }
      const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
      const bridgeSecret = process.env.ASTERISK_BRIDGE_SECRET || "";
      const resp = await fetch(`${bridgeUrl}/sadi/openvox-sms-send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
        },
        body: JSON.stringify({
          phoneNumber: phone,
          message,
          idempotencyKey: `noc-test-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          preferredPorts: portNum && portNum >= 1 && portNum <= 28 ? [portNum] : undefined,
        }),
      });
      const data: any = await resp.json().catch(() => ({}));
      await recordOpsAudit(engine, req, {
        action: "channel.test_sms",
        target: portNum ? `SIM-${portNum}` : "failover",
        severity: "info",
        status: data?.ok ? "ok" : "error",
        details: { phoneTail: phone.slice(-4), winningPort: data?.winningPort, errorReason: data?.errorReason },
      });
      return res.status(resp.ok ? 200 : 502).json({ ok: Boolean(data?.ok), result: data });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error probando SMS" });
    }
  });

  router.post("/channels/test-email", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const to = String(req.body?.to || "").trim();
      const subject = String(req.body?.subject || "SADI NOC · Prueba de conectividad SMTP").trim();
      const text = String(
        req.body?.text ||
          `Prueba técnica ejecutada desde SADI NOC (${new Date().toISOString()}). El canal SMTP corporativo responde correctamente.`,
      ).trim();
      if (!to || !to.includes("@")) {
        return res.status(400).json({ ok: false, error: "Correo electrónico de destino inválido" });
      }
      const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
      const bridgeSecret = process.env.ASTERISK_BRIDGE_SECRET || "";
      const resp = await fetch(`${bridgeUrl}/sadi/send-email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
        },
        body: JSON.stringify({ to, subject, text }),
      });
      const data: any = await resp.json().catch(() => ({}));
      await recordOpsAudit(engine, req, {
        action: "channel.test_email",
        target: to,
        severity: "info",
        status: resp.ok && data?.ok !== false ? "ok" : "error",
        details: { provider: data?.provider, error: data?.error || null },
      });
      return res.status(resp.ok ? 200 : 502).json({ ok: resp.ok && data?.ok !== false, result: data });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error probando correo SMTP" });
    }
  });

  // ============================================================================
  // 7. COLAS, LLAMADAS TRABADAS Y FALLOS OMNICANAL
  // ============================================================================
  router.get("/queues", auth, async (_req: Request, res: Response) => {
    try {
      const [vapiRes, smsRes, manualRes, campMsgRes] = await Promise.all([
        engine.pool.query(`
          SELECT v.id, v.vapi_call_id, v.patient_id, v.telefono_llamado, v.motivo_llamada,
                 v.estado_llamada, v.duracion_segundos, v.deteccion_buzon, v.capa_deteccion,
                 v.sip_codigo_respuesta, v.motivo_corte, v.slot_tanda, v.created_at, v.updated_at,
                 p.name AS patient_name, p.document AS document_number
          FROM public.vapi_agent_sessions v
          LEFT JOIN public.patients p ON p.patient_id = v.patient_id
          ORDER BY v.created_at DESC
          LIMIT 60
        `),
        engine.pool.query(`
          SELECT d.id, d.idempotency_key, d.to_phone, LEFT(d.message_body, 140) AS message_preview,
                 d.status, d.winning_port, d.ports_attempted, d.purged_ports,
                 d.gateway_message_id, d.error_reason, d.created_at, d.updated_at
          FROM public.openvox_sms_dispatches d
          ORDER BY d.created_at DESC
          LIMIT 60
        `),
        engine.pool.query(`
          SELECT id, port_number, doctor_name, patient_name, phone_number, status,
                 duration_seconds, outcome, created_at, ended_at
          FROM public.manual_nurse_calls
          ORDER BY created_at DESC
          LIMIT 40
        `).catch(() => ({ rows: [] })),
        engine.pool.query(`
          SELECT id, campaign_id, channel, status, recipient_contact, error_message, created_at
          FROM public.campaign_messages
          WHERE status IN ('failed', 'error', 'bounced', 'pending')
          ORDER BY created_at DESC
          LIMIT 40
        `).catch(() => ({ rows: [] })),
      ]);

      return res.json({
        ok: true,
        vapiSessions: vapiRes.rows,
        smsDispatches: smsRes.rows,
        manualCalls: manualRes.rows,
        failedCampaignMessages: campMsgRes.rows,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error consultando colas" });
    }
  });

  router.post("/queues/vapi/:id/force-close", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || "");
      const reason = String(req.body?.reason || "Cerrada manualmente desde SADI NOC por sesión atascada").slice(0, 180);
      const { rowCount } = await engine.pool.query(
        `UPDATE public.vapi_agent_sessions
         SET estado_llamada = 'fallida', motivo_corte = $1, updated_at = now()
         WHERE id = $2::uuid`,
        [reason, id],
      );
      await recordOpsAudit(engine, req, {
        action: "queues.vapi_force_close",
        target: id,
        severity: "warning",
        status: "ok",
        details: { reason, updated: rowCount || 0 },
      });
      return res.json({ ok: true, updated: rowCount || 0 });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cerrando sesión Vapi" });
    }
  });

  router.post("/queues/vapi/cleanup-stuck", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const olderThanMin = Math.max(5, Math.min(1440, Number(req.body?.olderThanMinutes || 15)));
      const { rowCount } = await engine.pool.query(
        `UPDATE public.vapi_agent_sessions
         SET estado_llamada = 'fallida',
             motivo_corte = 'Cierre masivo NOC: sesión atascada sin webhook de finalización',
             updated_at = now()
         WHERE estado_llamada IN ('en_curso', 'programada')
           AND updated_at < now() - ($1::text || ' minutes')::interval`,
        [String(olderThanMin)],
      );
      await recordOpsAudit(engine, req, {
        action: "queues.vapi_cleanup_stuck",
        target: `older_than_${olderThanMin}m`,
        severity: "warning",
        status: "ok",
        details: { closedCount: rowCount || 0 },
      });
      return res.json({ ok: true, closedCount: rowCount || 0 });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error limpiando llamadas trabadas" });
    }
  });

  router.post("/queues/sms/:id/retry", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || "");
      const { rows } = await engine.pool.query(
        "SELECT id, to_phone, message_body FROM public.openvox_sms_dispatches WHERE id = $1::uuid LIMIT 1",
        [id],
      );
      const row = rows[0];
      if (!row) return res.status(404).json({ ok: false, error: "Despacho SMS no encontrado" });

      const bridgeUrl = (process.env.OPENVOX_BRIDGE_URL || "http://127.0.0.1:8090").replace(/\/$/, "");
      const bridgeSecret = process.env.ASTERISK_BRIDGE_SECRET || "";
      const resp = await fetch(`${bridgeUrl}/sadi/openvox-sms-send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(bridgeSecret ? { "x-sadi-bridge-secret": bridgeSecret } : {}),
        },
        body: JSON.stringify({
          phoneNumber: row.to_phone,
          message: row.message_body,
          idempotencyKey: `noc-retry-${row.id}-${Date.now()}`,
        }),
      });
      const data: any = await resp.json().catch(() => ({}));
      if (data?.ok) {
        await engine.pool.query(
          `UPDATE public.openvox_sms_dispatches
           SET status = 'sent', winning_port = $1, gateway_message_id = $2, error_reason = NULL, updated_at = now()
           WHERE id = $3::uuid`,
          [data.winningPort ?? null, data.gatewayMessageId ?? null, id],
        );
      }
      await recordOpsAudit(engine, req, {
        action: "queues.sms_retry",
        target: id,
        severity: "info",
        status: data?.ok ? "ok" : "error",
        details: { winningPort: data?.winningPort, errorReason: data?.errorReason },
      });
      return res.status(data?.ok ? 200 : 502).json({ ok: Boolean(data?.ok), result: data });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error reintentando SMS" });
    }
  });

  router.post("/queues/sms/:id/abort", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || "");
      await engine.pool.query(
        `UPDATE public.openvox_sms_dispatches
         SET status = 'aborted_purged', error_reason = 'Abortado manualmente desde SADI NOC', updated_at = now()
         WHERE id = $1::uuid`,
        [id],
      );
      await recordOpsAudit(engine, req, { action: "queues.sms_abort", target: id, severity: "warning" });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error abortando SMS" });
    }
  });

  // ============================================================================
  // 8. GESTOR DE INCIDENTES Y BITÁCORA NOC
  // ============================================================================
  router.get("/incidents", auth, async (req: Request, res: Response) => {
    try {
      const status = String(req.query.status || "all");
      const params: any[] = [];
      let where = "";
      if (["open", "investigating", "mitigated", "resolved"].includes(status)) {
        where = "WHERE status = $1";
        params.push(status);
      }
      const { rows } = await engine.pool.query(
        `SELECT * FROM sadi_ops.incidents ${where} ORDER BY
           CASE status WHEN 'open' THEN 1 WHEN 'investigating' THEN 2 WHEN 'mitigated' THEN 3 ELSE 4 END,
           created_at DESC
         LIMIT 100`,
        params,
      );
      return res.json({ ok: true, incidents: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando incidentes" });
    }
  });

  router.post("/incidents", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const title = String(req.body?.title || "").trim().slice(0, 180);
      const component = String(req.body?.component || "general").trim();
      const severity = ["P1", "P2", "P3", "P4"].includes(String(req.body?.severity)) ? String(req.body.severity) : "P3";
      const description = String(req.body?.description || "").trim().slice(0, 3000);
      if (!title) return res.status(400).json({ ok: false, error: "Título del incidente requerido" });

      const code = generateIncidentCode();
      const { rows } = await engine.pool.query(
        `INSERT INTO sadi_ops.incidents
           (code, title, component, severity, status, description, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, 'open', $5, $6, $7)
         RETURNING *`,
        [code, title, component, severity, description, op.id, op.displayName],
      );
      await recordOpsAudit(engine, req, {
        action: "incident.created",
        target: code,
        severity: severity === "P1" ? "critical" : "info",
        details: { title, component, severity },
      });
      return res.status(201).json({ ok: true, incident: rows[0] });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error creando incidente" });
    }
  });

  router.patch("/incidents/:id", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const id = String(req.params.id || "");
      const status = ["open", "investigating", "mitigated", "resolved"].includes(String(req.body?.status))
        ? String(req.body.status)
        : undefined;
      const rootCause = typeof req.body?.root_cause === "string" ? req.body.root_cause.trim().slice(0, 3000) : undefined;
      const resolutionNotes = typeof req.body?.resolution_notes === "string" ? req.body.resolution_notes.trim().slice(0, 3000) : undefined;

      const sets: string[] = ["updated_at = now()"];
      const vals: any[] = [];
      let idx = 1;
      if (status) {
        sets.push(`status = $${idx++}`);
        vals.push(status);
        if (status === "resolved") {
          sets.push(`resolved_at = now()`, `resolved_by = $${idx++}`, `resolved_by_name = $${idx++}`);
          vals.push(op.id, op.displayName);
        }
      }
      if (rootCause !== undefined) { sets.push(`root_cause = $${idx++}`); vals.push(rootCause); }
      if (resolutionNotes !== undefined) { sets.push(`resolution_notes = $${idx++}`); vals.push(resolutionNotes); }
      vals.push(id);

      const { rows } = await engine.pool.query(
        `UPDATE sadi_ops.incidents SET ${sets.join(", ")} WHERE id = $${idx}::uuid RETURNING *`,
        vals,
      );
      if (!rows[0]) return res.status(404).json({ ok: false, error: "Incidente no encontrado" });
      await recordOpsAudit(engine, req, {
        action: "incident.updated",
        target: rows[0].code,
        severity: "info",
        details: { status, hasRootCause: Boolean(rootCause), hasResolution: Boolean(resolutionNotes) },
      });
      return res.json({ ok: true, incident: rows[0] });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error actualizando incidente" });
    }
  });

  // ============================================================================
  // 9. AUDITORÍA INMUTABLE, SESIONES Y OPERADORES SADI
  // ============================================================================
  router.get("/audit", auth, async (req: Request, res: Response) => {
    try {
      const limit = Math.max(20, Math.min(300, Number(req.query.limit || 120)));
      const actionFilter = String(req.query.action || "").trim();
      const params: any[] = [];
      let where = "";
      if (actionFilter) {
        where = "WHERE action ILIKE $1 OR target ILIKE $1 OR operator_username ILIKE $1";
        params.push(`%${actionFilter}%`);
      }
      params.push(limit);
      const { rows } = await engine.pool.query(
        `SELECT id, operator_username, action, target, severity, status, details, ip_address, created_at
         FROM sadi_ops.audit_logs
         ${where}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
        params,
      );
      return res.json({ ok: true, logs: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando auditoría" });
    }
  });

  router.get("/sessions", auth, async (_req: Request, res: Response) => {
    try {
      const { rows } = await engine.pool.query(`
        SELECT s.id, s.operator_id, o.username, o.display_name, o.role,
               s.ip_address, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at
        FROM sadi_ops.sessions s
        JOIN sadi_ops.operators o ON o.id = s.operator_id
        WHERE s.revoked_at IS NULL AND s.expires_at > now()
        ORDER BY s.last_seen_at DESC
        LIMIT 60
      `);
      return res.json({ ok: true, sessions: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error consultando sesiones" });
    }
  });

  router.post("/sessions/:id/revoke", auth, canOperate, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || "");
      await engine.pool.query("UPDATE sadi_ops.sessions SET revoked_at = now() WHERE id = $1::uuid", [id]);
      await recordOpsAudit(engine, req, { action: "security.session_revoked", target: id, severity: "warning" });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error revocando sesión" });
    }
  });

  router.post("/sessions/revoke-all", auth, superOnly, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const includeSelf = Boolean(req.body?.includeSelf);
      const { rowCount } = includeSelf
        ? await engine.pool.query("UPDATE sadi_ops.sessions SET revoked_at = now() WHERE revoked_at IS NULL")
        : await engine.pool.query("UPDATE sadi_ops.sessions SET revoked_at = now() WHERE revoked_at IS NULL AND id <> $1::uuid", [op.sessionId]);
      await recordOpsAudit(engine, req, {
        action: "security.sessions_revoked_all",
        severity: "critical",
        details: { revokedCount: rowCount || 0, includeSelf },
      });
      return res.json({ ok: true, revokedCount: rowCount || 0 });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error revocando sesiones" });
    }
  });

  router.get("/operators", auth, superOnly, async (_req: Request, res: Response) => {
    try {
      const { rows } = await engine.pool.query(`
        SELECT id, username, display_name, email, role, is_active, must_rotate_password,
               failed_attempts, locked_until, last_login_at, last_login_ip, created_at
        FROM sadi_ops.operators
        ORDER BY created_at ASC
      `);
      return res.json({ ok: true, operators: rows });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error cargando operadores" });
    }
  });

  router.post("/operators", auth, superOnly, async (req: Request, res: Response) => {
    try {
      const op = (req as OpsRequest).opsOperator!;
      const username = String(req.body?.username || "").trim().toLowerCase();
      const displayName = String(req.body?.displayName || "").trim();
      const email = String(req.body?.email || "").trim().toLowerCase() || null;
      const role = ["noc_superadmin", "noc_engineer", "noc_viewer"].includes(String(req.body?.role))
        ? (String(req.body.role) as OpsRole)
        : "noc_engineer";
      const password = String(req.body?.password || "");

      if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
        return res.status(400).json({ ok: false, error: "Username inválido (3-40 caracteres: a-z, 0-9, ., _, -)" });
      }
      if (!displayName || password.length < 10) {
        return res.status(400).json({ ok: false, error: "Nombre y contraseña de mínimo 10 caracteres son obligatorios" });
      }
      const hash = await bcrypt.hash(password, 12);
      const { rows } = await engine.pool.query(
        `INSERT INTO sadi_ops.operators (username, display_name, email, role, password_hash, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, username, display_name, email, role, is_active, created_at`,
        [username, displayName, email, role, hash, op.id],
      );
      await recordOpsAudit(engine, req, {
        action: "security.operator_created",
        target: username,
        severity: "warning",
        details: { role, email },
      });
      return res.status(201).json({ ok: true, operator: rows[0] });
    } catch (err: any) {
      if (err?.code === "23505") {
        return res.status(409).json({ ok: false, error: "Ese usuario NOC ya existe" });
      }
      return res.status(500).json({ ok: false, error: err?.message || "Error creando operador NOC" });
    }
  });

  router.patch("/operators/:id", auth, superOnly, async (req: Request, res: Response) => {
    try {
      const targetId = String(req.params.id || "");
      const sets: string[] = ["updated_at = now()"];
      const vals: any[] = [];
      let idx = 1;

      if (typeof req.body?.is_active === "boolean") {
        sets.push(`is_active = $${idx++}`);
        vals.push(req.body.is_active);
      }
      if (["noc_superadmin", "noc_engineer", "noc_viewer"].includes(String(req.body?.role))) {
        sets.push(`role = $${idx++}`);
        vals.push(String(req.body.role));
      }
      if (req.body?.unlock === true) {
        sets.push("failed_attempts = 0", "locked_until = NULL");
      }
      if (typeof req.body?.resetPassword === "string" && req.body.resetPassword.length >= 10) {
        const hash = await bcrypt.hash(req.body.resetPassword, 12);
        sets.push(`password_hash = $${idx++}`, "must_rotate_password = true");
        vals.push(hash);
      }

      vals.push(targetId);
      const { rows } = await engine.pool.query(
        `UPDATE sadi_ops.operators SET ${sets.join(", ")} WHERE id = $${idx}::uuid
         RETURNING id, username, display_name, email, role, is_active, failed_attempts, locked_until`,
        vals,
      );
      if (!rows[0]) return res.status(404).json({ ok: false, error: "Operador no encontrado" });

      if (req.body?.is_active === false) {
        await engine.pool.query("UPDATE sadi_ops.sessions SET revoked_at = now() WHERE operator_id = $1::uuid", [targetId]);
      }

      await recordOpsAudit(engine, req, {
        action: "security.operator_updated",
        target: rows[0].username,
        severity: "warning",
        details: {
          is_active: req.body?.is_active,
          role: req.body?.role,
          unlock: Boolean(req.body?.unlock),
          passwordReset: Boolean(req.body?.resetPassword),
        },
      });
      return res.json({ ok: true, operator: rows[0] });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error actualizando operador" });
    }
  });

  // ============================================================================
  // 9. GESTIÓN DE HOSPITALES Y CLIENTES (EXCLUSIVO APROPIATIC NOC)
  // ============================================================================
  async function revokeAllHospitalAuthSessions(hospitalId: string, onlyUserId?: string | null): Promise<number> {
    const query = onlyUserId
      ? `UPDATE auth.sessions
         SET revoked_at = now()
         WHERE hospital_id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL
         RETURNING id`
      : `UPDATE auth.sessions
         SET revoked_at = now()
         WHERE hospital_id = $1::uuid AND revoked_at IS NULL
         RETURNING id`;
    const params = onlyUserId ? [hospitalId, onlyUserId] : [hospitalId];
    const { rows } = await engine.pool.query(query, params);
    for (const r of rows) {
      if (r?.id) invalidateSessionCache(String(r.id));
    }
    return rows.length;
  }

  router.get("/hospitals", auth, async (_req: Request, res: Response) => {
    try {
      const { rows } = await engine.pool.query(`
        WITH pat_stats AS (
          SELECT hospital_id, count(*)::bigint AS patients_count
          FROM public.patients
          GROUP BY hospital_id
        ),
        staff_stats AS (
          SELECT
            hospital_id,
            count(*)::bigint AS staff_count,
            count(*) FILTER (WHERE COALESCE(is_active, true))::bigint AS active_staff_count
          FROM public.staff
          GROUP BY hospital_id
        ),
        camp_stats AS (
          SELECT hospital_id, count(*)::bigint AS campaigns_count
          FROM public.campaigns
          GROUP BY hospital_id
        ),
        call_stats AS (
          SELECT
            hospital_id,
            count(*)::bigint AS calls_total,
            count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'America/Bogota') AT TIME ZONE 'America/Bogota')::bigint AS calls_today
          FROM public.vapi_agent_sessions
          GROUP BY hospital_id
        ),
        sess_stats AS (
          SELECT
            hospital_id,
            count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > now())::int AS active_sessions_count,
            max(last_seen_at) AS last_session_at
          FROM auth.sessions
          GROUP BY hospital_id
        )
        SELECT
          h.hospital_id,
          h.name,
          h.email,
          h.nit,
          h.reps_code,
          h.institution_type,
          h.complexity_level,
          h.country,
          h.department,
          h.city,
          h.address,
          h.phone,
          h.contact_name,
          h.estimated_population,
          COALESCE(h.offers_home_care, false) AS offers_home_care,
          COALESCE(h.offers_whatsapp, false) AS offers_whatsapp,
          h.wants_whatsapp_addon,
          h.whatsapp_number,
          COALESCE(h.is_active, true) AS is_active,
          h.support_notes,
          h.created_at,
          h.updated_at,
          (au.id IS NOT NULL) AS auth_user_linked,
          au.id AS auth_user_id,
          COALESCE(ps.patients_count, 0)::bigint AS patients_count,
          COALESCE(ss.staff_count, 0)::bigint AS staff_count,
          COALESCE(ss.active_staff_count, 0)::bigint AS active_staff_count,
          COALESCE(cs.campaigns_count, 0)::bigint AS campaigns_count,
          COALESCE(cls.calls_total, 0)::bigint AS calls_total,
          COALESCE(cls.calls_today, 0)::bigint AS calls_today,
          COALESCE(ses.active_sessions_count, 0)::int AS active_sessions_count,
          ses.last_session_at
        FROM public.hospitals h
        LEFT JOIN auth.users au ON au.id = h.hospital_id OR lower(au.email) = lower(h.email)
        LEFT JOIN pat_stats ps ON ps.hospital_id = h.hospital_id
        LEFT JOIN staff_stats ss ON ss.hospital_id = h.hospital_id
        LEFT JOIN camp_stats cs ON cs.hospital_id = h.hospital_id
        LEFT JOIN call_stats cls ON cls.hospital_id = h.hospital_id
        LEFT JOIN sess_stats ses ON ses.hospital_id = h.hospital_id
        ORDER BY h.created_at ASC
      `);

      // Deduplicar si un hospital coincidió con más de un registro en auth.users
      const seen = new Set<string>();
      const hospitals = [];
      for (const r of rows) {
        const key = String(r.hospital_id);
        if (seen.has(key)) continue;
        seen.add(key);
        hospitals.push({
          ...r,
          patients_count: Number(r.patients_count || 0),
          staff_count: Number(r.staff_count || 0),
          active_staff_count: Number(r.active_staff_count || 0),
          campaigns_count: Number(r.campaigns_count || 0),
          calls_total: Number(r.calls_total || 0),
          calls_today: Number(r.calls_today || 0),
          active_sessions_count: Number(r.active_sessions_count || 0),
          estimated_population: r.estimated_population !== null && r.estimated_population !== undefined
            ? Number(r.estimated_population)
            : null,
        });
      }

      const summary = {
        total: hospitals.length,
        active: hospitals.filter((h) => h.is_active !== false).length,
        suspended: hospitals.filter((h) => h.is_active === false).length,
        withHomeCare: hospitals.filter((h) => h.offers_home_care).length,
        withWhatsapp: hospitals.filter((h) => h.offers_whatsapp).length,
        wantsWhatsappAddon: hospitals.filter((h) => !h.offers_whatsapp && h.wants_whatsapp_addon === true).length,
        totalPatients: hospitals.reduce((acc, h) => acc + h.patients_count, 0),
        totalStaff: hospitals.reduce((acc, h) => acc + h.staff_count, 0),
      };

      return res.json({ ok: true, hospitals, summary });
    } catch (err: any) {
      const traceId = generateTraceId("OPS-HOSP");
      console.error(`[${traceId}] GET /ops/hospitals error:`, err);
      return res.status(500).json({ ok: false, error: `Error cargando hospitales (${traceId})` });
    }
  });

  router.post("/hospitals", auth, canOperate, async (req: Request, res: Response) => {
    const client = await engine.pool.connect();
    try {
      const body = req.body || {};
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const nit = String(body.nit || "").trim() || null;
      const repsCode = String(body.reps_code || "").trim() || null;
      const institutionType = String(body.institution_type || "ESE Municipal").trim();
      const complexityLevel = String(body.complexity_level || "").trim() || null;
      const country = String(body.country || "Colombia").trim();
      const department = String(body.department || "").trim() || null;
      const city = String(body.city || "").trim() || null;
      const address = String(body.address || "").trim() || null;
      const phone = String(body.phone || "").trim() || null;
      const contactName = String(body.contact_name || "").trim() || null;
      const estPopRaw = body.estimated_population;
      const estimatedPopulation =
        estPopRaw !== null && estPopRaw !== undefined && String(estPopRaw).trim() !== ""
          ? Math.max(0, Math.round(Number(estPopRaw)))
          : null;
      const offersHomeCare = Boolean(body.offers_home_care);
      const offersWhatsapp = Boolean(body.offers_whatsapp);
      const wantsWhatsappAddon = offersWhatsapp
        ? null
        : body.wants_whatsapp_addon === null || body.wants_whatsapp_addon === undefined || body.wants_whatsapp_addon === ""
          ? null
          : Boolean(body.wants_whatsapp_addon);
      const whatsappNumber = offersWhatsapp ? (String(body.whatsapp_number || "").trim() || null) : null;
      const supportNotes = String(body.support_notes || "").trim() || null;

      if (!name || name.length < 2) {
        return res.status(400).json({ ok: false, error: "El nombre del hospital es obligatorio." });
      }
      if (!email || !EMAIL_RE.test(email)) {
        return res.status(400).json({ ok: false, error: "Ingresa un correo institucional válido." });
      }
      if (password.length < 8) {
        return res.status(400).json({ ok: false, error: "La contraseña inicial debe tener al menos 8 caracteres." });
      }

      const [dupHosp, dupAuth, dupStaff] = await Promise.all([
        client.query("SELECT hospital_id FROM public.hospitals WHERE lower(email) = $1 LIMIT 1", [email]),
        client.query("SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1", [email]),
        client.query("SELECT doctor_id FROM public.staff WHERE lower(doctor_email) = $1 LIMIT 1", [email]),
      ]);
      if (dupHosp.rows.length > 0 || dupAuth.rows.length > 0 || dupStaff.rows.length > 0) {
        return res.status(409).json({ ok: false, error: "Ese correo ya está registrado en otra institución o cuenta de personal." });
      }

      const hospitalId = crypto.randomUUID();
      const hash = await bcrypt.hash(password, 12);
      const userMeta = {
        sub: hospitalId,
        email,
        role: "hospital_admin",
        hospital_id: hospitalId,
        hospital_name: name,
        nit,
        country,
        department,
        city,
        email_verified: true,
      };
      const appMeta = {
        provider: "email",
        providers: ["email"],
        role: "hospital_admin",
        hospital_id: hospitalId,
      };

      await client.query("BEGIN");
      await client.query(
        `INSERT INTO auth.users (
           id, aud, role, email, encrypted_password, email_confirmed_at,
           raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         )
         VALUES ($1, 'authenticated', 'authenticated', $2, $3, now(), $4::jsonb, $5::jsonb, now(), now())`,
        [hospitalId, email, hash, JSON.stringify(appMeta), JSON.stringify(userMeta)],
      );
      const { rows } = await client.query(
        `INSERT INTO public.hospitals (
           hospital_id, name, email, password_hash, nit, reps_code,
           institution_type, complexity_level, country, department, city, address,
           phone, contact_name, estimated_population,
           offers_home_care, offers_whatsapp, wants_whatsapp_addon, whatsapp_number,
           is_active, support_notes, created_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12,
           $13, $14, $15,
           $16, $17, $18, $19,
           true, $20, now(), now()
         )
         RETURNING hospital_id, name, email, nit, reps_code, institution_type, complexity_level,
                   country, department, city, address, phone, contact_name, estimated_population,
                   offers_home_care, offers_whatsapp, wants_whatsapp_addon, whatsapp_number,
                   is_active, support_notes, created_at, updated_at`,
        [
          hospitalId, name, email, hash, nit, repsCode,
          institutionType, complexityLevel, country, department, city, address,
          phone, contactName, estimatedPopulation,
          offersHomeCare, offersWhatsapp, wantsWhatsappAddon, whatsappNumber,
          supportNotes,
        ],
      );
      await client.query("COMMIT");

      await recordOpsAudit(engine, req, {
        action: "hospitals.created",
        target: `${name} (${hospitalId})`,
        severity: "warning",
        details: { hospitalId, name, email, nit, city, department, institutionType },
      });

      return res.status(201).json({ ok: true, hospital: rows[0] });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => null);
      const traceId = generateTraceId("OPS-HOSP");
      console.error(`[${traceId}] POST /ops/hospitals error:`, err);
      return res.status(500).json({ ok: false, error: `Error creando hospital (${traceId})` });
    } finally {
      client.release();
    }
  });

  router.patch("/hospitals/:hospitalId", auth, canOperate, async (req: Request, res: Response) => {
    const hospitalId = String(req.params.hospitalId || "").trim();
    if (!UUID_RE.test(hospitalId)) {
      return res.status(400).json({ ok: false, error: "Identificador de hospital inválido." });
    }

    const client = await engine.pool.connect();
    try {
      const existingRes = await client.query(
        `SELECT hospital_id, name, email, nit, reps_code, institution_type, complexity_level,
                country, department, city, address, phone, contact_name, estimated_population,
                offers_home_care, offers_whatsapp, wants_whatsapp_addon, whatsapp_number,
                COALESCE(is_active, true) AS is_active, support_notes
         FROM public.hospitals
         WHERE hospital_id = $1::uuid
         LIMIT 1`,
        [hospitalId],
      );
      const current = existingRes.rows[0];
      if (!current) {
        return res.status(404).json({ ok: false, error: "Hospital no encontrado." });
      }

      const body = req.body || {};
      const nextName = body.name !== undefined ? String(body.name || "").trim() : current.name;
      const nextEmail = body.email !== undefined ? String(body.email || "").trim().toLowerCase() : String(current.email || "").trim().toLowerCase();
      if (!nextName || nextName.length < 2) {
        return res.status(400).json({ ok: false, error: "El nombre del hospital no puede estar vacío." });
      }
      if (!nextEmail || !EMAIL_RE.test(nextEmail)) {
        return res.status(400).json({ ok: false, error: "El correo electrónico institucional no es válido." });
      }

      const oldEmail = String(current.email || "").trim().toLowerCase();
      const emailChanged = nextEmail !== oldEmail;

      // Localizar fila vinculada en auth.users
      const linkedAuthRes = await client.query(
        `SELECT id, email, raw_user_meta_data
         FROM auth.users
         WHERE id = $1::uuid OR lower(email) = lower($2)
         ORDER BY CASE WHEN id = $1::uuid THEN 0 ELSE 1 END
         LIMIT 1`,
        [hospitalId, oldEmail],
      );
      const linkedAuth = linkedAuthRes.rows[0] || null;

      if (emailChanged) {
        const [dupHosp, dupAuth, dupStaff] = await Promise.all([
          client.query("SELECT hospital_id FROM public.hospitals WHERE lower(email) = $1 AND hospital_id <> $2::uuid LIMIT 1", [nextEmail, hospitalId]),
          client.query("SELECT id FROM auth.users WHERE lower(email) = $1 AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1", [nextEmail, linkedAuth?.id || null]),
          client.query("SELECT doctor_id FROM public.staff WHERE lower(doctor_email) = $1 LIMIT 1", [nextEmail]),
        ]);
        if (dupHosp.rows.length > 0 || dupAuth.rows.length > 0 || dupStaff.rows.length > 0) {
          return res.status(409).json({ ok: false, error: "El nuevo correo electrónico ya está en uso por otra cuenta." });
        }
      }

      const cleanOptStr = (val: unknown, fallback: string | null) => {
        if (val === undefined) return fallback;
        const s = String(val ?? "").trim();
        return s === "" ? null : s;
      };

      const nextNit = cleanOptStr(body.nit, current.nit);
      const nextReps = cleanOptStr(body.reps_code, current.reps_code);
      const nextInstType = body.institution_type !== undefined ? (String(body.institution_type || "").trim() || "ESE Municipal") : current.institution_type;
      const nextComplexity = cleanOptStr(body.complexity_level, current.complexity_level);
      const nextCountry = body.country !== undefined ? (String(body.country || "").trim() || "Colombia") : current.country;
      const nextDepartment = cleanOptStr(body.department, current.department);
      const nextCity = cleanOptStr(body.city, current.city);
      const nextAddress = cleanOptStr(body.address, current.address);
      const nextPhone = cleanOptStr(body.phone, current.phone);
      const nextContactName = cleanOptStr(body.contact_name, current.contact_name);

      let nextEstPop: number | null = current.estimated_population;
      if (body.estimated_population !== undefined) {
        const rawPop = String(body.estimated_population ?? "").trim();
        if (rawPop === "") {
          nextEstPop = null;
        } else {
          const parsedPop = Number(rawPop);
          if (!Number.isFinite(parsedPop) || parsedPop < 0) {
            return res.status(400).json({ ok: false, error: "La población estimada debe ser un número válido mayor o igual a 0." });
          }
          nextEstPop = Math.round(parsedPop);
        }
      }

      const nextOffersHomeCare =
        body.offers_home_care !== undefined ? Boolean(body.offers_home_care) : Boolean(current.offers_home_care);
      const nextOffersWhatsapp =
        body.offers_whatsapp !== undefined ? Boolean(body.offers_whatsapp) : Boolean(current.offers_whatsapp);

      let nextWantsWhatsappAddon: boolean | null = current.wants_whatsapp_addon;
      if (nextOffersWhatsapp) {
        nextWantsWhatsappAddon = null;
      } else if (body.wants_whatsapp_addon !== undefined) {
        nextWantsWhatsappAddon =
          body.wants_whatsapp_addon === null || body.wants_whatsapp_addon === ""
            ? null
            : Boolean(body.wants_whatsapp_addon);
      }

      const nextWhatsappNumber = nextOffersWhatsapp
        ? cleanOptStr(body.whatsapp_number, current.whatsapp_number)
        : null;

      const nextIsActive = body.is_active !== undefined ? Boolean(body.is_active) : Boolean(current.is_active);
      const nextSupportNotes = cleanOptStr(body.support_notes, current.support_notes);

      await client.query("BEGIN");

      const updatedRes = await client.query(
        `UPDATE public.hospitals
         SET name = $1,
             email = $2,
             nit = $3,
             reps_code = $4,
             institution_type = $5,
             complexity_level = $6,
             country = $7,
             department = $8,
             city = $9,
             address = $10,
             phone = $11,
             contact_name = $12,
             estimated_population = $13,
             offers_home_care = $14,
             offers_whatsapp = $15,
             wants_whatsapp_addon = $16,
             whatsapp_number = $17,
             is_active = $18,
             support_notes = $19,
             updated_at = now()
         WHERE hospital_id = $20::uuid
         RETURNING hospital_id, name, email, nit, reps_code, institution_type, complexity_level,
                   country, department, city, address, phone, contact_name, estimated_population,
                   offers_home_care, offers_whatsapp, wants_whatsapp_addon, whatsapp_number,
                   is_active, support_notes, created_at, updated_at`,
        [
          nextName, nextEmail, nextNit, nextReps, nextInstType, nextComplexity,
          nextCountry, nextDepartment, nextCity, nextAddress, nextPhone, nextContactName,
          nextEstPop, nextOffersHomeCare, nextOffersWhatsapp, nextWantsWhatsappAddon,
          nextWhatsappNumber, nextIsActive, nextSupportNotes, hospitalId,
        ],
      );

      // Sincronizar cuenta vinculada en auth.users si existe
      if (linkedAuth?.id) {
        const mergedMeta = {
          ...(linkedAuth.raw_user_meta_data || {}),
          email: nextEmail,
          hospital_id: hospitalId,
          hospital_name: nextName,
          nit: nextNit,
          country: nextCountry,
          department: nextDepartment,
          city: nextCity,
        };
        await client.query(
          `UPDATE auth.users
           SET email = $1,
               raw_user_meta_data = $2::jsonb,
               updated_at = now()
           WHERE id = $3::uuid`,
          [nextEmail, JSON.stringify(mergedMeta), linkedAuth.id],
        );
      }

      await client.query("COMMIT");

      // Si se suspendió el hospital o cambió su correo de acceso, revocar sesiones activas
      let revokedSessions = 0;
      if (!nextIsActive || emailChanged) {
        revokedSessions = await revokeAllHospitalAuthSessions(hospitalId);
      }

      // Calcular diff limpio para auditoría
      const updated = updatedRes.rows[0];
      const changedFields: Record<string, { before: unknown; after: unknown }> = {};
      const trackedCols = [
        "name", "email", "nit", "reps_code", "institution_type", "complexity_level",
        "country", "department", "city", "address", "phone", "contact_name",
        "estimated_population", "offers_home_care", "offers_whatsapp",
        "wants_whatsapp_addon", "whatsapp_number", "is_active", "support_notes",
      ];
      for (const col of trackedCols) {
        if (JSON.stringify(current[col] ?? null) !== JSON.stringify(updated[col] ?? null)) {
          changedFields[col] = { before: current[col] ?? null, after: updated[col] ?? null };
        }
      }

      await recordOpsAudit(engine, req, {
        action: "hospitals.updated",
        target: `${updated.name} (${hospitalId})`,
        severity: !nextIsActive || emailChanged ? "warning" : "info",
        details: {
          hospitalId,
          changedFields,
          revokedSessions,
          authUserSynced: Boolean(linkedAuth?.id),
        },
      });

      return res.json({
        ok: true,
        hospital: updated,
        changedFieldsCount: Object.keys(changedFields).length,
        revokedSessions,
      });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => null);
      if (err?.code === "23505") {
        return res.status(409).json({ ok: false, error: "Conflicto de correo electrónico duplicado." });
      }
      const traceId = generateTraceId("OPS-HOSP");
      console.error(`[${traceId}] PATCH /ops/hospitals/:hospitalId error:`, err);
      return res.status(500).json({ ok: false, error: `Error actualizando hospital (${traceId})` });
    } finally {
      client.release();
    }
  });

  router.post("/hospitals/:hospitalId/reset-password", auth, canOperate, async (req: Request, res: Response) => {
    const hospitalId = String(req.params.hospitalId || "").trim();
    if (!UUID_RE.test(hospitalId)) {
      return res.status(400).json({ ok: false, error: "Identificador de hospital inválido." });
    }
    const newPassword = String(req.body?.newPassword || "");
    const revokeSessions = req.body?.revokeSessions !== false;
    if (newPassword.length < 8) {
      return res.status(400).json({ ok: false, error: "La nueva contraseña debe tener mínimo 8 caracteres." });
    }

    const client = await engine.pool.connect();
    try {
      const hospRes = await client.query(
        `SELECT hospital_id, name, email FROM public.hospitals WHERE hospital_id = $1::uuid LIMIT 1`,
        [hospitalId],
      );
      const hosp = hospRes.rows[0];
      if (!hosp) return res.status(404).json({ ok: false, error: "Hospital no encontrado." });

      const hash = await bcrypt.hash(newPassword, 12);
      const email = String(hosp.email || "").trim().toLowerCase();

      await client.query("BEGIN");
      await client.query(
        `UPDATE public.hospitals SET password_hash = $1, updated_at = now() WHERE hospital_id = $2::uuid`,
        [hash, hospitalId],
      );

      const authMatch = await client.query(
        `SELECT id FROM auth.users WHERE id = $1::uuid OR lower(email) = lower($2) LIMIT 1`,
        [hospitalId, email],
      );
      if (authMatch.rows[0]?.id) {
        await client.query(
          `UPDATE auth.users SET encrypted_password = $1, updated_at = now() WHERE id = $2::uuid`,
          [hash, authMatch.rows[0].id],
        );
      } else if (email) {
        await client.query(
          `INSERT INTO auth.users
             (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
           VALUES ($1::uuid, 'authenticated', 'authenticated', $2, $3, now(), $4::jsonb, $5::jsonb, now(), now())`,
          [
            hospitalId,
            email,
            hash,
            JSON.stringify({ provider: "email", providers: ["email"], role: "hospital_admin", hospital_id: hospitalId }),
            JSON.stringify({ sub: hospitalId, email, role: "hospital_admin", hospital_id: hospitalId, hospital_name: hosp.name }),
          ],
        );
      }
      await client.query("COMMIT");

      const revokedCount = revokeSessions ? await revokeAllHospitalAuthSessions(hospitalId) : 0;

      await recordOpsAudit(engine, req, {
        action: "hospitals.password_reset",
        target: `${hosp.name} (${hospitalId})`,
        severity: "warning",
        details: { hospitalId, email, revokedSessions: revokedCount },
      });

      return res.json({ ok: true, revokedSessions: revokedCount });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => null);
      const traceId = generateTraceId("OPS-HOSP");
      console.error(`[${traceId}] POST /ops/hospitals/:hospitalId/reset-password error:`, err);
      return res.status(500).json({ ok: false, error: `Error restableciendo contraseña (${traceId})` });
    } finally {
      client.release();
    }
  });

  router.post("/hospitals/:hospitalId/revoke-sessions", auth, canOperate, async (req: Request, res: Response) => {
    const hospitalId = String(req.params.hospitalId || "").trim();
    if (!UUID_RE.test(hospitalId)) {
      return res.status(400).json({ ok: false, error: "Identificador de hospital inválido." });
    }
    try {
      const hospRes = await engine.pool.query(
        `SELECT hospital_id, name FROM public.hospitals WHERE hospital_id = $1::uuid LIMIT 1`,
        [hospitalId],
      );
      if (!hospRes.rows[0]) return res.status(404).json({ ok: false, error: "Hospital no encontrado." });

      const revokedCount = await revokeAllHospitalAuthSessions(hospitalId);
      await recordOpsAudit(engine, req, {
        action: "hospitals.sessions_revoked",
        target: `${hospRes.rows[0].name} (${hospitalId})`,
        severity: "warning",
        details: { hospitalId, revokedCount },
      });
      return res.json({ ok: true, revokedCount });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error revocando sesiones del hospital" });
    }
  });

  router.get("/hospitals/:hospitalId/staff", auth, async (req: Request, res: Response) => {
    const hospitalId = String(req.params.hospitalId || "").trim();
    if (!UUID_RE.test(hospitalId)) {
      return res.status(400).json({ ok: false, error: "Identificador de hospital inválido." });
    }
    try {
      const { rows } = await engine.pool.query(
        `SELECT doctor_id, doctor_name, doctor_email, doctor_specialty, rol,
                cursos_vida_asignados, solo_lectura, puede_lanzar_llamadas,
                puede_enviar_mensajes, puede_crear_campanas, puede_editar_pacientes,
                hospital_id, is_active, last_login_at, created_at, updated_at
         FROM public.staff
         WHERE hospital_id = $1::uuid
         ORDER BY COALESCE(is_active, true) DESC, doctor_name ASC NULLS LAST
         LIMIT 500`,
        [hospitalId],
      );
      const totalRes = await engine.pool.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE COALESCE(is_active, true))::int AS active
         FROM public.staff WHERE hospital_id = $1::uuid`,
        [hospitalId],
      );
      return res.json({
        ok: true,
        staff: rows,
        total: Number(totalRes.rows[0]?.total || 0),
        active: Number(totalRes.rows[0]?.active || 0),
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error consultando personal del hospital" });
    }
  });

  router.patch("/hospitals/:hospitalId/staff/:doctorId", auth, canOperate, async (req: Request, res: Response) => {
    const hospitalId = String(req.params.hospitalId || "").trim();
    const doctorId = String(req.params.doctorId || "").trim();
    if (!UUID_RE.test(hospitalId) || !UUID_RE.test(doctorId)) {
      return res.status(400).json({ ok: false, error: "Identificador inválido." });
    }
    try {
      const existingRes = await engine.pool.query(
        `SELECT doctor_id, doctor_name, doctor_email, doctor_specialty, rol, is_active
         FROM public.staff
         WHERE hospital_id = $1::uuid AND doctor_id = $2::uuid
         LIMIT 1`,
        [hospitalId, doctorId],
      );
      const current = existingRes.rows[0];
      if (!current) {
        return res.status(404).json({ ok: false, error: "Profesional no encontrado en este hospital." });
      }

      const body = req.body || {};
      const sets: string[] = ["updated_at = now()"];
      const vals: any[] = [];
      let idx = 1;

      if (body.doctor_name !== undefined) {
        const nm = String(body.doctor_name || "")
          .trim()
          .replace(/^(?:(?:dr|dra|doctor|doctora|enf|enfermero|enfermera|jefe|lic)\.?\s+)+/i, "")
          .replace(/\s{2,}/g, " ")
          .trim();
        if (!nm) return res.status(400).json({ ok: false, error: "El nombre del responsable es obligatorio." });
        sets.push(`doctor_name = $${idx++}`);
        vals.push(nm);
      }
      if (body.doctor_email !== undefined) {
        const em = String(body.doctor_email || "").trim().toLowerCase();
        if (!EMAIL_RE.test(em)) return res.status(400).json({ ok: false, error: "Correo electrónico inválido." });
        sets.push(`doctor_email = $${idx++}`);
        vals.push(em);
      }
      if (body.doctor_specialty !== undefined) {
        sets.push(`doctor_specialty = $${idx++}`);
        vals.push(String(body.doctor_specialty || "").trim() || "Atención Primaria");
      }
      if (body.rol !== undefined) {
        const rawRol = String(body.rol || "Enfermera").trim().toLowerCase();
        const safeRol = rawRol === "enfermero" || rawRol.startsWith("enfermero ") ? "Enfermero" : "Enfermera";
        sets.push(`rol = $${idx++}`);
        vals.push(safeRol);
      }
      if (typeof body.is_active === "boolean") {
        sets.push(`is_active = $${idx++}`);
        vals.push(body.is_active);
      }
      let passwordReset = false;
      if (typeof body.resetPassword === "string" && body.resetPassword.trim().length > 0) {
        if (body.resetPassword.length < 8) {
          return res.status(400).json({ ok: false, error: "La contraseña debe tener al menos 8 caracteres." });
        }
        const hash = await bcrypt.hash(body.resetPassword, 12);
        sets.push(`doctor_password = $${idx++}`);
        vals.push(hash);
        passwordReset = true;
      }

      vals.push(hospitalId, doctorId);
      const { rows } = await engine.pool.query(
        `UPDATE public.staff
         SET ${sets.join(", ")}
         WHERE hospital_id = $${idx++}::uuid AND doctor_id = $${idx}::uuid
         RETURNING doctor_id, doctor_name, doctor_email, doctor_specialty, rol, is_active, updated_at`,
        vals,
      );

      let revokedSessions = 0;
      if (body.is_active === false || passwordReset) {
        revokedSessions = await revokeAllHospitalAuthSessions(hospitalId, doctorId);
      }

      await recordOpsAudit(engine, req, {
        action: "hospitals.staff_updated",
        target: `${rows[0].doctor_name} (${doctorId})`,
        severity: passwordReset || body.is_active === false ? "warning" : "info",
        details: {
          hospitalId,
          doctorId,
          is_active: body.is_active,
          rol: body.rol,
          passwordReset,
          revokedSessions,
        },
      });

      return res.json({ ok: true, staff: rows[0], revokedSessions });
    } catch (err: any) {
      if (err?.code === "23505") {
        return res.status(409).json({ ok: false, error: "Ese correo ya está asignado a otro profesional." });
      }
      return res.status(500).json({ ok: false, error: err?.message || "Error actualizando personal del hospital" });
    }
  });

  // ============================================================================
  // 10. AGENTE IA COORDINADOR & VIGÍA DE CALIDAD OMNICANAL (POST-EVENTO)
  // ============================================================================
  router.use("/coordinator", createCoordinatorRouter(engine));

  return router;
}
