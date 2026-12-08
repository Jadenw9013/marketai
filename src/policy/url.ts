import { GiError } from '../domain/errors.js';

/** Parse an http(s) URL; rejects other schemes and embedded credentials. */
export function parseHttpUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url;
}

export function isSafeLinkUrl(raw: string): boolean {
  return parseHttpUrl(raw) !== null;
}

/** Lowercase hostname without a leading `www.`; accepts a URL or a bare domain. */
export function normalizeDomain(input: string): string {
  const trimmed = input.trim().toLowerCase();
  const url = parseHttpUrl(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
  if (!url) throw new GiError('INVALID_URL', `Not a valid http(s) URL or domain: ${input}`);
  return url.hostname.replace(/^www\./, '');
}

/** Comparable form of a URL: lowercase host, no fragment, no trailing slash on the path. */
export function normalizeUrl(raw: string): string | null {
  const url = parseHttpUrl(raw);
  if (!url) return null;
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  let s = url.toString();
  if (s.endsWith('/') && url.pathname !== '/') s = s.slice(0, -1);
  return s;
}

export function sameUrl(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const na = normalizeUrl(a);
  const nb = normalizeUrl(b);
  return na !== null && na === nb;
}

/** Resolve a link href relative to the page it appeared on. */
export function resolveHref(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return parseHttpUrl(url.toString()) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function urlBelongsToDomain(raw: string, domain: string): boolean {
  const url = parseHttpUrl(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  return host === domain || host.endsWith(`.${domain}`);
}

/** Synthetic fixtures must only use reserved `.example` hostnames (RFC 2606). */
export function isReservedExampleHost(raw: string): boolean {
  const url = parseHttpUrl(raw.includes('://') ? raw : `https://${raw}`);
  return !!url && (url.hostname === 'example' || url.hostname.endsWith('.example'));
}

/**
 * Live adapters (disabled in M1) must build follow-up calls from validated task IDs
 * against the configured origin and never follow provider-supplied URLs elsewhere.
 */
export function assertProviderOrigin(configuredOrigin: string, candidate: string): URL {
  const base = parseHttpUrl(configuredOrigin);
  const url = parseHttpUrl(candidate);
  if (!base || !url || base.protocol !== 'https:' || url.origin !== base.origin) {
    throw new GiError('PROVIDER_ORIGIN_MISMATCH', 'Follow-up request does not match the configured provider origin.');
  }
  return url;
}
