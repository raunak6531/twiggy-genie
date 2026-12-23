import type pg from 'pg';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import {
  type ConversationConstraints,
  EMPTY_CONVERSATION_CONSTRAINTS,
} from './constraintExtractor.js';
import type { InteractionStep } from './geminiClient.js';
import type { ConversationState } from './systemPrompt.js';

export interface ConversationRecord {
  id: string;
  user_id: string;
  title: string | null;
  state: ConversationState;
  pending_confirmation_id: string | null;
  pending_challenge_id: string | null;
  pending_total: number | null;
  pending_cart_hash: string | null;
  active_constraints: ConversationConstraints;
  last_interaction_id: string | null;
  prompted_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export type AgentMessageRole = 'user' | 'model' | 'thought' | 'function_call' | 'function_result';

export interface AgentMessageRecord {
  id: string;
  conversation_id: string;
  seq: number;
  turn_number: number;
  step_index: number | null;
  step_type: InteractionStep['type'] | null;
  role: AgentMessageRole;
  content: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export const MAX_HISTORY_MESSAGES = 24;

function mapConversationRow(row: {
  id: string;
  user_id: string;
  title: string | null;
  state: ConversationState;
  pending_confirmation_id: string | null;
  pending_challenge_id: string | null;
  pending_total: number | null;
  pending_cart_hash: string | null;
  active_constraints: Partial<ConversationConstraints> | null;
  last_interaction_id: string | null;
  prompted_at: Date | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}): ConversationRecord {
  const raw = row.active_constraints ?? {};
  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    state: row.state,
    pending_confirmation_id: row.pending_confirmation_id,
    pending_challenge_id: row.pending_challenge_id,
    pending_total: row.pending_total,
    pending_cart_hash: row.pending_cart_hash,
    active_constraints: {
      ...EMPTY_CONVERSATION_CONSTRAINTS,
      ...raw,
      excluded_allergens: Array.isArray(raw.excluded_allergens) ? raw.excluded_allergens : [],
    },
    last_interaction_id: row.last_interaction_id,
    prompted_at: row.prompted_at?.toISOString() ?? null,
    expires_at: row.expires_at.toISOString(),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/**
 * Selects a turn-safe trailing window of messages for stateless Gemini replay:
 * - Never splits a user turn mid-sequence.
 * - Never retains a `function_result` without its matching earlier `function_call`.
 * - Never drops a `thought` step belonging to a retained turn.
 * - Drops any dangling incomplete `function_call` lacking a matching `function_result`.
 *
 * If the single most recent turn alone exceeds `maxMessages`, that full turn is still kept
 * intact so tool call/result pairing is never corrupted.
 */
export function selectHistoryWindow(
  messages: readonly AgentMessageRecord[],
  maxMessages: number = MAX_HISTORY_MESSAGES,
): AgentMessageRecord[] {
  if (messages.length === 0) return [];

  const ordered = [...messages].sort((a, b) => {
    if (a.turn_number !== b.turn_number) return a.turn_number - b.turn_number;
    const stepA = a.step_index ?? Number.MAX_SAFE_INTEGER;
    const stepB = b.step_index ?? Number.MAX_SAFE_INTEGER;
    if (stepA !== stepB) return stepA - stepB;
    return a.seq - b.seq;
  });

  // Group into atomic turns starting at each 'user' row (or matching turn_number > 0).
  const turns: AgentMessageRecord[][] = [];
  for (const msg of ordered) {
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn) {
      turns.push([msg]);
      continue;
    }
    const lastMsg = lastTurn[lastTurn.length - 1]!;
    const differentTurnNumber =
      msg.turn_number > 0 && lastMsg.turn_number > 0 && msg.turn_number !== lastMsg.turn_number;
    const startsNewUserTurn =
      msg.role === 'user' && !(msg.turn_number > 0 && msg.turn_number === lastMsg.turn_number);
    if (differentTurnNumber || startsNewUserTurn) {
      turns.push([msg]);
    } else {
      lastTurn.push(msg);
    }
  }

  // Retain complete turns from newest to oldest without exceeding maxMessages
  // (always keeping at least the newest complete turn).
  const selectedTurns: AgentMessageRecord[][] = [];
  let totalCount = 0;

  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (selectedTurns.length > 0 && totalCount + turn.length > maxMessages) {
      break;
    }
    selectedTurns.unshift(turn);
    totalCount += turn.length;
  }

  const flattened = selectedTurns.flat();

  // Safety check: guarantee every retained function_call has a matching function_result
  // AND every retained function_result has a matching earlier function_call.
  const callIds = new Set<string>();
  const resultCallIds = new Set<string>();
  for (const msg of flattened) {
    if (msg.role === 'function_call' && msg.tool_call_id) callIds.add(msg.tool_call_id);
    if (msg.role === 'function_result' && msg.tool_call_id) resultCallIds.add(msg.tool_call_id);
  }

  const validPairs = new Set<string>();
  for (const id of callIds) {
    if (resultCallIds.has(id)) validPairs.add(id);
  }

  return flattened.filter((msg) => {
    if (msg.role === 'function_call' || msg.role === 'function_result') {
      return Boolean(msg.tool_call_id && validPairs.has(msg.tool_call_id));
    }
    return true;
  });
}

/**
 * Reconstructs exact Interactions API `Array<Step>` from persisted `agent_messages` rows
 * for stateless `store: false` multi-turn requests.
 */
export function reconstructInteractionSteps(
  messages: readonly AgentMessageRecord[],
): InteractionStep[] {
  const windowed = selectHistoryWindow(messages, MAX_HISTORY_MESSAGES);
  const steps: InteractionStep[] = [];

  for (const msg of windowed) {
    const payload = msg.payload ?? {};

    if (msg.role === 'user') {
      if (msg.content) {
        steps.push({
          type: 'user_input',
          content: [{ type: 'text', text: msg.content }],
        });
      }
      continue;
    }

    if (msg.role === 'thought') {
      const signature =
        typeof payload.signature === 'string' && payload.signature.length > 0
          ? payload.signature
          : undefined;
      const summaryArr = Array.isArray(payload.summary)
        ? (payload.summary as Array<{ type: 'text'; text: string }>)
        : msg.content
          ? [{ type: 'text' as const, text: msg.content }]
          : undefined;
      steps.push({
        type: 'thought',
        ...(signature ? { signature } : {}),
        ...(summaryArr && summaryArr.length > 0 ? { summary: summaryArr } : {}),
      });
      continue;
    }

    if (msg.role === 'function_call') {
      if (msg.tool_call_id && msg.tool_name) {
        const args =
          payload.arguments && typeof payload.arguments === 'object' && !Array.isArray(payload.arguments)
            ? (payload.arguments as Record<string, unknown>)
            : {};
        steps.push({
          type: 'function_call',
          id: msg.tool_call_id,
          name: msg.tool_name,
          arguments: args,
        });
      }
      continue;
    }

    if (msg.role === 'function_result') {
      if (msg.tool_call_id) {
        const rawResult =
          typeof payload.raw_text === 'string'
            ? payload.raw_text
            : JSON.stringify(payload.result ?? {});
        steps.push({
          type: 'function_result',
          call_id: msg.tool_call_id,
          ...(msg.tool_name ? { name: msg.tool_name } : {}),
          ...(typeof payload.is_error === 'boolean' ? { is_error: payload.is_error } : {}),
          result: rawResult,
        });
      }
      continue;
    }

    if (msg.role === 'model') {
      const contentText =
        Array.isArray(payload.content) && payload.content.length > 0
          ? (payload.content as Array<{ type: 'text'; text: string }>)
          : msg.content
            ? [{ type: 'text' as const, text: msg.content }]
            : [];
      if (contentText.length > 0) {
        steps.push({
          type: 'model_output',
          content: contentText,
        });
      }
    }
  }

  return steps;
}

export async function createConversation(
  userId: string,
  title?: string,
  client?: pg.Pool | pg.PoolClient,
): Promise<ConversationRecord> {
  const db = client ?? requirePool(getPool());
  const res = await db.query(
    `INSERT INTO agent_conversations (user_id, title, state, active_constraints, expires_at)
     VALUES ($1, $2, 'IDLE', '{"excluded_allergens":[]}'::jsonb, NOW() + interval '24 hours')
     RETURNING *`,
    [userId, title ?? null],
  );
  return mapConversationRow(res.rows[0] as Parameters<typeof mapConversationRow>[0]);
}

export async function listConversations(userId: string): Promise<ConversationRecord[]> {
  const pool = requirePool(getPool());
  const res = await pool.query(
    `SELECT * FROM agent_conversations
     WHERE user_id = $1 AND expires_at > NOW()
     ORDER BY updated_at DESC
     LIMIT 30`,
    [userId],
  );
  return res.rows.map((r) => mapConversationRow(r as Parameters<typeof mapConversationRow>[0]));
}

export async function getConversationWithMessages(
  userId: string,
  conversationId: string,
): Promise<{
  conversation: ConversationRecord;
  messages: AgentMessageRecord[];
  nextTurnNumber: number;
}> {
  const pool = requirePool(getPool());
  const convRes = await pool.query(
    `SELECT * FROM agent_conversations WHERE id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  const convRow = convRes.rows[0];
  if (!convRow) {
    throw new AppError('NOT_FOUND', 404, 'Conversation not found.');
  }

  // Fetch a slightly wider buffer than MAX_HISTORY_MESSAGES so turn-safe windowing
  // never slices off the start of a retained tool-call turn!
  const fetchLimit = MAX_HISTORY_MESSAGES * 4;
  const msgRes = await pool.query<{
    id: string;
    conversation_id: string;
    seq: string;
    turn_number: number;
    step_index: number | null;
    step_type: InteractionStep['type'] | null;
    role: AgentMessageRole;
    content: string | null;
    tool_name: string | null;
    tool_call_id: string | null;
    payload: Record<string, unknown> | null;
    created_at: Date;
  }>(
    `SELECT id, conversation_id, seq::text, turn_number, step_index, step_type,
            role, content, tool_name, tool_call_id, payload, created_at
     FROM (
       SELECT * FROM agent_messages
       WHERE conversation_id = $1 AND user_id = $2
       ORDER BY turn_number DESC, step_index DESC NULLS FIRST, seq DESC
       LIMIT $3
     ) sub
     ORDER BY turn_number ASC, step_index ASC NULLS LAST, seq ASC`,
    [conversationId, userId, fetchLimit],
  );

  const mapped: AgentMessageRecord[] = msgRes.rows.map((m) => ({
    id: m.id,
    conversation_id: m.conversation_id,
    seq: Number(m.seq),
    turn_number: m.turn_number,
    step_index: m.step_index,
    step_type: m.step_type,
    role: m.role,
    content: m.content,
    tool_name: m.tool_name,
    tool_call_id: m.tool_call_id,
    payload: m.payload,
    created_at: m.created_at.toISOString(),
  }));

  const maxTurnRes = await pool.query<{ max_turn: number | null }>(
    `SELECT MAX(turn_number)::int AS max_turn
     FROM agent_messages
     WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  const nextTurnNumber = (maxTurnRes.rows[0]?.max_turn ?? 0) + 1;

  return {
    conversation: mapConversationRow(convRow as Parameters<typeof mapConversationRow>[0]),
    messages: selectHistoryWindow(mapped, MAX_HISTORY_MESSAGES),
    nextTurnNumber,
  };
}

export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  const pool = requirePool(getPool());
  const res = await pool.query(
    `DELETE FROM agent_conversations WHERE id = $1 AND user_id = $2 RETURNING id`,
    [conversationId, userId],
  );
  if (res.rowCount !== 1) {
    throw new AppError('NOT_FOUND', 404, 'Conversation not found.');
  }
}

export async function appendAgentMessage(params: {
  conversationId: string;
  userId: string;
  role: AgentMessageRole;
  turnNumber?: number;
  stepIndex?: number | null;
  stepType?: InteractionStep['type'] | null;
  content?: string | null;
  toolName?: string | null;
  toolCallId?: string | null;
  payload?: Record<string, unknown> | null;
}): Promise<void> {
  const pool = requirePool(getPool());
  await pool.query(
    `INSERT INTO agent_messages (
       conversation_id, user_id, role, turn_number, step_index, step_type,
       content, tool_name, tool_call_id, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      params.conversationId,
      params.userId,
      params.role,
      params.turnNumber ?? 0,
      params.stepIndex ?? null,
      params.stepType ?? null,
      params.content ?? null,
      params.toolName ?? null,
      params.toolCallId ?? null,
      params.payload ? JSON.stringify(params.payload) : null,
    ],
  );
}

export async function updateConversationState(
  conversationId: string,
  userId: string,
  patch: {
    state?: ConversationState;
    pending_confirmation_id?: string | null;
    pending_challenge_id?: string | null;
    pending_total?: number | null;
    pending_cart_hash?: string | null;
    active_constraints?: ConversationConstraints;
    prompted_at?: Date | null;
    title?: string | null;
  },
): Promise<ConversationRecord> {
  const pool = requirePool(getPool());
  const sets: string[] = ['updated_at = NOW()', "expires_at = NOW() + interval '24 hours'"];
  const values: unknown[] = [];

  if (patch.state !== undefined) {
    values.push(patch.state);
    sets.push(`state = $${values.length}`);
  }
  if (patch.pending_confirmation_id !== undefined) {
    values.push(patch.pending_confirmation_id);
    sets.push(`pending_confirmation_id = $${values.length}`);
  }
  if (patch.pending_challenge_id !== undefined) {
    values.push(patch.pending_challenge_id);
    sets.push(`pending_challenge_id = $${values.length}`);
  }
  if (patch.pending_total !== undefined) {
    values.push(patch.pending_total);
    sets.push(`pending_total = $${values.length}`);
  }
  if (patch.pending_cart_hash !== undefined) {
    values.push(patch.pending_cart_hash);
    sets.push(`pending_cart_hash = $${values.length}`);
  }
  if (patch.active_constraints !== undefined) {
    values.push(JSON.stringify(patch.active_constraints));
    sets.push(`active_constraints = $${values.length}::jsonb`);
  }
  if (patch.prompted_at !== undefined) {
    values.push(patch.prompted_at);
    sets.push(`prompted_at = $${values.length}`);
  }
  if (patch.title !== undefined) {
    values.push(patch.title);
    sets.push(`title = $${values.length}`);
  }

  values.push(conversationId, userId);
  const res = await pool.query(
    `UPDATE agent_conversations
     SET ${sets.join(', ')}
     WHERE id = $${values.length - 1} AND user_id = $${values.length}
     RETURNING *`,
    values,
  );
  if (!res.rows[0]) {
    throw new AppError('NOT_FOUND', 404, 'Conversation not found.');
  }
  return mapConversationRow(res.rows[0] as Parameters<typeof mapConversationRow>[0]);
}

export async function cleanupExpiredConversations(): Promise<number> {
  const pool = requirePool(getPool());
  const res = await pool.query(`DELETE FROM agent_conversations WHERE expires_at <= NOW()`);
  return res.rowCount ?? 0;
}
