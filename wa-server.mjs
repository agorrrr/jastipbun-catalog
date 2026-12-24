import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import {
  clearCloudWaAuth,
  uploadWaAuthDirToCloud,
} from './app/lib/wa-cloud-auth.ts';

const PORT = Number(process.env.PORT || 3001);
const AUTH_DIR = path.resolve(process.env.WA_AUTH_DIR || './wa-auth');
const TOKEN = (process.env.WA_GATEWAY_TOKEN || '').trim();

const state = {
  sock: null,
  status: 'close', // close | connecting | qr | open
  qrDataUrl: undefined,
  user: undefined,
  error: undefined,
  cloudUploaded: false,
  cloudUploadError: undefined,
  reconnectAttempts: 0,
  reconnectTimer: null,
  manualStop: false,
  connecting: false,
};

function hasSavedAuth() {
  return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
}

function publicState() {
  return {
    status: state.status,
    qrDataUrl: state.qrDataUrl,
    user: state.user,
    error: state.error,
    cloudUploaded: state.cloudUploaded,
    cloudUploadError: state.cloudUploadError,
    hasSavedAuth: hasSavedAuth(),
  };
}

async function syncAuthToCloud() {
  try {
    const res = await uploadWaAuthDirToCloud(AUTH_DIR, state.user);
    state.cloudUploaded = true;
    state.cloudUploadError = undefined;
    console.log(`Cloud cache uploaded (${res.fileCount} files) at ${res.updatedAt}`);
  } catch (err) {
    state.cloudUploadError = err instanceof Error ? err.message : 'Gagal upload ke cloud';
    console.error('Upload cloud cache failed:', state.cloudUploadError);
  }
}

async function connectWa(forceFresh = false) {
  if (state.connecting) return;
  if (state.status === 'open' && !forceFresh) return;

  state.connecting = true;
  state.manualStop = false;
  state.error = undefined;
  state.cloudUploaded = false;
  state.cloudUploadError = undefined;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  try {
    if (state.sock) {
      await state.sock.end(undefined).catch(() => {});
      state.sock = null;
    }

    if (forceFresh && fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(AUTH_DIR, { recursive: true });

    const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      const latest = await fetchLatestWaWebVersion();
      if (latest?.version) version = latest.version;
    } catch {
      // Fallback to Baileys default version
    }

    state.status = 'connecting';
    state.qrDataUrl = undefined;

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: authState,
      logger: pino({ level: 'silent' }),
      browser: Browsers.windows('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    state.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (state.sock !== sock) return;

      if (qr) {
        state.qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 320 });
        state.status = 'qr';
        state.error = undefined;
      }

      if (connection === 'open') {
        state.status = 'open';
        state.qrDataUrl = undefined;
        state.reconnectAttempts = 0;
        state.error = undefined;
        state.user = { id: sock.user?.id, name: sock.user?.name };
        console.log('WhatsApp terhubung:', state.user?.id || '');
        setTimeout(() => void syncAuthToCloud(), 2500);
      } else if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        state.qrDataUrl = undefined;
        state.user = undefined;

        if (code === DisconnectReason.loggedOut || code === 401) {
          if (fs.existsSync(AUTH_DIR)) {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          }
          await clearCloudWaAuth().catch(() => {});
          state.status = 'close';
          state.sock = null;
          state.error = 'Sesi WhatsApp logout. Scan QR ulang.';
          return;
        }

        if (!state.manualStop && (code === DisconnectReason.restartRequired || code === 515 || state.reconnectAttempts < 6)) {
          if (code === DisconnectReason.restartRequired || code === 515) {
            state.reconnectAttempts = 0;
          } else {
            state.reconnectAttempts += 1;
          }
          state.sock = null;
          state.status = 'connecting';
          state.error = undefined;
          const delayMs = code === DisconnectReason.restartRequired || code === 515 ? 800 : 2500;
          state.reconnectTimer = setTimeout(() => void connectWa(false), delayMs);
        } else {
          state.status = 'close';
          state.sock = null;
          state.error = lastDisconnect?.error?.message || 'Koneksi terputus.';
        }
      }
    });
  } catch (err) {
    state.status = 'close';
    state.error = err instanceof Error ? err.message : 'Gagal konek Baileys';
  } finally {
    state.connecting = false;
  }
}

async function disconnectWa() {
  state.manualStop = true;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.sock) {
    const s = state.sock;
    state.sock = null;
    await s.logout().catch(() => s.end(undefined).catch(() => {}));
  }
  if (fs.existsSync(AUTH_DIR)) {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  }
  await clearCloudWaAuth().catch(() => {});
  state.status = 'close';
  state.qrDataUrl = undefined;
  state.user = undefined;
  state.error = undefined;
  state.cloudUploaded = false;
  state.reconnectAttempts = 0;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(payload));
}

const QR_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Login WhatsApp Jastipbunn</title>
<style>
  body { font-family: system-ui, sans-serif; background:#F6F3EF; color:#2A201E; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; padding:16px; }
  .card { background:#fff; border:1px solid #EEE9E2; border-radius:16px; padding:24px; max-width:420px; width:100%; text-align:center; box-shadow:0 4px 20px rgba(0,0,0,0.06); }
  h1 { font-size:18px; margin:0 0 6px; }
  p { font-size:13px; color:#534542; margin:6px 0; }
  img { width:260px; height:260px; border:1px solid #E2DBD2; border-radius:12px; padding:8px; margin:14px auto; display:block; }
  .ok { background:#ECFDF5; border:1px solid #6EE7B7; color:#065F46; padding:12px; border-radius:10px; font-weight:600; font-size:13px; margin-top:12px; }
  .err { background:#FEF2F2; border:1px solid #FCA5A5; color:#991B1B; padding:10px; border-radius:10px; font-size:12px; margin-top:10px; }
  button { margin-top:12px; padding:8px 16px; border:0; border-radius:8px; background:#B8727E; color:#fff; font-weight:700; cursor:pointer; }
</style>
</head>
<body>
<div class="card">
  <h1>Login WhatsApp Jastipbunn</h1>
  <p id="sub">Memuat QR Code...</p>
  <div id="qrWrap"></div>
  <div id="msg"></div>
  <button onclick="resetQr()">Reset QR Baru</button>
</div>
<script>
async function poll() {
  try {
    const s = await (await fetch('/status')).json();
    const sub = document.getElementById('sub');
    const qrWrap = document.getElementById('qrWrap');
    const msg = document.getElementById('msg');
    if (s.status === 'qr' && s.qrDataUrl) {
      sub.textContent = 'Scan QR lewat WhatsApp HP -> Perangkat Tertaut';
      qrWrap.innerHTML = '<img src="' + s.qrDataUrl + '" alt="QR WhatsApp" />';
      msg.innerHTML = '';
    } else if (s.status === 'open') {
      sub.textContent = 'WhatsApp terhubung: ' + (s.user?.id ? s.user.id.split(':')[0] : '');
      qrWrap.innerHTML = '';
      if (s.cloudUploaded) {
        msg.innerHTML = '<div class="ok">Sesi WA berhasil diupload ke Cloud Vercel. Sekarang buka jastipbun-catalog.vercel.app/admin untuk kirim tagihan otomatis.</div>';
      } else if (s.cloudUploadError) {
        msg.innerHTML = '<div class="err">Gagal upload cache: ' + s.cloudUploadError + '</div>';
      } else {
        msg.innerHTML = '<div class="ok">Menyinkronkan sesi ke Cloud Vercel...</div>';
      }
    } else if (s.status === 'connecting') {
      sub.textContent = 'Menyambungkan ke server WhatsApp...';
      qrWrap.innerHTML = '';
    } else {
      sub.textContent = s.error || 'Menyiapkan koneksi...';
      qrWrap.innerHTML = '';
    }
  } catch (e) {}
}
async function resetQr() {
  await fetch('/connect', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ forceFresh:true }) });
  poll();
}
poll();
setInterval(poll, 1500);
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const url = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && url === '/qr') {
    if (state.status === 'close' && !state.connecting) {
      void connectWa(false);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(QR_HTML);
    return;
  }

  if (TOKEN && url !== '/qr') {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${TOKEN}`) {
      return sendJson(res, 401, { error: 'Unauthorized gateway token' });
    }
  }

  try {
    if (req.method === 'GET' && (url === '/' || url === '/status')) {
      return sendJson(res, 200, publicState());
    }

    if (req.method === 'POST' && url === '/connect') {
      const body = await readJsonBody(req);
      await connectWa(Boolean(body.forceFresh));
      for (let i = 0; i < 8; i++) {
        if (state.status === 'qr' || state.status === 'open') break;
        await new Promise((r) => setTimeout(r, 350));
      }
      return sendJson(res, 200, { success: true, state: publicState() });
    }

    if (req.method === 'POST' && url === '/disconnect') {
      await disconnectWa();
      return sendJson(res, 200, { success: true, state: publicState() });
    }

    if (req.method === 'POST' && url === '/send') {
      if (!state.sock || state.status !== 'open') {
        return sendJson(res, 400, { error: 'WhatsApp belum terhubung' });
      }
      const body = await readJsonBody(req);
      const digits = String(body.phone || '').replace(/\D/g, '');
      const text = String(body.text || '').trim();
      if (!digits || digits.length < 9 || !text) {
        return sendJson(res, 400, { error: 'phone dan text wajib diisi' });
      }

      let targetJid = `${digits}@s.whatsapp.net`;
      const lookup = await state.sock.onWhatsApp(digits).catch(() => undefined);
      const match = lookup?.[0];
      if (match && !match.exists) {
        return sendJson(res, 400, { error: `Nomor ${digits} tidak terdaftar di WhatsApp` });
      }
      if (match?.jid) targetJid = match.jid;

      const msgContent = body.imageBase64
        ? {
            image: Buffer.from(String(body.imageBase64), 'base64'),
            mimetype: String(body.imageMime || 'image/png'),
            caption: text,
          }
        : { text };
      const sent = await state.sock.sendMessage(targetJid, msgContent);
      return sendJson(res, 200, {
        success: true,
        jid: targetJid,
        messageId: sent?.key?.id,
      });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { error: err instanceof Error ? err.message : 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`WA QR Login page: http://localhost:${PORT}/qr`);
  void connectWa(false);
});
