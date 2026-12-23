'use client';

import { useState } from 'react';
import type { CustomerProfile } from '../lib/market-types';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (user: CustomerProfile) => void;
  initialMode?: 'login' | 'register';
}

export default function AuthModal({
  open,
  onClose,
  onSuccess,
  initialMode = 'login',
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (mode === 'register') {
        const res = await fetch('/api/market/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fullName, email, phone, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Gagal mendaftar akun.');
          return;
        }
        onSuccess(data.user);
        onClose();
      } else {
        const res = await fetch('/api/market/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Gagal login.');
          return;
        }
        onSuccess(data.user);
        onClose();
      }
    } catch {
      setError('Gagal terhubung ke server. Coba lagi.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl border border-cream-200 max-w-md w-full p-5 sm:p-6 shadow-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-cream-200 pb-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/logo.jpg"
              alt="Jastipbunn"
              className="w-9 h-9 rounded-full border border-rosebrand-500/40"
            />
            <div>
              <h2 className="text-base font-extrabold text-espresso-900">
                {mode === 'login' ? 'Masuk Akun Pelanggan' : 'Daftar Pelanggan Baru'}
              </h2>
              <p className="text-[11px] text-espresso-700/70">
                {mode === 'login'
                  ? 'Masuk untuk pesan & kelola booking jastip.'
                  : '1 Email & 1 No. WhatsApp hanya untuk 1 akun.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-bold text-espresso-700 hover:text-espresso-900 px-2 py-1"
          >
            Tutup
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-1.5 bg-cream-100 p-1 rounded-xl">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`py-2 text-xs font-bold rounded-lg transition ${
              mode === 'login'
                ? 'bg-white text-espresso-900 shadow-xs'
                : 'text-espresso-700/70 hover:text-espresso-900'
            }`}
          >
            Masuk
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`py-2 text-xs font-bold rounded-lg transition ${
              mode === 'register'
                ? 'bg-white text-espresso-900 shadow-xs'
                : 'text-espresso-700/70 hover:text-espresso-900'
            }`}
          >
            Daftar Baru
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'register' ? (
            <>
              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Nama Lengkap *
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Nama penerima pesanan"
                  className="w-full text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Email Aktif * (1 email = 1 akun)
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="contoh@gmail.com"
                  className="w-full text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                  Nomor WhatsApp * (1 nomor = 1 akun)
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="08123456789"
                  className="w-full text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500 font-mono"
                />
                <span className="text-[10px] text-espresso-700/60 block mt-0.5">
                  Dipakai untuk konfirmasi stok & info tagihan WA tanpa OTP.
                </span>
              </div>
            </>
          ) : (
            <div>
              <label className="block text-[11px] font-bold text-espresso-800 mb-1">
                Email atau No. WhatsApp *
              </label>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="email@gmail.com atau 08123456789"
                className="w-full text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold text-espresso-800 mb-1">
              Password *
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimal 6 karakter"
              className="w-full text-xs sm:text-sm rounded-lg border border-cream-300 px-3 py-2 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
            />
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs font-semibold">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition"
          >
            {loading
              ? 'Memproses...'
              : mode === 'login'
              ? 'Masuk ke Akun'
              : 'Daftar & Langsung Masuk'}
          </button>
        </form>
      </div>
    </div>
  );
}
