import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { type EvalTokenRequest, getDefaultCityCoords } from '@twiggy/shared';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { issueAuthToken, logAudit } from './authService.js';
import { normalizeAllergens } from './guardrailService.js';

/**
 * Exact implementation of POST /api/eval/token.
 * Creates a fresh isolated evaluation user and deterministic default city address on every call.
 */
export async function createEvalToken(input: EvalTokenRequest): Promise<{ token: string }> {
  if (!env.EVAL_TOKEN_ENABLED) {
    throw new AppError('EVAL_TOKEN_DISABLED', 403, 'Evaluation token endpoint is disabled.');
  }

  const pool = requirePool(getPool());
  const uniqueSuffix = crypto.randomUUID();
  const email = `eval+${uniqueSuffix}@twiggy.local`;
  const randomPassword = crypto.randomBytes(24).toString('base64url');
  const passwordHash = await bcrypt.hash(randomPassword, 10);
  const allergens = normalizeAllergens(input.allergens);
  const coords = getDefaultCityCoords(input.city);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{
      id: string;
      email: string;
      role: 'user' | 'admin';
      is_eval: boolean;
    }>(
      `INSERT INTO users (email, password_hash, full_name, role, is_eval, diet, allergens, city, budget_limit)
       VALUES ($1, $2, $3, 'user', true, $4, $5::text[], $6, $7)
       RETURNING id, email, role, is_eval`,
      [
        email,
        passwordHash,
        `Eval User ${input.city}`,
        input.diet,
        allergens,
        input.city,
        input.budget ?? null,
      ],
    );
    const user = userRes.rows[0]!;

    await client.query(
      `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
       VALUES ($1, 'Default Eval Address', $2, $3, $4, $5, true)`,
      [user.id, `${input.city} Central Hub`, input.city, coords.lat, coords.lng],
    );

    await logAudit(client, {
      userId: user.id,
      source: 'eval',
      action: 'eval_token.create',
      metadata: {
        diet: input.diet,
        allergens,
        city: input.city,
        budget: input.budget ?? null,
      },
    });

    await client.query('COMMIT');
    const token = issueAuthToken(user);
    return { token };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
