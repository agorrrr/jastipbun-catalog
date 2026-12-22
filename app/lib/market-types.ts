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
