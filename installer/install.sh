#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Jastipbunn (@jastipbunn_) - Offline Linux Prerequisites Installer (install.sh)
# Mendeteksi distro Linux (Debian/Ubuntu vs RHEL/Rocky/Alma/CentOS/Fedora/dll),
# memindai aplikasi pendukung yang sudah ada (skip jika sudah terinstall),
# dan memasang Node.js >= 22.13 (rekomendasi v24) dari paket offline terlebih dahulu.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OFFLINE_DIR="${SCRIPT_DIR}/offline"
MIN_NODE_MAJOR=22
MIN_NODE_MINOR=13
NODE_PREFIX="/opt/jastipbunn-node"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info()  { echo -e "${BLUE}[INFO]${NC} $*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC}   $*"; }
log_skip()  { echo -e "${YELLOW}[SKIP]${NC} $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_err()   { echo -e "${RED}[ERR]${NC}  $*" >&2; }

# 1. Pastikan dijalankan di Linux
if [[ "$(uname -s)" != "Linux" ]]; then
  log_err "Installer ini khusus untuk sistem operasi Linux (terdeteksi: $(uname -s))."
  exit 1
fi

# 2. Root / sudo helper
SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    log_err "Jalankan script ini sebagai root atau install sudo terlebih dahulu."
    exit 1
  fi
fi

# 3. Validasi distro Linux (RHEL / Debian / Arch / Alpine / SUSE / lainnya)
OS_ID="unknown"
OS_ID_LIKE=""
OS_NAME="Linux Unknown"
OS_VER=""
OS_FAMILY="unknown"
PKG_MGR=""

if [[ -f /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  OS_ID="${ID:-unknown}"
  OS_ID_LIKE="${ID_LIKE:-}"
  OS_NAME="${PRETTY_NAME:-${NAME:-Linux}}"
  OS_VER="${VERSION_ID:-}"
fi

match_id=" ${OS_ID,,} ${OS_ID_LIKE,,} "
if [[ "$match_id" =~ \ (debian|ubuntu|linuxmint|pop|kali|raspbian|zorin|elementary|mx)\  ]]; then
  OS_FAMILY="debian"
  PKG_MGR="apt-get"
elif [[ "$match_id" =~ \ (rhel|centos|rocky|almalinux|fedora|ol|amzn|scientific)\  ]]; then
  OS_FAMILY="rhel"
  if command -v dnf >/dev/null 2>&1; then
    PKG_MGR="dnf"
  elif command -v yum >/dev/null 2>&1; then
    PKG_MGR="yum"
  fi
elif [[ "$match_id" =~ \ (arch|manjaro|endeavouros)\  ]]; then
  OS_FAMILY="arch"
  PKG_MGR="pacman"
elif [[ "$match_id" =~ \ (alpine)\  ]]; then
  OS_FAMILY="alpine"
  PKG_MGR="apk"
elif [[ "$match_id" =~ \ (opensuse|opensuse-leap|opensuse-tumbleweed|sles|suse)\  ]]; then
  OS_FAMILY="suse"
  PKG_MGR="zypper"
elif [[ -f /etc/redhat-release ]]; then
  OS_FAMILY="rhel"
  PKG_MGR="$(command -v dnf >/dev/null 2>&1 && echo dnf || echo yum)"
elif [[ -f /etc/debian_version ]]; then
  OS_FAMILY="debian"
  PKG_MGR="apt-get"
fi

# Deteksi arsitektur CPU
RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *)
    log_err "Arsitektur CPU belum didukung otomatis: ${RAW_ARCH}"
    exit 1
    ;;
esac

echo "================================================================"
echo "  Jastipbunn (@jastipbunn_) - Installer Prasyarat Linux Offline "
echo "================================================================"
log_info "Sistem Operasi : ${OS_NAME} (id=${OS_ID}, ver=${OS_VER:-n/a})"
log_info "Keluarga Linux : ${OS_FAMILY} (package manager: ${PKG_MGR:-none})"
log_info "Arsitektur CPU : ${RAW_ARCH} (node arch: ${NODE_ARCH})"

if [[ "$OS_FAMILY" == "unknown" ]]; then
  log_warn "Distro Linux tidak dikenali sebagai Debian/RHEL/Arch/Alpine/SUSE."
  log_warn "Script tetap mencoba memasang Node.js offline dari folder offline/."
fi

# Helper: cek versi Node.js >= 22.13 (wajib untuk built-in node:sqlite)
node_meets_requirement() {
  if ! command -v node >/dev/null 2>&1; then
    return 1
  fi
  local ver major minor
  ver="$(node -v 2>/dev/null | sed 's/^v//')"
  major="$(echo "$ver" | cut -d. -f1)"
  minor="$(echo "$ver" | cut -d. -f2)"
  if [[ "$major" -gt "$MIN_NODE_MAJOR" ]]; then
    return 0
  fi
  if [[ "$major" -eq "$MIN_NODE_MAJOR" && "$minor" -ge "$MIN_NODE_MINOR" ]]; then
    return 0
  fi
  return 1
}

# Helper: cek apakah internet aktif (opsional fallback jika paket offline tidak ada)
has_internet() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 4 https://nodejs.org/dist/index.json >/dev/null 2>&1 && return 0
  fi
  return 1
}

# Helper: install paket sistem via folder offline atau package manager online
APT_UPDATED=0
install_sys_pkg() {
  local cmd_name="$1"
  local deb_pkg="$2"
  local rpm_pkg="$3"
  local arch_pkg="$4"
  local apk_pkg="$5"
  local suse_pkg="$6"

  if command -v "$cmd_name" >/dev/null 2>&1; then
    log_skip "${cmd_name} sudah terinstall ($(command -v "$cmd_name"))."
    return 0
  fi

  # 1. Coba paket offline lokal (.deb / .rpm)
  if [[ "$OS_FAMILY" == "debian" && -d "${OFFLINE_DIR}/debs" ]]; then
    shopt -s nullglob
    local deb_files=("${OFFLINE_DIR}/debs/${deb_pkg}"*.deb)
    shopt -u nullglob
    if [[ "${#deb_files[@]}" -gt 0 ]]; then
      log_info "Memasang ${deb_pkg} dari paket offline..."
      $SUDO dpkg -i "${deb_files[@]}" || true
      command -v "$cmd_name" >/dev/null 2>&1 && { log_ok "${cmd_name} terinstall (offline)."; return 0; }
    fi
  elif [[ "$OS_FAMILY" == "rhel" && -d "${OFFLINE_DIR}/rpms" ]]; then
    shopt -s nullglob
    local rpm_files=("${OFFLINE_DIR}/rpms/${rpm_pkg}"*.rpm)
    shopt -u nullglob
    if [[ "${#rpm_files[@]}" -gt 0 ]]; then
      log_info "Memasang ${rpm_pkg} dari paket offline..."
      $SUDO rpm -Uvh --replacepkgs "${rpm_files[@]}" || true
      command -v "$cmd_name" >/dev/null 2>&1 && { log_ok "${cmd_name} terinstall (offline)."; return 0; }
    fi
  fi

  # 2. Fallback online jika package manager tersedia
  if [[ -n "$PKG_MGR" ]]; then
    log_info "Mencoba memasang ${cmd_name} via ${PKG_MGR}..."
    case "$OS_FAMILY" in
      debian)
        if [[ "$APT_UPDATED" -eq 0 ]]; then
          $SUDO apt-get update -y || { log_warn "apt-get update gagal (mode offline?), melewati ${cmd_name}."; return 1; }
          APT_UPDATED=1
        fi
        $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y "$deb_pkg" || return 1
        ;;
      rhel)
        $SUDO "$PKG_MGR" install -y "$rpm_pkg" || return 1
        ;;
      arch)
        $SUDO pacman -Sy --noconfirm "$arch_pkg" || return 1
        ;;
      alpine)
        $SUDO apk add --no-cache "$apk_pkg" || return 1
        ;;
      suse)
        $SUDO zypper --non-interactive install "$suse_pkg" || return 1
        ;;
      *)
        return 1
        ;;
    esac
    if command -v "$cmd_name" >/dev/null 2>&1; then
      log_ok "${cmd_name} berhasil terinstall."
      return 0
    fi
  fi

  log_warn "${cmd_name} belum tersedia (tidak ada paket offline / koneksi internet)."
  return 1
}

echo ""
log_info "--- Tahap 1: Scan Aplikasi Pendukung ---"
install_sys_pkg "tar"     "tar"       "tar"     "tar"     "tar"     "tar"     || true
install_sys_pkg "gzip"    "gzip"      "gzip"    "gzip"    "gzip"    "gzip"    || true
install_sys_pkg "xz"      "xz-utils"  "xz"      "xz"      "xz"      "xz"      || true
install_sys_pkg "unzip"   "unzip"     "unzip"   "unzip"   "unzip"   "unzip"   || true
install_sys_pkg "curl"    "curl"      "curl"    "curl"    "curl"    "curl"    || true
install_sys_pkg "sqlite3" "sqlite3"   "sqlite"  "sqlite"  "sqlite"  "sqlite3" || true

# Note: ca-certificates penting jika server butuh fetch Google Spreadsheet
if [[ "$OS_FAMILY" == "debian" ]]; then
  dpkg -s ca-certificates >/dev/null 2>&1 && log_skip "ca-certificates sudah terinstall." || true
elif [[ "$OS_FAMILY" == "rhel" ]]; then
  rpm -q ca-certificates >/dev/null 2>&1 && log_skip "ca-certificates sudah terinstall." || true
fi

echo ""
log_info "--- Tahap 2: Scan & Install Node.js (>= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} untuk built-in SQLite) ---"
if node_meets_requirement; then
  log_skip "Node.js sudah memenuhi syarat: $(node -v) ($(command -v node))"
  if command -v npm >/dev/null 2>&1; then
    log_skip "npm sudah terinstall: $(npm -v)"
  fi
else
  if command -v node >/dev/null 2>&1; then
    log_warn "Versi Node.js saat ini ($(node -v)) terlalu lama. Dibutuhkan >= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} untuk modul node:sqlite."
  else
    log_info "Node.js belum terinstall."
  fi

  NODE_INSTALLED=0

  # Prioritas 1: Paket offline Node.js di folder offline/
  if [[ -d "$OFFLINE_DIR" ]]; then
    shopt -s nullglob
    node_tarballs=("${OFFLINE_DIR}"/node-v*-linux-"${NODE_ARCH}".tar.xz "${OFFLINE_DIR}"/node-v*-linux-"${NODE_ARCH}".tar.gz)
    shopt -u nullglob

    if [[ "${#node_tarballs[@]}" -gt 0 ]]; then
      TARBALL="${node_tarballs[0]}"
      log_info "Ditemukan paket Node.js offline: $(basename "$TARBALL")"

      # Verifikasi checksum jika file .sha256 tersedia
      if [[ -f "${TARBALL}.sha256" ]] && command -v sha256sum >/dev/null 2>&1; then
        log_info "Memverifikasi SHA256..."
        (cd "$(dirname "$TARBALL")" && sha256sum -c "$(basename "$TARBALL").sha256")
      fi

      log_info "Mengekstrak Node.js ke ${NODE_PREFIX}..."
      $SUDO rm -rf "$NODE_PREFIX"
      $SUDO mkdir -p "$NODE_PREFIX"
      if [[ "$TARBALL" == *.tar.xz ]]; then
        $SUDO tar -xJf "$TARBALL" -C "$NODE_PREFIX" --strip-components=1
      else
        $SUDO tar -xzf "$TARBALL" -C "$NODE_PREFIX" --strip-components=1
      fi
      $SUDO ln -sf "${NODE_PREFIX}/bin/node" /usr/local/bin/node
      $SUDO ln -sf "${NODE_PREFIX}/bin/npm"  /usr/local/bin/npm
      $SUDO ln -sf "${NODE_PREFIX}/bin/npx"  /usr/local/bin/npx
      export PATH="/usr/local/bin:${NODE_PREFIX}/bin:${PATH}"
      NODE_INSTALLED=1
      log_ok "Node.js offline terinstall: $(node -v) | npm $(npm -v)"
    fi
  fi

  # Prioritas 2: Fallback online (hanya jika tidak ada tarball offline & internet hidup)
  if [[ "$NODE_INSTALLED" -eq 0 ]]; then
    if has_internet; then
      log_warn "Tarball offline untuk linux-${NODE_ARCH} tidak ditemukan. Menginstall Node.js 24.x online..."
      if [[ "$OS_FAMILY" == "debian" ]]; then
        curl -fsSL https://deb.nodesource.com/setup_24.x | $SUDO -E bash -
        $SUDO apt-get install -y nodejs
        NODE_INSTALLED=1
      elif [[ "$OS_FAMILY" == "rhel" ]]; then
        curl -fsSL https://rpm.nodesource.com/setup_24.x | $SUDO bash -
        $SUDO "$PKG_MGR" install -y nodejs
        NODE_INSTALLED=1
      else
        log_err "Fallback online belum tersedia untuk distro ${OS_FAMILY}. Taruh node-v24.*-linux-${NODE_ARCH}.tar.xz di folder offline/ lalu jalankan ulang."
        exit 1
      fi
    else
      log_err "Node.js >= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} tidak ditemukan dan tidak ada paket offline / koneksi internet."
      log_err "Solusi: taruh file node-v24.x-linux-${NODE_ARCH}.tar.xz ke folder: ${OFFLINE_DIR}/"
      exit 1
    fi
  fi
fi

# Verifikasi final built-in node:sqlite
if node -e "const s = process.getBuiltinModule('node:sqlite'); if (!s?.DatabaseSync) process.exit(1);" 2>/dev/null; then
  log_ok "Modul SQLite bawaan Node.js (node:sqlite) aktif & siap dipakai."
else
  log_err "Modul node:sqlite tidak tersedia di $(node -v). Gunakan Node.js >= v22.13 / v24."
  exit 1
fi

echo ""
echo "================================================================"
log_ok "Semua prasyarat selesai diperiksa/dipasang!"
echo "  Node.js : $(node -v) ($(command -v node))"
echo "  npm     : $(npm -v 2>/dev/null || echo 'n/a')"
echo "  Distro  : ${OS_NAME} [${OS_FAMILY}]"
echo ""
echo "  Langkah selanjutnya:"
echo "    chmod +x deploy.sh && ./deploy.sh"
echo "================================================================"
