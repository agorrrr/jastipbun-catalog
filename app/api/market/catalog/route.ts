import { NextResponse } from 'next/server';
import { createSupabasePublicClient } from '../../../lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = createSupabasePublicClient();

    const [{ data: events, error: evErr }, { data: products, error: prodErr }, { data: settings }] =
      await Promise.all([
        supabase
          .from('events')
          .select('id, slug, name, description, active, sort_order')
          .eq('active', true)
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true }),
        supabase
          .from('products')
          .select(
            'id, event_id, slug, name, category, description, original_price, sale_price, fee_per_item, image_url, variants, sizes, is_available, active, sort_order'
          )
          .eq('active', true)
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true }),
        supabase
          .from('store_settings')
          .select('id, fee_per_item, qris_image_url, bank_accounts, payment_instructions')
          .eq('id', 1)
          .maybeSingle(),
      ]);

    if (evErr) throw evErr;
    if (prodErr) throw prodErr;

    const activeIds = new Set((events || []).map((e) => e.id));
    const visibleProducts = (products || []).filter((p) => activeIds.has(p.event_id));

    return NextResponse.json(
      {
        events: events || [],
        products: visibleProducts,
        settings: settings || {
          id: 1,
          fee_per_item: 15000,
          qris_image_url: '',
          bank_accounts: [],
          payment_instructions: '',
        },
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat katalog.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
