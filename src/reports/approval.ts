import { GiError } from '../domain/errors.js';
import { ReportContentSchema, type ReportContent } from '../domain/schemas.js';
import type { PipelineDeps } from '../pipeline/context.js';
import type { ApprovalRow } from '../storage/store.js';
import { computeEvidenceSetHash, contentHash } from './build.js';
import { renderReportHtml } from './html.js';
import { validateReportContent } from './report-validators.js';

export interface LoadedVersion {
  version: number;
  hash: string;
  content: ReportContent;
}

export function loadLatestVersion(deps: PipelineDeps, assessmentId: string): LoadedVersion | null {
  const row = deps.store.latestReportVersion(assessmentId);
  if (!row) return null;
  const content = ReportContentSchema.parse(JSON.parse(row.content_json));
  return { version: row.version, hash: row.content_hash, content };
}

/** Everything that must hold before a specific version may be approved or exported. */
export function approvalBlockers(deps: PipelineDeps, assessmentId: string): { blockers: string[]; latest: LoadedVersion | null; expired: number } {
  const { store } = deps;
  const blockers: string[] = [];
  const row = store.latestReportVersion(assessmentId);
  if (!row) return { blockers: ['No report version exists.'], latest: null, expired: 0 };
  let raw: unknown;
  try {
    raw = JSON.parse(row.content_json);
  } catch {
    return { blockers: ['Stored report content is not valid JSON.'], latest: null, expired: 0 };
  }
  const parsed = ReportContentSchema.safeParse(raw);
  if (!parsed.success) return { blockers: ['Stored report content fails the report schema.'], latest: null, expired: 0 };
  const content = parsed.data;
  const latest = { version: row.version, hash: row.content_hash, content };
  if (contentHash(content) !== row.content_hash) blockers.push('Stored report content does not match its recorded hash (possible tampering).');
  if (content.version !== row.version || content.assessmentId !== assessmentId) blockers.push('Report version metadata is inconsistent.');
  if (content.analysisStatus !== 'complete') blockers.push('Analysis was unavailable for this run; a partial report cannot be approved.');

  const business = store.getBusiness(store.getAssessment(assessmentId).business_id);
  if (business.entity_status !== 'confirmed' && business.entity_status !== 'operator_confirmed') {
    blockers.push('Business identity is not confirmed.');
  }
  const pending = [...content.observations, ...content.opportunities].filter((f) => f.review.decision === 'pending').map((f) => f.id);
  if (pending.length > 0) blockers.push(`${pending.length} finding(s) awaiting a review decision: ${pending.join(', ')}.`);
  if (content.outcome.setBy === 'system_fallback') blockers.push('The outcome was set by a system fallback; confirm or change it with "review outcome".');
  for (const i of validateReportContent(content)) blockers.push(`Validator ${i.code}${i.findingId ? ` on ${i.findingId}` : ''}: ${i.message}`);

  const evidence = store.listEvidence(assessmentId);
  if (computeEvidenceSetHash(evidence) !== content.evidenceSetHash) blockers.push('The evidence set changed after this report version was built.');
  const manifest = store.latestManifest(assessmentId);
  if (!manifest || manifest.hash !== content.scope.manifestHash || manifest.id !== content.scope.manifestId) {
    blockers.push('The manifest changed after this report version was built.');
  }
  const now = deps.now().getTime();
  const expired = evidence.filter((e) => Date.parse(e.expiresAt) <= now).length;
  if (expired > 0) blockers.push(`${expired} evidence record(s) have expired; the assessment must be revalidated.`);
  return { blockers, latest, expired };
}

export function approve(
  deps: PipelineDeps,
  assessmentId: string,
  opts: { version: number; hash: string; reviewer: string; reviewMinutes: number | null; note: string | null },
): { approvalId: string; version: number; hash: string } {
  const assessment = deps.store.getAssessment(assessmentId);
  if (assessment.state !== 'needs_review') {
    throw new GiError('NOT_REVIEWABLE', `Assessment is ${assessment.state}; only a report in needs_review can be approved.`);
  }
  const { blockers, latest } = approvalBlockers(deps, assessmentId);
  if (!latest) throw new GiError('NO_REPORT', 'No report version to approve.');
  if (opts.version !== latest.version) {
    throw new GiError('VERSION_MISMATCH', `You are approving version ${opts.version}, but the current version is ${latest.version}. Review the current version.`);
  }
  const h = opts.hash.trim().toLowerCase();
  if (!/^[a-f0-9]{12,64}$/.test(h) || !latest.hash.startsWith(h)) {
    throw new GiError('HASH_MISMATCH', 'The supplied hash does not match the current version. Approve exactly the content you reviewed (at least 12 hex characters).');
  }
  if (blockers.length > 0) throw new GiError('APPROVAL_BLOCKED', 'This version cannot be approved yet.', blockers);
  if (!opts.reviewer.trim()) throw new GiError('REVIEWER_REQUIRED', 'A reviewer name is required.');

  const approvalId = deps.store.transaction(() => {
    const id = deps.store.insertApproval({
      assessmentId,
      version: latest.version,
      contentHash: latest.hash,
      reviewer: opts.reviewer,
      note: opts.note,
      reviewMinutes: opts.reviewMinutes,
    });
    deps.store.transition(assessmentId, 'approved', { kind: 'operator', reviewer: opts.reviewer, command: 'approve' }, `Approved version ${latest.version} (${latest.hash.slice(0, 12)}).`);
    if (opts.reviewMinutes !== null) deps.store.setReviewMinutes(assessmentId, opts.reviewMinutes);
    return id;
  });
  return { approvalId, version: latest.version, hash: latest.hash };
}

export interface ApprovalStatus {
  valid: boolean;
  reasons: string[];
  approval: ApprovalRow | null;
  latest: LoadedVersion | null;
  expired: number;
}

/** An approval is valid only for the exact current version and hash, with all invariants still holding. */
export function approvalStatus(deps: PipelineDeps, assessmentId: string): ApprovalStatus {
  const approval = deps.store.latestApproval(assessmentId) ?? null;
  const { blockers, latest, expired } = approvalBlockers(deps, assessmentId);
  const reasons: string[] = [];
  if (!approval) reasons.push('No approval has been recorded.');
  else if (latest) {
    if (approval.report_version !== latest.version) {
      reasons.push(`The report changed after approval (approved version ${approval.report_version}, current version ${latest.version}).`);
    } else if (approval.content_hash !== latest.hash) {
      reasons.push('The approved hash does not match the current content.');
    }
  }
  reasons.push(...blockers);
  return { valid: reasons.length === 0, reasons, approval, latest, expired };
}

export function writeDraftArtifacts(deps: PipelineDeps, assessmentId: string): { html: string; json: string } {
  const { blockers, latest } = approvalBlockers(deps, assessmentId);
  if (!latest) throw new GiError('NO_REPORT', 'No report version exists.');
  const htmlPath = deps.artifacts.reportPath(assessmentId, 'draft', latest.version, 'html');
  const jsonPath = deps.artifacts.reportPath(assessmentId, 'draft', latest.version, 'json');
  deps.artifacts.write(htmlPath, renderReportHtml(latest.content, { mode: 'draft', contentHash: latest.hash, approval: null, draftBlockers: blockers }));
  deps.artifacts.write(
    jsonPath,
    JSON.stringify(
      {
        exportKind: 'draft',
        notice: 'DRAFT — not approved. Do not send. The contentHash is sha256 over canonical JSON (sorted keys) of "content".',
        exportedAt: deps.now().toISOString(),
        contentHash: latest.hash,
        approval: null,
        approvalBlockers: blockers,
        content: latest.content,
      },
      null,
      2,
    ),
  );
  deps.store.insertExport({ assessmentId, version: latest.version, contentHash: latest.hash, kind: 'draft', htmlPath, jsonPath });
  return { html: htmlPath, json: jsonPath };
}

export function exportApproved(deps: PipelineDeps, assessmentId: string, reviewer: string): { html: string; json: string; version: number } {
  const status = approvalStatus(deps, assessmentId);
  const assessment = deps.store.getAssessment(assessmentId);
  if (!status.valid || !status.latest || !status.approval) {
    if (status.expired > 0 && (assessment.state === 'approved' || assessment.state === 'needs_review' || assessment.state === 'exported')) {
      deps.store.transition(assessmentId, 'stale', { kind: 'system', component: 'export' }, 'Evidence expired before export.');
    }
    throw new GiError('APPROVAL_INVALID', 'No valid approval for the current report version; approved export refused.', status.reasons);
  }
  if (assessment.state !== 'approved' && assessment.state !== 'exported') {
    throw new GiError('NOT_APPROVED', `Assessment is ${assessment.state}; approved export requires an approved assessment.`);
  }
  const { latest, approval } = status;
  const htmlPath = deps.artifacts.reportPath(assessmentId, 'approved', latest.version, 'html');
  const jsonPath = deps.artifacts.reportPath(assessmentId, 'approved', latest.version, 'json');
  deps.artifacts.write(
    htmlPath,
    renderReportHtml(latest.content, {
      mode: 'approved',
      contentHash: latest.hash,
      approval: { reviewer: approval.reviewer, approvedAt: approval.approved_at, version: approval.report_version },
    }),
  );
  deps.artifacts.write(
    jsonPath,
    JSON.stringify(
      {
        exportKind: 'approved',
        notice:
          'Approved local export. This is the canonical record (including review decisions). Exporting does not authorize sending or publication. contentHash is sha256 over canonical JSON (sorted keys) of "content".',
        exportedAt: deps.now().toISOString(),
        contentHash: latest.hash,
        approval: { reviewer: approval.reviewer, approvedAt: approval.approved_at, version: approval.report_version, contentHash: approval.content_hash },
        content: latest.content,
      },
      null,
      2,
    ),
  );
  deps.store.transaction(() => {
    deps.store.insertExport({ assessmentId, version: latest.version, contentHash: latest.hash, kind: 'approved', htmlPath, jsonPath });
    deps.store.transition(assessmentId, 'exported', { kind: 'operator', reviewer, command: 'export' }, `Exported approved version ${latest.version}.`);
  });
  return { html: htmlPath, json: jsonPath, version: latest.version };
}
