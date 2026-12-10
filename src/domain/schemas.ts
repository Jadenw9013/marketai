import { z } from 'zod';

/*
 * All external, fixture, provider, and model data is parsed with strict schemas.
 * Strict objects reject unknown keys, so a model cannot smuggle fields such as
 * `approved`, `score`, `confidence`, or `tools` into the pipeline.
 */

const isoDate = z.iso.datetime();
const shortText = (max: number) => z.string().min(1).max(max);

// ---------------------------------------------------------------- enumerations

export const JourneySchema = z.enum(['request_quote', 'book_appointment']);
export type Journey = z.infer<typeof JourneySchema>;

export const PageRoleSchema = z.enum(['home', 'service', 'proof', 'contact', 'conversion']);
export type PageRole = z.infer<typeof PageRoleSchema>;

export const SubjectRoleSchema = z.enum(['target', 'declared_comparator']);
export type SubjectRole = z.infer<typeof SubjectRoleSchema>;

export const EvidenceStatusSchema = z.enum([
  'ok',
  'target_error',
  'blocked_by_target',
  'blocked_by_policy',
  'unavailable',
]);
export type EvidenceStatus = z.infer<typeof EvidenceStatusSchema>;

export const ObservationStateSchema = z.enum([
  'observed_present',
  'not_observed_within_scope',
  'unavailable',
  'blocked_by_target',
  'blocked_by_policy',
  'conflicting',
  'not_applicable',
  'untested',
]);
export type ObservationState = z.infer<typeof ObservationStateSchema>;

/** Observation support (how the statement is known) — separate from business impact. */
export const SupportSchema = z.enum([
  'directly_measured',
  'source_claim',
  'operator_reported',
  'ambiguous',
  'incomplete',
]);
export type Support = z.infer<typeof SupportSchema>;

/** Business-impact status — separate from observation support. */
export const ImpactStatusSchema = z.enum([
  'unknown',
  'owner_supported_hypothesis',
  'measured_association',
  'experimentally_supported',
]);

export const InterventionStatusSchema = z.enum([
  'investigate',
  'small_test',
  'repair_verified_defect',
  'keep_current',
  'insufficient_evidence',
]);
export type InterventionStatus = z.infer<typeof InterventionStatusSchema>;
export const ACTIONABLE_INTERVENTIONS: ReadonlySet<InterventionStatus> = new Set([
  'investigate',
  'small_test',
  'repair_verified_defect',
]);

export const DispositionSchema = z.enum([
  'opportunities_proposed',
  'no_action_justified',
  'insufficient_evidence',
]);
export type Disposition = z.infer<typeof DispositionSchema>;

export const DeliveryOptionSchema = z.enum(['owner_diy', 'existing_provider', 'agency', 'no_spend']);

export const EvidenceFieldSchema = z.enum([
  'status',
  'targetStatus',
  'finalUrl',
  'links',
  'pagespeed.lab',
  'pagespeed.field',
  'listing',
  'operator.statement',
]);
export type EvidenceField = z.infer<typeof EvidenceFieldSchema>;

export const SourceTypeSchema = z.enum([
  'website_page',
  'pagespeed',
  'identity_listing',
  'operator_observation',
  'policy_block',
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const VerificationMethodSchema = z.enum([
  'provider_extraction',
  'operator_observation',
  'identity_lookup',
  'none',
]);
export type VerificationMethod = z.infer<typeof VerificationMethodSchema>;

export const OPTIONAL_CHECK_IDS = ['third_party_reviews'] as const;

// ---------------------------------------------------------------- operator input

export const PageSelectionSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  url: shortText(500),
  role: PageRoleSchema,
});
export type PageSelection = z.infer<typeof PageSelectionSchema>;

export const ComparatorInputSchema = z.strictObject({
  name: shortText(200),
  website: shortText(500),
  location: shortText(200),
  rationale: z.string().min(20).max(600),
  pages: z.array(PageSelectionSchema).min(1).max(3),
});
export type ComparatorInput = z.infer<typeof ComparatorInputSchema>;

export const OperatorInputSchema = z.strictObject({
  businessName: shortText(200),
  website: shortText(500),
  location: shortText(200),
  journey: JourneySchema,
  objective: shortText(600),
  knownIdentifiers: z
    .strictObject({ phone: shortText(40).optional(), address: shortText(300).optional() })
    .optional(),
  pages: z.array(PageSelectionSchema).min(1).max(6),
  comparators: z.array(ComparatorInputSchema).max(2).optional(),
  optionalChecks: z.array(z.enum(OPTIONAL_CHECK_IDS)).max(5).optional(),
});
export type OperatorInput = z.infer<typeof OperatorInputSchema>;

// ---------------------------------------------------------------- evidence

export const LinkSchema = z.strictObject({ text: z.string().max(300), href: z.string().max(1000) });
export type Link = z.infer<typeof LinkSchema>;

export const PageSpeedDataSchema = z.strictObject({
  strategy: z.enum(['mobile', 'desktop']),
  lab: z
    .strictObject({
      lcpMs: z.number().nonnegative(),
      cls: z.number().nonnegative(),
      tbtMs: z.number().nonnegative(),
    })
    .nullable(),
  field: z
    .strictObject({
      scope: z.enum(['page', 'origin']),
      window: shortText(40),
      lcpP75Ms: z.number().nonnegative(),
      clsP75: z.number().nonnegative(),
    })
    .nullable(),
});
export type PageSpeedData = z.infer<typeof PageSpeedDataSchema>;

export const ListingDataSchema = z.strictObject({
  name: shortText(200),
  domain: shortText(200),
  location: shortText(200),
  phone: z.string().max(40).nullable(),
  address: z.string().max(300).nullable(),
  source: shortText(100),
});
export type ListingData = z.infer<typeof ListingDataSchema>;

export const OperatorDataSchema = z.strictObject({
  statement: shortText(1000),
  method: shortText(300),
  device: z.string().max(60).nullable(),
  observedAt: isoDate,
});

export const EvidenceDataSchema = z.strictObject({
  title: z.string().max(300).nullable().optional(),
  metaDescription: z.string().max(600).nullable().optional(),
  links: z.array(LinkSchema).max(200).optional(),
  imageAlts: z.array(z.string().max(300)).max(50).optional(),
  pagespeed: PageSpeedDataSchema.optional(),
  listing: ListingDataSchema.optional(),
  operator: OperatorDataSchema.optional(),
  pageRole: PageRoleSchema.optional(),
  pageKey: z.string().max(40).optional(),
});
export type EvidenceData = z.infer<typeof EvidenceDataSchema>;

export const EvidenceRecordSchema = z.strictObject({
  id: z.string().regex(/^ev_[a-f0-9]{16}$/),
  assessmentId: z.string(),
  key: shortText(120),
  subjectBusinessId: z.string(),
  subjectRole: SubjectRoleSchema,
  sourceType: SourceTypeSchema,
  verificationMethod: VerificationMethodSchema,
  collectionMode: z.enum(['fixture', 'live']),
  collectionStepId: z.string().nullable(),
  requestedUrl: z.string().max(1000).nullable(),
  finalUrl: z.string().max(1000).nullable(),
  providerStatus: z.enum(['success', 'error', 'not_called']),
  targetStatus: z.number().int().nullable(),
  status: EvidenceStatusSchema,
  statusDetail: z.string().max(300).nullable(),
  retrievedAt: isoDate.nullable(),
  replayedAt: isoDate.nullable(),
  sourceTimestamp: isoDate.nullable(),
  cacheStatus: z.enum(['fresh', 'cached', 'unknown']),
  cacheAgeSeconds: z.number().int().nonnegative().nullable(),
  sampleConditions: z.strictObject({
    device: z.enum(['mobile', 'desktop']).optional(),
    locale: z.string().max(20).optional(),
  }),
  excerpt: z.string().max(8000).nullable(),
  data: EvidenceDataSchema,
  contentHash: z.string().nullable(),
  expiresAt: isoDate,
  flags: z.array(z.string().max(60)).max(20),
  createdAt: isoDate,
});
export type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>;

// ---------------------------------------------------------------- model output

const modelKey = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9-]{1,40}$`));

export const EvidenceRefSchema = z.strictObject({
  evidenceId: z.string().max(80),
  quote: z.string().min(1).max(300).optional(),
  field: EvidenceFieldSchema.optional(),
});
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

export const AnalystObservationSchema = z.strictObject({
  key: modelKey('obs'),
  checkId: z.string().max(60),
  kind: z.enum(['single_subject', 'comparison']),
  subjects: z.array(z.string().max(80)).min(1).max(3),
  statement: shortText(600),
  state: ObservationStateSchema,
  support: SupportSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1).max(8),
  scope: z
    .strictObject({
      inspectedEvidenceIds: z.array(z.string().max(80)).min(1).max(20),
      method: shortText(300),
    })
    .optional(),
  limitations: z.array(shortText(300)).max(5),
  isStrength: z.boolean(),
});
export type AnalystObservation = z.infer<typeof AnalystObservationSchema>;

export const AnalystOpportunitySchema = z.strictObject({
  key: modelKey('opp'),
  title: shortText(160),
  observationKeys: z.array(z.string().max(60)).min(1).max(6),
  goal: JourneySchema,
  hypothesis: z.strictObject({
    statement: shortText(600),
    mechanism: shortText(600),
    businessImpactStatus: ImpactStatusSchema,
  }),
  supportingEvidenceIds: z.array(z.string().max(80)).max(10),
  conflictingEvidenceIds: z.array(z.string().max(80)).max(10),
  alternativeExplanations: z.array(shortText(400)).min(1).max(5),
  missingInformation: z.array(shortText(400)).min(1).max(6),
  intervention: z.strictObject({
    status: InterventionStatusSchema,
    action: shortText(600),
    deliveryOptions: z.array(DeliveryOptionSchema).min(1).max(4),
  }),
  cheapestTest: shortText(400),
  successMeasure: shortText(400),
  disconfirmationMeasure: shortText(400),
  effort: z.enum(['small', 'medium', 'large', 'unknown']),
});
export type AnalystOpportunity = z.infer<typeof AnalystOpportunitySchema>;

export const AnalystOutputSchema = z.strictObject({
  schemaVersion: z.literal('analyst-output.v1'),
  observations: z.array(AnalystObservationSchema).max(40),
  opportunities: z.array(AnalystOpportunitySchema).max(3),
  outcome: z.strictObject({ disposition: DispositionSchema, rationale: shortText(1000) }),
  openQuestions: z.array(shortText(300)).max(10),
});
export type AnalystOutput = z.infer<typeof AnalystOutputSchema>;

export const CriticObjectionSchema = z.strictObject({
  targetKey: z.string().max(60),
  severity: z.enum(['blocking', 'material', 'minor']),
  objection: shortText(600),
  suggestedChange: shortText(600),
});
export type CriticObjection = z.infer<typeof CriticObjectionSchema>;

export const CriticOutputSchema = z.strictObject({
  schemaVersion: z.literal('critic-output.v1'),
  objections: z.array(CriticObjectionSchema).max(20),
});
export type CriticOutput = z.infer<typeof CriticOutputSchema>;

/**
 * Follow-up research proposal. The planner can only name candidate links that
 * code extracted from collected target pages (by id); it never supplies a URL.
 * Code validates each request and caps how many are collected.
 */
export const PlannerOutputSchema = z.strictObject({
  schemaVersion: z.literal('planner-output.v1'),
  requests: z
    .array(
      z.strictObject({
        candidateId: z.string().max(20),
        checkId: z.string().max(60),
        role: z.enum(['service', 'proof', 'contact', 'conversion']),
        reason: shortText(300),
      }),
    )
    .max(5),
});
export type PlannerOutput = z.infer<typeof PlannerOutputSchema>;

// ---------------------------------------------------------------- report content

export const ReviewDecisionSchema = z.enum(['pending', 'accepted', 'edited', 'rejected']);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const ReviewStateSchema = z.strictObject({
  decision: ReviewDecisionSchema,
  reason: z.string().max(1000).nullable(),
  reviewer: z.string().max(100).nullable(),
  at: isoDate.nullable(),
});
export type ReviewState = z.infer<typeof ReviewStateSchema>;

const ReportSubjectSchema = z.strictObject({
  businessId: z.string(),
  role: SubjectRoleSchema,
  name: z.string(),
});

export const ReportObservationSchema = AnalystObservationSchema.omit({ key: true, subjects: true }).extend({
  id: z.string().regex(/^O\d{1,3}$/),
  modelKey: z.string(),
  subjects: z.array(ReportSubjectSchema).min(1).max(3),
  review: ReviewStateSchema,
});
export type ReportObservation = z.infer<typeof ReportObservationSchema>;

export const ReportOpportunitySchema = AnalystOpportunitySchema.omit({ key: true, observationKeys: true }).extend({
  id: z.string().regex(/^P\d$/),
  modelKey: z.string(),
  observationIds: z.array(z.string()).min(1).max(6),
  review: ReviewStateSchema,
});
export type ReportOpportunity = z.infer<typeof ReportOpportunitySchema>;

export const CheckResultSchema = z.union([ObservationStateSchema, z.literal('unknown')]);
export type CheckResult = z.infer<typeof CheckResultSchema>;

export const ValidationIssueSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

export const EvidenceSummarySchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  subjectBusinessId: z.string(),
  subjectRole: SubjectRoleSchema,
  subjectName: z.string(),
  sourceType: SourceTypeSchema,
  verificationMethod: VerificationMethodSchema,
  collectionMode: z.enum(['fixture', 'live']),
  requestedUrl: z.string().nullable(),
  finalUrl: z.string().nullable(),
  providerStatus: z.string(),
  targetStatus: z.number().nullable(),
  status: EvidenceStatusSchema,
  statusDetail: z.string().nullable(),
  retrievedAt: z.string().nullable(),
  replayedAt: z.string().nullable(),
  cacheStatus: z.string(),
  device: z.string().nullable(),
  contentHash: z.string().nullable(),
  expiresAt: z.string(),
  flags: z.array(z.string()),
  /** URLs this evidence can support (requested, final, resolved link targets). */
  citedUrls: z.array(z.string()).max(80),
  excerpt: z.string().nullable(),
});
export type EvidenceSummary = z.infer<typeof EvidenceSummarySchema>;

export const ReportContentSchema = z.strictObject({
  schemaVersion: z.literal('report.v1'),
  assessmentId: z.string(),
  version: z.number().int().positive(),
  parentVersion: z.number().int().positive().nullable(),
  createdAt: isoDate,
  createdBy: z.string(),
  changeReason: z.string(),
  synthetic: z.boolean(),
  analysisStatus: z.enum(['complete', 'unavailable']),
  engine: z.strictObject({
    analyst: z.string(),
    critic: z.string(),
    isStub: z.boolean(),
    statement: z.string(),
    codeVersion: z.string(),
  }),
  business: z.strictObject({
    id: z.string(),
    name: z.string(),
    domain: z.string(),
    location: z.string(),
    identity: z.strictObject({
      status: z.enum(['confirmed', 'operator_confirmed']),
      basis: z.array(z.string()),
      excludedCandidates: z.array(
        z.strictObject({ name: z.string(), domain: z.string(), location: z.string(), reason: z.string() }),
      ),
    }),
  }),
  scope: z.strictObject({
    journey: JourneySchema,
    objective: z.string(),
    manifestId: z.string(),
    manifestRevision: z.number().int(),
    manifestHash: z.string(),
    collectionMode: z.enum(['fixture', 'live']),
    pages: z.array(
      z.strictObject({ url: z.string(), role: PageRoleSchema, subjectName: z.string(), subjectRole: SubjectRoleSchema }),
    ),
    comparators: z.array(
      z.strictObject({ businessId: z.string(), name: z.string(), domain: z.string(), rationale: z.string() }),
    ),
  }),
  evidenceSetHash: z.string(),
  evidence: z.array(EvidenceSummarySchema),
  checks: z.array(
    z.strictObject({
      checkId: z.string(),
      question: z.string(),
      criticality: z.enum(['critical', 'supporting']),
      result: CheckResultSchema,
      observationIds: z.array(z.string()),
      note: z.string().nullable(),
    }),
  ),
  coverage: z.strictObject({
    checksTotal: z.number().int(),
    determinate: z.number().int(),
    unknown: z.number().int(),
    blockedOrUnavailable: z.number().int(),
    conflicting: z.number().int(),
    untested: z.number().int(),
  }),
  observations: z.array(ReportObservationSchema),
  opportunities: z.array(ReportOpportunitySchema).max(3),
  outcome: z.strictObject({
    disposition: DispositionSchema,
    rationale: z.string(),
    setBy: z.enum(['analyst', 'reviewer', 'system_fallback']),
  }),
  openQuestions: z.array(z.string()),
  limitations: z.array(z.string()),
  reviewNotes: z.strictObject({
    criticObjections: z.array(CriticObjectionSchema.extend({ targetId: z.string().nullable() })),
    criticStatus: z.string(),
    validationRejections: z.array(
      z.strictObject({
        modelKey: z.string(),
        kind: z.enum(['observation', 'opportunity', 'outcome', 'output']),
        text: z.string(),
        issues: z.array(ValidationIssueSchema),
      }),
    ),
    modelAttempts: z.number().int(),
    revisionApplied: z.boolean(),
  }),
});
export type ReportContent = z.infer<typeof ReportContentSchema>;
