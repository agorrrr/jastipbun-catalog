'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import type { OrderRecord } from '../lib/types';
import { compressImageFile } from '../lib/image-client';
import {
  formatRefundMessage,
  formatRupiah,
  normalizePhone,
} from '../lib/orders-parser';

interface CustomerOption {
  key: string;
  customerName: string;
  phone: string;
  dpAmount: number;
}

interface WaStatusInfo {
  status: 'close' | 'connecting' | 'qr' | 'open';
  user?: { id?: string; name?: string };
  cloudCached?: boolean;
}

interface SentLog {
  id: string;
  customerName: string;
  phone: string;
  amount: number;
  sentAt: string;
}

export default function RefundSender() {
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [waStatus, setWaStatus] = useState<WaStatusInfo>({ status: 'close' });
  const [loadingInit, setLoadingInit] = useState(true);

  // Customer selection & manual form
  const [listSearch, setListSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [refundAmount, setRefundAmount] = useState<number>(0);

  // Receipt image & message
  const [receiptDataUrl, setReceiptDataUrl] = useState('');
  const [receiptName, setReceiptName] = useState('');
  const [messageText, setMessageText] = useState(() => formatRefundMessage('', 0));
  const [isCustomMessage, setIsCustomMessage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // UI state
  const [showPreview, setShowPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [sentHistory, setSentHistory] = useState<SentLog[]>([]);

  useEffect(() => {
    async function load() {
      try {
        const [ordRes, waRes] = await Promise.all([
          fetch('/api/orders', { cache: 'no-store' }),
          fetch('/api/wa', { cache: 'no-store' }),
        ]);

        if (ordRes.ok) {
          const ordData = await ordRes.json();
          const orders = (ordData?.db?.orders || []) as OrderRecord[];
          const seen = new Map<string, CustomerOption>();

          // Newest first, deduplicated by phone or lowercase name
          for (const ord of [...orders].reverse()) {
            const phone = ord.phoneNormalized || ord.phoneRaw || '';
            const key = phone || ord.customerName.toLowerCase();
            if (!key || seen.has(key)) continue;
            seen.set(key, {
              key,
              customerName: ord.customerName,
              phone,
              dpAmount: Number(ord.dpAmount) || 0,
            });
          }
          setCustomers(Array.from(seen.values()));
        }

        if (waRes.ok) {
          setWaStatus(await waRes.json());
        }
      } catch (err) {
        console.error('RefundSender init error:', err);
      } finally {
        setLoadingInit(false);
      }
    }

    void load();
  }, []);

  // Auto-update simple default text when name or amount changes unless manually edited
  useEffect(() => {
    if (!isCustomMessage) {
      setMessageText(formatRefundMessage(customerName, refundAmount));
    }
  }, [customerName, refundAmount, isCustomMessage]);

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

  function handleSelectCustomer(key: string) {
    setSelectedKey(key);
    const found = customers.find((c) => c.key === key);
    if (!found) return;
    setCustomerName(found.customerName);
    setPhoneInput(found.phone);
    if (found.dpAmount > 0 && refundAmount === 0) {
      setRefundAmount(found.dpAmount);
    }
    setStatusBanner(null);
  }

  function handleClearForm() {
    setSelectedKey('');
    setCustomerName('');
    setPhoneInput('');
    setRefundAmount(0);
    setReceiptDataUrl('');
    setReceiptName('');
    setIsCustomMessage(false);
    setMessageText(formatRefundMessage('', 0));
    setStatusBanner(null);
  }

  const filteredCustomers = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return customers;
    const qDigits = q.replace(/\D/g, '');
    return customers.filter(
      (c) =>
        c.customerName.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && c.phone.includes(qDigits))
    );
  }, [customers, listSearch]);

  const normalizedPhonePreview = normalizePhone(phoneInput);

  function validateBeforeAction(): boolean {
    if (!customerName.trim()) {
      alert('Masukkan Nama Customer dulu.');
      return false;
    }
    if (!normalizedPhonePreview) {
      alert('Nomor WhatsApp tidak valid. Masukkan minimal 9 digit angka.');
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
      alert('WhatsApp Baileys belum terhubung. Hubungkan dulu di tab Orderan.');
      return;
    }
    if (!receiptDataUrl) {
      const ok = confirm('Gambar resi/capture belum diupload. Tetap kirim tanpa foto?');
      if (!ok) return;
    }

    setSending(true);
    setStatusBanner(null);
    setShowPreview(false);
    try {
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            logType: 'refund',
            amount: refundAmount > 0 ? refundAmount : undefined,
            note: 'Bukti Refund',
            customerName: customerName.trim(),
            phone: normalizedPhonePreview,
            text: messageText.trim(),
            imageDataUrl: receiptDataUrl || undefined,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusBanner({
          type: 'err',
          text: data.error || 'Gagal mengirim bukti refund via WhatsApp.',
        });
        return;
      }

      setStatusBanner({
        type: 'ok',
        text: `Bukti refund terkirim ke ${customerName.trim()} (${normalizedPhonePreview}).`,
      });
      setSentHistory((prev) => [
        {
          id: `${Date.now()}`,
          customerName: customerName.trim(),
          phone: normalizedPhonePreview,
          amount: refundAmount,
          sentAt: new Date().toLocaleTimeString('id-ID'),
        },
        ...prev,
      ]);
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
    <div className="space-y-6 print:hidden">
      {/* WA Status Info */}
      <div className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-espresso-900">
            Kirim Bukti Refund ke Customer
          </h2>
          <p className="text-xs text-espresso-700/70">
            Pilih customer dari list orderan atau isi manual, upload resi/capture, lalu preview dan kirim via WhatsApp.
          </p>
        </div>
        <span
          className={`text-[11px] font-bold px-3 py-1 rounded-full self-start sm:self-center shrink-0 ${
            waStatus.status === 'open'
              ? 'bg-emerald-100 text-emerald-800'
              : 'bg-red-100 text-red-700'
          }`}
        >
          {waStatus.status === 'open'
            ? `WA Terhubung (${waStatus.user?.id ? waStatus.user.id.split(':')[0] : 'Aktif'})`
            : 'WA Belum Terhubung'}
        </span>
      </div>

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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Column: Customer Picker + Upload Receipt */}
        <div className="space-y-5">
          {/* Customer Picker / Manual Input */}
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="text-sm font-bold text-espresso-900">
                1. Data Customer Tujuan
              </h3>
              <button
                type="button"
                onClick={handleClearForm}
                className="text-xs font-semibold text-rosebrand-600 hover:underline"
              >
                Reset Form
              </button>
            </div>

            {/* Pick from existing order list */}
            <div className="bg-cream-50 border border-cream-200 rounded-lg p-3 space-y-2">
              <label className="block text-[11px] font-bold text-espresso-800">
                Ambil dari List Orderan ({loadingInit ? '...' : customers.length} customer)
              </label>
              <input
                type="text"
                placeholder="Cari cepat nama atau no HP..."
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
              />
              <select
                value={selectedKey}
                onChange={(e) => handleSelectCustomer(e.target.value)}
                className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-rosebrand-500 font-medium"
              >
                <option value="">-- Pilih dari List atau ketik manual di bawah --</option>
                {filteredCustomers.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.customerName} ({c.phone || 'Tanpa No HP'})
                    {c.dpAmount > 0 ? ` — DP ${formatRupiah(c.dpAmount)}` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Nama Customer *
                </label>
                <input
                  type="text"
                  placeholder="Contoh: Kak Sari"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  No. WhatsApp *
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
                  </span>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-espresso-800 mb-1">
                Nominal Refund (Rp) — Opsional
              </label>
              <input
                type="number"
                min={0}
                step={1000}
                value={refundAmount}
                onChange={(e) => setRefundAmount(Math.max(0, Number(e.target.value) || 0))}
                className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
              />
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

        {/* Right Column: Message Editor & Actions */}
        <div className="space-y-5">
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="text-sm font-bold text-espresso-900">
                3. Pesan WhatsApp
              </h3>
              {isCustomMessage && (
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomMessage(false);
                    setMessageText(formatRefundMessage(customerName, refundAmount));
                  }}
                  className="text-xs font-semibold text-rosebrand-600 hover:underline"
                >
                  Pakai Teks Default
                </button>
              )}
            </div>

            <textarea
              rows={9}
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
          </div>

          {/* Session Sent History */}
          {sentHistory.length > 0 && (
            <div className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs space-y-2">
              <h4 className="text-xs font-bold uppercase text-espresso-700/70">
                Terkirim Sesi Ini ({sentHistory.length})
              </h4>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {sentHistory.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between text-xs bg-emerald-50/60 border border-emerald-200 rounded-lg px-3 py-2"
                  >
                    <div>
                      <strong className="text-espresso-900">{item.customerName}</strong>{' '}
                      <span className="font-mono text-espresso-700">({item.phone})</span>
                    </div>
                    <span className="text-[11px] text-emerald-700 font-semibold">
                      {item.amount > 0 ? `${formatRupiah(item.amount)} • ` : ''}
                      {item.sentAt}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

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
                </p>
              </div>
              <button
                onClick={() => setShowPreview(false)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900"
              >
                Tutup
              </button>
            </div>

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
