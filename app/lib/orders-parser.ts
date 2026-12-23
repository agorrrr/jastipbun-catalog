import type { OrderItem, OrderRecord, OrderSettings } from './types';

export const DEFAULT_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1K3njknnM2DsbkVMz3Ca-sXeBiJP6AvUbAmEwg2Gjs7Q/edit?resourcekey=&gid=937269781#gid=937269781';

export const DEFAULT_FLAT_FEE = 15000;

export const DEFAULT_ORDER_SETTINGS: OrderSettings = {
  sheetUrl: DEFAULT_SHEET_URL,
  autoSyncEnabled: true,
  defaultFeePerItem: DEFAULT_FLAT_FEE,
  bankInfo: 'Silakan konfirmasi rekening pembayaran ke Admin Jastipbunn',
  footerNote: 'Terima kasih sudah jastip di Jastipbunn (@jastipbunn_)',
  waGatewayUrl: '',
  waGatewayToken: '',
};

export function sheetUrlToCsvUrl(url: string): string {
  const clean = url.trim();
  if (/\/export\?.*format=csv/i.test(clean)) return clean;

  const idMatch = clean.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!idMatch) return clean;

  const docId = idMatch[1];
  const gidMatch = clean.match(/[#&?]gid=(\d+)/);
  const rkMatch = clean.match(/[?&]resourcekey=([^&#]+)/i);

  const params = new URLSearchParams({ format: 'csv' });
  if (gidMatch?.[1]) params.set('gid', gidMatch[1]);
  if (rkMatch?.[1]) params.set('resourcekey', rkMatch[1]);

  return `https://docs.google.com/spreadsheets/d/${docId}/export?${params.toString()}`;
}

export function detectSheetColumns(headerRow: string[]) {
  const norm = headerRow.map((h) => h.toLowerCase());
  const findCol = (patterns: RegExp[], fallback: number) => {
    const idx = norm.findIndex((h) => patterns.some((p) => p.test(h)));
    return idx >= 0 ? idx : fallback;
  };
  return {
    timestamp: findCol([/cap waktu/, /timestamp/, /\bwaktu\b/], 0),
    name: findCol([/nama lengkap/, /\bnama\b/, /customer/], 1),
    phone: findCol([/telp/, /telepon/, /telpon/, /\bhp\b/, /\bwa\b/, /whatsapp/, /no\s*hp/], 2),
    order: findCol([/list order/, /orderan/, /pesanan/, /\bbarang\b/], 3),
    dpProof: findCol([/bukti dp/, /bukti/, /\bdp\b/], 4),
  };
}

export function cleanInvisibleText(text: string): string {
  return text
    .replace(/[\u200B-\u200D\u2060\u202A-\u202E\uFEFF]/g, '')
    .trim();
}

export function normalizePhone(raw: string): string {
  const digits = cleanInvisibleText(raw || '').replace(/\D/g, '');
  if (!digits || digits.length < 8) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function parseCsv(csvText: string): string[][] {
  const input = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function hasItemSignature(text: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 5) return false;
  return /\b\d{2}\b/.test(cleaned) || cleaned.includes('-');
}

function splitSingleLineParts(line: string): string[] {
  // 1. Split inline numbered items: "1. item A, 2. item B"
  const numberedChunks = line
    .split(/(?:\s*,\s*|\s+)(?=\d{1,2}\s*[.)]\s*\S)/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: string[] = [];

  for (const chunk of numberedChunks) {
    // 2. Split on comma if >=2 chunks each have numeric size (e.g. "Haura-38, Delia-37")
    const commaParts = chunk.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);
    const sizedCommaCount = commaParts.filter((p) => /\b(?:2\d|3\d|4[0-5])\b/.test(p)).length;
    const baseParts =
      commaParts.length >= 2 && sizedCommaCount >= 2 ? commaParts : [chunk];

    for (const part of baseParts) {
      // 3. Split on " dan " or " & " when both sides represent distinct items
      const andParts = part.split(/\s+(?:&|dan)\s+/i).map((s) => s.trim()).filter(Boolean);
      if (andParts.length >= 2 && andParts.every(hasItemSignature)) {
        out.push(...andParts);
      } else {
        out.push(part);
      }
    }
  }

  return out;
}

export function splitOrderItems(
  rawOrderText: string,
  defaultFee = DEFAULT_FLAT_FEE
): OrderItem[] {
  const lines = rawOrderText
    .split(/\r?\n/)
    .map((l) => cleanInvisibleText(l))
    .filter(Boolean);

  const rawParts: string[] = [];
  let nextAltPrefix = false;

  for (const line of lines) {
    if (/^atau$/i.test(line)) {
      nextAltPrefix = true;
      continue;
    }
    const parts = splitSingleLineParts(line);
    for (let i = 0; i < parts.length; i++) {
      let cleaned = parts[i].replace(/^\s*(?:[-•*]|\d{1,2}\s*[.)])\s*/, '').trim();
      cleaned = cleaned.replace(/^[,.\s]+|[,.\s]+$/g, '').trim();
      if (!cleaned) continue;
      if (nextAltPrefix) {
        cleaned = `(Atau) ${cleaned}`;
        nextAltPrefix = false;
      }
      rawParts.push(cleaned);
    }
  }

  if (rawParts.length === 0 && rawOrderText.trim()) {
    rawParts.push(cleanInvisibleText(rawOrderText));
  }

  return rawParts.map((part, idx) => ({
    id: `item-${idx + 1}`,
    rawText: part,
    name: part,
    qty: 1,
    unitPrice: 0,
    fee: defaultFee,
    status: 'dapat',
  }));
}

export function computeOrderTotals(order: OrderRecord) {
  const activeItems = order.items.filter((i) => i.status !== 'kosong');
  const kosongCount = order.items.length - activeItems.length;
  const subtotalBarang = activeItems.reduce(
    (sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.qty) || 1),
    0
  );
  const totalFee = activeItems.reduce(
    (sum, item) => sum + (Number(item.fee) || 0) * (Number(item.qty) || 1),
    0
  );
  const subtotalBarangDanFee = subtotalBarang + totalFee;
  const shippingFee = Number(order.shippingFee) || 0;
  const totalBelanja = subtotalBarangDanFee + shippingFee;
  const dpAmount = Number(order.dpAmount) || 0;
  const sisaTagihan = totalBelanja - dpAmount;

  return {
    activeCount: activeItems.length,
    kosongCount,
    subtotalBarang,
    totalFee,
    subtotalBarangDanFee,
    shippingFee,
    totalBelanja,
    dpAmount,
    sisaTagihan,
  };
}

export function formatRupiah(amount: number): string {
  const rounded = Math.round(Number(amount) || 0);
  const sign = rounded < 0 ? '-' : '';
  const absStr = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}Rp ${absStr}`;
}

export function formatWaInvoiceMessage(
  order: OrderRecord,
  settings: OrderSettings
): string {
  const totals = computeOrderTotals(order);
  const lines: string[] = [];

  lines.push(`Halo Kak *${order.customerName}*,`);
  lines.push(`Berikut nota tagihan jastip *Jastipbunn* (@jastipbunn_):`);
  lines.push('');

  order.items.forEach((item, idx) => {
    const qty = Number(item.qty) || 1;
    if (item.status === 'kosong') {
      lines.push(`${idx + 1}. ${item.name} -> *KOSONG / HABIS*`);
    } else {
      const barang = (Number(item.unitPrice) || 0) * qty;
      const fee = (Number(item.fee) || 0) * qty;
      const itemTotal = barang + fee;
      lines.push(
        `${idx + 1}. ${item.name} (${qty}x) : Harga ${formatRupiah(barang)} + Fee ${formatRupiah(fee)} = *${formatRupiah(itemTotal)}*`
      );
    }
  });

  lines.push('');
  lines.push(`Total Harga + Fee : ${formatRupiah(totals.subtotalBarangDanFee)}`);
  if (totals.shippingFee > 0) {
    lines.push(`Ongkir : ${formatRupiah(totals.shippingFee)}`);
  }
  if (totals.dpAmount > 0) {
    lines.push(`DP Masuk : -${formatRupiah(totals.dpAmount)}`);
  }

  const sisaLabel =
    totals.shippingFee > 0 ? 'SISA BAYAR' : 'SISA BAYAR (Diluar Ongkir)';

  if (totals.activeCount === 0 && totals.dpAmount > 0) {
    lines.push(`*REFUND DP (Barang Kosong) : ${formatRupiah(totals.dpAmount)}*`);
  } else if (totals.sisaTagihan > 0) {
    lines.push(`*${sisaLabel} : ${formatRupiah(totals.sisaTagihan)}*`);
  } else if (totals.sisaTagihan === 0) {
    lines.push(`*STATUS : LUNAS*`);
  } else {
    lines.push(`*LEBIH BAYAR : ${formatRupiah(Math.abs(totals.sisaTagihan))}*`);
  }

  if (order.notes.trim()) {
    lines.push(`Catatan : ${order.notes.trim()}`);
  }

  if (settings.bankInfo.trim()) {
    lines.push('');
    lines.push(`Pembayaran ke:`);
    lines.push(settings.bankInfo.trim());
  }

  if (settings.footerNote.trim()) {
    lines.push('');
    lines.push(settings.footerNote.trim());
  }

  return lines.join('\n');
}

export function formatRefundMessage(customerName: string, amount = 0): string {
  const name = customerName.trim() || 'Kak';
  const lines = [
    `Halo Kak *${name}*,`,
    `Dana refund jastip *Jastipbunn* (@jastipbunn_) sudah kami transfer kembali ya.`,
  ];
  if (amount > 0) {
    lines.push(`Nominal Refund : *${formatRupiah(amount)}*`);
  }
  lines.push('');
  lines.push('Berikut terlampir capture bukti transfer / resi refund-nya.');
  lines.push('Terima kasih ya Kak.');
  return lines.join('\n');
}
