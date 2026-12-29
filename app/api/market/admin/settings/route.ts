import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../../lib/admin-auth';
import {
  getLocalUploadsDir,
  getSqliteDb,
  isSqliteMode,
  mapSettingsRow,
  saveLocalUpload,
} from '../../../../lib/sqlite-db';
import { createSupabaseAdminClient } from '../../../../lib/supabase/server';
import { parseImageDataUrl } from '../../../../lib/supabase/storage-helper';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function resolveQrisDataUrl(qrisUrl: string): Promise<string> {
  const clean = String(qrisUrl || '').trim();
  if (!clean) return '';
  if (clean.startsWith('data:image/')) return clean;

  try {
    if (clean.startsWith('/api/local-media/market-assets/')) {
      const rel = clean.replace('/api/local-media/market-assets/', '').replace(/\\/g, '/');
      if (!rel || rel.includes('..')) return '';
      const baseDir = getLocalUploadsDir('market-assets');
      const full = path.resolve(baseDir, rel);
      if (!full.startsWith(baseDir + path.sep) || !fs.existsSync(full)) return '';
      const ext = path.extname(full).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
    }

    if (/^https?:\/\//i.test(clean)) {
      const res = await fetch(clean, { cache: 'no-store' });
      if (!res.ok) return '';
      const contentType = res.headers.get('content-type') || 'image/png';
      if (!contentType.startsWith('image/')) return '';
      const arr = await res.arrayBuffer();
      if (arr.byteLength > 5 * 1024 * 1024) return '';
      return `data:${contentType.split(';')[0]};base64,${Buffer.from(arr).toString('base64')}`;
    }
  } catch {
    return '';
  }
  return '';
}

export async function GET(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const includeQrisData = new URL(req.url).searchParams.get('includeQrisData') === '1';
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const settings = mapSettingsRow(db.prepare('SELECT * FROM store_settings WHERE id = 1').get());
      const qrisDataUrl = includeQrisData
        ? await resolveQrisDataUrl(settings.qris_image_url || '')
        : undefined;
      return NextResponse.json({ settings, ...(includeQrisData ? { qrisDataUrl } : {}) });
    }
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin
      .from('store_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();
    if (error) throw error;
    const qrisDataUrl =
      includeQrisData && data?.qris_image_url
        ? await resolveQrisDataUrl(String(data.qris_image_url))
        : includeQrisData
        ? ''
        : undefined;
    return NextResponse.json({ settings: data, ...(includeQrisData ? { qrisDataUrl } : {}) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat pengaturan.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const cur = mapSettingsRow(db.prepare('SELECT * FROM store_settings WHERE id = 1').get());
      const nextFee = body?.fee_per_item !== undefined ? Math.max(0, Number(body.fee_per_item) || 0) : cur.fee_per_item;
      const nextBanks = Array.isArray(body?.bank_accounts)
        ? body.bank_accounts.map((b: { bank?: string; number?: string; holder?: string }) => ({
            bank: String(b?.bank || '').trim(),
            number: String(b?.number || '').trim(),
            holder: String(b?.holder || '').trim(),
          }))
        : cur.bank_accounts;
      const nextInstr = typeof body?.payment_instructions === 'string' ? body.payment_instructions.trim() : cur.payment_instructions;
      let nextQris = cur.qris_image_url;
      if (body?.clearQris) {
        nextQris = '';
      } else if (body?.qrisDataUrl) {
        const { ext, buffer } = parseImageDataUrl(String(body.qrisDataUrl));
        nextQris = saveLocalUpload('market-assets', `qris/qris-${Date.now()}.${ext}`, buffer);
      }
      db.prepare(
        `UPDATE store_settings
         SET fee_per_item = ?, qris_image_url = ?, bank_accounts = ?, payment_instructions = ?, updated_at = datetime('now')
         WHERE id = 1`
      ).run(nextFee, nextQris, JSON.stringify(nextBanks), nextInstr);
      if (body?.fee_per_item !== undefined) {
        db.prepare('UPDATE products SET fee_per_item = ?').run(nextFee);
      }
      return NextResponse.json({ settings: mapSettingsRow(db.prepare('SELECT * FROM store_settings WHERE id = 1').get()) });
    }
    const admin = createSupabaseAdminClient();

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (body?.fee_per_item !== undefined) {
      patch.fee_per_item = Math.max(0, Number(body.fee_per_item) || 0);
    }
    if (Array.isArray(body?.bank_accounts)) {
      patch.bank_accounts = body.bank_accounts.map(
        (b: { bank?: string; number?: string; holder?: string }) => ({
          bank: String(b?.bank || '').trim(),
          number: String(b?.number || '').trim(),
          holder: String(b?.holder || '').trim(),
        })
      );
    }
    if (typeof body?.payment_instructions === 'string') {
      patch.payment_instructions = body.payment_instructions.trim();
    }
    if (body?.clearQris) {
      patch.qris_image_url = '';
    } else if (body?.qrisDataUrl) {
      const { mime, ext, buffer } = parseImageDataUrl(String(body.qrisDataUrl));
      const filePath = `qris/qris-${Date.now()}.${ext}`;
      const { error: upErr } = await admin.storage
        .from('market-assets')
        .upload(filePath, buffer, { contentType: mime, upsert: true });
      if (upErr) throw upErr;
      const { data: pub } = admin.storage.from('market-assets').getPublicUrl(filePath);
      patch.qris_image_url = pub.publicUrl;
    }

    const { data, error } = await admin
      .from('store_settings')
      .update(patch)
      .eq('id', 1)
      .select('*')
      .single();

    if (error) throw error;

    // Keep product-level fee_per_item synchronized if flat fee updated
    if (typeof patch.fee_per_item === 'number') {
      await admin
        .from('products')
        .update({ fee_per_item: patch.fee_per_item })
        .gt('id', 0);
    }

    return NextResponse.json({ settings: data });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
