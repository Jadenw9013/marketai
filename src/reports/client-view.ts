import { z } from 'zod';
import { DispositionSchema, type ReportContent } from '../domain/schemas.js';
import { parseHttpUrl } from '../policy/url.js';
import {
  CHECK_LABEL,
  CRITICALITY_LABEL,
  DELIVERY_LABEL,
  DISPOSITION_LABEL,
  EFFORT_LABEL,
  EVIDENCE_STATUS_LABEL,
  formatTime,
  IDENTITY_STATUS_LABEL,
  IMPACT_LABEL,
  INTERVENTION_LABEL,
  JOURNEY_LABEL,
  label,
  PAGE_ROLE_LABEL,
  SOURCE_TYPE_LABEL,
  STATE_LABEL,
  SUBJECT_ROLE_LABEL,
  SUPPORT_LABEL,
  UNKNOWN_EVIDENCE_STATUSES,
} from './labels.js';

/*
 * The client-facing report is an ALLOWLIST built from reviewer-accepted
 * content. It never contains raw page excerpts, review history, reviewer
 * notes, rejected model output, critic notes, or internal identifiers beyond
 * finding/evidence IDs. Attacker-controlled page text can reach a client only
 * as a short quote inside a finding that passed validators and was accepted
 * by a human reviewer. Client HTML and client JSON are both produced from
 * this one object, so they always show the same selection.
 */

const text = z.string().max(5000);
const id = z.string().max(40);

export const ClientReportSchema = z.strictObject({
  schemaVersion: z.literal('client-report.v1'),
  audience: z.literal('client'),
  notice: text,
  assessmentId: id,
  reportVersion: z.number().int().positive(),
  /** SHA-256 of the internal report content this view was generated from. */
  sourceContentHash: z.string().regex(/^[a-f0-9]{64}$/),
  approval: z.strictObject({ reviewer: text, approvedAt: z.string(), version: z.number().int().positive() }),
  labels: z.strictObject({ synthetic: z.boolean(), stubAnalysis: z.boolean(), syntheticNotice: text.nullable(), stubNotice: text.nullable() }),
  business: z.strictObject({
    name: text,
    domain: text,
    location: text,
    identityStatus: text,
    identityBasis: z.array(text),
    excludedLookalikes: z.array(z.strictObject({ name: text, location: text, reason: text })),
  }),
  journey: text,
  objective: text,
  collectionMode: z.enum(['fixture', 'live']),
  outcome: z.strictObject({ disposition: DispositionSchema, label: text, rationale: text }),
  coverage: z.strictObject({
    checksTotal: z.number().int(),
    determinate: z.number().int(),
    unknown: z.number().int(),
    blockedOrUnavailable: z.number().int(),
    conflicting: z.number().int(),
    untested: z.number().int(),
  }),
  opportunities: z
    .array(
      z.strictObject({
        id,
        title: text,
        intervention: text,
        effort: text,
        businessImpact: text,
        basedOnObservations: z.array(id),
        hypothesis: text,
        mechanism: text,
        alternativeExplanations: z.array(text),
        missingInformation: z.array(text),
        proposedAction: text,
        whoCouldDoIt: z.array(text),
        cheapestTest: text,
        successMeasure: text,
        disconfirmationMeasure: text,
        evidenceIds: z.array(id),
      }),
    )
    .max(3),
  strengths: z.array(z.strictObject({ observationId: id, statement: text })),
  observations: z.array(
    z.strictObject({
      id,
      statement: text,
      subjects: z.array(z.strictObject({ name: text, role: text })),
      state: text,
      support: text,
      check: text,
      quotes: z.array(z.strictObject({ evidenceId: id, text })),
      evidenceIds: z.array(id),
      scope: z.strictObject({ evidenceIds: z.array(id), method: text }).nullable(),
      limitations: z.array(text),
    }),
  ),
  checks: z.array(z.strictObject({ question: text, criticality: text, result: text, observationIds: z.array(id), note: text.nullable() })),
  unknowns: z.array(text),
  ownerQuestions: z.array(text),
  scope: z.strictObject({
    pages: z.array(z.strictObject({ url: text, role: text, subject: text })),
    comparators: z.array(z.strictObject({ name: text, domain: text, rationale: text })),
    collectedBetween: z.strictObject({ from: text, to: text }).nullable(),
  }),
  limitations: z.array(text),
  evidence: z.array(
    z.strictObject({
      id,
      kind: text,
      subject: text,
      url: z.string().nullable(),
      finalUrl: z.string().nullable(),
      status: text,
      detail: text.nullable(),
      httpStatus: z.number().int().nullable(),
      collectedAt: text,
      conditions: text.nullable(),
      citedBy: z.array(id),
    }),
  ),
});
export type ClientReport = z.infer<typeof ClientReportSchema>;

export const CLIENT_NOTICE =
  'Client report generated from an approved assessment version. It contains reviewer-accepted findings only; the internal assessment record (evidence excerpts, review history) is kept separately.';

const httpOnly = (u: string | null): string | null => (u && parseHttpUrl(u) ? u : null);

const SOURCE_ORDER = ['website_page', 'operator_observation', 'pagespeed', 'identity_listing', 'policy_block'];

/** Target before comparators, then website pages, operator checks, tests, listings; then by URL. */
export function sortEvidence<T extends { subjectRole: string; subjectName: string; sourceType: string; requestedUrl: string | null; id: string }>(evidence: T[]): T[] {
  const rank = (t: string) => (SOURCE_ORDER.indexOf(t) + 1 || 99);
  return [...evidence].sort(
    (a, b) =>
      Number(a.subjectRole !== 'target') - Number(b.subjectRole !== 'target') ||
      a.subjectName.localeCompare(b.subjectName) ||
      rank(a.sourceType) - rank(b.sourceType) ||
      (a.requestedUrl ?? '').localeCompare(b.requestedUrl ?? '') ||
      a.id.localeCompare(b.id),
  );
}

export function buildClientReport(
  content: ReportContent,
  contentHash: string,
  approval: { reviewer: string; approvedAt: string; version: number },
): ClientReport {
  const kept = <T extends { review: { decision: string } }>(items: T[]) => items.filter((i) => i.review.decision !== 'rejected');
  const observations = kept(content.observations);
  const opportunities = kept(content.opportunities);
  const citedBy = new Map<string, string[]>();
  const cite = (ev: string, by: string) => citedBy.set(ev, [...new Set([...(citedBy.get(ev) ?? []), by])]);
  for (const o of observations) for (const r of o.evidenceRefs) cite(r.evidenceId, o.id);
  for (const p of opportunities) for (const e of p.supportingEvidenceIds) cite(e, p.id);

  const unknownChecks = content.checks.filter((c) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(c.result));
  const unknownEvidence = content.evidence.filter((e) => UNKNOWN_EVIDENCE_STATUSES.has(e.status));
  const times = content.evidence.map((e) => e.retrievedAt).filter((t): t is string => !!t).sort();

  const client: ClientReport = {
    schemaVersion: 'client-report.v1',
    audience: 'client',
    notice: CLIENT_NOTICE,
    assessmentId: content.assessmentId,
    reportVersion: content.version,
    sourceContentHash: contentHash,
    approval,
    labels: {
      synthetic: content.synthetic,
      stubAnalysis: content.engine.isStub,
      syntheticNotice: content.synthetic ? 'SYNTHETIC FIXTURE: fictional business and evidence created for testing. Not a real assessment.' : null,
      stubNotice: content.engine.isStub ? content.engine.statement : null,
    },
    business: {
      name: content.business.name,
      domain: content.business.domain,
      location: content.business.location,
      identityStatus: label(IDENTITY_STATUS_LABEL, content.business.identity.status),
      identityBasis: content.business.identity.basis,
      excludedLookalikes: content.business.identity.excludedCandidates.map((c) => ({ name: c.name, location: c.location, reason: c.reason })),
    },
    journey: label(JOURNEY_LABEL, content.scope.journey),
    objective: content.scope.objective,
    collectionMode: content.scope.collectionMode,
    outcome: { disposition: content.outcome.disposition, label: label(DISPOSITION_LABEL, content.outcome.disposition), rationale: content.outcome.rationale },
    coverage: content.coverage,
    opportunities: opportunities.map((p) => ({
      id: p.id,
      title: p.title,
      intervention: label(INTERVENTION_LABEL, p.intervention.status),
      effort: label(EFFORT_LABEL, p.effort),
      businessImpact: label(IMPACT_LABEL, p.hypothesis.businessImpactStatus),
      basedOnObservations: p.observationIds,
      hypothesis: p.hypothesis.statement,
      mechanism: p.hypothesis.mechanism,
      alternativeExplanations: p.alternativeExplanations,
      missingInformation: p.missingInformation,
      proposedAction: p.intervention.action,
      whoCouldDoIt: p.intervention.deliveryOptions.map((d) => label(DELIVERY_LABEL, d)),
      cheapestTest: p.cheapestTest,
      successMeasure: p.successMeasure,
      disconfirmationMeasure: p.disconfirmationMeasure,
      evidenceIds: p.supportingEvidenceIds,
    })),
    strengths: observations.filter((o) => o.isStrength).map((o) => ({ observationId: o.id, statement: o.statement })),
    observations: observations.map((o) => ({
      id: o.id,
      statement: o.statement,
      subjects: o.subjects.map((s) => ({ name: s.name, role: label(SUBJECT_ROLE_LABEL, s.role) })),
      state: label(STATE_LABEL, o.state),
      support: label(SUPPORT_LABEL, o.support),
      check: label(CHECK_LABEL, o.checkId),
      quotes: o.evidenceRefs.filter((r) => r.quote).map((r) => ({ evidenceId: r.evidenceId, text: r.quote! })),
      evidenceIds: [...new Set(o.evidenceRefs.map((r) => r.evidenceId))],
      scope: o.scope ? { evidenceIds: o.scope.inspectedEvidenceIds, method: o.scope.method } : null,
      limitations: o.limitations,
    })),
    checks: content.checks.map((c) => ({
      question: c.question,
      criticality: label(CRITICALITY_LABEL, c.criticality),
      result: label(STATE_LABEL, c.result),
      observationIds: c.observationIds,
      note: c.note,
    })),
    unknowns: [
      ...unknownChecks.map((c) => `${c.question} — ${label(STATE_LABEL, c.result)}.${c.note ? ` ${c.note}` : ''}`),
      ...unknownEvidence.map(
        (e) => `${label(SOURCE_TYPE_LABEL, e.sourceType)}${e.requestedUrl ? ` ${e.requestedUrl}` : ''} (${e.subjectName}) — ${label(EVIDENCE_STATUS_LABEL, e.status)}${e.statusDetail ? `: ${e.statusDetail}` : ''}.`,
      ),
    ],
    ownerQuestions: content.openQuestions,
    scope: {
      pages: content.scope.pages.map((p) => ({ url: p.url, role: label(PAGE_ROLE_LABEL, p.role), subject: `${p.subjectName} (${label(SUBJECT_ROLE_LABEL, p.subjectRole).toLowerCase()})` })),
      comparators: content.scope.comparators.map((c) => ({ name: c.name, domain: c.domain, rationale: c.rationale })),
      collectedBetween: times.length ? { from: formatTime(times[0]), to: formatTime(times[times.length - 1]) } : null,
    },
    limitations: content.limitations,
    evidence: sortEvidence(content.evidence).map((e) => ({
      id: e.id,
      kind: label(SOURCE_TYPE_LABEL, e.sourceType),
      subject: `${e.subjectName} (${label(SUBJECT_ROLE_LABEL, e.subjectRole).toLowerCase()})`,
      url: httpOnly(e.requestedUrl),
      finalUrl: e.finalUrl && e.finalUrl !== e.requestedUrl ? httpOnly(e.finalUrl) : null,
      status: label(EVIDENCE_STATUS_LABEL, e.status),
      // "target returned HTTP 404" only repeats httpStatus.
      detail: e.status === 'ok' || (e.status === 'target_error' && /^target returned HTTP \d+$/.test(e.statusDetail ?? '')) ? null : e.statusDetail,
      httpStatus: e.targetStatus,
      collectedAt: formatTime(e.retrievedAt),
      conditions: [e.device, e.collectionMode === 'fixture' ? 'synthetic fixture replay' : null].filter(Boolean).join(', ') || null,
      citedBy: citedBy.get(e.id) ?? [],
    })),
  };
  return ClientReportSchema.parse(client);
}
