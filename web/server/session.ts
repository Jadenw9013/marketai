import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createServerClient } from '@supabase/ssr';
import type { App } from '../../src/app.js';
import type { ServerConfig } from '../../src/config/env.js';
import { GiError } from '../../src/domain/errors.js';
import { ensureUser, workspaceContext, type WorkspaceContext } from '../../src/service/auth.js';
import { getApp } from './app.js';

export const WORKSPACE_COOKIE = 'gi_ws';

/**
 * Local development has no sign-in: everyone who can reach this server is the
 * same local user, who owns one workspace. Never used in production, where
 * Supabase Auth is required (see configProblems).
 */
const LOCAL_IDENTITY = { subject: 'local:default', email: 'local@localhost', displayName: 'Local reviewer' };

export async function supabaseServerClient(config: ServerConfig) {
  if (!config.supabase) throw new GiError('CONFIG_INVALID', 'Supabase Auth is not configured.');
  const store = await cookies();
  return createServerClient(config.supabase.url, config.supabase.publishableKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) store.set(name, value, options);
        } catch {
          // Server Components cannot write cookies; the proxy refreshes the session instead.
        }
      },
    },
  });
}

/** The identity for this request: Supabase Auth when configured, otherwise the single local user. */
async function identity(app: App): Promise<{ subject: string; email: string; displayName?: string } | null> {
  if (app.config.authMode === 'supabase') {
    const supabase = await supabaseServerClient(app.config);
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims as { sub?: string; email?: string } | undefined;
    if (!claims?.sub || !claims.email) return null;
    return { subject: `supabase:${claims.sub}`, email: claims.email };
  }
  if (app.config.production) return null; // the local user never exists in production
  return LOCAL_IDENTITY;
}

export interface Session {
  app: App;
  ctx: WorkspaceContext;
}

export async function getSession(): Promise<Session | null> {
  const app = await getApp();
  const id = await identity(app);
  if (!id) return null;
  try {
    const user = await ensureUser(app.deps.store, id, app.config.allowedEmails);
    const preferred = (await cookies()).get(WORKSPACE_COOKIE)?.value ?? null;
    return { app, ctx: await workspaceContext(app.deps.store, user, preferred) };
  } catch (err) {
    if (err instanceof GiError && (err.code === 'FORBIDDEN' || err.code === 'UNAUTHENTICATED')) return null;
    throw err;
  }
}

export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) redirect('/login');
  return s;
}
