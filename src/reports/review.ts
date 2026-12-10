import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { GiError } from '../domain/errors.js';
import { DeliveryOptionSchema, DispositionSchema, InterventionStatusSchema, ReportContentSchema, type Disposition, type ReportContent } from '../domain/schemas.js';
import { REVIEWABLE_STATES } from '../domain/states.js';
import type { PipelineDeps } from '../pipeline/context.js';
import { contentHash, recomputeDerived } from './build.js';
import { loadLatestVersion, refreshCurrentDesignation, writeDraftArtifacts } from './approval.js';
import { validateReportContent } from './report-validators.js';

/**
 * `changes` maps an editable field to its new value: a string, or an array of
 * strings for list fields. It comes from `--set field=value` (parsed with
 * parseValue) or from a UTF-8 JSON patch file (readPatchFile). Both paths are
 * validated by the same strict schema, so protected fields (ids, evidence
 * references, subjects, state/support, review state, impact status...) cannot
 * be changed by either.
 */
export type ReviewAction =
  | { type: 'accept'; findingIds: string[]; reason: string | null }
  | { type: 'accept_pending'; reason: string }
  | { type: 'reject'; findingIds: string[]; reason: string }
  | { type: 'edit'; findingId: string; changes: Record<string, unknown>; reason: string }
  | { type: 'outcome'; disposition: Disposition; rationale: string };

export interface ReviewResult {
  version: number;
  hash: string;
  draft: { html: string; json: string };
  invalidatedApproval: boolean;
  /** Opportunities returned to pending because an observation they rely on was edited. */
  reopened: string[];
  /** accept-pending: findings left pending because deterministic validators flag them. */
  skipped: { findingId: string; issues: string[] }[];
}

const OBSERVATION_FIELDS = new Set(['statement', 'limitations']);
const OPPORTUNITY_FIELDS = new Set([
  'title',
  'hypothesis.statement',
  'hypothesis.mechanism',
  'alternativeExplanations',
  'missingInformation',
  'intervention.action',
  'intervention.status',
  'intervention.deliveryOptions',
  'cheapestTest',
  'successMeasure',
  'disconfirmationMeasure',
  'effort',
]);
const ARRAY_FIELDS = new Set(['limitations', 'alternativeExplanations', 'missingInformation', 'intervention.deliveryOptions']);

const text = z.string().trim().min(1, 'must not be empty').max(2000);
const items = z.array(z.string().trim().min(1, 'list items must not be empty').max(1000)).max(20);
const ObservationChangesSchema = z.strictObject({ statement: text.optional(), limitations: items.optional() });
const OpportunityChangesSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  'hypothesis.statement': text.optional(),
  'hypothesis.mechanism': text.optional(),
  alternativeExplanations: items.min(1).optional(),
  missingInformation: items.optional(),
  'intervention.action': text.optional(),
  'intervention.status': InterventionStatusSchema.optional(),
  'intervention.deliveryOptions': z.array(DeliveryOptionSchema).min(1).max(4).optional(),
  cheapestTest: text.optional(),
  successMeasure: text.optional(),
  disconfirmationMeasure: text.optional(),
  effort: z.enum(['small', 'medium', 'large', 'unknown']).optional(),
});

export const PATCH_MAX_BYTES = 64 * 1024;

/**
 * Read a review patch: a UTF-8 JSON object of editable field -> value, e.g.
 *   { "statement": "Text with \"quotes\" and accents: café", "limitations": ["One", "Two"] }
 * Avoids shell quoting entirely (Windows PowerShell 5.1 splits arguments that
 * contain embedded double quotes). Decoding is strict: invalid UTF-8 or
 * UTF-16 is refused rather than guessed. A UTF-8 BOM is accepted and ignored.
 */
export function readPatchFile(path: string): Record<string, unknown> {
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) throw new Error('not a file');
    size = st.size;
  } catch {
    throw new GiError('EDIT_INVALID', `Cannot read patch file: ${path}`);
  }
  if (size > PATCH_MAX_BYTES) throw new GiError('EDIT_INVALID', `Patch file is larger than ${PATCH_MAX_BYTES / 1024} KB.`);
  return parsePatchBuffer(readFileSync(path));
}

/** Strict decoding of a patch body (file upload or request body). */
export function parsePatchBuffer(buf: Buffer): Record<string, unknown> {
  if (buf.length > PATCH_MAX_BYTES) throw new GiError('EDIT_INVALID', `Patch is larger than ${PATCH_MAX_BYTES / 1024} KB.`);
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    throw new GiError('EDIT_INVALID', 'Patch file is UTF-16. Save it as UTF-8 (Windows PowerShell 5.1: Set-Content -Encoding UTF8 or Out-File -Encoding utf8).');
  }
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(buf); // strips a leading BOM
  } catch {
    throw new GiError('EDIT_INVALID', 'Patch file is not valid UTF-8.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch (err) {
    throw new GiError('EDIT_INVALID', `Patch file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new GiError('EDIT_INVALID', 'Patch file must contain a JSON object of field -> value.');
  }
  return parsed as Record<string, unknown>;
}

/** Validate edit changes for one finding kind; returns only declared, well-typed fields. */
export function validateChanges(findingId: string, changes: Record<string, unknown>): Record<string, unknown> {
  const isObservation = findingId.startsWith('O');
  const allowed = isObservation ? OBSERVATION_FIELDS : OPPORTUNITY_FIELDS;
  const keys = Object.keys(changes);
  if (keys.length === 0) throw new GiError('EDIT_INVALID', 'Provide at least one field to change (--set field=value or --patch <file.json>).');
  for (const field of keys) {
    if (!allowed.has(field)) {
      throw new GiError('EDIT_INVALID', `Field "${field}" cannot be edited on ${findingId}. Editable: ${[...allowed].join(', ')}.`);
    }
  }
  const parsed = (isObservation ? ObservationChangesSchema : OpportunityChangesSchema).safeParse(changes);
  if (!parsed.success) {
    throw new GiError('EDIT_INVALID', `Invalid value for ${findingId}.`, parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): unknown {
  const parts = path.split('.');
  let obj = target;
  for (const p of parts.slice(0, -1)) obj = obj[p] as Record<string, unknown>;
  const last = parts[parts.length - 1]!;
  const before = obj[last];
  obj[last] = value;
  return before;
}

/**
 * Array fields accept a JSON array of strings, or (shell-friendly, since Windows
 * PowerShell mangles embedded double quotes) items separated by "|".
 * An empty value clears the list.
 */
export function parseValue(field: string, raw: string): unknown {
  if (!ARRAY_FIELDS.has(field)) return raw;
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new GiError('EDIT_INVALID', `${field}: invalid JSON array. Alternatively separate items with "|", e.g. "first item | second item".`);
    }
    if (!Array.isArray(parsed) || !parsed.every((s) => typeof s === 'string')) {
      throw new GiError('EDIT_INVALID', `${field} expects an array of strings.`);
    }
    return parsed;
  }
  return trimmed
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Every review action produces a new immutable report version. If the
 * assessment was approved or exported, the change returns it to needs_review:
 * the earlier approval no longer matches the current version or hash.
 */
export async function applyReviewAction(
  deps: PipelineDeps,
  assessmentId: string,
  action: ReviewAction,
  reviewer: string,
  reviewerUserId: string | null = null,
): Promise<ReviewResult> {
  if (!reviewer.trim()) throw new GiError('REVIEWER_REQUIRED', 'A reviewer name is required.');
  // Read, check, and write in one transaction holding the assessment row lock (see Store.writeTransaction).
  const result = await deps.store.writeTransaction(assessmentId, () => applyLocked(deps, assessmentId, action, reviewer, reviewerUserId));
  const draft = await writeDraftArtifacts(deps, assessmentId);
  return { ...result, draft };
}

async function applyLocked(deps: PipelineDeps, assessmentId: string, action: ReviewAction, reviewer: string, reviewerUserId: string | null): Promise<Omit<ReviewResult, 'draft'>> {
  const assessment = await deps.store.getAssessment(assessmentId);
  if (!REVIEWABLE_STATES.has(assessment.state)) {
    throw new GiError('NOT_REVIEWABLE', `Assessment is ${assessment.state}; review actions need needs_review, approved, or exported.`);
  }
  const latest = await loadLatestVersion(deps, assessmentId);
  if (!latest) throw new GiError('NO_REPORT', 'No report version exists.');
  const at = deps.now().toISOString();
  const next: ReportContent = structuredClone(latest.content);
  const decisions: { findingId: string; decision: string; reason: string | null; edits: unknown }[] = [];
  const find = (id: string) => next.observations.find((o) => o.id === id) ?? next.opportunities.find((p) => p.id === id);
  const reopened: string[] = [];
  const skipped: ReviewResult['skipped'] = [];
  // Deterministic validity issues on the version being reviewed, by finding.
  const issuesFor = (id: string) => validateReportContent(latest.content).filter((i) => i.findingId === id).map((i) => `${i.code}: ${i.message}`);
  let changeReason: string;

  switch (action.type) {
    case 'accept':
    case 'reject': {
      if (action.findingIds.length === 0) throw new GiError('EDIT_INVALID', 'Name at least one finding (e.g. O1 or P1).');
      if (action.type === 'reject' && !action.reason.trim()) throw new GiError('REASON_REQUIRED', 'Rejecting a finding requires a reason.');
      for (const id of action.findingIds) {
        const f = find(id);
        if (!f) throw new GiError('NOT_FOUND', `No finding ${id} in version ${latest.version}.`);
        if (action.type === 'accept') {
          const issues = issuesFor(id);
          if (issues.length > 0) {
            throw new GiError('ACCEPT_BLOCKED', `${id} fails deterministic validation and cannot be accepted. Edit it, reject it, or fix what it depends on.`, issues);
          }
        }
        const decision = action.type === 'accept' ? (f.review.decision === 'edited' ? 'edited' : 'accepted') : 'rejected';
        f.review = { decision, reason: action.reason, reviewer, at };
        decisions.push({ findingId: id, decision, reason: action.reason, edits: {} });
      }
      changeReason = `${action.type === 'accept' ? 'Accepted' : 'Rejected'} ${action.findingIds.join(', ')}.`;
      break;
    }
    case 'accept_pending': {
      if (!action.reason.trim()) throw new GiError('REASON_REQUIRED', 'Bulk acceptance requires a reason.');
      for (const f of [...next.observations, ...next.opportunities]) {
        if (f.review.decision !== 'pending') continue;
        const issues = issuesFor(f.id);
        if (issues.length > 0) {
          skipped.push({ findingId: f.id, issues });
          continue;
        }
        f.review = { decision: 'accepted', reason: `[bulk] ${action.reason}`, reviewer, at };
        decisions.push({ findingId: f.id, decision: 'accepted', reason: `[bulk] ${action.reason}`, edits: {} });
      }
      if (decisions.length === 0 && skipped.length > 0) {
        throw new GiError('ACCEPT_BLOCKED', 'Every pending finding fails deterministic validation; none were accepted.', skipped.map((s) => `${s.findingId}: ${s.issues.join('; ')}`));
      }
      if (decisions.length === 0) throw new GiError('NOTHING_PENDING', 'No pending findings.');
      changeReason = `Bulk-accepted ${decisions.map((d) => d.findingId).join(', ')}.`;
      break;
    }
    case 'edit': {
      if (!action.reason.trim()) throw new GiError('REASON_REQUIRED', 'Editing a finding requires a reason.');
      const f = find(action.findingId);
      if (!f) throw new GiError('NOT_FOUND', `No finding ${action.findingId} in version ${latest.version}.`);
      const edits: Record<string, { before: unknown; after: unknown }> = {};
      for (const [field, after] of Object.entries(validateChanges(action.findingId, action.changes))) {
        const before = setPath(f as unknown as Record<string, unknown>, field, after);
        edits[field] = { before, after };
      }
      f.review = { decision: 'edited', reason: action.reason, reviewer, at };
      decisions.push({ findingId: action.findingId, decision: 'edited', reason: action.reason, edits });
      // An accepted opportunity was accepted on the basis of the old observation text.
      if (action.findingId.startsWith('O')) {
        for (const p of next.opportunities) {
          if (!p.observationIds.includes(action.findingId) || (p.review.decision !== 'accepted' && p.review.decision !== 'edited')) continue;
          const why = `Re-review required: observation ${action.findingId}, which this opportunity relies on, was edited in version ${latest.version + 1}.`;
          p.review = { decision: 'pending', reason: why, reviewer, at };
          decisions.push({ findingId: p.id, decision: 'pending', reason: why, edits: {} });
          reopened.push(p.id);
        }
      }
      changeReason = `Edited ${action.findingId}: ${Object.keys(edits).join(', ')}.${reopened.length ? ` Returned ${reopened.join(', ')} to pending.` : ''}`;
      break;
    }
    case 'outcome': {
      DispositionSchema.parse(action.disposition);
      if (!action.rationale.trim()) throw new GiError('REASON_REQUIRED', 'An outcome rationale is required.');
      const before = next.outcome;
      next.outcome = { disposition: action.disposition, rationale: action.rationale, setBy: 'reviewer' };
      decisions.push({ findingId: 'outcome', decision: 'edited', reason: action.rationale, edits: { before, after: next.outcome } });
      changeReason = `Set outcome to ${action.disposition}.`;
      break;
    }
  }

  next.version = latest.version + 1;
  next.parentVersion = latest.version;
  next.createdAt = at;
  next.createdBy = reviewer;
  next.changeReason = changeReason;
  const parsed = ReportContentSchema.safeParse(recomputeDerived(next));
  if (!parsed.success) {
    throw new GiError('EDIT_INVALID', 'The change does not fit the report schema.', parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const content = parsed.data;

  // Edits must not introduce markup, financial claims, scores, unsourced URLs, etc.
  if (action.type === 'edit' || action.type === 'outcome') {
    const target = action.type === 'edit' ? action.findingId : 'outcome';
    const introduced = validateReportContent(content).filter((i) => i.findingId === target);
    if (introduced.length > 0) {
      throw new GiError('EDIT_REJECTED', `The edit to ${target} violates report invariants.`, introduced.map((i) => `${i.code}: ${i.message}`));
    }
  }

  const hash = contentHash(content);
  const invalidatedApproval = assessment.state === 'approved' || assessment.state === 'exported';
  await deps.store.insertReportVersion(content, hash);
  for (const d of decisions) {
    await deps.store.insertReviewDecision({ assessmentId, version: content.version, findingId: d.findingId, decision: d.decision, reason: d.reason, edits: d.edits, reviewer, reviewerUserId });
  }
  await deps.store.transition(
    assessmentId,
    'needs_review',
    { kind: 'operator', reviewer, command: `review-${action.type}` },
    invalidatedApproval ? `${changeReason} Prior approval invalidated.` : changeReason,
  );
  // Same lock: the current-report designation disappears with the approval.
  await refreshCurrentDesignation(deps, assessmentId);
  return { version: content.version, hash, invalidatedApproval, reopened, skipped };
}
