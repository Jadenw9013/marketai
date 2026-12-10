import { z } from 'zod';
import type { CallContext, SiteMapResult, WebsiteAdapter, WebsiteScrapeResult } from '../types.js';
import { resolveHref } from '../../policy/url.js';
import { classifyStatus, providerRequest } from './http.js';

export const FIRECRAWL_ORIGIN = 'https://api.firecrawl.dev/';

const ScrapeResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      markdown: z.string().optional().nullable(),
      html: z.string().optional().nullable(),
      metadata: z
        .object({
          title: z.union([z.string(), z.array(z.string())]).optional().nullable(),
          description: z.union([z.string(), z.array(z.string())]).optional().nullable(),
          url: z.string().optional().nullable(),
          sourceURL: z.string().optional().nullable(),
          statusCode: z.number().int().optional().nullable(),
          error: z.string().optional().nullable(),
          scrapeId: z.string().optional().nullable(),
          cacheState: z.string().optional().nullable(),
          cachedAt: z.string().optional().nullable(),
          creditsUsed: z.number().optional().nullable(),
        })
        .passthrough(),
    })
    .passthrough()
    .optional(),
});

const MapResponseSchema = z.object({
  success: z.boolean(),
  links: z.array(z.union([z.string(), z.object({ url: z.string() }).passthrough()])).optional(),
});

const first = (v: string | string[] | null | undefined): string | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const clip = (s: string | null, n: number) => (s === null ? null : s.slice(0, n));

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITY[e] ?? '');
const stripTags = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Extract links (with anchor text) and image alt text from Firecrawl's cleaned HTML. Bounded and regex-only: nothing is executed. */
export function extractFromHtml(html: string, baseUrl: string): { links: { text: string; href: string }[]; imageAlts: string[] } {
  const capped = html.slice(0, 2_000_000);
  const links: { text: string; href: string }[] = [];
  const anchor = /<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  for (let m = anchor.exec(capped); m && links.length < 300; m = anchor.exec(capped)) {
    const raw = decode(m[2] ?? m[3] ?? '').trim();
    if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) continue;
    const href = /^(mailto|tel):/i.test(raw) ? raw : resolveHref(raw, baseUrl);
    if (!href) continue;
    const inner = m[4] ?? '';
    const imgAlt = /<img\b[^>]*\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(inner);
    const text = stripTags(inner) || decode(imgAlt?.[2] ?? imgAlt?.[3] ?? '') || (/\baria-label\s*=\s*"([^"]*)"/i.exec(m[0])?.[1] ?? '');
    links.push({ text: text.slice(0, 300), href: href.slice(0, 1000) });
  }
  const imageAlts: string[] = [];
  const img = /<img\b[^>]*\balt\s*=\s*("([^"]*)"|'([^']*)')/gi;
  for (let m = img.exec(capped); m && imageAlts.length < 100; m = img.exec(capped)) {
    const alt = decode(m[2] ?? m[3] ?? '').trim();
    if (alt) imageAlts.push(alt.slice(0, 300));
  }
  return { links, imageAlts };
}

/** Classify a block page conservatively. Unknown stays unknown: only clear signals count. */
function detectBlock(status: number, text: string, title: string | null): 'captcha' | 'login_wall' | 'bot_protection' | null {
  const t = `${title ?? ''} ${text.slice(0, 3000)}`.toLowerCase();
  if (/captcha|are you a robot|verify you are human|i'm not a robot/.test(t)) return 'captcha';
  if ((status === 403 || status === 503 || status === 429) && /cloudflare|access denied|attention required|bot|unusual traffic|ddos/.test(t)) return 'bot_protection';
  if ((status === 401 || status === 403) && /log ?in|sign ?in/.test(t)) return 'login_wall';
  return null;
}

export interface FirecrawlOptions {
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/**
 * Explicit-URL scraping and site mapping through Firecrawl v2. No crawl,
 * actions, interaction, LLM extraction, or enhanced (block-bypassing) proxies:
 * if a site blocks automated access, that is recorded as blocked.
 */
export class FirecrawlWebsiteAdapter implements WebsiteAdapter {
  readonly sourceId = 'firecrawl';
  readonly mode = 'live' as const;

  constructor(private readonly opts: FirecrawlOptions) {}

  private get auth() {
    return { authorization: `Bearer ${this.opts.apiKey}` };
  }

  async scrape(req: { url: string; device: 'mobile' | 'desktop' }, ctx: CallContext = {}): Promise<WebsiteScrapeResult> {
    const retrievedAt = new Date().toISOString();
    const res = await providerRequest({
      origin: FIRECRAWL_ORIGIN,
      path: '/v2/scrape',
      method: 'POST',
      headers: this.auth,
      body: {
        url: req.url,
        formats: ['markdown', 'html'],
        onlyMainContent: false,
        mobile: req.device === 'mobile',
        maxAge: 0,
        storeInCache: false,
        proxy: 'basic',
        blockAds: true,
        removeBase64Images: true,
        timeout: Math.min(this.opts.timeoutMs - 5000, 60_000),
      },
      timeoutMs: this.opts.timeoutMs,
      maxBytes: 8 * 1024 * 1024,
      signal: ctx.signal,
      fetchImpl: this.opts.fetchImpl,
    });
    if (res.failure) {
      const code = res.failure === 'redirect_refused' ? 'malformed_response' : res.failure === 'connection_error' ? 'server_error' : res.failure;
      return { outcome: 'provider_error', taskId: null, retrievedAt, code, transient: res.failure === 'timeout' || res.failure === 'connection_error' };
    }
    const parsed = ScrapeResponseSchema.safeParse(res.json);
    if (!res.ok || !parsed.success || !parsed.data.success || !parsed.data.data) {
      const c = res.ok ? { code: 'malformed_response' as const, transient: false } : classifyStatus(res.status);
      return { outcome: 'provider_error', taskId: null, retrievedAt, code: c.code, transient: c.transient, usage: { credits: res.status === 402 ? 0 : 1 } };
    }
    const d = parsed.data.data;
    const m = d.metadata;
    const finalUrl = (m.url ?? m.sourceURL ?? req.url).slice(0, 1000);
    // Provider success is not target success: the target's own HTTP status decides.
    const targetStatus = m.statusCode && m.statusCode >= 100 && m.statusCode <= 599 ? m.statusCode : 0;
    if (targetStatus === 0) {
      return { outcome: 'provider_error', taskId: clip(m.scrapeId ?? null, 120), retrievedAt, code: 'malformed_response', transient: false, usage: { credits: m.creditsUsed ?? 1 } };
    }
    const text = (d.markdown ?? '').slice(0, 200_000);
    const title = clip(first(m.title), 300);
    const { links, imageAlts } = extractFromHtml(d.html ?? '', finalUrl);
    const cached = m.cacheState === 'hit';
    const ageSeconds = cached && m.cachedAt && !Number.isNaN(Date.parse(m.cachedAt)) ? Math.max(0, Math.round((Date.now() - Date.parse(m.cachedAt)) / 1000)) : null;
    return {
      outcome: 'success',
      taskId: (m.scrapeId ?? 'firecrawl-scrape').slice(0, 120),
      retrievedAt,
      targetStatus,
      finalUrl,
      cache: { status: cached ? 'cached' : 'fresh', ageSeconds },
      title,
      metaDescription: clip(first(m.description), 600),
      text,
      links,
      imageAlts,
      sourceTimestamp: null,
      blockType: detectBlock(targetStatus, text, title),
      usage: { credits: m.creditsUsed ?? 1 },
    };
  }

  async discover(req: { domain: string; homepageUrl: string; limit: number }, ctx: CallContext = {}): Promise<SiteMapResult> {
    const res = await providerRequest({
      origin: FIRECRAWL_ORIGIN,
      path: '/v2/map',
      method: 'POST',
      headers: this.auth,
      body: { url: req.homepageUrl, limit: Math.min(req.limit, 500), sitemap: 'include', includeSubdomains: false },
      timeoutMs: this.opts.timeoutMs,
      maxBytes: 4 * 1024 * 1024,
      signal: ctx.signal,
      fetchImpl: this.opts.fetchImpl,
    });
    const parsed = MapResponseSchema.safeParse(res.json);
    if (res.failure || !res.ok || !parsed.success || !parsed.data.success) {
      return { outcome: 'provider_error', urls: [], detail: res.failure ?? `HTTP ${res.status}`, usage: { credits: res.ok ? 1 : 0 } };
    }
    const urls = (parsed.data.links ?? []).map((l) => (typeof l === 'string' ? l : l.url)).filter((u) => u.length <= 1000).slice(0, 500);
    return { outcome: 'success', urls, detail: null, usage: { credits: 1 } };
  }
}
