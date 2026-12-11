export interface EventMeta {
  name: string;
  active: boolean;
}

export interface CatalogPageItem {
  id: string;
  brand: string;
  event: string;
  pageNumber: number;
  imageUrl: string;
}

export interface OrderItem {
  id: string;
  rawText: string;
  name: string;
  qty: number;
  unitPrice: number;
  fee: number;
  status: 'dapat' | 'kosong';
}

export interface OrderRecord {
  id: string;
  sourceKey: string;
  timestamp: string;
  customerName: string;
  phoneRaw: string;
  phoneNormalized: string;
  rawOrderText: string;
  items: OrderItem[];
  dpProofUrl: string;
  dpAmount: number;
  shippingFee: number;
  notes: string;
  waStatus: 'belum' | 'terkirim' | 'gagal';
  waSentAt?: string;
  waError?: string;
  printedAt?: string;
  syncedAt: string;
}

export interface OrderSettings {
  sheetUrl: string;
  autoSyncEnabled: boolean;
  defaultFeePerItem: number;
  flatFeeMigrated?: boolean;
  bankInfo: string;
  footerNote: string;
  waGatewayUrl?: string;
  waGatewayToken?: string;
}

export interface OrdersDb {
  settings: OrderSettings;
  lastSyncAt?: string;
  lastSyncAdded?: number;
  lastSyncTotalRows?: number;
  lastSyncError?: string;
  orders: OrderRecord[];
}
