import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adaptersFor, PROJECT_ROOT } from '../src/app.js';
import { AnthropicModelClient, createLiveAdapters, FirecrawlWebsiteAdapter, PageSpeedInsightsAdapter } from '../src/adapters/live/index.js';
import { ModelRequestSchema } from '../src/analysis/model-types.js';
import { BudgetLedger } from '../src/policy/budget.js';
import { decideSource, loadSourcePolicies } from '../src/policy/source-policy.js';
import { forbidNetwork, tempApp } from './helpers.js';

const SRC = join(PROJECT_ROOT, 'src');

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specs = [...text.matchAll(/(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g)];
  return specs.map((m) => m[1] ?? m[2] ?? m[3]!).filter(Boolean);
}

/** Every module reachable from `entry` (relative imports resolved; bare specifiers returned as-is). */
function reachable(entries: string[]): { files: Set<string>; bare: Map<string, string> } {
  const files = new Set<string>();
  const bare = new Map<string, string>();
  const queue = [...entries];
  while (queue.length) {
    const f = queue.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    for (const spec of importsOf(f)) {
      if (spec.startsWith('.')) queue.push(resolve(dirname(f), spec.replace(/\.js$/, '.ts')));
      else if (!bare.has(spec)) bare.set(spec, relative(PROJECT_ROOT, f));
    }
  }
  return { files, bare };
}

const IO_MODULES = /^(node:)?(fs|fs\/promises|http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector)$|^better-sqlite3$/;

describe('analyst and critic boundaries', () => {
  const analysisFiles = tsFiles(join(SRC, 'analysis'));
  const modelStubFiles = tsFiles(join(SRC, 'adapters', 'model'));

  it('src/analysis (and everything it imports) has no I/O, storage, live adapter, or pipeline access', () => {
    const { files, bare } = reachable(analysisFiles);
    // Allowlist: schema validation and hashing (pure computation, no I/O).
    const ALLOWED = new Set(['zod', 'node:crypto']);
    const offending = [...bare.entries()].filter(([spec]) => IO_MODULES.test(spec) || !ALLOWED.has(spec));
    expect(offending, 'only zod and node:crypto may be imported from outside src').toEqual([]);
    const rel = [...files].map((f) => relative(SRC, f).replace(/\\/g, '/'));
    for (const r of rel) expect(r).toMatch(/^(analysis|domain|policy\/url)\b/);
  });

  it('the model stub has no I/O either', () => {
    const { bare } = reachable(modelStubFiles);
    expect([...bare.keys()].filter((s) => s !== 'zod' && s !== 'node:crypto')).toEqual([]);
  });

  it('analysis code does not use fetch, process, eval, or dynamic code', () => {
    for (const f of reachable(analysisFiles).files) {
      const text = readFileSync(f, 'utf8');
      expect(text, relative(SRC, f)).not.toMatch(/\bfetch\s*\(|\bprocess\.|\beval\s*\(|new\s+Function\s*\(|\brequire\s*\(/);
    }
  });

  it('a model request cannot carry tools or any extra capability', () => {
    const base = { role: 'analyst', attempt: 1, system: 's', input: {}, responseFormat: 'json', maxOutputTokens: 100 };
    expect(ModelRequestSchema.safeParse(base).success).toBe(true);
    for (const extra of [{ tools: [{ name: 'fetch' }] }, { tool_choice: 'auto' }, { mcpServers: [] }, { approve: true }]) {
      expect(ModelRequestSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
    expect(ModelRequestSchema.safeParse({ ...base, attempt: 7 }).success).toBe(false);
  });
});

describe('live mode is disabled', () => {
  it('live adapters and the live model client throw without making requests', async () => {
    const net = forbidNetwork();
    try {
      await expect(new FirecrawlWebsiteAdapter().scrape()).rejects.toMatchObject({ code: 'LIVE_ADAPTER_DISABLED' });
      await expect(new PageSpeedInsightsAdapter().run()).rejects.toMatchObject({ code: 'LIVE_ADAPTER_DISABLED' });
      await expect(
        new AnthropicModelClient().complete({ role: 'analyst', attempt: 1, system: '', input: {}, responseFormat: 'json', maxOutputTokens: 1 }),
      ).rejects.toMatchObject({ code: 'LIVE_ADAPTER_DISABLED' });
      expect(() => createLiveAdapters()).toThrow(/Live mode is disabled/);
      expect(net.calls()).toBe(0);
    } finally {
      net.restore();
    }
  });

  it('an assessment row marked live cannot obtain adapters', () => {
    const ctx = tempApp();
    try {
      expect(() => adaptersFor(ctx.app, { source_mode: 'live', fixture_case_id: null } as never)).toThrow(/Live mode is disabled/);
    } finally {
      ctx.cleanup();
    }
  });

  it('no live or model source is enabled, and unknown sources are refused', () => {
    const file = loadSourcePolicies(join(PROJECT_ROOT, 'config', 'source-policies.json'));
    for (const p of file.policies) {
      if (p.kind !== 'fixture' && p.kind !== 'operator') expect(p.enabled, p.sourceId).toBe(false);
    }
    for (const id of ['firecrawl', 'pagespeed_insights', 'anthropic', 'google_places', 'dataforseo', 'some_new_source']) {
      expect(decideSource(file, id).allowed, id).toBe(false);
    }
    expect(decideSource(file, 'fixture_website').allowed).toBe(true);
    // Even if someone flips "enabled", a live source without a reviewed price/terms stays refused.
    const flipped = { ...file, policies: file.policies.map((p) => (p.sourceId === 'firecrawl' ? { ...p, enabled: true } : p)) };
    expect(decideSource(flipped, 'firecrawl').allowed).toBe(false);
  });

  it('source code reads no credentials from the environment', () => {
    const envReads = tsFiles(SRC).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]));
    expect(new Set(envReads)).toEqual(new Set(['GI_DATA_DIR', 'GI_REVIEWER']));
  });
});

describe('budget reservation', () => {
  it('reserves before dispatch and refuses unknown prices or overruns', () => {
    const b = new BudgetLedger(1);
    const r = b.reserve('a', 0.6);
    expect(() => b.reserve('b', 0.5)).toThrow(expect.objectContaining({ code: 'BUDGET_EXCEEDED' }));
    expect(() => b.reserve('a', 0.1)).toThrow(expect.objectContaining({ code: 'DUPLICATE_RESERVATION' }));
    expect(() => b.reserve('c', Number.NaN)).toThrow(expect.objectContaining({ code: 'PRICE_UNKNOWN' }));
    b.settle(r, 0.2);
    expect(b.spentUsd).toBeCloseTo(0.2);
    expect(b.reservedUsd).toBe(0);
    b.reserve('b', 0.5); // fits after settlement
    const zero = new BudgetLedger(0);
    expect(() => zero.reserve('x', 0)).not.toThrow(); // fixtures cost nothing
    expect(() => zero.reserve('y', 0.0001)).toThrow(expect.objectContaining({ code: 'BUDGET_EXCEEDED' }));
  });
});

describe('test harness negative control', () => {
  it('forbidNetwork actually detects network use', async () => {
    const net = forbidNetwork();
    try {
      await expect(Promise.resolve().then(() => fetch('https://example.com/'))).rejects.toThrow(/Network access attempted/);
      expect(net.calls()).toBe(1);
    } finally {
      net.restore();
    }
  });
});
