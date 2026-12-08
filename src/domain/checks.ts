import type { Journey } from './schemas.js';

export interface CheckDefinition {
  id: string;
  question: (journey: Journey) => string;
  criticality: 'critical' | 'supporting';
  /** Why the check applies; frozen into the manifest. */
  applicability: string;
  /** Checks that provider-backed extraction cannot perform default to `untested`. */
  testableByExtraction: boolean;
  /** A disabled source makes the check blocked_by_policy rather than silently dropped. */
  requiresSource?: string;
  optional?: boolean;
  requiresComparators?: boolean;
}

const journeyLabel = (j: Journey) => (j === 'request_quote' ? 'quote request' : 'appointment booking');

export const CHECK_CATALOG: readonly CheckDefinition[] = [
  {
    id: 'primary_cta_present',
    question: (j) => `Is a ${journeyLabel(j)} call to action present on the inspected pages?`,
    criticality: 'critical',
    applicability: 'The stated customer action requires a visible route to start it.',
    testableByExtraction: true,
  },
  {
    id: 'cta_destination_reachable',
    question: (j) => `Does the inspected ${journeyLabel(j)} destination load for the collector?`,
    criticality: 'critical',
    applicability: 'A call to action is only useful if its destination loads.',
    testableByExtraction: true,
  },
  {
    id: 'contact_route_present',
    question: () => 'Is an alternative contact route (phone or address) published on the inspected pages?',
    criticality: 'critical',
    applicability: 'Customers who cannot use the primary route need an alternative.',
    testableByExtraction: true,
  },
  {
    id: 'service_described',
    question: () => 'Does the inspected service page describe the services offered?',
    criticality: 'supporting',
    applicability: 'Visitors need to recognise the service before acting.',
    testableByExtraction: true,
  },
  {
    id: 'proof_present',
    question: () => 'Does the site publish proof content (reviews, credentials, guarantees)? Content is a source claim.',
    criticality: 'supporting',
    applicability: 'Proof content can reduce uncertainty for first-time customers.',
    testableByExtraction: true,
  },
  {
    id: 'source_claims',
    question: () => 'Which superlative claims does the site make about itself (attributed, not verified)?',
    criticality: 'supporting',
    applicability: 'Self-descriptions must be attributed rather than repeated as fact.',
    testableByExtraction: true,
  },
  {
    id: 'mobile_performance',
    question: () => 'What do PageSpeed lab and field measurements report for the homepage on mobile?',
    criticality: 'supporting',
    applicability: 'Technical diagnostics can motivate an investigation; they do not estimate revenue.',
    testableByExtraction: true,
  },
  {
    id: 'conversion_flow_interactive',
    question: (j) => `Does the ${journeyLabel(j)} flow complete when used interactively?`,
    criticality: 'supporting',
    applicability: 'Recorded so the report states that the flow itself was not exercised.',
    testableByExtraction: false,
  },
  {
    id: 'third_party_reviews',
    question: () => 'What do third-party review listings show?',
    criticality: 'supporting',
    applicability: 'Requested by the operator as an optional check.',
    testableByExtraction: true,
    requiresSource: 'google_places',
    optional: true,
  },
  {
    id: 'comparator_context',
    question: (j) => `How do declared comparators present the ${journeyLabel(j)} route on sampled pages?`,
    criticality: 'supporting',
    applicability: 'Comparators were declared with documented rationale before interpretation.',
    testableByExtraction: true,
    requiresComparators: true,
  },
];

export function getCheck(id: string): CheckDefinition | undefined {
  return CHECK_CATALOG.find((c) => c.id === id);
}
