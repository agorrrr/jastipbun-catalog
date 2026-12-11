import { NextResponse } from 'next/server';
import { formatWaInvoiceMessage } from '../../lib/orders-parser';
import { readOrdersDb, updateOrderRecord } from '../../lib/orders-store';
import type { OrderSettings } from '../../lib/types';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  ensureWaAutoConnect,
  getWaState,
  sendWhatsAppText,
} from '../../lib/wa-baileys';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getGatewayConfig(settings: OrderSettings) {
  const url = (settings.waGatewayUrl || '').trim().replace(/\/+$/, '');
  const token = (settings.waGatewayToken || '').trim();
  return { url, token, enabled: Boolean(url) };
}

async function callGateway(
  gateway: { url: string; token: string },
  endpoint: string,
  init: RequestInit = {}
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (gateway.token) {
    headers.Authorization = `Bearer ${gateway.token}`;
  }
  const res = await fetch(`${gateway.url}${endpoint}`, {
    ...init,
    headers,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Gateway HTTP ${res.status}`);
  }
  return data;
}

export async function GET() {
  const db = await readOrdersDb();
  const gw = getGatewayConfig(db.settings);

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
          isVercel: Boolean(process.env.VERCEL),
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
          isVercel: Boolean(process.env.VERCEL),
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }
  }

  if (process.env.VERCEL) {
    return NextResponse.json(
      {
        status: 'close',
        hasSavedAuth: false,
        hasGateway: false,
        isVercel: true,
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
      const state = await disconnectWhatsApp();
      return NextResponse.json({ success: true, state: { ...state, hasGateway: !process.env.VERCEL } });
    }

    if (action === 'send_invoices') {
      if (!gw.enabled && process.env.VERCEL) {
        return NextResponse.json(
          {
            error:
              'Baileys belum tersambung ke Server Eksternal. Isi URL Server Baileys di Pengaturan atau gunakan tombol Kirim WA Web (wa.me).',
          },
          { status: 400 }
        );
      }

      if (!gw.enabled && getWaState().status !== 'open') {
        return NextResponse.json(
          { error: 'WhatsApp belum terhubung. Scan QR terlebih dahulu.', state: getWaState() },
          { status: 400 }
        );
      }

      const orderIds: string[] = Array.isArray(payload?.orderIds) ? payload.orderIds : [];
      const customTextMap: Record<string, string> = payload?.customTextMap || {};
      const targetOrders = db.orders.filter((o) => orderIds.includes(o.id));

      if (targetOrders.length === 0) {
        return NextResponse.json({ error: 'Tidak ada order terpilih' }, { status: 400 });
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
          if (gw.enabled) {
            await callGateway(gw, '/send', {
              method: 'POST',
              body: JSON.stringify({ phone: order.phoneNormalized, text: msg }),
            });
          } else {
            await sendWhatsAppText(order.phoneNormalized, msg);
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
