'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { compressImageFile } from '../lib/image-client';
import { formatRupiah } from '../lib/orders-parser';
import type { MarketEvent, MarketProduct } from '../lib/market-types';

interface ProductDraft {
  id?: number;
  event_id: number;
  name: string;
  category: string;
  description: string;
  original_price: number;
  sale_price: number;
  fee_per_item: number;
  variantsText: string;
  sizesText: string;
  image_url: string;
  imageDataUrl?: string;
  is_available: boolean;
  active: boolean;
}

export default function AdminMarketCatalog() {
  const [events, setEvents] = useState<MarketEvent[]>([]);
  const [products, setProducts] = useState<MarketProduct[]>([]);
  const [defaultFee, setDefaultFee] = useState(15000);
  const [loading, setLoading] = useState(true);

  const [newEventName, setNewEventName] = useState('');
  const [filterEventId, setFilterEventId] = useState<number | 'all'>('all');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [editing, setEditing] = useState<ProductDraft | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/market/admin/catalog', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
        setProducts(data.products || []);
        if (data.settings?.fee_per_item !== undefined) {
          setDefaultFee(Number(data.settings.fee_per_item));
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  async function handleCreateEvent() {
    if (!newEventName.trim()) return;
    const res = await fetch('/api/market/admin/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_event',
        payload: { name: newEventName.trim(), active: true },
      }),
    });
    if (res.ok) {
      setNewEventName('');
      await loadCatalog();
    } else {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Gagal membuat event.');
    }
  }

  async function handleToggleEvent(ev: MarketEvent) {
    const res = await fetch('/api/market/admin/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_event',
        payload: { id: ev.id, active: !ev.active },
      }),
    });
    if (res.ok) await loadCatalog();
  }

  async function handleSeedMelstore() {
    if (
      !confirm(
        'Import / sinkronkan ulang 67 produk dari END YEAR SALE CATALOG 2026 ke event Melstore End Year Sale?'
      )
    ) {
      return;
    }
    setSeeding(true);
    try {
      const res = await fetch('/api/market/admin/catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'seed_melstore' }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal import produk Melstore.');
        return;
      }
      alert(`Berhasil memasukkan ${data.count} produk Melstore End Year Sale ke database!`);
      await loadCatalog();
    } finally {
      setSeeding(false);
    }
  }

  function openNewProductModal() {
    const fallbackEventId = events[0]?.id || 0;
    if (!fallbackEventId) {
      alert('Buat atau import Event dulu sebelum menambah produk.');
      return;
    }
    setEditing({
      event_id: fallbackEventId,
      name: '',
      category: 'Shoes Series',
      description: '',
      original_price: 0,
      sale_price: 0,
      fee_per_item: defaultFee,
      variantsText: 'Sesuai Foto / Tulis Warna, Black, Cream, Ivory, Maroon',
      sizesText: '36, 37, 38, 39, 40, 41, 42',
      image_url: '',
      is_available: true,
      active: true,
    });
  }

  function openEditProductModal(p: MarketProduct) {
    setEditing({
      id: p.id,
      event_id: p.event_id,
      name: p.name,
      category: p.category,
      description: p.description,
      original_price: p.original_price,
      sale_price: p.sale_price,
      fee_per_item: p.fee_per_item,
      variantsText: (p.variants || []).join(', '),
      sizesText: (p.sizes || []).join(', '),
      image_url: p.image_url,
      is_available: p.is_available,
      active: p.active,
    });
  }

  async function handleProductImgUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !editing) return;
    const compressed = await compressImageFile(file, 900, 0.85);
    setEditing({ ...editing, imageDataUrl: compressed, image_url: compressed });
    if (imgInputRef.current) imgInputRef.current.value = '';
  }

  async function handleSaveProduct() {
    if (!editing) return;
    if (!editing.name.trim()) {
      alert('Nama produk wajib diisi.');
      return;
    }
    setSavingProduct(true);
    try {
      const variants = editing.variantsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const sizes = editing.sizesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch('/api/market/admin/catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: editing.id ? 'update_product' : 'create_product',
          payload: {
            id: editing.id,
            event_id: editing.event_id,
            name: editing.name.trim(),
            category: editing.category.trim() || 'Shoes Series',
            description: editing.description.trim(),
            original_price: editing.original_price,
            sale_price: editing.sale_price,
            fee_per_item: editing.fee_per_item,
            image_url: editing.imageDataUrl ? '' : editing.image_url,
            imageDataUrl: editing.imageDataUrl || undefined,
            variants,
            sizes,
            is_available: editing.is_available,
            active: editing.active,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Gagal menyimpan produk.');
        return;
      }
      setEditing(null);
      await loadCatalog();
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleQuickToggleStock(p: MarketProduct) {
    const res = await fetch('/api/market/admin/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_product',
        payload: { ...p, is_available: !p.is_available },
      }),
    });
    if (res.ok) await loadCatalog();
  }

  async function handleDeleteProduct(p: MarketProduct) {
    if (!confirm(`Hapus produk "${p.name}"?`)) return;
    const res = await fetch('/api/market/admin/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete_product', payload: { id: p.id } }),
    });
    if (res.ok) await loadCatalog();
  }

  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return ['all', ...Array.from(set)];
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (filterEventId !== 'all' && p.event_id !== filterEventId) return false;
      if (filterCategory !== 'all' && p.category !== filterCategory) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q);
    });
  }, [products, filterEventId, filterCategory, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Event Management */}
      <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-cream-200 pb-3">
          <div>
            <h2 className="text-lg font-bold text-espresso-900">Event Katalog Marketplace</h2>
            <p className="text-xs text-espresso-700/70">
              Event aktif akan tampil di halaman depan pembeli.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              placeholder="Nama event baru..."
              value={newEventName}
              onChange={(e) => setNewEventName(e.target.value)}
              className="text-xs border border-cream-300 rounded-lg px-3 py-1.5 bg-cream-50/40"
            />
            <button
              onClick={handleCreateEvent}
              className="px-3.5 py-1.5 bg-espresso-800 text-white text-xs font-bold rounded-lg hover:bg-espresso-900"
            >
              + Tambah Event
            </button>
            <button
              disabled={seeding}
              onClick={handleSeedMelstore}
              className="px-3.5 py-1.5 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-lg"
            >
              {seeding ? 'Mengimpor...' : 'Sync 67 Produk Melstore PDF'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {events.map((ev) => (
            <div
              key={ev.id}
              className={`p-3 rounded-xl border flex items-center justify-between ${
                ev.active
                  ? 'bg-emerald-50/60 border-emerald-300'
                  : 'bg-cream-100 border-cream-200 opacity-70'
              }`}
            >
              <div>
                <p className="font-bold text-xs text-espresso-900">{ev.name}</p>
                <span className="text-[10px] font-semibold text-espresso-700">
                  {ev.active ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
              <button
                onClick={() => handleToggleEvent(ev)}
                className={`text-xs font-bold px-3 py-1 rounded-lg ${
                  ev.active ? 'bg-emerald-600 text-white' : 'bg-cream-300 text-espresso-900'
                }`}
              >
                {ev.active ? 'Nonaktifkan' : 'Aktifkan'}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Product Management */}
      <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-cream-200 pb-3">
          <div>
            <h2 className="text-lg font-bold text-espresso-900">
              Daftar Produk ({filteredProducts.length})
            </h2>
            <p className="text-xs text-espresso-700/70">
              Edit nama, varian, ukuran, harga sale, dan status stok tiap produk satu per satu.
            </p>
          </div>
          <button
            onClick={openNewProductModal}
            className="px-4 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-xl shadow-xs"
          >
            + Tambah Produk Baru
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            placeholder="Cari nama produk..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="flex-1 text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40"
          />
          <select
            value={String(filterEventId)}
            onChange={(e) =>
              setFilterEventId(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            className="text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40 font-semibold"
          >
            <option value="all">Semua Event</option>
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/40 font-semibold"
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {c === 'all' ? 'Semua Kategori' : c}
              </option>
            ))}
          </select>
        </div>

        {loading ? (
          <p className="text-xs text-espresso-700/60 py-8 text-center">Memuat produk...</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredProducts.map((p) => (
              <div
                key={p.id}
                className="border border-cream-200 rounded-xl p-3 bg-cream-50/40 flex flex-col justify-between gap-3"
              >
                <div className="flex gap-3">
                  <img
                    src={p.image_url || '/logo.jpg'}
                    alt={p.name}
                    className="w-16 h-16 rounded-lg object-cover border border-cream-200 bg-white shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="text-[10px] font-bold text-rosebrand-600 uppercase">
                      {p.category}
                    </span>
                    <h3 className="text-xs font-extrabold text-espresso-900 truncate">
                      {p.name}
                    </h3>
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-black text-rosebrand-600">
                        {formatRupiah(p.sale_price)}
                      </span>
                      {p.original_price > p.sale_price && (
                        <span className="text-[10px] text-espresso-700/50 line-through">
                          {formatRupiah(p.original_price)}
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-espresso-700/70 truncate">
                      Size: {(p.sizes || []).join(', ')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-cream-200 gap-1.5">
                  <button
                    onClick={() => handleQuickToggleStock(p)}
                    className={`text-[11px] font-bold px-2.5 py-1 rounded-lg ${
                      p.is_available
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-red-100 text-red-700'
                    }`}
                  >
                    {p.is_available ? 'Stok Ada' : 'Habis'}
                  </button>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => openEditProductModal(p)}
                      className="text-xs font-bold px-3 py-1 bg-white border border-cream-300 rounded-lg hover:bg-cream-100"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => handleDeleteProduct(p)}
                      className="text-xs font-semibold px-2 py-1 text-red-600 hover:bg-red-50 rounded-lg"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add / Edit Product Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setEditing(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-xl w-full p-5 space-y-4 shadow-2xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="text-sm font-extrabold text-espresso-900">
                {editing.id ? `Edit Produk: ${editing.name}` : 'Tambah Produk Baru'}
              </h3>
              <button
                onClick={() => setEditing(null)}
                className="text-xs font-bold text-espresso-700"
              >
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold mb-1">Event *</label>
                <select
                  value={editing.event_id}
                  onChange={(e) =>
                    setEditing({ ...editing, event_id: Number(e.target.value) })
                  }
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Kategori</label>
                <input
                  type="text"
                  value={editing.category}
                  onChange={(e) => setEditing({ ...editing, category: e.target.value })}
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-bold mb-1">Nama Produk *</label>
                <input
                  type="text"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Harga Coret / Normal (Rp)</label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={editing.original_price}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      original_price: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Harga Sale (Rp) *</label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={editing.sale_price}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      sale_price: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-bold mb-1">
                  Pilihan Varian / Warna (pisahkan dengan koma)
                </label>
                <input
                  type="text"
                  value={editing.variantsText}
                  onChange={(e) => setEditing({ ...editing, variantsText: e.target.value })}
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-bold mb-1">
                  Pilihan Ukuran (pisahkan dengan koma)
                </label>
                <input
                  type="text"
                  value={editing.sizesText}
                  onChange={(e) => setEditing({ ...editing, sizesText: e.target.value })}
                  className="w-full border border-cream-300 rounded-lg px-2.5 py-2"
                />
              </div>

              <div className="sm:col-span-2 flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={editing.is_available}
                    onChange={(e) =>
                      setEditing({ ...editing, is_available: e.target.checked })
                    }
                  />
                  Stok Tersedia
                </label>
                <label className="flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={editing.active}
                    onChange={(e) => setEditing({ ...editing, active: e.target.checked })}
                  />
                  Tampilkan di Katalog Pembeli
                </label>
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <label className="block font-bold">Foto Produk</label>
                <div className="flex items-center gap-3">
                  {editing.image_url && (
                    <img
                      src={editing.image_url}
                      alt="Preview"
                      className="w-16 h-16 rounded-lg object-cover border border-cream-200 bg-white"
                    />
                  )}
                  <input
                    ref={imgInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleProductImgUpload}
                    className="text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-cream-200">
              <button
                onClick={() => setEditing(null)}
                className="px-4 py-2 text-xs font-bold border border-cream-300 rounded-lg"
              >
                Batal
              </button>
              <button
                disabled={savingProduct}
                onClick={handleSaveProduct}
                className="px-4 py-2 text-xs font-bold bg-rosebrand-500 hover:bg-rosebrand-600 text-white rounded-lg"
              >
                {savingProduct ? 'Menyimpan...' : 'Simpan Produk'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
