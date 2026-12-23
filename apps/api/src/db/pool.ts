import pg from 'pg';
import { env } from '../config/env.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;

/**
 * Returns a shared PostgreSQL connection pool configured for Supabase (`DATABASE_URL`).
 * Returns null if DATABASE_URL has not been configured yet (e.g., during Milestone 0 smoke checks).
 */
export function getPool(): pg.Pool | null {
  if (!env.DATABASE_URL) {
    return null;
  }

  if (!pool) {
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      // Supabase requires SSL in hosted environments; toggle via DATABASE_SSL=false for local Postgres.
      ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
  }

  return pool;
}

const TRANSIENT_PG_CODES = new Set(['08000', '08003', '08006', '57P01', '57P02', '57P03']);

export function isTransientConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && TRANSIENT_PG_CODES.has(code)) return true;
  if (
    typeof code === 'string' &&
    ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(code)
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : '';
  return /connection terminated|connection timeout|timeout expired|server closed the connection/i.test(
    msg,
  );
}

/**
 * Executes an idempotent read-only SQL query with bounded retry ONLY on transient
 * connection failures. Never use for non-idempotent INSERT/UPDATE/DELETE writes.
 */
export async function queryReadWithRetry<T extends pg.QueryResultRow>(
  activePool: pg.Pool,
  sql: string,
  values: unknown[],
  maxAttempts = 2,
): Promise<pg.QueryResult<T>> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await activePool.query<T>(sql, values);
    } catch (err) {
      lastErr = err;
      if (!isTransientConnectionError(err) || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  throw lastErr;
}

export type DatabaseHealthStatus = 'connected' | 'not_configured' | 'error';

export async function checkDatabaseHealth(): Promise<{
  status: DatabaseHealthStatus;
  latencyMs?: number;
}> {
  const activePool = getPool();
  if (!activePool) {
    return { status: 'not_configured' };
  }

  const start = Date.now();
  try {
    await activePool.query('SELECT 1');
    return { status: 'connected', latencyMs: Date.now() - start };
  } catch {
    return { status: 'error' };
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
