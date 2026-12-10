import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adaptersFor } from '../src/app.js';
import { AnthropicModelClient, createLiveAdapters } from '../src/adapters/live/index.js';
import { ModelRequestSchema } from '../src/analysis/model-types.js';
import { decideSource, loadSourcePolicies } from '../src/policy/source-policy.js';
import { forbidNetwork, tempApp, TEST_CONFIG } from './helpers.js';

const ROOT = process.cwd();

const SRC = join(ROOT, 'src');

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
      else if (!bare.has(spec)) bare.set(spec, relative(ROOT, f));
    }
  }
  return { files, bare };
}

const IO_MODULES = /^(node:)?(fs|fs\/promises|http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector)$|^(better-sqlite3|pg|@electric-sql\/pglite|@anthropic-ai\/sdk|@supabase\/.*|next(\/.*)?)$/;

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

describe('live mode is gated', () => {
  it('live adapters are refused without credentials, before any request', async () => {
    const net = forbidNetwork();
    try {
      const policies = loadSourcePolicies(join(ROOT, 'config', 'source-policies.json'));
      expect(() => createLiveAdapters(TEST_CONFIG, policies)).toThrow(expect.objectContaining({ code: 'CREDENTIALS_MISSING' }));
      expect(() => new AnthropicModelClient({ apiKey: '', model: 'claude-opus-5-5', effort: 'high', timeoutMs: 1000, fallbacks: true })).toThrow(
        expect.objectContaining({ code: 'CREDENTIALS_MISSING' }),
      );
      expect(net.calls()).toBe(0);
    } finally {
      net.restore();
    }
  });

  it('an assessment row marked live cannot obtain adapters without configured credentials', async () => {
    const ctx = await tempApp();
    try {
      expect(() => adaptersFor(ctx.app, { source_mode: 'live', fixture_case_id: null } as never)).toThrow(/not configured/);
    } finally {
      await ctx.cleanup();
    }
  });

  it('only reviewed live sources are enabled, and unknown or unreviewed sources are refused', () => {
    const file = loadSourcePolicies(join(ROOT, 'config', 'source-policies.json'));
    for (const id of ['firecrawl', 'pagespeed_insights', 'anthropic', 'dataforseo']) {
      const d = decideSource(file, id);
      expect(d.allowed, id).toBe(true);
      expect(d.policy?.reviewDate, id).toBeTruthy();
      expect(d.policy?.worstCaseUsdPerCall, id).not.toBeNull();
    }
    for (const id of ['google_places', 'some_new_source']) expect(decideSource(file, id).allowed, id).toBe(false);
    expect(decideSource(file, 'fixture_website').allowed).toBe(true);
    // Flipping "enabled" on a source without a reviewed price/terms record still refuses it.
    const flipped = { ...file, policies: file.policies.map((p) => (p.sourceId === 'google_places' ? { ...p, enabled: true } : p)) };
    expect(decideSource(flipped, 'google_places').allowed).toBe(false);
  });

  it('credentials are read only by the config module', () => {
    const offenders = tsFiles(SRC)
      .filter((f) => !f.endsWith(join('config', 'env.ts')) && !f.endsWith(join('service', 'log.ts')))
      .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z_]+)|process\.env\[/g)].map((m) => `${relative(ROOT, f)}:${m[1] ?? '[dynamic]'}`));
    expect(offenders.sort()).toEqual([`${join('src', 'app.ts')}:GI_ROOT`, `${join('src', 'cli', 'main.ts')}:GI_REVIEWER`].sort());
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
