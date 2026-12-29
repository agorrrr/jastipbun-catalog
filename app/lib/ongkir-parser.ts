import {
  cleanInvisibleText,
  formatRupiah,
  normalizePhone,
  parseCsv,
} from './orders-parser';
import type { BankAccount } from './market-types';

export type OngkirRowStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface OngkirRow {
  id: string;
  customerName: string;
  phoneRaw: string;
  phoneNormalized: string;
  amount: number;
  note: string;
  status: OngkirRowStatus;
  error?: string;
  sentAt?: string;
}

export const DEFAULT_ONGKIR_INSTRUCTIONS =
  '1. Scan QRIS Jastipbunn yang tertera pada gambar nota.\n2. Transfer tepat sesuai nominal Total Tagihan Ongkir.\n3. Kirim bukti transfer ke chat WhatsApp ini agar paket segera diproses.';

export function parseRupiahAmount(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  const str = cleanInvisibleText(String(raw ?? '')).trim();
  if (!str) return 0;

  // Handle "Rp 15.000", "15.000,00", "15,000.00", "15000", etc.
  let cleaned = str.replace(/rp\.?/gi, '').replace(/\s+/g, '');
  if (!cleaned) return 0;

  // If ends with decimal ,00 or .00, strip fractional part first
  cleaned = cleaned.replace(/[,.]\d{1,2}$/, (match) => {
    const digitsAfter = match.slice(1);
    return digitsAfter.length <= 2 ? '' : match;
  });

  const digitsOnly = cleaned.replace(/[^\d]/g, '');
  const val = Number(digitsOnly);
  return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
}

export function detectOngkirColumns(headerRow: string[]) {
  const norm = headerRow.map((h) => cleanInvisibleText(String(h || '')).toLowerCase());
  const findCol = (patterns: RegExp[]) =>
    norm.findIndex((h) => patterns.some((p) => p.test(h)));

  const nameIdx = findCol([
    /\bnama\b/,
    /customer/,
    /pelanggan/,
    /pembeli/,
    /penerima/,
    /\bname\b/,
  ]);
  const phoneIdx = findCol([
    /no\.?\s*wa/,
    /whatsapp/,
    /\bwa\b/,
    /\bhp\b/,
    /telp/,
    /telepon/,
    /telpon/,
    /phone/,
    /nomor/,
  ]);
  const amountIdx = findCol([
    /ongkir/,
    /ongkos/,
    /tagihan/,
    /total/,
    /nominal/,
    /biaya/,
    /amount/,
    /tarif/,
  ]);
  const noteIdx = findCol([
    /catatan/,
    /\bket\b/,
    /keterangan/,
    /ekspedisi/,
    /kurir/,
    /berat/,
    /\bnote\b/,
    /resi/,
  ]);

  const hasHeader = nameIdx >= 0 || phoneIdx >= 0 || amountIdx >= 0;
  return {
    hasHeader,
    name: nameIdx >= 0 ? nameIdx : 0,
    phone: phoneIdx >= 0 ? phoneIdx : 1,
    amount: amountIdx >= 0 ? amountIdx : 2,
    note: noteIdx >= 0 ? noteIdx : -1,
  };
}

function makeRowId(idx: number): string {
  return `ongkir-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

function looksLikeHeaderRow(row: unknown[]): boolean {
  const joined = row.map((c) => cleanInvisibleText(String(c ?? '')).toLowerCase()).join(' ');
  return (
    /(nama|customer|pelanggan|penerima|no\.?\s*wa|whatsapp|telp|ongkir|tagihan)/.test(joined) &&
    !/\d{9,}/.test(joined.replace(/[\s-]/g, ''))
  );
}

export function parseOngkirTableRows(rawRows: unknown[][]): OngkirRow[] {
  const nonEmpty = rawRows.filter((row) =>
    Array.isArray(row) && row.some((cell) => cleanInvisibleText(String(cell ?? '')).length > 0)
  );
  if (nonEmpty.length === 0) return [];

  const firstStr = nonEmpty[0].map((c) => String(c ?? ''));
  const detected = detectOngkirColumns(firstStr);
  const startIdx = detected.hasHeader || looksLikeHeaderRow(nonEmpty[0]) ? 1 : 0;
  const cols =
    startIdx === 1
      ? detected
      : { hasHeader: false, name: 0, phone: 1, amount: 2, note: 3 };

  const results: OngkirRow[] = [];
  for (let i = startIdx; i < nonEmpty.length; i++) {
    const row = nonEmpty[i];
    const customerName = cleanInvisibleText(String(row[cols.name] ?? ''));
    // Excel may format numeric phone cells without leading zero (e.g. 81234567890)
    const rawPhoneCell = row[cols.phone];
    const phoneRaw = cleanInvisibleText(
      typeof rawPhoneCell === 'number'
        ? rawPhoneCell.toLocaleString('fullwide', { useGrouping: false })
        : String(rawPhoneCell ?? '')
    );
    const phoneNormalized = normalizePhone(phoneRaw);
    const amount = parseRupiahAmount(row[cols.amount]);
    const note =
      cols.note >= 0 ? cleanInvisibleText(String(row[cols.note] ?? '')) : '';

    if (!customerName && !phoneRaw && amount === 0) continue;

    results.push({
      id: makeRowId(i),
      customerName: customerName || 'Customer',
      phoneRaw,
      phoneNormalized,
      amount,
      note,
      status: 'pending',
    });
  }

  return results;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

export function parseOngkirPastedOrCsv(text: string): OngkirRow[] {
  const input = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!input) return [];

  const firstLine = input.split(/\r?\n/)[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;

  let rows: string[][];
  if (tabCount > 0 && tabCount >= semiCount && tabCount >= commaCount) {
    rows = input.split(/\r?\n/).map((line) => splitDelimitedLine(line, '\t'));
  } else if (semiCount > 0 && semiCount > commaCount) {
    rows = input.split(/\r?\n/).map((line) => splitDelimitedLine(line, ';'));
  } else {
    rows = parseCsv(input);
  }

  return parseOngkirTableRows(rows);
}

export function formatOngkirWaMessage(params: {
  customerName: string;
  amount: number;
  note?: string;
  paymentInstructions?: string;
  bankAccounts?: BankAccount[];
  hasQris?: boolean;
  footerNote?: string;
}): string {
  const name = cleanInvisibleText(params.customerName || '') || 'Kak';
  const note = cleanInvisibleText(params.note || '');
  const instructions = cleanInvisibleText(params.paymentInstructions || '');
  const banks = (params.bankAccounts || []).filter(
    (b) => b && (b.bank?.trim() || b.number?.trim())
  );
  const footer =
    cleanInvisibleText(params.footerNote || '') ||
    'Terima kasih sudah jastip di Jastipbunn (@jastipbunn_)';

  const lines: string[] = [
    `Halo Kak *${name}*,`,
    `Berikut nota tagihan *ONGKIR* jastip *Jastipbunn* (@jastipbunn_):`,
    '',
    `*Total Tagihan Ongkir : ${formatRupiah(params.amount)}*`,
  ];

  if (note) {
    lines.push(`Keterangan : ${note}`);
  }

  lines.push('');
  if (params.hasQris !== false) {
    lines.push('Scan *QRIS Jastipbunn* yang tertera pada gambar nota di atas.');
  }

  if (banks.length > 0) {
    lines.push('Atau transfer ke rekening berikut:');
    for (const b of banks) {
      const label = [b.bank, b.number, b.holder ? `a.n. ${b.holder}` : '']
        .filter(Boolean)
        .join(' • ');
      lines.push(`- ${label}`);
    }
  }

  if (instructions) {
    lines.push('');
    lines.push('*Petunjuk Pembayaran:*');
    lines.push(instructions);
  }

  lines.push('');
  lines.push(footer);
  return lines.join('\n');
}

export function buildOngkirTemplateCsv(): string {
  return [
    'Nama,No WA,Total Tagihan Ongkir,Catatan',
    'Sari,081234567890,15000,JNE Reg 1kg',
    'Rina,085678901234,24000,J&T 2kg',
  ].join('\n');
}
