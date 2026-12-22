'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import AdminMarketBookings from './AdminMarketBookings';
import AdminMarketCatalog from './AdminMarketCatalog';
import OrdersManager from './OrdersManager';
import RefundSender from './RefundSender';

type AdminTab = 'market_bookings' | 'market_catalog' | 'orders' | 'refund';

export default function AdminPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submittingLogin, setSubmittingLogin] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('market_bookings');

  useEffect(() => {
    async function checkSession() {
      try {
        const res = await fetch('/api/admin/session', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setIsAuthenticated(Boolean(data.authenticated));
        }
      } finally {
        setCheckingAuth(false);
      }
    }
    void checkSession();
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setSubmittingLogin(true);
    try {
      const res = await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Username atau password salah.');
        return;
      }
      setIsAuthenticated(true);
    } catch {
      setAuthError('Gagal terhubung ke server.');
    } finally {
      setSubmittingLogin(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/admin/session', { method: 'DELETE' });
    setIsAuthenticated(false);
    setUsername('');
    setPassword('');
  }

  if (checkingAuth) {
    return (
      <div className="max-w-md mx-auto my-14 bg-white p-7 rounded-2xl border border-cream-200 text-center text-xs text-espresso-700/70">
        Memeriksa sesi login...
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto my-14 bg-white p-7 rounded-2xl border border-cream-200 shadow-sm">
        <div className="text-center space-y-2 mb-6">
          <img
            src="/logo.jpg"
            alt="Logo Jastipbun"
            className="w-16 h-16 rounded-full mx-auto border border-rosebrand-500/40 shadow-xs"
          />
          <h1 className="text-xl font-bold text-espresso-900">Login</h1>
          <p className="text-xs text-espresso-700/60">
            Akses khusus pengelola Jastipbun.
          </p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-espresso-800 uppercase tracking-wider mb-1">
              Username
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full text-sm rounded-lg border border-cream-300 px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-rosebrand-500 bg-cream-50/50"
              autoFocus
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-espresso-800 uppercase tracking-wider mb-1">
              Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full text-sm rounded-lg border border-cream-300 px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-rosebrand-500 bg-cream-50/50"
            />
            {authError && (
              <p className="text-xs text-rosebrand-600 mt-2 font-semibold">{authError}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={submittingLogin}
            className="w-full py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white font-bold text-sm rounded-lg shadow-xs transition"
          >
            {submittingLogin ? 'Memeriksa...' : 'Masuk →'}
          </button>
        </form>

        <div className="mt-6 pt-4 border-t border-cream-200 text-center">
          <Link href="/" className="text-xs text-espresso-700/70 hover:text-espresso-900 font-medium">
            ← Kembali ke Katalog
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-cream-200 pb-4 print:hidden">
        <div className="flex items-center gap-3">
          <img
            src="/logo.jpg"
            alt="Logo"
            className="w-10 h-10 rounded-full border border-rosebrand-500/50 shadow-xs"
          />
          <div>
            <h1 className="text-2xl font-bold text-espresso-900">Panel Jastipbun</h1>
            <p className="text-xs text-espresso-700/70">
              {activeTab === 'market_bookings'
                ? 'Konfirmasi ketersediaan booking marketplace, QRIS/Rekening, dan verifikasi pembayaran.'
                : activeTab === 'market_catalog'
                ? 'Kelola event dan daftar produk marketplace Jastipbun (Supabase).'
                : activeTab === 'orders'
                ? 'Scan Spreadsheet tiap 1 menit ke Cloud Database, Print Nota & Tagihan WhatsApp.'
                : 'Kirim bukti refund transfer & capture resi ke WhatsApp customer.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="text-xs font-bold text-rosebrand-600 hover:underline"
          >
            Lihat Marketplace Publik
          </Link>
          <button
            onClick={handleLogout}
            className="text-xs font-bold px-3 py-1.5 rounded-lg border border-cream-300 hover:bg-cream-200 text-espresso-800"
          >
            Keluar
          </button>
        </div>
      </div>

      {/* Menu Switcher */}
      <div className="flex flex-wrap items-center gap-2 border-b border-cream-200 pb-3 print:hidden">
        <button
          onClick={() => setActiveTab('market_bookings')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'market_bookings'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Booking &amp; Pembayaran
        </button>
        <button
          onClick={() => setActiveTab('market_catalog')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'market_catalog'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Produk &amp; Event
        </button>
        <button
          onClick={() => setActiveTab('orders')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'orders'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Orderan Sheet &amp; WA
        </button>
        <button
          onClick={() => setActiveTab('refund')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'refund'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Kirim Bukti Refund
        </button>
      </div>

      {activeTab === 'market_bookings' ? (
        <AdminMarketBookings />
      ) : activeTab === 'market_catalog' ? (
        <AdminMarketCatalog />
      ) : activeTab === 'orders' ? (
        <OrdersManager />
      ) : (
        <RefundSender />
      )}
    </div>
  );
}
