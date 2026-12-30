import {
  cleanInvisibleText,
  formatRupiah,
  normalizePhone,
  parseCsv,
  sheetUrlToCsvUrl,
} from './orders-parser';
import { parseRupiahAmount } from './ongkir-parser';

export const DEFAULT_REFUND_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1b_QDlqBJ978tZhS-VUYpFwTVejofeUWBZa9jy0LUmZw/edit?resourcekey=&gid=1863318119#gid=1863318119';

export const REFUND_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 menit

export interface RefundSheetRow {
  id: string;
  rowKey: string;
  rowIndex: number;
  timestamp: string;
  customerName: string;
  phoneRaw: string;
  phoneNormalized: string;
  transferProofUrl: string;
  refundAmount: number;
  refundAmountRaw: string;
  refundTarget: string;
  sheetStatusRaw: string;
  sheetStatusRefunded: boolean;
  isRefunded?: boolean;
  refundStatusSource?: 'sheet' | 'wa' | 'manual';
  refundedAt?: string;
  refundMatchType?: 'row' | 'wa_phone';
  duplicateRefundedAt?: string;
}

export function isSheetStatusRefunded(raw: string): boolean {
  const s = cleanInvisibleText(raw || '').toLowerCase();
  if (!s) return false;
  if (
    /\b(belum|blm|pending|proses|on\s*process|gagal|batal|tidak|no|false|hold|antri|menunggu)\b/.test(
      s
    )
  ) {
    return false;
  }
  return (
    /^(ok|oke|ya|yes|true|1|x|✓|✔|✅)$/i.test(s) ||
    /(sudah|sdh|udh|udah|selesai|done|refunded|lunas|terkirim|ditransfer|berhasil|sent|✓|✔|✅)/.test(
      s
    )
  );
}

export function makeRefundRowKey(params: {
  timestamp?: string;
  phoneNormalized?: string;
  customerName?: string;
}): string {
  const ts = cleanInvisibleText(params.timestamp || '')
    .toLowerCase()
    .replace(/\s+/g, '');
  const ph = cleanInvisibleText(params.phoneNormalized || '').replace(/\D/g, '');
  const nm = cleanInvisibleText(params.customerName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return `${ts}|${ph}|${nm}`.slice(0, 180);
}

export function extractFirstPhone(raw: string): string {
  const cleaned = cleanInvisibleText(raw || '');
  if (!cleaned) return '';
  // Prefer direct normalization if it's purely a phone number
  const directDigits = cleaned.replace(/\D/g, '');
  if (directDigits.length >= 9 && directDigits.length <= 15) {
    return normalizePhone(cleaned);
  }
  // Handle mixed strings like "088224894531 / DANA INI : 0895327942900"
  const match = cleaned.match(/(?:\+?62|0)[\s\-\u2011]*8[\d\s\-\u2011]{7,15}/);
  if (match?.[0]) {
    return normalizePhone(match[0]);
  }
  return normalizePhone(cleaned);
}

export function detectRefundColumns(headerRow: string[]) {
  const norm = headerRow.map((h) => cleanInvisibleText(String(h || '')).toLowerCase());
  const findCol = (patterns: RegExp[], fallback: number) => {
    const idx = norm.findIndex((h) => patterns.some((p) => p.test(h)));
    return idx >= 0 ? idx : fallback;
  };
  return {
    timestamp: findCol([/cap waktu/, /timestamp/, /\bwaktu\b/], 0),
    name: findCol([/nama lengkap/, /\bnama\b/, /customer/], 1),
    phone: findCol([/no\s*telp/, /telpon/, /telepon/, /\bwa\b/, /whatsapp/, /\bhp\b/], 2),
    transferProof: findCol([/bukti transfer/, /bukti dp/, /bukti/, /drive/], 3),
    totalRefund: findCol([/total refund/, /nominal/, /jumlah/, /total/], 4),
    refundTarget: findCol([/refund ke/, /bank/, /ewallet/, /norek/, /tujuan/], 5),
    statusRefund: findCol([/status\s*refund/, /\bstatus\b/, /ket(erangan)?\s*refund/], -1),
  };
}

export function parseRefundSheetCsv(csvText: string): RefundSheetRow[] {
  const rows = parseCsv(csvText);
  if (rows.length <= 1) return [];

  const cols = detectRefundColumns(rows[0]);
  const parsed: RefundSheetRow[] = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const timestamp = cleanInvisibleText(String(r[cols.timestamp] ?? ''));
    const customerName = cleanInvisibleText(String(r[cols.name] ?? ''));
    const phoneRaw = cleanInvisibleText(String(r[cols.phone] ?? ''));
    const transferProofUrl = cleanInvisibleText(String(r[cols.transferProof] ?? ''));
    const refundAmountRaw = cleanInvisibleText(String(r[cols.totalRefund] ?? ''));
    const refundTarget = cleanInvisibleText(String(r[cols.refundTarget] ?? ''));
    const sheetStatusRaw =
      cols.statusRefund >= 0 ? cleanInvisibleText(String(r[cols.statusRefund] ?? '')) : '';
    const sheetStatusRefunded = isSheetStatusRefunded(sheetStatusRaw);

    if (!timestamp && !customerName && !phoneRaw && !refundAmountRaw && !refundTarget) {
      continue;
    }

    const resolvedName = customerName || 'Customer';
    const phoneNormalized = extractFirstPhone(phoneRaw);

    parsed.push({
      id: `ref-row-${i}-${resolvedName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`,
      rowKey: makeRefundRowKey({
        timestamp,
        phoneNormalized,
        customerName: resolvedName,
      }),
      rowIndex: i + 1,
      timestamp,
      customerName: resolvedName,
      phoneRaw,
      phoneNormalized,
      transferProofUrl,
      refundAmount: parseRupiahAmount(refundAmountRaw),
      refundAmountRaw,
      refundTarget,
      sheetStatusRaw,
      sheetStatusRefunded,
    });
  }

  // Newest entries first
  return parsed.reverse();
}

export function formatRefundMessageWithTarget(params: {
  customerName: string;
  amount?: number;
  refundTarget?: string;
  timestamp?: string;
}): string {
  const name = cleanInvisibleText(params.customerName || '') || 'Kak';
  const amount = Number(params.amount) || 0;
  const target = cleanInvisibleText(params.refundTarget || '');

  const lines = [
    `Halo Kak *${name}*,`,
    `Dana refund jastip *Jastipbunn* (@jastipbunn_) sudah kami transfer kembali ya.`,
  ];
  if (amount > 0) {
    lines.push(`Nominal Refund : *${formatRupiah(amount)}*`);
  }
  if (target) {
    lines.push(`Refund ke : *${target}*`);
  }
  lines.push('');
  lines.push('Berikut terlampir capture bukti transfer / resi refund-nya.');
  lines.push('Terima kasih ya Kak.');
  return lines.join('\n');
}

export async function fetchRefundSheetRows(sheetUrl = DEFAULT_REFUND_SHEET_URL): Promise<{
  sheetUrl: string;
  csvUrl: string;
  lastSyncAt: string;
  rows: RefundSheetRow[];
}> {
  const csvUrl = sheetUrlToCsvUrl(sheetUrl);
  const res = await fetch(csvUrl, {
    headers: { 'User-Agent': 'JastipbunnRefundSync/1.0' },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Gagal membaca spreadsheet refund (HTTP ${res.status})`);
  }
  const csvText = await res.text();
  if (/^\s*<!doctype html/i.test(csvText)) {
    throw new Error(
      'Spreadsheet refund tidak bisa diakses publik. Pastikan akses sheet "Anyone with the link can view".'
    );
  }
  const rows = parseRefundSheetCsv(csvText);
  return {
    sheetUrl,
    csvUrl,
    lastSyncAt: new Date().toISOString(),
    rows,
  };
}
