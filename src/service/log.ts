/*
 * Redaction for logs and error reports. Applied to every structured log line.
 * Known secret environment values are replaced wherever they appear, and
 * common credential shapes (API keys, bearer tokens, connection strings with
 * passwords, JWTs) are masked even if they did not come from the environment.
 */

const SECRET_ENV_NAMES = [
  'ANTHROPIC_API_KEY',
  'FIRECRAWL_API_KEY',
  'PAGESPEED_API_KEY',
  'DATAFORSEO_PASSWORD',
  'DATAFORSEO_LOGIN',
  'DATABASE_URL',
  'GI_SESSION_SECRET',
  'GI_WORKER_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
];

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /fc-[A-Za-z0-9]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi,
  /([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"]+/gi,
];

export function redactString(s: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = s;
  for (const name of SECRET_ENV_NAMES) {
    const v = env[name];
    if (v && v.length >= 6) out = out.split(v).join(`[${name}]`);
  }
  for (const re of PATTERNS) {
    out = out.replace(re, (m, prefix?: string) => (typeof prefix === 'string' && prefix && m.startsWith(prefix) ? `${prefix}[REDACTED]@`.replace(/@$/, m.endsWith('@') ? '@' : '') : '[REDACTED]'));
  }
  return out;
}

export function redactForLog<T>(value: T, depth = 0): T {
  if (depth > 6) return '[depth]' as unknown as T;
  if (typeof value === 'string') return redactString(value) as unknown as T;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactForLog(v, depth + 1)) as unknown as T;
  if (value instanceof Error) return { name: value.name, message: redactString(value.message) } as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = /secret|password|apikey|api_key|authorization|cookie|token/i.test(k) ? '[REDACTED]' : redactForLog(v, depth + 1);
    }
    return out as T;
  }
  return value;
}
