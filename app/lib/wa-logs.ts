import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { list, put } from '@vercel/blob';
import { getGistConfig, readGistFile, writeGistFile } from './cloud-gist.mjs';
import { isSqliteMode, getSqliteDb } from './sqlite-db';
import {
  hasSupabaseStateConfig,
  readSupabaseStateFile,
  writeSupabaseStateFile,
} from './supabase-state';

export type WaLogType = 'ongkir' | 'refund' | 'invoice' | 'booking' | 'other';

export interface WaLogEntry {
  id: string;
  type: WaLogType;
  customerName: string;
  phone: string;
  status: 'sent' | 'failed';
  amount?: number;
  note?: string;
  messagePreview?: string;
  hasImage?: boolean;
  error?: string;
  createdAt: string;
}

const WA_LOGS_GIST_FILE = 'wa-logs.json';
const WA_LOGS_BLOB_NAME = 'data/wa-logs.json';
const WA_LOGS_KV_KEY = 'wa_logs';
const MAX_LOGS = 500;

function getLocalLogsPath(): string {
  const base = process.env.VERCEL
    ? path.join(os.tmpdir(), 'jastipbun-local-data')
    : path.join(process.cwd(), 'local-data');
  return path.join(base, 'wa-logs.json');
}

function normalizeLogs(raw: unknown): WaLogEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is WaLogEntry => Boolean(x && typeof x === 'object' && 'id' in x))
    .slice(0, MAX_LOGS);
}

export async function readWaLogs(): Promise<WaLogEntry[]> {
  try {
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const row = db
        .prepare('SELECT value FROM orders_kv WHERE key = ?')
        .get(WA_LOGS_KV_KEY);
      if (!row?.value) return [];
      return normalizeLogs(JSON.parse(String(row.value)));
    }

    if (hasSupabaseStateConfig()) {
      const raw = await readSupabaseStateFile(WA_LOGS_GIST_FILE);
      if (!raw) return [];
      return normalizeLogs(JSON.parse(raw));
    }

    if (getGistConfig().enabled) {
      const raw = await readGistFile(WA_LOGS_GIST_FILE);
      if (!raw) return [];
      return normalizeLogs(JSON.parse(raw));
    }

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { blobs } = await list({ prefix: WA_LOGS_BLOB_NAME, limit: 5 });
      const target = blobs.find((b) => b.pathname === WA_LOGS_BLOB_NAME);
      if (!target) return [];
      const res = await fetch(`${target.url}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return [];
      return normalizeLogs(await res.json());
    }

    const p = getLocalLogsPath();
    if (!fs.existsSync(p)) return [];
    return normalizeLogs(JSON.parse(fs.readFileSync(p, 'utf8')));
  } catch (err) {
    console.error('readWaLogs error:', err);
    return [];
  }
}

async function writeWaLogs(logs: WaLogEntry[]): Promise<void> {
  const trimmed = logs.slice(0, MAX_LOGS);
  const serialized = JSON.stringify(trimmed);

  if (isSqliteMode()) {
    const db = getSqliteDb();
    db.prepare(
      `INSERT INTO orders_kv (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(WA_LOGS_KV_KEY, serialized);
    return;
  }

  if (hasSupabaseStateConfig()) {
    await writeSupabaseStateFile(WA_LOGS_GIST_FILE, serialized, 'application/json');
    return;
  }

  if (getGistConfig().enabled) {
    await writeGistFile(WA_LOGS_GIST_FILE, serialized);
    return;
  }

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(WA_LOGS_BLOB_NAME, serialized, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
    return;
  }

  const p = getLocalLogsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(trimmed, null, 2), 'utf8');
}

function makeLogId(): string {
  return `walog-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeWaLogType(raw: unknown): WaLogType {
  const s = String(raw || '').toLowerCase();
  if (s === 'ongkir' || s === 'refund' || s === 'invoice' || s === 'booking') {
    return s;
  }
  return 'other';
}

export async function appendWaLogs(
  entries: Array<Omit<WaLogEntry, 'id' | 'createdAt'>>
): Promise<void> {
  if (!entries || entries.length === 0) return;
  try {
    const existing = await readWaLogs();
    const now = new Date().toISOString();
    const created: WaLogEntry[] = entries.map((e) => ({
      id: makeLogId(),
      type: e.type,
      customerName: String(e.customerName || 'Customer').trim(),
      phone: String(e.phone || '').trim(),
      status: e.status,
      ...(typeof e.amount === 'number' && e.amount > 0 ? { amount: Math.round(e.amount) } : {}),
      ...(e.note ? { note: String(e.note).slice(0, 200) } : {}),
      ...(e.messagePreview
        ? { messagePreview: String(e.messagePreview).slice(0, 2000) }
        : {}),
      ...(e.hasImage ? { hasImage: true } : {}),
      ...(e.error ? { error: String(e.error).slice(0, 300) } : {}),
      createdAt: now,
    }));
    await writeWaLogs([...created.reverse(), ...existing]);
  } catch (err) {
    console.error('appendWaLogs error:', err);
  }
}

export async function deleteWaLogs(id?: string): Promise<WaLogEntry[]> {
  if (!id) {
    await writeWaLogs([]);
    return [];
  }
  const existing = await readWaLogs();
  const next = existing.filter((e) => e.id !== id);
  await writeWaLogs(next);
  return next;
}
