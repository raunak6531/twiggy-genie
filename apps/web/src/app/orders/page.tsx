'use client';

import Link from 'next/link';
import { RefreshCw, ShoppingBag } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { formatInr } from '@/components/BrandMark';
import { OrderTimeline } from '@/components/OrderTimeline';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { OrderDetail } from '@/lib/types';

export default function OrdersPage() {
  const { user, loading: authLoading } = useAuth();
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!user) {
      setOrders([]);
      setLoading(false);
      return;
    }
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadOrders();
    if (!user) return;
    const interval = setInterval(() => void loadOrders(), 10_000);
    return () => clearInterval(interval);
  }, [user, loadOrders]);

  const handleCancel = async (orderId: string) => {
    setBusyId(orderId);
    setError(null);
    try {
      const res = await api.cancelOrder(orderId, 'Cancelled from Orders screen');
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Cannot cancel this order.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl px-5 py-8 sm:px-8">
        <header className="flex items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#82867C]">
              Live Lifecycle Tracking
            </p>
            <h1 className="font-editorial mt-1 text-4xl text-[#252722] sm:text-5xl">
              Your orders
            </h1>
          </div>
          {user ? (
            <button
              type="button"
              onClick={() => void loadOrders()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#252722]/12 bg-white px-3 py-2 text-xs font-medium text-[#252722] transition hover:bg-[#FAF8F3]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          ) : null}
        </header>

        {!user && !authLoading ? (
          <div className="mt-8 rounded-2xl border border-[#252722]/10 bg-white px-6 py-12 text-center">
            <ShoppingBag className="mx-auto h-6 w-6 text-[#82867C]" />
            <p className="mt-3 text-sm font-medium text-[#252722]">Sign in to view orders</p>
            <Link
              href="/login"
              className="mt-4 inline-block rounded-xl bg-[#17241D] px-5 py-2.5 text-xs font-medium text-[#F2EFE7]"
            >
              Sign in
            </Link>
          </div>
        ) : loading ? (
          <div className="mt-6 space-y-4">
            <div className="h-44 animate-pulse rounded-2xl bg-white" />
            <div className="h-44 animate-pulse rounded-2xl bg-white" />
          </div>
        ) : (
          <>
            {error ? (
              <p className="mt-4 rounded-xl bg-[#F4E5DE] px-4 py-3 text-xs text-[#85402A]">
                {error}
              </p>
            ) : null}

            {orders.length === 0 ? (
              <div className="mt-6 rounded-2xl border border-[#252722]/10 bg-white px-6 py-12 text-center">
                <ShoppingBag className="mx-auto h-6 w-6 text-[#82867C]" />
                <p className="mt-3 text-sm font-medium text-[#252722]">No orders yet</p>
                <p className="mt-1 text-xs text-[#82867C]">
                  Ask Genie to recommend a meal or browse kitchens to place your first order.
                </p>
                <Link
                  href="/discover"
                  className="mt-4 inline-block rounded-xl bg-[#17241D] px-5 py-2.5 text-xs font-medium text-[#F2EFE7]"
                >
                  Discover restaurants
                </Link>
              </div>
            ) : (
              <ul className="mt-6 space-y-4">
                {orders.map((order) => {
                  const cancellable = order.status === 'PLACED' || order.status === 'ACCEPTED';
                  return (
                    <li
                      key={order.id}
                      className="rounded-2xl border border-[#252722]/10 bg-white p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#252722]/8 pb-4">
                        <div>
                          <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-[#82867C]">
                            {order.id}
                          </p>
                          <h2 className="font-editorial mt-0.5 text-2xl text-[#252722]">
                            {order.restaurant_name}
                          </h2>
                          <p className="text-xs text-[#82867C]">
                            {order.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(', ')}
                          </p>
                        </div>

                        <div className="text-right">
                          <p className="font-editorial tabular-nums text-3xl leading-none text-[#252722]">
                            {formatInr(order.total)}
                          </p>
                          <p className="mt-1 text-xs text-[#5D6157]">
                            ETA {order.eta_minutes} min
                          </p>
                        </div>
                      </div>

                      <div className="mt-5">
                        <OrderTimeline status={order.status} events={order.events} />
                      </div>

                      {cancellable ? (
                        <div className="mt-4 flex justify-end border-t border-[#252722]/6 pt-3">
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void handleCancel(order.id)}
                            className="rounded-xl border border-[#C96D4D]/40 bg-[#F4E5DE]/60 px-3.5 py-1.5 text-xs font-medium text-[#85402A] transition hover:bg-[#F4E5DE] disabled:opacity-50"
                          >
                            {busyId === order.id ? 'Cancelling...' : 'Cancel Order'}
                          </button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
