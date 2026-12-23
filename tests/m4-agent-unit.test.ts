import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import { parseConfirmationIntent } from '../apps/api/src/agent/confirmationParser.js';
import {
  extractConstraintsFromText,
  mergeConversationConstraints,
} from '../apps/api/src/agent/constraintExtractor.js';
import { classifyGeminiError, estimateCostUsd } from '../apps/api/src/agent/geminiClient.js';
import { convertMcpToolsToGeminiDeclarations } from '../apps/api/src/agent/mcpClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const agentDir = path.resolve(__dirname, '../apps/api/src/agent');

describe('Milestone 4 architectural boundary & pure unit tests', () => {
  it('ensures NO agent module directly imports catalog, cart, guardrail, confirmation, or order services', async () => {
    const files = (await fs.readdir(agentDir)).filter((f) => f.endsWith('.ts'));
    const forbidden = [
      'catalogService',
      'cartService',
      'guardrailService',
      'confirmationService',
      'orderService',
    ];
    for (const file of files) {
      const source = await fs.readFile(path.join(agentDir, file), 'utf8');
      for (const svc of forbidden) {
        const importRe = new RegExp(`from\\s+['"][^'"]*${svc}(?:\\.js|\\.ts)?['"]`);
        expect(importRe.test(source), `${file} must not import ${svc}`).toBe(false);
      }
    }
  });

  it('converts only the exact eight approved MCP tool schemas to Gemini declarations', () => {
    const fakeTools = [
      ...MCP_TOOL_NAMES.map((name) => ({
        name,
        description: `Desc for ${name}`,
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          additionalProperties: false,
          properties: {
            query: { type: 'string', minLength: 1, maxLength: 100 },
          },
        },
      })),
      {
        name: 'evil_extra_tool',
        description: 'Must be filtered out',
        inputSchema: { type: 'object', properties: {} },
      },
    ];

    const decls = convertMcpToolsToGeminiDeclarations(fakeTools);
    expect(decls.map((d) => d.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(decls[0]!.type).toBe('function');
    expect(decls[0]!.parameters).not.toHaveProperty('$schema');
    expect(decls[0]!.parameters).not.toHaveProperty('additionalProperties');
    const props = decls[0]!.parameters.properties as Record<string, Record<string, unknown>>;
    expect(props.query).toEqual({ type: 'string' });
  });

  it('extracts and merges natural-language constraints without dropping or weakening prior restrictions', () => {
    const c1 = extractConstraintsFromText(
      'Find me something spicy under ₹300, vegetarian, no peanuts, within 30 minutes.',
    );
    expect(c1).toMatchObject({
      diet: 'veg',
      excluded_allergens: ['peanut'],
      max_total: 300,
      max_eta_minutes: 30,
      min_spice: 3,
    });

    const merged1 = mergeConversationConstraints({ excluded_allergens: [] }, c1, 'nonveg');
    expect(merged1.max_total).toBe(300);
    expect(merged1.excluded_allergens).toEqual(['peanut']);

    // Follow-up updates spice only; preserves budget, diet, allergens, ETA!
    const c2 = extractConstraintsFromText('Swap the paneer for something less spicy, no dairy.');
    const merged2 = mergeConversationConstraints(merged1, c2, 'nonveg');
    expect(merged2.max_total).toBe(300);
    expect(merged2.max_eta_minutes).toBe(30);
    expect(merged2.diet).toBe('veg');
    expect(merged2.excluded_allergens).toEqual(['dairy', 'peanut']);
    expect(merged2.max_spice).toBe(2);
    expect(merged2.min_spice).toBeUndefined();

    // Dish-level max_price is distinct from order-level max_total!
    const c3 = extractConstraintsFromText('Show dishes each dish under ₹180');
    expect(c3.max_price).toBe(180);
    expect(c3.max_total).toBeUndefined();

    // Profile diet (jain) cannot be weakened by saying non-veg.
    const c4 = extractConstraintsFromText('I want vegetarian food');
    const merged4 = mergeConversationConstraints({ excluded_allergens: [] }, c4, 'jain');
    expect(merged4.diet).toBeUndefined();
  });

  it('parses confirmation intents deterministically and rejects ambiguous or negated replies', () => {
    expect(parseConfirmationIntent('Yes, place the order')).toBe('AFFIRMATIVE');
    expect(parseConfirmationIntent('confirm')).toBe('AFFIRMATIVE');
    expect(parseConfirmationIntent('go ahead and order')).toBe('AFFIRMATIVE');

    // Ambiguous / hedged / conditional / questions MUST NOT approve.
    expect(parseConfirmationIntent('maybe')).toBe('AMBIGUOUS');
    expect(parseConfirmationIntent('looks good?')).toBe('AMBIGUOUS');
    expect(parseConfirmationIntent('sure if it is cheap')).toBe('AMBIGUOUS');
    expect(parseConfirmationIntent('okay wait')).toBe('NEGATIVE');
    expect(parseConfirmationIntent('no cancel it')).toBe('NEGATIVE');
    expect(parseConfirmationIntent("don't place it")).toBe('NEGATIVE');

    // High-value (> ₹2,000) requires explicit amount/high-value acknowledgement.
    expect(parseConfirmationIntent('yes', 2551)).toBe('AFFIRMATIVE');
    expect(parseConfirmationIntent('Yes, I approve ₹2551', 2551)).toBe('HIGH_VALUE_AFFIRMATIVE');
    expect(parseConfirmationIntent('I approve spending over 2000', 2551)).toBe(
      'HIGH_VALUE_AFFIRMATIVE',
    );
  });

  it('reports honest null estimated cost when pricing env vars are unset', () => {
    const cost = estimateCostUsd({ input_tokens: 1000, output_tokens: 500, total_tokens: 1500 });
    expect(cost.estimated_cost_usd).toBeNull();
    expect(cost.pricing_note).toMatch(/not configured/i);
  });

  it('distinguishes invalid key, model unavailable, quota/rate-limit, and timeout errors', () => {
    expect(
      classifyGeminiError(Object.assign(new Error('API key not valid (API_KEY_INVALID)'), { status: 400 })),
    ).toBe('INVALID_API_KEY');
    expect(
      classifyGeminiError(Object.assign(new Error('Model not found'), { status: 404 })),
    ).toBe('MODEL_UNAVAILABLE');
    expect(
      classifyGeminiError(Object.assign(new Error('RESOURCE_EXHAUSTED quota exceeded'), { status: 429 })),
    ).toBe('QUOTA_OR_RATE_LIMIT');
    expect(classifyGeminiError(new Error('Request timed out'))).toBe('TIMEOUT');
  });
});
