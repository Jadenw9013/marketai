import { GiError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { EvidenceRecordSchema, type EvidenceRecord, type ReportContent } from '../domain/schemas.js';
import { assertTransition, type Actor, type AssessmentState } from '../domain/states.js';
import type { Db } from './db.js';

export interface WorkspaceRow {
  id: string;
  name: string;
  per_run_budget_usd: number;
  total_budget_usd: number;
  live_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export type MemberRole = 'owner' | 'reviewer' | 'viewer';

export interface UserRow {
  id: string;
  auth_subject: string;
  email: string;
  display_name: string;
  created_at: string;
}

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
  synthetic: boolean;
  input_json: string;
  journey: string;
  objective: string;
  goal_confirmed: boolean;
  state: AssessmentState;
  limits_json: string;
  versions_json: string;
  identity_choice_json: string | null;
  scope_proposal_json: string | null;
  scope_confirmation_json: string | null;
  failure_reason: string | null;
  run_secret: string;
  created_by: string | null;
  rerun_of: string | null;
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
  reviewer_user_id: string | null;
  note: string | null;
  review_minutes: number | null;
  approved_at: string;
  evidence_set_hash: string;
  manifest_id: string;
  manifest_hash: string;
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
  exported_by: string | null;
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
  started_at: string;
  ended_at: string | null;
  failure_reason: string | null;
}

export interface ModelCallRow {
  role: string;
  attempt: number;
  model_id: string;
  request_hash: string;
  response_text: string;
  parse_ok: boolean;
  issues_json: string;
  input_tokens: number;
  output_tokens: number;
  tokens_estimated: boolean;
  stop_reason: string | null;
  cost_usd: number;
  created_at: string;
}

export interface JobRow {
  id: string;
  workspace_id: string;
  assessment_id: string;
  kind: 'run_assessment';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  attempts: number;
  max_attempts: number;
  run_after: string;
  lease_owner: string | null;
  lease_until: string | null;
  heartbeat_at: string | null;
  progress_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface LedgerRow {
  id: string;
  workspace_id: string;
  assessment_id: string | null;
  provider: string;
  operation: string;
  idempotency_key: string;
  status: 'reserved' | 'settled' | 'released';
  reserved_usd: number;
  actual_usd: number | null;
  units_json: string;
  price_version: string;
  created_at: string;
  settled_at: string | null;
}

export interface ArtifactRow {
  assessment_id: string;
  path: string;
  audience: 'internal' | 'client';
  content_type: string;
  content: string;
  sha256: string;
  immutable: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Repository over the gi schema. Every write goes through a typed method with
 * parameterized SQL. Authorization is not decided here: callers reach
 * assessment-scoped methods only through the service layer, which first proves
 * the assessment belongs to the caller's workspace (src/service/).
 */
export class Store {
  constructor(
    readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private iso(): string {
    return this.now().toISOString();
  }

  private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
    return (await this.db.query<T>(sql, params))[0];
  }

  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.tx(fn);
  }

  /**
   * Check-then-write sequences (review actions, approve, export, identity,
   * cancel) run inside one transaction holding the assessment row lock
   * (SELECT … FOR UPDATE). A second writer on the same assessment waits for
   * the first to commit and then re-reads; with a lock timeout it fails with
   * BUSY and changes nothing.
   */
  writeTransaction<T>(assessmentId: string, fn: () => Promise<T>): Promise<T> {
    return this.db.tx(async () => {
      await this.lockAssessment(assessmentId);
      return fn();
    });
  }

  async lockAssessment(assessmentId: string): Promise<void> {
    const row = await this.one('SELECT id FROM gi.assessments WHERE id = $1 FOR UPDATE', [assessmentId]);
    if (!row) throw new GiError('NOT_FOUND', `Assessment ${assessmentId} not found.`);
  }

  // ------------------------------------------------------------ workspaces & users

  async ensureWorkspace(id: string, name: string): Promise<WorkspaceRow> {
    const now = this.iso();
    await this.db.query(`INSERT INTO gi.workspaces (id, name, created_at, updated_at) VALUES ($1, $2, $3, $3) ON CONFLICT (id) DO NOTHING`, [id, name, now]);
    return this.getWorkspace(id);
  }

  async createWorkspace(name: string): Promise<WorkspaceRow> {
    const id = newId('workspace');
    const now = this.iso();
    await this.db.query('INSERT INTO gi.workspaces (id, name, created_at, updated_at) VALUES ($1, $2, $3, $3)', [id, name, now]);
    return this.getWorkspace(id);
  }

  async getWorkspace(id: string): Promise<WorkspaceRow> {
    const row = await this.one<WorkspaceRow>('SELECT * FROM gi.workspaces WHERE id = $1', [id]);
    if (!row) throw new GiError('NOT_FOUND', 'Workspace not found.');
    return row;
  }

  async lockWorkspace(id: string): Promise<WorkspaceRow> {
    const row = await this.one<WorkspaceRow>('SELECT * FROM gi.workspaces WHERE id = $1 FOR UPDATE', [id]);
    if (!row) throw new GiError('NOT_FOUND', 'Workspace not found.');
    return row;
  }

  async updateWorkspaceSettings(id: string, s: { perRunBudgetUsd: number; totalBudgetUsd: number; liveEnabled: boolean }): Promise<void> {
    await this.db.query('UPDATE gi.workspaces SET per_run_budget_usd = $2, total_budget_usd = $3, live_enabled = $4, updated_at = $5 WHERE id = $1', [
      id,
      s.perRunBudgetUsd,
      s.totalBudgetUsd,
      s.liveEnabled,
      this.iso(),
    ]);
  }

  async upsertUser(authSubject: string, email: string, displayName: string): Promise<UserRow> {
    const existing = await this.one<UserRow>('SELECT * FROM gi.users WHERE auth_subject = $1', [authSubject]);
    if (existing) {
      if (existing.email !== email) await this.db.query('UPDATE gi.users SET email = $2 WHERE id = $1', [existing.id, email]);
      return { ...existing, email };
    }
    const id = newId('user');
    await this.db.query(
      'INSERT INTO gi.users (id, auth_subject, email, display_name, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (auth_subject) DO NOTHING',
      [id, authSubject, email, displayName, this.iso()],
    );
    const row = await this.one<UserRow>('SELECT * FROM gi.users WHERE auth_subject = $1', [authSubject]);
    if (!row) throw new GiError('NOT_FOUND', 'User could not be created.');
    return row;
  }

  async getUser(id: string): Promise<UserRow | undefined> {
    return this.one<UserRow>('SELECT * FROM gi.users WHERE id = $1', [id]);
  }

  async getUserBySubject(authSubject: string): Promise<UserRow | undefined> {
    return this.one<UserRow>('SELECT * FROM gi.users WHERE auth_subject = $1', [authSubject]);
  }

  async getUserByEmail(email: string): Promise<UserRow | undefined> {
    return this.one<UserRow>('SELECT * FROM gi.users WHERE lower(email) = lower($1) ORDER BY created_at LIMIT 1', [email]);
  }

  async addMember(workspaceId: string, userId: string, role: MemberRole): Promise<void> {
    await this.db.query(
      `INSERT INTO gi.workspace_members (workspace_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [workspaceId, userId, role, this.iso()],
    );
  }

  async removeMember(workspaceId: string, userId: string): Promise<void> {
    await this.db.query('DELETE FROM gi.workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspaceId, userId]);
  }

  async membershipsForUser(userId: string): Promise<{ workspace_id: string; role: MemberRole; name: string }[]> {
    return this.db.query(
      `SELECT m.workspace_id, m.role, w.name FROM gi.workspace_members m JOIN gi.workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = $1 ORDER BY m.created_at, m.workspace_id`,
      [userId],
    );
  }

  async listMembers(workspaceId: string): Promise<{ user_id: string; email: string; display_name: string; role: MemberRole }[]> {
    return this.db.query(
      `SELECT m.user_id, u.email, u.display_name, m.role FROM gi.workspace_members m JOIN gi.users u ON u.id = m.user_id
       WHERE m.workspace_id = $1 ORDER BY m.created_at`,
      [workspaceId],
    );
  }

  async createLocalAccount(email: string, passwordHash: string): Promise<string> {
    const id = `local_${newId('user').slice(4)}`;
    await this.db.query('INSERT INTO gi.local_accounts (id, email, password_hash, created_at) VALUES ($1, lower($2), $3, $4)', [id, email, passwordHash, this.iso()]);
    return id;
  }

  async getLocalAccount(email: string): Promise<{ id: string; email: string; password_hash: string } | undefined> {
    return this.one('SELECT id, email, password_hash FROM gi.local_accounts WHERE email = lower($1)', [email]);
  }

  async getLocalAccountById(id: string): Promise<{ id: string; email: string } | undefined> {
    return this.one('SELECT id, email FROM gi.local_accounts WHERE id = $1', [id]);
  }

  async countLocalAccounts(): Promise<number> {
    const r = await this.one<{ n: number }>('SELECT COUNT(*)::int AS n FROM gi.local_accounts', []);
    return Number(r?.n ?? 0);
  }

  async setLocalPassword(email: string, passwordHash: string): Promise<void> {
    await this.db.query('UPDATE gi.local_accounts SET password_hash = $2 WHERE email = lower($1)', [email, passwordHash]);
  }

  async audit(e: { workspaceId: string | null; userId: string | null; action: string; target?: string | null; detail?: unknown }): Promise<void> {
    await this.db.query('INSERT INTO gi.audit_log (workspace_id, user_id, action, target, detail_json, at) VALUES ($1, $2, $3, $4, $5, $6)', [
      e.workspaceId,
      e.userId,
      e.action,
      e.target ?? null,
      JSON.stringify(e.detail ?? {}),
      this.iso(),
    ]);
  }

  async listAudit(workspaceId: string, limit = 100): Promise<{ action: string; target: string | null; user_id: string | null; detail_json: string; at: string }[]> {
    return this.db.query('SELECT action, target, user_id, detail_json, at FROM gi.audit_log WHERE workspace_id = $1 ORDER BY seq DESC LIMIT $2', [workspaceId, limit]);
  }

  // ------------------------------------------------------------ businesses

  async insertBusiness(workspaceId: string, b: { name: string; domain: string; location: string; entityStatus: string }): Promise<string> {
    const id = newId('business');
    await this.db.query(
      `INSERT INTO gi.businesses (id, workspace_id, name, canonical_domain, location, entity_status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, workspaceId, b.name, b.domain, b.location, b.entityStatus, this.iso()],
    );
    return id;
  }

  async getBusiness(id: string): Promise<BusinessRow> {
    const row = await this.one<BusinessRow>('SELECT * FROM gi.businesses WHERE id = $1', [id]);
    if (!row) throw new GiError('NOT_FOUND', `Business ${id} not found.`);
    return row;
  }

  async updateBusinessIdentity(id: string, status: string, corroboration: string[], correction?: unknown): Promise<void> {
    const row = await this.getBusiness(id);
    const corrections = JSON.parse(row.operator_corrections_json) as unknown[];
    if (correction !== undefined) corrections.push(correction);
    await this.db.query('UPDATE gi.businesses SET entity_status = $2, corroboration_json = $3, operator_corrections_json = $4 WHERE id = $1', [
      id,
      status,
      JSON.stringify(corroboration),
      JSON.stringify(corrections),
    ]);
  }

  // ------------------------------------------------------------ assessments

  async insertAssessment(a: {
    workspaceId: string;
    businessId: string;
    sourceMode: 'fixture' | 'live';
    fixtureCaseId: string | null;
    synthetic: boolean;
    input: unknown;
    journey: string;
    objective: string;
    limits: unknown;
    versions: unknown;
    runSecret: string;
    createdBy: string | null;
    rerunOf: string | null;
  }): Promise<string> {
    const id = newId('assessment');
    const now = this.iso();
    await this.db.query(
      `INSERT INTO gi.assessments (id, workspace_id, business_id, source_mode, fixture_case_id, synthetic, input_json,
         journey, objective, goal_confirmed, state, limits_json, versions_json, run_secret, created_by, rerun_of, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, 'created', $10, $11, $12, $13, $14, $15, $15)`,
      [
        id,
        a.workspaceId,
        a.businessId,
        a.sourceMode,
        a.fixtureCaseId,
        a.synthetic,
        JSON.stringify(a.input),
        a.journey,
        a.objective,
        JSON.stringify(a.limits),
        JSON.stringify(a.versions),
        a.runSecret,
        a.createdBy,
        a.rerunOf,
        now,
      ],
    );
    return id;
  }

  async getAssessment(id: string): Promise<AssessmentRow> {
    const row = await this.one<AssessmentRow>('SELECT * FROM gi.assessments WHERE id = $1', [id]);
    if (!row) throw new GiError('NOT_FOUND', `Assessment ${id} not found.`);
    return row;
  }

  /** Workspace-scoped lookup: an assessment in another workspace is indistinguishable from a missing one. */
  async getAssessmentInWorkspace(workspaceId: string, id: string): Promise<AssessmentRow | undefined> {
    return this.one<AssessmentRow>('SELECT * FROM gi.assessments WHERE id = $1 AND workspace_id = $2', [id, workspaceId]);
  }

  async listAssessments(workspaceId?: string): Promise<AssessmentRow[]> {
    if (workspaceId) return this.db.query<AssessmentRow>('SELECT * FROM gi.assessments WHERE workspace_id = $1 ORDER BY created_at DESC, seq DESC', [workspaceId]);
    return this.db.query<AssessmentRow>('SELECT * FROM gi.assessments ORDER BY created_at DESC, seq DESC');
  }

  async listAssessmentSummaries(
    workspaceId: string,
  ): Promise<(AssessmentRow & { business_name: string; canonical_domain: string; location: string; latest_version: number | null; approvals: number })[]> {
    return this.db.query(
      `SELECT a.*, b.name AS business_name, b.canonical_domain, b.location,
              (SELECT MAX(version) FROM gi.report_versions r WHERE r.assessment_id = a.id) AS latest_version,
              (SELECT COUNT(*)::int FROM gi.approvals p WHERE p.assessment_id = a.id) AS approvals
       FROM gi.assessments a JOIN gi.businesses b ON b.id = a.business_id
       WHERE a.workspace_id = $1 ORDER BY a.created_at DESC, a.seq DESC LIMIT 500`,
      [workspaceId],
    );
  }

  /** The only way to change state: validates the transition and the actor, and audits it. */
  async transition(id: string, to: AssessmentState, actor: Actor, reason: string): Promise<void> {
    await this.db.tx(async () => {
      const current = await this.one<AssessmentRow>('SELECT * FROM gi.assessments WHERE id = $1 FOR UPDATE', [id]);
      if (!current) throw new GiError('NOT_FOUND', `Assessment ${id} not found.`);
      assertTransition(current.state, to, actor);
      const now = this.iso();
      await this.db.query('UPDATE gi.assessments SET state = $2, updated_at = $3 WHERE id = $1', [id, to, now]);
      await this.db.query('INSERT INTO gi.assessment_events (assessment_id, from_state, to_state, actor_json, reason, at) VALUES ($1, $2, $3, $4, $5, $6)', [
        id,
        current.state,
        to,
        JSON.stringify(actor),
        reason.slice(0, 2000),
        now,
      ]);
    });
  }

  async setFailureReason(id: string, reason: string | null): Promise<void> {
    await this.db.query('UPDATE gi.assessments SET failure_reason = $2, updated_at = $3 WHERE id = $1', [id, reason, this.iso()]);
  }

  async setIdentityChoice(id: string, choice: { candidateId: string; note: string; reviewer: string; at: string }): Promise<void> {
    await this.db.query('UPDATE gi.assessments SET identity_choice_json = $2 WHERE id = $1', [id, JSON.stringify(choice)]);
  }

  async setScopeConfirmation(id: string, input: unknown, confirmation: unknown): Promise<void> {
    await this.db.query('UPDATE gi.assessments SET input_json = $2, scope_confirmation_json = $3, updated_at = $4 WHERE id = $1', [
      id,
      JSON.stringify(input),
      JSON.stringify(confirmation),
      this.iso(),
    ]);
  }

  async setScopeProposal(id: string, proposal: unknown): Promise<void> {
    await this.db.query('UPDATE gi.assessments SET scope_proposal_json = $2, updated_at = $3 WHERE id = $1', [id, JSON.stringify(proposal), this.iso()]);
  }

  async listEvents(id: string): Promise<{ from_state: string; to_state: string; actor_json: string; reason: string; at: string }[]> {
    return this.db.query('SELECT from_state, to_state, actor_json, reason, at FROM gi.assessment_events WHERE assessment_id = $1 ORDER BY seq', [id]);
  }

  // ------------------------------------------------------------ comparators & identity

  async addComparator(assessmentId: string, businessId: string, position: number, rationale: string): Promise<void> {
    await this.db.query('INSERT INTO gi.assessment_comparators (assessment_id, business_id, position, rationale) VALUES ($1, $2, $3, $4)', [
      assessmentId,
      businessId,
      position,
      rationale,
    ]);
  }

  async listComparators(assessmentId: string): Promise<{ business_id: string; position: number; rationale: string }[]> {
    return this.db.query('SELECT business_id, position, rationale FROM gi.assessment_comparators WHERE assessment_id = $1 ORDER BY position', [assessmentId]);
  }

  async upsertCandidate(assessmentId: string, candidateKey: string, record: unknown, disposition: string, reason: string): Promise<string> {
    const existing = await this.one<{ id: string }>('SELECT id FROM gi.identity_candidates WHERE assessment_id = $1 AND candidate_key = $2', [assessmentId, candidateKey]);
    if (existing) {
      await this.db.query('UPDATE gi.identity_candidates SET disposition = $2, reason = $3, record_json = $4 WHERE id = $1', [
        existing.id,
        disposition,
        reason,
        JSON.stringify(record),
      ]);
      return existing.id;
    }
    const id = newId('candidate');
    await this.db.query('INSERT INTO gi.identity_candidates (id, assessment_id, candidate_key, record_json, disposition, reason) VALUES ($1, $2, $3, $4, $5, $6)', [
      id,
      assessmentId,
      candidateKey,
      JSON.stringify(record),
      disposition,
      reason,
    ]);
    return id;
  }

  async listCandidates(assessmentId: string): Promise<{ id: string; candidate_key: string; record_json: string; disposition: string; reason: string }[]> {
    return this.db.query('SELECT id, candidate_key, record_json, disposition, reason FROM gi.identity_candidates WHERE assessment_id = $1 ORDER BY seq', [assessmentId]);
  }

  // ------------------------------------------------------------ manifests

  async insertManifest(assessmentId: string, content: unknown, hash: string, reason: string): Promise<{ id: string; revision: number }> {
    const prev = await this.one<{ r: number | null }>('SELECT MAX(revision) AS r FROM gi.manifests WHERE assessment_id = $1', [assessmentId]);
    const revision = (prev?.r ?? 0) + 1;
    const id = newId('manifest');
    await this.db.query('INSERT INTO gi.manifests (id, assessment_id, revision, content_json, hash, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      id,
      assessmentId,
      revision,
      JSON.stringify(content),
      hash,
      reason,
      this.iso(),
    ]);
    return { id, revision };
  }

  async latestManifest(assessmentId: string): Promise<{ id: string; revision: number; content_json: string; hash: string; created_at: string } | undefined> {
    return this.one('SELECT id, revision, content_json, hash, created_at FROM gi.manifests WHERE assessment_id = $1 ORDER BY revision DESC LIMIT 1', [assessmentId]);
  }

  // ------------------------------------------------------------ collection steps

  async findStepByKey(idempotencyKey: string): Promise<CollectionStepRow | undefined> {
    return this.one('SELECT * FROM gi.collection_steps WHERE idempotency_key = $1', [idempotencyKey]);
  }

  async insertStep(s: { assessmentId: string; adapter: string; sourceId: string; inputHash: string; idempotencyKey: string; reservedUsd: number }): Promise<string> {
    const id = newId('collectionStep');
    await this.db.query(
      `INSERT INTO gi.collection_steps (id, assessment_id, adapter, source_id, input_hash, idempotency_key, status, attempts, reserved_usd, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'running', 0, $7, $8)`,
      [id, s.assessmentId, s.adapter, s.sourceId, s.inputHash, s.idempotencyKey, s.reservedUsd, this.iso()],
    );
    return id;
  }

  /** Persist provider task IDs immediately after each attempt. */
  async recordStepAttempt(id: string, attempts: number, providerTaskId: string | null): Promise<void> {
    await this.db.query('UPDATE gi.collection_steps SET attempts = $2, provider_task_id = COALESCE($3, provider_task_id) WHERE id = $1', [id, attempts, providerTaskId]);
  }

  async finishStep(id: string, status: 'completed' | 'failed' | 'blocked', observedUsd: number, failureReason: string | null): Promise<void> {
    await this.db.query('UPDATE gi.collection_steps SET status = $2, observed_usd = $3, ended_at = $4, failure_reason = $5 WHERE id = $1', [
      id,
      status,
      observedUsd,
      this.iso(),
      failureReason,
    ]);
  }

  async listSteps(assessmentId: string): Promise<CollectionStepRow[]> {
    return this.db.query('SELECT * FROM gi.collection_steps WHERE assessment_id = $1 ORDER BY seq', [assessmentId]);
  }

  // ------------------------------------------------------------ evidence

  async insertEvidence(record: EvidenceRecord): Promise<void> {
    const ev = EvidenceRecordSchema.parse(record);
    await this.db.query(
      `INSERT INTO gi.evidence (id, assessment_id, key, subject_business_id, subject_role, status, record_json, content_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [ev.id, ev.assessmentId, ev.key, ev.subjectBusinessId, ev.subjectRole, ev.status, JSON.stringify(ev), ev.contentHash, ev.createdAt],
    );
  }

  async listEvidence(assessmentId: string): Promise<EvidenceRecord[]> {
    const rows = await this.db.query<{ record_json: string }>('SELECT record_json FROM gi.evidence WHERE assessment_id = $1 ORDER BY seq', [assessmentId]);
    return rows.map((r) => EvidenceRecordSchema.parse(JSON.parse(r.record_json)));
  }

  async hasEvidenceKey(assessmentId: string, key: string): Promise<boolean> {
    return !!(await this.one('SELECT 1 AS x FROM gi.evidence WHERE assessment_id = $1 AND key = $2', [assessmentId, key]));
  }

  /** Only reveals which assessment an ID belongs to, for precise validation errors. */
  async lookupEvidenceOwner(id: string): Promise<{ assessmentId: string } | null> {
    const row = await this.one<{ assessment_id: string }>('SELECT assessment_id FROM gi.evidence WHERE id = $1', [id]);
    return row ? { assessmentId: row.assessment_id } : null;
  }

  // ------------------------------------------------------------ model calls & usage

  async insertModelCall(
    assessmentId: string,
    c: {
      role: string;
      attempt: number;
      modelId: string;
      requestHash: string;
      responseText: string;
      parseOk: boolean;
      issues: string[];
      inputTokens: number;
      outputTokens: number;
      estimated: boolean;
      stopReason?: string | null;
      costUsd?: number;
    },
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO gi.model_calls (id, assessment_id, role, attempt, model_id, request_hash, response_text, parse_ok, issues_json,
         input_tokens, output_tokens, tokens_estimated, stop_reason, cost_usd, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        newId('modelCall'),
        assessmentId,
        c.role,
        c.attempt,
        c.modelId,
        c.requestHash,
        c.responseText,
        c.parseOk,
        JSON.stringify(c.issues),
        c.inputTokens,
        c.outputTokens,
        c.estimated,
        c.stopReason ?? null,
        c.costUsd ?? 0,
        this.iso(),
      ],
    );
  }

  async listModelCalls(assessmentId: string): Promise<ModelCallRow[]> {
    return this.db.query(
      `SELECT role, attempt, model_id, request_hash, response_text, parse_ok, issues_json, input_tokens, output_tokens,
              tokens_estimated, stop_reason, cost_usd, created_at
       FROM gi.model_calls WHERE assessment_id = $1 ORDER BY seq`,
      [assessmentId],
    );
  }

  /** A recorded response for exactly this request (resume after an interrupted run). */
  async findModelCall(assessmentId: string, requestHash: string): Promise<ModelCallRow | undefined> {
    return this.one(
      `SELECT role, attempt, model_id, request_hash, response_text, parse_ok, issues_json, input_tokens, output_tokens,
              tokens_estimated, stop_reason, cost_usd, created_at
       FROM gi.model_calls WHERE assessment_id = $1 AND request_hash = $2 ORDER BY seq DESC LIMIT 1`,
      [assessmentId, requestHash],
    );
  }

  async upsertUsage(
    assessmentId: string,
    u: { modelRequests: number; inputTokens: number; outputTokens: number; estimated: boolean; providerCalls: number; estimatedCostUsd: number; priceConfigVersion: string; elapsedMs: number },
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO gi.run_usage (assessment_id, model_requests, model_input_tokens, model_output_tokens, tokens_estimated, provider_calls,
         estimated_cost_usd, price_config_version, elapsed_ms, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (assessment_id) DO UPDATE SET
         model_requests = gi.run_usage.model_requests + EXCLUDED.model_requests,
         model_input_tokens = gi.run_usage.model_input_tokens + EXCLUDED.model_input_tokens,
         model_output_tokens = gi.run_usage.model_output_tokens + EXCLUDED.model_output_tokens,
         tokens_estimated = gi.run_usage.tokens_estimated OR EXCLUDED.tokens_estimated,
         provider_calls = gi.run_usage.provider_calls + EXCLUDED.provider_calls,
         estimated_cost_usd = gi.run_usage.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
         price_config_version = EXCLUDED.price_config_version,
         elapsed_ms = gi.run_usage.elapsed_ms + EXCLUDED.elapsed_ms,
         updated_at = EXCLUDED.updated_at`,
      [assessmentId, u.modelRequests, u.inputTokens, u.outputTokens, u.estimated, u.providerCalls, u.estimatedCostUsd, u.priceConfigVersion, Math.round(u.elapsedMs), this.iso()],
    );
  }

  async setReviewMinutes(assessmentId: string, minutes: number): Promise<void> {
    await this.db.query('UPDATE gi.run_usage SET review_minutes = COALESCE(review_minutes, 0) + $2 WHERE assessment_id = $1', [assessmentId, minutes]);
  }

  async getUsage(assessmentId: string): Promise<Record<string, unknown> | undefined> {
    return this.one('SELECT * FROM gi.run_usage WHERE assessment_id = $1', [assessmentId]);
  }

  // ------------------------------------------------------------ reports, review, approval, export

  async insertReportVersion(content: ReportContent, hash: string): Promise<void> {
    await this.db.query(
      `INSERT INTO gi.report_versions (assessment_id, version, parent_version, content_json, content_hash, created_by, change_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [content.assessmentId, content.version, content.parentVersion, JSON.stringify(content), hash, content.createdBy, content.changeReason, content.createdAt],
    );
  }

  async latestReportVersion(assessmentId: string): Promise<ReportVersionRow | undefined> {
    return this.one('SELECT * FROM gi.report_versions WHERE assessment_id = $1 ORDER BY version DESC LIMIT 1', [assessmentId]);
  }

  async getReportVersion(assessmentId: string, version: number): Promise<ReportVersionRow | undefined> {
    return this.one('SELECT * FROM gi.report_versions WHERE assessment_id = $1 AND version = $2', [assessmentId, version]);
  }

  async listReportVersions(assessmentId: string): Promise<Omit<ReportVersionRow, 'content_json'>[]> {
    return this.db.query(
      'SELECT assessment_id, version, parent_version, content_hash, created_by, change_reason, created_at FROM gi.report_versions WHERE assessment_id = $1 ORDER BY version DESC',
      [assessmentId],
    );
  }

  async insertReviewDecision(d: {
    assessmentId: string;
    version: number;
    findingId: string;
    decision: string;
    reason: string | null;
    edits: unknown;
    reviewer: string;
    reviewerUserId?: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO gi.review_decisions (id, assessment_id, report_version, finding_id, decision, reason, edits_json, reviewer, reviewer_user_id, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [newId('reviewDecision'), d.assessmentId, d.version, d.findingId, d.decision, d.reason, JSON.stringify(d.edits), d.reviewer, d.reviewerUserId ?? null, this.iso()],
    );
  }

  async listReviewDecisions(
    assessmentId: string,
  ): Promise<{ report_version: number; finding_id: string; decision: string; reason: string | null; edits_json: string; reviewer: string; at: string }[]> {
    return this.db.query('SELECT report_version, finding_id, decision, reason, edits_json, reviewer, at FROM gi.review_decisions WHERE assessment_id = $1 ORDER BY seq', [
      assessmentId,
    ]);
  }

  async insertApproval(a: {
    assessmentId: string;
    version: number;
    contentHash: string;
    evidenceSetHash: string;
    manifestId: string;
    manifestHash: string;
    reviewer: string;
    reviewerUserId?: string | null;
    note: string | null;
    reviewMinutes: number | null;
  }): Promise<string> {
    const id = newId('approval');
    await this.db.query(
      `INSERT INTO gi.approvals (id, assessment_id, report_version, content_hash, evidence_set_hash, manifest_id, manifest_hash, reviewer, reviewer_user_id, note, review_minutes, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, a.assessmentId, a.version, a.contentHash, a.evidenceSetHash, a.manifestId, a.manifestHash, a.reviewer, a.reviewerUserId ?? null, a.note, a.reviewMinutes, this.iso()],
    );
    return id;
  }

  async latestApproval(assessmentId: string): Promise<ApprovalRow | undefined> {
    return this.one('SELECT * FROM gi.approvals WHERE assessment_id = $1 ORDER BY seq DESC LIMIT 1', [assessmentId]);
  }

  async listApprovals(assessmentId: string): Promise<ApprovalRow[]> {
    return this.db.query('SELECT * FROM gi.approvals WHERE assessment_id = $1 ORDER BY seq DESC', [assessmentId]);
  }

  async insertExport(e: {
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
    exportedBy?: string | null;
  }): Promise<string> {
    const id = newId('exportRecord');
    await this.db.query(
      `INSERT INTO gi.exports (id, assessment_id, report_version, content_hash, kind, html_path, json_path, exported_at, approval_id, record_path, html_sha256, json_sha256, record_sha256, exported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        e.assessmentId,
        e.version,
        e.contentHash,
        e.kind,
        e.htmlPath,
        e.jsonPath,
        this.iso(),
        e.approvalId ?? null,
        e.recordPath ?? null,
        e.htmlSha256 ?? null,
        e.jsonSha256 ?? null,
        e.recordSha256 ?? null,
        e.exportedBy ?? null,
      ],
    );
    return id;
  }

  async listExports(assessmentId: string): Promise<ExportRow[]> {
    return this.db.query('SELECT * FROM gi.exports WHERE assessment_id = $1 ORDER BY seq', [assessmentId]);
  }

  /** Approved exports whose client HTML, client JSON, or internal record has this SHA-256 (optionally within one workspace). */
  async findExportsBySha256(sha256: string, workspaceId?: string): Promise<ExportRow[]> {
    if (workspaceId) {
      return this.db.query(
        `SELECT e.* FROM gi.exports e JOIN gi.assessments a ON a.id = e.assessment_id
         WHERE e.kind = 'approved' AND a.workspace_id = $2 AND (e.html_sha256 = $1 OR e.json_sha256 = $1 OR e.record_sha256 = $1) ORDER BY e.seq`,
        [sha256, workspaceId],
      );
    }
    return this.db.query("SELECT * FROM gi.exports WHERE kind = 'approved' AND (html_sha256 = $1 OR json_sha256 = $1 OR record_sha256 = $1) ORDER BY seq", [sha256]);
  }

  // ------------------------------------------------------------ artifacts

  async getArtifact(assessmentId: string, path: string): Promise<ArtifactRow | undefined> {
    return this.one('SELECT * FROM gi.artifacts WHERE assessment_id = $1 AND path = $2', [assessmentId, path]);
  }

  async putArtifact(a: { assessmentId: string; path: string; audience: 'internal' | 'client'; contentType: string; content: string; sha256: string; immutable: boolean }): Promise<void> {
    const now = this.iso();
    await this.db.query(
      `INSERT INTO gi.artifacts (assessment_id, path, audience, content_type, content, sha256, immutable, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
       ON CONFLICT (assessment_id, path) DO UPDATE SET content = EXCLUDED.content, sha256 = EXCLUDED.sha256,
         content_type = EXCLUDED.content_type, immutable = EXCLUDED.immutable, updated_at = EXCLUDED.updated_at`,
      [a.assessmentId, a.path, a.audience, a.contentType, a.content, a.sha256, a.immutable, now],
    );
  }

  async deleteArtifact(assessmentId: string, path: string): Promise<boolean> {
    const rows = await this.db.query('DELETE FROM gi.artifacts WHERE assessment_id = $1 AND path = $2 RETURNING path', [assessmentId, path]);
    return rows.length > 0;
  }

  async listArtifacts(assessmentId: string): Promise<Omit<ArtifactRow, 'content'>[]> {
    return this.db.query(
      'SELECT assessment_id, path, audience, content_type, sha256, immutable, created_at, updated_at FROM gi.artifacts WHERE assessment_id = $1 ORDER BY path',
      [assessmentId],
    );
  }

  // ------------------------------------------------------------ jobs

  async enqueueJob(workspaceId: string, assessmentId: string): Promise<JobRow> {
    const now = this.iso();
    // At most one active job per assessment (partial unique index); a concurrent enqueue returns the existing job.
    await this.db.query(
      `INSERT INTO gi.jobs (id, workspace_id, assessment_id, kind, status, run_after, created_at, updated_at)
       VALUES ($1, $2, $3, 'run_assessment', 'queued', $4, $4, $4)
       ON CONFLICT (assessment_id) WHERE status IN ('queued', 'running') DO NOTHING`,
      [newId('job'), workspaceId, assessmentId, now],
    );
    return (await this.one<JobRow>("SELECT * FROM gi.jobs WHERE assessment_id = $1 AND status IN ('queued', 'running') ORDER BY seq DESC LIMIT 1", [assessmentId]))!;
  }

  /** Claim one due job: queued and due, or running with an expired lease (crashed worker). */
  async claimJob(owner: string, leaseMs: number): Promise<JobRow | undefined> {
    return this.db.tx(async () => {
      const now = this.iso();
      const job = await this.one<JobRow>(
        `SELECT * FROM gi.jobs
         WHERE (status = 'queued' AND run_after <= $1) OR (status = 'running' AND lease_until < $1)
         ORDER BY run_after, seq LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [now],
      );
      if (!job) return undefined;
      const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
      await this.db.query(`UPDATE gi.jobs SET status = 'running', attempts = attempts + 1, lease_owner = $2, lease_until = $3, heartbeat_at = $4, updated_at = $4 WHERE id = $1`, [
        job.id,
        owner,
        leaseUntil,
        now,
      ]);
      return { ...job, status: 'running', attempts: job.attempts + 1, lease_owner: owner, lease_until: leaseUntil, heartbeat_at: now };
    });
  }

  async heartbeatJob(id: string, owner: string, leaseMs: number, progress?: unknown): Promise<boolean> {
    const now = this.iso();
    const leaseUntil = new Date(this.now().getTime() + leaseMs).toISOString();
    const rows = await this.db.query(
      `UPDATE gi.jobs SET lease_until = $3, heartbeat_at = $4, updated_at = $4, progress_json = COALESCE($5, progress_json)
       WHERE id = $1 AND lease_owner = $2 AND status = 'running' RETURNING id`,
      [id, owner, leaseUntil, now, progress === undefined ? null : JSON.stringify(progress)],
    );
    return rows.length > 0;
  }

  async finishJob(id: string, owner: string, status: 'succeeded' | 'failed' | 'cancelled' | 'queued', opts: { error?: string | null; runAfterMs?: number } = {}): Promise<void> {
    const now = this.iso();
    const runAfter = new Date(this.now().getTime() + (opts.runAfterMs ?? 0)).toISOString();
    await this.db.query(
      `UPDATE gi.jobs SET status = $3, lease_owner = NULL, lease_until = NULL, last_error = $4, run_after = $5, updated_at = $6
       WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
      [id, owner, status, opts.error ?? null, runAfter, now],
    );
  }

  async cancelJobsFor(assessmentId: string): Promise<void> {
    await this.db.query(
      "UPDATE gi.jobs SET status = 'cancelled', lease_owner = NULL, lease_until = NULL, updated_at = $2 WHERE assessment_id = $1 AND status IN ('queued', 'running')",
      [assessmentId, this.iso()],
    );
  }

  async latestJob(assessmentId: string): Promise<JobRow | undefined> {
    return this.one('SELECT * FROM gi.jobs WHERE assessment_id = $1 ORDER BY seq DESC LIMIT 1', [assessmentId]);
  }

  async jobStats(): Promise<{ status: string; n: number; oldest: string | null }[]> {
    return this.db.query('SELECT status, COUNT(*)::int AS n, MIN(run_after) AS oldest FROM gi.jobs GROUP BY status ORDER BY status');
  }

  // ------------------------------------------------------------ spend ledger

  /** Spend counted against a cap: settled actual cost plus open worst-case reservations. */
  async ledgerTotals(workspaceId: string, assessmentId?: string): Promise<{ reserved: number; settled: number }> {
    const rows = await this.db.query<{ status: string; usd: number }>(
      `SELECT status, COALESCE(SUM(CASE WHEN status = 'settled' THEN actual_usd ELSE reserved_usd END), 0)::float8 AS usd
       FROM gi.usage_ledger WHERE workspace_id = $1 AND ($2::text IS NULL OR assessment_id = $2) AND status <> 'released' GROUP BY status`,
      [workspaceId, assessmentId ?? null],
    );
    return {
      reserved: Number(rows.find((r) => r.status === 'reserved')?.usd ?? 0),
      settled: Number(rows.find((r) => r.status === 'settled')?.usd ?? 0),
    };
  }

  async insertReservation(r: { workspaceId: string; assessmentId: string | null; provider: string; operation: string; idempotencyKey: string; reservedUsd: number; priceVersion: string }): Promise<string> {
    const id = newId('ledger');
    await this.db.query(
      `INSERT INTO gi.usage_ledger (id, workspace_id, assessment_id, provider, operation, idempotency_key, status, reserved_usd, price_version, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'reserved', $7, $8, $9)`,
      [id, r.workspaceId, r.assessmentId, r.provider, r.operation, r.idempotencyKey, r.reservedUsd, r.priceVersion, this.iso()],
    );
    return id;
  }

  async getReservationByKey(key: string): Promise<LedgerRow | undefined> {
    return this.one('SELECT * FROM gi.usage_ledger WHERE idempotency_key = $1', [key]);
  }

  async settleReservation(id: string, actualUsd: number, units: unknown): Promise<void> {
    await this.db.query("UPDATE gi.usage_ledger SET status = 'settled', actual_usd = $2, units_json = $3, settled_at = $4 WHERE id = $1 AND status = 'reserved'", [
      id,
      Math.max(0, actualUsd),
      JSON.stringify(units ?? {}),
      this.iso(),
    ]);
  }

  async releaseReservation(id: string, reason: string): Promise<void> {
    await this.db.query("UPDATE gi.usage_ledger SET status = 'released', actual_usd = 0, units_json = $2, settled_at = $3 WHERE id = $1 AND status = 'reserved'", [
      id,
      JSON.stringify({ releasedBecause: reason }),
      this.iso(),
    ]);
  }

  /** Reservations whose call outcome was never recorded (crashed worker). Settled at worst case. */
  async settleStaleReservations(olderThanIso: string): Promise<number> {
    const rows = await this.db.query(
      `UPDATE gi.usage_ledger SET status = 'settled', actual_usd = reserved_usd, units_json = '{"assumed":"worst_case_after_interruption"}', settled_at = $2
       WHERE status = 'reserved' AND created_at < $1 RETURNING id`,
      [olderThanIso, this.iso()],
    );
    return rows.length;
  }

  async listLedger(workspaceId: string, assessmentId?: string): Promise<LedgerRow[]> {
    return this.db.query('SELECT * FROM gi.usage_ledger WHERE workspace_id = $1 AND ($2::text IS NULL OR assessment_id = $2) ORDER BY seq DESC LIMIT 500', [
      workspaceId,
      assessmentId ?? null,
    ]);
  }

  // ------------------------------------------------------------ evaluation review

  async insertEvalReview(r: { workspaceId: string; caseId: string; referenceHash: string; verdict: string; note: string; userId: string }): Promise<void> {
    await this.db.query('INSERT INTO gi.eval_reviews (workspace_id, case_id, reference_hash, verdict, note, reviewer_user_id, at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      r.workspaceId,
      r.caseId,
      r.referenceHash,
      r.verdict,
      r.note,
      r.userId,
      this.iso(),
    ]);
  }

  async listEvalReviews(workspaceId: string): Promise<{ case_id: string; reference_hash: string; verdict: string; note: string; reviewer_user_id: string; at: string }[]> {
    return this.db.query('SELECT case_id, reference_hash, verdict, note, reviewer_user_id, at FROM gi.eval_reviews WHERE workspace_id = $1 ORDER BY seq DESC', [workspaceId]);
  }
}
