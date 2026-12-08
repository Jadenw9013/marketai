import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { GiError } from '../domain/errors.js';
import { isId } from '../domain/ids.js';

/**
 * Audience-separated layout under <root>/<assessmentId>/:
 *   internal/draft-v<N>.html|json           INTERNAL review copies (overwritten on re-render)
 *   internal/approved-record-v<N>.json      INTERNAL assessment record of an approved version (write-once)
 *   client/report-v<N>.html|json            client-facing report of an approved version (write-once)
 *   client/CURRENT.json                     designation of the current valid approved report;
 *                                           removed whenever that approval stops being valid
 */
export type ArtifactKind = 'draft' | 'record' | 'client';

const KIND_PATH: Record<ArtifactKind, { dir: string; stem: string; exts: readonly string[] }> = {
  draft: { dir: 'internal', stem: 'draft', exts: ['html', 'json'] },
  record: { dir: 'internal', stem: 'approved-record', exts: ['json'] },
  client: { dir: 'client', stem: 'report', exts: ['html', 'json'] },
};

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Private artifact storage. File paths are built only from application-issued
 * IDs and integers — never from business names, URLs, provider filenames, or
 * model text — and are checked for containment after resolving symlinks and
 * junctions, not by stripping `../` strings.
 */
export class ArtifactStore {
  readonly root: string;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.root = realpathSync(root);
  }

  reportPath(assessmentId: string, kind: ArtifactKind, version: number, ext: 'html' | 'json'): string {
    if (!isId('assessment', assessmentId)) throw new GiError('UNSAFE_PATH', 'Artifact paths require an application-issued assessment ID.');
    if (!Number.isInteger(version) || version < 1 || version > 100_000) throw new GiError('UNSAFE_PATH', 'Invalid report version.');
    const spec = Object.hasOwn(KIND_PATH, kind) ? KIND_PATH[kind] : undefined;
    if (!spec || !spec.exts.includes(ext)) throw new GiError('UNSAFE_PATH', 'Invalid artifact kind.');
    return this.contained(join(assessmentId, spec.dir, `${spec.stem}-v${version}.${ext}`));
  }

  currentPath(assessmentId: string): string {
    if (!isId('assessment', assessmentId)) throw new GiError('UNSAFE_PATH', 'Artifact paths require an application-issued assessment ID.');
    return this.contained(join(assessmentId, 'client', 'CURRENT.json'));
  }

  /** Resolve a relative path inside the root and verify lexical containment. */
  contained(relPath: string): string {
    if (isAbsolute(relPath)) throw new GiError('UNSAFE_PATH', 'Absolute artifact paths are not allowed.');
    const full = resolve(this.root, relPath);
    if (!isWithin(this.root, full)) throw new GiError('UNSAFE_PATH', 'Artifact path escapes the artifact root.');
    return full;
  }

  /** Verify containment after resolving symlinks/junctions on the existing parent chain. */
  private assertRealContainment(full: string): void {
    const parent = dirname(full);
    const realParent = realpathSync(parent);
    if (!isWithin(this.root, realParent)) throw new GiError('UNSAFE_PATH', 'Artifact directory resolves outside the artifact root.');
    if (existsSync(full) && lstatSync(full).isSymbolicLink()) {
      throw new GiError('UNSAFE_PATH', 'Refusing to write through a symbolic link.');
    }
  }

  write(full: string, content: string): void {
    if (!isWithin(this.root, resolve(full))) throw new GiError('UNSAFE_PATH', 'Artifact path escapes the artifact root.');
    // Check before creating directories so a planted junction is never followed.
    let probe = dirname(full);
    while (!existsSync(probe) && isWithin(this.root, probe) && probe !== this.root) probe = dirname(probe);
    const realProbe = realpathSync(probe);
    if (!isWithin(this.root, realProbe)) throw new GiError('UNSAFE_PATH', 'Artifact directory resolves outside the artifact root.');
    mkdirSync(dirname(full), { recursive: true });
    this.assertRealContainment(full);
    writeFileSync(full, content, { encoding: 'utf8' });
  }

  /**
   * Historical approved artifacts are immutable. Writing identical bytes again is
   * a no-op; different bytes for an existing versioned file are refused.
   */
  writeOnce(full: string, content: string): void {
    if (existsSync(full)) {
      if (sha256Hex(this.read(full)) === sha256Hex(content)) return;
      throw new GiError('ARTIFACT_IMMUTABLE', `Refusing to overwrite historical artifact ${this.display(full)}: it already exists with different content.`);
    }
    this.write(full, content);
  }

  /** Replace a small pointer file atomically (write temp, then rename within the same directory). */
  replace(full: string, content: string): void {
    const tmp = `${full}.tmp`;
    this.write(tmp, content);
    renameSync(tmp, full);
  }

  remove(full: string): boolean {
    if (!isWithin(this.root, resolve(full))) throw new GiError('UNSAFE_PATH', 'Artifact path escapes the artifact root.');
    if (!existsSync(full)) return false;
    this.assertRealContainment(full);
    rmSync(full, { force: true });
    return true;
  }

  read(full: string): string {
    if (!isWithin(this.root, resolve(full))) throw new GiError('UNSAFE_PATH', 'Artifact path escapes the artifact root.');
    this.assertRealContainment(full);
    return readFileSync(full, 'utf8');
  }

  /** Paths shown to the operator, relative to the current directory when possible. */
  display(full: string): string {
    const rel = relative(process.cwd(), full);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : full;
  }
}
