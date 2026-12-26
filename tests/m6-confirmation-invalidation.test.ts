import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../apps/api/src/app.js';
import { closePool, getPool } from '../apps/api/src/db/pool.js';

let server: http.Server;
let baseUrl: string;
const createdUserIds: string[] = [];

async function api(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

async function mintEvalUser() {
  const res = await api('/api/eval/token', {
    method: 'POST',
    body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 },
  });
  expect(res.status).toBe(200);
  const token = res.body.token as string;
  const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as {
    sub: string;
  };
  createdUserIds.push(payload.sub);
  return { token, userId: payload.sub };
}

async function getConfirmationStatus(id: string): Promise<string | null> {
  const pool = getPool()!;
  const res = await pool.query<{ status: string }>(
    'SELECT status FROM order_confirmations WHERE id = $1',
    [id],
  );
  return res.rows[0]?.status ?? null;
}

describe('Proactive confirmation invalidation on cart mutation (A->B->A defense)', () => {
  beforeAll(async () => {
    server = http.createServer(createApp());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    const pool = getPool();
    if (pool && createdUserIds.length > 0) {
      await pool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM agent_conversations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
  });

  it('invalidates standard confirmation on cart edit, keeps it invalid after A->B->A restore, and ignores failed mutations', async () => {
    const { token } = await mintEvalUser();

    // Add 1x D0001 (veg, ₹343) and preview -> conf1 READY
    expect(
      (await api('/api/cart/items', { method: 'POST', token, body: { dish_id: 'D0001', quantity: 1 } }))
        .status,
    ).toBe(200);
    const p1 = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    expect(p1.status).toBe(200);
    expect(p1.body.status).toBe('READY');
    const conf1 = p1.body.confirmation_id as string;

    // Failed cart mutation (nonveg D0002 for veg user) MUST NOT invalidate conf1
    const badMut = await api('/api/cart/items', {
      method: 'POST',
      token,
      body: { dish_id: 'D0002', quantity: 1 },
    });
    expect(badMut.status).toBe(400);
    expect(await getConfirmationStatus(conf1)).toBe('READY');

    // Modify cart: 1 -> 2 units (conf1 must become SUPERSEDED atomically)
    const edit = await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 2 } });
    expect(edit.status).toBe(200);
    expect(await getConfirmationStatus(conf1)).toBe('SUPERSEDED');

    // Restore original cart contents: 2 -> 1 unit (same exact cart_hash as conf1)
    const restore = await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 1 } });
    expect(restore.status).toBe(200);
    expect(await getConfirmationStatus(conf1)).toBe('SUPERSEDED');

    // Original conf1 MUST STILL be rejected even though cart contents match again
    const stalePlace = await api('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: conf1 },
    });
    expect(stalePlace.status).toBe(409);
    expect((stalePlace.body.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

    // Fresh preview generates a usable new confirmation ID
    const p2 = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    expect(p2.status).toBe(200);
    const conf2 = p2.body.confirmation_id as string;
    expect(conf2).not.toBe(conf1);
    const okPlace = await api('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: conf2 },
    });
    expect(okPlace.status).toBe(201);
  }, 60_000);

  it('invalidates active high-value challenge AND high-value final confirmation after cart edit + restore', async () => {
    const { token } = await mintEvalUser();

    // 7x D0001 (₹2,551) -> challenge1 (AWAITING_HIGH_VALUE_CONFIRM)
    expect(
      (await api('/api/cart/items', { method: 'POST', token, body: { dish_id: 'D0001', quantity: 7 } }))
        .status,
    ).toBe(200);
    const hv1 = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    expect(hv1.status).toBe(200);
    expect(hv1.body.status).toBe('AWAITING_HIGH_VALUE_CONFIRM');
    const hv1ConfId = hv1.body.confirmation_id as string;
    const challenge1 = hv1.body.challenge_id as string;

    // Modify 7 -> 6, then restore 6 -> 7
    expect((await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 6 } })).status).toBe(200);
    expect(await getConfirmationStatus(hv1ConfId)).toBe('SUPERSEDED');
    expect((await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 7 } })).status).toBe(200);

    // Old challenge1 must remain rejected even after restoring 7x D0001
    const staleChallenge = await api('/api/orders/high-value-confirm', {
      method: 'POST',
      token,
      body: { challenge_id: challenge1 },
    });
    expect(staleChallenge.status).toBe(409);
    expect((staleChallenge.body.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

    // Fresh challenge -> explicit confirm -> finalConf2 (READY)
    const hv2 = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    expect(hv2.status).toBe(200);
    const ack2 = await api('/api/orders/high-value-confirm', {
      method: 'POST',
      token,
      body: { challenge_id: hv2.body.challenge_id },
    });
    expect(ack2.status).toBe(200);
    const finalConf2 = ack2.body.final_confirmation_id as string;
    expect(await getConfirmationStatus(finalConf2)).toBe('READY');

    // Modify 7 -> 6, then restore 6 -> 7 -> finalConf2 must stay SUPERSEDED
    expect((await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 6 } })).status).toBe(200);
    expect(await getConfirmationStatus(finalConf2)).toBe('SUPERSEDED');
    expect((await api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 7 } })).status).toBe(200);

    const staleFinal = await api('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: finalConf2 },
    });
    expect(staleFinal.status).toBe(409);
    expect((staleFinal.body.error as { code: string }).code).toBe('INVALID_CONFIRMATION');

    // Fresh high-value cycle succeeds end to end
    const hv3 = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    const ack3 = await api('/api/orders/high-value-confirm', {
      method: 'POST',
      token,
      body: { challenge_id: hv3.body.challenge_id },
    });
    const finalConf3 = ack3.body.final_confirmation_id as string;
    expect(finalConf3).not.toBe(finalConf2);
    const placed = await api('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: finalConf3 },
    });
    expect(placed.status).toBe(201);
  }, 120_000);

  it('serializes concurrent cart mutation and preview cleanly without deadlocks', async () => {
    const { token } = await mintEvalUser();

    expect(
      (await api('/api/cart/items', { method: 'POST', token, body: { dish_id: 'D0001', quantity: 1 } }))
        .status,
    ).toBe(200);
    const initial = await api('/api/orders/preview', { method: 'POST', token, body: {} });
    const oldConf = initial.body.confirmation_id as string;

    const [mutRes, prevRes] = await Promise.all([
      api('/api/cart/items/D0001', { method: 'PATCH', token, body: { quantity: 2 } }),
      api('/api/orders/preview', { method: 'POST', token, body: {} }),
    ]);

    expect(mutRes.status).toBe(200);
    expect(prevRes.status).toBe(200);
    expect(await getConfirmationStatus(oldConf)).toBe('SUPERSEDED');
  });
});
