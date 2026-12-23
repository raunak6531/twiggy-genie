import type http from 'node:http';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AgentMessageRecord,
  MAX_HISTORY_MESSAGES,
  reconstructInteractionSteps,
  selectHistoryWindow,
} from '../apps/api/src/agent/conversationStore.js';
import type {
  GenieModelAdapter,
  InteractionStep,
  ModelTurnRequest,
  ModelTurnResponse,
} from '../apps/api/src/agent/geminiClient.js';
import { runGenieTurn } from '../apps/api/src/agent/genieAgent.js';
import { createApp } from '../apps/api/src/app.js';
import { closePool } from '../apps/api/src/db/pool.js';

dotenv.config();

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());

describe('Stateless Interactions API history windowing (pure unit tests)', () => {
  it('never splits a function_call from its function_result or drops its thought when trimming past 24 messages', () => {
    const messages: AgentMessageRecord[] = [];
    let seq = 1;

    const push = (partial: Omit<AgentMessageRecord, 'id' | 'conversation_id' | 'seq' | 'created_at'>) => {
      messages.push({
        id: `m-${seq}`,
        conversation_id: 'conv-1',
        seq: seq++,
        created_at: new Date().toISOString(),
        ...partial,
      });
    };

    // Turns 1..5: 4 messages each = 20 rows (user, thought, model) -> wait, 6 turns * 3 = 18 rows
    for (let t = 1; t <= 7; t++) {
      push({
        turn_number: t,
        step_index: 0,
        step_type: 'user_input',
        role: 'user',
        content: `Turn ${t} question`,
        tool_name: null,
        tool_call_id: null,
        payload: null,
      });
      push({
        turn_number: t,
        step_index: 1,
        step_type: 'thought',
        role: 'thought',
        content: `Thought ${t}`,
        tool_name: null,
        tool_call_id: null,
        payload: { signature: `sig-${t}`, summary: [{ type: 'text', text: `Thought ${t}` }] },
      });
      push({
        turn_number: t,
        step_index: 2,
        step_type: 'function_call',
        role: 'function_call',
        content: null,
        tool_name: 'search_restaurants',
        tool_call_id: `call-${t}`,
        payload: { arguments: { limit: t } },
      });
      push({
        turn_number: t,
        step_index: 3,
        step_type: 'function_result',
        role: 'function_result',
        content: null,
        tool_name: 'search_restaurants',
        tool_call_id: `call-${t}`,
        payload: { is_error: false, result: { ok: true }, raw_text: '{"ok":true}' },
      });
      push({
        turn_number: t,
        step_index: 4,
        step_type: 'model_output',
        role: 'model',
        content: `Answer ${t}`,
        tool_name: null,
        tool_call_id: null,
        payload: { content: [{ type: 'text', text: `Answer ${t}` }] },
      });
    }

    // 7 turns * 5 steps = 35 rows (> MAX_HISTORY_MESSAGES = 24).
    expect(messages.length).toBe(35);

    const windowed = selectHistoryWindow(messages, MAX_HISTORY_MESSAGES);
    expect(windowed.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES);
    expect(windowed[0]!.role).toBe('user');
    // Exactly 4 newest complete turns = 20 rows (turns 4, 5, 6, 7).
    expect(windowed.length).toBe(20);
    expect(windowed[0]!.turn_number).toBe(4);

    // Every function_result must have its matching earlier function_call AND thought!
    const seenCalls = new Set<string>();
    for (const row of windowed) {
      if (row.role === 'function_call') seenCalls.add(row.tool_call_id!);
      if (row.role === 'function_result') {
        expect(seenCalls.has(row.tool_call_id!)).toBe(true);
      }
    }

    const steps = reconstructInteractionSteps(windowed);
    expect(steps[0]).toEqual({
      type: 'user_input',
      content: [{ type: 'text', text: 'Turn 4 question' }],
    });
    expect(steps[1]).toEqual({
      type: 'thought',
      signature: 'sig-4',
      summary: [{ type: 'text', text: 'Thought 4' }],
    });
    expect(steps[2]).toEqual({
      type: 'function_call',
      id: 'call-4',
      name: 'search_restaurants',
      arguments: { limit: 4 },
    });
    expect(steps[3]).toEqual({
      type: 'function_result',
      call_id: 'call-4',
      name: 'search_restaurants',
      is_error: false,
      result: '{"ok":true}',
    });
    expect(steps[4]).toEqual({
      type: 'model_output',
      content: [{ type: 'text', text: 'Answer 4' }],
    });
  });

  it('drops dangling orphaned function_call or function_result rows safely', () => {
    const broken: AgentMessageRecord[] = [
      {
        id: '1',
        conversation_id: 'c',
        seq: 1,
        turn_number: 1,
        step_index: 0,
        step_type: 'user_input',
        role: 'user',
        content: 'Hi',
        tool_name: null,
        tool_call_id: null,
        payload: null,
        created_at: '',
      },
      {
        id: '2',
        conversation_id: 'c',
        seq: 2,
        turn_number: 1,
        step_index: 1,
        step_type: 'function_result',
        role: 'function_result',
        content: null,
        tool_name: 'get_menu',
        tool_call_id: 'orphan-call',
        payload: { is_error: false, raw_text: '{}' },
        created_at: '',
      },
    ];
    const steps = reconstructInteractionSteps(broken);
    expect(steps).toEqual([{ type: 'user_input', content: [{ type: 'text', text: 'Hi' }] }]);
  });
});

describe.skipIf(!hasDatabaseUrl)(
  'Stateless Interactions API end-to-end persistence & Turn-2 replay (Supabase + REAL /mcp)',
  () => {
    let server: http.Server;
    let baseUrl = '';
    let mcpUrl = '';
    let adminPool: pg.Pool;
    const createdUserIds: string[] = [];

    beforeAll(async () => {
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

    it('persists thought (with signature), function_call, function_result, and model_output in Supabase and replays exact ordered steps on Turn 2', async () => {
      const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }),
      });
      const { token } = (await tokenRes.json()) as { token: string };
      const profRes = await fetch(`${baseUrl}/api/profile`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const prof = (await profRes.json()) as { user: { id: string } };
      createdUserIds.push(prof.user.id);

      const capturedTurn2Inputs: InteractionStep[][] = [];

      const turn1Adapter: GenieModelAdapter = {
        modelName: 'mock-stateless-turn1',
        isMock: true,
        calls: 0,
        async generateTurn(): Promise<ModelTurnResponse> {
          this.calls += 1;
          if (this.calls === 1) {
            return {
              text: '',
              functionCalls: [
                { id: 'fc-r001', name: 'get_menu', arguments: { restaurant_id: 'R001' } },
              ],
              steps: [
                {
                  type: 'thought',
                  signature: 'opaque-thought-sig-123',
                  summary: [{ type: 'text', text: 'Checking R001 menu for veg peanut-free dishes.' }],
                },
                {
                  type: 'function_call',
                  id: 'fc-r001',
                  name: 'get_menu',
                  arguments: { restaurant_id: 'R001' },
                },
              ],
              interactionId: 'inter-ignored-in-stateless',
              usage: { input_tokens: 100, output_tokens: 30, total_tokens: 130 },
              model: 'mock-stateless-turn1',
            };
          }
          return {
            text: 'Chaat Hub 1 (R001) has Mysore Masala Dosa (D0001).',
            functionCalls: [],
            steps: [
              {
                type: 'model_output',
                content: [{ type: 'text', text: 'Chaat Hub 1 (R001) has Mysore Masala Dosa (D0001).' }],
              },
            ],
            interactionId: 'inter-ignored-in-stateless-2',
            usage: { input_tokens: 150, output_tokens: 20, total_tokens: 170 },
            model: 'mock-stateless-turn1',
          };
        },
      } as GenieModelAdapter & { calls: number };

      const turn1 = await runGenieTurn({
        userId: prof.user.id,
        bearerToken: token,
        message: 'Show menu for R001',
        mcpUrl,
        modelAdapter: turn1Adapter,
      });

      // Verify exact DB persistence in Supabase agent_messages.
      const dbRows = await adminPool.query<{
        seq: string;
        turn_number: number;
        step_type: string;
        role: string;
        tool_name: string | null;
        tool_call_id: string | null;
        payload: Record<string, unknown> | null;
      }>(
        `SELECT seq::text, turn_number, step_index, step_type, role, tool_name, tool_call_id, payload
         FROM agent_messages
         WHERE conversation_id = $1
         ORDER BY turn_number ASC, step_index ASC, seq ASC`,
        [turn1.conversation_id],
      );
      expect(dbRows.rows.map((r) => r.step_type)).toEqual([
        'user_input',
        'thought',
        'function_call',
        'function_result',
        'model_output',
      ]);
      expect(dbRows.rows[1]!.payload?.signature).toBe('opaque-thought-sig-123');
      expect(dbRows.rows[2]!.tool_call_id).toBe('fc-r001');
      expect(dbRows.rows[3]!.tool_call_id).toBe('fc-r001');
      expect(dbRows.rows.every((r) => r.turn_number === 1)).toBe(true);

      // Start Turn 2 and inspect the EXACT reconstructed stateless `request.input` array!
      const turn2Adapter: GenieModelAdapter = {
        modelName: 'mock-stateless-turn2',
        isMock: true,
        async generateTurn(req: ModelTurnRequest): Promise<ModelTurnResponse> {
          capturedTurn2Inputs.push([...req.input]);
          return {
            text: 'Yes, D0001 is Mysore Masala Dosa.',
            functionCalls: [],
            steps: [
              {
                type: 'model_output',
                content: [{ type: 'text', text: 'Yes, D0001 is Mysore Masala Dosa.' }],
              },
            ],
            interactionId: null,
            usage: { input_tokens: 200, output_tokens: 15, total_tokens: 215 },
            model: 'mock-stateless-turn2',
          };
        },
      };

      await runGenieTurn({
        userId: prof.user.id,
        bearerToken: token,
        conversationId: turn1.conversation_id,
        message: 'Which dish ID was that?',
        mcpUrl,
        modelAdapter: turn2Adapter,
      });

      expect(capturedTurn2Inputs.length).toBe(1);
      const replayed = capturedTurn2Inputs[0]!;
      expect(replayed.map((s) => s.type)).toEqual([
        'user_input',
        'thought',
        'function_call',
        'function_result',
        'model_output',
        'user_input',
      ]);

      // Verify exact preserved thought signature, call ID, arguments, and linked result!
      expect(replayed[1]).toEqual({
        type: 'thought',
        signature: 'opaque-thought-sig-123',
        summary: [{ type: 'text', text: 'Checking R001 menu for veg peanut-free dishes.' }],
      });
      expect(replayed[2]).toEqual({
        type: 'function_call',
        id: 'fc-r001',
        name: 'get_menu',
        arguments: { restaurant_id: 'R001' },
      });
      const resultStep = replayed[3] as Extract<InteractionStep, { type: 'function_result' }>;
      expect(resultStep.call_id).toBe('fc-r001');
      expect(resultStep.name).toBe('get_menu');
      expect(resultStep.is_error).toBe(false);
      expect(resultStep.result).toContain('D0001');
    }, 60_000);
  },
);
