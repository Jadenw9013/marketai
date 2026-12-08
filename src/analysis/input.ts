import type {
  AnalystOutput,
  CriticObjection,
  EvidenceRecord,
  Journey,
  Link,
  ListingData,
  PageSpeedData,
} from '../domain/schemas.js';

/** What the model sees for one evidence record. Page content is explicitly marked untrusted. */
export interface ModelEvidenceView {
  id: string;
  key: string;
  subjectBusinessId: string;
  subjectRole: 'target' | 'declared_comparator';
  sourceType: EvidenceRecord['sourceType'];
  verificationMethod: EvidenceRecord['verificationMethod'];
  status: EvidenceRecord['status'];
  statusDetail: string | null;
  requestedUrl: string | null;
  finalUrl: string | null;
  targetStatus: number | null;
  cacheStatus: string;
  retrievedAt: string | null;
  device: string | null;
  pageRole: string | null;
  untrustedContent: {
    title: string | null;
    metaDescription: string | null;
    text: string | null;
    links: Link[];
    imageAlts: string[];
  } | null;
  pagespeed: PageSpeedData | null;
  listing: ListingData | null;
  operator: { statement: string; method: string; device: string | null; observedAt: string } | null;
}

export interface SubjectView {
  businessId: string;
  name: string;
  domain: string;
  location?: string;
  rationale?: string;
}

export interface CheckView {
  id: string;
  question: string;
  criticality: 'critical' | 'supporting';
  testableByExtraction: boolean;
}

export interface AnalystInput {
  schemaVersion: 'analyst-input.v1';
  assessmentId: string;
  journey: Journey;
  objective: string;
  target: SubjectView;
  comparators: SubjectView[];
  checks: CheckView[];
  evidence: ModelEvidenceView[];
  truncated: boolean;
}

export interface CriticInput {
  schemaVersion: 'critic-input.v1';
  journey: Journey;
  target: SubjectView;
  comparators: SubjectView[];
  evidence: ModelEvidenceView[];
  analystOutput: AnalystOutput;
}

export interface ReviserInput {
  schemaVersion: 'reviser-input.v1';
  journey: Journey;
  target: SubjectView;
  comparators: SubjectView[];
  checks: CheckView[];
  evidence: ModelEvidenceView[];
  previousOutput: AnalystOutput;
  objections: CriticObjection[];
}

function clip(s: string | null | undefined, max: number): string | null {
  if (s === null || s === undefined) return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function toModelEvidenceView(ev: EvidenceRecord, maxChars: number): ModelEvidenceView {
  const hasContent = ev.sourceType === 'website_page' && ev.excerpt !== null;
  return {
    id: ev.id,
    key: ev.key,
    subjectBusinessId: ev.subjectBusinessId,
    subjectRole: ev.subjectRole,
    sourceType: ev.sourceType,
    verificationMethod: ev.verificationMethod,
    status: ev.status,
    statusDetail: ev.statusDetail,
    requestedUrl: ev.requestedUrl,
    finalUrl: ev.finalUrl,
    targetStatus: ev.targetStatus,
    cacheStatus: ev.cacheStatus,
    retrievedAt: ev.retrievedAt,
    device: ev.sampleConditions.device ?? null,
    pageRole: ev.data.pageRole ?? null,
    untrustedContent: hasContent
      ? {
          title: clip(ev.data.title ?? null, 300),
          metaDescription: clip(ev.data.metaDescription ?? null, 400),
          text: clip(ev.excerpt, maxChars),
          links: (ev.data.links ?? []).slice(0, 40),
          imageAlts: (ev.data.imageAlts ?? []).slice(0, 10),
        }
      : null,
    pagespeed: ev.data.pagespeed ?? null,
    listing: ev.data.listing ?? null,
    operator: ev.data.operator ?? null,
  };
}

export function buildAnalystInput(params: {
  assessmentId: string;
  journey: Journey;
  objective: string;
  target: SubjectView;
  comparators: SubjectView[];
  checks: CheckView[];
  evidence: EvidenceRecord[];
  maxEvidenceChars: number;
  maxInputChars: number;
}): AnalystInput {
  let perEvidence = params.maxEvidenceChars;
  let truncated = false;
  for (;;) {
    const input: AnalystInput = {
      schemaVersion: 'analyst-input.v1',
      assessmentId: params.assessmentId,
      journey: params.journey,
      objective: params.objective,
      target: params.target,
      comparators: params.comparators,
      checks: params.checks,
      evidence: params.evidence.map((e) => toModelEvidenceView(e, perEvidence)),
      truncated,
    };
    if (JSON.stringify(input).length <= params.maxInputChars || perEvidence <= 200) return input;
    perEvidence = Math.floor(perEvidence / 2);
    truncated = true;
  }
}
