import { createHash, timingSafeEqual } from 'node:crypto';
import { drain } from '../../../../src/service/worker.js';
import { getApp } from '../../../../web/server/app';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function authorized(req: Request, secret: string | null): boolean {
  if (!secret) return false;
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const a = createHash('sha256').update(got).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

/**
 * Scheduled worker tick (Supabase pg_cron + pg_net, or any scheduler). Runs
 * due jobs within the tick budget and returns a summary without secrets.
 */
export async function POST(req: Request) {
  const app = await getApp();
  if (!authorized(req, app.config.workerSecret)) return Response.json({ ok: false }, { status: 401 });
  const results = await drain(app, { budgetMs: app.config.tickBudgetMs, perJobBudgetMs: app.config.tickBudgetMs });
  return Response.json(
    {
      ok: true,
      ran: results.filter((r) => r.claimed).map((r) => ({ job: r.jobId, assessment: r.assessmentId, state: r.state, outcome: r.outcome })),
      maintenance: results[0]?.maintenance ?? null,
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export function GET() {
  return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
}
