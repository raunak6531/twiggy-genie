import { z } from 'zod';
import { AllergenListSchema } from './allergens.js';
import { CitySchema } from './cities.js';
import { DietSchema } from './diet.js';

export const AddressInputSchema = z.object({
  label: z.string().trim().min(1).max(60).default('Home'),
  line1: z.string().trim().min(2).max(200),
  city: CitySchema,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  is_default: z.boolean().optional(),
});
export type AddressInput = z.infer<typeof AddressInputSchema>;

export const RegisterSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(128),
  full_name: z.string().trim().min(1).max(120),
  diet: DietSchema.default('nonveg'),
  allergens: AllergenListSchema.default([]),
  city: CitySchema.default('Bengaluru'),
  budget_limit: z.number().int().positive().max(1_000_000).nullable().optional(),
  address: AddressInputSchema.optional(),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const UpdateProfileSchema = z
  .object({
    full_name: z.string().trim().min(1).max(120).optional(),
    diet: DietSchema.optional(),
    allergens: AllergenListSchema.optional(),
    city: CitySchema.optional(),
    budget_limit: z.number().int().positive().max(1_000_000).nullable().optional(),
  })
  .strict();
export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>;

/**
 * Exact contract for POST /api/eval/token.
 */
export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: AllergenListSchema.default([]),
  city: CitySchema,
  budget: z.number().int().positive().max(1_000_000).nullable().optional(),
});
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;

/**
 * Temporary per-order cart constraints (cannot weaken profile safety restrictions).
 * Note: max_total is an ORDER-level cap (incl. delivery fee + tax), distinct from dish max_price.
 */
export const CartConstraintsInputSchema = z.object({
  extra_excluded_allergens: AllergenListSchema.optional(),
  max_total: z.number().int().positive().max(1_000_000).nullable().optional(),
  max_eta_minutes: z.number().int().positive().max(240).nullable().optional(),
  diet_override: DietSchema.nullable().optional(),
});
export type CartConstraintsInput = z.infer<typeof CartConstraintsInputSchema>;

export const CartMutationSchema = z
  .object({
    dish_id: z
      .string()
      .trim()
      .regex(/^D\d{4}$/, 'Invalid dish ID format')
      .optional(),
    quantity: z.number().int().min(0).max(50).optional(),
    mode: z.enum(['increment', 'set', 'remove', 'clear']).default('increment'),
    clear_other_restaurant: z.boolean().default(false),
    constraints: CartConstraintsInputSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'clear') {
      return;
    }
    if (!data.dish_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['dish_id'],
        message: 'dish_id is required unless mode is "clear"',
      });
    }
    if (data.mode === 'increment') {
      const qty = data.quantity ?? 1;
      if (qty < 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['quantity'],
          message: 'quantity must be at least 1 when incrementing',
        });
      }
    }
    if (data.mode === 'set' && data.quantity === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message: 'quantity is required when mode is "set"',
      });
    }
  });
export type CartMutationInput = z.infer<typeof CartMutationSchema>;

export const UpdateCartItemQuantitySchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export const OrderPreviewRequestSchema = z.object({
  address_id: z.string().uuid().optional(),
  challenge_id: z.string().uuid().optional(),
  constraints: CartConstraintsInputSchema.optional(),
});
export type OrderPreviewRequest = z.infer<typeof OrderPreviewRequestSchema>;

export const HighValueConfirmRequestSchema = z.object({
  confirmation_id: z.string().uuid().optional(),
  challenge_id: z.string().uuid(),
});
export type HighValueConfirmRequest = z.infer<typeof HighValueConfirmRequestSchema>;

export const PlaceOrderRequestSchema = z
  .object({
    confirmation_id: z.string().uuid(),
  })
  .strict();
export type PlaceOrderRequest = z.infer<typeof PlaceOrderRequestSchema>;

export const CancelOrderRequestSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});
export type CancelOrderRequest = z.infer<typeof CancelOrderRequestSchema>;

export const RestaurantSearchQuerySchema = z.object({
  city: CitySchema.optional(),
  cuisine: z.string().trim().min(1).max(60).optional(),
  q: z.string().trim().min(1).max(120).optional(),
  open_only: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
  orderable_only: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  max_eta_minutes: z.coerce.number().int().positive().max(240).optional(),
  max_price: z.coerce.number().int().positive().max(100_000).optional(),
  max_total: z.coerce.number().int().positive().max(1_000_000).optional(),
  diet: DietSchema.optional(),
  exclude_allergens: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((val) => {
      if (!val) return undefined;
      const list = Array.isArray(val) ? val : val.split(',');
      return [...new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    }),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  limit: z.coerce.number().int().min(1).max(120).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type RestaurantSearchQuery = z.infer<typeof RestaurantSearchQuerySchema>;

export const MenuFilterQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  diet: DietSchema.optional(),
  exclude_allergens: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((val) => {
      if (!val) return undefined;
      const list = Array.isArray(val) ? val : val.split(',');
      return [...new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    }),
  max_price: z.coerce.number().int().positive().max(100_000).optional(),
  max_total: z.coerce.number().int().positive().max(1_000_000).optional(),
  max_eta_minutes: z.coerce.number().int().positive().max(240).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});
export type MenuFilterQuery = z.infer<typeof MenuFilterQuerySchema>;
