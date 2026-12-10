import { z } from 'zod';
import {
  AnalystOutputSchema,
  CriticOutputSchema, PlannerOutputSchema,
  type AnalystOutput,
  type CriticObjection,
} from '../domain/schemas.js';
import { hashCanonical, sha256Hex } from '../domain/hash.js';
import type { AnalystInput, CriticInput, ReviserInput } from './input.js';
import { analystInstructions, criticInstructions, reviserInstructions } from './instructions.js';
import { ModelRequestSchema, type ModelClient, type ModelRequest, type ModelRole } from './model-types.js';
import { validateAnalystOutput, type Rejection, type ValidatedAnalysis, type ValidationContext } from './validators.js';

export interface ModelCallRecord {
  role: ModelRole;
  attempt: number;
  modelId: string;
  requestHash: string;
  responseText: string;
  parseOk: boolean;
  issues: string[];
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  stopReason: string | null;
  costUsd: number;
  replayed: boolean;
}

export interface AnalysisLimits {
  maxModelAttempts: number;
  maxAnalystAttempts: number;
  maxCriticPasses: number;
  maxRevisions: number;
}

export type AnalysisResult =
  | {
      status: 'complete';
      validated: ValidatedAnalysis;
      criticObjections: CriticObjection[];
      criticStatus: string;
      revisionApplied: boolean;
      attempts: number;
      outputRejections: Rejection[];
    }
  | { status: 'unavailable'; reason: string; attempts: number; outputRejections: Rejection[] };

function parseJson<T>(text: string, schema: z.ZodType<T>): { ok: true; value: T } | { ok: false; issues: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, issues: ['Response is not valid JSON.'] };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.slice(0, 12).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  }
  return { ok: true, value: parsed.data };
}

/**
 * Fixed, bounded sequence: analyst (≤ maxAnalystAttempts for schema-valid
 * output) → one critic pass → at most one revision. The total number of model
 * calls never exceeds maxModelAttempts. There is no loop the model controls.
 */
export async function runAnalysis(params: {
  client: ModelClient;
  input: AnalystInput;
  ctx: ValidationContext;
  limits: AnalysisLimits;
  canary: string;
  recordCall: (rec: ModelCallRecord) => void | Promise<void>;
  /** Output token ceiling per call (includes adaptive thinking on live models). */
  maxOutputTokens?: number;
}): Promise<AnalysisResult> {
  const { client, input, ctx, limits, canary, recordCall } = params;
  const maxOutputTokens = params.maxOutputTokens ?? 4000;
  let calls = 0;
  const outputRejections: Rejection[] = [];

  const call = async <T>(role: ModelRole, attempt: number, system: string, payload: unknown, schema: z.ZodType<T>) => {
    calls++;
    const request: ModelRequest = ModelRequestSchema.parse({
      role,
      attempt,
      system,
      input: payload,
      responseFormat: 'json',
      maxOutputTokens: maxOutputTokens,
    });
    const response = await client.complete(request, { outputSchema: outputSchemaFor(role) });
    const stop = response.stopReason ?? null;
    const parsed: ReturnType<typeof parseJson<T>> =
      stop === 'refusal'
        ? { ok: false, issues: ['The model declined to answer (stop_reason refusal).'] }
        : stop === 'max_tokens'
          ? { ok: false, issues: ['The model ran out of output tokens before finishing (stop_reason max_tokens).'] }
          : parseJson(response.text, schema);
    await recordCall({
      role,
      attempt,
      modelId: response.modelId,
      requestHash: hashCanonical({ role, attempt, system: sha256Hex(system), input: payload }),
      responseText: response.text.slice(0, 200_000),
      parseOk: parsed.ok,
      issues: parsed.ok ? [] : parsed.issues,
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      estimated: response.usage.estimated,
      stopReason: stop,
      costUsd: response.costUsd ?? 0,
      replayed: response.replayed ?? false,
    });
    return parsed;
  };

  // 1. Analyst
  let output: AnalystOutput | null = null;
  for (let attempt = 1; attempt <= limits.maxAnalystAttempts && calls < limits.maxModelAttempts; attempt++) {
    const parsed = await call('analyst', attempt, analystInstructions(canary), input, AnalystOutputSchema);
    if (parsed.ok) {
      output = parsed.value;
      break;
    }
    outputRejections.push({
      modelKey: `analyst-attempt-${attempt}`,
      kind: 'output',
      text: 'Analyst output rejected before validation (schema or JSON failure).',
      issues: parsed.issues.map((m) => ({ code: 'OUTPUT_SCHEMA_INVALID', message: m })),
    });
  }
  if (!output) {
    return {
      status: 'unavailable',
      reason: `Analyst output failed schema validation in ${calls} attempt(s); evidence is preserved.`,
      attempts: calls,
      outputRejections,
    };
  }

  let validated = validateAnalystOutput(output, ctx);
  let criticObjections: CriticObjection[] = [];
  let criticStatus = 'not_run';
  let revisionApplied = false;

  // 2. Critic (objections only; agreement is never treated as verification)
  if (limits.maxCriticPasses > 0 && calls < limits.maxModelAttempts) {
    const criticInput: CriticInput = {
      schemaVersion: 'critic-input.v1',
      journey: input.journey,
      target: input.target,
      comparators: input.comparators,
      evidence: input.evidence,
      analystOutput: toOutput(validated),
    };
    const parsed = await call('critic', 1, criticInstructions(canary), criticInput, CriticOutputSchema);
    if (parsed.ok) {
      const knownKeys = new Set([
        ...validated.observations.map((o) => o.key),
        ...validated.opportunities.map((o) => o.key),
        'outcome',
      ]);
      criticObjections = parsed.value.objections.filter((o) => knownKeys.has(o.targetKey));
      criticStatus = criticObjections.length === 0 ? 'no_objections' : 'objections_raised';
    } else {
      criticStatus = 'invalid_output';
    }
  }

  // 3. At most one bounded revision, only for blocking/material objections
  const serious = criticObjections.filter((o) => o.severity !== 'minor');
  if (serious.length > 0 && limits.maxRevisions > 0 && calls < limits.maxModelAttempts) {
    const reviserInput: ReviserInput = {
      schemaVersion: 'reviser-input.v1',
      journey: input.journey,
      target: input.target,
      comparators: input.comparators,
      checks: input.checks,
      evidence: input.evidence,
      previousOutput: toOutput(validated),
      objections: serious,
    };
    const parsed = await call('reviser', 1, reviserInstructions(canary), reviserInput, AnalystOutputSchema);
    if (parsed.ok) {
      const guarded = guardRevision(validated, parsed.value);
      const revised = validateAnalystOutput(guarded.output, ctx);
      revised.rejections.unshift(...validated.rejections, ...guarded.rejections);
      validated = revised;
      revisionApplied = true;
    } else {
      outputRejections.push({
        modelKey: 'revision',
        kind: 'output',
        text: 'Revision output rejected; the pre-revision validated output was kept.',
        issues: parsed.issues.map((m) => ({ code: 'OUTPUT_SCHEMA_INVALID', message: m })),
      });
    }
  }

  return { status: 'complete', validated, criticObjections, criticStatus, revisionApplied, attempts: calls, outputRejections };
}

/** Interventions a revision may move an opportunity to (never toward a stronger action). */
const REVISION_DOWNGRADES = new Set(['investigate', 'insufficient_evidence', 'keep_current']);

/**
 * A revision answers the critic. It may revise, downgrade, or drop findings the
 * critic reviewed, but it may not add new findings (they would skip critique)
 * or escalate an intervention. Offending items are removed before validation,
 * so the outcome is re-checked against what remains.
 */
export function guardRevision(previous: ValidatedAnalysis, next: AnalystOutput): { output: AnalystOutput; rejections: Rejection[] } {
  const rejections: Rejection[] = [];
  const prevObs = new Set(previous.observations.map((o) => o.key));
  const prevOpp = new Map(previous.opportunities.map((o) => [o.key, o]));
  const added = { code: 'REVISION_ADDED_FINDING', message: 'A revision may revise or remove reviewed findings but may not add new ones.' };
  const observations = next.observations.filter((o) => {
    if (prevObs.has(o.key)) return true;
    rejections.push({ modelKey: o.key, kind: 'observation', text: o.statement, issues: [added] });
    return false;
  });
  const opportunities = next.opportunities.filter((p) => {
    const before = prevOpp.get(p.key);
    if (!before) {
      rejections.push({ modelKey: p.key, kind: 'opportunity', text: p.title, issues: [added] });
      return false;
    }
    if (p.intervention.status !== before.intervention.status && !REVISION_DOWNGRADES.has(p.intervention.status)) {
      rejections.push({
        modelKey: p.key,
        kind: 'opportunity',
        text: p.title,
        issues: [{ code: 'REVISION_ESCALATED', message: `A revision may not escalate ${before.intervention.status} to ${p.intervention.status}.` }],
      });
      return false;
    }
    return true;
  });
  return { output: { ...next, observations, opportunities }, rejections };
}

const OUTPUT_SCHEMAS: Record<ModelRole, Record<string, unknown>> = {
  analyst: z.toJSONSchema(AnalystOutputSchema) as Record<string, unknown>,
  reviser: z.toJSONSchema(AnalystOutputSchema) as Record<string, unknown>,
  critic: z.toJSONSchema(CriticOutputSchema) as Record<string, unknown>,
  planner: z.toJSONSchema(PlannerOutputSchema) as Record<string, unknown>,
};

/** JSON Schema of the expected output for a role (used to constrain live decoding). */
export function outputSchemaFor(role: ModelRole): Record<string, unknown> {
  return OUTPUT_SCHEMAS[role];
}

function toOutput(v: ValidatedAnalysis): AnalystOutput {
  return {
    schemaVersion: 'analyst-output.v1',
    observations: v.observations,
    opportunities: v.opportunities,
    outcome: { disposition: v.outcome.disposition, rationale: v.outcome.rationale },
    openQuestions: v.openQuestions,
  };
}
