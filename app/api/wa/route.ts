import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../lib/admin-auth';
import { renderNotaPngBuffer } from '../../lib/nota-image';
import { formatWaInvoiceMessage } from '../../lib/orders-parser';
import { readOrdersDb, updateOrderRecord } from '../../lib/orders-store';
import { isCloudflareRuntime, isServerlessRuntime } from '../../lib/runtime';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  ensureWaAutoConnect,
  getWaState,
  sendInvoicesViaCloudAuth,
  sendWhatsAppText,
} from '../../lib/wa-baileys';
import { callGateway, dispatchWaMessage, getGatewayConfig } from '../../lib/wa-dispatch';
import { clearCloudWaAuth, getCloudWaMeta } from '../../lib/wa-cloud-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const maxDuration = 60;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  const db = await readOrdersDb().catch(() => null);
  const gw = db
    ? getGatewayConfig(db.settings)
    : { url: '', token: '', enabled: false };

  if (gw.enabled) {
    try {
      const remote = await callGateway(gw, '/status');
      return NextResponse.json(
        {
          status: remote.status || 'close',
          qrDataUrl: remote.qrDataUrl,
          user: remote.user,
          error: remote.error,
          hasSavedAuth: Boolean(remote.hasSavedAuth),
          hasGateway: true,
          isVercel: isServerlessRuntime(),
          isCloudflare: isCloudflareRuntime(),
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    } catch (err: unknown) {
      return NextResponse.json(
        {
          status: 'close',
          error: err instanceof Error ? err.message : 'Gagal konek ke Server Baileys Eksternal',
          hasSavedAuth: false,
          hasGateway: true,
          isVercel: isServerlessRuntime(),
          isCloudflare: isCloudflareRuntime(),
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }
  }

  if (isServerlessRuntime()) {
    const isCf = isCloudflareRuntime();
    const cloudMeta = isCf ? null : await getCloudWaMeta().catch(() => null);
    return NextResponse.json(
      {
        status: cloudMeta ? 'open' : 'close',
        user: cloudMeta?.user,
        cloudCached: Boolean(cloudMeta),
        cloudUpdatedAt: cloudMeta?.updatedAt,
        hasSavedAuth: Boolean(cloudMeta),
        hasGateway: false,
        isVercel: true,
        isCloudflare: isCf,
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }

  const state = await ensureWaAutoConnect();
  return NextResponse.json(
    { ...state, hasGateway: true },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}

export async function POST(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const body = await req.json();
    const { action, payload } = body || {};
    const db = await readOrdersDb();
    const gw = getGatewayConfig(db.settings);

    if (action === 'mark_wa_sent') {
      if (!payload?.id) {
        return NextResponse.json({ error: 'Order id wajib diisi' }, { status: 400 });
      }
      await updateOrderRecord(payload.id, {
        waStatus: 'terkirim',
        waSentAt: new Date().toISOString(),
        waError: undefined,
      });
      return NextResponse.json({ success: true, db: await readOrdersDb() });
    }

    if (action === 'connect') {
      if (gw.enabled) {
        const remote = await callGateway(gw, '/connect', {
          method: 'POST',
          body: JSON.stringify({ forceFresh: Boolean(payload?.forceFresh) }),
        });
        return NextResponse.json({
          success: true,
          state: { ...(remote.state || remote), hasGateway: true, isVercel: Boolean(process.env.VERCEL) },
        });
      }
      const state = await connectWhatsApp(Boolean(payload?.forceFresh));
      return NextResponse.json({ success: true, state: { ...state, hasGateway: !process.env.VERCEL } });
    }

    if (action === 'disconnect') {
      if (gw.enabled) {
        const remote = await callGateway(gw, '/disconnect', { method: 'POST' });
        return NextResponse.json({
          success: true,
          state: { ...(remote.state || remote), hasGateway: true, isVercel: Boolean(process.env.VERCEL) },
        });
      }
      if (process.env.VERCEL) {
        await clearCloudWaAuth();
        return NextResponse.json({
          success: true,
          state: { status: 'close', cloudCached: false, hasSavedAuth: false, hasGateway: false, isVercel: true },
        });
      }
      const state = await disconnectWhatsApp();
      return NextResponse.json({ success: true, state: { ...state, hasGateway: !process.env.VERCEL } });
    }

    if (action === 'send_custom') {
      const customerName = String(payload?.customerName || '').trim() || 'Customer';
      const phoneRaw = String(payload?.phone || '').trim();
      const text = String(payload?.text || '').trim();
      const imageDataUrl = String(payload?.imageDataUrl || '').trim();

      if (!text && !imageDataUrl) {
        return NextResponse.json(
          { error: 'Isi pesan atau gambar bukti wajib ada' },
          { status: 400 }
        );
      }

      let imageBuffer: Buffer | undefined;
      let imageMime = 'image/jpeg';
      if (imageDataUrl) {
        const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (!match) {
          return NextResponse.json(
            { error: 'Format gambar resi tidak valid' },
            { status: 400 }
          );
        }
        imageMime = match[1];
        imageBuffer = Buffer.from(match[2], 'base64');
      }

      try {
        const sent = await dispatchWaMessage({
          customerName,
          phone: phoneRaw,
          text,
          imageBuffer,
          imageMime,
        });
        return NextResponse.json({ success: true, phone: sent.phone });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Gagal mengirim pesan WhatsApp';
        return NextResponse.json({ error: msg }, { status: 400 });
      }
    }

    if (action === 'send_invoices') {
      const orderIds: string[] = Array.isArray(payload?.orderIds) ? payload.orderIds : [];
      const customTextMap: Record<string, string> = payload?.customTextMap || {};
      const targetOrders = db.orders.filter((o) => orderIds.includes(o.id));

      if (targetOrders.length === 0) {
        return NextResponse.json({ error: 'Tidak ada order terpilih' }, { status: 400 });
      }

      // Path A: Vercel using uploaded encrypted cloud WA session cache
      if (!gw.enabled && process.env.VERCEL) {
        const cloudMeta = await getCloudWaMeta();
        if (!cloudMeta) {
          return NextResponse.json(
            {
              error: 'Cache login WhatsApp belum ada di cloud. Scan QR dari lokal dulu.',
            },
            { status: 400 }
          );
        }

        const itemsToSend = await Promise.all(
          targetOrders.map(async (o) => ({
            orderId: o.id,
            customerName: o.customerName,
            phone: o.phoneNormalized || o.phoneRaw,
            text: customTextMap[o.id] || formatWaInvoiceMessage(o, db.settings),
            imageBuffer: await renderNotaPngBuffer(o, db.settings),
          }))
        );

        const results = await sendInvoicesViaCloudAuth(itemsToSend);
        for (const r of results) {
          if (r.ok) {
            await updateOrderRecord(r.orderId, {
              waStatus: 'terkirim',
              waSentAt: new Date().toISOString(),
              waError: undefined,
            });
          } else {
            await updateOrderRecord(r.orderId, {
              waStatus: 'gagal',
              waError: r.error || 'Gagal kirim WA',
            });
          }
        }

        const updatedMeta = await getCloudWaMeta();
        return NextResponse.json({
          success: true,
          results,
          db: await readOrdersDb(),
          state: {
            status: updatedMeta ? 'open' : 'close',
            user: updatedMeta?.user,
            cloudCached: Boolean(updatedMeta),
            hasSavedAuth: Boolean(updatedMeta),
            hasGateway: false,
            isVercel: true,
          },
        });
      }

      // Path B: External gateway OR Local live socket
      if (!gw.enabled && getWaState().status !== 'open') {
        return NextResponse.json(
          { error: 'WhatsApp belum terhubung. Scan QR terlebih dahulu.', state: getWaState() },
          { status: 400 }
        );
      }

      const results: Array<{
        orderId: string;
        customerName: string;
        phone: string;
        ok: boolean;
        error?: string;
      }> = [];

      for (let i = 0; i < targetOrders.length; i++) {
        const order = targetOrders[i];
        const msg = customTextMap[order.id] || formatWaInvoiceMessage(order, db.settings);

        try {
          if (!order.phoneNormalized) {
            throw new Error(`Nomor HP tidak valid (${order.phoneRaw})`);
          }
          const imageBuffer = await renderNotaPngBuffer(order, db.settings);
          if (gw.enabled) {
            await callGateway(gw, '/send', {
              method: 'POST',
              body: JSON.stringify({
                phone: order.phoneNormalized,
                text: msg,
                imageBase64: imageBuffer.toString('base64'),
              }),
            });
          } else {
            await sendWhatsAppText(order.phoneNormalized, msg, imageBuffer);
          }

          await updateOrderRecord(order.id, {
            waStatus: 'terkirim',
            waSentAt: new Date().toISOString(),
            waError: undefined,
          });
          results.push({
            orderId: order.id,
            customerName: order.customerName,
            phone: order.phoneNormalized,
            ok: true,
          });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : 'Gagal kirim WA';
          await updateOrderRecord(order.id, {
            waStatus: 'gagal',
            waError: errorMsg,
          });
          results.push({
            orderId: order.id,
            customerName: order.customerName,
            phone: order.phoneNormalized || order.phoneRaw,
            ok: false,
            error: errorMsg,
          });
        }

        if (i < targetOrders.length - 1) {
          const jitter = 2200 + Math.floor(Math.random() * 1000);
          await sleep(jitter);
        }
      }

      return NextResponse.json({
        success: true,
        results,
        db: await readOrdersDb(),
      });
    }

    return NextResponse.json({ error: 'Action tidak dikenal' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
