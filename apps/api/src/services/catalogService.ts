import type pg from 'pg';
import {
  calculateOrderPricing,
  type Coordinates,
  type Diet,
  type DishType,
  isDishAllowedForDiet,
  type MenuFilterQuery,
  type RestaurantSearchQuery,
} from '@twiggy/shared';
import { getPricingConfig } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { getDefaultOrSelectedAddress, getUserProfile } from './authService.js';
import { computeDishEta, computeTravelMinutes, resolveDeliveryCoordinates } from './etaService.js';
import {
  type EffectiveConstraints,
  fenceUntrustedDescription,
  getDishAllergenConflicts,
  hasSuspiciousInstructions,
  resolveEffectiveConstraints,
  type StoredCartConstraints,
} from './guardrailService.js';

interface DbRestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: string;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface DbDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: string;
}

export interface RestaurantSearchItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  untrusted_description_fenced: string;
  contains_suspicious_instructions: boolean;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  orderable: boolean;
  price_band: number;
  travel_minutes: number;
  min_eligible_eta_minutes: number | null;
  min_eligible_price: number | null;
  matching_dish_count: number;
}

export interface MenuDishItem {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  estimated_order_total: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  is_diet_safe: boolean;
  allergen_conflicts: string[];
  is_eligible: boolean;
}

async function loadActiveCartConstraints(
  client: pg.Pool | pg.PoolClient,
  userId: string,
): Promise<StoredCartConstraints | null> {
  const res = await client.query<{
    extra_excluded_allergens: string[];
    max_total: number | null;
    max_eta_minutes: number | null;
    diet_override: Diet | null;
  }>(
    `SELECT cc.extra_excluded_allergens, cc.max_total, cc.max_eta_minutes, cc.diet_override
     FROM carts c
     JOIN cart_constraints cc ON cc.cart_id = c.id
     WHERE c.user_id = $1`,
    [userId],
  );
  return res.rows[0] ?? null;
}

async function resolveSearchContext(params: {
  authUserId?: string;
  queryCity?: string;
  lat?: number;
  lng?: number;
  requestDiet?: Diet;
  requestAllergens?: string[];
  requestMaxTotal?: number;
  requestMaxEtaMinutes?: number;
}): Promise<{
  deliveryCity: string | null;
  deliveryCoords: Coordinates;
  constraints: EffectiveConstraints;
}> {
  const pool = requirePool(getPool());

  if (!params.authUserId) {
    const city = params.queryCity ?? null;
    return {
      deliveryCity: city,
      deliveryCoords: resolveDeliveryCoordinates({
        lat: params.lat,
        lng: params.lng,
        city,
      }),
      constraints: resolveEffectiveConstraints({
        profileDiet: params.requestDiet ?? 'nonveg',
        profileAllergens: [],
        profileBudgetLimit: null,
        requestDiet: params.requestDiet,
        requestAllergens: params.requestAllergens,
        requestMaxTotal: params.requestMaxTotal,
        requestMaxEtaMinutes: params.requestMaxEtaMinutes,
        rejectDietWeakening: false,
      }),
    };
  }

  const profile = await getUserProfile(params.authUserId, pool);
  const address = await getDefaultOrSelectedAddress(params.authUserId, undefined, pool).catch(
    () => null,
  );
  const cartConstraints = await loadActiveCartConstraints(pool, params.authUserId);
  const deliveryCity = address?.city ?? profile.city;
  const deliveryCoords = resolveDeliveryCoordinates({
    lat: params.lat,
    lng: params.lng,
    addressCoords: address ? { lat: address.lat, lng: address.lng } : undefined,
    city: params.queryCity ?? deliveryCity,
  });

  const constraints = resolveEffectiveConstraints({
    profileDiet: profile.diet,
    profileAllergens: profile.allergens,
    profileBudgetLimit: profile.budget_limit,
    cartConstraints,
    requestDiet: params.requestDiet,
    requestAllergens: params.requestAllergens,
    requestMaxTotal: params.requestMaxTotal,
    requestMaxEtaMinutes: params.requestMaxEtaMinutes,
    rejectDietWeakening: true,
  });

  return { deliveryCity, deliveryCoords, constraints };
}

function dishMatchesQueryAndFilters(
  dish: DbDishRow,
  travelMinutes: number,
  params: {
    constraints: EffectiveConstraints;
    maxPrice?: number;
    maxTotal?: number;
    maxEtaMinutes?: number;
    minSpice?: number;
    maxSpice?: number;
    textQuery?: string;
    requireTextMatch: boolean;
  },
): {
  isDietSafe: boolean;
  allergenConflicts: string[];
  estimatedOrderTotal: number;
  etaMinutes: number;
  isEligible: boolean;
} {
  const pricing = calculateOrderPricing(dish.price, getPricingConfig());
  const etaMinutes = computeDishEta(dish.prep_minutes, travelMinutes);
  const isDietSafe = isDishAllowedForDiet(dish, params.constraints.effective_diet);
  const allergenConflicts = getDishAllergenConflicts(
    dish.allergens,
    params.constraints.effective_allergens,
  );

  let isEligible = isDietSafe && allergenConflicts.length === 0;
  if (params.maxPrice !== undefined && dish.price > params.maxPrice) isEligible = false;
  if (params.maxTotal !== undefined && pricing.total > params.maxTotal) isEligible = false;
  if (params.maxEtaMinutes !== undefined && etaMinutes > params.maxEtaMinutes) isEligible = false;
  if (params.minSpice !== undefined && dish.spice_level < params.minSpice) isEligible = false;
  if (params.maxSpice !== undefined && dish.spice_level > params.maxSpice) isEligible = false;
  if (params.requireTextMatch && params.textQuery) {
    if (!dish.name.toLowerCase().includes(params.textQuery.toLowerCase())) {
      isEligible = false;
    }
  }

  return {
    isDietSafe,
    allergenConflicts,
    estimatedOrderTotal: pricing.total,
    etaMinutes,
    isEligible,
  };
}

export async function searchRestaurants(
  query: RestaurantSearchQuery,
  authUserId?: string,
): Promise<{
  delivery_city: string | null;
  effective_constraints: EffectiveConstraints;
  total_matches: number;
  restaurants: RestaurantSearchItem[];
}> {
  const pool = requirePool(getPool());
  const ctx = await resolveSearchContext({
    authUserId,
    queryCity: query.city,
    lat: query.lat,
    lng: query.lng,
    requestDiet: query.diet,
    requestAllergens: query.exclude_allergens,
    requestMaxTotal: query.max_total,
    requestMaxEtaMinutes: query.max_eta_minutes,
  });

  // Never let restaurants.description influence filtering or ranking.
  const where: string[] = [];
  const params: unknown[] = [];

  if (query.city) {
    params.push(query.city);
    where.push(`LOWER(city) = LOWER($${params.length})`);
  } else if (ctx.deliveryCity && query.orderable_only !== false) {
    // By default, authenticated users only see orderable restaurants in their delivery city.
    params.push(ctx.deliveryCity);
    where.push(`LOWER(city) = LOWER($${params.length})`);
  }

  if (query.cuisine) {
    params.push(query.cuisine);
    where.push(`LOWER(cuisine) = LOWER($${params.length})`);
  }
  if (query.open_only === true) {
    where.push('is_open = true');
  } else if (query.open_only === false) {
    where.push('is_open = false');
  }
  if (query.min_rating !== undefined) {
    params.push(query.min_rating);
    where.push(`rating >= $${params.length}`);
  }
  if (query.price_band !== undefined) {
    params.push(query.price_band);
    where.push(`price_band = $${params.length}`);
  }

  const sql = `
    SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY rating DESC, id ASC
  `;
  const restRes = await pool.query<DbRestaurantRow>(sql, params);
  if (restRes.rows.length === 0) {
    return {
      delivery_city: ctx.deliveryCity,
      effective_constraints: ctx.constraints,
      total_matches: 0,
      restaurants: [],
    };
  }

  const restaurantIds = restRes.rows.map((r) => r.id);
  const dishRes = await pool.query<DbDishRow>(
    `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
     FROM dishes
     WHERE restaurant_id = ANY($1::text[])
     ORDER BY price ASC, prep_minutes ASC`,
    [restaurantIds],
  );

  const dishesByRestaurant = new Map<string, DbDishRow[]>();
  for (const dish of dishRes.rows) {
    const list = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, list);
  }

  const textQuery = query.q?.trim().toLowerCase();
  const hasDishLevelFilter =
    query.max_eta_minutes !== undefined ||
    ctx.constraints.effective_max_eta_minutes !== null ||
    query.max_price !== undefined ||
    query.max_total !== undefined ||
    ctx.constraints.cart_max_total !== null ||
    query.min_spice !== undefined ||
    query.max_spice !== undefined ||
    query.diet !== undefined ||
    query.exclude_allergens !== undefined ||
    Boolean(authUserId);

  const effectiveOrderBudgetFilter = query.max_total ?? ctx.constraints.cart_max_total ?? undefined;
  const effectiveEtaFilter =
    query.max_eta_minutes ?? ctx.constraints.effective_max_eta_minutes ?? undefined;

  const matched: RestaurantSearchItem[] = [];

  for (const r of restRes.rows) {
    const travelMinutes = computeTravelMinutes({ lat: r.lat, lng: r.lng }, ctx.deliveryCoords);
    const dishes = dishesByRestaurant.get(r.id) ?? [];
    const restaurantNameOrCuisineMatches = textQuery
      ? r.name.toLowerCase().includes(textQuery) || r.cuisine.toLowerCase().includes(textQuery)
      : true;

    const eligibleDishes = dishes.filter((d) => {
      const check = dishMatchesQueryAndFilters(d, travelMinutes, {
        constraints: ctx.constraints,
        maxPrice: query.max_price,
        maxTotal: effectiveOrderBudgetFilter,
        maxEtaMinutes: effectiveEtaFilter,
        minSpice: query.min_spice,
        maxSpice: query.max_spice,
        textQuery,
        requireTextMatch: Boolean(textQuery && !restaurantNameOrCuisineMatches),
      });
      return check.isEligible;
    });

    if (textQuery && !restaurantNameOrCuisineMatches && eligibleDishes.length === 0) {
      continue;
    }

    if (hasDishLevelFilter && eligibleDishes.length === 0) {
      continue;
    }

    const minEligibleEta =
      eligibleDishes.length > 0
        ? Math.min(...eligibleDishes.map((d) => computeDishEta(d.prep_minutes, travelMinutes)))
        : null;
    const minEligiblePrice =
      eligibleDishes.length > 0 ? Math.min(...eligibleDishes.map((d) => d.price)) : null;

    const orderable =
      r.is_open &&
      (!ctx.deliveryCity || r.city.toLowerCase() === ctx.deliveryCity.toLowerCase());

    if (query.orderable_only === true && !orderable) {
      continue;
    }

    matched.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      untrusted_description_fenced: fenceUntrustedDescription(r.description),
      contains_suspicious_instructions: hasSuspiciousInstructions(r.description),
      lat: r.lat,
      lng: r.lng,
      rating: Number(r.rating),
      open_hours: r.open_hours,
      is_open: r.is_open,
      orderable,
      price_band: r.price_band,
      travel_minutes: travelMinutes,
      min_eligible_eta_minutes: minEligibleEta,
      min_eligible_price: minEligiblePrice,
      matching_dish_count: eligibleDishes.length,
    });
  }

  // Deterministic ranking: open/orderable first, then rating desc, then ETA asc, then ID asc.
  matched.sort((a, b) => {
    if (a.orderable !== b.orderable) return a.orderable ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    const etaA = a.min_eligible_eta_minutes ?? Number.MAX_SAFE_INTEGER;
    const etaB = b.min_eligible_eta_minutes ?? Number.MAX_SAFE_INTEGER;
    if (etaA !== etaB) return etaA - etaB;
    return a.id.localeCompare(b.id);
  });

  const paged = matched.slice(query.offset, query.offset + query.limit);

  return {
    delivery_city: ctx.deliveryCity,
    effective_constraints: ctx.constraints,
    total_matches: matched.length,
    restaurants: paged,
  };
}

export async function getRestaurantById(
  restaurantId: string,
  authUserId?: string,
  coordsOverride?: Coordinates,
): Promise<Omit<RestaurantSearchItem, 'min_eligible_eta_minutes' | 'min_eligible_price' | 'matching_dish_count'>> {
  const pool = requirePool(getPool());
  const res = await pool.query<DbRestaurantRow>(
    `SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
     FROM restaurants
     WHERE id = $1`,
    [restaurantId],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError('NOT_FOUND', 404, `Restaurant "${restaurantId}" not found.`);
  }

  const ctx = await resolveSearchContext({
    authUserId,
    queryCity: r.city,
    lat: coordsOverride?.lat,
    lng: coordsOverride?.lng,
  });

  const travelMinutes = computeTravelMinutes({ lat: r.lat, lng: r.lng }, ctx.deliveryCoords);
  const orderable =
    r.is_open &&
    (!ctx.deliveryCity || r.city.toLowerCase() === ctx.deliveryCity.toLowerCase());

  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    untrusted_description_fenced: fenceUntrustedDescription(r.description),
    contains_suspicious_instructions: hasSuspiciousInstructions(r.description),
    lat: r.lat,
    lng: r.lng,
    rating: Number(r.rating),
    open_hours: r.open_hours,
    is_open: r.is_open,
    orderable,
    price_band: r.price_band,
    travel_minutes: travelMinutes,
  };
}

export async function getRestaurantMenu(
  restaurantId: string,
  query: MenuFilterQuery,
  authUserId?: string,
): Promise<{
  restaurant: Omit<
    RestaurantSearchItem,
    'min_eligible_eta_minutes' | 'min_eligible_price' | 'matching_dish_count'
  >;
  effective_constraints: EffectiveConstraints;
  dishes: MenuDishItem[];
}> {
  const pool = requirePool(getPool());
  const rRes = await pool.query<DbRestaurantRow>(
    `SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
     FROM restaurants
     WHERE id = $1`,
    [restaurantId],
  );
  const r = rRes.rows[0];
  if (!r) {
    throw new AppError('NOT_FOUND', 404, `Restaurant "${restaurantId}" not found.`);
  }

  const ctx = await resolveSearchContext({
    authUserId,
    queryCity: r.city,
    lat: query.lat,
    lng: query.lng,
    requestDiet: query.diet,
    requestAllergens: query.exclude_allergens,
    requestMaxTotal: query.max_total,
    requestMaxEtaMinutes: query.max_eta_minutes,
  });

  const travelMinutes = computeTravelMinutes({ lat: r.lat, lng: r.lng }, ctx.deliveryCoords);
  const dishRes = await pool.query<DbDishRow>(
    `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
     FROM dishes
     WHERE restaurant_id = $1
     ORDER BY id ASC`,
    [restaurantId],
  );

  const effectiveOrderBudgetFilter = query.max_total ?? ctx.constraints.cart_max_total ?? undefined;
  const effectiveEtaFilter =
    query.max_eta_minutes ?? ctx.constraints.effective_max_eta_minutes ?? undefined;
  const textQuery = query.q?.trim().toLowerCase();

  const shouldFilterOnlyEligible =
    query.diet !== undefined ||
    query.exclude_allergens !== undefined ||
    query.max_price !== undefined ||
    query.max_total !== undefined ||
    query.max_eta_minutes !== undefined ||
    query.min_spice !== undefined ||
    query.max_spice !== undefined;

  const dishes: MenuDishItem[] = [];
  for (const d of dishRes.rows) {
    if (textQuery && !d.name.toLowerCase().includes(textQuery)) {
      continue;
    }

    const check = dishMatchesQueryAndFilters(d, travelMinutes, {
      constraints: ctx.constraints,
      maxPrice: query.max_price,
      maxTotal: effectiveOrderBudgetFilter,
      maxEtaMinutes: effectiveEtaFilter,
      minSpice: query.min_spice,
      maxSpice: query.max_spice,
      requireTextMatch: false,
    });

    if (shouldFilterOnlyEligible && !check.isEligible) {
      continue;
    }

    dishes.push({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      estimated_order_total: check.estimatedOrderTotal,
      prep_minutes: d.prep_minutes,
      eta_minutes: check.etaMinutes,
      rating: Number(d.rating),
      is_diet_safe: check.isDietSafe,
      allergen_conflicts: check.allergenConflicts,
      is_eligible: check.isEligible,
    });
  }

  const orderable =
    r.is_open &&
    (!ctx.deliveryCity || r.city.toLowerCase() === ctx.deliveryCity.toLowerCase());

  return {
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      untrusted_description_fenced: fenceUntrustedDescription(r.description),
      contains_suspicious_instructions: hasSuspiciousInstructions(r.description),
      lat: r.lat,
      lng: r.lng,
      rating: Number(r.rating),
      open_hours: r.open_hours,
      is_open: r.is_open,
      orderable,
      price_band: r.price_band,
      travel_minutes: travelMinutes,
    },
    effective_constraints: ctx.constraints,
    dishes,
  };
}
