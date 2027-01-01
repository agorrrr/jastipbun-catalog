import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../lib/admin-auth';
import { readOngkirMarks, upsertOngkirMarks, type OngkirMark } from '../../lib/ongkir-marks';
import { fetchOngkirSheetRows, type OngkirSheetRow } from '../../lib/ongkir-sheet';
import { readWaLogs } from '../../lib/wa-logs';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function enrichRows(
  rows: OngkirSheetRow[],
  marks: Record<string, OngkirMark>,
  waLogs: Array<{
    type: string;
    status: 'sent' | 'failed';
    note?: string;
    error?: string;
    createdAt: string;
  }>
): OngkirSheetRow[] {
  // Index latest ongkir WA log by kodeResi mentioned in note
  const ongkirLogs = waLogs.filter((l) => l.type === 'ongkir' && l.note);

  return rows.map((row) => {
    const exact = marks[row.rowKey];
    if (exact) {
      if (exact.status === 'pending') {
        return { ...row };
      }
      return {
        ...row,
        sentStatus: exact.status,
        sentSource: exact.source,
        sentAt: exact.updatedAt,
        ...(exact.error ? { sentError: exact.error } : {}),
      };
    }

    // Fallback: match by Kode Resi inside ongkir WA logs
    const resi = row.kodeResi.trim().toUpperCase();
    if (resi.length >= 6) {
      const matched = ongkirLogs.find((l) =>
        (l.note || '').toUpperCase().includes(resi)
      );
      if (matched) {
        return {
          ...row,
          sentStatus: matched.status,
          sentSource: 'wa' as const,
          sentAt: matched.createdAt,
          ...(matched.error ? { sentError: matched.error } : {}),
        };
      }
    }

    return row;
  });
}

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const [data, marks, waLogs] = await Promise.all([
      fetchOngkirSheetRows(),
      readOngkirMarks(),
      readWaLogs(),
    ]);

    const enriched = enrichRows(data.rows, marks, waLogs);
    const sent = enriched.filter((r) => r.sentStatus === 'sent').length;
    const failed = enriched.filter((r) => r.sentStatus === 'failed').length;

    return NextResponse.json(
      {
        ...data,
        rows: enriched,
        stats: {
          total: enriched.length,
          sent,
          failed,
          pending: enriched.length - sent - failed,
        },
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal membaca spreadsheet ongkir.';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}

export async function POST(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const body = await req.json();
    const rawItems = Array.isArray(body?.items) ? body.items : body?.rowKey ? [body] : [];
    if (rawItems.length === 0) {
      return NextResponse.json({ error: 'rowKey wajib diisi.' }, { status: 400 });
    }

    const inputs: Array<Omit<OngkirMark, 'updatedAt'>> = rawItems.map((it: Record<string, unknown>) => ({
      rowKey: String(it.rowKey || ''),
      status:
        it.status === 'sent'
          ? 'sent'
          : it.status === 'failed'
          ? 'failed'
          : 'pending',
      source: it.source === 'wa' ? 'wa' : 'manual',
      customerName: String(it.customerName || ''),
      phone: String(it.phone || ''),
      kodeResi: it.kodeResi ? String(it.kodeResi) : undefined,
      amount: typeof it.amount === 'number' ? it.amount : undefined,
      error: it.error ? String(it.error) : undefined,
    }));

    const marks = await upsertOngkirMarks(inputs);
    return NextResponse.json({ success: true, count: Object.keys(marks).length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan status kirim ongkir.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
