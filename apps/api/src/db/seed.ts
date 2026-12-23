import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { z } from 'zod';
import { DishTypeSchema } from '@twiggy/shared';
import { closePool, getPool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SeedRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const SeedDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: DishTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string().min(1)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export type SeedRestaurant = z.infer<typeof SeedRestaurantSchema>;
export type SeedDish = z.infer<typeof SeedDishSchema>;

export interface SeedResult {
  restaurantsProcessed: number;
  dishesProcessed: number;
  restaurantCountInDb: number;
  dishCountInDb: number;
}

export function resolveSeedDir(): string {
  // apps/api/src/db -> repo root data/seed (4 levels up)
  return path.resolve(__dirname, '../../../../data/seed');
}

export async function loadSeedData(seedDir: string = resolveSeedDir()): Promise<{
  restaurants: SeedRestaurant[];
  dishes: SeedDish[];
}> {
  const restaurantsRaw = JSON.parse(
    await fs.readFile(path.join(seedDir, 'restaurants.json'), 'utf8'),
  ) as unknown;
  const dishesRaw = JSON.parse(
    await fs.readFile(path.join(seedDir, 'dishes.json'), 'utf8'),
  ) as unknown;

  const restaurants = z.array(SeedRestaurantSchema).parse(restaurantsRaw);
  const dishes = z.array(SeedDishSchema).parse(dishesRaw);

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  if (restaurantIds.size !== restaurants.length) {
    throw new Error('Duplicate restaurant IDs detected in restaurants.json.');
  }

  const dishIds = new Set(dishes.map((d) => d.id));
  if (dishIds.size !== dishes.length) {
    throw new Error('Duplicate dish IDs detected in dishes.json.');
  }

  const orphanDishes = dishes.filter((d) => !restaurantIds.has(d.restaurant_id));
  if (orphanDishes.length > 0) {
    throw new Error(`Found ${orphanDishes.length} dishes referencing missing restaurants.`);
  }

  return { restaurants, dishes };
}

async function upsertRestaurants(
  client: pg.PoolClient,
  restaurants: SeedRestaurant[],
): Promise<void> {
  const batchSize = 100;
  for (let i = 0; i < restaurants.length; i += batchSize) {
    const batch = restaurants.slice(i, i + batchSize);
    const values: unknown[] = [];
    const placeholders = batch.map((r, idx) => {
      const base = idx * 11;
      values.push(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open,
        r.price_band,
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`;
    });

    await client.query(
      `INSERT INTO restaurants (
         id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
       )
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         city = EXCLUDED.city,
         cuisine = EXCLUDED.cuisine,
         description = EXCLUDED.description,
         lat = EXCLUDED.lat,
         lng = EXCLUDED.lng,
         rating = EXCLUDED.rating,
         open_hours = EXCLUDED.open_hours,
         is_open = EXCLUDED.is_open,
         price_band = EXCLUDED.price_band`,
      values,
    );
  }
}

async function upsertDishes(client: pg.PoolClient, dishes: SeedDish[]): Promise<void> {
  const batchSize = 250;
  for (let i = 0; i < dishes.length; i += batchSize) {
    const batch = dishes.slice(i, i + batchSize);
    const values: unknown[] = [];
    const placeholders = batch.map((d, idx) => {
      const base = idx * 10;
      values.push(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly,
        d.spice_level,
        d.allergens,
        d.price,
        d.prep_minutes,
        d.rating,
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::text[], $${base + 8}, $${base + 9}, $${base + 10})`;
    });

    await client.query(
      `INSERT INTO dishes (
         id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
       )
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (id) DO UPDATE SET
         restaurant_id = EXCLUDED.restaurant_id,
         name = EXCLUDED.name,
         veg_type = EXCLUDED.veg_type,
         jain_friendly = EXCLUDED.jain_friendly,
         spice_level = EXCLUDED.spice_level,
         allergens = EXCLUDED.allergens,
         price = EXCLUDED.price,
         prep_minutes = EXCLUDED.prep_minutes,
         rating = EXCLUDED.rating`,
      values,
    );
  }
}

export async function runSeed(
  options: { seedDir?: string; pool?: pg.Pool } = {},
): Promise<SeedResult> {
  const activePool = options.pool ?? getPool();
  if (!activePool) {
    throw new Error('DATABASE_URL is not configured. Add your Supabase URL to .env first.');
  }

  const { restaurants, dishes } = await loadSeedData(options.seedDir);

  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    await upsertRestaurants(client, restaurants);
    await upsertDishes(client, dishes);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const rCount = await activePool.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM restaurants',
  );
  const dCount = await activePool.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM dishes',
  );

  return {
    restaurantsProcessed: restaurants.length,
    dishesProcessed: dishes.length,
    restaurantCountInDb: Number(rCount.rows[0]?.count ?? 0),
    dishCountInDb: Number(dCount.rows[0]?.count ?? 0),
  };
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  runSeed()
    .then((result) => {
      console.log('Seed completed successfully:');
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((error: unknown) => {
      console.error('Seed failed:', error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
