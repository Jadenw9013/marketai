import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Scripts outside Next.js (worker, migrate, evals) read `.env.local` the way
 * `next dev` does, so one local file configures everything. Variables already
 * set in the environment win. Not used in production, where the platform's
 * secret settings provide the environment.
 */
export function loadLocalEnv(root: string): void {
  if (process.env.NODE_ENV === 'production') return;
  const file = join(root, '.env.local');
  if (existsSync(file)) process.loadEnvFile(file);
}
