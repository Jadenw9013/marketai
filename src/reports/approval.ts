import { GiError } from '../domain/errors.js';
import { ReportContentSchema, type ReportContent } from '../domain/schemas.js';
import type { PipelineDeps } from '../pipeline/context.js';
import { sha256Hex } from '../storage/artifacts.js';
import type { ApprovalRow, ExportRow } from '../storage/store.js';
import { computeEvidenceSetHash, contentHash } from './build.js';
import { buildClientReport } from './client-view.js';
import { renderClientHtml, renderDraftHtml } from './html.js';
import { validateReportContent } from './report-validators.js';

/*
 * Approval binding (see docs/decisions.md D12/D21):
 *   approval row = assessment id + report version + FULL 64-hex content hash
 *                  + evidence-set hash + manifest id/hash it was granted against.
 * The operator types the 16-hex prefix shown by "review show"; it is only a
 * confirmation that they are approving the version they reviewed, and it must
 * match the current full hash. Validity is recomputed from the store every
 * time it matters (status, export, verify), never trusted from a file.
 */

export const APPROVAL_HASH_PREFIX_MIN = 16;

export interface LoadedVersion {
  version: number;
  hash: string;
  content: ReportContent;
}

export async function loadLatestVersion(deps: PipelineDeps, assessmentId: string): Promise<LoadedVersion | null> {
  const row = await deps.store.latestReportVersion(assessmentId);
  if (!row) return null;
  const content = ReportContentSchema.parse(JSON.parse(row.content_json));
  return { version: row.version, hash: row.content_hash, content };
}

/** Everything that must hold before a specific version may be approved or exported. */
export async function approvalBlockers(deps: PipelineDeps, assessmentId: string): Promise<{ blockers: string[]; latest: LoadedVersion | null; expired: number }> {
  const { store } = deps;
  const blockers: string[] = [];
  const row = await store.latestReportVersion(assessmentId);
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

  const business = await store.getBusiness((await store.getAssessment(assessmentId)).business_id);
  if (business.entity_status !== 'confirmed' && business.entity_status !== 'operator_confirmed') {
    blockers.push('Business identity is not confirmed.');
  }
  const pending = [...content.observations, ...content.opportunities].filter((f) => f.review.decision === 'pending').map((f) => f.id);
  if (pending.length > 0) blockers.push(`${pending.length} finding(s) awaiting a review decision: ${pending.join(', ')}.`);
  if (content.outcome.setBy === 'system_fallback') blockers.push('The outcome was set by a system fallback; confirm or change it with "review outcome".');
  for (const i of validateReportContent(content)) blockers.push(`Validator ${i.code}${i.findingId ? ` on ${i.findingId}` : ''}: ${i.message}`);

  const evidence = await store.listEvidence(assessmentId);
  if (computeEvidenceSetHash(evidence) !== content.evidenceSetHash) blockers.push('The evidence set changed after this report version was built.');
  const manifest = await store.latestManifest(assessmentId);
  if (!manifest || manifest.hash !== content.scope.manifestHash || manifest.id !== content.scope.manifestId) {
    blockers.push('The manifest changed after this report version was built.');
  }
  const now = deps.now().getTime();
  const expired = evidence.filter((e) => Date.parse(e.expiresAt) <= now).length;
  if (expired > 0) blockers.push(`${expired} evidence record(s) have expired; the assessment must be revalidated.`);
  return { blockers, latest, expired };
}

export async function approve(
  deps: PipelineDeps,
  assessmentId: string,
  opts: { version: number; hash: string; reviewer: string; reviewerUserId?: string | null; reviewMinutes: number | null; note: string | null },
): Promise<{ approvalId: string; version: number; hash: string }> {
  if (!opts.reviewer.trim()) throw new GiError('REVIEWER_REQUIRED', 'A reviewer name is required.');
  const h = opts.hash.trim().toLowerCase();
  if (!new RegExp(`^[a-f0-9]{${APPROVAL_HASH_PREFIX_MIN},64}$`).test(h)) {
    throw new GiError('HASH_MISMATCH', `Give the content hash shown by "review show" (at least ${APPROVAL_HASH_PREFIX_MIN} hex characters).`);
  }
  // Checks and writes share one transaction holding the assessment row lock: no edit can land between them.
  return deps.store.writeTransaction(assessmentId, async () => {
    const assessment = await deps.store.getAssessment(assessmentId);
    if (assessment.state !== 'needs_review') {
      throw new GiError('NOT_REVIEWABLE', `Assessment is ${assessment.state}; only a report in needs_review can be approved.`);
    }
    const { blockers, latest } = await approvalBlockers(deps, assessmentId);
    if (!latest) throw new GiError('NO_REPORT', 'No report version to approve.');
    if (opts.version !== latest.version) {
      throw new GiError('VERSION_MISMATCH', `You are approving version ${opts.version}, but the current version is ${latest.version}. Review the current version.`);
    }
    if (!latest.hash.startsWith(h)) {
      throw new GiError('HASH_MISMATCH', 'The supplied hash does not match the current version. Approve exactly the content you reviewed.');
    }
    if (blockers.length > 0) throw new GiError('APPROVAL_BLOCKED', 'This version cannot be approved yet.', blockers);

    const approvalId = await deps.store.insertApproval({
      assessmentId,
      version: latest.version,
      contentHash: latest.hash,
      evidenceSetHash: latest.content.evidenceSetHash,
      manifestId: latest.content.scope.manifestId,
      manifestHash: latest.content.scope.manifestHash,
      reviewer: opts.reviewer,
      reviewerUserId: opts.reviewerUserId ?? null,
      note: opts.note,
      reviewMinutes: opts.reviewMinutes,
    });
    await deps.store.transition(assessmentId, 'approved', { kind: 'operator', reviewer: opts.reviewer, command: 'approve' }, `Approved version ${latest.version} (${latest.hash.slice(0, 16)}).`);
    if (opts.reviewMinutes !== null) await deps.store.setReviewMinutes(assessmentId, opts.reviewMinutes);
    return { approvalId, version: latest.version, hash: latest.hash };
  });
}

export interface ApprovalStatus {
  valid: boolean;
  reasons: string[];
  approval: ApprovalRow | null;
  latest: LoadedVersion | null;
  expired: number;
}

/** An approval is valid only for the exact current version, hash, evidence set, and manifest, with all invariants still holding. */
export async function approvalStatus(deps: PipelineDeps, assessmentId: string): Promise<ApprovalStatus> {
  const approval = (await deps.store.latestApproval(assessmentId)) ?? null;
  const state = (await deps.store.getAssessment(assessmentId)).state;
  const { blockers, latest, expired } = await approvalBlockers(deps, assessmentId);
  const reasons: string[] = [];
  if (!approval) reasons.push('No approval has been recorded.');
  else {
    if (state !== 'approved' && state !== 'exported') reasons.push(`The assessment is ${state === 'needs_review' ? 'back in review' : state.replace(/_/g, ' ')}.`);
    if (latest) {
      if (approval.report_version !== latest.version) {
        reasons.push(`The report changed after approval (approved version ${approval.report_version}, current version ${latest.version}).`);
      } else if (approval.content_hash !== latest.hash) {
        reasons.push('The approved hash does not match the current content.');
      }
      if (approval.evidence_set_hash !== latest.content.evidenceSetHash) reasons.push('The approval was granted against a different evidence set.');
      if (approval.manifest_hash !== latest.content.scope.manifestHash || approval.manifest_id !== latest.content.scope.manifestId) {
        reasons.push('The approval was granted against a different manifest.');
      }
    }
  }
  reasons.push(...blockers);
  return { valid: reasons.length === 0, reasons, approval, latest, expired };
}

// ------------------------------------------------------------------ internal draft

export const DRAFT_NOTICE =
  'INTERNAL DRAFT - not approved and not client-facing. Contains unreviewed findings, untrusted website excerpts (possibly including injected instructions), rejected model output, and review notes. Do not send. contentHash is sha256 over canonical JSON (sorted keys) of "content".';

export async function writeDraftArtifacts(deps: PipelineDeps, assessmentId: string): Promise<{ html: string; json: string }> {
  const { blockers, latest } = await approvalBlockers(deps, assessmentId);
  if (!latest) throw new GiError('NO_REPORT', 'No report version exists.');
  const htmlPath = deps.artifacts.reportPath(assessmentId, 'draft', latest.version, 'html');
  const jsonPath = deps.artifacts.reportPath(assessmentId, 'draft', latest.version, 'json');
  const htmlText = renderDraftHtml(latest.content, { contentHash: latest.hash, blockers });
  const jsonText = `${JSON.stringify(
    {
      audience: 'internal',
      exportKind: 'internal_draft',
      notice: DRAFT_NOTICE,
      generatedAt: deps.now().toISOString(),
      contentHash: latest.hash,
      approval: null,
      approvalBlockers: blockers,
      content: latest.content,
    },
    null,
    2,
  )}\n`;
  await deps.store.transaction(async () => {
    await deps.artifacts.write(htmlPath, htmlText);
    await deps.artifacts.write(jsonPath, jsonText);
    await deps.store.insertExport({
    assessmentId,
    version: latest.version,
    contentHash: latest.hash,
    kind: 'draft',
    htmlPath,
    jsonPath,
    htmlSha256: sha256Hex(htmlText),
    jsonSha256: sha256Hex(jsonText),
    });
  });
  return { html: htmlPath, json: jsonPath };
}

// --------------------------------------------------------- approved export (two audiences)

export const RECORD_NOTICE =
  'INTERNAL ASSESSMENT RECORD - not for clients. Retains the full approved report content, the stored evidence records (untrusted website text kept verbatim for inspection, even when it contains instruction-like text), review history, rejected model output, critic notes, and the approval binding. The client-facing report for this version is listed under clientReport.';

export interface ApprovedExport {
  version: number;
  clientHtml: string;
  clientJson: string;
  record: string;
  current: string | null;
}

async function recordJson(deps: PipelineDeps, assessmentId: string, latest: LoadedVersion, approval: ApprovalRow, client: { html: string; htmlSha256: string; json: string; jsonSha256: string }): Promise<string> {
  const history = (await deps.store.listReviewDecisions(assessmentId))
    .filter((d) => d.report_version <= latest.version)
    .map((d) => ({ reportVersion: d.report_version, findingId: d.finding_id, decision: d.decision, reason: d.reason, reviewer: d.reviewer, at: d.at }));
  return `${JSON.stringify(
    {
      audience: 'internal',
      exportKind: 'internal_assessment_record',
      notice: RECORD_NOTICE,
      assessmentId,
      reportVersion: latest.version,
      contentHash: latest.hash,
      approval: {
        id: approval.id,
        reviewer: approval.reviewer,
        approvedAt: approval.approved_at,
        reportVersion: approval.report_version,
        contentHash: approval.content_hash,
        evidenceSetHash: approval.evidence_set_hash,
        manifestId: approval.manifest_id,
        manifestHash: approval.manifest_hash,
        note: approval.note,
        reviewMinutes: approval.review_minutes,
      },
      clientReport: client,
      reviewHistory: history,
      content: latest.content,
      // Full stored evidence (report content carries at most 600-character excerpts).
      evidenceRecords: await deps.store.listEvidence(assessmentId),
    },
    null,
    2,
  )}\n`;
}

export async function exportApproved(deps: PipelineDeps, assessmentId: string, reviewer: string, exportedBy: string | null = null): Promise<ApprovedExport> {
  type Outcome = { ok: true; value: Omit<ApprovedExport, 'current'> } | { ok: false; code: string; message: string; reasons: string[] };
  const outcome = await deps.store.writeTransaction(assessmentId, async (): Promise<Outcome> => {
    const assessment = await deps.store.getAssessment(assessmentId);
    const status = await approvalStatus(deps, assessmentId);
    if (!status.valid || !status.latest || !status.approval) {
      if (status.expired > 0 && (assessment.state === 'approved' || assessment.state === 'needs_review' || assessment.state === 'exported')) {
        await deps.store.transition(assessmentId, 'stale', { kind: 'system', component: 'export' }, 'Evidence expired before export.');
      }
      // Returned, not thrown, so the stale transition above commits.
      return { ok: false, code: 'APPROVAL_INVALID', message: 'No valid approval for the current report version; approved export refused.', reasons: status.reasons };
    }
    if (assessment.state !== 'approved' && assessment.state !== 'exported') {
      return { ok: false, code: 'NOT_APPROVED', message: `Assessment is ${assessment.state}; approved export requires an approved assessment.`, reasons: [] };
    }
    const { latest, approval } = status;
    const client = buildClientReport(latest.content, latest.hash, { reviewer: approval.reviewer, approvedAt: approval.approved_at, version: approval.report_version });
    const htmlText = renderClientHtml(client);
    const jsonText = `${JSON.stringify(client, null, 2)}\n`;
    const htmlPath = deps.artifacts.reportPath(assessmentId, 'client', latest.version, 'html');
    const jsonPath = deps.artifacts.reportPath(assessmentId, 'client', latest.version, 'json');
    const recordPath = deps.artifacts.reportPath(assessmentId, 'record', latest.version, 'json');
    const clientRef = { html: `client/report-v${latest.version}.html`, htmlSha256: sha256Hex(htmlText), json: `client/report-v${latest.version}.json`, jsonSha256: sha256Hex(jsonText) };
    const recordText = await recordJson(deps, assessmentId, latest, approval, clientRef);
    // Same transaction as the export record: either all three immutable files and the record exist, or none.
    await deps.artifacts.writeOnce(htmlPath, htmlText);
    await deps.artifacts.writeOnce(jsonPath, jsonText);
    await deps.artifacts.writeOnce(recordPath, recordText);
    await deps.store.insertExport({
      assessmentId,
      version: latest.version,
      contentHash: latest.hash,
      kind: 'approved',
      htmlPath,
      jsonPath,
      approvalId: approval.id,
      recordPath,
      htmlSha256: clientRef.htmlSha256,
      jsonSha256: clientRef.jsonSha256,
      recordSha256: sha256Hex(recordText),
      exportedBy,
    });
    await deps.store.transition(assessmentId, 'exported', { kind: 'operator', reviewer, command: 'export' }, `Exported approved version ${latest.version}.`);
    return { ok: true, value: { version: latest.version, clientHtml: htmlPath, clientJson: jsonPath, record: recordPath } };
  });
  const designation = await refreshCurrentDesignation(deps, assessmentId);
  if (!outcome.ok) throw new GiError(outcome.code, outcome.message, outcome.reasons);
  return { ...outcome.value, current: designation.current ? designation.path : null };
}

// ------------------------------------------------------- current approved report

export interface CurrentReport {
  export: ExportRow;
  approval: ApprovalRow;
  version: number;
  contentHash: string;
  validUntil: string | null;
}

export interface CurrentReportResult {
  current: CurrentReport | null;
  /** Why there is no current report (empty when there is one). */
  reasons: string[];
}

/**
 * The current valid approved report, computed from the store: the latest
 * version has a valid approval, it was exported under that approval, and the
 * client files on disk still have the recorded SHA-256. Nothing else counts.
 */
export async function currentApprovedReport(deps: PipelineDeps, assessmentId: string): Promise<CurrentReportResult> {
  const status = await approvalStatus(deps, assessmentId);
  if (!status.valid || !status.latest || !status.approval) return { current: null, reasons: status.reasons };
  const { latest, approval } = status;
  const exp = [...(await deps.store.listExports(assessmentId))]
    .reverse()
    .find((e) => e.kind === 'approved' && e.report_version === latest.version && e.content_hash === latest.hash && e.approval_id === approval.id);
  if (!exp) return { current: null, reasons: ['The approved version has not been exported yet.'] };
  for (const [path, sha] of [
    [exp.html_path, exp.html_sha256],
    [exp.json_path, exp.json_sha256],
  ] as const) {
    let actual: string | null = null;
    try {
      actual = sha256Hex(await deps.artifacts.read(path));
    } catch {
      actual = null;
    }
    if (!sha || actual !== sha) return { current: null, reasons: [`Exported file ${deps.artifacts.display(path)} is missing or was modified after export.`] };
  }
  const expiries = (await deps.store.listEvidence(assessmentId)).map((e) => e.expiresAt).sort();
  return { current: { export: exp, approval, version: latest.version, contentHash: latest.hash, validUntil: expiries[0] ?? null }, reasons: [] };
}

export const CURRENT_NOTICE =
  'Designation of the current valid approved client report, maintained by the Growth Intelligence store. It is rewritten on export and deleted whenever that approval stops being valid (any review change, cancellation, evidence expiry once a gi command observes it). Report files are immutable snapshots; copies made elsewhere are not tracked and cannot be revoked. Check any copy with "Verify a file" in the app or "gi verify <file>".';

/**
 * Rewrite or delete client/CURRENT.json to match currentApprovedReport().
 * Runs under the write lock so a concurrent edit cannot interleave between
 * the validity check and the file update.
 */
export async function refreshCurrentDesignation(deps: PipelineDeps, assessmentId: string): Promise<{ path: string; current: CurrentReport | null; removed: boolean }> {
  return deps.store.writeTransaction(assessmentId, async () => {
    const path = deps.artifacts.currentPath(assessmentId);
    const { current } = await currentApprovedReport(deps, assessmentId);
    if (!current) return { path, current: null, removed: await deps.artifacts.remove(path) };
    const designation = {
      designation: 'current_valid_approved_report',
      notice: CURRENT_NOTICE,
      assessmentId,
      reportVersion: current.version,
      contentHash: current.contentHash,
      approval: { id: current.approval.id, reviewer: current.approval.reviewer, approvedAt: current.approval.approved_at },
      files: {
        html: `report-v${current.version}.html`,
        htmlSha256: current.export.html_sha256,
        json: `report-v${current.version}.json`,
        jsonSha256: current.export.json_sha256,
      },
      exportedAt: current.export.exported_at,
      validUntil: current.validUntil,
    };
    await deps.artifacts.replace(path, `${JSON.stringify(designation, null, 2)}\n`);
    return { path, current, removed: false };
  });
}

// ------------------------------------------------------------------------ verify

export interface VerifyResult {
  sha256: string;
  matches: { assessmentId: string; version: number; file: 'client HTML' | 'client JSON' | 'internal record'; exportedAt: string }[];
  isCurrent: boolean;
  current: { assessmentId: string; version: number } | null;
  reasons: string[];
}

export const VERIFY_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Is this content (wherever it was copied) the current valid approved report?
 * Read-only. When a workspace is given, only that workspace's exports are
 * matched, so one account cannot learn about another's reports by hash.
 */
export async function verifyArtifact(deps: PipelineDeps, bytes: Buffer | string, workspaceId?: string): Promise<VerifyResult> {
  const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length;
  if (size > VERIFY_MAX_BYTES) throw new GiError('ARG_INVALID', 'File is too large to be a report.');
  const sha256 = sha256Hex(bytes);
  const rows = await deps.store.findExportsBySha256(sha256, workspaceId);
  const matches = rows.map((r) => ({
    assessmentId: r.assessment_id,
    version: r.report_version,
    file: (r.html_sha256 === sha256 ? 'client HTML' : r.json_sha256 === sha256 ? 'client JSON' : 'internal record') as VerifyResult['matches'][number]['file'],
    exportedAt: r.exported_at,
  }));
  if (matches.length === 0) {
    return { sha256, matches, isCurrent: false, current: null, reasons: ['These bytes do not match any approved export recorded here (drafts are never approved reports).'] };
  }
  const assessmentId = matches[0]!.assessmentId;
  const { current, reasons } = await currentApprovedReport(deps, assessmentId);
  const isCurrent = !!current && rows.some((r) => r.id === current.export.id) && matches[0]!.file !== 'internal record';
  const why = isCurrent
    ? []
    : current
      ? [matches[0]!.file === 'internal record' ? 'This is the internal record, not a client report.' : `A different version (${current.version}) is the current approved report.`]
      : reasons;
  return { sha256, matches, isCurrent, current: current ? { assessmentId, version: current.version } : null, reasons: why };
}
