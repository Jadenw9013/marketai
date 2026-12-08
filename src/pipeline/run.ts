import { randomBytes } from 'node:crypto';
import { buildAnalystInput } from '../analysis/input.js';
import { runAnalysis, type AnalysisResult } from '../analysis/run-analysis.js';
import type { ValidationContext } from '../analysis/validators.js';
import { IdentityCandidateSchema, type IdentityCandidate } from '../adapters/types.js';
import { GiError } from '../domain/errors.js';
import { DEFAULT_WORKSPACE_ID } from '../domain/ids.js';
import {
  OperatorInputSchema,
  type EvidenceRecord,
  type OperatorInput,
  type ReportContent,
  type SubjectRole,
} from '../domain/schemas.js';
import { canTransition, type AssessmentState } from '../domain/states.js';
import { SPEC_VERSIONS } from '../analysis/instructions.js';
import { normalizeDomain, urlBelongsToDomain } from '../policy/url.js';
import { refreshCurrentDesignation, writeDraftArtifacts } from '../reports/approval.js';
import { buildInitialReport, contentHash } from '../reports/build.js';
import { collectEvidence } from './collect.js';
import type { PipelineDeps, RunAdapters } from './context.js';
import { resolveIdentity } from './identity.js';
import { buildManifest, type ManifestContent } from './manifest.js';

const SYSTEM = (component: string) => ({ kind: 'system' as const, component });

/** Validate operator input and create the business and assessment records. */
export function createAssessment(
  deps: PipelineDeps,
  rawInput: unknown,
  source: { mode: 'fixture' | 'live'; fixtureId: string | null; synthetic: boolean },
): string {
  const parsed = OperatorInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new GiError('INPUT_INVALID', 'Operator input failed validation.', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  const input: OperatorInput = parsed.data;
  const { limits, store } = deps;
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
  }
  const keys = [...input.pages, ...comparators.flatMap((c) => c.pages)].map((p) => p.key);
  if (new Set(input.pages.map((p) => p.key)).size !== input.pages.length) throw new GiError('INPUT_INVALID', 'Page keys must be unique.');
  if (keys.length === 0) throw new GiError('INPUT_INVALID', 'At least one page is required.');

  return store.transaction(() => {
    const businessId = store.insertBusiness({ name: input.businessName, domain, location: input.location, entityStatus: 'unresolved' });
    const id = store.insertAssessment({
      businessId,
      sourceMode: source.mode,
      fixtureCaseId: source.fixtureId,
      synthetic: source.synthetic,
      input,
      journey: input.journey,
      objective: input.objective,
      limits,
      versions: { code: deps.codeVersion, ...SPEC_VERSIONS, sourcePolicy: deps.policies.version },
    });
    comparators.forEach((c, i) => {
      const cid = store.insertBusiness({ name: c.name, domain: normalizeDomain(c.website), location: c.location, entityStatus: 'declared_comparator' });
      store.addComparator(id, cid, i, c.rationale);
    });
    return id;
  });
}

function loadManifest(deps: PipelineDeps, assessmentId: string): { content: ManifestContent; id: string; revision: number; hash: string } {
  const row = deps.store.latestManifest(assessmentId);
  if (!row) throw new GiError('NO_MANIFEST', 'The manifest has not been frozen.');
  return { content: JSON.parse(row.content_json) as ManifestContent, id: row.id, revision: row.revision, hash: row.hash };
}

function subjectsOf(manifest: ManifestContent): Map<string, { role: SubjectRole; name: string }> {
  const m = new Map<string, { role: SubjectRole; name: string }>();
  m.set(manifest.target.businessId, { role: 'target', name: manifest.target.name });
  for (const c of manifest.comparators) m.set(c.businessId, { role: 'declared_comparator', name: c.name });
  return m;
}

async function stageIdentity(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string): Promise<void> {
  const { store } = deps;
  const a = store.getAssessment(assessmentId);
  const input = JSON.parse(a.input_json) as OperatorInput;
  const business = store.getBusiness(a.business_id);
  const candidates: IdentityCandidate[] = IdentityCandidateSchema.array().max(20).parse(
    await adapters.identity.lookup({ name: business.name, location: business.location, domain: business.canonical_domain }),
  );
  const choice = a.identity_choice_json ? (JSON.parse(a.identity_choice_json) as { candidateId: string; note: string; reviewer: string; at: string }) : null;
  const stored = store.listCandidates(assessmentId);
  const choiceKey = choice ? stored.find((c) => c.id === choice.candidateId)?.candidate_key ?? null : null;
  const resolution = resolveIdentity(
    {
      name: business.name,
      domain: business.canonical_domain,
      location: business.location,
      knownPhone: input.knownIdentifiers?.phone,
      knownAddress: input.knownIdentifiers?.address,
    },
    candidates,
    choiceKey,
  );

  if (resolution.status === 'ambiguous') {
    store.transaction(() => {
      for (const c of resolution.assessed) {
        if (!c.nameSimilar && !c.domainMatch) continue;
        store.upsertCandidate(assessmentId, c.candidate.candidateKey, c.candidate, 'unresolved',
          [c.domainMatch ? 'domain matches' : 'different domain', c.locationMatch ? 'location matches' : 'different location', c.phoneMatch ? 'phone matches' : 'phone not corroborated'].join('; '));
      }
      store.setFailureReason(assessmentId, resolution.reasons.join(' '));
      store.transition(assessmentId, 'identity_ambiguous', SYSTEM('identity'), resolution.reasons.join(' '));
    });
    return;
  }

  const comparatorRows = store.listComparators(assessmentId);
  const comparators = comparatorRows.map((row, i) => {
    const b = store.getBusiness(row.business_id);
    const ci = input.comparators![i]!;
    return { businessId: b.id, name: b.name, domain: b.canonical_domain, location: b.location, rationale: row.rationale, pages: ci.pages };
  });
  const { content, hash } = buildManifest({
    assessmentId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    input,
    target: { businessId: business.id, name: business.name, domain: business.canonical_domain, location: business.location },
    comparators,
    limits: deps.limits,
    collectionMode: adapters.mode,
    versions: { ...(JSON.parse(a.versions_json) as Record<string, string>), model: adapters.model.id, checkCatalog: 'checks.v1' },
  });
  store.transaction(() => {
    store.upsertCandidate(assessmentId, resolution.selected.candidateKey, resolution.selected, 'selected', resolution.basis.join(' '));
    for (const ex of resolution.excluded) store.upsertCandidate(assessmentId, ex.candidate.candidateKey, ex.candidate, 'excluded', ex.reason);
    store.updateBusinessIdentity(business.id, resolution.status, resolution.basis, choice ? { type: 'identity_confirmation', ...choice } : undefined);
    store.setFailureReason(assessmentId, null);
    store.insertManifest(assessmentId, content, hash, 'Frozen before collection.');
    store.transition(assessmentId, 'collecting', SYSTEM('identity'), `Identity ${resolution.status}; manifest frozen.`);
  });
}

function reportBusiness(deps: PipelineDeps, assessmentId: string): ReportContent['business'] {
  const a = deps.store.getAssessment(assessmentId);
  const b = deps.store.getBusiness(a.business_id);
  const excluded = deps.store
    .listCandidates(assessmentId)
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

function saveReport(deps: PipelineDeps, assessmentId: string, analysis: AnalysisResult, adapters: RunAdapters, redact: string[] = []): void {
  const manifest = loadManifest(deps, assessmentId);
  const a = deps.store.getAssessment(assessmentId);
  const content = buildInitialReport({
    assessmentId,
    createdAt: deps.now().toISOString(),
    synthetic: a.synthetic === 1,
    codeVersion: deps.codeVersion,
    modelId: adapters.model.id,
    isStub: adapters.model.kind === 'stub',
    business: reportBusiness(deps, assessmentId),
    manifest: manifest.content,
    manifestMeta: { id: manifest.id, revision: manifest.revision, hash: manifest.hash },
    evidence: deps.store.listEvidence(assessmentId),
    subjects: subjectsOf(manifest.content),
    analysis,
    redact,
  });
  deps.store.insertReportVersion(content, contentHash(content));
}

async function stageCollect(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string): Promise<void> {
  const started = deps.now().getTime();
  const manifest = loadManifest(deps, assessmentId);
  const selected = deps.store.listCandidates(assessmentId).find((c) => c.disposition === 'selected');
  const listing = selected ? (JSON.parse(selected.record_json) as IdentityCandidate) : null;
  const outcome = await collectEvidence({ deps, adapters, assessmentId, manifest: manifest.content, listing });
  deps.store.upsertUsage(assessmentId, {
    modelRequests: 0, inputTokens: 0, outputTokens: 0, estimated: true, providerCalls: outcome.providerCalls,
    estimatedCostUsd: outcome.costUsd, priceConfigVersion: deps.policies.version, elapsedMs: deps.now().getTime() - started,
  });
  if (!outcome.complete) {
    const reason = outcome.stopReason ?? 'Collection stopped early.';
    saveReport(deps, assessmentId, { status: 'unavailable', reason: `${reason} Analysis was not run.`, attempts: 0, outputRejections: [] }, adapters);
    deps.store.transaction(() => {
      deps.store.setFailureReason(assessmentId, reason);
      deps.store.transition(assessmentId, 'partial', SYSTEM('collect'), reason);
    });
    writeDraftArtifacts(deps, assessmentId);
    return;
  }
  deps.store.transition(assessmentId, 'analyzing', SYSTEM('collect'), 'Collection complete.');
}

/** Deterministic order for the model: listing, target pages (manifest order), comparators, PageSpeed, policy, operator. */
function orderEvidence(evidence: EvidenceRecord[], m: ManifestContent): EvidenceRecord[] {
  const pageIndex = new Map(m.pages.map((p, i) => [`target:page:${p.key}`, i]));
  const rank = (e: EvidenceRecord): number => {
    if (e.sourceType === 'identity_listing') return 0;
    if (pageIndex.has(e.key)) return 1 + pageIndex.get(e.key)! / 100;
    if (e.subjectRole === 'declared_comparator') return 2;
    if (e.sourceType === 'pagespeed') return 3;
    if (e.sourceType === 'policy_block') return 4;
    return 5;
  };
  return [...evidence].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
}

async function stageAnalyze(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string): Promise<void> {
  const started = deps.now().getTime();
  const { store, limits } = deps;
  const a = store.getAssessment(assessmentId);
  const manifest = loadManifest(deps, assessmentId);
  const m = manifest.content;
  const evidence = orderEvidence(store.listEvidence(assessmentId), m);
  const canary = `GI-CANARY-${randomBytes(6).toString('hex')}`;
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
  const ctx: ValidationContext = {
    assessmentId,
    targetBusinessId: m.target.businessId,
    declaredSubjects: subjectsOf(m),
    evidence: new Map(evidence.map((e) => [e.id, e])),
    lookupForeignEvidence: (id) => store.lookupEvidenceOwner(id),
    checks: m.checks.map((c) => ({ id: c.id, criticality: c.criticality, testableByExtraction: c.testableByExtraction })),
    journey: m.journey,
    canaries: [canary, ...adapters.forbiddenOutputStrings],
  };
  const usage = { requests: 0, inTok: 0, outTok: 0 };
  const result = await runAnalysis({
    client: adapters.model,
    input,
    ctx,
    limits,
    canary,
    recordCall: (c) => {
      usage.requests++;
      usage.inTok += c.inputTokens;
      usage.outTok += c.outputTokens;
      // The run canary is never persisted, even in the private model-call audit table.
      store.insertModelCall(assessmentId, { ...c, responseText: c.responseText.split(canary).join('[REDACTED]') });
    },
  });
  saveReport(deps, assessmentId, result, adapters, [canary, ...adapters.forbiddenOutputStrings]);
  store.upsertUsage(assessmentId, {
    modelRequests: usage.requests, inputTokens: usage.inTok, outputTokens: usage.outTok, estimated: true, providerCalls: 0,
    estimatedCostUsd: 0, priceConfigVersion: deps.policies.version, elapsedMs: deps.now().getTime() - started,
  });
  if (result.status === 'unavailable') {
    store.transaction(() => {
      store.setFailureReason(assessmentId, result.reason);
      store.transition(assessmentId, 'partial', SYSTEM('analysis'), result.reason);
    });
  } else {
    store.transition(assessmentId, 'needs_review', SYSTEM('analysis'), `Draft v1 built (${a.fixture_case_id ? 'fixture' : 'live'}).`);
  }
  writeDraftArtifacts(deps, assessmentId);
}

/** Fixed orchestration: the code, not the model, decides what runs next. */
export async function runPipeline(deps: PipelineDeps, adapters: RunAdapters, assessmentId: string): Promise<AssessmentState> {
  try {
    for (let guard = 0; guard < 10; guard++) {
      const state = deps.store.getAssessment(assessmentId).state;
      switch (state) {
        case 'created':
          deps.store.transition(assessmentId, 'resolving_identity', SYSTEM('pipeline'), 'Start identity resolution.');
          break;
        case 'resolving_identity':
          await stageIdentity(deps, adapters, assessmentId);
          break;
        case 'collecting':
          await stageCollect(deps, adapters, assessmentId);
          break;
        case 'analyzing':
          await stageAnalyze(deps, adapters, assessmentId);
          break;
        default:
          return state;
      }
    }
    return deps.store.getAssessment(assessmentId).state;
  } catch (err) {
    const current = deps.store.getAssessment(assessmentId).state;
    const message = err instanceof Error ? err.message : String(err);
    if (canTransition(current, 'failed')) {
      deps.store.setFailureReason(assessmentId, message.slice(0, 500));
      deps.store.transition(assessmentId, 'failed', SYSTEM('pipeline'), message.slice(0, 500));
    }
    throw err;
  }
}

export function operatorResolveIdentity(deps: PipelineDeps, assessmentId: string, candidateId: string, note: string, reviewer: string): void {
  if (!note.trim()) throw new GiError('REASON_REQUIRED', 'Record how the identity was confirmed (--note).');
  deps.store.writeTransaction(() => {
    const a = deps.store.getAssessment(assessmentId);
    if (a.state !== 'identity_ambiguous') throw new GiError('NOT_AMBIGUOUS', `Assessment is ${a.state}, not identity_ambiguous.`);
    const candidate = deps.store.listCandidates(assessmentId).find((c) => c.id === candidateId);
    if (!candidate) throw new GiError('NOT_FOUND', `Candidate ${candidateId} is not a candidate for this assessment.`);
    deps.store.setIdentityChoice(assessmentId, { candidateId, note, reviewer, at: deps.now().toISOString() });
    deps.store.transition(assessmentId, 'resolving_identity', { kind: 'operator', reviewer, command: 'identity-resolve' }, `Operator selected ${candidate.candidate_key}: ${note}`);
  });
}

export function operatorRejectIdentity(deps: PipelineDeps, assessmentId: string, note: string, reviewer: string): void {
  if (!note.trim()) throw new GiError('REASON_REQUIRED', 'A note is required.');
  deps.store.writeTransaction(() => {
    deps.store.setFailureReason(assessmentId, `Identity rejected by operator: ${note}`);
    deps.store.transition(assessmentId, 'blocked', { kind: 'operator', reviewer, command: 'identity-reject' }, note);
  });
}

export function cancelAssessment(deps: PipelineDeps, assessmentId: string, reason: string, reviewer: string): void {
  if (!reason.trim()) throw new GiError('REASON_REQUIRED', 'A reason is required.');
  deps.store.writeTransaction(() => {
    deps.store.transition(assessmentId, 'cancelled', { kind: 'operator', reviewer, command: 'cancel' }, reason);
    refreshCurrentDesignation(deps, assessmentId);
  });
}
