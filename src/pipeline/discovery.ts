import type { Journey, PageRole, PageSelection } from '../domain/schemas.js';
import { normalizeUrl, parseHttpUrl, urlBelongsToDomain } from '../policy/url.js';

/**
 * Deterministic page proposals for scope confirmation. Discovered URLs are
 * untrusted provider output: only http(s) URLs on the canonical domain are
 * considered, assets and query-string variants are dropped, and at most
 * `maxPages` pages are proposed. The operator confirms or edits the list
 * before anything is collected.
 */
const ROLE_RULES: { role: PageRole; key: string; patterns: RegExp[] }[] = [
  { role: 'conversion', key: 'quote', patterns: [/quote|estimate|pricing-request|get-started|request/i] },
  { role: 'conversion', key: 'booking', patterns: [/book|appointment|schedule|reserve|consult/i] },
  { role: 'contact', key: 'contact', patterns: [/contact|location|find-us|visit/i] },
  { role: 'service', key: 'services', patterns: [/service|treatment|what-we-do|solutions|repairs?|install/i] },
  { role: 'proof', key: 'reviews', patterns: [/review|testimonial|case-stud|gallery|portfolio|projects|our-work/i] },
  { role: 'proof', key: 'about', patterns: [/about|team|credential|licens|why-us/i] },
];

export const ASSET = /\.(png|jpe?g|gif|svg|webp|pdf|zip|mp4|mp3|css|js|xml|txt|ico)$/i;

export interface PageProposal {
  pages: PageSelection[];
  considered: number;
  notes: string[];
}

export function proposePages(params: { urls: string[]; domain: string; homepageUrl: string; journey: Journey; maxPages: number }): PageProposal {
  const notes: string[] = [];
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const raw of params.urls) {
    const u = parseHttpUrl(raw);
    if (!u || !urlBelongsToDomain(raw, params.domain)) continue;
    if (ASSET.test(u.pathname) || u.search.length > 0) continue;
    const n = normalizeUrl(raw);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    candidates.push(n);
  }
  const pages: PageSelection[] = [{ key: 'home', url: params.homepageUrl, role: 'home' }];
  const homeNorm = normalizeUrl(params.homepageUrl);
  const prefer = params.journey === 'book_appointment' ? 'booking' : 'quote';
  const rules = [...ROLE_RULES].sort((a, b) => (a.key === prefer ? -1 : b.key === prefer ? 1 : 0));
  for (const rule of rules) {
    if (pages.length >= params.maxPages) break;
    const match = candidates
      .filter((c) => c !== homeNorm && !pages.some((p) => normalizeUrl(p.url) === c))
      .filter((c) => rule.patterns.some((re) => re.test(new URL(c).pathname)))
      .sort((a, b) => new URL(a).pathname.length - new URL(b).pathname.length)[0];
    if (match && !pages.some((p) => p.key === rule.key)) pages.push({ key: rule.key, url: match, role: rule.role });
  }
  if (!pages.some((p) => p.role === 'conversion')) {
    notes.push(`No ${params.journey === 'book_appointment' ? 'booking' : 'quote'} page was found among discovered URLs; add one manually if it exists.`);
  }
  if (candidates.length === 0) notes.push('No site URLs were discovered; only the homepage is proposed.');
  return { pages, considered: candidates.length, notes };
}
