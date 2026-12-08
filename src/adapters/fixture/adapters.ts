import { normalizeUrl } from '../../policy/url.js';
import type {
  IdentityAdapter,
  OperatorObservationSource,
  PageSpeedAdapter,
  PageSpeedResult,
  WebsiteAdapter,
  WebsiteScrapeResult,
} from '../types.js';
import type { FixtureCase } from './schema.js';

/**
 * Fixture adapters replay recorded, synthetic provider responses. They never
 * touch the network. Each call advances an attempt counter so retry behaviour
 * (e.g. a transient error followed by success) can be replayed.
 */
export function createFixtureAdapters(fx: FixtureCase) {
  const attemptCounters = new Map<string, number>();
  const nextAttempt = (key: string) => {
    const n = attemptCounters.get(key) ?? 0;
    attemptCounters.set(key, n + 1);
    return n;
  };
  const retrievedAt = fx.capturedAt;
  let taskSeq = 0;
  const taskId = () => `fixture-task-${fx.id}-${++taskSeq}`;

  const website: WebsiteAdapter = {
    sourceId: 'fixture_website',
    mode: 'fixture',
    async scrape({ url }): Promise<WebsiteScrapeResult> {
      const page = fx.pages.find((p) => normalizeUrl(p.url) === normalizeUrl(url));
      if (!page) {
        return { outcome: 'provider_error', taskId: null, retrievedAt, code: 'not_in_fixture', transient: false };
      }
      const i = nextAttempt(`page:${normalizeUrl(url)}`);
      const attempt = page.attempts[Math.min(i, page.attempts.length - 1)]!;
      if (attempt.outcome === 'provider_error') {
        return { outcome: 'provider_error', taskId: taskId(), retrievedAt, code: attempt.code, transient: attempt.transient };
      }
      return {
        outcome: 'success',
        taskId: taskId(),
        retrievedAt,
        targetStatus: attempt.targetStatus,
        finalUrl: attempt.finalUrl ?? page.url,
        cache: attempt.cache ?? { status: 'fresh', ageSeconds: null },
        title: attempt.title ?? null,
        metaDescription: attempt.metaDescription ?? null,
        text: attempt.text,
        links: attempt.links ?? [],
        imageAlts: attempt.imageAlts ?? [],
        sourceTimestamp: attempt.sourceTimestamp ?? null,
        blockType: attempt.blockType ?? null,
      };
    },
  };

  const pagespeed: PageSpeedAdapter = {
    sourceId: 'fixture_pagespeed',
    mode: 'fixture',
    async run({ url, strategy }): Promise<PageSpeedResult> {
      const entry = (fx.pagespeed ?? []).find(
        (p) => normalizeUrl(p.url) === normalizeUrl(url) && p.strategy === strategy,
      );
      if (!entry) {
        return { outcome: 'provider_error', taskId: null, retrievedAt, code: 'not_in_fixture', transient: false };
      }
      const i = nextAttempt(`psi:${strategy}:${normalizeUrl(url)}`);
      const attempt = entry.attempts[Math.min(i, entry.attempts.length - 1)]!;
      if (attempt.outcome === 'provider_error') {
        return { outcome: 'provider_error', taskId: taskId(), retrievedAt, code: attempt.code, transient: attempt.transient };
      }
      return { outcome: 'success', taskId: taskId(), retrievedAt, data: attempt.data };
    },
  };

  const identity: IdentityAdapter = {
    sourceId: 'fixture_directory',
    mode: 'fixture',
    async lookup() {
      return fx.identityCandidates;
    },
  };

  const operator: OperatorObservationSource = {
    sourceId: 'operator',
    async list() {
      return fx.operatorObservations ?? [];
    },
  };

  return { website, pagespeed, identity, operator };
}
