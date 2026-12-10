import { z } from 'zod';
import type { CallContext, PageSpeedAdapter, PageSpeedResult } from '../types.js';
import { classifyStatus, providerRequest } from './http.js';

export const PSI_ORIGIN = 'https://www.googleapis.com/';

const num = z.number().finite().nonnegative();
const Audit = z.object({ numericValue: num.optional() }).passthrough();
const Metric = z.object({ percentile: num }).passthrough();
const Experience = z
  .object({
    id: z.string().optional(),
    origin_fallback: z.boolean().optional(),
    metrics: z.object({ LARGEST_CONTENTFUL_PAINT_MS: Metric.optional(), CUMULATIVE_LAYOUT_SHIFT_SCORE: Metric.optional() }).passthrough().optional(),
  })
  .passthrough();
const PsiSchema = z
  .object({
    id: z.string().optional(),
    loadingExperience: Experience.optional(),
    originLoadingExperience: Experience.optional(),
    lighthouseResult: z
      .object({
        audits: z
          .object({
            'largest-contentful-paint': Audit.optional(),
            'cumulative-layout-shift': Audit.optional(),
            'total-blocking-time': Audit.optional(),
          })
          .passthrough(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export interface PageSpeedOptions {
  /** Optional: PSI works without a key at a low shared quota. */
  apiKey: string | null;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/** PageSpeed Insights v5, performance category only. Lab and field data are reported separately; missing field data stays missing. */
export class PageSpeedInsightsAdapter implements PageSpeedAdapter {
  readonly sourceId = 'pagespeed_insights';
  readonly mode = 'live' as const;

  constructor(private readonly opts: PageSpeedOptions) {}

  async run(req: { url: string; strategy: 'mobile' | 'desktop' }, ctx: CallContext = {}): Promise<PageSpeedResult> {
    const retrievedAt = new Date().toISOString();
    const res = await providerRequest({
      origin: PSI_ORIGIN,
      path: '/pagespeedonline/v5/runPagespeed',
      method: 'GET',
      query: { url: req.url, strategy: req.strategy, category: 'performance', ...(this.opts.apiKey ? { key: this.opts.apiKey } : {}) },
      timeoutMs: this.opts.timeoutMs,
      maxBytes: 20 * 1024 * 1024,
      signal: ctx.signal,
      fetchImpl: this.opts.fetchImpl,
    });
    if (res.failure) {
      const code = res.failure === 'redirect_refused' ? 'malformed_response' : res.failure === 'connection_error' ? 'server_error' : res.failure;
      return { outcome: 'provider_error', taskId: null, retrievedAt, code, transient: res.failure === 'timeout' || res.failure === 'connection_error' };
    }
    if (!res.ok) {
      const c = classifyStatus(res.status);
      // PSI answers 400/500 when Lighthouse cannot load the page; that is not evidence about the business.
      return { outcome: 'provider_error', taskId: null, retrievedAt, code: c.code, transient: c.transient };
    }
    const parsed = PsiSchema.safeParse(res.json);
    if (!parsed.success) return { outcome: 'provider_error', taskId: null, retrievedAt, code: 'malformed_response', transient: false };
    const p = parsed.data;
    const audits = p.lighthouseResult?.audits;
    const lcp = audits?.['largest-contentful-paint']?.numericValue;
    const cls = audits?.['cumulative-layout-shift']?.numericValue;
    const tbt = audits?.['total-blocking-time']?.numericValue;
    const lab = lcp !== undefined && cls !== undefined && tbt !== undefined ? { lcpMs: Math.round(lcp), cls: Math.round(cls * 1000) / 1000, tbtMs: Math.round(tbt) } : null;
    const exp = p.loadingExperience;
    const fieldLcp = exp?.metrics?.LARGEST_CONTENTFUL_PAINT_MS?.percentile;
    const fieldCls = exp?.metrics?.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile;
    const field =
      fieldLcp !== undefined && fieldCls !== undefined
        ? { scope: exp?.origin_fallback ? ('origin' as const) : ('page' as const), window: 'CrUX 28-day p75', lcpP75Ms: fieldLcp, clsP75: fieldCls / 100 }
        : null;
    return { outcome: 'success', taskId: `psi-${req.strategy}-${retrievedAt}`.slice(0, 120), retrievedAt, data: { strategy: req.strategy, lab, field }, usage: { costUsd: 0 } };
  }
}
