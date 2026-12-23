import { NextResponse } from 'next/server';
import { CHECKOUT_ENABLED } from '../../../../../lib/market-types';
import {
  fetchSqliteBookingById,
  getSqliteCustomerSession,
  getSqliteDb,
  isSqliteMode,
  saveLocalUpload,
} from '../../../../../lib/sqlite-db';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../../../lib/supabase/server';
import { parseImageDataUrl } from '../../../../../lib/supabase/storage-helper';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  context: { params: { id: string } }
) {
  try {
    const bookingId = Number(context.params.id);
    if (!bookingId) {
      return NextResponse.json({ error: 'ID booking tidak valid.' }, { status: 400 });
    }

    if (isSqliteMode()) {
      const cust = getSqliteCustomerSession();
      if (!cust) {
        return NextResponse.json({ error: 'Silakan login dahulu.' }, { status: 401 });
      }
      const body = await req.json();
      const action = String(body?.action || 'pay');
      const db = getSqliteDb();
      const booking = db
        .prepare('SELECT * FROM bookings WHERE id = ? AND customer_id = ?')
        .get(bookingId, cust.id);
      if (!booking) {
        return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
      }
      if (action === 'cancel') {
        if (booking.status !== 'pending_confirmation') {
          return NextResponse.json(
            { error: 'Hanya booking yang belum dikonfirmasi yang bisa dibatalkan.' },
            { status: 400 }
          );
        }
        db.prepare("UPDATE bookings SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(bookingId);
        return NextResponse.json({ booking: fetchSqliteBookingById(bookingId) });
      }
      if (!CHECKOUT_ENABLED) {
        return NextResponse.json(
          { error: 'Fitur checkout/pembayaran sedang dinonaktifkan sementara (mode katalog).' },
          { status: 403 }
        );
      }
      if (!['approved_unpaid', 'payment_submitted'].includes(String(booking.status))) {
        return NextResponse.json(
          { error: 'Pembayaran baru dibuka setelah admin menyetujui ketersediaan barang.' },
          { status: 400 }
        );
      }
      const paymentMethod = body?.paymentMethod === 'qris' ? 'qris' : body?.paymentMethod === 'transfer' ? 'transfer' : '';
      const imageDataUrl = String(body?.imageDataUrl || '').trim();
      if (!paymentMethod || !imageDataUrl) {
        return NextResponse.json({ error: 'Pilih metode bayar dan upload foto bukti.' }, { status: 400 });
      }
      const { ext, buffer } = parseImageDataUrl(imageDataUrl);
      const filePath = saveLocalUpload('payment-proofs', `${cust.id}/booking-${bookingId}-${Date.now()}.${ext}`, buffer);
      db.prepare(
        `UPDATE bookings
         SET status = 'payment_submitted', payment_method = ?, payment_proof_path = ?,
             payment_submitted_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(paymentMethod, filePath, bookingId);
      return NextResponse.json({ booking: fetchSqliteBookingById(bookingId) });
    }

    const supabase = createSupabaseServerClient();
    const { data: authData, error: authErr } = await supabase.auth.getUser();
    if (authErr || !authData.user) {
      return NextResponse.json({ error: 'Silakan login dahulu.' }, { status: 401 });
    }

    const body = await req.json();
    const action = String(body?.action || 'pay');
    const admin = createSupabaseAdminClient();

    const { data: booking } = await admin
      .from('bookings')
      .select('*')
      .eq('id', bookingId)
      .eq('customer_id', authData.user.id)
      .maybeSingle();

    if (!booking) {
      return NextResponse.json(
        { error: 'Pesanan tidak ditemukan.' },
        { status: 404 }
      );
    }

    if (action === 'cancel') {
      if (booking.status !== 'pending_confirmation') {
        return NextResponse.json(
          { error: 'Hanya booking yang belum dikonfirmasi yang bisa dibatalkan.' },
          { status: 400 }
        );
      }
      const { data: updated, error: updErr } = await admin
        .from('bookings')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', bookingId)
        .select('*, items:booking_items(*)')
        .single();
      if (updErr) throw updErr;
      return NextResponse.json({ booking: updated });
    }

    if (!CHECKOUT_ENABLED) {
      return NextResponse.json(
        { error: 'Fitur checkout/pembayaran sedang dinonaktifkan sementara (mode katalog).' },
        { status: 403 }
      );
    }

    if (!['approved_unpaid', 'payment_submitted'].includes(booking.status)) {
      return NextResponse.json(
        { error: 'Pembayaran baru dibuka setelah admin menyetujui ketersediaan barang.' },
        { status: 400 }
      );
    }

    const paymentMethod = body?.paymentMethod === 'qris' ? 'qris' : body?.paymentMethod === 'transfer' ? 'transfer' : '';
    const imageDataUrl = String(body?.imageDataUrl || '').trim();
    if (!paymentMethod) {
      return NextResponse.json(
        { error: 'Pilih metode pembayaran QRIS atau Transfer.' },
        { status: 400 }
      );
    }
    if (!imageDataUrl) {
      return NextResponse.json(
        { error: 'Upload foto bukti transfer / QRIS terlebih dahulu.' },
        { status: 400 }
      );
    }

    const { mime, ext, buffer } = parseImageDataUrl(imageDataUrl);
    const filePath = `${authData.user.id}/booking-${bookingId}-${Date.now()}.${ext}`;

    const { error: upErr } = await admin.storage
      .from('payment-proofs')
      .upload(filePath, buffer, {
        contentType: mime,
        upsert: true,
      });

    if (upErr) throw upErr;

    const { data: updated, error: updErr } = await admin
      .from('bookings')
      .update({
        status: 'payment_submitted',
        payment_method: paymentMethod,
        payment_proof_path: filePath,
        payment_submitted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', bookingId)
      .select('*, items:booking_items(*)')
      .single();

    if (updErr) throw updErr;
    return NextResponse.json({ booking: updated });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal mengirim bukti pembayaran.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
