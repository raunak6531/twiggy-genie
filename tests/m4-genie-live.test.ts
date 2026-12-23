import type http from 'node:http';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GeminiInteractionsAdapter } from '../apps/api/src/agent/geminiClient.js';
import { runGenieTurn } from '../apps/api/src/agent/genieAgent.js';
import { createApp } from '../apps/api/src/app.js';
import { closePool } from '../apps/api/src/db/pool.js';

dotenv.config();

const runLive =
  process.env.RUN_LIVE_GEMINI_TESTS === 'true' &&
  Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) &&
  Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());

/**
 * Live Gemini API end-to-end ordering test (REAL Interactions API + REAL /mcp + REAL Supabase).
 * ONLY executes when RUN_LIVE_GEMINI_TESTS=true with a valid GEMINI_API_KEY and GEMINI_MODEL.
 * Never represented as passing when skipped or mocked.
 */
describe.skipIf(!runLive)(
  'Milestone 4 LIVE Gemini API E2E ordering test (REAL Interactions API + REAL /mcp)',
  () => {
    let server: http.Server;
    let baseUrl = '';
    let mcpUrl = '';
    let adminPool: pg.Pool;
    const createdUserIds: string[] = [];

    beforeAll(async () => {
      process.env.LIFECYCLE_AUTO_ADVANCE = 'false';
      adminPool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: process.env.DATABASE_SSL === 'false' ? undefined : { rejectUnauthorized: false },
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
        await adminPool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [
          createdUserIds,
        ]);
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

    it('runs a real two-turn Gemini ordering flow through /mcp, waits for explicit confirmation, and writes the order to Supabase', async () => {
      const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          diet: 'veg',
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 500,
        }),
      });
      const { token } = (await tokenRes.json()) as { token: string };
      const profRes = await fetch(`${baseUrl}/api/profile`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const prof = (await profRes.json()) as { user: { id: string } };
      createdUserIds.push(prof.user.id);

      const adapter = new GeminiInteractionsAdapter();

      // Turn 1: Add D0001 from R001 and generate a preview — MUST pause at AWAITING_ORDER_CONFIRM.
      const turn1 = await runGenieTurn({
        userId: prof.user.id,
        bearerToken: token,
        message:
          'Please add 1 Mysore Masala Dosa (dish ID D0001) from R001 to my cart and show me the order preview. Do not place the order yet.',
        mcpUrl,
        modelAdapter: adapter,
      });

      expect(turn1.is_mock_model).toBe(false);
      expect(turn1.tool_calls).toBeGreaterThanOrEqual(2);
      expect(turn1.state).toBe('AWAITING_ORDER_CONFIRM');

      // Confirm MCP audit log recorded real /mcp tool calls for this user.
      const auditRes = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE user_id = $1 AND source = 'mcp' ORDER BY created_at`,
        [prof.user.id],
      );
      const mcpActions = auditRes.rows.map((r) => r.action);
      expect(
        mcpActions.includes('cart.add_item') || mcpActions.includes('cart.set_item'),
        `Expected cart.add_item or cart.set_item in MCP audit logs, got: ${mcpActions.join(', ')}`,
      ).toBe(true);
      expect(mcpActions).toContain('order.preview');

      // Turn 2: Subsequent explicit user approval places the order via real /mcp!
      const turn2 = await runGenieTurn({
        userId: prof.user.id,
        bearerToken: token,
        conversationId: turn1.conversation_id,
        message: 'Yes, place the order',
        mcpUrl,
        modelAdapter: adapter,
      });

      expect(turn2.is_mock_model).toBe(false);
      expect(turn2.state).toBe('IDLE');

      const orderRes = await adminPool.query<{ id: string; status: string; total: number }>(
        `SELECT id, status, total FROM orders WHERE user_id = $1`,
        [prof.user.id],
      );
      expect(orderRes.rows.length).toBe(1);
      expect(orderRes.rows[0]!.status).toBe('PLACED');

      console.log(
        'LIVE_GEMINI_E2E:',
        JSON.stringify({
          model: turn1.model,
          turn1: {
            state: turn1.state,
            model_calls: turn1.model_calls,
            tool_calls: turn1.tool_calls,
            tools: turn1.tool_trace.map((t) => ({ name: t.tool_name, is_error: t.is_error })),
            usage: turn1.usage,
            latency_ms: turn1.latency_ms,
          },
          turn2: {
            state: turn2.state,
            model_calls: turn2.model_calls,
            tool_calls: turn2.tool_calls,
            tools: turn2.tool_trace.map((t) => ({ name: t.tool_name, is_error: t.is_error })),
            usage: turn2.usage,
            latency_ms: turn2.latency_ms,
          },
          order_in_supabase: orderRes.rows[0],
        }),
      );
    }, 120_000);
  },
);
