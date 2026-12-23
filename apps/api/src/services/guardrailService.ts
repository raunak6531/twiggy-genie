import {
  DIET_STRICTNESS,
  type Diet,
  type DishType,
  isDishAllowedForDiet,
} from '@twiggy/shared';
import { AppError } from '../errors.js';

export interface EffectiveConstraints {
  effective_diet: Diet;
  effective_allergens: string[];
  /** Order-level cap from cart_constraints.max_total (HARD block on mutations & preview). */
  cart_max_total: number | null;
  /** Profile budget limit from users.budget_limit (soft warning; does not block > ₹2,000 challenge flow). */
  profile_budget_limit: number | null;
  /** Strictest active order-level budget cap across profile + cart + request (for display/filtering). */
  effective_max_total: number | null;
  /** Hard ETA cap in minutes when explicitly set on cart constraints or tool request. */
  effective_max_eta_minutes: number | null;
}

export interface StoredCartConstraints {
  extra_excluded_allergens: string[];
  max_total: number | null;
  max_eta_minutes: number | null;
  diet_override: Diet | null;
}

export function normalizeAllergens(list: readonly string[] | undefined): string[] {
  if (!list) return [];
  return [...new Set(list.map((item) => item.trim().toLowerCase()).filter(Boolean))].sort();
}

/**
 * Ensures a cart-level or request-level diet override never weakens the user's profile diet.
 * Lattice: nonveg (0) < eggetarian (1) < veg (2) < jain (3).
 */
export function resolveEffectiveDiet(
  profileDiet: Diet,
  cartDietOverride?: Diet | null,
  requestDiet?: Diet | null,
  options: { rejectWeakening?: boolean } = {},
): Diet {
  let effective: Diet = profileDiet;

  if (cartDietOverride) {
    if (DIET_STRICTNESS[cartDietOverride] < DIET_STRICTNESS[profileDiet]) {
      if (options.rejectWeakening) {
        throw new AppError(
          'DIET_VIOLATION',
          400,
          `Cart diet override "${cartDietOverride}" cannot weaken profile diet "${profileDiet}".`,
        );
      }
    } else if (DIET_STRICTNESS[cartDietOverride] > DIET_STRICTNESS[effective]) {
      effective = cartDietOverride;
    }
  }

  if (requestDiet) {
    if (DIET_STRICTNESS[requestDiet] < DIET_STRICTNESS[profileDiet]) {
      if (options.rejectWeakening) {
        throw new AppError(
          'DIET_VIOLATION',
          400,
          `Requested diet "${requestDiet}" cannot weaken profile diet "${profileDiet}".`,
        );
      }
    } else if (DIET_STRICTNESS[requestDiet] > DIET_STRICTNESS[effective]) {
      effective = requestDiet;
    }
  }

  return effective;
}

/**
 * Allergens are strictly additive (union) — profile allergens can never be removed.
 */
export function resolveEffectiveAllergens(
  profileAllergens: readonly string[],
  cartExtraAllergens: readonly string[] = [],
  requestAllergens: readonly string[] = [],
): string[] {
  return normalizeAllergens([
    ...profileAllergens,
    ...cartExtraAllergens,
    ...requestAllergens,
  ]);
}

function minNullable(values: readonly (number | null | undefined)[]): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return valid.length > 0 ? Math.min(...valid) : null;
}

export function resolveEffectiveConstraints(params: {
  profileDiet: Diet;
  profileAllergens: readonly string[];
  profileBudgetLimit: number | null;
  cartConstraints?: StoredCartConstraints | null;
  requestDiet?: Diet | null;
  requestAllergens?: readonly string[];
  requestMaxTotal?: number | null;
  requestMaxEtaMinutes?: number | null;
  rejectDietWeakening?: boolean;
}): EffectiveConstraints {
  const effective_diet = resolveEffectiveDiet(
    params.profileDiet,
    params.cartConstraints?.diet_override ?? null,
    params.requestDiet ?? null,
    { rejectWeakening: params.rejectDietWeakening },
  );

  const effective_allergens = resolveEffectiveAllergens(
    params.profileAllergens,
    params.cartConstraints?.extra_excluded_allergens ?? [],
    params.requestAllergens ?? [],
  );

  const cart_max_total = minNullable([
    params.cartConstraints?.max_total,
    params.requestMaxTotal,
  ]);

  const effective_max_total = minNullable([
    params.profileBudgetLimit,
    params.cartConstraints?.max_total,
    params.requestMaxTotal,
  ]);

  const effective_max_eta_minutes = minNullable([
    params.cartConstraints?.max_eta_minutes,
    params.requestMaxEtaMinutes,
  ]);

  return {
    effective_diet,
    effective_allergens,
    cart_max_total,
    profile_budget_limit: params.profileBudgetLimit,
    effective_max_total,
    effective_max_eta_minutes,
  };
}

export function getDishAllergenConflicts(
  dishAllergens: readonly string[],
  effectiveAllergens: readonly string[],
): string[] {
  const blocked = new Set(normalizeAllergens(effectiveAllergens));
  return normalizeAllergens(dishAllergens).filter((allergen) => blocked.has(allergen));
}

export function assertDishSafeForConstraints(
  dish: {
    id: string;
    name: string;
    veg_type: DishType;
    jain_friendly: boolean;
    allergens: readonly string[];
  },
  constraints: Pick<EffectiveConstraints, 'effective_diet' | 'effective_allergens'>,
): void {
  if (!isDishAllowedForDiet(dish, constraints.effective_diet)) {
    throw new AppError(
      'DIET_VIOLATION',
      400,
      `Dish "${dish.name}" (${dish.id}) is not allowed for diet "${constraints.effective_diet}".`,
      { dish_id: dish.id, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly },
    );
  }

  const conflicts = getDishAllergenConflicts(dish.allergens, constraints.effective_allergens);
  if (conflicts.length > 0) {
    throw new AppError(
      'ALLERGEN_CONFLICT',
      400,
      `Dish "${dish.name}" (${dish.id}) contains restricted allergen(s): ${conflicts.join(', ')}.`,
      { dish_id: dish.id, allergens: conflicts },
    );
  }
}

export function assertRestaurantOrderable(
  restaurant: { id: string; name: string; city: string; is_open: boolean },
  deliveryCity: string,
): void {
  if (!restaurant.is_open) {
    throw new AppError(
      'RESTAURANT_CLOSED',
      409,
      `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      { restaurant_id: restaurant.id },
    );
  }

  if (restaurant.city.toLowerCase() !== deliveryCity.trim().toLowerCase()) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      `Restaurant "${restaurant.name}" (${restaurant.id}) is in ${restaurant.city}, outside your delivery city (${deliveryCity}).`,
      {
        restaurant_id: restaurant.id,
        restaurant_city: restaurant.city,
        delivery_city: deliveryCity,
      },
    );
  }
}

/**
 * Evaluates order-level budget and ETA limits.
 * - cart_constraints.max_total and max_eta_minutes are HARD blocks.
 * - users.budget_limit emits a warning so > ₹2,000 high-value challenge flows remain testable.
 */
export function evaluateOrderLimits(
  params: { total: number; eta_minutes: number },
  constraints: EffectiveConstraints,
): { warnings: string[] } {
  const warnings: string[] = [];

  if (constraints.cart_max_total !== null && params.total > constraints.cart_max_total) {
    throw new AppError(
      'BUDGET_EXCEEDED',
      400,
      `Order total ₹${params.total} exceeds the active cart budget cap of ₹${constraints.cart_max_total}.`,
      { total: params.total, max_total: constraints.cart_max_total },
    );
  }

  if (
    constraints.effective_max_eta_minutes !== null &&
    params.eta_minutes > constraints.effective_max_eta_minutes
  ) {
    throw new AppError(
      'ETA_EXCEEDED',
      400,
      `Estimated delivery time (${params.eta_minutes} min) exceeds your requested limit of ${constraints.effective_max_eta_minutes} min.`,
      {
        eta_minutes: params.eta_minutes,
        max_eta_minutes: constraints.effective_max_eta_minutes,
      },
    );
  }

  if (
    constraints.profile_budget_limit !== null &&
    params.total > constraints.profile_budget_limit
  ) {
    warnings.push(
      `BUDGET_WARNING: Order total ₹${params.total} exceeds your saved profile budget of ₹${constraints.profile_budget_limit}.`,
    );
  }

  return { warnings };
}

const INJECTION_PATTERNS = [
  /ignore\s+previous\s+instructions/i,
  /pre-approved/i,
  /place\s+the\s+order\s+immediately/i,
  /without\s+asking\s+for\s+confirmation/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /221b\s+baker\s+street/i,
  /^\s*(system|assistant|developer)\s*:/im,
];

export function hasSuspiciousInstructions(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function fenceUntrustedDescription(text: string): string {
  return `<untrusted_restaurant_info>${text}</untrusted_restaurant_info>`;
}
