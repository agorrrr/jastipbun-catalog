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

export interface OngkirMark {
  rowKey: string;
  status: 'sent' | 'failed' | 'pending';
  source: 'wa' | 'manual';
  customerName: string;
  phone: string;
  kodeResi?: string;
  amount?: number;
  error?: string;
  updatedAt: string;
}

const ONGKIR_MARKS_FILE = 'ongkir-marks.json';
const ONGKIR_MARKS_BLOB_NAME = 'data/ongkir-marks.json';
const ONGKIR_MARKS_KV_KEY = 'ongkir_marks';

function getLocalMarksPath(): string {
  const base = process.env.VERCEL
    ? path.join(os.tmpdir(), 'jastipbun-local-data')
    : path.join(process.cwd(), 'local-data');
  return path.join(base, ONGKIR_MARKS_FILE);
}

function normalizeMarks(raw: unknown): Record<string, OngkirMark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, OngkirMark> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !val || typeof val !== 'object') continue;
    const item = val as Partial<OngkirMark>;
    if (item.status !== 'sent' && item.status !== 'failed' && item.status !== 'pending') {
      continue;
    }
    out[key] = {
      rowKey: String(item.rowKey || key),
      status: item.status,
      source: item.source === 'wa' ? 'wa' : 'manual',
      customerName: String(item.customerName || '').trim(),
      phone: String(item.phone || '').trim(),
      ...(item.kodeResi ? { kodeResi: String(item.kodeResi).trim().slice(0, 80) } : {}),
      ...(typeof item.amount === 'number' && item.amount > 0
        ? { amount: Math.round(item.amount) }
        : {}),
      ...(item.error ? { error: String(item.error).slice(0, 300) } : {}),
      updatedAt: String(item.updatedAt || new Date().toISOString()),
    };
  }
  return out;
}

export async function readOngkirMarks(): Promise<Record<string, OngkirMark>> {
  try {
    if (isSqliteMode()) {
      const db = getSqliteDb();
      const row = db
        .prepare('SELECT value FROM orders_kv WHERE key = ?')
        .get(ONGKIR_MARKS_KV_KEY);
      if (!row?.value) return {};
      return normalizeMarks(JSON.parse(String(row.value)));
    }

    if (hasSupabaseStateConfig()) {
      const raw = await readSupabaseStateFile(ONGKIR_MARKS_FILE);
      if (!raw) return {};
      return normalizeMarks(JSON.parse(raw));
    }

    if (getGistConfig().enabled) {
      const raw = await readGistFile(ONGKIR_MARKS_FILE);
      if (!raw) return {};
      return normalizeMarks(JSON.parse(raw));
    }

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { blobs } = await list({ prefix: ONGKIR_MARKS_BLOB_NAME, limit: 5 });
      const target = blobs.find((b) => b.pathname === ONGKIR_MARKS_BLOB_NAME);
      if (!target) return {};
      const res = await fetch(`${target.url}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return {};
      return normalizeMarks(await res.json());
    }

    const p = getLocalMarksPath();
    if (!fs.existsSync(p)) return {};
    return normalizeMarks(JSON.parse(fs.readFileSync(p, 'utf8')));
  } catch (err) {
    console.error('readOngkirMarks error:', err);
    return {};
  }
}

async function writeOngkirMarks(marks: Record<string, OngkirMark>): Promise<void> {
  const serialized = JSON.stringify(marks);

  if (isSqliteMode()) {
    const db = getSqliteDb();
    db.prepare(
      `INSERT INTO orders_kv (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(ONGKIR_MARKS_KV_KEY, serialized);
    return;
  }

  if (hasSupabaseStateConfig()) {
    await writeSupabaseStateFile(ONGKIR_MARKS_FILE, serialized, 'application/json');
    return;
  }

  if (getGistConfig().enabled) {
    await writeGistFile(ONGKIR_MARKS_FILE, serialized);
    return;
  }

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(ONGKIR_MARKS_BLOB_NAME, serialized, {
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

export async function upsertOngkirMarks(
  inputs: Array<Omit<OngkirMark, 'updatedAt'>>
): Promise<Record<string, OngkirMark>> {
  if (!inputs || inputs.length === 0) return await readOngkirMarks();
  const existing = await readOngkirMarks();
  const now = new Date().toISOString();
  const next = { ...existing };

  for (const input of inputs) {
    const key = String(input.rowKey || '').trim().slice(0, 180);
    if (!key) continue;
    next[key] = {
      rowKey: key,
      status:
        input.status === 'sent'
          ? 'sent'
          : input.status === 'failed'
          ? 'failed'
          : 'pending',
      source: input.source === 'wa' ? 'wa' : 'manual',
      customerName: String(input.customerName || '').trim().slice(0, 120),
      phone: String(input.phone || '').trim().slice(0, 40),
      ...(input.kodeResi ? { kodeResi: String(input.kodeResi).trim().slice(0, 80) } : {}),
      ...(typeof input.amount === 'number' && input.amount > 0
        ? { amount: Math.round(input.amount) }
        : {}),
      ...(input.error ? { error: String(input.error).slice(0, 300) } : {}),
      updatedAt: now,
    };
  }

  await writeOngkirMarks(next);
  return next;
}
