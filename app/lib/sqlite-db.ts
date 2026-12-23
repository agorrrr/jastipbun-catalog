import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cookies } from 'next/headers';
import melstoreSeed from './melstore-seed.json';

export const CUSTOMER_COOKIE_NAME = 'jastipbunn_customer_session';
const CUSTOMER_SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

export function isSqliteMode(): boolean {
  return (process.env.DB_MODE || '').trim().toLowerCase() === 'sqlite';
}

export function getSqliteDataDir(): string {
  const custom = (process.env.SQLITE_DATA_DIR || '').trim();
  if (custom) return path.resolve(custom);
  return path.join(process.cwd(), 'local-data');
}

export function getSqliteDbPath(): string {
  const custom = (process.env.SQLITE_DB_PATH || '').trim();
  if (custom) return path.resolve(custom);
  return path.join(getSqliteDataDir(), 'jastipbunn.sqlite');
}

export function getLocalUploadsDir(bucket: 'market-assets' | 'payment-proofs'): string {
  const dir = path.join(getSqliteDataDir(), 'uploads', bucket);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function saveLocalUpload(
  bucket: 'market-assets' | 'payment-proofs',
  relPath: string,
  buffer: Buffer
): string {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseDir = getLocalUploadsDir(bucket);
  const fullPath = path.resolve(baseDir, cleanRel);
  if (!fullPath.startsWith(baseDir + path.sep) && fullPath !== baseDir) {
    throw new Error('Path upload tidak valid.');
  }
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);
  return bucket === 'market-assets'
    ? `/api/local-media/market-assets/${cleanRel}`
    : cleanRel;
}

export function getLocalSignedMediaUrl(relPath: string): string {
  if (!relPath) return '';
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `/api/local-media/payment-proofs/${cleanRel}`;
}

export function deleteLocalUpload(
  bucket: 'market-assets' | 'payment-proofs',
  relPath: string
): void {
  if (!relPath) return;
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseDir = getLocalUploadsDir(bucket);
  const fullPath = path.resolve(baseDir, cleanRel);
  if (fullPath.startsWith(baseDir + path.sep) && fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}

interface SqliteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const g = globalThis as unknown as {
  __jastipbunnSqliteDb?: SqliteDatabase;
  __jastipbunnSqlitePath?: string;
};

function openSqliteDb(): SqliteDatabase {
  const dbPath = getSqliteDbPath();
  if (g.__jastipbunnSqliteDb && g.__jastipbunnSqlitePath === dbPath) {
    return g.__jastipbunnSqliteDb;
  }

  const sqliteMod = (
    process as unknown as {
      getBuiltinModule?: (name: string) => { DatabaseSync: new (p: string) => SqliteDatabase };
    }
  ).getBuiltinModule?.('node:sqlite');

  if (!sqliteMod?.DatabaseSync) {
    throw new Error(
      'DB_MODE=sqlite membutuhkan Node.js >= 22.13 / 24 (modul bawaan node:sqlite tidak ditemukan).'
    );
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new sqliteMod.DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSqliteSchema(db);
  g.__jastipbunnSqliteDb = db;
  g.__jastipbunnSqlitePath = dbPath;
  return db;
}

function initSqliteSchema(db: SqliteDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 10,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Shoes Series',
      description TEXT NOT NULL DEFAULT '',
      original_price INTEGER NOT NULL DEFAULT 0,
      sale_price INTEGER NOT NULL DEFAULT 0,
      fee_per_item INTEGER NOT NULL DEFAULT 15000,
      image_url TEXT NOT NULL DEFAULT '',
      variants TEXT NOT NULL DEFAULT '[]',
      sizes TEXT NOT NULL DEFAULT '[]',
      is_available INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(event_id, slug)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone_normalized TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS store_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      fee_per_item INTEGER NOT NULL DEFAULT 15000,
      qris_image_url TEXT NOT NULL DEFAULT '',
      bank_accounts TEXT NOT NULL DEFAULT '[]',
      payment_instructions TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      variant TEXT NOT NULL DEFAULT '',
      size TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1 CHECK (qty >= 1 AND qty <= 50),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_code TEXT NOT NULL UNIQUE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_confirmation',
      fee_per_item INTEGER NOT NULL DEFAULT 15000,
      subtotal_goods INTEGER NOT NULL DEFAULT 0,
      total_fee INTEGER NOT NULL DEFAULT 0,
      shipping_fee INTEGER NOT NULL DEFAULT 0,
      total_payable INTEGER NOT NULL DEFAULT 0,
      customer_note TEXT NOT NULL DEFAULT '',
      admin_note TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT '',
      payment_proof_path TEXT NOT NULL DEFAULT '',
      payment_submitted_at TEXT,
      approved_at TEXT,
      paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS booking_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      product_image_url TEXT NOT NULL DEFAULT '',
      variant TEXT NOT NULL DEFAULT '',
      size TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      qty_requested INTEGER NOT NULL DEFAULT 1,
      qty_confirmed INTEGER NOT NULL DEFAULT 1,
      unit_price INTEGER NOT NULL DEFAULT 0,
      fee_per_item INTEGER NOT NULL DEFAULT 15000,
      availability TEXT NOT NULL DEFAULT 'pending'
    );

    CREATE TABLE IF NOT EXISTS orders_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const settingsExists = db
    .prepare('SELECT id FROM store_settings WHERE id = 1')
    .get();
  if (!settingsExists) {
    db.prepare(
      `INSERT INTO store_settings (id, fee_per_item, qris_image_url, bank_accounts, payment_instructions)
       VALUES (1, 15000, '', ?, ?)`
    ).run(
      JSON.stringify([
        {
          bank: 'BCA',
          number: 'Konfirmasi / Edit Rekening di Admin',
          holder: 'Jastipbunn',
        },
      ]),
      'Transfer atau scan QRIS sesuai nominal Sisa Bayar setelah booking disetujui admin.'
    );
  }

  // Auto-seed Melstore End Year Sale once if DB has 0 events
  const evCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM events').get();
  if (Number(evCountRow?.cnt || 0) === 0) {
    seedMelstoreSqlite(db);
  }
}

export function getSqliteDb(): SqliteDatabase {
  return openSqliteDb();
}

export function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (typeof val !== 'string') return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

export function mapEventRow(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    slug: String(r.slug || ''),
    name: String(r.name || ''),
    description: String(r.description || ''),
    active: Boolean(r.active),
    sort_order: Number(r.sort_order ?? 10),
    created_at: r.created_at ? String(r.created_at) : undefined,
  };
}

export function mapProductRow(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    event_id: Number(r.event_id),
    slug: String(r.slug || ''),
    name: String(r.name || ''),
    category: String(r.category || ''),
    description: String(r.description || ''),
    original_price: Number(r.original_price || 0),
    sale_price: Number(r.sale_price || 0),
    fee_per_item: Number(r.fee_per_item ?? 15000),
    image_url: String(r.image_url || ''),
    variants: parseJsonSafe<string[]>(r.variants, []),
    sizes: parseJsonSafe<string[]>(r.sizes, []),
    is_available: Boolean(r.is_available),
    active: Boolean(r.active),
    sort_order: Number(r.sort_order ?? 100),
  };
}

export function mapSettingsRow(r?: Record<string, unknown>) {
  if (!r) {
    return {
      id: 1,
      fee_per_item: 15000,
      qris_image_url: '',
      bank_accounts: [],
      payment_instructions: '',
    };
  }
  return {
    id: Number(r.id || 1),
    fee_per_item: Number(r.fee_per_item ?? 15000),
    qris_image_url: String(r.qris_image_url || ''),
    bank_accounts: parseJsonSafe<Array<{ bank: string; number: string; holder: string }>>(
      r.bank_accounts,
      []
    ),
    payment_instructions: String(r.payment_instructions || ''),
    updated_at: r.updated_at ? String(r.updated_at) : undefined,
  };
}

export function mapBookingRow(
  r: Record<string, unknown>,
  items: Array<Record<string, unknown>> = [],
  includeProofUrl = true
) {
  const proofPath = String(r.payment_proof_path || '');
  return {
    id: Number(r.id),
    booking_code: String(r.booking_code || ''),
    customer_id: String(r.customer_id || ''),
    customer_name: String(r.customer_name || ''),
    customer_phone: String(r.customer_phone || ''),
    customer_email: String(r.customer_email || ''),
    status: String(r.status || 'pending_confirmation'),
    fee_per_item: Number(r.fee_per_item ?? 15000),
    subtotal_goods: Number(r.subtotal_goods || 0),
    total_fee: Number(r.total_fee || 0),
    shipping_fee: Number(r.shipping_fee || 0),
    total_payable: Number(r.total_payable || 0),
    customer_note: String(r.customer_note || ''),
    admin_note: String(r.admin_note || ''),
    payment_method: String(r.payment_method || ''),
    payment_proof_path: proofPath,
    payment_proof_url: includeProofUrl && proofPath ? getLocalSignedMediaUrl(proofPath) : '',
    payment_submitted_at: r.payment_submitted_at ? String(r.payment_submitted_at) : null,
    approved_at: r.approved_at ? String(r.approved_at) : null,
    paid_at: r.paid_at ? String(r.paid_at) : null,
    created_at: String(r.created_at || ''),
    updated_at: r.updated_at ? String(r.updated_at) : undefined,
    items: items
      .map((it) => ({
        id: Number(it.id),
        booking_id: Number(it.booking_id),
        product_id: it.product_id === null || it.product_id === undefined ? null : Number(it.product_id),
        product_name: String(it.product_name || ''),
        product_image_url: String(it.product_image_url || ''),
        variant: String(it.variant || ''),
        size: String(it.size || ''),
        note: String(it.note || ''),
        qty_requested: Number(it.qty_requested || 1),
        qty_confirmed: Number(it.qty_confirmed ?? 0),
        unit_price: Number(it.unit_price || 0),
        fee_per_item: Number(it.fee_per_item ?? 15000),
        availability: String(it.availability || 'pending'),
      }))
      .sort((a, b) => a.id - b.id),
  };
}

export function seedMelstoreSqlite(dbArg?: SqliteDatabase) {
  const db = dbArg || getSqliteDb();
  db.prepare(
    `INSERT INTO events (slug, name, description, active, sort_order)
     VALUES ('melstore-end-year-sale', 'Melstore End Year Sale',
             'Katalog End Year Sale Melstore (Shoes Series & Bag Series). Harga barang + Fee Jastip Rp 15.000/item.',
             1, 1)
     ON CONFLICT(slug) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       active = 1`
  ).run();

  const evRow = db
    .prepare("SELECT * FROM events WHERE slug = 'melstore-end-year-sale'")
    .get();
  if (!evRow) throw new Error('Gagal membuat event Melstore End Year Sale.');
  const evId = Number(evRow.id);

  const upsertProd = db.prepare(
    `INSERT INTO products (
       event_id, slug, name, category, description,
       original_price, sale_price, fee_per_item, image_url,
       variants, sizes, is_available, active, sort_order
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 15000, ?, ?, ?, 1, 1, ?)
     ON CONFLICT(event_id, slug) DO UPDATE SET
       name = excluded.name,
       category = excluded.category,
       description = excluded.description,
       original_price = excluded.original_price,
       sale_price = excluded.sale_price,
       image_url = excluded.image_url,
       variants = excluded.variants,
       sizes = excluded.sizes,
       sort_order = excluded.sort_order`
  );

  melstoreSeed.forEach((p, idx) => {
    const stockSummary =
      'stockSummary' in p && p.stockSummary ? `${p.stockSummary} ` : '';
    const desc = `${stockSummary}Melstore ${p.category} - End Year Sale 2026 (Halaman ${p.pageNumber}). Fee jastip flat Rp 15.000/item.`;
    upsertProd.run(
      evId,
      p.slug,
      p.name,
      p.category,
      desc,
      p.originalPrice,
      p.salePrice,
      p.imageUrl,
      JSON.stringify(p.variants),
      JSON.stringify(p.sizes),
      idx + 1
    );
  });

  return { count: melstoreSeed.length, event: mapEventRow(evRow) };
}

export function fetchSqliteCustomerCart(customerId: string) {
  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT c.id, c.customer_id, c.product_id, c.variant, c.size, c.note, c.qty, c.created_at,
              p.id AS p_id, p.event_id AS p_event_id, p.slug AS p_slug, p.name AS p_name,
              p.category AS p_category, p.description AS p_description,
              p.original_price AS p_original_price, p.sale_price AS p_sale_price,
              p.fee_per_item AS p_fee_per_item, p.image_url AS p_image_url,
              p.variants AS p_variants, p.sizes AS p_sizes,
              p.is_available AS p_is_available, p.active AS p_active, p.sort_order AS p_sort_order
       FROM cart_items c
       JOIN products p ON p.id = c.product_id
       WHERE c.customer_id = ?
       ORDER BY c.id ASC`
    )
    .all(customerId);

  const settings = mapSettingsRow(
    db.prepare('SELECT fee_per_item FROM store_settings WHERE id = 1').get()
  );

  const items = rows.map((r) => ({
    id: Number(r.id),
    customer_id: String(r.customer_id),
    product_id: Number(r.product_id),
    variant: String(r.variant || ''),
    size: String(r.size || ''),
    note: String(r.note || ''),
    qty: Number(r.qty || 1),
    created_at: String(r.created_at || ''),
    product: {
      id: Number(r.p_id),
      event_id: Number(r.p_event_id),
      slug: String(r.p_slug || ''),
      name: String(r.p_name || ''),
      category: String(r.p_category || ''),
      description: String(r.p_description || ''),
      original_price: Number(r.p_original_price || 0),
      sale_price: Number(r.p_sale_price || 0),
      fee_per_item: Number(r.p_fee_per_item ?? settings.fee_per_item),
      image_url: String(r.p_image_url || ''),
      variants: parseJsonSafe<string[]>(r.p_variants, []),
      sizes: parseJsonSafe<string[]>(r.p_sizes, []),
      is_available: Boolean(r.p_is_available),
      active: Boolean(r.p_active),
      sort_order: Number(r.p_sort_order ?? 100),
    },
  }));

  return { items, feePerItem: settings.fee_per_item };
}

export function fetchSqliteBookingById(bookingId: number) {
  const db = getSqliteDb();
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  if (!row) return null;
  const items = db
    .prepare('SELECT * FROM booking_items WHERE booking_id = ? ORDER BY id ASC')
    .all(bookingId);
  return mapBookingRow(row, items, true);
}

// --- Password hashing & HMAC cookie session for local SQLite customer auth ---

function getCustomerSessionSecret(): string {
  return (
    process.env.CUSTOMER_SESSION_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    'jastipbunn-sqlite-dev-secret'
  );
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, hexHash] = String(storedHash || '').split(':');
  if (!salt || !hexHash) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function signCustomerPayload(payloadB64: string): string {
  return createHmac('sha256', getCustomerSessionSecret())
    .update(payloadB64)
    .digest('base64url');
}

export function createCustomerSessionToken(userId: string): string {
  const payload = {
    uid: userId,
    role: 'customer',
    exp: Math.floor(Date.now() / 1000) + CUSTOMER_SESSION_TTL_SEC,
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${b64}.${signCustomerPayload(b64)}`;
}

export function verifyCustomerSessionToken(token?: string | null): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expected = signCustomerPayload(b64);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as {
      uid?: string;
      role?: string;
      exp?: number;
    };
    if (
      parsed.role === 'customer' &&
      parsed.uid &&
      (parsed.exp || 0) > Math.floor(Date.now() / 1000)
    ) {
      return parsed.uid;
    }
    return null;
  } catch {
    return null;
  }
}

export function getSqliteCustomerSession(): {
  id: string;
  full_name: string;
  email: string;
  phone_normalized: string;
  created_at?: string;
} | null {
  if (!isSqliteMode()) return null;
  const token = cookies().get(CUSTOMER_COOKIE_NAME)?.value;
  const uid = verifyCustomerSessionToken(token);
  if (!uid) return null;
  const db = getSqliteDb();
  const row = db
    .prepare(
      'SELECT id, full_name, email, phone_normalized, created_at FROM customers WHERE id = ?'
    )
    .get(uid);
  if (!row) return null;
  return {
    id: String(row.id),
    full_name: String(row.full_name),
    email: String(row.email),
    phone_normalized: String(row.phone_normalized),
    created_at: row.created_at ? String(row.created_at) : undefined,
  };
}

export function readOrdersFromSqlite(): string | null {
  const db = getSqliteDb();
  const row = db
    .prepare("SELECT value FROM orders_kv WHERE key = 'orders_db'")
    .get();
  return row ? String(row.value) : null;
}

export function writeOrdersToSqlite(jsonText: string): void {
  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO orders_kv (key, value, updated_at)
     VALUES ('orders_db', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(jsonText);
}
