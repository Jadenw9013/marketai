import type { ModelClient } from '../analysis/model-types.js';
import type { IdentityAdapter, OperatorObservationSource, PageSpeedAdapter, WebsiteAdapter } from '../adapters/types.js';
import type { Limits } from '../policy/limits.js';
import type { SourcePolicyFile } from '../policy/source-policy.js';
import type { ArtifactStore } from '../storage/artifacts.js';
import type { Store } from '../storage/store.js';

export interface PipelineDeps {
  store: Store;
  artifacts: ArtifactStore;
  policies: SourcePolicyFile;
  limits: Limits;
  now: () => Date;
  codeVersion: string;
  log: (message: string) => void;
}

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
