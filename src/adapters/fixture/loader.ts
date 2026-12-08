import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GiError } from '../../domain/errors.js';
import { isReservedExampleHost } from '../../policy/url.js';
import { FixtureCaseSchema, type FixtureCase } from './schema.js';

/**
 * Fixtures must be synthetic and must only reference reserved `.example` hosts,
 * so a real business can never be replayed (or mislabeled) as a fixture.
 */
export function parseFixtureCase(raw: unknown): FixtureCase {
  const parsed = FixtureCaseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new GiError('FIXTURE_INVALID', 'Fixture case failed schema validation.', [parsed.error.message]);
  }
  const fx = parsed.data;
  const urls: string[] = [
    fx.input.website,
    ...fx.input.pages.map((p) => p.url),
    ...(fx.input.comparators ?? []).flatMap((c) => [c.website, ...c.pages.map((p) => p.url)]),
    ...fx.identityCandidates.map((c) => c.domain),
    ...fx.pages.map((p) => p.url),
    ...(fx.pagespeed ?? []).map((p) => p.url),
  ];
  const nonReserved = urls.filter((u) => !isReservedExampleHost(u));
  if (nonReserved.length > 0) {
    throw new GiError('FIXTURE_NOT_SYNTHETIC', `Fixture ${fx.id} references non-reserved hosts.`, nonReserved);
  }
  return fx;
}

export function loadFixtureCase(dir: string, id: string): FixtureCase {
  if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new GiError('FIXTURE_ID_INVALID', `Invalid fixture id: ${id}`);
  let text: string;
  try {
    text = readFileSync(join(dir, `${id}.json`), 'utf8');
  } catch {
    throw new GiError('FIXTURE_NOT_FOUND', `No fixture case named "${id}". Run "gi fixtures" to list cases.`);
  }
  const fx = parseFixtureCase(JSON.parse(text));
  if (fx.id !== id) throw new GiError('FIXTURE_ID_MISMATCH', `File ${id}.json declares id ${fx.id}.`);
  return fx;
}

export function listFixtureCases(dir: string): FixtureCase[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => loadFixtureCase(dir, f.replace(/\.json$/, '')));
}
