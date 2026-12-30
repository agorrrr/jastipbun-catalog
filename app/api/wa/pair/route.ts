import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WASocket } from '@whiskeysockets/baileys';
import { isAdminAuthenticated } from '../../../lib/admin-auth';
import { getLocalDataDir } from '../../../lib/orders-store';
import { isCloudflareRuntime, isServerlessRuntime } from '../../../lib/runtime';
import { uploadWaAuthDirToCloud } from '../../../lib/wa-cloud-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAdminAuthenticated()) {
    return new Response(JSON.stringify({ error: 'Akses admin diperlukan.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (isCloudflareRuntime()) {
    const encoder = new TextEncoder();
    const payload = {
      error:
        'Scan QR langsung di Cloudflare Workers tidak didukung (runtime serverless tidak mendukung socket & file WASM Baileys). Solusi: jalankan `npm run wa-server` di PC/VPS/Railway, lalu isi URL Server Baileys Eksternal di menu Pengaturan Orderan — atau pakai tombol kirim via WA Web (wa.me).',
    };
    return new Response(`event: error\ndata: ${JSON.stringify(payload)}\n\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  }

  const encoder = new TextEncoder();
  const tmpDir = path.join(os.tmpdir(), `jastipbun-qr-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  let activeSock: WASocket | null = null;
  let closed = false;
  let hardTimer: NodeJS.Timeout | undefined;
  let pingTimer: NodeJS.Timeout | undefined;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    if (hardTimer) clearTimeout(hardTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (activeSock) {
      const s = activeSock;
      activeSock = null;
      await s.end(undefined).catch(() => {});
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore tmp cleanup
    }
    try {
      controllerRef?.close();
    } catch {
      // already closed
    }
  };

  req.signal.addEventListener('abort', () => {
    void cleanup();
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controllerRef = controller;

      const sendEvent = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          void cleanup();
        }
      };

      const sendPing = () => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          void cleanup();
        }
      };

      pingTimer = setInterval(sendPing, 8000);
      hardTimer = setTimeout(() => {
        sendEvent('error', {
          error:
            'Waktu tunggu scan QR (54 detik) habis. Klik tombol Scan QR Ulang lalu langsung arahkan kamera WhatsApp HP.',
        });
        void cleanup();
      }, 54000);

      try {
        sendEvent('status', {
          phase: 'connecting',
          message: 'Menyiapkan kode QR WhatsApp...',
        });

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

        let version: [number, number, number] | undefined;
        try {
          const latest = await fetchLatestWaWebVersion();
          if (latest?.version) version = latest.version;
        } catch {
          // fallback bundled version
        }

        let attemptCount = 0;

        const openSocket = async () => {
          if (closed) return;
          attemptCount += 1;

          const { state, saveCreds } = await useMultiFileAuthState(tmpDir);
          let pendingCredsSave: Promise<void> = Promise.resolve();
          const queueSaveCreds = () => {
            pendingCredsSave = pendingCredsSave
              .then(() => saveCreds())
              .catch((err) => {
                console.error('saveCreds error:', err);
              });
          };

          const sock = makeWASocket({
            ...(version ? { version } : {}),
            auth: state,
            logger: pino({ level: 'silent' }) as never,
            browser: Browsers.macOS('Desktop'),
            syncFullHistory: false,
            markOnlineOnConnect: false,
            connectTimeoutMs: 45000,
          });
          activeSock = sock;

          sock.ev.on('creds.update', queueSaveCreds);

          sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
            if (closed || activeSock !== sock) return;

            if (qr) {
              try {
                const qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 300 });
                sendEvent('qr', { qrDataUrl });
              } catch (err) {
                console.error('QR convert error:', err);
              }
            }

            if (connection === 'open') {
              sendEvent('status', {
                phase: 'saving',
                message: 'QR terbaca! Menyimpan sesi WhatsApp ke cloud...',
              });

              // Flush pending creds & wait briefly for initial prekeys/creds sync
              await pendingCredsSave;
              await new Promise((r) => setTimeout(r, 2200));
              await pendingCredsSave;
              if (closed) return;

              const user = {
                id: sock.user?.id,
                name: sock.user?.name,
              };

              // When running locally, also mirror into local wa-auth dir
              if (!isServerlessRuntime()) {
                try {
                  const localDir = path.join(getLocalDataDir(), 'wa-auth');
                  fs.mkdirSync(localDir, { recursive: true });
                  for (const name of fs.readdirSync(tmpDir)) {
                    if (name.endsWith('.json')) {
                      fs.copyFileSync(path.join(tmpDir, name), path.join(localDir, name));
                    }
                  }
                } catch {
                  // non-fatal locally
                }
              }

              try {
                const res = await uploadWaAuthDirToCloud(tmpDir, user);
                sendEvent('paired', { user, updatedAt: res.updatedAt });
              } catch (err: unknown) {
                const msg =
                  err instanceof Error
                    ? err.message
                    : 'WhatsApp terhubung tapi gagal menyimpan cache cloud.';
                sendEvent('error', { error: msg });
              }
              await cleanup();
              return;
            }

            if (connection === 'close') {
              const code = (
                lastDisconnect?.error as { output?: { statusCode?: number }; message?: string }
              )?.output?.statusCode;

              if (code === DisconnectReason.loggedOut || code === 401) {
                sendEvent('error', {
                  error: 'Sesi ditolak atau logout dari HP. Coba klik Scan QR Ulang.',
                });
                await cleanup();
                return;
              }

              // Baileys always closes with 515 restartRequired right after first QR scan
              if (
                (code === DisconnectReason.restartRequired || code === 515) &&
                attemptCount < 4
              ) {
                sendEvent('status', {
                  phase: 'reconnecting',
                  message: 'QR berhasil di-scan! Menyambungkan perangkat...',
                });
                await pendingCredsSave;
                await sock.end(undefined).catch(() => {});
                if (activeSock === sock) activeSock = null;
                setTimeout(() => {
                  void openSocket();
                }, 350);
                return;
              }

              const msg =
                lastDisconnect?.error?.message ||
                `Koneksi WhatsApp terputus (kode ${code || '-'}). Coba scan ulang.`;
              sendEvent('error', { error: msg });
              await cleanup();
            }
          });
        };

        await openSocket();
      } catch (err: unknown) {
        sendEvent('error', {
          error: err instanceof Error ? err.message : 'Gagal memulai sesi QR WhatsApp.',
        });
        await cleanup();
      }
    },
    cancel() {
      void cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
