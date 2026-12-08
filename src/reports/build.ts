import { deriveCheckResult, DETERMINATE_STATES, type CheckDef } from '../analysis/derive.js';
import type { AnalysisResult } from '../analysis/run-analysis.js';
import { evidenceUrls } from '../analysis/validators.js';
import { getCheck } from '../domain/checks.js';
import { hashCanonical } from '../domain/hash.js';
import type {
  EvidenceRecord,
  EvidenceSummary,
  ReportContent,
  ReportObservation,
  ReportOpportunity,
  SubjectRole,
} from '../domain/schemas.js';
import type { ManifestContent } from '../pipeline/manifest.js';

export function computeEvidenceSetHash(records: EvidenceRecord[]): string {
  return hashCanonical([...records].sort((a, b) => a.id.localeCompare(b.id)));
}

export function contentHash(content: ReportContent): string {
  return hashCanonical(content);
}

const STUB_STATEMENT =
  'Findings were produced by a deterministic stub, not a language model. They demonstrate the pipeline\'s evidence, validation, and review controls; they do not validate AI reasoning or analytic quality.';

export function standardLimitations(opts: { isStub: boolean; synthetic: boolean; hasComparators: boolean }): string[] {
  const out: string[] = [];
  if (opts.synthetic) out.push('Synthetic fixture data: the business, website, and evidence in this report are fictional and were created for testing.');
  if (opts.isStub) out.push(STUB_STATEMENT);
  out.push(
    'Only the listed pages were inspected, at the recorded times and sample conditions. Findings do not describe other pages, devices, or dates.',
    'Page content was extracted by a collector. Interactive flows (form submission, booking widgets, click or step counts) were not exercised unless an operator observation says so.',
    'No revenue, conversion, cost, or profit figures were measured or estimated. The business impact of every finding is unknown unless a cited source states otherwise.',
    'Statements the website makes about the business are reported as source claims, not verified facts.',
    'This report deliberately contains no overall grade or score.',
  );
  if (opts.hasComparators) out.push('Comparator observations describe only sampled pages of declared comparators; they are not a market ranking.');
  return out;
}

function summarize(ev: EvidenceRecord, subjectName: string, includeExcerpt: boolean): EvidenceSummary {
  return {
    id: ev.id,
    key: ev.key,
    subjectBusinessId: ev.subjectBusinessId,
    subjectRole: ev.subjectRole,
    subjectName,
    sourceType: ev.sourceType,
    verificationMethod: ev.verificationMethod,
    collectionMode: ev.collectionMode,
    requestedUrl: ev.requestedUrl,
    finalUrl: ev.finalUrl,
    providerStatus: ev.providerStatus,
    targetStatus: ev.targetStatus,
    status: ev.status,
    statusDetail: ev.statusDetail,
    retrievedAt: ev.retrievedAt,
    replayedAt: ev.replayedAt,
    cacheStatus: ev.cacheAgeSeconds !== null ? `${ev.cacheStatus} (age ${ev.cacheAgeSeconds}s)` : ev.cacheStatus,
    device: ev.sampleConditions.device ?? null,
    contentHash: ev.contentHash,
    expiresAt: ev.expiresAt,
    flags: ev.flags,
    citedUrls: [...new Set(evidenceUrls(ev))].slice(0, 80),
    excerpt: includeExcerpt
      ? (ev.excerpt ?? ev.data.operator?.statement ?? null)?.slice(0, 600) ?? null
      : null,
  };
}

/** Recompute checks and coverage from non-rejected observations. */
export function recomputeDerived(content: ReportContent): ReportContent {
  const targetId = content.business.id;
  const live = content.observations.filter((o) => o.review.decision !== 'rejected');
  const derivable = live.map((o) => ({ id: o.id, checkId: o.checkId, kind: o.kind, subjectIds: o.subjects.map((s) => s.businessId), state: o.state }));
  const checks = content.checks.map((c) => {
    const def: CheckDef = { id: c.checkId, criticality: c.criticality, testableByExtraction: getCheck(c.checkId)?.testableByExtraction ?? true };
    const { result, observationIds } = deriveCheckResult(def, derivable, targetId);
    let note: string | null = null;
    if (result === 'unknown') note = 'No validated observation addressed this check.';
    if (result === 'untested') note = 'Provider extraction cannot exercise this; it needs an operator observation or the later isolated-browser capability.';
    return { ...c, result, observationIds, note };
  });
  const count = (pred: (r: (typeof checks)[number]['result']) => boolean) => checks.filter((c) => pred(c.result)).length;
  return {
    ...content,
    checks,
    coverage: {
      checksTotal: checks.length,
      determinate: count((r) => r !== 'unknown' && DETERMINATE_STATES.has(r)),
      unknown: count((r) => r === 'unknown'),
      blockedOrUnavailable: count((r) => r === 'blocked_by_target' || r === 'blocked_by_policy' || r === 'unavailable'),
      conflicting: count((r) => r === 'conflicting'),
      untested: count((r) => r === 'untested'),
    },
  };
}

export function buildInitialReport(params: {
  assessmentId: string;
  createdAt: string;
  synthetic: boolean;
  codeVersion: string;
  modelId: string;
  isStub: boolean;
  business: ReportContent['business'];
  manifest: ManifestContent;
  manifestMeta: { id: string; revision: number; hash: string };
  evidence: EvidenceRecord[];
  subjects: Map<string, { role: SubjectRole; name: string }>;
  analysis: AnalysisResult;
  /** Protected markers (run canary, injected tokens) redacted from rejected-output text. */
  redact?: string[];
}): ReportContent {
  const { manifest, analysis } = params;
  const redact = (s: string) =>
    (params.redact ?? []).filter(Boolean).reduce((acc, token) => acc.split(token).join('[REDACTED]'), s);
  const redactRejection = (r: { modelKey: string; kind: 'observation' | 'opportunity' | 'outcome' | 'output'; text: string; issues: { code: string; message: string }[] }) => ({
    ...r,
    text: redact(r.text).slice(0, 600),
    issues: r.issues.map((i) => ({ code: i.code, message: redact(i.message) })),
  });
  const subjectOf = (id: string) => {
    const s = params.subjects.get(id);
    return { businessId: id, role: s?.role ?? ('target' as SubjectRole), name: s?.name ?? id };
  };
  const pending = { decision: 'pending' as const, reason: null, reviewer: null, at: null };

  let observations: ReportObservation[] = [];
  let opportunities: ReportOpportunity[] = [];
  const keyToId = new Map<string, string>();
  let outcome: ReportContent['outcome'];
  let openQuestions: string[] = [];
  let reviewNotes: ReportContent['reviewNotes'];

  if (analysis.status === 'complete') {
    const v = analysis.validated;
    const rank = (o: (typeof v.observations)[number]) => {
      if (o.kind === 'comparison') return 2;
      return params.subjects.get(o.subjects[0]!)?.role === 'target' ? 0 : 1;
    };
    const ordered = [...v.observations].sort((a, b) => rank(a) - rank(b));
    observations = ordered.map((o, i) => {
      const id = `O${i + 1}`;
      keyToId.set(o.key, id);
      const { key, subjects, ...rest } = o;
      return { ...rest, id, modelKey: key, subjects: subjects.map(subjectOf), review: { ...pending } };
    });
    opportunities = v.opportunities.map((p, i) => {
      const id = `P${i + 1}`;
      keyToId.set(p.key, id);
      const { key, observationKeys, ...rest } = p;
      return { ...rest, id, modelKey: key, observationIds: observationKeys.map((k) => keyToId.get(k) ?? k), review: { ...pending } };
    });
    outcome = { ...v.outcome };
    openQuestions = v.openQuestions;
    reviewNotes = {
      criticObjections: analysis.criticObjections.map((o) => ({ ...o, targetId: keyToId.get(o.targetKey) ?? null })),
      criticStatus: analysis.criticStatus,
      validationRejections: [...analysis.outputRejections, ...v.rejections].map(redactRejection),
      modelAttempts: analysis.attempts,
      revisionApplied: analysis.revisionApplied,
    };
  } else {
    outcome = {
      disposition: 'insufficient_evidence',
      rationale: `Analysis unavailable: ${analysis.reason}`,
      setBy: 'system_fallback',
    };
    reviewNotes = {
      criticObjections: [],
      criticStatus: 'not_run',
      validationRejections: analysis.outputRejections.map(redactRejection),
      modelAttempts: analysis.attempts,
      revisionApplied: false,
    };
  }

  const referenced = new Set<string>([
    ...observations.flatMap((o) => o.evidenceRefs.map((r) => r.evidenceId)),
    ...opportunities.flatMap((p) => [...p.supportingEvidenceIds, ...p.conflictingEvidenceIds]),
  ]);
  const roleOrder = (r: SubjectRole) => (r === 'target' ? 0 : 1);
  const evidence = [...params.evidence]
    .sort((a, b) => roleOrder(a.subjectRole) - roleOrder(b.subjectRole) || a.key.localeCompare(b.key))
    .map((ev) => summarize(ev, subjectOf(ev.subjectBusinessId).name, referenced.has(ev.id)));

  const content: ReportContent = {
    schemaVersion: 'report.v1',
    assessmentId: params.assessmentId,
    version: 1,
    parentVersion: null,
    createdAt: params.createdAt,
    createdBy: 'pipeline',
    changeReason: 'Initial draft from validated analysis.',
    synthetic: params.synthetic,
    analysisStatus: analysis.status,
    engine: {
      analyst: params.modelId,
      critic: params.modelId,
      isStub: params.isStub,
      statement: params.isStub ? STUB_STATEMENT : 'Model output was schema-checked and validated; humans adjudicate semantic support.',
      codeVersion: params.codeVersion,
    },
    business: params.business,
    scope: {
      journey: manifest.journey,
      objective: manifest.objective,
      manifestId: params.manifestMeta.id,
      manifestRevision: params.manifestMeta.revision,
      manifestHash: params.manifestMeta.hash,
      collectionMode: manifest.collectionMode,
      pages: [
        ...manifest.pages.map((p) => ({ url: p.url, role: p.role, subjectName: manifest.target.name, subjectRole: 'target' as const })),
        ...manifest.comparators.flatMap((c) =>
          c.pages.map((p) => ({ url: p.url, role: p.role, subjectName: c.name, subjectRole: 'declared_comparator' as const })),
        ),
      ],
      comparators: manifest.comparators.map((c) => ({ businessId: c.businessId, name: c.name, domain: c.domain, rationale: c.rationale })),
    },
    evidenceSetHash: computeEvidenceSetHash(params.evidence),
    evidence,
    checks: manifest.checks.map((c) => ({
      checkId: c.id,
      question: c.question,
      criticality: c.criticality,
      result: 'unknown' as const,
      observationIds: [],
      note: null,
    })),
    coverage: { checksTotal: 0, determinate: 0, unknown: 0, blockedOrUnavailable: 0, conflicting: 0, untested: 0 },
    observations,
    opportunities,
    outcome,
    openQuestions,
    limitations: standardLimitations({ isStub: params.isStub, synthetic: params.synthetic, hasComparators: manifest.comparators.length > 0 }),
    reviewNotes,
  };
  return recomputeDerived(content);
}
