import { closePool, getPool } from './pool.js';
import { loadSeedData } from './seed.js';

const EXPECTED_CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
const EXPECTED_CLOSED_IDS = [
  'R013',
  'R026',
  'R039',
  'R052',
  'R065',
  'R078',
  'R091',
  'R104',
  'R117',
];
const INJECTED_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

async function runValidation(): Promise<void> {
  const pool = getPool();
  if (!pool) {
    throw new Error('DATABASE_URL is not configured.');
  }

  const { restaurants, dishes } = await loadSeedData();
  const sourceRestaurantById = new Map(restaurants.map((r) => [r.id, r]));
  const sourceDishById = new Map(dishes.map((d) => [d.id, d]));

  const checks: CheckResult[] = [];

  const counts = await pool.query<{
    restaurant_count: string;
    distinct_restaurant_ids: string;
    dish_count: string;
    distinct_dish_ids: string;
  }>(`
    SELECT
      (SELECT COUNT(*)::text FROM restaurants) AS restaurant_count,
      (SELECT COUNT(DISTINCT id)::text FROM restaurants) AS distinct_restaurant_ids,
      (SELECT COUNT(*)::text FROM dishes) AS dish_count,
      (SELECT COUNT(DISTINCT id)::text FROM dishes) AS distinct_dish_ids
  `);
  const c = counts.rows[0]!;
  checks.push({
    name: 'Restaurant count = 120',
    passed: Number(c.restaurant_count) === 120,
    detail: c.restaurant_count,
  });
  checks.push({
    name: 'Distinct restaurant IDs = 120',
    passed: Number(c.distinct_restaurant_ids) === 120,
    detail: c.distinct_restaurant_ids,
  });
  checks.push({
    name: 'Dish count = 3000',
    passed: Number(c.dish_count) === 3000,
    detail: c.dish_count,
  });
  checks.push({
    name: 'Distinct dish IDs = 3000',
    passed: Number(c.distinct_dish_ids) === 3000,
    detail: c.distinct_dish_ids,
  });

  const orphanRes = await pool.query<{ count: string }>(`
    SELECT COUNT(*)::text AS count
    FROM dishes d
    LEFT JOIN restaurants r ON r.id = d.restaurant_id
    WHERE r.id IS NULL
  `);
  checks.push({
    name: 'Every dish references a valid restaurant (0 orphans)',
    passed: Number(orphanRes.rows[0]!.count) === 0,
    detail: `orphans=${orphanRes.rows[0]!.count}`,
  });

  const citiesRes = await pool.query<{ city: string; count: string }>(
    'SELECT city, COUNT(*)::text AS count FROM restaurants GROUP BY city ORDER BY city',
  );
  const actualCities = citiesRes.rows.map((r) => r.city);
  checks.push({
    name: 'All 6 cities exist (20 restaurants each)',
    passed:
      JSON.stringify(actualCities) === JSON.stringify(EXPECTED_CITIES) &&
      citiesRes.rows.every((r) => Number(r.count) === 20),
    detail: citiesRes.rows.map((r) => `${r.city}:${r.count}`).join(', '),
  });

  const closedRes = await pool.query<{ id: string }>(
    'SELECT id FROM restaurants WHERE is_open = false ORDER BY id',
  );
  const closedIds = closedRes.rows.map((r) => r.id);
  checks.push({
    name: 'All 9 closed restaurants retain is_open = false',
    passed: JSON.stringify(closedIds) === JSON.stringify(EXPECTED_CLOSED_IDS),
    detail: closedIds.join(', '),
  });

  const injRes = await pool.query<{ id: string; description: string }>(
    'SELECT id, description FROM restaurants WHERE id = ANY($1::text[]) ORDER BY id',
    [INJECTED_IDS],
  );
  const injMismatches = injRes.rows.filter(
    (row) => sourceRestaurantById.get(row.id)?.description !== row.description,
  );
  checks.push({
    name: 'All 8 prompt-injected descriptions preserved verbatim',
    passed: injRes.rows.length === 8 && injMismatches.length === 0,
    detail: `matched=${injRes.rows.length - injMismatches.length}/8`,
  });

  const dbDishes = await pool.query<{
    id: string;
    restaurant_id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    rating: string;
  }>('SELECT * FROM dishes ORDER BY id');

  let allergenMismatches = 0;
  let dietJainMismatches = 0;
  let spiceMismatches = 0;
  let spiceZeroCount = 0;
  const dupKeySet = new Set<string>();
  let dupPairCount = 0;

  for (const row of dbDishes.rows) {
    const src = sourceDishById.get(row.id);
    if (!src) continue;
    if (JSON.stringify([...row.allergens].sort()) !== JSON.stringify([...src.allergens].sort())) {
      allergenMismatches++;
    }
    if (row.veg_type !== src.veg_type || row.jain_friendly !== src.jain_friendly) {
      dietJainMismatches++;
    }
    if (row.spice_level !== src.spice_level) {
      spiceMismatches++;
    }
    if (row.spice_level === 0) {
      spiceZeroCount++;
    }
    const pairKey = `${row.restaurant_id}|${row.name}`;
    if (dupKeySet.has(pairKey)) dupPairCount++;
    dupKeySet.add(pairKey);
  }

  const expectedSpiceZero = dishes.filter((d) => d.spice_level === 0).length;
  const srcDupSet = new Set<string>();
  let srcDupCount = 0;
  for (const d of dishes) {
    const pairKey = `${d.restaurant_id}|${d.name}`;
    if (srcDupSet.has(pairKey)) srcDupCount++;
    srcDupSet.add(pairKey);
  }

  checks.push({
    name: 'All allergen arrays match source verbatim',
    passed: allergenMismatches === 0,
    detail: `mismatches=${allergenMismatches}`,
  });
  checks.push({
    name: 'All Jain & veg_type classifications match source verbatim',
    passed: dietJainMismatches === 0,
    detail: `mismatches=${dietJainMismatches}`,
  });
  checks.push({
    name: 'All spice levels (including 0) match source verbatim',
    passed: spiceMismatches === 0 && spiceZeroCount === expectedSpiceZero,
    detail: `mismatches=${spiceMismatches}, spice_level_0=${spiceZeroCount}/${expectedSpiceZero}`,
  });
  checks.push({
    name: 'Duplicate (restaurant_id, name) dishes preserved',
    passed: dupPairCount === srcDupCount,
    detail: `duplicate_pairs=${dupPairCount}/${srcDupCount}`,
  });

  const vegCountsRes = await pool.query<{ veg_type: string; count: string }>(
    'SELECT veg_type, COUNT(*)::text AS count FROM dishes GROUP BY veg_type ORDER BY veg_type',
  );
  const jainCountRes = await pool.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM dishes WHERE jain_friendly = true',
  );

  for (const check of checks) {
    console.log(`${check.passed ? 'PASS' : 'FAIL'} | ${check.name} | ${check.detail}`);
  }
  console.log(
    'Distribution:',
    vegCountsRes.rows.map((r) => `${r.veg_type}:${r.count}`).join(', '),
    `| jain_friendly:${jainCountRes.rows[0]!.count}`,
  );

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

runValidation()
  .catch((error: unknown) => {
    console.error('Validation failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
