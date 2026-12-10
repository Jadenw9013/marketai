/**
 * Apply database migrations (idempotent, serialized by an advisory lock).
 * Production deploys run this once before the new app version takes traffic:
 *   DATABASE_URL=... npm run migrate
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openApp } from '../src/app.js';
import { loadLocalEnv } from './local-env.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadLocalEnv(root);
const app = await openApp({ rootDir: root });
const rows = await app.db.query<{ id: number; name: string; applied_at: string }>('SELECT id, name, applied_at FROM gi.schema_migrations ORDER BY id');
for (const r of rows) console.log(`migration ${r.id} ${r.name} applied ${r.applied_at}`);
console.log(`database: ${app.config.databaseUrl ? 'postgres' : 'embedded (local)'}; ${rows.length} migration(s) applied`);
await app.close();
