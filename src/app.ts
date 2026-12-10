import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createFixtureAdapters } from './adapters/fixture/adapters.js';
import { listFixtureCases, loadFixtureCase } from './adapters/fixture/loader.js';
import type { FixtureCase } from './adapters/fixture/schema.js';
import { createLiveAdapters } from './adapters/live/index.js';
import { StubModelClient } from './adapters/model/stub.js';
import { loadConfig, type ServerConfig } from './config/env.js';
import { DEFAULT_WORKSPACE_ID } from './domain/ids.js';
import { GiError } from './domain/errors.js';
import type { AssessmentState } from './domain/states.js';
import { DEFAULT_LIMITS, LimitsSchema, type Limits } from './policy/limits.js';
import { loadPrices } from './policy/prices.js';
import { loadSourcePolicies } from './policy/source-policy.js';
import type { PipelineDeps, RunAdapters, RunControl } from './pipeline/context.js';
import { UNBOUNDED_CONTROL } from './pipeline/context.js';
import { createAssessment, runPipeline } from './pipeline/run.js';
import { ArtifactStore } from './storage/artifacts.js';
import { migrate, openDb, type Db } from './storage/db.js';
import { Store, type AssessmentRow } from './storage/store.js';
import { redactForLog } from './service/log.js';

export interface AppOptions {
  /** Project root holding config/, db/migrations/ and fixtures/ (default: cwd). */
  rootDir?: string;
  /** Postgres connection string; when absent an embedded PGlite database is used (local only). */
  databaseUrl?: string | null;
  /** PGlite directory, or 'memory' for an in-memory database (tests). */
  pgliteDir?: string | null;
  now?: () => Date;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  limits?: Partial<Limits>;
  fixturesDir?: string;
  config?: ServerConfig;
  /** Skip migrations (they are applied by the deploy step in production). */
  skipMigrations?: boolean;
  /** Test seam: build live-mode adapters (e.g. real adapter classes over a fake fetch). */
  liveAdapters?: (config: ServerConfig, policies: PipelineDeps['policies']) => RunAdapters;
}

export interface App {
  deps: PipelineDeps;
  db: Db;
  config: ServerConfig;
  rootDir: string;
  fixturesDir: string;
  /** In-memory fixtures (tests) take precedence over files with the same id. */
  registerFixture(fx: FixtureCase): void;
  getFixture(id: string): FixtureCase;
  listFixtures(): FixtureCase[];
  liveAdapters: (config: ServerConfig, policies: PipelineDeps['policies']) => RunAdapters;
  close(): Promise<void>;
}

export function defaultLogger(event: string, fields: Record<string, unknown> = {}): void {
  // One JSON line per event; values pass through secret redaction first.
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...redactForLog(fields) }));
}

export async function openApp(opts: AppOptions = {}): Promise<App> {
  const rootDir = opts.rootDir ?? process.env.GI_ROOT ?? process.cwd();
  const config = opts.config ?? loadConfig();
  const now = opts.now ?? (() => new Date());
  const databaseUrl = opts.databaseUrl !== undefined ? opts.databaseUrl : config.databaseUrl;
  if (!databaseUrl && config.production && !opts.pgliteDir) {
    throw new GiError('CONFIG_INVALID', 'DATABASE_URL is required in production; the embedded database is for local use only.');
  }
  const pgliteDir = opts.pgliteDir === 'memory' ? null : (opts.pgliteDir ?? join(config.dataDir ?? join(rootDir, 'data'), 'pglite'));
  const db = await openDb({ databaseUrl, pgliteDir, caCert: config.databaseCaCert });
  if (!opts.skipMigrations) await migrate(db, { dir: join(rootDir, 'db', 'migrations'), now });
  const store = new Store(db, now);
  await store.ensureWorkspace(DEFAULT_WORKSPACE_ID, 'Local workspace');
  const artifacts = new ArtifactStore(store);
  const policies = loadSourcePolicies(join(rootDir, 'config', 'source-policies.json'));
  const prices = loadPrices(join(rootDir, 'config', 'prices.json'));
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version: string };
  const limits = LimitsSchema.parse({ ...DEFAULT_LIMITS, ...(opts.limits ?? {}) });
  const fixturesDir = opts.fixturesDir ?? join(rootDir, 'fixtures', 'cases');
  const registered = new Map<string, FixtureCase>();
  const deps: PipelineDeps = { store, artifacts, policies, prices, limits, now, codeVersion: pkg.version, log: opts.log ?? (() => {}) };
  return {
    deps,
    db,
    config,
    rootDir,
    fixturesDir,
    registerFixture: (fx) => void registered.set(fx.id, fx),
    getFixture: (id) => registered.get(id) ?? loadFixtureCase(fixturesDir, id),
    listFixtures: () => listFixtureCases(fixturesDir),
    liveAdapters: opts.liveAdapters ?? createLiveAdapters,
    close: () => db.close(),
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
  if (row.source_mode === 'live') return app.liveAdapters(app.config, app.deps.policies);
  if (!row.fixture_case_id) throw new GiError('FIXTURE_MISSING', 'Fixture assessment has no fixture case id.');
  return fixtureRunAdapters(app.getFixture(row.fixture_case_id));
}

/** CLI/test helper: create and run a fixture (demo) assessment to completion in the default workspace. */
export async function assessFixture(
  app: App,
  fixtureId: string,
  opts: { workspaceId?: string; createdBy?: string | null } = {},
): Promise<{ assessmentId: string; state: AssessmentState }> {
  const fx = app.getFixture(fixtureId);
  const assessmentId = await createAssessment(app.deps, fx.input, {
    mode: 'fixture',
    fixtureId: fx.id,
    synthetic: true,
    workspaceId: opts.workspaceId ?? DEFAULT_WORKSPACE_ID,
    createdBy: opts.createdBy ?? null,
  });
  const state = await runPipeline(app.deps, fixtureRunAdapters(fx), assessmentId);
  return { assessmentId, state };
}

export async function resumeAssessment(app: App, assessmentId: string, control: RunControl = UNBOUNDED_CONTROL): Promise<AssessmentState> {
  const row = await app.deps.store.getAssessment(assessmentId);
  return runPipeline(app.deps, adaptersFor(app, row), assessmentId, control);
}
