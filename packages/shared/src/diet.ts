import { z } from 'zod';

/**
 * Canonical user profile diet values (from Twiggy Genie specification).
 * Distinct from seed dish `veg_type`, which has no `jain` or `eggetarian`.
 */
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const DietSchema = z.enum(DIETS);
export type Diet = z.infer<typeof DietSchema>;

/**
 * Canonical dish veg_type values matching data/seed/dishes.json.
 */
export const DISH_TYPES = ['veg', 'egg', 'nonveg'] as const;
export const DishTypeSchema = z.enum(DISH_TYPES);
export type DishType = z.infer<typeof DishTypeSchema>;

/**
 * Strictness rank for diet lattice (higher = stricter).
 * Cart-level overrides may only tighten a user's profile diet, never weaken it.
 */
export const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Checks whether a dish satisfies a given user diet requirement.
 */
export function isDishAllowedForDiet(
  dish: { veg_type: DishType; jain_friendly: boolean },
  diet: Diet,
): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
  }
}
