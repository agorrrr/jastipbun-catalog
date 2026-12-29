import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../lib/admin-auth';
import { deleteWaLogs, readWaLogs } from '../../../lib/wa-logs';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const logs = await readWaLogs();
    const sent = logs.filter((l) => l.status === 'sent').length;
    const failed = logs.filter((l) => l.status === 'failed').length;
    return NextResponse.json(
      {
        logs,
        stats: { total: logs.length, sent, failed },
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat log history WA.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const id = new URL(req.url).searchParams.get('id') || undefined;
    const logs = await deleteWaLogs(id);
    const sent = logs.filter((l) => l.status === 'sent').length;
    const failed = logs.filter((l) => l.status === 'failed').length;
    return NextResponse.json({
      success: true,
      logs,
      stats: { total: logs.length, sent, failed },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menghapus log WA.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
