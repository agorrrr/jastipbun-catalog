'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import AuthModal from '../components/AuthModal';
import { compressImageFile } from '../lib/image-client';
import { formatRupiah } from '../lib/orders-parser';
import {
  BOOKING_STATUS_META,
  CHECKOUT_ENABLED,
  type Booking,
  type BookingStatus,
  type CustomerProfile,
  type StoreSettings,
} from '../lib/market-types';

type FilterStatus =
  | 'all'
  | 'pending_confirmation'
  | 'approved_unpaid'
  | 'payment_submitted'
  | 'paid';

interface MidtransPublicConfig {
  enabled: boolean;
  isProduction: boolean;
  clientKey: string;
  snapJsUrl: string;
}

declare global {
  interface Window {
    snap?: {
      pay: (
        token: string,
        callbacks?: {
          onSuccess?: (result: unknown) => void;
          onPending?: (result: unknown) => void;
          onError?: (result: unknown) => void;
          onClose?: () => void;
        }
      ) => void;
    };
  }
}

export default function CustomerAccountPage() {
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [midtrans, setMidtrans] = useState<MidtransPublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('all');
  const [authModalOpen, setAuthModalOpen] = useState(false);

  // Payment Checkout Modal State
  const [payTarget, setPayTarget] = useState<Booking | null>(null);
  const [payMethod, setPayMethod] = useState<'qris' | 'transfer'>('qris');
  const [proofDataUrl, setProofDataUrl] = useState('');
  const [proofName, setProofName] = useState('');
  const [submittingPay, setSubmittingPay] = useState(false);
  const [startingMidtrans, setStartingMidtrans] = useState(false);
  const proofFileRef = useRef<HTMLInputElement>(null);

  const loadAccountAndBookings = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch('/api/market/auth/me', { cache: 'no-store' });
      const meData = await meRes.json();
      if (!meData?.user) {
        setCustomer(null);
        setBookings([]);
        return;
      }
      setCustomer(meData.user);

      const bookRes = await fetch('/api/market/bookings', { cache: 'no-store' });
      if (bookRes.ok) {
        const bookData = await bookRes.json();
        setBookings(bookData.bookings || []);
        if (bookData.settings) setSettings(bookData.settings);
        if (bookData.midtrans) setMidtrans(bookData.midtrans);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!midtrans?.enabled || !midtrans.clientKey || !midtrans.snapJsUrl) return;
    const existing = document.getElementById('midtrans-snap-script') as HTMLScriptElement | null;
    if (existing) return;
    const s = document.createElement('script');
    s.id = 'midtrans-snap-script';
    s.src = midtrans.snapJsUrl;
    s.setAttribute('data-client-key', midtrans.clientKey);
    s.async = true;
    document.body.appendChild(s);
  }, [midtrans]);

  async function syncMidtransStatus(bookingId: number, orderId: string) {
    try {
      const res = await fetch(`/api/market/bookings/${bookingId}/midtrans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync', orderId }),
      });
      const data = await res.json().catch(() => ({}));
      await loadAccountAndBookings();
      if (data.paid) {
        setPayTarget(null);
        alert('Pembayaran Midtrans berhasil & status otomatis Lunas!');
      } else if (data.status === 'pending') {
        alert('Menunggu pembayaran selesai. Setelah dibayar, status akan terupdate otomatis.');
      }
    } catch {
      await loadAccountAndBookings();
    }
  }

  async function handlePayWithMidtrans(booking: Booking) {
    setStartingMidtrans(true);
    try {
      const res = await fetch(`/api/market/bookings/${booking.id}/midtrans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        alert(data.error || 'Gagal membuka pembayaran Midtrans.');
        return;
      }

      if (window.snap?.pay) {
        window.snap.pay(data.token, {
          onSuccess: () => void syncMidtransStatus(booking.id, data.orderId),
          onPending: () => void syncMidtransStatus(booking.id, data.orderId),
          onError: () => alert('Pembayaran Midtrans gagal atau dibatalkan.'),
          onClose: () => void syncMidtransStatus(booking.id, data.orderId),
        });
      } else if (data.redirectUrl) {
        window.open(data.redirectUrl, '_blank', 'noopener,noreferrer');
      } else {
        alert('Script Midtrans belum siap. Silakan muat ulang halaman lalu coba lagi.');
      }
    } finally {
      setStartingMidtrans(false);
    }
  }

  useEffect(() => {
    void loadAccountAndBookings();
  }, [loadAccountAndBookings]);

  const filteredBookings = useMemo(() => {
    if (filterStatus === 'all') return bookings;
    return bookings.filter((b) => b.status === filterStatus);
  }, [bookings, filterStatus]);

  async function handleProofFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Pilih file gambar bukti bayar (JPG/PNG/WebP).');
      return;
    }
    const compressed = await compressImageFile(file, 1400, 0.85);
    setProofDataUrl(compressed);
    setProofName(file.name);
    if (proofFileRef.current) proofFileRef.current.value = '';
  }

  async function handleSubmitPayment() {
    if (!payTarget) return;
    if (!proofDataUrl) {
      alert('Upload foto bukti transfer / QRIS terlebih dahulu.');
      return;
    }
    setSubmittingPay(true);
    try {
      const res = await fetch(`/api/market/bookings/${payTarget.id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pay',
          paymentMethod: payMethod,
          imageDataUrl: proofDataUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal mengirim bukti pembayaran.');
        return;
      }
      setPayTarget(null);
      setProofDataUrl('');
      setProofName('');
      await loadAccountAndBookings();
      alert('Bukti pembayaran berhasil dikirim! Admin akan segera memverifikasi.');
    } finally {
      setSubmittingPay(false);
    }
  }

  async function handleCancelBooking(booking: Booking) {
    if (!confirm(`Batalkan booking ${booking.booking_code}?`)) return;
    const res = await fetch(`/api/market/bookings/${booking.id}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' }),
    });
    if (res.ok) {
      await loadAccountAndBookings();
    } else {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Gagal membatalkan booking.');
    }
  }

  async function handleLogout() {
    await fetch('/api/market/auth/logout', { method: 'POST' });
    setCustomer(null);
    setBookings([]);
  }

  function openPayModal(booking: Booking) {
    setPayTarget(booking);
    setPayMethod(settings?.qris_image_url ? 'qris' : 'transfer');
    setProofDataUrl('');
    setProofName('');
  }

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-cream-200 p-12 text-center text-sm text-espresso-700/60">
        Memuat akun &amp; pesanan...
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="max-w-md mx-auto my-10 bg-white rounded-2xl border border-cream-200 p-7 text-center space-y-4 shadow-xs">
        <img
          src="/logo.jpg"
          alt="Jastipbunn"
          className="w-16 h-16 rounded-full mx-auto border border-rosebrand-500/40"
        />
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-espresso-900">
            Akun &amp; Pesanan Saya
          </h1>
          <p className="text-xs text-espresso-700/70">
            Masuk atau daftar akun dengan Email &amp; No. WhatsApp untuk melihat status konfirmasi admin dan melanjutkan pembayaran QRIS / Transfer.
          </p>
        </div>

        <button
          onClick={() => setAuthModalOpen(true)}
          className="w-full py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-sm font-bold rounded-xl shadow-xs transition"
        >
          Masuk / Daftar Pelanggan
        </button>

        <Link
          href="/"
          className="inline-block text-xs font-semibold text-espresso-700 hover:underline"
        >
          ← Kembali ke Katalog Belanja
        </Link>

        <AuthModal
          open={authModalOpen}
          onClose={() => setAuthModalOpen(false)}
          onSuccess={() => void loadAccountAndBookings()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 max-w-4xl mx-auto">
      {/* Account Card */}
      <div className="bg-white rounded-2xl border border-cream-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="text-[10px] font-bold uppercase tracking-wider text-rosebrand-600">
            Akun Pelanggan Jastipbunn
          </span>
          <h1 className="text-lg sm:text-xl font-black text-espresso-900">
            {customer.full_name}
          </h1>
          <p className="text-xs text-espresso-700/75">
            {customer.email} • WA: <strong className="font-mono">{customer.phone_normalized}</strong>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/keranjang"
            className="px-4 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-900 text-xs font-bold rounded-xl border border-cream-300 transition"
          >
            List Keranjang
          </Link>
          <Link
            href="/"
            className="px-4 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-xl transition"
          >
            + Lihat Katalog
          </Link>
          <button
            onClick={handleLogout}
            className="px-3.5 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-xl border border-cream-300 transition"
          >
            Keluar
          </button>
        </div>
      </div>

      {!CHECKOUT_ENABLED && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3.5 text-xs leading-relaxed">
          Fitur checkout &amp; pembayaran sedang dinonaktifkan sementara (mode katalog). Barang yang kamu simpan tetap bisa dilihat di halaman{' '}
          <Link href="/keranjang" className="font-bold underline">
            List Keranjang
          </Link>{' '}
          beserta estimasi harganya.
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['all', `Semua (${bookings.length})`],
            [
              'pending_confirmation',
              `Menunggu Admin (${bookings.filter((b) => b.status === 'pending_confirmation').length})`,
            ],
            [
              'approved_unpaid',
              `Siap Dibayar (${bookings.filter((b) => b.status === 'approved_unpaid').length})`,
            ],
            [
              'payment_submitted',
              `Verifikasi Bayar (${bookings.filter((b) => b.status === 'payment_submitted').length})`,
            ],
            ['paid', `Lunas (${bookings.filter((b) => b.status === 'paid').length})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setFilterStatus(k)}
            className={`text-xs px-3.5 py-1.5 rounded-xl font-semibold transition ${
              filterStatus === k
                ? 'bg-espresso-800 text-cream-50'
                : 'bg-white text-espresso-800 border border-cream-200 hover:bg-cream-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Bookings List */}
      {filteredBookings.length === 0 ? (
        <div className="bg-white rounded-xl border border-cream-200 p-10 text-center space-y-2">
          <p className="text-sm font-bold text-espresso-900">Belum ada booking pada tab ini.</p>
          <Link href="/" className="inline-block text-xs font-bold text-rosebrand-600 hover:underline">
            Lihat Katalog &amp; Mulai Belanja →
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredBookings.map((booking) => {
            const meta =
              BOOKING_STATUS_META[booking.status as BookingStatus] ||
              BOOKING_STATUS_META.pending_confirmation;
            const items = booking.items || [];

            return (
              <div
                key={booking.id}
                className="bg-white rounded-2xl border border-cream-200 p-4 sm:p-5 shadow-xs space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-cream-200 pb-3">
                  <div>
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
                    <p className="text-[11px] text-espresso-700/75 mt-1">{meta.desc}</p>
                  </div>

                  <div className="text-left sm:text-right">
                    <span className="text-[10px] uppercase font-bold text-espresso-700/60 block">
                      {booking.shipping_fee > 0
                        ? 'Total Tagihan'
                        : 'Total Tagihan (Diluar Ongkir)'}
                    </span>
                    <span className="text-lg font-black text-rosebrand-600">
                      {formatRupiah(booking.total_payable)}
                    </span>
                  </div>
                </div>

                {/* Booking Items */}
                <div className="space-y-2">
                  {items.map((it) => {
                    const isEmpty = it.availability === 'empty';
                    const isReady = it.availability === 'available';
                    const qtyShow = isEmpty ? it.qty_requested : it.qty_confirmed;
                    const rowSub = isEmpty
                      ? 0
                      : (it.unit_price + it.fee_per_item) * qtyShow;

                    return (
                      <div
                        key={it.id}
                        className={`flex items-center gap-3 p-2.5 rounded-xl border ${
                          isEmpty
                            ? 'bg-red-50/40 border-red-200/70 opacity-70'
                            : 'bg-cream-50/50 border-cream-200'
                        }`}
                      >
                        <img
                          src={it.product_image_url || '/logo.jpg'}
                          alt={it.product_name}
                          className="w-12 h-12 rounded-lg object-cover border border-cream-200 bg-white shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-xs font-bold text-espresso-900 ${
                                isEmpty ? 'line-through' : ''
                              }`}
                            >
                              {it.product_name}
                            </span>
                            {isReady && (
                              <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded">
                                Tersedia ({it.qty_confirmed}x)
                              </span>
                            )}
                            {isEmpty && (
                              <span className="text-[10px] font-bold bg-red-100 text-red-700 px-2 py-0.5 rounded">
                                Kosong / Habis
                              </span>
                            )}
                            {it.availability === 'pending' && (
                              <span className="text-[10px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded">
                                Sedang Dicek Admin
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-espresso-700/75">
                            {[it.variant, it.size ? `Size ${it.size}` : '', `${qtyShow}x`]
                              .filter(Boolean)
                              .join(' • ')}
                          </p>
                          <p className="text-[11px] text-espresso-800">
                            {isEmpty
                              ? 'Tidak ditagihkan (Rp 0)'
                              : `Harga ${formatRupiah(it.unit_price)} + Fee ${formatRupiah(it.fee_per_item)}`}
                          </p>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="text-xs font-black text-espresso-900">
                            {formatRupiah(rowSub)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Price Breakdown & Notes */}
                <div className="bg-cream-50 border border-cream-200 rounded-xl p-3 text-xs space-y-1">
                  <div className="flex justify-between text-espresso-700">
                    <span>Subtotal Harga Barang</span>
                    <span>{formatRupiah(booking.subtotal_goods)}</span>
                  </div>
                  <div className="flex justify-between text-espresso-700">
                    <span>Total Fee Jastip ({formatRupiah(booking.fee_per_item)}/item)</span>
                    <span>{formatRupiah(booking.total_fee)}</span>
                  </div>
                  {booking.shipping_fee > 0 && (
                    <div className="flex justify-between text-espresso-700">
                      <span>Ongkir</span>
                      <span>{formatRupiah(booking.shipping_fee)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-black text-sm text-espresso-900 pt-1 border-t border-cream-200">
                    <span>Total Bayar</span>
                    <span className="text-rosebrand-600">
                      {formatRupiah(booking.total_payable)}
                    </span>
                  </div>
                </div>

                {booking.admin_note && (
                  <p className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2">
                    <strong>Catatan Admin:</strong> {booking.admin_note}
                  </p>
                )}

                {booking.payment_proof_url && (
                  <div className="flex items-center gap-3 bg-blue-50/50 border border-blue-200 rounded-xl p-3">
                    <img
                      src={booking.payment_proof_url}
                      alt="Bukti Bayar"
                      className="w-14 h-14 object-cover rounded-lg border border-blue-200 bg-white"
                    />
                    <div className="text-xs">
                      <p className="font-bold text-blue-900">
                        Bukti Pembayaran ({booking.payment_method.toUpperCase()})
                      </p>
                      <a
                        href={booking.payment_proof_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-rosebrand-600 font-semibold hover:underline"
                      >
                        Lihat Foto Bukti →
                      </a>
                    </div>
                  </div>
                )}

                {/* Actions */}
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {booking.status === 'pending_confirmation' && (
                    <button
                      onClick={() => handleCancelBooking(booking)}
                      className="px-3.5 py-2 text-xs font-bold text-red-600 hover:bg-red-50 border border-red-200 rounded-xl transition"
                    >
                      Batalkan Booking
                    </button>
                  )}

                  {CHECKOUT_ENABLED && booking.status === 'approved_unpaid' && (
                    <button
                      onClick={() => openPayModal(booking)}
                      className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition"
                    >
                      Checkout &amp; Bayar Sekarang (QRIS / Transfer) →
                    </button>
                  )}

                  {CHECKOUT_ENABLED && booking.status === 'payment_submitted' && (
                    <button
                      onClick={() => openPayModal(booking)}
                      className="px-4 py-2 bg-cream-200 hover:bg-cream-300 text-espresso-900 text-xs font-bold rounded-xl transition"
                    >
                      Upload Ulang Bukti Bayar
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Payment Modal (QRIS & Transfer) */}
      {payTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setPayTarget(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-lg w-full p-5 space-y-4 shadow-2xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-cream-200 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-espresso-900">
                  Pembayaran • {payTarget.booking_code}
                </h3>
                <p className="text-xs text-espresso-700/75">
                  Total dibayar:{' '}
                  <strong className="text-rosebrand-600 text-sm">
                    {formatRupiah(payTarget.total_payable)}
                  </strong>
                </p>
              </div>
              <button
                onClick={() => setPayTarget(null)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900"
              >
                Tutup
              </button>
            </div>

            {/* Midtrans Instant Checkout (QRIS / GoPay / VA) */}
            {midtrans?.enabled && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-extrabold text-emerald-900">
                      Bayar Otomatis (Midtrans {midtrans.isProduction ? '' : 'Sandbox'})
                    </p>
                    <p className="text-[11px] text-emerald-800/80">
                      QRIS, GoPay, ShopeePay, dan Virtual Account. Status otomatis Lunas tanpa upload bukti.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={startingMidtrans}
                  onClick={() => void handlePayWithMidtrans(payTarget)}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition"
                >
                  {startingMidtrans
                    ? 'Membuka Pembayaran Midtrans...'
                    : 'Bayar Otomatis via Midtrans (QRIS / VA) →'}
                </button>
              </div>
            )}

            {/* Payment Method Tabs */}
            <div className="grid grid-cols-2 gap-2 bg-cream-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setPayMethod('qris')}
                className={`py-2 text-xs font-bold rounded-lg transition ${
                  payMethod === 'qris'
                    ? 'bg-white text-espresso-900 shadow-xs'
                    : 'text-espresso-700/70'
                }`}
              >
                QRIS
              </button>
              <button
                type="button"
                onClick={() => setPayMethod('transfer')}
                className={`py-2 text-xs font-bold rounded-lg transition ${
                  payMethod === 'transfer'
                    ? 'bg-white text-espresso-900 shadow-xs'
                    : 'text-espresso-700/70'
                }`}
              >
                Transfer Bank
              </button>
            </div>

            {payMethod === 'qris' ? (
              <div className="bg-cream-50 border border-cream-200 rounded-xl p-4 text-center space-y-2">
                {settings?.qris_image_url ? (
                  <>
                    <img
                      src={settings.qris_image_url}
                      alt="QRIS Jastipbunn"
                      className="max-h-72 mx-auto rounded-lg border border-cream-200 bg-white p-1"
                    />
                    <a
                      href={settings.qris_image_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block text-xs font-bold text-rosebrand-600 hover:underline"
                    >
                      Buka / Simpan Gambar QRIS →
                    </a>
                  </>
                ) : (
                  <p className="text-xs text-amber-800 py-6">
                    Gambar QRIS belum dipasang admin. Gunakan metode Transfer Bank.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {(settings?.bank_accounts || []).length === 0 ? (
                  <p className="text-xs text-espresso-700/70">
                    Daftar rekening belum diisi admin.
                  </p>
                ) : (
                  (settings?.bank_accounts || []).map((acc, idx) => (
                    <div
                      key={idx}
                      className="bg-cream-50 border border-cream-200 rounded-xl p-3 flex items-center justify-between gap-2"
                    >
                      <div className="text-xs">
                        <span className="font-black text-espresso-900">{acc.bank}</span>
                        <p className="font-mono font-bold text-sm text-rosebrand-600">
                          {acc.number}
                        </p>
                        <span className="text-espresso-700">a.n. {acc.holder}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(acc.number);
                          alert(`Nomor rekening ${acc.bank} disalin.`);
                        }}
                        className="px-3 py-1.5 bg-white border border-cream-300 rounded-lg text-xs font-bold hover:bg-cream-100"
                      >
                        Salin
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {settings?.payment_instructions && (
              <p className="text-[11px] text-espresso-700/80 bg-cream-50 rounded-lg px-3 py-2 border border-cream-200">
                {settings.payment_instructions}
              </p>
            )}

            {/* Upload Payment Proof */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-espresso-900">
                Upload Capture Bukti Pembayaran *
              </label>
              <div className="border-2 border-dashed border-cream-300 rounded-xl p-4 text-center relative hover:bg-cream-50 cursor-pointer">
                <input
                  ref={proofFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleProofFile}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
                {proofDataUrl ? (
                  <div className="space-y-1 pointer-events-none">
                    <img
                      src={proofDataUrl}
                      alt="Bukti Bayar"
                      className="max-h-40 mx-auto rounded-lg border border-cream-200 bg-white"
                    />
                    <span className="text-[11px] text-emerald-700 font-semibold block">
                      {proofName} (siap dikirim)
                    </span>
                  </div>
                ) : (
                  <p className="text-xs font-semibold text-espresso-700 py-3 pointer-events-none">
                    Klik untuk pilih screenshot bukti transfer / QRIS
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-cream-200">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="px-4 py-2 text-xs font-bold border border-cream-300 rounded-lg hover:bg-cream-100"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={submittingPay || !proofDataUrl}
                onClick={handleSubmitPayment}
                className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-lg"
              >
                {submittingPay ? 'Mengunggah...' : 'Kirim Bukti Pembayaran'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
