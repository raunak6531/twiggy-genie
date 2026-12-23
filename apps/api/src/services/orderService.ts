import crypto from 'node:crypto';
import type pg from 'pg';
import {
  type HighValueConfirmRequest,
  type OrderPreviewRequest,
  type OrderStatus,
} from '@twiggy/shared';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { logAudit, type UserAddress } from './authService.js';
import { clearCartInTx } from './cartService.js';
import {
  confirmHighValueChallenge,
  consumeReadyConfirmation,
  createPreviewConfirmation,
  type PreviewOrderResult,
} from './confirmationService.js';
import {
  getNextForwardStatus,
  reconcileOrderLifecycle,
  transitionOrderStatus,
} from './lifecycleService.js';

export interface OrderItemRecord {
  dish_id: string;
  dish_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface OrderEventRecord {
  status: OrderStatus;
  note: string | null;
  created_at: string;
}

export interface OrderDetail {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  address_snapshot: UserAddress;
  status: OrderStatus;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  confirmation_id: string;
  created_at: string;
  updated_at: string;
  items: OrderItemRecord[];
  events: OrderEventRecord[];
}

function generateOrderId(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `ORD-${datePart}-${randomPart}`;
}

async function fetchOrderDetail(
  client: pg.Pool | pg.PoolClient,
  orderId: string,
  userId: string,
  reconcileNow?: Date,
): Promise<OrderDetail> {
  const orderRes = await client.query<{
    id: string;
    user_id: string;
    restaurant_id: string;
    restaurant_name: string;
    address_snapshot: UserAddress;
    status: OrderStatus;
    subtotal: number;
    delivery_fee: number;
    tax: number;
    total: number;
    eta_minutes: number;
    confirmation_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT o.*, r.name AS restaurant_name
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, userId],
  );
  const row = orderRes.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 404, `Order "${orderId}" not found.`);
  }

  const currentStatus = await reconcileOrderLifecycle(
    client,
    { id: row.id, status: row.status, created_at: row.created_at },
    { now: reconcileNow },
  );

  const itemsRes = await client.query<{
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
  }>(
    `SELECT dish_id, dish_name, unit_price, quantity
     FROM order_items
     WHERE order_id = $1
     ORDER BY dish_id ASC`,
    [row.id],
  );

  const eventsRes = await client.query<{
    status: OrderStatus;
    note: string | null;
    created_at: Date;
  }>(
    `SELECT status, note, created_at
     FROM order_events
     WHERE order_id = $1
     ORDER BY created_at ASC, id ASC`,
    [row.id],
  );

  const refreshedUpdatedAt =
    eventsRes.rows.length > 0
      ? eventsRes.rows[eventsRes.rows.length - 1]!.created_at
      : row.updated_at;

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    address_snapshot: row.address_snapshot,
    status: currentStatus,
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    tax: row.tax,
    total: row.total,
    eta_minutes: row.eta_minutes,
    confirmation_id: row.confirmation_id,
    created_at: row.created_at.toISOString(),
    updated_at: refreshedUpdatedAt.toISOString(),
    items: itemsRes.rows.map((i) => ({
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      unit_price: i.unit_price,
      quantity: i.quantity,
      line_total: i.unit_price * i.quantity,
    })),
    events: eventsRes.rows.map((e) => ({
      status: e.status,
      note: e.note,
      created_at: e.created_at.toISOString(),
    })),
  };
}

export async function previewOrder(
  userId: string,
  input: OrderPreviewRequest,
  source: 'rest' | 'mcp' = 'rest',
): Promise<PreviewOrderResult> {
  return createPreviewConfirmation(userId, input, source);
}

export async function confirmHighValueOrder(
  userId: string,
  input: HighValueConfirmRequest,
  source: 'rest' | 'mcp' = 'rest',
): Promise<PreviewOrderResult> {
  return confirmHighValueChallenge(userId, input, source);
}

export async function placeOrder(
  userId: string,
  confirmationId: string,
  source: 'rest' | 'mcp' = 'rest',
): Promise<OrderDetail> {
  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { confirmation, cart } = await consumeReadyConfirmation(
      client,
      userId,
      confirmationId,
    );

    const orderId = generateOrderId();

    await client.query(
      `INSERT INTO orders (
         id, user_id, restaurant_id, address_snapshot, status,
         subtotal, delivery_fee, tax, total, eta_minutes, confirmation_id
       ) VALUES (
         $1, $2, $3, $4::jsonb, 'PLACED',
         $5, $6, $7, $8, $9, $10
       )`,
      [
        orderId,
        userId,
        confirmation.restaurant_id,
        JSON.stringify(confirmation.address_snapshot),
        confirmation.subtotal,
        confirmation.delivery_fee,
        confirmation.tax,
        confirmation.total,
        confirmation.eta_minutes,
        confirmation.id,
      ],
    );

    for (const item of cart.items) {
      await client.query(
        `INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [orderId, item.dish_id, item.dish_name, item.unit_price, item.quantity],
      );
    }

    await client.query(
      `INSERT INTO order_events (order_id, status, note)
       VALUES ($1, 'PLACED', 'Order placed successfully.')`,
      [orderId],
    );

    await clearCartInTx(client, cart.cart_id);

    await logAudit(client, {
      userId,
      source,
      action: 'order.place',
      metadata: {
        order_id: orderId,
        confirmation_id: confirmation.id,
        restaurant_id: confirmation.restaurant_id,
        total: confirmation.total,
      },
    });

    await client.query('COMMIT');
    return fetchOrderDetail(pool, orderId, userId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listOrders(userId: string): Promise<OrderDetail[]> {
  const pool = requirePool(getPool());
  const res = await pool.query<{ id: string }>(
    `SELECT id FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId],
  );
  const details: OrderDetail[] = [];
  for (const row of res.rows) {
    details.push(await fetchOrderDetail(pool, row.id, userId));
  }
  return details;
}

export async function trackOrder(
  userId: string,
  orderId: string,
  options: { now?: Date } = {},
): Promise<OrderDetail> {
  const pool = requirePool(getPool());
  return fetchOrderDetail(pool, orderId, userId, options.now);
}

export async function cancelOrder(
  userId: string,
  orderId: string,
  reason?: string,
  source: 'rest' | 'mcp' = 'rest',
): Promise<OrderDetail> {
  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{
      id: string;
      status: OrderStatus;
      created_at: Date;
    }>(
      `SELECT id, status, created_at FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [orderId, userId],
    );
    const order = orderRes.rows[0];
    if (!order) {
      throw new AppError('NOT_FOUND', 404, `Order "${orderId}" not found.`);
    }

    const currentStatus = await reconcileOrderLifecycle(client, order);

    await transitionOrderStatus(client, {
      orderId: order.id,
      currentStatus,
      targetStatus: 'CANCELLED',
      note: reason ? `Order cancelled: ${reason}` : 'Order cancelled by user.',
    });

    await logAudit(client, {
      userId,
      source,
      action: 'order.cancel',
      metadata: { order_id: order.id, previous_status: currentStatus },
    });

    await client.query('COMMIT');
    return fetchOrderDetail(pool, order.id, userId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function advanceOrderForTest(
  userId: string,
  orderId: string,
  targetStatus?: OrderStatus,
): Promise<OrderDetail> {
  if (!env.ENABLE_LIFECYCLE_ADVANCE_ENDPOINT || env.NODE_ENV === 'production') {
    throw new AppError(
      'FORBIDDEN',
      403,
      'Lifecycle advance endpoint is disabled in this environment.',
    );
  }

  const pool = requirePool(getPool());
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{
      id: string;
      status: OrderStatus;
    }>(
      `SELECT id, status FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [orderId, userId],
    );
    const order = orderRes.rows[0];
    if (!order) {
      throw new AppError('NOT_FOUND', 404, `Order "${orderId}" not found.`);
    }

    const nextStatus = targetStatus ?? getNextForwardStatus(order.status);
    if (!nextStatus) {
      throw new AppError(
        'INVALID_ORDER_TRANSITION',
        409,
        `Order "${order.id}" is already in terminal status "${order.status}".`,
      );
    }

    await transitionOrderStatus(client, {
      orderId: order.id,
      currentStatus: order.status,
      targetStatus: nextStatus,
      note: `Simulator advanced status to ${nextStatus}.`,
    });

    await logAudit(client, {
      userId,
      source: 'rest',
      action: 'order.advance',
      metadata: { order_id: order.id, from: order.status, to: nextStatus },
    });

    await client.query('COMMIT');
    return fetchOrderDetail(pool, order.id, userId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
