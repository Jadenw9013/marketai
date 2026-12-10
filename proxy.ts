import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { loadConfig } from './src/config/env.js';

/*
 * Refreshes the Supabase session cookie on each page request so server
 * components see a valid session. Authorization is NOT decided here: every
 * page, action and file route checks the session and workspace membership.
 */
export async function proxy(request: NextRequest) {
  const config = loadConfig();
  if (config.authMode !== 'supabase' || !config.supabase) return NextResponse.next({ request });
  let response = NextResponse.next({ request });
  const supabase = createServerClient(config.supabase.url, config.supabase.publishableKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet, headers) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, String(v));
      },
    },
  });
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/health|api/worker).*)'],
};
