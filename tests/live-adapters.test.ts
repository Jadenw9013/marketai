import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { anthropicErrorCode, AnthropicModelClient } from '../src/adapters/live/anthropic.js';
import { DataForSeoIdentityAdapter } from '../src/adapters/live/dataforseo.js';
import { extractFromHtml, FirecrawlWebsiteAdapter } from '../src/adapters/live/firecrawl.js';
import { classifyStatus, providerRequest } from '../src/adapters/live/http.js';
import { PageSpeedInsightsAdapter } from '../src/adapters/live/pagespeed.js';
import { GiError } from '../src/domain/errors.js';
import { newId } from '../src/domain/ids.js';
import { SpendGuard, spendSummary } from '../src/pipeline/spend.js';
import { redactForLog, redactString } from '../src/service/log.js';
import { tempApp } from './helpers.js';

type Call = { url: string; init: RequestInit };
function recorder(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url: url.href, init });
    return handler(url, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

// Harmless canary credentials: if one ever shows up in an error, a log line or a wrong host, the test fails.
const FC_KEY = 'fc-CANARYKEY0123456789abcdef';
const PSI_KEY = 'AIzaCANARY_0123456789abcdefghij';

describe('provider HTTP hardening', () => {
  it('only accepts a bare https origin and keeps the path on it', async () => {
    const r = recorder(() => Response.json({}));
    for (const origin of ['http://api.firecrawl.dev/', 'https://api.firecrawl.dev/v2/', 'https://user:pw@api.firecrawl.dev/', 'https://api.firecrawl.dev/?x=1']) {
      await expect(providerRequest({ origin, path: '/v2/scrape', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: r.fetchImpl })).rejects.toThrow(GiError);
    }
    await expect(providerRequest({ origin: 'https://api.firecrawl.dev/', path: '//evil.example/x', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: r.fetchImpl })).rejects.toThrow(/escapes/);
    await expect(providerRequest({ origin: 'https://api.firecrawl.dev/', path: 'https://evil.example/x', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: r.fetchImpl })).rejects.toThrow(/escapes/);
    expect(r.calls).toHaveLength(0);
  });

  it('refuses redirects (credentials are never forwarded) and never follows them', async () => {
    const r = recorder(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }));
    const res = await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/v2/scrape', method: 'POST', headers: { authorization: `Bearer ${FC_KEY}` }, body: {}, timeoutMs: 1000, maxBytes: 1000, fetchImpl: r.fetchImpl });
    expect(res.failure).toBe('redirect_refused');
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.init.redirect).toBe('manual');
  });

  it('caps response size by header and by streamed bytes', async () => {
    const big = 'x'.repeat(5000);
    const declared = recorder(() => new Response(big, { headers: { 'content-length': '5000' } }));
    expect((await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: declared.fetchImpl })).failure).toBe('oversized_response');
    const streamed = recorder(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode('y'.repeat(500)));
              c.close();
            },
          }),
        ),
    );
    expect((await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: streamed.fetchImpl })).failure).toBe('oversized_response');
  });

  it('times out, honours cancellation, and reports malformed JSON', async () => {
    const hang = recorder((_u, init) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
    expect((await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/', method: 'GET', timeoutMs: 50, maxBytes: 1000, fetchImpl: hang.fetchImpl })).failure).toBe('timeout');
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    expect((await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/', method: 'GET', timeoutMs: 5000, maxBytes: 1000, signal: ac.signal, fetchImpl: hang.fetchImpl })).failure).toBe('cancelled');
    const bad = recorder(() => new Response('{not json'));
    expect((await providerRequest({ origin: 'https://api.firecrawl.dev/', path: '/', method: 'GET', timeoutMs: 1000, maxBytes: 1000, fetchImpl: bad.fetchImpl })).failure).toBe('malformed_response');
  });

  it('maps provider statuses to codes and retryability', () => {
    expect(classifyStatus(401)).toEqual({ code: 'unauthorized', transient: false });
    expect(classifyStatus(402)).toEqual({ code: 'quota_exceeded', transient: false });
    expect(classifyStatus(429)).toEqual({ code: 'rate_limited', transient: true });
    expect(classifyStatus(503)).toEqual({ code: 'server_error', transient: true });
    expect(classifyStatus(404).transient).toBe(false);
  });
});

describe('Firecrawl adapter', () => {
  it('sends the key only to Firecrawl, uses basic proxy and no cache, and treats the target status as decisive', async () => {
    const r = recorder(() =>
      Response.json({ success: true, data: { markdown: 'Not found', html: '<p>Not found</p>', metadata: { statusCode: 404, url: 'https://a.example/x', scrapeId: 's1', creditsUsed: 1 } } }),
    );
    const fc = new FirecrawlWebsiteAdapter({ apiKey: FC_KEY, timeoutMs: 10_000, fetchImpl: r.fetchImpl });
    const res = await fc.scrape({ url: 'https://a.example/x', device: 'mobile' });
    expect(new URL(r.calls[0]!.url).origin).toBe('https://api.firecrawl.dev');
    const body = JSON.parse(String(r.calls[0]!.init.body));
    expect(body).toMatchObject({ url: 'https://a.example/x', proxy: 'basic', maxAge: 0, storeInCache: false, mobile: true });
    expect(body).not.toHaveProperty('actions');
    expect(res.outcome).toBe('success');
    if (res.outcome === 'success') expect(res.targetStatus).toBe(404); // provider success ≠ target success
  });

  it('a provider error carries no credential or URL text', async () => {
    const r = recorder(() => new Response(JSON.stringify({ success: false, error: `bad key ${FC_KEY}` }), { status: 401 }));
    const fc = new FirecrawlWebsiteAdapter({ apiKey: FC_KEY, timeoutMs: 10_000, fetchImpl: r.fetchImpl });
    const res = await fc.scrape({ url: 'https://a.example/', device: 'desktop' });
    expect(res.outcome).toBe('provider_error');
    expect(JSON.stringify(res)).not.toContain(FC_KEY);
    if (res.outcome === 'provider_error') expect(res.code).toBe('unauthorized');
  });

  it('a 200 without a target status is not treated as evidence', async () => {
    const r = recorder(() => Response.json({ success: true, data: { markdown: 'x', html: '', metadata: { scrapeId: 's' } } }));
    const res = await new FirecrawlWebsiteAdapter({ apiKey: FC_KEY, timeoutMs: 10_000, fetchImpl: r.fetchImpl }).scrape({ url: 'https://a.example/', device: 'desktop' });
    expect(res.outcome).toBe('provider_error');
  });

  it('extracts bounded links and image alts without executing anything', () => {
    const html = `<a href="/book">Book <b>now</b></a><a href="javascript:alert(1)">x</a><img alt="Team photo" src="t.png"><a href="https://other.example/"><img alt="Partner"></a><script>evil()</script>`;
    const out = extractFromHtml(html, 'https://a.example/');
    expect(out.links.map((l) => l.href)).toContain('https://a.example/book');
    expect(out.links.some((l) => l.href.startsWith('javascript:'))).toBe(false);
    expect(out.imageAlts).toContain('Team photo');
  });
});

describe('PageSpeed Insights adapter', () => {
  it('keeps lab and field data separate and missing field data missing', async () => {
    const r = recorder(() => Response.json({ lighthouseResult: { audits: { 'largest-contentful-paint': { numericValue: 3000 }, 'cumulative-layout-shift': { numericValue: 0.1 }, 'total-blocking-time': { numericValue: 200 } } } }));
    const psi = new PageSpeedInsightsAdapter({ apiKey: PSI_KEY, timeoutMs: 10_000, fetchImpl: r.fetchImpl });
    const res = await psi.run({ url: 'https://a.example/', strategy: 'mobile' });
    expect(new URL(r.calls[0]!.url).origin).toBe('https://www.googleapis.com');
    expect(res.outcome).toBe('success');
    if (res.outcome === 'success') {
      expect(res.data.lab).toEqual({ lcpMs: 3000, cls: 0.1, tbtMs: 200 });
      expect(res.data.field).toBeNull();
    }
  });

  it('a Lighthouse failure is a provider error, not a finding about the site', async () => {
    const r = recorder(() => new Response(JSON.stringify({ error: { message: `Lighthouse failed key=${PSI_KEY}` } }), { status: 500 }));
    const res = await new PageSpeedInsightsAdapter({ apiKey: PSI_KEY, timeoutMs: 10_000, fetchImpl: r.fetchImpl }).run({ url: 'https://a.example/', strategy: 'desktop' });
    expect(res.outcome).toBe('provider_error');
    expect(JSON.stringify(res)).not.toContain(PSI_KEY);
  });
});

describe('DataForSEO identity adapter', () => {
  it('proposes candidates only for the declared domain or similar names, and reports cost', async () => {
    const r = recorder(() =>
      Response.json({
        status_code: 20000,
        cost: 0.002,
        tasks: [
          {
            status_code: 20000,
            result: [
              {
                items: [
                  { type: 'organic', title: 'Bright Smile Dental — Lakeview', domain: 'www.brightsmile.example' },
                  { type: 'organic', title: 'Unrelated plumbing', domain: 'pipes.example' },
                  { type: 'local_pack', title: 'Bright Smile Dental Studio', domain: 'brightsmilestudio.example', phone: '(555) 555-0199' },
                ],
              },
            ],
          },
        ],
      }),
    );
    const d = new DataForSeoIdentityAdapter({ login: 'canary-login', password: 'canary-password-xyz', locationName: 'United States', languageCode: 'en', timeoutMs: 10_000, fetchImpl: r.fetchImpl });
    const out = await d.lookup({ name: 'Bright Smile Dental', location: 'Lakeview, MN', domain: 'brightsmile.example' });
    expect(out.costUsd).toBe(0.002);
    expect(out.candidates.map((c) => c.domain)).toEqual(['brightsmile.example', 'brightsmilestudio.example']);
    expect(new URL(r.calls[0]!.url).origin).toBe('https://api.dataforseo.com');
  });

  it('an unanswered request has unknown cost (counted at worst case by the caller)', async () => {
    const r = recorder(() => new Promise<Response>((_, reject) => reject(new Error('socket hang up'))));
    const d = new DataForSeoIdentityAdapter({ login: 'l', password: 'p', locationName: 'United States', languageCode: 'en', timeoutMs: 1000, fetchImpl: r.fetchImpl });
    expect((await d.lookup({ name: 'x', location: 'y', domain: 'z.example' })).costUsd).toBeNull();
  });
});

describe('Anthropic client', () => {
  it('refuses to construct without a key and maps SDK errors to codes', () => {
    expect(() => new AnthropicModelClient({ apiKey: '', model: 'claude-opus-5-5', effort: 'high', fallbacks: true, timeoutMs: 1000 })).toThrow(GiError);
    expect(anthropicErrorCode(new Anthropic.APIUserAbortError())).toBe('cancelled');
    expect(anthropicErrorCode(new Error('x'))).toBe('exception');
  });
});

describe('spend guard (persistent ledger)', () => {
  let ctx: Awaited<ReturnType<typeof tempApp>>;
  let ws: string;
  let as1: string;
  let as2: string;
  beforeEach(async () => {
    ctx = await tempApp();
    ws = (await ctx.app.deps.store.createWorkspace('spend')).id;
    // Two minimal assessments to attach ledger rows to.
    const { createAssessment } = await import('../src/pipeline/run.js');
    const fx = ctx.app.getFixture('strong-business');
    as1 = await createAssessment(ctx.app.deps, fx.input, { mode: 'fixture', fixtureId: fx.id, synthetic: true, workspaceId: ws, createdBy: null });
    as2 = await createAssessment(ctx.app.deps, fx.input, { mode: 'fixture', fixtureId: fx.id, synthetic: true, workspaceId: ws, createdBy: null });
  });
  afterEach(async () => ctx.cleanup());

  const guard = (assessmentId: string, perRunUsd = 1, monthlyUsd = 1.5) =>
    new SpendGuard(ctx.app.deps.store, ws, assessmentId, { perRunUsd, monthlyUsd }, 'test', ctx.app.deps.now, true);

  it('reserves worst case, enforces the per-run cap, and settles to actual', async () => {
    const g = guard(as1);
    const a = await g.reserve('anthropic', 'messages', 'k1', 0.6);
    await expect(g.reserve('anthropic', 'messages', 'k2', 0.6)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
    await g.settle(a, 0.1, { inputTokens: 10 });
    await g.reserve('anthropic', 'messages', 'k2', 0.6); // now fits: 0.1 settled + 0.6 reserved
    const totals = await ctx.app.deps.store.ledgerTotals(ws, as1);
    expect(totals.settled).toBeCloseTo(0.1);
    expect(totals.reserved).toBeCloseTo(0.6);
  });

  it('enforces the monthly workspace cap across runs', async () => {
    await guard(as1).reserve('anthropic', 'm', 'a1', 0.9);
    await expect(guard(as2).reserve('anthropic', 'm', 'a2', 0.9)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
    const s = await spendSummary(ctx.app.deps.store, ws, ctx.app.deps.now());
    expect(s.openReservationsUsd).toBeCloseTo(0.9);
  });

  it('never dispatches the same idempotency key twice; interrupted calls are counted at worst case', async () => {
    const g = guard(as1);
    await g.reserve('anthropic', 'm', 'same', 0.2);
    await expect(g.reserve('anthropic', 'm', 'same', 0.2)).rejects.toMatchObject({ code: 'DUPLICATE_RESERVATION' });
    const retry = await g.reserveRetrying('anthropic', 'm', 'same', 0.2);
    expect(retry.key).toBe('same|retry1');
    const prior = await ctx.app.deps.store.getReservationByKey('same');
    expect(prior?.status).toBe('settled');
    expect(Number(prior?.actual_usd)).toBeCloseTo(0.2);
  });

  it('refuses an unknown price and stale reservations settle at worst case', async () => {
    await expect(guard(as1).reserve('x', 'y', 'nan', Number.NaN)).rejects.toMatchObject({ code: 'PRICE_UNKNOWN' });
    await guard(as1).reserve('anthropic', 'm', 'stale', 0.3);
    const n = await ctx.app.deps.store.settleStaleReservations(new Date(Date.now() + 60_000).toISOString());
    expect(n).toBe(1);
    expect(Number((await ctx.app.deps.store.getReservationByKey('stale'))?.actual_usd)).toBeCloseTo(0.3);
  });

  it('is a no-op for demo (fixture) runs', async () => {
    const off = new SpendGuard(ctx.app.deps.store, ws, as1, { perRunUsd: 0, monthlyUsd: 0 }, 'test', ctx.app.deps.now, false);
    expect(await off.reserve('anthropic', 'm', newId('ledger'), 5)).toMatchObject({ id: null, usd: 0 });
  });
});

describe('log redaction', () => {
  it('masks known secret env values and common credential shapes', () => {
    const env = { ANTHROPIC_API_KEY: 'sk-ant-api03-CANARYsecretvalue', DATABASE_URL: 'postgres://u:pw@h/db' } as NodeJS.ProcessEnv;
    const line = redactString('key sk-ant-api03-CANARYsecretvalue and postgres://app:hunter2hunter2@db.example:5432/x Bearer abcdefghijklmnop ?key=AIzaSomething&x=1', env);
    expect(line).not.toContain('CANARYsecretvalue');
    expect(line).not.toContain('hunter2');
    expect(line).not.toContain('abcdefghijklmnop');
    expect(line).not.toContain('AIzaSomething');
    expect(line).toContain('postgres://app:[REDACTED]@db.example');
    expect(redactString(`x ${FC_KEY} y`, {})).toBe('x [REDACTED] y');
  });

  it('masks secret-named fields at any depth and error messages', () => {
    const out = redactForLog({ a: { apiKey: 'v', nested: { password: 'p', ok: 'fine' } }, err: new Error(`failed with ${FC_KEY}`) }) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain(FC_KEY);
    expect(out).toMatchObject({ a: { apiKey: '[REDACTED]', nested: { password: '[REDACTED]', ok: 'fine' } } });
  });
});
