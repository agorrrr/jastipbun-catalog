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

  const W = 860;
  const PAD = 18;
  const CARD_X = PAD;
  const CARD_W = W - PAD * 2; // 824
  const INNER_X = CARD_X + 20;
  const INNER_W = CARD_W - 40; // 784

  // Measure text heights with a scratch canvas first
  const mCanvas = document.createElement('canvas');
  mCanvas.width = W;
  mCanvas.height = 100;
  const mCtx = mCanvas.getContext('2d')!;

  mCtx.font = '500 15px system-ui, -apple-system, "Segoe UI", sans-serif';
  const noteLines = params.note?.trim()
    ? wrapLines(mCtx, params.note.trim(), INNER_W - 24)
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
    ? wrapLines(mCtx, params.paymentInstructions.trim(), INNER_W - 28)
    : [];

  // Big QRIS inside the branded Jastipbunn outer card border (minimal side padding)
  const qrisMaxW = CARD_W - 24; // 800px wide!
  const qrisMaxH = 1180;
  let qrisDw = qrisMaxW;
  let qrisDh = 160;
  if (qrisImg && qrisImg.width > 0 && qrisImg.height > 0) {
    const ratio = Math.min(qrisMaxW / qrisImg.width, qrisMaxH / qrisImg.height);
    qrisDw = Math.round(qrisImg.width * ratio);
    qrisDh = Math.round(qrisImg.height * ratio);
  }

  const noteBoxH = noteLines.length > 0 ? 18 + noteLines.length * 20 : 0;
  const bankBoxH = bankLines.length > 0 ? 34 + bankLines.length * 22 : 0;
  const instrBoxH = instrLines.length > 0 ? 40 + instrLines.length * 20 : 0;

  const headerH = 22 + 56 + noteBoxH + 14 + 78;
  const footerBlockH =
    (bankBoxH > 0 ? 12 + bankBoxH : 0) +
    (instrBoxH > 0 ? 12 + instrBoxH : 0) +
    44;
  const H = PAD + headerH + 14 + qrisDh + 12 + footerBlockH + PAD;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Soft cream background + branded Jastipbunn outer card border
  ctx.fillStyle = '#F6F3EF';
  ctx.fillRect(0, 0, W, H);

  roundRectPath(ctx, CARD_X, PAD, CARD_W, H - PAD * 2, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#DFD6CC';
  ctx.stroke();

  let y = PAD + 22;

  // --- Compact Branded Header (Logo + Customer + Total Ongkir) ---
  if (logoImg) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(INNER_X + 24, y + 24, 24, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(logoImg, INNER_X, y, 48, 48);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(INNER_X + 24, y + 24, 24, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#B8727E';
    ctx.stroke();
  }

  const brandX = logoImg ? INNER_X + 58 : INNER_X;
  ctx.fillStyle = '#2A201E';
  ctx.font = '800 23px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('JASTIPBUNN • TAGIHAN ONGKIR', brandX, y + 22);
  ctx.fillStyle = '#6B5A55';
  ctx.font = '600 14px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(
    `${(params.customerName || 'Customer').slice(0, 32)} • WA: ${params.phone || '-'}`,
    brandX,
    y + 44
  );

  if (params.dateLabel) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#9E5865';
    ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(params.dateLabel, INNER_X + INNER_W, y + 22);
    ctx.textAlign = 'left';
  }

  y += 56;
  if (noteLines.length > 0) {
    ctx.fillStyle = '#534542';
    ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    for (const line of noteLines) {
      ctx.fillText(line, INNER_X, y + 14);
      y += 20;
    }
    y += 10;
  }

  // Total Ongkir Banner
  const totalH = 78;
  const grad = ctx.createLinearGradient(INNER_X, y, INNER_X + INNER_W, y + totalH);
  grad.addColorStop(0, '#B8727E');
  grad.addColorStop(1, '#9E5865');
  roundRectPath(ctx, INNER_X, y, INNER_W, totalH, 12);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('TOTAL TAGIHAN ONGKIR', W / 2, y + 26);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 35px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(formatRupiah(params.amount), W / 2, y + 63);
  ctx.textAlign = 'left';

  y += totalH + 14;

  // --- LARGE QRIS inside Jastipbunn card (no double inner border shrinking it) ---
  if (qrisImg) {
    const dx = Math.round((W - qrisDw) / 2);
    ctx.drawImage(qrisImg, dx, y, qrisDw, qrisDh);
  } else {
    roundRectPath(ctx, INNER_X, y, INNER_W, qrisDh, 12);
    ctx.fillStyle = '#F9F1F3';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#9E5865';
    ctx.font = '700 16px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('QRIS belum diupload di menu Admin', W / 2, y + 72);
    ctx.fillStyle = '#6B5A55';
    ctx.font = '500 13px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(
      'Upload gambar QRIS Jastipbunn agar tampil besar di sini',
      W / 2,
      y + 98
    );
    ctx.textAlign = 'left';
  }
  y += qrisDh;

  // --- Bank Accounts (optional) ---
  if (bankBoxH > 0) {
    y += 12;
    roundRectPath(ctx, INNER_X, y, INNER_W, bankBoxH, 10);
    ctx.fillStyle = '#FBF9F7';
    ctx.fill();
    ctx.fillStyle = '#2A201E';
    ctx.font = '800 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('ATAU TRANSFER BANK:', INNER_X + 14, y + 20);
    ctx.fillStyle = '#4A3C38';
    ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
    let by = y + 40;
    for (const line of bankLines) {
      ctx.fillText(line, INNER_X + 14, by);
      by += 22;
    }
    y += bankBoxH;
  }

  // --- Petunjuk Pembayaran ---
  if (instrBoxH > 0) {
    y += 12;
    roundRectPath(ctx, INNER_X, y, INNER_W, instrBoxH, 10);
    ctx.fillStyle = '#FFF8EB';
    ctx.fill();
    ctx.fillStyle = '#7A4F01';
    ctx.font = '800 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('PETUNJUK PEMBAYARAN', INNER_X + 14, y + 20);
    ctx.fillStyle = '#5C4314';
    ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    let iy = y + 40;
    for (const line of instrLines) {
      if (line) ctx.fillText(line, INNER_X + 14, iy);
      iy += 20;
    }
    y += instrBoxH;
  }

  // --- Footer ---
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8E4E59';
  ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText(
    params.footerNote || 'Terima kasih sudah jastip di Jastipbunn (@jastipbunn_)',
    W / 2,
    y + 28
  );

  return canvas.toDataURL('image/jpeg', 0.9);
}
