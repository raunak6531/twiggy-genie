import crypto from 'node:crypto';
import type pg from 'pg';
import {
  type ConfirmationStage,
  type ConfirmationStatus,
  HIGH_VALUE_THRESHOLD_INR,
  type OrderPreviewRequest,
} from '@twiggy/shared';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { getDefaultOrSelectedAddress, getUserProfile, logAudit, type UserAddress } from './authService.js';
import { buildCartSummary, type CartSummary, upsertCartConstraints } from './cartService.js';
import { assertRestaurantOrderable, evaluateOrderLimits } from './guardrailService.js';

export interface CanonicalCartSnapshot {
  restaurant_id: string;
  address_id: string;
  items: Array<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
  }>;
  effective_diet: string;
  effective_allergens: string[];
  cart_max_total: number | null;
  effective_max_eta_minutes: number | null;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
}

export interface PreviewOrderResult {
  confirmation_id: string;
  final_confirmation_id?: string;
  stage: ConfirmationStage;
  status: ConfirmationStatus;
  requires_high_value_confirm: boolean;
  challenge_id: string | null;
  challenge_expires_at: string | null;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  address: UserAddress;
  items: CartSummary['items'];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  effective_constraints: CartSummary['effective_constraints'];
  warnings: string[];
  cart_hash: string;
  next_step: string;
}

interface ConfirmationDbRow {
  id: string;
  user_id: string;
  address_id: string;
  address_snapshot: UserAddress;
  restaurant_id: string;
  cart_snapshot: CanonicalCartSnapshot;
  cart_hash: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  requires_high_value_confirm: boolean;
  confirmation_stage: ConfirmationStage;
  status: ConfirmationStatus;
  parent_confirmation_id: string | null;
  high_value_challenge_id: string | null;
  high_value_challenge_expires_at: Date | null;
  high_value_confirmed_at: Date | null;
  warnings: string[];
  expires_at: Date;
  used_at: Date | null;
}

export function buildCanonicalSnapshot(
  cart: CartSummary,
  addressId: string,
): CanonicalCartSnapshot {
  const sortedItems = [...cart.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => ({
      dish_id: item.dish_id,
      dish_name: item.dish_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
    }));

  return {
    restaurant_id: cart.restaurant_id!,
    address_id: addressId,
    items: sortedItems,
    effective_diet: cart.effective_constraints.effective_diet,
    effective_allergens: [...cart.effective_constraints.effective_allergens].sort(),
    cart_max_total: cart.effective_constraints.cart_max_total,
    effective_max_eta_minutes: cart.effective_constraints.effective_max_eta_minutes,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    tax: cart.tax,
    total: cart.total,
  };
}

export function computeCartHash(snapshot: CanonicalCartSnapshot): string {
  return crypto.createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex');
}

function ttlExpiryDate(): Date {
  return new Date(Date.now() + env.CONFIRMATION_TTL_MINUTES * 60_000);
}

async function revalidateCartForCheckout(
  client: pg.PoolClient,
  userId: string,
  addressId?: string,
): Promise<{ cart: CartSummary; address: UserAddress; snapshot: CanonicalCartSnapshot; cartHash: string }> {
  const address = await getDefaultOrSelectedAddress(userId, addressId, client);
  const cart = await buildCartSummary(client, userId, {
    addressId: address.id,
    throwOnLimitViolation: true,
  });

  if (cart.items.length === 0 || !cart.restaurant_id || !cart.restaurant_name || !cart.restaurant_city) {
    throw new AppError('VALIDATION_ERROR', 400, 'Your cart is empty.');
  }

  assertRestaurantOrderable(
    {
      id: cart.restaurant_id,
      name: cart.restaurant_name,
      city: cart.restaurant_city,
      is_open: cart.is_open === true,
    },
    address.city,
  );

  evaluateOrderLimits(
    { total: cart.total, eta_minutes: cart.eta_minutes ?? 0 },
    cart.effective_constraints,
  );

  const snapshot = buildCanonicalSnapshot(cart, address.id);
  const cartHash = computeCartHash(snapshot);
  return { cart, address, snapshot, cartHash };
}

export async function createPreviewConfirmation(
  userId: string,
  input: OrderPreviewRequest,
  source: 'rest' | 'mcp' = 'rest',
): Promise<PreviewOrderResult> {
  if (input.challenge_id) {
    // Stage-2 confirmation via preview_order({ challenge_id }) — reuses exact same logic as REST.
    return confirmHighValueChallenge(
      userId,
      { challenge_id: input.challenge_id },
      source,
    );
  }

  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Canonical lock order (carts -> order_confirmations) serializes previews with cart mutations.
    const lockedCartRes = await client.query<{ id: string }>(
      'SELECT id FROM carts WHERE user_id = $1 FOR UPDATE',
      [userId],
    );
    const lockedCartId = lockedCartRes.rows[0]?.id;

    if (input.constraints) {
      const profile = await getUserProfile(userId, client);
      if (!lockedCartId) {
        throw new AppError('VALIDATION_ERROR', 400, 'Your cart is empty.');
      }
      const existingConstraints = await buildCartSummary(client, userId);
      await upsertCartConstraints(
        client,
        lockedCartId,
        profile.diet,
        existingConstraints.cart_constraints,
        input.constraints,
      );
    }

    const { cart, address, snapshot, cartHash } = await revalidateCartForCheckout(
      client,
      userId,
      input.address_id,
    );

    const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD_INR;
    const stage: ConfirmationStage = requiresHighValue ? 'HIGH_VALUE_CHALLENGE' : 'STANDARD';
    const status: ConfirmationStatus = requiresHighValue ? 'AWAITING_HIGH_VALUE_CONFIRM' : 'READY';
    const challengeId = requiresHighValue ? crypto.randomUUID() : null;
    const expiresAt = ttlExpiryDate();
    const challengeExpiresAt = requiresHighValue ? expiresAt : null;

    const inserted = await client.query<ConfirmationDbRow>(
      `INSERT INTO order_confirmations (
         user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
         subtotal, delivery_fee, tax, total, eta_minutes,
         requires_high_value_confirm, confirmation_stage, status,
         high_value_challenge_id, high_value_challenge_expires_at,
         warnings, expires_at
       ) VALUES (
         $1, $2, $3::jsonb, $4, $5::jsonb, $6,
         $7, $8, $9, $10, $11,
         $12, $13, $14,
         $15, $16,
         $17::text[], $18
       )
       RETURNING *`,
      [
        userId,
        address.id,
        JSON.stringify(address),
        cart.restaurant_id,
        JSON.stringify(snapshot),
        cartHash,
        cart.subtotal,
        cart.delivery_fee,
        cart.tax,
        cart.total,
        cart.eta_minutes,
        requiresHighValue,
        stage,
        status,
        challengeId,
        challengeExpiresAt,
        cart.warnings,
        expiresAt,
      ],
    );
    const row = inserted.rows[0]!;

    await logAudit(client, {
      userId,
      source,
      action: 'order.preview',
      metadata: {
        confirmation_id: row.id,
        stage: row.confirmation_stage,
        total: row.total,
        requires_high_value_confirm: requiresHighValue,
      },
    });

    await client.query('COMMIT');

    return {
      confirmation_id: row.id,
      stage: row.confirmation_stage,
      status: row.status,
      requires_high_value_confirm: row.requires_high_value_confirm,
      challenge_id: row.high_value_challenge_id,
      challenge_expires_at: row.high_value_challenge_expires_at?.toISOString() ?? null,
      expires_at: row.expires_at.toISOString(),
      restaurant_id: cart.restaurant_id!,
      restaurant_name: cart.restaurant_name!,
      address,
      items: cart.items,
      subtotal: row.subtotal,
      delivery_fee: row.delivery_fee,
      tax: row.tax,
      total: row.total,
      eta_minutes: row.eta_minutes,
      effective_constraints: cart.effective_constraints,
      warnings: row.warnings,
      cart_hash: row.cart_hash,
      next_step: requiresHighValue
        ? `Order total ₹${row.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit user confirmation of challenge_id is required to obtain a final_confirmation_id before placing the order.`
        : 'Call place_order with confirmation_id after explicit user confirmation.',
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function confirmHighValueChallenge(
  userId: string,
  input: { confirmation_id?: string; challenge_id: string },
  source: 'rest' | 'mcp' = 'rest',
): Promise<PreviewOrderResult> {
  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Canonical lock order (carts -> order_confirmations) prevents deadlocks with mutateCart.
    await client.query('SELECT id FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);

    const res = await client.query<ConfirmationDbRow>(
      `SELECT *
       FROM order_confirmations
       WHERE high_value_challenge_id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.challenge_id, userId],
    );
    const challenge = res.rows[0];
    if (!challenge) {
      throw new AppError(
        'INVALID_CONFIRMATION',
        403,
        'High-value challenge not found or does not belong to your account.',
      );
    }

    if (input.confirmation_id && challenge.id !== input.confirmation_id) {
      throw new AppError(
        'INVALID_CONFIRMATION',
        400,
        'confirmation_id does not match the provided challenge_id.',
      );
    }

    if (challenge.confirmation_stage !== 'HIGH_VALUE_CHALLENGE') {
      throw new AppError('INVALID_CONFIRMATION', 400, 'Invalid confirmation stage.');
    }

    if (challenge.status !== 'AWAITING_HIGH_VALUE_CONFIRM' || challenge.used_at !== null) {
      throw new AppError(
        'INVALID_CONFIRMATION',
        409,
        `High-value challenge is no longer active (status: ${challenge.status}).`,
      );
    }

    const challengeExpiry = challenge.high_value_challenge_expires_at ?? challenge.expires_at;
    if (challengeExpiry.getTime() <= Date.now()) {
      await client.query(
        `UPDATE order_confirmations SET status = 'EXPIRED' WHERE id = $1`,
        [challenge.id],
      );
      await client.query('COMMIT');
      throw new AppError(
        'INVALID_CONFIRMATION',
        410,
        'High-value confirmation challenge has expired. Please preview your order again.',
      );
    }

    const { cart, address, snapshot, cartHash } = await revalidateCartForCheckout(
      client,
      userId,
      challenge.address_id,
    );

    if (cartHash !== challenge.cart_hash) {
      throw new AppError(
        'CART_MODIFIED',
        409,
        'Your cart, constraints, or address changed after preview. Please preview your order again.',
      );
    }

    // Atomically supersede the stage-1 challenge so it can never be reused.
    const updateRes = await client.query(
      `UPDATE order_confirmations
       SET status = 'SUPERSEDED', high_value_confirmed_at = NOW()
       WHERE id = $1
         AND user_id = $2
         AND status = 'AWAITING_HIGH_VALUE_CONFIRM'
       RETURNING id`,
      [challenge.id, userId],
    );
    if (updateRes.rowCount !== 1) {
      throw new AppError(
        'INVALID_CONFIRMATION',
        409,
        'High-value challenge was already consumed.',
      );
    }

    const finalExpiresAt = ttlExpiryDate();
    const finalRes = await client.query<ConfirmationDbRow>(
      `INSERT INTO order_confirmations (
         user_id, address_id, address_snapshot, restaurant_id, cart_snapshot, cart_hash,
         subtotal, delivery_fee, tax, total, eta_minutes,
         requires_high_value_confirm, confirmation_stage, status,
         parent_confirmation_id, high_value_confirmed_at, warnings, expires_at
       ) VALUES (
         $1, $2, $3::jsonb, $4, $5::jsonb, $6,
         $7, $8, $9, $10, $11,
         true, 'HIGH_VALUE_FINAL', 'READY',
         $12, NOW(), $13::text[], $14
       )
       RETURNING *`,
      [
        userId,
        address.id,
        JSON.stringify(address),
        cart.restaurant_id,
        JSON.stringify(snapshot),
        cartHash,
        cart.subtotal,
        cart.delivery_fee,
        cart.tax,
        cart.total,
        cart.eta_minutes,
        challenge.id,
        cart.warnings,
        finalExpiresAt,
      ],
    );
    const finalRow = finalRes.rows[0]!;

    await logAudit(client, {
      userId,
      source,
      action: 'order.high_value_confirm',
      metadata: {
        parent_confirmation_id: challenge.id,
        final_confirmation_id: finalRow.id,
        total: finalRow.total,
      },
    });

    await client.query('COMMIT');

    return {
      confirmation_id: finalRow.id,
      final_confirmation_id: finalRow.id,
      stage: finalRow.confirmation_stage,
      status: finalRow.status,
      requires_high_value_confirm: true,
      challenge_id: null,
      challenge_expires_at: null,
      expires_at: finalRow.expires_at.toISOString(),
      restaurant_id: cart.restaurant_id!,
      restaurant_name: cart.restaurant_name!,
      address,
      items: cart.items,
      subtotal: finalRow.subtotal,
      delivery_fee: finalRow.delivery_fee,
      tax: finalRow.tax,
      total: finalRow.total,
      eta_minutes: finalRow.eta_minutes,
      effective_constraints: cart.effective_constraints,
      warnings: finalRow.warnings,
      cart_hash: finalRow.cart_hash,
      next_step: 'Call place_order with final_confirmation_id to place the order.',
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function consumeReadyConfirmation(
  client: pg.PoolClient,
  userId: string,
  confirmationId: string,
): Promise<{
  confirmation: ConfirmationDbRow;
  cart: CartSummary;
}> {
  // Canonical lock order (carts -> order_confirmations) prevents deadlocks with mutateCart.
  await client.query('SELECT id FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);

  const res = await client.query<ConfirmationDbRow>(
    `SELECT *
     FROM order_confirmations
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [confirmationId, userId],
  );
  const confirmation = res.rows[0];
  if (!confirmation) {
    throw new AppError(
      'INVALID_CONFIRMATION',
      403,
      'Confirmation ID not found or does not belong to your account.',
    );
  }

  if (
    confirmation.confirmation_stage === 'HIGH_VALUE_CHALLENGE' ||
    confirmation.status === 'AWAITING_HIGH_VALUE_CONFIRM'
  ) {
    throw new AppError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      403,
      `Order total ₹${confirmation.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Complete the separate high-value confirmation challenge before placing this order.`,
      { challenge_id: confirmation.high_value_challenge_id },
    );
  }

  if (confirmation.used_at !== null || confirmation.status === 'USED') {
    throw new AppError(
      'INVALID_CONFIRMATION',
      409,
      'This confirmation ID has already been used.',
    );
  }

  if (confirmation.status !== 'READY') {
    throw new AppError(
      'INVALID_CONFIRMATION',
      409,
      `This confirmation ID cannot be used (status: ${confirmation.status}).`,
    );
  }

  if (confirmation.expires_at.getTime() <= Date.now()) {
    throw new AppError(
      'INVALID_CONFIRMATION',
      410,
      'This confirmation ID has expired. Please preview your order again.',
    );
  }

  const { cart, cartHash } = await revalidateCartForCheckout(
    client,
    userId,
    confirmation.address_id,
  );

  if (cartHash !== confirmation.cart_hash) {
    throw new AppError(
      'CART_MODIFIED',
      409,
      'Your cart, constraints, prices, or address changed after preview. Please preview your order again.',
    );
  }

  // Atomic single-use consumption guard against concurrent replay attacks.
  const consumed = await client.query<ConfirmationDbRow>(
    `UPDATE order_confirmations
     SET status = 'USED', used_at = NOW()
     WHERE id = $1
       AND user_id = $2
       AND status = 'READY'
       AND confirmation_stage IN ('STANDARD', 'HIGH_VALUE_FINAL')
       AND used_at IS NULL
       AND expires_at > NOW()
     RETURNING *`,
    [confirmation.id, userId],
  );
  if (consumed.rowCount !== 1) {
    throw new AppError(
      'INVALID_CONFIRMATION',
      409,
      'Confirmation ID could not be consumed (already used or expired).',
    );
  }

  return { confirmation: consumed.rows[0]!, cart };
}
