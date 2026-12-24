import { createDecipheriv, createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isServerlessRuntime } from './runtime';

function getEncryptionKeyBytes(): Buffer | null {
  const fromEnv = (process.env.MIDTRANS_MASTER_KEY || '').trim();
  if (fromEnv) {
    return createHash('sha256').update(fromEnv, 'utf8').digest();
  }
  if (isServerlessRuntime() || process.env.CF_BUILD === '1') return null;
  try {
    const home =
      typeof os.homedir === 'function' ? os.homedir() : process.env.USERPROFILE || process.env.HOME || '';
    if (!home) return null;
    const keyFile = path.resolve(/* turbopackIgnore: true */ home, ['.jastipbunn', 'midtrans.key'].join(path.sep));
    if (fs.existsSync(keyFile)) {
      const raw = fs.readFileSync(keyFile, 'utf8').trim();
      if (raw) {
        return createHash('sha256').update(raw, 'utf8').digest();
      }
    }
  } catch {
    // ignore if key file unreadable
  }
  return null;
}

function decryptSecret(encValue?: string): string {
  const raw = (encValue || '').trim();
  if (!raw) return '';
  const parts = raw.split(':');
  if (parts.length !== 3) return '';
  const key = getEncryptionKeyBytes();
  if (!key) return '';
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivB64, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return plain.toString('utf8').trim();
  } catch {
    return '';
  }
}

export interface MidtransConfig {
  enabled: boolean;
  isProduction: boolean;
  serverKey: string;
  signatureKey: string;
  clientKey: string;
  snapApiUrl: string;
  coreApiBaseUrl: string;
  snapJsUrl: string;
}

export function getMidtransConfig(): MidtransConfig {
  const serverKey = (
    process.env.MIDTRANS_SERVER_KEY ||
    decryptSecret(process.env.MIDTRANS_SERVER_KEY_ENC)
  ).trim();
  const signatureKey = (
    process.env.MIDTRANS_SIGNATURE_KEY ||
    decryptSecret(process.env.MIDTRANS_SIGNATURE_KEY_ENC) ||
    serverKey
  ).trim();
  const clientKey = (process.env.NEXT_PUBLIC_MIDTRANS_CLIENT_KEY || '').trim();
  const isProduction =
    (process.env.MIDTRANS_IS_PRODUCTION || '').trim().toLowerCase() === 'true';

  const snapApiUrl = isProduction
    ? 'https://app.midtrans.com/snap/v1/transactions'
    : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
  const coreApiBaseUrl = isProduction
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';
  const snapJsUrl = isProduction
    ? 'https://app.midtrans.com/snap/snap.js'
    : 'https://app.sandbox.midtrans.com/snap/snap.js';

  return {
    enabled: Boolean(serverKey && clientKey),
    isProduction,
    serverKey,
    signatureKey,
    clientKey,
    snapApiUrl,
    coreApiBaseUrl,
    snapJsUrl,
  };
}

export function getMidtransPublicConfig() {
  const cfg = getMidtransConfig();
  return {
    enabled: cfg.enabled,
    isProduction: cfg.isProduction,
    clientKey: cfg.clientKey,
    snapJsUrl: cfg.snapJsUrl,
  };
}

export function getMidtransAuthHeader(serverKey: string): string {
  return `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;
}

export function buildMidtransOrderId(bookingCode: string): string {
  const suffix = Math.floor(Date.now() / 1000).toString(36).toUpperCase();
  return `${bookingCode}-${suffix}`;
}

export function extractBookingCodeFromOrderId(orderId: string): string {
  // Format: JBN-YYMMDD-XXXX[-SUFFIX]
  const parts = String(orderId || '').trim().split('-');
  if (parts.length >= 3 && parts[0] === 'JBN') {
    return `${parts[0]}-${parts[1]}-${parts[2]}`;
  }
  return String(orderId || '').trim();
}

export function verifyMidtransSignature(params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
  serverKey: string;
}): boolean {
  const raw = `${params.orderId}${params.statusCode}${params.grossAmount}${params.serverKey}`;
  const expected = createHash('sha512').update(raw).digest('hex');
  return expected.toLowerCase() === String(params.signatureKey || '').toLowerCase();
}

export function isMidtransPaidStatus(
  transactionStatus?: string,
  fraudStatus?: string
): boolean {
  const tx = String(transactionStatus || '').toLowerCase();
  const fraud = String(fraudStatus || '').toLowerCase();
  if (tx === 'settlement') return true;
  if (tx === 'capture') return !fraud || fraud === 'accept';
  return false;
}

export function mapMidtransPaymentMethodLabel(paymentType?: string): 'qris' | 'transfer' {
  const pt = String(paymentType || '').toLowerCase();
  if (pt === 'qris' || pt === 'gopay' || pt === 'shopeepay' || pt === 'dana') {
    return 'qris';
  }
  return 'transfer';
}

export async function createMidtransSnapTransaction(params: {
  orderId: string;
  grossAmount: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  itemName: string;
}): Promise<{ token: string; redirect_url: string }> {
  const cfg = getMidtransConfig();
  if (!cfg.enabled) {
    throw new Error(
      'Midtrans belum dikonfigurasi. Isi MIDTRANS_SERVER_KEY dan NEXT_PUBLIC_MIDTRANS_CLIENT_KEY di .env.local.'
    );
  }

  const grossAmount = Math.round(Number(params.grossAmount) || 0);
  if (grossAmount <= 0) {
    throw new Error('Total pembayaran harus lebih dari Rp 0.');
  }

  const res = await fetch(cfg.snapApiUrl, {
    method: 'POST',
    headers: {
      Authorization: getMidtransAuthHeader(cfg.serverKey),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      transaction_details: {
        order_id: params.orderId,
        gross_amount: grossAmount,
      },
      item_details: [
        {
          id: params.orderId.slice(0, 50),
          price: grossAmount,
          quantity: 1,
          name: params.itemName.slice(0, 50),
        },
      ],
      customer_details: {
        first_name: (params.customerName || 'Customer').slice(0, 50),
        email: params.customerEmail || undefined,
        phone: params.customerPhone || undefined,
      },
    }),
    cache: 'no-store',
  });

  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    redirect_url?: string;
    error_messages?: string[];
  };

  if (!res.ok || !data.token) {
    throw new Error(
      data.error_messages?.join(', ') ||
        `Gagal membuat transaksi Midtrans (HTTP ${res.status})`
    );
  }

  return { token: data.token, redirect_url: data.redirect_url || '' };
}

export async function fetchMidtransTransactionStatus(orderId: string): Promise<{
  order_id?: string;
  transaction_status?: string;
  fraud_status?: string;
  payment_type?: string;
  gross_amount?: string;
  status_code?: string;
}> {
  const cfg = getMidtransConfig();
  if (!cfg.enabled) {
    throw new Error('Midtrans belum dikonfigurasi.');
  }
  const res = await fetch(
    `${cfg.coreApiBaseUrl}/v2/${encodeURIComponent(orderId)}/status`,
    {
      headers: {
        Authorization: getMidtransAuthHeader(cfg.serverKey),
        Accept: 'application/json',
      },
      cache: 'no-store',
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { status_message?: string }).status_message ||
        `Gagal cek status Midtrans (HTTP ${res.status})`
    );
  }
  return data;
}
