import { z } from 'zod';
import { LinkSchema, PageSpeedDataSchema } from '../domain/schemas.js';

/*
 * Provider responses are untrusted. Collectors parse them with these schemas
 * before normalizing them into evidence records.
 */

export type CollectionMode = 'fixture' | 'live';

const isoDate = z.iso.datetime();

export const ProviderErrorCodeSchema = z.enum([
  'timeout',
  'rate_limited',
  'malformed_response',
  'server_error',
  'not_in_fixture',
  'oversized_response',
  'unauthorized',
  'quota_exceeded',
  'blocked_url',
  'cancelled',
]);

/** Provider-reported usage for one call (credits or dollars), used to settle reservations. */
export const ProviderUsageSchema = z
  .strictObject({
    credits: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
  })
  .optional();

export const WebsiteScrapeResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('success'),
    taskId: z.string().max(120),
    retrievedAt: isoDate,
    targetStatus: z.number().int().min(100).max(599),
    finalUrl: z.string().max(1000),
    cache: z.strictObject({
      status: z.enum(['fresh', 'cached', 'unknown']),
      ageSeconds: z.number().int().nonnegative().nullable(),
    }),
    title: z.string().max(300).nullable(),
    metaDescription: z.string().max(600).nullable(),
    text: z.string().max(200_000),
    links: z.array(LinkSchema).max(500),
    imageAlts: z.array(z.string().max(300)).max(100),
    sourceTimestamp: isoDate.nullable(),
    blockType: z.enum(['captcha', 'login_wall', 'bot_protection']).nullable(),
    usage: ProviderUsageSchema,
  }),
  z.strictObject({
    outcome: z.literal('provider_error'),
    taskId: z.string().max(120).nullable(),
    retrievedAt: isoDate,
    code: ProviderErrorCodeSchema,
    transient: z.boolean(),
    usage: ProviderUsageSchema,
  }),
]);
export type WebsiteScrapeResult = z.infer<typeof WebsiteScrapeResultSchema>;

export const PageSpeedResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('success'),
    taskId: z.string().max(120),
    retrievedAt: isoDate,
    data: PageSpeedDataSchema,
    usage: ProviderUsageSchema,
  }),
  z.strictObject({
    outcome: z.literal('provider_error'),
    taskId: z.string().max(120).nullable(),
    retrievedAt: isoDate,
    code: ProviderErrorCodeSchema,
    transient: z.boolean(),
    usage: ProviderUsageSchema,
  }),
]);
export type PageSpeedResult = z.infer<typeof PageSpeedResultSchema>;

export const IdentityCandidateSchema = z.strictObject({
  candidateKey: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(200),
  domain: z.string().min(1).max(200),
  location: z.string().min(1).max(200),
  phone: z.string().max(40).nullable(),
  address: z.string().max(300).nullable(),
  source: z.string().min(1).max(100),
});
export type IdentityCandidate = z.infer<typeof IdentityCandidateSchema>;

export const OperatorObservationInputSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9-]{1,40}$/),
  url: z.string().max(1000).nullable(),
  statement: z.string().min(1).max(1000),
  method: z.string().min(1).max(300),
  device: z.string().max(60).nullable(),
  observedAt: isoDate,
});
export type OperatorObservationInput = z.infer<typeof OperatorObservationInputSchema>;

export interface CallContext {
  signal?: AbortSignal;
}

/** URLs on the target site proposed for scope confirmation (untrusted; validated by code). */
export const SiteMapResultSchema = z.strictObject({
  outcome: z.enum(['success', 'provider_error']),
  urls: z.array(z.string().max(1000)).max(500),
  detail: z.string().max(300).nullable(),
  usage: ProviderUsageSchema,
});
export type SiteMapResult = z.infer<typeof SiteMapResultSchema>;

export interface WebsiteAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  scrape(req: { url: string; device: 'mobile' | 'desktop' }, ctx?: CallContext): Promise<unknown>;
  /** List URLs on the site (sitemap/links) to propose pages for scope confirmation. */
  discover?(req: { domain: string; homepageUrl: string; limit: number }, ctx?: CallContext): Promise<unknown>;
}

export interface PageSpeedAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  run(req: { url: string; strategy: 'mobile' | 'desktop' }, ctx?: CallContext): Promise<unknown>;
}

export interface IdentityAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  lookup(req: { name: string; location: string; domain: string }, ctx?: CallContext): Promise<unknown>;
}

export interface OperatorObservationSource {
  readonly sourceId: string;
  list(): Promise<unknown>;
}
