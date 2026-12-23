import type { MenuDish } from './types';

export interface DishVariantDiffFlags {
  price: boolean;
  veg_type: boolean;
  jain_friendly: boolean;
  spice_level: boolean;
  allergens: boolean;
  prep_minutes: boolean;
  rating: boolean;
}

export interface DishVariant {
  id: string;
  dish: MenuDish;
  label: string;
  collapsedIds: string[];
}

export interface GroupedMenuDish {
  key: string;
  name: string;
  variants: DishVariant[];
  defaultVariantId: string;
  hasVariants: boolean;
  sharedDiet: boolean;
  rawCount: number;
  collapsedDuplicateCount: number;
  differsIn: DishVariantDiffFlags;
}

export function normalizeDishName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizedAllergensKey(allergens: string[]): string {
  return [...allergens]
    .map((a) => a.trim().toLowerCase())
    .sort()
    .join(',');
}

function attributeSignature(dish: MenuDish): string {
  return JSON.stringify({
    price: dish.price,
    veg_type: dish.veg_type,
    jain_friendly: Boolean(dish.jain_friendly),
    spice_level: dish.spice_level,
    allergens: normalizedAllergensKey(dish.allergens),
    prep_minutes: dish.prep_minutes,
    rating: Number(dish.rating.toFixed(2)),
  });
}

function sortVariants(a: MenuDish, b: MenuDish): number {
  if (a.price !== b.price) return a.price - b.price;
  if (a.prep_minutes !== b.prep_minutes) return a.prep_minutes - b.prep_minutes;
  if (a.rating !== b.rating) return b.rating - a.rating;
  return a.id.localeCompare(b.id);
}

function computeDiffFlags(variants: MenuDish[]): DishVariantDiffFlags {
  const unique = <T,>(fn: (d: MenuDish) => T) => new Set(variants.map(fn)).size > 1;
  return {
    price: unique((d) => d.price),
    veg_type: unique((d) => d.veg_type),
    jain_friendly: unique((d) => Boolean(d.jain_friendly)),
    spice_level: unique((d) => d.spice_level),
    allergens: unique((d) => normalizedAllergensKey(d.allergens)),
    prep_minutes: unique((d) => d.prep_minutes),
    rating: unique((d) => Number(d.rating.toFixed(2))),
  };
}

function formatVegShort(dish: MenuDish): string {
  const base = dish.veg_type === 'veg' ? 'Veg' : dish.veg_type === 'egg' ? 'Egg' : 'Non-veg';
  return dish.jain_friendly ? `${base} · Jain` : base;
}

function buildVariantLabel(
  dish: MenuDish,
  differsIn: DishVariantDiffFlags,
  index: number,
): string {
  const parts: string[] = [];

  if (differsIn.price) parts.push(`₹${dish.price}`);
  if (differsIn.veg_type || differsIn.jain_friendly) parts.push(formatVegShort(dish));
  if (differsIn.spice_level) parts.push(dish.spice_level === 0 ? 'No spice' : `Spice ${dish.spice_level}`);
  if (differsIn.prep_minutes) parts.push(`${dish.prep_minutes}m`);
  if (differsIn.allergens) {
    parts.push(
      dish.allergens.length === 0
        ? 'No allergens'
        : dish.allergens.map((a) => a.replace('_', ' ')).join(', '),
    );
  }
  if (differsIn.rating && parts.length < 3) parts.push(`★${dish.rating.toFixed(1)}`);

  // If price wasn't already included and rating is the only differentiator, keep label crisp.
  if (parts.length === 0) return `Option ${index + 1}`;
  return parts.join(' · ');
}

function isSafetyEligible(dish: MenuDish): boolean {
  return dish.is_diet_safe && dish.allergen_conflicts.length === 0;
}

/**
 * Presentation-only grouping of menu dishes by normalized name within a restaurant.
 * - Preserves every distinct variant's exact original dish ID.
 * - Collapses entries that are 100% identical across all user-facing attributes.
 * - Never modifies source records or backend API contracts.
 */
export function groupMenuDishes(dishes: MenuDish[]): GroupedMenuDish[] {
  const byName = new Map<string, MenuDish[]>();
  for (const dish of dishes) {
    const key = normalizeDishName(dish.name);
    const list = byName.get(key);
    if (list) {
      list.push(dish);
    } else {
      byName.set(key, [dish]);
    }
  }

  const groups: GroupedMenuDish[] = [];

  for (const [key, rawDishes] of byName.entries()) {
    const sorted = [...rawDishes].sort(sortVariants);
    const bySignature = new Map<string, { primary: MenuDish; collapsedIds: string[] }>();

    for (const dish of sorted) {
      const sig = attributeSignature(dish);
      const existing = bySignature.get(sig);
      if (existing) {
        existing.collapsedIds.push(dish.id);
      } else {
        bySignature.set(sig, { primary: dish, collapsedIds: [dish.id] });
      }
    }

    const dedupedEntries = [...bySignature.values()];
    const primaryDishes = dedupedEntries.map((e) => e.primary);
    const differsIn = computeDiffFlags(primaryDishes);

    const variants: DishVariant[] = dedupedEntries.map((entry, idx) => ({
      id: entry.primary.id,
      dish: entry.primary,
      label: buildVariantLabel(entry.primary, differsIn, idx),
      collapsedIds: entry.collapsedIds,
    }));

    const firstSafe = variants.find((v) => isSafetyEligible(v.dish));
    const defaultVariantId = firstSafe?.id ?? variants[0]!.id;

    groups.push({
      key,
      name: rawDishes[0]!.name,
      variants,
      defaultVariantId,
      hasVariants: variants.length > 1,
      sharedDiet: !differsIn.veg_type && !differsIn.jain_friendly,
      rawCount: rawDishes.length,
      collapsedDuplicateCount: rawDishes.length - variants.length,
      differsIn,
    });
  }

  return groups;
}
