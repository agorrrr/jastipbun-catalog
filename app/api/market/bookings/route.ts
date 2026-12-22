import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { CHECKOUT_ENABLED } from '../../../lib/market-types';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function generateBookingCode(): string {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(
    2,
    '0'
  )}${String(d.getDate()).padStart(2, '0')}`;
  const hex = randomBytes(2).toString('hex').toUpperCase();
  return `JBN-${ymd}-${hex}`;
}

export async function GET() {
  try {
    const supabase = createSupabaseServerClient();
    const { data: authData, error: authErr } = await supabase.auth.getUser();
    if (authErr || !authData.user) {
      return NextResponse.json(
        { error: 'Silakan login untuk melihat pesanan.' },
        { status: 401 }
      );
    }

    const admin = createSupabaseAdminClient();
    const [{ data: bookings, error: bErr }, { data: settings }] = await Promise.all([
      admin
        .from('bookings')
        .select('*, items:booking_items(*)')
        .eq('customer_id', authData.user.id)
        .order('created_at', { ascending: false }),
      admin
        .from('store_settings')
        .select('id, fee_per_item, qris_image_url, bank_accounts, payment_instructions')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    if (bErr) throw bErr;

    const withSignedUrls = await Promise.all(
      (bookings || []).map(async (b) => {
        let proofUrl = '';
        if (b.payment_proof_path) {
          const { data: signed } = await admin.storage
            .from('payment-proofs')
            .createSignedUrl(b.payment_proof_path, 3600);
          proofUrl = signed?.signedUrl || '';
        }
        return {
          ...b,
          payment_proof_url: proofUrl,
          items: Array.isArray(b.items)
            ? [...b.items].sort((x, y) => x.id - y.id)
            : [],
        };
      })
    );

    return NextResponse.json(
      { bookings: withSignedUrls, settings },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat pesanan.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!CHECKOUT_ENABLED) {
    return NextResponse.json(
      { error: 'Fitur checkout/booking sedang dinonaktifkan sementara (mode katalog).' },
      { status: 403 }
    );
  }
  try {
    const supabase = createSupabaseServerClient();
    const { data: authData, error: authErr } = await supabase.auth.getUser();
    if (authErr || !authData.user) {
      return NextResponse.json(
        { error: 'Silakan login untuk mengajukan booking.' },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const customerNote = String(body?.customerNote || '').trim();
    const userId = authData.user.id;
    const admin = createSupabaseAdminClient();

    const [{ data: customer }, { data: cartItems, error: cartErr }, { data: settings }] =
      await Promise.all([
        admin
          .from('customers')
          .select('id, full_name, email, phone_normalized')
          .eq('id', userId)
          .maybeSingle(),
        admin
          .from('cart_items')
          .select(
            'id, product_id, variant, size, note, qty, product:products(id, name, sale_price, image_url, active, is_available)'
          )
          .eq('customer_id', userId)
          .order('id', { ascending: true }),
        admin
          .from('store_settings')
          .select('fee_per_item')
          .eq('id', 1)
          .maybeSingle(),
      ]);

    if (cartErr) throw cartErr;
    if (!cartItems || cartItems.length === 0) {
      return NextResponse.json(
        { error: 'Keranjang kamu masih kosong.' },
        { status: 400 }
      );
    }

    const feePerItem = Number(settings?.fee_per_item ?? 15000);
    let subtotalGoods = 0;
    let totalFee = 0;

    const itemRows = cartItems.map((ci) => {
      const prod = Array.isArray(ci.product) ? ci.product[0] : ci.product;
      if (!prod || !prod.active || !prod.is_available) {
        throw new Error(
          `Produk "${prod?.name || ci.product_id}" sedang tidak tersedia, hapus dari keranjang dulu.`
        );
      }
      const qty = Math.max(1, Number(ci.qty) || 1);
      const unitPrice = Math.max(0, Number(prod.sale_price) || 0);
      subtotalGoods += unitPrice * qty;
      totalFee += feePerItem * qty;

      return {
        product_id: prod.id,
        product_name: prod.name,
        product_image_url: prod.image_url,
        variant: ci.variant || '',
        size: ci.size || '',
        note: ci.note || '',
        qty_requested: qty,
        qty_confirmed: qty,
        unit_price: unitPrice,
        fee_per_item: feePerItem,
        availability: 'pending',
      };
    });

    const custName =
      customer?.full_name ||
      String(authData.user.user_metadata?.full_name || 'Customer');
    const custEmail = customer?.email || authData.user.email || '';
    const custPhone =
      customer?.phone_normalized ||
      String(authData.user.app_metadata?.phone_normalized || '');

    const { data: booking, error: bookErr } = await admin
      .from('bookings')
      .insert({
        booking_code: generateBookingCode(),
        customer_id: userId,
        customer_name: custName,
        customer_phone: custPhone,
        customer_email: custEmail,
        status: 'pending_confirmation',
        fee_per_item: feePerItem,
        subtotal_goods: subtotalGoods,
        total_fee: totalFee,
        shipping_fee: 0,
        total_payable: subtotalGoods + totalFee,
        customer_note: customerNote,
      })
      .select('*')
      .single();

    if (bookErr || !booking) {
      throw bookErr || new Error('Gagal membuat booking.');
    }

    const { error: itemsErr } = await admin
      .from('booking_items')
      .insert(itemRows.map((row) => ({ ...row, booking_id: booking.id })));

    if (itemsErr) {
      await admin.from('bookings').delete().eq('id', booking.id);
      throw itemsErr;
    }

    await admin.from('cart_items').delete().eq('customer_id', userId);

    const { data: fullBooking } = await admin
      .from('bookings')
      .select('*, items:booking_items(*)')
      .eq('id', booking.id)
      .single();

    return NextResponse.json({ booking: fullBooking }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal membuat booking.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
