import { NextResponse } from 'next/server';
import { cleanInvisibleText, normalizePhone } from '../../../lib/orders-parser';
import { readOrdersDb, syncOrdersFromSpreadsheet } from '../../../lib/orders-store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export interface PublicOrderSummary {
  id: string;
  customerName: string;
  items: Array<{ id: string; name: string; qty: number }>;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawQuery = cleanInvisibleText(searchParams.get('q') || '');

  let db = await readOrdersDb();
  const isStale =
    !db.lastSyncAt || Date.now() - Date.parse(db.lastSyncAt) >= 60_000;
  if (db.settings.autoSyncEnabled && isStale) {
    await syncOrdersFromSpreadsheet();
    db = await readOrdersDb();
  }

  const qLower = rawQuery.toLowerCase();
  const qDigits = rawQuery.replace(/\D/g, '');
  const qPhoneNorm = normalizePhone(rawQuery);

  // Latest submissions first; strip all private fields (phone, price, fee, dp, notes)
  const matched = [...db.orders]
    .reverse()
    .filter((o) => {
      if (!rawQuery) return true;
      if (o.customerName.toLowerCase().includes(qLower)) return true;
      if (qDigits.length >= 4) {
        const rawDigits = (o.phoneRaw || '').replace(/\D/g, '');
        if (
          rawDigits.includes(qDigits) ||
          o.phoneNormalized.includes(qDigits) ||
          (qPhoneNorm && o.phoneNormalized.includes(qPhoneNorm))
        ) {
          return true;
        }
      }
      return false;
    })
    .map<PublicOrderSummary>((o) => ({
      id: o.id,
      customerName: o.customerName,
      items: o.items.map((it) => ({
        id: it.id,
        name: it.name,
        qty: Number(it.qty) || 1,
      })),
    }));

  return NextResponse.json(
    {
      orders: matched,
      totalAll: db.orders.length,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
