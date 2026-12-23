'use client';

import { AppShell } from '@/components/AppShell';
import { CartPanel } from '@/components/CartPanel';

export default function CartPage() {
  return (
    <AppShell showCartPanel={false}>
      <div className="mx-auto max-w-2xl px-5 py-8 sm:px-8">
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#82867C]">
          Live Bag &amp; Preview
        </p>
        <h1 className="font-editorial mt-1 text-4xl text-[#252722]">Cart &amp; order preview</h1>
        <div className="mt-6">
          <CartPanel />
        </div>
      </div>
    </AppShell>
  );
}
