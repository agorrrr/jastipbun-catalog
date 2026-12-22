import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';

export const ADMIN_COOKIE_NAME = 'jastipbun_admin_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

function getSigningSecret(): string {
  return (
    process.env.ADMIN_SESSION_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.STORAGE_GITHUB_TOKEN ||
    'jastipbun-local-dev-secret'
  );
}

function getExpectedCredentials() {
  return {
    username: (process.env.ADMIN_USERNAME || 'ibun').trim(),
    password: (process.env.ADMIN_PASSWORD || 'ibuncantik').trim(),
  };
}

function signPayload(payloadB64: string): string {
  return createHmac('sha256', getSigningSecret())
    .update(payloadB64)
    .digest('base64url');
}

export function verifyAdminCredentials(username: string, password: string): boolean {
  const expected = getExpectedCredentials();
  const uBuf = Buffer.from(username.trim(), 'utf8');
  const euBuf = Buffer.from(expected.username, 'utf8');
  const pBuf = Buffer.from(password.trim(), 'utf8');
  const epBuf = Buffer.from(expected.password, 'utf8');

  if (uBuf.length !== euBuf.length || pBuf.length !== epBuf.length) {
    return false;
  }
  return timingSafeEqual(uBuf, euBuf) && timingSafeEqual(pBuf, epBuf);
}

export function createAdminSessionToken(): string {
  const payload = {
    role: 'admin',
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifyAdminSessionToken(token?: string | null): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64);

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as { role?: string; exp?: number };
    return parsed.role === 'admin' && (parsed.exp || 0) > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function isAdminAuthenticated(): boolean {
  const store = cookies();
  const token = store.get(ADMIN_COOKIE_NAME)?.value;
  return verifyAdminSessionToken(token);
}
