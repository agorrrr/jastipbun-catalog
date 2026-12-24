'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AuthModal from './components/AuthModal';
import { formatRupiah } from './lib/orders-parser';
import { loadMidtransSnapScript } from './lib/midtrans-client';
import {
  CHECKOUT_ENABLED,
  calcCartSummary,
  discountPercent,
  getItemFee,
  parseStockReadyMap,
  type CartItem,
  type CustomerProfile,
  type MarketEvent,
  type MarketProduct,
  type StoreSettings,
} from './lib/market-types';

export default function MarketplacePage() {
  const router = useRouter();

  // Catalog data
  const [events, setEvents] = useState<MarketEvent[]>([]);
  const [products, setProducts] = useState<MarketProduct[]>([]);
  const [settings, setSettings] = useState<StoreSettings>({
    id: 1,
    fee_per_item: 15000,
    qris_image_url: '',
    bank_accounts: [],
    payment_instructions: '',
  });
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  // Filters & search
  const [selectedEventId, setSelectedEventId] = useState<number | 'all'>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'order' | 'price_asc' | 'price_desc'>('order');

  // Auth & cart
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register'>('login');
  const [cartOpen, setCartOpen] = useState(false);
  const [bookingNote, setBookingNote] = useState('');
  const [submittingBooking, setSubmittingBooking] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Product detail modal
  const [activeProduct, setActiveProduct] = useState<MarketProduct | null>(null);
  const [pickedVariant, setPickedVariant] = useState('');
  const [pickedSize, setPickedSize] = useState('');
  const [itemNote, setItemNote] = useState('');
  const [pickedQty, setPickedQty] = useState(1);
  const [addingToCart, setAddingToCart] = useState(false);

  const flatFee = Number(settings.fee_per_item ?? 15000);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? '' : cur));
    }, 3200);
  }, []);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const res = await fetch('/api/market/catalog', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
        setProducts(data.products || []);
        if (data.settings) setSettings(data.settings);
      }
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadCart = useCallback(async () => {
    try {
      const res = await fetch('/api/market/cart', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setCart(data.items || []);
      }
    } catch {
      // ignore if guest
    }
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch('/api/market/auth/me', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setCustomer(data.user || null);
        if (data.user) {
          void loadCart();
        } else {
          setCart([]);
        }
      }
    } catch {
      setCustomer(null);
    }
  }, [loadCart]);

  useEffect(() => {
    void loadCatalog();
    void loadMe();
  }, [loadCatalog, loadMe]);

  const categories = useMemo(() => {
    const base =
      selectedEventId === 'all'
        ? products
        : products.filter((p) => p.event_id === selectedEventId);
    const set = new Set(base.map((p) => p.category).filter(Boolean));
    return ['all', ...Array.from(set)];
  }, [products, selectedEventId]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((p) => {
      if (selectedEventId !== 'all' && p.event_id !== selectedEventId) return false;
      if (selectedCategory !== 'all' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });

    if (sortBy === 'price_asc') {
      return [...list].sort((a, b) => a.sale_price - b.sale_price);
    }
    if (sortBy === 'price_desc') {
      return [...list].sort((a, b) => b.sale_price - a.sale_price);
    }
    return list;
  }, [products, selectedEventId, selectedCategory, searchQuery, sortBy]);

  const cartSummary = useMemo(
    () => calcCartSummary(cart, flatFee),
    [cart, flatFee]
  );

  function openProductModal(product: MarketProduct) {
    setActiveProduct(product);
    const vList = Array.isArray(product.variants) ? product.variants : [];
    const sList = Array.isArray(product.sizes) ? product.sizes : [];
    const firstVariant = vList[0] || '';
    const stockMap = parseStockReadyMap(product.description || '');
    const allowedForFirst = firstVariant
      ? stockMap.get(firstVariant.toLowerCase())
      : undefined;
    const validSizes =
      allowedForFirst && allowedForFirst.length > 0
        ? sList.filter((sz) => allowedForFirst.includes(sz))
        : sList;

    setPickedVariant(firstVariant);
    setPickedSize(validSizes[0] || sList[0] || '');
    setItemNote('');
    setPickedQty(1);
  }

  async function handleAddToCart() {
    if (!activeProduct) return;

    if (!customer) {
      setAuthInitialMode('login');
      setAuthModalOpen(true);
      return;
    }

    if (!activeProduct.is_available) {
      alert('Produk ini sedang ditandai habis.');
      return;
    }

    setAddingToCart(true);
    try {
      const res = await fetch('/api/market/cart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: activeProduct.id,
          variant: pickedVariant,
          size: pickedSize,
          note: itemNote,
          qty: pickedQty,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          setCustomer(null);
          setAuthModalOpen(true);
          return;
        }
        alert(data.error || 'Gagal menambahkan ke keranjang.');
        return;
      }
      setCart(data.items || []);
      setActiveProduct(null);
      showToast(`"${activeProduct.name}" masuk keranjang!`);
    } finally {
      setAddingToCart(false);
    }
  }

  async function handleUpdateCartQty(id: number, qty: number) {
    const res = await fetch('/api/market/cart', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, qty }),
    });
    if (res.ok) {
      const data = await res.json();
      setCart(data.items || []);
    }
  }

  async function handleRemoveCartItem(id: number) {
    const res = await fetch(`/api/market/cart?id=${id}`, { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json();
      setCart(data.items || []);
    }
  }

  async function handleSubmitBooking() {
    if (!customer) {
      setAuthModalOpen(true);
      return;
    }
    if (cart.length === 0) return;

    setSubmittingBooking(true);
    try {
      const res = await fetch('/api/market/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerNote: bookingNote,
          directCheckout: CHECKOUT_ENABLED,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal memproses checkout.');
        return;
      }
      setCart([]);
      setBookingNote('');
      setCartOpen(false);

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
      setSubmittingBooking(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/market/auth/logout', { method: 'POST' });
    setCustomer(null);
    setCart([]);
    setCartOpen(false);
  }

  const eventMap = useMemo(() => {
    const m = new Map<number, MarketEvent>();
    events.forEach((e) => m.set(e.id, e));
    return m;
  }, [events]);

  return (
    <div className="space-y-4 sm:space-y-6 pb-20">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 bg-espresso-900 text-white px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center gap-3">
          <span>{toastMsg}</span>
          <Link href="/keranjang" className="text-rosebrand-200 underline">
            List Keranjang →
          </Link>
        </div>
      )}

      {/* Top Customer Action Bar */}
      <div className="bg-white rounded-2xl border border-cream-200 px-4 py-3 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs">
          {customer ? (
            <>
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
              <div>
                <span className="text-espresso-700/70">Hai, </span>
                <strong className="text-espresso-900">{customer.full_name}</strong>
                <span className="text-espresso-700/60 font-mono ml-1.5">
                  ({customer.phone_normalized})
                </span>
              </div>
            </>
          ) : (
            <span className="text-espresso-700/80">
              Masuk atau daftar akun dengan No. WhatsApp aktif untuk memesan barang ke keranjang.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {customer ? (
            <>
              {CHECKOUT_ENABLED ? (
                <Link
                  href="/akun"
                  className="px-3.5 py-2 rounded-xl bg-cream-100 hover:bg-cream-200 text-espresso-900 text-xs font-bold border border-cream-300 transition"
                >
                  Pesanan Saya
                </Link>
              ) : (
                <Link
                  href="/keranjang"
                  className="px-3.5 py-2 rounded-xl bg-cream-100 hover:bg-cream-200 text-espresso-900 text-xs font-bold border border-cream-300 transition"
                >
                  List Keranjang
                </Link>
              )}
              <button
                onClick={() => setCartOpen(true)}
                className="px-4 py-2 rounded-xl bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold shadow-xs transition flex items-center gap-1.5"
              >
                <span>Keranjang</span>
                <span className="bg-white text-rosebrand-700 px-1.5 py-0.5 rounded-full text-[10px] font-black">
                  {cartSummary.totalQty}
                </span>
              </button>
              <button
                onClick={handleLogout}
                className="px-3 py-2 rounded-xl text-xs font-semibold text-espresso-700 hover:bg-cream-100 transition"
              >
                Keluar
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  setAuthInitialMode('login');
                  setAuthModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-white hover:bg-cream-100 text-espresso-900 text-xs font-bold border border-cream-300 transition"
              >
                Masuk
              </button>
              <button
                onClick={() => {
                  setAuthInitialMode('register');
                  setAuthModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold shadow-xs transition"
              >
                Daftar Pelanggan
              </button>
            </>
          )}
        </div>
      </div>

      {/* Hero Banner */}
      <div className="bg-gradient-to-r from-rosebrand-500 to-[#9E5865] rounded-2xl p-5 sm:p-6 text-white shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-xl">
            <span className="inline-block bg-white/20 text-white text-[10px] sm:text-[11px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider">
              Jastipbunn Marketplace • @jastipbunn_
            </span>
            <h1 className="text-xl sm:text-3xl font-black tracking-tight text-white">
              {CHECKOUT_ENABLED
                ? 'Belanja Event & End Year Sale'
                : 'Katalog Event & End Year Sale'}
            </h1>
            <p className="text-white/90 text-xs sm:text-sm leading-relaxed">
              {CHECKOUT_ENABLED ? (
                <>
                  Pilih produk, varian &amp; ukuran langsung masuk keranjang. Semua item dikenakan fee jastip flat{' '}
                  <strong>{formatRupiah(flatFee)} / item</strong> (otomatis terhitung di keranjang &amp; checkout).
                </>
              ) : (
                <>
                  Pilih produk, varian &amp; ukuran lalu simpan ke keranjang untuk melihat estimasi harga. Fee jastip flat{' '}
                  <strong>{formatRupiah(flatFee)} / item</strong> otomatis terhitung di <strong>List Keranjang</strong>.
                </>
              )}
            </p>
          </div>

          {CHECKOUT_ENABLED ? (
            <div className="grid grid-cols-3 gap-2 text-[10px] sm:text-[11px] bg-white/15 backdrop-blur-xs rounded-xl p-3 border border-white/20 shrink-0">
              <div className="space-y-0.5">
                <span className="font-black block">1. Booking</span>
                <span className="text-white/85">Pilih varian &amp; ajukan</span>
              </div>
              <div className="space-y-0.5 border-l border-white/25 pl-2">
                <span className="font-black block">2. Cek Stok</span>
                <span className="text-white/85">Admin konfirmasi ready</span>
              </div>
              <div className="space-y-0.5 border-l border-white/25 pl-2">
                <span className="font-black block">3. Checkout</span>
                <span className="text-white/85">Bayar QRIS / Transfer</span>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2 text-[10px] sm:text-[11px] bg-white/15 backdrop-blur-xs rounded-xl p-3 border border-white/20 shrink-0">
              <div className="space-y-0.5">
                <span className="font-black block">1. Katalog</span>
                <span className="text-white/85">Pilih warna &amp; ukuran</span>
              </div>
              <div className="space-y-0.5 border-l border-white/25 pl-2">
                <span className="font-black block">2. Keranjang</span>
                <span className="text-white/85">Simpan item pilihan</span>
              </div>
              <div className="space-y-0.5 border-l border-white/25 pl-2">
                <span className="font-black block">3. Estimasi</span>
                <span className="text-white/85">Lihat total + fee</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-white rounded-xl border border-cream-200 p-3 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama sepatu, sandal, atau tas..."
            className="flex-1 text-xs sm:text-sm rounded-lg border border-cream-300 px-3.5 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
          />
          <select
            value={sortBy}
            onChange={(e) =>
              setSortBy(e.target.value as 'order' | 'price_asc' | 'price_desc')
            }
            className="text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 font-semibold text-espresso-800 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
          >
            <option value="order">Urutan Katalog</option>
            <option value="price_asc">Harga Termurah</option>
            <option value="price_desc">Harga Termahal</option>
          </select>
        </div>

        {/* Event Pills */}
        {events.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => {
                setSelectedEventId('all');
                setSelectedCategory('all');
              }}
              className={`text-xs px-3 py-1.5 rounded-full font-semibold transition ${
                selectedEventId === 'all'
                  ? 'bg-rosebrand-500 text-white'
                  : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
              }`}
            >
              Semua Event
            </button>
            {events.map((ev) => (
              <button
                key={ev.id}
                onClick={() => {
                  setSelectedEventId(ev.id);
                  setSelectedCategory('all');
                }}
                className={`text-xs px-3 py-1.5 rounded-full font-semibold transition ${
                  selectedEventId === ev.id
                    ? 'bg-rosebrand-500 text-white'
                    : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
                }`}
              >
                {ev.name}
              </button>
            ))}
          </div>
        )}

        {/* Category Pills */}
        {categories.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-cream-100">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`text-xs px-3 py-1 rounded-lg font-medium transition ${
                  selectedCategory === cat
                    ? 'bg-espresso-800 text-cream-50'
                    : 'bg-cream-100 text-espresso-700 hover:bg-cream-200'
                }`}
              >
                {cat === 'all' ? 'Semua Kategori' : cat}
              </button>
            ))}
            <span className="ml-auto text-[11px] text-espresso-700/60 font-medium">
              {filteredProducts.length} produk
            </span>
          </div>
        )}
      </div>

      {/* Product Grid */}
      {loadingCatalog ? (
        <div className="bg-white rounded-xl border border-cream-200 p-12 text-center text-sm text-espresso-700/60">
          Memuat katalog marketplace...
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="bg-white rounded-xl border border-cream-200 p-12 text-center space-y-2">
          <p className="text-sm font-bold text-espresso-900">Belum ada produk aktif.</p>
          <p className="text-xs text-espresso-700/60">
            Cek filter pencarian atau tunggu admin menambahkan katalog event.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
          {filteredProducts.map((product) => {
            const disc = discountPercent(product.original_price, product.sale_price);
            const itemFee = getItemFee(product, flatFee);
            const estTotal = product.sale_price + itemFee;
            const evName = eventMap.get(product.event_id)?.name;

            return (
              <div
                key={product.id}
                onClick={() => openProductModal(product)}
                className="bg-white rounded-xl border border-cream-200 overflow-hidden shadow-xs hover:shadow-md transition cursor-pointer flex flex-col group"
              >
                <div className="relative aspect-square bg-cream-50 overflow-hidden">
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.name}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-200"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xs text-espresso-700/40">
                      Tanpa Foto
                    </div>
                  )}

                  {disc > 0 && (
                    <span className="absolute top-2 left-2 bg-rosebrand-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md shadow-xs">
                      -{disc}%
                    </span>
                  )}

                  <span className="absolute bottom-2 left-2 bg-espresso-900/75 text-white text-[9px] font-semibold px-1.5 py-0.5 rounded">
                    {product.category}
                  </span>

                  {!product.is_available && (
                    <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                      <span className="bg-red-600 text-white text-xs font-bold px-3 py-1 rounded-full">
                        Habis
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-3 flex-1 flex flex-col justify-between space-y-2">
                  <div className="space-y-1">
                    {evName && (
                      <span className="text-[9px] uppercase tracking-wider font-bold text-rosebrand-600 block truncate">
                        {evName}
                      </span>
                    )}
                    <h3 className="text-xs sm:text-sm font-bold text-espresso-900 line-clamp-2 leading-snug">
                      {product.name}
                    </h3>
                  </div>

                  <div className="space-y-1.5 pt-1">
                    <div>
                      {product.original_price > product.sale_price && (
                        <span className="text-[11px] text-espresso-700/50 line-through block">
                          {formatRupiah(product.original_price)}
                        </span>
                      )}
                      <span className="text-sm sm:text-base font-black text-rosebrand-600 block">
                        {formatRupiah(product.sale_price)}
                      </span>
                    </div>

                    <div className="bg-cream-50 border border-cream-200 rounded-lg px-2 py-1 text-[10px] text-espresso-800 leading-tight">
                      <span className="block font-semibold">
                        + Fee jastip {formatRupiah(itemFee)}
                      </span>
                      <span className="font-bold text-espresso-900">
                        Total estimasi: {formatRupiah(estTotal)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openProductModal(product);
                      }}
                      className="w-full py-1.5 rounded-lg bg-espresso-800 hover:bg-espresso-900 text-cream-50 text-[11px] font-bold transition"
                    >
                      Pilih Varian &amp; Pesan
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Product Detail & Variant Picker Modal */}
      {activeProduct && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          onClick={() => setActiveProduct(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-2xl w-full overflow-hidden shadow-2xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="grid grid-cols-1 md:grid-cols-2">
              <div className="bg-cream-50 relative aspect-square md:aspect-auto flex items-center justify-center p-3">
                {activeProduct.image_url ? (
                  <img
                    src={activeProduct.image_url}
                    alt={activeProduct.name}
                    className="w-full max-h-80 object-contain rounded-xl bg-white"
                  />
                ) : (
                  <span className="text-xs text-espresso-700/50">Tanpa Foto</span>
                )}
              </div>

              <div className="p-5 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-rosebrand-600">
                        {activeProduct.category}
                      </span>
                      <h2 className="text-lg font-extrabold text-espresso-900">
                        {activeProduct.name}
                      </h2>
                    </div>
                    <button
                      onClick={() => setActiveProduct(null)}
                      className="text-xs font-bold text-espresso-700 hover:text-espresso-900 px-2 py-1"
                    >
                      Tutup
                    </button>
                  </div>

                  {/* Price & Fee Keterangan */}
                  <div className="bg-rosebrand-50/70 border border-rosebrand-200 rounded-xl p-3 space-y-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl font-black text-rosebrand-600">
                        {formatRupiah(activeProduct.sale_price)}
                      </span>
                      {activeProduct.original_price > activeProduct.sale_price && (
                        <span className="text-xs text-espresso-700/50 line-through">
                          {formatRupiah(activeProduct.original_price)}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-espresso-800">
                      + Fee Jastip Flat: <strong>{formatRupiah(getItemFee(activeProduct, flatFee))} / item</strong>
                    </p>
                    <p className="text-xs font-extrabold text-espresso-900">
                      Subtotal per pcs: {formatRupiah(activeProduct.sale_price + getItemFee(activeProduct, flatFee))} (diluar ongkir)
                    </p>
                  </div>

                  {/* Variant Selector */}
                  {Array.isArray(activeProduct.variants) &&
                    activeProduct.variants.length > 0 && (() => {
                      const stockMap = parseStockReadyMap(activeProduct.description || '');
                      return (
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-bold uppercase text-espresso-800">
                            Pilih Varian / Warna
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {activeProduct.variants.map((v) => (
                              <button
                                key={v}
                                type="button"
                                onClick={() => {
                                  setPickedVariant(v);
                                  const allowed = stockMap.get(v.toLowerCase());
                                  if (allowed && allowed.length > 0) {
                                    const sList = Array.isArray(activeProduct.sizes)
                                      ? activeProduct.sizes
                                      : [];
                                    const valid = sList.filter((sz) => allowed.includes(sz));
                                    if (valid.length > 0 && !valid.includes(pickedSize)) {
                                      setPickedSize(valid[0]);
                                    }
                                  }
                                }}
                                className={`text-xs px-2.5 py-1 rounded-lg border font-medium transition ${
                                  pickedVariant === v
                                    ? 'bg-rosebrand-500 text-white border-rosebrand-500'
                                    : 'bg-cream-50 text-espresso-800 border-cream-300 hover:bg-cream-100'
                                }`}
                              >
                                {v}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })()}

                  {/* Size Selector */}
                  {Array.isArray(activeProduct.sizes) &&
                    activeProduct.sizes.length > 0 && (() => {
                      const stockMap = parseStockReadyMap(activeProduct.description || '');
                      const allowed = pickedVariant
                        ? stockMap.get(pickedVariant.toLowerCase())
                        : undefined;
                      const enforceColorSizes = Boolean(allowed && allowed.length > 0);

                      return (
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-bold uppercase text-espresso-800">
                            Pilih Ukuran
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {activeProduct.sizes.map((sz) => {
                              const ok = !enforceColorSizes || allowed!.includes(sz);
                              return (
                                <button
                                  key={sz}
                                  type="button"
                                  disabled={!ok}
                                  title={ok ? `Pilih ukuran ${sz}` : `Ukuran ${sz} kosong untuk warna ${pickedVariant}`}
                                  onClick={() => ok && setPickedSize(sz)}
                                  className={`text-xs min-w-[38px] px-2.5 py-1 rounded-lg border font-semibold transition ${
                                    !ok
                                      ? 'bg-cream-100 text-espresso-700/35 border-cream-200 line-through cursor-not-allowed'
                                      : pickedSize === sz
                                      ? 'bg-espresso-900 text-white border-espresso-900'
                                      : 'bg-cream-50 text-espresso-800 border-cream-300 hover:bg-cream-100'
                                  }`}
                                >
                                  {sz}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                  {activeProduct.description && (
                    <p className="text-[11px] text-espresso-700/75 leading-relaxed bg-cream-50 border border-cream-200 rounded-lg px-2.5 py-2">
                      {activeProduct.description}
                    </p>
                  )}

                  {/* Qty & Optional Note */}
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-espresso-800 mb-1">
                        Jumlah
                      </label>
                      <div className="flex items-center border border-cream-300 rounded-lg bg-cream-50/40">
                        <button
                          type="button"
                          onClick={() => setPickedQty((q) => Math.max(1, q - 1))}
                          className="px-2.5 py-1.5 text-sm font-bold text-espresso-800"
                        >
                          -
                        </button>
                        <span className="flex-1 text-center text-xs font-bold">
                          {pickedQty}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPickedQty((q) => Math.min(50, q + 1))}
                          className="px-2.5 py-1.5 text-sm font-bold text-espresso-800"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[11px] font-bold uppercase text-espresso-800 mb-1">
                        Warna Khusus / Cadangan
                      </label>
                      <input
                        type="text"
                        value={itemNote}
                        onChange={(e) => setItemNote(e.target.value)}
                        placeholder="Misal: utamakan maroon, cadangan black"
                        className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2 pt-3 border-t border-cream-200">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-espresso-700">
                      Total ({pickedQty}x barang + fee {formatRupiah(getItemFee(activeProduct, flatFee) * pickedQty)}):
                    </span>
                    <strong className="text-base text-rosebrand-600 font-black">
                      {formatRupiah((activeProduct.sale_price + getItemFee(activeProduct, flatFee)) * pickedQty)}
                    </strong>
                  </div>

                  {!activeProduct.is_available ? (
                    <button
                      disabled
                      className="w-full py-2.5 rounded-xl bg-cream-200 text-espresso-700 text-xs font-bold"
                    >
                      Stok Sedang Habis
                    </button>
                  ) : customer ? (
                    <button
                      type="button"
                      disabled={addingToCart}
                      onClick={handleAddToCart}
                      className="w-full py-2.5 rounded-xl bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-xs transition"
                    >
                      {addingToCart ? 'Menambahkan...' : '+ Masukkan Keranjang'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthInitialMode('login');
                        setAuthModalOpen(true);
                      }}
                      className="w-full py-2.5 rounded-xl bg-espresso-800 hover:bg-espresso-900 text-white text-xs sm:text-sm font-bold transition"
                    >
                      Masuk / Daftar Akun untuk Pesan →
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Cart Drawer (Logged-in Customer Only) */}
      {cartOpen && customer && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex justify-end"
          onClick={() => setCartOpen(false)}
        >
          <div
            className="bg-white w-full max-w-md h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-cream-200 flex items-center justify-between">
              <div>
                <h2 className="font-extrabold text-base text-espresso-900">
                  {CHECKOUT_ENABLED ? 'Keranjang Booking' : 'Keranjang Belanja'} ({cartSummary.totalQty} item)
                </h2>
                <p className="text-[11px] text-espresso-700/70">
                  Fee jastip {formatRupiah(flatFee)} / item otomatis ditambahkan
                </p>
              </div>
              <button
                onClick={() => setCartOpen(false)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900 px-2 py-1"
              >
                Tutup
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {cart.length === 0 ? (
                <div className="text-center py-12 space-y-2">
                  <p className="text-sm font-bold text-espresso-800">Keranjang masih kosong</p>
                  <p className="text-xs text-espresso-700/60">
                    Pilih produk dari katalog untuk diajukan booking.
                  </p>
                </div>
              ) : (
                cart.map((item) => {
                  const prod = item.product;
                  const unitPrice = Number(prod?.sale_price || 0);
                  const itemFee = getItemFee(item.product, flatFee);
                  const rowTotal = (unitPrice + itemFee) * item.qty;

                  return (
                    <div
                      key={item.id}
                      className="border border-cream-200 rounded-xl p-3 flex gap-3 bg-cream-50/40"
                    >
                      <img
                        src={prod?.image_url || '/logo.jpg'}
                        alt={prod?.name || 'Produk'}
                        className="w-16 h-16 rounded-lg object-cover border border-cream-200 bg-white shrink-0"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-xs font-extrabold text-espresso-900 truncate">
                            {prod?.name || 'Produk'}
                          </h3>
                          <button
                            onClick={() => handleRemoveCartItem(item.id)}
                            className="text-[11px] text-red-600 hover:underline shrink-0"
                          >
                            Hapus
                          </button>
                        </div>

                        <p className="text-[11px] text-espresso-700/80">
                          {[item.variant, item.size ? `Size ${item.size}` : '']
                            .filter(Boolean)
                            .join(' • ')}
                        </p>
                        {item.note && (
                          <p className="text-[10px] text-espresso-700/70 italic">
                            Catatan: {item.note}
                          </p>
                        )}

                        <div className="text-[11px] text-espresso-800">
                          Harga {formatRupiah(unitPrice)} + Fee {formatRupiah(itemFee)} ={' '}
                          <strong>{formatRupiah(unitPrice + itemFee)}/pcs</strong>
                        </div>

                        <div className="flex items-center justify-between pt-1">
                          <div className="flex items-center border border-cream-300 rounded-lg bg-white">
                            <button
                              onClick={() => handleUpdateCartQty(item.id, item.qty - 1)}
                              className="px-2 py-0.5 text-xs font-bold"
                            >
                              -
                            </button>
                            <span className="px-2 text-xs font-bold">{item.qty}</span>
                            <button
                              onClick={() => handleUpdateCartQty(item.id, item.qty + 1)}
                              className="px-2 py-0.5 text-xs font-bold"
                            >
                              +
                            </button>
                          </div>
                          <strong className="text-xs font-black text-rosebrand-600">
                            {formatRupiah(rowTotal)}
                          </strong>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {cart.length > 0 && (
              <div className="p-4 border-t border-cream-200 bg-cream-50 space-y-3">
                {CHECKOUT_ENABLED && (
                  <input
                    type="text"
                    value={bookingNote}
                    onChange={(e) => setBookingNote(e.target.value)}
                    placeholder="Catatan tambahan untuk semua pesanan (opsional)..."
                    className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-white"
                  />
                )}

                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-espresso-700">
                    <span>Subtotal Harga Barang ({cartSummary.totalQty} pcs)</span>
                    <span>{formatRupiah(cartSummary.subtotalGoods)}</span>
                  </div>
                  <div className="flex justify-between text-espresso-700">
                    <span>
                      Fee Jastip ({cartSummary.totalQty} × {formatRupiah(flatFee)})
                    </span>
                    <span>{formatRupiah(cartSummary.totalFee)}</span>
                  </div>
                  <div className="flex justify-between text-sm font-black text-espresso-900 pt-1.5 border-t border-cream-200">
                    <span>Estimasi Harga (Diluar Ongkir)</span>
                    <span className="text-rosebrand-600">
                      {formatRupiah(cartSummary.estimatedTotal)}
                    </span>
                  </div>
                </div>

                {CHECKOUT_ENABLED ? (
                  <>
                    <p className="text-[11px] bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg p-2.5 leading-snug">
                      Langsung bayar via <strong>QRIS / GoPay / Virtual Account</strong> (Midtrans). Status pesanan otomatis menjadi <strong>Lunas</strong>.
                    </p>

                    <button
                      disabled={submittingBooking}
                      onClick={handleSubmitBooking}
                      className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-xs transition"
                    >
                      {submittingBooking
                        ? 'Membuka Pembayaran QRIS...'
                        : `Checkout & Bayar QRIS (${cartSummary.totalQty} Item)`}
                    </button>
                  </>
                ) : (
                  <Link
                    href="/keranjang"
                    onClick={() => setCartOpen(false)}
                    className="block text-center w-full py-3 rounded-xl bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs sm:text-sm font-bold shadow-xs transition"
                  >
                    List Keranjang ({cartSummary.totalQty} Item)
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Customer Auth Modal */}
      <AuthModal
        open={authModalOpen}
        initialMode={authInitialMode}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={(user) => {
          setCustomer(user);
          void loadCart();
          showToast(`Berhasil masuk sebagai ${user.full_name}`);
        }}
      />
    </div>
  );
}
