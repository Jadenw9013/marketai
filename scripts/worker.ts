/**
 * Local background worker: runs due assessment jobs in a loop. Use it during
 * development (alongside `npm run dev`) or on any always-on host. Hosted
 * deployments can instead call POST /api/worker/tick on a schedule.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { defaultLogger, openApp } from '../src/app.js';
import { drain } from '../src/service/worker.js';
import { loadLocalEnv } from './local-env.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadLocalEnv(root);
const app = await openApp({ rootDir: root, log: defaultLogger });
let stopping = false;
const stop = () => {
  stopping = true;
  defaultLogger('worker.stopping');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
defaultLogger('worker.started', { tickBudgetMs: app.config.tickBudgetMs });
while (!stopping) {
  try {
    const r = await drain(app, { budgetMs: app.config.tickBudgetMs, perJobBudgetMs: app.config.tickBudgetMs });
    if (!r.some((x) => x.claimed)) await new Promise((res) => setTimeout(res, 3000));
  } catch (err) {
    defaultLogger('worker.error', { error: err instanceof Error ? err.message : String(err) });
    await new Promise((res) => setTimeout(res, 10_000));
  }
}
await app.close();
