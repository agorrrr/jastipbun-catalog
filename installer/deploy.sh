#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Jastipbunn (@jastipbunn_) - Offline Linux Deploy Script (deploy.sh)
# - Otomatis menyiapkan database SQLite (local-data/jastipbunn.sqlite)
# - Menjaga data lama & .env.local jika re-deploy (auto-backup sebelum update)
# - Menjalankan aplikasi via systemd (jika tersedia) atau nohup background
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="/opt/jastipbunn"
PORT="${PORT:-3000}"
SERVICE_NAME="jastipbunn"
FORCE_REBUILD=0
SKIP_SERVICE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)          APP_DIR="$2"; shift 2 ;;
    --port)         PORT="$2"; shift 2 ;;
    --service-name) SERVICE_NAME="$2"; shift 2 ;;
    --rebuild)      FORCE_REBUILD=1; shift ;;
    --skip-start)   SKIP_SERVICE=1; shift ;;
    *)
      echo "Argumen tidak dikenal: $1"
      echo "Pemakaian: ./deploy.sh [--dir /opt/jastipbunn] [--port 3000] [--rebuild]"
      exit 1
      ;;
  esac
done

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[INFO]${NC} $*"; }
log_ok()   { echo -e "${GREEN}[OK]${NC}   $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_err()  { echo -e "${RED}[ERR]${NC}  $*" >&2; }

if [[ "$(uname -s)" != "Linux" ]]; then
  log_err "deploy.sh khusus untuk Linux."
  exit 1
fi

export PATH="/usr/local/bin:/opt/jastipbunn-node/bin:${PATH}"

SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi
fi

# 1. Validasi Node.js & built-in node:sqlite
if ! command -v node >/dev/null 2>&1; then
  log_err "Node.js belum terinstall. Jalankan ./install.sh terlebih dahulu!"
  exit 1
fi

if ! node -e "const s = process.getBuiltinModule('node:sqlite'); if (!s?.DatabaseSync) process.exit(1);" 2>/dev/null; then
  log_err "Versi Node.js ($(node -v)) tidak mendukung node:sqlite. Jalankan ./install.sh untuk upgrade ke Node 24."
  exit 1
fi

echo "================================================================"
echo "  Jastipbunn (@jastipbunn_) - Deploy Aplikasi (Mode SQLite)     "
echo "================================================================"
log_info "Sumber paket : ${SCRIPT_DIR}"
log_info "Target folder: ${APP_DIR}"
log_info "Port HTTP    : ${PORT}"
log_info "Node.js      : $(node -v)"

# 2. Backup otomatis jika ada database sebelumnya
if [[ -d "${APP_DIR}/local-data" ]]; then
  BACKUP_DIR="${APP_DIR}/backups"
  TS="$(date +%Y%m%d-%H%M%S)"
  $SUDO mkdir -p "$BACKUP_DIR"
  log_info "Mencadangkan data lama ke ${BACKUP_DIR}/local-data-${TS}.tar.gz ..."
  $SUDO tar -czf "${BACKUP_DIR}/local-data-${TS}.tar.gz" -C "$APP_DIR" local-data || true
  log_ok "Backup selesai."
fi

# 3. Siapkan direktori target & salin semua file aplikasi (TANPA menimpa local-data & .env.local)
$SUDO mkdir -p "$APP_DIR"
if [[ "$SCRIPT_DIR" != "$APP_DIR" ]]; then
  log_info "Menyalin file aplikasi & aset ke ${APP_DIR}..."
  if command -v rsync >/dev/null 2>&1; then
    $SUDO rsync -a \
      --exclude 'local-data/' \
      --exclude '.env.local' \
      --exclude 'backups/' \
      --exclude 'offline/' \
      --exclude '.git/' \
      "${SCRIPT_DIR}/" "${APP_DIR}/"
  else
    # Fallback murni tanpa rsync
    $SUDO tar \
      --exclude='./local-data' \
      --exclude='./.env.local' \
      --exclude='./backups' \
      --exclude='./offline' \
      --exclude='./.git' \
      -cf - -C "$SCRIPT_DIR" . | $SUDO tar -xf - -C "$APP_DIR"
  fi
  if [[ -n "$SUDO" ]]; then
    $SUDO chown -R "$(id -un):$(id -gn)" "$APP_DIR" || true
  fi
  log_ok "File & aset disalin (data lama tetap aman)."
fi

cd "$APP_DIR"
mkdir -p local-data/uploads/market-assets local-data/uploads/payment-proofs

# 4. Buat .env.local otomatis jika belum ada (mode SQLite 100% lokal)
if [[ ! -f "${APP_DIR}/.env.local" ]]; then
  ADM_SEC="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  CUST_SEC="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  cat > "${APP_DIR}/.env.local" <<EOF
DB_MODE=sqlite
SQLITE_DATA_DIR=${APP_DIR}/local-data
SQLITE_DB_PATH=${APP_DIR}/local-data/jastipbunn.sqlite
NEXT_PUBLIC_CHECKOUT_ENABLED=false
PORT=${PORT}
ADMIN_USERNAME=ibun
ADMIN_PASSWORD=ibuncantik
ADMIN_SESSION_SECRET=${ADM_SEC}
CUSTOMER_SESSION_SECRET=${CUST_SEC}
EOF
  chmod 600 "${APP_DIR}/.env.local"
  log_ok "File .env.local dibuat (DB_MODE=sqlite)."
else
  log_warn ".env.local sudah ada, dipertahankan tanpa diubah."
  if ! grep -q '^DB_MODE=' "${APP_DIR}/.env.local"; then
    echo "DB_MODE=sqlite" >> "${APP_DIR}/.env.local"
  fi
fi

# Export env vars untuk init-sqlite & build
set -a
# shellcheck disable=SC1091
source "${APP_DIR}/.env.local"
set +a

# 5. Siapkan node_modules (offline first!)
if [[ -d "${APP_DIR}/node_modules" && -d "${APP_DIR}/node_modules/next" ]]; then
  log_ok "node_modules sudah tersedia (skip install)."
elif [[ -f "${APP_DIR}/vendor/node_modules.tar.gz" ]]; then
  log_info "Mengekstrak node_modules offline dari vendor/node_modules.tar.gz..."
  tar -xzf "${APP_DIR}/vendor/node_modules.tar.gz" -C "$APP_DIR"
  log_ok "node_modules offline siap."
elif [[ -d "${SCRIPT_DIR}/offline/npm-cache" ]]; then
  log_info "Memasang dependency dari npm-cache offline..."
  npm ci --offline --cache "${SCRIPT_DIR}/offline/npm-cache"
  log_ok "Dependency terinstall offline."
else
  log_info "Memasang dependency via npm install..."
  npm install --no-audit --no-fund
  log_ok "Dependency terinstall."
fi

# 6. Inisialisasi otomatis database SQLite & seed 67 produk Melstore End Year Sale
log_info "Menyiapkan database SQLite & seed katalog..."
node scripts/init-sqlite.mjs
log_ok "Database SQLite siap: ${SQLITE_DB_PATH:-${APP_DIR}/local-data/jastipbunn.sqlite}"

# 7. Build aplikasi Next.js jika belum ada .next/BUILD_ID atau --rebuild diminta
if [[ ! -f "${APP_DIR}/.next/BUILD_ID" || "$FORCE_REBUILD" -eq 1 ]]; then
  log_info "Membangun aplikasi Next.js (npm run build)..."
  npm run build
  log_ok "Build produksi selesai."
else
  log_ok "Build .next sudah tersedia (pakai --rebuild jika ingin build ulang)."
fi

# 8. Jalankan aplikasi (systemd jika tersedia, fallback nohup)
if [[ "$SKIP_SERVICE" -eq 1 ]]; then
  log_warn "Flag --skip-start aktif, aplikasi tidak dijalankan otomatis."
  exit 0
fi

RUN_USER="$(id -un)"
if [[ -n "$SUDO" && -n "${SUDO_USER:-}" ]]; then
  RUN_USER="$SUDO_USER"
fi

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
  log_info "Mengonfigurasi layanan systemd: ${SERVICE_NAME}.service ..."
  NODE_BIN="$(command -v node)"
  NEXT_BIN="${APP_DIR}/node_modules/next/dist/bin/next"
  SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

  $SUDO tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=Jastipbunn (@jastipbunn_) Catalog & Marketplace (SQLite Offline)
After=network.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env.local
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=HOSTNAME=0.0.0.0
ExecStart=${NODE_BIN} ${NEXT_BIN} start -p ${PORT} -H 0.0.0.0
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

  $SUDO systemctl daemon-reload
  $SUDO systemctl enable "${SERVICE_NAME}" >/dev/null
  $SUDO systemctl restart "${SERVICE_NAME}"
  log_ok "Service ${SERVICE_NAME} berjalan & otomatis aktif saat boot."
else
  log_warn "systemd tidak aktif di environment ini. Menjalankan via nohup background..."
  PID_FILE="${APP_DIR}/local-data/${SERVICE_NAME}.pid"
  LOG_FILE="${APP_DIR}/local-data/${SERVICE_NAME}.log"
  if [[ -f "$PID_FILE" ]]; then
    OLD_PID="$(cat "$PID_FILE" || true)"
    if [[ -n "$OLD_PID" ]] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID" || true
      sleep 1
    fi
  fi
  NODE_ENV=production HOSTNAME=0.0.0.0 PORT="$PORT" \
    nohup node "${APP_DIR}/node_modules/next/dist/bin/next" start -p "$PORT" -H 0.0.0.0 \
    > "$LOG_FILE" 2>&1 &
  echo $! > "$PID_FILE"
  log_ok "Aplikasi berjalan (PID $(cat "$PID_FILE"), log: ${LOG_FILE})."
fi

# 9. Health check lokal
log_info "Menunggu aplikasi siap..."
READY=0
for _ in $(seq 1 20); do
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS "http://127.0.0.1:${PORT}/api/market/catalog" >/dev/null 2>&1; then
      READY=1
      break
    fi
  fi
  sleep 1
done

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'IP_SERVER')"

echo ""
echo "================================================================"
if [[ "$READY" -eq 1 ]]; then
  log_ok "DEPLOY JASTIPBUNN BERHASIL & ONLINE!"
else
  log_warn "Service sudah dimulai, namun health check belum merespons. Cek log di bawah."
fi
echo "  Akses Lokal   : http://localhost:${PORT}"
echo "  Akses LAN     : http://${LAN_IP}:${PORT}"
echo "  List Keranjang: http://${LAN_IP}:${PORT}/keranjang"
echo "  Login Admin   : http://${LAN_IP}:${PORT}/admin"
echo "  Database      : ${SQLITE_DB_PATH:-${APP_DIR}/local-data/jastipbunn.sqlite}"
echo ""
echo "  Perintah berguna:"
echo "    Status service : sudo systemctl status ${SERVICE_NAME}"
echo "    Lihat log      : sudo journalctl -u ${SERVICE_NAME} -f"
echo "    Backup DB      : ${APP_DIR}/backup.sh"
echo "================================================================"
