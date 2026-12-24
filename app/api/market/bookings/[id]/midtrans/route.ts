import { NextResponse } from 'next/server';
import { CHECKOUT_ENABLED } from '../../../../../lib/market-types';
import {
  buildMidtransOrderId,
  createMidtransSnapTransaction,
  fetchMidtransTransactionStatus,
  getMidtransConfig,
  isMidtransPaidStatus,
  mapMidtransPaymentMethodLabel,
} from '../../../../../lib/midtrans';
import {
  fetchSqliteBookingById,
  getSqliteCustomerSession,
  getSqliteDb,
  isSqliteMode,
} from '../../../../../lib/sqlite-db';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../../../lib/supabase/server';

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

    if (!CHECKOUT_ENABLED) {
      return NextResponse.json(
        { error: 'Fitur checkout/pembayaran sedang dinonaktifkan.' },
        { status: 403 }
      );
    }

    const cfg = getMidtransConfig();
    if (!cfg.enabled) {
      return NextResponse.json(
        {
          error:
            'Midtrans belum aktif. Tambahkan MIDTRANS_SERVER_KEY dan NEXT_PUBLIC_MIDTRANS_CLIENT_KEY di .env.local.',
        },
        { status: 400 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'create');
    const providedOrderId = String(body?.orderId || '').trim();

    if (isSqliteMode()) {
      const cust = getSqliteCustomerSession();
      if (!cust) {
        return NextResponse.json({ error: 'Silakan login dahulu.' }, { status: 401 });
      }
      const db = getSqliteDb();
      const booking = db
        .prepare('SELECT * FROM bookings WHERE id = ? AND customer_id = ?')
        .get(bookingId, cust.id);
      if (!booking) {
        return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
      }

      if (action === 'sync' && providedOrderId) {
        const statusData = await fetchMidtransTransactionStatus(providedOrderId);
        if (
          isMidtransPaidStatus(
            statusData.transaction_status,
            statusData.fraud_status
          )
        ) {
          const method = mapMidtransPaymentMethodLabel(statusData.payment_type);
          const note = `Lunas otomatis via Midtrans (${statusData.payment_type || 'qris'} • ${providedOrderId})`;
          db.prepare(
            `UPDATE bookings
             SET status = 'paid',
                 payment_method = ?,
                 admin_note = ?,
                 paid_at = datetime('now'),
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(method, note, bookingId);
        }
        return NextResponse.json({
          status: statusData.transaction_status,
          paid: isMidtransPaidStatus(
            statusData.transaction_status,
            statusData.fraud_status
          ),
          booking: fetchSqliteBookingById(bookingId),
        });
      }

      if (!['approved_unpaid', 'payment_submitted'].includes(String(booking.status))) {
        return NextResponse.json(
          { error: 'Pembayaran baru dibuka setelah admin menyetujui barang.' },
          { status: 400 }
        );
      }

      const orderId = buildMidtransOrderId(String(booking.booking_code));
      const snap = await createMidtransSnapTransaction({
        orderId,
        grossAmount: Number(booking.total_payable),
        customerName: String(booking.customer_name || ''),
        customerEmail: String(booking.customer_email || ''),
        customerPhone: String(booking.customer_phone || ''),
        itemName: `Jastipbunn ${booking.booking_code}`,
      });

      return NextResponse.json({
        token: snap.token,
        redirectUrl: snap.redirect_url,
        orderId,
        clientKey: cfg.clientKey,
        snapJsUrl: cfg.snapJsUrl,
        isProduction: cfg.isProduction,
      });
    }

    const supabase = createSupabaseServerClient();
    const { data: authData, error: authErr } = await supabase.auth.getUser();
    if (authErr || !authData.user) {
      return NextResponse.json({ error: 'Silakan login dahulu.' }, { status: 401 });
    }

    const admin = createSupabaseAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('*')
      .eq('id', bookingId)
      .eq('customer_id', authData.user.id)
      .maybeSingle();

    if (!booking) {
      return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
    }

    if (action === 'sync' && providedOrderId) {
      const statusData = await fetchMidtransTransactionStatus(providedOrderId);
      const paid = isMidtransPaidStatus(
        statusData.transaction_status,
        statusData.fraud_status
      );
      let updatedBooking = booking;
      if (paid) {
        const method = mapMidtransPaymentMethodLabel(statusData.payment_type);
        const note = `Lunas otomatis via Midtrans (${statusData.payment_type || 'qris'} • ${providedOrderId})`;
        const { data: upd } = await admin
          .from('bookings')
          .update({
            status: 'paid',
            payment_method: method,
            admin_note: note,
            paid_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', bookingId)
          .select('*, items:booking_items(*)')
          .single();
        if (upd) updatedBooking = upd;
      }
      return NextResponse.json({
        status: statusData.transaction_status,
        paid,
        booking: updatedBooking,
      });
    }

    if (!['approved_unpaid', 'payment_submitted'].includes(booking.status)) {
      return NextResponse.json(
        { error: 'Pembayaran baru dibuka setelah admin menyetujui barang.' },
        { status: 400 }
      );
    }

    const orderId = buildMidtransOrderId(booking.booking_code);
    const snap = await createMidtransSnapTransaction({
      orderId,
      grossAmount: Number(booking.total_payable),
      customerName: booking.customer_name || '',
      customerEmail: booking.customer_email || '',
      customerPhone: booking.customer_phone || '',
      itemName: `Jastipbunn ${booking.booking_code}`,
    });

    return NextResponse.json({
      token: snap.token,
      redirectUrl: snap.redirect_url,
      orderId,
      clientKey: cfg.clientKey,
      snapJsUrl: cfg.snapJsUrl,
      isProduction: cfg.isProduction,
    });
  } catch (err: unknown) {
    const msg =
      err instanceof Error ? err.message : 'Gagal membuat pembayaran Midtrans.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
