#!/usr/bin/env node
/**
 * SADI · Verificación preventiva Pre-Commit (DATA-002 / AUTH-001)
 * Impide accidentalmente subir hojas Excel con PHI/PII, archivos .env, llaves privadas
 * o secretos hardcodeados al repositorio Git.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";

const FORBIDDEN_FILE_PATTERNS = [
  /\.env(\.|$)/i,
  /\.xlsx?$/i,
  /\.csv$/i,
  /\.(pem|key|p12|pfx|jks)$/i,
  /credenciales/i,
  /bd[\s_-]*usuarios/i,
];

const FORBIDDEN_CONTENT_PATTERNS = [
  { name: "Private key block", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "Hardcoded master password set", re: /hospitalAdminPasswords\s*=\s*new Set/ },
  { name: "Fallback JWT dev secret", re: /\|\|\s*["']sadi-local-dev-secret/ },
];

const staged = execSync("git diff --cached --name-only --diff-filter=ACMR", { encoding: "utf8" })
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

const violations = [];

for (const file of staged) {
  for (const pat of FORBIDDEN_FILE_PATTERNS) {
    if (pat.test(file)) {
      violations.push(`Archivo bloqueado por política DATA-002: ${file}`);
    }
  }
  if (fs.existsSync(file) && /\.(ts|tsx|js|jsx|mjs|cjs|py|sql|json)$/i.test(file) && !file.includes("security-precommit-check") && !file.includes(".test.")) {
    const content = fs.readFileSync(file, "utf8");
    for (const rule of FORBIDDEN_CONTENT_PATTERNS) {
      if (rule.re.test(content)) {
        violations.push(`Patrón prohibido (${rule.name}) detectado en: ${file}`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error("\n[SADI-SECURITY-GATE] Commit bloqueado por violación de seguridad:\n");
  for (const v of violations) console.error(`  - ${v}`);
  console.error("\nRetira los archivos/secretos del staging antes de hacer commit.\n");
  process.exit(1);
}

console.log(`[SADI-SECURITY-GATE] OK (${staged.length} archivos verificados).`);
