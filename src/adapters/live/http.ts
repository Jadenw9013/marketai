import { GiError } from '../../domain/errors.js';

/*
 * Outbound HTTP for live providers. Every request goes to a fixed, configured
 * HTTPS origin; redirects are refused (so credentials are never forwarded to
 * another host); responses are read with a hard byte cap and a timeout; and
 * the URL (which may carry an API key in its query) is never logged or
 * returned in an error message.
 */

export type HttpFailure = 'timeout' | 'cancelled' | 'connection_error' | 'oversized_response' | 'malformed_response' | 'redirect_refused';

export interface HttpResult {
  ok: boolean;
  status: number;
  json: unknown;
  failure: HttpFailure | null;
}

export async function providerRequest(params: {
  origin: string;
  path: string;
  method: 'GET' | 'POST';
  query?: Record<string, string | string[]>;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<HttpResult> {
  const base = new URL(params.origin);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.search || base.username || base.password) {
    throw new GiError('PROVIDER_ORIGIN_INVALID', 'Provider origin must be a bare https origin.');
  }
  const url = new URL(params.path, base);
  if (url.origin !== base.origin) throw new GiError('PROVIDER_ORIGIN_MISMATCH', 'Request path escapes the configured provider origin.');
  for (const [k, v] of Object.entries(params.query ?? {})) {
    for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, item);
  }
  const timeout = AbortSignal.timeout(params.timeoutMs);
  const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await (params.fetchImpl ?? fetch)(url, {
      method: params.method,
      redirect: 'manual',
      signal,
      headers: { accept: 'application/json', ...(params.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(params.headers ?? {}) },
      body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
    });
  } catch {
    if (params.signal?.aborted) return { ok: false, status: 0, json: null, failure: 'cancelled' };
    if (timeout.aborted) return { ok: false, status: 0, json: null, failure: 'timeout' };
    return { ok: false, status: 0, json: null, failure: 'connection_error' };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status, json: null, failure: 'redirect_refused' };
  }
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > params.maxBytes) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status, json: null, failure: 'oversized_response' };
  }
  let text: string;
  try {
    text = await readCapped(res, params.maxBytes);
  } catch (err) {
    if (err instanceof GiError && err.code === 'OVERSIZED') return { ok: false, status: res.status, json: null, failure: 'oversized_response' };
    if (params.signal?.aborted) return { ok: false, status: res.status, json: null, failure: 'cancelled' };
    if (timeout.aborted) return { ok: false, status: res.status, json: null, failure: 'timeout' };
    return { ok: false, status: res.status, json: null, failure: 'connection_error' };
  }
  let json: unknown = null;
  try {
    json = text.length ? JSON.parse(text) : null;
  } catch {
    return { ok: false, status: res.status, json: null, failure: 'malformed_response' };
  }
  return { ok: res.status >= 200 && res.status < 300, status: res.status, json, failure: null };
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new GiError('OVERSIZED', 'Response exceeded the byte limit.');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/** Map an HTTP status to a provider error code and whether a retry could help. */
export function classifyStatus(status: number): { code: 'unauthorized' | 'quota_exceeded' | 'rate_limited' | 'timeout' | 'server_error' | 'blocked_url' | 'malformed_response'; transient: boolean } {
  if (status === 401 || status === 403) return { code: 'unauthorized', transient: false };
  if (status === 402) return { code: 'quota_exceeded', transient: false };
  if (status === 429) return { code: 'rate_limited', transient: true };
  if (status === 408) return { code: 'timeout', transient: true };
  if (status >= 500) return { code: 'server_error', transient: true };
  if (status === 400 || status === 404 || status === 422) return { code: 'blocked_url', transient: false };
  return { code: 'malformed_response', transient: false };
}
