'use client';

import { useState, useEffect, useCallback } from 'react';

interface PublicOrder {
  id: string;
  customerName: string;
  items: Array<{ id: string; name: string; qty: number }>;
}

export default function PublicOrdersPage() {
  const [orders, setOrders] = useState<PublicOrder[]>([]);
  const [totalAll, setTotalAll] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [loading, setLoading] = useState(true);

  const loadOrders = useCallback(async (query: string) => {
    setLoading(true);
    try {
      const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
      const res = await fetch(`/api/orders/public${qs}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setOrders(data.orders || []);
        setTotalAll(Number(data.totalAll) || 0);
      }
    } catch (err) {
      console.error('loadOrders error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOrders('');
  }, [loadOrders]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = searchInput.trim();
    setActiveQuery(q);
    void loadOrders(q);
  }

  function handleReset() {
    setSearchInput('');
    setActiveQuery('');
    void loadOrders('');
  }

  return (
    <div className="space-y-4 sm:space-y-6 pb-16 max-w-3xl mx-auto">
      {/* Banner */}
      <div className="bg-gradient-to-r from-rosebrand-500 to-[#9E5865] rounded-2xl p-4 sm:p-6 text-white shadow-xs">
        <div className="space-y-1">
          <span className="inline-block bg-white/20 text-white text-[10px] sm:text-[11px] font-semibold px-2.5 py-0.5 rounded-full uppercase tracking-wider">
            Cek Pesanan Jastipbun
          </span>
          <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
            Daftar List Orderan
          </h1>
          <p className="text-white/85 text-xs sm:text-sm">
            Cari berdasarkan Nama atau No. HP untuk memastikan pesanan kamu sudah tercatat.
          </p>
        </div>
      </div>

      {/* Search Form */}
      <form
        onSubmit={handleSearchSubmit}
        className="bg-white rounded-xl border border-cream-200 p-3 sm:p-4 shadow-xs flex flex-col sm:flex-row gap-2"
      >
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Ketik Nama atau No. HP..."
          className="flex-1 text-xs sm:text-sm rounded-lg border border-cream-300 px-3.5 py-2.5 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
        />
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={loading}
            className="flex-1 sm:flex-none px-5 py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 active:scale-95 text-white text-xs sm:text-sm font-bold rounded-lg transition"
          >
            Cari
          </button>
          {activeQuery && (
            <button
              type="button"
              onClick={handleReset}
              className="px-4 py-2.5 bg-cream-200 hover:bg-cream-300 text-espresso-800 text-xs sm:text-sm font-bold rounded-lg transition"
            >
              Reset
            </button>
          )}
        </div>
      </form>

      {/* Result Count */}
      <div className="flex items-center justify-between text-xs text-espresso-700/75 px-1">
        <span>
          {activeQuery
            ? `Hasil pencarian "${activeQuery}": ${orders.length} order`
            : `Total tercatat: ${totalAll} order`}
        </span>
      </div>

      {/* Customer Orders List (Name + Items Only) */}
      {loading ? (
        <div className="bg-white rounded-xl border border-cream-200 p-10 text-center text-xs sm:text-sm text-espresso-700/60">
          Memuat daftar orderan...
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-xl border border-cream-200 p-10 text-center space-y-2">
          <p className="text-sm font-bold text-espresso-900">Orderan tidak ditemukan.</p>
          <p className="text-xs text-espresso-700/60">
            Pastikan ejaan Nama atau No. HP sesuai dengan data di form order.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => (
            <div
              key={order.id}
              className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs space-y-2"
            >
              <h2 className="text-sm sm:text-base font-extrabold text-espresso-900 border-b border-cream-100 pb-1.5">
                {order.customerName}
              </h2>
              <ol className="list-decimal list-inside space-y-1 text-xs sm:text-sm text-espresso-800">
                {order.items.map((item) => (
                  <li key={item.id} className="leading-snug">
                    <span>{item.name}</span>
                    {item.qty > 1 && (
                      <span className="ml-1 font-semibold text-rosebrand-600">
                        ({item.qty}x)
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
