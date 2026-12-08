import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture } from '../src/app.js';
import { assertTransition } from '../src/domain/states.js';
import { approvalStatus, approve, exportApproved } from '../src/reports/approval.js';
import { applyReviewAction, parseValue } from '../src/reports/review.js';
import { evidence, latest, tempApp } from './helpers.js';

let ctx: ReturnType<typeof tempApp>;
afterEach(() => ctx?.cleanup());

const R = 'Test Reviewer';

async function reviewedBrokenLink() {
  const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
  applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked each finding against its evidence' }, R);
  return id;
}

function approveLatest(id: string) {
  const v = latest(ctx.app, id);
  return approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: 5, note: null });
}

function expectGiError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected GiError ${code}`);
}

describe('approval gate', () => {
  it('blocks approval while findings are pending, then binds to the reviewed version and hash', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    const v1 = latest(ctx.app, id);
    expectGiError(() => approve(ctx.app.deps, id, { version: 1, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'APPROVAL_BLOCKED');

    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v2 = latest(ctx.app, id);
    expect(v2.version).toBe(2);
    expect(v2.hash).not.toBe(v1.hash);
    // Old version and wrong/short hashes are refused.
    expectGiError(() => approve(ctx.app.deps, id, { version: 1, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'VERSION_MISMATCH');
    expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v1.hash, reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash.slice(0, 8), reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    // The prefix must be at least as long as the 16 characters "review show" displays.
    expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash.slice(0, 12), reviewer: R, reviewMinutes: null, note: null }), 'HASH_MISMATCH');
    expectGiError(() => approve(ctx.app.deps, id, { version: 2, hash: v2.hash, reviewer: '  ', reviewMinutes: null, note: null }), 'REVIEWER_REQUIRED');

    approveLatest(id);
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('approved');
    expect(approvalStatus(ctx.app.deps, id).valid).toBe(true);
  });

  it('refuses approved export without approval and writes approved artifacts with one', async () => {
    ctx = tempApp();
    const id = await reviewedBrokenLink();
    expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    approveLatest(id);
    const out = exportApproved(ctx.app.deps, id, R);
    expect(out.clientHtml).toMatch(/[\\/]client[\\/]report-v2\.html$/);
    expect(out.record).toMatch(/[\\/]internal[\\/]approved-record-v2\.json$/);
    expect(existsSync(out.clientHtml) && existsSync(out.clientJson) && existsSync(out.record)).toBe(true);
    const v = latest(ctx.app, id);
    const client = JSON.parse(readFileSync(out.clientJson, 'utf8'));
    expect(client).toMatchObject({ audience: 'client', reportVersion: 2, sourceContentHash: v.hash, approval: { reviewer: R, version: 2 } });
    const record = JSON.parse(readFileSync(out.record, 'utf8'));
    expect(record).toMatchObject({
      audience: 'internal',
      exportKind: 'internal_assessment_record',
      approval: { reviewer: R, reportVersion: 2, contentHash: v.hash, evidenceSetHash: v.content.evidenceSetHash, manifestHash: v.content.scope.manifestHash },
    });
    expect(record.notice).toMatch(/^INTERNAL ASSESSMENT RECORD - not for clients/);
    expect(record.reviewHistory.length).toBeGreaterThan(0);
    expect(readFileSync(out.clientHtml, 'utf8')).toContain('APPROVED REPORT');
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('exported');
  });

  it('invalidates the approval when the report is edited after approval', async () => {
    ctx = tempApp();
    const id = await reviewedBrokenLink();
    approveLatest(id);
    exportApproved(ctx.app.deps, id, R);
    const r = applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'edit', findingId: 'P1', changes: { 'intervention.action': 'Ask the owner which page the quote link should open, then correct it. A rebuild is not justified.' }, reason: 'Clarify' },
      R,
    );
    expect(r.invalidatedApproval).toBe(true);
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('needs_review');
    const status = approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/changed after approval/);
    expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    // Re-approving the new version works.
    approveLatest(id);
    expect(exportApproved(ctx.app.deps, id, R).version).toBe(3);
  });

  it('invalidates the approval when evidence is added after the report was built', async () => {
    ctx = tempApp();
    const id = await reviewedBrokenLink();
    approveLatest(id);
    const a = ctx.app.deps.store.getAssessment(id);
    ctx.app.deps.store.insertEvidence(evidence({ assessmentId: id, subjectBusinessId: a.business_id, requestedUrl: 'https://brightwater-plumbing.example/', finalUrl: 'https://brightwater-plumbing.example/' }));
    const status = approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/evidence set changed/);
    expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
  });

  it('detects stored report content that no longer matches its hash', async () => {
    ctx = tempApp();
    const id = await reviewedBrokenLink();
    approveLatest(id);
    const db = ctx.app.deps.store.db;
    // Immutability triggers block ordinary updates...
    expect(() => db.prepare("UPDATE report_versions SET content_json = '{}' WHERE assessment_id = ?").run(id)).toThrow(/immutable/);
    // ...so simulate direct tampering with the database file.
    db.exec('DROP TRIGGER report_versions_no_update');
    const row = db.prepare('SELECT version, content_json FROM report_versions WHERE assessment_id = ? ORDER BY version DESC LIMIT 1').get(id) as { version: number; content_json: string };
    const tampered = row.content_json.replace('Repair the', 'Rebuild the entire website instead of repairing the');
    expect(tampered).not.toBe(row.content_json);
    db.prepare('UPDATE report_versions SET content_json = ? WHERE assessment_id = ? AND version = ?').run(tampered, id, row.version);
    const status = approvalStatus(ctx.app.deps, id);
    expect(status.valid).toBe(false);
    expect(status.reasons.join(' ')).toMatch(/tampering/);
    expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
  });

  it('marks the assessment stale when evidence expires before export', async () => {
    let clock = new Date('2026-12-06T10:00:00Z');
    ctx = tempApp({ now: () => clock });
    const id = await reviewedBrokenLink();
    approveLatest(id);
    clock = new Date('2027-01-20T10:00:00Z'); // past the 30-day evidence TTL
    expectGiError(() => exportApproved(ctx.app.deps, id, R), 'APPROVAL_INVALID');
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('stale');
  });

  it('requires a reviewer decision when the outcome came from a system fallback', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'competitor-misattribution');
    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = latest(ctx.app, id);
    expect(v.content.outcome.setBy).toBe('system_fallback');
    expectGiError(() => approve(ctx.app.deps, id, { version: v.version, hash: v.hash, reviewer: R, reviewMinutes: null, note: null }), 'APPROVAL_BLOCKED');
    applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'outcome', disposition: 'no_action_justified', rationale: 'The quote route works on the inspected pages; no defect justifies an intervention.' },
      R,
    );
    expect(latest(ctx.app, id).content.outcome.setBy).toBe('reviewer');
    approveLatest(id);
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('approved');
  });

  it('rejects inconsistent reviewer outcomes and edits that break invariants', async () => {
    ctx = tempApp();
    const id = await reviewedBrokenLink();
    // An accepted repair opportunity exists, so "no action" would contradict the report.
    expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'outcome', disposition: 'no_action_justified', rationale: 'Nothing to do here at all.' }, R),
      'EDIT_REJECTED',
    );
    expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { title: 'Fixing this will increase revenue by 40%' }, reason: 'x' }, R),
      'EDIT_REJECTED',
    );
    expectGiError(
      () => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { title: '<script>alert(1)</script>' }, reason: 'x' }, R),
      'EDIT_REJECTED',
    );
    expectGiError(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'O1', changes: { evidenceRefs: [] }, reason: 'x' }, R), 'EDIT_INVALID');
    expectGiError(() => applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['O4'], reason: '' }, R), 'REASON_REQUIRED');
    // None of the refused actions created a version.
    expect(latest(ctx.app, id).version).toBe(2);
  });

  it('an opportunity built on a rejected observation blocks approval until the reviewer resolves it', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['O2'], reason: 'Could not reproduce the 404 myself' }, R);
    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked the rest' }, R);
    let status = approvalStatus(ctx.app.deps, id);
    expect(status.reasons.join(' ')).toMatch(/DEPENDS_ON_REJECTED_OBSERVATION on P1/);
    // Rejecting P1 leaves the outcome inconsistent until the reviewer sets it.
    applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['P1'], reason: 'Its basis was rejected' }, R);
    status = approvalStatus(ctx.app.deps, id);
    expect(status.reasons.join(' ')).toMatch(/OUTCOME_INCONSISTENT/);
    applyReviewAction(
      ctx.app.deps,
      id,
      { type: 'outcome', disposition: 'insufficient_evidence', rationale: 'The quote destination result could not be confirmed by the reviewer.' },
      R,
    );
    approveLatest(id);
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('approved');
  });

  it('array edit values accept JSON or a shell-friendly "|" list', () => {
    expect(parseValue('limitations', '["a","b"]')).toEqual(['a', 'b']);
    expect(parseValue('limitations', 'First item. | Second item. ')).toEqual(['First item.', 'Second item.']);
    expect(parseValue('limitations', 'Only one.')).toEqual(['Only one.']);
    expect(parseValue('limitations', '')).toEqual([]);
    expect(parseValue('statement', 'a | b')).toBe('a | b'); // scalar fields are taken verbatim
    expect(() => parseValue('limitations', '[not json')).toThrow(expect.objectContaining({ code: 'EDIT_INVALID' }));
    expect(() => parseValue('limitations', '[1,2]')).toThrow(expect.objectContaining({ code: 'EDIT_INVALID' }));
  });

  it('only an operator command can approve, export, or resolve identity', () => {
    expect(() => assertTransition('needs_review', 'approved', { kind: 'system', component: 'analysis' })).toThrow();
    expect(() => assertTransition('needs_review', 'approved', { kind: 'operator', reviewer: R, command: 'review' })).toThrow();
    expect(() => assertTransition('approved', 'exported', { kind: 'system', component: 'export' })).toThrow();
    expect(() => assertTransition('identity_ambiguous', 'resolving_identity', { kind: 'system', component: 'pipeline' })).toThrow();
    expect(() => assertTransition('analyzing', 'approved', { kind: 'operator', reviewer: R, command: 'approve' })).toThrow();
    expect(() => assertTransition('needs_review', 'approved', { kind: 'operator', reviewer: R, command: 'approve' })).not.toThrow();
  });
});
