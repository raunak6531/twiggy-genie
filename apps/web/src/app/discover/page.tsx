'use client';

import Link from 'next/link';
import {
  ArrowUpRight,
  CakeSlice,
  Clock,
  Coffee,
  Fish,
  Flame,
  Salad,
  Search,
  SlidersHorizontal,
  Soup,
  Star,
  Store,
  UtensilsCrossed,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SUPPORTED_CITIES } from '@twiggy/shared';
import { AppShell } from '@/components/AppShell';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { RestaurantItem } from '@/lib/types';

const CUISINES = [
  'All',
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
];

interface CuisineStyle {
  bg: string;
  accent: string;
  label: string;
  icon: LucideIcon;
}

const CUISINE_STYLES: Record<string, CuisineStyle> = {
  'South Indian': { bg: 'bg-[#E9EFE6]', accent: 'text-[#2E4631]', label: 'Dosa & Tiffin', icon: Coffee },
  'North Indian': { bg: 'bg-[#F4E6DF]', accent: 'text-[#9E4F33]', label: 'Tandoor & Curry', icon: Flame },
  Biryani: { bg: 'bg-[#EFE8DB]', accent: 'text-[#6A4A28]', label: 'Slow-cooked Rice', icon: Soup },
  Chinese: { bg: 'bg-[#EAE7E1]', accent: 'text-[#4B443B]', label: 'Wok & Noodles', icon: Soup },
  Desserts: { bg: 'bg-[#F3E5E0]', accent: 'text-[#8C4537]', label: 'Mithai & Bakes', icon: CakeSlice },
  Healthy: { bg: 'bg-[#E5EEE7]', accent: 'text-[#265239]', label: 'Fresh Bowls', icon: Salad },
  Seafood: { bg: 'bg-[#E4ECEE]', accent: 'text-[#264D58]', label: 'Coastal Kitchen', icon: Fish },
  'Street Food': { bg: 'bg-[#F2E9D9]', accent: 'text-[#7A511D]', label: 'Chaat & Snacks', icon: Store },
};

const DEFAULT_CUISINE_STYLE: CuisineStyle = {
  bg: 'bg-[#EFECE4]',
  accent: 'text-[#252722]',
  label: 'Local Kitchen',
  icon: UtensilsCrossed,
};

function PriceBandIndicator({ band }: { band: number }) {
  const clamped = Math.max(1, Math.min(4, Math.round(band)));
  return (
    <span className="tabular-nums tracking-tight" aria-label={`Price tier ${clamped} of 4`}>
      <span className="font-semibold text-[#252722]">{'₹'.repeat(clamped)}</span>
      <span className="text-[#252722]/22">{'₹'.repeat(4 - clamped)}</span>
    </span>
  );
}

export default function DiscoverPage() {
  const { user } = useAuth();
  const [city, setCity] = useState<string>('');
  const [cuisine, setCuisine] = useState('All');
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const [minRating, setMinRating] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const closeDrawerBtnRef = useRef<HTMLButtonElement | null>(null);

  const defaultCity = user?.city ?? '';

  const activeFilters = useMemo(() => {
    const chips: Array<{ key: string; label: string; onClear: () => void }> = [];
    if (city && city !== defaultCity) {
      chips.push({ key: 'city', label: city, onClear: () => setCity(defaultCity) });
    }
    if (cuisine !== 'All') {
      chips.push({ key: 'cuisine', label: cuisine, onClear: () => setCuisine('All') });
    }
    if (minRating) {
      chips.push({ key: 'rating', label: `${minRating}+ rating`, onClear: () => setMinRating('') });
    }
    if (maxEta) {
      chips.push({ key: 'eta', label: `≤ ${maxEta} min`, onClear: () => setMaxEta('') });
    }
    if (maxPrice) {
      chips.push({ key: 'price', label: `≤ ₹${maxPrice}`, onClear: () => setMaxPrice('') });
    }
    if (!openOnly) {
      chips.push({ key: 'open', label: 'Including closed', onClear: () => setOpenOnly(true) });
    }
    return chips;
  }, [city, cuisine, defaultCity, maxEta, maxPrice, minRating, openOnly]);

  const activeFilterCount = activeFilters.length;

  const clearAllFilters = () => {
    setCity(defaultCity);
    setCuisine('All');
    setMinRating('');
    setMaxEta('');
    setMaxPrice('');
    setOpenOnly(true);
  };

  useEffect(() => {
    if (!mobileFiltersOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeDrawerBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileFiltersOpen(false);
        filterTriggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileFiltersOpen]);

  const closeMobileFilters = () => {
    setMobileFiltersOpen(false);
    filterTriggerRef.current?.focus();
  };

  useEffect(() => {
    if (user?.city && !city) {
      setCity(user.city);
    }
  }, [user, city]);

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      void (async () => {
        try {
          const res = await api.searchRestaurants(
            {
              city: city || undefined,
              cuisine: cuisine === 'All' ? undefined : cuisine,
              q: query.trim() || undefined,
              open_only: openOnly ? true : undefined,
              orderable_only: false,
              min_rating: minRating ? Number(minRating) : undefined,
              max_eta_minutes: maxEta ? Number(maxEta) : undefined,
              max_price: maxPrice ? Number(maxPrice) : undefined,
              limit: 60,
            },
            controller.signal,
          );
          if (!controller.signal.aborted) {
            setRestaurants(res.restaurants);
            setTotalMatches(res.total_matches);
          }
        } catch (err) {
          if ((err as { name?: string }).name !== 'AbortError') {
            setError('Unable to load restaurants right now.');
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      })();
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [city, cuisine, query, openOnly, minRating, maxEta, maxPrice, user]);

  return (
    <AppShell>
      <div className="mx-auto max-w-[1060px] px-4 py-5 sm:px-8 sm:py-8">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10.5px] font-medium uppercase tracking-[0.16em] text-[#A65134]">
              Curated Discovery
            </p>
            <h1 className="font-editorial mt-1 text-[30px] leading-[1.12] text-[#17241D] sm:mt-1.5 sm:text-[42px]">
              Kitchens in <span className="italic text-[#C96D4D]">{city || 'India'}</span>
            </h1>
            <p className="mt-1.5 max-w-[56ch] text-[13px] leading-relaxed text-[#565A50] sm:mt-2 sm:text-[13.5px]">
              {user
                ? `Filtered live for your ${user.diet === 'veg' ? 'vegetarian' : user.diet} profile${user.allergens.length > 0 ? ` · excluding ${user.allergens.join(', ').replaceAll('_', ' ')}` : ''}.`
                : 'Sign in to automatically filter menus by your dietary and allergen guardrails.'}
            </p>
          </div>
          {!loading && !error ? (
            <div className="hidden rounded-full border border-[#252722]/10 bg-white px-3.5 py-1.5 text-xs font-medium tabular-nums text-[#565A50] md:block">
              {totalMatches} kitchen{totalMatches === 1 ? '' : 's'}
            </div>
          ) : null}
        </header>

        {/* Mobile Compact Search + Filters Trigger Toolbar (< 768px) */}
        <section className="mt-4 md:hidden" aria-label="Search and filter restaurants">
          <div className="flex items-center gap-2">
            <div className="flex min-h-[44px] flex-1 items-center gap-2 rounded-xl border border-[#252722]/12 bg-white px-3 shadow-[0_1px_2px_rgba(23,36,29,0.03)]">
              <Search className="h-4 w-4 shrink-0 text-[#787D72]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search restaurants or dishes..."
                aria-label="Search restaurants or dishes"
                className="w-full bg-transparent text-[13.5px] text-[#252722] placeholder:text-[#787D72] focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="rounded-md p-1 text-[#787D72] hover:bg-[#F7F5F0] hover:text-[#252722]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <button
              ref={filterTriggerRef}
              type="button"
              onClick={() => setMobileFiltersOpen(true)}
              aria-expanded={mobileFiltersOpen}
              aria-controls="mobile-filters-sheet"
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-[13px] font-medium transition ${
                activeFilterCount > 0
                  ? 'border-[#17241D] bg-[#17241D] text-[#F2EFE7]'
                  : 'border-[#252722]/12 bg-white text-[#252722] shadow-[0_1px_2px_rgba(23,36,29,0.03)]'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
              <span>Filters</span>
              {activeFilterCount > 0 ? (
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#C96D4D] px-1.5 text-[11px] font-semibold tabular-nums text-white">
                  {activeFilterCount}
                </span>
              ) : null}
            </button>
          </div>

          {/* Result count + removable active filter indicators */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {!loading && !error ? (
              <span className="mr-1 text-xs font-medium tabular-nums text-[#565A50]">
                {totalMatches} kitchen{totalMatches === 1 ? '' : 's'}
                {openOnly ? ' · Open now' : ''}
              </span>
            ) : null}
            {activeFilters.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={chip.onClear}
                className="inline-flex min-h-[26px] items-center gap-1 rounded-full border border-[#252722]/12 bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#252722] transition hover:border-[#C96D4D]/50"
                aria-label={`Remove ${chip.label} filter`}
              >
                <span>{chip.label}</span>
                <X className="h-3 w-3 text-[#787D72]" />
              </button>
            ))}
            {activeFilterCount > 0 ? (
              <button
                type="button"
                onClick={clearAllFilters}
                className="px-1.5 py-0.5 text-[11px] font-medium text-[#A65134] underline-offset-2 hover:underline"
              >
                Clear
              </button>
            ) : null}
          </div>
        </section>

        {/* Accessible Mobile Filter Bottom Sheet */}
        {mobileFiltersOpen ? (
          <div className="fixed inset-0 z-50 flex items-end md:hidden">
            <div
              className="fixed inset-0 bg-[#17241D]/45 backdrop-blur-[1px]"
              onClick={closeMobileFilters}
              aria-hidden="true"
            />
            <div
              id="mobile-filters-sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby="mobile-filters-title"
              className="relative z-10 flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[#252722]/10 bg-[#F2EFE7] shadow-[0_-12px_36px_rgba(23,36,29,0.22)]"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-[#252722]/18" aria-hidden="true" />
              <div className="flex items-center justify-between border-b border-[#252722]/8 px-5 py-3.5">
                <div>
                  <h2 id="mobile-filters-title" className="font-editorial text-[22px] leading-tight text-[#17241D]">
                    Filter kitchens
                  </h2>
                  <p className="text-[11.5px] tabular-nums text-[#787D72]">
                    {loading ? 'Updating matches...' : `${totalMatches} matching kitchen${totalMatches === 1 ? '' : 's'}`}
                  </p>
                </div>
                <button
                  ref={closeDrawerBtnRef}
                  type="button"
                  onClick={closeMobileFilters}
                  aria-label="Close filters"
                  className="flex h-10 w-10 items-center justify-center rounded-full border border-[#252722]/12 bg-white text-[#252722] transition hover:bg-[#F7F5F0]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mobile-filter-city" className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.08em] text-[#787D72]">
                      City
                    </label>
                    <select
                      id="mobile-filter-city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-white px-3 text-[13px] text-[#252722] focus:outline-none"
                    >
                      <option value="">All cities</option>
                      {SUPPORTED_CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="mobile-filter-rating" className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.08em] text-[#787D72]">
                      Rating
                    </label>
                    <select
                      id="mobile-filter-rating"
                      value={minRating}
                      onChange={(e) => setMinRating(e.target.value)}
                      className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-white px-3 text-[13px] text-[#252722] focus:outline-none"
                    >
                      <option value="">Any rating</option>
                      <option value="4.5">4.5+</option>
                      <option value="4.0">4.0+</option>
                      <option value="3.5">3.5+</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mobile-filter-eta" className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.08em] text-[#787D72]">
                      Max ETA (min)
                    </label>
                    <input
                      id="mobile-filter-eta"
                      type="number"
                      min={10}
                      max={120}
                      value={maxEta}
                      onChange={(e) => setMaxEta(e.target.value)}
                      placeholder="e.g. 35"
                      className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-white px-3 text-[13px] tabular-nums text-[#252722] placeholder:text-[#787D72] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="mobile-filter-price" className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.08em] text-[#787D72]">
                      Dish max ₹
                    </label>
                    <input
                      id="mobile-filter-price"
                      type="number"
                      min={50}
                      value={maxPrice}
                      onChange={(e) => setMaxPrice(e.target.value)}
                      placeholder="e.g. 300"
                      className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-white px-3 text-[13px] tabular-nums text-[#252722] placeholder:text-[#787D72] focus:outline-none"
                    />
                  </div>
                </div>

                <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-[#252722]/10 bg-white px-3.5 py-2.5 text-[13px] font-medium text-[#252722]">
                  <span>Open kitchens only</span>
                  <input
                    type="checkbox"
                    checked={openOnly}
                    onChange={(e) => setOpenOnly(e.target.checked)}
                    className="h-4 w-4 rounded accent-[#17241D]"
                  />
                </label>

                <div>
                  <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.08em] text-[#787D72]">
                    Cuisine
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {CUISINES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCuisine(c)}
                        className={`min-h-[36px] rounded-full border px-3.5 py-1.5 text-xs transition ${
                          cuisine === c
                            ? 'border-[#17241D] bg-[#17241D] font-medium text-[#F2EFE7]'
                            : 'border-[#252722]/12 bg-white text-[#565A50]'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5 border-t border-[#252722]/8 bg-white px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="min-h-[44px] rounded-xl border border-[#252722]/14 bg-[#F7F5F0] px-4 text-xs font-medium text-[#252722] transition hover:bg-[#EAE4D8]"
                >
                  Clear filters
                </button>
                <button
                  type="button"
                  onClick={closeMobileFilters}
                  className="min-h-[44px] flex-1 rounded-xl bg-[#17241D] px-4 text-xs font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
                >
                  Apply · {loading ? '...' : `${totalMatches} kitchen${totalMatches === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Desktop Search & Filter Toolbar (>= 768px) */}
        <section className="mt-6 hidden rounded-2xl border border-[#252722]/10 bg-white p-5 shadow-[var(--shadow-card)] md:block">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-[1.6fr_auto_auto_auto_auto_auto] lg:items-center">
            <div className="flex min-h-[42px] items-center gap-2 rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-3 sm:col-span-2 lg:col-span-1">
              <Search className="h-4 w-4 shrink-0 text-[#787D72]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search restaurants or dishes..."
                className="w-full bg-transparent text-[13.5px] text-[#252722] placeholder:text-[#787D72] focus:outline-none"
              />
            </div>

            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="min-h-[42px] rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-3 text-[13px] text-[#252722] focus:outline-none"
              aria-label="Filter by city"
            >
              <option value="">All cities</option>
              {SUPPORTED_CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              className="min-h-[42px] rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-3 text-[13px] text-[#252722] focus:outline-none"
              aria-label="Minimum rating"
            >
              <option value="">Any rating</option>
              <option value="4.5">4.5+</option>
              <option value="4.0">4.0+</option>
              <option value="3.5">3.5+</option>
            </select>

            <input
              type="number"
              min={10}
              max={120}
              value={maxEta}
              onChange={(e) => setMaxEta(e.target.value)}
              placeholder="Max ETA (min)"
              className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-3 text-[13px] tabular-nums text-[#252722] placeholder:text-[#787D72] focus:outline-none lg:w-32"
            />

            <input
              type="number"
              min={50}
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="Dish max ₹"
              className="min-h-[42px] w-full rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-3 text-[13px] tabular-nums text-[#252722] placeholder:text-[#787D72] focus:outline-none lg:w-28"
            />

            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 px-1 text-xs font-medium text-[#565A50]">
              <input
                type="checkbox"
                checked={openOnly}
                onChange={(e) => setOpenOnly(e.target.checked)}
                className="h-4 w-4 rounded accent-[#17241D]"
              />
              Open only
            </label>
          </div>

          <div className="mt-3.5 flex flex-wrap gap-1.5 border-t border-[#252722]/7 pt-3.5">
            {CUISINES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCuisine(c)}
                className={`min-h-[32px] rounded-full border px-3 py-1 text-xs transition ${
                  cuisine === c
                    ? 'border-[#17241D] bg-[#17241D] font-medium text-[#F2EFE7]'
                    : 'border-[#252722]/10 bg-[#F7F5F0] text-[#565A50] hover:border-[#252722]/22 hover:text-[#252722]'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </section>

        {error ? (
          <p className="mt-4 rounded-xl border border-[#C96D4D]/25 bg-[#F4E6DF] px-4 py-3 text-sm text-[#85402A] md:mt-6">
            {error}
          </p>
        ) : loading ? (
          <div className="mt-4 grid gap-3.5 sm:grid-cols-2 md:mt-6 md:gap-4 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className="h-[214px] animate-pulse rounded-2xl border border-[#252722]/6 bg-white/80"
              />
            ))}
          </div>
        ) : restaurants.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-[#252722]/10 bg-white px-6 py-14 text-center shadow-[var(--shadow-card)] md:mt-6">
            <UtensilsCrossed className="mx-auto h-6 w-6 text-[#787D72]" />
            <p className="font-editorial mt-3 text-2xl text-[#252722]">No matching kitchens</p>
            <p className="mt-1.5 text-xs text-[#787D72]">
              Try widening your ETA window, dish price cap, or cuisine filter.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid gap-3.5 sm:grid-cols-2 md:mt-6 md:gap-4 lg:grid-cols-3">
            {restaurants.map((r) => {
              const style = CUISINE_STYLES[r.cuisine] ?? DEFAULT_CUISINE_STYLE;
              const CuisineIcon = style.icon;
              return (
                <Link
                  key={r.id}
                  href={`/restaurants/${r.id}`}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-[#252722]/10 bg-white shadow-[var(--shadow-card)] transition duration-150 hover:-translate-y-0.5 hover:border-[#252722]/22 hover:shadow-[var(--shadow-elevated)]"
                >
                  {/* Honest cuisine-level typographic plate header (no fabricated restaurant photos) */}
                  <div className={`flex items-center justify-between px-4 py-3.5 ${style.bg}`}>
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#252722]/8 bg-white/85 ${style.accent}`}
                      >
                        <CuisineIcon className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <p className={`truncate text-[11px] font-semibold ${style.accent}`}>
                          {r.cuisine}
                        </p>
                        <p className="truncate text-[10.5px] text-[#565A50]">{style.label}</p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                        r.is_open
                          ? 'bg-[#17241D] text-[#F2EFE7]'
                          : 'border border-[#C96D4D]/35 bg-[#F4E6DF] text-[#85402A]'
                      }`}
                    >
                      {r.is_open ? 'Open' : 'Closed'}
                    </span>
                  </div>

                  {/* Clean editorial card body */}
                  <div className="flex flex-1 flex-col justify-between p-4">
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="font-editorial text-[19px] leading-[1.22] text-[#17241D] transition group-hover:text-[#A65134]">
                          {r.name}
                        </h2>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#F7F5F0] px-2 py-1 text-xs font-semibold tabular-nums text-[#252722]">
                          <Star className="h-3 w-3 fill-[#C96D4D] text-[#C96D4D]" />
                          {r.rating.toFixed(1)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-[#787D72]">
                        {r.city} · Hours {r.open_hours}
                      </p>
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-[#252722]/7 pt-3 text-xs">
                      <div className="flex items-center gap-3 text-[#565A50]">
                        <PriceBandIndicator band={r.price_band} />
                        <span className="text-[#252722]/15">·</span>
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3.5 w-3.5 text-[#787D72]" />
                          {r.min_eligible_eta_minutes !== null &&
                          r.min_eligible_eta_minutes !== undefined
                            ? `${r.min_eligible_eta_minutes} min`
                            : `${r.travel_minutes}+ min`}
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[#17241D] transition group-hover:text-[#C96D4D]">
                        Menu
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
