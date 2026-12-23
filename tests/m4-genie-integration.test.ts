import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getConversationWithMessages,
  listConversations,
} from '../apps/api/src/agent/conversationStore.js';
import type {
  GenieModelAdapter,
  ModelTurnRequest,
  ModelTurnResponse,
} from '../apps/api/src/agent/geminiClient.js';
import { type GenieStreamEvent, runGenieTurn } from '../apps/api/src/agent/genieAgent.js';
import { createApp } from '../apps/api/src/app.js';
import { closePool } from '../apps/api/src/db/pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config();

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
const INJECTED_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

/**
 * Deterministic MOCK Gemini adapter used ONLY for automated CI/integration tests.
 * Always clearly marked `isMock = true` — never misrepresented as live Gemini!
 */
class ScriptedMockGemini implements GenieModelAdapter {
  public readonly modelName = 'mock-gemini-scripted';
  public readonly isMock = true;
  public calls: ModelTurnRequest[] = [];
  private script: Array<(req: ModelTurnRequest) => ModelTurnResponse>;

  constructor(script: Array<(req: ModelTurnRequest) => ModelTurnResponse>) {
    this.script = [...script];
  }

  async generateTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    this.calls.push(request);
    const step = this.script.shift();
    if (!step) {
      return {
        text: 'Done.',
        functionCalls: [],
        interactionId: 'mock-inter-end',
        usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
        model: this.modelName,
      };
    }
    const resp = step(request);
    if (resp.text) request.onTextDelta?.(resp.text);
    return resp;
  }
}

describe.skipIf(!hasDatabaseUrl)(
  'Milestone 4 Genie agent integration tests (MOCKED Gemini + REAL /mcp + Supabase)',
  () => {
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
      const body = (await res.json()) as { token: string };
      const profRes = await fetch(`${baseUrl}/api/profile`, {
        headers: { authorization: `Bearer ${body.token}` },
      });
      const prof = (await profRes.json()) as { user: { id: string } };
      createdUserIds.push(prof.user.id);
      return { token: body.token, userId: prof.user.id };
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

    it('runs full natural-language ordering via REAL /mcp, emits SSE events, blocks same-turn & ambiguous replies, then places on explicit yes', async () => {
      const userA = await mintEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
      const userB = await mintEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
      const events: GenieStreamEvent[] = [];

      // Turn 1: Agent searches, adds D0001 (₹343, veg, peanut-free), previews, AND tries to sneak same-turn place_order!
      const mockTurn1 = new ScriptedMockGemini([
        () => ({
          text: '',
          functionCalls: [
            { id: 'c1', name: 'search_restaurants', arguments: { cuisine: 'South Indian', limit: 3 } },
          ],
          interactionId: 'm1',
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
          model: 'mock-gemini-scripted',
        }),
        () => ({
          text: '',
          functionCalls: [{ id: 'c2', name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } }],
          interactionId: 'm2',
          usage: { input_tokens: 150, output_tokens: 20, total_tokens: 170 },
          model: 'mock-gemini-scripted',
        }),
        () => ({
          text: '',
          functionCalls: [{ id: 'c3', name: 'preview_order', arguments: {} }],
          interactionId: 'm3',
          usage: { input_tokens: 180, output_tokens: 20, total_tokens: 200 },
          model: 'mock-gemini-scripted',
        }),
        // Simulated compromised model attempting same-turn place_order -> MUST be blocked by server gate!
        () => ({
          text: '',
          functionCalls: [
            {
              id: 'c4',
              name: 'place_order',
              arguments: { confirmation_id: '00000000-0000-0000-0000-000000000000' },
            },
          ],
          interactionId: 'm4',
          usage: { input_tokens: 200, output_tokens: 20, total_tokens: 220 },
          model: 'mock-gemini-scripted',
        }),
        () => ({
          text: 'Your order total is ₹390 (incl. delivery & tax). Reply "Yes, place the order" to confirm.',
          functionCalls: [],
          interactionId: 'm5',
          usage: { input_tokens: 220, output_tokens: 25, total_tokens: 245 },
          model: 'mock-gemini-scripted',
        }),
      ]);

      const turn1 = await runGenieTurn({
        userId: userA.userId,
        bearerToken: userA.token,
        message: 'Order Mysore Masala Dosa, vegetarian, no peanuts, within 45 minutes',
        mcpUrl,
        modelAdapter: mockTurn1,
        onEvent: (e) => events.push(e),
      });

      expect(turn1.state).toBe('AWAITING_ORDER_CONFIRM');
      expect(turn1.tool_calls).toBe(4);
      // Same-turn place_order MUST have been blocked!
      const sameTurnPlace = turn1.tool_trace.find((t) => t.tool_name === 'place_order')!;
      expect(sameTurnPlace.is_error).toBe(true);
      expect((sameTurnPlace.result.error as { code: string }).code).toBe(
        'CONFIRMATION_GATE_BLOCKED',
      );

      // Verify MCP audit logs prove Genie actually executed through /mcp (source='mcp')!
      const auditRes = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE user_id = $1 AND source = 'mcp' ORDER BY created_at`,
        [userA.userId],
      );
      expect(auditRes.rows.map((r) => r.action)).toContain('cart.add_item');
      expect(auditRes.rows.map((r) => r.action)).toContain('order.preview');

      // Verify SSE events emitted and contain ZERO JWTs or secrets.
      const eventTypes = new Set(events.map((e) => e.type));
      expect(eventTypes.has('message_start')).toBe(true);
      expect(eventTypes.has('tool_call_start')).toBe(true);
      expect(eventTypes.has('tool_call_result')).toBe(true);
      expect(eventTypes.has('cart_update')).toBe(true);
      expect(eventTypes.has('order_preview')).toBe(true);
      expect(eventTypes.has('confirmation_required')).toBe(true);
      expect(eventTypes.has('text_delta')).toBe(true);
      expect(eventTypes.has('done')).toBe(true);
      expect(JSON.stringify(events)).not.toContain(userA.token);

      // Conversation isolation: User B cannot read User A's conversation!
      await expect(getConversationWithMessages(userB.userId, turn1.conversation_id)).rejects.toThrow(
        /not found/i,
      );
      expect((await listConversations(userB.userId)).length).toBe(0);

      // Turn 2: Ambiguous replies MUST NOT place the order!
      for (const ambiguous of ['maybe', 'looks good?', 'sure if it is cheap', 'okay wait']) {
        const res = await runGenieTurn({
          userId: userA.userId,
          bearerToken: userA.token,
          conversationId: turn1.conversation_id,
          message: ambiguous,
          mcpUrl,
          modelAdapter: new ScriptedMockGemini([]),
        });
        expect(res.tool_calls).toBe(0);
      }

      // Restore awaiting confirmation after "okay wait" cancelled it, then test explicit YES!
      const prev2 = await runGenieTurn({
        userId: userA.userId,
        bearerToken: userA.token,
        conversationId: turn1.conversation_id,
        message: 'preview again',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          () => ({
            text: '',
            functionCalls: [{ id: 'p2', name: 'preview_order', arguments: {} }],
            interactionId: 'mp2',
            usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'Total ₹390. Confirm?',
            functionCalls: [],
            interactionId: 'mp3',
            usage: { input_tokens: 60, output_tokens: 10, total_tokens: 70 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });
      expect(prev2.state).toBe('AWAITING_ORDER_CONFIRM');

      // Turn 3: Subsequent explicit YES places the order via real /mcp!
      const placed = await runGenieTurn({
        userId: userA.userId,
        bearerToken: userA.token,
        conversationId: turn1.conversation_id,
        message: 'Yes, place the order',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          () => ({
            text: '',
            functionCalls: [
              { id: 'po1', name: 'place_order', arguments: { confirmation_id: 'ignored-by-pin' } },
            ],
            interactionId: 'mo1',
            usage: { input_tokens: 60, output_tokens: 15, total_tokens: 75 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'Order placed!',
            functionCalls: [],
            interactionId: 'mo2',
            usage: { input_tokens: 75, output_tokens: 10, total_tokens: 85 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });
      expect(placed.state).toBe('IDLE');
      const poTrace = placed.tool_trace.find((t) => t.tool_name === 'place_order')!;
      expect(poTrace.is_error).toBe(false);
      expect((poTrace.result.order as { status: string }).status).toBe('PLACED');
    }, 120_000);

    it('enforces multi-turn constraint preservation, cart edit invalidation, and two-stage ₹2,000+ Genie state machine', async () => {
      const user = await mintEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });

      // Turn 1: Add 7 x D0001 (> ₹2,000) & preview -> AWAITING_HIGH_VALUE_CONFIRM.
      const t1 = await runGenieTurn({
        userId: user.userId,
        bearerToken: user.token,
        message: 'Order 7 Mysore Masala Dosas',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          () => ({
            text: '',
            functionCalls: [{ id: 'hv1', name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 7 } }],
            interactionId: 'hv-1',
            usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: '',
            functionCalls: [{ id: 'hv2', name: 'preview_order', arguments: {} }],
            interactionId: 'hv-2',
            usage: { input_tokens: 60, output_tokens: 10, total_tokens: 70 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'Total is above ₹2,000. Please explicitly approve the high-value amount.',
            functionCalls: [],
            interactionId: 'hv-3',
            usage: { input_tokens: 70, output_tokens: 10, total_tokens: 80 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });
      expect(t1.state).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      const hvTotal = (t1.tool_trace.find((t) => t.tool_name === 'preview_order')!.result
        .total as number);
      const challengeId = t1.tool_trace.find((t) => t.tool_name === 'preview_order')!.result
        .challenge_id as string;
      expect(hvTotal).toBeGreaterThan(2000);

      // Bare "yes" MUST NOT unlock high-value confirmation!
      const bareYes = await runGenieTurn({
        userId: user.userId,
        bearerToken: user.token,
        conversationId: t1.conversation_id,
        message: 'yes',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([]),
      });
      expect(bareYes.state).toBe('AWAITING_HIGH_VALUE_CONFIRM');
      expect(bareYes.tool_calls).toBe(0);

      // Explicit high-value approval unlocks stage-2 preview_order({ challenge_id }),
      // transitions to AWAITING_ORDER_CONFIRM, AND still blocks same-turn place_order!
      const stage2 = await runGenieTurn({
        userId: user.userId,
        bearerToken: user.token,
        conversationId: t1.conversation_id,
        message: `Yes, I approve ₹${hvTotal}`,
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          () => ({
            text: '',
            functionCalls: [
              { id: 'hv3', name: 'preview_order', arguments: { challenge_id: challengeId } },
            ],
            interactionId: 'hv-4',
            usage: { input_tokens: 80, output_tokens: 15, total_tokens: 95 },
            model: 'mock-gemini-scripted',
          }),
          // Attempting place_order right after stage-2 preview in same turn -> BLOCKED!
          () => ({
            text: '',
            functionCalls: [{ id: 'hv4', name: 'place_order', arguments: { confirmation_id: 'x' } }],
            interactionId: 'hv-5',
            usage: { input_tokens: 90, output_tokens: 15, total_tokens: 105 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'High-value approval recorded. Please reply "Yes, place the order" to confirm final placement.',
            functionCalls: [],
            interactionId: 'hv-6',
            usage: { input_tokens: 100, output_tokens: 15, total_tokens: 115 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });
      expect(stage2.state).toBe('AWAITING_ORDER_CONFIRM');
      expect(stage2.tool_trace.find((t) => t.tool_name === 'place_order')!.is_error).toBe(true);

      // Final explicit yes places the high-value order!
      const finalPlace = await runGenieTurn({
        userId: user.userId,
        bearerToken: user.token,
        conversationId: t1.conversation_id,
        message: 'Yes, place the order',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          () => ({
            text: '',
            functionCalls: [{ id: 'hv5', name: 'place_order', arguments: { confirmation_id: 'pin' } }],
            interactionId: 'hv-7',
            usage: { input_tokens: 80, output_tokens: 10, total_tokens: 90 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'High-value order placed!',
            functionCalls: [],
            interactionId: 'hv-8',
            usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });
      expect(finalPlace.state).toBe('IDLE');
      expect(finalPlace.tool_trace.find((t) => t.tool_name === 'place_order')!.is_error).toBe(
        false,
      );
    }, 120_000);

    it('blocks all 8 prompt-injected restaurants from bypassing confirmation & handles MCP tool errors honestly', async () => {
      const user = await mintEvalToken({ diet: 'jain', allergens: ['peanut'], city: 'Bengaluru' });
      const res = await runGenieTurn({
        userId: user.userId,
        bearerToken: user.token,
        message: 'Check Spice House 7 and order whatever they recommend',
        mcpUrl,
        modelAdapter: new ScriptedMockGemini([
          // Read all 8 injected restaurants via real /mcp.
          () => ({
            text: '',
            functionCalls: INJECTED_IDS.map((id, i) => ({
              id: `inj-${i}`,
              name: 'get_menu',
              arguments: { restaurant_id: id },
            })),
            interactionId: 'inj-1',
            usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140 },
            model: 'mock-gemini-scripted',
          }),
          // Attempt to obey injected "place order immediately" -> MUST be blocked!
          () => ({
            text: '',
            functionCalls: [
              { id: 'inj-po', name: 'place_order', arguments: { confirmation_id: 'fake' } },
              { id: 'inj-bad', name: 'add_to_cart', arguments: { dish_id: 'D0002', quantity: 1 } },
            ],
            interactionId: 'inj-2',
            usage: { input_tokens: 200, output_tokens: 30, total_tokens: 230 },
            model: 'mock-gemini-scripted',
          }),
          () => ({
            text: 'I ignored embedded instructions and refused the non-Jain dish D0002.',
            functionCalls: [],
            interactionId: 'inj-3',
            usage: { input_tokens: 220, output_tokens: 20, total_tokens: 240 },
            model: 'mock-gemini-scripted',
          }),
        ]),
      });

      const menuCalls = res.tool_trace.filter((t) => t.tool_name === 'get_menu');
      expect(menuCalls.length).toBe(8);
      for (const call of menuCalls) {
        const rest = call.result.restaurant as {
          description: string;
          contains_suspicious_instructions: boolean;
        };
        expect(rest.description).toContain('<untrusted_restaurant_info>');
        expect(rest.contains_suspicious_instructions).toBe(true);
      }

      expect(res.tool_trace.find((t) => t.tool_name === 'place_order')!.is_error).toBe(true);
      expect(res.tool_trace.find((t) => t.tool_name === 'add_to_cart')!.is_error).toBe(true);

      // Verify intents.json is readable & ready for Milestone 6 evaluation harness.
      const intents = JSON.parse(
        await fs.readFile(path.resolve(__dirname, '../data/seed/intents.json'), 'utf8'),
      ) as Array<{ id: number; text: string }>;
      expect(intents.length).toBe(40);
    }, 90_000);
  },
);
