'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import type { OrderItem, OrderRecord, OrderSettings, OrdersDb } from '../lib/types';
import {
  DEFAULT_FLAT_FEE,
  DEFAULT_ORDER_SETTINGS,
  computeOrderTotals,
  formatRupiah,
  formatWaInvoiceMessage,
} from '../lib/orders-parser';

interface WaState {
  status: 'close' | 'connecting' | 'qr' | 'open';
  qrDataUrl?: string;
  user?: { id?: string; name?: string };
  error?: string;
  hasSavedAuth: boolean;
  hasGateway?: boolean;
  cloudCached?: boolean;
  cloudUpdatedAt?: string;
  isVercel: boolean;
}

type FilterTab = 'all' | 'belum' | 'terkirim' | 'gagal' | 'dp';

export default function OrdersManager() {
  const [db, setDb] = useState<OrdersDb>({
    settings: DEFAULT_ORDER_SETTINGS,
    orders: [],
  });
  const [waState, setWaState] = useState<WaState>({
    status: 'close',
    hasSavedAuth: false,
    isVercel: false,
  });
  const [isVercel, setIsVercel] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sendingIds, setSendingIds] = useState<Set<string>>(new Set());

  // Local unsaved edits map by orderId
  const [draftEdits, setDraftEdits] = useState<Record<string, OrderRecord>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  // Filters & selection
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedRawIds, setExpandedRawIds] = useState<Set<string>>(new Set());

  // Settings drawer
  const [showSettings, setShowSettings] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<OrderSettings>(DEFAULT_ORDER_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [quickGatewayUrl, setQuickGatewayUrl] = useState('');

  // Preview WA modal
  const [previewOrder, setPreviewOrder] = useState<OrderRecord | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [previewTs, setPreviewTs] = useState<number>(0);

  // Print queue
  const [printOrders, setPrintOrders] = useState<OrderRecord[]>([]);

  const fetchOrders = useCallback(async (forceSync = false) => {
    try {
      const res = await fetch(`/api/orders${forceSync ? '?sync=1' : ''}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setDb(data.db);
        setIsVercel(Boolean(data.isVercel));
      }
    } catch (err) {
      console.error('fetchOrders error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchWaStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/wa', { cache: 'no-store' });
      if (res.ok) {
        const data: WaState = await res.json();
        setWaState(data);
      }
    } catch (err) {
      console.error('fetchWaStatus error:', err);
    }
  }, []);

  useEffect(() => {
    void fetchOrders(false);
    void fetchWaStatus();

    const ordersPoll = setInterval(() => {
      void fetchOrders(false);
    }, 30000);

    return () => clearInterval(ordersPoll);
  }, [fetchOrders, fetchWaStatus]);

  // Poll WA state faster while QR / connecting
  useEffect(() => {
    if (waState.status !== 'qr' && waState.status !== 'connecting') return;
    const t = setInterval(() => {
      void fetchWaStatus();
    }, 2500);
    return () => clearInterval(t);
  }, [waState.status, fetchWaStatus]);

  // Sync settingsDraft whenever settings change from server and drawer is closed
  useEffect(() => {
    if (!showSettings) {
      setSettingsDraft(db.settings);
    }
  }, [db.settings, showSettings]);

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_now' }),
      });
      const data = await res.json();
      if (data.db) setDb(data.db);
      if (data.result?.error) {
        alert('Scan gagal: ' + data.result.error);
      } else if (data.result) {
        alert(
          `Scan selesai: ${data.result.added} order baru ditambahkan (total ${data.result.totalRows} baris sheet, ${data.result.totalOrders} order lokal).`
        );
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleToggleAutoSync() {
    const nextVal = !db.settings.autoSyncEnabled;
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_settings',
        payload: { autoSyncEnabled: nextVal },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setDb(data.db);
    }
  }

  async function handleSaveSettings() {
    setSavingSettings(true);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_settings', payload: settingsDraft }),
      });
      if (res.ok) {
        const data = await res.json();
        setDb(data.db);
        setShowSettings(false);
        await fetchWaStatus();
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleQuickGatewayConnect() {
    const clean = quickGatewayUrl.trim();
    if (!clean) {
      alert('Masukkan URL server Baileys (misal dari Railway / Render / VPS).');
      return;
    }
    setSavingSettings(true);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_settings', payload: { waGatewayUrl: clean } }),
      });
      if (res.ok) {
        const data = await res.json();
        setDb(data.db);
        await handleConnectWa(false);
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleApplyDefaultFee() {
    const fee = Number(settingsDraft.defaultFeePerItem) || 0;
    if (!confirm(`Terapkan fee ${formatRupiah(fee)}/pcs ke semua order yang belum terkirim WA?`)) {
      return;
    }
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'apply_default_fee', payload: { fee } }),
    });
    if (res.ok) {
      const data = await res.json();
      setDb(data.db);
      setDraftEdits({});
      alert(`Fee diterapkan ke ${data.updatedCount} order.`);
    }
  }

  async function handleConnectWa(forceFresh = false) {
    const res = await fetch('/api/wa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'connect', payload: { forceFresh } }),
    });
    const data = await res.json();
    if (data.state) setWaState(data.state);
  }

  async function handleDisconnectWa() {
    if (!confirm('Putuskan sesi WhatsApp? Anda harus scan QR ulang nanti.')) return;
    const res = await fetch('/api/wa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect' }),
    });
    const data = await res.json();
    if (data.state) setWaState(data.state);
  }

  // Merge server order with any unsaved local edits
  function getEffectiveOrder(order: OrderRecord): OrderRecord {
    return draftEdits[order.id] || order;
  }

  function updateDraftOrder(order: OrderRecord, updater: (cur: OrderRecord) => OrderRecord) {
    setDraftEdits((prev) => {
      const cur = prev[order.id] || order;
      return { ...prev, [order.id]: updater(cur) };
    });
  }

  function updateItemField(
    order: OrderRecord,
    itemIndex: number,
    patch: Partial<OrderItem>
  ) {
    updateDraftOrder(order, (cur) => ({
      ...cur,
      items: cur.items.map((it, i) => (i === itemIndex ? { ...it, ...patch } : it)),
    }));
  }

  function addItemRow(order: OrderRecord) {
    updateDraftOrder(order, (cur) => ({
      ...cur,
      items: [
        ...cur.items,
        {
          id: `item-${Date.now()}`,
          rawText: '',
          name: 'Item tambahan',
          qty: 1,
          unitPrice: 0,
          fee: Number(db.settings.defaultFeePerItem) || DEFAULT_FLAT_FEE,
          status: 'dapat',
        },
      ],
    }));
  }

  function removeItemRow(order: OrderRecord, itemIndex: number) {
    updateDraftOrder(order, (cur) => ({
      ...cur,
      items: cur.items.filter((_, i) => i !== itemIndex),
    }));
  }

  async function saveOrderChanges(orderId: string): Promise<OrderRecord | null> {
    const edited = draftEdits[orderId];
    if (!edited) return db.orders.find((o) => o.id === orderId) || null;

    setSavingId(orderId);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_order',
          payload: {
            id: edited.id,
            customerName: edited.customerName,
            phoneNormalized: edited.phoneNormalized,
            items: edited.items,
            dpAmount: edited.dpAmount,
            shippingFee: edited.shippingFee,
            notes: edited.notes,
          },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setDb(data.db);
        setDraftEdits((prev) => {
          const copy = { ...prev };
          delete copy[orderId];
          return copy;
        });
        return data.order;
      }
      return null;
    } finally {
      setSavingId(null);
    }
  }

  async function handleDeleteOrder(order: OrderRecord) {
    if (!confirm(`Hapus order dari "${order.customerName}" dari database lokal?`)) return;
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete_order', payload: { id: order.id } }),
    });
    if (res.ok) {
      const data = await res.json();
      setDb(data.db);
    }
  }

  async function handlePrintOrders(targets: OrderRecord[]) {
    if (targets.length === 0) return;

    // Save any unsaved edits on target orders first
    const finalized: OrderRecord[] = [];
    for (const ord of targets) {
      if (draftEdits[ord.id]) {
        const saved = await saveOrderChanges(ord.id);
        if (saved) finalized.push(saved);
      } else {
        finalized.push(ord);
      }
    }

    setPrintOrders(finalized);
    await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'mark_printed',
        payload: { orderIds: finalized.map((o) => o.id) },
      }),
    });

    setTimeout(() => {
      window.print();
      void fetchOrders(false);
    }, 150);
  }

  async function handleOpenWaMe(order: OrderRecord, customText?: string) {
    if (!order.phoneNormalized) {
      alert(`Nomor HP tidak valid (${order.phoneRaw})`);
      return;
    }

    let finalOrder = order;
    if (draftEdits[order.id]) {
      const saved = await saveOrderChanges(order.id);
      if (saved) finalOrder = saved;
    }

    const msg = customText || formatWaInvoiceMessage(finalOrder, db.settings);
    const waUrl = `https://wa.me/${finalOrder.phoneNormalized}?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');

    const res = await fetch('/api/wa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mark_wa_sent', payload: { id: finalOrder.id } }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.db) setDb(data.db);
    }
  }

  async function handleSendWaBatch(
    targets: OrderRecord[],
    customTextMap?: Record<string, string>
  ) {
    if (waState.status !== 'open') {
      alert('WhatsApp Baileys belum terhubung. Silakan hubungkan dan scan QR dulu.');
      return;
    }
    if (targets.length === 0) return;

    if (targets.length > 1) {
      const ok = confirm(
        `Kirim tagihan otomatis via WhatsApp ke ${targets.length} pelanggan terpilih?`
      );
      if (!ok) return;
    }

    // Save unsaved edits before sending
    const orderIds: string[] = [];
    for (const ord of targets) {
      if (draftEdits[ord.id]) {
        await saveOrderChanges(ord.id);
      }
      orderIds.push(ord.id);
    }

    setSendingIds(new Set(orderIds));
    try {
      const res = await fetch('/api/wa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_invoices',
          payload: { orderIds, customTextMap },
        }),
      });
      const data = await res.json();
      if (data.db) setDb(data.db);
      if (data.state) setWaState(data.state);

      if (!res.ok) {
        alert('Gagal kirim WA: ' + (data.error || 'Error server'));
        return;
      }

      const results = (data.results || []) as Array<{
        customerName: string;
        ok: boolean;
        error?: string;
      }>;
      const okCount = results.filter((r) => r.ok).length;
      const failList = results.filter((r) => !r.ok);

      if (failList.length === 0) {
        alert(`Berhasil terkirim ke ${okCount} pelanggan via WhatsApp.`);
      } else {
        const failLines = failList
          .map((f) => `- ${f.customerName}: ${f.error}`)
          .join('\n');
        alert(`Terkirim: ${okCount}, Gagal: ${failList.length}\n\nDetail gagal:\n${failLines}`);
      }
    } finally {
      setSendingIds(new Set());
    }
  }

  // Count how many orders share the same phone number
  const phoneCounts = useMemo(() => {
    const map = new Map<string, number>();
    db.orders.forEach((o) => {
      const key = o.phoneNormalized || o.phoneRaw;
      if (!key) return;
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [db.orders]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    // Show newest orders first
    return [...db.orders].reverse().filter((o) => {
      if (filterTab === 'belum' && o.waStatus !== 'belum') return false;
      if (filterTab === 'terkirim' && o.waStatus !== 'terkirim') return false;
      if (filterTab === 'gagal' && o.waStatus !== 'gagal') return false;
      if (filterTab === 'dp' && !o.dpProofUrl && o.dpAmount <= 0) return false;
      if (!q) return true;
      return (
        o.customerName.toLowerCase().includes(q) ||
        o.phoneRaw.toLowerCase().includes(q) ||
        o.phoneNormalized.includes(q) ||
        o.rawOrderText.toLowerCase().includes(q)
      );
    });
  }, [db.orders, filterTab, searchQuery]);

  const counts = useMemo(() => {
    return {
      all: db.orders.length,
      belum: db.orders.filter((o) => o.waStatus === 'belum').length,
      terkirim: db.orders.filter((o) => o.waStatus === 'terkirim').length,
      gagal: db.orders.filter((o) => o.waStatus === 'gagal').length,
      dp: db.orders.filter((o) => Boolean(o.dpProofUrl) || o.dpAmount > 0).length,
    };
  }, [db.orders]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllFiltered() {
    const allFilteredSelected =
      filteredOrders.length > 0 && filteredOrders.every((o) => selectedIds.has(o.id));
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredOrders.map((o) => o.id)));
    }
  }

  const selectedOrdersList = useMemo(
    () => db.orders.filter((o) => selectedIds.has(o.id)).map(getEffectiveOrder),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db.orders, selectedIds, draftEdits]
  );

  return (
    <>
      <div className="space-y-6 print:hidden">
        {/* Top Control Cards: Sheet Sync + WhatsApp Baileys */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Card 1: Google Sheet Sync */}
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-espresso-900">
                  Sync Spreadsheet Cloud
                </h2>
                <p className="text-xs text-espresso-700/70">
                  Scan otomatis tiap 1 menit ke cloud database tanpa duplikasi.
                </p>
              </div>
              <span
                className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${
                  db.settings.autoSyncEnabled
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-cream-200 text-espresso-700'
                }`}
              >
                {db.settings.autoSyncEnabled ? 'Auto 1 Menit: ON' : 'Auto: OFF'}
              </span>
            </div>

            <div className="bg-cream-50 border border-cream-200 rounded-lg p-3 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-espresso-700/70">
                  Total Order Cloud: <strong className="text-espresso-900">{db.orders.length}</strong>
                </span>
                <span className="text-espresso-700/70">
                  Scan Terakhir:{' '}
                  <strong className="text-espresso-900">
                    {db.lastSyncAt
                      ? new Date(db.lastSyncAt).toLocaleTimeString('id-ID')
                      : 'Belum pernah'}
                  </strong>
                </span>
              </div>
              {db.lastSyncError && (
                <p className="text-red-600 font-semibold">Error: {db.lastSyncError}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                onClick={handleSyncNow}
                disabled={syncing}
                className="px-3.5 py-2 bg-rosebrand-500 hover:bg-rosebrand-600 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition"
              >
                {syncing ? 'Memindai...' : 'Scan Sekarang'}
              </button>
              <button
                onClick={handleToggleAutoSync}
                className="px-3 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
              >
                {db.settings.autoSyncEnabled ? 'Matikan Auto-Scan' : 'Aktifkan Auto-Scan'}
              </button>
              <button
                onClick={() => setShowSettings((v) => !v)}
                className="px-3 py-2 bg-white hover:bg-cream-100 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
              >
                {showSettings ? 'Tutup Pengaturan' : 'Pengaturan Sheet & Rekening'}
              </button>
              <a
                href={db.settings.sheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-rosebrand-600 hover:underline ml-auto"
              >
                Buka Spreadsheet →
              </a>
            </div>
          </div>

          {/* Card 2: WhatsApp Baileys */}
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-espresso-900">WhatsApp Baileys</h2>
                <p className="text-xs text-espresso-700/70">
                  Kirim tagihan otomatis langsung ke nomor WA pelanggan.
                </p>
              </div>
              <span
                className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${
                  waState.status === 'open'
                    ? 'bg-emerald-100 text-emerald-800'
                    : isVercel && !waState.hasGateway
                    ? 'bg-blue-50 text-blue-800'
                    : waState.status === 'qr' || waState.status === 'connecting'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-cream-200 text-espresso-700'
                }`}
              >
                {waState.status === 'open'
                  ? waState.cloudCached
                    ? 'Terhubung (Cloud Cache)'
                    : 'Terhubung'
                  : isVercel && !waState.hasGateway
                  ? 'Menunggu Cache / WA Web'
                  : waState.status === 'qr'
                  ? 'Scan QR'
                  : waState.status === 'connecting'
                  ? 'Menyambungkan...'
                  : 'Terputus'}
              </span>
            </div>

            {isVercel && !waState.hasGateway && waState.status !== 'open' && (
              <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 space-y-2">
                <p className="font-bold">Belum ada sesi WhatsApp di Cloud:</p>
                <p>
                  Kamu bisa langsung klik tombol <strong>Scan QR WhatsApp</strong> di tab{' '}
                  <strong>Booking &amp; Pembayaran</strong> (otomatis simpan ke Cloud), atau jalankan
                  dari PC (<code>npm run wa-server</code> → buka{' '}
                  <code>http://localhost:3001/qr</code>), atau isi URL Server Baileys Eksternal:
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    placeholder="https://nama-wa-server.up.railway.app"
                    value={quickGatewayUrl}
                    onChange={(e) => setQuickGatewayUrl(e.target.value)}
                    className="flex-1 text-xs border border-amber-300 rounded-lg px-2.5 py-1.5 bg-white text-espresso-900 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                  />
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={handleQuickGatewayConnect}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg whitespace-nowrap transition"
                  >
                    {savingSettings ? 'Menghubungkan...' : 'Simpan URL'}
                  </button>
                </div>
              </div>
            )}

            {waState.status === 'open' && (
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-900">
                Akun aktif:{' '}
                <strong>
                  {waState.user?.name || 'WhatsApp'}{' '}
                  {waState.user?.id ? `(${waState.user.id.split(':')[0]})` : ''}
                </strong>
                {waState.cloudCached && (
                  <span className="block text-[11px] text-emerald-700 mt-0.5">
                    Menggunakan cache sesi terenkripsi di Vercel Cloud.
                  </span>
                )}
              </div>
            )}

            {waState.status === 'qr' && waState.qrDataUrl && (
              <div className="flex flex-col sm:flex-row items-center gap-4 bg-cream-50 border border-cream-200 rounded-lg p-3">
                <img
                  src={waState.qrDataUrl}
                  alt="QR WhatsApp Baileys"
                  className="w-40 h-40 rounded-lg border border-cream-300 bg-white p-1"
                />
                <div className="text-xs text-espresso-800 space-y-1">
                  <p className="font-bold">Scan QR dengan WhatsApp HP:</p>
                  <p>1. Buka WhatsApp → Titik 3 / Pengaturan</p>
                  <p>2. Pilih Perangkat Tertaut → Tautkan Perangkat</p>
                  <p>3. Arahkan kamera ke QR di samping</p>
                </div>
              </div>
            )}

            {waState.error && (
              <p className="text-xs text-red-600 font-semibold">{waState.error}</p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {waState.status === 'open' ? (
                <button
                  onClick={handleDisconnectWa}
                  className="px-3.5 py-2 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-lg border border-red-200 transition"
                >
                  Putuskan WhatsApp
                </button>
              ) : !isVercel || waState.hasGateway ? (
                <>
                  <button
                    onClick={() => handleConnectWa(false)}
                    disabled={waState.status === 'connecting'}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition"
                  >
                    {waState.status === 'connecting'
                      ? 'Menyambungkan...'
                      : waState.status === 'qr'
                      ? 'Muat Ulang Koneksi'
                      : 'Hubungkan WhatsApp'}
                  </button>
                  {waState.hasSavedAuth && (
                    <button
                      onClick={() => handleConnectWa(true)}
                      className="px-3 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
                    >
                      Reset & Scan QR Baru
                    </button>
                  )}
                </>
              ) : (
                <button
                  onClick={() => fetchWaStatus()}
                  className="px-3.5 py-2 bg-cream-100 hover:bg-cream-200 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
                >
                  Cek Status Cache Cloud
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Settings Drawer */}
        {showSettings && (
          <div className="bg-white rounded-xl border border-cream-200 p-5 shadow-xs space-y-4">
            <h3 className="text-sm font-bold text-espresso-900 border-b border-cream-200 pb-2">
              Pengaturan Spreadsheet, Fee Jastip & Info Pembayaran
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Link Google Spreadsheet
                </label>
                <input
                  type="text"
                  value={settingsDraft.sheetUrl}
                  onChange={(e) =>
                    setSettingsDraft((s) => ({ ...s, sheetUrl: e.target.value }))
                  }
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Default Fee Jastip / Item (Rp)
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={settingsDraft.defaultFeePerItem}
                    onChange={(e) =>
                      setSettingsDraft((s) => ({
                        ...s,
                        defaultFeePerItem: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                  />
                  <button
                    type="button"
                    onClick={handleApplyDefaultFee}
                    className="px-3 py-2 bg-cream-200 hover:bg-cream-300 text-espresso-900 text-xs font-bold rounded-lg whitespace-nowrap transition"
                  >
                    Terapkan ke Order Pending
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Info Rekening / Pembayaran (untuk Nota & WA)
                </label>
                <textarea
                  rows={3}
                  value={settingsDraft.bankInfo}
                  onChange={(e) =>
                    setSettingsDraft((s) => ({ ...s, bankInfo: e.target.value }))
                  }
                  placeholder="Contoh: BCA 1234567890 a.n. Jastipbunn"
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Catatan Footer Tagihan
                </label>
                <textarea
                  rows={3}
                  value={settingsDraft.footerNote}
                  onChange={(e) =>
                    setSettingsDraft((s) => ({ ...s, footerNote: e.target.value }))
                  }
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  URL Server Baileys Eksternal (Opsional - Railway/VPS)
                </label>
                <input
                  type="text"
                  placeholder="https://baileys-server-kamu.up.railway.app"
                  value={settingsDraft.waGatewayUrl || ''}
                  onChange={(e) =>
                    setSettingsDraft((s) => ({ ...s, waGatewayUrl: e.target.value }))
                  }
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-espresso-800 mb-1">
                  Token Server Baileys (Opsional)
                </label>
                <input
                  type="password"
                  placeholder="Kosongkan jika tidak pakai auth token"
                  value={settingsDraft.waGatewayToken || ''}
                  onChange={(e) =>
                    setSettingsDraft((s) => ({ ...s, waGatewayToken: e.target.value }))
                  }
                  className="w-full text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={handleSaveSettings}
                disabled={savingSettings}
                className="px-4 py-2 bg-espresso-800 hover:bg-espresso-900 text-white text-xs font-bold rounded-lg transition"
              >
                {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan'}
              </button>
            </div>
          </div>
        )}

        {/* Filters & Batch Actions */}
        <div className="bg-white rounded-xl border border-cream-200 p-4 shadow-xs space-y-3">
          <div className="flex flex-col md:flex-row gap-3 justify-between">
            <input
              type="text"
              placeholder="Cari nama pelanggan, no HP, atau nama barang..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 text-xs border border-cream-300 rounded-lg px-3 py-2 bg-cream-50/50 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
            />

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', `Semua (${counts.all})`],
                  ['belum', `Belum WA (${counts.belum})`],
                  ['terkirim', `Terkirim (${counts.terkirim})`],
                  ['gagal', `Gagal (${counts.gagal})`],
                  ['dp', `Ada DP (${counts.dp})`],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  onClick={() => setFilterTab(tabKey)}
                  className={`text-xs px-3 py-1.5 rounded-lg font-semibold transition ${
                    filterTab === tabKey
                      ? 'bg-espresso-800 text-cream-50'
                      : 'bg-cream-100 text-espresso-800 hover:bg-cream-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-cream-200">
            <div className="flex items-center gap-2">
              <button
                onClick={toggleSelectAllFiltered}
                className="text-xs font-bold text-espresso-800 px-3 py-1.5 rounded-lg border border-cream-300 hover:bg-cream-100 transition"
              >
                {filteredOrders.length > 0 &&
                filteredOrders.every((o) => selectedIds.has(o.id))
                  ? 'Batal Pilih Semua'
                  : `Pilih Semua (${filteredOrders.length})`}
              </button>
              {selectedIds.size > 0 && (
                <span className="text-xs font-semibold text-rosebrand-600">
                  {selectedIds.size} order dipilih
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                disabled={selectedOrdersList.length === 0}
                onClick={() => handlePrintOrders(selectedOrdersList)}
                className="px-3.5 py-1.5 bg-cream-200 hover:bg-cream-300 disabled:opacity-40 text-espresso-900 text-xs font-bold rounded-lg transition"
              >
                Print Tagihan Terpilih ({selectedOrdersList.length})
              </button>
              <button
                disabled={
                  selectedOrdersList.length === 0 ||
                  sendingIds.size > 0 ||
                  waState.status !== 'open'
                }
                onClick={() => handleSendWaBatch(selectedOrdersList)}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
              >
                {sendingIds.size > 0
                  ? 'Mengirim WA...'
                  : `Kirim WA Terpilih (${selectedOrdersList.length})`}
              </button>
            </div>
          </div>
        </div>

        {/* Orders List */}
        {loading ? (
          <div className="bg-white rounded-xl border border-cream-200 p-10 text-center text-sm text-espresso-700/60">
            Memuat data order...
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="bg-white rounded-xl border border-cream-200 p-10 text-center space-y-2">
            <p className="text-sm font-bold text-espresso-900">Tidak ada order ditemukan.</p>
            <p className="text-xs text-espresso-700/60">
              Klik Scan Sekarang untuk menarik data terbaru dari Google Spreadsheet.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredOrders.map((baseOrder) => {
              const order = getEffectiveOrder(baseOrder);
              const isDirty = Boolean(draftEdits[baseOrder.id]);
              const totals = computeOrderTotals(order);
              const isSelected = selectedIds.has(order.id);
              const isSending = sendingIds.has(order.id);
              const phoneKey = order.phoneNormalized || order.phoneRaw;
              const duplicatePhoneCount = phoneCounts.get(phoneKey) || 1;
              const showRaw = expandedRawIds.has(order.id);

              return (
                <div
                  key={order.id}
                  className={`bg-white rounded-xl border p-4 sm:p-5 shadow-xs space-y-3 transition ${
                    isSelected ? 'border-rosebrand-500 ring-1 ring-rosebrand-500/30' : 'border-cream-200'
                  }`}
                >
                  {/* Order Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-cream-200 pb-3">
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(order.id)}
                        className="mt-1 w-4 h-4 accent-rosebrand-500 cursor-pointer"
                      />
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-extrabold text-sm sm:text-base text-espresso-900">
                            {order.customerName}
                          </h3>
                          {duplicatePhoneCount > 1 && (
                            <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded">
                              {duplicatePhoneCount}x order
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                              order.waStatus === 'terkirim'
                                ? 'bg-emerald-100 text-emerald-800'
                                : order.waStatus === 'gagal'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-cream-200 text-espresso-800'
                            }`}
                          >
                            {order.waStatus === 'terkirim'
                              ? 'WA Terkirim'
                              : order.waStatus === 'gagal'
                              ? 'WA Gagal'
                              : 'Belum Kirim WA'}
                          </span>
                          {order.printedAt && (
                            <span className="text-[10px] font-semibold bg-blue-50 text-blue-700 px-2 py-0.5 rounded">
                              Sudah Diprint
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-espresso-700/75">
                          <span>
                            WA:{' '}
                            <strong className="font-mono text-espresso-900">
                              {order.phoneNormalized || order.phoneRaw || '-'}
                            </strong>
                          </span>
                          <span>Form: {order.timestamp || '-'}</span>
                          {order.dpProofUrl && (
                            <a
                              href={order.dpProofUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-rosebrand-600 font-bold hover:underline"
                            >
                              Lihat Bukti DP →
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRawIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(order.id)) next.delete(order.id);
                                else next.add(order.id);
                                return next;
                              })
                            }
                            className="text-espresso-700 underline hover:text-espresso-900"
                          >
                            {showRaw ? 'Sembunyikan catatan asli' : 'Lihat catatan asli form'}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="text-left sm:text-right pl-7 sm:pl-0">
                      <span className="text-[11px] text-espresso-700/70 block">
                        {totals.shippingFee > 0 ? 'Sisa Bayar' : 'Sisa Bayar (Diluar Ongkir)'}
                      </span>
                      <span className="text-base sm:text-lg font-black text-rosebrand-600">
                        {formatRupiah(totals.sisaTagihan)}
                      </span>
                    </div>
                  </div>

                  {order.waError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-2">
                      Error WA: {order.waError}
                    </div>
                  )}

                  {showRaw && (
                    <div className="bg-cream-50 border border-cream-200 rounded-lg p-3 text-xs text-espresso-800 whitespace-pre-wrap">
                      <span className="font-bold block text-[10px] uppercase text-espresso-700/60 mb-1">
                        Teks Asli dari Kolom Orderan Spreadsheet:
                      </span>
                      {order.rawOrderText}
                    </div>
                  )}

                  {/* Parsed Items Rows */}
                  <div className="space-y-2">
                    <div className="hidden md:grid md:grid-cols-12 gap-2 text-[10px] font-bold uppercase text-espresso-700/60 px-1">
                      <div className="col-span-2">Status</div>
                      <div className="col-span-4">Barang / Varian</div>
                      <div className="col-span-1">Qty</div>
                      <div className="col-span-2">Harga Barang</div>
                      <div className="col-span-2">Fee Jastip</div>
                      <div className="col-span-1 text-right">Hapus</div>
                    </div>

                    {order.items.map((item, idx) => (
                      <div
                        key={item.id}
                        className={`grid grid-cols-1 md:grid-cols-12 gap-2 items-center p-2 rounded-lg border ${
                          item.status === 'kosong'
                            ? 'bg-cream-100/60 border-cream-200 opacity-65'
                            : 'bg-cream-50/40 border-cream-200'
                        }`}
                      >
                        <div className="md:col-span-2 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateItemField(order, idx, {
                                status: item.status === 'dapat' ? 'kosong' : 'dapat',
                              })
                            }
                            className={`text-[11px] font-bold px-2.5 py-1 rounded-md w-full transition ${
                              item.status === 'dapat'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {item.status === 'dapat' ? 'Dapat' : 'Kosong'}
                          </button>
                        </div>

                        <div className="md:col-span-4">
                          <input
                            type="text"
                            value={item.name}
                            onChange={(e) =>
                              updateItemField(order, idx, { name: e.target.value })
                            }
                            className={`w-full text-xs border border-cream-300 rounded-md px-2.5 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-rosebrand-500 ${
                              item.status === 'kosong' ? 'line-through' : ''
                            }`}
                          />
                        </div>

                        <div className="grid grid-cols-3 md:contents gap-2">
                          <div className="md:col-span-1">
                            <label className="md:hidden text-[10px] text-espresso-700/60 block">
                              Qty
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={item.qty}
                              onChange={(e) =>
                                updateItemField(order, idx, {
                                  qty: Math.max(1, Number(e.target.value) || 1),
                                })
                              }
                              className="w-full text-xs border border-cream-300 rounded-md px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-rosebrand-500"
                            />
                          </div>

                          <div className="md:col-span-2">
                            <label className="md:hidden text-[10px] text-espresso-700/60 block">
                              Harga Barang
                            </label>
                            <input
                              type="number"
                              min={0}
                              step={1000}
                              value={item.unitPrice}
                              onChange={(e) =>
                                updateItemField(order, idx, {
                                  unitPrice: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full text-xs border border-cream-300 rounded-md px-2.5 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-rosebrand-500"
                            />
                          </div>

                          <div className="md:col-span-2">
                            <label className="md:hidden text-[10px] text-espresso-700/60 block">
                              Fee Jastip
                            </label>
                            <input
                              type="number"
                              min={0}
                              step={1000}
                              value={item.fee}
                              onChange={(e) =>
                                updateItemField(order, idx, {
                                  fee: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full text-xs border border-cream-300 rounded-md px-2.5 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-rosebrand-500"
                            />
                          </div>
                        </div>

                        <div className="md:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => removeItemRow(order, idx)}
                            title="Hapus baris item"
                            className="text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded"
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => addItemRow(order)}
                      className="text-xs font-bold text-rosebrand-600 hover:underline"
                    >
                      + Tambah Baris Item
                    </button>
                  </div>

                  {/* Totals & Adjustments */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-cream-200">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-espresso-700/60 mb-1">
                        Ongkir (Rp)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        value={order.shippingFee}
                        onChange={(e) =>
                          updateDraftOrder(order, (cur) => ({
                            ...cur,
                            shippingFee: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                        className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/50"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-espresso-700/60 mb-1">
                        DP Masuk (Rp)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        value={order.dpAmount}
                        onChange={(e) =>
                          updateDraftOrder(order, (cur) => ({
                            ...cur,
                            dpAmount: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                        className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/50"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-espresso-700/60 mb-1">
                        Catatan Admin
                      </label>
                      <input
                        type="text"
                        placeholder="Catatan di nota / WA..."
                        value={order.notes}
                        onChange={(e) =>
                          updateDraftOrder(order, (cur) => ({ ...cur, notes: e.target.value }))
                        }
                        className="w-full text-xs border border-cream-300 rounded-lg px-2.5 py-1.5 bg-cream-50/50"
                      />
                    </div>
                  </div>

                  {/* Order Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-cream-200">
                    <div className="text-[11px] text-espresso-700/75 flex flex-wrap gap-x-3">
                      <span>Harga: {formatRupiah(totals.subtotalBarang)}</span>
                      <span>Fee Flat: {formatRupiah(totals.totalFee)}</span>
                      <span>Harga+Fee: {formatRupiah(totals.subtotalBarangDanFee)}</span>
                      {totals.shippingFee > 0 && (
                        <span>Ongkir: {formatRupiah(totals.shippingFee)}</span>
                      )}
                      <span>DP: -{formatRupiah(totals.dpAmount)}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isDirty && (
                        <button
                          onClick={() => saveOrderChanges(order.id)}
                          disabled={savingId === order.id}
                          className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold rounded-lg transition"
                        >
                          {savingId === order.id ? 'Menyimpan...' : 'Simpan Perubahan'}
                        </button>
                      )}
                      <button
                        onClick={async () => {
                          let target = order;
                          if (draftEdits[order.id]) {
                            const saved = await saveOrderChanges(order.id);
                            if (saved) target = saved;
                          }
                          setPreviewOrder(target);
                          setPreviewText(formatWaInvoiceMessage(target, db.settings));
                          setPreviewTs(Date.now());
                        }}
                        className="px-3 py-1.5 bg-white hover:bg-cream-100 text-espresso-800 text-xs font-bold rounded-lg border border-cream-300 transition"
                      >
                        Preview Nota &amp; Pesan
                      </button>
                      <button
                        onClick={() => handlePrintOrders([order])}
                        className="px-3 py-1.5 bg-cream-200 hover:bg-cream-300 text-espresso-900 text-xs font-bold rounded-lg transition"
                      >
                        Print Nota
                      </button>
                      <button
                        onClick={() => handleOpenWaMe(order)}
                        className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold rounded-lg transition"
                      >
                        Kirim WA (wa.me)
                      </button>
                      {(waState.status === 'open' || !isVercel || waState.hasGateway) && (
                        <button
                          onClick={() => handleSendWaBatch([order])}
                          disabled={isSending || waState.status !== 'open'}
                          className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold rounded-lg transition"
                        >
                          {isSending
                            ? 'Mengirim...'
                            : order.waStatus === 'terkirim'
                            ? 'Kirim Ulang Baileys'
                            : 'Kirim Baileys'}
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteOrder(order)}
                        className="px-2 py-1.5 text-xs text-red-600 hover:bg-red-50 rounded-lg font-medium"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Preview / Edit WA Message + Nota Foto Modal */}
      {previewOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden overflow-y-auto"
          onClick={() => setPreviewOrder(null)}
        >
          <div
            className="bg-white rounded-2xl border border-cream-200 max-w-3xl w-full p-5 space-y-4 shadow-xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-cream-200 pb-2">
              <h3 className="font-bold text-sm text-espresso-900">
                Preview Foto Nota &amp; Caption WA — {previewOrder.customerName}
              </h3>
              <button
                onClick={() => setPreviewOrder(null)}
                className="text-xs font-bold text-espresso-700 hover:text-espresso-900"
              >
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Lampiran Foto Nota (terkirim via Baileys)
                </span>
                <div className="border border-cream-200 rounded-xl overflow-hidden bg-cream-50">
                  <img
                    src={`/api/orders/nota?id=${encodeURIComponent(previewOrder.id)}&t=${previewTs}`}
                    alt={`Nota ${previewOrder.customerName}`}
                    className="w-full h-auto"
                  />
                </div>
                <a
                  href={`/api/orders/nota?id=${encodeURIComponent(previewOrder.id)}&t=${previewTs}`}
                  download={`nota-${previewOrder.customerName.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`}
                  className="inline-block text-xs font-bold text-rosebrand-600 hover:underline"
                >
                  Download Foto Nota (.png) →
                </a>
              </div>

              <div className="space-y-2 flex flex-col">
                <span className="text-[11px] font-bold uppercase text-espresso-700/70 block">
                  Caption / Pesan WhatsApp
                </span>
                <textarea
                  rows={16}
                  value={previewText}
                  onChange={(e) => setPreviewText(e.target.value)}
                  className="w-full flex-1 text-xs font-mono border border-cream-300 rounded-lg p-3 bg-cream-50/40 focus:outline-none focus:ring-2 focus:ring-rosebrand-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                onClick={() => setPreviewOrder(null)}
                className="px-3.5 py-2 text-xs font-bold border border-cream-300 rounded-lg hover:bg-cream-100"
              >
                Batal
              </button>
              <button
                onClick={async () => {
                  const target = previewOrder;
                  const txt = previewText;
                  setPreviewOrder(null);
                  await handleOpenWaMe(target, txt);
                }}
                className="px-3.5 py-2 text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg"
              >
                Buka WA Web (wa.me)
              </button>
              {(waState.status === 'open' || !isVercel || waState.hasGateway) && (
                <button
                  disabled={waState.status !== 'open' || sendingIds.has(previewOrder.id)}
                  onClick={async () => {
                    const target = previewOrder;
                    const txt = previewText;
                    setPreviewOrder(null);
                    await handleSendWaBatch([target], { [target.id]: txt });
                  }}
                  className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-lg"
                >
                  Kirim Otomatis Baileys
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Printable Invoice Layout (Visible ONLY during window.print()) */}
      <div className="hidden print:block bg-white text-black p-0 m-0">
        {printOrders.map((ord, idx) => {
          const totals = computeOrderTotals(ord);
          return (
            <div
              key={ord.id}
              className={`max-w-[360px] mx-auto border border-gray-400 p-4 text-xs space-y-2 ${
                idx < printOrders.length - 1 ? 'break-after-page mb-8' : ''
              }`}
            >
              <div className="text-center border-b border-dashed border-gray-400 pb-2">
                <p className="font-black text-base tracking-wide">JASTIPBUNN</p>
                <p className="text-[11px]">@jastipbunn_ | Nota Tagihan Jastip</p>
              </div>

              <div className="space-y-0.5 border-b border-dashed border-gray-400 pb-2">
                <p>
                  Pelanggan: <strong>{ord.customerName}</strong>
                </p>
                <p>No HP: {ord.phoneNormalized || ord.phoneRaw}</p>
                <p>Tanggal Form: {ord.timestamp || '-'}</p>
              </div>

              <div className="space-y-1 border-b border-dashed border-gray-400 pb-2">
                {ord.items.map((it, i) => (
                  <div key={it.id} className="flex justify-between gap-2">
                    <span className={it.status === 'kosong' ? 'line-through' : ''}>
                      {i + 1}. {it.name} ({it.qty}x){' '}
                      {it.status === 'kosong' ? '[KOSONG]' : ''}
                    </span>
                    <span className="font-mono whitespace-nowrap">
                      {it.status === 'kosong'
                        ? 'Rp 0'
                        : formatRupiah((it.unitPrice + it.fee) * it.qty)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-0.5 border-b border-dashed border-gray-400 pb-2">
                <div className="flex justify-between">
                  <span>Total Harga Barang</span>
                  <span className="font-mono">{formatRupiah(totals.subtotalBarang)}</span>
                </div>
                {totals.totalFee > 0 && (
                  <div className="flex justify-between">
                    <span>Total Fee Jastip</span>
                    <span className="font-mono">{formatRupiah(totals.totalFee)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold">
                  <span>Total Harga + Fee</span>
                  <span className="font-mono">{formatRupiah(totals.subtotalBarangDanFee)}</span>
                </div>
                {totals.shippingFee > 0 && (
                  <div className="flex justify-between">
                    <span>Ongkir</span>
                    <span className="font-mono">{formatRupiah(totals.shippingFee)}</span>
                  </div>
                )}
                {totals.dpAmount > 0 && (
                  <div className="flex justify-between">
                    <span>DP Masuk</span>
                    <span className="font-mono">-{formatRupiah(totals.dpAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-black text-sm pt-1 border-t border-gray-300">
                  <span>
                    {totals.activeCount === 0 && totals.dpAmount > 0
                      ? 'REFUND DP'
                      : totals.shippingFee > 0
                      ? 'SISA BAYAR'
                      : 'SISA BAYAR (Diluar Ongkir)'}
                  </span>
                  <span className="font-mono">
                    {formatRupiah(Math.abs(totals.sisaTagihan))}
                  </span>
                </div>
              </div>

              {ord.notes && (
                <p className="text-[11px]">
                  <strong>Catatan:</strong> {ord.notes}
                </p>
              )}

              {db.settings.bankInfo && (
                <div className="text-[11px] whitespace-pre-wrap pt-1">
                  <strong>Pembayaran:</strong>
                  <div>{db.settings.bankInfo}</div>
                </div>
              )}

              {db.settings.footerNote && (
                <p className="text-center text-[10px] pt-2 border-t border-dashed border-gray-400">
                  {db.settings.footerNote}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
