import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { GiError } from '../domain/errors.js';
import { DEFAULT_WORKSPACE_ID, newId } from '../domain/ids.js';
import { EvidenceRecordSchema, type EvidenceRecord, type ReportContent } from '../domain/schemas.js';
import { assertTransition, type Actor, type AssessmentState } from '../domain/states.js';
import { MIGRATIONS } from './migrations.js';

export interface BusinessRow {
  id: string;
  workspace_id: string;
  name: string;
  canonical_domain: string;
  location: string;
  entity_status: string;
  corroboration_json: string;
  operator_corrections_json: string;
}

export interface AssessmentRow {
  id: string;
  workspace_id: string;
  business_id: string;
  source_mode: 'fixture' | 'live';
  fixture_case_id: string | null;
  synthetic: number;
  input_json: string;
  journey: string;
  objective: string;
  goal_confirmed: number;
  state: AssessmentState;
  limits_json: string;
  versions_json: string;
  identity_choice_json: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReportVersionRow {
  assessment_id: string;
  version: number;
  parent_version: number | null;
  content_json: string;
  content_hash: string;
  created_by: string;
  change_reason: string;
  created_at: string;
}

export interface ApprovalRow {
  id: string;
  assessment_id: string;
  report_version: number;
  content_hash: string;
  reviewer: string;
  note: string | null;
  review_minutes: number | null;
  approved_at: string;
  /** Evidence and manifest state the approval was granted against (null only for pre-migration rows). */
  evidence_set_hash: string | null;
  manifest_id: string | null;
  manifest_hash: string | null;
}

export interface ExportRow {
  id: string;
  assessment_id: string;
  report_version: number;
  content_hash: string;
  kind: 'draft' | 'approved';
  html_path: string;
  json_path: string;
  exported_at: string;
  approval_id: string | null;
  record_path: string | null;
  html_sha256: string | null;
  json_sha256: string | null;
  record_sha256: string | null;
}

export interface StoreOptions {
  /** Milliseconds to wait for another connection's write lock before failing with BUSY. */
  busyTimeoutMs?: number;
}

export interface CollectionStepRow {
  id: string;
  assessment_id: string;
  adapter: string;
  source_id: string;
  idempotency_key: string;
  provider_task_id: string | null;
  status: string;
  attempts: number;
  reserved_usd: number;
  observed_usd: number | null;
  failure_reason: string | null;
}

/** Thin repository over SQLite. Every write goes through a typed method. */
export class Store {
  readonly db: Database.Database;

  constructor(path: string, private readonly now: () => Date = () => new Date(), opts: StoreOptions = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { timeout: opts.busyTimeoutMs ?? 5000 });
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
    this.ensureWorkspace();
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    const applied = new Set(
      (this.db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map((r) => r.id),
    );
    for (const m of MIGRATIONS) {
      if (applied.has(m.id)) continue;
      this.db.transaction(() => {
        this.db.exec(m.sql);
        this.db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)').run(m.id, m.name, this.iso());
      })();
    }
  }

  private ensureWorkspace(): void {
    this.db
      .prepare('INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?, ?, ?)')
      .run(DEFAULT_WORKSPACE_ID, 'Local agency workspace', this.iso());
  }

  transaction<T>(fn: () => T): T {
    return busyAsGiError(() => this.db.transaction(fn)());
  }

  /**
   * Check-then-write sequences (review actions, approve, export, identity) run
   * under BEGIN IMMEDIATE: the write lock is taken before the checks read, so
   * two gi processes cannot interleave a check and a write on the same data.
   * A second writer waits up to the busy timeout, then fails with BUSY and
   * changes nothing. Nested calls become savepoints of the outer transaction.
   */
  writeTransaction<T>(fn: () => T): T {
    return busyAsGiError(() => this.db.transaction(fn).immediate());
  }

  // ------------------------------------------------------------ businesses

  insertBusiness(b: { name: string; domain: string; location: string; entityStatus: string }): string {
    const id = newId('business');
    this.db
      .prepare(
        `INSERT INTO businesses (id, workspace_id, name, canonical_domain, location, entity_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, DEFAULT_WORKSPACE_ID, b.name, b.domain, b.location, b.entityStatus, this.iso());
    return id;
  }

  getBusiness(id: string): BusinessRow {
    const row = this.db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) as BusinessRow | undefined;
    if (!row) throw new GiError('NOT_FOUND', `Business ${id} not found.`);
    return row;
  }

  updateBusinessIdentity(id: string, status: string, corroboration: string[], correction?: unknown): void {
    const row = this.getBusiness(id);
    const corrections = JSON.parse(row.operator_corrections_json) as unknown[];
    if (correction !== undefined) corrections.push(correction);
    this.db
      .prepare('UPDATE businesses SET entity_status = ?, corroboration_json = ?, operator_corrections_json = ? WHERE id = ?')
      .run(status, JSON.stringify(corroboration), JSON.stringify(corrections), id);
  }

  // ------------------------------------------------------------ assessments

  insertAssessment(a: {
    businessId: string;
    sourceMode: 'fixture' | 'live';
    fixtureCaseId: string | null;
    synthetic: boolean;
    input: unknown;
    journey: string;
    objective: string;
    limits: unknown;
    versions: unknown;
  }): string {
    const id = newId('assessment');
    const now = this.iso();
    this.db
      .prepare(
        `INSERT INTO assessments (id, workspace_id, business_id, source_mode, fixture_case_id, synthetic, input_json,
           journey, objective, goal_confirmed, state, limits_json, versions_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'created', ?, ?, ?, ?)`,
      )
      .run(
        id,
        DEFAULT_WORKSPACE_ID,
        a.businessId,
        a.sourceMode,
        a.fixtureCaseId,
        a.synthetic ? 1 : 0,
        JSON.stringify(a.input),
        a.journey,
        a.objective,
        JSON.stringify(a.limits),
        JSON.stringify(a.versions),
        now,
        now,
      );
    return id;
  }

  getAssessment(id: string): AssessmentRow {
    const row = this.db.prepare('SELECT * FROM assessments WHERE id = ?').get(id) as AssessmentRow | undefined;
    if (!row) throw new GiError('NOT_FOUND', `Assessment ${id} not found.`);
    return row;
  }

  listAssessments(): AssessmentRow[] {
    return this.db.prepare('SELECT * FROM assessments ORDER BY created_at DESC, rowid DESC').all() as AssessmentRow[];
  }

  /** The only way to change state: validates the transition and the actor, and audits it. */
  transition(id: string, to: AssessmentState, actor: Actor, reason: string): void {
    this.transaction(() => {
      const current = this.getAssessment(id);
      assertTransition(current.state, to, actor);
      const now = this.iso();
      this.db.prepare('UPDATE assessments SET state = ?, updated_at = ? WHERE id = ?').run(to, now, id);
      this.db
        .prepare('INSERT INTO assessment_events (assessment_id, from_state, to_state, actor_json, reason, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, current.state, to, JSON.stringify(actor), reason, now);
    });
  }

  setFailureReason(id: string, reason: string | null): void {
    this.db.prepare('UPDATE assessments SET failure_reason = ?, updated_at = ? WHERE id = ?').run(reason, this.iso(), id);
  }

  setIdentityChoice(id: string, choice: { candidateId: string; note: string; reviewer: string; at: string }): void {
    this.db.prepare('UPDATE assessments SET identity_choice_json = ? WHERE id = ?').run(JSON.stringify(choice), id);
  }

  listEvents(id: string): { from_state: string; to_state: string; actor_json: string; reason: string; at: string }[] {
    return this.db.prepare('SELECT * FROM assessment_events WHERE assessment_id = ? ORDER BY id').all(id) as never;
  }

  // ------------------------------------------------------------ comparators & identity

  addComparator(assessmentId: string, businessId: string, position: number, rationale: string): void {
    this.db
      .prepare('INSERT INTO assessment_comparators (assessment_id, business_id, position, rationale) VALUES (?, ?, ?, ?)')
      .run(assessmentId, businessId, position, rationale);
  }

  listComparators(assessmentId: string): { business_id: string; position: number; rationale: string }[] {
    return this.db
      .prepare('SELECT business_id, position, rationale FROM assessment_comparators WHERE assessment_id = ? ORDER BY position')
      .all(assessmentId) as never;
  }

  upsertCandidate(assessmentId: string, candidateKey: string, record: unknown, disposition: string, reason: string): string {
    const existing = this.db
      .prepare('SELECT id FROM identity_candidates WHERE assessment_id = ? AND candidate_key = ?')
      .get(assessmentId, candidateKey) as { id: string } | undefined;
    if (existing) {
      this.db.prepare('UPDATE identity_candidates SET disposition = ?, reason = ?, record_json = ? WHERE id = ?').run(disposition, reason, JSON.stringify(record), existing.id);
      return existing.id;
    }
    const id = newId('candidate');
    this.db
      .prepare('INSERT INTO identity_candidates (id, assessment_id, candidate_key, record_json, disposition, reason) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, assessmentId, candidateKey, JSON.stringify(record), disposition, reason);
    return id;
  }

  listCandidates(assessmentId: string): { id: string; candidate_key: string; record_json: string; disposition: string; reason: string }[] {
    return this.db.prepare('SELECT * FROM identity_candidates WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as never;
  }

  // ------------------------------------------------------------ manifests

  insertManifest(assessmentId: string, content: unknown, hash: string, reason: string): { id: string; revision: number } {
    const prev = this.db.prepare('SELECT MAX(revision) AS r FROM manifests WHERE assessment_id = ?').get(assessmentId) as { r: number | null };
    const revision = (prev.r ?? 0) + 1;
    const id = newId('manifest');
    this.db
      .prepare('INSERT INTO manifests (id, assessment_id, revision, content_json, hash, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, assessmentId, revision, JSON.stringify(content), hash, reason, this.iso());
    return { id, revision };
  }

  latestManifest(assessmentId: string): { id: string; revision: number; content_json: string; hash: string } | undefined {
    return this.db
      .prepare('SELECT id, revision, content_json, hash FROM manifests WHERE assessment_id = ? ORDER BY revision DESC LIMIT 1')
      .get(assessmentId) as never;
  }

  // ------------------------------------------------------------ collection steps

  findStepByKey(idempotencyKey: string): CollectionStepRow | undefined {
    return this.db.prepare('SELECT * FROM collection_steps WHERE idempotency_key = ?').get(idempotencyKey) as never;
  }

  insertStep(s: { assessmentId: string; adapter: string; sourceId: string; inputHash: string; idempotencyKey: string; reservedUsd: number }): string {
    const id = newId('collectionStep');
    this.db
      .prepare(
        `INSERT INTO collection_steps (id, assessment_id, adapter, source_id, input_hash, idempotency_key, status, attempts, reserved_usd, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', 0, ?, ?)`,
      )
      .run(id, s.assessmentId, s.adapter, s.sourceId, s.inputHash, s.idempotencyKey, s.reservedUsd, this.iso());
    return id;
  }

  /** Persist provider task IDs immediately after each attempt. */
  recordStepAttempt(id: string, attempts: number, providerTaskId: string | null): void {
    this.db.prepare('UPDATE collection_steps SET attempts = ?, provider_task_id = COALESCE(?, provider_task_id) WHERE id = ?').run(attempts, providerTaskId, id);
  }

  finishStep(id: string, status: 'completed' | 'failed' | 'blocked', observedUsd: number, failureReason: string | null): void {
    this.db
      .prepare('UPDATE collection_steps SET status = ?, observed_usd = ?, ended_at = ?, failure_reason = ? WHERE id = ?')
      .run(status, observedUsd, this.iso(), failureReason, id);
  }

  listSteps(assessmentId: string): CollectionStepRow[] {
    return this.db.prepare('SELECT * FROM collection_steps WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as never;
  }

  // ------------------------------------------------------------ evidence

  insertEvidence(record: EvidenceRecord): void {
    const ev = EvidenceRecordSchema.parse(record);
    this.db
      .prepare(
        `INSERT INTO evidence (id, assessment_id, key, subject_business_id, subject_role, status, record_json, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ev.id, ev.assessmentId, ev.key, ev.subjectBusinessId, ev.subjectRole, ev.status, JSON.stringify(ev), ev.contentHash, ev.createdAt);
  }

  listEvidence(assessmentId: string): EvidenceRecord[] {
    const rows = this.db.prepare('SELECT record_json FROM evidence WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as { record_json: string }[];
    return rows.map((r) => EvidenceRecordSchema.parse(JSON.parse(r.record_json)));
  }

  hasEvidenceKey(assessmentId: string, key: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM evidence WHERE assessment_id = ? AND key = ?').get(assessmentId, key);
  }

  /** Only reveals which assessment an ID belongs to, for precise validation errors. */
  lookupEvidenceOwner(id: string): { assessmentId: string } | null {
    const row = this.db.prepare('SELECT assessment_id FROM evidence WHERE id = ?').get(id) as { assessment_id: string } | undefined;
    return row ? { assessmentId: row.assessment_id } : null;
  }

  // ------------------------------------------------------------ model calls & usage

  insertModelCall(assessmentId: string, c: {
    role: string; attempt: number; modelId: string; requestHash: string; responseText: string;
    parseOk: boolean; issues: string[]; inputTokens: number; outputTokens: number; estimated: boolean;
  }): void {
    this.db
      .prepare(
        `INSERT INTO model_calls (id, assessment_id, role, attempt, model_id, request_hash, response_text, parse_ok, issues_json,
           input_tokens, output_tokens, tokens_estimated, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newId('modelCall'), assessmentId, c.role, c.attempt, c.modelId, c.requestHash, c.responseText, c.parseOk ? 1 : 0,
        JSON.stringify(c.issues), c.inputTokens, c.outputTokens, c.estimated ? 1 : 0, this.iso());
  }

  listModelCalls(assessmentId: string): { role: string; attempt: number; model_id: string; parse_ok: number }[] {
    return this.db.prepare('SELECT role, attempt, model_id, parse_ok FROM model_calls WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as never;
  }

  upsertUsage(assessmentId: string, u: {
    modelRequests: number; inputTokens: number; outputTokens: number; estimated: boolean; providerCalls: number;
    estimatedCostUsd: number; priceConfigVersion: string; elapsedMs: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO run_usage (assessment_id, model_requests, model_input_tokens, model_output_tokens, tokens_estimated, provider_calls,
           estimated_cost_usd, price_config_version, elapsed_ms, updated_at)
         VALUES (@a, @mr, @it, @ot, @est, @pc, @cost, @pv, @el, @now)
         ON CONFLICT(assessment_id) DO UPDATE SET model_requests = model_requests + @mr, model_input_tokens = model_input_tokens + @it,
           model_output_tokens = model_output_tokens + @ot, tokens_estimated = MAX(tokens_estimated, @est), provider_calls = provider_calls + @pc,
           estimated_cost_usd = estimated_cost_usd + @cost, price_config_version = @pv, elapsed_ms = elapsed_ms + @el, updated_at = @now`,
      )
      .run({ a: assessmentId, mr: u.modelRequests, it: u.inputTokens, ot: u.outputTokens, est: u.estimated ? 1 : 0, pc: u.providerCalls,
        cost: u.estimatedCostUsd, pv: u.priceConfigVersion, el: u.elapsedMs, now: this.iso() });
  }

  setReviewMinutes(assessmentId: string, minutes: number): void {
    this.db.prepare('UPDATE run_usage SET review_minutes = COALESCE(review_minutes, 0) + ? WHERE assessment_id = ?').run(minutes, assessmentId);
  }

  getUsage(assessmentId: string): Record<string, unknown> | undefined {
    return this.db.prepare('SELECT * FROM run_usage WHERE assessment_id = ?').get(assessmentId) as never;
  }

  // ------------------------------------------------------------ reports, review, approval, export

  insertReportVersion(content: ReportContent, hash: string): void {
    this.db
      .prepare(
        `INSERT INTO report_versions (assessment_id, version, parent_version, content_json, content_hash, created_by, change_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(content.assessmentId, content.version, content.parentVersion, JSON.stringify(content), hash, content.createdBy, content.changeReason, content.createdAt);
  }

  latestReportVersion(assessmentId: string): ReportVersionRow | undefined {
    return this.db
      .prepare('SELECT * FROM report_versions WHERE assessment_id = ? ORDER BY version DESC LIMIT 1')
      .get(assessmentId) as never;
  }

  insertReviewDecision(d: { assessmentId: string; version: number; findingId: string; decision: string; reason: string | null; edits: unknown; reviewer: string }): void {
    this.db
      .prepare('INSERT INTO review_decisions (id, assessment_id, report_version, finding_id, decision, reason, edits_json, reviewer, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(newId('reviewDecision'), d.assessmentId, d.version, d.findingId, d.decision, d.reason, JSON.stringify(d.edits), d.reviewer, this.iso());
  }

  listReviewDecisions(assessmentId: string): { report_version: number; finding_id: string; decision: string; reason: string | null; reviewer: string; at: string }[] {
    return this.db.prepare('SELECT * FROM review_decisions WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as never;
  }

  insertApproval(a: {
    assessmentId: string;
    version: number;
    contentHash: string;
    evidenceSetHash: string;
    manifestId: string;
    manifestHash: string;
    reviewer: string;
    note: string | null;
    reviewMinutes: number | null;
  }): string {
    const id = newId('approval');
    this.db
      .prepare(
        `INSERT INTO approvals (id, assessment_id, report_version, content_hash, evidence_set_hash, manifest_id, manifest_hash, reviewer, note, review_minutes, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, a.assessmentId, a.version, a.contentHash, a.evidenceSetHash, a.manifestId, a.manifestHash, a.reviewer, a.note, a.reviewMinutes, this.iso());
    return id;
  }

  latestApproval(assessmentId: string): ApprovalRow | undefined {
    return this.db.prepare('SELECT * FROM approvals WHERE assessment_id = ? ORDER BY rowid DESC LIMIT 1').get(assessmentId) as never;
  }

  insertExport(e: {
    assessmentId: string;
    version: number;
    contentHash: string;
    kind: 'draft' | 'approved';
    htmlPath: string;
    jsonPath: string;
    approvalId?: string | null;
    recordPath?: string | null;
    htmlSha256?: string | null;
    jsonSha256?: string | null;
    recordSha256?: string | null;
  }): string {
    const id = newId('exportRecord');
    this.db
      .prepare(
        `INSERT INTO exports (id, assessment_id, report_version, content_hash, kind, html_path, json_path, exported_at, approval_id, record_path, html_sha256, json_sha256, record_sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, e.assessmentId, e.version, e.contentHash, e.kind, e.htmlPath, e.jsonPath, this.iso(),
        e.approvalId ?? null, e.recordPath ?? null, e.htmlSha256 ?? null, e.jsonSha256 ?? null, e.recordSha256 ?? null,
      );
    return id;
  }

  listExports(assessmentId: string): ExportRow[] {
    return this.db.prepare('SELECT * FROM exports WHERE assessment_id = ? ORDER BY rowid').all(assessmentId) as ExportRow[];
  }

  /** Approved exports whose client HTML, client JSON, or internal record has this SHA-256. */
  findExportsBySha256(sha256: string): ExportRow[] {
    return this.db
      .prepare("SELECT * FROM exports WHERE kind = 'approved' AND (html_sha256 = ? OR json_sha256 = ? OR record_sha256 = ?) ORDER BY rowid")
      .all(sha256, sha256, sha256) as ExportRow[];
  }
}

function busyAsGiError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_BUSY_SNAPSHOT')) {
      throw new GiError('BUSY', 'Another gi command is writing to this data directory. Nothing was changed; retry when it has finished.');
    }
    throw err;
  }
}
