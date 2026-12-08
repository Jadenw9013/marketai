import { DETERMINATE_STATES, UNKNOWN_EVIDENCE_STATES } from '../analysis/derive.js';
import { checkText } from '../analysis/text-rules.js';
import {
  ACTIONABLE_INTERVENTIONS,
  ReportContentSchema,
  type EvidenceSummary,
  type ReportContent,
} from '../domain/schemas.js';

export interface ReportIssue {
  findingId: string | null;
  code: string;
  message: string;
}

/**
 * Deterministic invariants over a report version. Run on every new version,
 * on every reviewer edit, at approval, and again at export. They check shape
 * and provenance; humans still judge whether evidence semantically supports a claim.
 */
export function validateReportContent(input: unknown): ReportIssue[] {
  const parsed = ReportContentSchema.safeParse(input);
  if (!parsed.success) {
    return [{ findingId: null, code: 'REPORT_SCHEMA_INVALID', message: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }];
  }
  const content: ReportContent = parsed.data;
  const issues: ReportIssue[] = [];
  const add = (findingId: string | null, code: string, message: string) => issues.push({ findingId, code, message });
  const evidence = new Map<string, EvidenceSummary>(content.evidence.map((e) => [e.id, e]));
  const declared = new Set([content.business.id, ...content.scope.comparators.map((c) => c.businessId)]);
  const obsById = new Map(content.observations.map((o) => [o.id, o]));

  const ctxFor = (cited: EvidenceSummary[]) => ({
    canaries: [] as string[],
    allowedUrls: cited.flatMap((e) => e.citedUrls),
    hasOperatorVerification: cited.some((e) => e.sourceType === 'operator_observation'),
  });

  for (const o of content.observations) {
    if (o.review.decision === 'rejected') continue;
    const cited: EvidenceSummary[] = [];
    for (const s of o.subjects) if (!declared.has(s.businessId)) add(o.id, 'UNDECLARED_SUBJECT', `Subject ${s.name} is not declared.`);
    const subjectIds = new Set(o.subjects.map((s) => s.businessId));
    for (const r of o.evidenceRefs) {
      const ev = evidence.get(r.evidenceId);
      if (!ev) {
        add(o.id, 'EVIDENCE_NOT_FOUND', `Evidence ${r.evidenceId} is not part of this report's evidence set.`);
        continue;
      }
      cited.push(ev);
      if (!subjectIds.has(ev.subjectBusinessId)) add(o.id, 'SUBJECT_MISMATCH', `Evidence ${ev.id} is about ${ev.subjectName}.`);
    }
    if (o.kind === 'single_subject' && o.subjects.length !== 1) add(o.id, 'INVALID_SUBJECTS', 'Single-subject observation must have one subject.');
    const allUnknown = cited.length > 0 && cited.every((e) => e.status === 'blocked_by_target' || e.status === 'blocked_by_policy' || e.status === 'unavailable');
    if (allUnknown && DETERMINATE_STATES.has(o.state)) add(o.id, 'STATE_EVIDENCE_MISMATCH', 'Blocked/unavailable evidence cannot support a determinate observation.');
    if (o.isStrength && (o.state !== 'observed_present' || o.subjects[0]?.role !== 'target')) add(o.id, 'STRENGTH_INVALID', 'Strengths must be observed target facts.');
    for (const t of [o.statement, ...o.limitations]) for (const i of checkText(t, ctxFor(cited))) add(o.id, i.code, i.message);
  }

  for (const p of content.opportunities) {
    if (p.review.decision === 'rejected') continue;
    const obs = p.observationIds.map((id) => obsById.get(id));
    const cited: EvidenceSummary[] = [];
    for (const [i, o] of obs.entries()) {
      if (!o) add(p.id, 'OBSERVATION_NOT_FOUND', `Observation ${p.observationIds[i]} does not exist.`);
      else if (o.review.decision === 'rejected') add(p.id, 'DEPENDS_ON_REJECTED_OBSERVATION', `Observation ${o.id} was rejected; reject or edit this opportunity.`);
      else for (const r of o.evidenceRefs) { const ev = evidence.get(r.evidenceId); if (ev) cited.push(ev); }
    }
    for (const id of [...p.supportingEvidenceIds, ...p.conflictingEvidenceIds]) {
      const ev = evidence.get(id);
      if (!ev) add(p.id, 'EVIDENCE_NOT_FOUND', `Evidence ${id} is not part of this report's evidence set.`);
      else cited.push(ev);
    }
    const live = obs.filter((o): o is NonNullable<typeof o> => !!o && o.review.decision !== 'rejected');
    if (p.goal !== content.scope.journey) add(p.id, 'GOAL_MISMATCH', 'Opportunity goal differs from the manifest journey.');
    if (p.hypothesis.businessImpactStatus !== 'unknown') add(p.id, 'IMPACT_STATUS_UNSUPPORTED', 'Business impact must remain unknown without owner data or experiments.');
    if (!live.some((o) => o.kind === 'single_subject' && o.subjects[0]?.role === 'target')) add(p.id, 'TARGET_NOT_SUPPORTED', 'Needs an accepted observation about the target.');
    if (ACTIONABLE_INTERVENTIONS.has(p.intervention.status) && live.length > 0 && live.every((o) => UNKNOWN_EVIDENCE_STATES.has(o.state))) {
      add(p.id, 'OPPORTUNITY_ON_UNKNOWN', 'Blocked, unavailable, or untested evidence cannot justify an intervention.');
    }
    if (p.intervention.status === 'repair_verified_defect') {
      const measured = live.some((o) => o.state === 'observed_present' && o.support === 'directly_measured' && o.evidenceRefs.some((r) => evidence.get(r.evidenceId)?.status === 'target_error'));
      const reproduced = cited.some((e) => e.sourceType === 'operator_observation');
      if (!measured || !reproduced) add(p.id, 'UNVERIFIED_DEFECT', 'repair_verified_defect needs a measured target error reproduced by an operator observation.');
    }
    const options = new Set(p.intervention.deliveryOptions);
    if (options.size === 1 && options.has('agency')) add(p.id, 'AGENCY_ONLY', 'Include a DIY, existing-provider, or no-spend option.');
    const texts = [p.title, p.hypothesis.statement, p.hypothesis.mechanism, ...p.alternativeExplanations, ...p.missingInformation, p.intervention.action, p.cheapestTest, p.successMeasure, p.disconfirmationMeasure];
    for (const t of texts) for (const i of checkText(t, ctxFor(cited))) add(p.id, i.code, i.message);
  }

  const actionable = content.opportunities.filter((p) => p.review.decision !== 'rejected' && ACTIONABLE_INTERVENTIONS.has(p.intervention.status));
  const d = content.outcome.disposition;
  if (d === 'opportunities_proposed' && actionable.length === 0) add('outcome', 'OUTCOME_INCONSISTENT', 'No accepted actionable opportunity remains; set the outcome to no_action_justified or insufficient_evidence.');
  if (d !== 'opportunities_proposed' && actionable.length > 0) add('outcome', 'OUTCOME_INCONSISTENT', `${d} conflicts with accepted actionable opportunities.`);
  if (d === 'no_action_justified') {
    const unresolved = content.checks.filter((c) => c.criticality === 'critical' && !(c.result !== 'unknown' && DETERMINATE_STATES.has(c.result)));
    if (unresolved.length > 0) add('outcome', 'NO_ACTION_WITHOUT_COVERAGE', `Critical checks unresolved: ${unresolved.map((c) => c.checkId).join(', ')}.`);
    if (!content.observations.some((o) => o.isStrength && o.review.decision !== 'rejected')) add('outcome', 'NO_ACTION_WITHOUT_STRENGTHS', 'No accepted strength supports a no-action result.');
  }
  for (const i of checkText(content.outcome.rationale, ctxFor([]))) add('outcome', i.code, i.message);
  for (const q of content.openQuestions) for (const i of checkText(q, ctxFor([]))) add(null, i.code, i.message);
  return issues;
}
