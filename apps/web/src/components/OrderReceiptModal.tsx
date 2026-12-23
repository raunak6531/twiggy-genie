'use client';

import { useRouter } from 'next/navigation';
import { CheckCircle2, Clock, ShieldAlert, X } from 'lucide-react';
import { useCart } from '@/lib/cart-context';
import { formatInr } from './BrandMark';

export function OrderReceiptModal() {
  const router = useRouter();
  const {
    activePreview,
    reviewModalOpen,
    setReviewModalOpen,
    mutating,
    error,
    confirmHighValue,
    submitOrder,
  } = useCart();

  if (!reviewModalOpen || !activePreview) return null;

  const isHighValueChallenge =
    activePreview.status === 'AWAITING_HIGH_VALUE_CONFIRM' && Boolean(activePreview.challenge_id);
  const isReady = activePreview.status === 'READY';
  const confirmationId = activePreview.final_confirmation_id ?? activePreview.confirmation_id;

  const handleHighValueApprove = async () => {
    if (!activePreview.challenge_id) return;
    await confirmHighValue(activePreview.challenge_id, activePreview.confirmation_id);
  };

  const handlePlaceOrder = async () => {
    const order = await submitOrder(confirmationId);
    if (order) {
      router.push(`/orders?placed=${encodeURIComponent(order.id)}`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#17241D]/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#252722]/10 bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-[#252722]/10 px-6 py-5">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#82867C]">
              {isHighValueChallenge ? 'Step 1 of 2 · High-Value Verification' : 'Order Preview Receipt'}
            </p>
            <h2
              id="receipt-modal-title"
              className="font-editorial mt-1 text-3xl leading-none text-[#252722]"
            >
              {isHighValueChallenge ? 'Approve total above ₹2,000' : 'Review & confirm'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setReviewModalOpen(false)}
            className="rounded-full p-1.5 text-[#5D6157] transition hover:bg-[#F2EFE7] hover:text-[#252722]"
            aria-label="Close order preview"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-6 py-5">
          <div className="flex items-baseline justify-between">
            <span className="text-sm font-medium text-[#252722]">{activePreview.restaurant_name}</span>
            <span className="inline-flex items-center gap-1 text-xs text-[#5D6157]">
              <Clock className="h-3.5 w-3.5" />
              {activePreview.eta_minutes} min ETA
            </span>
          </div>
          <p className="mt-1 text-xs text-[#82867C]">
            Delivering to {activePreview.address.label} · {activePreview.address.line1},{' '}
            {activePreview.address.city}
          </p>

          <ul className="mt-4 divide-y divide-[#252722]/8 border-y border-[#252722]/10">
            {activePreview.items.map((item) => (
              <li key={item.dish_id} className="flex items-center justify-between py-2.5 text-sm">
                <div className="pr-3">
                  <span className="font-medium text-[#252722]">{item.quantity}×</span>{' '}
                  <span className="text-[#252722]">{item.dish_name}</span>
                </div>
                <span className="tabular-nums text-[#252722]">{formatInr(item.line_total)}</span>
              </li>
            ))}
          </ul>

          <div className="mt-4 rounded-xl bg-[#D9E1D5]/65 p-3.5 text-xs text-[#2E4631]">
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span className="capitalize">
                Diet verified: {activePreview.effective_constraints.effective_diet}
              </span>
            </div>
            <p className="mt-1 pl-5 text-[#3D5940]">
              {activePreview.effective_constraints.effective_allergens.length > 0
                ? `Excluded allergens: ${activePreview.effective_constraints.effective_allergens.join(', ')}`
                : 'No restricted allergens detected'}
            </p>
          </div>

          {activePreview.warnings.length > 0 ? (
            <div className="mt-3 rounded-xl border border-[#C96D4D]/35 bg-[#F4E5DE] p-3 text-xs text-[#85402A]">
              {activePreview.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          ) : null}

          {isHighValueChallenge ? (
            <div className="mt-4 rounded-xl border border-[#C96D4D]/45 bg-[#F4E5DE]/80 p-3.5 text-xs text-[#7D3A24]">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C96D4D]" />
                <div>
                  <p className="font-semibold">Separate explicit approval required</p>
                  <p className="mt-1 leading-relaxed">
                    This order totals <strong className="tabular-nums">{formatInr(activePreview.total)}</strong>,
                    exceeding ₹2,000. Approve the full amount first to unlock the final single-use
                    confirmation token.
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          <dl className="mt-4 space-y-1.5 text-sm">
            <div className="flex justify-between text-[#5D6157]">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">{formatInr(activePreview.subtotal)}</dd>
            </div>
            <div className="flex justify-between text-[#5D6157]">
              <dt>Delivery Fee</dt>
              <dd className="tabular-nums">{formatInr(activePreview.delivery_fee)}</dd>
            </div>
            <div className="flex justify-between text-[#5D6157]">
              <dt>GST (5%)</dt>
              <dd className="tabular-nums">{formatInr(activePreview.tax)}</dd>
            </div>
            <div className="flex items-baseline justify-between border-t border-[#252722]/10 pt-3">
              <dt className="font-editorial text-2xl text-[#252722]">Total</dt>
              <dd className="font-editorial tabular-nums text-3xl text-[#252722]">
                {formatInr(activePreview.total)}
              </dd>
            </div>
          </dl>

          {error ? (
            <p className="mt-3 rounded-lg bg-[#F4E5DE] px-3 py-2 text-xs text-[#85402A]">{error}</p>
          ) : null}
        </div>

        <div className="border-t border-[#252722]/10 bg-[#FAF8F3] px-6 py-4">
          {isHighValueChallenge ? (
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleHighValueApprove()}
              className="w-full rounded-xl bg-[#C96D4D] px-4 py-3 text-sm font-medium text-white transition duration-150 hover:bg-[#B45E40] disabled:opacity-60"
            >
              {mutating
                ? 'Verifying approval...'
                : `I approve ${formatInr(activePreview.total)} → Continue to final step`}
            </button>
          ) : isReady ? (
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handlePlaceOrder()}
              className="w-full rounded-xl bg-[#17241D] px-4 py-3 text-sm font-medium text-[#F2EFE7] transition duration-150 hover:bg-[#203128] disabled:opacity-60"
            >
              {mutating
                ? 'Placing order...'
                : `Confirm & Place Order · ${formatInr(activePreview.total)}`}
            </button>
          ) : null}
          <p className="mt-2 text-center text-[11px] text-[#82867C]">
            Single-use server confirmation expires{' '}
            {new Date(activePreview.expires_at).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </p>
        </div>
      </div>
    </div>
  );
}
