import type { IdentityCandidate } from '../adapters/types.js';
import { normalizeDomain } from '../policy/url.js';

export interface IdentityQuery {
  name: string;
  domain: string;
  location: string;
  knownPhone?: string;
  knownAddress?: string;
}

export interface CandidateAssessment {
  candidate: IdentityCandidate;
  domainMatch: boolean;
  nameSimilar: boolean;
  locationMatch: boolean;
  phoneMatch: boolean;
  addressMatch: boolean;
}

export type IdentityResolution =
  | {
      status: 'confirmed' | 'operator_confirmed';
      selected: IdentityCandidate;
      basis: string[];
      excluded: { candidate: IdentityCandidate; reason: string }[];
      assessed: CandidateAssessment[];
    }
  | { status: 'ambiguous'; reasons: string[]; assessed: CandidateAssessment[] };

const STOP = new Set(['the', 'and', 'llc', 'inc', 'co', 'ltd', 'company', 'services', 'service', 'group']);

export function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

export function namesSimilar(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  const ca = ta.join('');
  const cb = tb.join('');
  if (!ca || !cb) return false;
  if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
  // Compare stems so "Harbor Light Electric" ~ "Harborlight Electrical".
  if (ca.slice(0, 10) === cb.slice(0, 10) && ca.length >= 8) return true;
  const sa = new Set(ta);
  const sb = new Set(tb);
  const inter = [...sa].filter((t) => sb.has(t)).length;
  return inter / new Set([...sa, ...sb]).size >= 0.5;
}

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').slice(-10);
const locationTokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** Every token of the operator's location (city and region) must appear in the candidate's. */
const locationMatches = (query: string, candidate: string) => {
  const have = new Set(locationTokens(candidate));
  const want = locationTokens(query);
  return want.length > 0 && want.every((t) => have.has(t));
};

function safeDomain(d: string): string | null {
  try {
    return normalizeDomain(d);
  } catch {
    return null;
  }
}

export function assessCandidates(q: IdentityQuery, candidates: IdentityCandidate[]): CandidateAssessment[] {
  return candidates.map((c) => ({
    candidate: c,
    domainMatch: safeDomain(c.domain) === q.domain,
    nameSimilar: namesSimilar(q.name, c.name),
    locationMatch: locationMatches(q.location, c.location),
    phoneMatch: !!q.knownPhone && digits(q.knownPhone).length === 10 && digits(c.phone) === digits(q.knownPhone),
    addressMatch: !!q.knownAddress && !!c.address && c.address.toLowerCase().includes(q.knownAddress.toLowerCase().slice(0, 12)),
  }));
}

function exclusionReason(a: CandidateAssessment): string {
  const parts: string[] = [];
  if (!a.domainMatch) parts.push('different domain');
  if (!a.locationMatch) parts.push('different location');
  if (a.domainMatch && a.locationMatch) parts.push('not corroborated');
  return `Similar name, excluded: ${parts.join(', ')}.`;
}

/**
 * Identity requires domain + location + a corroborating identifier (phone or
 * address) or an explicit operator confirmation. Anything else halts before
 * collection — a same-name result is never a guessed match.
 */
export function resolveIdentity(
  q: IdentityQuery,
  candidates: IdentityCandidate[],
  operatorChoiceKey?: string | null,
): IdentityResolution {
  const assessed = assessCandidates(q, candidates);
  const relevant = assessed.filter((a) => a.nameSimilar || a.domainMatch);
  const strong = relevant.filter((a) => a.domainMatch && a.locationMatch);

  const excludedFor = (selected: IdentityCandidate) =>
    relevant.filter((a) => a.candidate !== selected).map((a) => ({ candidate: a.candidate, reason: exclusionReason(a) }));

  if (operatorChoiceKey) {
    const chosen = relevant.find((a) => a.candidate.candidateKey === operatorChoiceKey);
    if (chosen && chosen.domainMatch) {
      return {
        status: 'operator_confirmed',
        selected: chosen.candidate,
        basis: [
          `Domain matches ${q.domain}.`,
          chosen.locationMatch ? `Location matches ${q.location}.` : `Location differs from operator input (${chosen.candidate.location}).`,
          'Operator explicitly confirmed this candidate.',
        ],
        excluded: excludedFor(chosen.candidate),
        assessed,
      };
    }
    return { status: 'ambiguous', reasons: ['The operator-selected candidate does not match the canonical domain.'], assessed };
  }

  const reasons: string[] = [];
  if (strong.length === 0) reasons.push(`No candidate matched both the domain ${q.domain} and the location ${q.location}.`);
  if (strong.length > 1) reasons.push(`${strong.length} candidates claim the domain ${q.domain} in ${q.location}.`);
  if (strong.length === 1) {
    const s = strong[0]!;
    const otherCorroborated = relevant.filter((a) => a !== s && (a.phoneMatch || a.addressMatch));
    if (otherCorroborated.length > 0) {
      reasons.push(`The supplied phone/address matches a different business (${otherCorroborated[0]!.candidate.name}).`);
    } else if (!s.phoneMatch && !s.addressMatch) {
      reasons.push('No corroborating identifier (phone or address) matched; operator confirmation is required.');
    }
  }
  const lookalikes = relevant.filter((a) => !strong.includes(a) && a.locationMatch);
  if (lookalikes.length > 0) {
    reasons.push(`Similarly named business(es) in the same area: ${lookalikes.map((a) => `${a.candidate.name} (${a.candidate.domain})`).join('; ')}.`);
  }

  if (strong.length === 1 && (strong[0]!.phoneMatch || strong[0]!.addressMatch) && !reasons.some((r) => r.startsWith('The supplied'))) {
    const s = strong[0]!;
    return {
      status: 'confirmed',
      selected: s.candidate,
      basis: [
        `Domain matches ${q.domain}.`,
        `Location matches ${q.location}.`,
        s.phoneMatch ? 'Phone number matches the operator-supplied identifier.' : 'Address matches the operator-supplied identifier.',
        `Name: ${s.candidate.name}.`,
      ],
      excluded: excludedFor(s.candidate),
      assessed,
    };
  }
  return { status: 'ambiguous', reasons, assessed };
}
