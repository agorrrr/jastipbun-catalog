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

export interface RefundMark {
  rowKey: string;
  refunded: boolean;
  source: 'wa' | 'manual';
  customerName: string;
  phone: string;
  amount?: number;
  note?: string;
  updatedAt: string;
}

const REFUND_MARKS_GIST_FILE = 'refund-marks.json';
const REFUND_MARKS_BLOB_NAME = 'data/refund-marks.json';
const REFUND_MARKS_KV_KEY = 'refund_marks';

function getLocalMarksPath(): string {
  const base = process.env.VERCEL
    ? path.join(os.tmpdir(), 'jastipbun-local-data')
    : path.join(process.cwd(), 'local-data');
  return path.join(base, 'refund-marks.json');
}

function normalizeMarks(raw: unknown): Record<string, RefundMark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, RefundMark> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !val || typeof val !== 'object') continue;
    const item = val as Partial<RefundMark>;
    if (typeof item.refunded !== 'boolean') continue;
    out[key] = {
      rowKey: String(item.rowKey || key),
      refunded: item.refunded,
      source: item.source === 'wa' ? 'wa' : 'manual',
      customerName: String(item.customerName || '').trim(),
      phone: String(item.phone || '').trim(),
      ...(typeof item.amount === 'number' && item.amount > 0
        ? { amount: Math.round(item.amount) }
        : {}),
      ...(item.note ? { note: String(item.note).slice(0, 200) } : {}),
      updatedAt: String(item.updatedAt || new Date().toISOString()),
    };
  }
  return out;
}

export async function readRefundMarks(): Promise<Record<string, RefundMark>> {
  try {
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const row = db
        .prepare('SELECT value FROM orders_kv WHERE key = ?')
        .get(REFUND_MARKS_KV_KEY);
      if (!row?.value) return {};
      return normalizeMarks(JSON.parse(String(row.value)));
    }

    if (hasSupabaseStateConfig()) {
      const raw = await readSupabaseStateFile(REFUND_MARKS_GIST_FILE);
      if (!raw) return {};
      return normalizeMarks(JSON.parse(raw));
    }

    if (getGistConfig().enabled) {
      const raw = await readGistFile(REFUND_MARKS_GIST_FILE);
      if (!raw) return {};
      return normalizeMarks(JSON.parse(raw));
    }

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { blobs } = await list({ prefix: REFUND_MARKS_BLOB_NAME, limit: 5 });
      const target = blobs.find((b) => b.pathname === REFUND_MARKS_BLOB_NAME);
      if (!target) return {};
      const res = await fetch(`${target.url}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return {};
      return normalizeMarks(await res.json());
    }

    const p = getLocalMarksPath();
    if (!fs.existsSync(p)) return {};
    return normalizeMarks(JSON.parse(fs.readFileSync(p, 'utf8')));
  } catch (err) {
    console.error('readRefundMarks error:', err);
    return {};
  }
}

async function writeRefundMarks(marks: Record<string, RefundMark>): Promise<void> {
  const serialized = JSON.stringify(marks);

  if (isSqliteMode()) {
    const db = getSqliteDb();
    db.prepare(
      `INSERT INTO orders_kv (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(REFUND_MARKS_KV_KEY, serialized);
    return;
  }

  if (hasSupabaseStateConfig()) {
    await writeSupabaseStateFile(REFUND_MARKS_GIST_FILE, serialized, 'application/json');
    return;
  }

  if (getGistConfig().enabled) {
    await writeGistFile(REFUND_MARKS_GIST_FILE, serialized);
    return;
  }

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(REFUND_MARKS_BLOB_NAME, serialized, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
    return;
  }

  const p = getLocalMarksPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(marks, null, 2), 'utf8');
}

export async function upsertRefundMark(
  input: Omit<RefundMark, 'updatedAt'>
): Promise<{ mark: RefundMark; marks: Record<string, RefundMark> }> {
  const existing = await readRefundMarks();
  const key = String(input.rowKey || '').trim().slice(0, 180);
  if (!key) {
    throw new Error('rowKey refund tidak valid.');
  }
  const mark: RefundMark = {
    rowKey: key,
    refunded: Boolean(input.refunded),
    source: input.source === 'wa' ? 'wa' : 'manual',
    customerName: String(input.customerName || '').trim().slice(0, 120),
    phone: String(input.phone || '').trim().slice(0, 40),
    ...(typeof input.amount === 'number' && input.amount > 0
      ? { amount: Math.round(input.amount) }
      : {}),
    ...(input.note ? { note: String(input.note).slice(0, 200) } : {}),
    updatedAt: new Date().toISOString(),
  };
  const next = { ...existing, [key]: mark };
  await writeRefundMarks(next);
  return { mark, marks: next };
}
