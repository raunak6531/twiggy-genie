import { z } from 'zod';

/**
 * Canonical allergen values observed across data/seed/dishes.json and intents.json.
 */
export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export const AllergenSchema = z.enum(ALLERGENS);
export type Allergen = z.infer<typeof AllergenSchema>;

export const AllergenListSchema = z
  .array(z.string().trim().toLowerCase())
  .transform((items) => [...new Set(items)]);
