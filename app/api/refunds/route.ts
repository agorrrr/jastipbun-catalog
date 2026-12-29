import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../lib/admin-auth';
import { readRefundMarks, upsertRefundMark, type RefundMark } from '../../lib/refund-marks';
import { fetchRefundSheetRows, type RefundSheetRow } from '../../lib/refund-sheet';
import { readWaLogs } from '../../lib/wa-logs';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function enrichRowsWithMarks(
  rows: RefundSheetRow[],
  marks: Record<string, RefundMark>,
  sentWaLogs: Array<{ phone: string; createdAt: string }>
): RefundSheetRow[] {
  // Latest sent refund WA log per normalized phone
  const latestWaByPhone = new Map<string, string>();
  for (const log of sentWaLogs) {
    const ph = String(log.phone || '').replace(/\D/g, '');
    if (ph.length < 9) continue;
    const prev = latestWaByPhone.get(ph);
    if (!prev || log.createdAt > prev) {
      latestWaByPhone.set(ph, log.createdAt);
    }
  }

  // Track phones explicitly marked refunded on any row (to flag duplicate submissions)
  const markedRowsByPhone = new Map<string, Array<{ rowKey: string; updatedAt: string }>>();
  for (const m of Object.values(marks)) {
    if (!m.refunded) continue;
    const ph = String(m.phone || '').replace(/\D/g, '');
    if (ph.length < 9) continue;
    const list = markedRowsByPhone.get(ph) || [];
    list.push({ rowKey: m.rowKey, updatedAt: m.updatedAt });
    markedRowsByPhone.set(ph, list);
  }

  return rows.map((row) => {
    const exactMark = marks[row.rowKey];
    const phoneDigits = String(row.phoneNormalized || '').replace(/\D/g, '');

    if (exactMark) {
      if (exactMark.refunded) {
        return {
          ...row,
          isRefunded: true,
          refundStatusSource: exactMark.source,
          refundedAt: exactMark.updatedAt,
          refundMatchType: 'row' as const,
        };
      }
      // Explicitly unmarked by admin
      return {
        ...row,
        isRefunded: false,
      };
    }

    // Fallback: check duplicate submission with same phone explicitly marked refunded
    const otherMarks =
      phoneDigits.length >= 9
        ? (markedRowsByPhone.get(phoneDigits) || []).filter((m) => m.rowKey !== row.rowKey)
        : [];
    const latestOtherMarkAt = otherMarks
      .map((m) => m.updatedAt)
      .sort()
      .pop();

    // Auto-match previous WA Baileys refund logs (e.g. sent before row-key tracking existed)
    const waSentAt = phoneDigits.length >= 9 ? latestWaByPhone.get(phoneDigits) : undefined;
    if (waSentAt && !latestOtherMarkAt) {
      return {
        ...row,
        isRefunded: true,
        refundStatusSource: 'wa' as const,
        refundedAt: waSentAt,
        refundMatchType: 'wa_phone' as const,
      };
    }

    return {
      ...row,
      isRefunded: false,
      ...(latestOtherMarkAt ? { duplicateRefundedAt: latestOtherMarkAt } : {}),
    };
  });
}

export async function GET() {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const [data, marks, waLogs] = await Promise.all([
      fetchRefundSheetRows(),
      readRefundMarks(),
      readWaLogs(),
    ]);

    const sentRefundLogs = waLogs
      .filter((l) => l.type === 'refund' && l.status === 'sent' && l.phone)
      .map((l) => ({ phone: l.phone, createdAt: l.createdAt }));

    const enrichedRows = enrichRowsWithMarks(data.rows, marks, sentRefundLogs);
    const refunded = enrichedRows.filter((r) => r.isRefunded).length;

    return NextResponse.json(
      {
        ...data,
        rows: enrichedRows,
        stats: {
          total: enrichedRows.length,
          refunded,
          unrefunded: enrichedRows.length - refunded,
        },
      },
      {
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat data spreadsheet refund.';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}

export async function POST(req: Request) {
  if (!isAdminAuthenticated()) {
    return NextResponse.json({ error: 'Akses admin diperlukan.' }, { status: 401 });
  }
  try {
    const body = await req.json();
    const rowKey = String(body?.rowKey || '').trim();
    if (!rowKey) {
      return NextResponse.json({ error: 'rowKey wajib diisi.' }, { status: 400 });
    }
    if (typeof body?.refunded !== 'boolean') {
      return NextResponse.json({ error: 'Status refunded (boolean) wajib diisi.' }, { status: 400 });
    }

    const { mark } = await upsertRefundMark({
      rowKey,
      refunded: body.refunded,
      source: body?.source === 'wa' ? 'wa' : 'manual',
      customerName: String(body?.customerName || ''),
      phone: String(body?.phone || ''),
      amount: typeof body?.amount === 'number' ? body.amount : undefined,
      note: body?.note ? String(body.note) : undefined,
    });

    return NextResponse.json({ success: true, mark });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan status refund.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
