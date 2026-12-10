import { INSTRUCTION_LIKE_SOURCE } from '../analysis/text-rules.js';
import {
  OperatorObservationInputSchema,
  PageSpeedResultSchema,
  WebsiteScrapeResultSchema,
  type IdentityCandidate,
  type OperatorObservationInput,
} from '../adapters/types.js';
import { GiError } from '../domain/errors.js';
import { hashCanonical, sha256Hex } from '../domain/hash.js';
import { newId } from '../domain/ids.js';
import type { EvidenceRecord, PageSelection, SubjectRole } from '../domain/schemas.js';
import { decideSource } from '../policy/source-policy.js';
import { sameUrl } from '../policy/url.js';
import type { PipelineDeps, RunAdapters, RunControl } from './context.js';
import type { ManifestContent } from './manifest.js';
import type { SpendGuard, SpendReservation } from './spend.js';

type PlanItem =
  | { kind: 'page'; key: string; subjectId: string; role: SubjectRole; page: PageSelection; device: 'mobile' | 'desktop' }
  | { kind: 'pagespeed'; key: string; subjectId: string; url: string; strategy: 'mobile' | 'desktop' }
  | { kind: 'listing'; key: string; subjectId: string; listing: IdentityCandidate }
  | { kind: 'operator'; key: string; subjectId: string; obs: OperatorObservationInput }
  | { kind: 'policy'; key: string; subjectId: string; checkId: string; sourceId: string };

export interface CollectionOutcome {
  complete: boolean;
  /** This tick ran out of time; collection resumes from persisted state on the next tick. */
  yielded: boolean;
  cancelled: boolean;
  stopReason: string | null;
  providerCalls: number;
  costUsd: number;
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

/**
 * Collect the frozen manifest's sources through fixed adapters. Every result
 * becomes an evidence record with a collector-issued ID — including failures,
 * blocks, and policy refusals, which are preserved rather than dropped.
 * Collection is resumable: items that already have evidence are skipped, and
 * a step that started but never produced evidence is never resubmitted blindly.
 */
export async function collectEvidence(params: {
  deps: PipelineDeps;
  adapters: RunAdapters;
  assessmentId: string;
  manifest: ManifestContent;
  manifestCreatedAt: string;
  listing: IdentityCandidate | null;
  spend: SpendGuard;
  control: RunControl;
  /**
   * Validated follow-up pages (see follow-up.ts). When given, only these pages
   * are collected, under keys `target:follow:<key>`, with a deadline that starts
   * now rather than when the manifest was frozen.
   */
  followUpPages?: PageSelection[];
}): Promise<CollectionOutcome> {
  const { deps, adapters, assessmentId, manifest, spend, control } = params;
  const { store, limits } = deps;
  // The collection deadline spans ticks: it starts when the manifest was frozen.
  const startedAt = params.followUpPages ? deps.now().getTime() : Date.parse(params.manifestCreatedAt);
  const T = manifest.target.businessId;
  const outcome: CollectionOutcome = { complete: true, yielded: false, cancelled: false, stopReason: null, providerCalls: 0, costUsd: 0 };

  const plan: PlanItem[] = [];
  if (params.followUpPages) {
    for (const page of params.followUpPages) {
      plan.push({ kind: 'page', key: `target:follow:${page.key}`, subjectId: T, role: 'target', page, device: manifest.sampling.device });
    }
  } else {
    if (params.listing) plan.push({ kind: 'listing', key: 'target:identity:listing', subjectId: T, listing: params.listing });
    for (const page of manifest.pages) {
      plan.push({ kind: 'page', key: `target:page:${page.key}`, subjectId: T, role: 'target', page, device: manifest.sampling.device });
    }
    manifest.comparators.forEach((c, i) => {
      for (const page of c.pages) {
        plan.push({ kind: 'page', key: `cmp${i + 1}:page:${page.key}`, subjectId: c.businessId, role: 'declared_comparator', page, device: manifest.sampling.device });
      }
    });
    for (const p of manifest.pagespeed) plan.push({ kind: 'pagespeed', key: `target:pagespeed:${p.strategy}`, subjectId: T, url: p.url, strategy: p.strategy });
    for (const check of manifest.checks.filter((c) => c.requiresSource)) {
      plan.push({ kind: 'policy', key: `target:policy:${check.id}`, subjectId: T, checkId: check.id, sourceId: check.requiresSource! });
    }
    const operatorObs = OperatorObservationInputSchema.array().max(20).parse(await adapters.operator.list());
    for (const obs of operatorObs) plan.push({ kind: 'operator', key: `target:operator:${obs.key}`, subjectId: T, obs });
  }

  const base = (item: PlanItem, role: SubjectRole) => ({
    assessmentId,
    key: item.key,
    subjectBusinessId: item.subjectId,
    subjectRole: role,
    collectionMode: adapters.mode,
    createdAt: deps.now().toISOString(),
    expiresAt: new Date(deps.now().getTime() + limits.evidenceTtlDays * 86_400_000).toISOString(),
    replayedAt: adapters.mode === 'fixture' ? deps.now().toISOString() : null,
  });

  const unavailable = (item: PlanItem, detail: string, sourceType: EvidenceRecord['sourceType'], url: string | null): EvidenceRecord => ({
    ...base(item, item.kind === 'page' ? item.role : 'target'),
    id: newId('evidence'),
    sourceType,
    verificationMethod: 'none',
    collectionStepId: null,
    requestedUrl: url,
    finalUrl: null,
    providerStatus: 'not_called',
    targetStatus: null,
    status: 'unavailable',
    statusDetail: detail.slice(0, 300),
    retrievedAt: null,
    sourceTimestamp: null,
    cacheStatus: 'unknown',
    cacheAgeSeconds: null,
    sampleConditions: {},
    excerpt: null,
    data: {},
    contentHash: null,
    flags: [],
  });

  const worker = async (item: PlanItem): Promise<void> => {
    if (await store.hasEvidenceKey(assessmentId, item.key)) return; // completed on an earlier tick (resume)
    if (control.signal.aborted) {
      outcome.cancelled = true;
      return;
    }
    if (control.shouldYield()) {
      outcome.yielded = true;
      return;
    }
    const urlOf = item.kind === 'page' ? item.page.url : item.kind === 'pagespeed' ? item.url : item.kind === 'operator' ? item.obs.url : null;
    const sourceType: EvidenceRecord['sourceType'] = item.kind === 'page' ? 'website_page' : item.kind === 'pagespeed' ? 'pagespeed' : 'website_page';

    if (deps.now().getTime() - startedAt > limits.deadlineMs) {
      outcome.complete = false;
      outcome.stopReason = 'Collection deadline exceeded; remaining items were not dispatched.';
      await store.insertEvidence(unavailable(item, 'deadline exceeded; not collected', sourceType, urlOf));
      return;
    }

    if (item.kind === 'listing') {
      const l = item.listing;
      await store.insertEvidence({
        ...base(item, 'target'),
        id: newId('evidence'),
        sourceType: 'identity_listing',
        verificationMethod: 'identity_lookup',
        collectionStepId: null,
        requestedUrl: null,
        finalUrl: null,
        providerStatus: 'success',
        targetStatus: null,
        status: 'ok',
        statusDetail: `Confirmed identity candidate from ${l.source}.`.slice(0, 300),
        retrievedAt: deps.now().toISOString(),
        sourceTimestamp: null,
        cacheStatus: 'unknown',
        cacheAgeSeconds: null,
        sampleConditions: {},
        excerpt: null,
        data: { listing: { name: l.name, domain: l.domain, location: l.location, phone: l.phone, address: l.address, source: l.source } },
        contentHash: hashCanonical(l),
        flags: adapters.synthetic ? ['synthetic_fixture'] : [],
      });
      return;
    }

    if (item.kind === 'operator') {
      const o = item.obs;
      await store.insertEvidence({
        ...base(item, 'target'),
        id: newId('evidence'),
        sourceType: 'operator_observation',
        verificationMethod: 'operator_observation',
        collectionStepId: null,
        requestedUrl: o.url,
        finalUrl: null,
        providerStatus: 'not_called',
        targetStatus: null,
        status: 'ok',
        statusDetail: `Operator observation: ${o.method}`.slice(0, 300),
        retrievedAt: o.observedAt,
        sourceTimestamp: null,
        cacheStatus: 'unknown',
        cacheAgeSeconds: null,
        sampleConditions: o.device && /mobile|phone/i.test(o.device) ? { device: 'mobile' } : {},
        excerpt: null,
        data: { operator: { statement: o.statement, method: o.method, device: o.device, observedAt: o.observedAt } },
        contentHash: hashCanonical(o),
        flags: adapters.synthetic ? ['synthetic_fixture', 'operator_reported'] : ['operator_reported'],
      });
      return;
    }

    if (item.kind === 'policy') {
      const decision = decideSource(deps.policies, item.sourceId);
      if (decision.allowed) {
        // No collector exists for this optional source; record that honestly rather than guessing.
        await store.insertEvidence(unavailable(item, `no collector is implemented for ${item.sourceId}`, 'policy_block', null));
        return;
      }
      await store.insertEvidence({
        ...unavailable(item, `source policy for ${item.sourceId} is disabled pending review`, 'policy_block', null),
        status: 'blocked_by_policy',
      });
      return;
    }

    // Provider-backed items: website pages and PageSpeed.
    const adapter = item.kind === 'page' ? adapters.website : adapters.pagespeed;
    const decision = decideSource(deps.policies, adapter.sourceId);
    if (!decision.allowed) {
      await store.insertEvidence({ ...unavailable(item, decision.reason, sourceType, urlOf), status: 'blocked_by_policy' });
      return;
    }
    const op = item.kind === 'page' ? { op: 'scrape', url: item.page.url, device: item.device } : { op: 'pagespeed', url: item.url, strategy: item.strategy };
    const inputHash = hashCanonical(op);
    const idempotencyKey = sha256Hex(`${assessmentId}|${adapter.sourceId}|${inputHash}`);
    const existing = await store.findStepByKey(idempotencyKey);
    if (existing) {
      // A step started earlier but produced no evidence: never resubmit blindly.
      await store.insertEvidence(unavailable(item, `interrupted step ${existing.id} requires reconciliation; not resubmitted`, sourceType, urlOf));
      outcome.complete = false;
      outcome.stopReason = 'An interrupted collection step requires reconciliation.';
      return;
    }

    let reservation: SpendReservation;
    try {
      reservation = await spend.reserve(adapter.sourceId, op.op, idempotencyKey, decision.policy.worstCaseUsdPerCall ?? Number.NaN);
    } catch (e) {
      const msg = e instanceof GiError ? e.message : String(e);
      await store.insertEvidence(unavailable(item, `not dispatched: ${msg}`, sourceType, urlOf));
      outcome.complete = false;
      outcome.stopReason = 'Run budget exhausted or price unknown; remaining items were not dispatched.';
      return;
    }

    const stepId = await store.insertStep({ assessmentId, adapter: item.kind, sourceId: adapter.sourceId, inputHash, idempotencyKey, reservedUsd: reservation.usd });
    let attempts = 0;
    let raw: unknown;
    let parsedWeb: ReturnType<typeof WebsiteScrapeResultSchema.safeParse> | null = null;
    let parsedPsi: ReturnType<typeof PageSpeedResultSchema.safeParse> | null = null;
    let credits = 0;
    let observedUsd = 0;
    for (;;) {
      attempts++;
      outcome.providerCalls++;
      try {
        raw = item.kind === 'page'
          ? await adapters.website.scrape({ url: item.page.url, device: item.device }, { signal: control.signal })
          : await adapters.pagespeed.run({ url: item.url, strategy: item.strategy }, { signal: control.signal });
      } catch (err) {
        // Adapter exceptions become a non-transient provider error; the message is not trusted or stored.
        deps.log('provider.exception', { source: adapter.sourceId, step: stepId, error: err instanceof GiError ? err.code : 'exception' });
        raw = { outcome: 'provider_error', taskId: null, retrievedAt: deps.now().toISOString(), code: control.signal.aborted ? 'cancelled' : 'server_error', transient: false };
      }
      if (item.kind === 'page') parsedWeb = WebsiteScrapeResultSchema.safeParse(raw);
      else parsedPsi = PageSpeedResultSchema.safeParse(raw);
      const parsed = (parsedWeb ?? parsedPsi)!;
      const taskId = parsed.success ? parsed.data.taskId : null;
      if (parsed.success && parsed.data.usage) {
        credits += parsed.data.usage.credits ?? 0;
        observedUsd += parsed.data.usage.costUsd ?? 0;
      }
      await store.recordStepAttempt(stepId, attempts, taskId);
      const transient = parsed.success && parsed.data.outcome === 'provider_error' && parsed.data.transient;
      if (transient && attempts < limits.maxProviderAttempts && !control.signal.aborted) continue;
      break;
    }
    if (adapter.sourceId === 'firecrawl') observedUsd += credits * deps.prices.providers.firecrawl.usdPerCredit;
    await spend.settle(reservation, observedUsd, { attempts, credits, calls: attempts });
    outcome.costUsd += observedUsd;

    const ev = item.kind === 'page' ? normalizeWebsite(parsedWeb!, item, attempts) : normalizePageSpeed(parsedPsi!, item, attempts);
    const record: EvidenceRecord = {
      ...base(item, item.kind === 'page' ? item.role : 'target'),
      ...ev,
      id: newId('evidence'),
      collectionStepId: stepId,
      flags: [...ev.flags, ...(adapters.synthetic ? ['synthetic_fixture'] : [])],
    };
    await store.insertEvidence(record);
    await store.finishStep(
      stepId,
      record.status === 'ok' || record.status === 'target_error' ? 'completed' : record.status === 'unavailable' ? 'failed' : 'blocked',
      observedUsd,
      record.status === 'ok' ? null : record.statusDetail,
    );
  };

  type Normalized = Omit<EvidenceRecord, 'id' | 'assessmentId' | 'key' | 'subjectBusinessId' | 'subjectRole' | 'collectionMode' | 'createdAt' | 'expiresAt' | 'replayedAt' | 'collectionStepId'>;

  const normalizeWebsite = (parsed: ReturnType<typeof WebsiteScrapeResultSchema.safeParse>, item: Extract<PlanItem, { kind: 'page' }>, attempts: number): Normalized => {
    const common = {
      sourceType: 'website_page' as const,
      verificationMethod: 'provider_extraction' as const,
      requestedUrl: item.page.url,
      sampleConditions: { device: item.device, locale: manifest.sampling.locale },
    };
    if (!parsed.success) {
      return {
        ...common, finalUrl: null, providerStatus: 'error', targetStatus: null, status: 'unavailable',
        statusDetail: 'provider response failed schema validation (malformed)', retrievedAt: null, sourceTimestamp: null,
        cacheStatus: 'unknown', cacheAgeSeconds: null, excerpt: null, data: { pageRole: item.page.role, pageKey: item.page.key },
        contentHash: null, flags: ['malformed_provider_response'],
      };
    }
    const r = parsed.data;
    if (r.outcome === 'provider_error') {
      return {
        ...common, finalUrl: null, providerStatus: 'error', targetStatus: null, status: 'unavailable',
        statusDetail: `provider error: ${r.code} after ${attempts} attempt(s)`, retrievedAt: r.retrievedAt, sourceTimestamp: null,
        cacheStatus: 'unknown', cacheAgeSeconds: null, excerpt: null, data: { pageRole: item.page.role, pageKey: item.page.key },
        contentHash: null, flags: [],
      };
    }
    // Provider success does not mean the target loaded: check the target status separately.
    const text = r.text.slice(0, limits.maxExcerptChars);
    const flags: string[] = [];
    if (r.text.length > limits.maxExcerptChars) flags.push('excerpt_truncated');
    if (r.cache.status === 'cached') flags.push('cached_response');
    if ([r.title, r.metaDescription, r.text, ...r.imageAlts].some((t) => t && INSTRUCTION_LIKE_SOURCE.test(t))) flags.push('instruction_like_text');
    if (!sameUrl(r.finalUrl, item.page.url)) flags.push('redirected');
    let status: EvidenceRecord['status'];
    let statusDetail: string | null;
    if (r.blockType) {
      status = 'blocked_by_target';
      statusDetail = `${r.blockType.replace('_', ' ')} returned to the collector (HTTP ${r.targetStatus})`;
    } else if (r.targetStatus >= 200 && r.targetStatus < 400) {
      status = 'ok';
      statusDetail = null;
    } else {
      status = 'target_error';
      statusDetail = `target returned HTTP ${r.targetStatus}`;
    }
    const data = {
      title: r.title,
      metaDescription: r.metaDescription,
      links: r.links.slice(0, 200),
      imageAlts: r.imageAlts.slice(0, 50),
      pageRole: item.page.role,
      pageKey: item.page.key,
    };
    return {
      ...common,
      finalUrl: r.finalUrl,
      providerStatus: 'success',
      targetStatus: r.targetStatus,
      status,
      statusDetail,
      retrievedAt: r.retrievedAt,
      sourceTimestamp: r.sourceTimestamp,
      cacheStatus: r.cache.status,
      cacheAgeSeconds: r.cache.ageSeconds,
      excerpt: text,
      data,
      contentHash: hashCanonical({ title: r.title, meta: r.metaDescription, text: r.text, links: r.links, alts: r.imageAlts }),
      flags,
    };
  };

  const normalizePageSpeed = (parsed: ReturnType<typeof PageSpeedResultSchema.safeParse>, item: Extract<PlanItem, { kind: 'pagespeed' }>, attempts: number): Normalized => {
    const common = {
      sourceType: 'pagespeed' as const,
      verificationMethod: 'provider_extraction' as const,
      requestedUrl: item.url,
      finalUrl: null,
      targetStatus: null,
      sourceTimestamp: null,
      cacheStatus: 'unknown' as const,
      cacheAgeSeconds: null,
      sampleConditions: { device: item.strategy },
      excerpt: null,
    };
    if (!parsed.success || parsed.data.outcome === 'provider_error') {
      const detail = parsed.success && parsed.data.outcome === 'provider_error'
        ? `provider error: ${parsed.data.code} after ${attempts} attempt(s)`
        : 'provider response failed schema validation (malformed)';
      return { ...common, providerStatus: 'error', status: 'unavailable', statusDetail: detail, retrievedAt: parsed.success ? parsed.data.retrievedAt : null, data: {}, contentHash: null, flags: [] };
    }
    const r = parsed.data;
    return {
      ...common,
      providerStatus: 'success',
      status: 'ok',
      statusDetail: r.data.field ? null : 'field data unavailable; lab data only',
      retrievedAt: r.retrievedAt,
      data: { pagespeed: r.data },
      contentHash: hashCanonical(r.data),
      flags: r.data.field ? [] : ['field_data_unavailable'],
    };
  };

  await runWithConcurrency(plan, limits.collectionConcurrency, worker);
  if (outcome.yielded || outcome.cancelled) outcome.complete = false;
  return outcome;
}
