import { NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME } from '../../../../lib/admin-auth';
import { cleanInvisibleText, normalizePhone } from '../../../../lib/orders-parser';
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
