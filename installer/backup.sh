#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${1:-/opt/jastipbunn}"
DATA_DIR="${APP_DIR}/local-data"
BACKUP_DIR="${APP_DIR}/backups"
TS="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${BACKUP_DIR}/jastipbunn-backup-${TS}.tar.gz"

if [[ ! -d "$DATA_DIR" ]]; then
  echo "Folder data tidak ditemukan: ${DATA_DIR}" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# Snapshot aman jika sqlite3 CLI tersedia (aman saat WAL mode aktif)
if command -v sqlite3 >/dev/null 2>&1 && [[ -f "${DATA_DIR}/jastipbunn.sqlite" ]]; then
  sqlite3 "${DATA_DIR}/jastipbunn.sqlite" ".backup '${DATA_DIR}/jastipbunn.snapshot.sqlite'"
fi

tar -czf "$OUT_FILE" -C "$APP_DIR" local-data
rm -f "${DATA_DIR}/jastipbunn.snapshot.sqlite"

echo "Backup berhasil dibuat: ${OUT_FILE}"
