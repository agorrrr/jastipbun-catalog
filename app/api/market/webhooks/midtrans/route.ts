import { NextResponse } from 'next/server';
import {
  extractBookingCodeFromOrderId,
  getMidtransConfig,
  isMidtransPaidStatus,
  mapMidtransPaymentMethodLabel,
  verifyMidtransSignature,
} from '../../../../lib/midtrans';
import { getSqliteDb, isSqliteMode } from '../../../../lib/sqlite-db';
import { createSupabaseAdminClient } from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const cfg = getMidtransConfig();
    if (!cfg.enabled) {
      return NextResponse.json({ error: 'Midtrans tidak aktif.' }, { status: 400 });
    }

    const payload = (await req.json()) as {
      order_id?: string;
      status_code?: string;
      gross_amount?: string;
      signature_key?: string;
      transaction_status?: string;
      fraud_status?: string;
      payment_type?: string;
    };

    const orderId = String(payload.order_id || '');
    const statusCode = String(payload.status_code || '');
    const grossAmount = String(payload.gross_amount || '');
    const signatureKey = String(payload.signature_key || '');

    if (!orderId || !statusCode || !grossAmount || !signatureKey) {
      return NextResponse.json({ error: 'Payload webhook tidak lengkap.' }, { status: 400 });
    }

    const valid = verifyMidtransSignature({
      orderId,
      statusCode,
      grossAmount,
      signatureKey,
      serverKey: cfg.signatureKey,
    });

    if (!valid) {
      return NextResponse.json({ error: 'Signature Midtrans tidak valid.' }, { status: 403 });
    }

    const bookingCode = extractBookingCodeFromOrderId(orderId);
    const paid = isMidtransPaidStatus(payload.transaction_status, payload.fraud_status);
    const method = mapMidtransPaymentMethodLabel(payload.payment_type);

    if (isSqliteMode()) {
      const db = getSqliteDb();
      const booking = db
        .prepare('SELECT id, status FROM bookings WHERE booking_code = ?')
        .get(bookingCode);
      if (!booking) {
        return NextResponse.json({ ok: true, ignored: 'booking_not_found' });
      }
      if (paid && booking.status !== 'paid') {
        const note = `Lunas otomatis via Midtrans (${payload.payment_type || 'qris'} • ${orderId})`;
        db.prepare(
          `UPDATE bookings
           SET status = 'paid',
               payment_method = ?,
               admin_note = ?,
               paid_at = datetime('now'),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(method, note, Number(booking.id));
      }
      return NextResponse.json({ ok: true, bookingCode, paid });
    }

    const admin = createSupabaseAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('id, status')
      .eq('booking_code', bookingCode)
      .maybeSingle();

    if (!booking) {
      return NextResponse.json({ ok: true, ignored: 'booking_not_found' });
    }

    if (paid && booking.status !== 'paid') {
      const note = `Lunas otomatis via Midtrans (${payload.payment_type || 'qris'} • ${orderId})`;
      await admin
        .from('bookings')
        .update({
          status: 'paid',
          payment_method: method,
          admin_note: note,
          paid_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', booking.id);
    }

    return NextResponse.json({ ok: true, bookingCode, paid });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Webhook error';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
