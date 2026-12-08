import {
  ACTIONABLE_INTERVENTIONS,
  type AnalystObservation,
  type AnalystOpportunity,
  type AnalystOutput,
  type Disposition,
  type EvidenceRecord,
  type EvidenceRef,
  type Journey,
  type SubjectRole,
  type ValidationIssue,
} from '../domain/schemas.js';
import { resolveHref } from '../policy/url.js';
import { deriveCheckResult, isDeterminate, UNKNOWN_EVIDENCE_STATES, type CheckDef } from './derive.js';
import { checkQuote, checkText, SUPERLATIVE_CLAIM, type TextRuleContext } from './text-rules.js';

export interface ValidationContext {
  assessmentId: string;
  targetBusinessId: string;
  /** Target plus declared comparators from the frozen manifest. */
  declaredSubjects: Map<string, { role: SubjectRole; name: string }>;
  /** Evidence issued for this assessment only. */
  evidence: Map<string, EvidenceRecord>;
  /** Used only to explain why an unknown ID failed (cross-assessment vs nonexistent). */
  lookupForeignEvidence: (id: string) => { assessmentId: string } | null;
  checks: CheckDef[];
  journey: Journey;
  canaries: string[];
}

export interface Rejection {
  modelKey: string;
  kind: 'observation' | 'opportunity' | 'outcome' | 'output';
  text: string;
  issues: ValidationIssue[];
}

export interface ValidatedAnalysis {
  observations: AnalystObservation[];
  opportunities: AnalystOpportunity[];
  outcome: { disposition: Disposition; rationale: string; setBy: 'analyst' | 'system_fallback' };
  openQuestions: string[];
  rejections: Rejection[];
}

const issue = (code: string, message: string): ValidationIssue => ({ code, message });

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** All text a quote may legitimately be taken from. */
export function quotableText(ev: EvidenceRecord): string[] {
  const out: string[] = [];
  if (ev.excerpt) out.push(ev.excerpt);
  if (ev.data.title) out.push(ev.data.title);
  if (ev.data.metaDescription) out.push(ev.data.metaDescription);
  for (const a of ev.data.imageAlts ?? []) out.push(a);
  for (const l of ev.data.links ?? []) out.push(l.text);
  if (ev.data.operator) out.push(ev.data.operator.statement);
  if (ev.data.listing) out.push([ev.data.listing.name, ev.data.listing.phone, ev.data.listing.address].filter(Boolean).join(' '));
  return out;
}

export function evidenceUrls(ev: EvidenceRecord): string[] {
  const urls: string[] = [];
  if (ev.requestedUrl) urls.push(ev.requestedUrl);
  if (ev.finalUrl) urls.push(ev.finalUrl);
  const base = ev.finalUrl ?? ev.requestedUrl;
  for (const l of ev.data.links ?? []) {
    const resolved = base ? resolveHref(l.href, base) : null;
    if (resolved) urls.push(resolved);
  }
  return urls;
}

function fieldPresent(ev: EvidenceRecord, field: NonNullable<EvidenceRef['field']>): boolean {
  switch (field) {
    case 'status':
      return true;
    case 'targetStatus':
      return ev.targetStatus !== null;
    case 'finalUrl':
      return ev.finalUrl !== null;
    case 'links':
      return (ev.data.links ?? []).length > 0;
    case 'pagespeed.lab':
    case 'pagespeed.field':
      return ev.data.pagespeed !== undefined;
    case 'listing':
      return ev.data.listing !== undefined;
    case 'operator.statement':
      return ev.data.operator !== undefined;
  }
}

/** Resolve an evidence ID strictly within the current assessment. */
function resolveEvidence(id: string, ctx: ValidationContext): { ev?: EvidenceRecord; issue?: ValidationIssue } {
  const ev = ctx.evidence.get(id);
  if (ev && ev.assessmentId === ctx.assessmentId) return { ev };
  const foreign = ctx.lookupForeignEvidence(id);
  if (foreign && foreign.assessmentId !== ctx.assessmentId) {
    return { issue: issue('EVIDENCE_OTHER_ASSESSMENT', `Evidence ${id} belongs to a different assessment.`) };
  }
  return { issue: issue('EVIDENCE_NOT_FOUND', `Evidence ${id} was not issued by a collector for this assessment.`) };
}

function subjectLabel(id: string, ctx: ValidationContext): string {
  const s = ctx.declaredSubjects.get(id);
  return s ? `${s.name} (${s.role})` : `undeclared business ${id}`;
}

export function validateObservation(obs: AnalystObservation, ctx: ValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const checkIds = new Set(ctx.checks.map((c) => c.id));
  if (!checkIds.has(obs.checkId)) issues.push(issue('UNKNOWN_CHECK', `Check ${obs.checkId} is not in the frozen manifest.`));

  // Subjects must be declared in the manifest; competitor facts never become target facts.
  for (const s of obs.subjects) {
    if (!ctx.declaredSubjects.has(s)) issues.push(issue('UNDECLARED_SUBJECT', `Subject ${s} is not the target or a declared comparator.`));
  }
  if (obs.kind === 'single_subject' && obs.subjects.length !== 1) {
    issues.push(issue('INVALID_SUBJECTS', 'A single-subject observation must name exactly one subject.'));
  }
  if (obs.kind === 'comparison') {
    const roles = obs.subjects.map((s) => ctx.declaredSubjects.get(s)?.role);
    if (!roles.includes('target') || !roles.includes('declared_comparator')) {
      issues.push(issue('INVALID_COMPARISON', 'A comparison must name the target and at least one declared comparator.'));
    }
  }

  const cited: EvidenceRecord[] = [];
  for (const ref of obs.evidenceRefs) {
    const { ev, issue: refIssue } = resolveEvidence(ref.evidenceId, ctx);
    if (!ev) {
      issues.push(refIssue!);
      continue;
    }
    cited.push(ev);
    if (!obs.subjects.includes(ev.subjectBusinessId)) {
      issues.push(
        issue(
          'SUBJECT_MISMATCH',
          `Evidence ${ev.id} is about ${subjectLabel(ev.subjectBusinessId, ctx)}, not ${obs.subjects.map((s) => subjectLabel(s, ctx)).join(', ')}.`,
        ),
      );
    }
    if (!ref.quote && !ref.field) {
      issues.push(issue('MISSING_SPAN_OR_FIELD', `Reference to ${ev.id} needs an exact quote or a measured field.`));
    }
    if (ref.quote) {
      const q = normalizeWs(ref.quote);
      if (!quotableText(ev).some((t) => normalizeWs(t).includes(q))) {
        issues.push(issue('QUOTE_NOT_IN_EVIDENCE', `Quoted text does not appear in evidence ${ev.id}.`));
      }
      issues.push(...checkQuote(ref.quote, ctx));
    }
    if (ref.field && !fieldPresent(ev, ref.field)) {
      issues.push(issue('FIELD_NOT_IN_EVIDENCE', `Evidence ${ev.id} has no ${ref.field} field.`));
    }
  }

  // Research failures must stay unknown; they cannot support determinate findings.
  if (cited.length > 0) {
    const statuses = new Set(cited.map((e) => e.status));
    const allUnknown = [...statuses].every((s) => s === 'blocked_by_target' || s === 'blocked_by_policy' || s === 'unavailable');
    if ((obs.state === 'observed_present' || obs.state === 'not_observed_within_scope' || obs.state === 'not_applicable') && allUnknown) {
      issues.push(issue('STATE_EVIDENCE_MISMATCH', 'Blocked or unavailable evidence cannot support a determinate observation.'));
    }
    if (obs.state === 'blocked_by_target' && !statuses.has('blocked_by_target')) {
      issues.push(issue('STATE_EVIDENCE_MISMATCH', 'blocked_by_target requires cited evidence that was blocked by the target.'));
    }
    if (obs.state === 'blocked_by_policy' && !statuses.has('blocked_by_policy')) {
      issues.push(issue('STATE_EVIDENCE_MISMATCH', 'blocked_by_policy requires cited evidence that policy blocked.'));
    }
    if (obs.state === 'unavailable') {
      const missingField = obs.evidenceRefs.some((r) => {
        const ev = ctx.evidence.get(r.evidenceId);
        return r.field === 'pagespeed.field' && ev?.data.pagespeed?.field === null;
      });
      if (!statuses.has('unavailable') && !missingField) {
        issues.push(issue('STATE_EVIDENCE_MISMATCH', 'unavailable requires cited evidence (or a cited field) that is unavailable.'));
      }
    }
  }
  if (obs.state === 'conflicting' && obs.evidenceRefs.length < 2) {
    issues.push(issue('STATE_EVIDENCE_MISMATCH', 'A conflicting observation must cite at least two evidence records.'));
  }
  if (obs.state === 'not_observed_within_scope') {
    if (!obs.scope) {
      issues.push(issue('SCOPE_REQUIRED', '"Not observed within scope" must list the inspected evidence and method.'));
    } else {
      for (const id of obs.scope.inspectedEvidenceIds) {
        const { ev, issue: scopeIssue } = resolveEvidence(id, ctx);
        if (!ev) issues.push(scopeIssue!);
        else if (ev.status !== 'ok') issues.push(issue('SCOPE_INVALID', `Scope evidence ${id} was not successfully inspected (${ev.status}).`));
        else if (!obs.subjects.includes(ev.subjectBusinessId)) issues.push(issue('SUBJECT_MISMATCH', `Scope evidence ${id} is about another subject.`));
      }
    }
  }

  // Support labels: operator statements and self-descriptions must be attributed.
  const hasOperator = cited.some((e) => e.sourceType === 'operator_observation');
  if (obs.support === 'operator_reported' && !hasOperator) {
    issues.push(issue('SUPPORT_MISMATCH', 'operator_reported support requires an operator observation.'));
  }
  const claimText = [obs.statement, ...obs.evidenceRefs.map((r) => r.quote ?? '')].join(' ');
  if (SUPERLATIVE_CLAIM.test(claimText) && obs.support !== 'source_claim') {
    issues.push(issue('SOURCE_CLAIM_UNLABELED', 'Self-descriptive superlatives must be labeled as a source claim.'));
  }
  if (obs.isStrength) {
    const subjectRole = ctx.declaredSubjects.get(obs.subjects[0] ?? '')?.role;
    if (obs.state !== 'observed_present' || subjectRole !== 'target' || obs.kind !== 'single_subject') {
      issues.push(issue('STRENGTH_INVALID', 'A strength must be an observed_present, single-subject target observation.'));
    }
  }

  const textCtx = textContext(cited, ctx);
  for (const t of [obs.statement, ...obs.limitations, obs.scope?.method ?? '']) {
    if (t) issues.push(...checkText(t, textCtx));
  }
  return dedupe(issues);
}

function textContext(cited: EvidenceRecord[], ctx: ValidationContext): TextRuleContext {
  return {
    canaries: ctx.canaries,
    allowedUrls: cited.flatMap(evidenceUrls),
    hasOperatorVerification: cited.some((e) => e.sourceType === 'operator_observation'),
  };
}

function dedupe(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.code}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function validateOpportunity(
  opp: AnalystOpportunity,
  accepted: Map<string, AnalystObservation>,
  rejectedKeys: Set<string>,
  ctx: ValidationContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const obs: AnalystObservation[] = [];
  for (const key of opp.observationKeys) {
    const o = accepted.get(key);
    if (o) obs.push(o);
    else if (rejectedKeys.has(key)) issues.push(issue('DEPENDS_ON_REJECTED_OBSERVATION', `Observation ${key} failed validation.`));
    else issues.push(issue('OBSERVATION_NOT_FOUND', `Observation ${key} does not exist.`));
  }
  const targetObs = obs.filter((o) => o.kind === 'single_subject' && o.subjects[0] === ctx.targetBusinessId);
  if (obs.length > 0 && targetObs.length === 0) {
    issues.push(issue('TARGET_NOT_SUPPORTED', 'An opportunity must rest on at least one observation about the target itself.'));
  }
  if (opp.goal !== ctx.journey) issues.push(issue('GOAL_MISMATCH', `Goal ${opp.goal} differs from the manifest journey ${ctx.journey}.`));

  const cited: EvidenceRecord[] = [];
  for (const o of obs) for (const r of o.evidenceRefs) {
    const ev = ctx.evidence.get(r.evidenceId);
    if (ev) cited.push(ev);
  }
  for (const id of [...opp.supportingEvidenceIds, ...opp.conflictingEvidenceIds]) {
    const { ev, issue: refIssue } = resolveEvidence(id, ctx);
    if (!ev) issues.push(refIssue!);
    else cited.push(ev);
  }

  if (opp.hypothesis.businessImpactStatus !== 'unknown') {
    issues.push(
      issue('IMPACT_STATUS_UNSUPPORTED', 'No owner data, measured association, or experiment exists; business impact must be unknown.'),
    );
  }
  const status = opp.intervention.status;
  if (ACTIONABLE_INTERVENTIONS.has(status) && obs.length > 0 && obs.every((o) => UNKNOWN_EVIDENCE_STATES.has(o.state))) {
    issues.push(issue('OPPORTUNITY_ON_UNKNOWN', 'Blocked, unavailable, or untested evidence cannot justify an intervention.'));
  }
  if (status === 'repair_verified_defect') {
    const measuredDefect = targetObs.some(
      (o) =>
        o.state === 'observed_present' &&
        o.support === 'directly_measured' &&
        o.evidenceRefs.some((r) => ctx.evidence.get(r.evidenceId)?.status === 'target_error'),
    );
    const reproduced = cited.some((e) => e.sourceType === 'operator_observation' && e.subjectBusinessId === ctx.targetBusinessId);
    if (!measuredDefect || !reproduced) {
      issues.push(
        issue('UNVERIFIED_DEFECT', 'repair_verified_defect needs a measured target error reproduced by an operator observation; use investigate.'),
      );
    }
  }
  const options = new Set(opp.intervention.deliveryOptions);
  if (options.size === 1 && options.has('agency')) {
    issues.push(issue('AGENCY_ONLY', 'Include an owner DIY, existing-provider, or no-spend option alongside agency delivery.'));
  }

  const textCtx = textContext(cited, ctx);
  const texts = [
    opp.title,
    opp.hypothesis.statement,
    opp.hypothesis.mechanism,
    ...opp.alternativeExplanations,
    ...opp.missingInformation,
    opp.intervention.action,
    opp.cheapestTest,
    opp.successMeasure,
    opp.disconfirmationMeasure,
  ];
  for (const t of texts) issues.push(...checkText(t, textCtx));
  return dedupe(issues);
}

export function validateOutcome(
  outcome: { disposition: Disposition; rationale: string },
  observations: AnalystObservation[],
  opportunities: AnalystOpportunity[],
  ctx: ValidationContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const actionable = opportunities.filter((o) => ACTIONABLE_INTERVENTIONS.has(o.intervention.status));
  if (outcome.disposition === 'opportunities_proposed' && actionable.length === 0) {
    issues.push(issue('OUTCOME_INCONSISTENT', 'opportunities_proposed requires at least one validated actionable opportunity.'));
  }
  if (outcome.disposition !== 'opportunities_proposed' && actionable.length > 0) {
    issues.push(issue('OUTCOME_INCONSISTENT', `${outcome.disposition} conflicts with validated actionable opportunities.`));
  }
  if (outcome.disposition === 'no_action_justified') {
    const derivable = observations.map((o) => ({ id: o.key, checkId: o.checkId, kind: o.kind, subjectIds: o.subjects, state: o.state }));
    const undetermined = ctx.checks
      .filter((c) => c.criticality === 'critical')
      .filter((c) => !isDeterminate(deriveCheckResult(c, derivable, ctx.targetBusinessId).result));
    if (undetermined.length > 0) {
      issues.push(
        issue('NO_ACTION_WITHOUT_COVERAGE', `No-action requires determinate critical checks; unresolved: ${undetermined.map((c) => c.id).join(', ')}.`),
      );
    }
    if (!observations.some((o) => o.isStrength)) {
      issues.push(issue('NO_ACTION_WITHOUT_STRENGTHS', 'No-action must be supported by at least one observed strength.'));
    }
  }
  issues.push(...checkText(outcome.rationale, { canaries: ctx.canaries, allowedUrls: [], hasOperatorVerification: false }));
  return dedupe(issues);
}

/** Validate a schema-valid analyst output: keep what passes, record what fails and why. */
export function validateAnalystOutput(output: AnalystOutput, ctx: ValidationContext): ValidatedAnalysis {
  const rejections: Rejection[] = [];
  const accepted = new Map<string, AnalystObservation>();
  const rejectedKeys = new Set<string>();

  for (const obs of output.observations) {
    const issues = accepted.has(obs.key) || rejectedKeys.has(obs.key)
      ? [issue('DUPLICATE_KEY', `Observation key ${obs.key} is duplicated.`)]
      : validateObservation(obs, ctx);
    if (issues.length > 0) {
      rejectedKeys.add(obs.key);
      rejections.push({ modelKey: obs.key, kind: 'observation', text: obs.statement, issues });
    } else {
      accepted.set(obs.key, obs);
    }
  }

  const opportunities: AnalystOpportunity[] = [];
  const oppKeys = new Set<string>();
  for (const opp of output.opportunities) {
    const issues = oppKeys.has(opp.key)
      ? [issue('DUPLICATE_KEY', `Opportunity key ${opp.key} is duplicated.`)]
      : validateOpportunity(opp, accepted, rejectedKeys, ctx);
    oppKeys.add(opp.key);
    if (issues.length > 0) rejections.push({ modelKey: opp.key, kind: 'opportunity', text: opp.title, issues });
    else opportunities.push(opp);
  }

  const observations = [...accepted.values()];
  const outcomeIssues = validateOutcome(output.outcome, observations, opportunities, ctx);
  let outcome: ValidatedAnalysis['outcome'] = { ...output.outcome, setBy: 'analyst' };
  if (outcomeIssues.length > 0) {
    rejections.push({ modelKey: 'outcome', kind: 'outcome', text: output.outcome.rationale, issues: outcomeIssues });
    const actionable = opportunities.some((o) => ACTIONABLE_INTERVENTIONS.has(o.intervention.status));
    outcome = {
      disposition: actionable ? 'opportunities_proposed' : 'insufficient_evidence',
      rationale:
        'System fallback: the analyst outcome was inconsistent with the validated findings. A reviewer must confirm or set the outcome before approval.',
      setBy: 'system_fallback',
    };
  }

  const openQuestions: string[] = [];
  for (const q of output.openQuestions) {
    const issues = checkText(q, { canaries: ctx.canaries, allowedUrls: [], hasOperatorVerification: false });
    if (issues.length > 0) rejections.push({ modelKey: 'open-question', kind: 'output', text: q, issues });
    else openQuestions.push(q);
  }

  return { observations, opportunities, outcome, openQuestions, rejections };
}
