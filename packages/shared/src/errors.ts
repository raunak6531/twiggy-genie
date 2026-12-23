import { z } from 'zod';

/**
 * Standard machine-readable error codes shared across REST, MCP, and Genie.
 */
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RESTAURANT_CLOSED',
  'DIET_VIOLATION',
  'ALLERGEN_CONFLICT',
  'BUDGET_EXCEEDED',
  'ETA_EXCEEDED',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'INVALID_CONFIRMATION',
  'CART_MODIFIED',
  'INVALID_ORDER_TRANSITION',
  'EVAL_TOKEN_DISABLED',
  'INTERNAL_ERROR',
] as const;

export const ApiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

/**
 * Exact eight required public MCP tool names (must never be renamed or expanded).
 */
export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];
