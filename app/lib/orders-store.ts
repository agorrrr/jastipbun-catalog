import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { list, put } from '@vercel/blob';
import { getGistConfig, readGistFile, writeGistFile } from './cloud-gist.mjs';
import { isSqliteMode, readOrdersFromSqlite, writeOrdersToSqlite } from './sqlite-db';
import { isServerlessRuntime } from './runtime';
import {
  hasSupabaseStateConfig,
  readSupabaseStateFile,
  writeSupabaseStateFile,
} from './supabase-state';
import type { OrderRecord, OrderSettings, OrdersDb } from './types';
import {
  DEFAULT_FLAT_FEE,
  DEFAULT_ORDER_SETTINGS,
  cleanInvisibleText,
  detectSheetColumns,
  normalizePhone,
  parseCsv,
  sheetUrlToCsvUrl,
  splitOrderItems,
} from './orders-parser';

const ORDERS_GIST_FILE = 'orders.json';
const ORDERS_BLOB_NAME = 'data/orders.json';

interface OrdersRuntime {
  lock: Promise<void>;
  timer?: NodeJS.Timeout;
  isSyncing: boolean;
}

const g = globalThis as unknown as { __jastipbunOrdersRuntime?: OrdersRuntime };
if (!g.__jastipbunOrdersRuntime) {
  g.__jastipbunOrdersRuntime = { lock: Promise.resolve(), isSyncing: false };
}
const runtime = g.__jastipbunOrdersRuntime;

function useGistStorage(): boolean {
  return getGistConfig().enabled;
}

function useBlobStorage(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function getLocalDataDir(): string {
  if (isServerlessRuntime()) {
    return path.join(os.tmpdir(), 'jastipbun-local-data');
  }
  return path.join(process.cwd(), 'local-data');
}

function getDbPath(): string {
  return path.join(getLocalDataDir(), 'orders.json');
}

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function normalizeDb(parsed?: Partial<OrdersDb>): OrdersDb {
  const settings: OrderSettings = {
    ...DEFAULT_ORDER_SETTINGS,
    ...(parsed?.settings || {}),
  };
  let orders = Array.isArray(parsed?.orders) ? parsed.orders : [];

  if (!settings.flatFeeMigrated) {
    if (!settings.defaultFeePerItem || settings.defaultFeePerItem === 0) {
      settings.defaultFeePerItem = DEFAULT_FLAT_FEE;
    }
    const feeVal = settings.defaultFeePerItem || DEFAULT_FLAT_FEE;
    orders = orders.map((o) => {
      if (o.items.every((it) => !it.fee || it.fee === 0)) {
        return {
          ...o,
          items: o.items.map((it) => ({ ...it, fee: feeVal })),
        };
      }
      return o;
    });
    settings.flatFeeMigrated = true;
  }

  return {
    settings,
    lastSyncAt: parsed?.lastSyncAt,
    lastSyncAdded: parsed?.lastSyncAdded,
    lastSyncTotalRows: parsed?.lastSyncTotalRows,
    lastSyncError: parsed?.lastSyncError,
    orders,
  };
}

export async function readOrdersDb(): Promise<OrdersDb> {
  if (isSqliteMode()) {
    const raw = readOrdersFromSqlite();
    if (!raw) return normalizeDb();
    return normalizeDb(JSON.parse(raw) as Partial<OrdersDb>);
  }

  if (hasSupabaseStateConfig()) {
    const raw = await readSupabaseStateFile(ORDERS_GIST_FILE);
    if (!raw) return normalizeDb();
    return normalizeDb(JSON.parse(raw) as Partial<OrdersDb>);
  }

  if (useGistStorage()) {
    const raw = await readGistFile(ORDERS_GIST_FILE);
    if (!raw) return normalizeDb();
    return normalizeDb(JSON.parse(raw) as Partial<OrdersDb>);
  }

  if (useBlobStorage()) {
    const { blobs } = await list({ prefix: ORDERS_BLOB_NAME, limit: 5 });
    const target = blobs.find((b) => b.pathname === ORDERS_BLOB_NAME);
    if (!target) {
      return normalizeDb();
    }
    const res = await fetch(`${target.url}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Gagal baca database order cloud (HTTP ${res.status})`);
    }
    const parsed = (await res.json()) as Partial<OrdersDb>;
    return normalizeDb(parsed);
  }

  const dbPath = getDbPath();
  if (fs.existsSync(dbPath)) {
    const raw = fs.readFileSync(dbPath, 'utf8');
    return normalizeDb(JSON.parse(raw) as Partial<OrdersDb>);
  }
  return normalizeDb();
}

async function writeOrdersDb(db: OrdersDb): Promise<void> {
  if (isSqliteMode()) {
    writeOrdersToSqlite(JSON.stringify(db));
    return;
  }

  if (hasSupabaseStateConfig()) {
    await writeSupabaseStateFile(ORDERS_GIST_FILE, JSON.stringify(db), 'application/json');
    return;
  }

  if (useGistStorage()) {
    await writeGistFile(ORDERS_GIST_FILE, JSON.stringify(db));
    return;
  }

  if (useBlobStorage()) {
    await put(ORDERS_BLOB_NAME, JSON.stringify(db), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
    return;
  }

  const dir = getLocalDataDir();
  ensureDir(dir);
  const dbPath = getDbPath();
  const tmpPath = `${dbPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);
}

export function withDbLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = runtime.lock.then(fn, fn);
  runtime.lock = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function buildSourceKey(timestamp: string, phoneKey: string, rawOrder: string): string {
  const payload = `${cleanInvisibleText(timestamp)}|${phoneKey}|${cleanInvisibleText(rawOrder)}`;
  return createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

export async function syncOrdersFromSpreadsheet(): Promise<{
  added: number;
  totalRows: number;
  totalOrders: number;
  error?: string;
}> {
  if (runtime.isSyncing) {
    const cur = await readOrdersDb();
    return { added: 0, totalRows: cur.lastSyncTotalRows || 0, totalOrders: cur.orders.length };
  }

  runtime.isSyncing = true;
  try {
    const initialDb = await readOrdersDb();
    const csvUrl = sheetUrlToCsvUrl(initialDb.settings.sheetUrl);
    if (!csvUrl) {
      throw new Error('Link spreadsheet tidak valid');
    }

    const res = await fetch(csvUrl, {
      cache: 'no-store',
      headers: { 'User-Agent': 'JastipbunOrderSync/1.0' },
    });
    if (!res.ok) {
      throw new Error(`Gagal ambil spreadsheet (HTTP ${res.status})`);
    }
    const csvText = await res.text();
    if (/^\s*<!doctype html/i.test(csvText)) {
      throw new Error('Spreadsheet belum diset akses publik (Anyone with the link can view)');
    }

    const rows = parseCsv(csvText);
    if (rows.length <= 1) {
      return await withDbLock(async () => {
        const db = await readOrdersDb();
        db.lastSyncAt = new Date().toISOString();
        db.lastSyncAdded = 0;
        db.lastSyncTotalRows = 0;
        db.lastSyncError = undefined;
        await writeOrdersDb(db);
        return { added: 0, totalRows: 0, totalOrders: db.orders.length };
      });
    }

    const cols = detectSheetColumns(rows[0]);
    const dataRows = rows.slice(1);

    return await withDbLock(async () => {
      const db = await readOrdersDb();
      const existingKeys = new Set(db.orders.map((o) => o.sourceKey));
      const seenInScan = new Map<string, number>();
      const newOrders: OrderRecord[] = [];
      const nowIso = new Date().toISOString();

      for (const r of dataRows) {
        const timestamp = cleanInvisibleText(r[cols.timestamp] || '');
        const customerName = cleanInvisibleText(r[cols.name] || '');
        const phoneRaw = cleanInvisibleText(r[cols.phone] || '');
        const rawOrderText = (r[cols.order] || '').trim();
        const dpProofUrl = cleanInvisibleText(r[cols.dpProof] || '');

        if (!customerName && !rawOrderText) continue;

        const phoneNormalized = normalizePhone(phoneRaw);
        const baseKey = buildSourceKey(timestamp, phoneNormalized || phoneRaw, rawOrderText);
        const count = (seenInScan.get(baseKey) || 0) + 1;
        seenInScan.set(baseKey, count);
        const sourceKey = count === 1 ? baseKey : `${baseKey}#${count}`;

        if (existingKeys.has(sourceKey)) continue;
        existingKeys.add(sourceKey);

        const defaultFee = Number(db.settings.defaultFeePerItem) || DEFAULT_FLAT_FEE;
        newOrders.push({
          id: `ord-${sourceKey}`,
          sourceKey,
          timestamp,
          customerName: customerName || 'Tanpa Nama',
          phoneRaw,
          phoneNormalized,
          rawOrderText,
          items: splitOrderItems(rawOrderText, defaultFee),
          dpProofUrl,
          dpAmount: dpProofUrl ? 15000 : 0,
          shippingFee: 0,
          notes: '',
          waStatus: 'belum',
          syncedAt: nowIso,
        });
      }

      if (newOrders.length > 0) {
        db.orders = [...db.orders, ...newOrders];
      }
      const hadPrevError = Boolean(db.lastSyncError);
      db.lastSyncAt = nowIso;
      db.lastSyncAdded = newOrders.length;
      db.lastSyncTotalRows = dataRows.length;
      db.lastSyncError = undefined;

      // Avoid needless writes when nothing changed unless clearing previous error or first sync
      if (newOrders.length > 0 || hadPrevError || !initialDb.lastSyncAt) {
        await writeOrdersDb(db);
      }

      return {
        added: newOrders.length,
        totalRows: dataRows.length,
        totalOrders: db.orders.length,
      };
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error sinkronisasi spreadsheet';
    try {
      await withDbLock(async () => {
        const db = await readOrdersDb();
        db.lastSyncAt = new Date().toISOString();
        db.lastSyncError = message;
        await writeOrdersDb(db);
      });
    } catch {
      // Do not mask original sync error if DB write also failed
    }
    const fallbackDb = await readOrdersDb().catch(() => normalizeDb());
    return {
      added: 0,
      totalRows: 0,
      totalOrders: fallbackDb.orders.length,
      error: message,
    };
  } finally {
    runtime.isSyncing = false;
  }
}

export function ensureAutoSyncStarted() {
  if (isServerlessRuntime()) return;
  if (runtime.timer) return;

  runtime.timer = setInterval(async () => {
    try {
      const db = await readOrdersDb();
      if (db.settings.autoSyncEnabled) {
        await syncOrdersFromSpreadsheet();
      }
    } catch (err) {
      console.error('autoSync timer error:', err);
    }
  }, 60_000);
}

export async function updateOrderRecord(
  orderId: string,
  patch: Partial<OrderRecord>
): Promise<OrderRecord | null> {
  return withDbLock(async () => {
    const db = await readOrdersDb();
    const idx = db.orders.findIndex((o) => o.id === orderId);
    if (idx < 0) return null;
    db.orders[idx] = {
      ...db.orders[idx],
      ...patch,
      id: db.orders[idx].id,
      sourceKey: db.orders[idx].sourceKey,
    };
    await writeOrdersDb(db);
    return db.orders[idx];
  });
}

export async function updateOrderSettings(
  patch: Partial<OrderSettings>
): Promise<OrderSettings> {
  return withDbLock(async () => {
    const db = await readOrdersDb();
    db.settings = { ...db.settings, ...patch };
    await writeOrdersDb(db);
    return db.settings;
  });
}

export async function deleteOrderRecord(orderId: string): Promise<void> {
  return withDbLock(async () => {
    const db = await readOrdersDb();
    db.orders = db.orders.filter((o) => o.id !== orderId);
    await writeOrdersDb(db);
  });
}

export async function markOrdersPrinted(orderIds: string[]): Promise<void> {
  const idSet = new Set(orderIds);
  const now = new Date().toISOString();
  return withDbLock(async () => {
    const db = await readOrdersDb();
    db.orders = db.orders.map((o) => (idSet.has(o.id) ? { ...o, printedAt: now } : o));
    await writeOrdersDb(db);
  });
}

export async function applyFeeToPendingOrders(feePerItem: number): Promise<number> {
  return withDbLock(async () => {
    const db = await readOrdersDb();
    let updated = 0;
    db.orders = db.orders.map((o) => {
      if (o.waStatus === 'terkirim') return o;
      updated++;
      return {
        ...o,
        items: o.items.map((item) => ({ ...item, fee: feePerItem })),
      };
    });
    await writeOrdersDb(db);
    return updated;
  });
}
