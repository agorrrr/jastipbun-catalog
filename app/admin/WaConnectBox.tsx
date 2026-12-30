'use client';

import { useState, useEffect, useCallback, useRef } from 'react';

interface WaStatusInfo {
  status: 'close' | 'connecting' | 'qr' | 'open';
  user?: { id?: string; name?: string };
  cloudCached?: boolean;
  cloudUpdatedAt?: string;
  hasGateway?: boolean;
  error?: string;
  isVercel?: boolean;
  isCloudflare?: boolean;
}

export default function WaConnectBox({
  onStatusChange,
}: {
  onStatusChange?: (connected: boolean) => void;
}) {
  const [info, setInfo] = useState<WaStatusInfo>({ status: 'close' });
  const [loading, setLoading] = useState(true);
  const [showGuide, setShowGuide] = useState(false);

  // Live QR SSE modal state
  const [qrOpen, setQrOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [pairMessage, setPairMessage] = useState('');
  const [pairError, setPairError] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/wa', { cache: 'no-store' });
      if (res.ok) {
        const data: WaStatusInfo = await res.json();
        setInfo(data);
        onStatusChange?.(data.status === 'open');
      }
    } finally {
      setLoading(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const stopPairingStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setPairingBusy(false);
  }, []);

  useEffect(() => {
    return () => stopPairingStream();
  }, [stopPairingStream]);

  function startLiveQr() {
    stopPairingStream();
    setQrOpen(true);
    setQrDataUrl('');
    setPairError('');
    setPairMessage('Menghubungi server WhatsApp untuk membuat QR...');
    setPairingBusy(true);

    const es = new EventSource('/api/wa/pair');
    esRef.current = es;

    es.addEventListener('status', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (d.message) setPairMessage(d.message);
      } catch {
        // ignore
      }
    });

    es.addEventListener('qr', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (d.qrDataUrl) {
          setQrDataUrl(d.qrDataUrl);
          setPairMessage('QR siap! Segera scan lewat WhatsApp di HP.');
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('paired', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data || '{}');
        setInfo((prev) => ({
          ...prev,
          status: 'open',
          user: d.user || prev.user,
          cloudCached: true,
          cloudUpdatedAt: d.updatedAt || new Date().toISOString(),
        }));
      } catch {
        // ignore
      }
      setPairMessage('WhatsApp berhasil terhubung & disimpan ke cloud!');
      setQrDataUrl('');
      stopPairingStream();
      onStatusChange?.(true);
      void fetchStatus();
      setTimeout(() => {
        setQrOpen(false);
      }, 1500);
    });

    es.addEventListener('error', (ev) => {
      const msgEvent = ev as MessageEvent;
      if (msgEvent.data) {
        try {
          const d = JSON.parse(msgEvent.data);
          setPairError(d.error || 'Gagal membuat / scan QR WhatsApp.');
        } catch {
          setPairError('Koneksi scan QR terputus.');
        }
      } else {
        setPairError('Koneksi ke server QR berakhir. Klik "Scan QR Ulang".');
      }
      stopPairingStream();
    });
  }

  async function handleDisconnect() {
    if (!confirm('Putuskan sesi WhatsApp yang sedang tersambung?')) return;
    await fetch('/api/wa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect' }),
    });
    await fetchStatus();
  }

  const waNumber = info.user?.id ? info.user.id.split(':')[0] : '';

  return (
    <div className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-espresso-900">
              Koneksi WhatsApp Admin (Notif Otomatis)
            </h3>
            <span
              className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                info.status === 'open'
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  : 'bg-amber-100 text-amber-800 border border-amber-200'
              }`}
            >
              {loading
                ? 'Mengecek...'
                : info.status === 'open'
                ? `Terhubung${waNumber ? ` • ${waNumber}` : ''}`
                : 'Belum Terhubung'}
            </span>
          </div>
          <p className="text-[11px] text-espresso-700/70">
            {info.status === 'open'
              ? `Akun ${info.user?.name || 'Admin'} (${waNumber || 'aktif'}) siap mengirim rincian stok, nota ongkir & bukti refund via Baileys${info.cloudCached ? ' (tersimpan aman di Cloud)' : ''}.`
              : info.isCloudflare && !info.hasGateway
              ? 'Di Cloudflare Workers, scan QR langsung tidak didukung (runtime serverless). Jalankan `npm run wa-server` di PC/VPS/Railway lalu isi URL Gateway di tab Orderan, atau pakai tombol WA Web (wa.me).'
              : 'Klik Scan QR untuk menautkan WhatsApp admin langsung dari browser agar bisa kirim info barang tersedia/kosong otomatis.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!(info.isCloudflare && !info.hasGateway) && (
            <button
              type="button"
              onClick={startLiveQr}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition"
            >
              {info.status === 'open' ? 'Ganti / Scan QR Baru' : 'Scan QR WhatsApp'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="px-3 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
          >
            {showGuide ? 'Tutup Cara Konek' : 'Cara Konek QR'}
          </button>
          {info.status === 'open' && (
            <button
              type="button"
              onClick={handleDisconnect}
              className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-lg border border-red-200 transition"
            >
              Putuskan
            </button>
          )}
        </div>
      </div>

      {showGuide && (
        <div className="bg-cream-50 border border-cream-200 rounded-xl p-3 text-xs text-espresso-800 space-y-1.5">
          <p className="font-bold text-espresso-900">
            Panduan Menghubungkan WhatsApp dengan Scan QR:
          </p>
          <ol className="list-decimal pl-5 space-y-1">
            <li>
              Siapkan HP yang terpasang WhatsApp toko/admin Jastipbunn.
            </li>
            <li>
              Klik tombol <strong>Scan QR WhatsApp</strong> di atas — tunggu sebentar sampai gambar QR muncul di layar (berlaku ±50 detik).
            </li>
            <li>
              Di WhatsApp HP: buka <strong>Titik 3 (Android) / Pengaturan (iPhone)</strong> →{' '}
              <strong>Perangkat Tertaut</strong> → <strong>Tautkan Perangkat</strong>.
            </li>
            <li>
              Arahkan kamera HP ke QR Code yang tampil. Setelah terbaca, tunggu ±5 detik sampai status menjadi <strong>Terhubung</strong> (otomatis tersimpan ke Cloud).
            </li>
          </ol>
          <p className="text-[11px] text-espresso-700/75 pt-1">
            Tips: Tanpa koneksi Baileys pun, setiap pesanan tetap punya tombol{' '}
            <strong>Preview &amp; Kirim WA Web (wa.me)</strong> untuk langsung membuka chat pelanggan dengan pesan yang sudah terisi lengkap.
          </p>
        </div>
      )}

      {/* Live QR Modal */}
      {qrOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            stopPairingStream();
            setQrOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-md w-full p-6 shadow-2xl space-y-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-cream-200 pb-3">
              <h3 className="text-base font-extrabold text-espresso-900">
                Scan QR WhatsApp Admin
              </h3>
              <button
                type="button"
                onClick={() => {
                  stopPairingStream();
                  setQrOpen(false);
                }}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900"
              >
                Tutup
              </button>
            </div>

            {pairError && (
              <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 text-xs font-semibold">
                {pairError}
              </div>
            )}

            <p className="text-xs font-semibold text-espresso-800">{pairMessage}</p>

            {qrDataUrl ? (
              <div className="flex justify-center">
                <img
                  src={qrDataUrl}
                  alt="QR WhatsApp"
                  className="w-60 h-60 rounded-xl border-2 border-cream-300 bg-white p-2"
                />
              </div>
            ) : pairingBusy ? (
              <div className="w-56 h-56 mx-auto rounded-xl bg-cream-50 border border-cream-200 flex items-center justify-center text-xs text-espresso-700/70">
                Memuat QR...
              </div>
            ) : null}

            <div className="bg-cream-50 border border-cream-200 rounded-xl p-3 text-left text-[11px] text-espresso-800 space-y-1">
              <p className="font-bold">Langkah Scan:</p>
              <p>1. Buka WhatsApp di HP → Perangkat Tertaut → Tautkan Perangkat</p>
              <p>2. Arahkan kamera ke QR Code di atas</p>
              <p>3. Tunggu ±5 detik hingga modal ini menutup otomatis</p>
            </div>

            <div className="flex justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={startLiveQr}
                className="px-4 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 text-white text-xs font-bold rounded-lg transition"
              >
                Scan QR Ulang
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
