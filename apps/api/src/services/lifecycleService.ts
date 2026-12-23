import type pg from 'pg';
import { ALLOWED_ORDER_TRANSITIONS, type OrderStatus } from '@twiggy/shared';
import { getLifecycleSchedule, type LifecycleSchedule } from '../config/env.js';
import { AppError } from '../errors.js';

const FORWARD_LIFECYCLE_STEPS: Array<{ status: OrderStatus; key: keyof Omit<LifecycleSchedule, 'autoAdvance'>; note: string }> = [
  { status: 'ACCEPTED', key: 'acceptedSec', note: 'Restaurant accepted your order.' },
  { status: 'PREPARING', key: 'preparingSec', note: 'Kitchen is preparing your dishes.' },
  { status: 'OUT_FOR_DELIVERY', key: 'outForDeliverySec', note: 'Delivery partner is on the way.' },
  { status: 'DELIVERED', key: 'deliveredSec', note: 'Order delivered. Enjoy your meal!' },
];

const FORWARD_INDEX: Partial<Record<OrderStatus, number>> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

export function isTransitionAllowed(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

/**
 * Pure schedule calculator (testable without waiting in real time).
 */
export function getScheduledStatusesToReach(
  currentStatus: OrderStatus,
  createdAt: Date,
  now: Date,
  schedule: LifecycleSchedule,
): Array<{ status: OrderStatus; at: Date; note: string }> {
  if (!schedule.autoAdvance) return [];
  const currentIdx = FORWARD_INDEX[currentStatus];
  if (currentIdx === undefined || currentIdx >= 4) {
    return [];
  }

  const elapsedSec = (now.getTime() - createdAt.getTime()) / 1000;
  const due: Array<{ status: OrderStatus; at: Date; note: string }> = [];

  for (let i = currentIdx; i < FORWARD_LIFECYCLE_STEPS.length; i++) {
    const step = FORWARD_LIFECYCLE_STEPS[i]!;
    const thresholdSec = schedule[step.key];
    if (elapsedSec >= thresholdSec) {
      due.push({
        status: step.status,
        at: new Date(createdAt.getTime() + thresholdSec * 1000),
        note: step.note,
      });
    } else {
      break;
    }
  }

  return due;
}

/**
 * Persists any scheduled lifecycle transitions based on orders.created_at.
 * Survives server restarts because state lives in PostgreSQL timestamps, not setTimeout.
 */
export async function reconcileOrderLifecycle(
  client: pg.Pool | pg.PoolClient,
  order: { id: string; status: OrderStatus; created_at: Date },
  options: { now?: Date; schedule?: LifecycleSchedule } = {},
): Promise<OrderStatus> {
  const schedule = options.schedule ?? getLifecycleSchedule();
  const now = options.now ?? new Date();
  const dueSteps = getScheduledStatusesToReach(order.status, order.created_at, now, schedule);

  let status = order.status;
  for (const step of dueSteps) {
    if (!isTransitionAllowed(status, step.status)) {
      break;
    }
    const updated = await client.query<{ status: OrderStatus }>(
      `UPDATE orders
       SET status = $1, updated_at = $2
       WHERE id = $3 AND status = $4
       RETURNING status`,
      [step.status, step.at, order.id, status],
    );
    if (updated.rowCount === 1) {
      await client.query(
        `INSERT INTO order_events (order_id, status, note, created_at)
         VALUES ($1, $2, $3, $4)`,
        [order.id, step.status, step.note, step.at],
      );
      status = step.status;
    } else {
      break;
    }
  }

  return status;
}

export function getNextForwardStatus(current: OrderStatus): OrderStatus | null {
  switch (current) {
    case 'PLACED':
      return 'ACCEPTED';
    case 'ACCEPTED':
      return 'PREPARING';
    case 'PREPARING':
      return 'OUT_FOR_DELIVERY';
    case 'OUT_FOR_DELIVERY':
      return 'DELIVERED';
    default:
      return null;
  }
}

export async function transitionOrderStatus(
  client: pg.PoolClient,
  params: {
    orderId: string;
    currentStatus: OrderStatus;
    targetStatus: OrderStatus;
    note?: string;
  },
): Promise<OrderStatus> {
  if (!isTransitionAllowed(params.currentStatus, params.targetStatus)) {
    throw new AppError(
      'INVALID_ORDER_TRANSITION',
      409,
      `Cannot transition order from "${params.currentStatus}" to "${params.targetStatus}".`,
      {
        from: params.currentStatus,
        to: params.targetStatus,
        allowed: ALLOWED_ORDER_TRANSITIONS[params.currentStatus],
      },
    );
  }

  const updated = await client.query<{ status: OrderStatus }>(
    `UPDATE orders
     SET status = $1, updated_at = NOW()
     WHERE id = $2 AND status = $3
     RETURNING status`,
    [params.targetStatus, params.orderId, params.currentStatus],
  );
  if (updated.rowCount !== 1) {
    throw new AppError(
      'INVALID_ORDER_TRANSITION',
      409,
      'Order status changed concurrently; please refresh and retry.',
    );
  }

  await client.query(
    `INSERT INTO order_events (order_id, status, note)
     VALUES ($1, $2, $3)`,
    [
      params.orderId,
      params.targetStatus,
      params.note ?? `Order status updated to ${params.targetStatus}.`,
    ],
  );

  return params.targetStatus;
}
