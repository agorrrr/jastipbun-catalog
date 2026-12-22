import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../lib/admin-auth';
import {
  applyFeeToPendingOrders,
  deleteOrderRecord,
  ensureAutoSyncStarted,
  markOrdersPrinted,
  readOrdersDb,
  syncOrdersFromSpreadsheet,
  updateOrderRecord,
  updateOrderSettings,
} from '../../lib/orders-store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  ensureAutoSyncStarted();

  const { searchParams } = new URL(req.url);
  const forceSync = searchParams.get('sync') === '1';
  const db = await readOrdersDb();

  const isStale =
    !db.lastSyncAt || Date.now() - Date.parse(db.lastSyncAt) >= 60_000;

  if (forceSync || (db.settings.autoSyncEnabled && isStale)) {
    await syncOrdersFromSpreadsheet();
  }

  return NextResponse.json(
    {
      db: await readOrdersDb(),
      isVercel: Boolean(process.env.VERCEL),
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}

export async function POST(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  ensureAutoSyncStarted();

  try {
    const body = await req.json();
    const { action, payload } = body || {};

    if (action === 'sync_now') {
      const result = await syncOrdersFromSpreadsheet();
      return NextResponse.json({
        success: !result.error,
        result,
        db: await readOrdersDb(),
      });
    }

    if (action === 'update_order') {
      const { id, ...patch } = payload || {};
      if (!id) {
        return NextResponse.json({ error: 'Order id wajib diisi' }, { status: 400 });
      }
      const order = await updateOrderRecord(id, patch);
      if (!order) {
        return NextResponse.json({ error: 'Order tidak ditemukan' }, { status: 404 });
      }
      return NextResponse.json({ success: true, order, db: await readOrdersDb() });
    }

    if (action === 'update_settings') {
      const prevUrl = (await readOrdersDb()).settings.sheetUrl;
      const settings = await updateOrderSettings(payload || {});
      if (payload?.sheetUrl && payload.sheetUrl !== prevUrl) {
        await syncOrdersFromSpreadsheet();
      }
      return NextResponse.json({ success: true, settings, db: await readOrdersDb() });
    }

    if (action === 'apply_default_fee') {
      const fee = Math.max(0, Number(payload?.fee) || 0);
      await updateOrderSettings({ defaultFeePerItem: fee });
      const updatedCount = await applyFeeToPendingOrders(fee);
      return NextResponse.json({ success: true, updatedCount, db: await readOrdersDb() });
    }

    if (action === 'mark_printed') {
      const orderIds = Array.isArray(payload?.orderIds) ? payload.orderIds : [];
      await markOrdersPrinted(orderIds);
      return NextResponse.json({ success: true, db: await readOrdersDb() });
    }

    if (action === 'delete_order') {
      if (!payload?.id) {
        return NextResponse.json({ error: 'Order id wajib diisi' }, { status: 400 });
      }
      await deleteOrderRecord(payload.id);
      return NextResponse.json({ success: true, db: await readOrdersDb() });
    }

    return NextResponse.json({ error: 'Action tidak dikenal' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
