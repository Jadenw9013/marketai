import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture } from '../src/app.js';
import { approvalBlockers, approvalStatus, approve } from '../src/reports/approval.js';
import { applyReviewAction, PATCH_MAX_BYTES, readPatchFile, validateChanges } from '../src/reports/review.js';
import { latest, tempApp } from './helpers.js';

const R = 'Integrity Reviewer';
let ctx: Awaited<ReturnType<typeof tempApp>>;
afterEach(async () => {
  await ctx?.cleanup();
});

async function code(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

async function brokenLink() {
  ctx = await tempApp();
  const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
  return id;
}

describe('edits cannot touch protected fields', () => {
  const OBSERVATION_PROTECTED = [
    'id', 'modelKey', 'review', 'review.decision', 'review.reviewer', 'evidenceRefs', 'evidenceRefs.0.evidenceId', 'subjects', 'subjects.0.role',
    'kind', 'state', 'support', 'isStrength', 'checkId', 'scope', 'scope.inspectedEvidenceIds',
    '__proto__', '__proto__.polluted', 'constructor', 'constructor.prototype.polluted', 'prototype', 'toString', 'hasOwnProperty', 'statement.length', '',
  ];
  const OPPORTUNITY_PROTECTED = [
    'id', 'modelKey', 'review.decision', 'observationIds', 'supportingEvidenceIds', 'hypothesis', 'hypothesis.businessImpactStatus', 'intervention',
    'title.length', '__proto__', 'constructor.prototype.polluted',
  ];

  it('refuses every protected, structural, or prototype path and creates no version', async () => {
    const id = await brokenLink();
    const before = await latest(ctx.app, id);
    for (const field of OBSERVATION_PROTECTED) {
      // Object.fromEntries defines own properties, as the CLI and patch reader do.
      const changes = Object.fromEntries([[field, 'x']]);
      expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'O1', changes, reason: 'probe' }, R)), `O1.${field}`).toBe('EDIT_INVALID');
    }
    for (const field of OPPORTUNITY_PROTECTED) {
      const changes = Object.fromEntries([[field, 'x']]);
      expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes, reason: 'probe' }, R)), `P1.${field}`).toBe('EDIT_INVALID');
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((await latest(ctx.app, id)).hash).toBe(before.hash);
  });

  it('refuses wrongly typed or empty values for editable fields', async () => {
    const id = await brokenLink();
    const bad: [string, Record<string, unknown>][] = [
      ['O1', { statement: '' }],
      ['O1', { statement: '   ' }],
      ['O1', { statement: 42 }],
      ['O1', { limitations: 'not a list' }],
      ['O1', { limitations: [1, 2] }],
      ['P1', { 'intervention.status': 'guaranteed_win' }],
      ['P1', { 'intervention.deliveryOptions': ['owner_diy', 'magic'] }],
      ['P1', { 'intervention.deliveryOptions': [] }],
      ['P1', { effort: 'tiny' }],
      ['P1', { alternativeExplanations: [] }],
      ['P1', {}],
    ];
    for (const [finding, changes] of bad) {
      expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: finding, changes, reason: 'probe' }, R)), JSON.stringify(changes)).toBe('EDIT_INVALID');
    }
    expect((await latest(ctx.app, id)).version).toBe(1);
  });
});

describe('edits re-open dependent decisions and re-run validators', () => {
  it('editing an observation returns accepted opportunities that rely on it to pending', async () => {
    const id = await brokenLink();
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v2 = (await latest(ctx.app, id)).content;
    const p1 = v2.opportunities.find((p) => p.id === 'P1')!;
    expect(p1.review.decision).toBe('accepted');
    const basis = p1.observationIds[0]!;
    const unrelated = v2.observations.find((o) => !p1.observationIds.includes(o.id))!;

    // An unrelated observation edit leaves P1's acceptance alone.
    const r1 = await applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: unrelated.id, changes: { limitations: ['Checked on the inspected pages only.'] }, reason: 'Clarify' }, R);
    expect(r1.reopened).toEqual([]);

    const r2 = await applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: basis, changes: { limitations: ['Measured once by the collector.'] }, reason: 'Clarify scope' }, R);
    expect(r2.reopened).toEqual(['P1']);
    const v4 = (await latest(ctx.app, id)).content;
    expect(v4.opportunities.find((p) => p.id === 'P1')!.review).toMatchObject({ decision: 'pending', reviewer: R });
    expect(v4.opportunities.find((p) => p.id === 'P1')!.review.reason).toMatch(new RegExp(`observation ${basis}`));
    expect((await ctx.app.deps.store.listReviewDecisions(id)).some((d) => d.finding_id === 'P1' && d.decision === 'pending' && d.report_version === 4)).toBe(true);
    // Approval is blocked until the reviewer looks at P1 again.
    expect((await approvalBlockers(ctx.app.deps, id)).blockers.join(' ')).toMatch(/awaiting a review decision: P1/);
    await applyReviewAction(ctx.app.deps, id, { type: 'accept', findingIds: ['P1'], reason: 'Still follows from the edited observation' }, R);
    expect((await approvalBlockers(ctx.app.deps, id)).blockers).toEqual([]);
  });

  it('validators run on the edited text, not only on the field names', async () => {
    const id = await brokenLink();
    const basis = (await latest(ctx.app, id)).content.opportunities[0]!.observationIds[0]!;
    for (const statement of ['Fixing this link will raise revenue by 40%.', 'See <b>this</b>.', 'Email owner@brightwater-plumbing.example for details.']) {
      expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: basis, changes: { statement }, reason: 'probe' }, R)), statement).toBe('EDIT_REJECTED');
    }
    expect((await latest(ctx.app, id)).version).toBe(1);
  });
});

describe('acceptance cannot override deterministic blockers', () => {
  it('accept refuses an invalid finding; accept-pending skips it; approval stays blocked', async () => {
    const id = await brokenLink();
    const basis = (await latest(ctx.app, id)).content.opportunities[0]!.observationIds[0]!;
    await applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: [basis], reason: 'Could not reproduce' }, R);
    // P1 now depends on a rejected observation.
    expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'accept', findingIds: ['P1'], reason: 'Looks fine' }, R))).toBe('ACCEPT_BLOCKED');
    const bulk = await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked the rest' }, R);
    expect(bulk.skipped.map((s) => s.findingId)).toEqual(['P1']);
    expect(bulk.skipped[0]!.issues.join(' ')).toMatch(/DEPENDS_ON_REJECTED_OBSERVATION/);
    const c = (await latest(ctx.app, id)).content;
    expect(c.opportunities[0]!.review.decision).toBe('pending');
    expect(c.observations.filter((o) => o.id !== basis).every((o) => o.review.decision === 'accepted')).toBe(true);
    // Only the invalid finding is left, so a second bulk accept accepts nothing.
    expect(await code(() => applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'again' }, R))).toBe('ACCEPT_BLOCKED');
    const v = await latest(ctx.app, id);
    expect(await code(() => approve(ctx.app.deps, id, { version: v.version, hash: v.hash, reviewer: R, reviewMinutes: null, note: null }))).toBe('APPROVAL_BLOCKED');
  });
});

describe('patch files', () => {
  const write = (name: string, data: string | Buffer) => {
    const p = join(ctx.dir, name);
    writeFileSync(p, data);
    return p;
  };

  it('accepts UTF-8 (with or without BOM) and stores text with quotes, accents, and pipes exactly', async () => {
    const id = await brokenLink();
    const basis = (await latest(ctx.app, id)).content.opportunities[0]!.observationIds[0]!;
    const statement = 'The "Request a quote" link on the inspected home page returned HTTP 404 | café-style “smart quotes” kept.';
    const patch = { statement, limitations: ['Measured once | by the collector.', 'Fixture replay; not a live check.'] };
    const p = write('patch.json', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(patch), 'utf8')]));
    const changes = readPatchFile(p);
    await applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: basis, changes, reason: 'Edited from a patch file' }, R);
    const o = (await latest(ctx.app, id)).content.observations.find((x) => x.id === basis)!;
    expect(o.statement).toBe(statement);
    expect(o.limitations).toEqual(patch.limitations);
  });

  it('refuses UTF-16, invalid UTF-8, non-objects, oversize files, and protected keys', async () => {
    await brokenLink();
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"statement":"x"}', 'utf16le')]);
    expect(() => readPatchFile(write('u16.json', utf16))).toThrow(/UTF-16\. Save it as UTF-8/);
    expect(await code(() => readPatchFile(write('bad.json', Buffer.from([0x7b, 0x22, 0x73, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]))))).toBe('EDIT_INVALID');
    expect(await code(() => readPatchFile(write('arr.json', '["statement"]')))).toBe('EDIT_INVALID');
    expect(await code(() => readPatchFile(write('null.json', 'null')))).toBe('EDIT_INVALID');
    expect(await code(() => readPatchFile(write('trunc.json', '{"statement": "x"')))).toBe('EDIT_INVALID');
    expect(await code(() => readPatchFile(write('big.json', JSON.stringify({ statement: 'x'.repeat(PATCH_MAX_BYTES) }))))).toBe('EDIT_INVALID');
    expect(await code(() => readPatchFile(join(ctx.dir, 'missing.json')))).toBe('EDIT_INVALID');
    // JSON.parse makes "__proto__" an own key; validation refuses it and nothing is polluted.
    const proto = readPatchFile(write('proto.json', '{"__proto__": {"polluted": true}, "statement": "x"}'));
    expect(await code(() => validateChanges('O1', proto))).toBe('EDIT_INVALID');
    expect(await code(() => validateChanges('O1', readPatchFile(write('ev.json', '{"evidenceRefs": []}'))))).toBe('EDIT_INVALID');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('approval binding', () => {
  it('records version, full hash, evidence set, and manifest; a 16-hex prefix is only the confirmation', async () => {
    const id = await brokenLink();
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    const r = await approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16).toUpperCase(), reviewer: R, reviewMinutes: null, note: null });
    const row = (await ctx.app.deps.store.latestApproval(id))!;
    expect(row).toMatchObject({
      id: r.approvalId,
      assessment_id: id,
      report_version: v.version,
      content_hash: v.hash,
      evidence_set_hash: v.content.evidenceSetHash,
      manifest_id: v.content.scope.manifestId,
      manifest_hash: v.content.scope.manifestHash,
    });
    expect(row.content_hash).toHaveLength(64);
    expect((await approvalStatus(ctx.app.deps, id)).valid).toBe(true);
  });

  it('an approval row without evidence binding cannot exist', async () => {
    const id = await brokenLink();
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    await expect(
      ctx.app.db.query(
        "INSERT INTO gi.approvals (id, assessment_id, report_version, content_hash, reviewer, note, review_minutes, approved_at) VALUES ('ap_legacy', $1, $2, $3, 'old', NULL, NULL, '2026-12-01T00:00:00Z')",
        [id, v.version, v.hash],
      ),
    ).rejects.toThrow(/null value|not-null/i);
  });

  it('an approval row bound to a different evidence set or manifest is not valid', async () => {
    const id = await brokenLink();
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    await approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
    const insert = (apId: string, evHash: string, mfHash: string) =>
      ctx.app.db.query(
        `INSERT INTO gi.approvals (id, assessment_id, report_version, content_hash, evidence_set_hash, manifest_id, manifest_hash, reviewer, note, review_minutes, approved_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'forged', NULL, NULL, '2026-12-08T00:00:00Z')`,
        [apId, id, v.version, v.hash, evHash, v.content.scope.manifestId, mfHash],
      );
    // Same version and content hash, but granted against another evidence state.
    await insert('ap_forged_ev', 'f'.repeat(64), v.content.scope.manifestHash);
    expect((await approvalStatus(ctx.app.deps, id)).reasons.join(' ')).toMatch(/different evidence set/);
    await insert('ap_forged_mf', v.content.evidenceSetHash, 'e'.repeat(64));
    const st = await approvalStatus(ctx.app.deps, id);
    expect(st.valid).toBe(false);
    expect(st.reasons.join(' ')).toMatch(/different manifest/);
  });

  it('cancelling an approved assessment invalidates its approval', async () => {
    const id = await brokenLink();
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    await approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
    const { cancelAssessment } = await import('../src/pipeline/run.js');
    await cancelAssessment(ctx.app.deps, id, 'Client withdrew', R);
    const st = await approvalStatus(ctx.app.deps, id);
    expect(st.valid).toBe(false);
    expect(st.reasons.join(' ')).toMatch(/cancelled/);
  });
});
