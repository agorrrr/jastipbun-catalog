'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { compressImageFile } from '../lib/image-client';
import type { BankAccount } from '../lib/market-types';
import {
  DEFAULT_ONGKIR_INSTRUCTIONS,
  buildOngkirTemplateCsv,
  formatOngkirWaMessage,
  parseOngkirPastedOrCsv,
  parseOngkirTableRows,
  parseRupiahAmount,
  type OngkirRow,
} from '../lib/ongkir-parser';
import { renderOngkirNotaDataUrl } from '../lib/ongkir-nota-client';
import { formatRupiah, normalizePhone } from '../lib/orders-parser';
import type { OrderRecord } from '../lib/types';
import WaConnectBox from './WaConnectBox';
import WaLogsPanel from './WaLogsPanel';
import OngkirSheetPanel from './OngkirSheetPanel';

interface CustomerPick {
  key: string;
  name: string;
  phone: string;
}

const BATCH_CHUNK_SIZE = 5;

export default function OngkirSender() {
  // Store payment / QRIS config
  const [qrisDataUrl, setQrisDataUrl] = useState('');
  const [qrisSourceLabel, setQrisSourceLabel] = useState('');
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [instructions, setInstructions] = useState(DEFAULT_ONGKIR_INSTRUCTIONS);
  const [footerNote, setFooterNote] = useState(
    'Terima kasih sudah jastip di Jastipbunn (@jastipbunn_)'
  );
  const [showNotaConfig, setShowNotaConfig] = useState(false);
  const [savingQris, setSavingQris] = useState(false);
  const qrisFileRef = useRef<HTMLInputElement>(null);

  // Input controls
  const [sourceMode, setSourceMode] = useState<'sheet' | 'manual_excel'>('sheet');
  const [inputMode, setInputMode] = useState<'excel' | 'manual'>('excel');
  const [pasteText, setPasteText] = useState('');
  const excelFileRef = useRef<HTMLInputElement>(null);

  // Manual single row form
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [orderCustomers, setOrderCustomers] = useState<CustomerPick[]>([]);
  const [selectedOrderKey, setSelectedOrderKey] = useState('');

  // Queue state
  const [rows, setRows] = useState<OngkirRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');

  // Sending state
  const [batchSending, setBatchSending] = useState(false);
  const [batchProgress, setBatchProgress] = useState('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Preview Modal
  const [previewRow, setPreviewRow] = useState<OngkirRow | null>(null);
  const [previewPng, setPreviewPng] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewText, setPreviewText] = useState('');
  const [previewSending, setPreviewSending] = useState(false);
  const [logsRefreshKey, setLogsRefreshKey] = useState(0);

  const loadSettingsAndCustomers = useCallback(async () => {
    try {
      const [setRes, ordRes] = await Promise.all([
        fetch('/api/market/admin/settings?includeQrisData=1', { cache: 'no-store' }),
        fetch('/api/orders', { cache: 'no-store' }),
      ]);

      if (setRes.ok) {
        const sData = await setRes.json();
        const s = sData?.settings;
        if (sData?.qrisDataUrl) {
          setQrisDataUrl(sData.qrisDataUrl);
          setQrisSourceLabel('QRIS tersimpan dari Pengaturan Toko');
        } else if (s?.qris_image_url) {
          setQrisDataUrl(s.qris_image_url);
          setQrisSourceLabel('QRIS dari Pengaturan Toko');
        }
        if (Array.isArray(s?.bank_accounts)) {
          setBankAccounts(s.bank_accounts);
        }
        if (s?.payment_instructions?.trim()) {
          setInstructions(
            `${DEFAULT_ONGKIR_INSTRUCTIONS}\n${s.payment_instructions.trim()}`.trim()
          );
        }
      }

      if (ordRes.ok) {
        const oData = await ordRes.json();
        const orders = (oData?.db?.orders || []) as OrderRecord[];
        const seen = new Map<string, CustomerPick>();
        for (const ord of [...orders].reverse()) {
          const phone = ord.phoneNormalized || ord.phoneRaw || '';
          const key = phone || ord.customerName.toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.set(key, { key, name: ord.customerName, phone });
        }
        setOrderCustomers(Array.from(seen.values()));
      }
    } catch (err) {
      console.error('OngkirSender load error:', err);
    }
  }, []);

  useEffect(() => {
    void loadSettingsAndCustomers();
  }, [loadSettingsAndCustomers]);

  const appendRows = useCallback((incoming: OngkirRow[], label: string) => {
    if (incoming.length === 0) {
      setBanner({
        type: 'err',
        text: 'Tidak ada baris valid yang terbaca. Pastikan ada kolom Nama, No WA, dan Total Tagihan Ongkir.',
      });
      return;
    }
    setRows((prev) => [...prev, ...incoming]);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const r of incoming) {
        if (r.phoneNormalized && r.amount > 0) next.add(r.id);
      }
      return next;
    });
    const invalidCount = incoming.filter((r) => !r.phoneNormalized || r.amount <= 0).length;
    setBanner({
      type: invalidCount > 0 ? 'err' : 'ok',
      text: `${incoming.length} data dari ${label} ditambahkan${
        invalidCount > 0
          ? ` (${invalidCount} baris perlu dicek No WA / nominalnya).`
          : ' dan siap dikirim!'
      }`,
    });
  }, []);

  async function handleExcelFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBanner(null);

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx')) {
        const sheetRows = await readSheet(file);
        const parsed = parseOngkirTableRows(sheetRows as unknown[][]);
        appendRows(parsed, file.name);
      } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const text = await file.text();
        const parsed = parseOngkirPastedOrCsv(text);
        appendRows(parsed, file.name);
      } else {
        setBanner({
          type: 'err',
          text: 'Format file belum didukung. Gunakan file .xlsx (Excel), .csv, atau copy-paste langsung ke kotak di bawah.',
        });
      }
    } catch (err) {
      setBanner({
        type: 'err',
        text:
          err instanceof Error
            ? `Gagal membaca file Excel: ${err.message}`
            : 'Gagal membaca file Excel.',
      });
    } finally {
      if (excelFileRef.current) excelFileRef.current.value = '';
    }
  }

  function handleParsePaste() {
    if (!pasteText.trim()) return;
    const parsed = parseOngkirPastedOrCsv(pasteText);
    appendRows(parsed, 'Paste Excel');
    if (parsed.length > 0) setPasteText('');
  }

  function handleDownloadTemplate() {
    const csv = buildOngkirTemplateCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'template-tagihan-ongkir-jastipbunn.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handleAddManual(e: React.FormEvent) {
    e.preventDefault();
    const name = manualName.trim();
    const phoneNorm = normalizePhone(manualPhone);
    const amount = parseRupiahAmount(manualAmount);
    if (!name || !phoneNorm || amount <= 0) {
      setBanner({
        type: 'err',
        text: 'Nama, No. WA valid, dan Total Tagihan Ongkir (> 0) wajib diisi.',
      });
      return;
    }
    const newRow: OngkirRow = {
      id: `ongkir-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      customerName: name,
      phoneRaw: manualPhone.trim(),
      phoneNormalized: phoneNorm,
      amount,
      note: manualNote.trim(),
      status: 'pending',
    };
    appendRows([newRow], 'Input Manual');
    setManualName('');
    setManualPhone('');
    setManualAmount('');
    setManualNote('');
    setSelectedOrderKey('');
  }

  function handlePickOrderCustomer(key: string) {
    setSelectedOrderKey(key);
    const found = orderCustomers.find((c) => c.key === key);
    if (found) {
      setManualName(found.name);
      setManualPhone(found.phone);
    }
  }

  async function handleQrisUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Pilih file gambar QRIS (PNG/JPG/WebP).');
      return;
    }
    const compressed = await compressImageFile(file, 1000, 0.9);
    setQrisDataUrl(compressed);
    setQrisSourceLabel(`QRIS lokal: ${file.name} (belum disimpan ke Pengaturan Toko)`);
    if (qrisFileRef.current) qrisFileRef.current.value = '';
  }

  async function handleSaveQrisToStore() {
    if (!qrisDataUrl.startsWith('data:image/')) {
      alert('Upload gambar QRIS baru terlebih dahulu.');
      return;
    }
    setSavingQris(true);
    try {
      const res = await fetch('/api/market/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qrisDataUrl,
          payment_instructions: instructions,
          bank_accounts: bankAccounts.filter((b) => b.bank || b.number),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal menyimpan QRIS ke pengaturan toko.');
        return;
      }
      setQrisSourceLabel('QRIS tersimpan di Pengaturan Toko');
      setBanner({
        type: 'ok',
        text: 'QRIS & petunjuk pembayaran berhasil disimpan ke Pengaturan Toko!',
      });
    } finally {
      setSavingQris(false);
    }
  }

  function updateRow(id: string, patch: Partial<OngkirRow>) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        if (patch.phoneRaw !== undefined) {
          next.phoneNormalized = normalizePhone(patch.phoneRaw);
        }
        return next;
      })
    );
  }

  function removeRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  async function buildNotaAndText(row: OngkirRow) {
    const text = formatOngkirWaMessage({
      customerName: row.customerName,
      amount: row.amount,
      note: row.note,
      paymentInstructions: instructions,
      bankAccounts,
      hasQris: Boolean(qrisDataUrl),
      footerNote,
    });
    const png = await renderOngkirNotaDataUrl({
      customerName: row.customerName,
      phone: row.phoneNormalized || row.phoneRaw,
      amount: row.amount,
      note: row.note,
      qrisSrc: qrisDataUrl,
      paymentInstructions: instructions,
      bankAccounts,
      footerNote,
    });
    return { text, png };
  }

  async function openPreviewModal(row: OngkirRow) {
    setPreviewRow(row);
    setPreviewLoading(true);
    setPreviewPng('');
    try {
      const { text, png } = await buildNotaAndText(row);
      setPreviewText(text);
      setPreviewPng(png);
    } finally {
      setPreviewLoading(false);
    }
  }

  function downloadDataUrl(dataUrl: string, fileName: string) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async function handleSendSingleFromModal() {
    if (!previewRow || !previewPng) return;
    if (!previewRow.phoneNormalized) {
      alert('Nomor WhatsApp tidak valid.');
      return;
    }
    setPreviewSending(true);
    updateRow(previewRow.id, { status: 'sending', error: undefined });
    try {
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            logType: 'ongkir',
            amount: previewRow.amount,
            note: previewRow.note,
            customerName: previewRow.customerName,
            phone: previewRow.phoneNormalized,
            text: previewText,
            imageDataUrl: previewPng,
          },
        }),
      });
      const data = await res.json();
      setLogsRefreshKey((k) => k + 1);
      if (!res.ok) {
        updateRow(previewRow.id, {
          status: 'failed',
          error: data.error || 'Gagal kirim WA',
        });
        alert(data.error || 'Gagal mengirim nota ongkir via WA.');
        return;
      }
      updateRow(previewRow.id, {
        status: 'sent',
        error: undefined,
        sentAt: new Date().toLocaleTimeString('id-ID'),
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(previewRow.id);
        return next;
      });
      setBanner({
        type: 'ok',
        text: `Nota ongkir ${previewRow.customerName} (${data.phone}) berhasil dikirim!`,
      });
      setPreviewRow(null);
    } finally {
      setPreviewSending(false);
    }
  }

  async function handleBatchSend(targetRows?: OngkirRow[]) {
    const chosen = (
      targetRows || rows.filter((r) => selectedIds.has(r.id))
    ).filter((r) => r.phoneNormalized && r.amount > 0);

    if (chosen.length === 0) {
      setBanner({
        type: 'err',
        text: 'Pilih minimal 1 baris dengan No. WA valid dan nominal ongkir > 0.',
      });
      return;
    }

    if (
      !qrisDataUrl &&
      !confirm(
        'Gambar QRIS Jastipbunn belum terpasang. Tetap kirim nota ongkir tanpa QRIS?'
      )
    ) {
      return;
    }

    setBatchSending(true);
    setBanner(null);
    let okCount = 0;
    let failCount = 0;

    try {
      for (let i = 0; i < chosen.length; i += BATCH_CHUNK_SIZE) {
        const chunk = chosen.slice(i, i + BATCH_CHUNK_SIZE);
        setBatchProgress(
          `Menyiapkan & mengirim ${i + 1}-${Math.min(i + chunk.length, chosen.length)} dari ${chosen.length}...`
        );

        const payloadItems = [];
        for (const r of chunk) {
          updateRow(r.id, { status: 'sending', error: undefined });
          const { text, png } = await buildNotaAndText(r);
          payloadItems.push({
            id: r.id,
            customerName: r.customerName,
            phone: r.phoneNormalized,
            amount: r.amount,
            note: r.note,
            text,
            imageDataUrl: png,
          });
        }

        const res = await fetch('/api/wa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'send_custom_batch',
            payload: { logType: 'ongkir', items: payloadItems },
          }),
        });
        const data = await res.json();
        setLogsRefreshKey((k) => k + 1);

        if (!res.ok) {
          for (const r of chunk) {
            failCount += 1;
            updateRow(r.id, {
              status: 'failed',
              error: data.error || 'Gagal kirim batch WA',
            });
          }
          setBanner({
            type: 'err',
            text: data.error || 'Pengiriman batch gagal. Cek koneksi WhatsApp di atas.',
          });
          break;
        }

        const results = (data.results || []) as Array<{
          id: string;
          ok: boolean;
          error?: string;
        }>;
        const resultMap = new Map(results.map((x) => [x.id, x]));

        for (const r of chunk) {
          const itemRes = resultMap.get(r.id);
          if (itemRes?.ok) {
            okCount += 1;
            updateRow(r.id, {
              status: 'sent',
              error: undefined,
              sentAt: new Date().toLocaleTimeString('id-ID'),
            });
            setSelectedIds((prev) => {
              const next = new Set(prev);
              next.delete(r.id);
              return next;
            });
          } else {
            failCount += 1;
            updateRow(r.id, {
              status: 'failed',
              error: itemRes?.error || 'Gagal kirim WA',
            });
          }
        }
      }

      if (okCount > 0 || failCount > 0) {
        setBanner({
          type: failCount === 0 ? 'ok' : 'err',
          text: `Selesai kirim batch nota ongkir — Berhasil: ${okCount} | Gagal: ${failCount}.`,
        });
      }
    } finally {
      setBatchSending(false);
      setBatchProgress('');
    }
  }

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.customerName.toLowerCase().includes(q) ||
        r.phoneRaw.includes(q) ||
        r.phoneNormalized.includes(q) ||
        r.note.toLowerCase().includes(q)
    );
  }, [rows, searchQuery]);

  const stats = useMemo(() => {
    const totalNominal = rows.reduce((s, r) => s + (r.amount || 0), 0);
    const selectedNominal = rows
      .filter((r) => selectedIds.has(r.id))
      .reduce((s, r) => s + (r.amount || 0), 0);
    return {
      totalRows: rows.length,
      selectedCount: selectedIds.size,
      sentCount: rows.filter((r) => r.status === 'sent').length,
      failedCount: rows.filter((r) => r.status === 'failed').length,
      totalNominal,
      selectedNominal,
    };
  }, [rows, selectedIds]);

  const allVisibleSelected =
    filteredRows.length > 0 && filteredRows.every((r) => selectedIds.has(r.id));

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-espresso-900">
            Kirim Nota Tagihan Ongkir (WA Otomatis + QRIS)
          </h2>
          <p className="text-xs text-espresso-700/70">
            Import batch dari Excel (<strong>Nama, No WA, Total Tagihan Ongkir</strong>) atau input manual. Otomatis kirim nota tulisan &amp; gambar nota berisi <strong>QRIS Jastipbunn</strong> + petunjuk pembayaran.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNotaConfig((v) => !v)}
          className="px-4 py-2 bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold rounded-xl transition shrink-0"
        >
          {showNotaConfig
            ? 'Tutup Setting QRIS & Petunjuk'
            : 'Setting QRIS & Petunjuk Bayar'}
        </button>
      </div>

      {/* WA Status & QR Pairing */}
      <WaConnectBox />

      {/* Notice if QRIS missing */}
      {!qrisDataUrl && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            <strong>QRIS Jastipbunn belum terpasang.</strong> Upload gambar QRIS terlebih dahulu agar otomatis muncul di dalam gambar nota ongkir.
          </span>
          <button
            type="button"
            onClick={() => setShowNotaConfig(true)}
            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg shrink-0"
          >
            Upload QRIS Sekarang
          </button>
        </div>
      )}

      {/* Collapsible Nota Config (QRIS + Petunjuk Pembayaran + Bank + Footer) */}
      {showNotaConfig && (
        <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-cream-200 pb-2">
            <h3 className="text-sm font-bold text-espresso-900">
              Pengaturan Gambar QRIS Jastipbunn &amp; Petunjuk Pembayaran Nota Ongkir
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* QRIS Image */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold text-espresso-800">
                Gambar QRIS Jastipbunn
              </label>
              <input
                ref={qrisFileRef}
                type="file"
                accept="image/*"
                onChange={handleQrisUpload}
                className="hidden"
              />
              <div
                onClick={() => qrisFileRef.current?.click()}
                className="border-2 border-dashed border-cream-300 rounded-xl p-4 text-center cursor-pointer hover:border-rosebrand-400 bg-cream-50/40 transition"
              >
                {qrisDataUrl ? (
                  <img
                    src={qrisDataUrl}
                    alt="QRIS Jastipbunn"
                    className="max-h-56 mx-auto rounded-lg border border-cream-200 bg-white pointer-events-none"
                  />
                ) : (
                  <p className="text-xs text-espresso-700/70 py-8 pointer-events-none">
                    Klik untuk upload gambar QRIS Jastipbunn (.png / .jpg)
                  </p>
                )}
              </div>
              {qrisSourceLabel && (
                <p className="text-[11px] text-espresso-700/70">{qrisSourceLabel}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => qrisFileRef.current?.click()}
                  className="px-3 py-1.5 bg-cream-100 hover:bg-cream-200 border border-cream-300 text-espresso-800 text-xs font-bold rounded-lg"
                >
                  Pilih / Ganti QRIS
                </button>
                <button
                  type="button"
                  disabled={savingQris || !qrisDataUrl.startsWith('data:image/')}
                  onClick={handleSaveQrisToStore}
                  className="px-3 py-1.5 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-40 text-white text-xs font-bold rounded-lg"
                >
                  {savingQris ? 'Menyimpan...' : 'Simpan ke Pengaturan Toko'}
                </button>
              </div>
            </div>

            {/* Instructions + Bank Accounts + Footer */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-espresso-800 mb-1">
                  Petunjuk Pembayaran (tampil di gambar nota &amp; pesan WA)
                </label>
                <textarea
                  rows={5}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-espresso-800">
                    Rekening Bank Opsional (ditampilkan di nota)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setBankAccounts((arr) => [
                        ...arr,
                        { bank: '', number: '', holder: 'Jastipbunn' },
                      ])
                    }
                    className="text-[11px] font-bold text-rosebrand-600 hover:underline"
                  >
                    + Tambah
                  </button>
                </div>
                {bankAccounts.map((acc, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                    <input
                      type="text"
                      placeholder="Bank"
                      value={acc.bank}
                      onChange={(e) =>
                        setBankAccounts((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, bank: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-3 text-xs border border-cream-300 rounded px-2 py-1"
                    />
                    <input
                      type="text"
                      placeholder="No Rekening"
                      value={acc.number}
                      onChange={(e) =>
                        setBankAccounts((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, number: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-4 text-xs border border-cream-300 rounded px-2 py-1"
                    />
                    <input
                      type="text"
                      placeholder="Atas Nama"
                      value={acc.holder}
                      onChange={(e) =>
                        setBankAccounts((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, holder: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-4 text-xs border border-cream-300 rounded px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setBankAccounts((arr) => arr.filter((_, i) => i !== idx))
                      }
                      className="col-span-1 text-xs text-red-600 font-bold"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-espresso-800 mb-1">
                  Catatan Footer Nota
                </label>
                <input
                  type="text"
                  value={footerNote}
                  onChange={(e) => setFooterNote(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Banner */}
      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-semibold border ${
            banner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Source Switcher: Google Sheet Realtime (1 Menit) vs Import Excel / Manual */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSourceMode('sheet')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition ${
            sourceMode === 'sheet'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white border border-cream-300 text-espresso-800 hover:bg-cream-100'
          }`}
        >
          Sync Google Sheet (Otomatis 1 Menit)
        </button>
        <button
          type="button"
          onClick={() => setSourceMode('manual_excel')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition ${
            sourceMode === 'manual_excel'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white border border-cream-300 text-espresso-800 hover:bg-cream-100'
          }`}
        >
          Import Excel / Manual
        </button>
      </div>

      {sourceMode === 'sheet' ? (
        <OngkirSheetPanel
          qrisDataUrl={qrisDataUrl}
          bankAccounts={bankAccounts}
          instructions={instructions}
          footerNote={footerNote}
          onLogsUpdated={() => setLogsRefreshKey((k) => k + 1)}
        />
      ) : (
        <>
      {/* Input Section: Excel Batch / Manual */}
      <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cream-200 pb-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setInputMode('excel')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                inputMode === 'excel'
                  ? 'bg-rosebrand-500 text-white'
                  : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
              }`}
            >
              Batch dari Excel / CSV
            </button>
            <button
              type="button"
              onClick={() => setInputMode('manual')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                inputMode === 'manual'
                  ? 'bg-rosebrand-500 text-white'
                  : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
              }`}
            >
              Input Manual / Satuan
            </button>
          </div>
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="text-xs font-bold text-rosebrand-600 hover:underline"
          >
            Download Template CSV Excel →
          </button>
        </div>

        {inputMode === 'excel' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Upload .xlsx / .csv */}
            <div className="space-y-2">
              <input
                ref={excelFileRef}
                type="file"
                accept=".xlsx,.csv,.tsv,.txt"
                onChange={handleExcelFile}
                className="hidden"
              />
              <div
                onClick={() => excelFileRef.current?.click()}
                className="border-2 border-dashed border-cream-300 rounded-xl p-6 text-center cursor-pointer hover:border-rosebrand-400 bg-cream-50/40 transition space-y-1.5"
              >
                <p className="text-sm font-bold text-espresso-900">
                  Klik untuk Upload File Excel (.xlsx / .csv)
                </p>
                <p className="text-[11px] text-espresso-700/70">
                  Kolom wajib: <strong>Nama</strong>, <strong>No WA</strong>,{' '}
                  <strong>Total Tagihan Ongkir</strong> (opsional: Catatan/Ekspedisi).
                </p>
                <p className="text-[10px] text-espresso-700/55">
                  Urutan kolom bebas selama ada judul header yang jelas.
                </p>
              </div>
            </div>

            {/* Paste from Excel / Google Sheets */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-espresso-800">
                Atau Copy-Paste Baris Langsung dari Excel / Spreadsheet
              </label>
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'Nama\tNo WA\tTotal Tagihan Ongkir\tCatatan\nSari\t081234567890\t15000\tJNE Reg 1kg'}
                className="w-full text-xs font-mono border border-cream-300 rounded-xl p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleParsePaste}
                  disabled={!pasteText.trim()}
                  className="px-4 py-2 bg-espresso-800 hover:bg-espresso-900 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
                >
                  Baca &amp; Masukkan ke Antrean
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleAddManual} className="space-y-3">
            {orderCustomers.length > 0 && (
              <div>
                <label className="block text-[11px] font-bold text-espresso-700/80 mb-1">
                  Pilih Cepat dari List Orderan ({orderCustomers.length} customer) — opsional
                </label>
                <select
                  value={selectedOrderKey}
                  onChange={(e) => handlePickOrderCustomer(e.target.value)}
                  className="w-full sm:max-w-md text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                >
                  <option value="">-- Ketik manual atau pilih customer --</option>
                  {orderCustomers.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.name} ({c.phone || 'tanpa no'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Nama Customer *
                </label>
                <input
                  type="text"
                  required
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Contoh: Sari"
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  No. WhatsApp *
                </label>
                <input
                  type="text"
                  required
                  value={manualPhone}
                  onChange={(e) => setManualPhone(e.target.value)}
                  placeholder="081234567890"
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Total Tagihan Ongkir (Rp) *
                </label>
                <input
                  type="text"
                  required
                  value={manualAmount}
                  onChange={(e) => setManualAmount(e.target.value)}
                  placeholder="15000"
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Catatan / Ekspedisi
                </label>
                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="JNE Reg 1kg (opsional)"
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="px-4 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-lg transition"
              >
                + Tambah ke Antrean Ongkir
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Queue Table & Batch Actions */}
      <div className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-espresso-900">
              Antrean Tagihan Ongkir ({stats.totalRows} customer • Total{' '}
              {formatRupiah(stats.totalNominal)})
            </h3>
            <p className="text-[11px] text-espresso-700/70">
              Dipilih: <strong>{stats.selectedCount}</strong> (
              {formatRupiah(stats.selectedNominal)}) • Terkirim:{' '}
              <strong className="text-emerald-700">{stats.sentCount}</strong> • Gagal:{' '}
              <strong className="text-red-600">{stats.failedCount}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {rows.length > 0 && (
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama / WA..."
                className="text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
              />
            )}
            <button
              type="button"
              disabled={batchSending || stats.selectedCount === 0}
              onClick={() => void handleBatchSend()}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-xl shadow-xs transition"
            >
              {batchSending
                ? batchProgress || 'Mengirim...'
                : `Kirim Batch WA Otomatis (${stats.selectedCount})`}
            </button>
            {rows.length > 0 && (
              <button
                type="button"
                disabled={batchSending}
                onClick={() => {
                  if (confirm('Kosongkan semua antrean tagihan ongkir?')) {
                    setRows([]);
                    setSelectedIds(new Set());
                  }
                }}
                className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-xl border border-red-200 transition"
              >
                Kosongkan
              </button>
            )}
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="text-center py-10 bg-cream-50/50 rounded-xl border border-dashed border-cream-300 text-xs text-espresso-700/65">
            Belum ada antrean. Upload file Excel / CSV, paste baris dari Spreadsheet, atau tambahkan manual di atas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse min-w-[760px]">
              <thead>
                <tr className="bg-cream-100 text-espresso-900 text-left">
                  <th className="p-2.5 rounded-tl-lg w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            filteredRows.forEach((r) => next.add(r.id));
                            return next;
                          });
                        } else {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            filteredRows.forEach((r) => next.delete(r.id));
                            return next;
                          });
                        }
                      }}
                    />
                  </th>
                  <th className="p-2.5">Nama Customer</th>
                  <th className="p-2.5">No. WhatsApp</th>
                  <th className="p-2.5">Total Ongkir (Rp)</th>
                  <th className="p-2.5">Catatan / Ekspedisi</th>
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5 rounded-tr-lg text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {filteredRows.map((row) => {
                  const isValid = Boolean(row.phoneNormalized) && row.amount > 0;
                  const checked = selectedIds.has(row.id);

                  return (
                    <tr key={row.id} className="hover:bg-cream-50/60">
                      <td className="p-2.5 align-middle">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={batchSending}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(row.id);
                              else next.delete(row.id);
                              return next;
                            });
                          }}
                        />
                      </td>
                      <td className="p-2 align-middle">
                        <input
                          type="text"
                          value={row.customerName}
                          onChange={(e) =>
                            updateRow(row.id, { customerName: e.target.value })
                          }
                          className="w-full min-w-[120px] border border-cream-200 rounded px-2 py-1 bg-white font-semibold"
                        />
                      </td>
                      <td className="p-2 align-middle">
                        <input
                          type="text"
                          value={row.phoneRaw}
                          onChange={(e) =>
                            updateRow(row.id, { phoneRaw: e.target.value })
                          }
                          className={`w-full min-w-[125px] font-mono border rounded px-2 py-1 bg-white ${
                            row.phoneNormalized
                              ? 'border-cream-200'
                              : 'border-red-400 bg-red-50'
                          }`}
                        />
                        {row.phoneNormalized ? (
                          <span className="text-[10px] text-espresso-700/55 font-mono block">
                            → {row.phoneNormalized}
                          </span>
                        ) : (
                          <span className="text-[10px] text-red-600 font-semibold block">
                            No. WA belum valid
                          </span>
                        )}
                      </td>
                      <td className="p-2 align-middle">
                        <input
                          type="number"
                          min={0}
                          step={1000}
                          value={row.amount || ''}
                          onChange={(e) =>
                            updateRow(row.id, {
                              amount: Math.max(0, Math.round(Number(e.target.value) || 0)),
                            })
                          }
                          className={`w-28 font-bold border rounded px-2 py-1 bg-white ${
                            row.amount > 0
                              ? 'border-cream-200 text-rosebrand-600'
                              : 'border-red-400 bg-red-50'
                          }`}
                        />
                      </td>
                      <td className="p-2 align-middle">
                        <input
                          type="text"
                          value={row.note}
                          onChange={(e) => updateRow(row.id, { note: e.target.value })}
                          placeholder="Opsional..."
                          className="w-full min-w-[110px] border border-cream-200 rounded px-2 py-1 bg-white"
                        />
                      </td>
                      <td className="p-2.5 align-middle">
                        {row.status === 'sent' ? (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            Terkirim {row.sentAt || ''}
                          </span>
                        ) : row.status === 'sending' ? (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                            Mengirim...
                          </span>
                        ) : row.status === 'failed' ? (
                          <div>
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 border border-red-200">
                              Gagal
                            </span>
                            {row.error && (
                              <p className="text-[10px] text-red-600 max-w-[150px] leading-tight mt-0.5">
                                {row.error}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              isValid
                                ? 'bg-cream-200 text-espresso-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {isValid ? 'Siap Kirim' : 'Perlu Cek'}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={!isValid || batchSending}
                            onClick={() => void openPreviewModal(row)}
                            className="px-2.5 py-1 bg-cream-100 hover:bg-cream-200 disabled:opacity-40 text-espresso-900 font-bold rounded-lg border border-cream-300"
                          >
                            Preview Nota
                          </button>
                          <button
                            type="button"
                            disabled={!isValid || batchSending}
                            onClick={() => void handleBatchSend([row])}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold rounded-lg"
                          >
                            Kirim
                          </button>
                          <button
                            type="button"
                            disabled={batchSending}
                            onClick={() => removeRow(row.id)}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 font-bold rounded-lg"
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
        </>
      )}

      {/* Persistent Delivery History Log */}
      <WaLogsPanel
        defaultType="ongkir"
        refreshKey={logsRefreshKey}
        title="Log History Pengiriman WA (Berhasil / Gagal)"
        compact
      />

      {/* Preview Nota Modal (PNG with QRIS + Editable WA Message) */}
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
                  Preview Nota Tagihan Ongkir — {previewRow.customerName}
                </h3>
                <p className="text-xs text-espresso-700/70">
                  WA: <span className="font-mono">{previewRow.phoneNormalized}</span> • Total:{' '}
                  <strong className="text-rosebrand-600">
                    {formatRupiah(previewRow.amount)}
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
              {/* Rendered PNG Preview */}
              <div className="bg-cream-50 border border-cream-200 rounded-xl p-3 text-center space-y-2">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Gambar Nota (otomatis ikut terkirim ke WA)
                </span>
                {previewLoading ? (
                  <p className="text-xs text-espresso-700/60 py-16">
                    Membuat gambar nota &amp; QRIS...
                  </p>
                ) : previewPng ? (
                  <>
                    <img
                      src={previewPng}
                      alt="Preview Nota Tagihan Ongkir"
                      className="w-full max-h-[460px] object-contain rounded-lg border border-cream-200 bg-white mx-auto"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        downloadDataUrl(
                          previewPng,
                          `nota-ongkir-${previewRow.customerName
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, '-')}.png`
                        )
                      }
                      className="px-3 py-1.5 bg-white hover:bg-cream-100 border border-cream-300 text-espresso-800 text-xs font-bold rounded-lg"
                    >
                      Download Gambar Nota (.png)
                    </button>
                  </>
                ) : null}
              </div>

              {/* Editable WA Caption Text */}
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-espresso-700/70 mb-1">
                    Pesan Tulisan WhatsApp (bisa diedit)
                  </label>
                  <textarea
                    rows={14}
                    value={previewText}
                    onChange={(e) => setPreviewText(e.target.value)}
                    className="w-full text-xs font-mono border border-cream-300 rounded-xl p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(previewText);
                      alert('Pesan teks berhasil disalin.');
                    }}
                    className="px-3 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300"
                  >
                    Copy Teks
                  </button>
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
                    disabled={previewSending || previewLoading || !previewPng}
                    onClick={() => void handleSendSingleFromModal()}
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
