import { after } from 'next/server';
import type { App } from '../../src/app.js';
import { drain } from '../../src/service/worker.js';

/**
 * Start working on queued jobs after the response is sent. This only speeds
 * things up: the job rows are durable and the scheduled tick
 * (/api/worker/tick) picks up anything this does not finish.
 */
export function kickWorker(app: App): void {
  after(async () => {
    try {
      await drain(app, { budgetMs: app.config.tickBudgetMs, perJobBudgetMs: app.config.tickBudgetMs });
    } catch (err) {
      app.deps.log('worker.kick_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
