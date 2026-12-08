import { z } from 'zod';

/**
 * Proposed pilot limits from the plan (§8). Schema maxima are the plan's ceilings:
 * configuration may tighten them but can never silently widen them.
 */
export const LimitsSchema = z.strictObject({
  maxTargetPages: z.number().int().min(1).max(6),
  maxComparators: z.number().int().min(0).max(2),
  maxComparatorPages: z.number().int().min(1).max(3),
  maxModelAttempts: z.number().int().min(1).max(6),
  maxAnalystAttempts: z.number().int().min(1).max(3),
  maxCriticPasses: z.number().int().min(0).max(1),
  maxRevisions: z.number().int().min(0).max(1),
  maxProviderAttempts: z.number().int().min(1).max(2),
  collectionConcurrency: z.number().int().min(1).max(2),
  deadlineMs: z.number().int().min(1000).max(600_000),
  maxExcerptChars: z.number().int().min(200).max(8000),
  maxModelEvidenceChars: z.number().int().min(200).max(4000),
  maxModelInputChars: z.number().int().min(2000).max(120_000),
  perRunBudgetUsd: z.number().min(0).max(5),
  evidenceTtlDays: z.number().int().min(1).max(90),
});
export type Limits = z.infer<typeof LimitsSchema>;

export const DEFAULT_LIMITS: Limits = LimitsSchema.parse({
  maxTargetPages: 6,
  maxComparators: 2,
  maxComparatorPages: 3,
  maxModelAttempts: 6,
  maxAnalystAttempts: 3,
  maxCriticPasses: 1,
  maxRevisions: 1,
  maxProviderAttempts: 2,
  collectionConcurrency: 2,
  deadlineMs: 600_000,
  maxExcerptChars: 4000,
  maxModelEvidenceChars: 2000,
  maxModelInputChars: 60_000,
  perRunBudgetUsd: 0,
  evidenceTtlDays: 30,
});
