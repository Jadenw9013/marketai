import { GiError } from '../../domain/errors.js';
import type { ServerConfig } from '../../config/env.js';
import { liveReadiness } from '../../config/env.js';
import type { RunAdapters } from '../../pipeline/context.js';
import { decideSource, type SourcePolicyFile } from '../../policy/source-policy.js';
import type { IdentityAdapter, OperatorObservationSource } from '../types.js';
import { AnthropicModelClient } from './anthropic.js';
import { DataForSeoIdentityAdapter } from './dataforseo.js';
import { FirecrawlWebsiteAdapter } from './firecrawl.js';
import { PageSpeedInsightsAdapter } from './pagespeed.js';

export { AnthropicModelClient } from './anthropic.js';
export { FirecrawlWebsiteAdapter } from './firecrawl.js';
export { PageSpeedInsightsAdapter } from './pagespeed.js';
export { DataForSeoIdentityAdapter } from './dataforseo.js';

/** Used when no search provider is configured: identity candidates then come from operator input only. */
const NO_IDENTITY_LOOKUP: IdentityAdapter = {
  sourceId: 'no_identity_lookup',
  mode: 'live',
  async lookup() {
    return [];
  },
};

const NO_OPERATOR_OBSERVATIONS: OperatorObservationSource = {
  sourceId: 'operator',
  async list() {
    return [];
  },
};

/**
 * Live adapters for one run. Refuses unless the model and website collector
 * are configured and their source policies are reviewed and enabled.
 */
export function createLiveAdapters(config: ServerConfig, policies: SourcePolicyFile): RunAdapters {
  const readiness = liveReadiness(config);
  if (!readiness.ready) throw new GiError('CREDENTIALS_MISSING', `Live research is not configured: missing ${readiness.missing.join(', ')}.`);
  for (const id of ['anthropic', 'firecrawl']) {
    const d = decideSource(policies, id);
    if (!d.allowed) throw new GiError('SOURCE_DISABLED', d.reason);
  }
  return {
    mode: 'live',
    synthetic: false,
    website: new FirecrawlWebsiteAdapter({ apiKey: config.firecrawl!.apiKey, timeoutMs: 75_000 }),
    pagespeed: new PageSpeedInsightsAdapter({ apiKey: config.pagespeed.apiKey, timeoutMs: 90_000 }),
    identity: config.dataforseo
      ? new DataForSeoIdentityAdapter({ ...config.dataforseo, timeoutMs: 60_000 })
      : NO_IDENTITY_LOOKUP,
    operator: NO_OPERATOR_OBSERVATIONS,
    model: new AnthropicModelClient({ ...config.anthropic!, timeoutMs: 240_000 }),
    forbiddenOutputStrings: [],
  };
}
