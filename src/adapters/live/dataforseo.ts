import { z } from 'zod';
import type { CallContext, IdentityAdapter, IdentityCandidate } from '../types.js';
import { normalizeDomain } from '../../policy/url.js';
import { providerRequest } from './http.js';

export const DATAFORSEO_ORIGIN = 'https://api.dataforseo.com/';

const Item = z
  .object({
    type: z.string(),
    rank_absolute: z.number().optional().nullable(),
    title: z.string().optional().nullable(),
    domain: z.string().optional().nullable(),
    url: z.string().optional().nullable(),
    phone: z.string().optional().nullable(),
    description: z.string().optional().nullable(),
    items: z.array(z.object({ type: z.string(), title: z.string().optional().nullable(), domain: z.string().optional().nullable(), url: z.string().optional().nullable(), phone: z.string().optional().nullable() }).passthrough()).optional().nullable(),
  })
  .passthrough();
const ResponseSchema = z
  .object({
    status_code: z.number(),
    cost: z.number().optional().nullable(),
    tasks: z
      .array(
        z
          .object({
            status_code: z.number(),
            cost: z.number().optional().nullable(),
            result: z.array(z.object({ items: z.array(Item).optional().nullable() }).passthrough()).optional().nullable(),
          })
          .passthrough(),
      )
      .optional()
      .nullable(),
  })
  .passthrough();

export interface DataForSeoOptions {
  login: string;
  password: string;
  /** DataForSEO location name, e.g. "United States". The business location is added to the keyword. */
  locationName: string;
  languageCode: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/**
 * Localized organic search (Google, live, advanced, depth 10) used to find
 * identity candidates: organic results and local-pack entries whose domain is
 * the declared domain or whose title resembles the business name. Candidates
 * are proposals only; the operator confirms identity before research.
 */
export class DataForSeoIdentityAdapter implements IdentityAdapter {
  readonly sourceId = 'dataforseo';
  readonly mode = 'live' as const;

  constructor(private readonly opts: DataForSeoOptions) {}

  /** `costUsd` is null when the cost is unknown (no response): the caller then counts the worst case. */
  async lookup(req: { name: string; location: string; domain: string }, ctx: CallContext = {}): Promise<{ candidates: IdentityCandidate[]; costUsd: number | null }> {
    const res = await providerRequest({
      origin: DATAFORSEO_ORIGIN,
      path: '/v3/serp/google/organic/live/advanced',
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${this.opts.login}:${this.opts.password}`).toString('base64')}` },
      body: [{ keyword: `${req.name} ${req.location}`.slice(0, 700), location_name: this.opts.locationName, language_code: this.opts.languageCode, depth: 10 }],
      timeoutMs: this.opts.timeoutMs,
      maxBytes: 4 * 1024 * 1024,
      signal: ctx.signal,
      fetchImpl: this.opts.fetchImpl,
    });
    if (res.failure) return { candidates: [], costUsd: null };
    const parsed = ResponseSchema.safeParse(res.json);
    if (!res.ok || !parsed.success || parsed.data.status_code !== 20000) return { candidates: [], costUsd: parsed.success ? (parsed.data.cost ?? null) : res.ok ? null : 0 };
    const task = parsed.data.tasks?.[0];
    const items = task && task.status_code === 20000 ? (task.result?.[0]?.items ?? []) : [];
    const nameTokens = new Set(req.name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2));
    const similar = (title: string) => {
      const t = title.toLowerCase().split(/[^a-z0-9]+/);
      return [...nameTokens].filter((n) => t.includes(n)).length >= Math.min(2, nameTokens.size);
    };
    const out: IdentityCandidate[] = [];
    const seen = new Set<string>();
    const push = (kind: string, title: string | null | undefined, domain: string | null | undefined, phone: string | null | undefined) => {
      if (!title || !domain || out.length >= 8) return;
      let d: string;
      try {
        d = normalizeDomain(domain);
      } catch {
        return;
      }
      if (d !== normalizeDomain(req.domain) && !similar(title)) return;
      if (seen.has(d)) return;
      seen.add(d);
      out.push({
        candidateKey: `serp-${out.length + 1}`,
        name: title.slice(0, 200),
        domain: d.slice(0, 200),
        location: req.location.slice(0, 200),
        phone: phone ? phone.slice(0, 40) : null,
        address: null,
        source: `Google organic results via DataForSEO (${kind})`.slice(0, 100),
      });
    };
    for (const it of items) {
      if (it.type === 'local_pack') push('local pack', it.title, it.domain, it.phone);
      else if (it.type === 'organic') push('organic', it.title, it.domain, null);
      else if (it.type === 'maps' || it.type === 'map') for (const sub of it.items ?? []) push('map', sub.title, sub.domain, sub.phone);
    }
    return { candidates: out, costUsd: parsed.data.cost ?? task?.cost ?? null };
  }
}
