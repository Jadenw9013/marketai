import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { GiError } from '../domain/errors.js';
import { isId } from '../domain/ids.js';
import type { Store } from './store.js';

/**
 * Audience-separated logical layout, per assessment:
 *   <assessmentId>/internal/draft-v<N>.html|json        INTERNAL review copies (re-rendered)
 *   <assessmentId>/internal/approved-record-v<N>.json   INTERNAL assessment record of an approved version (write-once)
 *   <assessmentId>/client/report-v<N>.html|json         client-facing report of an approved version (write-once)
 *   <assessmentId>/client/CURRENT.json                  designation of the current valid approved report;
 *                                                       removed whenever that approval stops being valid
 * Artifacts are stored privately in the database (gi.artifacts), in the same
 * transaction as the export record that references them. Immutability of
 * approved artifacts is enforced by a database trigger as well as here.
 */
export type ArtifactKind = 'draft' | 'record' | 'client';

const KIND_PATH: Record<ArtifactKind, { dir: 'internal' | 'client'; stem: string; exts: readonly string[] }> = {
  draft: { dir: 'internal', stem: 'draft', exts: ['html', 'json'] },
  record: { dir: 'internal', stem: 'approved-record', exts: ['json'] },
  client: { dir: 'client', stem: 'report', exts: ['html', 'json'] },
};

const PATH_RE = /^(as_[a-f0-9]{16})\/(internal|client)\/([a-zA-Z0-9.-]{1,80})$/;

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

function parsePath(path: string): { assessmentId: string; audience: 'internal' | 'client'; file: string } {
  const m = PATH_RE.exec(path);
  if (!m || m[3]!.includes('..')) throw new GiError('UNSAFE_PATH', 'Artifact paths are built only from application-issued IDs.');
  return { assessmentId: m[1]!, audience: m[2] as 'internal' | 'client', file: m[3]! };
}

function contentType(path: string): string {
  return path.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8';
}

/** Private artifact storage. Paths derive only from application-issued IDs and integers. */
export class ArtifactStore {
  constructor(private readonly store: Store) {}

  reportPath(assessmentId: string, kind: ArtifactKind, version: number, ext: 'html' | 'json'): string {
    if (!isId('assessment', assessmentId)) throw new GiError('UNSAFE_PATH', 'Artifact paths require an application-issued assessment ID.');
    if (!Number.isInteger(version) || version < 1 || version > 100_000) throw new GiError('UNSAFE_PATH', 'Invalid report version.');
    const spec = Object.hasOwn(KIND_PATH, kind) ? KIND_PATH[kind] : undefined;
    if (!spec || !spec.exts.includes(ext)) throw new GiError('UNSAFE_PATH', 'Invalid artifact kind.');
    return `${assessmentId}/${spec.dir}/${spec.stem}-v${version}.${ext}`;
  }

  currentPath(assessmentId: string): string {
    if (!isId('assessment', assessmentId)) throw new GiError('UNSAFE_PATH', 'Artifact paths require an application-issued assessment ID.');
    return `${assessmentId}/client/CURRENT.json`;
  }

  /** Mutable artifact (internal drafts). */
  async write(path: string, content: string): Promise<void> {
    const p = parsePath(path);
    const existing = await this.store.getArtifact(p.assessmentId, path);
    if (existing?.immutable) throw new GiError('ARTIFACT_IMMUTABLE', `Refusing to overwrite immutable artifact ${path}.`);
    await this.store.putArtifact({ assessmentId: p.assessmentId, path, audience: p.audience, contentType: contentType(path), content, sha256: sha256Hex(content), immutable: false });
  }

  /**
   * Historical approved artifacts are immutable. Writing identical bytes again is
   * a no-op; different bytes for an existing versioned artifact are refused.
   */
  async writeOnce(path: string, content: string): Promise<void> {
    const p = parsePath(path);
    const existing = await this.store.getArtifact(p.assessmentId, path);
    if (existing) {
      if (existing.sha256 === sha256Hex(content)) return;
      throw new GiError('ARTIFACT_IMMUTABLE', `Refusing to overwrite historical artifact ${path}: it already exists with different content.`);
    }
    await this.store.putArtifact({ assessmentId: p.assessmentId, path, audience: p.audience, contentType: contentType(path), content, sha256: sha256Hex(content), immutable: true });
  }

  /** Replace a small pointer artifact (CURRENT.json). */
  async replace(path: string, content: string): Promise<void> {
    await this.write(path, content);
  }

  async remove(path: string): Promise<boolean> {
    const p = parsePath(path);
    const existing = await this.store.getArtifact(p.assessmentId, path);
    if (!existing) return false;
    if (existing.immutable) throw new GiError('ARTIFACT_IMMUTABLE', `Refusing to delete immutable artifact ${path}.`);
    return this.store.deleteArtifact(p.assessmentId, path);
  }

  async read(path: string): Promise<string> {
    const p = parsePath(path);
    const row = await this.store.getArtifact(p.assessmentId, path);
    if (!row) throw new GiError('NOT_FOUND', `Artifact ${path} not found.`);
    return row.content;
  }

  async get(path: string): Promise<{ content: string; contentType: string; sha256: string; audience: 'internal' | 'client'; immutable: boolean } | null> {
    const p = parsePath(path);
    const row = await this.store.getArtifact(p.assessmentId, path);
    if (!row) return null;
    return { content: row.content, contentType: row.content_type, sha256: row.sha256, audience: row.audience, immutable: row.immutable };
  }

  display(path: string): string {
    return path;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * A local directory the CLI copies artifacts into for the operator. Paths are
 * the same ID-derived logical paths, checked for containment after resolving
 * symlinks and junctions (not by stripping "../" strings).
 */
export class LocalCopyDir {
  readonly root: string;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.root = realpathSync(root);
  }

  pathFor(logicalPath: string): string {
    parsePath(logicalPath);
    const full = resolve(this.root, join(...logicalPath.split('/')));
    if (!isWithin(this.root, full)) throw new GiError('UNSAFE_PATH', 'Artifact path escapes the copy directory.');
    return full;
  }

  write(logicalPath: string, content: string): string {
    const full = this.pathFor(logicalPath);
    let probe = dirname(full);
    while (!existsSync(probe) && isWithin(this.root, probe) && probe !== this.root) probe = dirname(probe);
    if (!isWithin(this.root, realpathSync(probe))) throw new GiError('UNSAFE_PATH', 'Copy directory resolves outside its root.');
    mkdirSync(dirname(full), { recursive: true });
    if (!isWithin(this.root, realpathSync(dirname(full)))) throw new GiError('UNSAFE_PATH', 'Copy directory resolves outside its root.');
    if (existsSync(full) && lstatSync(full).isSymbolicLink()) throw new GiError('UNSAFE_PATH', 'Refusing to write through a symbolic link.');
    writeFileSync(full, content, 'utf8');
    return full;
  }
}
