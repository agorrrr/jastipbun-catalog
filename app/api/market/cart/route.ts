import { NextResponse } from 'next/server';
import { parseStockReadyMap } from '../../../lib/market-types';
import {
  fetchSqliteCustomerCart,
  getSqliteCustomerSession,
  getSqliteDb,
  isSqliteMode,
  parseJsonSafe,
} from '../../../lib/sqlite-db';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function requireCustomerId(): Promise<{ customerId: string } | NextResponse> {
  if (isSqliteMode()) {
    const cust = getSqliteCustomerSession();
    if (!cust) {
      return NextResponse.json(
        { error: 'Silakan masuk / daftar akun terlebih dahulu.' },
        { status: 401 }
      );
    }
    return { customerId: cust.id };
  }
  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return NextResponse.json(
      { error: 'Silakan masuk / daftar akun terlebih dahulu.' },
      { status: 401 }
    );
  }
  return { customerId: data.user.id };
}

async function fetchCustomerCart(customerId: string) {
  if (isSqliteMode()) {
    return fetchSqliteCustomerCart(customerId);
  }
  const admin = createSupabaseAdminClient();
  const [{ data: items, error }, { data: settings }] = await Promise.all([
    admin
      .from('cart_items')
      .select(
        'id, customer_id, product_id, variant, size, note, qty, created_at, product:products(id, event_id, slug, name, category, description, original_price, sale_price, fee_per_item, image_url, variants, sizes, is_available, active, sort_order)'
      )
      .eq('customer_id', customerId)
      .order('id', { ascending: true }),
    admin
      .from('store_settings')
      .select('fee_per_item')
      .eq('id', 1)
      .maybeSingle(),
  ]);

  if (error) throw error;
  return {
    items: items || [],
    feePerItem: Number(settings?.fee_per_item ?? 15000),
  };
}

export async function GET() {
  try {
    const auth = await requireCustomerId();
    if (auth instanceof NextResponse) return auth;
    const data = await fetchCustomerCart(auth.customerId);
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat keranjang.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireCustomerId();
    if (auth instanceof NextResponse) return auth;

    const body = await req.json();
    const productId = Number(body?.productId);
    const variant = String(body?.variant || '').trim();
    const size = String(body?.size || '').trim();
    const note = String(body?.note || '').trim();
    const qty = Math.max(1, Math.min(50, Math.floor(Number(body?.qty) || 1)));

    if (!productId) {
      return NextResponse.json({ error: 'Produk tidak valid.' }, { status: 400 });
    }

    if (isSqliteMode()) {
      const db = getSqliteDb();
      const prod = db
        .prepare('SELECT id, active, is_available FROM products WHERE id = ?')
        .get(productId);
      if (!prod || !prod.active || !prod.is_available) {
        return NextResponse.json(
          { error: 'Produk sedang tidak tersedia.' },
          { status: 400 }
        );
      }
      const existing = db
        .prepare(
          `SELECT id, qty FROM cart_items
           WHERE customer_id = ? AND product_id = ? AND variant = ? AND size = ? AND note = ?`
        )
        .get(auth.customerId, productId, variant, size, note);
      if (existing) {
        const nextQty = Math.min(50, Number(existing.qty || 0) + qty);
        db.prepare('UPDATE cart_items SET qty = ? WHERE id = ?').run(nextQty, existing.id);
      } else {
        db.prepare(
          `INSERT INTO cart_items (customer_id, product_id, variant, size, note, qty)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(auth.customerId, productId, variant, size, note, qty);
      }
      return NextResponse.json(fetchSqliteCustomerCart(auth.customerId));
    }

    const admin = createSupabaseAdminClient();
    const { data: prod } = await admin
      .from('products')
      .select('id, active, is_available')
      .eq('id', productId)
      .maybeSingle();

    if (!prod || !prod.active || !prod.is_available) {
      return NextResponse.json(
        { error: 'Produk sedang tidak tersedia.' },
        { status: 400 }
      );
    }

    const { data: existing } = await admin
      .from('cart_items')
      .select('id, qty')
      .eq('customer_id', auth.customerId)
      .eq('product_id', productId)
      .eq('variant', variant)
      .eq('size', size)
      .eq('note', note)
      .maybeSingle();

    if (existing) {
      const nextQty = Math.min(50, existing.qty + qty);
      const { error: updErr } = await admin
        .from('cart_items')
        .update({ qty: nextQty })
        .eq('id', existing.id);
      if (updErr) throw updErr;
    } else {
      const { error: insErr } = await admin.from('cart_items').insert({
        customer_id: auth.customerId,
        product_id: productId,
        variant,
        size,
        note,
        qty,
      });
      if (insErr) throw insErr;
    }

    return NextResponse.json(await fetchCustomerCart(auth.customerId));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menambahkan ke keranjang.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const auth = await requireCustomerId();
    if (auth instanceof NextResponse) return auth;

    const body = await req.json();
    const id = Number(body?.id);
    if (!id) {
      return NextResponse.json({ error: 'ID item wajib diisi.' }, { status: 400 });
    }

    if (isSqliteMode()) {
      const db = getSqliteDb();
      const current = db
        .prepare(
          `SELECT c.id, c.product_id, c.variant, c.size, c.note, c.qty,
                  p.description, p.variants, p.sizes
           FROM cart_items c
           JOIN products p ON p.id = c.product_id
           WHERE c.id = ? AND c.customer_id = ?`
        )
        .get(id, auth.customerId);
      if (!current) {
        return NextResponse.json({ error: 'Item keranjang tidak ditemukan.' }, { status: 404 });
      }
      const hasQty = body?.qty !== undefined;
      const nextQty = hasQty ? Math.floor(Number(body.qty) || 0) : Math.max(1, Number(current.qty) || 1);
      if (hasQty && nextQty <= 0) {
        db.prepare('DELETE FROM cart_items WHERE id = ? AND customer_id = ?').run(id, auth.customerId);
        return NextResponse.json(fetchSqliteCustomerCart(auth.customerId));
      }
      const pVariants = parseJsonSafe<string[]>(current.variants, []);
      const pSizes = parseJsonSafe<string[]>(current.sizes, []);
      const stockMap = parseStockReadyMap(String(current.description || ''));
      const nextVariant = typeof body?.variant === 'string' ? body.variant.trim() : String(current.variant || '');
      if (pVariants.length > 0 && !pVariants.includes(nextVariant)) {
        return NextResponse.json({ error: 'Pilihan warna tidak tersedia untuk produk ini.' }, { status: 400 });
      }
      const allowed = nextVariant ? stockMap.get(nextVariant.toLowerCase()) : undefined;
      const validSizes = allowed && allowed.length > 0 ? allowed : pSizes;
      let nextSize = typeof body?.size === 'string' ? body.size.trim() : String(current.size || '');
      if (validSizes.length > 0 && !validSizes.includes(nextSize)) {
        if (typeof body?.size === 'string') {
          return NextResponse.json(
            { error: `Ukuran ${nextSize} tidak tersedia untuk warna ${nextVariant}.` },
            { status: 400 }
          );
        }
        nextSize = validSizes[0];
      }
      const boundedQty = Math.max(1, Math.min(50, nextQty));
      const changedSpec = nextVariant !== String(current.variant || '') || nextSize !== String(current.size || '');
      if (changedSpec) {
        const dup = db
          .prepare(
            `SELECT id, qty FROM cart_items
             WHERE customer_id = ? AND product_id = ? AND variant = ? AND size = ? AND note = ? AND id <> ?`
          )
          .get(auth.customerId, current.product_id, nextVariant, nextSize, String(current.note || ''), id);
        if (dup) {
          const mergedQty = Math.min(50, Number(dup.qty || 1) + boundedQty);
          db.prepare('UPDATE cart_items SET qty = ? WHERE id = ? AND customer_id = ?').run(mergedQty, dup.id, auth.customerId);
          db.prepare('DELETE FROM cart_items WHERE id = ? AND customer_id = ?').run(id, auth.customerId);
          return NextResponse.json(fetchSqliteCustomerCart(auth.customerId));
        }
      }
      db.prepare('UPDATE cart_items SET qty = ?, variant = ?, size = ? WHERE id = ? AND customer_id = ?').run(
        boundedQty,
        nextVariant,
        nextSize,
        id,
        auth.customerId
      );
      return NextResponse.json(fetchSqliteCustomerCart(auth.customerId));
    }

    const admin = createSupabaseAdminClient();
    const { data: current } = await admin
      .from('cart_items')
      .select(
        'id, product_id, variant, size, note, qty, product:products(id, description, variants, sizes)'
      )
      .eq('id', id)
      .eq('customer_id', auth.customerId)
      .maybeSingle();

    if (!current) {
      return NextResponse.json(
        { error: 'Item keranjang tidak ditemukan.' },
        { status: 404 }
      );
    }

    const hasQty = body?.qty !== undefined;
    const nextQty = hasQty
      ? Math.floor(Number(body.qty) || 0)
      : Math.max(1, Number(current.qty) || 1);

    if (hasQty && nextQty <= 0) {
      await admin
        .from('cart_items')
        .delete()
        .eq('id', id)
        .eq('customer_id', auth.customerId);
      return NextResponse.json(await fetchCustomerCart(auth.customerId));
    }

    const prod = Array.isArray(current.product) ? current.product[0] : current.product;
    const pVariants = Array.isArray(prod?.variants) ? (prod.variants as string[]) : [];
    const pSizes = Array.isArray(prod?.sizes) ? (prod.sizes as string[]) : [];
    const stockMap = parseStockReadyMap(String(prod?.description || ''));

    let nextVariant =
      typeof body?.variant === 'string' ? body.variant.trim() : current.variant || '';
    if (pVariants.length > 0 && !pVariants.includes(nextVariant)) {
      return NextResponse.json(
        { error: 'Pilihan warna tidak tersedia untuk produk ini.' },
        { status: 400 }
      );
    }

    const allowedForVariant = nextVariant
      ? stockMap.get(nextVariant.toLowerCase())
      : undefined;
    const validSizes =
      allowedForVariant && allowedForVariant.length > 0 ? allowedForVariant : pSizes;

    let nextSize =
      typeof body?.size === 'string' ? body.size.trim() : current.size || '';
    if (validSizes.length > 0 && !validSizes.includes(nextSize)) {
      if (typeof body?.size === 'string') {
        return NextResponse.json(
          { error: `Ukuran ${nextSize} tidak tersedia untuk warna ${nextVariant}.` },
          { status: 400 }
        );
      }
      nextSize = validSizes[0];
    }

    const boundedQty = Math.max(1, Math.min(50, nextQty));
    const changedSpec = nextVariant !== current.variant || nextSize !== current.size;

    if (changedSpec) {
      const { data: dup } = await admin
        .from('cart_items')
        .select('id, qty')
        .eq('customer_id', auth.customerId)
        .eq('product_id', current.product_id)
        .eq('variant', nextVariant)
        .eq('size', nextSize)
        .eq('note', current.note || '')
        .neq('id', id)
        .maybeSingle();

      if (dup) {
        const mergedQty = Math.min(50, (Number(dup.qty) || 1) + boundedQty);
        const { error: mergeErr } = await admin
          .from('cart_items')
          .update({ qty: mergedQty })
          .eq('id', dup.id)
          .eq('customer_id', auth.customerId);
        if (mergeErr) throw mergeErr;
        await admin
          .from('cart_items')
          .delete()
          .eq('id', id)
          .eq('customer_id', auth.customerId);
        return NextResponse.json(await fetchCustomerCart(auth.customerId));
      }
    }

    const { error: updErr } = await admin
      .from('cart_items')
      .update({ qty: boundedQty, variant: nextVariant, size: nextSize })
      .eq('id', id)
      .eq('customer_id', auth.customerId);
    if (updErr) throw updErr;

    return NextResponse.json(await fetchCustomerCart(auth.customerId));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memperbarui keranjang.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await requireCustomerId();
    if (auth instanceof NextResponse) return auth;

    const { searchParams } = new URL(req.url);
    const id = Number(searchParams.get('id'));
    if (isSqliteMode()) {
      const db = getSqliteDb();
      if (id) {
        db.prepare('DELETE FROM cart_items WHERE id = ? AND customer_id = ?').run(id, auth.customerId);
      } else {
        db.prepare('DELETE FROM cart_items WHERE customer_id = ?').run(auth.customerId);
      }
      return NextResponse.json(fetchSqliteCustomerCart(auth.customerId));
    }
    const admin = createSupabaseAdminClient();

    if (id) {
      await admin
        .from('cart_items')
        .delete()
        .eq('id', id)
        .eq('customer_id', auth.customerId);
    } else {
      await admin.from('cart_items').delete().eq('customer_id', auth.customerId);
    }

    return NextResponse.json(await fetchCustomerCart(auth.customerId));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menghapus keranjang.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
