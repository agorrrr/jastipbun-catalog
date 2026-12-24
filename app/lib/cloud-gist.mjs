import fs from 'node:fs';
import path from 'node:path';

function readEnvValue(key) {
  if (process.env[key]) return process.env[key];
  try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const re = new RegExp(`^${key}=["']?([^"'\\r\\n]+)["']?`, 'm');
      const m = raw.match(re);
      if (m?.[1]) {
        process.env[key] = m[1];
        return m[1];
      }
    }
  } catch {
    // ignore
  }
  return '';
}

export function getGistConfig() {
  const token = readEnvValue('STORAGE_GITHUB_TOKEN');
  const gistId = readEnvValue('STORAGE_GIST_ID');
  return { token, gistId, enabled: Boolean(token && gistId) };
}

/**
 * Reads a file from the private GitHub storage gist.
 * @param {string} filename
 * @returns {Promise<string | null>}
 */
export async function readGistFile(filename) {
  const { token, gistId, enabled } = getGistConfig();
  if (!enabled) return null;

  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'jastipbunn-catalog',
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Gagal baca storage cloud (HTTP ${res.status})`);
  }

  const data = await res.json();
  const entry = data?.files?.[filename];
  if (!entry) return null;

  if (entry.truncated && entry.raw_url) {
    const rawRes = await fetch(entry.raw_url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'jastipbunn-catalog',
      },
      cache: 'no-store',
    });
    if (!rawRes.ok) {
      throw new Error(`Gagal baca raw storage (HTTP ${rawRes.status})`);
    }
    return await rawRes.text();
  }

  return typeof entry.content === 'string' ? entry.content : null;
}

/**
 * Updates or deletes (content: null) a file inside the private GitHub storage gist.
 * @param {string} filename
 * @param {string | null} content
 * @returns {Promise<void>}
 */
export async function writeGistFile(filename, content) {
  const { token, gistId, enabled } = getGistConfig();
  if (!enabled) {
    throw new Error('Konfigurasi storage cloud belum tersedia');
  }

  const body = {
    files: {
      [filename]: content === null ? null : { content },
    },
  };

  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'jastipbunn-catalog',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gagal simpan storage cloud (HTTP ${res.status}): ${errText.slice(0, 120)}`);
  }
}
