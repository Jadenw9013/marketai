import { CHECK_CATALOG } from '../domain/checks.js';
import type { Journey, OperatorInput, PageSelection } from '../domain/schemas.js';
import { hashCanonical } from '../domain/hash.js';
import type { Limits } from '../policy/limits.js';

/** Ceiling on follow-up pages per assessment (see ManifestContent.followUp). */
export const FOLLOW_UP_MAX_PAGES = 2;

export interface ManifestComparator {
  businessId: string;
  name: string;
  domain: string;
  location: string;
  rationale: string;
  pages: PageSelection[];
}

export interface ManifestCheck {
  id: string;
  question: string;
  criticality: 'critical' | 'supporting';
  applicability: string;
  testableByExtraction: boolean;
  requiresSource: string | null;
}

export interface ManifestContent {
  schemaVersion: 'manifest.v1';
  assessmentId: string;
  workspaceId: string;
  journey: Journey;
  objective: string;
  goalConfirmed: boolean;
  target: { businessId: string; name: string; domain: string; location: string };
  pages: PageSelection[];
  comparators: ManifestComparator[];
  checks: ManifestCheck[];
  pagespeed: { url: string; strategy: 'mobile' | 'desktop' }[];
  /**
   * Bounded follow-up research: after collection, up to `maxPages` more target
   * pages may be collected, chosen only from same-domain links found on
   * collected target pages. Absent on older manifests (no follow-up).
   */
  followUp?: { maxPages: number; source: 'links_on_collected_target_pages' };
  searchQueries: never[];
  sampling: { device: 'mobile' | 'desktop'; locale: string };
  limits: Limits;
  collectionMode: 'fixture' | 'live';
  versions: Record<string, string>;
}

/**
 * The manifest is frozen before collection: objective, scope, checks,
 * comparators, limits, and versions. It is stored immutably with its hash;
 * any later change requires a new audited revision and invalidates approval.
 */
export function buildManifest(params: {
  assessmentId: string;
  workspaceId: string;
  input: OperatorInput;
  target: ManifestContent['target'];
  comparators: ManifestComparator[];
  limits: Limits;
  collectionMode: 'fixture' | 'live';
  versions: Record<string, string>;
}): { content: ManifestContent; hash: string } {
  const { input } = params;
  const optional = new Set(input.optionalChecks ?? []);
  const checks: ManifestCheck[] = CHECK_CATALOG.filter((c) => {
    if (c.optional && !optional.has(c.id as never)) return false;
    if (c.requiresComparators && params.comparators.length === 0) return false;
    return true;
  }).map((c) => ({
    id: c.id,
    question: c.question(input.journey),
    criticality: c.criticality,
    applicability: c.applicability,
    testableByExtraction: c.testableByExtraction,
    requiresSource: c.requiresSource ?? null,
  }));
  const home = input.pages.find((p) => p.role === 'home') ?? input.pages[0]!;
  const content: ManifestContent = {
    schemaVersion: 'manifest.v1',
    assessmentId: params.assessmentId,
    workspaceId: params.workspaceId,
    journey: input.journey,
    objective: input.objective,
    goalConfirmed: true,
    target: params.target,
    pages: input.pages.slice(0, params.limits.maxTargetPages),
    comparators: params.comparators.slice(0, params.limits.maxComparators).map((c) => ({
      ...c,
      pages: c.pages.slice(0, params.limits.maxComparatorPages),
    })),
    checks,
    pagespeed: [{ url: home.url, strategy: 'mobile' }],
    followUp: { maxPages: params.collectionMode === 'live' ? FOLLOW_UP_MAX_PAGES : 0, source: 'links_on_collected_target_pages' },
    searchQueries: [],
    sampling: { device: 'mobile', locale: 'en-US' },
    limits: params.limits,
    collectionMode: params.collectionMode,
    versions: params.versions,
  };
  return { content, hash: hashCanonical(content) };
}
