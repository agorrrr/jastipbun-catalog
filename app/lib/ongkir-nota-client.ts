'use client';

import type { BankAccount } from './market-types';
import { formatRupiah } from './orders-parser';

export interface OngkirNotaRenderParams {
  customerName: string;
  phone: string;
  amount: number;
  note?: string;
  qrisSrc?: string;
  paymentInstructions?: string;
  bankAccounts?: BankAccount[];
  dateLabel?: string;
  footerNote?: string;
}

function loadImg(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('/')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const rawLines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim());
  const out: string[] = [];

  for (const para of rawLines) {
    if (!para) {
      out.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function renderOngkirNotaDataUrl(
  params: OngkirNotaRenderParams
): Promise<string> {
  const [logoImg, qrisImg] = await Promise.all([
    loadImg('/logo.jpg'),
    params.qrisSrc ? loadImg(params.qrisSrc) : Promise.resolve(null),
  ]);

  const W = 720;
  const PAD = 28;
  const CARD_X = PAD;
  const CARD_W = W - PAD * 2;
  const INNER_X = CARD_X + 28;
  const INNER_W = CARD_W - 56;

  // Measure text heights with a scratch canvas first
  const mCanvas = document.createElement('canvas');
  mCanvas.width = W;
  mCanvas.height = 100;
  const mCtx = mCanvas.getContext('2d')!;

  mCtx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
  const noteLines = params.note?.trim()
    ? wrapLines(mCtx, params.note.trim(), INNER_W - 28)
    : [];

  const banks = (params.bankAccounts || []).filter(
    (b) => b && (b.bank?.trim() || b.number?.trim())
  );
  const bankLines = banks.map((b) =>
    [b.bank, b.number, b.holder ? `a.n. ${b.holder}` : '']
      .filter(Boolean)
      .join(' • ')
  );

  mCtx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
  const instrLines = params.paymentInstructions?.trim()
    ? wrapLines(mCtx, params.paymentInstructions.trim(), INNER_W - 32)
    : [];

  const qrisDrawH = qrisImg ? 320 : 120;
  const noteBoxH = noteLines.length > 0 ? 22 + noteLines.length * 20 : 0;
  const bankBoxH = bankLines.length > 0 ? 36 + bankLines.length * 22 : 0;
  const instrBoxH = instrLines.length > 0 ? 44 + instrLines.length * 21 : 0;

  // Total dynamic height
  const H =
    PAD + // top outer
    28 + // card top pad
    76 + // header
    18 + // gap
    88 + noteBoxH + // customer card
    18 + // gap
    108 + // total ongkir banner
    18 + // gap
    52 + qrisDrawH + 16 + // qris box
    (bankBoxH > 0 ? 14 + bankBoxH : 0) +
    (instrBoxH > 0 ? 14 + instrBoxH : 0) +
    22 + // divider + footer gap
    32 + // footer
    26 + // card bottom pad
    PAD; // bottom outer

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Background
  ctx.fillStyle = '#F6F3EF';
  ctx.fillRect(0, 0, W, H);

  // Outer Card
  roundRectPath(ctx, CARD_X, PAD, CARD_W, H - PAD * 2, 22);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#E2DBD2';
  ctx.stroke();

  let y = PAD + 28;

  // --- Header ---
  if (logoImg) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(INNER_X + 28, y + 28, 28, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(logoImg, INNER_X, y, 56, 56);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(INNER_X + 28, y + 28, 28, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#B8727E';
    ctx.stroke();
  }

  const brandX = logoImg ? INNER_X + 70 : INNER_X;
  ctx.fillStyle = '#2A201E';
  ctx.font = '800 26px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('JASTIPBUNN', brandX, y + 26);
  ctx.fillStyle = '#A4606C';
  ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('@jastipbunn_  •  Nota Tagihan Ongkir', brandX, y + 48);

  // Badge on right
  const badgeW = 200;
  const badgeH = 50;
  const badgeX = INNER_X + INNER_W - badgeW;
  roundRectPath(ctx, badgeX, y + 3, badgeW, badgeH, 12);
  ctx.fillStyle = '#F9F1F3';
  ctx.fill();
  ctx.strokeStyle = '#E8CFD4';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#9E5865';
  ctx.font = '800 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('TAGIHAN ONGKIR', badgeX + badgeW / 2, y + 24);
  const dateText =
    params.dateLabel ||
    new Date().toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  ctx.fillStyle = '#534542';
  ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(dateText, badgeX + badgeW / 2, y + 42);
  ctx.textAlign = 'left';

  y += 70;
  ctx.strokeStyle = '#EEE9E2';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(INNER_X, y);
  ctx.lineTo(INNER_X + INNER_W, y);
  ctx.stroke();
  y += 22;

  // --- Customer Card ---
  const custH = 82 + noteBoxH;
  roundRectPath(ctx, INNER_X, y, INNER_W, custH, 14);
  ctx.fillStyle = '#FBF9F7';
  ctx.fill();
  ctx.strokeStyle = '#EEE9E2';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#8C7B75';
  ctx.font = '700 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('KEPADA PELANGGAN', INNER_X + 18, y + 22);

  ctx.fillStyle = '#2A201E';
  ctx.font = '800 21px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText((params.customerName || 'Customer').slice(0, 36), INNER_X + 18, y + 48);

  ctx.fillStyle = '#534542';
  ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`WA: ${params.phone || '-'}`, INNER_X + 18, y + 70);

  if (noteLines.length > 0) {
    ctx.strokeStyle = '#EEE9E2';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(INNER_X + 18, y + 82);
    ctx.lineTo(INNER_X + INNER_W - 18, y + 82);
    ctx.stroke();

    ctx.fillStyle = '#6B5A55';
    ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    let ny = y + 102;
    for (const line of noteLines) {
      ctx.fillText(line, INNER_X + 18, ny);
      ny += 20;
    }
  }
  y += custH + 18;

  // --- Total Tagihan Ongkir Banner ---
  const totalH = 104;
  const grad = ctx.createLinearGradient(INNER_X, y, INNER_X + INNER_W, y + totalH);
  grad.addColorStop(0, '#B8727E');
  grad.addColorStop(1, '#9E5865');
  roundRectPath(ctx, INNER_X, y, INNER_W, totalH, 16);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('TOTAL TAGIHAN ONGKIR', INNER_X + INNER_W / 2, y + 32);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 40px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(formatRupiah(params.amount), INNER_X + INNER_W / 2, y + 78);
  ctx.textAlign = 'left';

  y += totalH + 18;

  // --- QRIS Jastipbunn Box ---
  const qrisCardH = 52 + qrisDrawH + 16;
  roundRectPath(ctx, INNER_X, y, INNER_W, qrisCardH, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2DBD2';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#2A201E';
  ctx.font = '800 15px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('SCAN QRIS JASTIPBUNN', INNER_X + INNER_W / 2, y + 28);
  ctx.fillStyle = '#8C7B75';
  ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('Mendukung semua e-Wallet & Mobile Banking', INNER_X + INNER_W / 2, y + 44);

  if (qrisImg) {
    const maxW = INNER_W - 80;
    const maxH = qrisDrawH - 12;
    const ratio = Math.min(maxW / qrisImg.width, maxH / qrisImg.height);
    const dw = Math.round(qrisImg.width * ratio);
    const dh = Math.round(qrisImg.height * ratio);
    const dx = Math.round(INNER_X + (INNER_W - dw) / 2);
    const dy = Math.round(y + 52 + (qrisDrawH - dh) / 2);

    roundRectPath(ctx, dx - 8, dy - 8, dw + 16, dh + 16, 12);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#EEE9E2';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.drawImage(qrisImg, dx, dy, dw, dh);
  } else {
    roundRectPath(ctx, INNER_X + 60, y + 60, INNER_W - 120, qrisDrawH - 20, 12);
    ctx.fillStyle = '#F9F1F3';
    ctx.fill();
    ctx.fillStyle = '#9E5865';
    ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('QRIS belum diupload di menu Admin', INNER_X + INNER_W / 2, y + 108);
    ctx.fillStyle = '#6B5A55';
    ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(
      'Upload gambar QRIS Jastipbunn agar tampil di sini',
      INNER_X + INNER_W / 2,
      y + 128
    );
  }
  ctx.textAlign = 'left';
  y += qrisCardH;

  // --- Bank Accounts (optional) ---
  if (bankBoxH > 0) {
    y += 14;
    roundRectPath(ctx, INNER_X, y, INNER_W, bankBoxH, 12);
    ctx.fillStyle = '#FBF9F7';
    ctx.fill();
    ctx.strokeStyle = '#EEE9E2';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#2A201E';
    ctx.font = '800 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('ATAU TRANSFER BANK:', INNER_X + 16, y + 22);

    ctx.fillStyle = '#4A3C38';
    ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
    let by = y + 42;
    for (const line of bankLines) {
      ctx.fillText(line, INNER_X + 16, by);
      by += 22;
    }
    y += bankBoxH;
  }

  // --- Petunjuk Pembayaran ---
  if (instrBoxH > 0) {
    y += 14;
    roundRectPath(ctx, INNER_X, y, INNER_W, instrBoxH, 12);
    ctx.fillStyle = '#FFF8EB';
    ctx.fill();
    ctx.strokeStyle = '#F2DFB6';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#7A4F01';
    ctx.font = '800 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('PETUNJUK PEMBAYARAN', INNER_X + 16, y + 22);

    ctx.fillStyle = '#5C4314';
    ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    let iy = y + 44;
    for (const line of instrLines) {
      if (line) ctx.fillText(line, INNER_X + 16, iy);
      iy += 21;
    }
    y += instrBoxH;
  }

  // --- Footer ---
  y += 22;
  ctx.strokeStyle = '#EEE9E2';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(INNER_X, y);
  ctx.lineTo(INNER_X + INNER_W, y);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#8E4E59';
  ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(
    params.footerNote || 'Terima kasih sudah jastip di Jastipbunn (@jastipbunn_)',
    INNER_X + INNER_W / 2,
    y + 24
  );

  return canvas.toDataURL('image/png');
}
