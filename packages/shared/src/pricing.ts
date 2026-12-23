/**
 * Centralized deterministic integer-INR pricing rules.
 * Used identically across cart, preview, and order placement.
 *
 * - Delivery fee: flat ₹30 for any non-empty cart (₹0 when empty).
 * - Tax (GST): 5% of subtotal, rounded to nearest integer rupee.
 * - Total: subtotal + delivery_fee + tax (guaranteed integer identity matching DB CHECK constraint).
 */
export const DEFAULT_DELIVERY_FEE_INR = 30;
export const DEFAULT_TAX_RATE_PERCENT = 5;

export interface PricingConfig {
  deliveryFeeInr?: number;
  taxRatePercent?: number;
}

export interface OrderPricingBreakdown {
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
}

export function calculateOrderPricing(
  subtotal: number,
  config: PricingConfig = {},
): OrderPricingBreakdown {
  const safeSubtotal = Math.max(0, Math.round(subtotal));
  if (safeSubtotal === 0) {
    return {
      subtotal: 0,
      delivery_fee: 0,
      tax: 0,
      total: 0,
    };
  }

  const deliveryFeeInr = Math.max(0, Math.round(config.deliveryFeeInr ?? DEFAULT_DELIVERY_FEE_INR));
  const taxRatePercent = Math.max(0, config.taxRatePercent ?? DEFAULT_TAX_RATE_PERCENT);
  const tax = Math.round((safeSubtotal * taxRatePercent) / 100);
  const total = safeSubtotal + deliveryFeeInr + tax;

  return {
    subtotal: safeSubtotal,
    delivery_fee: deliveryFeeInr,
    tax,
    total,
  };
}
