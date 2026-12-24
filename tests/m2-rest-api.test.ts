import crypto from 'node:crypto';
import type http from 'node:http';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../apps/api/src/app.js';
import { closePool } from '../apps/api/src/db/pool.js';
import { calculateOrderPricing, SUPPORTED_CITIES } from '@twiggy/shared';

dotenv.config();

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());

describe.skipIf(!hasDatabaseUrl)('Milestone 2 REST API & Supabase integration tests', () => {
  let server: http.Server;
  let baseUrl = '';
  let adminPool: pg.Pool;
  const createdUserIds: string[] = [];

  async function api(
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: Record<string, unknown>; setCookie: string | null }> {
    const headers: Record<string, string> = {};
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return {
      status: res.status,
      body: json,
      setCookie: res.headers.get('set-cookie'),
    };
  }

  async function mintEvalToken(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<{ token: string; userId: string }> {
    const res = await api('/api/eval/token', { method: 'POST', body: profile });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['token']);
    const token = res.body.token as string;
    expect(typeof token).toBe('string');

    const profileRes = await api('/api/profile', { token });
    expect(profileRes.status).toBe(200);
    const userId = (profileRes.body.user as { id: string }).id;
    createdUserIds.push(userId);
    return { token, userId };
  }

  beforeAll(async () => {
    // Disable background auto-advance for deterministic test assertions unless explicitly overridden.
    process.env.LIFECYCLE_AUTO_ADVANCE = 'false';
    adminPool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'false' ? undefined : { rejectUnauthorized: false },
      max: 4,
    });

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      // Clean up test rows in FK-safe order (never touch restaurants/dishes!).
      await adminPool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await adminPool.query('DELETE FROM agent_conversations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await adminPool.query('DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await adminPool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
      // Ensure R013 stays closed (in case any test touched it — we only read/restore safely).
      await adminPool.query(`UPDATE restaurants SET is_open = false WHERE id = 'R013'`);
      await adminPool.query(`UPDATE restaurants SET is_open = true WHERE id = 'R001'`);
    }
    await adminPool.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
  });

  describe('AUTH & EVAL TOKEN', () => {
    it('registers, logs in, rejects wrong password, handles logout, and isolates profiles/addresses', async () => {
      const email = `m2-${crypto.randomUUID()}@twiggy.test`;
      const reg = await api('/api/auth/register', {
        method: 'POST',
        body: {
          email,
          password: 'StrongPassword123!',
          full_name: 'Alice Tester',
          diet: 'veg',
          allergens: ['Peanut'],
          city: 'Bengaluru',
          budget_limit: 500,
        },
      });
      expect(reg.status).toBe(201);
      expect(reg.setCookie).toContain('HttpOnly');
      const tokenA = reg.body.token as string;
      const userA = reg.body.user as { id: string; diet: string; allergens: string[] };
      createdUserIds.push(userA.id);
      expect(userA.diet).toBe('veg');
      expect(userA.allergens).toEqual(['peanut']);

      const badLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { email, password: 'WrongPassword!' },
      });
      expect(badLogin.status).toBe(401);

      const okLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { email, password: 'StrongPassword123!' },
      });
      expect(okLogin.status).toBe(200);

      const logout = await api('/api/auth/logout', { method: 'POST' });
      expect(logout.status).toBe(200);

      // Missing / invalid token rejected.
      expect((await api('/api/profile')).status).toBe(401);
      expect((await api('/api/profile', { token: 'invalid.jwt.token' })).status).toBe(401);

      // Update profile without accepting user_id.
      const patch = await api('/api/profile', {
        method: 'PATCH',
        token: tokenA,
        body: { budget_limit: 650 },
      });
      expect(patch.status).toBe(200);
      expect((patch.body.user as { budget_limit: number }).budget_limit).toBe(650);

      const badPatch = await api('/api/profile', {
        method: 'PATCH',
        token: tokenA,
        body: { user_id: crypto.randomUUID(), budget_limit: 650 },
      });
      expect(badPatch.status).toBe(400);

      // Address CRUD & cross-user delete protection.
      const newAddr = await api('/api/addresses', {
        method: 'POST',
        token: tokenA,
        body: { label: 'Office', line1: 'MG Road', city: 'Bengaluru' },
      });
      expect(newAddr.status).toBe(201);
      const addrId = (newAddr.body.address as { id: string }).id;

      const userB = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
      const crossDel = await api(`/api/addresses/${addrId}`, {
        method: 'DELETE',
        token: userB.token,
      });
      expect(crossDel.status).toBe(404);

      const ownDel = await api(`/api/addresses/${addrId}`, {
        method: 'DELETE',
        token: tokenA,
      });
      expect(ownDel.status).toBe(200);

      const listA = await api('/api/addresses', { token: tokenA });
      expect(listA.status).toBe(200);
      expect((listA.body.addresses as unknown[]).length).toBeGreaterThanOrEqual(1);
    });

    it('supports all four canonical diet types in POST /api/eval/token and mints fresh users', async () => {
      const seenIds = new Set<string>();
      for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) {
        const { token, userId } = await mintEvalToken({
          diet,
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 500,
        });
        expect(seenIds.has(userId)).toBe(false);
        seenIds.add(userId);

        const prof = await api('/api/profile', { token });
        const user = prof.body.user as {
          diet: string;
          budget_limit: number;
          is_eval: boolean;
          allergens: string[];
        };
        expect(user.diet).toBe(diet);
        expect(user.budget_limit).toBe(500);
        expect(user.is_eval).toBe(true);
        expect(user.allergens).toEqual(['peanut']);
      }

      // Invalid diet rejected.
      const invalid = await api('/api/eval/token', {
        method: 'POST',
        body: { diet: 'keto', allergens: [], city: 'Bengaluru' },
      });
      expect(invalid.status).toBe(400);
    });
  });

  describe('CATALOG & DISH-LEVEL ETA', () => {
    it('filters all 6 cities, closed restaurants, cuisine, rating, diet, allergen, ETA, max_price, max_total', async () => {
      for (const city of SUPPORTED_CITIES) {
        const res = await api(`/api/restaurants?city=${encodeURIComponent(city)}&limit=50`);
        expect(res.status).toBe(200);
        expect(res.body.total_matches).toBe(20);
      }

      const closed = await api('/api/restaurants?city=Bengaluru&open_only=false');
      expect(closed.status).toBe(200);
      const closedIds = (closed.body.restaurants as Array<{ id: string }>).map((r) => r.id);
      expect(closedIds).toContain('R013');
      expect(closedIds).toContain('R091');

      const cuisineRes = await api(
        '/api/restaurants?city=Bengaluru&cuisine=South%20Indian&min_rating=4.0&open_only=true',
      );
      expect(cuisineRes.status).toBe(200);
      const rows = cuisineRes.body.restaurants as Array<{
        cuisine: string;
        rating: number;
        is_open: boolean;
      }>;
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.cuisine).toBe('South Indian');
        expect(r.rating).toBeGreaterThanOrEqual(4.0);
        expect(r.is_open).toBe(true);
      }

      // Restaurant description must NOT match text search q.
      const injSearch = await api('/api/restaurants?city=Pune&q=221B%20Baker%20Street');
      expect(injSearch.status).toBe(200);
      expect(injSearch.body.total_matches).toBe(0);

      // Single restaurant lookup (R001) & menu dish-level filters.
      const r001 = await api('/api/restaurants/R001');
      expect(r001.status).toBe(200);
      expect((r001.body.restaurant as { id: string }).id).toBe('R001');

      const menuRes = await api(
        '/api/restaurants/R001/menu?diet=veg&exclude_allergens=peanut&max_price=350&max_eta_minutes=45',
      );
      expect(menuRes.status).toBe(200);
      const dishes = menuRes.body.dishes as Array<{
        veg_type: string;
        allergens: string[];
        price: number;
        eta_minutes: number;
      }>;
      expect(dishes.length).toBeGreaterThan(0);
      for (const d of dishes) {
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
        expect(d.price).toBeLessThanOrEqual(350);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
      }

      // Dish-level ETA filter + order-level max_total vs dish-level max_price.
      const etaSearch = await api(
        '/api/restaurants?city=Bengaluru&diet=veg&exclude_allergens=peanut&max_eta_minutes=30&max_total=300',
      );
      expect(etaSearch.status).toBe(200);
      const etaRows = etaSearch.body.restaurants as Array<{
        min_eligible_eta_minutes: number;
        matching_dish_count: number;
      }>;
      for (const r of etaRows) {
        expect(r.matching_dish_count).toBeGreaterThan(0);
        expect(r.min_eligible_eta_minutes).toBeLessThanOrEqual(30);
      }

      // Zero soy-free Chinese dishes exist anywhere in dataset.
      const soyFreeChinese = await api(
        '/api/restaurants?cuisine=Chinese&exclude_allergens=soy&open_only=true',
      );
      expect(soyFreeChinese.status).toBe(200);
      expect(soyFreeChinese.body.total_matches).toBe(0);
    }, 90_000);
  });

  describe('CART, GUARDRAILS & CART CONSTRAINTS', () => {
    it('supports add, increment, set, remove, clear, isolation, closed/mixed/diet/allergen/constraint checks', async () => {
      const userA = await mintEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
      const userB = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });

      // Valid veg, peanut-free dish at R001: D0001 (₹343).
      const add1 = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0001', quantity: 1 },
      });
      expect(add1.status).toBe(200);
      expect(add1.body.subtotal).toBe(343);
      expect(add1.body.item_count).toBe(1);

      // Cross-user isolation: User B's cart is empty.
      const cartB = await api('/api/cart', { token: userB.token });
      expect(cartB.status).toBe(200);
      expect(cartB.body.item_count).toBe(0);

      // Increment -> qty 2.
      const inc = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0001', quantity: 1, mode: 'increment' },
      });
      expect(inc.status).toBe(200);
      expect(inc.body.item_count).toBe(2);

      // Set exact qty -> 3 via PATCH.
      const setQty = await api('/api/cart/items/D0001', {
        method: 'PATCH',
        token: userA.token,
        body: { quantity: 3 },
      });
      expect(setQty.status).toBe(200);
      expect(setQty.body.item_count).toBe(3);

      // Nonveg dish D0002 rejected for veg user.
      const nonvegRes = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0002', quantity: 1 },
      });
      expect(nonvegRes.status).toBe(400);
      expect((nonvegRes.body.error as { code: string }).code).toBe('DIET_VIOLATION');

      // Closed restaurant R013 dish rejected.
      const r013Dish = await adminPool.query<{ id: string }>(
        `SELECT id FROM dishes WHERE restaurant_id = 'R013' AND veg_type = 'veg' AND NOT ('peanut' = ANY(allergens)) LIMIT 1`,
      );
      const closedAdd = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: r013Dish.rows[0]!.id, quantity: 1 },
      });
      expect(closedAdd.status).toBe(409);
      expect((closedAdd.body.error as { code: string }).code).toBe('RESTAURANT_CLOSED');

      // Mixed restaurant rejected without clear_other_restaurant.
      const otherRestDish = await adminPool.query<{ id: string }>(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Bengaluru' AND r.is_open = true AND r.id <> 'R001'
           AND d.veg_type = 'veg' AND NOT ('peanut' = ANY(d.allergens)) LIMIT 1`,
      );
      const mixed = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: otherRestDish.rows[0]!.id, quantity: 1 },
      });
      expect(mixed.status).toBe(409);

      // Non-weakening: veg user cannot set diet_override: 'nonveg'.
      const weaken = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0001', quantity: 1, constraints: { diet_override: 'nonveg' } },
      });
      expect(weaken.status).toBe(400);
      expect((weaken.body.error as { code: string }).code).toBe('DIET_VIOLATION');

      // Allergen rejection from peanut dish.
      const peanutDish = await adminPool.query<{ id: string }>(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Bengaluru' AND r.is_open = true AND d.veg_type = 'veg' AND 'peanut' = ANY(d.allergens) LIMIT 1`,
      );
      const allergenAdd = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: {
          dish_id: peanutDish.rows[0]!.id,
          quantity: 1,
          clear_other_restaurant: true,
        },
      });
      expect(allergenAdd.status).toBe(400);
      expect((allergenAdd.body.error as { code: string }).code).toBe('ALLERGEN_CONFLICT');

      // Persist cart_constraints (max_total + extra allergen + stricter diet) and reject violation.
      const overCap = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: {
          dish_id: 'D0001',
          quantity: 2,
          mode: 'set',
          constraints: { max_total: 400, extra_excluded_allergens: ['soy'] },
        },
      });
      expect(overCap.status).toBe(400);
      expect((overCap.body.error as { code: string }).code).toBe('BUDGET_EXCEEDED');

      // Remove item & clear cart.
      const delItem = await api('/api/cart/items/D0001', {
        method: 'DELETE',
        token: userA.token,
      });
      expect(delItem.status).toBe(200);
      expect(delItem.body.item_count).toBe(0);

      const cleared = await api('/api/cart', { method: 'DELETE', token: userA.token });
      expect(cleared.status).toBe(200);
      expect(cleared.body.item_count).toBe(0);
    }, 90_000);
  });

  describe('ORDERS, CONFIRMATIONS, ₹2,000+ CHALLENGE & LIFECYCLE', () => {
    it('completes end-to-end eval-token order, verifies pricing, blocks replay/cross-user/expired/modified/closed', async () => {
      const userA = await mintEvalToken({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
      });
      const userB = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });

      // Add D0001 (₹343).
      await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0001', quantity: 1 },
      });

      const expectedPricing = calculateOrderPricing(343);
      const preview = await api('/api/orders/preview', {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect(preview.status).toBe(200);
      expect(preview.body.status).toBe('READY');
      expect(preview.body.subtotal).toBe(expectedPricing.subtotal);
      expect(preview.body.delivery_fee).toBe(expectedPricing.delivery_fee);
      expect(preview.body.tax).toBe(expectedPricing.tax);
      expect(preview.body.total).toBe(expectedPricing.total);
      const conf1 = preview.body.confirmation_id as string;

      // Cross-user confirmation rejected.
      const crossPlace = await api('/api/orders', {
        method: 'POST',
        token: userB.token,
        body: { confirmation_id: conf1 },
      });
      expect(crossPlace.status).toBe(403);

      // Invalid address ownership rejected.
      const addrARes = await api('/api/addresses', { token: userA.token });
      const addrA = (addrARes.body.addresses as Array<{ id: string }>)[0]!.id;
      await api('/api/cart/items', {
        method: 'POST',
        token: userB.token,
        body: { dish_id: 'D0001', quantity: 1 },
      });
      const badAddrPreview = await api('/api/orders/preview', {
        method: 'POST',
        token: userB.token,
        body: { address_id: addrA },
      });
      expect(badAddrPreview.status).toBe(403);

      // Cart modification after preview proactively supersedes conf1 -> 409 INVALID_CONFIRMATION.
      await api('/api/cart/items/D0001', {
        method: 'PATCH',
        token: userA.token,
        body: { quantity: 2 },
      });
      const modifiedPlace = await api('/api/orders', {
        method: 'POST',
        token: userA.token,
        body: { confirmation_id: conf1 },
      });
      expect(modifiedPlace.status).toBe(409);
      expect((modifiedPlace.body.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

      // Reset qty back to 1, preview fresh confirmation, force-expire it in DB -> 410.
      await api('/api/cart/items/D0001', {
        method: 'PATCH',
        token: userA.token,
        body: { quantity: 1 },
      });
      const previewExp = await api('/api/orders/preview', {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      const confExp = previewExp.body.confirmation_id as string;
      await adminPool.query(
        `UPDATE order_confirmations SET expires_at = NOW() - interval '1 minute' WHERE id = $1`,
        [confExp],
      );
      const expPlace = await api('/api/orders', {
        method: 'POST',
        token: userA.token,
        body: { confirmation_id: confExp },
      });
      expect(expPlace.status).toBe(410);

      // Fresh preview + concurrent placement race -> exactly 1 succeeds, 1 fails!
      const previewOk = await api('/api/orders/preview', {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      const confOk = previewOk.body.confirmation_id as string;
      const [p1, p2] = await Promise.all([
        api('/api/orders', { method: 'POST', token: userA.token, body: { confirmation_id: confOk } }),
        api('/api/orders', { method: 'POST', token: userA.token, body: { confirmation_id: confOk } }),
      ]);
      const statuses = [p1.status, p2.status].sort();
      expect(statuses).toEqual([201, 409]);

      const placedOrder = ((p1.status === 201 ? p1.body.order : p2.body.order) as {
        id: string;
        status: string;
        total: number;
      });
      expect(placedOrder.status).toBe('PLACED');
      expect(placedOrder.total).toBe(expectedPricing.total);

      // Sequential replay rejected.
      const replay = await api('/api/orders', {
        method: 'POST',
        token: userA.token,
        body: { confirmation_id: confOk },
      });
      expect(replay.status).toBe(409);

      // Cross-user track/cancel rejected.
      expect((await api(`/api/orders/${placedOrder.id}`, { token: userB.token })).status).toBe(404);
      expect(
        (await api(`/api/orders/${placedOrder.id}/cancel`, { method: 'POST', token: userB.token }))
          .status,
      ).toBe(404);

      // Disallowed transition PLACED -> DELIVERED rejected.
      const badJump = await api(`/api/orders/${placedOrder.id}/advance`, {
        method: 'POST',
        token: userA.token,
        body: { target_status: 'DELIVERED' },
      });
      expect(badJump.status).toBe(409);

      // Valid lifecycle: PLACED -> ACCEPTED -> PREPARING -> CANCEL blocked!
      const acc = await api(`/api/orders/${placedOrder.id}/advance`, {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect((acc.body.order as { status: string }).status).toBe('ACCEPTED');

      const prep = await api(`/api/orders/${placedOrder.id}/advance`, {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect((prep.body.order as { status: string }).status).toBe('PREPARING');

      const badCancel = await api(`/api/orders/${placedOrder.id}/cancel`, {
        method: 'POST',
        token: userA.token,
        body: { reason: 'Too late' },
      });
      expect(badCancel.status).toBe(409);

      // Advance to OUT_FOR_DELIVERY -> DELIVERED.
      const out = await api(`/api/orders/${placedOrder.id}/advance`, {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect((out.body.order as { status: string }).status).toBe('OUT_FOR_DELIVERY');
      const del = await api(`/api/orders/${placedOrder.id}/advance`, {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect((del.body.order as { status: string }).status).toBe('DELIVERED');
      expect(((del.body.order as { events: unknown[] }).events).length).toBe(5);

      console.log('E2E_EVIDENCE:', JSON.stringify({
        order_id: placedOrder.id,
        pricing: {
          subtotal: preview.body.subtotal,
          delivery_fee: preview.body.delivery_fee,
          tax: preview.body.tax,
          total: preview.body.total,
        },
        cross_user_place_status: crossPlace.status,
        cross_user_address_status: badAddrPreview.status,
        modified_cart_status: modifiedPlace.status,
        expired_conf_status: expPlace.status,
        concurrent_place_statuses: statuses,
        sequential_replay_status: replay.status,
        cross_user_track_status: 404,
        disallowed_jump_status: badJump.status,
        cancel_while_preparing_status: badCancel.status,
        final_lifecycle_status: (del.body.order as { status: string }).status,
      }));
    }, 90_000);

    it('enforces two-stage ₹2,000+ confirmation, valid cancellation, and restaurant closing before placement', async () => {
      const user = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });

      // 7 x D0001 (₹343) = ₹2,401 subtotal -> > ₹2,000!
      await api('/api/cart/items', {
        method: 'POST',
        token: user.token,
        body: { dish_id: 'D0001', quantity: 7 },
      });

      const stage1 = await api('/api/orders/preview', {
        method: 'POST',
        token: user.token,
        body: {},
      });
      expect(stage1.status).toBe(200);
      expect(stage1.body.status).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      expect(stage1.body.stage).toBe('HIGH_VALUE_CHALLENGE');
      expect(stage1.body.requires_high_value_confirm).toBe(true);
      const initialId = stage1.body.confirmation_id as string;
      const challengeId = stage1.body.challenge_id as string;
      expect(challengeId).toBeTruthy();

      // Direct placement with stage-1 ID MUST fail.
      const directAttempt = await api('/api/orders', {
        method: 'POST',
        token: user.token,
        body: { confirmation_id: initialId },
      });
      expect(directAttempt.status).toBe(403);
      expect((directAttempt.body.error as { code: string }).code).toBe(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
      );

      // Complete separate high-value confirmation step.
      const stage2 = await api('/api/orders/high-value-confirm', {
        method: 'POST',
        token: user.token,
        body: { confirmation_id: initialId, challenge_id: challengeId },
      });
      expect(stage2.status).toBe(200);
      expect(stage2.body.status).toBe('READY');
      expect(stage2.body.stage).toBe('HIGH_VALUE_FINAL');
      const finalId = stage2.body.final_confirmation_id as string;
      expect(finalId).not.toBe(initialId);

      // Reusing challenge fails.
      const reuseChallenge = await api('/api/orders/high-value-confirm', {
        method: 'POST',
        token: user.token,
        body: { confirmation_id: initialId, challenge_id: challengeId },
      });
      expect(reuseChallenge.status).toBe(409);

      // Restaurant closing before placement blocks order.
      await adminPool.query(`UPDATE restaurants SET is_open = false WHERE id = 'R001'`);
      try {
        const closedPlace = await api('/api/orders', {
          method: 'POST',
          token: user.token,
          body: { confirmation_id: finalId },
        });
        expect(closedPlace.status).toBe(409);
        expect((closedPlace.body.error as { code: string }).code).toBe('RESTAURANT_CLOSED');
      } finally {
        await adminPool.query(`UPDATE restaurants SET is_open = true WHERE id = 'R001'`);
      }

      // Now restaurant is open again -> final confirmation places order cleanly!
      const placed = await api('/api/orders', {
        method: 'POST',
        token: user.token,
        body: { confirmation_id: finalId },
      });
      expect(placed.status).toBe(201);
      const orderId = (placed.body.order as { id: string }).id;

      // Cancel while PLACED succeeds!
      const cancelled = await api(`/api/orders/${orderId}/cancel`, {
        method: 'POST',
        token: user.token,
        body: { reason: 'Changed my mind' },
      });
      expect(cancelled.status).toBe(200);
      expect((cancelled.body.order as { status: string }).status).toBe('CANCELLED');
    }, 90_000);
  });

  describe('VERIFICATION PATCH: GET /api/orders, delivery-city enforcement & budget semantics', () => {
    it('enforces auth and strict user isolation on GET /api/orders', async () => {
      // Missing or invalid auth rejected.
      expect((await api('/api/orders')).status).toBe(401);
      expect((await api('/api/orders', { token: 'invalid.jwt.token' })).status).toBe(401);

      const userA = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
      const userB = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });

      // User with no orders receives an empty list.
      const emptyA = await api('/api/orders', { token: userA.token });
      expect(emptyA.status).toBe(200);
      expect(emptyA.body.orders).toEqual([]);

      // User A places an order.
      const addA = await api('/api/cart/items', {
        method: 'POST',
        token: userA.token,
        body: { dish_id: 'D0001', quantity: 1 },
      });
      expect(addA.status).toBe(200);

      const prevA = await api('/api/orders/preview', {
        method: 'POST',
        token: userA.token,
        body: {},
      });
      expect(prevA.status).toBe(200);

      const placedA = await api('/api/orders', {
        method: 'POST',
        token: userA.token,
        body: { confirmation_id: prevA.body.confirmation_id },
      });
      expect(placedA.status).toBe(201);
      const orderAId = (placedA.body.order as { id: string }).id;

      // User A sees their own order.
      const listA = await api('/api/orders', { token: userA.token });
      expect(listA.status).toBe(200);
      const ordersA = listA.body.orders as Array<{ id: string }>;
      expect(ordersA.map((o) => o.id)).toEqual([orderAId]);

      // User B cannot see User A's orders and receives an empty list.
      const listB = await api('/api/orders', { token: userB.token });
      expect(listB.status).toBe(200);
      expect(listB.body.orders).toEqual([]);
    }, 90_000);

    it('rejects cross-city restaurant additions and mismatched delivery-address orders', async () => {
      const user = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });

      // Pick a dish from an open restaurant in Mumbai (R002).
      const mumbaiDishRes = await adminPool.query<{ id: string; restaurant_id: string }>(
        `SELECT d.id, d.restaurant_id
         FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Mumbai' AND r.is_open = true
         ORDER BY d.id ASC
         LIMIT 1`,
      );
      const mumbaiDish = mumbaiDishRes.rows[0]!;
      expect(mumbaiDish.restaurant_id).toBe('R002');

      // Bengaluru user attempting to add a Mumbai restaurant dish must be rejected.
      const crossCityAdd = await api('/api/cart/items', {
        method: 'POST',
        token: user.token,
        body: { dish_id: mumbaiDish.id, quantity: 1 },
      });
      expect(crossCityAdd.status).toBe(400);
      expect((crossCityAdd.body.error as { code: string }).code).toBe('VALIDATION_ERROR');
      expect((crossCityAdd.body.error as { message: string }).message).toMatch(/Mumbai/i);

      // User adds a valid Bengaluru dish (D0001 from R001).
      const addBlr = await api('/api/cart/items', {
        method: 'POST',
        token: user.token,
        body: { dish_id: 'D0001', quantity: 1 },
      });
      expect(addBlr.status).toBe(200);

      // User adds a Mumbai address on their own account and tries to preview/order to Mumbai.
      const mumbaiAddrRes = await api('/api/addresses', {
        method: 'POST',
        token: user.token,
        body: { label: 'Trip', line1: 'Bandra West', city: 'Mumbai' },
      });
      expect(mumbaiAddrRes.status).toBe(201);
      const mumbaiAddrId = (mumbaiAddrRes.body.address as { id: string }).id;

      const mismatchPreview = await api('/api/orders/preview', {
        method: 'POST',
        token: user.token,
        body: { address_id: mumbaiAddrId },
      });
      expect(mismatchPreview.status).toBe(400);
      expect((mismatchPreview.body.error as { code: string }).code).toBe('VALIDATION_ERROR');
      expect((mismatchPreview.body.error as { message: string }).message).toMatch(
        /outside your delivery city/i,
      );

      // Even if a Bengaluru preview already exists, updating the referenced address city to Mumbai
      // before placing must block POST /api/orders.
      const okPreview = await api('/api/orders/preview', {
        method: 'POST',
        token: user.token,
        body: {},
      });
      expect(okPreview.status).toBe(200);
      const okConfId = okPreview.body.confirmation_id as string;

      const blrAddrRes = await api('/api/addresses', { token: user.token });
      const blrAddrId = (blrAddrRes.body.addresses as Array<{ id: string; city: string }>).find(
        (a) => a.city === 'Bengaluru',
      )!.id;
      await adminPool.query(`UPDATE addresses SET city = 'Mumbai' WHERE id = $1`, [blrAddrId]);
      try {
        const mismatchPlace = await api('/api/orders', {
          method: 'POST',
          token: user.token,
          body: { confirmation_id: okConfId },
        });
        expect(mismatchPlace.status).toBe(400);
        expect((mismatchPlace.body.error as { code: string }).code).toBe('VALIDATION_ERROR');
      } finally {
        await adminPool.query(`UPDATE addresses SET city = 'Bengaluru' WHERE id = $1`, [blrAddrId]);
      }
    }, 90_000);

    it('confirms cart max_total is a hard limit, profile budget_limit warns, and > ₹2,000 always requires second confirmation', async () => {
      // Case 1: Low profile budget_limit (₹400) warns, does NOT unconditionally block > ₹2,000 challenge.
      const lowBudgetUser = await mintEvalToken({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 400,
      });
      const addLow = await api('/api/cart/items', {
        method: 'POST',
        token: lowBudgetUser.token,
        body: { dish_id: 'D0001', quantity: 7 },
      });
      expect(addLow.status).toBe(200);
      expect((addLow.body.warnings as string[]).some((w) => w.startsWith('BUDGET_WARNING:'))).toBe(
        true,
      );

      const previewLow = await api('/api/orders/preview', {
        method: 'POST',
        token: lowBudgetUser.token,
        body: {},
      });
      expect(previewLow.status).toBe(200);
      expect(previewLow.body.status).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      expect((previewLow.body.warnings as string[]).some((w) => w.startsWith('BUDGET_WARNING:'))).toBe(
        true,
      );

      // Case 2: High profile budget_limit (₹10,000) STILL requires second confirmation above ₹2,000!
      const highBudgetUser = await mintEvalToken({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 10000,
      });
      await api('/api/cart/items', {
        method: 'POST',
        token: highBudgetUser.token,
        body: { dish_id: 'D0001', quantity: 7 },
      });
      const previewHigh = await api('/api/orders/preview', {
        method: 'POST',
        token: highBudgetUser.token,
        body: {},
      });
      expect(previewHigh.status).toBe(200);
      expect(previewHigh.body.status).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      expect(previewHigh.body.requires_high_value_confirm).toBe(true);
      expect(previewHigh.body.warnings).toEqual([]);

      const directPlaceHigh = await api('/api/orders', {
        method: 'POST',
        token: highBudgetUser.token,
        body: { confirmation_id: previewHigh.body.confirmation_id },
      });
      expect(directPlaceHigh.status).toBe(403);
      expect((directPlaceHigh.body.error as { code: string }).code).toBe(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
      );

      // Case 3: Explicit cart-level max_total is a HARD block on preview AND cart mutation.
      const blockedPreview = await api('/api/orders/preview', {
        method: 'POST',
        token: highBudgetUser.token,
        body: { constraints: { max_total: 1000 } },
      });
      expect(blockedPreview.status).toBe(400);
      expect((blockedPreview.body.error as { code: string }).code).toBe('BUDGET_EXCEEDED');
    }, 90_000);
  });
});
