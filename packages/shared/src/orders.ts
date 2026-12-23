import { z } from 'zod';

/**
 * Canonical order lifecycle statuses:
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 * Cancellation is represented separately as CANCELLED.
 */
export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;

export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

/**
 * Two-stage order confirmation types (supports ₹2,000+ server-side challenge).
 */
export const CONFIRMATION_STAGES = [
  'STANDARD',
  'HIGH_VALUE_CHALLENGE',
  'HIGH_VALUE_FINAL',
] as const;

export const ConfirmationStageSchema = z.enum(CONFIRMATION_STAGES);
export type ConfirmationStage = z.infer<typeof ConfirmationStageSchema>;

export const CONFIRMATION_STATUSES = [
  'READY',
  'AWAITING_HIGH_VALUE_CONFIRM',
  'SUPERSEDED',
  'USED',
  'EXPIRED',
] as const;

export const ConfirmationStatusSchema = z.enum(CONFIRMATION_STATUSES);
export type ConfirmationStatus = z.infer<typeof ConfirmationStatusSchema>;

export const HIGH_VALUE_THRESHOLD_INR = 2000;

export const OrderConfirmationSummarySchema = z.object({
  confirmation_id: z.string(),
  stage: ConfirmationStageSchema,
  status: ConfirmationStatusSchema,
  requires_high_value_confirm: z.boolean(),
  challenge_id: z.string().nullable().optional(),
  total: z.number().int().nonnegative(),
  eta_minutes: z.number().int().positive(),
  expires_at: z.string(),
  warnings: z.array(z.string()),
});
export type OrderConfirmationSummary = z.infer<typeof OrderConfirmationSummarySchema>;
