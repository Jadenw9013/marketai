import { NextResponse, type NextRequest } from 'next/server';
import { getApp } from '../../../web/server/app';
import { supabaseServerClient } from '../../../web/server/session';

/** Completes an emailed sign-in link (PKCE code or token hash) and sets the session cookies. */
export async function GET(request: NextRequest) {
  const app = await getApp();
  const url = new URL(request.url);
  const fail = NextResponse.redirect(new URL('/login?err=' + encodeURIComponent('That sign-in link is invalid or has expired. Request a new one.'), url.origin));
  if (app.config.authMode !== 'supabase') return fail;
  const supabase = await supabaseServerClient(app.config);
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type');
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail;
  } else if (tokenHash && (type === 'magiclink' || type === 'email')) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'email' });
    if (error) return fail;
  } else return fail;
  // Only ever redirect within this app.
  return NextResponse.redirect(new URL('/assessments', url.origin));
}
