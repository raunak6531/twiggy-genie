'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiClientError } from './api';
import { useAuth } from './auth-context';
import type { CartSummary, OrderDetail, OrderPreview } from './types';

interface CartContextValue {
  cart: CartSummary | null;
  loading: boolean;
  mutating: boolean;
  error: string | null;
  mobileCartOpen: boolean;
  reviewModalOpen: boolean;
  activePreview: OrderPreview | null;
  lastPlacedOrder: OrderDetail | null;
  setMobileCartOpen: (open: boolean) => void;
  setReviewModalOpen: (open: boolean) => void;
  setActivePreview: (preview: OrderPreview | null) => void;
  setCartDirect: (cart: CartSummary) => void;
  refreshCart: () => Promise<void>;
  addDish: (
    dishId: string,
    quantity?: number,
    options?: { clearOtherRestaurant?: boolean },
  ) => Promise<CartSummary | null>;
  updateQuantity: (dishId: string, nextQuantity: number) => Promise<void>;
  removeDish: (dishId: string) => Promise<void>;
  clearCart: () => Promise<void>;
  openOrderReview: () => Promise<OrderPreview | null>;
  confirmHighValue: (challengeId: string, confirmationId?: string) => Promise<OrderPreview | null>;
  submitOrder: (confirmationId: string) => Promise<OrderDetail | null>;
  clearError: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [activePreview, setActivePreview] = useState<OrderPreview | null>(null);
  const [lastPlacedOrder, setLastPlacedOrder] = useState<OrderDetail | null>(null);

  const refreshCart = useCallback(async () => {
    if (!user) {
      setCart(null);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getCart();
      setCart(data);
    } catch {
      // Keep previous cart state if transient error occurs.
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void refreshCart();
    } else {
      setCart(null);
      setActivePreview(null);
      setReviewModalOpen(false);
    }
  }, [user, refreshCart]);

  const setCartDirect = useCallback((nextCart: CartSummary) => {
    setCart(nextCart);
    setError(null);
  }, []);

  const addDish = useCallback(
    async (dishId: string, quantity = 1, options?: { clearOtherRestaurant?: boolean }) => {
      setMutating(true);
      setError(null);
      try {
        const next = await api.mutateCart({
          dish_id: dishId,
          quantity,
          mode: 'increment',
          clear_other_restaurant: options?.clearOtherRestaurant ?? false,
        });
        setCart(next);
        setActivePreview(null);
        return next;
      } catch (err) {
        const msg = err instanceof ApiClientError ? err.message : 'Unable to add dish to cart.';
        setError(msg);
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [],
  );

  // Optimistic quantity update with strict rollback on backend failure.
  const updateQuantity = useCallback(
    async (dishId: string, nextQuantity: number) => {
      const previous = cart;
      setError(null);
      if (cart) {
        const optimisticItems =
          nextQuantity <= 0
            ? cart.items.filter((item) => item.dish_id !== dishId)
            : cart.items.map((item) =>
                item.dish_id === dishId
                  ? { ...item, quantity: nextQuantity, line_total: item.unit_price * nextQuantity }
                  : item,
              );
        setCart({
          ...cart,
          items: optimisticItems,
          item_count: optimisticItems.reduce((sum, i) => sum + i.quantity, 0),
        });
      }

      setMutating(true);
      try {
        const updated = await api.setCartQuantity(dishId, nextQuantity);
        setCart(updated);
        setActivePreview(null);
      } catch (err) {
        setCart(previous);
        const msg = err instanceof ApiClientError ? err.message : 'Could not update quantity.';
        setError(msg);
      } finally {
        setMutating(false);
      }
    },
    [cart],
  );

  const removeDish = useCallback(async (dishId: string) => {
    const previous = cart;
    setError(null);
    setMutating(true);
    try {
      const updated = await api.removeCartItem(dishId);
      setCart(updated);
      setActivePreview(null);
    } catch (err) {
      setCart(previous);
      setError(err instanceof ApiClientError ? err.message : 'Could not remove item.');
    } finally {
      setMutating(false);
    }
  }, [cart]);

  const clearCart = useCallback(async () => {
    setError(null);
    setMutating(true);
    try {
      const updated = await api.clearCart();
      setCart(updated);
      setActivePreview(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not clear cart.');
    } finally {
      setMutating(false);
    }
  }, []);

  const openOrderReview = useCallback(async () => {
    setError(null);
    setMutating(true);
    try {
      const preview = await api.previewOrder();
      setActivePreview(preview);
      setReviewModalOpen(true);
      return preview;
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to review order.';
      setError(msg);
      return null;
    } finally {
      setMutating(false);
    }
  }, []);

  const confirmHighValue = useCallback(async (challengeId: string, confirmationId?: string) => {
    setError(null);
    setMutating(true);
    try {
      const nextPreview = await api.confirmHighValueOrder({
        confirmation_id: confirmationId,
        challenge_id: challengeId,
      });
      setActivePreview(nextPreview);
      return nextPreview;
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'High-value confirmation failed.';
      setError(msg);
      return null;
    } finally {
      setMutating(false);
    }
  }, []);

  const submitOrder = useCallback(
    async (confirmationId: string) => {
      setError(null);
      setMutating(true);
      try {
        const res = await api.placeOrder(confirmationId);
        setLastPlacedOrder(res.order);
        setActivePreview(null);
        setReviewModalOpen(false);
        await refreshCart();
        return res.order;
      } catch (err) {
        const msg = err instanceof ApiClientError ? err.message : 'Order placement failed.';
        setError(msg);
        return null;
      } finally {
        setMutating(false);
      }
    },
    [refreshCart],
  );

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      loading,
      mutating,
      error,
      mobileCartOpen,
      reviewModalOpen,
      activePreview,
      lastPlacedOrder,
      setMobileCartOpen,
      setReviewModalOpen,
      setActivePreview,
      setCartDirect,
      refreshCart,
      addDish,
      updateQuantity,
      removeDish,
      clearCart,
      openOrderReview,
      confirmHighValue,
      submitOrder,
      clearError: () => setError(null),
    }),
    [
      cart,
      loading,
      mutating,
      error,
      mobileCartOpen,
      reviewModalOpen,
      activePreview,
      lastPlacedOrder,
      setCartDirect,
      refreshCart,
      addDish,
      updateQuantity,
      removeDish,
      clearCart,
      openOrderReview,
      confirmHighValue,
      submitOrder,
    ],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used inside CartProvider');
  }
  return ctx;
}
