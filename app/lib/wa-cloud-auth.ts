import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { del, list, put } from '@vercel/blob';
import { getGistConfig, readGistFile, writeGistFile } from './cloud-gist.mjs';
import {
  deleteSupabaseStateFile,
  hasSupabaseStateConfig,
  readSupabaseStateFile,
  writeSupabaseStateFile,
} from './supabase-state';

const WA_SESSION_GIST_FILE = 'wa-session.enc';
const WA_SESSION_BLOB_NAME = 'data/wa-session.enc';

export interface CloudWaUser {
  id?: string;
  name?: string;
}

export interface CloudWaBundle {
  v: number;
  updatedAt: string;
  user?: CloudWaUser;
  files: Record<string, string>;
}

function readEnvOrLocal(key: string): string {
  if (process.env[key]) return process.env[key] as string;
  const envPath = path.join(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const re = new RegExp(`^${key}=["']?([^"'\\r\\n]+)["']?`, 'm');
    const match = raw.match(re);
    if (match?.[1]) {
      process.env[key] = match[1];
      return match[1];
    }
  }
  return '';
}

function getSecretSeed(): string {
  return (
    readEnvOrLocal('WA_AUTH_SECRET') ||
    readEnvOrLocal('STORAGE_GITHUB_TOKEN') ||
    readEnvOrLocal('BLOB_READ_WRITE_TOKEN') ||
    readEnvOrLocal('SUPABASE_SECRET_KEY') ||
    readEnvOrLocal('SUPABASE_SERVICE_ROLE_KEY')
  );
}

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(`jastipbun-wa:${secret}`).digest();
}

function encryptPayload(bundle: CloudWaBundle, secret: string): string {
  const iv = randomBytes(12);
  const key = deriveKey(secret);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const compressed = gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'));
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    v: 2,
    gz: true,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

function decryptPayload(rawJson: string, secret: string): CloudWaBundle {
  const env = JSON.parse(rawJson) as {
    v?: number;
    gz?: boolean;
    iv: string;
    tag: string;
    data: string;
  };
  const key = deriveKey(secret);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(env.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(env.data, 'base64')),
    decipher.final(),
  ]);
  const plain = env.gz ? gunzipSync(decrypted) : decrypted;
  return JSON.parse(plain.toString('utf8')) as CloudWaBundle;
}

export async function uploadWaAuthDirToCloud(
  authDir: string,
  user?: CloudWaUser
): Promise<{ fileCount: number; updatedAt: string }> {
  const secret = getSecretSeed();
  if (!secret) {
    throw new Error('Server encryption secret tidak ditemukan');
  }
  if (!fs.existsSync(path.join(authDir, 'creds.json'))) {
    throw new Error('File creds.json belum siap untuk diupload');
  }

  const files: Record<string, string> = {};
  for (const name of fs.readdirSync(authDir)) {
    if (!name.endsWith('.json') || name.endsWith('.bak') || name.endsWith('.tmp')) continue;
    const full = path.join(authDir, name);
    if (fs.statSync(full).isFile()) {
      files[name] = fs.readFileSync(full, 'utf8');
    }
  }

  const updatedAt = new Date().toISOString();
  const cipherJson = encryptPayload({ v: 2, updatedAt, user, files }, secret);

  if (hasSupabaseStateConfig()) {
    await writeSupabaseStateFile(WA_SESSION_GIST_FILE, cipherJson, 'application/json');
    return { fileCount: Object.keys(files).length, updatedAt };
  }

  if (getGistConfig().enabled) {
    await writeGistFile(WA_SESSION_GIST_FILE, cipherJson);
    return { fileCount: Object.keys(files).length, updatedAt };
  }

  const blobToken = readEnvOrLocal('BLOB_READ_WRITE_TOKEN');
  if (!blobToken) {
    throw new Error('Storage cloud belum dikonfigurasi');
  }

  await put(WA_SESSION_BLOB_NAME, cipherJson, {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });

  return { fileCount: Object.keys(files).length, updatedAt };
}

async function fetchCloudBundle(): Promise<CloudWaBundle | null> {
  const secret = getSecretSeed();
  if (!secret) return null;

  if (hasSupabaseStateConfig()) {
    const rawText = await readSupabaseStateFile(WA_SESSION_GIST_FILE);
    if (!rawText) return null;
    return decryptPayload(rawText, secret);
  }

  if (getGistConfig().enabled) {
    const rawText = await readGistFile(WA_SESSION_GIST_FILE);
    if (!rawText) return null;
    return decryptPayload(rawText, secret);
  }

  const blobToken = readEnvOrLocal('BLOB_READ_WRITE_TOKEN');
  if (!blobToken) return null;

  const { blobs } = await list({ prefix: WA_SESSION_BLOB_NAME, limit: 5 });
  const target = blobs.find((b) => b.pathname === WA_SESSION_BLOB_NAME);
  if (!target) return null;

  const res = await fetch(`${target.url}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;

  const rawText = await res.text();
  return decryptPayload(rawText, secret);
}

export async function getCloudWaMeta(): Promise<{
  user?: CloudWaUser;
  updatedAt: string;
  fileCount: number;
} | null> {
  try {
    const bundle = await fetchCloudBundle();
    if (!bundle || !bundle.files?.['creds.json']) return null;
    return {
      user: bundle.user,
      updatedAt: bundle.updatedAt,
      fileCount: Object.keys(bundle.files).length,
    };
  } catch (err) {
    console.error('getCloudWaMeta error:', err);
    return null;
  }
}

export async function downloadCloudWaAuthToDir(targetDir: string): Promise<{
  user?: CloudWaUser;
  updatedAt: string;
} | null> {
  const bundle = await fetchCloudBundle();
  if (!bundle || !bundle.files?.['creds.json']) return null;

  fs.mkdirSync(targetDir, { recursive: true });
  for (const [name, content] of Object.entries(bundle.files)) {
    const safeName = path.basename(name);
    fs.writeFileSync(path.join(targetDir, safeName), content, 'utf8');
  }
  return { user: bundle.user, updatedAt: bundle.updatedAt };
}

export async function clearCloudWaAuth(): Promise<void> {
  if (hasSupabaseStateConfig()) {
    await deleteSupabaseStateFile(WA_SESSION_GIST_FILE);
    return;
  }
  if (getGistConfig().enabled) {
    await writeGistFile(WA_SESSION_GIST_FILE, null);
    return;
  }
  const blobToken = readEnvOrLocal('BLOB_READ_WRITE_TOKEN');
  if (!blobToken) return;
  const { blobs } = await list({ prefix: WA_SESSION_BLOB_NAME, limit: 10 });
  const urls = blobs.filter((b) => b.pathname === WA_SESSION_BLOB_NAME).map((b) => b.url);
  if (urls.length > 0) {
    await del(urls);
  }
}
