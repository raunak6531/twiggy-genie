import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type pg from 'pg';
import {
  type AddressInput,
  type Diet,
  getDefaultCityCoords,
  type LoginInput,
  normalizeCity,
  type RegisterInput,
  type UpdateProfileInput,
} from '@twiggy/shared';
import { env } from '../config/env.js';
import { getPool, queryReadWithRetry } from '../db/pool.js';
import { AppError, requirePool } from '../errors.js';
import { normalizeAllergens } from './guardrailService.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: 'user' | 'admin';
  is_eval: boolean;
}

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: 'user' | 'admin';
  is_eval: boolean;
  diet: Diet;
  allergens: string[];
  city: string;
  budget_limit: number | null;
  preference_memory_enabled: boolean;
  preference_memory_reset_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserAddress {
  id: string;
  user_id: string;
  label: string;
  line1: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: string;
}

interface JwtPayloadShape {
  sub: string;
  email: string;
  role: 'user' | 'admin';
  is_eval: boolean;
  exp?: number;
}

function getJwtSecret(): string {
  if (!env.JWT_SECRET) {
    throw new AppError(
      'INTERNAL_ERROR',
      500,
      'JWT_SECRET is not configured. Add a strong secret to .env.',
    );
  }
  return env.JWT_SECRET;
}

export function issueAuthToken(user: AuthenticatedUser): string {
  const payload: JwtPayloadShape = {
    sub: user.id,
    email: user.email,
    role: user.role,
    is_eval: user.is_eval,
  };
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, getJwtSecret(), options);
}

export async function verifyAuthTokenWithExpiry(token: string): Promise<{
  user: AuthenticatedUser;
  expiresAt?: number;
}> {
  let decoded: JwtPayloadShape;
  try {
    decoded = jwt.verify(token, getJwtSecret()) as JwtPayloadShape;
  } catch {
    throw new AppError('UNAUTHORIZED', 401, 'Invalid or expired authentication token.');
  }

  if (!decoded.sub || typeof decoded.sub !== 'string') {
    throw new AppError('UNAUTHORIZED', 401, 'Malformed authentication token payload.');
  }

  const pool = requirePool(getPool());
  const res = await queryReadWithRetry<{
    id: string;
    email: string;
    role: 'user' | 'admin';
    is_eval: boolean;
  }>(pool, 'SELECT id, email, role, is_eval FROM users WHERE id = $1', [decoded.sub], 2);

  const user = res.rows[0];
  if (!user) {
    throw new AppError('UNAUTHORIZED', 401, 'Authenticated user no longer exists.');
  }

  return { user, expiresAt: decoded.exp };
}

export async function verifyAuthToken(token: string): Promise<AuthenticatedUser> {
  const { user } = await verifyAuthTokenWithExpiry(token);
  return user;
}

export async function logAudit(
  client: pg.Pool | pg.PoolClient,
  params: {
    userId: string | null;
    source: 'rest' | 'mcp' | 'agent' | 'eval' | 'system';
    action: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (user_id, source, action, metadata)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [params.userId, params.source, params.action, JSON.stringify(params.metadata ?? {})],
  );
}

function mapAddressRow(row: {
  id: string;
  user_id: string;
  label: string;
  line1: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: Date | string;
}): UserAddress {
  return {
    id: row.id,
    user_id: row.user_id,
    label: row.label,
    line1: row.line1,
    city: row.city,
    lat: Number(row.lat),
    lng: Number(row.lng),
    is_default: row.is_default,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

function mapProfileRow(row: {
  id: string;
  email: string;
  full_name: string;
  role: 'user' | 'admin';
  is_eval: boolean;
  diet: Diet;
  allergens: string[];
  city: string;
  budget_limit: number | null;
  preference_memory_enabled?: boolean;
  preference_memory_reset_at?: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): UserProfile {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    is_eval: row.is_eval,
    diet: row.diet,
    allergens: row.allergens,
    city: row.city,
    budget_limit: row.budget_limit,
    preference_memory_enabled: row.preference_memory_enabled ?? true,
    preference_memory_reset_at: row.preference_memory_reset_at
      ? row.preference_memory_reset_at instanceof Date
        ? row.preference_memory_reset_at.toISOString()
        : row.preference_memory_reset_at
      : null,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

export async function registerUser(
  input: RegisterInput,
): Promise<{ token: string; user: UserProfile; default_address: UserAddress }> {
  const pool = requirePool(getPool());
  const passwordHash = await bcrypt.hash(input.password, 10);
  const allergens = normalizeAllergens(input.allergens);
  const addressCity = input.address?.city ?? input.city;
  const coords =
    input.address?.lat !== undefined && input.address?.lng !== undefined
      ? { lat: input.address.lat, lng: input.address.lng }
      : getDefaultCityCoords(addressCity);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [input.email],
    );
    if (existing.rows.length > 0) {
      throw new AppError('CONFLICT', 409, 'An account with this email already exists.');
    }

    const userRes = await client.query(
      `INSERT INTO users (email, password_hash, full_name, role, is_eval, diet, allergens, city, budget_limit)
       VALUES ($1, $2, $3, 'user', false, $4, $5::text[], $6, $7)
       RETURNING id, email, full_name, role, is_eval, diet, allergens, city, budget_limit, preference_memory_enabled, preference_memory_reset_at, created_at, updated_at`,
      [
        input.email,
        passwordHash,
        input.full_name,
        input.diet,
        allergens,
        input.city,
        input.budget_limit ?? null,
      ],
    );
    const user = mapProfileRow(userRes.rows[0] as Parameters<typeof mapProfileRow>[0]);

    const addrRes = await client.query(
      `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING id, user_id, label, line1, city, lat, lng, is_default, created_at`,
      [
        user.id,
        input.address?.label ?? 'Home',
        input.address?.line1 ?? `${addressCity} City Center`,
        addressCity,
        coords.lat,
        coords.lng,
      ],
    );
    const defaultAddress = mapAddressRow(addrRes.rows[0] as Parameters<typeof mapAddressRow>[0]);

    await logAudit(client, {
      userId: user.id,
      source: 'rest',
      action: 'auth.register',
      metadata: { diet: user.diet, city: user.city },
    });

    await client.query('COMMIT');
    const token = issueAuthToken({
      id: user.id,
      email: user.email,
      role: user.role,
      is_eval: user.is_eval,
    });
    return { token, user, default_address: defaultAddress };
  } catch (err) {
    await client.query('ROLLBACK');
    if ((err as { code?: string }).code === '23505') {
      throw new AppError('CONFLICT', 409, 'An account with this email already exists.');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function loginUser(
  input: LoginInput,
): Promise<{ token: string; user: UserProfile }> {
  const pool = requirePool(getPool());
  const res = await pool.query<{
    id: string;
    email: string;
    password_hash: string;
    full_name: string;
    role: 'user' | 'admin';
    is_eval: boolean;
    diet: Diet;
    allergens: string[];
    city: string;
    budget_limit: number | null;
    preference_memory_enabled: boolean;
    preference_memory_reset_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, email, password_hash, full_name, role, is_eval, diet, allergens, city, budget_limit, preference_memory_enabled, preference_memory_reset_at, created_at, updated_at
     FROM users
     WHERE email = $1`,
    [input.email],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError('UNAUTHORIZED', 401, 'Invalid email or password.');
  }

  const valid = await bcrypt.compare(input.password, row.password_hash);
  if (!valid) {
    throw new AppError('UNAUTHORIZED', 401, 'Invalid email or password.');
  }

  const user = mapProfileRow(row);
  await logAudit(pool, {
    userId: user.id,
    source: 'rest',
    action: 'auth.login',
  });

  const token = issueAuthToken({
    id: user.id,
    email: user.email,
    role: user.role,
    is_eval: user.is_eval,
  });
  return { token, user };
}

export async function getUserProfile(
  userId: string,
  client?: pg.Pool | pg.PoolClient,
): Promise<UserProfile> {
  const db = client ?? requirePool(getPool());
  const res = await db.query(
    `SELECT id, email, full_name, role, is_eval, diet, allergens, city, budget_limit, preference_memory_enabled, preference_memory_reset_at, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 404, 'User profile not found.');
  }
  return mapProfileRow(row as Parameters<typeof mapProfileRow>[0]);
}

export async function updateUserProfile(
  userId: string,
  input: UpdateProfileInput,
): Promise<UserProfile> {
  const pool = requirePool(getPool());
  const updates: string[] = [];
  const values: unknown[] = [];

  if (input.full_name !== undefined) {
    values.push(input.full_name);
    updates.push(`full_name = $${values.length}`);
  }
  if (input.diet !== undefined) {
    values.push(input.diet);
    updates.push(`diet = $${values.length}`);
  }
  if (input.allergens !== undefined) {
    values.push(normalizeAllergens(input.allergens));
    updates.push(`allergens = $${values.length}::text[]`);
  }
  if (input.city !== undefined) {
    values.push(input.city);
    updates.push(`city = $${values.length}`);
  }
  if (input.budget_limit !== undefined) {
    values.push(input.budget_limit);
    updates.push(`budget_limit = $${values.length}`);
  }
  if (input.preference_memory_enabled !== undefined) {
    values.push(input.preference_memory_enabled);
    updates.push(`preference_memory_enabled = $${values.length}`);
  }

  if (updates.length === 0) {
    return getUserProfile(userId, pool);
  }

  updates.push('updated_at = NOW()');
  values.push(userId);

  const res = await pool.query(
    `UPDATE users
     SET ${updates.join(', ')}
     WHERE id = $${values.length}
     RETURNING id, email, full_name, role, is_eval, diet, allergens, city, budget_limit, preference_memory_enabled, preference_memory_reset_at, created_at, updated_at`,
    values,
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 404, 'User profile not found.');
  }

  await logAudit(pool, {
    userId,
    source: 'rest',
    action: 'profile.update',
    metadata: { fields: Object.keys(input) },
  });

  return mapProfileRow(row as Parameters<typeof mapProfileRow>[0]);
}

export async function listUserAddresses(userId: string): Promise<UserAddress[]> {
  const pool = requirePool(getPool());
  const res = await pool.query(
    `SELECT id, user_id, label, line1, city, lat, lng, is_default, created_at
     FROM addresses
     WHERE user_id = $1
     ORDER BY is_default DESC, created_at ASC`,
    [userId],
  );
  return res.rows.map((r) => mapAddressRow(r as Parameters<typeof mapAddressRow>[0]));
}

export async function createUserAddress(
  userId: string,
  input: AddressInput,
): Promise<UserAddress> {
  const pool = requirePool(getPool());
  const normalizedCity = normalizeCity(input.city) ?? input.city;
  const coords =
    input.lat !== undefined && input.lng !== undefined
      ? { lat: input.lat, lng: input.lng }
      : getDefaultCityCoords(normalizedCity);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingCountRes = await client.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM addresses WHERE user_id = $1',
      [userId],
    );
    const shouldBeDefault = input.is_default === true || Number(existingCountRes.rows[0]?.count ?? 0) === 0;

    if (shouldBeDefault) {
      await client.query('UPDATE addresses SET is_default = false WHERE user_id = $1', [userId]);
    }

    const res = await client.query(
      `INSERT INTO addresses (user_id, label, line1, city, lat, lng, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, label, line1, city, lat, lng, is_default, created_at`,
      [userId, input.label, input.line1, normalizedCity, coords.lat, coords.lng, shouldBeDefault],
    );
    await client.query('COMMIT');
    return mapAddressRow(res.rows[0] as Parameters<typeof mapAddressRow>[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteUserAddress(userId: string, addressId: string): Promise<void> {
  const pool = requirePool(getPool());
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const delRes = await client.query<{ id: string; is_default: boolean }>(
      `DELETE FROM addresses
       WHERE id = $1 AND user_id = $2
       RETURNING id, is_default`,
      [addressId, userId],
    );
    const deleted = delRes.rows[0];
    if (!deleted) {
      throw new AppError('NOT_FOUND', 404, 'Address not found.');
    }

    if (deleted.is_default) {
      await client.query(
        `UPDATE addresses
         SET is_default = true
         WHERE id = (
           SELECT id FROM addresses
           WHERE user_id = $1
           ORDER BY created_at ASC
           LIMIT 1
         )`,
        [userId],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    if ((err as { code?: string }).code === '23503') {
      await client.query('ROLLBACK');
      throw new AppError(
        'CONFLICT',
        409,
        'This address is referenced by an existing order confirmation and cannot be deleted.',
      );
    }
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getDefaultOrSelectedAddress(
  userId: string,
  addressId?: string,
  client?: pg.Pool | pg.PoolClient,
): Promise<UserAddress> {
  const db = client ?? requirePool(getPool());

  if (addressId) {
    const res = await db.query(
      `SELECT id, user_id, label, line1, city, lat, lng, is_default, created_at
       FROM addresses
       WHERE id = $1 AND user_id = $2`,
      [addressId, userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(
        'FORBIDDEN',
        403,
        'Selected delivery address does not exist or does not belong to your account.',
      );
    }
    return mapAddressRow(row as Parameters<typeof mapAddressRow>[0]);
  }

  const res = await db.query(
    `SELECT id, user_id, label, line1, city, lat, lng, is_default, created_at
     FROM addresses
     WHERE user_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'No delivery address found on your account. Please add a delivery address first.',
    );
  }
  return mapAddressRow(row as Parameters<typeof mapAddressRow>[0]);
}
