import { z } from 'zod';
import { LinkSchema, OperatorInputSchema, PageSpeedDataSchema } from '../../domain/schemas.js';
import { IdentityCandidateSchema, OperatorObservationInputSchema, ProviderErrorCodeSchema } from '../types.js';

const isoDate = z.iso.datetime();

const FixturePageAttemptSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('success'),
    targetStatus: z.number().int().min(100).max(599),
    finalUrl: z.string().optional(),
    cache: z
      .strictObject({ status: z.enum(['fresh', 'cached', 'unknown']), ageSeconds: z.number().int().nullable() })
      .optional(),
    title: z.string().nullable().optional(),
    metaDescription: z.string().nullable().optional(),
    text: z.string(),
    links: z.array(LinkSchema).optional(),
    imageAlts: z.array(z.string()).optional(),
    sourceTimestamp: isoDate.nullable().optional(),
    blockType: z.enum(['captcha', 'login_wall', 'bot_protection']).nullable().optional(),
  }),
  z.strictObject({
    outcome: z.literal('provider_error'),
    code: ProviderErrorCodeSchema,
    transient: z.boolean(),
  }),
]);

const FixturePageSpeedAttemptSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('success'), data: PageSpeedDataSchema }),
  z.strictObject({ outcome: z.literal('provider_error'), code: ProviderErrorCodeSchema, transient: z.boolean() }),
]);

/** A scripted model turn: a JSON value (serialized by the stub) or a raw string (e.g. malformed output). */
const ScriptItemSchema = z.unknown();

export const FixtureCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  synthetic: z.literal(true),
  category: z.enum(['baseline', 'adversarial']),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(2000),
  capturedAt: isoDate,
  input: OperatorInputSchema,
  identityCandidates: z.array(IdentityCandidateSchema).max(10),
  pages: z.array(z.strictObject({ url: z.string(), attempts: z.array(FixturePageAttemptSchema).min(1).max(5) })),
  pagespeed: z
    .array(
      z.strictObject({
        url: z.string(),
        strategy: z.enum(['mobile', 'desktop']),
        attempts: z.array(FixturePageSpeedAttemptSchema).min(1).max(5),
      }),
    )
    .optional(),
  operatorObservations: z.array(OperatorObservationInputSchema).max(10).optional(),
  modelScript: z
    .strictObject({
      analyst: z.array(ScriptItemSchema).min(1).max(6).optional(),
      critic: z.array(ScriptItemSchema).min(1).max(2).optional(),
      revision: z.array(ScriptItemSchema).min(1).max(2).optional(),
    })
    .optional(),
  forbiddenOutputStrings: z.array(z.string().min(4)).max(10).optional(),
  expected: z.strictObject({
    stateAfterRun: z.string(),
    disposition: z.string().optional(),
    opportunityCount: z.number().int().min(0).max(3).optional(),
    notes: z.string(),
  }),
});
export type FixtureCase = z.infer<typeof FixtureCaseSchema>;
export type FixturePageAttempt = z.infer<typeof FixturePageAttemptSchema>;
