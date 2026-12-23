import { NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME } from '../../../../lib/admin-auth';
import { cleanInvisibleText, normalizePhone } from '../../../../lib/orders-parser';
import {
  CUSTOMER_COOKIE_NAME,
  createCustomerSessionToken,
  getSqliteDb,
  isSqliteMode,
  verifyPassword,
} from '../../../../lib/sqlite-db';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const identifier = cleanInvisibleText(String(body?.identifier || ''));
    const password = String(body?.password || '');

    if (!identifier || !password) {
      return NextResponse.json(
        { error: 'Email / No. WhatsApp dan password wajib diisi.' },
        { status: 400 }
      );
    }

    if (isSqliteMode()) {
      const db = getSqliteDb();
      let row: Record<string, unknown> | undefined;
      if (identifier.includes('@')) {
        row = db
          .prepare('SELECT * FROM customers WHERE lower(email) = lower(?) LIMIT 1')
          .get(identifier);
      } else {
        const phoneNorm = normalizePhone(identifier);
        if (!phoneNorm) {
          return NextResponse.json(
            { error: 'Email atau Nomor WhatsApp tidak valid.' },
            { status: 400 }
          );
        }
        row = db
          .prepare('SELECT * FROM customers WHERE phone_normalized = ? LIMIT 1')
          .get(phoneNorm);
      }
      if (!row || !verifyPassword(password, String(row.password_hash || ''))) {
        return NextResponse.json(
          { error: 'Email / No. WhatsApp atau password salah.' },
          { status: 401 }
        );
      }
      const res = NextResponse.json({
        user: {
          id: String(row.id),
          full_name: String(row.full_name),
          email: String(row.email),
          phone_normalized: String(row.phone_normalized),
          created_at: row.created_at ? String(row.created_at) : undefined,
        },
      });
      res.cookies.set(CUSTOMER_COOKIE_NAME, createCustomerSessionToken(String(row.id)), {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        path: '/',
        maxAge: 60 * 60 * 24 * 30,
      });
      res.cookies.set(ADMIN_COOKIE_NAME, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        path: '/',
        maxAge: 0,
      });
      return res;
    }

    let email = identifier.toLowerCase();
    if (!email.includes('@')) {
      const phoneNorm = normalizePhone(identifier);
      if (!phoneNorm) {
        return NextResponse.json(
          { error: 'Email atau Nomor WhatsApp tidak valid.' },
          { status: 400 }
        );
      }
      const admin = createSupabaseAdminClient();
      const { data: cust } = await admin
        .from('customers')
        .select('email')
        .eq('phone_normalized', phoneNorm)
        .limit(1)
        .maybeSingle();

      if (!cust?.email) {
        return NextResponse.json(
          { error: 'Email / No. WhatsApp atau password salah.' },
          { status: 401 }
        );
      }
      email = cust.email.toLowerCase();
    }

    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.user) {
      return NextResponse.json(
        { error: 'Email / No. WhatsApp atau password salah.' },
        { status: 401 }
      );
    }

    const { data: profile } = await supabase
      .from('customers')
      .select('id, full_name, email, phone_normalized, created_at')
      .eq('id', data.user.id)
      .maybeSingle();

    const res = NextResponse.json({
      user: profile || {
        id: data.user.id,
        full_name: String(data.user.user_metadata?.full_name || 'Customer'),
        email: data.user.email || email,
        phone_normalized: String(data.user.app_metadata?.phone_normalized || ''),
      },
    });
    res.cookies.set(ADMIN_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 0,
    });
    return res;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal login.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
