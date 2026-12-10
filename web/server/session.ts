import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createServerClient } from '@supabase/ssr';
import type { App } from '../../src/app.js';
import type { ServerConfig } from '../../src/config/env.js';
import { GiError } from '../../src/domain/errors.js';
import { ensureUser, LOCAL_SESSION_COOKIE, readSession, workspaceContext, type WorkspaceContext } from '../../src/service/auth.js';
import { getApp } from './app.js';

export const WORKSPACE_COOKIE = 'gi_ws';

/**
 * Development-only fallback so a fresh checkout can sign in; sessions reset on
 * restart. Held on globalThis because route handlers and pages can be bundled
 * as separate module instances and must agree on one value per process.
 */
const DEV_SECRET_KEY = Symbol.for('growth-intelligence.dev-session-secret');

export function sessionSecret(config: ServerConfig): string {
  if (config.sessionSecret) return config.sessionSecret;
  if (config.production) throw new GiError('CONFIG_INVALID', 'GI_SESSION_SECRET is required.');
  const g = globalThis as { [DEV_SECRET_KEY]?: string };
  g[DEV_SECRET_KEY] ??= randomBytes(32).toString('hex');
  return g[DEV_SECRET_KEY];
}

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

/** The authenticated identity for this request, from Supabase Auth or a signed local session cookie. */
async function identity(app: App): Promise<{ subject: string; email: string } | null> {
  if (app.config.authMode === 'supabase') {
    const supabase = await supabaseServerClient(app.config);
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims as { sub?: string; email?: string } | undefined;
    if (!claims?.sub || !claims.email) return null;
    return { subject: `supabase:${claims.sub}`, email: claims.email };
  }
  if (app.config.production) return null; // local accounts never work in production
  const token = (await cookies()).get(LOCAL_SESSION_COOKIE)?.value;
  const accountId = readSession(sessionSecret(app.config), token, Date.now());
  if (!accountId) return null;
  const account = await app.deps.store.getLocalAccountById(accountId);
  return account ? { subject: `local:${account.id}`, email: account.email } : null;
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
