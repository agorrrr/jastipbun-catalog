import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '../../../../lib/admin-auth';
import {
  getLocalUploadsDir,
  getSqliteCustomerSession,
  isSqliteMode,
} from '../../../../lib/sqlite-db';

export const dynamic = 'force-dynamic';

const MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export async function GET(
  _req: Request,
  context: { params: { bucket: string; path: string[] } }
) {
  if (!isSqliteMode()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const bucket = context.params.bucket;
  if (bucket !== 'market-assets' && bucket !== 'payment-proofs') {
    return NextResponse.json({ error: 'Bucket tidak valid.' }, { status: 400 });
  }

  const relSegments = Array.isArray(context.params.path) ? context.params.path : [];
  const relPath = relSegments.join('/').replace(/\\/g, '/');
  if (!relPath || relPath.includes('..')) {
    return NextResponse.json({ error: 'Path tidak valid.' }, { status: 400 });
  }

  // Private bucket guard: only admin or owning customer can read payment proofs
  if (bucket === 'payment-proofs') {
    const isAdmin = isAdminAuthenticated();
    const cust = getSqliteCustomerSession();
    if (!isAdmin && (!cust || !relPath.startsWith(`${cust.id}/`))) {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
    }
  }

  const baseDir = getLocalUploadsDir(bucket);
  const fullPath = path.resolve(baseDir, relPath);
  if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath)) {
    return NextResponse.json({ error: 'File tidak ditemukan.' }, { status: 404 });
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(fullPath);

  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': bucket === 'market-assets' ? 'public, max-age=3600' : 'no-store',
    },
  });
}
