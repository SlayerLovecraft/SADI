import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { PgEngine } from "../db/pgEngine.ts";

const execFileAsync = promisify(execFile);

export type OpsRole = "noc_superadmin" | "noc_engineer" | "noc_viewer";

export interface OpsOperatorContext {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  role: OpsRole;
  jti: string;
  sessionId: string;
}

export interface OpsRequest extends Request {
  opsOperator?: OpsOperatorContext;
}

const OPS_AUDIENCE = "sadi-noc-ops";
const OPS_ISSUER = "sadi-core-noc";

export function getOpsJwtSecret(): string {
  const secret = String(process.env.SADI_OPS_JWT_SECRET || "").trim();
  if (!secret || secret.length < 32) {
    throw new Error("SADI_OPS_JWT_SECRET no está configurado o es demasiado corto.");
  }
  return secret;
}

export function getOpsJwtTtlSeconds(): number {
  const raw = Number(process.env.SADI_OPS_JWT_TTL_SECONDS || 28800);
  if (!Number.isFinite(raw) || raw < 900) return 28800; // 8h por defecto
  return Math.min(86400, Math.round(raw));
}

export function extractClientIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  const xri = req.headers["x-real-ip"];
  if (typeof xri === "string" && xri.trim()) {
    return xri.trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

export function signOpsToken(payload: {
  sub: string;
  username: string;
  role: OpsRole;
  jti: string;
}): { token: string; expiresIn: number; expiresAt: string } {
  const ttl = getOpsJwtTtlSeconds();
  const token = jwt.sign(
    {
      sub: payload.sub,
      username: payload.username,
      role: payload.role,
      jti: payload.jti,
      kind: "sadi_ops_session",
    },
    getOpsJwtSecret(),
    {
      expiresIn: ttl,
      audience: OPS_AUDIENCE,
      issuer: OPS_ISSUER,
      algorithm: "HS256",
    },
  );
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  return { token, expiresIn: ttl, expiresAt };
}

export function extractOpsBearerToken(req: Request): string | null {
  const custom = req.headers["x-sadi-ops-token"];
  if (typeof custom === "string" && custom.trim()) {
    return custom.trim();
  }
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    const tok = auth.slice(7).trim();
    if (tok) return tok;
  }
  return null;
}

export async function recordOpsAudit(
  engine: PgEngine,
  req: Request,
  entry: {
    operatorId?: string | null;
    operatorUsername?: string | null;
    action: string;
    target?: string | null;
    severity?: "info" | "warning" | "critical";
    status?: "ok" | "error" | "denied";
    details?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const opsReq = req as OpsRequest;
    const opId = entry.operatorId !== undefined ? entry.operatorId : opsReq.opsOperator?.id || null;
    const opUser = entry.operatorUsername || opsReq.opsOperator?.username || "anonymous";
    const ip = extractClientIp(req);
    await engine.pool.query(
      `INSERT INTO sadi_ops.audit_logs
         (operator_id, operator_username, action, target, severity, status, details, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        opId,
        opUser,
        String(entry.action || "unknown").slice(0, 120),
        entry.target ? String(entry.target).slice(0, 200) : null,
        entry.severity || "info",
        entry.status || "ok",
        JSON.stringify(entry.details || {}),
        ip,
      ],
    );
  } catch (err) {
    console.error("[sadi-ops] Error escribiendo audit_logs:", err);
  }
}

export function requireOpsAuth(engine: PgEngine) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractOpsBearerToken(req);
      if (!token) {
        return res.status(401).json({ ok: false, error: "Autenticación NOC requerida" });
      }

      let decoded: any;
      try {
        decoded = jwt.verify(token, getOpsJwtSecret(), {
          audience: OPS_AUDIENCE,
          issuer: OPS_ISSUER,
          algorithms: ["HS256"],
        });
      } catch {
        return res.status(401).json({ ok: false, error: "Sesión NOC inválida o expirada" });
      }

      if (!decoded?.sub || !decoded?.jti || decoded?.kind !== "sadi_ops_session") {
        return res.status(401).json({ ok: false, error: "Token no autorizado para NOC" });
      }

      const { rows } = await engine.pool.query(
        `SELECT s.id AS session_id, s.expires_at, s.revoked_at,
                o.id AS operator_id, o.username, o.display_name, o.email, o.role, o.is_active
         FROM sadi_ops.sessions s
         JOIN sadi_ops.operators o ON o.id = s.operator_id
         WHERE s.token_jti = $1 AND s.operator_id = $2
         LIMIT 1`,
        [decoded.jti, decoded.sub],
      );

      const row = rows[0];
      if (!row || row.revoked_at || !row.is_active || new Date(row.expires_at).getTime() <= Date.now()) {
        return res.status(401).json({ ok: false, error: "Sesión NOC revocada o expirada" });
      }

      // Actualizar last_seen_at de forma no bloqueante
      engine.pool
        .query("UPDATE sadi_ops.sessions SET last_seen_at = now() WHERE id = $1", [row.session_id])
        .catch(() => null);

      (req as OpsRequest).opsOperator = {
        id: row.operator_id,
        username: row.username,
        displayName: row.display_name,
        email: row.email,
        role: row.role as OpsRole,
        jti: decoded.jti,
        sessionId: row.session_id,
      };
      return next();
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Error validando sesión NOC" });
    }
  };
}

export function requireOpsRole(engine: PgEngine, ...allowedRoles: OpsRole[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const op = (req as OpsRequest).opsOperator;
    if (!op) {
      return res.status(401).json({ ok: false, error: "No autenticado" });
    }
    if (!allowedRoles.includes(op.role)) {
      await recordOpsAudit(engine, req, {
        action: "rbac.denied",
        target: req.originalUrl,
        severity: "warning",
        status: "denied",
        details: { role: op.role, required: allowedRoles },
      });
      return res.status(403).json({
        ok: false,
        error: `Permiso insuficiente (${op.role}). Se requiere: ${allowedRoles.join(" o ")}`,
      });
    }
    return next();
  };
}

export interface ExecResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

/**
 * Ejecuta comandos locales del sistema SIN shell (cero riesgo de inyección),
 * con límites estrictos de tiempo y tamaño de buffer.
 */
export async function execFileSafe(
  file: string,
  args: string[],
  opts?: { timeoutMs?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv },
): Promise<ExecResult> {
  const started = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      timeout: opts?.timeoutMs ?? 12000,
      maxBuffer: opts?.maxBuffer ?? 4 * 1024 * 1024,
      env: opts?.env ?? process.env,
      windowsHide: true,
    });
    return {
      ok: true,
      code: 0,
      stdout: String(stdout || ""),
      stderr: String(stderr || ""),
      durationMs: Date.now() - started,
    };
  } catch (err: any) {
    return {
      ok: false,
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: String(err?.stdout || ""),
      stderr: String(err?.stderr || err?.message || "Command failed"),
      durationMs: Date.now() - started,
    };
  }
}

export async function runIssabelSsh(remoteCommand: string, timeoutMs = 12000): Promise<ExecResult> {
  const host = String(process.env.ISSABEL_SSH_HOST || "").trim();
  const port = String(process.env.ISSABEL_SSH_PORT || "22").trim();
  const user = String(process.env.ISSABEL_SSH_USER || "root").trim();
  const password = String(process.env.ISSABEL_SSH_PASSWORD || "");
  if (!host || !password) {
    return {
      ok: false,
      code: 1,
      stdout: "",
      stderr: "ISSABEL_SSH_HOST o ISSABEL_SSH_PASSWORD no configurados en el VPS",
      durationMs: 0,
    };
  }
  return execFileSafe(
    "sshpass",
    [
      "-e",
      "ssh",
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      "UserKnownHostsFile=/dev/null",
      "-o",
      "PubkeyAuthentication=no",
      "-o",
      "PreferredAuthentications=password",
      "-o",
      "ConnectTimeout=8",
      "-p",
      port,
      `${user}@${host}`,
      remoteCommand,
    ],
    {
      timeoutMs: Math.max(timeoutMs, 15000),
      env: { ...process.env, SSHPASS: password },
    },
  );
}

export async function runOpenVoxSsh(remoteCommand: string, timeoutMs = 12000): Promise<ExecResult> {
  const host = String(process.env.OPENVOX_SSH_HOST || process.env.OPENVOX_GATEWAY_HOST || "").trim();
  const port = String(process.env.OPENVOX_SSH_PORT || "12345").trim();
  const user = String(process.env.OPENVOX_SSH_USER || "admin").trim();
  const password = String(process.env.OPENVOX_SSH_PASSWORD || "");
  if (!host || !password) {
    return {
      ok: false,
      code: 1,
      stdout: "",
      stderr: "OPENVOX_SSH_HOST u OPENVOX_SSH_PASSWORD no configurados en el VPS",
      durationMs: 0,
    };
  }
  return execFileSafe(
    "sshpass",
    [
      "-e",
      "ssh",
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      "UserKnownHostsFile=/dev/null",
      "-o",
      "HostKeyAlgorithms=+ssh-rsa",
      "-o",
      "PubkeyAcceptedAlgorithms=+ssh-rsa",
      "-o",
      "ConnectTimeout=5",
      "-p",
      port,
      `${user}@${host}`,
      remoteCommand,
    ],
    {
      timeoutMs,
      env: { ...process.env, SSHPASS: password },
    },
  );
}

export function generateIncidentCode(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const rnd = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `INC-${y}${m}${d}-${rnd}`;
}
