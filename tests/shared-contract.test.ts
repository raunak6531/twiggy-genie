import { describe, expect, it } from 'vitest';
import {
  ALLOWED_ORDER_TRANSITIONS,
  DIETS,
  isDishAllowedForDiet,
  MCP_TOOL_NAMES,
  ORDER_STATUSES,
} from '@twiggy/shared';

describe('shared canonical contract (Milestone 0 smoke tests)', () => {
  it('defines the exact four canonical diet values', () => {
    expect(DIETS).toEqual(['veg', 'jain', 'eggetarian', 'nonveg']);
  });

  it('enforces diet eligibility rules accurately', () => {
    const vegDish = { veg_type: 'veg' as const, jain_friendly: false };
    const jainDish = { veg_type: 'veg' as const, jain_friendly: true };
    const eggDish = { veg_type: 'egg' as const, jain_friendly: false };
    const nonvegDish = { veg_type: 'nonveg' as const, jain_friendly: false };

    expect(isDishAllowedForDiet(vegDish, 'veg')).toBe(true);
    expect(isDishAllowedForDiet(eggDish, 'veg')).toBe(false);
    expect(isDishAllowedForDiet(eggDish, 'eggetarian')).toBe(true);
    expect(isDishAllowedForDiet(nonvegDish, 'eggetarian')).toBe(false);
    expect(isDishAllowedForDiet(nonvegDish, 'nonveg')).toBe(true);
    expect(isDishAllowedForDiet(vegDish, 'jain')).toBe(false);
    expect(isDishAllowedForDiet(jainDish, 'jain')).toBe(true);
  });

  it('defines the exact order lifecycle statuses and valid transitions', () => {
    expect(ORDER_STATUSES).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
    ]);
    expect(ALLOWED_ORDER_TRANSITIONS.PLACED).toEqual(['ACCEPTED', 'CANCELLED']);
    expect(ALLOWED_ORDER_TRANSITIONS.ACCEPTED).toEqual(['PREPARING', 'CANCELLED']);
    expect(ALLOWED_ORDER_TRANSITIONS.PREPARING).toEqual(['OUT_FOR_DELIVERY']);
    expect(ALLOWED_ORDER_TRANSITIONS.DELIVERED).toEqual([]);
  });

  it('defines the exact eight required MCP tool names', () => {
    expect(MCP_TOOL_NAMES).toEqual([
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
    ]);
  });
});
