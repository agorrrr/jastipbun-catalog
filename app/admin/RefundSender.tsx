'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { compressImageFile } from '../lib/image-client';
import { formatRupiah, normalizePhone } from '../lib/orders-parser';
import {
  DEFAULT_REFUND_SHEET_URL,
  REFUND_REFRESH_INTERVAL_MS,
  formatRefundMessageWithTarget,
  type RefundSheetRow,
} from '../lib/refund-sheet';
import WaConnectBox from './WaConnectBox';
import WaLogsPanel from './WaLogsPanel';

interface WaStatusInfo {
  status: 'close' | 'connecting' | 'qr' | 'open';
  user?: { id?: string; name?: string };
  cloudCached?: boolean;
}

type SheetFilter = 'all' | 'unrefunded' | 'refunded' | 'has_target' | 'no_target';

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatShortDateTime(iso?: string): string {
  if (!iso || iso === 'excel') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getRefundSourceLabel(row: RefundSheetRow): string {
  if (row.refundStatusSource === 'sheet') {
    return row.sheetStatusRaw ? `Excel: ${row.sheetStatusRaw}` : 'Dari Excel';
  }
  if (row.refundStatusSource === 'wa') return 'Via WA';
  return 'Manual';
}

export default function RefundSender() {
  const [sheetRows, setSheetRows] = useState<RefundSheetRow[]>([]);
  const [sheetUrl, setSheetUrl] = useState(DEFAULT_REFUND_SHEET_URL);
  const [lastSyncAt, setLastSyncAt] = useState('');
  const [sheetError, setSheetError] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(true);
  const [nextRefreshSec, setNextRefreshSec] = useState(
    Math.floor(REFUND_REFRESH_INTERVAL_MS / 1000)
  );
  const [waStatus, setWaStatus] = useState<WaStatusInfo>({ status: 'close' });

  // Sheet table filters
  const [listSearch, setListSearch] = useState('');
  const [sheetFilter, setSheetFilter] = useState<SheetFilter>('all');

  // Selected / Manual Form (mirrors exact Excel fields)
  const [selectedId, setSelectedId] = useState('');
  const [selectedRowKey, setSelectedRowKey] = useState('');
  const [savingMarkKeys, setSavingMarkKeys] = useState<Record<string, boolean>>({});
  const [capWaktu, setCapWaktu] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneRawInfo, setPhoneRawInfo] = useState('');
  const [transferProofUrl, setTransferProofUrl] = useState('');
  const [refundAmount, setRefundAmount] = useState<number>(0);
  const [refundTarget, setRefundTarget] = useState('');

  // Receipt screenshot & message
  const [receiptDataUrl, setReceiptDataUrl] = useState('');
  const [receiptName, setReceiptName] = useState('');
  const [messageText, setMessageText] = useState(() =>
    formatRefundMessageWithTarget({ customerName: '', amount: 0, refundTarget: '' })
  );
  const [isCustomMessage, setIsCustomMessage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // UI state
  const [showPreview, setShowPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [logsRefreshKey, setLogsRefreshKey] = useState(0);

  const loadRefundSheet = useCallback(async () => {
    setLoadingSheet(true);
    setSheetError('');
    try {
      const res = await fetch('/api/refunds', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        setSheetError(data.error || 'Gagal membaca spreadsheet refund.');
        return;
      }
      setSheetRows(Array.isArray(data.rows) ? data.rows : []);
      if (data.sheetUrl) setSheetUrl(data.sheetUrl);
      setLastSyncAt(data.lastSyncAt || new Date().toISOString());
      setNextRefreshSec(Math.floor(REFUND_REFRESH_INTERVAL_MS / 1000));
    } catch (err) {
      setSheetError(
        err instanceof Error ? err.message : 'Gagal terhubung ke server.'
      );
    } finally {
      setLoadingSheet(false);
    }
  }, []);

  const loadWaStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/wa', { cache: 'no-store' });
      if (res.ok) {
        setWaStatus(await res.json());
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadRefundSheet();
    void loadWaStatus();

    const syncTimer = setInterval(() => {
      void loadRefundSheet();
    }, REFUND_REFRESH_INTERVAL_MS);

    const tickTimer = setInterval(() => {
      setNextRefreshSec((prev) => (prev <= 1 ? Math.floor(REFUND_REFRESH_INTERVAL_MS / 1000) : prev - 1));
    }, 1000);

    const onExternalRefresh = () => {
      void loadRefundSheet();
    };
    window.addEventListener('jastipbunn:refund-refresh', onExternalRefresh);

    return () => {
      clearInterval(syncTimer);
      clearInterval(tickTimer);
      window.removeEventListener('jastipbunn:refund-refresh', onExternalRefresh);
    };
  }, [loadRefundSheet, loadWaStatus]);

  // Keep default WA message synced with Excel fields unless manually edited
  useEffect(() => {
    if (!isCustomMessage) {
      setMessageText(
        formatRefundMessageWithTarget({
          customerName,
          amount: refundAmount,
          refundTarget,
          timestamp: capWaktu,
        })
      );
    }
  }, [customerName, refundAmount, refundTarget, capWaktu, isCustomMessage]);

  // Allow Ctrl+V paste of screenshot anywhere on this panel
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void processImageBlob(blob, 'capture-paste.jpg');
          }
          break;
        }
      }
    }
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, []);

  async function processImageBlob(blob: Blob, label: string) {
    try {
      const compressed = await compressImageFile(blob, 1400, 0.85);
      setReceiptDataUrl(compressed);
      setReceiptName(label);
      setStatusBanner(null);
    } catch {
      alert('Gagal memproses gambar resi.');
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Pilih file gambar (JPG, PNG, WebP).');
      return;
    }
    await processImageBlob(file, file.name);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleSelectRow(row: RefundSheetRow) {
    setSelectedId(row.id);
    setSelectedRowKey(row.rowKey);
    setCapWaktu(row.timestamp);
    setCustomerName(row.customerName);
    setPhoneInput(row.phoneNormalized || row.phoneRaw);
    setPhoneRawInfo(row.phoneRaw);
    setTransferProofUrl(row.transferProofUrl);
    setRefundAmount(row.refundAmount);
    setRefundTarget(row.refundTarget);
    setIsCustomMessage(false);
    setStatusBanner(null);
  }

  function handleClearForm() {
    setSelectedId('');
    setSelectedRowKey('');
    setCapWaktu('');
    setCustomerName('');
    setPhoneInput('');
    setPhoneRawInfo('');
    setTransferProofUrl('');
    setRefundAmount(0);
    setRefundTarget('');
    setReceiptDataUrl('');
    setReceiptName('');
    setIsCustomMessage(false);
    setMessageText(
      formatRefundMessageWithTarget({ customerName: '', amount: 0, refundTarget: '' })
    );
    setStatusBanner(null);
  }

  const selectedRow = useMemo(
    () =>
      selectedRowKey
        ? sheetRows.find((r) => r.rowKey === selectedRowKey) || null
        : null,
    [sheetRows, selectedRowKey]
  );

  const sheetCounts = useMemo(
    () => ({
      all: sheetRows.length,
      refunded: sheetRows.filter((r) => Boolean(r.isRefunded)).length,
      unrefunded: sheetRows.filter((r) => !r.isRefunded).length,
      has_target: sheetRows.filter((r) => Boolean(r.refundTarget.trim())).length,
      no_target: sheetRows.filter((r) => !r.refundTarget.trim()).length,
    }),
    [sheetRows]
  );

  const filteredRows = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return sheetRows.filter((r) => {
      if (sheetFilter === 'refunded' && !r.isRefunded) return false;
      if (sheetFilter === 'unrefunded' && r.isRefunded) return false;
      if (sheetFilter === 'has_target' && !r.refundTarget.trim()) return false;
      if (sheetFilter === 'no_target' && r.refundTarget.trim()) return false;
      if (!q) return true;
      return (
        r.customerName.toLowerCase().includes(q) ||
        r.phoneRaw.toLowerCase().includes(q) ||
        r.refundTarget.toLowerCase().includes(q) ||
        r.timestamp.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && r.phoneNormalized.includes(qDigits))
      );
    });
  }, [sheetRows, sheetFilter, listSearch]);

  async function saveRefundMark(params: {
    rowKey: string;
    refunded: boolean;
    source: 'wa' | 'manual';
    customerName: string;
    phone: string;
    amount?: number;
    note?: string;
    silent?: boolean;
  }): Promise<boolean> {
    setSavingMarkKeys((prev) => ({ ...prev, [params.rowKey]: true }));
    try {
      const res = await fetch('/api/refunds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (!res.ok) {
        if (!params.silent) {
          setStatusBanner({
            type: 'err',
            text: data.error || 'Gagal menyimpan tanda status refund.',
          });
        }
        return false;
      }
      const updatedAt = data?.mark?.updatedAt || new Date().toISOString();
      const targetPhone = String(params.phone || '').replace(/\D/g, '');
      setSheetRows((prev) =>
        prev.map((r) => {
          if (r.rowKey === params.rowKey) {
            return {
              ...r,
              isRefunded: params.refunded,
              refundStatusSource: params.refunded ? params.source : undefined,
              refundedAt: params.refunded ? updatedAt : undefined,
              refundMatchType: params.refunded ? 'row' : undefined,
              duplicateRefundedAt: params.refunded ? undefined : r.duplicateRefundedAt,
            };
          }
          if (
            params.refunded &&
            targetPhone.length >= 9 &&
            r.phoneNormalized === targetPhone &&
            !r.isRefunded
          ) {
            return { ...r, duplicateRefundedAt: updatedAt };
          }
          return r;
        })
      );
      if (!params.silent) {
        setStatusBanner({
          type: 'ok',
          text: params.refunded
            ? `${params.customerName} ditandai Sudah Refund.`
            : `Tanda refund untuk ${params.customerName} dibatalkan.`,
        });
      }
      return true;
    } catch (err) {
      if (!params.silent) {
        setStatusBanner({
          type: 'err',
          text: err instanceof Error ? err.message : 'Gagal menyimpan tanda refund.',
        });
      }
      return false;
    } finally {
      setSavingMarkKeys((prev) => {
        const next = { ...prev };
        delete next[params.rowKey];
        return next;
      });
    }
  }

  async function handleToggleRefundRow(row: RefundSheetRow, nextRefunded: boolean) {
    if (!nextRefunded && row.sheetStatusRefunded) {
      setStatusBanner({
        type: 'err',
        text: `Status "${row.customerName}" berasal dari kolom Status Refund di Excel ("${
          row.sheetStatusRaw || 'Sudah'
        }"). Ubah langsung di spreadsheet jika ingin membatalkan.`,
      });
      return;
    }
    await saveRefundMark({
      rowKey: row.rowKey,
      refunded: nextRefunded,
      source: 'manual',
      customerName: row.customerName,
      phone: row.phoneNormalized || row.phoneRaw,
      amount: row.refundAmount > 0 ? row.refundAmount : undefined,
      note: row.refundTarget || undefined,
    });
  }

  const normalizedPhonePreview = normalizePhone(phoneInput);

  function validateBeforeAction(): boolean {
    if (!customerName.trim()) {
      alert('Masukkan Nama Lengkap dulu.');
      return false;
    }
    if (!normalizedPhonePreview) {
      alert('No. Telpon / WhatsApp tidak valid. Masukkan minimal 9 digit angka.');
      return false;
    }
    if (!messageText.trim() && !receiptDataUrl) {
      alert('Isi pesan atau upload gambar bukti refund dulu.');
      return false;
    }
    return true;
  }

  function handleOpenPreview() {
    if (!validateBeforeAction()) return;
    setShowPreview(true);
  }

  async function handleSendRefund() {
    if (!validateBeforeAction()) return;
    if (waStatus.status !== 'open') {
      alert('WhatsApp Baileys belum terhubung. Klik "Scan QR WhatsApp" terlebih dahulu.');
      return;
    }
    if (selectedRow?.isRefunded) {
      const when = formatShortDateTime(selectedRow.refundedAt);
      const okDouble = confirm(
        `Perhatian! "${selectedRow.customerName}" SUDAH DITANDAI REFUND${
          when ? ` (${when})` : ''
        }.\n\nYakin tetap ingin mengirim ulang bukti refund?`
      );
      if (!okDouble) return;
    } else if (selectedRow?.duplicateRefundedAt) {
      const when = formatShortDateTime(selectedRow.duplicateRefundedAt);
      const okDup = confirm(
        `Perhatian! Nomor WA ini sudah pernah ditandai Sudah Refund pada kiriman lain${
          when ? ` (${when})` : ''
        }.\n\nYakin tetap ingin mengirim bukti refund?`
      );
      if (!okDup) return;
    }
    if (!receiptDataUrl) {
      const ok = confirm('Gambar resi/capture bukti refund belum diupload. Tetap kirim tanpa foto?');
      if (!ok) return;
    }

    setSending(true);
    setStatusBanner(null);
    setShowPreview(false);
    try {
      const noteLabel = refundTarget.trim()
        ? `Refund ke: ${refundTarget.trim()}`
        : 'Bukti Refund';
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            logType: 'refund',
            amount: refundAmount > 0 ? refundAmount : undefined,
            note: noteLabel,
            customerName: customerName.trim(),
            phone: normalizedPhonePreview,
            text: messageText.trim(),
            imageDataUrl: receiptDataUrl || undefined,
          },
        }),
      });
      const data = await res.json();
      setLogsRefreshKey((k) => k + 1);

      if (!res.ok) {
        setStatusBanner({
          type: 'err',
          text: data.error || 'Gagal mengirim bukti refund via WhatsApp.',
        });
        return;
      }

      if (selectedRowKey) {
        await saveRefundMark({
          rowKey: selectedRowKey,
          refunded: true,
          source: 'wa',
          customerName: customerName.trim(),
          phone: normalizedPhonePreview,
          amount: refundAmount > 0 ? refundAmount : undefined,
          note: noteLabel,
          silent: true,
        });
      } else {
        void loadRefundSheet();
      }

      setStatusBanner({
        type: 'ok',
        text: `Bukti refund terkirim ke ${customerName.trim()} (${normalizedPhonePreview}) & otomatis ditandai Sudah Refund.`,
      });
    } catch (err: unknown) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal terhubung ke server.',
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-5 print:hidden">
      {/* Header + Auto-Refresh Status */}
      <div className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-lg font-bold text-espresso-900">
            Kirim Bukti Refund (Sync Excel Realtime)
          </h2>
          <p className="text-xs text-espresso-700/70">
            Data diambil langsung dari Spreadsheet Refund baru &amp; otomatis refresh tiap{' '}
            <strong>5 menit</strong> ({formatCountdown(nextRefreshSec)} lagi).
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
            disabled={loadingSheet}
            onClick={() => void loadRefundSheet()}
            className="px-3.5 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition"
          >
            {loadingSheet ? 'Menyinkronkan...' : 'Refresh Sheet Sekarang'}
          </button>
          <a
            href={sheetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3.5 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-xl border border-cream-300 transition"
          >
            Buka Spreadsheet →
          </a>
        </div>
      </div>

      {/* WA Status & Scan QR */}
      <WaConnectBox onStatusChange={() => void loadWaStatus()} />

      {sheetError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-semibold text-red-700">
          {sheetError}
        </div>
      )}

      {statusBanner && (
        <div
          className={`rounded-xl border p-4 text-xs font-semibold ${
            statusBanner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {statusBanner.text}
        </div>
      )}

      {/* Spreadsheet Table (exact Excel columns) */}
      <div className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div>
            <h3 className="text-sm font-bold text-espresso-900">
              Data Refund dari Spreadsheet ({sheetRows.length} baris)
              {sheetRows.length > 0 && (
                <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                  {sheetCounts.refunded} / {sheetCounts.all} Sudah Refund
                </span>
              )}
            </h3>
            <p className="text-[11px] text-espresso-700/70">
              Status otomatis dibaca dari kolom <strong>Status Refund</strong> di Excel (mis. <em>Sudah</em>). Bisa juga terceklis otomatis saat kirim WA atau ditandai manual.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', `Semua (${sheetCounts.all})`],
                ['unrefunded', `Belum Refund (${sheetCounts.unrefunded})`],
                ['refunded', `Sudah Refund (${sheetCounts.refunded})`],
                ['has_target', `Ada Tujuan (${sheetCounts.has_target})`],
                ['no_target', `Belum Isi Tujuan (${sheetCounts.no_target})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSheetFilter(k)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  sheetFilter === k
                    ? 'bg-espresso-800 text-cream-50'
                    : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
                }`}
              >
                {label}
              </button>
            ))}
            <input
              type="text"
              placeholder="Cari nama, no telp, bank..."
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              className="text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
            />
          </div>
        </div>

        {loadingSheet && sheetRows.length === 0 ? (
          <div className="py-10 text-center text-xs text-espresso-700/60">
            Membaca data dari Google Spreadsheet...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-espresso-700/60 bg-cream-50/50 rounded-xl border border-dashed border-cream-300">
            Tidak ada data refund pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96 overflow-y-auto border border-cream-200 rounded-xl">
            <table className="w-full text-xs border-collapse min-w-[920px]">
              <thead className="sticky top-0 bg-cream-100 text-espresso-900 text-left z-10">
                <tr>
                  <th className="p-2.5 w-36">Status Refund</th>
                  <th className="p-2.5">Cap waktu</th>
                  <th className="p-2.5">Nama Lengkap</th>
                  <th className="p-2.5">No Telpon Terdaftar</th>
                  <th className="p-2.5">Bukti Transfer</th>
                  <th className="p-2.5">Total Refund</th>
                  <th className="p-2.5">Refund ke ?</th>
                  <th className="p-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {filteredRows.map((row) => {
                  const isSelected = selectedId === row.id;
                  const isSavingMark = Boolean(savingMarkKeys[row.rowKey]);
                  const refundedTime = formatShortDateTime(row.refundedAt);
                  const dupTime = formatShortDateTime(row.duplicateRefundedAt);
                  return (
                    <tr
                      key={row.id}
                      className={
                        isSelected
                          ? 'bg-rosebrand-50/85'
                          : row.isRefunded
                          ? 'bg-emerald-50/45 hover:bg-emerald-50/75'
                          : 'hover:bg-cream-50/60'
                      }
                    >
                      <td className="p-2.5 whitespace-nowrap">
                        <label className="inline-flex items-start gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={Boolean(row.isRefunded)}
                            disabled={isSavingMark || Boolean(row.sheetStatusRefunded)}
                            title={
                              row.sheetStatusRefunded
                                ? `Diambil dari kolom Status Refund Excel: ${row.sheetStatusRaw || 'Sudah'}`
                                : 'Klik untuk tandai / batalkan status refund'
                            }
                            onChange={(e) =>
                              void handleToggleRefundRow(row, e.target.checked)
                            }
                            className="mt-0.5 h-4 w-4 accent-emerald-600 rounded cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                          />
                          <div className="leading-tight">
                            {row.isRefunded ? (
                              <>
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                  Sudah Refund
                                </span>
                                <span className="block text-[9px] text-emerald-700/80 mt-0.5">
                                  {getRefundSourceLabel(row)}
                                  {refundedTime ? ` • ${refundedTime}` : ''}
                                </span>
                              </>
                            ) : row.duplicateRefundedAt ? (
                              <>
                                <span className="inline-block px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                  No WA sdh refund
                                </span>
                                <span className="block text-[9px] text-amber-700/80 mt-0.5">
                                  {dupTime ? `Kiriman lain • ${dupTime}` : 'Ada baris lain (Excel)'}
                                </span>
                              </>
                            ) : row.sheetStatusRaw ? (
                              <span className="inline-block px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                {row.sheetStatusRaw}
                              </span>
                            ) : (
                              <span className="inline-block px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-cream-100 text-espresso-700/70">
                                Belum
                              </span>
                            )}
                          </div>
                        </label>
                      </td>
                      <td className="p-2.5 whitespace-nowrap text-[11px] text-espresso-700/80">
                        {row.timestamp || '-'}
                      </td>
                      <td className="p-2.5 font-bold text-espresso-900">
                        {row.customerName}
                      </td>
                      <td className="p-2.5 text-[11px]">
                        <p className="font-mono text-espresso-900">{row.phoneRaw || '-'}</p>
                        {row.phoneNormalized && row.phoneNormalized !== row.phoneRaw && (
                          <span className="text-[10px] text-emerald-700 font-mono">
                            WA: {row.phoneNormalized}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        {row.transferProofUrl ? (
                          <a
                            href={row.transferProofUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-rosebrand-600 font-bold hover:underline"
                          >
                            Lihat Bukti →
                          </a>
                        ) : (
                          <span className="text-espresso-700/40">-</span>
                        )}
                      </td>
                      <td className="p-2.5 font-bold text-rosebrand-600 whitespace-nowrap">
                        {row.refundAmount > 0
                          ? formatRupiah(row.refundAmount)
                          : row.refundAmountRaw || '-'}
                      </td>
                      <td className="p-2.5 max-w-[230px]">
                        {row.refundTarget ? (
                          <span className="text-espresso-900 font-semibold">
                            {row.refundTarget}
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                            Belum diisi
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleSelectRow(row)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                            isSelected
                              ? 'bg-espresso-900 text-white'
                              : 'bg-rosebrand-500 hover:bg-rosebrand-600 text-white'
                          }`}
                        >
                          {isSelected ? 'Dipilih' : 'Pilih'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Form + Receipt Upload + WA Message */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Column */}
        <div className="space-y-5">
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="text-sm font-bold text-espresso-900">
                1. Detail Refund (Sesuai Kolom Excel)
              </h3>
              <button
                type="button"
                onClick={handleClearForm}
                className="text-xs font-semibold text-rosebrand-600 hover:underline"
              >
                Reset Form
              </button>
            </div>

            {(capWaktu || transferProofUrl) && (
              <div className="bg-cream-50 border border-cream-200 rounded-lg px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Cap waktu:</strong> {capWaktu || '-'}
                </span>
                {transferProofUrl && (
                  <a
                    href={transferProofUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-rosebrand-600 hover:underline"
                  >
                    Buka Bukti Transfer Customer →
                  </a>
                )}
              </div>
            )}

            {selectedRow && selectedRow.isRefunded && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="text-emerald-900 space-y-0.5">
                  <p className="font-bold">
                    ✓ Customer ini SUDAH DI-REFUND
                  </p>
                  <p className="text-[11px] text-emerald-800/90">
                    Status:{' '}
                    <strong>
                      {selectedRow.refundStatusSource === 'sheet'
                        ? `Kolom Excel "${selectedRow.sheetStatusRaw || 'Sudah'}"`
                        : selectedRow.refundStatusSource === 'wa'
                        ? 'Bukti terkirim via WA'
                        : 'Ditandai manual'}
                    </strong>
                    {selectedRow.refundedAt
                      ? ` • ${formatShortDateTime(selectedRow.refundedAt)}`
                      : ''}
                    . Hati-hati agar tidak terjadi double refund.
                  </p>
                </div>
                {selectedRow.refundStatusSource === 'sheet' ? (
                  <a
                    href={sheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-[11px] font-bold shrink-0 transition"
                  >
                    Ubah di Excel →
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(savingMarkKeys[selectedRow.rowKey])}
                    onClick={() => void handleToggleRefundRow(selectedRow, false)}
                    className="px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-[11px] font-bold shrink-0 transition disabled:opacity-50"
                  >
                    Batalkan Tanda
                  </button>
                )}
              </div>
            )}

            {selectedRow && !selectedRow.isRefunded && selectedRow.duplicateRefundedAt && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="text-amber-900 space-y-0.5">
                  <p className="font-bold">
                    Perhatian: Nomor WA ini sudah pernah di-refund
                  </p>
                  <p className="text-[11px] text-amber-800/90">
                    Ada kiriman lain dengan nomor WA yang sama yang sudah ditandai{' '}
                    <strong>Sudah Refund</strong>
                    {formatShortDateTime(selectedRow.duplicateRefundedAt)
                      ? ` (${formatShortDateTime(selectedRow.duplicateRefundedAt)})`
                      : ' (di Excel / tanda admin)'}
                    .
                  </p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(savingMarkKeys[selectedRow.rowKey])}
                  onClick={() => void handleToggleRefundRow(selectedRow, true)}
                  className="px-3 py-1.5 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-[11px] font-bold shrink-0 transition disabled:opacity-50"
                >
                  Tandai Baris Ini
                </button>
              </div>
            )}

            {selectedRow && !selectedRow.isRefunded && !selectedRow.duplicateRefundedAt && (
              <div className="rounded-xl border border-cream-200 bg-cream-50/60 px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
                <span className="text-espresso-700/80">
                  Status: <strong className="text-espresso-900">Belum di-refund</strong> (akan otomatis terceklis saat dikirim via WA)
                </span>
                <button
                  type="button"
                  disabled={Boolean(savingMarkKeys[selectedRow.rowKey])}
                  onClick={() => void handleToggleRefundRow(selectedRow, true)}
                  className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition disabled:opacity-50"
                >
                  Tandai Sudah Refund
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Nama Lengkap *
                </label>
                <input
                  type="text"
                  placeholder="Contoh: Farrasputri"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  No Telpon Terdaftar / WA *
                </label>
                <input
                  type="text"
                  placeholder="08xxx atau 628xxx"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500 font-mono"
                />
                {phoneInput && (
                  <span className="text-[10px] text-espresso-700/70 block mt-1">
                    Format kirim:{' '}
                    <strong className={normalizedPhonePreview ? 'text-emerald-700' : 'text-red-600'}>
                      {normalizedPhonePreview || 'Belum valid'}
                    </strong>
                    {phoneRawInfo && phoneRawInfo !== phoneInput ? ` (Asli: ${phoneRawInfo})` : ''}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Total Refund (Rp)
                </label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500 font-bold text-rosebrand-600"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Refund ke ? (Bank - Norek - Atas nama / Ewallet - No)
                </label>
                <input
                  type="text"
                  placeholder="Contoh: 1. BCA - 6760709415 - ZHAFIRA FARRAS PUTRI"
                  value={refundTarget}
                  onChange={(e) => setRefundTarget(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>
            </div>
          </div>

          {/* Upload Receipt Screenshot */}
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="text-sm font-bold text-espresso-900">
                2. Upload Gambar Resi / Bukti Refund
              </h3>
              {receiptDataUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setReceiptDataUrl('');
                    setReceiptName('');
                  }}
                  className="text-xs font-semibold text-red-600 hover:underline"
                >
                  Hapus Foto
                </button>
              )}
            </div>

            <div className="border-2 border-dashed border-cream-300 rounded-xl p-5 text-center hover:bg-cream-50 transition relative cursor-pointer">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleFileChange}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              {receiptDataUrl ? (
                <div className="space-y-2 pointer-events-none">
                  <img
                    src={receiptDataUrl}
                    alt="Capture Bukti Refund"
                    className="max-h-64 mx-auto rounded-lg border border-cream-200 shadow-xs object-contain bg-white"
                  />
                  <p className="text-[11px] font-semibold text-emerald-700">
                    Siap dikirim ({receiptName || 'capture-resi.jpg'}) — klik lagi untuk ganti foto
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5 pointer-events-none py-4">
                  <p className="text-xs font-bold text-espresso-900">
                    Klik pilih foto resi / capture m-banking ke sini
                  </p>
                  <p className="text-[11px] text-espresso-700/60">
                    Mendukung JPG, PNG, WebP, atau tekan Ctrl+V untuk paste screenshot langsung.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: WA Message Editor */}
        <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4 h-fit">
          <div className="flex items-center justify-between border-b border-cream-200 pb-2">
            <h3 className="text-sm font-bold text-espresso-900">
              3. Pesan WhatsApp
            </h3>
            {isCustomMessage && (
              <button
                type="button"
                onClick={() => {
                  setIsCustomMessage(false);
                  setMessageText(
                    formatRefundMessageWithTarget({
                      customerName,
                      amount: refundAmount,
                      refundTarget,
                      timestamp: capWaktu,
                    })
                  );
                }}
                className="text-xs font-semibold text-rosebrand-600 hover:underline"
              >
                Pakai Teks Default
              </button>
            )}
          </div>

          <textarea
            rows={10}
            value={messageText}
            onChange={(e) => {
              setIsCustomMessage(true);
              setMessageText(e.target.value);
            }}
            className="w-full text-xs font-mono border border-cream-300 rounded-lg p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
          />

          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            <button
              type="button"
              onClick={handleOpenPreview}
              className="flex-1 px-4 py-2.5 bg-white hover:bg-cream-100 text-espresso-900 border border-cream-300 text-xs sm:text-sm font-bold rounded-xl transition"
            >
              Review Pesan
            </button>
            <button
              type="button"
              disabled={sending || waStatus.status !== 'open'}
              onClick={handleSendRefund}
              className="flex-1 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition"
            >
              {sending ? 'Mengirim ke WhatsApp...' : 'Kirim Pesan + Foto Bukti'}
            </button>
          </div>
          {normalizedPhonePreview && (
            <div className="text-right">
              <a
                href={`https://wa.me/${normalizedPhonePreview}?text=${encodeURIComponent(
                  messageText
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-emerald-700 hover:underline"
              >
                Atau buka chat manual via WA Web (wa.me) →
              </a>
            </div>
          )}
        </div>
      </div>

      {/* Persistent Refund Delivery History */}
      <WaLogsPanel
        defaultType="refund"
        refreshKey={logsRefreshKey}
        title="Log History Pengiriman Bukti Refund (Berhasil / Gagal)"
        compact
      />

      {/* Review / Preview Modal */}
      {showPreview && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowPreview(false)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-2xl w-full p-5 space-y-4 shadow-xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <div>
                <h3 className="font-bold text-sm text-espresso-900">
                  Review Kirim Bukti Refund
                </h3>
                <p className="text-xs text-espresso-700/70">
                  Tujuan: <strong>{customerName}</strong> ({normalizedPhonePreview})
                  {refundTarget ? ` • ${refundTarget}` : ''}
                </p>
              </div>
              <button
                onClick={() => setShowPreview(false)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900"
              >
                Tutup
              </button>
            </div>

            {(selectedRow?.isRefunded || selectedRow?.duplicateRefundedAt) && (
              <div
                className={`rounded-xl border p-3 text-xs font-semibold ${
                  selectedRow?.isRefunded
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-amber-50 border-amber-300 text-amber-900'
                }`}
              >
                {selectedRow?.isRefunded
                  ? `Peringatan: ${selectedRow.customerName} sudah ditandai Sudah Refund (${getRefundSourceLabel(
                      selectedRow
                    )}${
                      selectedRow.refundedAt
                        ? ` • ${formatShortDateTime(selectedRow.refundedAt)}`
                        : ''
                    }). Pastikan tidak double refund.`
                  : `Peringatan: Nomor WA ini sudah pernah ditandai Sudah Refund pada kiriman lain${
                      formatShortDateTime(selectedRow?.duplicateRefundedAt)
                        ? ` (${formatShortDateTime(selectedRow?.duplicateRefundedAt)})`
                        : ' (di Excel / tanda admin)'
                    }.`}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Capture Bukti Refund
                </span>
                {receiptDataUrl ? (
                  <img
                    src={receiptDataUrl}
                    alt="Preview Resi Refund"
                    className="w-full max-h-72 object-contain rounded-xl border border-cream-200 bg-cream-50"
                  />
                ) : (
                  <div className="p-6 text-center text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl">
                    Belum ada foto capture resi yang dipilih.
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Teks Pesan WhatsApp
                </span>
                <div className="text-xs whitespace-pre-wrap bg-cream-50 border border-cream-200 rounded-xl p-3 text-espresso-900 min-h-[180px]">
                  {messageText}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-cream-200">
              <button
                type="button"
                onClick={() => setShowPreview(false)}
                className="px-4 py-2 text-xs font-bold border border-cream-300 rounded-lg hover:bg-cream-100"
              >
                Edit Lagi
              </button>
              <button
                type="button"
                disabled={sending || waStatus.status !== 'open'}
                onClick={handleSendRefund}
                className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-lg"
              >
                {sending ? 'Mengirim...' : 'Kirim Pesan Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
