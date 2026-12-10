import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture, openApp } from '../src/app.js';
import { cancelAssessment } from '../src/pipeline/run.js';
import { approve, currentApprovedReport, exportApproved, refreshCurrentDesignation, verifyArtifact } from '../src/reports/approval.js';
import { applyReviewAction } from '../src/reports/review.js';
import { latest, tempApp, TEST_CONFIG } from './helpers.js';

const R = 'Current Reviewer';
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

async function approveLatest(id: string) {
  const v = await latest(ctx.app, id);
  return approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
}

async function exportedV2(opts: Parameters<typeof tempApp>[0] = {}) {
  ctx = await tempApp(opts);
  const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
  await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
  await approveLatest(id);
  const out = await exportApproved(ctx.app.deps, id, R);
  return { id, out, currentPath: ctx.app.deps.artifacts.currentPath(id) };
}

const read = (p: string) => ctx.app.deps.artifacts.read(p);
const readJson = async (p: string) => JSON.parse(await read(p));
const exists = async (p: string) => (await ctx.app.deps.artifacts.get(p)) !== null;

describe('current valid approved report', () => {
  it('export designates the current report; verify recognises the file and any byte-identical copy', async () => {
    const { id, out, currentPath } = await exportedV2();
    expect(out.current).toBe(currentPath);
    const cur = await readJson(currentPath);
    expect(cur).toMatchObject({ designation: 'current_valid_approved_report', assessmentId: id, reportVersion: 2, files: { html: 'report-v2.html', json: 'report-v2.json' } });
    expect(cur.notice).toMatch(/cannot be revoked/);
    const html = await read(out.clientHtml);
    const emailedCopy = Buffer.from(html, 'utf8');
    for (const bytes of [html, await read(out.clientJson), emailedCopy]) expect((await verifyArtifact(ctx.app.deps, bytes)).isCurrent).toBe(true);
    // The internal record and drafts are never "the current client report".
    expect(await verifyArtifact(ctx.app.deps, await read(out.record))).toMatchObject({ isCurrent: false, matches: [{ file: 'internal record' }] });
    const draft = ctx.app.deps.artifacts.reportPath(id, 'draft', 2, 'html');
    expect(await verifyArtifact(ctx.app.deps, await read(draft))).toMatchObject({ isCurrent: false, matches: [] });
    // Verification can be confined to one workspace: another workspace learns nothing about this report.
    expect((await verifyArtifact(ctx.app.deps, html, 'ws_ffffffffffffffff')).matches).toEqual([]);
  });

  it('any review change removes the designation; the historical files stay byte-identical and are reported as not current', async () => {
    const { id, out, currentPath } = await exportedV2();
    const before = await read(out.clientHtml);
    await applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { cheapestTest: 'Ask the owner which page the quote link should open.' }, reason: 'Clarify' }, R);
    expect(await exists(currentPath)).toBe(false);
    expect(await read(out.clientHtml)).toBe(before);
    const v = await verifyArtifact(ctx.app.deps, before);
    expect(v).toMatchObject({ isCurrent: false, current: null, matches: [{ version: 2, file: 'client HTML' }] });
    expect(v.reasons.join(' ')).toMatch(/changed after approval/);

    // The stale version cannot be exported again as current.
    expect(await code(() => exportApproved(ctx.app.deps, id, R))).toBe('APPROVAL_INVALID');
    expect(await exists(currentPath)).toBe(false);

    // Approving and exporting the new version designates it; v2 is historical.
    await approveLatest(id);
    const out3 = await exportApproved(ctx.app.deps, id, R);
    expect((await readJson(currentPath)).reportVersion).toBe(3);
    expect((await verifyArtifact(ctx.app.deps, await read(out3.clientHtml))).isCurrent).toBe(true);
    const old = await verifyArtifact(ctx.app.deps, before);
    expect(old.isCurrent).toBe(false);
    expect(old.reasons.join(' ')).toMatch(/version \(3\) is the current/);
    expect(await read(out.clientHtml)).toBe(before);
  });

  it('a forged or stale CURRENT.json is corrected from the store, never trusted', async () => {
    const { id, currentPath } = await exportedV2();
    await applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['P1'], reason: 'Re-think' }, R);
    await ctx.app.deps.artifacts.replace(currentPath, JSON.stringify({ designation: 'current_valid_approved_report', reportVersion: 2 }));
    const r = await refreshCurrentDesignation(ctx.app.deps, id);
    expect(r).toMatchObject({ current: null, removed: true });
    expect(await exists(currentPath)).toBe(false);
  });

  it('exported client files are immutable; one tampered with by a database superuser is no longer current', async () => {
    const { id, out, currentPath } = await exportedV2();
    await expect(ctx.app.deps.artifacts.replace(out.clientHtml, 'x')).rejects.toMatchObject({ code: 'ARTIFACT_IMMUTABLE' });
    await expect(ctx.app.db.query("UPDATE gi.artifacts SET content = 'x' WHERE path = $1", [out.clientHtml])).rejects.toThrow(/immutable/);
    await ctx.app.db.exec('ALTER TABLE gi.artifacts DISABLE TRIGGER artifacts_protect');
    await ctx.app.db.query("UPDATE gi.artifacts SET content = replace(content, 'APPROVED REPORT', 'APPROVED REPORT (edited)') WHERE path = $1", [out.clientHtml]);
    const cur = await currentApprovedReport(ctx.app.deps, id);
    expect(cur.current).toBeNull();
    expect(cur.reasons.join(' ')).toMatch(/modified after export/);
    await refreshCurrentDesignation(ctx.app.deps, id);
    expect(await exists(currentPath)).toBe(false);
    expect((await verifyArtifact(ctx.app.deps, await read(out.clientHtml))).matches).toEqual([]);
  });

  it('evidence expiry removes the designation at the next check, and export then marks the assessment stale', async () => {
    let clock = new Date('2026-12-06T10:00:00Z');
    const { id, out, currentPath } = await exportedV2({ now: () => clock });
    expect(await exists(currentPath)).toBe(true);
    expect((await readJson(currentPath)).validUntil).toMatch(/^2027-01-0/);
    clock = new Date('2027-01-20T10:00:00Z');
    expect((await verifyArtifact(ctx.app.deps, await read(out.clientHtml))).isCurrent).toBe(false);
    await refreshCurrentDesignation(ctx.app.deps, id);
    expect(await exists(currentPath)).toBe(false);
    expect(await code(() => exportApproved(ctx.app.deps, id, R))).toBe('APPROVAL_INVALID');
    expect((await ctx.app.deps.store.getAssessment(id)).state).toBe('stale');
    expect(await exists(currentPath)).toBe(false);
  });

  it('cancellation removes the designation', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    await approveLatest(id);
    const path = ctx.app.deps.artifacts.currentPath(id);
    await ctx.app.deps.artifacts.replace(path, '{"reportVersion": 2}'); // planted pointer
    expect(await exists(path)).toBe(true);
    await cancelAssessment(ctx.app.deps, id, 'Engagement ended', R);
    expect(await exists(path)).toBe(false);
  });

  it('historical client artifacts are write-once', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    const art = ctx.app.deps.artifacts;
    const p = art.reportPath(id, 'client', 9, 'html');
    await art.writeOnce(p, '<p>v1</p>');
    await art.writeOnce(p, '<p>v1</p>'); // identical bytes: no-op
    expect(await code(() => art.writeOnce(p, '<p>different</p>'))).toBe('ARTIFACT_IMMUTABLE');
    expect(await code(() => art.remove(p))).toBe('ARTIFACT_IMMUTABLE');
    expect(await read(p)).toBe('<p>v1</p>');
    // Paths are derived from app-issued IDs only.
    expect(await code(() => art.write(`${id}/client/../../etc/passwd`, 'x'))).toBe('UNSAFE_PATH');
    expect(await code(() => art.write('as_0123456789abcdef/client/report-v1.html', 'x'))).toBeDefined();
  });
});

describe('competing commands are serialized', () => {
  it('concurrent edit/approve/export commands leave a consistent history', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = await latest(ctx.app, id);
    const deps = ctx.app.deps;
    const doApprove = () => approve(deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: 'Stress', reviewMinutes: null, note: null });
    const doExport = () => exportApproved(deps, id, 'Stress');
    const doEdit = (tag: string) =>
      applyReviewAction(deps, id, { type: 'edit', findingId: 'P1', changes: { cheapestTest: `Ask the owner which page the quote link should open (${tag}).` }, reason: tag }, 'Stress');
    const jobs = [doApprove, doExport, () => doEdit('A'), doApprove, doExport, () => doEdit('B'), doExport];
    const results = await Promise.allSettled(jobs.map((j) => j()));
    for (const r of results) {
      if (r.status === 'rejected') {
        expect((r.reason as { code?: string }).code).toMatch(/^(BUSY|VERSION_MISMATCH|HASH_MISMATCH|NOT_REVIEWABLE|APPROVAL_INVALID|NOT_APPROVED|APPROVAL_BLOCKED)$/);
      }
    }
    await expectConsistentHistory(ctx.app, id);
  });
});

async function expectConsistentHistory(app: Awaited<ReturnType<typeof tempApp>>['app'], id: string): Promise<void> {
  const store = app.deps.store;
  // Replay the event log: every approval names the version that was current at that moment.
  const events = await store.listEvents(id);
  let version = 1;
  let approvedVersion: number | null = null;
  for (const e of events) {
    const actor = JSON.parse(e.actor_json) as { command?: string };
    if (actor.command?.startsWith('review-')) {
      version += 1;
      approvedVersion = null;
    }
    if (actor.command === 'approve') {
      const m = /Approved version (\d+)/.exec(e.reason);
      expect(Number(m?.[1])).toBe(version);
      approvedVersion = version;
    }
    if (actor.command === 'export') expect(approvedVersion, e.reason).toBe(version);
  }
  expect((await store.latestReportVersion(id))!.version).toBe(version);
  // Every client export is bound to an approval of exactly that version and hash.
  for (const ex of (await store.listExports(id)).filter((x) => x.kind === 'approved')) {
    const [ap] = await app.db.query<{ report_version: number; content_hash: string }>('SELECT report_version, content_hash FROM gi.approvals WHERE id = $1', [ex.approval_id]);
    expect(ap).toMatchObject({ report_version: ex.report_version, content_hash: ex.content_hash });
  }
  // The designation, if present, matches what the store says is current.
  const cur = (await currentApprovedReport(app.deps, id)).current;
  const path = app.deps.artifacts.currentPath(id);
  const designation = await app.deps.artifacts.get(path);
  if (cur) expect(JSON.parse(designation!.content).reportVersion).toBe(cur.version);
  else expect(designation).toBeNull();
}

/*
 * Real Postgres only (PGlite has a single connection, so a second session
 * cannot hold a lock): set GI_TEST_DATABASE_URL to a disposable database.
 */
const PG = process.env.GI_TEST_DATABASE_URL;
describe.skipIf(!PG)('row locks across connections (Postgres)', () => {
  it('a session holding the assessment lock makes approve wait and then fail with BUSY, changing nothing', async () => {
    const a = await openApp({ databaseUrl: PG!, config: { ...TEST_CONFIG, databaseUrl: PG! } });
    const { Pool } = await import('pg');
    const pool = new Pool({ connectionString: PG });
    const holder = await pool.connect();
    try {
      const { assessmentId: id } = await assessFixture(a, 'broken-quote-link');
      await applyReviewAction(a.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
      const v = await latest(a, id);
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM gi.assessments WHERE id = $1 FOR UPDATE', [id]);
      const t0 = Date.now();
      await expect(approve(a.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null })).rejects.toMatchObject({ code: 'BUSY' });
      expect(Date.now() - t0).toBeGreaterThanOrEqual(10_000); // waited for the pool's 15 s lock_timeout
      await holder.query('ROLLBACK');
      expect(await a.deps.store.latestApproval(id)).toBeUndefined();
      await approve(a.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
      expect((await a.deps.store.getAssessment(id)).state).toBe('approved');
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      holder.release();
      await pool.end();
      await a.close();
    }
  }, 60_000);
});
