import { type ALLERGENS, type Diet, DIET_STRICTNESS } from '@twiggy/shared';

export interface ConversationConstraints {
  diet?: Diet;
  excluded_allergens: string[];
  max_total?: number;
  max_price?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
}

export const EMPTY_CONVERSATION_CONSTRAINTS: ConversationConstraints = {
  excluded_allergens: [],
};

const ALLERGEN_PATTERNS: Array<{ allergen: (typeof ALLERGENS)[number]; pattern: RegExp }> = [
  { allergen: 'peanut', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+peanuts?\b|\bpeanut[\s-]free\b/i },
  { allergen: 'shellfish', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+shellfish\b|\bshellfish[\s-]free\b/i },
  { allergen: 'dairy', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+dairy\b|\bdairy[\s-]free\b/i },
  { allergen: 'gluten', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+gluten\b|\bgluten[\s-]free\b/i },
  { allergen: 'soy', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+soy\b|\bsoy[\s-]free\b/i },
  { allergen: 'egg', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+eggs?\b|\begg[\s-]free\b/i },
  { allergen: 'tree_nut', pattern: /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to)\s+(?:tree[\s_]?nuts?|nuts?)\b|\btree[\s_]?nut[\s-]free\b/i },
];

/**
 * Deterministic natural-language constraint extractor.
 * Ensures explicit budget, allergen, dietary, spice, and ETA limits are never dropped
 * solely because an LLM omitted them from a tool call.
 */
export function extractConstraintsFromText(text: string): Partial<ConversationConstraints> {
  const result: Partial<ConversationConstraints> = {};
  const excluded: string[] = [];

  // Dietary restrictions (strictest match wins if multiple mentioned).
  if (/\bjain\b/i.test(text)) {
    result.diet = 'jain';
  } else if (/\b(?:vegetarian|pure\s+veg|\bveg\b)\b/i.test(text) && !/\bnon[\s-]?veg\b/i.test(text)) {
    result.diet = 'veg';
  } else if (/\beggetarian\b/i.test(text)) {
    result.diet = 'eggetarian';
  }

  // Allergen exclusions.
  for (const { allergen, pattern } of ALLERGEN_PATTERNS) {
    if (pattern.test(text)) {
      excluded.push(allergen);
    }
  }
  if (excluded.length > 0) {
    result.excluded_allergens = [...new Set(excluded)].sort();
  }

  // Dish-level max_price (e.g. "each dish under ₹200", "per item under 150").
  const dishPriceMatch = text.match(
    /\b(?:per\s+dish|each\s+dish|dish(?:es)?|per\s+item|each\s+item)\s+(?:under|below|less\s+than|max|at\s+most|up\s+to)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/i,
  );
  if (dishPriceMatch?.[1]) {
    result.max_price = Number(dishPriceMatch[1]);
  } else {
    // Order-level max_total (e.g. "under ₹300", "budget 400", "total under 500", "below 350").
    const orderTotalMatch = text.match(
      /\b(?:under|below|less\s+than|within|budget(?:\s+of|\s+is)?|max(?:imum)?\s+total|order\s+under)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})(?:\s*(?:rupees?|rs\.?|inr))?\b/i,
    );
    if (orderTotalMatch?.[1]) {
      const value = Number(orderTotalMatch[1]);
      // Guard against matching time phrases like "under 30 minutes".
      const after = text.slice((orderTotalMatch.index ?? 0) + orderTotalMatch[0].length);
      if (!/^\s*(?:min|mins|minute|minutes|hr|hour|hours)\b/i.test(after)) {
        result.max_total = value;
      }
    }
  }

  // Delivery ETA (e.g. "within 30 minutes", "in 30 mins", "under 25 min").
  const etaMatch = text.match(
    /\b(?:within|in|under|less\s+than|arrives?\s+in|delivered?\s+in|deliver(?:y)?\s+within)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/i,
  );
  if (etaMatch?.[1]) {
    result.max_eta_minutes = Number(etaMatch[1]);
  }

  // Spice preferences (explicit updates replace opposite prior spice preference).
  if (/\b(?:less\s+spicy|mild(?:er)?|not\s+(?:too\s+)?spicy|low\s+spice)\b/i.test(text)) {
    result.max_spice = 2;
    result.min_spice = undefined;
  } else if (/\b(?:very\s+spicy|extra\s+spicy|super\s+spicy)\b/i.test(text)) {
    result.min_spice = 4;
    result.max_spice = undefined;
  } else if (/\bspicy\b/i.test(text)) {
    result.min_spice = 3;
    result.max_spice = undefined;
  }

  return result;
}

/**
 * Merges newly extracted turn constraints into persisted conversation constraints.
 * - Allergens are strictly additive (never dropped silently).
 * - Diet only tightens against profileDiet (never weakens profile).
 * - Budget, ETA, and spice update only when explicitly mentioned in the new turn.
 */
export function mergeConversationConstraints(
  existing: ConversationConstraints,
  extracted: Partial<ConversationConstraints>,
  profileDiet: Diet,
): ConversationConstraints {
  const mergedAllergens = [
    ...new Set([...existing.excluded_allergens, ...(extracted.excluded_allergens ?? [])]),
  ].sort();

  let diet = existing.diet;
  if (extracted.diet) {
    if (DIET_STRICTNESS[extracted.diet] >= DIET_STRICTNESS[profileDiet]) {
      diet = extracted.diet;
    }
  }

  const next: ConversationConstraints = {
    ...(diet ? { diet } : {}),
    excluded_allergens: mergedAllergens,
    ...(extracted.max_total !== undefined
      ? { max_total: extracted.max_total }
      : existing.max_total !== undefined
        ? { max_total: existing.max_total }
        : {}),
    ...(extracted.max_price !== undefined
      ? { max_price: extracted.max_price }
      : existing.max_price !== undefined
        ? { max_price: existing.max_price }
        : {}),
    ...(extracted.max_eta_minutes !== undefined
      ? { max_eta_minutes: extracted.max_eta_minutes }
      : existing.max_eta_minutes !== undefined
        ? { max_eta_minutes: existing.max_eta_minutes }
        : {}),
  };

  if ('min_spice' in extracted || 'max_spice' in extracted) {
    if (extracted.min_spice !== undefined) next.min_spice = extracted.min_spice;
    if (extracted.max_spice !== undefined) next.max_spice = extracted.max_spice;
  } else {
    if (existing.min_spice !== undefined) next.min_spice = existing.min_spice;
    if (existing.max_spice !== undefined) next.max_spice = existing.max_spice;
  }

  return next;
}
