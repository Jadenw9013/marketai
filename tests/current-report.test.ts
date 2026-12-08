import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture, openApp, PROJECT_ROOT } from '../src/app.js';
import { cancelAssessment } from '../src/pipeline/run.js';
import { approve, currentApprovedReport, exportApproved, refreshCurrentDesignation, verifyArtifact } from '../src/reports/approval.js';
import { applyReviewAction } from '../src/reports/review.js';
import { ArtifactStore } from '../src/storage/artifacts.js';
import { latest, tempApp } from './helpers.js';

const R = 'Current Reviewer';
let ctx: ReturnType<typeof tempApp>;
afterEach(() => ctx?.cleanup());

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

function approveLatest(id: string) {
  const v = latest(ctx.app, id);
  return approve(ctx.app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
}

async function exportedV2(opts: Parameters<typeof tempApp>[0] = {}) {
  ctx = tempApp(opts);
  const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
  applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
  approveLatest(id);
  const out = exportApproved(ctx.app.deps, id, R);
  return { id, out, currentPath: ctx.app.deps.artifacts.currentPath(id) };
}

const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

describe('current valid approved report', () => {
  it('export designates the current report; verify recognises the file and any byte-identical copy', async () => {
    const { id, out, currentPath } = await exportedV2();
    expect(out.current).toBe(currentPath);
    const cur = readJson(currentPath);
    expect(cur).toMatchObject({ designation: 'current_valid_approved_report', assessmentId: id, reportVersion: 2, files: { html: 'report-v2.html', json: 'report-v2.json' } });
    expect(cur.notice).toMatch(/cannot be revoked/);
    const copy = join(ctx.dir, 'emailed-copy.html');
    copyFileSync(out.clientHtml, copy);
    for (const f of [out.clientHtml, out.clientJson, copy]) expect(verifyArtifact(ctx.app.deps, f).isCurrent, f).toBe(true);
    // The internal record and drafts are never "the current client report".
    expect(verifyArtifact(ctx.app.deps, out.record)).toMatchObject({ isCurrent: false, matches: [{ file: 'internal record' }] });
    const draft = ctx.app.deps.artifacts.reportPath(id, 'draft', 2, 'html');
    expect(verifyArtifact(ctx.app.deps, draft)).toMatchObject({ isCurrent: false, matches: [] });
  });

  it('any review change removes the designation; the historical files stay byte-identical and are reported as not current', async () => {
    const { id, out, currentPath } = await exportedV2();
    const before = readFileSync(out.clientHtml);
    applyReviewAction(ctx.app.deps, id, { type: 'edit', findingId: 'P1', changes: { cheapestTest: 'Ask the owner which page the quote link should open.' }, reason: 'Clarify' }, R);
    expect(existsSync(currentPath)).toBe(false);
    expect(readFileSync(out.clientHtml).equals(before)).toBe(true);
    const v = verifyArtifact(ctx.app.deps, out.clientHtml);
    expect(v).toMatchObject({ isCurrent: false, current: null, matches: [{ version: 2, file: 'client HTML' }] });
    expect(v.reasons.join(' ')).toMatch(/changed after approval/);

    // The stale version cannot be exported again as current.
    expect(code(() => exportApproved(ctx.app.deps, id, R))).toBe('APPROVAL_INVALID');
    expect(existsSync(currentPath)).toBe(false);

    // Approving and exporting the new version designates it; v2 is historical.
    approveLatest(id);
    const out3 = exportApproved(ctx.app.deps, id, R);
    expect(readJson(currentPath).reportVersion).toBe(3);
    expect(verifyArtifact(ctx.app.deps, out3.clientHtml).isCurrent).toBe(true);
    const old = verifyArtifact(ctx.app.deps, out.clientHtml);
    expect(old.isCurrent).toBe(false);
    expect(old.reasons.join(' ')).toMatch(/version \(3\) is the current/);
    expect(readFileSync(out.clientHtml).equals(before)).toBe(true);
  });

  it('a forged or stale CURRENT.json is corrected from the store, never trusted', async () => {
    const { id, currentPath } = await exportedV2();
    applyReviewAction(ctx.app.deps, id, { type: 'reject', findingIds: ['P1'], reason: 'Re-think' }, R);
    writeFileSync(currentPath, JSON.stringify({ designation: 'current_valid_approved_report', reportVersion: 2 }));
    const r = refreshCurrentDesignation(ctx.app.deps, id);
    expect(r).toMatchObject({ current: null, removed: true });
    expect(existsSync(currentPath)).toBe(false);
  });

  it('a client file modified after export is no longer current', async () => {
    const { id, out, currentPath } = await exportedV2();
    writeFileSync(out.clientHtml, readFileSync(out.clientHtml, 'utf8').replace('APPROVED REPORT', 'APPROVED REPORT (edited)'));
    const cur = currentApprovedReport(ctx.app.deps, id);
    expect(cur.current).toBeNull();
    expect(cur.reasons.join(' ')).toMatch(/modified after export/);
    refreshCurrentDesignation(ctx.app.deps, id);
    expect(existsSync(currentPath)).toBe(false);
    expect(verifyArtifact(ctx.app.deps, out.clientHtml).matches).toEqual([]);
  });

  it('evidence expiry removes the designation at the next check, and export then marks the assessment stale', async () => {
    let clock = new Date('2026-12-06T10:00:00Z');
    const { id, out, currentPath } = await exportedV2({ now: () => clock });
    expect(existsSync(currentPath)).toBe(true);
    expect(readJson(currentPath).validUntil).toMatch(/^2027-01-0/);
    clock = new Date('2027-01-20T10:00:00Z');
    expect(verifyArtifact(ctx.app.deps, out.clientHtml).isCurrent).toBe(false);
    refreshCurrentDesignation(ctx.app.deps, id);
    expect(existsSync(currentPath)).toBe(false);
    expect(code(() => exportApproved(ctx.app.deps, id, R))).toBe('APPROVAL_INVALID');
    expect(ctx.app.deps.store.getAssessment(id).state).toBe('stale');
    expect(existsSync(currentPath)).toBe(false);
  });

  it('cancellation removes the designation', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    approveLatest(id);
    const path = ctx.app.deps.artifacts.currentPath(id);
    ctx.app.deps.artifacts.replace(path, '{"reportVersion": 2}'); // planted pointer
    expect(existsSync(path)).toBe(true);
    cancelAssessment(ctx.app.deps, id, 'Engagement ended', R);
    expect(existsSync(path)).toBe(false);
  });

  it('historical client artifacts are write-once', () => {
    ctx = tempApp();
    const store = new ArtifactStore(join(ctx.dir, 'art'));
    const p = store.reportPath('as_0123456789abcdef', 'client', 1, 'html');
    store.writeOnce(p, '<p>v1</p>');
    store.writeOnce(p, '<p>v1</p>'); // identical bytes: no-op
    expect(code(() => store.writeOnce(p, '<p>different</p>'))).toBe('ARTIFACT_IMMUTABLE');
    expect(readFileSync(p, 'utf8')).toBe('<p>v1</p>');
  });
});

describe('competing commands are serialized', () => {
  it('a writer holding the lock makes approve wait and then fail with BUSY, changing nothing', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = latest(ctx.app, id);
    const other = openApp({ dataDir: ctx.dir, busyTimeoutMs: 100 });
    try {
      ctx.app.deps.store.db.prepare('BEGIN IMMEDIATE').run(); // e.g. an edit in progress in another process
      const t0 = Date.now();
      expect(code(() => approve(other.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null }))).toBe('BUSY');
      expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
      expect(code(() => applyReviewAction(other.deps, id, { type: 'reject', findingIds: ['P1'], reason: 'x' }, R))).toBe('BUSY');
      expect(code(() => exportApproved(other.deps, id, R))).toBe('BUSY');
      ctx.app.deps.store.db.prepare('ROLLBACK').run();
      expect(other.deps.store.latestApproval(id)).toBeUndefined();
      expect(latest(other, id).version).toBe(v.version);
      // Once the lock is released the same command succeeds.
      approve(other.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: R, reviewMinutes: null, note: null });
      expect(ctx.app.deps.store.getAssessment(id).state).toBe('approved');
    } finally {
      other.close();
    }
  });

  it('concurrent CLI processes (edit/approve/export) leave a consistent history', async () => {
    ctx = tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'broken-quote-link');
    applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, R);
    const v = latest(ctx.app, id);
    const tsx = join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const main = join(PROJECT_ROOT, 'src', 'cli', 'main.ts');
    const run = (args: string[]) =>
      new Promise<{ args: string[]; code: number | null; out: string }>((resolve) => {
        const p = spawn(process.execPath, [tsx, main, ...args], { env: { ...process.env, GI_DATA_DIR: ctx.dir, GI_REVIEWER: 'Stress' } });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (c) => resolve({ args, code: c, out }));
      });
    const approveArgs = ['approve', id, '--version', String(v.version), '--hash', v.hash.slice(0, 16)];
    const jobs = [
      approveArgs,
      ['export', id],
      ['review', 'edit', id, 'P1', '--set', 'cheapestTest=Ask the owner which page the quote link should open (A).', '--reason', 'A'],
      approveArgs,
      ['export', id],
      ['review', 'edit', id, 'P1', '--set', 'cheapestTest=Ask the owner which page the quote link should open (B).', '--reason', 'B'],
      ['export', id],
      ['status', id],
    ];
    const results = await Promise.all(jobs.map(run));
    for (const r of results) {
      // 0 = success; 1 = a refused command with a known error code. Never an unexpected crash (2).
      expect([0, 1], `${r.args.join(' ')}\n${r.out}`).toContain(r.code);
      if (r.code === 1) expect(r.out, r.args.join(' ')).toMatch(/Error \[(BUSY|VERSION_MISMATCH|HASH_MISMATCH|NOT_REVIEWABLE|APPROVAL_INVALID|NOT_APPROVED|APPROVAL_BLOCKED)\]/);
    }
    expect(results.filter((r) => r.args[1] === 'edit').every((r) => r.code === 0 || /BUSY/.test(r.out))).toBe(true);

    // Replay the event log: every approval names the version that was current at that moment.
    const store = ctx.app.deps.store;
    const events = store.listEvents(id);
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
    expect(store.latestReportVersion(id)!.version).toBe(version);
    // Every client export is bound to an approval of exactly that version and hash.
    for (const ex of store.listExports(id).filter((x) => x.kind === 'approved')) {
      const ap = store.db.prepare('SELECT * FROM approvals WHERE id = ?').get(ex.approval_id) as { report_version: number; content_hash: string };
      expect(ap).toMatchObject({ report_version: ex.report_version, content_hash: ex.content_hash });
    }
    // The designation, if present, matches what the store says is current.
    const cur = currentApprovedReport(ctx.app.deps, id).current;
    const path = ctx.app.deps.artifacts.currentPath(id);
    if (cur) expect(readJson(path).reportVersion).toBe(cur.version);
    else expect(existsSync(path)).toBe(false);
  }, 120_000);
});
