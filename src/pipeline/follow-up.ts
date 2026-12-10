import { plannerInstructions } from '../analysis/instructions.js';
import { ModelRequestSchema } from '../analysis/model-types.js';
import { outputSchemaFor } from '../analysis/run-analysis.js';
import { GiError } from '../domain/errors.js';
import { hashCanonical, sha256Hex } from '../domain/hash.js';
import { PlannerOutputSchema, type EvidenceRecord, type PageSelection } from '../domain/schemas.js';
import { normalizeUrl, parseHttpUrl, resolveHref, urlBelongsToDomain } from '../policy/url.js';
import { collectEvidence, type CollectionOutcome } from './collect.js';
import type { PipelineDeps, RunAdapters, RunControl } from './context.js';
import { ASSET } from './discovery.js';
import type { ManifestContent } from './manifest.js';
import { MARKER_REDACTION, YieldRequested, runtimeModelClient } from './model-runtime.js';
import type { SpendGuard } from './spend.js';

export const FOLLOW_UP_KEY_PREFIX = 'target:follow:';
const MAX_CANDIDATES = 60;

export interface FollowUpCandidate {
  candidateId: string;
  url: string;
  linkText: string;
  foundOnEvidenceId: string;
}

/**
 * Same-domain links found on successfully collected target pages that are not
 * already in scope. Deterministic order (evidence key, then link order), so a
 * resumed run builds the same planner input and replays the recorded call.
 */
export function followUpCandidates(evidence: EvidenceRecord[], m: ManifestContent): FollowUpCandidate[] {
  const seen = new Set(m.pages.map((p) => normalizeUrl(p.url)).filter((u): u is string => u !== null));
  const out: FollowUpCandidate[] = [];
  const pages = evidence
    .filter((e) => e.subjectRole === 'target' && e.sourceType === 'website_page' && e.status === 'ok' && !e.key.startsWith(FOLLOW_UP_KEY_PREFIX))
    .sort((a, b) => a.key.localeCompare(b.key));
  for (const e of pages) {
    const base = e.finalUrl ?? e.requestedUrl;
    if (!base) continue;
    for (const link of e.data.links ?? []) {
      if (out.length >= MAX_CANDIDATES) return out;
      const abs = resolveHref(link.href, base);
      if (!abs) continue;
      const u = parseHttpUrl(abs);
      if (!u || u.search.length > 0 || ASSET.test(u.pathname) || !urlBelongsToDomain(abs, m.target.domain)) continue;
      const n = normalizeUrl(abs);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push({ candidateId: `link-${out.length + 1}`, url: n, linkText: link.text.slice(0, 80), foundOnEvidenceId: e.id });
    }
  }
  return out;
}

export interface FollowUpDecision {
  accepted: { candidateId: string; url: string; checkId: string; role: PageSelection['role']; reason: string }[];
  refused: { candidateId: string; why: string }[];
}

/** Code-side validation of the planner's proposal: known candidate, known check, no duplicates, capped. */
export function validateFollowUp(raw: unknown, candidates: FollowUpCandidate[], m: ManifestContent, maxPages: number): FollowUpDecision {
  const decision: FollowUpDecision = { accepted: [], refused: [] };
  const parsed = PlannerOutputSchema.safeParse(raw);
  if (!parsed.success) {
    decision.refused.push({ candidateId: '*', why: 'planner output failed schema validation' });
    return decision;
  }
  const byId = new Map(candidates.map((c) => [c.candidateId, c]));
  const checks = new Set(m.checks.map((c) => c.id));
  for (const r of parsed.data.requests) {
    const c = byId.get(r.candidateId);
    if (!c) decision.refused.push({ candidateId: r.candidateId.slice(0, 20), why: 'not a candidate link from collected pages' });
    else if (!checks.has(r.checkId)) decision.refused.push({ candidateId: r.candidateId, why: `check ${r.checkId.slice(0, 60)} is not in the manifest` });
    else if (decision.accepted.some((a) => a.candidateId === r.candidateId)) decision.refused.push({ candidateId: r.candidateId, why: 'duplicate request' });
    else if (decision.accepted.length >= maxPages) decision.refused.push({ candidateId: r.candidateId, why: `over the follow-up limit of ${maxPages}` });
    else decision.accepted.push({ candidateId: r.candidateId, url: c.url, checkId: r.checkId, role: r.role, reason: r.reason });
  }
  return decision;
}

export type FollowUpResult = { status: 'done' | 'yield'; collection: CollectionOutcome | null; modelUsage: { requests: number; inTok: number; outTok: number; cost: number; estimated: boolean } };

/**
 * One bounded round of follow-up research, run before analysis. The model may
 * propose pages; code validates them against links it extracted itself, caps
 * the count from the frozen manifest, and collects through the same adapters,
 * policy, and spend guard as the main collection. There is no second round.
 * Budget refusal or an unusable proposal simply means no follow-up.
 */
export async function runFollowUp(params: {
  deps: PipelineDeps;
  adapters: RunAdapters;
  assessmentId: string;
  workspaceId: string;
  manifest: ManifestContent;
  manifestCreatedAt: string;
  evidence: EvidenceRecord[];
  canary: string;
  spend: SpendGuard;
  control: RunControl;
}): Promise<FollowUpResult> {
  const { deps, adapters, assessmentId, manifest: m, canary, spend, control } = params;
  const usage = { requests: 0, inTok: 0, outTok: 0, cost: 0, estimated: false };
  const maxPages = Math.min(m.followUp?.maxPages ?? 0, 2);
  if (maxPages <= 0) return { status: 'done', collection: null, modelUsage: usage };
  const candidates = followUpCandidates(params.evidence, m);
  if (candidates.length === 0) return { status: 'done', collection: null, modelUsage: usage };

  const input = {
    schemaVersion: 'planner-input.v1',
    journey: m.journey,
    objective: m.objective,
    target: { businessId: m.target.businessId, name: m.target.name, domain: m.target.domain },
    checks: m.checks.map((c) => ({ id: c.id, question: c.question, criticality: c.criticality })),
    collectedPages: params.evidence
      .filter((e) => e.subjectRole === 'target' && e.sourceType === 'website_page' && !e.key.startsWith(FOLLOW_UP_KEY_PREFIX))
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((e) => ({ evidenceId: e.id, url: e.requestedUrl, pageRole: e.data.pageRole ?? null, status: e.status, title: (e.data.title ?? '').slice(0, 120) })),
    candidates: candidates.map((c) => ({ candidateId: c.candidateId, path: new URL(c.url).pathname.slice(0, 200), linkText: c.linkText })),
    maxRequests: maxPages,
  };
  const system = plannerInstructions(canary);
  const request = ModelRequestSchema.parse({ role: 'planner', attempt: 1, system, input, responseFormat: 'json', maxOutputTokens: 2000 });
  const client = runtimeModelClient({ deps, assessmentId, client: adapters.model, canary, spend, control });
  let text: string;
  try {
    const res = await client.complete(request, { outputSchema: outputSchemaFor('planner') });
    text = res.stopReason === 'refusal' || res.stopReason === 'max_tokens' ? '' : res.text;
    if (!res.replayed) {
      usage.requests = 1;
      usage.inTok = res.usage.inputTokens;
      usage.outTok = res.usage.outputTokens;
      usage.cost = res.costUsd ?? 0;
      usage.estimated = res.usage.estimated;
      await deps.store.insertModelCall(assessmentId, {
        role: 'planner',
        attempt: 1,
        modelId: res.modelId,
        requestHash: hashCanonical({ role: 'planner', attempt: 1, system: sha256Hex(system), input }),
        responseText: res.text.slice(0, 50_000).split(canary).join(MARKER_REDACTION),
        parseOk: true,
        issues: [],
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        estimated: res.usage.estimated,
        stopReason: res.stopReason ?? null,
        costUsd: res.costUsd ?? 0,
      });
    }
  } catch (err) {
    if (err instanceof YieldRequested) return { status: 'yield', collection: null, modelUsage: usage };
    if (err instanceof GiError && err.code === 'CANCELLED') return { status: 'yield', collection: null, modelUsage: usage };
    if (err instanceof GiError && (err.code === 'BUDGET_EXCEEDED' || err.code === 'PRICE_UNKNOWN')) {
      await audit(params, { skipped: `follow-up research not run: ${err.message}` });
      return { status: 'done', collection: null, modelUsage: usage };
    }
    throw err;
  }
  let raw: unknown = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = null;
  }
  const decision = validateFollowUp(raw, candidates, m, maxPages);
  if (usage.requests > 0) await audit(params, { accepted: decision.accepted, refused: decision.refused });
  if (decision.accepted.length === 0) return { status: 'done', collection: null, modelUsage: usage };

  const pages: PageSelection[] = decision.accepted.map((a, i) => ({ key: `follow${i + 1}`, url: a.url, role: a.role }));
  const collection = await collectEvidence({ deps, adapters, assessmentId, manifest: m, manifestCreatedAt: params.manifestCreatedAt, listing: null, spend, control, followUpPages: pages });
  if (collection.cancelled || collection.yielded) return { status: 'yield', collection, modelUsage: usage };
  return { status: 'done', collection, modelUsage: usage };
}

async function audit(p: { deps: PipelineDeps; workspaceId: string; assessmentId: string }, detail: unknown): Promise<void> {
  await p.deps.store.audit({ workspaceId: p.workspaceId, userId: null, action: 'research.follow_up', target: p.assessmentId, detail });
}
