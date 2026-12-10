import type { ModelClient } from '../analysis/model-types.js';
import type { IdentityAdapter, OperatorObservationSource, PageSpeedAdapter, WebsiteAdapter } from '../adapters/types.js';
import type { Limits } from '../policy/limits.js';
import type { PriceConfig } from '../policy/prices.js';
import type { SourcePolicyFile } from '../policy/source-policy.js';
import type { ArtifactStore } from '../storage/artifacts.js';
import type { Store } from '../storage/store.js';

export interface PipelineDeps {
  store: Store;
  artifacts: ArtifactStore;
  policies: SourcePolicyFile;
  prices: PriceConfig;
  limits: Limits;
  now: () => Date;
  codeVersion: string;
  /** Structured, redacted operational log. Never pass secrets, page text, or model output. */
  log: (event: string, fields?: Record<string, unknown>) => void;
}

/**
 * Per-tick control. `signal` aborts in-flight provider calls when the
 * assessment is cancelled. `shouldYield` reports that this worker tick has
 * used its time budget: the pipeline stops before dispatching more work and
 * resumes from persisted state on the next tick.
 */
export interface RunControl {
  signal: AbortSignal;
  shouldYield: () => boolean;
}

export const UNBOUNDED_CONTROL: RunControl = { signal: new AbortController().signal, shouldYield: () => false };

export interface RunAdapters {
  mode: 'fixture' | 'live';
  synthetic: boolean;
  website: WebsiteAdapter;
  pagespeed: PageSpeedAdapter;
  identity: IdentityAdapter;
  operator: OperatorObservationSource;
  model: ModelClient;
  /** Strings that must never appear in model output (e.g. tokens planted in hostile pages). */
  forbiddenOutputStrings: string[];
}
