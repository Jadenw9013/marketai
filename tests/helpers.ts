import dns from 'node:dns';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi, type MockInstance } from 'vitest';
import { openApp, type App, type AppOptions } from '../src/app.js';
import type { ServerConfig } from '../src/config/env.js';
import { newId } from '../src/domain/ids.js';
import type { EvidenceRecord } from '../src/domain/schemas.js';
import { loadLatestVersion } from '../src/reports/approval.js';

/** Test config: no provider credentials, local auth, no database URL (in-memory PGlite). */
export const TEST_CONFIG: ServerConfig = {
  production: false,
  databaseUrl: null,
  databaseCaCert: null,
  dataDir: null,
  authMode: 'local',
  sessionSecret: 'test-session-secret-0123456789abcdef',
  workerSecret: 'test-worker-secret-0123456789abcdef',
  appUrl: null,
  tickBudgetMs: 240_000,
  supabase: null,
  allowedEmails: [],
  anthropic: null,
  firecrawl: null,
  pagespeed: { apiKey: null },
  dataforseo: null,
};

/** A fresh app on an in-memory database (migrated); `dir` is a temp directory for any local file copies. */
export async function tempApp(opts: AppOptions = {}): Promise<{ app: App; dir: string; cleanup: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'gi-test-'));
  const app = await openApp({ pgliteDir: 'memory', databaseUrl: null, config: { ...TEST_CONFIG, dataDir: dir }, ...opts });
  let closed = false;
  return {
    app,
    dir,
    cleanup: async () => {
      if (closed) return;
      closed = true;
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function latest(app: App, id: string) {
  const v = await loadLatestVersion(app.deps, id);
  if (!v) throw new Error('no report version');
  return v;
}

/** Make every outbound network primitive throw, and report whether any was touched. */
export function forbidNetwork(): { calls: () => number; restore: () => void } {
  const fail = () => {
    throw new Error('Network access attempted in fixture mode');
  };
  // fetch is also used by PGlite to load its bundled WebAssembly from a file: URL; only network schemes count.
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('file:')) return realFetch(input, init);
    fetchCalls++;
    return fail();
  }) as never);
  const spies: MockInstance[] = [
    vi.spyOn(http, 'request').mockImplementation(fail as never),
    vi.spyOn(http, 'get').mockImplementation(fail as never),
    vi.spyOn(https, 'request').mockImplementation(fail as never),
    vi.spyOn(https, 'get').mockImplementation(fail as never),
    vi.spyOn(net, 'connect').mockImplementation(fail as never),
    vi.spyOn(net, 'createConnection').mockImplementation(fail as never),
    vi.spyOn(dns, 'lookup').mockImplementation(fail as never),
  ];
  return {
    calls: () => fetchCalls + spies.reduce((n, s) => n + s.mock.calls.length, 0),
    restore: () => {
      fetchSpy.mockRestore();
      spies.forEach((s) => s.mockRestore());
    },
  };
}

export function evidence(overrides: Partial<EvidenceRecord> & Pick<EvidenceRecord, 'assessmentId' | 'subjectBusinessId'>): EvidenceRecord {
  return {
    id: newId('evidence'),
    key: `k-${Math.random().toString(16).slice(2, 8)}`,
    subjectRole: 'target',
    sourceType: 'website_page',
    verificationMethod: 'provider_extraction',
    collectionMode: 'fixture',
    collectionStepId: null,
    requestedUrl: 'https://acme.example/',
    finalUrl: 'https://acme.example/',
    providerStatus: 'success',
    targetStatus: 200,
    status: 'ok',
    statusDetail: null,
    retrievedAt: '2026-12-05T15:00:00.000Z',
    replayedAt: null,
    sourceTimestamp: null,
    cacheStatus: 'fresh',
    cacheAgeSeconds: null,
    sampleConditions: { device: 'mobile' },
    excerpt: 'Acme Plumbing fixes leaks. Call (555) 555-0100. Licensed and insured.',
    data: { links: [{ text: 'Get a quote', href: '/quote' }], pageRole: 'home' },
    contentHash: 'h',
    expiresAt: '2027-01-05T15:00:00.000Z',
    flags: [],
    createdAt: '2026-12-05T15:00:00.000Z',
    ...overrides,
  };
}
