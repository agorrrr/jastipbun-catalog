'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { formatRupiah, normalizePhone } from '../lib/orders-parser';
import type { WaLogEntry, WaLogType } from '../lib/wa-logs';

const TYPE_META: Record<WaLogType, { label: string; badgeClass: string }> = {
  ongkir: {
    label: 'Nota Ongkir',
    badgeClass: 'bg-rosebrand-100 text-rosebrand-700 border border-rosebrand-200',
  },
  invoice: {
    label: 'Invoice Order',
    badgeClass: 'bg-blue-50 text-blue-800 border border-blue-200',
  },
  refund: {
    label: 'Refund',
    badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
  },
  booking: {
    label: 'Booking',
    badgeClass: 'bg-purple-50 text-purple-800 border border-purple-200',
  },
  other: {
    label: 'Lainnya',
    badgeClass: 'bg-cream-200 text-espresso-800 border border-cream-300',
  },
};

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function WaLogsPanel({
  defaultType = 'all',
  refreshKey = 0,
  title = 'Log History Pengiriman WhatsApp',
  compact = false,
}: {
  defaultType?: 'all' | WaLogType;
  refreshKey?: number;
  title?: string;
  compact?: boolean;
}) {
  const [logs, setLogs] = useState<WaLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'sent' | 'failed'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | WaLogType>(defaultType);
  const [searchQuery, setSearchQuery] = useState('');
  const [busyClear, setBusyClear] = useState(false);
  const [resendingId, setResendingId] = useState('');
  const [actionBanner, setActionBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/wa/logs', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setLogs(Array.isArray(data.logs) ? data.logs : []);
      }
    } catch (err) {
      console.error('loadLogs error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs, refreshKey]);

  async function handleClearAll() {
    if (!confirm('Hapus semua log history pengiriman WhatsApp?')) return;
    setBusyClear(true);
    try {
      const res = await fetch('/api/wa/logs', { method: 'DELETE' });
      if (res.ok) setLogs([]);
    } finally {
      setBusyClear(false);
    }
  }

  async function handleDeleteOne(id: string) {
    const res = await fetch(`/api/wa/logs?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = await res.json();
      setLogs(Array.isArray(data.logs) ? data.logs : []);
    }
  }

  async function handleResend(entry: WaLogEntry) {
    const waNum = normalizePhone(entry.phone || '');
    if (!waNum) {
      setActionBanner({
        type: 'err',
        text: `Nomor WA untuk ${entry.customerName} tidak valid.`,
      });
      return;
    }
    if (!entry.messagePreview?.trim()) {
      setActionBanner({
        type: 'err',
        text: `Teks pesan untuk ${entry.customerName} tidak tersimpan. Kirim ulang dari form utama atau pakai wa.me.`,
      });
      return;
    }
    if (entry.hasImage) {
      const ok = confirm(
        `Log ${entry.customerName} sebelumnya menyertakan gambar (bukti refund/nota).\n\n` +
          `Tombol Kirim Ulang cepat ini hanya mengirim ulang teks pesan. Jika ingin melampirkan foto lagi, pilih ulang dari tabel di atas.\n\nTetap kirim ulang teks sekarang?`
      );
      if (!ok) return;
    }

    setResendingId(entry.id);
    setActionBanner(null);
    try {
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            logType: entry.type,
            customerName: entry.customerName,
            phone: waNum,
            amount: entry.amount,
            note: entry.note,
            text: entry.messagePreview,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner({
          type: 'err',
          text: `Gagal kirim ulang ke ${entry.customerName}: ${data.error || 'Pastikan WhatsApp sudah terhubung.'}`,
        });
      } else {
        setActionBanner({
          type: 'ok',
          text: `Berhasil kirim ulang pesan ke ${entry.customerName} (${waNum}).`,
        });
        if (entry.type === 'refund' && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('jastipbunn:refund-refresh'));
        }
      }
      await loadLogs();
    } catch (err) {
      setActionBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal terhubung ke server saat kirim ulang.',
      });
    } finally {
      setResendingId('');
    }
  }

  const scopedByType = useMemo(() => {
    if (typeFilter === 'all') return logs;
    return logs.filter((l) => l.type === typeFilter);
  }, [logs, typeFilter]);

  const counts = useMemo(
    () => ({
      total: scopedByType.length,
      sent: scopedByType.filter((l) => l.status === 'sent').length,
      failed: scopedByType.filter((l) => l.status === 'failed').length,
    }),
    [scopedByType]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scopedByType.filter((l) => {
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (!q) return true;
      return (
        l.customerName.toLowerCase().includes(q) ||
        l.phone.toLowerCase().includes(q) ||
        (l.note || '').toLowerCase().includes(q) ||
        (l.error || '').toLowerCase().includes(q) ||
        l.type.toLowerCase().includes(q)
      );
    });
  }, [scopedByType, statusFilter, searchQuery]);

  return (
    <div className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className={`${compact ? 'text-sm' : 'text-lg'} font-bold text-espresso-900`}>
            {title}
          </h3>
          <p className="text-[11px] text-espresso-700/70">
            Tersimpan permanen di Supabase Cloud (tidak hilang saat deploy). Total: <strong>{counts.total}</strong> • Berhasil:{' '}
            <strong className="text-emerald-700">{counts.sent}</strong> • Gagal:{' '}
            <strong className="text-red-600">{counts.failed}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="px-3 py-1.5 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
          >
            Refresh
          </button>
          {logs.length > 0 && (
            <button
              type="button"
              disabled={busyClear}
              onClick={() => void handleClearAll()}
              className="px-3 py-1.5 bg-red-50 hover:bg-red-100 disabled:opacity-40 text-red-700 text-xs font-bold rounded-lg border border-red-200 transition"
            >
              Hapus Semua Log
            </button>
          )}
        </div>
      </div>

      {/* Action banner for resend feedback */}
      {actionBanner && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
            actionBanner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {actionBanner.text}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center gap-2.5">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `Semua (${counts.total})`],
              ['sent', `Berhasil (${counts.sent})`],
              ['failed', `Gagal (${counts.failed})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition ${
                statusFilter === k
                  ? k === 'sent'
                    ? 'bg-emerald-600 text-white'
                    : k === 'failed'
                    ? 'bg-red-600 text-white'
                    : 'bg-espresso-800 text-cream-50'
                  : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as 'all' | WaLogType)}
          className="text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/40 font-semibold text-espresso-800"
        >
          <option value="all">Semua Jenis Pesan</option>
          <option value="ongkir">Nota Ongkir</option>
          <option value="invoice">Invoice Order</option>
          <option value="refund">Bukti Refund</option>
          <option value="booking">Booking</option>
          <option value="other">Lainnya</option>
        </select>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Cari nama, no WA, atau error..."
          className="flex-1 text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
        />
      </div>

      {/* Table */}
      {loading ? (
        <div className="py-8 text-center text-xs text-espresso-700/60">
          Memuat log history pengiriman WA...
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-8 text-center text-xs text-espresso-700/60 bg-cream-50/50 rounded-xl border border-dashed border-cream-300">
          Belum ada riwayat pengiriman WhatsApp pada filter ini.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse min-w-[700px]">
            <thead>
              <tr className="bg-cream-100 text-espresso-900 text-left">
                <th className="p-2.5 rounded-tl-lg">Waktu</th>
                <th className="p-2.5">Jenis</th>
                <th className="p-2.5">Customer &amp; No. WA</th>
                <th className="p-2.5">Detail</th>
                <th className="p-2.5">Status</th>
                <th className="p-2.5 rounded-tr-lg text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {filtered.map((entry) => {
                const meta = TYPE_META[entry.type] || TYPE_META.other;
                const waNum = normalizePhone(entry.phone || '');
                return (
                  <tr key={entry.id} className="hover:bg-cream-50/60 align-top">
                    <td className="p-2.5 whitespace-nowrap text-[11px] text-espresso-700/80">
                      {formatDateTime(entry.createdAt)}
                    </td>
                    <td className="p-2.5 whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                    </td>
                    <td className="p-2.5">
                      <p className="font-bold text-espresso-900">{entry.customerName}</p>
                      <p className="font-mono text-[11px] text-espresso-700/75">
                        {entry.phone || '-'}
                      </p>
                    </td>
                    <td className="p-2.5 text-[11px] text-espresso-800 max-w-[220px]">
                      {typeof entry.amount === 'number' && entry.amount > 0 && (
                        <p className="font-bold text-rosebrand-600">
                          {formatRupiah(entry.amount)}
                        </p>
                      )}
                      {entry.note && <p className="text-espresso-700/80">{entry.note}</p>}
                    </td>
                    <td className="p-2.5 max-w-[220px]">
                      {entry.status === 'sent' ? (
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                          Berhasil Terkirim
                        </span>
                      ) : (
                        <div className="space-y-0.5">
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 border border-red-200">
                            Gagal Kirim
                          </span>
                          {entry.error && (
                            <p className="text-[10px] text-red-600 leading-tight">
                              {entry.error}
                            </p>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="p-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {entry.status === 'failed' && waNum && (
                          <button
                            type="button"
                            disabled={resendingId === entry.id}
                            onClick={() => void handleResend(entry)}
                            className="px-2.5 py-1 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white rounded text-[11px] font-bold transition"
                          >
                            {resendingId === entry.id ? 'Mengirim...' : 'Resend'}
                          </button>
                        )}
                        {entry.messagePreview && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(entry.messagePreview || '');
                              alert('Cuplikan pesan disalin.');
                            }}
                            className="px-2 py-1 bg-cream-100 hover:bg-cream-200 border border-cream-300 rounded text-[11px] font-semibold"
                          >
                            Copy
                          </button>
                        )}
                        {waNum && (
                          <a
                            href={`https://wa.me/${waNum}${
                              entry.messagePreview
                                ? `?text=${encodeURIComponent(entry.messagePreview)}`
                                : ''
                            }`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-bold"
                          >
                            wa.me
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteOne(entry.id)}
                          className="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-[11px] font-bold"
                        >
                          ✕
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
