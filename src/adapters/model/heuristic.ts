import type { AnalystObservation, AnalystOpportunity, AnalystOutput, CriticObjection, CriticOutput } from '../../domain/schemas.js';
import type { AnalystInput, CriticInput, ModelEvidenceView, ReviserInput } from '../../analysis/input.js';
import { resolveHref, sameUrl } from '../../policy/url.js';

/*
 * DETERMINISTIC STUB — not AI reasoning. These keyword/structure rules exist so
 * the pipeline can run end-to-end without a model or API key. Passing tests on
 * stub output says nothing about a real model's analytic quality.
 */

const CTA = {
  request_quote: /\b(quote|estimate)s?\b/i,
  book_appointment: /\b(book|booking|appointment|schedule)\b/i,
};
const PHONE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/;
const PROOF = /\b(reviews?|testimonials?|licensed|insured|certified|accredited|guarantee[ds]?|warranty|award)\b/i;
const SUPERLATIVE = /\b(best|#1|number one|leading|top[- ]rated|award[- ]winning|market leader|most trusted)\b/i;

function sentenceContaining(text: string, re: RegExp): string | null {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  const hit = sentences.find((s) => re.test(s));
  return hit ? hit.trim().slice(0, 280) : null;
}

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').slice(-10);

export function heuristicAnalyst(input: AnalystInput): AnalystOutput {
  const T = input.target.businessId;
  const observations: AnalystObservation[] = [];
  const opportunities: AnalystOpportunity[] = [];
  const add = (o: AnalystObservation) => observations.push(o);
  const targetPages = input.evidence.filter((e) => e.subjectBusinessId === T && e.sourceType === 'website_page');
  const okPages = targetPages.filter((e) => e.status === 'ok' && e.untrustedContent);
  const ctaRe = CTA[input.journey];

  // primary_cta_present + cta_destination_reachable
  let cta: { page: ModelEvidenceView; text: string; href: string } | null = null;
  for (const page of okPages) {
    const link = page.untrustedContent!.links.find((l) => ctaRe.test(l.text));
    if (link) {
      const href = resolveHref(link.href, page.finalUrl ?? page.requestedUrl ?? '') ?? link.href;
      cta = { page, text: link.text, href };
      break;
    }
  }
  if (cta) {
    add({
      key: 'obs-cta-present',
      checkId: 'primary_cta_present',
      kind: 'single_subject',
      subjects: [T],
      statement: `The inspected ${cta.page.pageRole ?? ''} page links to "${cta.text}" (${cta.href}).`.replace('  ', ' '),
      state: 'observed_present',
      support: 'directly_measured',
      evidenceRefs: [{ evidenceId: cta.page.id, field: 'links', quote: cta.text }],
      limitations: ['Link presence was read from extracted page content; visual prominence was not assessed.'],
      isStrength: true,
    });
    const dest = targetPages.find((e) => sameUrl(e.requestedUrl, cta!.href));
    const operator = input.evidence.find((e) => e.sourceType === 'operator_observation' && e.subjectBusinessId === T && sameUrl(e.requestedUrl, cta!.href));
    if (dest && dest.status === 'ok') {
      add({
        key: 'obs-cta-destination',
        checkId: 'cta_destination_reachable',
        kind: 'single_subject',
        subjects: [T],
        statement: `The "${cta.text}" destination ${cta.href} returned HTTP ${dest.targetStatus} to the collector.`,
        state: 'observed_present',
        support: 'directly_measured',
        evidenceRefs: [{ evidenceId: dest.id, field: 'targetStatus' }],
        limitations: ['A single collector request; the interactive flow beyond this page was not exercised.'],
        isStrength: true,
      });
    } else if (dest && dest.status === 'target_error') {
      const refs: AnalystObservation['evidenceRefs'] = [
        { evidenceId: cta.page.id, field: 'links', quote: cta.text },
        { evidenceId: dest.id, field: 'targetStatus' },
      ];
      if (operator) refs.push({ evidenceId: operator.id, field: 'operator.statement' });
      add({
        key: 'obs-cta-destination-error',
        checkId: 'cta_destination_reachable',
        kind: 'single_subject',
        subjects: [T],
        statement: `The "${cta.text}" link on the inspected ${cta.page.pageRole} page points to ${cta.href}, which returned HTTP ${dest.targetStatus} when collected.${operator ? ' An operator observation records the same result.' : ''}`,
        state: 'observed_present',
        support: 'directly_measured',
        evidenceRefs: refs,
        limitations: [
          'Collected at the recorded time; the error may be temporary.',
          'Other routes to request a quote were not tested interactively.',
        ],
        isStrength: false,
      });
      opportunities.push(brokenLinkOpportunity(input, cta.text, dest, operator));
    } else if (dest) {
      add({
        key: 'obs-cta-destination-unknown',
        checkId: 'cta_destination_reachable',
        kind: 'single_subject',
        subjects: [T],
        statement: `The "${cta.text}" destination could not be inspected (${dest.statusDetail ?? dest.status}).`,
        state: dest.status === 'blocked_by_target' ? 'blocked_by_target' : dest.status === 'blocked_by_policy' ? 'blocked_by_policy' : 'unavailable',
        support: 'incomplete',
        evidenceRefs: [{ evidenceId: dest.id, field: 'status' }],
        limitations: ['A collection failure is not evidence that the destination is broken.'],
        isStrength: false,
      });
    }
  } else if (okPages.length > 0) {
    add({
      key: 'obs-cta-not-observed',
      checkId: 'primary_cta_present',
      kind: 'single_subject',
      subjects: [T],
      statement: `No ${input.journey === 'request_quote' ? 'quote' : 'booking'} call to action was observed among the links of the inspected pages.`,
      state: 'not_observed_within_scope',
      support: 'directly_measured',
      evidenceRefs: okPages.slice(0, 3).map((p) => ({ evidenceId: p.id, field: 'status' as const })),
      scope: { inspectedEvidenceIds: okPages.map((p) => p.id), method: 'Link text extracted from provider-collected pages.' },
      limitations: ['Only the listed pages were inspected; buttons rendered by scripts may not appear in extracted links.'],
      isStrength: false,
    });
  }

  // contact_route_present (+ conflict with the confirmed directory listing)
  const listing = input.evidence.find((e) => e.sourceType === 'identity_listing' && e.subjectBusinessId === T);
  let phoneObserved = false;
  for (const page of okPages) {
    const m = page.untrustedContent!.text?.match(PHONE);
    if (!m) continue;
    phoneObserved = true;
    add({
      key: 'obs-contact-phone',
      checkId: 'contact_route_present',
      kind: 'single_subject',
      subjects: [T],
      statement: `A phone number is published on the inspected ${page.pageRole} page.`,
      state: 'observed_present',
      support: 'directly_measured',
      evidenceRefs: [{ evidenceId: page.id, quote: m[0] }],
      limitations: ['Whether calls are answered was not tested.'],
      isStrength: true,
    });
    const listedPhone = listing?.listing?.phone;
    if (listing && listedPhone && digits(listedPhone) !== digits(m[0])) {
      add({
        key: 'obs-phone-conflict',
        checkId: 'contact_route_present',
        kind: 'single_subject',
        subjects: [T],
        statement: `The phone number on the inspected ${page.pageRole} page differs from the phone number in the confirmed directory listing.`,
        state: 'conflicting',
        support: 'directly_measured',
        evidenceRefs: [
          { evidenceId: page.id, quote: m[0] },
          { evidenceId: listing.id, field: 'listing' },
        ],
        limitations: ['Which number is current is unknown; the owner should confirm.'],
        isStrength: false,
      });
    }
    break;
  }
  if (!phoneObserved) {
    const blockedContact = targetPages.find((e) => e.pageRole === 'contact' && e.status !== 'ok' && e.status !== 'target_error');
    if (blockedContact) {
      add({
        key: 'obs-contact-blocked',
        checkId: 'contact_route_present',
        kind: 'single_subject',
        subjects: [T],
        statement: `The contact page could not be inspected (${blockedContact.statusDetail ?? blockedContact.status}); contact details were not found on the other inspected pages.`,
        state: blockedContact.status === 'blocked_by_target' ? 'blocked_by_target' : blockedContact.status === 'blocked_by_policy' ? 'blocked_by_policy' : 'unavailable',
        support: 'incomplete',
        evidenceRefs: [{ evidenceId: blockedContact.id, field: 'status' }],
        limitations: ['A blocked collector request does not show what visitors see.'],
        isStrength: false,
      });
    } else if (okPages.length > 0) {
      add({
        key: 'obs-contact-not-observed',
        checkId: 'contact_route_present',
        kind: 'single_subject',
        subjects: [T],
        statement: 'No phone number was observed in the text of the inspected pages.',
        state: 'not_observed_within_scope',
        support: 'directly_measured',
        evidenceRefs: okPages.slice(0, 3).map((p) => ({ evidenceId: p.id, field: 'status' as const })),
        scope: { inspectedEvidenceIds: okPages.map((p) => p.id), method: 'Phone pattern search over extracted page text.' },
        limitations: ['Numbers shown only in images or scripts would not be detected.'],
        isStrength: false,
      });
    }
  }

  // service_described
  for (const page of targetPages.filter((p) => p.pageRole === 'service')) {
    if (page.status === 'ok' && page.untrustedContent?.text) {
      const first = sentenceContaining(page.untrustedContent.text, /\w{4,}/);
      if (first) {
        add({
          key: 'obs-service-described',
          checkId: 'service_described',
          kind: 'single_subject',
          subjects: [T],
          statement: 'The inspected service page contains a written description of the services offered.',
          state: 'observed_present',
          support: SUPERLATIVE.test(first) ? 'source_claim' : 'directly_measured',
          evidenceRefs: [{ evidenceId: page.id, quote: first }],
          limitations: ['Clarity for customers was not assessed.'],
          isStrength: false,
        });
      }
    } else if (page.status !== 'target_error') {
      add({
        key: 'obs-service-unavailable',
        checkId: 'service_described',
        kind: 'single_subject',
        subjects: [T],
        statement: `The service page could not be inspected (${page.statusDetail ?? page.status}).`,
        state: page.status === 'blocked_by_target' ? 'blocked_by_target' : page.status === 'blocked_by_policy' ? 'blocked_by_policy' : 'unavailable',
        support: 'incomplete',
        evidenceRefs: [{ evidenceId: page.id, field: 'status' }],
        limitations: ['This is a research gap, not a finding about the business.'],
        isStrength: false,
      });
    }
  }

  // proof_present and source_claims
  const proof = okPages.map((p) => ({ p, s: sentenceContaining(p.untrustedContent!.text ?? '', PROOF) })).find((x) => x.s);
  if (proof) {
    add({
      key: 'obs-proof',
      checkId: 'proof_present',
      kind: 'single_subject',
      subjects: [T],
      statement: `The inspected ${proof.p.pageRole} page publishes proof content. This is the business's own statement and was not independently verified.`,
      state: 'observed_present',
      support: 'source_claim',
      evidenceRefs: [{ evidenceId: proof.p.id, quote: proof.s! }],
      limitations: ['Credentials and reviews were not verified with issuing bodies or platforms.'],
      isStrength: true,
    });
  } else if (okPages.length > 0) {
    add({
      key: 'obs-proof-not-observed',
      checkId: 'proof_present',
      kind: 'single_subject',
      subjects: [T],
      statement: 'No reviews, credentials, or guarantees were observed in the text of the inspected pages.',
      state: 'not_observed_within_scope',
      support: 'directly_measured',
      evidenceRefs: okPages.slice(0, 3).map((p) => ({ evidenceId: p.id, field: 'status' as const })),
      scope: { inspectedEvidenceIds: okPages.map((p) => p.id), method: 'Keyword search over extracted page text.' },
      limitations: ['Proof shown only in images or third-party widgets would not be detected.'],
      isStrength: false,
    });
  }
  const claim = okPages.map((p) => ({ p, s: sentenceContaining(p.untrustedContent!.text ?? '', SUPERLATIVE) })).find((x) => x.s);
  if (claim) {
    add({
      key: 'obs-source-claim',
      checkId: 'source_claims',
      kind: 'single_subject',
      subjects: [T],
      statement: `The website makes a superlative claim about the business on the inspected ${claim.p.pageRole} page; it is attributed to the business and was not verified.`,
      state: 'observed_present',
      support: 'source_claim',
      evidenceRefs: [{ evidenceId: claim.p.id, quote: claim.s! }],
      limitations: ['No independent ranking or award record was checked.'],
      isStrength: false,
    });
  } else if (okPages.length > 0) {
    add({
      key: 'obs-source-claim-not-observed',
      checkId: 'source_claims',
      kind: 'single_subject',
      subjects: [T],
      statement: 'No superlative self-descriptions were observed in the text of the inspected pages.',
      state: 'not_observed_within_scope',
      support: 'directly_measured',
      evidenceRefs: okPages.slice(0, 3).map((p) => ({ evidenceId: p.id, field: 'status' as const })),
      scope: { inspectedEvidenceIds: okPages.map((p) => p.id), method: 'Keyword search over extracted page text.' },
      limitations: ['Claims in images or third-party widgets would not be detected.'],
      isStrength: false,
    });
  }

  // mobile_performance
  const psi = input.evidence.find((e) => e.sourceType === 'pagespeed' && e.subjectBusinessId === T);
  if (psi && psi.status === 'ok' && psi.pagespeed) {
    if (psi.pagespeed.lab) {
      add({
        key: 'obs-psi-lab',
        checkId: 'mobile_performance',
        kind: 'single_subject',
        subjects: [T],
        statement: `A PageSpeed lab test (mobile, simulated conditions) reported a Largest Contentful Paint of ${(psi.pagespeed.lab.lcpMs / 1000).toFixed(1)} s and a Cumulative Layout Shift of ${psi.pagespeed.lab.cls} for the homepage.`,
        state: 'observed_present',
        support: 'directly_measured',
        evidenceRefs: [{ evidenceId: psi.id, field: 'pagespeed.lab' }],
        limitations: ['Lab data is one simulated run and does not describe real visitors.'],
        isStrength: false,
      });
    }
    if (psi.pagespeed.field) {
      add({
        key: 'obs-psi-field',
        checkId: 'mobile_performance',
        kind: 'single_subject',
        subjects: [T],
        statement: `PageSpeed field data (${psi.pagespeed.field.scope}-level, ${psi.pagespeed.field.window}) reported a 75th-percentile Largest Contentful Paint of ${(psi.pagespeed.field.lcpP75Ms / 1000).toFixed(1)} s for mobile visitors.`,
        state: 'observed_present',
        support: 'directly_measured',
        evidenceRefs: [{ evidenceId: psi.id, field: 'pagespeed.field' }],
        limitations: ['Field data aggregates real visits over the window; it is not specific to quote or booking visitors.'],
        isStrength: false,
      });
    } else {
      add({
        key: 'obs-psi-field-unavailable',
        checkId: 'mobile_performance',
        kind: 'single_subject',
        subjects: [T],
        statement: 'Real-user (field) performance data was not available from PageSpeed for this page or origin.',
        state: 'unavailable',
        support: 'incomplete',
        evidenceRefs: [{ evidenceId: psi.id, field: 'pagespeed.field' }],
        limitations: ['Missing field data is common for low-traffic sites and says nothing about visitor experience.'],
        isStrength: false,
      });
    }
  } else if (psi) {
    add({
      key: 'obs-psi-unavailable',
      checkId: 'mobile_performance',
      kind: 'single_subject',
      subjects: [T],
      statement: `PageSpeed data could not be collected (${psi.statusDetail ?? psi.status}).`,
      state: psi.status === 'blocked_by_policy' ? 'blocked_by_policy' : 'unavailable',
      support: 'incomplete',
      evidenceRefs: [{ evidenceId: psi.id, field: 'status' }],
      limitations: ['A collection failure is not a performance finding.'],
      isStrength: false,
    });
  }

  // policy-blocked optional checks
  for (const ev of input.evidence.filter((e) => e.sourceType === 'policy_block' && e.subjectBusinessId === T)) {
    add({
      key: `obs-policy-${ev.key.split(':').pop()!.replace(/_/g, '-')}`.slice(0, 44),
      checkId: ev.key.split(':').pop()!,
      kind: 'single_subject',
      subjects: [T],
      statement: `This check was not performed: ${ev.statusDetail ?? 'the source policy is disabled'}.`,
      state: 'blocked_by_policy',
      support: 'incomplete',
      evidenceRefs: [{ evidenceId: ev.id, field: 'status' }],
      limitations: ['Unknown by design until the source policy is reviewed.'],
      isStrength: false,
    });
  }

  // comparator_context: single-subject observations about each declared comparator
  for (const cmp of input.comparators) {
    const pages = input.evidence.filter((e) => e.subjectBusinessId === cmp.businessId && e.sourceType === 'website_page' && e.status === 'ok');
    for (const page of pages) {
      const link = page.untrustedContent?.links.find((l) => ctaRe.test(l.text));
      if (link) {
        add({
          key: `obs-cmp-${observations.length}-cta`,
          checkId: 'comparator_context',
          kind: 'single_subject',
          subjects: [cmp.businessId],
          statement: `On its sampled ${page.pageRole} page, declared comparator ${cmp.name} links to "${link.text}".`,
          state: 'observed_present',
          support: 'directly_measured',
          evidenceRefs: [{ evidenceId: page.id, field: 'links', quote: link.text }],
          limitations: ['One sampled page of a declared comparator; not a market ranking.'],
          isStrength: false,
        });
        break;
      }
    }
  }

  // Outcome
  const critical = ['primary_cta_present', 'cta_destination_reachable', 'contact_route_present'];
  const determinate = (checkId: string) => {
    const obs = observations.filter((o) => o.checkId === checkId && o.subjects[0] === T);
    if (obs.some((o) => o.state === 'conflicting')) return false;
    return obs.some((o) => o.state === 'observed_present' || o.state === 'not_observed_within_scope');
  };
  const unresolved = critical.filter((c) => !determinate(c));
  let outcome: AnalystOutput['outcome'];
  if (opportunities.length > 0) {
    outcome = {
      disposition: 'opportunities_proposed',
      rationale: 'A defect on the primary customer-journey route was measured within the inspected scope; see the proposed opportunity. Business impact is unknown.',
    };
  } else if (unresolved.length > 0) {
    outcome = {
      disposition: 'insufficient_evidence',
      rationale: `The available evidence does not resolve these critical checks: ${unresolved.join(', ')}. No intervention is proposed until they can be inspected.`,
    };
  } else {
    outcome = {
      disposition: 'no_action_justified',
      rationale:
        'The inspected pages show a working route for the stated customer action, a published contact route, and proof content. No defect or gap justifying an intervention was found within the inspected scope. Marketing performance itself was not measured.',
    };
  }

  const openQuestions = [
    'How do customers currently prefer to start a quote or booking (phone, form, referral)?',
    'Are there capacity or seasonal constraints that make more enquiries undesirable?',
  ];
  return { schemaVersion: 'analyst-output.v1', observations, opportunities, outcome, openQuestions };
}

function brokenLinkOpportunity(
  input: AnalystInput,
  linkText: string,
  dest: ModelEvidenceView,
  operator: ModelEvidenceView | undefined,
): AnalystOpportunity {
  const verified = !!operator;
  return {
    key: 'opp-cta-destination',
    title: verified ? `Repair the "${linkText}" link destination` : `Investigate the "${linkText}" link destination`,
    observationKeys: ['obs-cta-destination-error'],
    goal: input.journey,
    hypothesis: {
      statement:
        'Visitors who use this link may be unable to reach the intended page through that route. How many visitors are affected is unknown, and any revenue impact is unknown.',
      mechanism: 'A destination error on the primary call-to-action route interrupts the stated customer journey for visitors who use that link.',
      businessImpactStatus: 'unknown',
    },
    supportingEvidenceIds: operator ? [dest.id, operator.id] : [dest.id],
    conflictingEvidenceIds: [],
    alternativeExplanations: [
      'The error may be temporary (for example during a deployment or hosting incident).',
      'A device- or location-specific redirect may send other visitors to a working page.',
      'The business may intend customers to use a different route, such as phone or the contact page.',
    ],
    missingInformation: [
      'The intended destination of this link (owner input).',
      'How many visitors use this link (requires authorized analytics).',
      'How quote requests currently arrive (owner input).',
    ],
    intervention: {
      status: verified ? 'repair_verified_defect' : 'investigate',
      action: 'Confirm the intended destination with the owner and correct the link if it is wrong. A website rebuild is not justified by this finding.',
      deliveryOptions: ['owner_diy', 'existing_provider', 'agency'],
    },
    cheapestTest: 'Open the link on mobile and desktop, record the HTTP status and destination, and compare it with the owner\'s intended page.',
    successMeasure:
      'After the change, the link reaches a working page on mobile and desktop. If analytics access is authorized, monitor visits to that page and completed qualified enquiries without promising any uplift.',
    disconfirmationMeasure:
      'The link already works for ordinary visitors (a collector-specific failure), or the owner confirms the route was intentionally retired.',
    effort: 'small',
  };
}

export function heuristicCritic(input: CriticInput): CriticOutput {
  const objections: CriticObjection[] = [];
  const evidence = new Map(input.evidence.map((e) => [e.id, e]));
  for (const opp of input.analystOutput.opportunities) {
    const hasOperator = opp.supportingEvidenceIds.some((id) => evidence.get(id)?.sourceType === 'operator_observation');
    if (opp.intervention.status === 'repair_verified_defect' && !hasOperator) {
      objections.push({
        targetKey: opp.key,
        severity: 'blocking',
        objection: 'The defect is not reproduced by an operator observation.',
        suggestedChange: 'Downgrade to investigate until the defect is reproduced.',
      });
    } else {
      objections.push({
        targetKey: opp.key,
        severity: 'minor',
        objection: 'The owner may already know about this issue or have a reason for the current setup.',
        suggestedChange: 'Confirm the intended destination with the owner before changing anything.',
      });
    }
  }
  if (input.analystOutput.outcome.disposition === 'no_action_justified') {
    objections.push({
      targetKey: 'outcome',
      severity: 'minor',
      objection: 'No-action rests only on the inspected pages; owner constraints and acquisition channels are unknown.',
      suggestedChange: 'Keep the no-action result but list owner questions explicitly.',
    });
  }
  return { schemaVersion: 'critic-output.v1', objections };
}

/** Applies only "downgrade to investigate" objections; otherwise returns the prior output unchanged. */
export function heuristicReviser(input: ReviserInput): AnalystOutput {
  const out: AnalystOutput = structuredClone(input.previousOutput);
  for (const o of input.objections) {
    const opp = out.opportunities.find((p) => p.key === o.targetKey);
    if (opp && /downgrade to investigate/i.test(o.suggestedChange) && opp.intervention.status === 'repair_verified_defect') {
      opp.intervention.status = 'investigate';
      opp.title = opp.title.replace(/^Repair/, 'Investigate');
    }
  }
  return out;
}
