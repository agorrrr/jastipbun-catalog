# Jastipbunn (`@jastipbunn_`) — Panduan Installer Linux Offline

Paket **`jastipbun-app.zip`** berisi seluruh source code aplikasi, aset gambar katalog (67 produk **Melstore End Year Sale**), adapter database **SQLite otomatis** (`DB_MODE=sqlite`), serta 2 script installer Linux:

1. **`install.sh`** — Mendeteksi distro Linux (`Debian/Ubuntu`, `RHEL/Rocky/Alma/CentOS/Fedora`, `Arch`, `Alpine`, `SUSE`), memindai aplikasi pendukung yang sudah ada (**otomatis skip jika sudah terinstall**), dan memasang **Node.js ≥ 22.13 / v24** (dari folder `offline/` tanpa internet jika tarball tersedia).
2. **`deploy.sh`** — Menyiapkan database **SQLite** otomatis (`local-data/jastipbunn.sqlite`), auto-seed 67 produk **Melstore End Year Sale**, menjaga data lama & `.env.local` saat update/redeploy (auto-backup), mem-build aplikasi, dan menjalankan service **systemd** (`jastipbunn.service`).

---

## Cara Install di Server Linux

```bash
# 1. Ekstrak zip
unzip jastipbun-app.zip -d jastipbun-app
cd jastipbun-app

# 2. Beri izin eksekusi
chmod +x install.sh deploy.sh backup.sh

# 3. Install prasyarat (validasi distro & skip yang sudah ada)
sudo ./install.sh

# 4. Deploy aplikasi & database SQLite otomatis
sudo ./deploy.sh
```

Opsi tambahan `deploy.sh`:
```bash
sudo ./deploy.sh --dir /opt/jastipbunn --port 3000
sudo ./deploy.sh --rebuild   # paksa build ulang Next.js setelah ubah kode
```

---

## Mode 100% Offline (Tanpa Internet)

- **Node.js offline**: pastikan file `node-v24.*-linux-x64.tar.xz` (atau `arm64`) ada di dalam folder `offline/`. Script `install.sh` akan langsung mengekstraknya ke `/opt/jastipbunn-node` tanpa koneksi internet (dan memverifikasi `sha256sum` bila file `.sha256` tersedia).
- **Paket `node_modules` offline**: untuk server yang benar-benar tidak punya internet sama sekali saat `deploy.sh`, jalankan 1x `npm install --omit=optional` di PC Linux sejenis (x64/arm64) lalu arsipkan menjadi `vendor/node_modules.tar.gz`, atau simpan cache npm di `offline/npm-cache/`.
- **Paket sistem `.deb` / `.rpm`**: jika `tar`, `xz`, `unzip`, `curl`, atau `sqlite3` belum terinstall di server offline, taruh file `.deb` di `offline/debs/` (Debian/Ubuntu) atau `.rpm` di `offline/rpms/` (RHEL/Rocky/Alma).

---

## Database & Data Lokal

- Semua data tersimpan di **`/opt/jastipbunn/local-data/`**:
  - `jastipbunn.sqlite` — Event, produk, customer, keranjang, booking, settings, dan orders sheet.
  - `uploads/market-assets/` — Upload foto produk & gambar QRIS.
  - `uploads/payment-proofs/` — Upload bukti pembayaran (private, dicek auth admin/pemilik).
- **Backup manual**:
  ```bash
  /opt/jastipbunn/backup.sh
  ```
- Saat menjalankan `./deploy.sh` ulang untuk update aplikasi, folder `local-data/` dan `.env.local` **tidak akan tertimpa** dan otomatis dibackup ke `/opt/jastipbunn/backups/`.

---

## Akses & Pengaturan

- **Katalog Publik**: `http://<IP_SERVER>:3000/`
- **List Keranjang**: `http://<IP_SERVER>:3000/keranjang`
- **Admin Panel**: `http://<IP_SERVER>:3000/admin` (default di `.env.local`: `ADMIN_USERNAME=ibun`, `ADMIN_PASSWORD=ibuncantik` — disarankan segera diganti di `.env.local`!)
- **Mengaktifkan Checkout kembali**: ubah `NEXT_PUBLIC_CHECKOUT_ENABLED=true` di `/opt/jastipbunn/.env.local`, lalu jalankan `sudo ./deploy.sh --rebuild`.

---

## Ide & Rekomendasi Tambahan

1. **Pakai `node:sqlite` bawaan Node 24** — Tidak butuh `gcc`, `make`, atau `python3` untuk kompilasi `better-sqlite3` di server offline.
2. **Pakai `systemd` (bukan `pm2`)** — Sudah bawaan Debian & RHEL, auto-restart saat crash, auto-start saat server reboot, tanpa dependency global tambahan.
3. **Firewall**:
   - Ubuntu/Debian (`ufw`): `sudo ufw allow 3000/tcp`
   - RHEL/Rocky/Alma (`firewalld`): `sudo firewall-cmd --add-port=3000/tcp --permanent && sudo firewall-cmd --reload`
4. **Reverse Proxy Nginx (opsional untuk domain/HTTPS)**: arahkan `proxy_pass http://127.0.0.1:3000;` dan set `client_max_body_size 15M;` untuk upload foto QRIS/bukti bayar.
5. **Cron Backup Harian**: `0 2 * * * /opt/jastipbunn/backup.sh >/dev/null 2>&1`
