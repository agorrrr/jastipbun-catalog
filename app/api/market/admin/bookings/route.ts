import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../../lib/admin-auth';
import { getSqliteDb, isSqliteMode, mapBookingRow } from '../../../../lib/sqlite-db';
import { createSupabaseAdminClient } from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }

  try {
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const rows = db
        .prepare('SELECT * FROM bookings ORDER BY created_at DESC, id DESC')
        .all();
      const bookings = rows.map((r) => {
        const items = db
          .prepare('SELECT * FROM booking_items WHERE booking_id = ? ORDER BY id ASC')
          .all(Number(r.id));
        return mapBookingRow(r, items, true);
      });
      return NextResponse.json(
        { bookings },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    const admin = createSupabaseAdminClient();
    const { data: bookings, error } = await admin
      .from('bookings')
      .select('*, items:booking_items(*)')
      .order('created_at', { ascending: false });

    if (error) throw error;

    const hydrated = await Promise.all(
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
      { bookings: hydrated },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat daftar booking.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
