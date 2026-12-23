import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSeed } from '../apps/api/src/db/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(repoRoot, '.env') });

const REQUIRED_TABLES = [
  'addresses',
  'agent_conversations',
  'audit_logs',
  'cart_constraints',
  'cart_items',
  'carts',
  'dishes',
  'order_confirmations',
  'order_events',
  'order_items',
  'orders',
  'restaurants',
  'users',
];

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());

async function expectPgError(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  let thrown: unknown;
  try {
    await fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `Expected PostgreSQL error ${expectedCode}`).toBeDefined();
  expect((thrown as { code?: string }).code).toBe(expectedCode);
}

describe('schema file consistency', () => {
  it('keeps schema.sql identical to migrations/001_initial_schema.sql', async () => {
    const schemaSql = await fs.readFile(
      path.join(repoRoot, 'apps/api/src/db/schema.sql'),
      'utf8',
    );
    const migrationSql = await fs.readFile(
      path.join(repoRoot, 'apps/api/src/db/migrations/001_initial_schema.sql'),
      'utf8',
    );
    expect(schemaSql).toBe(migrationSql);
  });
});

describe.skipIf(!hasDatabaseUrl)('PostgreSQL schema & constraint integrity (Supabase)', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'false' ? undefined : { rejectUnauthorized: false },
      max: 4,
      connectionTimeoutMillis: 8_000,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  async function withRolledBackTx(fn: (client: pg.PoolClient) => Promise<void>): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await fn(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  async function expectSavepointError(
    client: pg.PoolClient,
    sql: string,
    params: unknown[],
    expectedCode: string,
  ): Promise<void> {
    const sp = `sp_${crypto.randomBytes(6).toString('hex')}`;
    await client.query(`SAVEPOINT ${sp}`);
    await expectPgError(async () => {
      await client.query(sql, params);
    }, expectedCode);
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    await client.query(`RELEASE SAVEPOINT ${sp}`);
  }

  it('creates all 13 required domain tables and allergen GIN indexes', async () => {
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
    );
    const names = tablesRes.rows.map((r) => r.table_name);
    for (const required of REQUIRED_TABLES) {
      expect(names).toContain(required);
    }

    const ginRes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%USING gin%'`,
    );
    const ginNames = ginRes.rows.map((r) => r.indexname);
    expect(ginNames).toContain('idx_dishes_allergens');
    expect(ginNames).toContain('idx_users_allergens');
    expect(ginNames).toContain('idx_cart_constraints_allergens');
  });

  it('accepts duplicate dish names and spice_level = 0, rejects invalid FKs and CHECKs', async () => {
    await withRolledBackTx(async (client) => {
      const testRestId = 'R999';
      await client.query(
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
         VALUES ($1, 'Test Kitchen', 'Bengaluru', 'South Indian', 'Test desc', 12.97, 77.59, 4.5, '10:00-22:00', true, 2)`,
        [testRestId],
      );

      // Duplicate dish names in same restaurant + spice_level = 0 must succeed.
      await client.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES
           ('D9991', $1, 'Duplicate Idli', 'veg', true, 0, '{}', 100, 10, 4.2),
           ('D9992', $1, 'Duplicate Idli', 'veg', true, 0, '{dairy}', 120, 12, 4.3)`,
        [testRestId],
      );

      // Invalid foreign key on dishes.restaurant_id -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ('D9993', 'R998', 'Orphan Dish', 'veg', false, 2, '{}', 100, 10, 4.0)`,
        [],
        '23503',
      );

      // Invalid veg_type -> 23514.
      await expectSavepointError(
        client,
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ('D9994', $1, 'Bad Diet', 'vegan', false, 2, '{}', 100, 10, 4.0)`,
        [testRestId],
        '23514',
      );

      // jain_friendly = true with nonveg -> 23514.
      await expectSavepointError(
        client,
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ('D9995', $1, 'Impossible Jain', 'nonveg', true, 2, '{}', 150, 15, 4.0)`,
        [testRestId],
        '23514',
      );

      // spice_level = 6 (above max 5) -> 23514.
      await expectSavepointError(
        client,
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ('D9996', $1, 'Too Spicy', 'veg', false, 6, '{}', 100, 10, 4.0)`,
        [testRestId],
        '23514',
      );
    });
  });

  it('rejects invalid user diet, cart diet override, and order status values', async () => {
    await withRolledBackTx(async (client) => {
      // Invalid diet on users -> 23514.
      await expectSavepointError(
        client,
        `INSERT INTO users (email, password_hash, full_name, diet)
         VALUES ('baddiet@test.local', 'hash', 'Bad Diet', 'keto')`,
        [],
        '23514',
      );

      const userRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, full_name, diet)
         VALUES ($1, 'hash', 'Diet Tester', 'eggetarian') RETURNING id`,
        [`diet-${crypto.randomUUID()}@test.local`],
      );
      const userId = userRes.rows[0]!.id;

      const cartRes = await client.query<{ id: string }>(
        `INSERT INTO carts (user_id, restaurant_id) VALUES ($1, 'R001') RETURNING id`,
        [userId],
      );
      const cartId = cartRes.rows[0]!.id;

      await expectSavepointError(
        client,
        `INSERT INTO cart_constraints (cart_id, diet_override) VALUES ($1, 'paleo')`,
        [cartId],
        '23514',
      );

      // Invalid order status -> 23514.
      const addrRes = await client.query<{ id: string }>(
        `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
         VALUES ($1, 'Home', '1 Main Rd', 'Bengaluru', 12.97, 77.59, true) RETURNING id`,
        [userId],
      );
      const confRes = await client.query<{ id: string }>(
        `INSERT INTO order_confirmations (
           user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
           subtotal, delivery_fee, tax, total, eta_minutes, requires_high_value_confirm,
           confirmation_stage, status, expires_at
         ) VALUES (
           $1, $2, '{"city":"Bengaluru"}'::jsonb, 'R001', '{}'::jsonb, 'hash1',
           200, 30, 10, 240, 25, false, 'STANDARD', 'READY', NOW() + interval '5 minutes'
         ) RETURNING id`,
        [userId, addrRes.rows[0]!.id],
      );

      await expectSavepointError(
        client,
        `INSERT INTO orders (
           id, user_id, restaurant_id, address_snapshot, status,
           subtotal, delivery_fee, tax, total, eta_minutes, confirmation_id
         ) VALUES (
           'ORD-BAD-1', $1, 'R001', '{}'::jsonb, 'CONFIRMED',
           200, 30, 10, 240, 25, $2
         )`,
        [userId, confRes.rows[0]!.id],
        '23514',
      );
    });
  });

  it('enforces composite FK ownership across addresses, confirmations, orders, and pending_challenge_id', async () => {
    await withRolledBackTx(async (client) => {
      const userARes = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, full_name, diet)
         VALUES ($1, 'hash', 'User A', 'veg') RETURNING id`,
        [`usera-${crypto.randomUUID()}@test.local`],
      );
      const userBRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, full_name, diet)
         VALUES ($1, 'hash', 'User B', 'nonveg') RETURNING id`,
        [`userb-${crypto.randomUUID()}@test.local`],
      );
      const userA = userARes.rows[0]!.id;
      const userB = userBRes.rows[0]!.id;

      const addrARes = await client.query<{ id: string }>(
        `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
         VALUES ($1, 'Home', 'A Street', 'Bengaluru', 12.97, 77.59, true) RETURNING id`,
        [userA],
      );
      const addrBRes = await client.query<{ id: string }>(
        `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
         VALUES ($1, 'Home', 'B Street', 'Bengaluru', 12.97, 77.59, true) RETURNING id`,
        [userB],
      );
      const addrA = addrARes.rows[0]!.id;
      const addrB = addrBRes.rows[0]!.id;

      // User B cannot create an order_confirmation using User A's address_id -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO order_confirmations (
           user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
           subtotal, delivery_fee, tax, total, eta_minutes, requires_high_value_confirm,
           confirmation_stage, status, expires_at
         ) VALUES (
           $1, $2, '{}'::jsonb, 'R001', '{}'::jsonb, 'hash-x',
           200, 30, 10, 240, 25, false, 'STANDARD', 'READY', NOW() + interval '5 minutes'
         )`,
        [userB, addrA],
        '23503',
      );

      // Stage-1 HIGH_VALUE_CHALLENGE row cannot be marked READY -> 23514.
      const challengeId = crypto.randomUUID();
      await expectSavepointError(
        client,
        `INSERT INTO order_confirmations (
           user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
           subtotal, delivery_fee, tax, total, eta_minutes, requires_high_value_confirm,
           confirmation_stage, status, high_value_challenge_id, expires_at
         ) VALUES (
           $1, $2, '{}'::jsonb, 'R001', '{}'::jsonb, 'hash-hv',
           2200, 40, 110, 2350, 30, true, 'HIGH_VALUE_CHALLENGE', 'READY', $3, NOW() + interval '5 minutes'
         )`,
        [userA, addrA, challengeId],
        '23514',
      );

      // Valid stage-1 HIGH_VALUE_CHALLENGE row for User A.
      const confARes = await client.query<{ id: string }>(
        `INSERT INTO order_confirmations (
           user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
           subtotal, delivery_fee, tax, total, eta_minutes, requires_high_value_confirm,
           confirmation_stage, status, high_value_challenge_id, high_value_challenge_expires_at, expires_at
         ) VALUES (
           $1, $2, '{}'::jsonb, 'R001', '{}'::jsonb, 'hash-hv',
           2200, 40, 110, 2350, 30, true, 'HIGH_VALUE_CHALLENGE', 'AWAITING_HIGH_VALUE_CONFIRM',
           $3, NOW() + interval '5 minutes', NOW() + interval '5 minutes'
         ) RETURNING id`,
        [userA, addrA, challengeId],
      );
      const confA = confARes.rows[0]!.id;

      // User B cannot link parent_confirmation_id to User A's confirmation -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO order_confirmations (
           user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
           subtotal, delivery_fee, tax, total, eta_minutes, requires_high_value_confirm,
           confirmation_stage, status, parent_confirmation_id, expires_at
         ) VALUES (
           $1, $2, '{}'::jsonb, 'R001', '{}'::jsonb, 'hash-hv2',
           2200, 40, 110, 2350, 30, true, 'HIGH_VALUE_FINAL', 'READY', $3, NOW() + interval '5 minutes'
         )`,
        [userB, addrB, confA],
        '23503',
      );

      // User B cannot create an order consuming User A's confirmation_id -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO orders (
           id, user_id, restaurant_id, address_snapshot, status,
           subtotal, delivery_fee, tax, total, eta_minutes, confirmation_id
         ) VALUES (
           'ORD-CROSS-1', $1, 'R001', '{}'::jsonb, 'PLACED',
           2200, 40, 110, 2350, 30, $2
         )`,
        [userB, confA],
        '23503',
      );

      // User B's agent_conversations cannot reference User A's pending_confirmation_id -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO agent_conversations (user_id, state, pending_confirmation_id)
         VALUES ($1, 'AWAITING_HIGH_VALUE_CONFIRM', $2)`,
        [userB, confA],
        '23503',
      );

      // User B's agent_conversations cannot reference User A's pending_challenge_id -> 23503.
      await expectSavepointError(
        client,
        `INSERT INTO agent_conversations (user_id, state, pending_challenge_id)
         VALUES ($1, 'AWAITING_HIGH_VALUE_CONFIRM', $2)`,
        [userB, challengeId],
        '23503',
      );

      // User A's own agent_conversations referencing own confirmation + challenge MUST succeed.
      const convRes = await client.query<{ id: string }>(
        `INSERT INTO agent_conversations (
           user_id, state, pending_confirmation_id, pending_challenge_id, pending_total, pending_cart_hash, prompted_at
         ) VALUES (
           $1, 'AWAITING_HIGH_VALUE_CONFIRM', $2, $3, 2350, 'hash-hv', NOW()
         ) RETURNING id`,
        [userA, confA, challengeId],
      );
      expect(convRes.rows[0]?.id).toBeDefined();
    });
  });

  it('keeps seeding idempotent with exact 120 restaurants and 3000 dishes', async () => {
    const result = await runSeed({ pool });
    expect(result.restaurantsProcessed).toBe(120);
    expect(result.dishesProcessed).toBe(3000);
    expect(result.restaurantCountInDb).toBe(120);
    expect(result.dishCountInDb).toBe(3000);
  });
});
