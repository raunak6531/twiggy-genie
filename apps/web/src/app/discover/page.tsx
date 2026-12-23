'use client';

import Link from 'next/link';
import { Clock, Search, Star, UtensilsCrossed } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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

const CUISINE_TINTS: Record<string, string> = {
  'South Indian': 'from-[#1D3125] to-[#2E4836]',
  'North Indian': 'from-[#4B2C20] to-[#744330]',
  Biryani: 'from-[#3C2B1E] to-[#654931]',
  Chinese: 'from-[#2A2622] to-[#4A3F35]',
  Desserts: 'from-[#5A352C] to-[#8C5344]',
  Healthy: 'from-[#203628] to-[#3A5A42]',
  Seafood: 'from-[#1B2F36] to-[#2E4C56]',
  'Street Food': 'from-[#3B2E1E] to-[#5F4B2F]',
};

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
  const abortRef = useRef<AbortController | null>(null);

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
      <div className="mx-auto max-w-5xl px-5 py-8 sm:px-8">
        <header>
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#82867C]">
            Curated Discovery
          </p>
          <h1 className="font-editorial mt-1 text-4xl text-[#252722] sm:text-5xl">
            Kitchens near <span className="italic text-[#C96D4D]">{city || 'you'}</span>
          </h1>
          <p className="mt-2 text-sm text-[#5D6157]">
            {user
              ? `Filtered for your ${user.diet} profile${user.allergens.length > 0 ? ` · excluding ${user.allergens.join(', ')}` : ''}.`
              : 'Sign in to automatically apply your dietary and allergen guardrails.'}
          </p>
        </header>

        {/* Search & Filter Controls */}
        <section className="mt-6 rounded-2xl border border-[#252722]/10 bg-white p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-[#252722]/12 bg-[#FAF8F3] px-3 py-2">
              <Search className="h-4 w-4 text-[#82867C]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search restaurants or dishes..."
                className="w-full bg-transparent text-sm text-[#252722] placeholder:text-[#82867C] focus:outline-none"
              />
            </div>

            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="rounded-xl border border-[#252722]/12 bg-[#FAF8F3] px-3 py-2 text-sm text-[#252722] focus:outline-none"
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
              className="rounded-xl border border-[#252722]/12 bg-[#FAF8F3] px-3 py-2 text-sm text-[#252722] focus:outline-none"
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
              className="w-36 rounded-xl border border-[#252722]/12 bg-[#FAF8F3] px-3 py-2 text-sm tabular-nums text-[#252722] placeholder:text-[#82867C] focus:outline-none"
            />

            <input
              type="number"
              min={50}
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="Dish max ₹"
              className="w-32 rounded-xl border border-[#252722]/12 bg-[#FAF8F3] px-3 py-2 text-sm tabular-nums text-[#252722] placeholder:text-[#82867C] focus:outline-none"
            />

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#5D6157]">
              <input
                type="checkbox"
                checked={openOnly}
                onChange={(e) => setOpenOnly(e.target.checked)}
                className="accent-[#17241D]"
              />
              Open only
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {CUISINES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCuisine(c)}
                className={`rounded-full px-3 py-1 text-xs transition ${
                  cuisine === c
                    ? 'bg-[#17241D] font-medium text-[#F2EFE7]'
                    : 'bg-[#F2EFE7] text-[#5D6157] hover:bg-[#E8E3D7]'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </section>

        <div className="mt-5 flex items-center justify-between text-xs text-[#82867C]">
          <span>
            {loading ? 'Searching...' : `${totalMatches} restaurant${totalMatches === 1 ? '' : 's'} matched`}
          </span>
        </div>

        {error ? (
          <p className="mt-4 rounded-xl bg-[#F4E5DE] px-4 py-3 text-sm text-[#85402A]">{error}</p>
        ) : loading ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="h-52 animate-pulse rounded-2xl bg-white/80" />
            ))}
          </div>
        ) : restaurants.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-[#252722]/10 bg-white px-6 py-12 text-center">
            <UtensilsCrossed className="mx-auto h-6 w-6 text-[#82867C]" />
            <p className="mt-3 text-sm font-medium text-[#252722]">No matching restaurants</p>
            <p className="mt-1 text-xs text-[#82867C]">
              Try widening your ETA, dish price, or cuisine filters.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {restaurants.map((r) => {
              const tint = CUISINE_TINTS[r.cuisine] ?? 'from-[#17241D] to-[#2B3F33]';
              return (
                <Link
                  key={r.id}
                  href={`/restaurants/${r.id}`}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-[#252722]/8 bg-white transition duration-150 hover:border-[#252722]/22"
                >
                  <div
                    className={`relative flex h-28 flex-col justify-between bg-gradient-to-br ${tint} p-4 text-[#F2EFE7]`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="rounded-full bg-black/25 px-2.5 py-0.5 text-[10px] font-medium tracking-wide">
                        {r.cuisine}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          r.is_open
                            ? 'bg-[#D9E1D5] text-[#17241D]'
                            : 'bg-[#F4E5DE] text-[#85402A]'
                        }`}
                      >
                        {r.is_open ? 'Open' : 'Closed'}
                      </span>
                    </div>
                    <p className="font-editorial text-2xl leading-tight tracking-tight">{r.name}</p>
                  </div>

                  <div className="flex flex-1 flex-col justify-between p-4">
                    <div className="flex items-center justify-between text-xs text-[#5D6157]">
                      <span>{r.city}</span>
                      <span className="inline-flex items-center gap-1 font-medium text-[#252722]">
                        <Star className="h-3.5 w-3.5 fill-[#C96D4D] text-[#C96D4D]" />
                        {r.rating.toFixed(1)}
                      </span>
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-[#252722]/6 pt-3 text-xs text-[#5D6157]">
                      <span className="tabular-nums">{'₹'.repeat(r.price_band)}</span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-[#82867C]" />
                        {r.min_eligible_eta_minutes !== null &&
                        r.min_eligible_eta_minutes !== undefined
                          ? `${r.min_eligible_eta_minutes} min`
                          : `${r.travel_minutes}+ min`}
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
