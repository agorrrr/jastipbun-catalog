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

const PORT = Number(process.env.PORT || 3001);
const AUTH_DIR = path.resolve(process.env.WA_AUTH_DIR || './wa-auth');
const TOKEN = (process.env.WA_GATEWAY_TOKEN || '').trim();

const state = {
  sock: null,
  status: 'close', // close | connecting | qr | open
  qrDataUrl: undefined,
  user: undefined,
  error: undefined,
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
    hasSavedAuth: hasSavedAuth(),
  };
}

async function connectWa(forceFresh = false) {
  if (state.connecting) return;
  if (state.status === 'open' && !forceFresh) return;

  state.connecting = true;
  state.manualStop = false;
  state.error = undefined;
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
        state.qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 280 });
        state.status = 'qr';
        state.error = undefined;
      }

      if (connection === 'open') {
        state.status = 'open';
        state.qrDataUrl = undefined;
        state.reconnectAttempts = 0;
        state.error = undefined;
        state.user = { id: sock.user?.id, name: sock.user?.name };
      } else if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        state.qrDataUrl = undefined;
        state.user = undefined;

        if (code === DisconnectReason.loggedOut || code === 401) {
          if (fs.existsSync(AUTH_DIR)) {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          }
          state.status = 'close';
          state.sock = null;
          state.error = 'Sesi WhatsApp logout. Silakan hubungkan & scan QR ulang.';
          return;
        }

        if (!state.manualStop && state.reconnectAttempts < 6) {
          state.reconnectAttempts += 1;
          state.status = 'connecting';
          const delayMs = code === DisconnectReason.restartRequired ? 1000 : 2500;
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
  state.status = 'close';
  state.qrDataUrl = undefined;
  state.user = undefined;
  state.error = undefined;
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

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  if (TOKEN) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${TOKEN}`) {
      return sendJson(res, 401, { error: 'Unauthorized gateway token' });
    }
  }

  const url = (req.url || '/').split('?')[0];

  try {
    if (req.method === 'GET' && (url === '/' || url === '/status')) {
      return sendJson(res, 200, publicState());
    }

    if (req.method === 'POST' && url === '/connect') {
      const body = await readJsonBody(req);
      await connectWa(Boolean(body.forceFresh));
      // Wait briefly so QR image is ready immediately on first response when possible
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

      const sent = await state.sock.sendMessage(targetJid, { text });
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
  console.log(`Jastipbun Baileys WA Server listening on port ${PORT}`);
  if (hasSavedAuth()) {
    void connectWa(false);
  }
});
