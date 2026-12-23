import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { closePool, getPool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface MigrationResult {
  existingTablesBefore: string[];
  applied: string[];
  skipped: string[];
  tablesAfter: string[];
}

function resolveMigrationsDir(): string {
  // Works both from src/db (via tsx) and dist/db (compiled JS) by checking relative paths.
  const localDir = path.resolve(__dirname, 'migrations');
  return localDir;
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export async function listPublicTables(client: pg.Pool | pg.PoolClient): Promise<string[]> {
  const result = await client.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = $1 AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
    ['public'],
  );
  return result.rows.map((row) => row.table_name);
}

export async function runMigrations(
  options: { migrationsDir?: string; pool?: pg.Pool } = {},
): Promise<MigrationResult> {
  const activePool = options.pool ?? getPool();
  if (!activePool) {
    throw new Error('DATABASE_URL is not configured. Add your Supabase URL to .env first.');
  }

  const migrationsDir = options.migrationsDir ?? resolveMigrationsDir();
  const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

  const existingTablesBefore = await listPublicTables(activePool);

  // Ensure the internal migration ledger table exists (non-destructive).
  await activePool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version     TEXT PRIMARY KEY,
      filename    TEXT NOT NULL,
      checksum    TEXT NOT NULL,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRows = await activePool.query<{
    version: string;
    filename: string;
    checksum: string;
  }>('SELECT version, filename, checksum FROM schema_migrations ORDER BY version');
  const appliedMap = new Map(appliedRows.rows.map((row) => [row.version, row]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of files) {
    const version = filename.split('_')[0] ?? filename;
    const sql = await fs.readFile(path.join(migrationsDir, filename), 'utf8');
    const checksum = sha256(sql);
    const existing = appliedMap.get(version);

    if (existing) {
      if (existing.checksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${filename} (version ${version}). ` +
            'Never edit an already-applied migration; create a new numbered migration instead.',
        );
      }
      skipped.push(filename);
      continue;
    }

    const client = await activePool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
        [version, filename, checksum],
      );
      await client.query('COMMIT');
      applied.push(filename);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  const tablesAfter = await listPublicTables(activePool);
  return { existingTablesBefore, applied, skipped, tablesAfter };
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  runMigrations()
    .then((result) => {
      console.log('Existing tables before migration:', result.existingTablesBefore);
      console.log('Migrations applied:', result.applied);
      console.log('Migrations skipped (already applied):', result.skipped);
      console.log('Public tables after migration:', result.tablesAfter);
    })
    .catch((error: unknown) => {
      console.error('Migration failed:', error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
