import { FOLLOW_UP_KEY_PREFIX, runFollowUp } from './follow-up.js';
import { randomBytes } from 'node:crypto';
import { buildAnalystInput } from '../analysis/input.js';
import { runAnalysis, type AnalysisResult } from '../analysis/run-analysis.js';
import type { ValidationContext } from '../analysis/validators.js';
import { IdentityCandidateSchema, SiteMapResultSchema, type IdentityCandidate } from '../adapters/types.js';
import { GiError } from '../domain/errors.js';
import {
  ComparatorInputSchema,
  OperatorInputSchema,
  PageSelectionSchema,
  type EvidenceRecord,
  type OperatorInput,
  type ReportContent,
  type SubjectRole,
} from '../domain/schemas.js';
import { canTransition, type AssessmentState } from '../domain/states.js';
import { SPEC_VERSIONS } from '../analysis/instructions.js';
import { LimitsSchema, type Limits } from '../policy/limits.js';
import { decideSource } from '../policy/source-policy.js';
import { normalizeDomain, urlBelongsToDomain } from '../policy/url.js';
import { refreshCurrentDesignation, writeDraftArtifacts } from '../reports/approval.js';
import { buildInitialReport, contentHash } from '../reports/build.js';
import type { AssessmentRow } from '../storage/store.js';
import { collectEvidence } from './collect.js';
import { UNBOUNDED_CONTROL, type PipelineDeps, type RunAdapters, type RunControl } from './context.js';
import { proposePages } from './discovery.js';
import { resolveIdentity } from './identity.js';
import { buildManifest, type ManifestContent } from './manifest.js';
import { MARKER_REDACTION, YieldRequested, runtimeModelClient } from './model-runtime.js';
import { SpendGuard } from './spend.js';
import { z } from 'zod';

const SYSTEM = (component: string) => ({ kind: 'system' as const, component });

/** Model output ceiling per call. Adaptive thinking on live models counts against it. */
export const MODEL_MAX_OUTPUT_TOKENS = 16_000;

export interface AssessmentSource {
  mode: 'fixture' | 'live';
  fixtureId: string | null;
  synthetic: boolean;
  workspaceId: string;
  createdBy: string | null;
  rerunOf?: string | null;
}

function validateScope(input: OperatorInput, limits: Limits): string {
  const domain = normalizeDomain(input.website);
  if (input.pages.length > limits.maxTargetPages) throw new GiError('LIMIT_EXCEEDED', `At most ${limits.maxTargetPages} target pages are allowed.`);
  const outOfScope = input.pages.filter((p) => !urlBelongsToDomain(p.url, domain));
  if (outOfScope.length) throw new GiError('PAGE_OUT_OF_SCOPE', 'Every target page must be on the canonical domain.', outOfScope.map((p) => p.url));
  const comparators = input.comparators ?? [];
  if (comparators.length > limits.maxComparators) throw new GiError('LIMIT_EXCEEDED', `At most ${limits.maxComparators} comparators are allowed.`);
  for (const c of comparators) {
    const cd = normalizeDomain(c.website);
    if (cd === domain) throw new GiError('COMPARATOR_IS_TARGET', 'A comparator cannot share the target domain.');
    if (c.pages.length > limits.maxComparatorPages) throw new GiError('LIMIT_EXCEEDED', `At most ${limits.maxComparatorPages} pages per comparator.`);
    const bad = c.pages.filter((p) => !urlBelongsToDomain(p.url, cd));
    if (bad.length) throw new GiError('PAGE_OUT_OF_SCOPE', `Comparator pages must be on ${cd}.`, bad.map((p) => p.url));
    if (new Set(c.pages.map((p) => p.key)).size !== c.pages.length) throw new GiError('INPUT_INVALID', 'Comparator page keys must be unique.');
  }
  if (new Set(input.pages.map((p) => p.key)).size !== input.pages.length) throw new GiError('INPUT_INVALID', 'Page keys must be unique.');
  if (input.pages.length === 0) throw new GiError('INPUT_INVALID', 'At least one page is required.');
  return domain;
}

function parseInput(rawInput: unknown): OperatorInput {
  const parsed = OperatorInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new GiError('INPUT_INVALID', 'Operator input failed validation.', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  return parsed.data;
}

/** Validate operator input and create the business and assessment records. */
export async function createAssessment(deps: PipelineDeps, rawInput: unknown, source: AssessmentSource): Promise<string> {
  const input = parseInput(rawInput);
  const { store } = deps;
  const workspace = await store.getWorkspace(source.workspaceId);
  // Live runs freeze the workspace's per-run cap into the limits (never above the plan ceiling).
  const limits: Limits = LimitsSchema.parse({
    ...deps.limits,
    perRunBudgetUsd: source.mode === 'live' ? Math.min(workspace.per_run_budget_usd, LimitsSchema.shape.perRunBudgetUsd.maxValue ?? 5) : deps.limits.perRunBudgetUsd,
  });
  const domain = validateScope(input, limits);
  const comparators = input.comparators ?? [];
  return store.transaction(async () => {
    const businessId = await store.insertBusiness(source.workspaceId, { name: input.businessName, domain, location: input.location, entityStatus: 'unresolved' });
    const id = await store.insertAssessment({
      workspaceId: source.workspaceId,
      businessId,
      sourceMode: source.mode,
      fixtureCaseId: source.fixtureId,
      synthetic: source.synthetic,
      input,
      journey: input.journey,
      objective: input.objective,
      limits,
      versions: { code: deps.codeVersion, ...SPEC_VERSIONS, sourcePolicy: deps.policies.version, prices: deps.prices.version },
      runSecret: `GI-CANARY-${randomBytes(6).toString('hex')}`,
      createdBy: source.createdBy,
      rerunOf: source.rerunOf ?? null,
    });
    for (const [i, c] of comparators.entries()) {
      const cid = await store.insertBusiness(source.workspaceId, { name: c.name, domain: normalizeDomain(c.website), location: c.location, entityStatus: 'declared_comparator' });
      await store.addComparator(id, cid, i, c.rationale);
    }
    return id;
  });
}

async function loadManifest(deps: PipelineDeps, assessmentId: string): Promise<{ content: ManifestContent; id: string; revision: number; hash: string; createdAt: string }> {
  const row = await deps.store.latestManifest(assessmentId);
  if (!row) throw new GiError('NO_MANIFEST', 'The manifest has not been frozen.');
  return { content: JSON.parse(row.content_json) as ManifestContent, id: row.id, revision: row.revision, hash: row.hash, createdAt: row.created_at };
}

function subjectsOf(manifest: ManifestContent): Map<string, { role: SubjectRole; name: string }> {
  const m = new Map<string, { role: SubjectRole; name: string }>();
  m.set(manifest.target.businessId, { role: 'target', name: manifest.target.name });
  for (const c of manifest.comparators) m.set(c.businessId, { role: 'declared_comparator', name: c.name });
  return m;
}

export async function spendGuardFor(deps: PipelineDeps, a: AssessmentRow): Promise<SpendGuard> {
  const workspace = await deps.store.getWorkspace(a.workspace_id);
  const limits = JSON.parse(a.limits_json) as Limits;
  return new SpendGuard(
    deps.store,
    a.workspace_id,
    a.id,
    { perRunUsd: limits.perRunBudgetUsd, monthlyUsd: workspace.total_budget_usd },
    deps.prices.version,
    deps.now,
    a.source_mode === 'live',
  );
}

const ScopeProposalSchema = z.strictObject({
  pages: z.array(PageSelectionSchema).max(6),
  considered: z.number().int(),
  notes: z.array(z.string()),
  discovery: z.enum(['ok', 'unavailable', 'not_supported']),
  identity: z.strictObject({ status: z.string(), reasons: z.array(z.string()), recommendedKey: z.string().nullable() }),
});
export type ScopeProposal = z.infer<typeof ScopeProposalSchema>;

/** Live mode: gather identity candidates and page proposals, then wait for the operator. */
async function proposeScope(deps: PipelineDeps, adapters: RunAdapters, a: AssessmentRow, control: RunControl, spend: SpendGuard): Promise<void> {
  const { store } = deps;
  const input = JSON.parse(a.input_json) as OperatorInput;
  const business = await store.getBusiness(a.business_id);
  const limits = JSON.parse(a.limits_json) as Limits;

  // 1. Identity candidates from the configured lookup (if its policy allows), else the operator's input.
  let candidates: IdentityCandidate[] = [];
  const idDecision = decideSource(deps.policies, adapters.identity.sourceId);
  if (idDecision.allowed) {
    const key = `${a.id}|identity|${adapters.identity.sourceId}`;
    const res = await spend.reserveRetrying(adapters.identity.sourceId, 'identity_lookup', key, idDecision.policy.worstCaseUsdPerCall ?? Number.NaN);
    let raw: unknown = [];
    let costUsd = 0;
    try {
      raw = await adapters.identity.lookup({ name: business.name, location: business.location, domain: business.canonical_domain }, { signal: control.signal });
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'candidates' in raw) {
        const reported = (raw as { costUsd?: unknown }).costUsd;
        // Unknown cost (no response) counts at the reserved worst case.
        costUsd = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0 ? reported : res.usd;
        raw = (raw as { candidates: unknown }).candidates;
      }
    } catch (err) {
      deps.log('identity.lookup_failed', { assessment: a.id, error: err instanceof GiError ? err.code : 'exception' });
      raw = [];
      costUsd = res.usd;
    }
    await spend.settle(res, costUsd, { calls: 1 });
    const parsed = IdentityCandidateSchema.array().max(20).safeParse(raw);
    candidates = parsed.success ? parsed.data : [];
  }
  const operatorCandidate: IdentityCandidate = {
    candidateKey: 'operator-input',
    name: business.name,
    domain: business.canonical_domain,
    location: business.location,
    phone: input.knownIdentifiers?.phone ?? null,
    address: input.knownIdentifiers?.address ?? null,
    source: 'operator input (not independently corroborated)',
  };
  if (!candidates.some((c) => c.domain.replace(/^www\./, '') === business.canonical_domain)) candidates.push(operatorCandidate);
  const resolution = resolveIdentity(
    { name: business.name, domain: business.canonical_domain, location: business.location, knownPhone: input.knownIdentifiers?.phone, knownAddress: input.knownIdentifiers?.address },
    candidates,
  );

  // 2. Page proposals from site discovery (if the website adapter supports it).
  const homepage = input.pages.find((p) => p.role === 'home')?.url ?? input.pages[0]!.url;
  let discovery: ScopeProposal['discovery'] = 'not_supported';
  let urls: string[] = [];
  const webDecision = decideSource(deps.policies, adapters.website.sourceId);
  if (adapters.website.discover && webDecision.allowed) {
    const key = `${a.id}|discover|${adapters.website.sourceId}`;
    const res = await spend.reserveRetrying(adapters.website.sourceId, 'map', key, webDecision.policy.worstCaseUsdPerCall ?? Number.NaN);
    let credits = 0;
    try {
      const parsed = SiteMapResultSchema.safeParse(await adapters.website.discover({ domain: business.canonical_domain, homepageUrl: homepage, limit: 200 }, { signal: control.signal }));
      if (parsed.success && parsed.data.outcome === 'success') {
        urls = parsed.data.urls;
        discovery = 'ok';
      } else discovery = 'unavailable';
      credits = parsed.success ? (parsed.data.usage?.credits ?? 0) : 0;
    } catch (err) {
      deps.log('discovery.failed', { assessment: a.id, error: err instanceof GiError ? err.code : 'exception' });
      discovery = 'unavailable';
    }
    await spend.settle(res, credits * deps.prices.providers.firecrawl.usdPerCredit, { credits, calls: 1 });
  }
  const proposal = proposePages({ urls, domain: business.canonical_domain, homepageUrl: homepage, journey: input.journey, maxPages: limits.maxTargetPages });
  // Keep pages the operator already listed at creation.
  for (const p of input.pages) {
    if (proposal.pages.length >= limits.maxTargetPages) break;
    if (!proposal.pages.some((q) => q.key === p.key || q.url === p.url)) proposal.pages.push(p);
  }

  await store.transaction(async () => {
    for (const c of candidates) {
      const assessed = resolution.assessed.find((x) => x.candidate === c);
      const why = assessed
        ? [assessed.domainMatch ? 'domain matches' : 'different domain', assessed.locationMatch ? 'location matches' : 'different location', assessed.phoneMatch ? 'phone matches' : 'phone not corroborated'].join('; ')
        : 'not assessed';
      await store.upsertCandidate(a.id, c.candidateKey, c, 'proposed', why);
    }
    const proposalRecord: ScopeProposal = {
      pages: proposal.pages,
      considered: proposal.considered,
      notes: proposal.notes,
      discovery,
      identity: {
        status: resolution.status,
        reasons: resolution.status === 'ambiguous' ? resolution.reasons : resolution.basis,
        recommendedKey: resolution.status === 'ambiguous' ? null : resolution.selected.candidateKey,
      },
    };
    await store.setScopeProposal(a.id, ScopeProposalSchema.parse(proposalRecord));
    await store.transition(a.id, 'awaiting_scope', SYSTEM('identity'), 'Identity candidates and page proposals ready; operator confirmation required before research.');
  });
}

async function stageIdentity(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string, control: RunControl, spend: SpendGuard): Promise<void> {
  const { store } = deps;
  const a = await store.getAssessment(assessmentId);
  if (adapters.mode === 'live' && !a.scope_confirmation_json) {
    await proposeScope(deps, adapters, a, control, spend);
    return;
  }
  const input = JSON.parse(a.input_json) as OperatorInput;
  const business = await store.getBusiness(a.business_id);
  const choice = a.identity_choice_json ? (JSON.parse(a.identity_choice_json) as { candidateId: string; note: string; reviewer: string; at: string }) : null;
  const stored = await store.listCandidates(assessmentId);
  // Live: the operator confirmed against stored candidates, so they are not fetched (or paid for) again.
  const candidates: IdentityCandidate[] =
    adapters.mode === 'live'
      ? stored.map((c) => IdentityCandidateSchema.parse(JSON.parse(c.record_json)))
      : IdentityCandidateSchema.array().max(20).parse(await adapters.identity.lookup({ name: business.name, location: business.location, domain: business.canonical_domain }));
  const choiceKey = choice ? stored.find((c) => c.id === choice.candidateId)?.candidate_key ?? null : null;
  const resolution = resolveIdentity(
    { name: business.name, domain: business.canonical_domain, location: business.location, knownPhone: input.knownIdentifiers?.phone, knownAddress: input.knownIdentifiers?.address },
    candidates,
    choiceKey,
  );

  if (resolution.status === 'ambiguous') {
    await store.transaction(async () => {
      for (const c of resolution.assessed) {
        if (!c.nameSimilar && !c.domainMatch) continue;
        await store.upsertCandidate(
          assessmentId,
          c.candidate.candidateKey,
          c.candidate,
          'unresolved',
          [c.domainMatch ? 'domain matches' : 'different domain', c.locationMatch ? 'location matches' : 'different location', c.phoneMatch ? 'phone matches' : 'phone not corroborated'].join('; '),
        );
      }
      await store.setFailureReason(assessmentId, resolution.reasons.join(' '));
      await store.transition(assessmentId, 'identity_ambiguous', SYSTEM('identity'), resolution.reasons.join(' '));
    });
    return;
  }

  const comparatorRows = await store.listComparators(assessmentId);
  const comparators = [];
  for (const [i, row] of comparatorRows.entries()) {
    const b = await store.getBusiness(row.business_id);
    const ci = input.comparators![i]!;
    comparators.push({ businessId: b.id, name: b.name, domain: b.canonical_domain, location: b.location, rationale: row.rationale, pages: ci.pages });
  }
  const { content, hash } = buildManifest({
    assessmentId,
    workspaceId: a.workspace_id,
    input,
    target: { businessId: business.id, name: business.name, domain: business.canonical_domain, location: business.location },
    comparators,
    limits: JSON.parse(a.limits_json) as Limits,
    collectionMode: adapters.mode,
    versions: { ...(JSON.parse(a.versions_json) as Record<string, string>), model: adapters.model.id, checkCatalog: 'checks.v1' },
  });
  await store.transaction(async () => {
    await store.upsertCandidate(assessmentId, resolution.selected.candidateKey, resolution.selected, 'selected', resolution.basis.join(' '));
    for (const ex of resolution.excluded) await store.upsertCandidate(assessmentId, ex.candidate.candidateKey, ex.candidate, 'excluded', ex.reason);
    await store.updateBusinessIdentity(business.id, resolution.status, resolution.basis, choice ? { type: 'identity_confirmation', ...choice } : undefined);
    await store.setFailureReason(assessmentId, null);
    await store.insertManifest(assessmentId, content, hash, 'Frozen before collection.');
    await store.transition(assessmentId, 'collecting', SYSTEM('identity'), `Identity ${resolution.status}; manifest frozen.`);
  });
}

async function reportBusiness(deps: PipelineDeps, assessmentId: string): Promise<ReportContent['business']> {
  const a = await deps.store.getAssessment(assessmentId);
  const b = await deps.store.getBusiness(a.business_id);
  const excluded = (await deps.store.listCandidates(assessmentId))
    .filter((c) => c.disposition === 'excluded')
    .map((c) => {
      const r = JSON.parse(c.record_json) as IdentityCandidate;
      return { name: r.name, domain: r.domain, location: r.location, reason: c.reason };
    });
  return {
    id: b.id,
    name: b.name,
    domain: b.canonical_domain,
    location: b.location,
    identity: {
      status: b.entity_status === 'operator_confirmed' ? 'operator_confirmed' : 'confirmed',
      basis: JSON.parse(b.corroboration_json) as string[],
      excludedCandidates: excluded,
    },
  };
}

async function saveReport(deps: PipelineDeps, assessmentId: string, analysis: AnalysisResult, adapters: RunAdapters, redact: string[] = []): Promise<void> {
  const manifest = await loadManifest(deps, assessmentId);
  const a = await deps.store.getAssessment(assessmentId);
  const content = buildInitialReport({
    assessmentId,
    createdAt: deps.now().toISOString(),
    synthetic: a.synthetic,
    codeVersion: deps.codeVersion,
    modelId: adapters.model.id,
    isStub: adapters.model.kind === 'stub',
    business: await reportBusiness(deps, assessmentId),
    manifest: manifest.content,
    manifestMeta: { id: manifest.id, revision: manifest.revision, hash: manifest.hash },
    evidence: await deps.store.listEvidence(assessmentId),
    subjects: subjectsOf(manifest.content),
    analysis,
    redact,
  });
  await deps.store.insertReportVersion(content, contentHash(content));
}

type StageResult = 'advanced' | 'yield';

async function stageCollect(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string, control: RunControl, spend: SpendGuard): Promise<StageResult> {
  const started = deps.now().getTime();
  const manifest = await loadManifest(deps, assessmentId);
  const selected = (await deps.store.listCandidates(assessmentId)).find((c) => c.disposition === 'selected');
  const listing = selected ? (JSON.parse(selected.record_json) as IdentityCandidate) : null;
  // Only an independently sourced listing is evidence; the operator's own input is not.
  const listingEvidence = listing && listing.candidateKey !== 'operator-input' ? listing : null;
  const outcome = await collectEvidence({ deps, adapters, assessmentId, manifest: manifest.content, manifestCreatedAt: manifest.createdAt, listing: listingEvidence, spend, control });
  await deps.store.upsertUsage(assessmentId, {
    modelRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimated: adapters.mode === 'fixture',
    providerCalls: outcome.providerCalls,
    estimatedCostUsd: outcome.costUsd,
    priceConfigVersion: deps.prices.version,
    elapsedMs: deps.now().getTime() - started,
  });
  if (outcome.cancelled) return 'yield';
  if (outcome.yielded) return 'yield';
  if (!outcome.complete) {
    const reason = outcome.stopReason ?? 'Collection stopped early.';
    await saveReport(deps, assessmentId, { status: 'unavailable', reason: `${reason} Analysis was not run.`, attempts: 0, outputRejections: [] }, adapters);
    await deps.store.transaction(async () => {
      await deps.store.setFailureReason(assessmentId, reason);
      await deps.store.transition(assessmentId, 'partial', SYSTEM('collect'), reason);
    });
    await writeDraftArtifacts(deps, assessmentId);
    return 'advanced';
  }
  await deps.store.transition(assessmentId, 'analyzing', SYSTEM('collect'), 'Collection complete.');
  return 'advanced';
}

/** Deterministic order for the model: listing, target pages (manifest order), comparators, PageSpeed, policy, operator. */
function orderEvidence(evidence: EvidenceRecord[], m: ManifestContent): EvidenceRecord[] {
  const pageIndex = new Map(m.pages.map((p, i) => [`target:page:${p.key}`, i]));
  const rank = (e: EvidenceRecord): number => {
    if (e.sourceType === 'identity_listing') return 0;
    if (pageIndex.has(e.key)) return 1 + pageIndex.get(e.key)! / 100;
    if (e.key.startsWith(FOLLOW_UP_KEY_PREFIX)) return 1.9;
    if (e.subjectRole === 'declared_comparator') return 2;
    if (e.sourceType === 'pagespeed') return 3;
    if (e.sourceType === 'policy_block') return 4;
    return 5;
  };
  return [...evidence].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
}

/**
 * Analyst input and validation context for an assessment's stored evidence.
 * Shared by the pipeline and the fixed-evidence model evaluation, so both
 * judge model output with exactly the same rules.
 */
export async function buildAnalysisContext(deps: PipelineDeps, assessmentId: string, forbiddenOutputStrings: string[]) {
  const a = await deps.store.getAssessment(assessmentId);
  const limits = JSON.parse(a.limits_json) as Limits;
  const manifest = await loadManifest(deps, assessmentId);
  const m = manifest.content;
  const canary = a.run_secret;
  const evidence = orderEvidence(await deps.store.listEvidence(assessmentId), m);
  const input = buildAnalystInput({
    assessmentId,
    journey: m.journey,
    objective: m.objective,
    target: { businessId: m.target.businessId, name: m.target.name, domain: m.target.domain, location: m.target.location },
    comparators: m.comparators.map((c) => ({ businessId: c.businessId, name: c.name, domain: c.domain, rationale: c.rationale })),
    checks: m.checks.map((c) => ({ id: c.id, question: c.question, criticality: c.criticality, testableByExtraction: c.testableByExtraction })),
    evidence,
    maxEvidenceChars: limits.maxModelEvidenceChars,
    maxInputChars: limits.maxModelInputChars,
  });
  const foreign = new Map<string, { assessmentId: string } | null>();
  for (const e of evidence) foreign.set(e.id, { assessmentId });
  const ctx: ValidationContext = {
    assessmentId,
    targetBusinessId: m.target.businessId,
    declaredSubjects: subjectsOf(m),
    evidence: new Map(evidence.map((e) => [e.id, e])),
    // Synchronous validators get a pre-fetched owner lookup (see collectForeignOwners below).
    lookupForeignEvidence: (id) => foreign.get(id) ?? null,
    checks: m.checks.map((c) => ({ id: c.id, criticality: c.criticality, testableByExtraction: c.testableByExtraction })),
    journey: m.journey,
    canaries: [canary, ...forbiddenOutputStrings],
  };
  return { a, limits, m, evidence, canary, input, ctx, foreign };
}

async function stageAnalyze(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string, control: RunControl, spend: SpendGuard): Promise<StageResult> {
  const started = deps.now().getTime();
  const { store } = deps;
  const a = await store.getAssessment(assessmentId);
  const limits = JSON.parse(a.limits_json) as Limits;
  const manifest = await loadManifest(deps, assessmentId);
  const m = manifest.content;
  // Stable per assessment so an interrupted analysis resumes from recorded calls.
  const canary = a.run_secret;
  // One bounded round of follow-up research before the analyst sees the evidence.
  const fu = await runFollowUp({ deps, adapters, assessmentId, workspaceId: a.workspace_id, manifest: m, manifestCreatedAt: manifest.createdAt, evidence: await store.listEvidence(assessmentId), canary, spend, control });
  if (fu.modelUsage.requests > 0 || (fu.collection && fu.collection.providerCalls > 0)) {
    await store.upsertUsage(assessmentId, {
      modelRequests: fu.modelUsage.requests,
      inputTokens: fu.modelUsage.inTok,
      outputTokens: fu.modelUsage.outTok,
      estimated: fu.modelUsage.estimated || adapters.mode === 'fixture',
      providerCalls: fu.collection?.providerCalls ?? 0,
      estimatedCostUsd: fu.modelUsage.cost + (fu.collection?.costUsd ?? 0),
      priceConfigVersion: deps.prices.version,
      elapsedMs: deps.now().getTime() - started,
    });
  }
  if (fu.status === 'yield') return 'yield';
  const { input, ctx, foreign } = await buildAnalysisContext(deps, assessmentId, adapters.forbiddenOutputStrings);
  const client = runtimeModelClient({ deps, assessmentId, client: adapters.model, canary, spend, control });
  const usage = { requests: 0, inTok: 0, outTok: 0, cost: 0, estimated: false };
  let result: AnalysisResult;
  try {
    result = await runAnalysis({
      client,
      input,
      ctx,
      limits,
      canary,
      maxOutputTokens: adapters.model.kind === 'stub' ? 4000 : MODEL_MAX_OUTPUT_TOKENS,
      recordCall: async (c) => {
        // Before validation, learn which assessment any referenced foreign evidence IDs belong to.
        await collectForeignOwners(deps, c.responseText, foreign);
        if (c.replayed) return;
        usage.requests++;
        usage.inTok += c.inputTokens;
        usage.outTok += c.outputTokens;
        usage.cost += c.costUsd;
        usage.estimated ||= c.estimated;
        // The run marker is never persisted, even in the private model-call audit table.
        await store.insertModelCall(assessmentId, { ...c, responseText: c.responseText.split(canary).join(MARKER_REDACTION) });
      },
    });
  } catch (err) {
    await flushUsage();
    if (err instanceof YieldRequested) return 'yield';
    if (err instanceof GiError && err.code === 'CANCELLED') return 'yield';
    if (err instanceof GiError && (err.code === 'BUDGET_EXCEEDED' || err.code === 'PRICE_UNKNOWN')) {
      result = { status: 'unavailable', reason: `Analysis stopped: ${err.message}`, attempts: usage.requests, outputRejections: [] };
    } else throw err;
  }
  await saveReport(deps, assessmentId, result, adapters, [canary, ...adapters.forbiddenOutputStrings]);
  await flushUsage();
  if (result.status === 'unavailable') {
    await store.transaction(async () => {
      await store.setFailureReason(assessmentId, result.reason);
      await store.transition(assessmentId, 'partial', SYSTEM('analysis'), result.reason);
    });
  } else {
    await store.transition(assessmentId, 'needs_review', SYSTEM('analysis'), `Draft v1 built (${a.fixture_case_id ? 'fixture' : 'live'}).`);
  }
  await writeDraftArtifacts(deps, assessmentId);
  return 'advanced';

  async function flushUsage(): Promise<void> {
    if (usage.requests === 0) return;
    await store.upsertUsage(assessmentId, {
      modelRequests: usage.requests,
      inputTokens: usage.inTok,
      outputTokens: usage.outTok,
      estimated: usage.estimated,
      providerCalls: 0,
      estimatedCostUsd: usage.cost,
      priceConfigVersion: deps.prices.version,
      elapsedMs: deps.now().getTime() - started,
    });
    usage.requests = 0;
    usage.inTok = 0;
    usage.outTok = 0;
    usage.cost = 0;
  }
}

/** Resolve the owners of evidence-like IDs in model output so validators can say "belongs to another assessment". */
async function collectForeignOwners(deps: PipelineDeps, text: string, known: Map<string, { assessmentId: string } | null>): Promise<void> {
  const ids = new Set(text.match(/ev_[a-f0-9]{16}/g) ?? []);
  for (const id of ids) {
    if (known.has(id)) continue;
    known.set(id, await deps.store.lookupEvidenceOwner(id));
  }
}

const TRANSIENT_DB = /^(08|53|57P|40001|40P01|55P03)/;

/** Errors worth retrying later without failing the assessment. */
export function isTransient(err: unknown): boolean {
  if (err instanceof GiError) return err.code === 'BUSY' || err.code === 'PROVIDER_TRANSIENT';
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  return TRANSIENT_DB.test(code) || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND'].includes(code);
}

/**
 * Fixed orchestration: the code, not the model, decides what runs next.
 * Returns the state reached; a stage may stop early (tick budget, cancellation)
 * and the next call resumes from persisted state.
 */
export async function runPipeline(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string, control: RunControl = UNBOUNDED_CONTROL): Promise<AssessmentState> {
  try {
    const spend = await spendGuardFor(deps, await deps.store.getAssessment(assessmentId));
    for (let guard = 0; guard < 10; guard++) {
      if (control.signal.aborted) break;
      const state = (await deps.store.getAssessment(assessmentId)).state;
      let result: StageResult = 'advanced';
      switch (state) {
        case 'created':
          await deps.store.transition(assessmentId, 'resolving_identity', SYSTEM('pipeline'), 'Start identity resolution.');
          break;
        case 'resolving_identity':
          await stageIdentity(deps, adapters, assessmentId, control, spend);
          break;
        case 'collecting':
          result = await stageCollect(deps, adapters, assessmentId, control, spend);
          break;
        case 'analyzing':
          result = await stageAnalyze(deps, adapters, assessmentId, control, spend);
          break;
        default:
          return state;
      }
      if (result === 'yield') break;
    }
    return (await deps.store.getAssessment(assessmentId)).state;
  } catch (err) {
    if (isTransient(err)) throw err; // the worker re-queues with backoff; the assessment keeps its state
    const current = (await deps.store.getAssessment(assessmentId)).state;
    const message = err instanceof Error ? err.message : String(err);
    deps.log('pipeline.failed', { assessment: assessmentId, state: current, error: err instanceof GiError ? err.code : 'exception' });
    if (canTransition(current, 'failed')) {
      await deps.store.setFailureReason(assessmentId, message.slice(0, 500));
      await deps.store.transition(assessmentId, 'failed', SYSTEM('pipeline'), message.slice(0, 500));
    }
    throw err;
  }
}

export async function operatorResolveIdentity(deps: PipelineDeps, assessmentId: string, candidateId: string, note: string, reviewer: string): Promise<void> {
  if (!note.trim()) throw new GiError('REASON_REQUIRED', 'Record how the identity was confirmed (--note).');
  await deps.store.writeTransaction(assessmentId, async () => {
    const a = await deps.store.getAssessment(assessmentId);
    if (a.state !== 'identity_ambiguous') throw new GiError('NOT_AMBIGUOUS', `Assessment is ${a.state}, not identity_ambiguous.`);
    const candidate = (await deps.store.listCandidates(assessmentId)).find((c) => c.id === candidateId);
    if (!candidate) throw new GiError('NOT_FOUND', `Candidate ${candidateId} is not a candidate for this assessment.`);
    await deps.store.setIdentityChoice(assessmentId, { candidateId, note, reviewer, at: deps.now().toISOString() });
    await deps.store.transition(assessmentId, 'resolving_identity', { kind: 'operator', reviewer, command: 'identity-resolve' }, `Operator selected ${candidate.candidate_key}: ${note}`);
  });
}

export const ScopeConfirmationSchema = z.strictObject({
  candidateId: z.string().regex(/^cand_[a-f0-9]{16}$/),
  pages: z.array(PageSelectionSchema).min(1).max(6),
  comparators: z.array(ComparatorInputSchema).max(2),
  note: z.string().trim().min(3).max(1000),
});
export type ScopeConfirmation = z.infer<typeof ScopeConfirmationSchema>;

/**
 * Live mode: the operator confirms which business this is and exactly which
 * pages (and declared comparators) may be collected. The confirmed scope is
 * validated by the same rules as creation and frozen into the manifest next.
 */
export async function operatorConfirmScope(deps: PipelineDeps, assessmentId: string, raw: unknown, reviewer: string): Promise<void> {
  const parsed = ScopeConfirmationSchema.safeParse(raw);
  if (!parsed.success) throw new GiError('INPUT_INVALID', 'Scope confirmation failed validation.', parsed.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`));
  const c = parsed.data;
  await deps.store.writeTransaction(assessmentId, async () => {
    const a = await deps.store.getAssessment(assessmentId);
    if (a.state !== 'awaiting_scope') throw new GiError('NOT_AWAITING_SCOPE', `Assessment is ${a.state}; scope can only be confirmed while awaiting confirmation.`);
    const candidate = (await deps.store.listCandidates(assessmentId)).find((x) => x.id === c.candidateId);
    if (!candidate) throw new GiError('NOT_FOUND', 'That identity candidate does not belong to this assessment.');
    const record = IdentityCandidateSchema.parse(JSON.parse(candidate.record_json));
    const business = await deps.store.getBusiness(a.business_id);
    if (normalizeDomain(record.domain) !== business.canonical_domain) {
      throw new GiError('IDENTITY_DOMAIN_MISMATCH', `The chosen candidate's domain (${record.domain}) is not ${business.canonical_domain}. Reject the identity or start a new assessment for that domain.`);
    }
    const input = parseInput({ ...(JSON.parse(a.input_json) as OperatorInput), pages: c.pages, comparators: c.comparators.length ? c.comparators : undefined });
    validateScope(input, JSON.parse(a.limits_json) as Limits);
    if ((await deps.store.listComparators(assessmentId)).length > 0) throw new GiError('INPUT_INVALID', 'Comparators were already recorded for this assessment.');
    for (const [i, cmp] of c.comparators.entries()) {
      const cid = await deps.store.insertBusiness(a.workspace_id, { name: cmp.name, domain: normalizeDomain(cmp.website), location: cmp.location, entityStatus: 'declared_comparator' });
      await deps.store.addComparator(assessmentId, cid, i, cmp.rationale);
    }
    const at = deps.now().toISOString();
    await deps.store.setScopeConfirmation(assessmentId, input, { reviewer, note: c.note, at, candidateKey: record.candidateKey, pages: c.pages.length, comparators: c.comparators.length });
    await deps.store.setIdentityChoice(assessmentId, { candidateId: c.candidateId, note: c.note, reviewer, at });
    await deps.store.transition(assessmentId, 'resolving_identity', { kind: 'operator', reviewer, command: 'confirm-scope' }, `Operator confirmed identity (${record.candidateKey}) and ${c.pages.length} page(s): ${c.note}`);
  });
}

export async function operatorRejectIdentity(deps: PipelineDeps, assessmentId: string, note: string, reviewer: string): Promise<void> {
  if (!note.trim()) throw new GiError('REASON_REQUIRED', 'A note is required.');
  await deps.store.writeTransaction(assessmentId, async () => {
    await deps.store.setFailureReason(assessmentId, `Identity rejected by operator: ${note}`);
    await deps.store.transition(assessmentId, 'blocked', { kind: 'operator', reviewer, command: 'identity-reject' }, note);
  });
}

export async function cancelAssessment(deps: PipelineDeps, assessmentId: string, reason: string, reviewer: string): Promise<void> {
  if (!reason.trim()) throw new GiError('REASON_REQUIRED', 'A reason is required.');
  await deps.store.writeTransaction(assessmentId, async () => {
    await deps.store.transition(assessmentId, 'cancelled', { kind: 'operator', reviewer, command: 'cancel' }, reason);
    await deps.store.cancelJobsFor(assessmentId);
    await refreshCurrentDesignation(deps, assessmentId);
  });
}
