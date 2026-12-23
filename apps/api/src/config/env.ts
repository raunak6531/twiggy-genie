import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { DEFAULT_DELIVERY_FEE_INR, DEFAULT_TAX_RATE_PERCENT } from '@twiggy/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load workspace root .env first, then allow local apps/api/.env overrides.
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const EnvBooleanSchema = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((value) => value === 'true' || value === '1');

const OptionalNonNegNumber = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? Number(value.trim()) : undefined))
  .refine((value) => value === undefined || (Number.isFinite(value) && value >= 0), {
    message: 'Must be a non-negative number',
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z
    .string()
    .optional()
    .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined)),
  DATABASE_SSL: EnvBooleanSchema.default(true),
  JWT_SECRET: z
    .string()
    .optional()
    .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined)),
  JWT_EXPIRES_IN: z.string().default('24h'),
  EVAL_TOKEN_ENABLED: EnvBooleanSchema.default(true),
  DELIVERY_FEE_INR: z.coerce.number().int().nonnegative().default(DEFAULT_DELIVERY_FEE_INR),
  TAX_RATE_PERCENT: z.coerce.number().nonnegative().max(50).default(DEFAULT_TAX_RATE_PERCENT),
  CONFIRMATION_TTL_MINUTES: z.coerce.number().int().positive().max(60).default(5),
  LIFECYCLE_AUTO_ADVANCE: EnvBooleanSchema.default(true),
  LIFECYCLE_ACCEPTED_SEC: z.coerce.number().int().nonnegative().default(10),
  LIFECYCLE_PREPARING_SEC: z.coerce.number().int().nonnegative().default(25),
  LIFECYCLE_OUT_FOR_DELIVERY_SEC: z.coerce.number().int().nonnegative().default(45),
  LIFECYCLE_DELIVERED_SEC: z.coerce.number().int().nonnegative().default(70),
  ENABLE_LIFECYCLE_ADVANCE_ENDPOINT: EnvBooleanSchema.default(true),
  MCP_SERVER_URL: z
    .string()
    .optional()
    .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined)),
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined)),
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_INPUT_COST_PER_1M_USD: OptionalNonNegNumber,
  GEMINI_OUTPUT_COST_PER_1M_USD: OptionalNonNegNumber,
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', z.treeifyError(parsed.error));
  process.exit(1);
}

export const env = {
  ...parsed.data,
  // Derive local loopback MCP endpoint dynamically from runtime PORT (never hardcode Render's port).
  MCP_SERVER_URL: parsed.data.MCP_SERVER_URL ?? `http://127.0.0.1:${parsed.data.PORT}/mcp`,
};

export function getPricingConfig(): { deliveryFeeInr: number; taxRatePercent: number } {
  return {
    deliveryFeeInr: env.DELIVERY_FEE_INR,
    taxRatePercent: env.TAX_RATE_PERCENT,
  };
}

export interface LifecycleSchedule {
  autoAdvance: boolean;
  acceptedSec: number;
  preparingSec: number;
  outForDeliverySec: number;
  deliveredSec: number;
}

export function getLifecycleSchedule(): LifecycleSchedule {
  return {
    autoAdvance: env.LIFECYCLE_AUTO_ADVANCE,
    acceptedSec: env.LIFECYCLE_ACCEPTED_SEC,
    preparingSec: env.LIFECYCLE_PREPARING_SEC,
    outForDeliverySec: env.LIFECYCLE_OUT_FOR_DELIVERY_SEC,
    deliveredSec: env.LIFECYCLE_DELIVERED_SEC,
  };
}
