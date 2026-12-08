import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const SourcePolicySchema = z.strictObject({
  sourceId: z.string().regex(/^[a-z0-9_]+$/),
  kind: z.enum(['fixture', 'live', 'model', 'operator']),
  enabled: z.boolean(),
  permittedOperations: z.array(z.string()),
  retention: z.string(),
  modelProcessing: z.string(),
  derivation: z.string(),
  attribution: z.string(),
  termsUrl: z.string().nullable(),
  reviewDate: z.string().nullable(),
  worstCaseUsdPerCall: z.number().nonnegative().nullable(),
  notes: z.string(),
});
export type SourcePolicy = z.infer<typeof SourcePolicySchema>;

export const SourcePolicyFileSchema = z.strictObject({
  version: z.string(),
  policies: z.array(SourcePolicySchema),
});
export type SourcePolicyFile = z.infer<typeof SourcePolicyFileSchema>;

export function loadSourcePolicies(path: string): SourcePolicyFile {
  return SourcePolicyFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export type PolicyDecision =
  | { allowed: true; policy: SourcePolicy }
  | { allowed: false; reason: string; policy: SourcePolicy | null };

/**
 * Unknown sources are disabled (R10). A live source additionally needs a recorded
 * terms review, a reviewed retention rule, and a reviewed worst-case price.
 */
export function decideSource(file: SourcePolicyFile, sourceId: string): PolicyDecision {
  const policy = file.policies.find((p) => p.sourceId === sourceId) ?? null;
  if (!policy) return { allowed: false, reason: `No source policy recorded for "${sourceId}".`, policy };
  if (!policy.enabled) return { allowed: false, reason: `Source policy for "${sourceId}" is disabled. ${policy.notes}`.trim(), policy };
  if (policy.kind === 'live' || policy.kind === 'model') {
    if (!policy.reviewDate || !policy.termsUrl || /unreviewed/i.test(policy.retention) || policy.worstCaseUsdPerCall === null) {
      return { allowed: false, reason: `Source "${sourceId}" lacks a reviewed terms/retention/price record.`, policy };
    }
  }
  return { allowed: true, policy };
}
