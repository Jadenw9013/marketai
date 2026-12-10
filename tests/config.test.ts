import { describe, expect, it } from 'vitest';
import { configProblems, describeConfig, loadConfig } from '../src/config/env.js';

const PROD_OK = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://app:pw-not-real@db.example:5432/postgres',
  NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.example',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_not_real',
  GI_WORKER_SECRET: 'w'.repeat(40),
  GI_APP_URL: 'https://growth.example',
  GI_ALLOWED_EMAILS: '@agency.example',
};

describe('server configuration checks', () => {
  it('a complete production configuration has no problems', () => {
    expect(configProblems(loadConfig(PROD_OK))).toEqual([]);
  });

  it('production refuses an embedded database, local accounts, a short worker secret, and a missing or non-https app URL', () => {
    const problems = configProblems(loadConfig({ NODE_ENV: 'production', GI_WORKER_SECRET: 'short', GI_APP_URL: 'http://growth.example' }));
    expect(problems.join('\n')).toMatch(/DATABASE_URL/);
    expect(problems.join('\n')).toMatch(/Supabase Auth/);
    expect(problems.join('\n')).toMatch(/GI_WORKER_SECRET/);
    expect(problems.join('\n')).toMatch(/GI_APP_URL/);
    expect(problems.join('\n')).toMatch(/GI_ALLOWED_EMAILS/);
    expect(configProblems(loadConfig({ ...PROD_OK, GI_APP_URL: undefined })).join('\n')).toMatch(/GI_APP_URL/);
  });

  it('the configuration description reports presence only, never values', () => {
    const c = loadConfig({ ...PROD_OK, ANTHROPIC_API_KEY: 'sk-ant-test-canary-value', FIRECRAWL_API_KEY: 'fc-test-canary-value' });
    const text = JSON.stringify(describeConfig(c));
    expect(text).not.toContain('canary-value');
    expect(text).not.toContain('pw-not-real');
    expect(text).not.toContain('w'.repeat(40));
  });
});
