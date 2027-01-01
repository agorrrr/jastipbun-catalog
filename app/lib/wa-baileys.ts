import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WASocket } from '@whiskeysockets/baileys';
import { getLocalDataDir } from './orders-store';
import { isServerlessRuntime } from './runtime';
import {
  clearCloudWaAuth,
  downloadCloudWaAuthToDir,
  uploadWaAuthDirToCloud,
} from './wa-cloud-auth';

export type WaConnectionStatus = 'close' | 'connecting' | 'qr' | 'open';

export interface WaPublicState {
  status: WaConnectionStatus;
  qrDataUrl?: string;
  user?: { id?: string; name?: string };
  error?: string;
  hasSavedAuth: boolean;
  cloudCached?: boolean;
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
    isVercel: isServerlessRuntime(),
  };
}

export async function ensureWaAutoConnect(): Promise<WaPublicState> {
  if (
    !isServerlessRuntime() &&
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
    wa.error = 'Scan QR baru dilakukan dari lokal lalu otomatis diupload ke Vercel Cloud.';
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
      browser: Browsers.macOS('Desktop'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 45000,
    });

    wa.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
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
        // Auto-sync paired auth cache up to Vercel Blob if token is configured
        setTimeout(() => {
          void uploadWaAuthDirToCloud(authDir, wa.user).catch(() => {});
        }, 2500);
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
  await clearCloudWaAuth().catch(() => {});

  wa.status = 'close';
  wa.qrDataUrl = undefined;
  wa.user = undefined;
  wa.error = undefined;
  wa.reconnectAttempts = 0;

  return getWaState();
}

async function resolveAndSendMessage(
  sock: WASocket,
  phoneNormalized: string,
  text: string,
  imageBuffer?: Buffer,
  imageMime = 'image/png'
): Promise<{ jid: string; messageId?: string }> {
  const digits = phoneNormalized.replace(/\D/g, '');
  if (!digits || digits.length < 9) {
    throw new Error(`Nomor HP tidak valid: ${phoneNormalized}`);
  }

  let targetJid = `${digits}@s.whatsapp.net`;
  try {
    const lookup = await sock.onWhatsApp(digits);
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
  }

  const content = imageBuffer
    ? { image: imageBuffer, mimetype: imageMime, caption: text }
    : { text };
  const sent = await sock.sendMessage(targetJid, content);
  return {
    jid: targetJid,
    messageId: sent?.key?.id || undefined,
  };
}

export async function sendWhatsAppText(
  phoneNormalized: string,
  text: string,
  imageBuffer?: Buffer,
  imageMime = 'image/png'
): Promise<{ jid: string; messageId?: string }> {
  if (!wa.sock || wa.status !== 'open') {
    throw new Error('WhatsApp belum terhubung. Scan QR terlebih dahulu.');
  }
  return resolveAndSendMessage(wa.sock, phoneNormalized, text, imageBuffer, imageMime);
}

export async function sendInvoicesViaCloudAuth(
  items: Array<{
    orderId: string;
    customerName: string;
    phone: string;
    text: string;
    imageBuffer?: Buffer;
    imageMime?: string;
  }>
): Promise<
  Array<{
    orderId: string;
    customerName: string;
    phone: string;
    ok: boolean;
    error?: string;
  }>
> {
  const tmpDir = path.join(os.tmpdir(), `jastipbun-wa-${Date.now()}`);
  const loaded = await downloadCloudWaAuthToDir(tmpDir);
  if (!loaded) {
    throw new Error('Cache login WhatsApp belum diupload ke cloud.');
  }

  const [baileys, pinoMod] = await Promise.all([
    import('@whiskeysockets/baileys'),
    import('pino'),
  ]);
  const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion,
    Browsers,
  } = baileys;
  const pino = pinoMod.default;

  let sock: WASocket | null = null;
  let pendingCredsSave: Promise<void> = Promise.resolve();
  try {
    const { state, saveCreds } = await useMultiFileAuthState(tmpDir);
    const queueSaveCreds = () => {
      pendingCredsSave = pendingCredsSave
        .then(() => saveCreds())
        .catch((err) => console.error('cloud saveCreds error:', err));
    };

    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestWaWebVersion();
      if (latest?.version) version = latest.version;
    } catch {
      // use default
    }

    const openCloudSocket = async (attempt = 1): Promise<WASocket> => {
      const s = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }) as never,
        browser: Browsers.macOS('Desktop'),
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        fireInitQueries: false,
        markOnlineOnConnect: false,
        connectTimeoutMs: 30000,
      });
      sock = s;
      s.ev.on('creds.update', queueSaveCreds);

      return await new Promise<WASocket>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(() => {
          finish(() => reject(new Error('Timeout menyambungkan WhatsApp dari cache cloud')));
        }, 30000);

        s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
          if (settled) return;
          if (qr) {
            finish(async () => {
              await clearCloudWaAuth().catch(() => {});
              reject(new Error('Sesi WA kadaluarsa / butuh scan QR baru.'));
            });
            return;
          }
          if (connection === 'open') {
            finish(() => resolve(s));
          } else if (connection === 'close') {
            const code = (
              lastDisconnect?.error as { output?: { statusCode?: number }; message?: string }
            )?.output?.statusCode;
            if (code === DisconnectReason.loggedOut || code === 401) {
              finish(async () => {
                await clearCloudWaAuth().catch(() => {});
                reject(new Error('Sesi WhatsApp logout dari HP. Scan QR ulang lalu upload cache baru.'));
              });
            } else if (
              (code === DisconnectReason.restartRequired || code === 515) &&
              attempt < 2
            ) {
              finish(async () => {
                await pendingCredsSave;
                await s.end(undefined).catch(() => {});
                setTimeout(() => {
                  openCloudSocket(attempt + 1).then(resolve, reject);
                }, 400);
              });
            } else {
              finish(() =>
                reject(
                  new Error(
                    lastDisconnect?.error?.message || `Koneksi WA ke server gagal (kode ${code || '-'})`
                  )
                )
              );
            }
          }
        });
      });
    };

    sock = await openCloudSocket(1);

    // Brief settle before sending
    await new Promise((r) => setTimeout(r, 600));

    const results: Array<{
      orderId: string;
      customerName: string;
      phone: string;
      ok: boolean;
      error?: string;
    }> = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        await resolveAndSendMessage(
          sock,
          item.phone,
          item.text,
          item.imageBuffer,
          item.imageMime || 'image/png'
        );
        results.push({
          orderId: item.orderId,
          customerName: item.customerName,
          phone: item.phone,
          ok: true,
        });
      } catch (err: unknown) {
        results.push({
          orderId: item.orderId,
          customerName: item.customerName,
          phone: item.phone,
          ok: false,
          error: err instanceof Error ? err.message : 'Gagal kirim WA',
        });
      }

      if (i < items.length - 1) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    // Flush Signal ratchet key writes before uploading updated session back to Supabase
    await new Promise((r) => setTimeout(r, 900));
    await pendingCredsSave;
    await uploadWaAuthDirToCloud(tmpDir, sock.user || loaded.user).catch((err) => {
      console.error('Failed saving updated WA auth to cloud:', err);
    });

    return results;
  } finally {
    if (sock) {
      await sock.end(undefined).catch(() => {});
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
