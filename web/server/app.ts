import { openApp, defaultLogger, type App } from '../../src/app.js';
import { configProblems, loadConfig } from '../../src/config/env.js';
import { GiError } from '../../src/domain/errors.js';

/*
 * One App (database pool + loaded policies) per server process. Cached on
 * globalThis so development hot reloads do not open a new pool each time.
 * Production applies migrations in the deploy step (npm run migrate), not here.
 */

const KEY = Symbol.for('growth-intelligence.app');
type Holder = { [KEY]?: Promise<App> };

export function getApp(): Promise<App> {
  const g = globalThis as Holder;
  if (!g[KEY]) {
    const config = loadConfig();
    const problems = configProblems(config);
    if (problems.length && config.production) {
      // Configuration names only; never values.
      return Promise.reject(new GiError('CONFIG_INVALID', problems.join(' ')));
    }
    g[KEY] = openApp({ config, log: defaultLogger, skipMigrations: config.production }).catch((err) => {
      delete g[KEY];
      throw err;
    });
  }
  return g[KEY]!;
}
