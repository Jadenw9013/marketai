import { createHash, timingSafeEqual } from 'node:crypto';
import { describeConfig, liveReadiness } from '../../../src/config/env.js';
import { getApp } from '../../../web/server/app';

export const dynamic = 'force-dynamic';

function authorized(req: Request, secret: string | null): boolean {
  if (!secret) return false;
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const a = createHash('sha256').update(got).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

/** Liveness + database check. Details (presence-only config, queue) need the worker secret. */
export async function GET(req: Request) {
  const started = Date.now();
  try {
    const app = await getApp();
    const rows = await app.db.query<{ id: string }>('SELECT id FROM gi.schema_migrations ORDER BY id DESC LIMIT 1');
    const body: Record<string, unknown> = { ok: true, db: 'ok', migration: rows[0]?.id ?? null, ms: Date.now() - started };
    if (authorized(req, app.config.workerSecret)) {
      body.config = describeConfig(app.config);
      body.live = liveReadiness(app.config);
      body.jobs = await app.deps.store.jobStats();
    }
    return Response.json(body, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ ok: false, db: 'unavailable', ms: Date.now() - started }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
