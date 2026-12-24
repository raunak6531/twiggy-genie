import type pg from 'pg';
import {
  calculateOrderPricing,
  type CartConstraintsInput,
  type CartMutationInput,
  type Diet,
  type DishType,
  type OrderPricingBreakdown,
} from '@twiggy/shared';
import { getPricingConfig } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { getDefaultOrSelectedAddress, getUserProfile, logAudit } from './authService.js';
import { computeCartEta, computeTravelMinutes } from './etaService.js';
import {
  assertDishSafeForConstraints,
  assertRestaurantOrderable,
  type EffectiveConstraints,
  evaluateOrderLimits,
  normalizeAllergens,
  resolveEffectiveConstraints,
  resolveEffectiveDiet,
  type StoredCartConstraints,
} from './guardrailService.js';

export interface CartItemSummary {
  dish_id: string;
  dish_name: string;
  veg_type: DishType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartSummary extends OrderPricingBreakdown {
  cart_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city: string | null;
  is_open: boolean | null;
  delivery_address_id: string | null;
  delivery_city: string;
  travel_minutes: number | null;
  eta_minutes: number | null;
  items: CartItemSummary[];
  item_count: number;
  cart_constraints: StoredCartConstraints;
  effective_constraints: EffectiveConstraints;
  warnings: string[];
}

const EMPTY_CONSTRAINTS: StoredCartConstraints = {
  extra_excluded_allergens: [],
  max_total: null,
  max_eta_minutes: null,
  diet_override: null,
};

async function ensureCartRow(
  client: pg.Pool | pg.PoolClient,
  userId: string,
): Promise<{ id: string; restaurant_id: string | null }> {
  const existing = await client.query<{ id: string; restaurant_id: string | null }>(
    'SELECT id, restaurant_id FROM carts WHERE user_id = $1',
    [userId],
  );
  if (existing.rows[0]) {
    return existing.rows[0];
  }

  const inserted = await client.query<{ id: string; restaurant_id: string | null }>(
    `INSERT INTO carts (user_id)
     VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET updated_at = carts.updated_at
     RETURNING id, restaurant_id`,
    [userId],
  );
  return inserted.rows[0]!;
}

export async function loadCartConstraints(
  client: pg.Pool | pg.PoolClient,
  cartId: string,
): Promise<StoredCartConstraints> {
  const res = await client.query<{
    extra_excluded_allergens: string[];
    max_total: number | null;
    max_eta_minutes: number | null;
    diet_override: Diet | null;
  }>(
    `SELECT extra_excluded_allergens, max_total, max_eta_minutes, diet_override
     FROM cart_constraints
     WHERE cart_id = $1`,
    [cartId],
  );
  return res.rows[0] ?? { ...EMPTY_CONSTRAINTS };
}

export async function upsertCartConstraints(
  client: pg.PoolClient,
  cartId: string,
  profileDiet: Diet,
  current: StoredCartConstraints,
  patch: CartConstraintsInput,
): Promise<StoredCartConstraints> {
  // Reject explicit attempts to weaken profile diet restriction.
  if (patch.diet_override !== undefined && patch.diet_override !== null) {
    resolveEffectiveDiet(profileDiet, patch.diet_override, null, { rejectWeakening: true });
  }

  const next: StoredCartConstraints = {
    // Allergens are strictly additive with existing cart constraints & profile allergens.
    extra_excluded_allergens: normalizeAllergens([
      ...current.extra_excluded_allergens,
      ...(patch.extra_excluded_allergens ?? []),
    ]),
    max_total: patch.max_total !== undefined ? patch.max_total : current.max_total,
    max_eta_minutes:
      patch.max_eta_minutes !== undefined ? patch.max_eta_minutes : current.max_eta_minutes,
    diet_override: patch.diet_override !== undefined ? patch.diet_override : current.diet_override,
  };

  await client.query(
    `INSERT INTO cart_constraints (
       cart_id, extra_excluded_allergens, max_total, max_eta_minutes, diet_override, updated_at
     ) VALUES ($1, $2::text[], $3, $4, $5, NOW())
     ON CONFLICT (cart_id) DO UPDATE SET
       extra_excluded_allergens = EXCLUDED.extra_excluded_allergens,
       max_total = EXCLUDED.max_total,
       max_eta_minutes = EXCLUDED.max_eta_minutes,
       diet_override = EXCLUDED.diet_override,
       updated_at = NOW()`,
    [
      cartId,
      next.extra_excluded_allergens,
      next.max_total,
      next.max_eta_minutes,
      next.diet_override,
    ],
  );

  return next;
}

export async function buildCartSummary(
  client: pg.Pool | pg.PoolClient,
  userId: string,
  options: { addressId?: string; throwOnLimitViolation?: boolean } = {},
): Promise<CartSummary> {
  const profile = await getUserProfile(userId, client);
  const address = await getDefaultOrSelectedAddress(userId, options.addressId, client).catch(
    (err) => {
      if (options.addressId) throw err;
      return null;
    },
  );
  const cart = await ensureCartRow(client, userId);
  const storedConstraints = await loadCartConstraints(client, cart.id);

  const effectiveConstraints = resolveEffectiveConstraints({
    profileDiet: profile.diet,
    profileAllergens: profile.allergens,
    profileBudgetLimit: profile.budget_limit,
    cartConstraints: storedConstraints,
    rejectDietWeakening: false,
  });

  const itemRes = await client.query<{
    dish_id: string;
    quantity: number;
    name: string;
    veg_type: DishType;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    restaurant_id: string;
    restaurant_name: string;
    restaurant_city: string;
    is_open: boolean;
    lat: number;
    lng: number;
  }>(
    `SELECT
       ci.dish_id, ci.quantity,
       d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes,
       r.id AS restaurant_id, r.name AS restaurant_name, r.city AS restaurant_city,
       r.is_open, r.lat, r.lng
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE ci.cart_id = $1
     ORDER BY ci.dish_id ASC`,
    [cart.id],
  );

  const items: CartItemSummary[] = itemRes.rows.map((row) => ({
    dish_id: row.dish_id,
    dish_name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    spice_level: row.spice_level,
    allergens: row.allergens,
    unit_price: row.price,
    quantity: row.quantity,
    line_total: row.price * row.quantity,
    prep_minutes: row.prep_minutes,
  }));

  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const pricing = calculateOrderPricing(subtotal, getPricingConfig());
  const firstRow = itemRes.rows[0];
  const deliveryCity = address?.city ?? profile.city;

  const travelMinutes =
    firstRow && address
      ? computeTravelMinutes(
          { lat: firstRow.lat, lng: firstRow.lng },
          { lat: address.lat, lng: address.lng },
        )
      : null;

  const etaMinutes =
    firstRow && travelMinutes !== null
      ? computeCartEta(
          items.map((item) => item.prep_minutes),
          travelMinutes,
        )
      : null;

  const warnings: string[] = [];

  if (firstRow) {
    if (!firstRow.is_open) {
      warnings.push(
        `RESTAURANT_CLOSED: ${firstRow.restaurant_name} (${firstRow.restaurant_id}) is closed.`,
      );
    }
    if (firstRow.restaurant_city.toLowerCase() !== deliveryCity.toLowerCase()) {
      warnings.push(
        `CITY_MISMATCH: ${firstRow.restaurant_name} is in ${firstRow.restaurant_city}, outside your delivery city (${deliveryCity}).`,
      );
    }
    for (const item of items) {
      try {
        assertDishSafeForConstraints(
          {
            id: item.dish_id,
            name: item.dish_name,
            veg_type: item.veg_type,
            jain_friendly: item.jain_friendly,
            allergens: item.allergens,
          },
          effectiveConstraints,
        );
      } catch (err) {
        if (options.throwOnLimitViolation) throw err;
        warnings.push(err instanceof Error ? err.message : 'Item violates safety constraints.');
      }
    }

    if (etaMinutes !== null) {
      try {
        const limitCheck = evaluateOrderLimits(
          { total: pricing.total, eta_minutes: etaMinutes },
          effectiveConstraints,
        );
        warnings.push(...limitCheck.warnings);
      } catch (err) {
        if (options.throwOnLimitViolation) throw err;
        warnings.push(err instanceof Error ? err.message : 'Cart exceeds active limits.');
      }
    }
  }

  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  return {
    cart_id: cart.id,
    restaurant_id: firstRow?.restaurant_id ?? null,
    restaurant_name: firstRow?.restaurant_name ?? null,
    restaurant_city: firstRow?.restaurant_city ?? null,
    is_open: firstRow?.is_open ?? null,
    delivery_address_id: address?.id ?? null,
    delivery_city: deliveryCity,
    travel_minutes: travelMinutes,
    eta_minutes: etaMinutes,
    items,
    item_count: itemCount,
    ...pricing,
    cart_constraints: storedConstraints,
    effective_constraints: effectiveConstraints,
    warnings,
  };
}

export async function invalidatePendingConfirmationsInTx(
  client: pg.PoolClient,
  userId: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE order_confirmations
     SET status = 'SUPERSEDED'
     WHERE user_id = $1
       AND status IN ('READY', 'AWAITING_HIGH_VALUE_CONFIRM')`,
    [userId],
  );
  return res.rowCount ?? 0;
}

export async function clearCartInTx(client: pg.PoolClient, cartId: string): Promise<void> {
  await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
  await client.query('DELETE FROM cart_constraints WHERE cart_id = $1', [cartId]);
  await client.query('UPDATE carts SET restaurant_id = NULL, updated_at = NOW() WHERE id = $1', [
    cartId,
  ]);
}

export async function getCart(userId: string): Promise<CartSummary> {
  const pool = requirePool(getPool());
  return buildCartSummary(pool, userId);
}

export async function mutateCart(
  userId: string,
  input: CartMutationInput,
  source: 'rest' | 'mcp' = 'rest',
): Promise<CartSummary> {
  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const profile = await getUserProfile(userId, client);
    const address = await getDefaultOrSelectedAddress(userId, undefined, client);
    const cart = await ensureCartRow(client, userId);

    // Lock cart row to serialize concurrent mutations from the same user.
    await client.query('SELECT id FROM carts WHERE id = $1 FOR UPDATE', [cart.id]);

    if (input.mode === 'clear') {
      await clearCartInTx(client, cart.id);
      if (input.constraints) {
        await upsertCartConstraints(client, cart.id, profile.diet, EMPTY_CONSTRAINTS, input.constraints);
      }
      const invalidatedCount = await invalidatePendingConfirmationsInTx(client, userId);
      await logAudit(client, {
        userId,
        source,
        action: 'cart.clear',
        metadata: { invalidated_confirmations: invalidatedCount },
      });
      await client.query('COMMIT');
      return buildCartSummary(pool, userId);
    }

    let storedConstraints = await loadCartConstraints(client, cart.id);
    if (input.constraints) {
      storedConstraints = await upsertCartConstraints(
        client,
        cart.id,
        profile.diet,
        storedConstraints,
        input.constraints,
      );
    }

    const effectiveConstraints = resolveEffectiveConstraints({
      profileDiet: profile.diet,
      profileAllergens: profile.allergens,
      profileBudgetLimit: profile.budget_limit,
      cartConstraints: storedConstraints,
      rejectDietWeakening: true,
    });

    const dishId = input.dish_id!;

    if (input.mode === 'remove' || (input.mode === 'set' && input.quantity === 0)) {
      await client.query('DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2', [
        cart.id,
        dishId,
      ]);

      const remaining = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM cart_items WHERE cart_id = $1',
        [cart.id],
      );
      if (Number(remaining.rows[0]?.count ?? 0) === 0) {
        await client.query(
          'UPDATE carts SET restaurant_id = NULL, updated_at = NOW() WHERE id = $1',
          [cart.id],
        );
      } else {
        await client.query('UPDATE carts SET updated_at = NOW() WHERE id = $1', [cart.id]);
      }

      const invalidatedCount = await invalidatePendingConfirmationsInTx(client, userId);
      await logAudit(client, {
        userId,
        source,
        action: 'cart.remove_item',
        metadata: { dish_id: dishId, invalidated_confirmations: invalidatedCount },
      });
      await client.query('COMMIT');
      return buildCartSummary(pool, userId);
    }

    // Look up authoritative dish + restaurant data from PostgreSQL.
    const dishRes = await client.query<{
      id: string;
      name: string;
      restaurant_id: string;
      veg_type: DishType;
      jain_friendly: boolean;
      allergens: string[];
      price: number;
      prep_minutes: number;
      restaurant_name: string;
      restaurant_city: string;
      is_open: boolean;
    }>(
      `SELECT
         d.id, d.name, d.restaurant_id, d.veg_type, d.jain_friendly, d.allergens, d.price, d.prep_minutes,
         r.name AS restaurant_name, r.city AS restaurant_city, r.is_open
       FROM dishes d
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = $1`,
      [dishId],
    );
    const dish = dishRes.rows[0];
    if (!dish) {
      throw new AppError('NOT_FOUND', 404, `Dish "${dishId}" not found.`);
    }

    assertRestaurantOrderable(
      {
        id: dish.restaurant_id,
        name: dish.restaurant_name,
        city: dish.restaurant_city,
        is_open: dish.is_open,
      },
      address.city,
    );

    assertDishSafeForConstraints(
      {
        id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        allergens: dish.allergens,
      },
      effectiveConstraints,
    );

    // Single-restaurant-per-cart check.
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      if (!input.clear_other_restaurant) {
        throw new AppError(
          'CONFLICT',
          409,
          `Your cart already contains items from restaurant ${cart.restaurant_id}. Clear the cart or set clear_other_restaurant=true to switch to ${dish.restaurant_id}.`,
          {
            current_restaurant_id: cart.restaurant_id,
            requested_restaurant_id: dish.restaurant_id,
          },
        );
      }
      await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
    }

    const existingItemRes = await client.query<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND dish_id = $2',
      [cart.id, dish.id],
    );
    const currentQty = existingItemRes.rows[0]?.quantity ?? 0;
    const requestedQty = input.quantity ?? 1;
    const nextQty = input.mode === 'set' ? requestedQty : currentQty + requestedQty;

    if (nextQty < 1 || nextQty > 50) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        `Resulting quantity (${nextQty}) must be between 1 and 50.`,
      );
    }

    await client.query(
      'UPDATE carts SET restaurant_id = $1, updated_at = NOW() WHERE id = $2',
      [dish.restaurant_id, cart.id],
    );

    await client.query(
      `INSERT INTO cart_items (cart_id, dish_id, quantity, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (cart_id, dish_id) DO UPDATE SET
         quantity = EXCLUDED.quantity,
         updated_at = NOW()`,
      [cart.id, dish.id, nextQty],
    );

    // Revalidate ALL constraints on the resulting cart inside the transaction.
    await buildCartSummary(client, userId, { throwOnLimitViolation: true });

    // Atomically invalidate any outstanding pending confirmations/challenges in the same tx.
    const invalidatedCount = await invalidatePendingConfirmationsInTx(client, userId);

    await logAudit(client, {
      userId,
      source,
      action: input.mode === 'set' ? 'cart.set_item' : 'cart.add_item',
      metadata: {
        dish_id: dish.id,
        restaurant_id: dish.restaurant_id,
        quantity: nextQty,
        invalidated_confirmations: invalidatedCount,
      },
    });

    await client.query('COMMIT');
    return buildCartSummary(pool, userId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function clearCart(userId: string): Promise<CartSummary> {
  return mutateCart(userId, { mode: 'clear', clear_other_restaurant: false });
}
