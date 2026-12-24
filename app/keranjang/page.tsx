'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AuthModal from '../components/AuthModal';
import { formatRupiah } from '../lib/orders-parser';
import { loadMidtransSnapScript } from '../lib/midtrans-client';
import {
  CHECKOUT_ENABLED,
  ORDER_FORM_URL,
  buildCartListText,
  calcCartSummary,
  getItemFee,
  parseStockReadyMap,
  type CartItem,
  type CustomerProfile,
} from '../lib/market-types';

export default function CartListPage() {
  const router = useRouter();
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [flatFee, setFlatFee] = useState(15000);
  const [loading, setLoading] = useState(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);

  const loadCart = useCallback(async () => {
    const res = await fetch('/api/market/cart', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      setCart(data.items || []);
      if (data.feePerItem !== undefined) {
        setFlatFee(Number(data.feePerItem));
      }
    }
  }, []);

  const loadPage = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch('/api/market/auth/me', { cache: 'no-store' });
      const meData = await meRes.json();
      if (!meData?.user) {
        setCustomer(null);
        setCart([]);
        return;
      }
      setCustomer(meData.user);
      await loadCart();
    } finally {
      setLoading(false);
    }
  }, [loadCart]);

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const summary = useMemo(() => calcCartSummary(cart, flatFee), [cart, flatFee]);

  async function handleUpdateItem(
    id: number,
    patch: { qty?: number; variant?: string; size?: string }
  ) {
    setBusyItemId(id);
    try {
      const res = await fetch('/api/market/cart', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...patch }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCart(data.items || []);
      } else if (data.error) {
        alert(data.error);
      }
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleUpdateQty(id: number, qty: number) {
    await handleUpdateItem(id, { qty });
  }

  async function handleRemoveItem(id: number) {
    setBusyItemId(id);
    try {
      const res = await fetch(`/api/market/cart?id=${id}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        setCart(data.items || []);
      }
    } finally {
      setBusyItemId(null);
    }
  }

  function copyTextSync(text: string): boolean {
    const prevActive = document.activeElement as HTMLElement | null;
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      prevActive?.focus?.();
      return ok;
    } catch {
      return false;
    }
  }

  function handleCopyListToForm() {
    const text = buildCartListText(cart);
    copyTextSync(text);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  }

  async function handleDirectCheckout() {
    if (!customer) {
      setAuthModalOpen(true);
      return;
    }
    if (cart.length === 0) return;
    setCheckingOut(true);
    try {
      const res = await fetch('/api/market/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directCheckout: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Gagal memproses checkout.');
        return;
      }
      setCart([]);
      const bookingId = data.booking?.id;
      const mt = data.midtrans;
      if (mt?.token && mt?.snapJsUrl && mt?.clientKey) {
        const ready = await loadMidtransSnapScript(mt.snapJsUrl, mt.clientKey);
        const finishSync = async () => {
          if (bookingId && mt.orderId) {
            await fetch(`/api/market/bookings/${bookingId}/midtrans`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'sync', orderId: mt.orderId }),
            }).catch(() => {});
          }
          router.push('/akun');
        };
        if (ready && window.snap?.pay) {
          window.snap.pay(mt.token, {
            onSuccess: () => void finishSync(),
            onPending: () => void finishSync(),
            onError: () => {
              alert('Pembayaran gagal atau dibatalkan. Kamu bisa lanjut bayar dari menu Pesanan Saya.');
              router.push('/akun');
            },
            onClose: () => void finishSync(),
          });
          return;
        }
        if (mt.redirectUrl) {
          window.open(mt.redirectUrl, '_blank', 'noopener,noreferrer');
        }
      }
      router.push('/akun');
    } finally {
      setCheckingOut(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/market/auth/logout', { method: 'POST' });
    setCustomer(null);
    setCart([]);
  }

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto bg-white rounded-2xl border border-cream-200 p-12 text-center text-sm text-espresso-700/60">
        Memuat list keranjang...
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
            List Keranjang
          </h1>
          <p className="text-xs text-espresso-700/70">
            Masuk atau daftar akun dengan No. WhatsApp untuk menyimpan barang pilihan ke keranjang dan melihat estimasi harganya.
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
          ← Kembali ke Katalog
        </Link>

        <AuthModal
          open={authModalOpen}
          onClose={() => setAuthModalOpen(false)}
          onSuccess={() => void loadPage()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-16 max-w-4xl mx-auto">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-cream-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="text-[10px] font-bold uppercase tracking-wider text-rosebrand-600">
            List Keranjang • Mode Katalog
          </span>
          <h1 className="text-lg sm:text-2xl font-black text-espresso-900">
            Keranjang {customer.full_name}
          </h1>
          <p className="text-xs text-espresso-700/75">
            {summary.totalQty} item tersimpan • Fee jastip flat{' '}
            <strong>{formatRupiah(flatFee)} / item</strong> otomatis dihitung.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/"
            className="px-4 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-xl transition"
          >
            ← Kembali ke Katalog
          </Link>
          {cart.length > 0 && (
            <a
              href={ORDER_FORM_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleCopyListToForm}
              className="px-3.5 py-2 bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold rounded-xl transition inline-flex items-center justify-center"
            >
              {copied ? 'List Disalin & Form Dibuka!' : 'Salin list barang ke Form'}
            </a>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="px-3.5 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-xl border border-cream-300 transition"
          >
            Keluar
          </button>
        </div>
      </div>

      {/* Catalog Mode Notice */}
      <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 text-xs leading-relaxed">
        <strong>Info:</strong> Fitur checkout sedang dinonaktifkan sementara (mode katalog). Halaman ini menampilkan daftar barang yang sudah kamu masukkan ke keranjang beserta estimasi harganya (diluar ongkir).
      </div>

      {cart.length === 0 ? (
        <div className="bg-white rounded-2xl border border-cream-200 p-12 text-center space-y-3 shadow-xs">
          <p className="text-base font-extrabold text-espresso-900">
            Keranjang kamu masih kosong
          </p>
          <p className="text-xs text-espresso-700/70">
            Pilih produk, warna &amp; ukuran dari katalog untuk melihat estimasi harganya di sini.
          </p>
          <Link
            href="/"
            className="inline-block mt-2 px-5 py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition"
          >
            Pilih Barang di Katalog →
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Items List */}
          <div className="lg:col-span-2 space-y-3">
            {cart.map((item, idx) => {
              const prod = item.product;
              const unitPrice = Number(prod?.sale_price || 0);
              const itemFee = getItemFee(item.product, flatFee);
              const perItemTotal = unitPrice + itemFee;
              const rowGoods = unitPrice * item.qty;
              const rowFee = itemFee * item.qty;
              const rowTotal = perItemTotal * item.qty;
              const isBusy = busyItemId === item.id;

              return (
                <div
                  key={item.id}
                  className={`bg-white rounded-2xl border border-cream-200 p-3.5 sm:p-4 shadow-xs flex gap-3.5 transition ${
                    isBusy ? 'opacity-60' : ''
                  }`}
                >
                  <img
                    src={prod?.image_url || '/logo.jpg'}
                    alt={prod?.name || 'Produk'}
                    className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover border border-cream-200 bg-cream-50 shrink-0"
                  />

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold uppercase text-rosebrand-600 block">
                          #{idx + 1} • {prod?.category || 'Produk'}
                        </span>
                        <h2 className="text-sm font-extrabold text-espresso-900 truncate">
                          {prod?.name || 'Produk'}
                        </h2>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRemoveItem(item.id)}
                        className="text-xs font-semibold text-red-600 hover:underline shrink-0"
                      >
                        Hapus
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-2 text-[11px]">
                      {(() => {
                        const variants = Array.isArray(prod?.variants) ? prod.variants : [];
                        const allSizes = Array.isArray(prod?.sizes) ? prod.sizes : [];
                        const stockMap = parseStockReadyMap(prod?.description || '');
                        const allowedForColor = item.variant
                          ? stockMap.get(item.variant.toLowerCase())
                          : undefined;
                        const sizeOptions =
                          allowedForColor && allowedForColor.length > 0
                            ? allowedForColor
                            : allSizes;

                        return (
                          <>
                            {variants.length > 0 ? (
                              <label className="inline-flex items-center gap-1.5 bg-cream-50 border border-cream-300 px-2 py-1 rounded-lg font-medium text-espresso-800">
                                <span className="text-espresso-700/70">Warna:</span>
                                <select
                                  aria-label={`Ubah warna ${prod?.name || 'produk'}`}
                                  disabled={isBusy}
                                  value={item.variant}
                                  onChange={(e) => {
                                    const nextVar = e.target.value;
                                    const nextAllowed = stockMap.get(nextVar.toLowerCase());
                                    const nextSizes =
                                      nextAllowed && nextAllowed.length > 0
                                        ? nextAllowed
                                        : allSizes;
                                    const nextSize =
                                      nextSizes.length > 0 && !nextSizes.includes(item.size)
                                        ? nextSizes[0]
                                        : item.size;
                                    void handleUpdateItem(item.id, {
                                      variant: nextVar,
                                      size: nextSize,
                                    });
                                  }}
                                  className="bg-transparent font-bold text-espresso-900 focus:outline-none cursor-pointer"
                                >
                                  {variants.map((v) => (
                                    <option key={v} value={v}>
                                      {v}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            ) : (
                              item.variant && (
                                <span className="bg-cream-100 border border-cream-200 px-2 py-0.5 rounded-md font-medium text-espresso-800">
                                  Warna: {item.variant}
                                </span>
                              )
                            )}

                            {sizeOptions.length > 0 ? (
                              <label className="inline-flex items-center gap-1.5 bg-cream-50 border border-cream-300 px-2 py-1 rounded-lg font-medium text-espresso-800">
                                <span className="text-espresso-700/70">Size:</span>
                                <select
                                  aria-label={`Ubah ukuran ${prod?.name || 'produk'}`}
                                  disabled={isBusy}
                                  value={item.size}
                                  onChange={(e) => {
                                    void handleUpdateItem(item.id, { size: e.target.value });
                                  }}
                                  className="bg-transparent font-bold text-espresso-900 focus:outline-none cursor-pointer"
                                >
                                  {!sizeOptions.includes(item.size) && item.size && (
                                    <option value={item.size} disabled>
                                      {item.size} (Kosong)
                                    </option>
                                  )}
                                  {sizeOptions.map((sz) => (
                                    <option key={sz} value={sz}>
                                      {sz}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            ) : (
                              item.size && (
                                <span className="bg-cream-100 border border-cream-200 px-2 py-0.5 rounded-md font-medium text-espresso-800">
                                  Size: {item.size}
                                </span>
                              )
                            )}
                          </>
                        );
                      })()}
                    </div>

                    {item.note && (
                      <p className="text-[11px] text-espresso-700/80 italic bg-cream-50 border border-cream-200 rounded-lg px-2.5 py-1">
                        Catatan: {item.note}
                      </p>
                    )}

                    <div className="text-[11px] text-espresso-700/90 space-y-0.5 pt-0.5">
                      <p>
                        Harga barang: <strong>{formatRupiah(unitPrice)}</strong> + Fee jastip:{' '}
                        <strong>{formatRupiah(itemFee)}</strong> ={' '}
                        <strong className="text-espresso-900">
                          {formatRupiah(perItemTotal)} / pcs
                        </strong>
                      </p>
                      {item.qty > 1 && (
                        <p className="text-[10px] text-espresso-700/70">
                          ({item.qty}× barang {formatRupiah(rowGoods)} + {item.qty}× fee{' '}
                          {formatRupiah(rowFee)})
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-cream-100">
                      <div className="flex items-center border border-cream-300 rounded-lg bg-cream-50/40">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleUpdateQty(item.id, item.qty - 1)}
                          className="px-2.5 py-1 text-xs font-bold text-espresso-800 hover:bg-cream-200 rounded-l-lg"
                        >
                          -
                        </button>
                        <span className="px-3 text-xs font-bold text-espresso-900">
                          {item.qty}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleUpdateQty(item.id, item.qty + 1)}
                          className="px-2.5 py-1 text-xs font-bold text-espresso-800 hover:bg-cream-200 rounded-r-lg"
                        >
                          +
                        </button>
                      </div>

                      <div className="text-right">
                        <span className="text-[10px] text-espresso-700/60 block">
                          Subtotal
                        </span>
                        <strong className="text-sm font-black text-rosebrand-600">
                          {formatRupiah(rowTotal)}
                        </strong>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Estimated Price Summary */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-2xl border border-cream-200 p-5 shadow-xs space-y-4 lg:sticky lg:top-20">
              <h2 className="text-sm font-extrabold text-espresso-900 border-b border-cream-200 pb-2.5">
                Ringkasan Estimasi Harga
              </h2>

              <div className="space-y-2 text-xs">
                <div className="flex justify-between text-espresso-700">
                  <span>Total Jenis Barang</span>
                  <span className="font-semibold text-espresso-900">
                    {cart.length} item
                  </span>
                </div>
                <div className="flex justify-between text-espresso-700">
                  <span>Total Jumlah (Qty)</span>
                  <span className="font-semibold text-espresso-900">
                    {summary.totalQty} pcs
                  </span>
                </div>
                <div className="flex justify-between text-espresso-700">
                  <span>Subtotal Harga Barang</span>
                  <span className="font-semibold text-espresso-900">
                    {formatRupiah(summary.subtotalGoods)}
                  </span>
                </div>
                <div className="flex justify-between text-espresso-700">
                  <span>
                    Fee Jastip ({summary.totalQty} × {formatRupiah(flatFee)})
                  </span>
                  <span className="font-semibold text-espresso-900">
                    {formatRupiah(summary.totalFee)}
                  </span>
                </div>

                <div className="pt-2.5 mt-1 border-t border-cream-200">
                  <div className="flex justify-between items-baseline">
                    <span className="text-xs font-extrabold text-espresso-900">
                      Estimasi Total
                    </span>
                    <span className="text-lg font-black text-rosebrand-600">
                      {formatRupiah(summary.estimatedTotal)}
                    </span>
                  </div>
                  <p className="text-[10px] text-espresso-700/65 text-right mt-0.5">
                    *Belum termasuk ongkos kirim
                  </p>
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-cream-200">
                {CHECKOUT_ENABLED && (
                  <button
                    type="button"
                    disabled={checkingOut}
                    onClick={() => void handleDirectCheckout()}
                    className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-xs transition"
                  >
                    {checkingOut
                      ? 'Membuka Pembayaran QRIS...'
                      : `Checkout & Bayar QRIS (${summary.totalQty} Item)`}
                  </button>
                )}
                <a
                  href={ORDER_FORM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleCopyListToForm}
                  className="block text-center w-full py-2.5 rounded-xl bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold transition"
                >
                  {copied ? 'List Disalin & Form Dibuka!' : 'Salin list barang ke Form'}
                </a>
                <Link
                  href="/"
                  className="block text-center w-full py-2.5 rounded-xl bg-cream-100 hover:bg-cream-200 text-espresso-900 text-xs font-bold border border-cream-300 transition"
                >
                  + Tambah Barang Lagi
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
