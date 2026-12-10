import { randomBytes } from 'node:crypto';
import { adaptersFor, type App } from '../app.js';
import { GiError } from '../domain/errors.js';
import { canTransition, type AssessmentState } from '../domain/states.js';
import { isTransient, runPipeline } from '../pipeline/run.js';
import { refreshCurrentDesignation } from '../reports/approval.js';

/*
 * Durable background execution. A job row is claimed with a lease
 * (FOR UPDATE SKIP LOCKED); the worker heartbeats while it runs, aborts when
 * the assessment is cancelled, and yields before its time budget so the next
 * tick resumes from persisted state (recorded steps, evidence, model calls).
 * Nothing depends on a browser request staying open.
 */

const RUNNING_STATES: ReadonlySet<AssessmentState> = new Set(['created', 'resolving_identity', 'collecting', 'analyzing']);
const HEARTBEAT_MS = 10_000;

export async function enqueueRun(app: App, workspaceId: string, assessmentId: string): Promise<void> {
  await app.deps.store.enqueueJob(workspaceId, assessmentId);
}

export interface TickResult {
  claimed: boolean;
  jobId?: string;
  assessmentId?: string;
  state?: AssessmentState;
  outcome?: 'done' | 'requeued' | 'failed' | 'cancelled';
  maintenance: { staleReservations: number; expired: number };
}

export function workerId(): string {
  return `w-${process.pid}-${randomBytes(4).toString('hex')}`;
}

/** Housekeeping that must happen even when no job is due. */
export async function maintenance(app: App): Promise<{ staleReservations: number; expired: number }> {
  const { store } = app.deps;
  const now = app.deps.now();
  // A reservation open for over 30 minutes belongs to a crashed call: count it at worst case.
  const staleReservations = await store.settleStaleReservations(new Date(now.getTime() - 30 * 60_000).toISOString());
  // Evidence expiry: reviewable or approved assessments whose evidence expired become stale and lose any current designation.
  const due = await store.db.query<{ id: string; state: AssessmentState }>(
    `SELECT DISTINCT a.id, a.state FROM gi.assessments a JOIN gi.evidence e ON e.assessment_id = a.id
     WHERE a.state IN ('needs_review', 'approved', 'exported') AND (e.record_json::jsonb ->> 'expiresAt') <= $1 LIMIT 50`,
    [now.toISOString()],
  );
  let expired = 0;
  for (const row of due) {
    try {
      await store.writeTransaction(row.id, async () => {
        const a = await store.getAssessment(row.id);
        if (!canTransition(a.state, 'stale')) return;
        await store.transition(row.id, 'stale', { kind: 'system', component: 'expiry' }, 'Evidence expired; the assessment must be re-run before a report can be approved or exported.');
        await refreshCurrentDesignation(app.deps, row.id);
        expired++;
      });
    } catch (err) {
      app.deps.log('maintenance.expiry_failed', { assessment: row.id, error: err instanceof GiError ? err.code : 'exception' });
    }
  }
  return { staleReservations, expired };
}

/** Claim and run at most one job for up to `budgetMs`. */
export async function runWorkerTick(app: App, opts: { owner?: string; budgetMs: number }): Promise<TickResult> {
  const { store } = app.deps;
  const owner = opts.owner ?? workerId();
  const m = await maintenance(app);
  const leaseMs = opts.budgetMs + 120_000;
  const job = await store.claimJob(owner, leaseMs);
  if (!job) return { claimed: false, maintenance: m };

  const started = Date.now();
  const abort = new AbortController();
  let lost = false;
  const beat = setInterval(() => {
    void (async () => {
      try {
        const a = await store.getAssessment(job.assessment_id);
        if (a.state === 'cancelled') abort.abort();
        const ok = await store.heartbeatJob(job.id, owner, leaseMs, { state: a.state, at: new Date().toISOString() });
        if (!ok) {
          lost = true; // lease taken over or job cancelled
          abort.abort();
        }
      } catch {
        /* next heartbeat retries */
      }
    })();
  }, HEARTBEAT_MS);

  const result: TickResult = { claimed: true, jobId: job.id, assessmentId: job.assessment_id, maintenance: m };
  try {
    const row = await store.getAssessment(job.assessment_id);
    if (!RUNNING_STATES.has(row.state)) {
      await store.finishJob(job.id, owner, 'succeeded');
      result.state = row.state;
      result.outcome = 'done';
      return result;
    }
    app.deps.log('job.start', { job: job.id, assessment: job.assessment_id, state: row.state, attempt: job.attempts });
    const state = await runPipeline(app.deps, adaptersFor(app, row), job.assessment_id, {
      signal: abort.signal,
      shouldYield: () => Date.now() - started > opts.budgetMs,
    });
    result.state = state;
    if (state === 'cancelled' || abort.signal.aborted) {
      if (!lost) await store.finishJob(job.id, owner, 'cancelled');
      result.outcome = 'cancelled';
    } else if (RUNNING_STATES.has(state)) {
      // Yielded at the time budget: run again immediately on the next tick.
      if (job.attempts >= job.max_attempts) {
        await failRun(app, job.assessment_id, `Stopped after ${job.attempts} worker ticks without finishing.`);
        await store.finishJob(job.id, owner, 'failed', { error: 'tick limit' });
        result.outcome = 'failed';
      } else {
        await store.finishJob(job.id, owner, 'queued');
        result.outcome = 'requeued';
      }
    } else {
      await store.finishJob(job.id, owner, 'succeeded');
      result.outcome = 'done';
    }
    app.deps.log('job.end', { job: job.id, assessment: job.assessment_id, state, outcome: result.outcome, ms: Date.now() - started });
    return result;
  } catch (err) {
    const code = err instanceof GiError ? err.code : 'exception';
    app.deps.log('job.error', { job: job.id, assessment: job.assessment_id, error: code, message: err instanceof Error ? err.message : String(err) });
    const a = await store.getAssessment(job.assessment_id).catch(() => null);
    if (a && a.state === 'failed') {
      // runPipeline already recorded the failure on the assessment.
      await store.finishJob(job.id, owner, 'failed', { error: code });
      result.outcome = 'failed';
    } else if (job.attempts < job.max_attempts && isTransient(err)) {
      const backoff = Math.min(300_000, 5_000 * 2 ** Math.min(job.attempts, 6));
      await store.finishJob(job.id, owner, 'queued', { error: code, runAfterMs: backoff });
      result.outcome = 'requeued';
    } else {
      if (a) await failRun(app, job.assessment_id, `Run could not continue (${code}).`);
      await store.finishJob(job.id, owner, 'failed', { error: code });
      result.outcome = 'failed';
    }
    result.state = (await store.getAssessment(job.assessment_id).catch(() => null))?.state;
    return result;
  } finally {
    clearInterval(beat);
  }
}

async function failRun(app: App, assessmentId: string, reason: string): Promise<void> {
  await app.deps.store.writeTransaction(assessmentId, async () => {
    const a = await app.deps.store.getAssessment(assessmentId);
    if (!canTransition(a.state, 'failed')) return;
    await app.deps.store.setFailureReason(assessmentId, reason);
    await app.deps.store.transition(assessmentId, 'failed', { kind: 'system', component: 'worker' }, reason);
  });
}

/** Run ticks until no job is due or the overall budget is used (used by the tick endpoint and the local loop). */
export async function drain(app: App, opts: { budgetMs: number; perJobBudgetMs: number }): Promise<TickResult[]> {
  const started = Date.now();
  const results: TickResult[] = [];
  const owner = workerId();
  while (Date.now() - started < opts.budgetMs) {
    const remaining = opts.budgetMs - (Date.now() - started);
    const r = await runWorkerTick(app, { owner, budgetMs: Math.min(opts.perJobBudgetMs, remaining) });
    results.push(r);
    if (!r.claimed) break;
  }
  return results;
}
