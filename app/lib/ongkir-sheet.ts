import {
  cleanInvisibleText,
  formatRupiah,
  normalizePhone,
  parseCsv,
  sheetUrlToCsvUrl,
} from './orders-parser';
import { parseRupiahAmount } from './ongkir-parser';
import type { BankAccount } from './market-types';

export const DEFAULT_ONGKIR_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1xYYpQx0FZWnaX_YS9LCQe9MLam11NyidwMKx_0wRn9g/edit?usp=sharing';

export const ONGKIR_REFRESH_INTERVAL_MS = 60 * 1000; // 1 menit

export interface OngkirSheetRow {
  id: string;
  rowKey: string;
  rowIndex: number;
  tanggal: string;
  pengirim: string;
  kontakRaw: string;
  kontakDisplay: string;
  phoneNormalized: string;
  penerima: string;
  layanan: string;
  kodeResi: string;
  transaksi: number;
  transaksiRaw: string;
  sentStatus?: 'sent' | 'failed';
  sentSource?: 'wa' | 'manual';
  sentAt?: string;
  sentError?: string;
}

export function formatKontakDisplay(raw: string): string {
  const digits = cleanInvisibleText(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('62') && digits.length >= 10) {
    return `0${digits.slice(2)}`;
  }
  if (digits.startsWith('8') && digits.length >= 9) {
    return `0${digits}`;
  }
  return digits;
}

export function makeOngkirRowKey(params: {
  kodeResi?: string;
  tanggal?: string;
  phoneNormalized?: string;
  penerima?: string;
  transaksi?: number;
}): string {
  const resi = cleanInvisibleText(params.kodeResi || '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  if (resi.length >= 5) {
    return `resi:${resi}`.slice(0, 120);
  }
  const tgl = cleanInvisibleText(params.tanggal || '').replace(/\s+/g, '');
  const ph = cleanInvisibleText(params.phoneNormalized || '').replace(/\D/g, '');
  const nm = cleanInvisibleText(params.penerima || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return `row:${tgl}|${ph}|${nm}|${params.transaksi || 0}`.slice(0, 180);
}

export function detectOngkirSheetColumns(headerRow: string[]) {
  const norm = headerRow.map((h) => cleanInvisibleText(String(h || '')).toLowerCase());
  const findCol = (patterns: RegExp[], fallback: number) => {
    const idx = norm.findIndex((h) => patterns.some((p) => p.test(h)));
    return idx >= 0 ? idx : fallback;
  };
  return {
    tanggal: findCol([/tanggal/, /\btgl\b/, /date/], 0),
    pengirim: findCol([/pengirim/, /sender/], 1),
    kontak: findCol([/kontak/, /telp/, /telepon/, /\bwa\b/, /whatsapp/, /\bhp\b/], 2),
    penerima: findCol([/penerima/, /nama/, /customer/, /pelanggan/], 3),
    layanan: findCol([/layanan/, /ekspedisi/, /kurir/, /service/], 4),
    kodeResi: findCol([/kode\s*resi/, /\bresi\b/, /awb/], 5),
    transaksi: findCol([/transaksi/, /ongkir/, /tagihan/, /total/, /biaya/, /nominal/], 6),
  };
}

export function parseOngkirSheetCsv(csvText: string): OngkirSheetRow[] {
  const rows = parseCsv(csvText);
  if (rows.length <= 1) return [];

  const cols = detectOngkirSheetColumns(rows[0]);
  const parsed: OngkirSheetRow[] = [];
  const seenKeys = new Set<string>();

  // Walk newest-first so latest entry wins if a duplicate resi exists
  for (let i = rows.length - 1; i >= 1; i--) {
    const r = rows[i];
    const tanggal = cleanInvisibleText(String(r[cols.tanggal] ?? ''));
    const pengirim = cleanInvisibleText(String(r[cols.pengirim] ?? ''));
    const kontakRaw = cleanInvisibleText(String(r[cols.kontak] ?? ''));
    const penerima = cleanInvisibleText(String(r[cols.penerima] ?? ''));
    const layanan = cleanInvisibleText(String(r[cols.layanan] ?? ''));
    const kodeResi = cleanInvisibleText(String(r[cols.kodeResi] ?? ''));
    const transaksiRaw = cleanInvisibleText(String(r[cols.transaksi] ?? ''));

    if (!tanggal && !kontakRaw && !penerima && !kodeResi && !transaksiRaw) {
      continue;
    }

    const phoneNormalized = normalizePhone(kontakRaw);
    const kontakDisplay = formatKontakDisplay(kontakRaw) || kontakRaw;
    const transaksi = parseRupiahAmount(transaksiRaw);
    const rowKey = makeOngkirRowKey({
      kodeResi,
      tanggal,
      phoneNormalized,
      penerima,
      transaksi,
    });

    if (seenKeys.has(rowKey)) continue;
    seenKeys.add(rowKey);

    parsed.push({
      id: `os-${i}-${rowKey.replace(/[^a-z0-9]/gi, '').slice(-12)}`,
      rowKey,
      rowIndex: i + 1,
      tanggal,
      pengirim: pengirim || 'Jastipbun',
      kontakRaw,
      kontakDisplay,
      phoneNormalized,
      penerima: penerima || 'Customer',
      layanan,
      kodeResi,
      transaksi,
      transaksiRaw,
    });
  }

  return parsed;
}

export function formatOngkirSheetWaMessage(params: {
  row: Pick<
    OngkirSheetRow,
    'tanggal' | 'pengirim' | 'penerima' | 'kontakDisplay' | 'layanan' | 'kodeResi' | 'transaksi' | 'transaksiRaw'
  >;
  bankAccounts?: BankAccount[];
  hasQris?: boolean;
  paymentInstructions?: string;
  footerNote?: string;
}): string {
  const { row } = params;
  const penerima = cleanInvisibleText(row.penerima || '') || 'Kak';
  const banks = (params.bankAccounts || []).filter(
    (b) => b && (b.bank?.trim() || b.number?.trim())
  );
  const amountLabel =
    row.transaksi > 0 ? formatRupiah(row.transaksi) : row.transaksiRaw || 'Rp 0';
  const footer =
    cleanInvisibleText(params.footerNote || '') ||
    'Terima kasih sudah jastip di *Jastipbunn* (@jastipbunn_) 💕';

  const lines: string[] = [
    `Halo Kak *${penerima}*,`,
    '',
    'Berikut rincian pengiriman & tagihan ongkir pesanan Kakak dari *Jastipbunn* (@jastipbunn_):',
    '',
    `Tanggal    : ${row.tanggal || '-'}`,
    `Pengirim   : ${row.pengirim || 'Jastipbun'}`,
    `Penerima   : ${penerima}`,
    `Kontak     : ${row.kontakDisplay || '-'}`,
    `Layanan    : ${row.layanan || '-'}`,
    `Kode Resi  : *${row.kodeResi || '-'}*`,
    `Total Ongkir (Transaksi) : *${amountLabel}*`,
    '',
  ];

  if (params.hasQris !== false && banks.length > 0) {
    lines.push(
      'Pembayaran dapat dilakukan melalui *QRIS Jastipbunn* (terlampir pada gambar nota) atau transfer ke:'
    );
  } else if (params.hasQris !== false) {
    lines.push(
      'Pembayaran dapat dilakukan melalui *QRIS Jastipbunn* (terlampir pada gambar nota).'
    );
  } else if (banks.length > 0) {
    lines.push('Pembayaran dapat dilakukan melalui transfer ke:');
  }

  for (const b of banks) {
    const label = [b.bank, b.number, b.holder ? `a.n. ${b.holder}` : '']
      .filter(Boolean)
      .join(' • ');
    if (label) lines.push(`• ${label}`);
  }

  lines.push('');
  lines.push('*Catatan Penting:*');
  lines.push(
    'Kalau sudah transfer, *jangan lupa kirim bukti transfer ke nomor ini ya Kak* 🙏'
  );
  lines.push('');
  lines.push(footer);

  return lines.join('\n');
}

export async function fetchOngkirSheetRows(sheetUrl = DEFAULT_ONGKIR_SHEET_URL): Promise<{
  sheetUrl: string;
  csvUrl: string;
  lastSyncAt: string;
  rows: OngkirSheetRow[];
}> {
  const csvUrl = sheetUrlToCsvUrl(sheetUrl);
  const res = await fetch(csvUrl, {
    headers: { 'User-Agent': 'JastipbunnOngkirSync/1.0' },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Gagal membaca spreadsheet ongkir (HTTP ${res.status})`);
  }
  const csvText = await res.text();
  if (/^\s*<!doctype html/i.test(csvText)) {
    throw new Error(
      'Spreadsheet ongkir tidak bisa diakses publik. Pastikan akses sheet "Anyone with the link can view".'
    );
  }
  const rows = parseOngkirSheetCsv(csvText);
  return {
    sheetUrl,
    csvUrl,
    lastSyncAt: new Date().toISOString(),
    rows,
  };
}
