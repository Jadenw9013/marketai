import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GiError } from '../domain/errors.js';

/**
 * Minimal database interface shared by node-postgres (hosted Postgres, e.g.
 * Supabase) and PGlite (embedded Postgres for tests and local use). Every
 * query is parameterized; SQL text is never built from user or model input.
 *
 * Transactions are ambient: inside `tx(fn)`, every `query` issued by code in
 * that async context runs on the transaction's connection (AsyncLocalStorage),
 * so repository methods do not need a transaction handle. Nested `tx` calls
 * become savepoints of the outer transaction.
 */
export interface Db {
  readonly kind: 'pg' | 'pglite';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Run a multi-statement script (migrations only). */
  exec(sql: string): Promise<void>;
  inTransaction(): boolean;
  close(): Promise<void>;
}

interface Conn {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface TxState {
  conn: Conn;
  depth: number;
}

/** Translate driver errors into stable application errors. Never leaks SQL or parameters. */
export function mapDbError(err: unknown): unknown {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code: unknown }).code);
    if (code === '55P03' || code === '40P01' || code === '40001') {
      return new GiError('BUSY', 'Another operation is changing this assessment. Nothing was changed; retry in a moment.');
    }
    if (code === '23001') {
      return new GiError('IMMUTABLE', (err as { message?: string }).message ?? 'Record is immutable.');
    }
  }
  return err;
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.tail;
    this.tail = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

abstract class BaseDb implements Db {
  abstract readonly kind: 'pg' | 'pglite';
  protected readonly als = new AsyncLocalStorage<TxState>();

  inTransaction(): boolean {
    return this.als.getStore() !== undefined;
  }

  protected abstract rootQuery(sql: string, params: unknown[]): Promise<unknown[]>;
  protected abstract withRootTx<T>(fn: (conn: Conn) => Promise<T>): Promise<T>;
  abstract exec(sql: string): Promise<void>;
  abstract close(): Promise<void>;

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const state = this.als.getStore();
    try {
      if (state) return (await state.conn.query(sql, params)).rows as T[];
      return (await this.rootQuery(sql, params)) as T[];
    } catch (err) {
      throw mapDbError(err);
    }
  }

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.als.getStore();
    if (state) {
      const name = `sp_${state.depth + 1}`;
      await state.conn.query(`SAVEPOINT ${name}`);
      try {
        const out = await this.als.run({ conn: state.conn, depth: state.depth + 1 }, fn);
        await state.conn.query(`RELEASE SAVEPOINT ${name}`);
        return out;
      } catch (err) {
        await state.conn.query(`ROLLBACK TO SAVEPOINT ${name}`);
        throw err;
      }
    }
    try {
      return await this.withRootTx((conn) => this.als.run({ conn, depth: 0 }, fn));
    } catch (err) {
      throw mapDbError(err);
    }
  }
}

// ------------------------------------------------------------------ node-postgres

export class PgDb extends BaseDb {
  readonly kind = 'pg' as const;
  private pool: import('pg').Pool;

  constructor(
    pool: import('pg').Pool,
    private readonly lockTimeoutMs = 15_000,
  ) {
    super();
    this.pool = pool;
  }

  static async connect(connectionString: string, opts: { max?: number; lockTimeoutMs?: number; caCert?: string | null } = {}): Promise<PgDb> {
    const pg = await import('pg');
    const Pool = pg.default?.Pool ?? (pg as unknown as { Pool: typeof import('pg').Pool }).Pool;
    const pool = new Pool({
      connectionString,
      max: opts.max ?? 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'growth-intelligence',
      // TLS with certificate verification. A provider CA (e.g. Supabase's) can be supplied as PEM.
      ...(opts.caCert ? { ssl: { ca: opts.caCert, rejectUnauthorized: true } } : {}),
    } as import('pg').PoolConfig);
    pool.on('error', () => {
      /* idle client errors are surfaced on the next query */
    });
    return new PgDb(pool, Math.max(100, Math.floor(opts.lockTimeoutMs ?? 15_000)));
  }

  protected async rootQuery(sql: string, params: unknown[]): Promise<unknown[]> {
    return (await this.pool.query(sql, params)).rows;
  }

  protected async withRootTx<T>(fn: (conn: Conn) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Per-transaction guards (pooler-safe): a stuck lock or statement cannot hold a request forever.
      await client.query(`SET LOCAL lock_timeout = '${this.lockTimeoutMs}ms'`);
      await client.query("SET LOCAL statement_timeout = '60s'");
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async exec(sql: string): Promise<void> {
    const state = this.als.getStore();
    if (state) await state.conn.query(sql);
    else await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

// ------------------------------------------------------------------ PGlite

/**
 * Embedded Postgres (WebAssembly) with a single connection. A process-wide
 * mutex serializes top-level queries and transactions so concurrent requests
 * never interleave statements inside another request's transaction.
 */
export class PgliteDb extends BaseDb {
  readonly kind = 'pglite' as const;
  private readonly mutex = new AsyncMutex();

  private constructor(private readonly lite: import('@electric-sql/pglite').PGlite) {
    super();
  }

  static async open(dataDir?: string): Promise<PgliteDb> {
    const { PGlite } = await import('@electric-sql/pglite');
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    const lite = dataDir ? new PGlite(dataDir) : new PGlite();
    await lite.waitReady;
    return new PgliteDb(lite);
  }

  protected rootQuery(sql: string, params: unknown[]): Promise<unknown[]> {
    return this.mutex.run(async () => (await this.lite.query(sql, params)).rows);
  }

  protected withRootTx<T>(fn: (conn: Conn) => Promise<T>): Promise<T> {
    return this.mutex.run(async () => {
      const conn: Conn = { query: (s, p) => this.lite.query(s, p ?? []) };
      await this.lite.query('BEGIN');
      try {
        const out = await fn(conn);
        await this.lite.query('COMMIT');
        return out;
      } catch (err) {
        await this.lite.query('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }

  async exec(sql: string): Promise<void> {
    if (this.als.getStore()) await this.lite.exec(sql);
    else await this.mutex.run(async () => void (await this.lite.exec(sql)));
  }

  async close(): Promise<void> {
    await this.lite.close();
  }
}

// ------------------------------------------------------------------ migrations

export const MIGRATIONS_DIR = join(process.cwd(), 'db', 'migrations');

export function loadMigrations(dir = MIGRATIONS_DIR): { id: number; name: string; sql: string }[] {
  return readdirSync(/*turbopackIgnore: true*/ dir)
    .filter((f) => /^\d{4}_[a-z0-9_-]+\.sql$/.test(f))
    .sort()
    .map((f) => ({ id: Number(f.slice(0, 4)), name: f.replace(/\.sql$/, ''), sql: readFileSync(join(/*turbopackIgnore: true*/ dir, f), 'utf8') }));
}

/**
 * Apply pending migrations in order, each in its own transaction, under a
 * transaction-scoped advisory lock so two deploys cannot migrate concurrently.
 */
export async function migrate(db: Db, opts: { dir?: string; now?: () => Date } = {}): Promise<number[]> {
  const now = opts.now ?? (() => new Date());
  const applied: number[] = [];
  await db.exec('CREATE SCHEMA IF NOT EXISTS gi; CREATE TABLE IF NOT EXISTS gi.schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
  for (const m of loadMigrations(opts.dir)) {
    await db.tx(async () => {
      await db.query('SELECT pg_advisory_xact_lock(724150001)');
      const done = await db.query<{ id: number }>('SELECT id FROM gi.schema_migrations WHERE id = $1', [m.id]);
      if (done.length > 0) return;
      await db.exec(m.sql);
      await db.query('INSERT INTO gi.schema_migrations (id, name, applied_at) VALUES ($1, $2, $3)', [m.id, m.name, now().toISOString()]);
      applied.push(m.id);
    });
  }
  return applied;
}

/** Open the configured database: DATABASE_URL (Postgres) or an embedded PGlite directory. */
export async function openDb(opts: { databaseUrl?: string | null; pgliteDir?: string | null; caCert?: string | null; lockTimeoutMs?: number }): Promise<Db> {
  if (opts.databaseUrl) return PgDb.connect(opts.databaseUrl, { caCert: opts.caCert ?? null, lockTimeoutMs: opts.lockTimeoutMs });
  return PgliteDb.open(opts.pgliteDir ?? undefined);
}
