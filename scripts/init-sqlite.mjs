import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(process.env.SQLITE_DATA_DIR || path.join(process.cwd(), 'local-data'));
const dbPath = path.resolve(process.env.SQLITE_DB_PATH || path.join(dataDir, 'jastipbunn.sqlite'));
const seedPath = path.join(process.cwd(), 'app', 'lib', 'melstore-seed.json');

const sqliteMod = process.getBuiltinModule?.('node:sqlite');
if (!sqliteMod?.DatabaseSync) {
  console.error('ERROR: node:sqlite tidak tersedia. Pastikan memakai Node.js >= 22.13 (disarankan Node 24).');
  process.exit(1);
}

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(dataDir, 'uploads', 'market-assets'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'uploads', 'payment-proofs'), { recursive: true });

const db = new sqliteMod.DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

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

const existingSettings = db.prepare('SELECT id FROM store_settings WHERE id = 1').get();
if (!existingSettings) {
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

// Seed Melstore End Year Sale only if no events exist yet (never overwrite admin edits on redeploy)
const eventCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM events').get()?.cnt || 0);
if (eventCount === 0 && fs.existsSync(seedPath)) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  db.prepare(
    `INSERT INTO events (slug, name, description, active, sort_order)
     VALUES ('melstore-end-year-sale', 'Melstore End Year Sale',
             'Katalog End Year Sale Melstore (Shoes Series & Bag Series). Harga barang + Fee Jastip Rp 15.000/item.',
             1, 1)`
  ).run();
  const ev = db.prepare("SELECT id FROM events WHERE slug = 'melstore-end-year-sale'").get();
  const insProd = db.prepare(
    `INSERT INTO products (
       event_id, slug, name, category, description,
       original_price, sale_price, fee_per_item, image_url,
       variants, sizes, is_available, active, sort_order
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 15000, ?, ?, ?, 1, 1, ?)`
  );
  seed.forEach((p, idx) => {
    const stockSummary = p.stockSummary ? `${p.stockSummary} ` : '';
    const desc = `${stockSummary}Melstore ${p.category} - End Year Sale 2026 (Halaman ${p.pageNumber}). Fee jastip flat Rp 15.000/item.`;
    insProd.run(
      Number(ev.id),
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
  console.log(`[SQLite] Seed awal berhasil: Melstore End Year Sale (${seed.length} produk).`);
} else {
  const prodCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM products').get()?.cnt || 0);
  console.log(`[SQLite] Database sudah berisi ${eventCount} event & ${prodCount} produk (data lama dipertahankan).`);
}

db.close();
console.log(`[SQLite] Siap di: ${dbPath}`);
