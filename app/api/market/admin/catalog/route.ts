import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../../lib/admin-auth';
import { slugifyText } from '../../../../lib/market-types';
import melstoreSeed from '../../../../lib/melstore-seed.json';
import {
  getSqliteDb,
  isSqliteMode,
  mapEventRow,
  mapProductRow,
  mapSettingsRow,
  saveLocalUpload,
  seedMelstoreSqlite,
} from '../../../../lib/sqlite-db';
import { createSupabaseAdminClient } from '../../../../lib/supabase/server';
import { parseImageDataUrl } from '../../../../lib/supabase/storage-helper';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function requireAdmin() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  return null;
}

export async function GET() {
  const denied = requireAdmin();
  if (denied) return denied;

  try {
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const events = db.prepare('SELECT * FROM events ORDER BY sort_order ASC, id ASC').all().map(mapEventRow);
      const products = db.prepare('SELECT * FROM products ORDER BY sort_order ASC, id ASC').all().map(mapProductRow);
      const settings = mapSettingsRow(db.prepare('SELECT * FROM store_settings WHERE id = 1').get());
      return NextResponse.json(
        { events, products, settings },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    const admin = createSupabaseAdminClient();
    const [{ data: events, error: evErr }, { data: products, error: prodErr }, { data: settings }] =
      await Promise.all([
        admin
          .from('events')
          .select('*')
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true }),
        admin
          .from('products')
          .select('*')
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true }),
        admin.from('store_settings').select('*').eq('id', 1).maybeSingle(),
      ]);

    if (evErr) throw evErr;
    if (prodErr) throw prodErr;

    return NextResponse.json(
      { events: events || [], products: products || [], settings },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat katalog admin.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = requireAdmin();
  if (denied) return denied;

  try {
    const body = await req.json();
    const { action, payload } = body || {};

    if (isSqliteMode()) {
      const db = getSqliteDb();
      if (action === 'create_event') {
        const name = String(payload?.name || '').trim();
        if (!name) return NextResponse.json({ error: 'Nama event wajib diisi.' }, { status: 400 });
        const slug = slugifyText(payload?.slug || name) || `event-${Date.now()}`;
        const ins = db
          .prepare('INSERT INTO events (slug, name, description, active, sort_order) VALUES (?, ?, ?, ?, ?)')
          .run(slug, name, String(payload?.description || '').trim(), payload?.active !== false ? 1 : 0, Number(payload?.sort_order) || 10);
        const row = db.prepare('SELECT * FROM events WHERE id = ?').get(ins.lastInsertRowid);
        return NextResponse.json({ event: row ? mapEventRow(row) : null });
      }
      if (action === 'update_event') {
        const id = Number(payload?.id);
        if (!id) return NextResponse.json({ error: 'ID event tidak valid.' }, { status: 400 });
        const cur = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
        if (!cur) return NextResponse.json({ error: 'Event tidak ditemukan.' }, { status: 404 });
        const name = typeof payload.name === 'string' ? payload.name.trim() : String(cur.name);
        const desc = typeof payload.description === 'string' ? payload.description.trim() : String(cur.description);
        const active = typeof payload.active === 'boolean' ? (payload.active ? 1 : 0) : Number(cur.active);
        db.prepare('UPDATE events SET name = ?, description = ?, active = ? WHERE id = ?').run(name, desc, active, id);
        return NextResponse.json({ event: mapEventRow(db.prepare('SELECT * FROM events WHERE id = ?').get(id)!) });
      }
      if (action === 'delete_event') {
        const id = Number(payload?.id);
        if (!id) return NextResponse.json({ error: 'ID event tidak valid.' }, { status: 400 });
        db.prepare('DELETE FROM events WHERE id = ?').run(id);
        return NextResponse.json({ ok: true });
      }
      if (action === 'create_product' || action === 'update_product') {
        const name = String(payload?.name || '').trim();
        if (!name) return NextResponse.json({ error: 'Nama barang wajib diisi.' }, { status: 400 });
        let imageUrl = String(payload?.image_url || '').trim();
        if (payload?.imageDataUrl) {
          const { ext, buffer } = parseImageDataUrl(String(payload.imageDataUrl));
          const slugPart = slugifyText(name) || 'produk';
          imageUrl = saveLocalUpload('market-assets', `products/${slugPart}-${Date.now()}.${ext}`, buffer);
        }
        const variantsJson = JSON.stringify(Array.isArray(payload?.variants) ? payload.variants : []);
        const sizesJson = JSON.stringify(Array.isArray(payload?.sizes) ? payload.sizes : []);
        if (action === 'create_product') {
          const slug = slugifyText(payload?.slug || `${name}-${Date.now().toString().slice(-4)}`) || `prod-${Date.now()}`;
          const ins = db
            .prepare(
              `INSERT INTO products (event_id, slug, name, category, description, original_price, sale_price, fee_per_item, image_url, variants, sizes, is_available, active, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              Number(payload?.event_id),
              slug,
              name,
              String(payload?.category || 'Shoes Series').trim(),
              String(payload?.description || '').trim(),
              Math.max(0, Number(payload?.original_price) || 0),
              Math.max(0, Number(payload?.sale_price) || 0),
              Math.max(0, Number(payload?.fee_per_item) || 15000),
              imageUrl,
              variantsJson,
              sizesJson,
              payload?.is_available !== false ? 1 : 0,
              payload?.active !== false ? 1 : 0,
              Number(payload?.sort_order) || 100
            );
          return NextResponse.json({ product: mapProductRow(db.prepare('SELECT * FROM products WHERE id = ?').get(ins.lastInsertRowid)!) });
        }
        const id = Number(payload?.id);
        if (!id) return NextResponse.json({ error: 'ID produk tidak valid.' }, { status: 400 });
        db.prepare(
          `UPDATE products SET event_id = ?, name = ?, category = ?, description = ?, original_price = ?, sale_price = ?, fee_per_item = ?, image_url = ?, variants = ?, sizes = ?, is_available = ?, active = ?, sort_order = ?
           WHERE id = ?`
        ).run(
          Number(payload?.event_id),
          name,
          String(payload?.category || 'Shoes Series').trim(),
          String(payload?.description || '').trim(),
          Math.max(0, Number(payload?.original_price) || 0),
          Math.max(0, Number(payload?.sale_price) || 0),
          Math.max(0, Number(payload?.fee_per_item) || 15000),
          imageUrl,
          variantsJson,
          sizesJson,
          payload?.is_available !== false ? 1 : 0,
          payload?.active !== false ? 1 : 0,
          Number(payload?.sort_order) || 100,
          id
        );
        return NextResponse.json({ product: mapProductRow(db.prepare('SELECT * FROM products WHERE id = ?').get(id)!) });
      }
      if (action === 'delete_product') {
        const id = Number(payload?.id);
        if (!id) return NextResponse.json({ error: 'ID produk tidak valid.' }, { status: 400 });
        db.prepare('DELETE FROM products WHERE id = ?').run(id);
        return NextResponse.json({ ok: true });
      }
      if (action === 'seed_melstore') {
        const seeded = seedMelstoreSqlite(db);
        return NextResponse.json({ ok: true, count: seeded.count, event: seeded.event });
      }
      return NextResponse.json({ error: 'Action tidak dikenal.' }, { status: 400 });
    }

    const admin = createSupabaseAdminClient();

    if (action === 'create_event') {
      const name = String(payload?.name || '').trim();
      if (!name) {
        return NextResponse.json({ error: 'Nama event wajib diisi.' }, { status: 400 });
      }
      const slug = slugifyText(payload?.slug || name) || `event-${Date.now()}`;
      const { data, error } = await admin
        .from('events')
        .insert({
          slug,
          name,
          description: String(payload?.description || '').trim(),
          active: payload?.active !== false,
          sort_order: Number(payload?.sort_order) || 10,
        })
        .select('*')
        .single();
      if (error) throw error;
      return NextResponse.json({ event: data });
    }

    if (action === 'update_event') {
      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID event tidak valid.' }, { status: 400 });
      const patch: Record<string, unknown> = {};
      if (typeof payload.name === 'string') patch.name = payload.name.trim();
      if (typeof payload.description === 'string') patch.description = payload.description.trim();
      if (typeof payload.active === 'boolean') patch.active = payload.active;
      const { data, error } = await admin
        .from('events')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw error;
      return NextResponse.json({ event: data });
    }

    if (action === 'delete_event') {
      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID event tidak valid.' }, { status: 400 });
      const { error } = await admin.from('events').delete().eq('id', id);
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'create_product' || action === 'update_product') {
      const name = String(payload?.name || '').trim();
      if (!name) {
        return NextResponse.json({ error: 'Nama barang wajib diisi.' }, { status: 400 });
      }

      let imageUrl = String(payload?.image_url || '').trim();
      if (payload?.imageDataUrl) {
        const { mime, ext, buffer } = parseImageDataUrl(String(payload.imageDataUrl));
        const slugPart = slugifyText(name) || 'produk';
        const filePath = `products/${slugPart}-${Date.now()}.${ext}`;
        const { error: upErr } = await admin.storage
          .from('market-assets')
          .upload(filePath, buffer, { contentType: mime, upsert: true });
        if (upErr) throw upErr;
        const { data: pub } = admin.storage.from('market-assets').getPublicUrl(filePath);
        imageUrl = pub.publicUrl;
      }

      const row = {
        event_id: Number(payload?.event_id),
        name,
        category: String(payload?.category || 'Shoes Series').trim(),
        description: String(payload?.description || '').trim(),
        original_price: Math.max(0, Number(payload?.original_price) || 0),
        sale_price: Math.max(0, Number(payload?.sale_price) || 0),
        fee_per_item: Math.max(0, Number(payload?.fee_per_item) || 15000),
        image_url: imageUrl,
        variants: Array.isArray(payload?.variants) ? payload.variants : [],
        sizes: Array.isArray(payload?.sizes) ? payload.sizes : [],
        is_available: payload?.is_available !== false,
        active: payload?.active !== false,
        sort_order: Number(payload?.sort_order) || 100,
      };

      if (action === 'create_product') {
        const slug =
          slugifyText(payload?.slug || `${name}-${Date.now().toString().slice(-4)}`) ||
          `prod-${Date.now()}`;
        const { data, error } = await admin
          .from('products')
          .insert({ ...row, slug })
          .select('*')
          .single();
        if (error) throw error;
        return NextResponse.json({ product: data });
      }

      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID produk tidak valid.' }, { status: 400 });
      const { data, error } = await admin
        .from('products')
        .update(row)
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw error;
      return NextResponse.json({ product: data });
    }

    if (action === 'delete_product') {
      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID produk tidak valid.' }, { status: 400 });
      const { error } = await admin.from('products').delete().eq('id', id);
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'seed_melstore') {
      const { data: ev, error: evErr } = await admin
        .from('events')
        .upsert(
          {
            slug: 'melstore-end-year-sale',
            name: 'Melstore End Year Sale',
            description:
              'Katalog End Year Sale Melstore (Shoes Series & Bag Series). Harga barang + Fee Jastip Rp 15.000/item.',
            active: true,
            sort_order: 1,
          },
          { onConflict: 'slug' }
        )
        .select('*')
        .single();
      if (evErr || !ev) throw evErr;

      const rows = melstoreSeed.map((p, idx) => ({
        event_id: ev.id,
        slug: p.slug,
        name: p.name,
        category: p.category,
        description: `${
          'stockSummary' in p && p.stockSummary ? `${p.stockSummary} ` : ''
        }Melstore ${p.category} - End Year Sale 2026 (Halaman ${p.pageNumber}). Fee jastip flat Rp 15.000/item.`,
        original_price: p.originalPrice,
        sale_price: p.salePrice,
        fee_per_item: 15000,
        image_url: p.imageUrl,
        variants: p.variants,
        sizes: p.sizes,
        is_available: true,
        active: true,
        sort_order: idx + 1,
      }));

      const { error: prodErr } = await admin
        .from('products')
        .upsert(rows, { onConflict: 'event_id,slug' });
      if (prodErr) throw prodErr;

      return NextResponse.json({ ok: true, count: rows.length, event: ev });
    }

    return NextResponse.json({ error: 'Action tidak dikenal.' }, { status: 400 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan data katalog.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
