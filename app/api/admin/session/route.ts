import { NextResponse } from 'next/server';
import {
  ADMIN_COOKIE_NAME,
  createAdminSessionToken,
  isAdminAuthenticated,
  verifyAdminCredentials,
} from '../../../lib/admin-auth';
import {
  getSqliteCustomerSession,
  isSqliteMode,
} from '../../../lib/sqlite-db';
import { createSupabaseServerClient } from '../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

function clearAdminCookie(res: NextResponse) {
  res.cookies.set(ADMIN_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && !isSqliteMode(),
    path: '/',
    maxAge: 0,
  });
}

async function getActiveNonAdminCustomer(): Promise<{
  email: string;
  name: string;
} | null> {
  if (isSqliteMode()) {
    const cust = getSqliteCustomerSession();
    if (!cust) return null;
    return { email: cust.email, name: cust.full_name || cust.email };
  }
  try {
    const supabase = createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    if (data.user.app_metadata?.role === 'admin') return null;
    return {
      email: data.user.email || '',
      name: String(data.user.user_metadata?.full_name || data.user.email || 'Customer'),
    };
  } catch {
    return null;
  }
}

export async function GET() {
  const customer = await getActiveNonAdminCustomer();
  if (customer) {
    const res = NextResponse.json(
      {
        authenticated: false,
        forbidden: true,
        error: 'Akses ditolak. Akun yang sedang login bukan akun admin.',
        customerEmail: customer.email,
        customerName: customer.name,
      },
      { status: 403 }
    );
    clearAdminCookie(res);
    return res;
  }

  return NextResponse.json({
    authenticated: isAdminAuthenticated(),
    forbidden: false,
  });
}

export async function POST(req: Request) {
  try {
    const customer = await getActiveNonAdminCustomer();
    if (customer) {
      const res = NextResponse.json(
        {
          authenticated: false,
          forbidden: true,
          error:
            'Akses ditolak. Akun yang sedang aktif bukan akun admin. Keluar dari akun customer terlebih dahulu.',
          customerEmail: customer.email,
          customerName: customer.name,
        },
        { status: 403 }
      );
      clearAdminCookie(res);
      return res;
    }

    const body = await req.json();
    const username = String(body?.username || '');
    const password = String(body?.password || '');

    if (!verifyAdminCredentials(username, password)) {
      return NextResponse.json(
        { error: 'Username atau password salah.' },
        { status: 401 }
      );
    }

    const token = createAdminSessionToken();
    const res = NextResponse.json({ authenticated: true, forbidden: false });
    res.cookies.set(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production' && !isSqliteMode(),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch {
    return NextResponse.json({ error: 'Format login tidak valid.' }, { status: 400 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ authenticated: false, forbidden: false });
  clearAdminCookie(res);
  return res;
}
