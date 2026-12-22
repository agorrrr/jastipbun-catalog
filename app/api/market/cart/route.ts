import { NextResponse } from 'next/server';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function requireCustomerId(): Promise<{ customerId: string } | NextResponse> {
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
  const admin = createSupabaseAdminClient();
  const [{ data: items, error }, { data: settings }] = await Promise.all([
    admin
      .from('cart_items')
      .select(
        'id, customer_id, product_id, variant, size, note, qty, created_at, product:products(id, event_id, slug, name, category, original_price, sale_price, fee_per_item, image_url, variants, sizes, is_available, active, sort_order)'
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
    const qty = Math.floor(Number(body?.qty) || 0);
    if (!id) {
      return NextResponse.json({ error: 'ID item wajib diisi.' }, { status: 400 });
    }

    const admin = createSupabaseAdminClient();
    if (qty <= 0) {
      await admin
        .from('cart_items')
        .delete()
        .eq('id', id)
        .eq('customer_id', auth.customerId);
    } else {
      await admin
        .from('cart_items')
        .update({ qty: Math.min(50, qty) })
        .eq('id', id)
        .eq('customer_id', auth.customerId);
    }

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
