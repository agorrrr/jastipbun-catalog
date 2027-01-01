'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import type { BankAccount } from '../lib/market-types';
import { renderOngkirNotaDataUrl } from '../lib/ongkir-nota-client';
import {
  DEFAULT_ONGKIR_SHEET_URL,
  ONGKIR_REFRESH_INTERVAL_MS,
  formatOngkirSheetWaMessage,
  type OngkirSheetRow,
} from '../lib/ongkir-sheet';
import { formatRupiah } from '../lib/orders-parser';

type StatusFilter = 'all' | 'pending' | 'sent' | 'failed';
const BATCH_CHUNK_SIZE = 2;

async function readJsonSafe(res: Response): Promise<{ ok: boolean; data: Record<string, unknown>; rawText: string }> {
  const rawText = await res.text();
  try {
    return { ok: res.ok, data: JSON.parse(rawText) as Record<string, unknown>, rawText };
  } catch {
    return { ok: res.ok, data: {}, rawText };
  }
}

function formatShortDateTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function OngkirSheetPanel({
  qrisDataUrl,
  bankAccounts,
  instructions,
  footerNote,
  onLogsUpdated,
}: {
  qrisDataUrl: string;
  bankAccounts: BankAccount[];
  instructions: string;
  footerNote: string;
  onLogsUpdated: () => void;
}) {
  const [rows, setRows] = useState<OngkirSheetRow[]>([]);
  const [sheetUrl, setSheetUrl] = useState(DEFAULT_ONGKIR_SHEET_URL);
  const [lastSyncAt, setLastSyncAt] = useState('');
  const [sheetError, setSheetError] = useState('');
  const [loading, setLoading] = useState(true);
  const [nextRefreshSec, setNextRefreshSec] = useState(
    Math.floor(ONGKIR_REFRESH_INTERVAL_MS / 1000)
  );

  // Filters & selection
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [dateFilter, setDateFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Sending state
  const [imageMode, setImageMode] = useState<'qris_full' | 'nota'>('nota');
  const [sendingKey, setSendingKey] = useState('');
  const [batchSending, setBatchSending] = useState(false);
  const [batchProgress, setBatchProgress] = useState('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Preview Modal
  const [previewRow, setPreviewRow] = useState<OngkirSheetRow | null>(null);
  const [previewPng, setPreviewPng] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewText, setPreviewText] = useState('');
  const [previewSending, setPreviewSending] = useState(false);

  const loadSheet = useCallback(async () => {
    setLoading(true);
    setSheetError('');
    try {
      const res = await fetch('/api/ongkir', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        setSheetError(data.error || 'Gagal memuat spreadsheet ongkir.');
        return;
      }
      setRows(Array.isArray(data.rows) ? data.rows : []);
      if (data.sheetUrl) setSheetUrl(data.sheetUrl);
      setLastSyncAt(data.lastSyncAt || new Date().toISOString());
      setNextRefreshSec(Math.floor(ONGKIR_REFRESH_INTERVAL_MS / 1000));
    } catch (err) {
      setSheetError(
        err instanceof Error ? err.message : 'Gagal terhubung ke server.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSheet();
    const syncTimer = setInterval(() => {
      void loadSheet();
    }, ONGKIR_REFRESH_INTERVAL_MS);
    const tickTimer = setInterval(() => {
      setNextRefreshSec((prev) =>
        prev <= 1 ? Math.floor(ONGKIR_REFRESH_INTERVAL_MS / 1000) : prev - 1
      );
    }, 1000);
    const onExternalRefresh = () => {
      void loadSheet();
    };
    window.addEventListener('jastipbunn:ongkir-refresh', onExternalRefresh);

    return () => {
      clearInterval(syncTimer);
      clearInterval(tickTimer);
      window.removeEventListener('jastipbunn:ongkir-refresh', onExternalRefresh);
    };
  }, [loadSheet]);

  const dateOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const r of rows) {
      if (r.tanggal) unique.add(r.tanggal);
    }
    return Array.from(unique);
  }, [rows]);

  const counts = useMemo(
    () => ({
      all: rows.length,
      pending: rows.filter((r) => !r.sentStatus).length,
      sent: rows.filter((r) => r.sentStatus === 'sent').length,
      failed: rows.filter((r) => r.sentStatus === 'failed').length,
    }),
    [rows]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return rows.filter((r) => {
      if (dateFilter !== 'all' && r.tanggal !== dateFilter) return false;
      if (statusFilter === 'pending' && r.sentStatus) return false;
      if (statusFilter === 'sent' && r.sentStatus !== 'sent') return false;
      if (statusFilter === 'failed' && r.sentStatus !== 'failed') return false;
      if (!q) return true;
      return (
        r.penerima.toLowerCase().includes(q) ||
        r.kontakRaw.toLowerCase().includes(q) ||
        r.kontakDisplay.toLowerCase().includes(q) ||
        r.kodeResi.toLowerCase().includes(q) ||
        r.layanan.toLowerCase().includes(q) ||
        r.pengirim.toLowerCase().includes(q) ||
        r.tanggal.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && r.phoneNormalized.includes(qDigits))
      );
    });
  }, [rows, dateFilter, statusFilter, searchQuery]);

  const unsentInFilter = useMemo(
    () => filteredRows.filter((r) => r.sentStatus !== 'sent' && r.phoneNormalized),
    [filteredRows]
  );

  function buildNotaNote(row: OngkirSheetRow): string {
    const parts = [
      row.tanggal ? `Tgl: ${row.tanggal}` : '',
      row.layanan ? `Layanan: ${row.layanan}` : '',
      row.kodeResi ? `Resi: ${row.kodeResi}` : '',
    ].filter(Boolean);
    return parts.join(' • ');
  }

  function buildMessage(row: OngkirSheetRow): string {
    return formatOngkirSheetWaMessage({
      row,
      bankAccounts,
      hasQris: Boolean(qrisDataUrl),
      paymentInstructions: instructions,
      footerNote,
    });
  }

  async function saveMarks(
    items: Array<{
      rowKey: string;
      status: 'sent' | 'failed' | 'pending';
      source: 'wa' | 'manual';
      customerName: string;
      phone: string;
      kodeResi?: string;
      amount?: number;
      error?: string;
    }>
  ) {
    try {
      await fetch('/api/ongkir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
    } catch {
      // non-fatal UI fallback
    }
    const now = new Date().toISOString();
    const byKey = new Map(items.map((i) => [i.rowKey, i]));
    setRows((prev) =>
      prev.map((r) => {
        const hit = byKey.get(r.rowKey);
        if (!hit) return r;
        if (hit.status === 'pending') {
          return {
            ...r,
            sentStatus: undefined,
            sentSource: undefined,
            sentAt: undefined,
            sentError: undefined,
          };
        }
        return {
          ...r,
          sentStatus: hit.status,
          sentSource: hit.source,
          sentAt: now,
          sentError: hit.error,
        };
      })
    );
  }

  async function renderNotaForRow(row: OngkirSheetRow): Promise<string> {
    if (imageMode === 'qris_full' && qrisDataUrl.startsWith('data:image/')) {
      return qrisDataUrl;
    }
    return await renderOngkirNotaDataUrl({
      customerName: row.penerima,
      phone: row.phoneNormalized || row.kontakDisplay,
      amount: row.transaksi,
      note: buildNotaNote(row),
      qrisSrc: qrisDataUrl || undefined,
      paymentInstructions:
        'Kalau sudah transfer, jangan lupa kirim bukti transfer ke nomor WhatsApp ini ya Kak.',
      bankAccounts,
      dateLabel: row.tanggal || undefined,
      footerNote,
    });
  }

  async function handleOpenPreview(row: OngkirSheetRow) {
    setPreviewRow(row);
    setPreviewText(buildMessage(row));
    setPreviewPng('');
    setPreviewLoading(true);
    try {
      const png = await renderNotaForRow(row);
      setPreviewPng(png);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function sendRowsBatch(targets: OngkirSheetRow[], label: string) {
    if (targets.length === 0) return;
    if (targets.length > 1) {
      const ok = confirm(
        `Kirim ${targets.length} tagihan ongkir (${label}) beserta gambar nota QRIS Jastipbunn ke WhatsApp pelanggan?\n\nPastikan koneksi WhatsApp Admin sudah Terhubung.`
      );
      if (!ok) return;
    }

    setBatchSending(true);
    setBanner(null);
    let okCount = 0;
    let failCount = 0;

    try {
      for (let i = 0; i < targets.length; i += BATCH_CHUNK_SIZE) {
        const chunk = targets.slice(i, i + BATCH_CHUNK_SIZE);
        setBatchProgress(
          `Menyiapkan & mengirim ${Math.min(i + chunk.length, targets.length)} / ${targets.length} nota ongkir...`
        );

        const preparedItems = await Promise.all(
          chunk.map(async (row) => {
            const imageDataUrl = await renderNotaForRow(row).catch(() => undefined);
            return {
              id: row.rowKey,
              customerName: row.penerima,
              phone: row.phoneNormalized,
              amount: row.transaksi,
              note: buildNotaNote(row),
              text: buildMessage(row),
              imageDataUrl,
            };
          })
        );

        const res = await fetch('/api/wa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'send_custom_batch',
            payload: { logType: 'ongkir', items: preparedItems },
          }),
        });
        const parsed = await readJsonSafe(res);
        const data = parsed.data;
        onLogsUpdated();

        if (!res.ok) {
          const errMsg =
            (typeof data.error === 'string' && data.error) ||
            (res.status === 413
              ? 'Ukuran gambar nota terlalu besar untuk batch. Coba kurangi jumlah per kirim.'
              : `Gagal mengirim batch ongkir ke WhatsApp (HTTP ${res.status}).`);
          failCount += chunk.length;
          await saveMarks(
            chunk.map((r) => ({
              rowKey: r.rowKey,
              status: 'failed',
              source: 'wa',
              customerName: r.penerima,
              phone: r.phoneNormalized,
              kodeResi: r.kodeResi,
              amount: r.transaksi,
              error: errMsg,
            }))
          );
          setBanner({ type: 'err', text: errMsg });
          break;
        }

        const results = Array.isArray(data.results) ? data.results : [];
        const markUpdates: Array<{
          rowKey: string;
          status: 'sent' | 'failed';
          source: 'wa';
          customerName: string;
          phone: string;
          kodeResi?: string;
          amount?: number;
          error?: string;
        }> = [];

        for (const r of chunk) {
          const hit = results.find((x: { id?: string }) => x.id === r.rowKey);
          if (hit?.ok) {
            okCount += 1;
            markUpdates.push({
              rowKey: r.rowKey,
              status: 'sent',
              source: 'wa',
              customerName: r.penerima,
              phone: r.phoneNormalized,
              kodeResi: r.kodeResi,
              amount: r.transaksi,
            });
          } else {
            failCount += 1;
            markUpdates.push({
              rowKey: r.rowKey,
              status: 'failed',
              source: 'wa',
              customerName: r.penerima,
              phone: r.phoneNormalized,
              kodeResi: r.kodeResi,
              amount: r.transaksi,
              error: hit?.error || 'Gagal kirim via WhatsApp',
            });
          }
        }
        await saveMarks(markUpdates);

        if (i + BATCH_CHUNK_SIZE < targets.length) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      }

      if (okCount + failCount > 0) {
        setBanner({
          type: failCount === 0 ? 'ok' : 'err',
          text: `Selesai kirim tagihan ongkir — Berhasil: ${okCount} | Gagal: ${failCount}. Log tersimpan di Supabase Cloud (bisa klik Resend jika ada yang gagal).`,
        });
      }
      setSelectedKeys(new Set());
    } catch (err) {
      setBanner({
        type: 'err',
        text:
          err instanceof Error
            ? `Gagal menjalankan Kirim Semua: ${err.message}`
            : 'Gagal menjalankan Kirim Semua. Coba ulangi lagi.',
      });
    } finally {
      setBatchSending(false);
      setBatchProgress('');
    }
  }

  async function handleSendOne(row: OngkirSheetRow, customText?: string, customPng?: string) {
    if (!row.phoneNormalized) {
      setBanner({ type: 'err', text: `Nomor WA untuk ${row.penerima} tidak valid.` });
      return;
    }
    if (row.sentStatus === 'sent') {
      const ok = confirm(
        `Tagihan ongkir ${row.penerima} (Resi ${row.kodeResi}) sudah ditandai Terkirim.\nYakin ingin kirim ulang?`
      );
      if (!ok) return;
    }

    setSendingKey(row.rowKey);
    if (previewRow?.rowKey === row.rowKey) setPreviewSending(true);
    setBanner(null);

    try {
      const imageDataUrl = customPng || (await renderNotaForRow(row).catch(() => undefined));
      const text = customText || buildMessage(row);
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            logType: 'ongkir',
            customerName: row.penerima,
            phone: row.phoneNormalized,
            amount: row.transaksi,
            note: buildNotaNote(row),
            text,
            imageDataUrl,
          },
        }),
      });
      const parsed = await readJsonSafe(res);
      const data = parsed.data;
      onLogsUpdated();

      if (!res.ok) {
        const errMsg =
          (typeof data.error === 'string' && data.error) ||
          `Gagal mengirim tagihan ongkir (HTTP ${res.status}).`;
        await saveMarks([
          {
            rowKey: row.rowKey,
            status: 'failed',
            source: 'wa',
            customerName: row.penerima,
            phone: row.phoneNormalized,
            kodeResi: row.kodeResi,
            amount: row.transaksi,
            error: errMsg,
          },
        ]);
        setBanner({ type: 'err', text: `Gagal kirim ke ${row.penerima}: ${errMsg}` });
        return;
      }

      await saveMarks([
        {
          rowKey: row.rowKey,
          status: 'sent',
          source: 'wa',
          customerName: row.penerima,
          phone: row.phoneNormalized,
          kodeResi: row.kodeResi,
          amount: row.transaksi,
        },
      ]);
      setBanner({
        type: 'ok',
        text: `Berhasil kirim tagihan ongkir ke ${row.penerima} (${row.phoneNormalized}).`,
      });
      if (previewRow?.rowKey === row.rowKey) setPreviewRow(null);
    } finally {
      setSendingKey('');
      setPreviewSending(false);
    }
  }

  function toggleKey(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const allVisibleSelected =
    filteredRows.length > 0 && filteredRows.every((r) => selectedKeys.has(r.rowKey));

  function toggleSelectAllVisible() {
    if (allVisibleSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(
        new Set(filteredRows.filter((r) => r.phoneNormalized).map((r) => r.rowKey))
      );
    }
  }

  const selectedRows = useMemo(
    () => rows.filter((r) => selectedKeys.has(r.rowKey) && r.phoneNormalized),
    [rows, selectedKeys]
  );

  return (
    <div className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-4">
      {/* Header + 1-min auto refresh */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-cream-200 pb-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold text-espresso-900">
            List Kirim Ongkir (Sync Google Sheet Realtime)
          </h3>
          <p className="text-[11px] text-espresso-700/70">
            Otomatis refresh tiap <strong>1 menit</strong> ({nextRefreshSec} dtk lagi).
            {lastSyncAt && (
              <span className="ml-1.5 text-emerald-700 font-semibold">
                • Terakhir sync: {new Date(lastSyncAt).toLocaleTimeString('id-ID')}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSheet()}
            className="px-3 py-1.5 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition"
          >
            {loading ? 'Menyinkronkan...' : 'Refresh Sheet Sekarang'}
          </button>
          <a
            href={sheetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
          >
            Buka Spreadsheet →
          </a>
        </div>
      </div>

      {sheetError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
          {sheetError}
        </div>
      )}

      {banner && (
        <div
          className={`rounded-lg border p-3 text-xs font-semibold ${
            banner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Image Mode Toggle */}
      <div className="flex flex-wrap items-center gap-2 bg-cream-50/70 border border-cream-200 rounded-xl px-3 py-2 text-xs">
        <span className="font-bold text-espresso-800">Gambar yang dikirim:</span>
        <button
          type="button"
          onClick={() => setImageMode('nota')}
          className={`px-3 py-1 rounded-lg font-bold transition ${
            imageMode === 'nota'
              ? 'bg-emerald-600 text-white'
              : 'bg-white border border-cream-300 text-espresso-800 hover:bg-cream-100'
          }`}
        >
          Nota Jastipbunn + QRIS Besar (Default)
        </button>
        <button
          type="button"
          onClick={() => setImageMode('qris_full')}
          className={`px-3 py-1 rounded-lg font-bold transition ${
            imageMode === 'qris_full'
              ? 'bg-espresso-800 text-white'
              : 'bg-white border border-cream-300 text-espresso-800 hover:bg-cream-100'
          }`}
        >
          Full QRIS Asli (Tanpa Border)
        </button>
      </div>

      {/* Filter + Batch Send Action Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', `Semua (${counts.all})`],
              ['pending', `Belum Kirim (${counts.pending})`],
              ['sent', `Terkirim (${counts.sent})`],
              ['failed', `Gagal (${counts.failed})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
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

          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/40 font-semibold text-espresso-800"
          >
            <option value="all">Semua Tanggal</option>
            {dateOptions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama, kontak, resi..."
            className="text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedRows.length > 0 && (
            <button
              type="button"
              disabled={batchSending}
              onClick={() => void sendRowsBatch(selectedRows, 'Yang Dipilih')}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
            >
              Kirim Yang Dipilih ({selectedRows.length})
            </button>
          )}
          <button
            type="button"
            disabled={batchSending || unsentInFilter.length === 0}
            onClick={() => void sendRowsBatch(unsentInFilter, 'Semua Belum Terkirim')}
            className="px-3.5 py-2 bg-espresso-900 hover:bg-espresso-800 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
          >
            Kirim Semua ({unsentInFilter.length})
          </button>
        </div>
      </div>

      {batchSending && batchProgress && (
        <div className="bg-rosebrand-50 border border-rosebrand-200 text-rosebrand-800 rounded-lg px-3 py-2 text-xs font-semibold">
          {batchProgress}
        </div>
      )}

      {/* Exact 7-Column Table */}
      {loading && rows.length === 0 ? (
        <div className="py-10 text-center text-xs text-espresso-700/60">
          Membaca data dari Google Spreadsheet Ongkir...
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="py-8 text-center text-xs text-espresso-700/60 bg-cream-50/50 rounded-xl border border-dashed border-cream-300">
          Tidak ada data ongkir pada filter ini.
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[480px] overflow-y-auto border border-cream-200 rounded-xl">
          <table className="w-full text-xs border-collapse min-w-[980px]">
            <thead className="sticky top-0 bg-cream-100 text-espresso-900 text-left z-10">
              <tr>
                <th className="p-2.5 w-9">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="h-4 w-4 accent-rosebrand-500 cursor-pointer"
                  />
                </th>
                <th className="p-2.5">Tanggal</th>
                <th className="p-2.5">Pengirim</th>
                <th className="p-2.5">Penerima</th>
                <th className="p-2.5">Kontak</th>
                <th className="p-2.5">Layanan</th>
                <th className="p-2.5">Kode Resi</th>
                <th className="p-2.5">Transaksi</th>
                <th className="p-2.5">Status</th>
                <th className="p-2.5 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {filteredRows.map((row) => {
                const isSending = sendingKey === row.rowKey;
                const sentTime = formatShortDateTime(row.sentAt);
                return (
                  <tr
                    key={row.rowKey}
                    className={
                      row.sentStatus === 'sent'
                        ? 'bg-emerald-50/40 hover:bg-emerald-50/70'
                        : row.sentStatus === 'failed'
                        ? 'bg-red-50/40 hover:bg-red-50/70'
                        : 'hover:bg-cream-50/60'
                    }
                  >
                    <td className="p-2.5">
                      <input
                        type="checkbox"
                        checked={selectedKeys.has(row.rowKey)}
                        disabled={!row.phoneNormalized}
                        onChange={() => toggleKey(row.rowKey)}
                        className="h-4 w-4 accent-rosebrand-500 cursor-pointer"
                      />
                    </td>
                    <td className="p-2.5 whitespace-nowrap text-[11px]">{row.tanggal || '-'}</td>
                    <td className="p-2.5 whitespace-nowrap text-[11px]">{row.pengirim}</td>
                    <td className="p-2.5 font-bold text-espresso-900">{row.penerima}</td>
                    <td className="p-2.5 whitespace-nowrap font-mono text-[11px]">
                      <div>{row.kontakDisplay || '-'}</div>
                      {row.phoneNormalized ? (
                        <span className="text-[10px] text-emerald-700">{row.phoneNormalized}</span>
                      ) : (
                        <span className="text-[10px] text-red-600">WA invalid</span>
                      )}
                    </td>
                    <td className="p-2.5 whitespace-nowrap text-[11px]">{row.layanan || '-'}</td>
                    <td className="p-2.5 whitespace-nowrap font-mono text-[11px] font-semibold">
                      {row.kodeResi || '-'}
                    </td>
                    <td className="p-2.5 whitespace-nowrap font-bold text-rosebrand-600">
                      {row.transaksi > 0 ? formatRupiah(row.transaksi) : row.transaksiRaw || '-'}
                    </td>
                    <td className="p-2.5 whitespace-nowrap">
                      {row.sentStatus === 'sent' ? (
                        <div className="leading-tight">
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            Terkirim
                          </span>
                          {sentTime && (
                            <span className="block text-[9px] text-emerald-700/80 mt-0.5">
                              {row.sentSource === 'manual' ? 'Manual' : 'Via WA'} • {sentTime}
                            </span>
                          )}
                        </div>
                      ) : row.sentStatus === 'failed' ? (
                        <div className="leading-tight max-w-[160px]">
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 border border-red-200">
                            Gagal
                          </span>
                          {row.sentError && (
                            <span className="block text-[9px] text-red-600 truncate mt-0.5" title={row.sentError}>
                              {row.sentError}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cream-100 text-espresso-700/70">
                          Belum
                        </span>
                      )}
                    </td>
                    <td className="p-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleOpenPreview(row)}
                          className="px-2.5 py-1 bg-cream-100 hover:bg-cream-200 border border-cream-300 text-espresso-800 rounded-lg text-[11px] font-semibold"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          disabled={batchSending || isSending || !row.phoneNormalized}
                          onClick={() => void handleSendOne(row)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold text-white disabled:opacity-40 transition ${
                            row.sentStatus === 'failed'
                              ? 'bg-rosebrand-500 hover:bg-rosebrand-600'
                              : 'bg-emerald-600 hover:bg-emerald-700'
                          }`}
                        >
                          {isSending
                            ? '...'
                            : row.sentStatus === 'failed'
                            ? 'Resend'
                            : 'Kirim'}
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

      {/* Preview Modal */}
      {previewRow && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          onClick={() => setPreviewRow(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-4xl w-full p-5 shadow-2xl space-y-4 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-cream-200 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-espresso-900">
                  Preview Kirim Ongkir — {previewRow.penerima}
                </h3>
                <p className="text-xs text-espresso-700/70">
                  WA: <span className="font-mono">{previewRow.phoneNormalized}</span> • Resi:{' '}
                  <span className="font-mono font-bold">{previewRow.kodeResi}</span> •{' '}
                  <strong className="text-rosebrand-600">
                    {formatRupiah(previewRow.transaksi)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewRow(null)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900 px-2 py-1"
              >
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div className="bg-cream-50 border border-cream-200 rounded-xl p-3 text-center space-y-2">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Gambar Nota + QRIS Jastipbunn
                </span>
                {previewLoading ? (
                  <p className="text-xs text-espresso-700/60 py-16">
                    Membuat gambar nota &amp; QRIS...
                  </p>
                ) : previewPng ? (
                  <img
                    src={previewPng}
                    alt="Preview Nota Ongkir"
                    className="w-full max-h-[420px] object-contain rounded-lg border border-cream-200 bg-white mx-auto"
                  />
                ) : null}
              </div>

              <div className="space-y-3">
                <label className="block text-[11px] font-bold uppercase text-espresso-700/70">
                  Pesan WhatsApp (semua kolom Excel, bisa diedit)
                </label>
                <textarea
                  rows={14}
                  value={previewText}
                  onChange={(e) => setPreviewText(e.target.value)}
                  className="w-full text-xs font-mono border border-cream-300 rounded-xl p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
                <div className="flex flex-wrap justify-end gap-2">
                  <a
                    href={`https://wa.me/${previewRow.phoneNormalized}?text=${encodeURIComponent(
                      previewText
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3.5 py-2 bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold rounded-lg inline-flex items-center"
                  >
                    Buka WA Web (wa.me)
                  </a>
                  <button
                    type="button"
                    disabled={previewSending || previewLoading || !previewRow.phoneNormalized}
                    onClick={() => void handleSendOne(previewRow, previewText, previewPng)}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-lg"
                  >
                    {previewSending ? 'Mengirim...' : 'Kirim Nota + Gambar ke WA'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
