import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME } from '../../../../lib/admin-auth';
import { cleanInvisibleText, normalizePhone } from '../../../../lib/orders-parser';
import {
  CUSTOMER_COOKIE_NAME,
  createCustomerSessionToken,
  getSqliteDb,
  hashPassword,
  isSqliteMode,
} from '../../../../lib/sqlite-db';
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const fullName = cleanInvisibleText(String(body?.fullName || ''));
    const email = cleanInvisibleText(String(body?.email || '')).toLowerCase();
    const phoneRaw = cleanInvisibleText(String(body?.phone || ''));
    const phoneNormalized = normalizePhone(phoneRaw);
    const password = String(body?.password || '');

    if (fullName.length < 2) {
      return NextResponse.json(
        { error: 'Nama lengkap minimal 2 huruf.' },
        { status: 400 }
      );
    }
    if (!EMAIL_RE.test(email)) {
      return NextResponse.json({ error: 'Format email tidak valid.' }, { status: 400 });
    }
    if (!phoneNormalized || phoneNormalized.length < 10) {
      return NextResponse.json(
        { error: 'Nomor WhatsApp tidak valid (contoh: 08123456789).' },
        { status: 400 }
      );
    }
    if (password.length < 6) {
      return NextResponse.json(
        { error: 'Password minimal 6 karakter.' },
        { status: 400 }
      );
    }

    if (isSqliteMode()) {
      const db = getSqliteDb();
      const dupEmail = db
        .prepare('SELECT id FROM customers WHERE lower(email) = lower(?) LIMIT 1')
        .get(email);
      if (dupEmail) {
        return NextResponse.json(
          { error: 'Email sudah terdaftar. 1 email hanya bisa dipakai 1 akun.' },
          { status: 409 }
        );
      }
      const dupPhone = db
        .prepare('SELECT id FROM customers WHERE phone_normalized = ? LIMIT 1')
        .get(phoneNormalized);
      if (dupPhone) {
        return NextResponse.json(
          { error: 'Nomor WhatsApp sudah terdaftar. 1 nomor HP hanya boleh 1 akun.' },
          { status: 409 }
        );
      }
      const userId = randomUUID();
      db.prepare(
        `INSERT INTO customers (id, full_name, email, phone_normalized, password_hash)
         VALUES (?, ?, ?, ?, ?)`
      ).run(userId, fullName, email, phoneNormalized, hashPassword(password));

      const res = NextResponse.json({
        user: {
          id: userId,
          full_name: fullName,
          email,
          phone_normalized: phoneNormalized,
        },
      });
      res.cookies.set(CUSTOMER_COOKIE_NAME, createCustomerSessionToken(userId), {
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

    const admin = createSupabaseAdminClient();

    // Enforce 1 email + 1 phone number strictly once
    const { data: existingEmail } = await admin
      .from('customers')
      .select('id')
      .ilike('email', email)
      .limit(1)
      .maybeSingle();

    if (existingEmail) {
      return NextResponse.json(
        { error: 'Email sudah terdaftar. 1 email hanya bisa dipakai 1 akun.' },
        { status: 409 }
      );
    }

    const { data: existingPhone } = await admin
      .from('customers')
      .select('id')
      .eq('phone_normalized', phoneNormalized)
      .limit(1)
      .maybeSingle();

    if (existingPhone) {
      return NextResponse.json(
        {
          error:
            'Nomor WhatsApp sudah terdaftar. 1 nomor HP hanya boleh 1 akun.',
        },
        { status: 409 }
      );
    }

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
      app_metadata: { role: 'customer', phone_normalized: phoneNormalized },
    });

    if (createErr || !created.user) {
      const msg = createErr?.message || 'Gagal membuat akun.';
      const friendly = /already/i.test(msg)
        ? 'Email sudah terdaftar. Silakan login.'
        : msg;
      return NextResponse.json({ error: friendly }, { status: 409 });
    }

    const userId = created.user.id;
    const { error: profErr } = await admin.from('customers').insert({
      id: userId,
      full_name: fullName,
      email,
      phone_normalized: phoneNormalized,
    });

    if (profErr) {
      await admin.auth.admin.deleteUser(userId).catch(() => {});
      return NextResponse.json(
        { error: 'Email atau nomor WhatsApp sudah dipakai akun lain.' },
        { status: 409 }
      );
    }

    const serverClient = createSupabaseServerClient();
    const { error: signErr } = await serverClient.auth.signInWithPassword({
      email,
      password,
    });

    if (signErr) {
      return NextResponse.json(
        { error: 'Akun berhasil dibuat, silakan login manual.' },
        { status: 201 }
      );
    }

    const res = NextResponse.json({
      user: {
        id: userId,
        full_name: fullName,
        email,
        phone_normalized: phoneNormalized,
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
    const msg = err instanceof Error ? err.message : 'Gagal mendaftar.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
