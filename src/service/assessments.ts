import { z } from 'zod';
import type { App } from '../app.js';
import { liveReadiness } from '../config/env.js';
import { GiError } from '../domain/errors.js';
import { isId } from '../domain/ids.js';
import { DispositionSchema, type OperatorInput, type ReportContent } from '../domain/schemas.js';
import { REVIEWABLE_STATES } from '../domain/states.js';
import { normalizeDomain } from '../policy/url.js';
import {
  cancelAssessment,
  createAssessment,
  operatorConfirmScope,
  operatorRejectIdentity,
  operatorResolveIdentity,
} from '../pipeline/run.js';
import { spendSummary } from '../pipeline/spend.js';
import {
  approvalBlockers,
  approvalStatus,
  approve,
  currentApprovedReport,
  exportApproved,
  loadLatestVersion,
  refreshCurrentDesignation,
  verifyArtifact,
  VERIFY_MAX_BYTES,
} from '../reports/approval.js';
import { applyReviewAction, type ReviewAction } from '../reports/review.js';
import type { AssessmentRow } from '../storage/store.js';
import { requireRole, type WorkspaceContext } from './auth.js';
import { enqueueRun } from './worker.js';

/*
 * Every function here takes the caller's WorkspaceContext (derived from the
 * session and membership rows) and proves that the assessment belongs to
 * that workspace before reading or changing it. An assessment in another
 * workspace is reported exactly like a missing one.
 */

export async function loadOwned(app: App, ctx: WorkspaceContext, assessmentId: string): Promise<AssessmentRow> {
  if (!isId('assessment', assessmentId)) throw new GiError('NOT_FOUND', 'Assessment not found.');
  const row = await app.deps.store.getAssessmentInWorkspace(ctx.workspaceId, assessmentId);
  if (!row) throw new GiError('NOT_FOUND', 'Assessment not found.');
  return row;
}

/** Name recorded on reviews and approvals (and shown in client reports). The user id is recorded separately for audit; emails stay internal. */
const reviewerName = (ctx: WorkspaceContext) => ctx.principal.displayName;

// ------------------------------------------------------------------ create

export const NewAssessmentSchema = z.strictObject({
  businessName: z.string().trim().min(2).max(200),
  website: z.string().trim().min(4).max(500),
  location: z.string().trim().min(2).max(200),
  journey: z.enum(['request_quote', 'book_appointment']),
  objective: z.string().trim().min(10).max(600),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
});
export type NewAssessment = z.infer<typeof NewAssessmentSchema>;

/** Live assessment: only the homepage is known at creation; pages are proposed and confirmed before research. */
export async function createLiveAssessment(app: App, ctx: WorkspaceContext, raw: unknown): Promise<string> {
  requireRole(ctx, 'reviewer');
  const parsed = NewAssessmentSchema.safeParse(raw);
  if (!parsed.success) throw new GiError('INPUT_INVALID', 'Check the highlighted fields.', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  const n = parsed.data;
  const readiness = liveReadiness(app.config);
  if (!readiness.ready) throw new GiError('CREDENTIALS_MISSING', `Live research is not configured on this server (missing ${readiness.missing.join(', ')}).`);
  const ws = await app.deps.store.getWorkspace(ctx.workspaceId);
  if (!ws.live_enabled) throw new GiError('LIVE_DISABLED', 'Live research is turned off for this workspace. An owner can turn it on in Settings.');
  const domain = normalizeDomain(n.website);
  const homepage = `https://${domain}/`;
  const input: OperatorInput = {
    businessName: n.businessName,
    website: homepage,
    location: n.location,
    journey: n.journey,
    objective: n.objective,
    knownIdentifiers: n.phone || n.address ? { ...(n.phone ? { phone: n.phone } : {}), ...(n.address ? { address: n.address } : {}) } : undefined,
    pages: [{ key: 'home', url: homepage, role: 'home' }],
  };
  const id = await createAssessment(app.deps, input, { mode: 'live', fixtureId: null, synthetic: false, workspaceId: ctx.workspaceId, createdBy: ctx.principal.userId });
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'assessment.created', target: id, detail: { mode: 'live', domain } });
  await enqueueRun(app, ctx.workspaceId, id);
  return id;
}

/** Demo assessment from a synthetic fixture: no network, no spend, clearly labelled. */
export async function createDemoAssessment(app: App, ctx: WorkspaceContext, fixtureId: string): Promise<string> {
  requireRole(ctx, 'reviewer');
  const fx = app.getFixture(fixtureId);
  const id = await createAssessment(app.deps, fx.input, { mode: 'fixture', fixtureId: fx.id, synthetic: true, workspaceId: ctx.workspaceId, createdBy: ctx.principal.userId });
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'assessment.created', target: id, detail: { mode: 'demo', fixture: fx.id } });
  await enqueueRun(app, ctx.workspaceId, id);
  return id;
}

/** Re-run: a new assessment with the same confirmed scope (or demo fixture); history is kept. */
export async function rerunAssessment(app: App, ctx: WorkspaceContext, assessmentId: string): Promise<string> {
  requireRole(ctx, 'reviewer');
  const a = await loadOwned(app, ctx, assessmentId);
  let id: string;
  if (a.source_mode === 'fixture') {
    const fx = app.getFixture(a.fixture_case_id!);
    id = await createAssessment(app.deps, fx.input, { mode: 'fixture', fixtureId: fx.id, synthetic: true, workspaceId: ctx.workspaceId, createdBy: ctx.principal.userId, rerunOf: a.id });
  } else {
    const readiness = liveReadiness(app.config);
    if (!readiness.ready) throw new GiError('CREDENTIALS_MISSING', `Live research is not configured (missing ${readiness.missing.join(', ')}).`);
    const ws = await app.deps.store.getWorkspace(ctx.workspaceId);
    if (!ws.live_enabled) throw new GiError('LIVE_DISABLED', 'Live research is turned off for this workspace.');
    // Start again from the original operator input; identity and pages are re-confirmed before research.
    const input = JSON.parse(a.input_json) as OperatorInput;
    const home = input.pages.find((p) => p.role === 'home') ?? input.pages[0]!;
    id = await createAssessment(app.deps, { ...input, pages: [home], comparators: undefined }, {
      mode: 'live',
      fixtureId: null,
      synthetic: false,
      workspaceId: ctx.workspaceId,
      createdBy: ctx.principal.userId,
      rerunOf: a.id,
    });
  }
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'assessment.rerun', target: id, detail: { of: a.id } });
  await enqueueRun(app, ctx.workspaceId, id);
  return id;
}

// ------------------------------------------------------------------ read models

export async function listAssessments(app: App, ctx: WorkspaceContext) {
  return app.deps.store.listAssessmentSummaries(ctx.workspaceId);
}

export async function assessmentDetail(app: App, ctx: WorkspaceContext, assessmentId: string) {
  const a = await loadOwned(app, ctx, assessmentId);
  const { store } = app.deps;
  const [business, events, steps, job, usage, candidates, manifest, ledger, versions, approvals, exports] = await Promise.all([
    store.getBusiness(a.business_id),
    store.listEvents(a.id),
    store.listSteps(a.id),
    store.latestJob(a.id),
    store.getUsage(a.id),
    store.listCandidates(a.id),
    store.latestManifest(a.id),
    store.listLedger(ctx.workspaceId, a.id),
    store.listReportVersions(a.id),
    store.listApprovals(a.id),
    store.listExports(a.id),
  ]);
  const evidence = await store.listEvidence(a.id);
  const now = app.deps.now().getTime();
  const evidenceSummary = {
    total: evidence.length,
    ok: evidence.filter((e) => e.status === 'ok').length,
    notOk: evidence.filter((e) => e.status !== 'ok').length,
    expired: evidence.filter((e) => Date.parse(e.expiresAt) <= now).length,
    earliestExpiry: evidence.map((e) => e.expiresAt).sort()[0] ?? null,
  };
  const spent = ledger.reduce((s, l) => s + (l.status === 'settled' ? Number(l.actual_usd ?? 0) : l.status === 'reserved' ? Number(l.reserved_usd) : 0), 0);
  return { assessment: a, business, events, steps, job, usage, candidates, manifest, ledger, spentUsd: spent, versions, approvals, exports, evidenceSummary };
}

export async function evidenceFor(app: App, ctx: WorkspaceContext, assessmentId: string) {
  await loadOwned(app, ctx, assessmentId);
  return app.deps.store.listEvidence(assessmentId);
}

export async function reviewModel(app: App, ctx: WorkspaceContext, assessmentId: string) {
  const a = await loadOwned(app, ctx, assessmentId);
  const latest = await loadLatestVersion(app.deps, a.id);
  const { blockers } = latest ? await approvalBlockers(app.deps, a.id) : { blockers: [] as string[] };
  const status = latest ? await approvalStatus(app.deps, a.id) : null;
  const decisions = await app.deps.store.listReviewDecisions(a.id);
  return { assessment: a, latest, blockers, approval: status, decisions, reviewable: REVIEWABLE_STATES.has(a.state) };
}

export async function reportsModel(app: App, ctx: WorkspaceContext, assessmentId: string) {
  const a = await loadOwned(app, ctx, assessmentId);
  const { store } = app.deps;
  // Recompute the designation now (removes CURRENT.json if the approval stopped being valid).
  const designation = await refreshCurrentDesignation(app.deps, a.id);
  const [versions, approvals, exports, current, artifacts] = await Promise.all([
    store.listReportVersions(a.id),
    store.listApprovals(a.id),
    store.listExports(a.id),
    currentApprovedReport(app.deps, a.id),
    store.listArtifacts(a.id),
  ]);
  return { assessment: await store.getAssessment(a.id), versions, approvals, exports, current, designation, artifacts };
}

// ------------------------------------------------------------------ operator actions

export async function confirmScope(app: App, ctx: WorkspaceContext, assessmentId: string, raw: unknown): Promise<void> {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  await operatorConfirmScope(app.deps, assessmentId, raw, reviewerName(ctx));
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'assessment.scope_confirmed', target: assessmentId });
  await enqueueRun(app, ctx.workspaceId, assessmentId);
}

export async function resolveIdentity(app: App, ctx: WorkspaceContext, assessmentId: string, candidateId: string, note: string): Promise<void> {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  await operatorResolveIdentity(app.deps, assessmentId, candidateId, note, reviewerName(ctx));
  await enqueueRun(app, ctx.workspaceId, assessmentId);
}

export async function rejectIdentity(app: App, ctx: WorkspaceContext, assessmentId: string, note: string): Promise<void> {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  await operatorRejectIdentity(app.deps, assessmentId, note, reviewerName(ctx));
}

export async function cancel(app: App, ctx: WorkspaceContext, assessmentId: string, reason: string): Promise<void> {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  await cancelAssessment(app.deps, assessmentId, reason, reviewerName(ctx));
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'assessment.cancelled', target: assessmentId, detail: { reason } });
}

/** Retry: re-queue a run that stopped on a transient failure or yielded (never re-dispatches recorded work). */
export async function retryRun(app: App, ctx: WorkspaceContext, assessmentId: string): Promise<void> {
  requireRole(ctx, 'reviewer');
  const a = await loadOwned(app, ctx, assessmentId);
  if (!['created', 'resolving_identity', 'collecting', 'analyzing'].includes(a.state)) {
    throw new GiError('NOT_RUNNABLE', `Assessment is ${a.state}; there is nothing to resume. Use "Run again" to start a new assessment.`);
  }
  await enqueueRun(app, ctx.workspaceId, assessmentId);
}

export const ReviewActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('accept'), findingIds: z.array(z.string().regex(/^[OP]\d{1,2}$/)).min(1).max(30), reason: z.string().max(1000).nullable() }),
  z.strictObject({ type: z.literal('accept_pending'), reason: z.string().max(1000) }),
  z.strictObject({ type: z.literal('reject'), findingIds: z.array(z.string().regex(/^[OP]\d{1,2}$/)).min(1).max(30), reason: z.string().max(1000) }),
  z.strictObject({ type: z.literal('edit'), findingId: z.string().regex(/^[OP]\d{1,2}$/), changes: z.record(z.string(), z.unknown()), reason: z.string().max(1000) }),
  z.strictObject({ type: z.literal('outcome'), disposition: DispositionSchema, rationale: z.string().max(2000) }),
]);

export async function review(app: App, ctx: WorkspaceContext, assessmentId: string, raw: unknown) {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  const parsed = ReviewActionSchema.safeParse(raw);
  if (!parsed.success) throw new GiError('INPUT_INVALID', 'The review action is not valid.', parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`));
  const result = await applyReviewAction(app.deps, assessmentId, parsed.data as ReviewAction, reviewerName(ctx), ctx.principal.userId);
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: `review.${parsed.data.type}`, target: assessmentId, detail: { version: result.version } });
  return result;
}

export async function approveVersion(app: App, ctx: WorkspaceContext, assessmentId: string, opts: { version: number; hash: string; reviewMinutes: number | null; note: string | null }) {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  const r = await approve(app.deps, assessmentId, { ...opts, reviewer: reviewerName(ctx), reviewerUserId: ctx.principal.userId });
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'report.approved', target: assessmentId, detail: { version: r.version, hash: r.hash } });
  return r;
}

export async function exportReport(app: App, ctx: WorkspaceContext, assessmentId: string) {
  requireRole(ctx, 'reviewer');
  await loadOwned(app, ctx, assessmentId);
  const r = await exportApproved(app.deps, assessmentId, reviewerName(ctx), ctx.principal.userId);
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'report.exported', target: assessmentId, detail: { version: r.version } });
  return r;
}

/** Artifact content for download. Paths are app-issued; the assessment must belong to the caller's workspace. */
export async function readArtifact(app: App, ctx: WorkspaceContext, assessmentId: string, path: string) {
  await loadOwned(app, ctx, assessmentId);
  if (!path.startsWith(`${assessmentId}/`)) throw new GiError('NOT_FOUND', 'File not found.');
  const art = await app.deps.artifacts.get(path);
  if (!art) throw new GiError('NOT_FOUND', 'File not found.');
  return art;
}

export async function verifyUpload(app: App, ctx: WorkspaceContext, bytes: Buffer) {
  if (bytes.length > VERIFY_MAX_BYTES) throw new GiError('ARG_INVALID', 'File is too large to be a report.');
  return verifyArtifact(app.deps, bytes, ctx.workspaceId);
}

// ------------------------------------------------------------------ workspace settings

export const SettingsSchema = z.strictObject({
  perRunBudgetUsd: z.coerce.number().min(0).max(5),
  totalBudgetUsd: z.coerce.number().min(0).max(1000),
  liveEnabled: z.boolean(),
});

export async function updateSettings(app: App, ctx: WorkspaceContext, raw: unknown): Promise<void> {
  requireRole(ctx, 'owner');
  const s = SettingsSchema.parse(raw);
  await app.deps.store.updateWorkspaceSettings(ctx.workspaceId, s);
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'workspace.settings', target: ctx.workspaceId, detail: s });
}

export async function addMemberByEmail(app: App, ctx: WorkspaceContext, email: string, role: 'owner' | 'reviewer' | 'viewer'): Promise<void> {
  requireRole(ctx, 'owner');
  const user = await app.deps.store.getUserByEmail(email.trim());
  if (!user) throw new GiError('NOT_FOUND', 'No account with that email has signed in yet. Ask them to sign in once, then add them.');
  await app.deps.store.addMember(ctx.workspaceId, user.id, role);
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'member.added', target: user.id, detail: { role } });
}

export async function removeMember(app: App, ctx: WorkspaceContext, userId: string): Promise<void> {
  requireRole(ctx, 'owner');
  if (userId === ctx.principal.userId) throw new GiError('FORBIDDEN', 'You cannot remove yourself.');
  await app.deps.store.removeMember(ctx.workspaceId, userId);
  await app.deps.store.audit({ workspaceId: ctx.workspaceId, userId: ctx.principal.userId, action: 'member.removed', target: userId });
}

export async function settingsModel(app: App, ctx: WorkspaceContext) {
  const { store } = app.deps;
  const [workspace, members, audit, month] = await Promise.all([
    store.getWorkspace(ctx.workspaceId),
    store.listMembers(ctx.workspaceId),
    store.listAudit(ctx.workspaceId, 50),
    spendSummary(store, ctx.workspaceId, app.deps.now()),
  ]);
  return { workspace, members, audit, month };
}

export type ReportContentView = ReportContent;
