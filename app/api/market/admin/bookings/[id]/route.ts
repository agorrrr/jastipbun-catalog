import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../../../lib/admin-auth';
import { formatRupiah } from '../../../../../lib/orders-parser';
import { createSupabaseAdminClient } from '../../../../../lib/supabase/server';
import { dispatchWaMessage } from '../../../../../lib/wa-dispatch';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function PATCH(
  req: Request,
  context: { params: { id: string } }
) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }

  try {
    const bookingId = Number(context.params.id);
    if (!bookingId) {
      return NextResponse.json({ error: 'ID booking tidak valid.' }, { status: 400 });
    }

    const body = await req.json();
    const action = String(body?.action || 'confirm');
    const admin = createSupabaseAdminClient();

    const { data: booking, error: fetchErr } = await admin
      .from('bookings')
      .select('*, items:booking_items(*)')
      .eq('id', bookingId)
      .maybeSingle();

    if (fetchErr || !booking) {
      return NextResponse.json({ error: 'Booking tidak ditemukan.' }, { status: 404 });
    }

    if (action === 'mark_paid') {
      const adminNote =
        typeof body?.adminNote === 'string' ? body.adminNote.trim() : booking.admin_note;
      const { data: updated, error: updErr } = await admin
        .from('bookings')
        .update({
          status: 'paid',
          admin_note: adminNote,
          paid_at: booking.paid_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', bookingId)
        .select('*, items:booking_items(*)')
        .single();
      if (updErr) throw updErr;

      let waSent = false;
      let waError = '';
      if (body?.notifyWa && updated.customer_phone) {
        try {
          const text = [
            `Halo Kak *${updated.customer_name}*,`,
            `Pembayaran pesanan *${updated.booking_code}* sebesar *${formatRupiah(
              updated.total_payable
            )}* sudah kami terima (LUNAS).`,
            'Pesanan sedang kami proses ya Kak. Terima kasih sudah belanja di *Jastipbun* (@jastipbunn_).',
          ].join('\n');
          await dispatchWaMessage({
            customerName: updated.customer_name,
            phone: updated.customer_phone,
            text,
          });
          waSent = true;
        } catch (err: unknown) {
          waError = err instanceof Error ? err.message : 'Gagal kirim notif WA';
        }
      }

      return NextResponse.json({ booking: updated, waSent, waError });
    }

    if (action === 'request_reupload') {
      const adminNote = String(body?.adminNote || '').trim() || 'Mohon upload ulang bukti pembayaran yang jelas.';
      const { data: updated, error: updErr } = await admin
        .from('bookings')
        .update({
          status: 'approved_unpaid',
          admin_note: adminNote,
          updated_at: new Date().toISOString(),
        })
        .eq('id', bookingId)
        .select('*, items:booking_items(*)')
        .single();
      if (updErr) throw updErr;
      return NextResponse.json({ booking: updated });
    }

    // Default: confirm item availability & approve payment
    const itemUpdates = Array.isArray(body?.items) ? body.items : [];
    const itemMap = new Map<number, { availability: 'available' | 'empty'; qty_confirmed: number }>();
    for (const row of itemUpdates) {
      const itemId = Number(row?.id);
      if (!itemId) continue;
      itemMap.set(itemId, {
        availability: row?.availability === 'empty' ? 'empty' : 'available',
        qty_confirmed: Math.max(0, Math.floor(Number(row?.qty_confirmed) || 0)),
      });
    }

    const existingItems = Array.isArray(booking.items) ? booking.items : [];
    let subtotalGoods = 0;
    let totalFee = 0;
    let availableCount = 0;

    for (const item of existingItems) {
      const patch = itemMap.get(item.id);
      const nextAvailability = patch
        ? patch.availability
        : item.availability === 'empty'
        ? 'empty'
        : 'available';
      const nextQty =
        nextAvailability === 'empty'
          ? 0
          : patch
          ? Math.min(item.qty_requested, Math.max(1, patch.qty_confirmed || item.qty_requested))
          : item.qty_confirmed || item.qty_requested;

      if (nextAvailability === 'available' && nextQty > 0) {
        availableCount += 1;
        subtotalGoods += Number(item.unit_price) * nextQty;
        totalFee += Number(item.fee_per_item) * nextQty;
      }

      const { error: iErr } = await admin
        .from('booking_items')
        .update({
          availability: nextAvailability,
          qty_confirmed: nextQty,
        })
        .eq('id', item.id)
        .eq('booking_id', bookingId);
      if (iErr) throw iErr;
    }

    const shippingFee = Math.max(
      0,
      Number(body?.shippingFee ?? booking.shipping_fee) || 0
    );
    const adminNote =
      typeof body?.adminNote === 'string' ? body.adminNote.trim() : booking.admin_note;
    const totalPayable = subtotalGoods + totalFee + shippingFee;
    const nextStatus =
      availableCount === 0
        ? 'rejected_empty'
        : booking.status === 'paid'
        ? 'paid'
        : 'approved_unpaid';

    const { data: updated, error: updErr } = await admin
      .from('bookings')
      .update({
        status: nextStatus,
        subtotal_goods: subtotalGoods,
        total_fee: totalFee,
        shipping_fee: shippingFee,
        total_payable: totalPayable,
        admin_note: adminNote,
        approved_at:
          nextStatus === 'approved_unpaid'
            ? booking.approved_at || new Date().toISOString()
            : booking.approved_at,
        updated_at: new Date().toISOString(),
      })
      .eq('id', bookingId)
      .select('*, items:booking_items(*)')
      .single();

    if (updErr) throw updErr;

    let waSent = false;
    let waError = '';
    if (body?.notifyWa && updated.customer_phone) {
      try {
        const itemsSorted = Array.isArray(updated.items)
          ? [...updated.items].sort((x, y) => x.id - y.id)
          : [];
        const lines: string[] = [
          `Halo Kak *${updated.customer_name}*,`,
          nextStatus === 'rejected_empty'
            ? `Maaf Kak, pesanan *${updated.booking_code}* sedang *KOSONG / HABIS* semua.`
            : `Pesanan *${updated.booking_code}* di *Jastipbun* sudah dikonfirmasi stoknya & siap checkout bayar:`,
          '',
        ];
        itemsSorted.forEach((it, idx) => {
          const spec = [it.variant, it.size].filter(Boolean).join(' / ');
          if (it.availability === 'empty') {
            lines.push(`${idx + 1}. ${it.product_name} (${spec}) -> *KOSONG*`);
          } else {
            const sub = (Number(it.unit_price) + Number(it.fee_per_item)) * Number(it.qty_confirmed);
            lines.push(
              `${idx + 1}. ${it.product_name}${spec ? ` (${spec})` : ''} ${it.qty_confirmed}x -> *Tersedia* (${formatRupiah(sub)})`
            );
          }
        });
        if (nextStatus !== 'rejected_empty') {
          lines.push('');
          if (shippingFee > 0) {
            lines.push(`Ongkir : ${formatRupiah(shippingFee)}`);
          }
          lines.push(
            `*Total Bayar${shippingFee === 0 ? ' (Diluar Ongkir)' : ''} : ${formatRupiah(totalPayable)}*`
          );
          lines.push('');
          lines.push(
            'Silakan buka menu *Pesanan Saya* di https://jastipbun-catalog.vercel.app/akun untuk memilih QRIS / Transfer dan upload bukti bayar.'
          );
        }
        if (adminNote) {
          lines.push(`Catatan Admin: ${adminNote}`);
        }
        await dispatchWaMessage({
          customerName: updated.customer_name,
          phone: updated.customer_phone,
          text: lines.join('\n'),
        });
        waSent = true;
      } catch (err: unknown) {
        waError = err instanceof Error ? err.message : 'Gagal kirim notif WA';
      }
    }

    return NextResponse.json({ booking: updated, waSent, waError });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses booking.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
