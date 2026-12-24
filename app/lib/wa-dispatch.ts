import { normalizePhone } from './orders-parser';
import { readOrdersDb } from './orders-store';
import { isCloudflareRuntime, isServerlessRuntime } from './runtime';
import type { OrderSettings } from './types';
import { getWaState, sendInvoicesViaCloudAuth, sendWhatsAppText } from './wa-baileys';
import { getCloudWaMeta } from './wa-cloud-auth';

export function getGatewayConfig(settings: OrderSettings) {
  const url = (settings.waGatewayUrl || '').trim().replace(/\/+$/, '');
  const token = (settings.waGatewayToken || '').trim();
  return { url, token, enabled: Boolean(url) };
}

export async function callGateway(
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

export async function dispatchWaMessage(params: {
  customerName: string;
  phone: string;
  text: string;
  imageBuffer?: Buffer;
  imageMime?: string;
}): Promise<{ phone: string }> {
  const phoneNorm = normalizePhone(params.phone);
  if (!phoneNorm) {
    throw new Error(`Nomor WhatsApp tidak valid (${params.phone || 'kosong'})`);
  }

  const db = await readOrdersDb();
  const gw = getGatewayConfig(db.settings);

  if (!gw.enabled && isCloudflareRuntime()) {
    throw new Error(
      'Kirim otomatis Baileys tidak bisa jalan langsung di Cloudflare Workers. Solusi: isi URL Server Baileys Eksternal (wa-server.mjs) di tab Orderan Sheet & WA, gunakan Vercel (jastipbun-catalog.vercel.app/admin), atau klik "Buka WA Web (wa.me)".'
    );
  }

  if (!gw.enabled && isServerlessRuntime()) {
    const cloudMeta = await getCloudWaMeta();
    if (!cloudMeta) {
      throw new Error('Cache login WhatsApp belum ada di cloud.');
    }

    const results = await sendInvoicesViaCloudAuth([
      {
        orderId: `msg-${Date.now()}`,
        customerName: params.customerName || 'Customer',
        phone: phoneNorm,
        text: params.text,
        imageBuffer: params.imageBuffer,
        imageMime: params.imageMime || 'image/jpeg',
      },
    ]);
    const item = results[0];
    if (!item?.ok) {
      throw new Error(item?.error || 'Gagal mengirim pesan WhatsApp');
    }
    return { phone: phoneNorm };
  }

  if (!gw.enabled && getWaState().status !== 'open') {
    throw new Error('WhatsApp belum terhubung. Scan QR terlebih dahulu.');
  }

  if (gw.enabled) {
    await callGateway(gw, '/send', {
      method: 'POST',
      body: JSON.stringify({
        phone: phoneNorm,
        text: params.text,
        ...(params.imageBuffer
          ? {
              imageBase64: params.imageBuffer.toString('base64'),
              imageMime: params.imageMime || 'image/jpeg',
            }
          : {}),
      }),
    });
  } else {
    await sendWhatsAppText(
      phoneNorm,
      params.text,
      params.imageBuffer,
      params.imageMime || 'image/jpeg'
    );
  }

  return { phone: phoneNorm };
}
