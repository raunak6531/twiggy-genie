import {
  calculateOrderPricing,
  type Diet,
  type DishType,
  isDishAllowedForDiet,
  type OrderStatus,
  type PreferenceMemoryCombo,
  type PreferenceMemoryConfidence,
  type PreferenceMemoryDish,
  type PreferenceMemoryIneligibleReason,
  type PreferenceMemoryLastOrder,
  type PreferenceMemoryRestaurant,
  type PreferenceMemorySummary,
} from '@twiggy/shared';
import { getPool, queryReadWithRetry } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { logAudit } from './authService.js';
import { normalizeAllergens, resolveEffectiveDiet } from './guardrailService.js';

export interface OrderHistoryRow {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  restaurant_cuisine: string;
  restaurant_is_open: boolean;
  restaurant_rating: number | string;
  status: OrderStatus;
  total: number;
  created_at: Date | string;
  dish_id: string;
  ordered_dish_name: string;
  ordered_unit_price: number;
  quantity: number;
  current_dish_name: string | null;
  current_price: number | null;
  veg_type: DishType | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  prep_minutes: number | null;
  dish_rating: number | string | null;
  dish_exists: boolean;
}

export interface PreferenceMemoryEvalContext {
  enabled: boolean;
  resetAt: Date | string | null;
  profileDiet: Diet;
  profileAllergens: readonly string[];
  profileCity: string;
  /** Optional stricter temporary conversation/request constraints. */
  constraintDiet?: Diet | null;
  constraintAllergens?: readonly string[];
  /** Explicit hard dish-level price cap (NOT saved profile budget_limit). */
  explicitMaxPrice?: number | null;
  /** Explicit hard order-level total cap (NOT saved profile budget_limit). */
  explicitMaxTotal?: number | null;
  /** Explicit max spice preference (e.g., "less spicy" -> 2). */
  explicitMaxSpice?: number | null;
  now?: Date;
}

const DELIVERED_WEIGHT = 1.0;
const IN_FLIGHT_WEIGHT = 0.6;
const HALF_LIFE_DAYS = 30;
const MAX_DISHES = 5;
const MAX_RESTAURANTS = 3;
const MAX_COMBOS = 3;
const MAX_ORDERS_FETCH = 50;

const USUAL_INTENT_PATTERNS: readonly RegExp[] = [
  /\b(?:my|the)\s+usual\b/i,
  /\bwhat\s+do\s+i\s+(?:usually|normally|often|always)\s+order\b/i,
  /\b(?:usually|normally)\s+order\b/i,
  /\bre[\s-]?order\b/i,
  /\bsame\s+as\s+(?:last\s+time|before|my\s+last\s+order)\b/i,
  /\bsimilar\s+to\s+my\s+(?:last|previous|recent)\s+order\b/i,
  /\b(?:last|previous)\s+order\b/i,
  /\border\s+again\b/i,
  /\bmy\s+fav(?:ou?rite)?s?\b/i,
];

export function detectPreferenceMemoryIntent(text: string): boolean {
  return USUAL_INTENT_PATTERNS.some((rx) => rx.test(text));
}

/**
 * Escapes XML-reserved characters in untrusted string data so values embedded
 * inside <untrusted_order_history>...</untrusted_order_history> can never close
 * the boundary tag or inject raw XML tags into the system prompt.
 */
export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsonStringsForXml(value: unknown): unknown {
  if (typeof value === 'string') {
    return escapeXmlText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => escapeJsonStringsForXml(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = escapeJsonStringsForXml(v);
      }
    }
    return out;
  }
  return value;
}

function toTimestampMs(val: Date | string): number {
  return val instanceof Date ? val.getTime() : new Date(val).getTime();
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function roundScore(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function evaluateDishEligibility(
  row: {
    dish_exists: boolean;
    restaurant_is_open: boolean;
    restaurant_city: string;
    veg_type: DishType | null;
    jain_friendly: boolean | null;
    allergens: string[];
    current_price: number | null;
    spice_level: number | null;
  },
  ctx: {
    effectiveDiet: Diet;
    effectiveAllergens: Set<string>;
    profileCity: string;
    explicitMaxPrice: number | null;
    explicitMaxTotal: number | null;
    explicitMaxSpice: number | null;
  },
): { eligible: boolean; reason?: PreferenceMemoryIneligibleReason } {
  if (!row.dish_exists || row.current_price === null || row.veg_type === null) {
    return { eligible: false, reason: 'UNAVAILABLE' };
  }
  if (!row.restaurant_is_open) {
    return { eligible: false, reason: 'RESTAURANT_CLOSED' };
  }
  if (row.restaurant_city.toLowerCase() !== ctx.profileCity.toLowerCase()) {
    return { eligible: false, reason: 'CITY_MISMATCH' };
  }
  if (
    !isDishAllowedForDiet(
      { veg_type: row.veg_type, jain_friendly: Boolean(row.jain_friendly) },
      ctx.effectiveDiet,
    )
  ) {
    return { eligible: false, reason: 'DIET_VIOLATION' };
  }
  if (row.allergens.some((a) => ctx.effectiveAllergens.has(a))) {
    return { eligible: false, reason: 'ALLERGEN_CONFLICT' };
  }
  if (ctx.explicitMaxPrice !== null && row.current_price > ctx.explicitMaxPrice) {
    return { eligible: false, reason: 'OVER_BUDGET' };
  }
  if (ctx.explicitMaxTotal !== null) {
    const estTotal = calculateOrderPricing(row.current_price).total;
    if (estTotal > ctx.explicitMaxTotal) {
      return { eligible: false, reason: 'OVER_BUDGET' };
    }
  }
  if (
    ctx.explicitMaxSpice !== null &&
    row.spice_level !== null &&
    row.spice_level > ctx.explicitMaxSpice
  ) {
    return { eligible: false, reason: 'TOO_SPICY' };
  }
  return { eligible: true };
}

export function emptyPreferenceMemorySummary(
  enabled: boolean,
  resetAt: Date | string | null,
): PreferenceMemorySummary {
  return {
    enabled,
    reset_at: resetAt ? toIsoString(resetAt) : null,
    has_history: false,
    confidence: 'none',
    non_cancelled_orders_analyzed: 0,
    completed_orders_count: 0,
    in_flight_orders_count: 0,
    has_repeat_signal: false,
    top_restaurants: [],
    top_dishes: [],
    frequent_combos: [],
    last_order: null,
  };
}

/**
 * Pure deterministic preference memory aggregation & live eligibility annotation.
 * - Excludes CANCELLED orders completely.
 * - Respects resetAt cutoff strictly.
 * - Weights DELIVERED orders at 1.0 and non-cancelled in-flight orders at 0.6.
 * - Applies 30-day recency half-life decay and caps per-order quantity at 3.
 * - Uses composite IDs (dish_id / restaurant_id), never names, for aggregation.
 * - High confidence (4+ orders) requires at least one genuine repeat signal.
 */
export function computePreferenceMemory(
  rows: readonly OrderHistoryRow[],
  ctx: PreferenceMemoryEvalContext,
): PreferenceMemorySummary {
  if (!ctx.enabled) {
    return emptyPreferenceMemorySummary(false, ctx.resetAt);
  }

  const resetMs = ctx.resetAt ? toTimestampMs(ctx.resetAt) : null;
  const nowMs = (ctx.now ?? new Date()).getTime();
  const effectiveDiet = resolveEffectiveDiet(ctx.profileDiet, ctx.constraintDiet ?? null, null, {
    rejectWeakening: false,
  });
  const effectiveAllergens = new Set(
    normalizeAllergens([...ctx.profileAllergens, ...(ctx.constraintAllergens ?? [])]),
  );

  const evalCtx = {
    effectiveDiet,
    effectiveAllergens,
    profileCity: ctx.profileCity,
    explicitMaxPrice: ctx.explicitMaxPrice ?? null,
    explicitMaxTotal: ctx.explicitMaxTotal ?? null,
    explicitMaxSpice: ctx.explicitMaxSpice ?? null,
  };

  interface GroupedOrder {
    order_id: string;
    restaurant_id: string;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_cuisine: string;
    restaurant_is_open: boolean;
    status: Exclude<OrderStatus, 'CANCELLED'>;
    total: number;
    created_at_ms: number;
    created_at_iso: string;
    items: OrderHistoryRow[];
  }

  const ordersMap = new Map<string, GroupedOrder>();
  for (const row of rows) {
    if (row.status === 'CANCELLED') continue;
    const createdMs = toTimestampMs(row.created_at);
    if (resetMs !== null && createdMs <= resetMs) continue;

    let order = ordersMap.get(row.order_id);
    if (!order) {
      order = {
        order_id: row.order_id,
        restaurant_id: row.restaurant_id,
        restaurant_name: row.restaurant_name,
        restaurant_city: row.restaurant_city,
        restaurant_cuisine: row.restaurant_cuisine,
        restaurant_is_open: row.restaurant_is_open,
        status: row.status,
        total: row.total,
        created_at_ms: createdMs,
        created_at_iso: toIsoString(row.created_at),
        items: [],
      };
      ordersMap.set(row.order_id, order);
    }
    order.items.push(row);
  }

  const orders = [...ordersMap.values()].sort((a, b) => {
    if (b.created_at_ms !== a.created_at_ms) return b.created_at_ms - a.created_at_ms;
    return b.order_id.localeCompare(a.order_id);
  });

  if (orders.length === 0) {
    return emptyPreferenceMemorySummary(true, ctx.resetAt);
  }

  let completedOrdersCount = 0;
  let inFlightOrdersCount = 0;

  interface DishAcc {
    dish_id: string;
    name: string;
    previously_named?: string;
    restaurant_id: string;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_is_open: boolean;
    dish_exists: boolean;
    current_price: number | null;
    veg_type: DishType | null;
    jain_friendly: boolean | null;
    spice_level: number | null;
    allergens: string[];
    order_count: number;
    total_quantity: number;
    last_ordered_ms: number;
    last_ordered_iso: string;
    score: number;
  }

  interface RestaurantAcc {
    restaurant_id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    order_count: number;
    last_ordered_ms: number;
    last_ordered_iso: string;
    score: number;
  }

  interface ComboAcc {
    key: string;
    restaurant_id: string;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_is_open: boolean;
    dish_ids: string[];
    dish_names: string[];
    items: Array<{
      dish_exists: boolean;
      veg_type: DishType | null;
      jain_friendly: boolean | null;
      allergens: string[];
      current_price: number | null;
      spice_level: number | null;
    }>;
    order_count: number;
    last_ordered_ms: number;
    last_ordered_iso: string;
  }

  const dishAccMap = new Map<string, DishAcc>();
  const restAccMap = new Map<string, RestaurantAcc>();
  const comboAccMap = new Map<string, ComboAcc>();

  for (const order of orders) {
    const isDelivered = order.status === 'DELIVERED';
    if (isDelivered) completedOrdersCount += 1;
    else inFlightOrdersCount += 1;

    const statusWeight = isDelivered ? DELIVERED_WEIGHT : IN_FLIGHT_WEIGHT;
    const ageDays = Math.max(0, (nowMs - order.created_at_ms) / 86_400_000);
    const recencyWeight = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    const orderWeight = statusWeight * recencyWeight;

    // Restaurant accumulation (keyed by restaurant_id, never name).
    let restAcc = restAccMap.get(order.restaurant_id);
    if (!restAcc) {
      restAcc = {
        restaurant_id: order.restaurant_id,
        name: order.restaurant_name,
        city: order.restaurant_city,
        cuisine: order.restaurant_cuisine,
        is_open: order.restaurant_is_open,
        order_count: 0,
        last_ordered_ms: order.created_at_ms,
        last_ordered_iso: order.created_at_iso,
        score: 0,
      };
      restAccMap.set(order.restaurant_id, restAcc);
    }
    restAcc.order_count += 1;
    restAcc.score += orderWeight;
    if (order.created_at_ms > restAcc.last_ordered_ms) {
      restAcc.last_ordered_ms = order.created_at_ms;
      restAcc.last_ordered_iso = order.created_at_iso;
    }

    // Dish accumulation (keyed by dish_id, never dish_name).
    const seenDishIdsInOrder = new Set<string>();
    const comboEntries: Array<{
      dish_id: string;
      name: string;
      dish_exists: boolean;
      veg_type: DishType | null;
      jain_friendly: boolean | null;
      allergens: string[];
      current_price: number | null;
      spice_level: number | null;
    }> = [];

    for (const item of order.items) {
      const normalizedAllergens = normalizeAllergens(item.allergens ?? []);
      const displayName =
        item.dish_exists && item.current_dish_name
          ? item.current_dish_name
          : item.ordered_dish_name;
      const renamed =
        item.dish_exists &&
        item.current_dish_name &&
        item.current_dish_name !== item.ordered_dish_name
          ? item.ordered_dish_name
          : undefined;

      let dishAcc = dishAccMap.get(item.dish_id);
      if (!dishAcc) {
        dishAcc = {
          dish_id: item.dish_id,
          name: displayName,
          ...(renamed ? { previously_named: renamed } : {}),
          restaurant_id: order.restaurant_id,
          restaurant_name: order.restaurant_name,
          restaurant_city: order.restaurant_city,
          restaurant_is_open: order.restaurant_is_open,
          dish_exists: item.dish_exists,
          current_price: item.dish_exists ? item.current_price : null,
          veg_type: item.dish_exists ? item.veg_type : null,
          jain_friendly: item.dish_exists ? item.jain_friendly : null,
          spice_level: item.dish_exists ? item.spice_level : null,
          allergens: normalizedAllergens,
          order_count: 0,
          total_quantity: 0,
          last_ordered_ms: order.created_at_ms,
          last_ordered_iso: order.created_at_iso,
          score: 0,
        };
        dishAccMap.set(item.dish_id, dishAcc);
      } else if (!dishAcc.previously_named && renamed) {
        dishAcc.previously_named = renamed;
      }

      if (!seenDishIdsInOrder.has(item.dish_id)) {
        seenDishIdsInOrder.add(item.dish_id);
        dishAcc.order_count += 1;
        comboEntries.push({
          dish_id: item.dish_id,
          name: displayName,
          dish_exists: item.dish_exists,
          veg_type: item.dish_exists ? item.veg_type : null,
          jain_friendly: item.dish_exists ? item.jain_friendly : null,
          allergens: normalizedAllergens,
          current_price: item.dish_exists ? item.current_price : null,
          spice_level: item.dish_exists ? item.spice_level : null,
        });
      }
      dishAcc.total_quantity += item.quantity;
      dishAcc.score += orderWeight * Math.min(item.quantity, 3);
      if (order.created_at_ms > dishAcc.last_ordered_ms) {
        dishAcc.last_ordered_ms = order.created_at_ms;
        dishAcc.last_ordered_iso = order.created_at_iso;
      }
    }

    // Combo accumulation for multi-item orders (keyed by restaurant_id + sorted distinct dish_ids).
    if (comboEntries.length >= 2) {
      comboEntries.sort((a, b) => a.dish_id.localeCompare(b.dish_id));
      const key = `${order.restaurant_id}:${comboEntries.map((e) => e.dish_id).join(',')}`;
      let comboAcc = comboAccMap.get(key);
      if (!comboAcc) {
        comboAcc = {
          key,
          restaurant_id: order.restaurant_id,
          restaurant_name: order.restaurant_name,
          restaurant_city: order.restaurant_city,
          restaurant_is_open: order.restaurant_is_open,
          dish_ids: comboEntries.map((e) => e.dish_id),
          dish_names: comboEntries.map((e) => e.name),
          items: comboEntries.map((e) => ({
            dish_exists: e.dish_exists,
            veg_type: e.veg_type,
            jain_friendly: e.jain_friendly,
            allergens: e.allergens,
            current_price: e.current_price,
            spice_level: e.spice_level,
          })),
          order_count: 0,
          last_ordered_ms: order.created_at_ms,
          last_ordered_iso: order.created_at_iso,
        };
        comboAccMap.set(key, comboAcc);
      }
      comboAcc.order_count += 1;
      if (order.created_at_ms > comboAcc.last_ordered_ms) {
        comboAcc.last_ordered_ms = order.created_at_ms;
        comboAcc.last_ordered_iso = order.created_at_iso;
      }
    }
  }

  const allDishesSorted = [...dishAccMap.values()].sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    if (b.last_ordered_ms !== a.last_ordered_ms) return b.last_ordered_ms - a.last_ordered_ms;
    return a.dish_id.localeCompare(b.dish_id);
  });

  const allRestsSorted = [...restAccMap.values()].sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    if (b.last_ordered_ms !== a.last_ordered_ms) return b.last_ordered_ms - a.last_ordered_ms;
    return a.restaurant_id.localeCompare(b.restaurant_id);
  });

  const repeatedCombos = [...comboAccMap.values()]
    .filter((c) => c.order_count >= 2)
    .sort((a, b) => {
      if (b.order_count !== a.order_count) return b.order_count - a.order_count;
      if (b.last_ordered_ms !== a.last_ordered_ms) return b.last_ordered_ms - a.last_ordered_ms;
      return a.key.localeCompare(b.key);
    });

  const hasRepeatSignal =
    allDishesSorted.some((d) => d.order_count >= 2) ||
    allRestsSorted.some((r) => r.order_count >= 2) ||
    repeatedCombos.length > 0;

  let confidence: PreferenceMemoryConfidence;
  if (orders.length === 0) confidence = 'none';
  else if (orders.length === 1) confidence = 'low';
  else if (orders.length <= 3) confidence = 'medium';
  else confidence = hasRepeatSignal ? 'high' : 'medium';

  const topDishes: PreferenceMemoryDish[] = allDishesSorted.slice(0, MAX_DISHES).map((d) => {
    const check = evaluateDishEligibility(d, evalCtx);
    return {
      dish_id: d.dish_id,
      name: d.name,
      ...(d.previously_named ? { previously_named: d.previously_named } : {}),
      restaurant_id: d.restaurant_id,
      restaurant_name: d.restaurant_name,
      order_count: d.order_count,
      total_quantity: d.total_quantity,
      last_ordered_at: d.last_ordered_iso,
      score: roundScore(d.score),
      current_price: d.current_price,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      eligible: check.eligible,
      ...(check.reason ? { ineligible_reason: check.reason } : {}),
    };
  });

  const topRestaurants: PreferenceMemoryRestaurant[] = allRestsSorted
    .slice(0, MAX_RESTAURANTS)
    .map((r) => ({
      restaurant_id: r.restaurant_id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      is_open: r.is_open,
      order_count: r.order_count,
      last_ordered_at: r.last_ordered_iso,
      score: roundScore(r.score),
      same_city: r.city.toLowerCase() === ctx.profileCity.toLowerCase(),
    }));

  const frequentCombos: PreferenceMemoryCombo[] = repeatedCombos
    .slice(0, MAX_COMBOS)
    .map((c) => {
      const allExist = c.items.every((i) => i.dish_exists && i.current_price !== null);
      const estSubtotal = allExist
        ? c.items.reduce((sum, i) => sum + (i.current_price ?? 0), 0)
        : null;
      const estTotal = estSubtotal !== null ? calculateOrderPricing(estSubtotal).total : null;

      let ineligibleReason: PreferenceMemoryIneligibleReason | undefined;
      for (const item of c.items) {
        const check = evaluateDishEligibility(
          {
            ...item,
            restaurant_is_open: c.restaurant_is_open,
            restaurant_city: c.restaurant_city,
          },
          { ...evalCtx, explicitMaxTotal: null },
        );
        if (!check.eligible) {
          ineligibleReason = check.reason;
          break;
        }
      }
      if (
        !ineligibleReason &&
        evalCtx.explicitMaxTotal !== null &&
        estTotal !== null &&
        estTotal > evalCtx.explicitMaxTotal
      ) {
        ineligibleReason = 'OVER_BUDGET';
      }

      return {
        restaurant_id: c.restaurant_id,
        restaurant_name: c.restaurant_name,
        dish_ids: c.dish_ids,
        dish_names: c.dish_names,
        order_count: c.order_count,
        last_ordered_at: c.last_ordered_iso,
        current_estimated_total: estTotal,
        eligible: !ineligibleReason,
        ...(ineligibleReason ? { ineligible_reason: ineligibleReason } : {}),
      };
    });

  // Refinement A: last_order is ALWAYS the most recent non-cancelled order
  // (whether PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, or DELIVERED).
  const latest = orders[0]!;
  const spiceLevels = latest.items
    .filter((i) => i.dish_exists && i.spice_level !== null)
    .map((i) => i.spice_level as number);
  const avgSpice =
    spiceLevels.length > 0
      ? Math.round((spiceLevels.reduce((sum, s) => sum + s, 0) / spiceLevels.length) * 10) / 10
      : null;

  const lastOrder: PreferenceMemoryLastOrder = {
    order_id: latest.order_id,
    restaurant_id: latest.restaurant_id,
    restaurant_name: latest.restaurant_name,
    cuisine: latest.restaurant_cuisine,
    dish_ids: latest.items.map((i) => i.dish_id),
    dish_names: latest.items.map((i) =>
      i.dish_exists && i.current_dish_name ? i.current_dish_name : i.ordered_dish_name,
    ),
    total: latest.total,
    avg_spice_level: avgSpice,
    status: latest.status,
    is_completed: latest.status === 'DELIVERED',
    created_at: latest.created_at_iso,
  };

  return {
    enabled: true,
    reset_at: ctx.resetAt ? toIsoString(ctx.resetAt) : null,
    has_history: true,
    confidence,
    non_cancelled_orders_analyzed: orders.length,
    completed_orders_count: completedOrdersCount,
    in_flight_orders_count: inFlightOrdersCount,
    has_repeat_signal: hasRepeatSignal,
    top_restaurants: topRestaurants,
    top_dishes: topDishes,
    frequent_combos: frequentCombos,
    last_order: lastOrder,
  };
}

/**
 * Formats derived preference memory as compact XML-escaped JSON inside
 * <untrusted_order_history>...</untrusted_order_history>.
 * Returns null when disabled or empty so zero prompt tokens are added.
 */
export function formatPreferenceMemoryForPrompt(summary: PreferenceMemorySummary): string | null {
  if (!summary.enabled || !summary.has_history) {
    return null;
  }

  const compact = {
    confidence: summary.confidence,
    has_repeat_signal: summary.has_repeat_signal,
    completed_orders: summary.completed_orders_count,
    in_flight_orders: summary.in_flight_orders_count,
    top_restaurants: summary.top_restaurants.map((r) => ({
      id: r.restaurant_id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      orders: r.order_count,
      is_open: r.is_open,
      same_city: r.same_city,
    })),
    top_dishes: summary.top_dishes.map((d) => ({
      id: d.dish_id,
      name: d.name,
      ...(d.previously_named ? { previously_named: d.previously_named } : {}),
      restaurant_id: d.restaurant_id,
      orders: d.order_count,
      price: d.current_price,
      spice: d.spice_level,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      allergens: d.allergens,
      eligible: d.eligible,
      ...(d.ineligible_reason ? { reason: d.ineligible_reason } : {}),
    })),
    frequent_combos: summary.frequent_combos.map((c) => ({
      restaurant_id: c.restaurant_id,
      dish_ids: c.dish_ids,
      dish_names: c.dish_names,
      orders: c.order_count,
      est_total: c.current_estimated_total,
      eligible: c.eligible,
      ...(c.ineligible_reason ? { reason: c.ineligible_reason } : {}),
    })),
    last_order: summary.last_order
      ? {
          restaurant_id: summary.last_order.restaurant_id,
          restaurant_name: summary.last_order.restaurant_name,
          cuisine: summary.last_order.cuisine,
          dish_ids: summary.last_order.dish_ids,
          dish_names: summary.last_order.dish_names,
          total: summary.last_order.total,
          avg_spice: summary.last_order.avg_spice_level,
          status: summary.last_order.status,
          is_completed: summary.last_order.is_completed,
        }
      : null,
  };

  const escaped = escapeJsonStringsForXml(compact);
  return `<untrusted_order_history>\n${JSON.stringify(escaped)}\n</untrusted_order_history>`;
}

/**
 * Retrieves bounded, strictly user-scoped derived preference memory for the authenticated user.
 * Read-only advisory context; never mutates carts, orders, or confirmations.
 */
export async function getPreferenceMemory(
  userId: string,
  overrides?: {
    constraintDiet?: Diet | null;
    constraintAllergens?: readonly string[];
    explicitMaxPrice?: number | null;
    explicitMaxTotal?: number | null;
    explicitMaxSpice?: number | null;
  },
): Promise<PreferenceMemorySummary> {
  const pool = requirePool(getPool());

  const userRes = await queryReadWithRetry<{
    diet: Diet;
    allergens: string[];
    city: string;
    preference_memory_enabled: boolean;
    preference_memory_reset_at: Date | null;
  }>(
    pool,
    `SELECT diet, allergens, city, preference_memory_enabled, preference_memory_reset_at
     FROM users
     WHERE id = $1`,
    [userId],
    2,
  );
  const userRow = userRes.rows[0];
  if (!userRow) {
    throw new AppError('NOT_FOUND', 404, 'User profile not found.');
  }

  if (!userRow.preference_memory_enabled) {
    return emptyPreferenceMemorySummary(false, userRow.preference_memory_reset_at);
  }

  const historyRes = await queryReadWithRetry<OrderHistoryRow>(
    pool,
    `WITH recent_orders AS (
       SELECT
         o.id,
         o.restaurant_id,
         r.name        AS restaurant_name,
         r.city        AS restaurant_city,
         r.cuisine     AS restaurant_cuisine,
         r.is_open     AS restaurant_is_open,
         r.rating      AS restaurant_rating,
         o.status,
         o.total,
         o.created_at
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.user_id = $1
         AND o.status <> 'CANCELLED'
         AND ($2::timestamptz IS NULL OR o.created_at > $2::timestamptz)
       ORDER BY o.created_at DESC
       LIMIT $3
     )
     SELECT
       ro.id              AS order_id,
       ro.restaurant_id,
       ro.restaurant_name,
       ro.restaurant_city,
       ro.restaurant_cuisine,
       ro.restaurant_is_open,
       ro.restaurant_rating,
       ro.status,
       ro.total,
       ro.created_at,
       oi.dish_id,
       oi.dish_name       AS ordered_dish_name,
       oi.unit_price      AS ordered_unit_price,
       oi.quantity,
       d.name             AS current_dish_name,
       d.price            AS current_price,
       d.veg_type,
       d.jain_friendly,
       d.spice_level,
       d.allergens,
       d.prep_minutes,
       d.rating           AS dish_rating,
       (d.id IS NOT NULL) AS dish_exists
     FROM recent_orders ro
     JOIN order_items oi ON oi.order_id = ro.id
     LEFT JOIN dishes d ON d.id = oi.dish_id
     ORDER BY ro.created_at DESC, oi.dish_id ASC`,
    [userId, userRow.preference_memory_reset_at, MAX_ORDERS_FETCH],
    2,
  );

  return computePreferenceMemory(historyRes.rows, {
    enabled: userRow.preference_memory_enabled,
    resetAt: userRow.preference_memory_reset_at,
    profileDiet: userRow.diet,
    profileAllergens: userRow.allergens,
    profileCity: userRow.city,
    ...overrides,
  });
}

/**
 * Sets preference_memory_reset_at = NOW() so all prior orders are excluded from future
 * derived memory across every session/device — while keeping all orders & receipts intact.
 */
export async function clearPreferenceMemory(userId: string): Promise<{
  cleared: true;
  reset_at: string;
  memory: PreferenceMemorySummary;
}> {
  const pool = requirePool(getPool());
  const res = await pool.query<{
    preference_memory_enabled: boolean;
    preference_memory_reset_at: Date;
  }>(
    `UPDATE users
     SET preference_memory_reset_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING preference_memory_enabled, preference_memory_reset_at`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 404, 'User profile not found.');
  }

  await logAudit(pool, {
    userId,
    source: 'rest',
    action: 'memory.clear',
    metadata: { reset_at: row.preference_memory_reset_at.toISOString() },
  });

  return {
    cleared: true,
    reset_at: row.preference_memory_reset_at.toISOString(),
    memory: emptyPreferenceMemorySummary(
      row.preference_memory_enabled,
      row.preference_memory_reset_at,
    ),
  };
}
