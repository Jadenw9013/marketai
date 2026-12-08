import { GiError } from '../../domain/errors.js';
import type { ModelClient, ModelRequest, ModelResponse } from '../../analysis/model-types.js';
import type { PageSpeedAdapter, WebsiteAdapter } from '../types.js';

/*
 * Live provider adapters are declared behind the same interfaces as the fixture
 * adapters but are DISABLED in Milestone 1. They contain no HTTP code. Before
 * enabling any of them (M2), the following must exist and be tested:
 *  - a reviewed, enabled source policy (config/source-policies.json) with a price;
 *  - credentials supplied by the operator (never committed);
 *  - explicit-URL scraping only (no crawl/agent actions), target-status checks;
 *  - follow-up requests built from validated task IDs against the configured
 *    origin only (see policy/url.ts assertProviderOrigin), no credential forwarding;
 *  - budget reservations, bounded retries, timeouts, and response byte limits.
 */

export class LiveAdapterDisabledError extends GiError {
  constructor(sourceId: string) {
    super('LIVE_ADAPTER_DISABLED', `Live adapter "${sourceId}" is disabled in Milestone 1 (fixture mode only).`);
  }
}

export class FirecrawlWebsiteAdapter implements WebsiteAdapter {
  readonly sourceId = 'firecrawl';
  readonly mode = 'live' as const;
  async scrape(): Promise<never> {
    throw new LiveAdapterDisabledError(this.sourceId);
  }
}

export class PageSpeedInsightsAdapter implements PageSpeedAdapter {
  readonly sourceId = 'pagespeed_insights';
  readonly mode = 'live' as const;
  async run(): Promise<never> {
    throw new LiveAdapterDisabledError(this.sourceId);
  }
}

export class AnthropicModelClient implements ModelClient {
  readonly id = 'anthropic-disabled';
  readonly kind = 'live' as const;
  // When implemented: send `system` + bounded `input` only, with no tools, and
  // return the raw text for strict parsing by the analysis module.
  async complete(_request: ModelRequest): Promise<ModelResponse> {
    throw new LiveAdapterDisabledError('anthropic');
  }
}

export function createLiveAdapters(): never {
  throw new GiError(
    'LIVE_MODE_DISABLED',
    'Live mode is disabled in Milestone 1. Configure reviewed source policies, credentials, and budgets in M2.',
  );
}
