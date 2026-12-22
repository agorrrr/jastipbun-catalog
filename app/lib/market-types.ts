export const CHECKOUT_ENABLED =
  process.env.NEXT_PUBLIC_CHECKOUT_ENABLED === 'true';

export type BookingStatus =
  | 'pending_confirmation'
  | 'approved_unpaid'
  | 'payment_submitted'
  | 'paid'
  | 'rejected_empty'
  | 'cancelled';

export type ItemAvailability = 'pending' | 'available' | 'empty';

export interface MarketEvent {
  id: number;
  slug: string;
  name: string;
  description: string;
  active: boolean;
  sort_order: number;
  created_at?: string;
}

export interface MarketProduct {
  id: number;
  event_id: number;
  slug: string;
  name: string;
  category: string;
  description: string;
  original_price: number;
  sale_price: number;
  fee_per_item: number;
  image_url: string;
  variants: string[];
  sizes: string[];
  is_available: boolean;
  active: boolean;
  sort_order: number;
}

export interface BankAccount {
  bank: string;
  number: string;
  holder: string;
}

export interface StoreSettings {
  id: number;
  fee_per_item: number;
  qris_image_url: string;
  bank_accounts: BankAccount[];
  payment_instructions: string;
  updated_at?: string;
}

export interface CustomerProfile {
  id: string;
  full_name: string;
  email: string;
  phone_normalized: string;
  created_at?: string;
}

export interface CartItem {
  id: number;
  customer_id: string;
  product_id: number;
  variant: string;
  size: string;
  note: string;
  qty: number;
  product?: MarketProduct;
}

export interface BookingItem {
  id: number;
  booking_id: number;
  product_id: number | null;
  product_name: string;
  product_image_url: string;
  variant: string;
  size: string;
  note: string;
  qty_requested: number;
  qty_confirmed: number;
  unit_price: number;
  fee_per_item: number;
  availability: ItemAvailability;
}

export interface Booking {
  id: number;
  booking_code: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  status: BookingStatus;
  fee_per_item: number;
  subtotal_goods: number;
  total_fee: number;
  shipping_fee: number;
  total_payable: number;
  customer_note: string;
  admin_note: string;
  payment_method: '' | 'qris' | 'transfer';
  payment_proof_path: string;
  payment_proof_url?: string;
  payment_submitted_at?: string | null;
  approved_at?: string | null;
  paid_at?: string | null;
  created_at: string;
  updated_at?: string;
  items?: BookingItem[];
}

export const BOOKING_STATUS_META: Record<
  BookingStatus,
  { label: string; badgeClass: string; desc: string }
> = {
  pending_confirmation: {
    label: 'Menunggu Konfirmasi Admin',
    badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
    desc: 'Booking diterima. Admin sedang mengecek ketersediaan barang.',
  },
  approved_unpaid: {
    label: 'Disetujui • Siap Dibayar',
    badgeClass: 'bg-rosebrand-100 text-rosebrand-700 border border-rosebrand-200',
    desc: 'Barang tersedia telah dikonfirmasi. Silakan lanjut bayar via QRIS atau Transfer.',
  },
  payment_submitted: {
    label: 'Menunggu Verifikasi Bayar',
    badgeClass: 'bg-blue-50 text-blue-800 border border-blue-200',
    desc: 'Bukti pembayaran sudah dikirim. Admin sedang mengecek mutasi.',
  },
  paid: {
    label: 'Lunas • Diproses',
    badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    desc: 'Pembayaran terverifikasi lunas. Pesanan sedang diproses Jastipbun.',
  },
  rejected_empty: {
    label: 'Barang Kosong / Habis',
    badgeClass: 'bg-red-100 text-red-700 border border-red-200',
    desc: 'Semua barang dalam booking ini sedang habis.',
  },
  cancelled: {
    label: 'Dibatalkan',
    badgeClass: 'bg-cream-200 text-espresso-700 border border-cream-300',
    desc: 'Booking dibatalkan.',
  },
};

export function calcCartSummary(items: CartItem[], flatFee: number) {
  let totalQty = 0;
  let subtotalGoods = 0;
  let totalFee = 0;

  for (const item of items) {
    const qty = Math.max(1, Number(item.qty) || 1);
    const price = Math.max(0, Number(item.product?.sale_price) || 0);
    totalQty += qty;
    subtotalGoods += price * qty;
    totalFee += flatFee * qty;
  }

  return {
    totalQty,
    subtotalGoods,
    totalFee,
    estimatedTotal: subtotalGoods + totalFee,
  };
}

export function buildCartListText(
  items: CartItem[],
  flatFee: number,
  customerName?: string
): string {
  const summary = calcCartSummary(items, flatFee);
  const lines: string[] = [
    `*List Keranjang Jastipbun*${customerName ? ` — ${customerName}` : ''}`,
    '',
  ];

  items.forEach((item, idx) => {
    const prod = item.product;
    const qty = Math.max(1, Number(item.qty) || 1);
    const price = Math.max(0, Number(prod?.sale_price) || 0);
    const spec = [item.variant, item.size ? `Size ${item.size}` : '']
      .filter(Boolean)
      .join(' / ');
    const rowSub = (price + flatFee) * qty;
    lines.push(
      `${idx + 1}. ${prod?.name || 'Produk'}${spec ? ` (${spec})` : ''} ${qty}x — Harga ${formatRpLocal(
        price * qty
      )} + Fee ${formatRpLocal(flatFee * qty)} = *${formatRpLocal(rowSub)}*`
    );
    if (item.note) {
      lines.push(`   Catatan: ${item.note}`);
    }
  });

  lines.push('');
  lines.push(`Subtotal Barang (${summary.totalQty} pcs): ${formatRpLocal(summary.subtotalGoods)}`);
  lines.push(
    `Total Fee Jastip (${summary.totalQty} x ${formatRpLocal(flatFee)}): ${formatRpLocal(
      summary.totalFee
    )}`
  );
  lines.push(`*Estimasi Total (Diluar Ongkir): ${formatRpLocal(summary.estimatedTotal)}*`);
  return lines.join('\n');
}

export function discountPercent(originalPrice: number, salePrice: number): number {
  if (!originalPrice || originalPrice <= salePrice) return 0;
  return Math.round(((originalPrice - salePrice) / originalPrice) * 100);
}

export function slugifyText(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatRpLocal(amount: number): string {
  const rounded = Math.round(Number(amount) || 0);
  const sign = rounded < 0 ? '-' : '';
  const absStr = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}Rp ${absStr}`;
}

export function parseStockReadyMap(description: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const match = String(description || '').match(/Stok ready:\s*([^.\n]+)/i);
  if (!match) return map;

  const segments = match[1].split('|');
  for (const seg of segments) {
    const m = seg.trim().match(/^(.+?)\s*\(([^)]+)\)$/);
    if (!m) continue;
    const color = m[1].trim().toLowerCase();
    const sizes = m[2]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (color && sizes.length > 0) {
      map.set(color, sizes);
    }
  }
  return map;
}

export interface WaBookingMessageItem {
  product_name: string;
  variant: string;
  size: string;
  qty_requested: number;
  qty_confirmed: number;
  unit_price: number;
  fee_per_item: number;
  availability: ItemAvailability | string;
}

export function buildBookingWaMessage(params: {
  bookingCode: string;
  customerName: string;
  items: WaBookingMessageItem[];
  shippingFee?: number;
  adminNote?: string;
}): string {
  const shippingFee = Math.max(0, Number(params.shippingFee) || 0);
  const adminNote = String(params.adminNote || '').trim();

  const availableItems = params.items.filter(
    (it) => it.availability !== 'empty' && Number(it.qty_confirmed) > 0
  );
  const emptyItems = params.items.filter(
    (it) => it.availability === 'empty' || Number(it.qty_confirmed) <= 0
  );

  let subtotalGoods = 0;
  let totalFee = 0;
  for (const it of availableItems) {
    const q = Math.max(0, Number(it.qty_confirmed) || 0);
    subtotalGoods += Number(it.unit_price) * q;
    totalFee += Number(it.fee_per_item) * q;
  }
  const totalPayable = subtotalGoods + totalFee + shippingFee;

  const lines: string[] = [
    `Halo Kak *${params.customerName || 'Customer'}*,`,
    availableItems.length === 0
      ? `Mohon maaf Kak, pesanan *${params.bookingCode}* di *Jastipbun* (@jastipbunn_) semua barangnya sedang *KOSONG / HABIS*:`
      : emptyItems.length > 0
      ? `Berikut hasil cek stok pesanan *${params.bookingCode}* di *Jastipbun* (@jastipbunn_) — ada barang yang tersedia dan ada yang kosong:`
      : `Pesanan *${params.bookingCode}* di *Jastipbun* (@jastipbunn_) *SEMUA BARANG TERSEDIA* & siap checkout pembayaran:`,
    '',
  ];

  if (availableItems.length > 0) {
    lines.push('*BARANG YANG ADA (TERSEDIA):*');
    availableItems.forEach((it, idx) => {
      const spec = [it.variant, it.size ? `Size ${it.size}` : ''].filter(Boolean).join(' / ');
      const q = Number(it.qty_confirmed) || 1;
      const barang = Number(it.unit_price) * q;
      const fee = Number(it.fee_per_item) * q;
      const sub = barang + fee;
      lines.push(
        `${idx + 1}. ${it.product_name}${spec ? ` (${spec})` : ''} ${q}x -> Harga ${formatRpLocal(
          barang
        )} + Fee ${formatRpLocal(fee)} = *${formatRpLocal(sub)}*`
      );
    });
    lines.push('');
  }

  if (emptyItems.length > 0) {
    lines.push('*BARANG YANG KOSONG / TIDAK ADA:*');
    emptyItems.forEach((it, idx) => {
      const spec = [it.variant, it.size ? `Size ${it.size}` : ''].filter(Boolean).join(' / ');
      lines.push(
        `${idx + 1}. ${it.product_name}${spec ? ` (${spec})` : ''} (${it.qty_requested}x) -> *KOSONG / HABIS*`
      );
    });
    lines.push('');
  }

  if (availableItems.length > 0) {
    lines.push(`Subtotal Barang Ready : ${formatRpLocal(subtotalGoods)}`);
    lines.push(`Total Fee Jastip : ${formatRpLocal(totalFee)}`);
    if (shippingFee > 0) {
      lines.push(`Ongkir : ${formatRpLocal(shippingFee)}`);
    }
    lines.push(
      `*TOTAL BAYAR${shippingFee === 0 ? ' (Diluar Ongkir)' : ''} : ${formatRpLocal(
        totalPayable
      )}*`
    );
    lines.push('');
    lines.push(
      'Silakan buka menu *Pesanan Saya* di https://jastipbun-catalog.vercel.app/akun untuk memilih QRIS / Transfer dan upload bukti bayar ya Kak.'
    );
  } else {
    lines.push(
      'Silakan cek model lain yang masih ready di katalog https://jastipbun-catalog.vercel.app ya Kak.'
    );
  }

  if (adminNote) {
    lines.push(`Catatan Admin: ${adminNote}`);
  }

  return lines.join('\n');
}
