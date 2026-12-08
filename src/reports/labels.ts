/**
 * Plain-language labels for every enum that reaches a reader. Raw identifiers
 * (check IDs, status codes) stay in the internal record; reports show these.
 */

export const DISPOSITION_LABEL: Record<string, string> = {
  opportunities_proposed: 'Opportunities proposed for investigation',
  no_action_justified: 'No intervention justified by the available evidence',
  insufficient_evidence: 'Insufficient evidence to propose an intervention',
};

export const STATE_LABEL: Record<string, string> = {
  observed_present: 'observed',
  not_observed_within_scope: 'not observed within scope',
  unavailable: 'unavailable',
  blocked_by_target: 'blocked by the website',
  blocked_by_policy: 'not collected (source policy)',
  conflicting: 'conflicting',
  not_applicable: 'not applicable',
  untested: 'untested',
  unknown: 'unknown',
};

export const SUPPORT_LABEL: Record<string, string> = {
  directly_measured: 'directly measured',
  source_claim: "business's own claim (not verified)",
  operator_reported: 'operator reported',
  ambiguous: 'ambiguous',
  incomplete: 'incomplete',
};

export const INTERVENTION_LABEL: Record<string, string> = {
  investigate: 'Investigate',
  small_test: 'Small test',
  repair_verified_defect: 'Repair a verified defect',
  keep_current: 'Keep current approach',
  insufficient_evidence: 'Insufficient evidence',
};

export const IMPACT_LABEL: Record<string, string> = {
  unknown: 'unknown',
  owner_supported_hypothesis: 'owner-supported hypothesis',
  measured_association: 'measured association',
  experimentally_supported: 'experimentally supported',
};

export const EFFORT_LABEL: Record<string, string> = { small: 'small', medium: 'medium', large: 'large', unknown: 'unknown' };

export const DELIVERY_LABEL: Record<string, string> = {
  owner_diy: 'the owner (do it yourself)',
  existing_provider: 'an existing website provider',
  agency: 'an agency',
  no_spend: 'no spend required',
};

export const EVIDENCE_STATUS_LABEL: Record<string, string> = {
  ok: 'collected',
  target_error: 'website returned an error',
  blocked_by_target: 'blocked by the website',
  blocked_by_policy: 'not collected (source policy)',
  unavailable: 'unavailable',
};

/** Evidence statuses that mean "we could not find out" (never a business deficiency). */
export const UNKNOWN_EVIDENCE_STATUSES: ReadonlySet<string> = new Set(['blocked_by_target', 'blocked_by_policy', 'unavailable']);

export const SOURCE_TYPE_LABEL: Record<string, string> = {
  website_page: 'Website page',
  pagespeed: 'PageSpeed test',
  identity_listing: 'Business listing',
  operator_observation: 'Operator check',
  policy_block: 'Source not used',
};

export const PROVIDER_STATUS_LABEL: Record<string, string> = {
  success: 'succeeded',
  error: 'failed',
  not_called: 'not called',
  blocked_by_policy: 'not called (policy)',
};

export const PAGE_ROLE_LABEL: Record<string, string> = {
  home: 'home page',
  service: 'service page',
  proof: 'proof page',
  contact: 'contact page',
  conversion: 'conversion page',
};

export const JOURNEY_LABEL: Record<string, string> = { request_quote: 'request a quote', book_appointment: 'book an appointment' };

export const SUBJECT_ROLE_LABEL: Record<string, string> = { target: 'Target', declared_comparator: 'Declared comparator' };

export const IDENTITY_STATUS_LABEL: Record<string, string> = {
  confirmed: 'confirmed',
  operator_confirmed: 'confirmed by the operator',
};

export const CRITICALITY_LABEL: Record<string, string> = { critical: 'critical', supporting: 'supporting' };

/** Short names for checks, used where the full question would be too long. */
export const CHECK_LABEL: Record<string, string> = {
  primary_cta_present: 'call to action',
  cta_destination_reachable: 'call-to-action destination',
  contact_route_present: 'alternative contact route',
  service_described: 'service description',
  proof_present: 'proof content',
  source_claims: 'self-descriptions',
  mobile_performance: 'mobile performance',
  conversion_flow_interactive: 'interactive flow',
  third_party_reviews: 'third-party reviews',
  comparator_context: 'comparator context',
};

export const label = (map: Record<string, string>, value: string | null | undefined): string =>
  value == null ? '—' : (map[value] ?? value.replace(/_/g, ' '));

/** "2026-12-05 15:00 UTC" (minutes) — readable and unambiguous. */
export function formatTime(iso: string | null | undefined, precise = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const s = d.toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, precise ? 19 : 16)} UTC`;
}

export const formatDate = (iso: string | null | undefined): string => (iso ? formatTime(iso).slice(0, 10) : '—');
