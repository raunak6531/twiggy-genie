'use client';

import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  Utensils,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import { DietBadge, formatInr } from './BrandMark';

export function CartPanel({ compact = false }: { compact?: boolean }) {
  const { user } = useAuth();
  const { cart, loading, mutating, error, updateQuantity, removeDish, openOrderReview } = useCart();

  return (
    <div
      className={`flex h-full flex-col rounded-2xl border border-[#252722]/10 bg-white shadow-[var(--shadow-card)] ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      <div className="flex items-center justify-between border-b border-dashed border-[#252722]/15 pb-3.5">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-[#787D72]">
            Live Receipt
          </p>
          <h2 className="font-editorial mt-0.5 text-[24px] leading-tight text-[#252722]">
            Your Order
          </h2>
        </div>
        <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#252722]/10 bg-[#F7F5F0] px-2.5 text-xs font-medium tabular-nums text-[#252722]">
          <ShoppingBag className="h-3.5 w-3.5 text-[#565A50]" />
          {cart?.item_count ?? 0}
        </span>
      </div>

      {!user ? (
        <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#252722]/8 bg-[#F7F5F0] text-[#565A50]">
            <ShoppingBag className="h-5 w-5" />
          </div>
          <p className="font-editorial mt-4 text-xl text-[#252722]">Table for one?</p>
          <p className="mt-1.5 max-w-[220px] text-xs leading-relaxed text-[#787D72]">
            Sign in to sync your live bag with dietary, allergen, and budget guardrails.
          </p>
          <Link
            href="/login"
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#17241D] px-4 py-2.5 text-xs font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
          >
            Sign in
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ) : loading && !cart ? (
        <div className="mt-5 space-y-3">
          <div className="h-16 animate-pulse rounded-xl bg-[#F2EFE7]" />
          <div className="h-24 animate-pulse rounded-xl bg-[#F7F5F0]" />
          <div className="h-12 animate-pulse rounded-xl bg-[#F2EFE7]" />
        </div>
      ) : !cart || cart.items.length === 0 ? (
        <div className="flex flex-1 flex-col justify-between py-6">
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#252722]/10 bg-[#F7F5F0] text-[#C96D4D]">
              <Utensils className="h-5 w-5" />
            </div>
            <p className="font-editorial mt-4 text-[22px] leading-snug text-[#252722]">
              Your bag is empty
            </p>
            <p className="mt-1.5 max-w-[220px] text-xs leading-relaxed text-[#787D72]">
              Ask Genie for curated dishes or browse open kitchens in{' '}
              <span className="font-medium text-[#252722]">{user.city}</span>.
            </p>
            <Link
              href="/discover"
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-[#252722]/12 bg-[#F7F5F0] px-4 py-2 text-xs font-medium text-[#252722] transition hover:border-[#C96D4D]/45 hover:bg-[#F4E6DF]/50"
            >
              Explore kitchens
              <ArrowRight className="h-3.5 w-3.5 text-[#C96D4D]" />
            </Link>
          </div>

          <div className="mt-6 rounded-xl border border-[#3D5940]/15 bg-[#E9EFE6]/70 px-3.5 py-3 text-[11px] leading-relaxed text-[#2E4631]">
            <p className="font-semibold">Active safety checks</p>
            <p className="mt-0.5 capitalize">
              {user.diet === 'veg' ? 'Vegetarian' : user.diet}
              {user.allergens.length > 0 ? ` · ${user.allergens.join(', ')}-free` : ''}
              {user.budget_limit ? ` · Pref. ${formatInr(user.budget_limit)}` : ''}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between">
            <Link
              href={cart.restaurant_id ? `/restaurants/${cart.restaurant_id}` : '/discover'}
              className="truncate text-xs font-medium text-[#5D6157] hover:text-[#252722]"
            >
              {cart.restaurant_name}
            </Link>
            {cart.is_open === false ? (
              <span className="rounded-full bg-[#F4E5DE] px-2 py-0.5 text-[10px] font-medium text-[#85402A]">
                Closed
              </span>
            ) : null}
          </div>

          <ul className="mt-3 flex-1 space-y-3 overflow-y-auto pr-0.5">
            {cart.items.map((item) => (
              <li
                key={item.dish_id}
                className="flex items-start gap-3 border-b border-[#252722]/6 pb-3 last:border-b-0"
              >
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#F2EFE7] text-[#5D6157]">
                  <Utensils className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="truncate text-[13px] font-medium text-[#252722]">
                      {item.dish_name}
                    </p>
                    <button
                      type="button"
                      onClick={() => void removeDish(item.dish_id)}
                      className="text-[#82867C] transition hover:text-[#C96D4D]"
                      aria-label={`Remove ${item.dish_name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <DietBadge vegType={item.veg_type} jainFriendly={item.jain_friendly} />
                    <span className="text-[11px] text-[#82867C]">{item.prep_minutes}m prep</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <div className="inline-flex items-center rounded-full border border-[#252722]/12 bg-[#FAF8F3]">
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void updateQuantity(item.dish_id, item.quantity - 1)}
                        className="px-2 py-1 text-[#5D6157] transition hover:text-[#252722] disabled:opacity-40"
                        aria-label={`Decrease ${item.dish_name} quantity`}
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-6 text-center text-xs font-medium tabular-nums text-[#252722]">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void updateQuantity(item.dish_id, item.quantity + 1)}
                        className="px-2 py-1 text-[#5D6157] transition hover:text-[#252722] disabled:opacity-40"
                        aria-label={`Increase ${item.dish_name} quantity`}
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="text-sm font-medium tabular-nums text-[#252722]">
                      {formatInr(item.line_total)}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <div className="mt-3 rounded-xl bg-[#D9E1D5]/70 px-3.5 py-2.5 text-xs text-[#2E4631]">
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span className="capitalize">
                {cart.effective_constraints.effective_diet === 'veg'
                  ? 'Vegetarian'
                  : cart.effective_constraints.effective_diet}
              </span>
            </div>
            {cart.effective_constraints.effective_allergens.length > 0 ? (
              <div className="mt-1 flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="capitalize">
                  {cart.effective_constraints.effective_allergens.join(', ')}-free
                </span>
              </div>
            ) : null}
            {cart.eta_minutes !== null ? (
              <div className="mt-1 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                <span>ETA: {cart.eta_minutes} min</span>
              </div>
            ) : null}
          </div>

          {cart.warnings.length > 0 ? (
            <div className="mt-2.5 rounded-lg bg-[#F4E5DE] px-3 py-2 text-[11px] text-[#85402A]">
              {cart.warnings[0]}
            </div>
          ) : null}

          {error ? (
            <p className="mt-2 rounded-lg bg-[#F4E5DE] px-3 py-1.5 text-[11px] text-[#85402A]">
              {error}
            </p>
          ) : null}

          <dl className="mt-4 space-y-1.5 border-t border-[#252722]/8 pt-3 text-xs">
            <div className="flex justify-between text-[#5D6157]">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">{formatInr(cart.subtotal)}</dd>
            </div>
            <div className="flex justify-between text-[#5D6157]">
              <dt>Delivery Fee</dt>
              <dd className="tabular-nums">{formatInr(cart.delivery_fee)}</dd>
            </div>
            <div className="flex justify-between text-[#5D6157]">
              <dt>GST (5%)</dt>
              <dd className="tabular-nums">{formatInr(cart.tax)}</dd>
            </div>
            <div className="flex items-baseline justify-between pt-2">
              <dt className="font-editorial text-lg text-[#252722]">Total</dt>
              <dd className="text-[22px] font-semibold leading-none tabular-nums text-[#17241D]">
                {formatInr(cart.total)}
              </dd>
            </div>
          </dl>

          <button
            type="button"
            disabled={mutating}
            onClick={() => void openOrderReview()}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#17241D] px-4 py-3 text-sm font-medium text-[#F2EFE7] transition duration-150 hover:bg-[#203128] disabled:opacity-60"
          >
            <span>{mutating ? 'Preparing receipt...' : 'Review Order'}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
          <p className="mt-1.5 text-center text-[10px] text-[#82867C]">
            Opens preview receipt · explicit confirmation required
          </p>
        </>
      )}
    </div>
  );
}
