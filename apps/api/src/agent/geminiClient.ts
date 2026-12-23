import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.js';
import { AppError } from '../errors.js';
import type { GeminiFunctionDeclaration } from './mcpClient.js';

export interface AgentFunctionCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

/**
 * Exact typed Interactions API Step shapes persisted & replayed for stateless `store: false` mode.
 * Matches @google/genai v3.12.0 `Step` union (`user_input`, `thought`, `function_call`, `function_result`, `model_output`).
 */
export type InteractionStep =
  | {
      type: 'user_input';
      content: Array<{ type: 'text'; text: string }>;
    }
  | {
      type: 'model_output';
      content: Array<{ type: 'text'; text: string }>;
    }
  | {
      type: 'thought';
      signature?: string;
      summary?: Array<{ type: 'text'; text: string }>;
    }
  | {
      type: 'function_call';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      type: 'function_result';
      call_id: string;
      name?: string;
      is_error?: boolean;
      result: string;
    };

export interface ModelTurnResponse {
  text: string;
  functionCalls: AgentFunctionCall[];
  /**
   * Exact ordered model-generated steps (thought, function_call, model_output) returned in this turn.
   * Must be persisted and replayed verbatim in stateless `store: false` conversations.
   */
  steps?: InteractionStep[];
  interactionId: string | null;
  usage: TokenUsage;
  model: string;
}

export interface ModelTurnRequest {
  systemInstruction: string;
  input: InteractionStep[];
  tools: GeminiFunctionDeclaration[];
  model: string;
  temperature?: number;
  timeoutMs?: number;
  onTextDelta?: (delta: string) => void;
}

export interface GenieModelAdapter {
  readonly modelName: string;
  readonly isMock: boolean;
  generateTurn(request: ModelTurnRequest): Promise<ModelTurnResponse>;
}

const MAX_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 30_000;

export type GeminiErrorCategory =
  | 'INVALID_API_KEY'
  | 'MODEL_UNAVAILABLE'
  | 'QUOTA_OR_RATE_LIMIT'
  | 'TIMEOUT'
  | 'UNKNOWN';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getHttpStatus(error: unknown): number | null {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return null;
}

export function classifyGeminiError(error: unknown): GeminiErrorCategory {
  const status = getHttpStatus(error);
  const message = error instanceof Error ? error.message : String(error ?? '');

  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(message)) {
    return 'INVALID_API_KEY';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(message)) {
    return 'QUOTA_OR_RATE_LIMIT';
  }
  if (status === 404 || /model.*not found|retired|not supported for/i.test(message)) {
    return 'MODEL_UNAVAILABLE';
  }
  if (/AbortError|TimeoutError|timed out|ETIMEDOUT/i.test(message)) {
    return 'TIMEOUT';
  }
  return 'UNKNOWN';
}

function isRetryableError(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (error instanceof Error) {
    return /ECONNRESET|ETIMEDOUT|fetch failed|rate limit|429|503/i.test(error.message);
  }
  return false;
}

function extractUsage(rawUsage: unknown): TokenUsage {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  }
  const u = rawUsage as Record<string, unknown>;
  const input =
    typeof u.total_input_tokens === 'number'
      ? u.total_input_tokens
      : typeof u.initial_input_tokens === 'number'
        ? u.initial_input_tokens
        : typeof u.input_tokens === 'number'
          ? u.input_tokens
          : 0;
  const output =
    typeof u.total_output_tokens === 'number'
      ? u.total_output_tokens
      : typeof u.output_tokens === 'number'
        ? u.output_tokens
        : 0;
  const total = typeof u.total_tokens === 'number' ? u.total_tokens : input + output;
  return { input_tokens: input, output_tokens: output, total_tokens: total };
}

/**
 * Estimates cost strictly when explicit pricing env vars are configured.
 * Returns null rather than inventing prices or reporting an unknown cost as $0.
 */
export function estimateCostUsd(usage: TokenUsage): {
  estimated_cost_usd: number | null;
  pricing_note: string;
} {
  const inRate = env.GEMINI_INPUT_COST_PER_1M_USD;
  const outRate = env.GEMINI_OUTPUT_COST_PER_1M_USD;
  if (inRate === undefined || outRate === undefined) {
    return {
      estimated_cost_usd: null,
      pricing_note:
        'Cost not estimated because GEMINI_INPUT_COST_PER_1M_USD / GEMINI_OUTPUT_COST_PER_1M_USD are not configured.',
    };
  }
  const cost = (usage.input_tokens * inRate + usage.output_tokens * outRate) / 1_000_000;
  return {
    estimated_cost_usd: Number(cost.toFixed(6)),
    pricing_note: `Estimated from configured rates ($${inRate}/1M input, $${outRate}/1M output).`,
  };
}

/**
 * Production Gemini adapter using Google's official @google/genai v3 Interactions API
 * with streaming (`stream: true`), stateless `store: false`, full ordered Step preservation
 * (`thought`, `function_call`, `model_output`), bounded 429/503 retries, and timeouts.
 */
export class GeminiInteractionsAdapter implements GenieModelAdapter {
  public readonly modelName: string;
  public readonly isMock = false;
  private readonly ai: GoogleGenAI;

  constructor(apiKey?: string, modelName?: string) {
    const resolvedKey = apiKey ?? env.GEMINI_API_KEY;
    if (!resolvedKey) {
      throw new Error('GEMINI_API_KEY is not configured in .env.');
    }
    this.modelName = modelName ?? env.GEMINI_MODEL;
    this.ai = new GoogleGenAI({ apiKey: resolvedKey });
  }

  async generateTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let lastError: unknown;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const signal = AbortSignal.timeout(timeoutMs);

        // Stateless mode (`store: false`): pass full ordered Array<Step> and never rely on previous_interaction_id.
        const stream = await this.ai.interactions.create(
          {
            model: request.model || this.modelName,
            system_instruction: request.systemInstruction,
            input: request.input as never,
            tools: request.tools as never,
            stream: true,
            store: false,
            generation_config: {
              temperature: request.temperature ?? 0,
            } as never,
          },
          { signal },
        );

        let fullText = '';
        let interactionId: string | null = null;
        let usage: TokenUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

        interface StepAccumulator {
          index: number;
          type: 'thought' | 'model_output' | 'function_call';
          textChunks: string[];
          signature?: string;
          summaryTexts: string[];
          callId?: string;
          callName?: string;
          argsObj: Record<string, unknown>;
          argsChunks: string[];
        }

        const stepAccumulators = new Map<number, StepAccumulator>();

        const ensureAcc = (
          index: number,
          type: StepAccumulator['type'],
        ): StepAccumulator => {
          const existing = stepAccumulators.get(index);
          if (existing) return existing;
          const created: StepAccumulator = {
            index,
            type,
            textChunks: [],
            summaryTexts: [],
            argsObj: {},
            argsChunks: [],
          };
          stepAccumulators.set(index, created);
          return created;
        };

        for await (const event of stream as AsyncIterable<Record<string, unknown>>) {
          const eventType = event.event_type;

          if (eventType === 'interaction.created') {
            const inter = event.interaction as { id?: string } | undefined;
            if (inter?.id) interactionId = inter.id;
            continue;
          }

          if (eventType === 'step.start') {
            const idx = typeof event.index === 'number' ? event.index : stepAccumulators.size;
            const step = event.step as
              | {
                  type?: string;
                  id?: string;
                  name?: string;
                  arguments?: Record<string, unknown>;
                  signature?: string;
                  summary?: Array<{ type?: string; text?: string }>;
                  content?: Array<{ type?: string; text?: string }>;
                }
              | undefined;

            if (step?.type === 'thought') {
              const acc = ensureAcc(idx, 'thought');
              if (typeof step.signature === 'string') acc.signature = step.signature;
              if (Array.isArray(step.summary)) {
                for (const item of step.summary) {
                  if (item?.type === 'text' && typeof item.text === 'string') {
                    acc.summaryTexts.push(item.text);
                  }
                }
              }
            } else if (step?.type === 'function_call') {
              const acc = ensureAcc(idx, 'function_call');
              acc.callId = step.id ?? `call_${idx}_${Date.now()}`;
              acc.callName = step.name ?? '';
              acc.argsObj = step.arguments ?? {};
            } else if (step?.type === 'model_output') {
              const acc = ensureAcc(idx, 'model_output');
              if (Array.isArray(step.content)) {
                for (const item of step.content) {
                  if (item?.type === 'text' && typeof item.text === 'string') {
                    acc.textChunks.push(item.text);
                    fullText += item.text;
                    request.onTextDelta?.(item.text);
                  }
                }
              }
            }
            continue;
          }

          if (eventType === 'step.delta') {
            const idx = typeof event.index === 'number' ? event.index : 0;
            const delta = event.delta as
              | {
                  type?: string;
                  text?: string;
                  arguments?: string;
                  signature?: string;
                  content?: { type?: string; text?: string };
                }
              | undefined;

            if (delta?.type === 'text' && typeof delta.text === 'string') {
              const acc = ensureAcc(idx, 'model_output');
              acc.textChunks.push(delta.text);
              fullText += delta.text;
              request.onTextDelta?.(delta.text);
            } else if (delta?.type === 'arguments_delta' && typeof delta.arguments === 'string') {
              const acc = ensureAcc(idx, 'function_call');
              acc.argsChunks.push(delta.arguments);
            } else if (delta?.type === 'thought_signature' && typeof delta.signature === 'string') {
              const acc = ensureAcc(idx, 'thought');
              acc.signature = (acc.signature ?? '') + delta.signature;
            } else if (
              delta?.type === 'thought_summary' &&
              delta.content?.type === 'text' &&
              typeof delta.content.text === 'string'
            ) {
              const acc = ensureAcc(idx, 'thought');
              acc.summaryTexts.push(delta.content.text);
            }
            continue;
          }

          if (eventType === 'step.stop') {
            if (event.usage || event.step_usage) {
              const u = extractUsage(event.usage ?? event.step_usage);
              if (u.total_tokens > 0) usage = u;
            }
            continue;
          }

          if (eventType === 'interaction.completed') {
            const inter = event.interaction as { id?: string; usage?: unknown } | undefined;
            if (inter?.id) interactionId = inter.id;
            if (inter?.usage) usage = extractUsage(inter.usage);
          }
        }

        // Emit steps strictly in their original 0-based stream index order.
        const sorted = [...stepAccumulators.values()].sort((a, b) => a.index - b.index);
        const steps: InteractionStep[] = [];
        const functionCalls: AgentFunctionCall[] = [];

        for (const acc of sorted) {
          if (acc.type === 'thought') {
            const summaryText = acc.summaryTexts.join('');
            const thoughtStep: Extract<InteractionStep, { type: 'thought' }> = {
              type: 'thought',
              ...(acc.signature ? { signature: acc.signature } : {}),
              ...(summaryText ? { summary: [{ type: 'text', text: summaryText }] } : {}),
            };
            steps.push(thoughtStep);
          } else if (acc.type === 'model_output') {
            const text = acc.textChunks.join('');
            if (text) {
              steps.push({
                type: 'model_output',
                content: [{ type: 'text', text }],
              });
            }
          } else if (acc.type === 'function_call' && acc.callName) {
            let finalArgs = acc.argsObj;
            if (acc.argsChunks.length > 0) {
              const joined = acc.argsChunks.join('');
              try {
                finalArgs = JSON.parse(joined) as Record<string, unknown>;
              } catch {
                finalArgs = acc.argsObj;
              }
            }
            const callId = acc.callId ?? `call_${acc.index}_${Date.now()}`;
            const callStep: Extract<InteractionStep, { type: 'function_call' }> = {
              type: 'function_call',
              id: callId,
              name: acc.callName,
              arguments: finalArgs,
            };
            steps.push(callStep);
            functionCalls.push({
              id: callId,
              name: acc.callName,
              arguments: finalArgs,
            });
          }
        }

        return {
          text: fullText,
          functionCalls,
          steps,
          interactionId,
          usage,
          model: request.model || this.modelName,
        };
      } catch (err) {
        lastError = err;
        if (attempt < MAX_RETRIES && isRetryableError(err)) {
          await sleep(500 * Math.pow(2, attempt));
          continue;
        }
        const category = classifyGeminiError(err);
        if (category === 'INVALID_API_KEY') {
          throw new AppError(
            'INTERNAL_ERROR',
            502,
            'Gemini API key is invalid. Please configure a valid GEMINI_API_KEY in .env.',
            { category },
          );
        }
        if (category === 'MODEL_UNAVAILABLE') {
          throw new AppError(
            'INTERNAL_ERROR',
            502,
            `Configured Gemini model "${request.model || this.modelName}" is unavailable or does not support the Interactions API.`,
            { category, model: request.model || this.modelName },
          );
        }
        if (category === 'QUOTA_OR_RATE_LIMIT') {
          throw new AppError(
            'INTERNAL_ERROR',
            429,
            'Gemini API quota or rate limit exceeded. Please retry shortly.',
            { category },
          );
        }
        if (category === 'TIMEOUT') {
          throw new AppError(
            'INTERNAL_ERROR',
            504,
            'Gemini API request timed out.',
            { category },
          );
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Gemini API request failed.');
  }
}
