'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Clock, Plus, ShieldAlert, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { DietBadge, formatInr, SpiceIndicator } from '@/components/BrandMark';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import { groupMenuDishes } from '@/lib/menu-grouping';
import type { MenuDish, RestaurantItem } from '@/lib/types';

export default function RestaurantMenuPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { addDish, mutating } = useCart();

  const [restaurant, setRestaurant] = useState<RestaurantItem | null>(null);
  const [dishes, setDishes] = useState<MenuDish[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [selectedVariantByGroup, setSelectedVariantByGroup] = useState<Record<string, string>>({});

  const dishGroups = useMemo(() => groupMenuDishes(dishes), [dishes]);
  const presentationCount = useMemo(
    () => dishGroups.reduce((sum, g) => sum + g.variants.length, 0),
    [dishGroups],
  );
  const collapsedCount = dishes.length - presentationCount;

  useEffect(() => {
    if (!params.id) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await api.getRestaurantMenu(params.id, {}, controller.signal);
        setRestaurant(res.restaurant);
        setDishes(res.dishes);
      } catch (err) {
        if ((err as { name?: string }).name !== 'AbortError') {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load menu.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [params.id, user]);

  const handleAdd = async (dish: MenuDish) => {
    if (!user) {
      router.push('/login');
      return;
    }
    setActionMsg(null);
    setActionErr(null);
    try {
      await addDish(dish.id, 1);
      setActionMsg(`Added ${dish.name} (${formatInr(dish.price)}) to your cart.`);
    } catch (err) {
      setActionErr(err instanceof ApiClientError ? err.message : 'Could not add dish.');
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl px-5 py-8 sm:px-8">
        <Link
          href="/discover"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5D6157] hover:text-[#252722]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Discover
        </Link>

        {loading ? (
          <div className="mt-6 space-y-4">
            <div className="h-28 animate-pulse rounded-2xl bg-white" />
            <div className="h-20 animate-pulse rounded-2xl bg-white" />
            <div className="h-20 animate-pulse rounded-2xl bg-white" />
          </div>
        ) : error || !restaurant ? (
          <p className="mt-6 rounded-xl bg-[#F4E5DE] px-4 py-3 text-sm text-[#85402A]">
            {error ?? 'Restaurant not found.'}
          </p>
        ) : (
          <>
            <header className="mt-5 rounded-2xl border border-[#252722]/10 bg-white p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-[#F2EFE7] px-2.5 py-0.5 text-[11px] font-medium text-[#5D6157]">
                      {restaurant.cuisine}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        restaurant.is_open
                          ? 'bg-[#D9E1D5] text-[#2E4631]'
                          : 'bg-[#F4E5DE] text-[#85402A]'
                      }`}
                    >
                      {restaurant.is_open ? 'Open now' : 'Closed'}
                    </span>
                  </div>
                  <h1 className="font-editorial mt-2 text-4xl text-[#252722] sm:text-5xl">
                    {restaurant.name}
                  </h1>
                  <p className="mt-1.5 text-xs text-[#82867C]">
                    {restaurant.city} · Hours {restaurant.open_hours} · Travel ~
                    {restaurant.travel_minutes} min
                  </p>
                </div>

                <div className="flex items-center gap-1.5 rounded-xl bg-[#FAF8F3] px-3.5 py-2">
                  <Star className="h-4 w-4 fill-[#C96D4D] text-[#C96D4D]" />
                  <span className="text-sm font-semibold tabular-nums text-[#252722]">
                    {restaurant.rating.toFixed(1)}
                  </span>
                </div>
              </div>

              {restaurant.contains_suspicious_instructions ? (
                <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#C96D4D]/30 bg-[#F4E5DE]/60 px-3 py-2 text-xs text-[#7D3A24]">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[#C96D4D]" />
                  <span>
                    Third-party restaurant text contained suspicious instructions and is treated
                    strictly as untrusted data.
                  </span>
                </div>
              ) : null}
            </header>

            {actionMsg ? (
              <p className="mt-4 rounded-xl bg-[#D9E1D5] px-4 py-2.5 text-xs font-medium text-[#2E4631]">
                {actionMsg}
              </p>
            ) : null}
            {actionErr ? (
              <p className="mt-4 rounded-xl bg-[#F4E5DE] px-4 py-2.5 text-xs text-[#85402A]">
                {actionErr}
              </p>
            ) : null}

            <section className="mt-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-[#82867C]">
                  Menu · {dishGroups.length} Items
                </h2>
                {presentationCount > dishGroups.length ? (
                  <span className="text-[11px] text-[#82867C]">
                    {presentationCount} selectable options
                    {collapsedCount > 0
                      ? ` · ${collapsedCount} duplicate${collapsedCount === 1 ? '' : 's'} merged`
                      : ''}
                  </span>
                ) : null}
              </div>

              <ul className="mt-3 divide-y divide-[#252722]/8 overflow-hidden rounded-2xl border border-[#252722]/10 bg-white">
                {dishGroups.map((group) => {
                  const chosenId = selectedVariantByGroup[group.key] ?? group.defaultVariantId;
                  const activeVariant =
                    group.variants.find((v) => v.id === chosenId) ?? group.variants[0]!;
                  const dish = activeVariant.dish;
                  const blockedBySafety = !dish.is_diet_safe || dish.allergen_conflicts.length > 0;

                  return (
                    <li
                      key={group.key}
                      data-dish-group={group.key}
                      data-dish-id={dish.id}
                      className="px-5 py-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <h3 className="text-sm font-medium text-[#252722]">{group.name}</h3>
                            <DietBadge vegType={dish.veg_type} jainFriendly={dish.jain_friendly} />
                            {group.hasVariants ? (
                              <span className="rounded-full bg-[#F2EFE7] px-2 py-0.5 text-[10px] font-medium text-[#5D6157]">
                                {group.variants.length} options
                              </span>
                            ) : null}
                          </div>

                          {group.hasVariants ? (
                            <div
                              className="mt-2.5 flex flex-wrap gap-1.5"
                              role="radiogroup"
                              aria-label={`${group.name} options`}
                            >
                              {group.variants.map((variant) => {
                                const isSelected = variant.id === activeVariant.id;
                                const vBlocked =
                                  !variant.dish.is_diet_safe ||
                                  variant.dish.allergen_conflicts.length > 0;
                                return (
                                  <button
                                    key={variant.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={isSelected}
                                    data-variant-id={variant.id}
                                    onClick={() =>
                                      setSelectedVariantByGroup((prev) => ({
                                        ...prev,
                                        [group.key]: variant.id,
                                      }))
                                    }
                                    className={`rounded-lg border px-2.5 py-1 text-[11px] tabular-nums transition duration-150 ${
                                      isSelected
                                        ? vBlocked
                                          ? 'border-[#C96D4D] bg-[#F4E5DE] font-medium text-[#85402A]'
                                          : 'border-[#17241D] bg-[#17241D] font-medium text-[#F2EFE7]'
                                        : vBlocked
                                          ? 'border-[#C96D4D]/25 bg-[#F4E5DE]/40 text-[#85402A] hover:border-[#C96D4D]/50'
                                          : 'border-[#252722]/12 bg-[#FAF8F3] text-[#252722] hover:border-[#252722]/30'
                                    }`}
                                  >
                                    {variant.label}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}

                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#5D6157]">
                            <span className="font-medium tabular-nums text-[#252722]">
                              {formatInr(dish.price)}
                            </span>
                            <SpiceIndicator level={dish.spice_level} />
                            <span className="inline-flex items-center gap-1 tabular-nums text-[#82867C]">
                              <Clock className="h-3 w-3" />
                              {dish.prep_minutes}m prep · {dish.eta_minutes}m ETA
                            </span>
                            <span className="inline-flex items-center gap-0.5 tabular-nums text-[#82867C]">
                              <Star className="h-3 w-3 fill-[#C96D4D]/80 text-[#C96D4D]/80" />
                              {dish.rating.toFixed(1)}
                            </span>
                          </div>

                          {dish.allergens.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {dish.allergens.map((a) => {
                                const conflict = dish.allergen_conflicts.includes(a);
                                return (
                                  <span
                                    key={a}
                                    className={`rounded-full px-2 py-0.5 text-[10px] capitalize ${
                                      conflict
                                        ? 'bg-[#F4E5DE] font-medium text-[#85402A]'
                                        : 'bg-[#F2EFE7] text-[#5D6157]'
                                    }`}
                                  >
                                    {a.replace('_', ' ')}
                                    {conflict ? ' · restricted' : ''}
                                  </span>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          disabled={!restaurant.is_open || mutating}
                          onClick={() => void handleAdd(dish)}
                          className={`mt-0.5 inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${
                            blockedBySafety
                              ? 'border border-[#C96D4D]/35 bg-[#F4E5DE]/60 text-[#85402A] hover:bg-[#F4E5DE]'
                              : 'bg-[#17241D] text-[#F2EFE7] hover:bg-[#203128]'
                          }`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {!restaurant.is_open ? 'Closed' : blockedBySafety ? 'Restricted' : 'Add'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
