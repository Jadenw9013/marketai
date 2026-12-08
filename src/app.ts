import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixtureAdapters } from './adapters/fixture/adapters.js';
import { listFixtureCases, loadFixtureCase } from './adapters/fixture/loader.js';
import type { FixtureCase } from './adapters/fixture/schema.js';
import { createLiveAdapters } from './adapters/live/index.js';
import { StubModelClient } from './adapters/model/stub.js';
import { GiError } from './domain/errors.js';
import { DEFAULT_LIMITS, LimitsSchema, type Limits } from './policy/limits.js';
import { loadSourcePolicies } from './policy/source-policy.js';
import type { PipelineDeps, RunAdapters } from './pipeline/context.js';
import { createAssessment, runPipeline } from './pipeline/run.js';
import { ArtifactStore } from './storage/artifacts.js';
import { Store, type AssessmentRow } from './storage/store.js';
import type { AssessmentState } from './domain/states.js';

export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface AppOptions {
  dataDir?: string;
  now?: () => Date;
  log?: (message: string) => void;
  limits?: Partial<Limits>;
  fixturesDir?: string;
  /** How long a write waits for another gi process's lock before failing with BUSY (default 5000 ms). */
  busyTimeoutMs?: number;
}

export interface App {
  deps: PipelineDeps;
  dataDir: string;
  fixturesDir: string;
  /** In-memory fixtures (tests) take precedence over files with the same id. */
  registerFixture(fx: FixtureCase): void;
  getFixture(id: string): FixtureCase;
  listFixtures(): FixtureCase[];
  close(): void;
}

export function openApp(opts: AppOptions = {}): App {
  const dataDir = opts.dataDir ?? process.env.GI_DATA_DIR ?? join(PROJECT_ROOT, 'data');
  const now = opts.now ?? (() => new Date());
  const store = new Store(join(dataDir, 'growth.db'), now, { busyTimeoutMs: opts.busyTimeoutMs });
  const artifacts = new ArtifactStore(join(dataDir, 'artifacts'));
  const policies = loadSourcePolicies(join(PROJECT_ROOT, 'config', 'source-policies.json'));
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')) as { version: string };
  const limits = LimitsSchema.parse({ ...DEFAULT_LIMITS, ...(opts.limits ?? {}) });
  const fixturesDir = opts.fixturesDir ?? join(PROJECT_ROOT, 'fixtures', 'cases');
  const registered = new Map<string, FixtureCase>();
  const deps: PipelineDeps = { store, artifacts, policies, limits, now, codeVersion: pkg.version, log: opts.log ?? (() => {}) };
  return {
    deps,
    dataDir,
    fixturesDir,
    registerFixture: (fx) => registered.set(fx.id, fx),
    getFixture: (id) => registered.get(id) ?? loadFixtureCase(fixturesDir, id),
    listFixtures: () => listFixtureCases(fixturesDir),
    close: () => store.close(),
  };
}

export function fixtureRunAdapters(fx: FixtureCase): RunAdapters {
  return {
    ...createFixtureAdapters(fx),
    mode: 'fixture',
    synthetic: true,
    model: new StubModelClient(fx.modelScript),
    forbiddenOutputStrings: fx.forbiddenOutputStrings ?? [],
  };
}

export function adaptersFor(app: App, row: AssessmentRow): RunAdapters {
  if (row.source_mode === 'live') return createLiveAdapters();
  if (!row.fixture_case_id) throw new GiError('FIXTURE_MISSING', 'Fixture assessment has no fixture case id.');
  return fixtureRunAdapters(app.getFixture(row.fixture_case_id));
}

export async function assessFixture(app: App, fixtureId: string): Promise<{ assessmentId: string; state: AssessmentState }> {
  const fx = app.getFixture(fixtureId);
  const assessmentId = createAssessment(app.deps, fx.input, { mode: 'fixture', fixtureId: fx.id, synthetic: true });
  const state = await runPipeline(app.deps, fixtureRunAdapters(fx), assessmentId);
  return { assessmentId, state };
}

export async function resumeAssessment(app: App, assessmentId: string): Promise<AssessmentState> {
  const row = app.deps.store.getAssessment(assessmentId);
  return runPipeline(app.deps, adaptersFor(app, row), assessmentId);
}
