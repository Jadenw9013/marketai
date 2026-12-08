import { GiError } from '../domain/errors.js';
import { DispositionSchema, ReportContentSchema, type Disposition, type ReportContent } from '../domain/schemas.js';
import { REVIEWABLE_STATES } from '../domain/states.js';
import type { PipelineDeps } from '../pipeline/context.js';
import { contentHash, recomputeDerived } from './build.js';
import { loadLatestVersion, writeDraftArtifacts } from './approval.js';
import { validateReportContent } from './report-validators.js';

export type ReviewAction =
  | { type: 'accept'; findingIds: string[]; reason: string | null }
  | { type: 'accept_pending'; reason: string }
  | { type: 'reject'; findingIds: string[]; reason: string }
  | { type: 'edit'; findingId: string; sets: Record<string, string>; reason: string }
  | { type: 'outcome'; disposition: Disposition; rationale: string };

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
export function applyReviewAction(
  deps: PipelineDeps,
  assessmentId: string,
  action: ReviewAction,
  reviewer: string,
): { version: number; hash: string; draft: { html: string; json: string }; invalidatedApproval: boolean } {
  const assessment = deps.store.getAssessment(assessmentId);
  if (!REVIEWABLE_STATES.has(assessment.state)) {
    throw new GiError('NOT_REVIEWABLE', `Assessment is ${assessment.state}; review actions need needs_review, approved, or exported.`);
  }
  if (!reviewer.trim()) throw new GiError('REVIEWER_REQUIRED', 'A reviewer name is required.');
  const latest = loadLatestVersion(deps, assessmentId);
  if (!latest) throw new GiError('NO_REPORT', 'No report version exists.');
  const at = deps.now().toISOString();
  const next: ReportContent = structuredClone(latest.content);
  const decisions: { findingId: string; decision: string; reason: string | null; edits: unknown }[] = [];
  const find = (id: string) => next.observations.find((o) => o.id === id) ?? next.opportunities.find((p) => p.id === id);
  let changeReason: string;

  switch (action.type) {
    case 'accept':
    case 'reject': {
      if (action.findingIds.length === 0) throw new GiError('EDIT_INVALID', 'Name at least one finding (e.g. O1 or P1).');
      if (action.type === 'reject' && !action.reason.trim()) throw new GiError('REASON_REQUIRED', 'Rejecting a finding requires a reason.');
      for (const id of action.findingIds) {
        const f = find(id);
        if (!f) throw new GiError('NOT_FOUND', `No finding ${id} in version ${latest.version}.`);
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
        f.review = { decision: 'accepted', reason: `[bulk] ${action.reason}`, reviewer, at };
        decisions.push({ findingId: f.id, decision: 'accepted', reason: `[bulk] ${action.reason}`, edits: {} });
      }
      if (decisions.length === 0) throw new GiError('NOTHING_PENDING', 'No pending findings.');
      changeReason = `Bulk-accepted ${decisions.map((d) => d.findingId).join(', ')}.`;
      break;
    }
    case 'edit': {
      if (!action.reason.trim()) throw new GiError('REASON_REQUIRED', 'Editing a finding requires a reason.');
      const f = find(action.findingId);
      if (!f) throw new GiError('NOT_FOUND', `No finding ${action.findingId} in version ${latest.version}.`);
      const allowed = action.findingId.startsWith('O') ? OBSERVATION_FIELDS : OPPORTUNITY_FIELDS;
      const edits: Record<string, { before: unknown; after: unknown }> = {};
      for (const [field, raw] of Object.entries(action.sets)) {
        if (!allowed.has(field)) {
          throw new GiError('EDIT_INVALID', `Field "${field}" cannot be edited on ${action.findingId}. Editable: ${[...allowed].join(', ')}.`);
        }
        const after = parseValue(field, raw);
        const before = setPath(f as unknown as Record<string, unknown>, field, after);
        edits[field] = { before, after };
      }
      if (Object.keys(edits).length === 0) throw new GiError('EDIT_INVALID', 'Provide at least one --set field=value.');
      f.review = { decision: 'edited', reason: action.reason, reviewer, at };
      decisions.push({ findingId: action.findingId, decision: 'edited', reason: action.reason, edits });
      changeReason = `Edited ${action.findingId}: ${Object.keys(edits).join(', ')}.`;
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
  deps.store.transaction(() => {
    deps.store.insertReportVersion(content, hash);
    for (const d of decisions) {
      deps.store.insertReviewDecision({ assessmentId, version: content.version, findingId: d.findingId, decision: d.decision, reason: d.reason, edits: d.edits, reviewer });
    }
    deps.store.transition(
      assessmentId,
      'needs_review',
      { kind: 'operator', reviewer, command: `review-${action.type}` },
      invalidatedApproval ? `${changeReason} Prior approval invalidated.` : changeReason,
    );
  });
  const draft = writeDraftArtifacts(deps, assessmentId);
  return { version: content.version, hash, draft, invalidatedApproval };
}
