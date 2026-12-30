import fs from 'node:fs';
import path from 'node:path';

export const SUPABASE_STATE_BUCKET = 'app-state';

function readEnvValue(key: string): string {
  if (process.env[key]) return String(process.env[key]).trim();
  try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const re = new RegExp(`^${key}=["']?([^"'\\r\\n]+)["']?`, 'm');
      const m = raw.match(re);
      if (m?.[1]) {
        process.env[key] = m[1].trim();
        return m[1].trim();
      }
    }
  } catch {
    // serverless / CF runtime without local .env.local
  }
  return '';
}

export function getSupabaseStateConfig() {
  const url = readEnvValue('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const secretKey =
    readEnvValue('SUPABASE_SECRET_KEY') ||
    readEnvValue('SUPABASE_SERVICE_ROLE_KEY');
  return {
    url,
    secretKey,
    enabled: Boolean(url && secretKey),
  };
}

export function hasSupabaseStateConfig(): boolean {
  return getSupabaseStateConfig().enabled;
}

let bucketReadyPromise: Promise<void> | null = null;

async function ensurePrivateBucket(): Promise<void> {
  if (bucketReadyPromise) return bucketReadyPromise;
  bucketReadyPromise = (async () => {
    const { url, secretKey, enabled } = getSupabaseStateConfig();
    if (!enabled) return;
    const res = await fetch(`${url}/storage/v1/bucket`, {
      method: 'POST',
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: SUPABASE_STATE_BUCKET,
        name: SUPABASE_STATE_BUCKET,
        public: false,
        file_size_limit: 10485760,
      }),
      cache: 'no-store',
    });
    // 200 created, 409 already exists (or 400 Duplicate)
    if (res.ok || res.status === 409) return;
    const txt = await res.text().catch(() => '');
    if (/already exists|duplicate/i.test(txt)) return;
    bucketReadyPromise = null;
    throw new Error(`Gagal menyiapkan bucket privat ${SUPABASE_STATE_BUCKET}: ${txt.slice(0, 120)}`);
  })();
  return bucketReadyPromise;
}

export async function readSupabaseStateFile(filename: string): Promise<string | null> {
  const { url, secretKey, enabled } = getSupabaseStateConfig();
  if (!enabled) return null;

  const safeName = encodeURIComponent(filename.replace(/^\/+/, ''));
  const res = await fetch(
    `${url}/storage/v1/object/${SUPABASE_STATE_BUCKET}/${safeName}?t=${Date.now()}`,
    {
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
      },
      cache: 'no-store',
    }
  );

  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    if (/"statusCode"\s*:\s*"?404"?|not_found|object not found|bucket not found/i.test(txt)) {
      return null;
    }
    throw new Error(`Gagal baca storage Supabase (${res.status}): ${txt.slice(0, 120)}`);
  }

  return await res.text();
}

export async function writeSupabaseStateFile(
  filename: string,
  content: string,
  contentType = 'application/json'
): Promise<void> {
  const { url, secretKey, enabled } = getSupabaseStateConfig();
  if (!enabled) {
    throw new Error('Konfigurasi Supabase state storage belum tersedia');
  }

  const safeName = encodeURIComponent(filename.replace(/^\/+/, ''));
  const doUpload = () =>
    fetch(`${url}/storage/v1/object/${SUPABASE_STATE_BUCKET}/${safeName}`, {
      method: 'POST',
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': contentType,
        'x-upsert': 'true',
        'cache-control': '0',
      },
      body: content,
      cache: 'no-store',
    });

  let res = await doUpload();
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    if (/bucket not found/i.test(txt)) {
      bucketReadyPromise = null;
      await ensurePrivateBucket();
      res = await doUpload();
      if (res.ok) return;
      const retryTxt = await res.text().catch(() => '');
      throw new Error(`Gagal simpan storage Supabase (${res.status}): ${retryTxt.slice(0, 120)}`);
    }
    throw new Error(`Gagal simpan storage Supabase (${res.status}): ${txt.slice(0, 120)}`);
  }
}

export async function deleteSupabaseStateFile(filename: string): Promise<void> {
  const { url, secretKey, enabled } = getSupabaseStateConfig();
  if (!enabled) return;

  const cleanName = filename.replace(/^\/+/, '');
  const res = await fetch(`${url}/storage/v1/object/${SUPABASE_STATE_BUCKET}`, {
    method: 'DELETE',
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prefixes: [cleanName] }),
    cache: 'no-store',
  });
  if (!res.ok && res.status !== 404) {
    const txt = await res.text().catch(() => '');
    if (/not_found|object not found|bucket not found/i.test(txt)) return;
    throw new Error(`Gagal hapus storage Supabase (${res.status}): ${txt.slice(0, 120)}`);
  }
}
