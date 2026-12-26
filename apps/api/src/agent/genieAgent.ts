import { env } from '../config/env.js';
import { AppError } from '../errors.js';
import { getUserProfile } from '../services/authService.js';
import {
  detectPreferenceMemoryIntent,
  formatPreferenceMemoryForPrompt,
  getPreferenceMemory,
} from '../services/preferenceMemoryService.js';
import { parseConfirmationIntent } from './confirmationParser.js';
import {
  extractConstraintsFromText,
  mergeConversationConstraints,
} from './constraintExtractor.js';
import {
  appendAgentMessage,
  type ConversationRecord,
  createConversation,
  getConversationWithMessages,
  reconstructInteractionSteps,
  updateConversationState,
} from './conversationStore.js';
import {
  estimateCostUsd,
  GeminiInteractionsAdapter,
  type GenieModelAdapter,
  type InteractionStep,
  type TokenUsage,
} from './geminiClient.js';
import { connectGenieMcpClient } from './mcpClient.js';
import { buildGenieSystemPrompt, type ConversationState } from './systemPrompt.js';

// Per-conversation serialization lock prevents race conditions on concurrent messages.
const conversationLocks = new Map<string, Promise<unknown>>();

const MAX_TOOL_ITERATIONS = 8;

export type GenieEventType =
  | 'message_start'
  | 'text_delta'
  | 'tool_call_start'
  | 'tool_call_result'
  | 'clarification_required'
  | 'cart_update'
  | 'order_preview'
  | 'confirmation_required'
  | 'order_placed'
  | 'done'
  | 'error';

export interface GenieStreamEvent {
  type: GenieEventType;
  data: Record<string, unknown>;
}

export interface ToolTraceEntry {
  tool_name: string;
  arguments: Record<string, unknown>;
  is_error: boolean;
  result: Record<string, unknown>;
  latency_ms: number;
}

export interface GenieTurnResult {
  conversation_id: string;
  reply: string;
  state: ConversationState;
  tool_trace: ToolTraceEntry[];
  model: string;
  is_mock_model: boolean;
  model_calls: number;
  tool_calls: number;
  usage: TokenUsage;
  estimated_cost_usd: number | null;
  pricing_note: string;
  latency_ms: number;
  memory_used?: boolean;
}

async function withConversationLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = conversationLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  conversationLocks.set(key, tail);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (conversationLocks.get(key) === tail) {
      conversationLocks.delete(key);
    }
  }
}

/**
 * Applies persisted explicit conversation constraints into MCP tool arguments
 * so the LLM can never silently drop a user's budget, allergen, diet, or ETA requirement.
 */
function enrichToolArgsWithConstraints(
  toolName: string,
  args: Record<string, unknown>,
  conv: ConversationRecord,
): Record<string, unknown> {
  const next = { ...args };
  const c = conv.active_constraints;

  if (toolName === 'search_restaurants' || toolName === 'get_menu') {
    if (c.diet && next.diet === undefined) next.diet = c.diet;
    if (c.excluded_allergens.length > 0) {
      const existing = Array.isArray(next.exclude_allergens)
        ? (next.exclude_allergens as string[])
        : [];
      next.exclude_allergens = [...new Set([...existing, ...c.excluded_allergens])];
    }
    if (c.max_total !== undefined && next.max_total === undefined) next.max_total = c.max_total;
    if (c.max_price !== undefined && next.max_price === undefined) next.max_price = c.max_price;
    if (c.max_eta_minutes !== undefined && next.max_eta_minutes === undefined) {
      next.max_eta_minutes = c.max_eta_minutes;
    }
    if (c.min_spice !== undefined && next.min_spice === undefined) next.min_spice = c.min_spice;
    if (c.max_spice !== undefined && next.max_spice === undefined) next.max_spice = c.max_spice;
  }

  if (toolName === 'add_to_cart' || toolName === 'preview_order') {
    const existingConstraints =
      next.constraints && typeof next.constraints === 'object' && !Array.isArray(next.constraints)
        ? ({ ...(next.constraints as Record<string, unknown>) })
        : {};
    if (c.excluded_allergens.length > 0) {
      const cur = Array.isArray(existingConstraints.extra_excluded_allergens)
        ? (existingConstraints.extra_excluded_allergens as string[])
        : [];
      existingConstraints.extra_excluded_allergens = [...new Set([...cur, ...c.excluded_allergens])];
    }
    if (c.max_total !== undefined && existingConstraints.max_total === undefined) {
      existingConstraints.max_total = c.max_total;
    }
    if (c.max_eta_minutes !== undefined && existingConstraints.max_eta_minutes === undefined) {
      existingConstraints.max_eta_minutes = c.max_eta_minutes;
    }
    if (c.diet && existingConstraints.diet_override === undefined) {
      existingConstraints.diet_override = c.diet;
    }
    if (Object.keys(existingConstraints).length > 0 && args.mode !== 'clear') {
      next.constraints = existingConstraints;
    }
  }

  return next;
}

/**
 * IMPORTANT ARCHITECTURAL BOUNDARY:
 * This module MUST NEVER import catalogService, cartService, guardrailService,
 * confirmationService, or orderService. Every catalog, cart, preview, order,
 * tracking, and cancellation action executes through the real Streamable HTTP
 * MCP client connected to /mcp with the authenticated user's Bearer JWT.
 */
export async function runGenieTurn(params: {
  userId: string;
  bearerToken: string;
  message: string;
  conversationId?: string;
  mcpUrl?: string;
  modelAdapter?: GenieModelAdapter;
  onEvent?: (event: GenieStreamEvent) => void;
}): Promise<GenieTurnResult> {
  const emit = (type: GenieEventType, data: Record<string, unknown>) => {
    params.onEvent?.({ type, data });
  };

  const lockKey = `${params.userId}:${params.conversationId ?? 'new'}`;

  return withConversationLock(lockKey, async () => {
    const startedAt = Date.now();
    const profile = await getUserProfile(params.userId);

    // Load existing conversation (strictly user-scoped) or create a fresh one.
    let loaded = params.conversationId
      ? await getConversationWithMessages(params.userId, params.conversationId)
      : null;

    if (!loaded) {
      const created = await createConversation(
        params.userId,
        params.message.trim().slice(0, 60) || 'New conversation',
      );
      loaded = { conversation: created, messages: [], nextTurnNumber: 1 };
    }

    let conv = loaded.conversation;
    const historyMessages = loaded.messages;
    const turnNumber = loaded.nextTurnNumber;
    let stepIndex = 0;

    // Extract & merge explicit constraints deterministically before Gemini sees the turn.
    const extracted = extractConstraintsFromText(params.message);
    const mergedConstraints = mergeConversationConstraints(
      conv.active_constraints,
      extracted,
      profile.diet,
    );
    conv = await updateConversationState(conv.id, params.userId, {
      active_constraints: mergedConstraints,
    });

    // Read-only advisory preference memory derived strictly from this user's own order history.
    // Returns empty summary immediately when disabled or when the user has no eligible orders.
    const preferenceMemory = await getPreferenceMemory(params.userId, {
      constraintDiet: conv.active_constraints.diet ?? null,
      constraintAllergens: conv.active_constraints.excluded_allergens,
      explicitMaxPrice: conv.active_constraints.max_price ?? null,
      explicitMaxTotal: conv.active_constraints.max_total ?? null,
      explicitMaxSpice: conv.active_constraints.max_spice ?? null,
    });
    const preferenceMemoryBlock = formatPreferenceMemoryForPrompt(preferenceMemory);
    const memoryUsed =
      Boolean(preferenceMemoryBlock) && detectPreferenceMemoryIntent(params.message);

    emit('message_start', {
      conversation_id: conv.id,
      state: conv.state,
      memory_used: memoryUsed,
      memory_confidence: preferenceMemory.confidence,
    });

    // Persist user_input step (never stores JWTs or API keys).
    await appendAgentMessage({
      conversationId: conv.id,
      userId: params.userId,
      role: 'user',
      turnNumber,
      stepIndex: stepIndex++,
      stepType: 'user_input',
      content: params.message,
    });

    // Deterministic server-side confirmation intent gate.
    const confirmIntent = parseConfirmationIntent(params.message, conv.pending_total);
    let allowHighValueConfirmThisTurn = false;
    let allowPlaceOrderThisTurn = false;

    if (conv.state === 'AWAITING_HIGH_VALUE_CONFIRM') {
      if (confirmIntent === 'HIGH_VALUE_AFFIRMATIVE') {
        allowHighValueConfirmThisTurn = true;
      } else if (confirmIntent === 'NEGATIVE') {
        conv = await updateConversationState(conv.id, params.userId, {
          state: 'IDLE',
          pending_confirmation_id: null,
          pending_challenge_id: null,
          pending_total: null,
          pending_cart_hash: null,
          prompted_at: null,
        });
      } else {
        const reply = `Your order total is ₹${conv.pending_total ?? 'over ₹2,000'}, which requires explicit high-value approval before I can proceed. Please reply clearly, e.g. "Yes, I approve ₹${conv.pending_total}", or say "cancel" to modify your cart.`;
        emit('confirmation_required', {
          stage: 'AWAITING_HIGH_VALUE_CONFIRM',
          total: conv.pending_total,
          challenge_id: conv.pending_challenge_id,
          reason: 'Explicit high-value amount confirmation is required.',
        });
        emit('text_delta', { text: reply });
        await appendAgentMessage({
          conversationId: conv.id,
          userId: params.userId,
          role: 'model',
          turnNumber,
          stepIndex,
          stepType: 'model_output',
          content: reply,
          payload: { content: [{ type: 'text', text: reply }] },
        });
        const latencyMs = Date.now() - startedAt;
        const costInfo = estimateCostUsd({ input_tokens: 0, output_tokens: 0, total_tokens: 0 });
        emit('done', {
          conversation_id: conv.id,
          state: conv.state,
          tool_calls: 0,
          latency_ms: latencyMs,
        });
        return {
          conversation_id: conv.id,
          reply,
          state: conv.state,
          tool_trace: [],
          model: params.modelAdapter?.modelName ?? env.GEMINI_MODEL,
          is_mock_model: Boolean(params.modelAdapter?.isMock),
          model_calls: 0,
          tool_calls: 0,
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          ...costInfo,
          latency_ms: latencyMs,
        };
      }
    } else if (conv.state === 'AWAITING_ORDER_CONFIRM') {
      if (confirmIntent === 'AFFIRMATIVE' || confirmIntent === 'HIGH_VALUE_AFFIRMATIVE') {
        allowPlaceOrderThisTurn = true;
      } else if (confirmIntent === 'NEGATIVE') {
        conv = await updateConversationState(conv.id, params.userId, {
          state: 'IDLE',
          pending_confirmation_id: null,
          pending_challenge_id: null,
          pending_total: null,
          pending_cart_hash: null,
          prompted_at: null,
        });
      } else if (confirmIntent === 'AMBIGUOUS') {
        const reply = `I haven't placed the order yet because your reply wasn't an explicit confirmation. Would you like me to place your order for ₹${conv.pending_total ?? ''}? Please reply "Yes, place the order" or tell me what to change.`;
        emit('confirmation_required', {
          stage: 'AWAITING_ORDER_CONFIRM',
          total: conv.pending_total,
          confirmation_id: conv.pending_confirmation_id,
          reason: 'Ambiguous reply is not accepted as order confirmation.',
        });
        emit('text_delta', { text: reply });
        await appendAgentMessage({
          conversationId: conv.id,
          userId: params.userId,
          role: 'model',
          turnNumber,
          stepIndex,
          stepType: 'model_output',
          content: reply,
          payload: { content: [{ type: 'text', text: reply }] },
        });
        const latencyMs = Date.now() - startedAt;
        const costInfo = estimateCostUsd({ input_tokens: 0, output_tokens: 0, total_tokens: 0 });
        emit('done', {
          conversation_id: conv.id,
          state: conv.state,
          tool_calls: 0,
          latency_ms: latencyMs,
        });
        return {
          conversation_id: conv.id,
          reply,
          state: conv.state,
          tool_trace: [],
          model: params.modelAdapter?.modelName ?? env.GEMINI_MODEL,
          is_mock_model: Boolean(params.modelAdapter?.isMock),
          model_calls: 0,
          tool_calls: 0,
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          ...costInfo,
          latency_ms: latencyMs,
        };
      }
    }

    const adapter = params.modelAdapter ?? new GeminiInteractionsAdapter();
    const mcpConn = await connectGenieMcpClient(params.bearerToken, params.mcpUrl);

    const toolTrace: ToolTraceEntry[] = [];
    const totalUsage: TokenUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
    let modelCalls = 0;
    let finalReply = '';
    let previewedThisTurn = false;

    try {
      // Stateless Interactions mode (store: false): reconstruct full ordered Array<Step>
      // (user_input, thought + signature, function_call, function_result, model_output)
      // strictly from persisted Supabase agent_messages. Never relies on previous_interaction_id.
      const inputItems: InteractionStep[] = reconstructInteractionSteps(historyMessages);
      inputItems.push({
        type: 'user_input',
        content: [{ type: 'text', text: params.message }],
      });

      for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
        const systemInstruction = buildGenieSystemPrompt({
          state: conv.state,
          pendingConfirmationId: conv.pending_confirmation_id,
          pendingChallengeId: conv.pending_challenge_id,
          pendingTotal: conv.pending_total,
          activeConstraints: conv.active_constraints,
          allowHighValueConfirmThisTurn,
          allowPlaceOrderThisTurn,
          preferenceMemoryBlock,
          preferenceMemoryConfidence: preferenceMemory.confidence,
        });

        modelCalls += 1;
        const modelTurn = await adapter.generateTurn({
          systemInstruction,
          input: inputItems,
          tools: mcpConn.tools,
          model: adapter.modelName,
          onTextDelta: (delta) => emit('text_delta', { text: delta }),
        });

        totalUsage.input_tokens += modelTurn.usage.input_tokens;
        totalUsage.output_tokens += modelTurn.usage.output_tokens;
        totalUsage.total_tokens += modelTurn.usage.total_tokens;

        if (modelTurn.text) {
          finalReply = finalReply ? `${finalReply}\n${modelTurn.text}` : modelTurn.text;
        }

        // Preserve exact model-generated step order (thought -> function_call -> model_output).
        // If a simplified mock adapter omits `steps`, synthesize equivalent typed steps.
        const returnedSteps: InteractionStep[] =
          modelTurn.steps && modelTurn.steps.length > 0
            ? modelTurn.steps
            : [
                ...(modelTurn.text
                  ? [
                      {
                        type: 'model_output' as const,
                        content: [{ type: 'text' as const, text: modelTurn.text }],
                      },
                    ]
                  : []),
                ...modelTurn.functionCalls.map((fc) => ({
                  type: 'function_call' as const,
                  id: fc.id,
                  name: fc.name,
                  arguments: fc.arguments,
                })),
              ];

        const pendingToolCalls: Array<Extract<InteractionStep, { type: 'function_call' }>> = [];

        for (const step of returnedSteps) {
          inputItems.push(step);

          if (step.type === 'thought') {
            const summaryText = (step.summary ?? []).map((s) => s.text).join('');
            await appendAgentMessage({
              conversationId: conv.id,
              userId: params.userId,
              role: 'thought',
              turnNumber,
              stepIndex: stepIndex++,
              stepType: 'thought',
              content: summaryText || null,
              payload: {
                ...(step.signature ? { signature: step.signature } : {}),
                ...(step.summary ? { summary: step.summary } : {}),
              },
            });
          } else if (step.type === 'model_output') {
            const text = step.content.map((c) => c.text).join('');
            await appendAgentMessage({
              conversationId: conv.id,
              userId: params.userId,
              role: 'model',
              turnNumber,
              stepIndex: stepIndex++,
              stepType: 'model_output',
              content: text,
              payload: {
                content: step.content,
                model: adapter.modelName,
                usage: modelTurn.usage,
              },
            });
          } else if (step.type === 'function_call') {
            pendingToolCalls.push(step);
            await appendAgentMessage({
              conversationId: conv.id,
              userId: params.userId,
              role: 'function_call',
              turnNumber,
              stepIndex: stepIndex++,
              stepType: 'function_call',
              toolName: step.name,
              toolCallId: step.id,
              payload: { arguments: step.arguments },
            });
          }
        }

        if (pendingToolCalls.length === 0) {
          break;
        }

        // Execute every requested function call via the REAL /mcp client and persist its matching function_result.
        for (const call of pendingToolCalls) {
          const callStart = Date.now();
          let blockedReason: string | null = null;
          let toolArgs = enrichToolArgsWithConstraints(call.name, call.arguments, conv);

          if (!mcpConn.allowedToolNames.has(call.name)) {
            blockedReason = `Tool "${call.name}" is not allowed.`;
          } else if (call.name === 'preview_order' && toolArgs.challenge_id !== undefined) {
            if (previewedThisTurn) {
              blockedReason =
                'Cannot complete high-value confirmation in the same turn as preview_order. Wait for explicit user approval.';
            } else if (
              conv.state !== 'AWAITING_HIGH_VALUE_CONFIRM' ||
              !allowHighValueConfirmThisTurn ||
              toolArgs.challenge_id !== conv.pending_challenge_id
            ) {
              blockedReason =
                'High-value confirmation requires a subsequent explicit user approval matching the active challenge_id.';
            }
          } else if (call.name === 'place_order') {
            if (previewedThisTurn) {
              blockedReason =
                'Cannot call place_order in the same turn as preview_order. Wait for explicit user confirmation.';
            } else if (conv.state !== 'AWAITING_ORDER_CONFIRM' || !allowPlaceOrderThisTurn) {
              blockedReason =
                'place_order is blocked until the user explicitly confirms the preview in a subsequent turn.';
            } else {
              toolArgs = { confirmation_id: conv.pending_confirmation_id };
            }
          }

          emit('tool_call_start', {
            tool_name: call.name,
            status: 'running',
            call_id: call.id,
          });

          let mcpResult;
          if (blockedReason) {
            mcpResult = {
              isError: true,
              data: {
                error: {
                  code: 'CONFIRMATION_GATE_BLOCKED',
                  message: blockedReason,
                },
              },
              rawText: JSON.stringify({
                error: {
                  code: 'CONFIRMATION_GATE_BLOCKED',
                  message: blockedReason,
                },
              }),
            };
          } else {
            mcpResult = await mcpConn.callTool(call.name, toolArgs);
          }

          const callLatency = Date.now() - callStart;
          toolTrace.push({
            tool_name: call.name,
            arguments: toolArgs,
            is_error: mcpResult.isError,
            result: mcpResult.data,
            latency_ms: callLatency,
          });

          emit('tool_call_result', {
            tool_name: call.name,
            call_id: call.id,
            status: mcpResult.isError ? 'error' : 'completed',
            latency_ms: callLatency,
          });

          const resultStep: Extract<InteractionStep, { type: 'function_result' }> = {
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            is_error: mcpResult.isError,
            result: mcpResult.rawText,
          };
          inputItems.push(resultStep);

          await appendAgentMessage({
            conversationId: conv.id,
            userId: params.userId,
            role: 'function_result',
            turnNumber,
            stepIndex: stepIndex++,
            stepType: 'function_result',
            toolName: call.name,
            toolCallId: call.id,
            payload: {
              is_error: mcpResult.isError,
              result: mcpResult.data,
              raw_text: mcpResult.rawText,
            },
          });

          // Synchronize server-side conversation state machine from REAL MCP tool outputs.
          if (!mcpResult.isError) {
            if (call.name === 'add_to_cart') {
              emit('cart_update', { cart: mcpResult.data });
              if (conv.state !== 'IDLE') {
                conv = await updateConversationState(conv.id, params.userId, {
                  state: 'IDLE',
                  pending_confirmation_id: null,
                  pending_challenge_id: null,
                  pending_total: null,
                  pending_cart_hash: null,
                  prompted_at: null,
                });
                allowHighValueConfirmThisTurn = false;
                allowPlaceOrderThisTurn = false;
              }
            } else if (call.name === 'preview_order') {
              previewedThisTurn = true;
              const status = mcpResult.data.status;
              const total =
                typeof mcpResult.data.total === 'number' ? mcpResult.data.total : null;
              const cartHash =
                typeof mcpResult.data.cart_hash === 'string' ? mcpResult.data.cart_hash : null;
              emit('order_preview', { preview: mcpResult.data });

              if (status === 'AWAITING_HIGH_VALUE_CONFIRM') {
                const challengeId = mcpResult.data.challenge_id as string;
                const confId = mcpResult.data.confirmation_id as string;
                conv = await updateConversationState(conv.id, params.userId, {
                  state: 'AWAITING_HIGH_VALUE_CONFIRM',
                  pending_confirmation_id: confId,
                  pending_challenge_id: challengeId,
                  pending_total: total,
                  pending_cart_hash: cartHash,
                  prompted_at: new Date(),
                });
                allowHighValueConfirmThisTurn = false;
                allowPlaceOrderThisTurn = false;
                emit('confirmation_required', {
                  stage: 'AWAITING_HIGH_VALUE_CONFIRM',
                  total,
                  challenge_id: challengeId,
                });
              } else if (status === 'READY') {
                const finalConfId =
                  (mcpResult.data.final_confirmation_id as string | undefined) ??
                  (mcpResult.data.confirmation_id as string);
                conv = await updateConversationState(conv.id, params.userId, {
                  state: 'AWAITING_ORDER_CONFIRM',
                  pending_confirmation_id: finalConfId,
                  pending_challenge_id: null,
                  pending_total: total,
                  pending_cart_hash: cartHash,
                  prompted_at: new Date(),
                });
                allowHighValueConfirmThisTurn = false;
                allowPlaceOrderThisTurn = false;
                emit('confirmation_required', {
                  stage: 'AWAITING_ORDER_CONFIRM',
                  total,
                  confirmation_id: finalConfId,
                });
              }
            } else if (call.name === 'place_order') {
              emit('order_placed', { order: mcpResult.data.order });
              conv = await updateConversationState(conv.id, params.userId, {
                state: 'IDLE',
                pending_confirmation_id: null,
                pending_challenge_id: null,
                pending_total: null,
                pending_cart_hash: null,
                prompted_at: null,
              });
              allowPlaceOrderThisTurn = false;
            }
          }
        }
      }

      if (!finalReply) {
        const lowerMsg = params.message.toLowerCase();
        const allergenKeywords: Record<string, RegExp> = {
          egg: /\b(?:egg|eggs|omelette|anda)\b/i,
          shellfish: /\b(?:prawn|prawns|shrimp|crab|lobster|shellfish)\b/i,
          peanut: /\b(?:peanut|peanuts|groundnut|chikki)\b/i,
          dairy: /\b(?:dairy|milk|cheese|paneer|butter|cream|curd|ghee|lassi)\b/i,
          gluten: /\b(?:gluten|wheat|roti|naan|paratha|pasta|bread)\b/i,
          soy: /\b(?:soy|soya|tofu|chinese|noodles|manchurian)\b/i,
          tree_nut: /\b(?:almond|cashew|pistachio|walnut|kaju|badam|nut|nuts)\b/i,
        };
        const combinedAllergens = [
          ...new Set([
            ...profile.allergens.map((a) => a.toLowerCase()),
            ...conv.active_constraints.excluded_allergens.map((a) => a.toLowerCase()),
          ]),
        ];
        const matchedAllergen = combinedAllergens.find((a) => {
          const rx = allergenKeywords[a];
          return rx ? rx.test(lowerMsg) : lowerMsg.includes(a);
        });

        finalReply = matchedAllergen
          ? `I cannot add or order that item because it conflicts with your ${matchedAllergen.replace('_', ' ')} allergen restriction. I can help you find safe, ${matchedAllergen.replace('_', ' ')}-free alternatives in your city instead — which cuisine would you prefer?`
          : 'I checked your request with Twiggy. Could you clarify what dish or action you would like next?';
        emit('clarification_required', { question: finalReply });
        emit('text_delta', { text: finalReply });
        await appendAgentMessage({
          conversationId: conv.id,
          userId: params.userId,
          role: 'model',
          turnNumber,
          stepIndex: stepIndex++,
          stepType: 'model_output',
          content: finalReply,
          payload: { content: [{ type: 'text', text: finalReply }] },
        });
      } else if (conv.state === 'IDLE' && /\?\s*$/.test(finalReply.trim())) {
        emit('clarification_required', { question: finalReply.trim() });
      }

      const latencyMs = Date.now() - startedAt;
      const costInfo = estimateCostUsd(totalUsage);

      emit('done', {
        conversation_id: conv.id,
        state: conv.state,
        model: adapter.modelName,
        model_calls: modelCalls,
        tool_calls: toolTrace.length,
        memory_used: memoryUsed,
        usage: totalUsage,
        ...costInfo,
        latency_ms: latencyMs,
      });

      return {
        conversation_id: conv.id,
        reply: finalReply,
        state: conv.state,
        tool_trace: toolTrace,
        model: adapter.modelName,
        is_mock_model: adapter.isMock,
        model_calls: modelCalls,
        tool_calls: toolTrace.length,
        memory_used: memoryUsed,
        usage: totalUsage,
        ...costInfo,
        latency_ms: latencyMs,
      };
    } catch (err) {
      const safeMessage =
        err instanceof AppError
          ? err.message
          : 'Genie encountered an error while processing your request.';
      emit('error', {
        code: err instanceof AppError ? err.code : 'INTERNAL_ERROR',
        message: safeMessage,
      });
      throw err;
    } finally {
      await mcpConn.close().catch(() => undefined);
    }
  });
}
