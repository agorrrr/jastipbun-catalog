import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../lib/admin-auth';
import { readOrdersDb } from '../../../lib/orders-store';
import { renderNotaPngBuffer } from '../../../lib/nota-image';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'Order id wajib diisi' }, { status: 400 });
  }

  const db = await readOrdersDb();
  const order = db.orders.find((o) => o.id === id);
  if (!order) {
    return NextResponse.json({ error: 'Order tidak ditemukan' }, { status: 404 });
  }

  const pngBuffer = await renderNotaPngBuffer(order, db.settings);
  const safeName = order.customerName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);

  return new Response(new Uint8Array(pngBuffer), {
    headers: {
      'Content-Type': 'image/png',
      'Content-Disposition': `inline; filename="nota-${safeName}.png"`,
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
