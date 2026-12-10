import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture } from '../src/app.js';
import { assertTransition } from '../src/domain/states.js';
import { approvalStatus, approve, exportApproved } from '../src/reports/approval.js';
import { applyReviewAction, parseValue } from '../src/reports/review.js';
import { evidence, latest, tempApp } from './helpers.js';

let ctx: Awaited<ReturnType<typeof tempApp>>;
afterEach(async () => {
  await ctx?.cleanup();
});

const R = 'Test Reviewer';

async function reviewedBrokenLink() {
  const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
  await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked each finding against its evidence' }, R);
  return id;
}

async function approveLatest(id: string) {
  const v = await latest(ctx.app, id);
  return await approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: 5, note: null });
}

async function expectGiError(fn: () => unknown, code: string) {
  try {
    await fn();
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected GiError ${code}`);
}

describe('approval gate', () => {
  it('blocks approval while findings are pending, then binds to the reviewed version and hash', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    const v1 = await latest(ctx.app, id);
    await expectGiError(() => approve(ctx.app.deps, id, { version: 1, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'APPROVAL_BLOCKED');

    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v2 = await latest(ctx.app, id);
    expect(v2.version).toBe(2);
    expect(v2.hash).not.toBe(v1.hash);
    // Old version and wrong/short hashes are refused.
    await expectGiError(() => approve(ctx.app.deps, id, { version: 1, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'VERSION_MISMATCH');
    await expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    await expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash.slice(0, 8), reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    // The prefix must be at least as long as the 16 characters "review show" displays.
    await expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash.slice(0, 12), reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    await expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash, reviewer: '  ', reviewMinutes: null, note: null }), 'REVIEWER_REQUIRED');

    await approveLatest(id);
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('approved');
    expect((await approvalStatus(ctx.app.deps, id)).valid).toBe(true);
  });

  it('refuses approved export without approval and writes approved artifacts with one', async () => {
    ctx = await tempApp();
    const id = await reviewedBrokenLink();
    await expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    await approveLatest(id);
    const out = await exportApproved(ctx.app.deps, id, R);
    expect(out.clientHtml).toBe(`${id}/client/report-v2.html`);
    expect(out.record).toBe(`${id}/internal/approved-record-v2.json`);
    const read = (p: string) => ctx.app.deps.artifacts.read(p);
    const v = await latest(ctx.app, id);
    const client = JSON.parse(await read(out.clientJson));
    expect(client).toMatchObject({ audience: 'client', reportVersion: 2, sourceContentHash: v.hash, approval: { reviewer: R, version: 2 } });
    const record = JSON.parse(await read(out.record));
    expect(record).toMatchObject({
      audience: 'internal',
      exportKind: 'internal_assessment_record',
      approval: { reviewer: R, reportVersion: 2, contentHash: v.hash, evidenceSetHash: v.content.evidenceSetHash, manifestHash: v.content.scope.manifestHash },
    });
    expect(record.notice).toMatch(/^INTERNAL ASSESSMENT RECORD - not for clients/);
    expect(record.reviewHistory.length).toBeGreaterThan(0);
    expect(await read(out.clientHtml)).toContain('APPROVED REPORT');
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('exported');
  });

  it('invalidates the approval when the report is edited after approval', async () => {
    ctx = await tempApp();
    const id = await reviewedBrokenLink();
    await approveLatest(id);
    await exportApproved(ctx.app.deps, id, R);
    const r = (await applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'edit', findingId: 'P1', changes: { 'intervention.action': 'Ask the owner which page the quote link should open, then correct it. A rebuild is not justified.' }, reason: 'Clarify' },
      R,
    ));
    expect(r.invalidatedApproval).toBe(true);
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('needs_review');
    const status = await approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/changed after approval/);
    await expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    // Re-approving the new version works.
    await approveLatest(id);
    expect((await exportApproved(ctx.app.deps, id, R)).version).toBe(3);
  });

  it('invalidates the approval when evidence is added after the report was built', async () => {
    ctx = await tempApp();
    const id = await reviewedBrokenLink();
    await approveLatest(id);
    const a = await ctx.app.deps.store.getAssessment(id);
    await ctx.app.deps.store.insertEvidence(evidence({ assessmentId: id, subjectBusinessId: a.business_id, requestedUrl: 'https://brightwater-plumbing.example/', finalUrl: 'https://brightwater-plumbing.example/' }));
    const status = await approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/evidence set changed/);
    await expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
  });

  it('detects stored report content that no longer matches its hash', async () => {
    ctx = await tempApp();
    const id = await reviewedBrokenLink();
    await approveLatest(id);
    const db = ctx.app.db;
    // Immutability triggers block ordinary updates...
    await expect(db.query("UPDATE gi.report_versions SET content_json = '{}' WHERE assessment_id = $1", [id])).rejects.toThrow(/immutable/);
    // ...so simulate direct tampering by a database superuser.
    await db.exec('ALTER TABLE gi.report_versions DISABLE TRIGGER report_versions_immutable');
    const [row] = await db.query<{ version: number; content_json: string }>(
      'SELECT version, content_json FROM gi.report_versions WHERE assessment_id = $1 ORDER BY version DESC LIMIT 1',
      [id],
    );
    const tampered = row!.content_json.replace('Repair the', 'Rebuild the entire website instead of repairing the');
    expect(tampered).not.toBe(row!.content_json);
    await db.query('UPDATE gi.report_versions SET content_json = $1 WHERE assessment_id = $2 AND version = $3', [tampered, id, row!.version]);
    const status = await approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/tampering/);
    await expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
  });

  it('marks the assessment stale when evidence expires before export', async () => {
    let clock = new Date('2026-12-06T10:00:00Z');
    ctx = await tempApp({ now: () => clock });
    const id = await reviewedBrokenLink();
    await approveLatest(id);
    clock = new Date('2027-01-20T10:00:00Z'); // past the 30-day evidence TTL
    await expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('stale');
  });

  it('requires a reviewer decision when the outcome came from a system fallback', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'competitor-misattribution');
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    expect(v.content.outcome.setBy).toBe('system_fallback');
    await expectGiError(() => approve(ctx.app.deps, id, { version: v.version, hash: v.hash, reviewer: R, reviewMinutes: null, note: null }), 'APPROVAL_BLOCKED');
    (await applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'outcome', disposition: 'no_action_justified', rationale: 'The quote route works on the inspected pages; no defect justifies an intervention.' },
      R,
    ));
    expect((await latest(ctx.app, id)).content.outcome.setBy).toBe('reviewer');
    await approveLatest(id);
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('approved');
  });

  it('rejects inconsistent reviewer outcomes and edits that break invariants', async () => {
    ctx = await tempApp();
    const id = await reviewedBrokenLink();
    // An accepted repair opportunity exists, so "no action" would contradict the report.
    await expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'outcome', disposition: 'no_action_justified', rationale: 'Nothing to do here at all.' }, R),
      'EDIT_REJECTED',
    );
    await expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { title: 'Fixing this will increase revenue by 40%' }, reason: 'x' }, R),
      'EDIT_REJECTED',
    );
    await expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { title: '<script>alert(1)</script>' }, reason: 'x' }, R),
      'EDIT_REJECTED',
    );
    await expectGiError(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'O1', changes: { evidenceRefs: [] }, reason: 'x' }, R), 'EDIT_INVALID');
    await expectGiError(() => applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['O4'], reason: '' }, R), 'REASON_REQUIRED');
    // None of the refused actions created a version.
    expect((await latest(ctx.app, id)).version).toBe(2);
  });

  it('an opportunity built on a rejected observation blocks approval until the reviewer resolves it', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    await applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['O2'], reason: 'Could not reproduce the 404 myself' }, R);
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked the rest' }, R);
    let status = await approvalStatus(ctx.app.deps, id);
    expect(status.reasons.join(' ')).toMatch(/DEPENDS_ON_REJECTED_OBSERVATION on P1/);
    // Rejecting P1 leaves the outcome inconsistent until the reviewer sets it.
    await applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['P1'], reason: 'Its basis was rejected' }, R);
    status = await approvalStatus(ctx.app.deps, id);
    expect(status.reasons.join(' ')).toMatch(/OUTCOME_INCONSISTENT/);
    (await applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'outcome', disposition: 'insufficient_evidence', rationale: 'The quote destination result could not be confirmed by the reviewer.' },
      R,
    ));
    await approveLatest(id);
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('approved');
  });

  it('array edit values accept JSON or a shell-friendly "|" list', async () => {
    expect(parseValue('limitations', '["a","b"]')).toEqual(['a', 'b']);
    expect(parseValue('limitations', 'First item. | Second item. ')).toEqual(['First item.', 'Second item.']);
    expect(parseValue('limitations', 'Only one.')).toEqual(['Only one.']);
    expect(parseValue('limitations', '')).toEqual([]);
    expect(parseValue('statement', 'a | b')).toBe('a | b'); // scalar fields are taken verbatim
    expect(() => parseValue('limitations', '[not json')).toThrow(expect.objectContaining({ code: 'EDIT_INVALID' }));
    expect(() => parseValue('limitations', '[1,2]')).toThrow(expect.objectContaining({ code: 'EDIT_INVALID' }));
  });

  it('only an operator command can approve, export, or resolve identity', async () => {
    expect(() => assertTransition('needs_review', 'approved', { kind: 'system', component: 'analysis' })).toThrow();
    expect(() => assertTransition('needs_review', 'approved', { kind: 'operator', reviewer: R, command: 'review' })).toThrow();
    expect(() => assertTransition('approved', 'exported', { kind: 'system', component: 'export' })).toThrow();
    expect(() => assertTransition('identity_ambiguous', 'resolving_identity', { kind: 'system', component: 'pipeline' })).toThrow();
    expect(() => assertTransition('analyzing', 'approved', { kind: 'operator', reviewer: R, command: 'approve' })).toThrow();
    expect(() => assertTransition('needs_review', 'approved', { kind: 'operator', reviewer: R, command: 'approve' })).not.toThrow();
  });
});
