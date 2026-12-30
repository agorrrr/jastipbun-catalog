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

  // Track phones marked refunded via sheet OR explicit mark (to flag duplicate submissions)
  const refundedRowsByPhone = new Map<string, Array<{ rowKey: string; updatedAt: string }>>();
  for (const row of rows) {
    if (!row.sheetStatusRefunded) continue;
    const ph = String(row.phoneNormalized || '').replace(/\D/g, '');
    if (ph.length < 9) continue;
    const list = refundedRowsByPhone.get(ph) || [];
    list.push({ rowKey: row.rowKey, updatedAt: '' });
    refundedRowsByPhone.set(ph, list);
  }
  for (const m of Object.values(marks)) {
    if (!m.refunded) continue;
    const ph = String(m.phone || '').replace(/\D/g, '');
    if (ph.length < 9) continue;
    const list = refundedRowsByPhone.get(ph) || [];
    list.push({ rowKey: m.rowKey, updatedAt: m.updatedAt });
    refundedRowsByPhone.set(ph, list);
  }

  return rows.map((row) => {
    const exactMark = marks[row.rowKey];
    const phoneDigits = String(row.phoneNormalized || '').replace(/\D/g, '');

    // 1. Source of truth: Status Refund column directly from Excel / Google Sheet
    if (row.sheetStatusRefunded) {
      return {
        ...row,
        isRefunded: true,
        refundStatusSource: 'sheet' as const,
        refundedAt: exactMark?.refunded ? exactMark.updatedAt : undefined,
        refundMatchType: 'row' as const,
      };
    }

    // 2. Persistent mark from admin checkbox / WA send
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

    // Fallback: check duplicate submission with same phone refunded via Excel or mark
    const otherRefunds =
      phoneDigits.length >= 9
        ? (refundedRowsByPhone.get(phoneDigits) || []).filter((m) => m.rowKey !== row.rowKey)
        : [];
    const hasOtherRefund = otherRefunds.length > 0;
    const latestOtherMarkAt = otherRefunds
      .map((m) => m.updatedAt)
      .filter(Boolean)
      .sort()
      .pop();

    // 3. Auto-match previous WA Baileys refund logs
    const waSentAt = phoneDigits.length >= 9 ? latestWaByPhone.get(phoneDigits) : undefined;
    if (waSentAt && !hasOtherRefund) {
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
      ...(hasOtherRefund ? { duplicateRefundedAt: latestOtherMarkAt || 'excel' } : {}),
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
