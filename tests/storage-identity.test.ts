import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assessFixture } from '../src/app.js';
import type { IdentityCandidate } from '../src/adapters/types.js';
import { newId } from '../src/domain/ids.js';
import { resolveIdentity } from '../src/pipeline/identity.js';
import { LocalCopyDir } from '../src/storage/artifacts.js';
import { tempApp } from './helpers.js';

const dirs: string[] = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'gi-art-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('artifact paths', () => {
  it('are built only from app-issued IDs', async () => {
    const ctx = await tempApp();
    try {
      const store = ctx.app.deps.artifacts;
      const id = newId('assessment');
      expect(store.reportPath(id, 'draft', 1, 'html')).toBe(`${id}/internal/draft-v1.html`);
      expect(store.reportPath(id, 'record', 2, 'json')).toBe(`${id}/internal/approved-record-v2.json`);
      expect(store.reportPath(id, 'client', 2, 'html')).toBe(`${id}/client/report-v2.html`);
      expect(store.currentPath(id)).toBe(`${id}/client/CURRENT.json`);
      expect(() => store.reportPath(id, 'record', 1, 'html')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      expect(() => store.reportPath(id, 'toString' as never, 1, 'html')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      for (const bad of ['../../etc', '..\..\Windows', 'as_../x', 'Acme Plumbing', 'C:\temp', '/tmp/x', `${id}/../..`]) {
        expect(() => store.reportPath(bad, 'draft', 1, 'html'), bad).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      }
      expect(() => store.reportPath(id, 'draft', 0, 'html')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      expect(() => store.reportPath(id, 'draft', 1.5, 'html')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      expect(() => store.reportPath(id, '../approved' as never, 1, 'html')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
      for (const bad of ['../outside.html', `${id}/internal/../client/x.html`, `${id}/public/x.html`, `${id}/client/a/b.html`, `${id}\\client\\x.html`]) {
        await expect(store.write(bad, 'x'), bad).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
      }
      // The database enforces the same shape even if application checks were bypassed.
      await expect(
        ctx.app.db.query("INSERT INTO gi.artifacts (assessment_id, path, audience, content_type, content, sha256, immutable, created_at) VALUES ($1, '../x', 'client', 'text/html', 'x', 'x', false, 'now')", [id]),
      ).rejects.toThrow();
    } finally {
      await ctx.cleanup();
    }
  });

  it('local copies (CLI) refuse to write through a junction or symlink that points outside the copy root', () => {
    const base = scratch();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    const dir = new LocalCopyDir(join(base, 'files'));
    const id = newId('assessment');
    // A planted directory junction (no admin rights needed on Windows; a dir symlink elsewhere).
    symlinkSync(outside, join(dir.root, id), process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => dir.write(`${id}/internal/draft-v1.html`, '<p>x</p>')).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH' }));
    expect(readdirSync(outside)).toEqual([]); // nothing created outside, not even a directory
  });
});

describe('immutable records', () => {
  let ctx: Awaited<ReturnType<typeof tempApp>>;
  afterEach(async () => {
    await ctx?.cleanup();
  });

  it('evidence, manifests, report versions, and review decisions cannot be updated or deleted', async () => {
    ctx = await tempApp();
    const { assessmentId: id } = await assessFixture(ctx.app, 'strong-business');
    const db = ctx.app.db;
    for (const table of ['evidence', 'manifests', 'report_versions', 'assessment_events', 'model_calls']) {
      await expect(db.query(`UPDATE gi.${table} SET assessment_id = assessment_id WHERE assessment_id = $1`, [id]), table).rejects.toThrow(/immutable/);
      await expect(db.query(`DELETE FROM gi.${table} WHERE assessment_id = $1`, [id]), table).rejects.toThrow(/immutable/);
    }
    // Inserting a second record with an existing evidence key is refused too.
    const ev = (await ctx.app.deps.store.listEvidence(id))[0]!;
    await expect(ctx.app.deps.store.insertEvidence({ ...ev, id: newId('evidence') })).rejects.toThrow();
  });

  it('runtime data stays in the configured database; no report files are written to disk by the pipeline', async () => {
    ctx = await tempApp();
    const { assessmentId } = await assessFixture(ctx.app, 'strong-business');
    expect(readdirSync(ctx.dir)).toEqual([]);
    const paths = (await ctx.app.deps.store.listArtifacts(assessmentId)).map((a) => a.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.startsWith(`${assessmentId}/`))).toBe(true);
  });
});

describe('identity resolution', () => {
  const cand = (o: Partial<IdentityCandidate> & Pick<IdentityCandidate, 'candidateKey' | 'name' | 'domain' | 'location'>): IdentityCandidate => ({
    phone: null,
    address: null,
    source: 'synthetic-directory',
    ...o,
  });
  const target = cand({ candidateKey: 'a', name: 'Harbor Light Electric', domain: 'harborlight-electric.example', location: 'Fairhaven, MA', phone: '(508) 555-0177' });
  const lookalike = cand({ candidateKey: 'b', name: 'Harborlight Electrical Services', domain: 'harborlight-electrical.example', location: 'Fairhaven, MA', phone: '(508) 555-0190' });
  const otherState = cand({ candidateKey: 'c', name: 'Harbor Light Electric', domain: 'harborlightelectric-ny.example', location: 'Fairhaven, NY' });
  const q = { name: 'Harbor Light Electric', domain: 'harborlight-electric.example', location: 'Fairhaven, MA' };

  it('confirms automatically only with domain + location + a corroborating identifier', async () => {
    expect(resolveIdentity(q, [target, lookalike, otherState]).status).toBe('ambiguous');
    const r = resolveIdentity({ ...q, knownPhone: '508-555-0177' }, [target, lookalike, otherState]);
    expect(r.status).toBe('confirmed');
    if (r.status === 'confirmed') {
      expect(r.selected.candidateKey).toBe('a');
      expect(r.excluded.map((e) => e.candidate.candidateKey).sort()).toEqual(['b', 'c']);
    }
  });

  it('a phone that belongs to a different business blocks automatic confirmation', async () => {
    expect(resolveIdentity({ ...q, knownPhone: '(508) 555-0190' }, [target, lookalike]).status).toBe('ambiguous');
  });

  it('a different state with the same city name does not match the location', async () => {
    const r = resolveIdentity({ ...q, location: 'Fairhaven, NY', knownPhone: '(508) 555-0177' }, [target]);
    expect(r.status).toBe('ambiguous');
  });

  it('an operator can confirm only a candidate on the canonical domain', async () => {
    expect(resolveIdentity(q, [target, lookalike], 'a').status).toBe('operator_confirmed');
    expect(resolveIdentity(q, [target, lookalike], 'b').status).toBe('ambiguous');
    expect(resolveIdentity(q, [target, lookalike], 'does-not-exist').status).toBe('ambiguous');
  });

  it('two candidates claiming the same domain and location are ambiguous', async () => {
    const dup = cand({ ...target, candidateKey: 'd', name: 'Harbor Light Electric LLC' });
    expect(resolveIdentity({ ...q, knownPhone: '(508) 555-0177' }, [target, dup]).status).toBe('ambiguous');
  });
});
