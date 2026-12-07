#!/usr/bin/env bash
# ==============================================================================
# Respaldo diario cifrado de la Base de Datos SADI (PostgreSQL 17)
# Alineado a la Arquitectura SADI (Respaldo cifrado local + Ley 1581)
# ==============================================================================
set -euo pipefail

BACKUP_DIR="/opt/sadi/backups"
ENV_FILE="/opt/sadi/sadi-core-api/.env"
RETENTION_DAYS=14

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE"; set +a
fi

STAMP="$(date -u +%Y%m%d_%H%M%S)"
OUT_FILE="${BACKUP_DIR}/sadi_pg17_${STAMP}.dump.enc"
PASS_KEY="${SADI_BACKUP_PASSPHRASE:-${SADI_JWT_SECRET:-sadi-backup-key}}"

sudo -u postgres pg_dump -Fc --compress=6 --encoding=UTF8 sadi \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass "pass:${PASS_KEY}" -out "$OUT_FILE"

chmod 600 "$OUT_FILE"
find "$BACKUP_DIR" -name "sadi_pg17_*.dump.enc" -type f -mtime +"$RETENTION_DAYS" -delete
echo "[backup_daily] OK: $OUT_FILE ($(du -h "$OUT_FILE" | cut -f1))"
