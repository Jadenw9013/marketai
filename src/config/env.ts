import { z } from 'zod';

/*
 * Server configuration from environment variables. Secret values are read
 * here and passed only to the adapter that needs them; they are never logged,
 * rendered, or returned by any API (see describeConfig, which reports
 * presence only).
 */

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : null));

const EnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  DATABASE_URL: optional,
  DATABASE_CA_CERT: optional,
  GI_DATA_DIR: optional,
  GI_AUTH_MODE: z.enum(['supabase', 'local']).optional(),
  GI_SESSION_SECRET: optional,
  GI_WORKER_SECRET: optional,
  GI_APP_URL: optional,
  GI_TICK_BUDGET_MS: optional,
  NEXT_PUBLIC_SUPABASE_URL: optional,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optional,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: optional,
  GI_ALLOWED_EMAILS: optional,
  ANTHROPIC_API_KEY: optional,
  GI_MODEL: optional,
  GI_MODEL_EFFORT: z.enum(['low', 'medium', 'high']).optional(),
  GI_MODEL_FALLBACKS: z.enum(['on', 'off']).optional(),
  FIRECRAWL_API_KEY: optional,
  PAGESPEED_API_KEY: optional,
  DATAFORSEO_LOGIN: optional,
  DATAFORSEO_PASSWORD: optional,
  DATAFORSEO_LOCATION_NAME: optional,
  DATAFORSEO_LANGUAGE_CODE: optional,
});

export interface ServerConfig {
  production: boolean;
  databaseUrl: string | null;
  /** PEM CA certificate for verifying the database server (e.g. Supabase's CA). */
  databaseCaCert: string | null;
  dataDir: string | null;
  authMode: 'supabase' | 'local';
  sessionSecret: string | null;
  workerSecret: string | null;
  appUrl: string | null;
  /** Time a worker tick may spend before yielding (keep below the platform function limit). */
  tickBudgetMs: number;
  supabase: { url: string; publishableKey: string } | null;
  /** Optional sign-up allowlist (comma-separated emails or @domain entries). */
  allowedEmails: string[];
  anthropic: { apiKey: string; model: string; effort: 'low' | 'medium' | 'high'; fallbacks: boolean } | null;
  firecrawl: { apiKey: string } | null;
  pagespeed: { apiKey: string | null };
  dataforseo: { login: string; password: string; locationName: string; languageCode: string } | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const e = EnvSchema.parse(env);
  const production = e.NODE_ENV === 'production';
  const supabaseKey = e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? e.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const supabase = e.NEXT_PUBLIC_SUPABASE_URL && supabaseKey ? { url: e.NEXT_PUBLIC_SUPABASE_URL, publishableKey: supabaseKey } : null;
  return {
    production,
    databaseUrl: e.DATABASE_URL,
    // Platforms often store multi-line values with literal "\n"; restore real newlines.
    databaseCaCert: e.DATABASE_CA_CERT ? e.DATABASE_CA_CERT.replace(/\\n/g, '\n') : null,
    dataDir: e.GI_DATA_DIR,
    authMode: e.GI_AUTH_MODE ?? (supabase ? 'supabase' : 'local'),
    sessionSecret: e.GI_SESSION_SECRET,
    workerSecret: e.GI_WORKER_SECRET,
    appUrl: e.GI_APP_URL,
    tickBudgetMs: Math.min(Math.max(Number(e.GI_TICK_BUDGET_MS ?? 240_000) || 240_000, 10_000), 780_000),
    supabase,
    allowedEmails: (e.GI_ALLOWED_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    anthropic: e.ANTHROPIC_API_KEY
      ? { apiKey: e.ANTHROPIC_API_KEY, model: e.GI_MODEL ?? 'claude-opus-5-5', effort: e.GI_MODEL_EFFORT ?? 'high', fallbacks: (e.GI_MODEL_FALLBACKS ?? 'on') === 'on' }
      : null,
    firecrawl: e.FIRECRAWL_API_KEY ? { apiKey: e.FIRECRAWL_API_KEY } : null,
    pagespeed: { apiKey: e.PAGESPEED_API_KEY },
    dataforseo:
      e.DATAFORSEO_LOGIN && e.DATAFORSEO_PASSWORD
        ? { login: e.DATAFORSEO_LOGIN, password: e.DATAFORSEO_PASSWORD, locationName: e.DATAFORSEO_LOCATION_NAME ?? 'United States', languageCode: e.DATAFORSEO_LANGUAGE_CODE ?? 'en' }
        : null,
  };
}

/** Presence-only description for the settings screen and health checks. Never includes values. */
export function describeConfig(c: ServerConfig) {
  return {
    database: c.databaseUrl ? 'postgres' : 'embedded (local only)',
    auth: c.authMode,
    worker: c.workerSecret ? 'configured' : 'missing GI_WORKER_SECRET',
    providers: {
      anthropic: c.anthropic ? `configured (${c.anthropic.model}, effort ${c.anthropic.effort}, refusal fallbacks ${c.anthropic.fallbacks ? 'on' : 'off'})` : 'missing ANTHROPIC_API_KEY',
      firecrawl: c.firecrawl ? 'configured' : 'missing FIRECRAWL_API_KEY',
      pagespeed: c.pagespeed.apiKey ? 'configured' : 'no key (shared low quota)',
      dataforseo: c.dataforseo ? 'configured' : 'not configured (identity candidates come from operator input)',
    },
  };
}

/** Live research needs a model and a website collector; PageSpeed and search are optional. */
export function liveReadiness(c: ServerConfig): { ready: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!c.anthropic) missing.push('ANTHROPIC_API_KEY');
  if (!c.firecrawl) missing.push('FIRECRAWL_API_KEY');
  return { ready: missing.length === 0, missing };
}

/** Problems that make the server unsafe to run. In production any of them stops startup. */
export function configProblems(c: ServerConfig): string[] {
  const p: string[] = [];
  if (c.production) {
    if (!c.databaseUrl) p.push('DATABASE_URL is required in production.');
    if (c.authMode !== 'supabase' || !c.supabase) p.push('Production requires Supabase Auth (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY); local accounts are for development only.');
    if (!c.workerSecret || c.workerSecret.length < 32) p.push('GI_WORKER_SECRET must be set (32+ characters) in production.');
    if (c.allowedEmails.length === 0) p.push('GI_ALLOWED_EMAILS is required in production: without it anyone who can create a Supabase account could sign in, own a workspace, and enable paid research.');
    if (!c.appUrl || !/^https:\/\/[^/]+$/.test(c.appUrl.replace(/\/$/, ''))) p.push('GI_APP_URL must be the https origin of the deployment (used for sign-in links).');
  }
  if (c.authMode === 'supabase' && !c.supabase) p.push('GI_AUTH_MODE=supabase needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  if (c.sessionSecret && c.sessionSecret.length < 32) p.push('GI_SESSION_SECRET must be at least 32 characters.');
  return p;
}
