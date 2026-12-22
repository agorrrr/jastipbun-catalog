'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { compressImageFile } from '../lib/image-client';
import { formatRupiah, normalizePhone } from '../lib/orders-parser';
import {
  BOOKING_STATUS_META,
  buildBookingWaMessage,
  type BankAccount,
  type Booking,
  type BookingStatus,
  type ItemAvailability,
  type StoreSettings,
} from '../lib/market-types';
import WaConnectBox from './WaConnectBox';

type AdminFilter =
  | 'all'
  | 'pending_confirmation'
  | 'approved_unpaid'
  | 'payment_submitted'
  | 'paid'
  | 'rejected_empty';

interface BookingDraft {
  items: Record<number, { availability: ItemAvailability; qty_confirmed: number }>;
  shippingFee: number;
  adminNote: string;
}

export default function AdminMarketBookings() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [settings, setSettings] = useState<StoreSettings>({
    id: 1,
    fee_per_item: 15000,
    qris_image_url: '',
    bank_accounts: [],
    payment_instructions: '',
  });
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<AdminFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [drafts, setDrafts] = useState<Record<number, BookingDraft>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  // Payment settings drawer
  const [showPaySettings, setShowPaySettings] = useState(false);
  const [feeInput, setFeeInput] = useState(15000);
  const [banksDraft, setBanksDraft] = useState<BankAccount[]>([]);
  const [instrDraft, setInstrDraft] = useState('');
  const [qrisPreview, setQrisPreview] = useState('');
  const [qrisPendingDataUrl, setQrisPendingDataUrl] = useState('');
  const [clearQrisFlag, setClearQrisFlag] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const qrisFileRef = useRef<HTMLInputElement>(null);

  // WA Preview / Send modal state
  const [waModalBooking, setWaModalBooking] = useState<Booking | null>(null);
  const [waModalText, setWaModalText] = useState('');
  const [waModalNotice, setWaModalNotice] = useState('');
  const [waSendingDirect, setWaSendingDirect] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [bRes, sRes] = await Promise.all([
        fetch('/api/market/admin/bookings', { cache: 'no-store' }),
        fetch('/api/market/admin/settings', { cache: 'no-store' }),
      ]);
      if (bRes.ok) {
        const bData = await bRes.json();
        setBookings(bData.bookings || []);
      }
      if (sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings) {
          setSettings(sData.settings);
          setFeeInput(Number(sData.settings.fee_per_item ?? 15000));
          setBanksDraft(
            Array.isArray(sData.settings.bank_accounts)
              ? sData.settings.bank_accounts
              : []
          );
          setInstrDraft(sData.settings.payment_instructions || '');
          setQrisPreview(sData.settings.qris_image_url || '');
          setQrisPendingDataUrl('');
          setClearQrisFlag(false);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function getDraft(booking: Booking): BookingDraft {
    if (drafts[booking.id]) return drafts[booking.id];
    const map: BookingDraft['items'] = {};
    (booking.items || []).forEach((it) => {
      map[it.id] = {
        availability: it.availability === 'empty' ? 'empty' : 'available',
        qty_confirmed:
          it.availability === 'empty' ? 0 : it.qty_confirmed || it.qty_requested,
      };
    });
    return {
      items: map,
      shippingFee: Number(booking.shipping_fee) || 0,
      adminNote: booking.admin_note || '',
    };
  }

  function patchDraft(
    booking: Booking,
    updater: (cur: BookingDraft) => BookingDraft
  ) {
    setDrafts((prev) => {
      const cur = prev[booking.id] || getDraft(booking);
      return { ...prev, [booking.id]: updater(cur) };
    });
  }

  async function handleQrisUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Pilih file gambar QRIS (JPG/PNG/WebP).');
      return;
    }
    const compressed = await compressImageFile(file, 1000, 0.9);
    setQrisPreview(compressed);
    setQrisPendingDataUrl(compressed);
    setClearQrisFlag(false);
    if (qrisFileRef.current) qrisFileRef.current.value = '';
  }

  async function handleSavePaySettings() {
    setSavingSettings(true);
    try {
      const res = await fetch('/api/market/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fee_per_item: feeInput,
          bank_accounts: banksDraft.filter((b) => b.bank || b.number),
          payment_instructions: instrDraft,
          qrisDataUrl: qrisPendingDataUrl || undefined,
          clearQris: clearQrisFlag || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal menyimpan pengaturan pembayaran.');
        return;
      }
      setSettings(data.settings);
      setShowPaySettings(false);
      alert('Pengaturan QRIS, rekening bank & fee flat berhasil disimpan.');
    } finally {
      setSavingSettings(false);
    }
  }

  function buildDraftWaText(booking: Booking): string {
    const draft = getDraft(booking);
    const items = (booking.items || []).map((it) => {
      const st = draft.items[it.id] || {
        availability: it.availability === 'empty' ? 'empty' : 'available',
        qty_confirmed: it.qty_confirmed,
      };
      return {
        product_name: it.product_name,
        variant: it.variant,
        size: it.size,
        qty_requested: it.qty_requested,
        qty_confirmed: st.availability === 'empty' ? 0 : st.qty_confirmed,
        unit_price: it.unit_price,
        fee_per_item: it.fee_per_item,
        availability: st.availability,
      };
    });
    return buildBookingWaMessage({
      bookingCode: booking.booking_code,
      customerName: booking.customer_name,
      items,
      shippingFee: draft.shippingFee,
      adminNote: draft.adminNote,
    });
  }

  function openWaModal(booking: Booking, notice = '') {
    setWaModalBooking(booking);
    setWaModalText(buildDraftWaText(booking));
    setWaModalNotice(notice);
  }

  async function saveBookingConfirm(
    booking: Booking,
    notifyWa: boolean
  ): Promise<{ ok: boolean; booking?: Booking; waSent?: boolean; waError?: string }> {
    const draft = getDraft(booking);
    setBusyId(booking.id);
    try {
      const payloadItems = Object.entries(draft.items).map(([id, val]) => ({
        id: Number(id),
        availability: val.availability,
        qty_confirmed: val.qty_confirmed,
      }));

      const res = await fetch(`/api/market/admin/bookings/${booking.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm',
          items: payloadItems,
          shippingFee: draft.shippingFee,
          adminNote: draft.adminNote,
          notifyWa,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal menyimpan konfirmasi booking.');
        return { ok: false };
      }
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[booking.id];
        return next;
      });
      await loadAll();
      return {
        ok: true,
        booking: data.booking,
        waSent: Boolean(data.waSent),
        waError: data.waError || '',
      };
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmBooking(booking: Booking, notifyWa: boolean) {
    const res = await saveBookingConfirm(booking, notifyWa);
    if (!res.ok) return;
    if (notifyWa) {
      if (res.waSent) {
        alert(
          `Booking ${booking.booking_code} tersimpan & rincian barang ada/kosong berhasil dikirim ke WA customer.`
        );
      } else {
        openWaModal(
          res.booking || booking,
          `Status booking sudah tersimpan, tetapi WA otomatis gagal (${
            res.waError || 'belum terhubung'
          }). Kamu bisa Scan QR di atas atau langsung klik "Buka WA Web (wa.me)" di bawah.`
        );
      }
    }
  }

  async function handleModalSendWaWeb() {
    if (!waModalBooking) return;
    const phone = normalizePhone(waModalBooking.customer_phone || '');
    if (!phone) {
      alert('Nomor WhatsApp customer tidak valid.');
      return;
    }
    setWaSendingDirect(true);
    try {
      const saved = await saveBookingConfirm(waModalBooking, false);
      if (!saved.ok) return;
      const url = `https://wa.me/${phone}?text=${encodeURIComponent(waModalText)}`;
      window.open(url, '_blank', 'noopener,noreferrer');
      setWaModalBooking(null);
    } finally {
      setWaSendingDirect(false);
    }
  }

  async function handleModalSendBaileys() {
    if (!waModalBooking) return;
    setWaSendingDirect(true);
    setWaModalNotice('');
    try {
      const saved = await saveBookingConfirm(waModalBooking, false);
      if (!saved.ok) return;
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_custom',
          payload: {
            customerName: waModalBooking.customer_name,
            phone: waModalBooking.customer_phone,
            text: waModalText,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setWaModalNotice(
          `Gagal kirim via Baileys (${
            data.error || 'belum terhubung'
          }). Scan QR di kotak Koneksi WA atau pakai tombol "Buka WA Web (wa.me)".`
        );
        return;
      }
      setWaModalBooking(null);
      alert(`Pesan WA berhasil dikirim ke ${waModalBooking.customer_name} (${data.phone}).`);
    } finally {
      setWaSendingDirect(false);
    }
  }

  async function handleMarkPaid(booking: Booking, notifyWa: boolean) {
    const draft = getDraft(booking);
    setBusyId(booking.id);
    try {
      const res = await fetch(`/api/market/admin/bookings/${booking.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'mark_paid',
          adminNote: draft.adminNote,
          notifyWa,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal menandai lunas.');
        return;
      }
      await loadAll();
      if (notifyWa && !data.waSent) {
        alert(`Status LUNAS tersimpan, namun WA gagal: ${data.waError}`);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleRequestReupload(booking: Booking) {
    const reason = prompt(
      'Alasan minta upload ulang bukti transfer:',
      'Foto bukti kurang jelas / nominal belum sesuai.'
    );
    if (reason === null) return;
    setBusyId(booking.id);
    try {
      const res = await fetch(`/api/market/admin/bookings/${booking.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request_reupload', adminNote: reason }),
      });
      if (res.ok) await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookings.filter((b) => {
      if (filterStatus !== 'all' && b.status !== filterStatus) return false;
      if (!q) return true;
      return (
        b.booking_code.toLowerCase().includes(q) ||
        b.customer_name.toLowerCase().includes(q) ||
        b.customer_phone.includes(q) ||
        b.customer_email.toLowerCase().includes(q) ||
        (b.items || []).some((it) => it.product_name.toLowerCase().includes(q))
      );
    });
  }, [bookings, filterStatus, searchQuery]);

  const counts = useMemo(() => {
    return {
      all: bookings.length,
      pending_confirmation: bookings.filter((b) => b.status === 'pending_confirmation')
        .length,
      approved_unpaid: bookings.filter((b) => b.status === 'approved_unpaid').length,
      payment_submitted: bookings.filter((b) => b.status === 'payment_submitted').length,
      paid: bookings.filter((b) => b.status === 'paid').length,
      rejected_empty: bookings.filter((b) => b.status === 'rejected_empty').length,
    };
  }, [bookings]);

  return (
    <div className="space-y-6">
      {/* Top Action Header + Payment Settings Button */}
      <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-espresso-900">
            Approval Booking &amp; Verifikasi Pembayaran
          </h2>
          <p className="text-xs text-espresso-700/70">
            Tandai barang <strong>Tersedia</strong> / <strong>Kosong</strong> per item lalu kirim rinciannya ke WA pemesan.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowPaySettings((v) => !v)}
            className="px-4 py-2 bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold rounded-xl transition"
          >
            {showPaySettings ? 'Tutup Edit QRIS & Rekening' : 'Edit QRIS, Rekening & Fee'}
          </button>
          <button
            onClick={() => void loadAll()}
            className="px-3.5 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-xl border border-cream-300 transition"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Live WhatsApp QR & Connection Status */}
      <WaConnectBox />

      {/* Collapsible Payment Settings (QRIS + Bank Accounts + Flat Fee) */}
      {showPaySettings && (
        <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-5">
          <h3 className="text-sm font-extrabold text-espresso-900 border-b border-cream-200 pb-2">
            Pengaturan QRIS, No. Rekening &amp; Fee Flat
          </h3>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* QRIS Image Upload */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-espresso-800">
                  Gambar QRIS Pembayaran
                </label>
                {qrisPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      setQrisPreview('');
                      setQrisPendingDataUrl('');
                      setClearQrisFlag(true);
                    }}
                    className="text-xs text-red-600 font-semibold hover:underline"
                  >
                    Hapus QRIS
                  </button>
                )}
              </div>
              <div className="border-2 border-dashed border-cream-300 rounded-xl p-4 text-center relative hover:bg-cream-50 cursor-pointer">
                <input
                  ref={qrisFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleQrisUpload}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
                {qrisPreview ? (
                  <img
                    src={qrisPreview}
                    alt="QRIS"
                    className="max-h-56 mx-auto rounded-lg border border-cream-200 bg-white pointer-events-none"
                  />
                ) : (
                  <p className="text-xs text-espresso-700/70 py-8 pointer-events-none">
                    Klik untuk upload gambar QRIS toko (.png / .jpg)
                  </p>
                )}
              </div>
            </div>

            {/* Bank Accounts + Fee + Instructions */}
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-espresso-800 mb-1">
                  Fee Jastip Flat per Item (Rp)
                </label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={feeInput}
                  onChange={(e) => setFeeInput(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-espresso-800">
                    Daftar Rekening Transfer Bank
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setBanksDraft((b) => [...b, { bank: '', number: '', holder: '' }])
                    }
                    className="text-xs font-bold text-rosebrand-600 hover:underline"
                  >
                    + Tambah Rekening
                  </button>
                </div>

                {banksDraft.map((acc, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      placeholder="Bank"
                      value={acc.bank}
                      onChange={(e) =>
                        setBanksDraft((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, bank: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-3 text-xs border border-cream-300 rounded-lg px-2 py-1.5"
                    />
                    <input
                      type="text"
                      placeholder="No Rekening"
                      value={acc.number}
                      onChange={(e) =>
                        setBanksDraft((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, number: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-4 text-xs border border-cream-300 rounded-lg px-2 py-1.5 font-mono"
                    />
                    <input
                      type="text"
                      placeholder="Atas Nama"
                      value={acc.holder}
                      onChange={(e) =>
                        setBanksDraft((arr) =>
                          arr.map((row, i) =>
                            i === idx ? { ...row, holder: e.target.value } : row
                          )
                        )
                      }
                      className="col-span-4 text-xs border border-cream-300 rounded-lg px-2 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setBanksDraft((arr) => arr.filter((_, i) => i !== idx))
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
                  Instruksi Pembayaran
                </label>
                <textarea
                  rows={2}
                  value={instrDraft}
                  onChange={(e) => setInstrDraft(e.target.value)}
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-2 border-t border-cream-200">
            <button
              type="button"
              disabled={savingSettings}
              onClick={handleSavePaySettings}
              className="px-5 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-xl shadow-xs transition"
            >
              {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan Pembayaran'}
            </button>
          </div>
        </div>
      )}

      {/* Search & Status Tabs */}
      <div className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs space-y-3">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Cari kode booking, nama customer, no WA, atau nama produk..."
          className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
        />

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `Semua (${counts.all})`],
              ['pending_confirmation', `Perlu Konfirmasi (${counts.pending_confirmation})`],
              ['approved_unpaid', `Siap Dibayar (${counts.approved_unpaid})`],
              ['payment_submitted', `Cek Bukti Bayar (${counts.payment_submitted})`],
              ['paid', `Lunas (${counts.paid})`],
              ['rejected_empty', `Kosong (${counts.rejected_empty})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setFilterStatus(k)}
              className={`text-xs px-3 py-1.5 rounded-lg font-semibold transition ${
                filterStatus === k
                  ? 'bg-espresso-800 text-cream-50'
                  : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Bookings Cards */}
      {loading ? (
        <div className="bg-white rounded-xl border border-cream-200 p-10 text-center text-sm text-espresso-700/60">
          Memuat daftar booking marketplace...
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-cream-200 p-10 text-center text-sm text-espresso-700/60">
          Belum ada booking customer pada filter ini.
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((booking) => {
            const draft = getDraft(booking);
            const meta =
              BOOKING_STATUS_META[booking.status as BookingStatus] ||
              BOOKING_STATUS_META.pending_confirmation;
            const items = booking.items || [];
            const isBusy = busyId === booking.id;

            // Compute live preview totals based on draft availability/qty
            let draftGoods = 0;
            let draftFee = 0;
            items.forEach((it) => {
              const st = draft.items[it.id] || {
                availability: it.availability === 'empty' ? 'empty' : 'available',
                qty_confirmed: it.qty_confirmed,
              };
              if (st.availability !== 'empty' && st.qty_confirmed > 0) {
                draftGoods += Number(it.unit_price) * st.qty_confirmed;
                draftFee += Number(it.fee_per_item) * st.qty_confirmed;
              }
            });
            const draftTotal = draftGoods + draftFee + (Number(draft.shippingFee) || 0);

            return (
              <div
                key={booking.id}
                className="bg-white rounded-xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-cream-200 pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-black text-espresso-900">
                        {booking.booking_code}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-xs text-espresso-800">
                      <strong>{booking.customer_name}</strong> • WA:{' '}
                      <span className="font-mono">{booking.customer_phone}</span> •{' '}
                      {booking.customer_email}
                    </p>
                    {booking.customer_note && (
                      <p className="text-[11px] text-amber-800 bg-amber-50 px-2.5 py-1 rounded inline-block">
                        Catatan Customer: {booking.customer_note}
                      </p>
                    )}
                  </div>

                  <div className="text-left sm:text-right">
                    <span className="text-[10px] uppercase font-bold text-espresso-700/60 block">
                      Total Tagihan
                    </span>
                    <span className="text-lg font-black text-rosebrand-600">
                      {formatRupiah(draftTotal)}
                    </span>
                  </div>
                </div>

                {/* Items Checklist for Admin */}
                <div className="space-y-2">
                  {items.map((it) => {
                    const rowState = draft.items[it.id] || {
                      availability: it.availability === 'empty' ? 'empty' : 'available',
                      qty_confirmed: it.qty_confirmed,
                    };
                    const isEmpty = rowState.availability === 'empty';
                    const rowSub = isEmpty
                      ? 0
                      : (Number(it.unit_price) + Number(it.fee_per_item)) *
                        rowState.qty_confirmed;

                    return (
                      <div
                        key={it.id}
                        className={`grid grid-cols-1 md:grid-cols-12 gap-2 items-center p-2.5 rounded-xl border ${
                          isEmpty
                            ? 'bg-red-50/40 border-red-200 opacity-75'
                            : 'bg-cream-50/50 border-cream-200'
                        }`}
                      >
                        <div className="md:col-span-5 flex items-center gap-2.5">
                          <img
                            src={it.product_image_url || '/logo.jpg'}
                            alt={it.product_name}
                            className="w-11 h-11 rounded-lg object-cover border border-cream-200 bg-white shrink-0"
                          />
                          <div className="min-w-0">
                            <p
                              className={`text-xs font-bold text-espresso-900 truncate ${
                                isEmpty ? 'line-through' : ''
                              }`}
                            >
                              {it.product_name}
                            </p>
                            <p className="text-[11px] text-espresso-700/75">
                              {[it.variant, it.size ? `Size ${it.size}` : '']
                                .filter(Boolean)
                                .join(' • ')}
                            </p>
                            {it.note && (
                              <p className="text-[10px] text-espresso-700/70 italic">
                                {it.note}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="md:col-span-2 text-xs">
                          <span className="text-[10px] text-espresso-700/60 block">
                            Harga + Fee
                          </span>
                          <strong>
                            {formatRupiah(it.unit_price)} + {formatRupiah(it.fee_per_item)}
                          </strong>
                        </div>

                        <div className="md:col-span-2 flex items-center gap-2">
                          <label className="text-[10px] text-espresso-700/60">
                            Dapat:
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={it.qty_requested}
                            disabled={isEmpty}
                            value={isEmpty ? 0 : rowState.qty_confirmed}
                            onChange={(e) => {
                              const q = Math.max(
                                0,
                                Math.min(it.qty_requested, Number(e.target.value) || 0)
                              );
                              patchDraft(booking, (cur) => ({
                                ...cur,
                                items: {
                                  ...cur.items,
                                  [it.id]: {
                                    availability: q === 0 ? 'empty' : 'available',
                                    qty_confirmed: q,
                                  },
                                },
                              }));
                            }}
                            className="w-14 text-xs border border-cream-300 rounded px-2 py-1 bg-white"
                          />
                          <span className="text-[11px] text-espresso-700/60">
                            / {it.qty_requested}
                          </span>
                        </div>

                        <div className="md:col-span-2 flex gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              patchDraft(booking, (cur) => ({
                                ...cur,
                                items: {
                                  ...cur.items,
                                  [it.id]: {
                                    availability: 'available',
                                    qty_confirmed: it.qty_requested,
                                  },
                                },
                              }))
                            }
                            className={`flex-1 py-1 text-[11px] font-bold rounded-lg transition ${
                              !isEmpty
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white border border-cream-300 text-espresso-700'
                            }`}
                          >
                            Tersedia
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              patchDraft(booking, (cur) => ({
                                ...cur,
                                items: {
                                  ...cur.items,
                                  [it.id]: {
                                    availability: 'empty',
                                    qty_confirmed: 0,
                                  },
                                },
                              }))
                            }
                            className={`flex-1 py-1 text-[11px] font-bold rounded-lg transition ${
                              isEmpty
                                ? 'bg-red-600 text-white'
                                : 'bg-white border border-cream-300 text-espresso-700'
                            }`}
                          >
                            Kosong
                          </button>
                        </div>

                        <div className="md:col-span-1 text-right text-xs font-black text-espresso-900">
                          {formatRupiah(rowSub)}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Ongkir & Admin Note */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-cream-200">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-espresso-700/60 mb-1">
                      Ongkir (Rp) — 0 jika diluar ongkir
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={1000}
                      value={draft.shippingFee}
                      onChange={(e) =>
                        patchDraft(booking, (cur) => ({
                          ...cur,
                          shippingFee: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/40"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold uppercase text-espresso-700/60 mb-1">
                      Catatan Admin untuk Customer
                    </label>
                    <input
                      type="text"
                      value={draft.adminNote}
                      onChange={(e) =>
                        patchDraft(booking, (cur) => ({
                          ...cur,
                          adminNote: e.target.value,
                        }))
                      }
                      placeholder="Contoh: Barang ready semua, silakan bayar via QRIS..."
                      className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/40"
                    />
                  </div>
                </div>

                {/* Submitted Proof Preview */}
                {booking.payment_proof_url && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-blue-50/70 border border-blue-200 rounded-xl p-3">
                    <div className="flex items-center gap-3">
                      <img
                        src={booking.payment_proof_url}
                        alt="Bukti Transfer Customer"
                        className="w-16 h-16 object-cover rounded-lg border border-blue-200 bg-white"
                      />
                      <div className="text-xs">
                        <p className="font-bold text-blue-900">
                          Bukti Bayar via {booking.payment_method.toUpperCase()}
                        </p>
                        <a
                          href={booking.payment_proof_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-rosebrand-600 font-bold hover:underline"
                        >
                          Buka Gambar Full →
                        </a>
                      </div>
                    </div>

                    {booking.status === 'payment_submitted' && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          disabled={isBusy}
                          onClick={() => handleRequestReupload(booking)}
                          className="px-3 py-1.5 text-xs font-bold bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-lg"
                        >
                          Minta Upload Ulang
                        </button>
                        <button
                          disabled={isBusy}
                          onClick={() => handleMarkPaid(booking, false)}
                          className="px-3.5 py-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg"
                        >
                          Konfirmasi Lunas
                        </button>
                        <button
                          disabled={isBusy}
                          onClick={() => handleMarkPaid(booking, true)}
                          className="px-3.5 py-1.5 text-xs font-bold bg-emerald-800 hover:bg-emerald-900 text-white rounded-lg"
                        >
                          Lunas &amp; Info WA
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Booking Confirmation Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-cream-200">
                  <div className="text-[11px] text-espresso-700/75 flex flex-wrap gap-x-3">
                    <span>Barang: {formatRupiah(draftGoods)}</span>
                    <span>Fee: {formatRupiah(draftFee)}</span>
                    <span>Ongkir: {formatRupiah(draft.shippingFee)}</span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openWaModal(booking)}
                      className="px-3 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-300 text-espresso-900 text-xs font-bold rounded-lg transition"
                    >
                      Preview &amp; Kirim WA Web
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => handleConfirmBooking(booking, false)}
                      className="px-3.5 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
                    >
                      {isBusy
                        ? 'Menyimpan...'
                        : booking.status === 'pending_confirmation'
                        ? 'Simpan Status'
                        : 'Update Stok & Total'}
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => handleConfirmBooking(booking, true)}
                      className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
                    >
                      Simpan &amp; Kirim WA Otomatis
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Preview & Send WA Modal */}
      {waModalBooking && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setWaModalBooking(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-lg w-full p-5 sm:p-6 shadow-2xl space-y-4 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-cream-200 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-espresso-900">
                  Kirim Info Ketersediaan Barang via WA
                </h3>
                <p className="text-xs text-espresso-700/70">
                  Ke: <strong>{waModalBooking.customer_name}</strong> ({waModalBooking.customer_phone}) •{' '}
                  <span className="font-mono">{waModalBooking.booking_code}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWaModalBooking(null)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900 px-2 py-1"
              >
                Tutup
              </button>
            </div>

            {waModalNotice && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3 text-xs">
                {waModalNotice}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold uppercase text-espresso-700/70">
                Isi Pesan WhatsApp (memuat daftar barang yang ADA &amp; yang KOSONG — bisa diedit):
              </label>
              <textarea
                rows={12}
                value={waModalText}
                onChange={(e) => setWaModalText(e.target.value)}
                className="w-full text-xs font-mono border border-cream-300 rounded-xl p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-cream-200">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(waModalText);
                  alert('Pesan WA berhasil disalin!');
                }}
                className="px-3 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
              >
                Copy Pesan
              </button>
              <button
                type="button"
                disabled={waSendingDirect}
                onClick={handleModalSendBaileys}
                className="px-3.5 py-2 bg-espresso-800 hover:bg-espresso-900 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition"
              >
                {waSendingDirect ? 'Memproses...' : 'Kirim Otomatis (Baileys)'}
              </button>
              <button
                type="button"
                disabled={waSendingDirect}
                onClick={handleModalSendWaWeb}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition"
              >
                Simpan Status &amp; Buka WA Web (wa.me)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
