import fs from 'fs';
import path from 'path';
import type { WASocket } from '@whiskeysockets/baileys';
import { getLocalDataDir } from './orders-store';

export type WaConnectionStatus = 'close' | 'connecting' | 'qr' | 'open';

export interface WaPublicState {
  status: WaConnectionStatus;
  qrDataUrl?: string;
  user?: { id?: string; name?: string };
  error?: string;
  hasSavedAuth: boolean;
  isVercel: boolean;
}

interface WaRuntime {
  sock: WASocket | null;
  status: WaConnectionStatus;
  qrDataUrl?: string;
  user?: { id?: string; name?: string };
  error?: string;
  reconnectAttempts: number;
  reconnectTimer?: NodeJS.Timeout;
  connectingLock: boolean;
  manualStop: boolean;
}

const g = globalThis as unknown as { __jastipbunWaRuntime?: WaRuntime };
if (!g.__jastipbunWaRuntime) {
  g.__jastipbunWaRuntime = {
    sock: null,
    status: 'close',
    reconnectAttempts: 0,
    connectingLock: false,
    manualStop: false,
  };
}
const wa = g.__jastipbunWaRuntime;

function getWaAuthDir(): string {
  return path.join(getLocalDataDir(), 'wa-auth');
}

function hasSavedAuth(): boolean {
  try {
    return fs.existsSync(path.join(getWaAuthDir(), 'creds.json'));
  } catch {
    return false;
  }
}

export function getWaState(): WaPublicState {
  return {
    status: wa.status,
    qrDataUrl: wa.qrDataUrl,
    user: wa.user,
    error: wa.error,
    hasSavedAuth: hasSavedAuth(),
    isVercel: Boolean(process.env.VERCEL),
  };
}

export async function ensureWaAutoConnect(): Promise<WaPublicState> {
  if (
    !process.env.VERCEL &&
    wa.status === 'close' &&
    !wa.connectingLock &&
    !wa.manualStop &&
    hasSavedAuth()
  ) {
    await connectWhatsApp(false);
  }
  return getWaState();
}

export async function connectWhatsApp(forceFresh = false): Promise<WaPublicState> {
  if (process.env.VERCEL) {
    wa.error = 'WhatsApp Baileys tidak dapat berjalan di Vercel serverless. Jalankan server lokal di PC.';
    return getWaState();
  }

  if (wa.connectingLock) return getWaState();
  if (wa.status === 'open' && !forceFresh) return getWaState();

  wa.connectingLock = true;
  wa.manualStop = false;
  wa.error = undefined;

  if (wa.reconnectTimer) {
    clearTimeout(wa.reconnectTimer);
    wa.reconnectTimer = undefined;
  }

  try {
    if (wa.sock) {
      try {
        await wa.sock.end(undefined);
      } catch {
        // ignore close errors on stale socket
      }
      wa.sock = null;
    }

    const authDir = getWaAuthDir();
    if (forceFresh && fs.existsSync(authDir)) {
      fs.rmSync(authDir, { recursive: true, force: true });
    }
    if (!fs.existsSync(authDir)) {
      fs.mkdirSync(authDir, { recursive: true });
    }

    const [baileys, qrcodeMod, pinoMod] = await Promise.all([
      import('@whiskeysockets/baileys'),
      import('qrcode'),
      import('pino'),
    ]);

    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestWaWebVersion,
      Browsers,
    } = baileys;
    const QRCode = qrcodeMod.default;
    const pino = pinoMod.default;

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestWaWebVersion();
      if (latest?.version) version = latest.version;
    } catch {
      // use Baileys bundled default version on offline/timeout
    }

    wa.status = 'connecting';
    wa.qrDataUrl = undefined;

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: state,
      logger: pino({ level: 'silent' }) as never,
      browser: Browsers.windows('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    wa.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      // Ignore events from stale sockets replaced by newer connections
      if (wa.sock !== sock) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          wa.qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 280 });
          wa.status = 'qr';
          wa.error = undefined;
        } catch (err) {
          console.error('QR generation error:', err);
        }
      }

      if (connection === 'open') {
        wa.status = 'open';
        wa.qrDataUrl = undefined;
        wa.reconnectAttempts = 0;
        wa.error = undefined;
        wa.user = {
          id: sock.user?.id,
          name: sock.user?.name,
        };
      } else if (connection === 'close') {
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number }; message?: string }
        )?.output?.statusCode;

        wa.qrDataUrl = undefined;
        wa.user = undefined;

        if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
          if (fs.existsSync(authDir)) {
            fs.rmSync(authDir, { recursive: true, force: true });
          }
          wa.status = 'close';
          wa.sock = null;
          wa.error = 'Sesi WhatsApp logout. Klik Hubungkan & Scan QR ulang.';
          return;
        }

        if (!wa.manualStop && wa.reconnectAttempts < 6) {
          wa.reconnectAttempts += 1;
          wa.status = 'connecting';
          const delayMs = statusCode === DisconnectReason.restartRequired ? 1000 : 2500;
          wa.reconnectTimer = setTimeout(() => {
            void connectWhatsApp(false);
          }, delayMs);
        } else {
          wa.status = 'close';
          wa.sock = null;
          wa.error = lastDisconnect?.error?.message || 'Koneksi WhatsApp terputus.';
        }
      }
    });
  } catch (err: unknown) {
    wa.status = 'close';
    wa.error = err instanceof Error ? err.message : 'Gagal memulai koneksi WhatsApp';
  } finally {
    wa.connectingLock = false;
  }

  return getWaState();
}

export async function disconnectWhatsApp(): Promise<WaPublicState> {
  wa.manualStop = true;
  if (wa.reconnectTimer) {
    clearTimeout(wa.reconnectTimer);
    wa.reconnectTimer = undefined;
  }

  if (wa.sock) {
    const s = wa.sock;
    wa.sock = null;
    try {
      await s.logout();
    } catch {
      try {
        await s.end(undefined);
      } catch {
        // ignore
      }
    }
  }

  const authDir = getWaAuthDir();
  if (fs.existsSync(authDir)) {
    fs.rmSync(authDir, { recursive: true, force: true });
  }

  wa.status = 'close';
  wa.qrDataUrl = undefined;
  wa.user = undefined;
  wa.error = undefined;
  wa.reconnectAttempts = 0;

  return getWaState();
}

export async function sendWhatsAppText(
  phoneNormalized: string,
  text: string
): Promise<{ jid: string; messageId?: string }> {
  if (!wa.sock || wa.status !== 'open') {
    throw new Error('WhatsApp belum terhubung. Scan QR terlebih dahulu.');
  }

  const digits = phoneNormalized.replace(/\D/g, '');
  if (!digits || digits.length < 9) {
    throw new Error(`Nomor HP tidak valid: ${phoneNormalized}`);
  }

  let targetJid = `${digits}@s.whatsapp.net`;
  try {
    const lookup = await wa.sock.onWhatsApp(digits);
    const match = lookup?.[0];
    if (match && !match.exists) {
      throw new Error(`Nomor ${digits} tidak terdaftar di WhatsApp`);
    }
    if (match?.jid) {
      targetJid = match.jid;
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('tidak terdaftar')) {
      throw err;
    }
    // Fall back to canonical WhatsApp JID if usync lookup transiently fails
  }

  const sent = await wa.sock.sendMessage(targetJid, { text });
  return {
    jid: targetJid,
    messageId: sent?.key?.id || undefined,
  };
}
