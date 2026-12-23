import { NextResponse } from 'next/server';
import { CUSTOMER_COOKIE_NAME, isSqliteMode } from '../../../../lib/sqlite-db';
import { createSupabaseServerClient } from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  if (isSqliteMode()) {
    const res = NextResponse.json({ ok: true });
    res.cookies.set(CUSTOMER_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: 0,
    });
    return res;
  }

  const supabase = createSupabaseServerClient();
  await supabase.auth.signOut();
  return NextResponse.json({ ok: true });
}
