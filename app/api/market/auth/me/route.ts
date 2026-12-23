import { NextResponse } from 'next/server';
import { getSqliteCustomerSession, isSqliteMode } from '../../../../lib/sqlite-db';
import { createSupabaseServerClient } from '../../../../lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (isSqliteMode()) {
      return NextResponse.json({ user: getSqliteCustomerSession() });
    }

    const supabase = createSupabaseServerClient();
    const { data: authData, error } = await supabase.auth.getUser();
    if (error || !authData.user) {
      return NextResponse.json({ user: null });
    }

    const { data: profile } = await supabase
      .from('customers')
      .select('id, full_name, email, phone_normalized, created_at')
      .eq('id', authData.user.id)
      .maybeSingle();

    return NextResponse.json({
      user: profile || {
        id: authData.user.id,
        full_name: String(authData.user.user_metadata?.full_name || 'Customer'),
        email: authData.user.email || '',
        phone_normalized: String(authData.user.app_metadata?.phone_normalized || ''),
      },
    });
  } catch {
    return NextResponse.json({ user: null });
  }
}
