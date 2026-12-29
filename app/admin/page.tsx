'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import AdminMarketBookings from './AdminMarketBookings';
import AdminMarketCatalog from './AdminMarketCatalog';
import OngkirSender from './OngkirSender';
import OrdersManager from './OrdersManager';
import RefundSender from './RefundSender';
import WaLogsPanel from './WaLogsPanel';

type AdminTab = 'market_bookings' | 'market_catalog' | 'orders' | 'ongkir' | 'refund' | 'wa_logs';

export default function AdminPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [forbiddenInfo, setForbiddenInfo] = useState<{
    error: string;
    customerName?: string;
    customerEmail?: string;
  } | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submittingLogin, setSubmittingLogin] = useState(false);
  const [loggingOutCustomer, setLoggingOutCustomer] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('market_bookings');

  async function checkSession() {
    setCheckingAuth(true);
    try {
      const res = await fetch('/api/admin/session', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 || data.forbidden) {
        setIsAuthenticated(false);
        setForbiddenInfo({
          error:
            data.error ||
            'Akses ditolak. Akun yang sedang login bukan akun admin.',
          customerName: data.customerName,
          customerEmail: data.customerEmail,
        });
        return;
      }
      setForbiddenInfo(null);
      setIsAuthenticated(Boolean(res.ok && data.authenticated));
    } finally {
      setCheckingAuth(false);
    }
  }

  useEffect(() => {
    void checkSession();
  }, []);

  async function handleLogoutCustomer() {
    setLoggingOutCustomer(true);
    try {
      await fetch('/api/market/auth/logout', { method: 'POST' });
      setForbiddenInfo(null);
      await checkSession();
    } finally {
      setLoggingOutCustomer(false);
    }
  }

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
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 || data.forbidden) {
        setIsAuthenticated(false);
        setForbiddenInfo({
          error:
            data.error ||
            'Akses ditolak. Akun yang sedang aktif bukan akun admin.',
          customerName: data.customerName,
          customerEmail: data.customerEmail,
        });
        return;
      }
      if (!res.ok) {
        setAuthError(data.error || 'Username atau password salah.');
        return;
      }
      setForbiddenInfo(null);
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

  if (forbiddenInfo) {
    return (
      <div className="max-w-md mx-auto my-14 bg-white p-7 rounded-2xl border border-red-200 shadow-sm text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-red-100 text-red-700 flex items-center justify-center mx-auto font-black text-lg">
          403
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-extrabold text-red-700">Akses Ditolak</h1>
          <p className="text-xs text-espresso-800 leading-relaxed">
            {forbiddenInfo.error}
          </p>
          {(forbiddenInfo.customerName || forbiddenInfo.customerEmail) && (
            <p className="text-[11px] bg-cream-50 border border-cream-200 rounded-lg px-3 py-2 text-espresso-700">
              Akun aktif:{' '}
              <strong>
                {forbiddenInfo.customerName || forbiddenInfo.customerEmail}
              </strong>
              {forbiddenInfo.customerName && forbiddenInfo.customerEmail
                ? ` (${forbiddenInfo.customerEmail})`
                : ''}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2 pt-1">
          <Link
            href="/"
            className="w-full py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 text-white font-bold text-xs sm:text-sm rounded-xl transition"
          >
            ← Kembali ke Katalog
          </Link>
          <button
            type="button"
            disabled={loggingOutCustomer}
            onClick={handleLogoutCustomer}
            className="w-full py-2 bg-cream-100 hover:bg-cream-200 disabled:opacity-50 text-espresso-800 font-semibold text-xs rounded-xl border border-cream-300 transition"
          >
            {loggingOutCustomer
              ? 'Mengeluarkan akun...'
              : 'Keluar dari Akun Customer'}
          </button>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto my-14 bg-white p-7 rounded-2xl border border-cream-200 shadow-sm">
        <div className="text-center space-y-2 mb-6">
          <img
            src="/logo.jpg"
            alt="Logo Jastipbunn"
            className="w-16 h-16 rounded-full mx-auto border border-rosebrand-500/40 shadow-xs"
          />
          <h1 className="text-xl font-bold text-espresso-900">Login</h1>
          <p className="text-xs text-espresso-700/60">
            Akses khusus pengelola Jastipbunn.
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
            <h1 className="text-2xl font-bold text-espresso-900">Panel Jastipbunn</h1>
            <p className="text-xs text-espresso-700/70">
              {activeTab === 'market_bookings'
                ? 'Konfirmasi ketersediaan booking marketplace, QRIS/Rekening, dan verifikasi pembayaran.'
                : activeTab === 'market_catalog'
                ? 'Kelola event dan daftar produk marketplace Jastipbunn (Supabase).'
                : activeTab === 'orders'
                ? 'Scan Spreadsheet tiap 1 menit ke Cloud Database, Print Nota & Tagihan WhatsApp.'
                : activeTab === 'ongkir'
                ? 'Kirim nota tagihan ongkir (tulisan + gambar QRIS Jastipbunn) via WhatsApp, satuan atau batch Excel.'
                : activeTab === 'wa_logs'
                ? 'Riwayat lengkap pengiriman WhatsApp (berhasil / gagal + alasan error) dari semua menu.'
                : 'Data refund sync realtime tiap 5 menit dari Spreadsheet baru + kirim bukti transfer via WhatsApp.'}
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
          onClick={() => setActiveTab('ongkir')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'ongkir'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Kirim Nota Ongkir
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
        <button
          onClick={() => setActiveTab('wa_logs')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ${
            activeTab === 'wa_logs'
              ? 'bg-rosebrand-500 text-white shadow-xs'
              : 'bg-white text-espresso-800 border border-cream-300 hover:bg-cream-100'
          }`}
        >
          Log Kirim WA
        </button>
      </div>

      {activeTab === 'market_bookings' ? (
        <AdminMarketBookings />
      ) : activeTab === 'market_catalog' ? (
        <AdminMarketCatalog />
      ) : activeTab === 'orders' ? (
        <OrdersManager />
      ) : activeTab === 'ongkir' ? (
        <OngkirSender />
      ) : activeTab === 'wa_logs' ? (
        <WaLogsPanel defaultType="all" title="Log History Pengiriman WhatsApp" />
      ) : (
        <RefundSender />
      )}
    </div>
  );
}
