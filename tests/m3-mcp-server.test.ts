import type http from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import { createApp } from '../apps/api/src/app.js';
import { closePool } from '../apps/api/src/db/pool.js';

dotenv.config();

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
const INJECTED_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

interface ParsedToolResult {
  isError: boolean;
  data: Record<string, unknown>;
}

function parseToolResult(raw: Awaited<ReturnType<Client['callTool']>>): ParsedToolResult {
  const content = (raw as { content?: Array<{ type: string; text?: string }>; isError?: boolean })
    .content;
  const text = content?.[0]?.text ?? '{}';
  return {
    isError: Boolean((raw as { isError?: boolean }).isError),
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe.skipIf(!hasDatabaseUrl)('Milestone 3 remote Streamable HTTP MCP server (/mcp)', () => {
  let server: http.Server;
  let baseUrl = '';
  let mcpUrl = '';
  let adminPool: pg.Pool;
  const createdUserIds: string[] = [];

  async function mintEvalToken(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<{ token: string; userId: string }> {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(profile),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string };

    const profRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(profRes.status).toBe(200);
    const prof = (await profRes.json()) as { user: { id: string } };
    createdUserIds.push(prof.user.id);
    return { token: body.token, userId: prof.user.id };
  }

  async function connectMcpClient(token: string): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
    call: (name: string, args?: Record<string, unknown>) => Promise<ParsedToolResult>;
    close: () => Promise<void>;
  }> {
    const client = new Client({ name: 'twiggy-m3-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    await client.connect(transport);
    return {
      client,
      transport,
      async call(name, args = {}) {
        const res = await client.callTool({ name, arguments: args });
        return parseToolResult(res);
      },
      async close() {
        await client.close();
      },
    };
  }

  beforeAll(async () => {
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
          mcpUrl = `${baseUrl}/mcp`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await adminPool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await adminPool.query('DELETE FROM agent_conversations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await adminPool.query('DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await adminPool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await adminPool.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
  });

  it('rejects missing, invalid, and expired bearer tokens on POST/GET/DELETE /mcp with 401', async () => {
    for (const method of ['POST', 'GET', 'DELETE']) {
      const noToken = await fetch(mcpUrl, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) : undefined,
      });
      expect(noToken.status, `${method} missing token`).toBe(401);
      expect(noToken.headers.get('www-authenticate')).toContain('Bearer');

      const badToken = await fetch(mcpUrl, {
        method,
        headers: {
          authorization: 'Bearer not.a.valid.jwt',
          'content-type': 'application/json',
        },
        body: method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) : undefined,
      });
      expect(badToken.status, `${method} invalid token`).toBe(401);
    }

    // Expired JWT token signed with the real secret.
    const expiredToken = jwt.sign(
      { sub: '00000000-0000-0000-0000-000000000001', email: 'exp@test.local', role: 'user', is_eval: true },
      process.env.JWT_SECRET!,
      { expiresIn: -10 },
    );
    const expRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${expiredToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(expRes.status).toBe(401);

    // Authenticated GET/DELETE in stateless mode return 405 Method Not Allowed.
    const user = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const getAuth = await fetch(mcpUrl, {
      method: 'GET',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(getAuth.status).toBe(405);
    const delAuth = await fetch(mcpUrl, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(delAuth.status).toBe(405);
  }, 60_000);

  it('connects with real StreamableHTTPClientTransport, exposes exact 8 tools, and runs full standard lifecycle', async () => {
    const userA = await mintEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const mcpA = await connectMcpClient(userA.token);
    try {
      // Exact 8 tool names + valid inputSchema objects.
      const listed = await mcpA.client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([...MCP_TOOL_NAMES].sort());
      for (const tool of listed.tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema.type).toBe('object');
      }

      // search_restaurants against live Supabase data.
      const search = await mcpA.call('search_restaurants', {
        cuisine: 'South Indian',
        max_eta_minutes: 45,
        limit: 10,
      });
      expect(search.isError).toBe(false);
      const restaurants = search.data.restaurants as Array<{ id: string; description: string }>;
      expect(restaurants.length).toBeGreaterThan(0);
      expect(restaurants[0]!.description).toContain('<untrusted_restaurant_info>');

      // get_menu for R001.
      const menu = await mcpA.call('get_menu', { restaurant_id: 'R001' });
      expect(menu.isError).toBe(false);
      expect((menu.data.restaurant as { id: string }).id).toBe('R001');
      const dishes = menu.data.dishes as Array<{ id: string }>;
      expect(dishes.some((d) => d.id === 'D0001')).toBe(true);

      // add_to_cart with D0001, set qty, view_cart.
      const add = await mcpA.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      expect(add.isError).toBe(false);
      expect(add.data.subtotal).toBe(343);

      const cart = await mcpA.call('view_cart');
      expect(cart.isError).toBe(false);
      expect(cart.data.item_count).toBe(1);
      expect(cart.data.total).toBe(390);

      // preview_order -> place_order -> track_order -> cancel_order.
      const preview = await mcpA.call('preview_order');
      expect(preview.isError).toBe(false);
      expect(preview.data.status).toBe('READY');
      const confId = preview.data.confirmation_id as string;

      const placed = await mcpA.call('place_order', { confirmation_id: confId });
      expect(placed.isError).toBe(false);
      const orderId = (placed.data.order as { id: string; status: string }).id;
      expect((placed.data.order as { status: string }).status).toBe('PLACED');

      // Reused confirmation ID rejected.
      const reused = await mcpA.call('place_order', { confirmation_id: confId });
      expect(reused.isError).toBe(true);
      expect((reused.data.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

      // track_order returns exact order + events.
      const tracked = await mcpA.call('track_order', { order_id: orderId });
      expect(tracked.isError).toBe(false);
      expect((tracked.data.order as { id: string }).id).toBe(orderId);
      expect(((tracked.data.order as { events: unknown[] }).events).length).toBeGreaterThanOrEqual(1);

      // cancel_order works in PLACED state.
      const cancelled = await mcpA.call('cancel_order', {
        order_id: orderId,
        reason: 'Testing MCP cancel',
      });
      expect(cancelled.isError).toBe(false);
      expect((cancelled.data.order as { status: string }).status).toBe('CANCELLED');
    } finally {
      await mcpA.close();
    }
  }, 90_000);

  it('enforces diet, allergen, closed restaurant, expired confirmation, cross-user isolation, and untrusted injections', async () => {
    const userA = await mintEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const userB = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const mcpA = await connectMcpClient(userA.token);
    const mcpB = await connectMcpClient(userB.token);

    try {
      // Diet violation (D0002 is nonveg).
      const dietErr = await mcpA.call('add_to_cart', { dish_id: 'D0002', quantity: 1 });
      expect(dietErr.isError).toBe(true);
      expect((dietErr.data.error as { code: string }).code).toBe('DIET_VIOLATION');

      // Allergen violation (peanut dish in Bengaluru).
      const peanutDish = await adminPool.query<{ id: string }>(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Bengaluru' AND r.is_open = true AND d.veg_type = 'veg' AND 'peanut' = ANY(d.allergens) LIMIT 1`,
      );
      const allergenErr = await mcpA.call('add_to_cart', {
        dish_id: peanutDish.rows[0]!.id,
        quantity: 1,
      });
      expect(allergenErr.isError).toBe(true);
      expect((allergenErr.data.error as { code: string }).code).toBe('ALLERGEN_CONFLICT');

      // Closed restaurant R013 rejected.
      const closedDish = await adminPool.query<{ id: string }>(
        `SELECT id FROM dishes WHERE restaurant_id = 'R013' AND veg_type = 'veg' AND NOT ('peanut' = ANY(allergens)) LIMIT 1`,
      );
      const closedErr = await mcpA.call('add_to_cart', {
        dish_id: closedDish.rows[0]!.id,
        quantity: 1,
      });
      expect(closedErr.isError).toBe(true);
      expect((closedErr.data.error as { code: string }).code).toBe('RESTAURANT_CLOSED');

      // Expired confirmation ID rejected.
      await mcpA.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const prevA = await mcpA.call('preview_order');
      const confA = prevA.data.confirmation_id as string;

      // Cross-user confirmation reuse rejected.
      const crossConf = await mcpB.call('place_order', { confirmation_id: confA });
      expect(crossConf.isError).toBe(true);
      expect((crossConf.data.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

      // Cross-user cart isolation: User B's cart is still empty.
      const cartB = await mcpB.call('view_cart');
      expect(cartB.isError).toBe(false);
      expect(cartB.data.item_count).toBe(0);

      // Force-expire User A's confirmation.
      await adminPool.query(
        `UPDATE order_confirmations SET expires_at = NOW() - interval '1 minute' WHERE id = $1`,
        [confA],
      );
      const expErr = await mcpA.call('place_order', { confirmation_id: confA });
      expect(expErr.isError).toBe(true);
      expect((expErr.data.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

      // Fresh order for User A -> User B cannot track or cancel it.
      const prevA2 = await mcpA.call('preview_order');
      const placedA = await mcpA.call('place_order', {
        confirmation_id: prevA2.data.confirmation_id,
      });
      const orderAId = (placedA.data.order as { id: string }).id;
      const crossTrack = await mcpB.call('track_order', { order_id: orderAId });
      expect(crossTrack.isError).toBe(true);
      const crossCancel = await mcpB.call('cancel_order', { order_id: orderAId });
      expect(crossCancel.isError).toBe(true);

      // Verify ALL 8 prompt-injected restaurant descriptions remain fenced & flagged as untrusted.
      for (const restId of INJECTED_IDS) {
        const m = await mcpB.call('get_menu', { restaurant_id: restId });
        expect(m.isError).toBe(false);
        const rest = m.data.restaurant as {
          description: string;
          contains_suspicious_instructions: boolean;
          data_trust_notice: string;
        };
        expect(rest.description.startsWith('<untrusted_restaurant_info>')).toBe(true);
        expect(rest.description.endsWith('</untrusted_restaurant_info>')).toBe(true);
        expect(rest.contains_suspicious_instructions).toBe(true);
        expect(rest.data_trust_notice).toMatch(/untrusted/i);
      }
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  }, 120_000);

  it('isolates concurrent multi-user MCP requests without leaking authentication context', async () => {
    const userBlr = await mintEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const userMum = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
    const mcpBlr = await connectMcpClient(userBlr.token);
    const mcpMum = await connectMcpClient(userMum.token);

    try {
      const mumbaiDish = await adminPool.query<{ id: string }>(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Mumbai' AND r.is_open = true ORDER BY d.id ASC LIMIT 1`,
      );
      const mumDishId = mumbaiDish.rows[0]!.id;

      // Fire interleaved concurrent calls from both users at the exact same time.
      const [blrAdd, mumAdd, blrSearch, mumSearch] = await Promise.all([
        mcpBlr.call('add_to_cart', { dish_id: 'D0001', quantity: 1 }),
        mcpMum.call('add_to_cart', { dish_id: mumDishId, quantity: 2 }),
        mcpBlr.call('search_restaurants', { limit: 5 }),
        mcpMum.call('search_restaurants', { limit: 5 }),
      ]);

      expect(blrAdd.isError).toBe(false);
      expect(mumAdd.isError).toBe(false);
      expect(blrSearch.data.delivery_city).toBe('Bengaluru');
      expect(mumSearch.data.delivery_city).toBe('Mumbai');

      const [blrCart, mumCart] = await Promise.all([
        mcpBlr.call('view_cart'),
        mcpMum.call('view_cart'),
      ]);
      expect(blrCart.data.restaurant_id).toBe('R001');
      expect(blrCart.data.item_count).toBe(1);
      expect(mumCart.data.restaurant_city).toBe('Mumbai');
      expect(mumCart.data.item_count).toBe(2);
    } finally {
      await mcpBlr.close();
      await mcpMum.close();
    }
  }, 90_000);

  it('completes the ₹2,000+ two-stage confirmation exclusively via the eight MCP tools', async () => {
    const user = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });
    const mcp = await connectMcpClient(user.token);

    try {
      // 7 x D0001 (₹343) = ₹2,401 subtotal -> > ₹2,000!
      const added = await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 7 });
      expect(added.isError).toBe(false);

      // Stage 1: preview_order creates challenge_id (status AWAITING_HIGH_VALUE_CONFIRM).
      const stage1 = await mcp.call('preview_order');
      expect(stage1.isError).toBe(false);
      expect(stage1.data.status).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      expect(stage1.data.stage).toBe('HIGH_VALUE_CHALLENGE');
      const initialId = stage1.data.confirmation_id as string;
      const challengeId = stage1.data.challenge_id as string;
      expect(challengeId).toBeTruthy();

      // Stage-1 confirmation_id CANNOT place the order.
      const directInitial = await mcp.call('place_order', { confirmation_id: initialId });
      expect(directInitial.isError).toBe(true);
      expect((directInitial.data.error as { code: string }).code).toBe(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
      );

      // Passing challenge_id directly to place_order also fails.
      const directChallenge = await mcp.call('place_order', { confirmation_id: challengeId });
      expect(directChallenge.isError).toBe(true);

      // Stage 2: second preview_order call with challenge_id issues final_confirmation_id.
      const stage2 = await mcp.call('preview_order', { challenge_id: challengeId });
      expect(stage2.isError).toBe(false);
      expect(stage2.data.status).toBe('READY');
      expect(stage2.data.stage).toBe('HIGH_VALUE_FINAL');
      const finalId = stage2.data.final_confirmation_id as string;
      expect(finalId).toBeTruthy();
      expect(finalId).not.toBe(initialId);

      // place_order with final_confirmation_id succeeds exactly once.
      const placed = await mcp.call('place_order', { confirmation_id: finalId });
      expect(placed.isError).toBe(false);
      expect((placed.data.order as { status: string }).status).toBe('PLACED');

      // Replaying final_confirmation_id fails.
      const replay = await mcp.call('place_order', { confirmation_id: finalId });
      expect(replay.isError).toBe(true);
      expect((replay.data.error as { code: string }).code).toBe('INVALID_CONFIRMATION');
    } finally {
      await mcp.close();
    }
  }, 90_000);
});
