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
]);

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
  }),
  z.strictObject({
    outcome: z.literal('provider_error'),
    taskId: z.string().max(120).nullable(),
    retrievedAt: isoDate,
    code: ProviderErrorCodeSchema,
    transient: z.boolean(),
  }),
]);
export type WebsiteScrapeResult = z.infer<typeof WebsiteScrapeResultSchema>;

export const PageSpeedResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('success'),
    taskId: z.string().max(120),
    retrievedAt: isoDate,
    data: PageSpeedDataSchema,
  }),
  z.strictObject({
    outcome: z.literal('provider_error'),
    taskId: z.string().max(120).nullable(),
    retrievedAt: isoDate,
    code: ProviderErrorCodeSchema,
    transient: z.boolean(),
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

export interface WebsiteAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  scrape(req: { url: string; device: 'mobile' | 'desktop' }): Promise<unknown>;
}

export interface PageSpeedAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  run(req: { url: string; strategy: 'mobile' | 'desktop' }): Promise<unknown>;
}

export interface IdentityAdapter {
  readonly sourceId: string;
  readonly mode: CollectionMode;
  lookup(req: { name: string; location: string; domain: string }): Promise<unknown>;
}

export interface OperatorObservationSource {
  readonly sourceId: string;
  list(): Promise<unknown>;
}
