import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../lib/admin-auth';
import { fetchRefundSheetRows } from '../../lib/refund-sheet';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const data = await fetchRefundSheetRows();
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat data spreadsheet refund.';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
