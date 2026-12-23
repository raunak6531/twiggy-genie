import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupMenuDishes } from '../apps/web/src/lib/menu-grouping.js';
import type { MenuDish } from '../apps/web/src/lib/types.js';

interface SeedDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

const seedDishes = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'data/seed/dishes.json'), 'utf8'),
) as SeedDish[];

function toMenuDish(d: SeedDish, overrides: Partial<MenuDish> = {}): MenuDish {
  return {
    ...d,
    eta_minutes: d.prep_minutes + 15,
    is_diet_safe: true,
    allergen_conflicts: [],
    is_orderable: true,
    ...overrides,
  };
}

describe('Menu presentation-level dish grouping', () => {
  it('groups R063 into 17 unique headings while preserving all 25 distinct dish IDs', () => {
    const r063 = seedDishes.filter((d) => d.restaurant_id === 'R063').map((d) => toMenuDish(d));
    expect(r063).toHaveLength(25);

    const groups = groupMenuDishes(r063);
    expect(groups).toHaveLength(17);

    // Every single dish in R063 has distinct user-facing attributes, so zero rows are collapsed.
    const totalVariants = groups.reduce((acc, g) => acc + g.variants.length, 0);
    expect(totalVariants).toBe(25);

    const allVariantIds = groups.flatMap((g) => g.variants.map((v) => v.id)).sort();
    expect(allVariantIds).toEqual(r063.map((d) => d.id).sort());

    const peanutChikki = groups.find((g) => g.name === 'Peanut Chikki (Large)');
    expect(peanutChikki?.hasVariants).toBe(true);
    expect(peanutChikki?.variants.map((v) => v.id).sort()).toEqual(['D1568', 'D1569', 'D1570']);

    const fruitCustard = groups.find((g) => g.name === 'Fruit Custard');
    expect(fruitCustard?.variants.map((v) => v.id)).toEqual(['D1551', 'D1553']);
    expect(fruitCustard?.variants[0]?.label).toContain('₹124');
    expect(fruitCustard?.variants[1]?.label).toContain('₹187');

    const gulabJamun = groups.find((g) => g.name === 'Gulab Jamun');
    expect(gulabJamun?.differsIn.spice_level).toBe(true);
    expect(gulabJamun?.differsIn.rating).toBe(true);
  });

  it('collapses genuinely identical entries in R031 and R092 to one presentation entry', () => {
    const r031 = seedDishes.filter((d) => d.restaurant_id === 'R031').map((d) => toMenuDish(d));
    const r031Groups = groupMenuDishes(r031);
    const chikki = r031Groups.find((g) => g.name === 'Peanut Chikki (Large)');
    expect(chikki?.rawCount).toBe(2);
    expect(chikki?.variants).toHaveLength(1);
    expect(chikki?.collapsedDuplicateCount).toBe(1);
    expect(['D0763', 'D0774']).toContain(chikki?.variants[0]?.id);
    expect(chikki?.variants[0]?.collapsedIds.sort()).toEqual(['D0763', 'D0774']);

    const r092 = seedDishes.filter((d) => d.restaurant_id === 'R092').map((d) => toMenuDish(d));
    const r092Groups = groupMenuDishes(r092);
    const friedRice = r092Groups.find((g) => g.name === 'Egg Fried Rice (Combo)');
    expect(friedRice?.rawCount).toBe(2);
    expect(friedRice?.variants).toHaveLength(1);
    expect(friedRice?.collapsedDuplicateCount).toBe(1);
    expect(['D2284', 'D2286']).toContain(friedRice?.variants[0]?.id);
  });

  it('normalizes names and allergen ordering, preserves distinct veg/jain/allergen variants, and prefers safe defaults', () => {
    const custom: MenuDish[] = [
      toMenuDish(
        {
          id: 'D9001',
          restaurant_id: 'R001',
          name: '  Paneer   Tikka ',
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 3,
          allergens: ['peanut', 'dairy'],
          price: 200,
          prep_minutes: 15,
          rating: 4.4,
        },
        { is_diet_safe: true, allergen_conflicts: ['peanut'] },
      ),
      toMenuDish(
        {
          id: 'D9002',
          restaurant_id: 'R001',
          name: 'paneer tikka',
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 3,
          allergens: ['dairy', 'peanut'],
          price: 200,
          prep_minutes: 15,
          rating: 4.4,
        },
        { is_diet_safe: true, allergen_conflicts: ['peanut'] },
      ),
      toMenuDish(
        {
          id: 'D9003',
          restaurant_id: 'R001',
          name: 'Paneer Tikka',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 2,
          allergens: ['dairy'],
          price: 240,
          prep_minutes: 18,
          rating: 4.6,
        },
        { is_diet_safe: true, allergen_conflicts: [] },
      ),
    ];

    const groups = groupMenuDishes(custom);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.rawCount).toBe(3);
    expect(groups[0]?.variants).toHaveLength(2);
    expect(groups[0]?.differsIn.jain_friendly).toBe(true);
    expect(groups[0]?.differsIn.allergens).toBe(true);
    // Picks the conflict-free variant (D9003) as default instead of cheaper D9001.
    expect(groups[0]?.defaultVariantId).toBe('D9003');
  });
});
