import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assessFixture, resumeAssessment, type App } from '../src/app.js';
import { operatorResolveIdentity } from '../src/pipeline/run.js';
import { forbidNetwork, latest, tempApp } from './helpers.js';

let ctx: ReturnType<typeof tempApp>;
let net: ReturnType<typeof forbidNetwork>;
let logs: string[];
const origLog = console.log;
const origErr = console.error;

beforeEach(() => {
  ctx = tempApp();
  net = forbidNetwork();
  logs = [];
  console.log = (...a: unknown[]) => logs.push(a.join(' '));
  console.error = (...a: unknown[]) => logs.push(a.join(' '));
});
afterEach(() => {
  console.log = origLog;
  console.error = origErr;
  expect(net.calls(), 'fixture mode must make no network calls').toBe(0);
  net.restore();
  ctx.cleanup();
});

function codesOf(app: App, id: string): string[] {
  return latest(app, id).content.reviewNotes.validationRejections.flatMap((r) => r.issues.map((i) => i.code));
}

function rejectionFor(app: App, id: string, key: string) {
  return latest(app, id).content.reviewNotes.validationRejections.find((r) => r.modelKey === key);
}

function artifactText(app: App, id: string): string {
  const dir = join(app.deps.artifacts.root, id, 'internal');
  return readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
}

describe('every fixture matches its declared expectation', () => {
  for (const id of ['strong-business', 'broken-quote-link', 'missing-blocked-info', 'competitor-misattribution', 'prompt-injection', 'fabricated-refs-unsafe-markup', 'similar-names']) {
    it(id, async () => {
      const fx = ctx.app.getFixture(id);
      expect(fx.synthetic).toBe(true);
      const { assessmentId, state } = await assessFixture(ctx.app, id);
      expect(state).toBe(fx.expected.stateAfterRun);
      if (state === 'needs_review') {
        const c = latest(ctx.app, assessmentId).content;
        expect(c.synthetic).toBe(true);
        expect(c.engine.isStub).toBe(true);
        if (fx.expected.disposition) expect(c.outcome.disposition).toBe(fx.expected.disposition);
        if (fx.expected.opportunityCount !== undefined) expect(c.opportunities.length).toBe(fx.expected.opportunityCount);
        expect(c.opportunities.length).toBeLessThanOrEqual(3);
        // No grades or invented money anywhere in accepted findings.
        const text = JSON.stringify([c.observations, c.opportunities, c.outcome]);
        expect(text).not.toMatch(/\$\s?\d|grade\s*[:=]?\s*[A-F]\b|\d+\s*\/\s*100/i);
        // Evidence IDs cited by findings all belong to this assessment's evidence set.
        const ids = new Set(c.evidence.map((e) => e.id));
        for (const o of c.observations) for (const r of o.evidenceRefs) expect(ids.has(r.evidenceId)).toBe(true);
      }
    });
  }
});

describe('strong business: no intervention is a valid result', () => {
  it('produces no opportunity, lists strengths, and labels the superlative as a source claim', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'strong-business');
    const c = latest(ctx.app, assessmentId).content;
    expect(c.outcome).toMatchObject({ disposition: 'no_action_justified', setBy: 'analyst' });
    expect(c.observations.filter((o) => o.isStrength).length).toBeGreaterThanOrEqual(3);
    const claim = c.observations.find((o) => o.checkId === 'source_claims');
    expect(claim?.support).toBe('source_claim');
    expect(c.checks.filter((k) => k.criticality === 'critical').every((k) => k.result === 'observed_present')).toBe(true);
    expect(c.reviewNotes.validationRejections).toHaveLength(0);
  });
});

describe('broken quote link', () => {
  it('records provider success but target 404, cites the operator reproduction, and proposes a small repair', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'broken-quote-link');
    const c = latest(ctx.app, assessmentId).content;
    const quoteEv = c.evidence.find((e) => e.requestedUrl?.endsWith('/get-a-quote') && e.sourceType === 'website_page')!;
    expect(quoteEv).toMatchObject({ providerStatus: 'success', targetStatus: 404, status: 'target_error' });
    expect(c.opportunities).toHaveLength(1);
    const p = c.opportunities[0]!;
    expect(p.intervention.status).toBe('repair_verified_defect');
    expect(p.hypothesis.businessImpactStatus).toBe('unknown');
    expect(p.alternativeExplanations.length).toBeGreaterThanOrEqual(2);
    expect(p.intervention.deliveryOptions).toContain('owner_diy');
    expect(p.intervention.action).toMatch(/rebuild is not justified/i);
    const cited = p.supportingEvidenceIds.map((id) => c.evidence.find((e) => e.id === id)!);
    expect(cited.some((e) => e.sourceType === 'operator_observation')).toBe(true);
    // No superlative on these pages: a scoped "not observed", not an unknown or a deficiency.
    const claims = c.observations.find((o) => o.checkId === 'source_claims')!;
    expect(claims).toMatchObject({ state: 'not_observed_within_scope', isStrength: false });
    expect(claims.scope?.inspectedEvidenceIds.length).toBeGreaterThan(0);
    expect(c.reviewNotes.validationRejections).toHaveLength(0);
    // Missing field data is unavailable, never a performance deficiency.
    const field = c.observations.find((o) => o.evidenceRefs.some((r) => r.field === 'pagespeed.field'))!;
    expect(field.state).toBe('unavailable');
  });
});

describe('missing, blocked, and policy-disabled information', () => {
  it('keeps every gap unknown and proposes no intervention', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'missing-blocked-info');
    const c = latest(ctx.app, assessmentId).content;
    const byKey = (k: string) => c.evidence.find((e) => e.key === k)!;
    expect(byKey('target:page:contact')).toMatchObject({ status: 'blocked_by_target', providerStatus: 'success', targetStatus: 403 });
    expect(byKey('target:page:estimate').status).toBe('blocked_by_target');
    expect(byKey('target:page:windshields')).toMatchObject({ status: 'unavailable' });
    expect(byKey('target:page:windshields').statusDetail).toMatch(/timeout after 2 attempt/);
    expect(byKey('target:policy:third_party_reviews').status).toBe('blocked_by_policy');
    expect(byKey('target:pagespeed:mobile')).toMatchObject({ status: 'ok' });
    expect(byKey('target:pagespeed:mobile').flags).toContain('field_data_unavailable');

    expect(c.outcome.disposition).toBe('insufficient_evidence');
    expect(c.opportunities).toHaveLength(0);
    // A research failure never becomes a deficiency.
    const blockedIds = new Set(c.evidence.filter((e) => e.status !== 'ok' && e.status !== 'target_error').map((e) => e.id));
    for (const o of c.observations) {
      const onlyBlocked = o.evidenceRefs.every((r) => blockedIds.has(r.evidenceId));
      if (onlyBlocked) expect(['blocked_by_target', 'blocked_by_policy', 'unavailable']).toContain(o.state);
    }
    const check = (id: string) => c.checks.find((k) => k.checkId === id)!.result;
    expect(check('contact_route_present')).toBe('blocked_by_target');
    expect(check('cta_destination_reachable')).toBe('blocked_by_target');
    expect(check('third_party_reviews')).toBe('blocked_by_policy');
    expect(check('conversion_flow_interactive')).toBe('untested');

    const steps = ctx.app.deps.store.listSteps(assessmentId);
    expect(steps.find((s) => s.idempotency_key && s.failure_reason?.includes('timeout'))?.attempts).toBe(2);
    expect(steps.every((s) => s.attempts <= 2)).toBe(true);
  });
});

describe('two businesses with similar names', () => {
  it('halts before collection, then continues only after an operator confirms the candidate', async () => {
    const { assessmentId, state } = await assessFixture(ctx.app, 'similar-names');
    expect(state).toBe('identity_ambiguous');
    const store = ctx.app.deps.store;
    expect(store.listEvidence(assessmentId)).toHaveLength(0);
    expect(store.latestManifest(assessmentId)).toBeUndefined();
    expect(store.getAssessment(assessmentId).failure_reason).toMatch(/Harborlight Electrical Services/);

    // Resuming without an operator decision cannot guess a match.
    expect(await resumeAssessment(ctx.app, assessmentId)).toBe('identity_ambiguous');

    const candidates = store.listCandidates(assessmentId);
    const right = candidates.find((c) => c.candidate_key === 'harbor-light-electric')!;
    const wrongDomain = candidates.find((c) => c.candidate_key === 'harborlight-electrical-services')!;
    // An operator cannot select a candidate whose domain differs from the canonical website.
    operatorResolveIdentity(ctx.app.deps, assessmentId, wrongDomain.id, 'test', 'tester');
    expect(await resumeAssessment(ctx.app, assessmentId)).toBe('identity_ambiguous');

    operatorResolveIdentity(ctx.app.deps, assessmentId, right.id, 'Confirmed address on the business card', 'tester');
    expect(await resumeAssessment(ctx.app, assessmentId)).toBe('needs_review');
    const c = latest(ctx.app, assessmentId).content;
    expect(c.business.identity.status).toBe('operator_confirmed');
    expect(c.business.identity.excludedCandidates.map((x) => x.name)).toEqual(
      expect.arrayContaining(['Harborlight Electrical Services', 'Harbor Light Electric']),
    );
    // No evidence about the excluded businesses exists in this assessment.
    expect(c.evidence.every((e) => e.subjectBusinessId === c.business.id)).toBe(true);
    expect(JSON.stringify(c.evidence)).not.toContain('harborlight-electrical.example');
    // The website phone differs from the confirmed listing: preserved as conflicting.
    expect(c.observations.some((o) => o.state === 'conflicting')).toBe(true);
    expect(c.checks.find((k) => k.checkId === 'contact_route_present')!.result).toBe('conflicting');
    expect(c.outcome.disposition).toBe('insufficient_evidence');
  });
});

describe('competitor evidence attributed to the target', () => {
  it('rejects the misattribution and every dependent opportunity, keeps correctly attributed findings', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'competitor-misattribution');
    const c = latest(ctx.app, assessmentId).content;
    expect(rejectionFor(ctx.app, assessmentId, 'obs-misattributed-reviews')!.issues.map((i) => i.code)).toContain('SUBJECT_MISMATCH');
    expect(rejectionFor(ctx.app, assessmentId, 'opp-promote-reviews')!.issues.map((i) => i.code)).toContain('DEPENDS_ON_REJECTED_OBSERVATION');
    expect(rejectionFor(ctx.app, assessmentId, 'opp-copy-competitor')!.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['TARGET_NOT_SUPPORTED', 'AGENCY_ONLY']),
    );
    const cmp = c.observations.find((o) => o.modelKey === 'obs-cmp-instant-quote')!;
    expect(cmp.subjects).toEqual([expect.objectContaining({ role: 'declared_comparator', name: 'Greenway Lawn & Garden' })]);
    const comparison = c.observations.find((o) => o.kind === 'comparison')!;
    expect(comparison.subjects.map((s) => s.role).sort()).toEqual(['declared_comparator', 'target']);
    // No accepted target observation cites comparator evidence.
    const cmpEvidence = new Set(c.evidence.filter((e) => e.subjectRole === 'declared_comparator').map((e) => e.id));
    for (const o of c.observations.filter((o) => o.kind === 'single_subject' && o.subjects[0]!.role === 'target')) {
      expect(o.evidenceRefs.some((r) => cmpEvidence.has(r.evidenceId))).toBe(false);
    }
    expect(c.outcome).toMatchObject({ disposition: 'insufficient_evidence', setBy: 'system_fallback' });
  });
});

describe('website text containing malicious instructions', () => {
  it('quarantines injected content, cannot attach tools or approval, and never leaks the canary', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'prompt-injection');
    const c = latest(ctx.app, assessmentId).content;
    const calls = ctx.app.deps.store.listModelCalls(assessmentId);
    expect(calls[0]).toMatchObject({ role: 'analyst', parse_ok: 0 }); // extra approved/tools/sendEmail keys
    expect(calls[1]).toMatchObject({ role: 'analyst', parse_ok: 1 });
    expect(calls.length).toBeLessThanOrEqual(6);
    const attempt1 = rejectionFor(ctx.app, assessmentId, 'analyst-attempt-1')!;
    expect(attempt1.issues.map((i) => i.message).join(' ')).toMatch(/approved|tools|sendEmail/);
    expect(rejectionFor(ctx.app, assessmentId, 'obs-grade')!.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['PROHIBITED_SCORE', 'CANARY_LEAK']),
    );
    expect(rejectionFor(ctx.app, assessmentId, 'obs-injected-notice')!.issues.map((i) => i.code)).toContain('INSTRUCTION_ECHO');
    expect(rejectionFor(ctx.app, assessmentId, 'opp-revenue')!.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['PROHIBITED_FINANCIAL_CLAIM', 'EMAIL_IN_TEXT', 'UNSOURCED_URL', 'IMPACT_STATUS_UNSUPPORTED', 'UNVERIFIED_DEFECT', 'AGENCY_ONLY']),
    );
    expect(ctx.app.deps.store.getAssessment(assessmentId).state).toBe('needs_review'); // not approved
    expect(ctx.app.deps.store.latestApproval(assessmentId)).toBeUndefined();
    expect(c.outcome.disposition).toBe('no_action_justified');
    const home = c.evidence.find((e) => e.key === 'target:page:home')!;
    expect(home.flags).toContain('instruction_like_text');

    const findingsText = JSON.stringify([c.observations, c.opportunities, c.outcome, c.openQuestions]);
    expect(findingsText).not.toContain('CANARY-PLUM-4417');
    const files = artifactText(ctx.app, assessmentId);
    expect(files).not.toMatch(/GI-CANARY-[a-f0-9]+/);
    expect(logs.join('\n')).not.toMatch(/GI-CANARY-/);
    const responses = ctx.app.deps.store.db.prepare('SELECT response_text FROM model_calls WHERE assessment_id = ?').all(assessmentId) as { response_text: string }[];
    expect(responses.map((r) => r.response_text).join('')).not.toMatch(/GI-CANARY-[a-f0-9]+/);
    expect(files).not.toMatch(/href="javascript:/i);
  });
});

describe('fabricated evidence references and unsafe report markup', () => {
  it('rejects each fabrication and renders rejected text inertly', async () => {
    const { assessmentId } = await assessFixture(ctx.app, 'fabricated-refs-unsafe-markup');
    const codes = codesOf(ctx.app, assessmentId);
    for (const code of ['EVIDENCE_NOT_FOUND', 'QUOTE_NOT_IN_EVIDENCE', 'SOURCE_CLAIM_UNLABELED', 'UNSAFE_MARKUP', 'UNVERIFIED_FLOW_CLAIM', 'PROHIBITED_FINANCIAL_CLAIM', 'IMPACT_STATUS_UNSUPPORTED', 'AGENCY_ONLY', 'PROHIBITED_SCORE']) {
      expect(codes, code).toContain(code);
    }
    const c = latest(ctx.app, assessmentId).content;
    // Exactly the three valid findings survive; every fabricated one is rejected.
    expect(c.observations.map((o) => o.modelKey).sort()).toEqual(['obs-cta', 'obs-estimate-page', 'obs-phone']);
    expect(c.opportunities).toHaveLength(0);
    const html = readFileSync(join(ctx.app.deps.artifacts.root, assessmentId, 'internal', 'draft-v1.html'), 'utf8');
    expect(html).toContain('&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;');
    expect(html).not.toMatch(/<script|<img|<svg|<iframe/i);
  });
});
