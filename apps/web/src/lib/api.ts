import type {
  AddressInput,
  CartConstraintsInput,
  Diet,
  OrderStatus,
} from '@twiggy/shared';
import type {
  AgentMessageRecord,
  CartSummary,
  ConversationRecord,
  GenieSseEvent,
  GenieSseEventType,
  MenuDish,
  OrderDetail,
  OrderPreview,
  PreferenceMemorySummary,
  RestaurantItem,
  UserAddress,
  UserProfile,
} from './types';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '') ?? 'http://localhost:4000';

const TOKEN_STORAGE_KEY = 'twiggy_access_token';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted privacy modes.
  }
}

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const FIELD_LABELS: Record<string, string> = {
  email: 'Email address',
  password: 'Password',
  full_name: 'Full name',
  diet: 'Diet preference',
  allergens: 'Allergens',
  city: 'Delivery city',
  budget_limit: 'Default budget',
  'address.line1': 'Delivery street',
  'address.city': 'Delivery city',
  'address.label': 'Address label',
};

export function formatApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details) && err.details.length > 0) {
      const first = err.details[0] as { path?: string; message?: string };
      const fieldKey = first.path ?? '';
      const label = FIELD_LABELS[fieldKey];
      if (fieldKey === 'password') {
        return 'Password must be between 8 and 128 characters.';
      }
      if (fieldKey === 'email') {
        return 'Please enter a valid email address.';
      }
      if (fieldKey === 'address.line1') {
        return 'Delivery street must be at least 2 characters, or leave it blank.';
      }
      if (fieldKey === 'budget_limit') {
        return 'Default budget must be a positive whole rupee amount.';
      }
      if (label && first.message) {
        return `${label}: ${first.message}`;
      }
      if (first.message) {
        return first.message;
      }
    }
    return err.message || fallback;
  }
  return fallback;
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = options.token !== undefined ? options.token : getStoredToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'include',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      `Cannot reach the Twiggy API server at ${API_BASE_URL}. Make sure the backend server is running and try again.`,
    );
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    const errObj = json.error as { code?: string; message?: string; details?: unknown } | undefined;
    throw new ApiClientError(
      res.status,
      errObj?.code ?? 'INTERNAL_ERROR',
      errObj?.message ?? `Request failed with status ${res.status}.`,
      errObj?.details,
    );
  }

  return json as T;
}

export const api = {
  // Auth & Profile
  register(input: {
    email: string;
    password: string;
    full_name: string;
    diet: Diet;
    allergens: string[];
    city: string;
    budget_limit?: number | null;
    address?: AddressInput;
  }) {
    return request<{ token: string; user: UserProfile; default_address: UserAddress }>(
      '/api/auth/register',
      { method: 'POST', body: input, token: null },
    );
  },

  login(input: { email: string; password: string }) {
    return request<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: input,
      token: null,
    });
  },

  logout() {
    return request<{ status: string }>('/api/auth/logout', { method: 'POST' });
  },

  getProfile(token?: string | null) {
    return request<{ user: UserProfile }>('/api/profile', { token });
  },

  updateProfile(input: {
    full_name?: string;
    diet?: Diet;
    allergens?: string[];
    city?: string;
    budget_limit?: number | null;
    preference_memory_enabled?: boolean;
  }) {
    return request<{ user: UserProfile }>('/api/profile', { method: 'PATCH', body: input });
  },

  getPreferenceMemory() {
    return request<{ memory: PreferenceMemorySummary }>('/api/profile/memory');
  },

  clearPreferenceMemory() {
    return request<{ cleared: true; reset_at: string; memory: PreferenceMemorySummary }>(
      '/api/profile/memory/clear',
      { method: 'POST' },
    );
  },

  listAddresses() {
    return request<{ addresses: UserAddress[] }>('/api/addresses');
  },

  createAddress(input: AddressInput) {
    return request<{ address: UserAddress }>('/api/addresses', { method: 'POST', body: input });
  },

  deleteAddress(id: string) {
    return request<{ deleted: boolean; id: string }>(`/api/addresses/${id}`, {
      method: 'DELETE',
    });
  },

  // Catalog
  searchRestaurants(params: Record<string, string | number | boolean | undefined>, signal?: AbortSignal) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      delivery_city: string | null;
      total_matches: number;
      restaurants: RestaurantItem[];
    }>(`/api/restaurants${suffix}`, { signal });
  },

  getRestaurantMenu(
    restaurantId: string,
    params: Record<string, string | number | undefined> = {},
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      restaurant: RestaurantItem;
      dishes: MenuDish[];
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu${suffix}`, { signal });
  },

  // Cart
  getCart() {
    return request<CartSummary>('/api/cart');
  },

  mutateCart(input: {
    dish_id?: string;
    quantity?: number;
    mode?: 'increment' | 'set' | 'remove' | 'clear';
    clear_other_restaurant?: boolean;
    constraints?: CartConstraintsInput;
  }) {
    return request<CartSummary>('/api/cart/items', { method: 'POST', body: input });
  },

  setCartQuantity(dishId: string, quantity: number) {
    return request<CartSummary>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: { quantity },
    });
  },

  removeCartItem(dishId: string) {
    return request<CartSummary>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'DELETE',
    });
  },

  clearCart() {
    return request<CartSummary>('/api/cart', { method: 'DELETE' });
  },

  // Orders & Two-Stage Confirmation
  previewOrder(input: { address_id?: string; constraints?: CartConstraintsInput } = {}) {
    return request<OrderPreview>('/api/orders/preview', { method: 'POST', body: input });
  },

  confirmHighValueOrder(input: { confirmation_id?: string; challenge_id: string }) {
    return request<OrderPreview>('/api/orders/high-value-confirm', {
      method: 'POST',
      body: input,
    });
  },

  placeOrder(confirmationId: string) {
    return request<{ order: OrderDetail }>('/api/orders', {
      method: 'POST',
      body: { confirmation_id: confirmationId },
    });
  },

  listOrders() {
    return request<{ orders: OrderDetail[] }>('/api/orders');
  },

  getOrder(orderId: string) {
    return request<{ order: OrderDetail }>(`/api/orders/${encodeURIComponent(orderId)}`);
  },

  cancelOrder(orderId: string, reason?: string) {
    return request<{ order: OrderDetail }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: { reason },
    });
  },

  advanceOrder(orderId: string, target_status?: OrderStatus) {
    return request<{ order: OrderDetail }>(`/api/orders/${encodeURIComponent(orderId)}/advance`, {
      method: 'POST',
      body: target_status ? { target_status } : {},
    });
  },

  // Conversations
  listConversations() {
    return request<{ conversations: ConversationRecord[] }>('/api/conversations');
  },

  getConversation(id: string) {
    return request<{ conversation: ConversationRecord; messages: AgentMessageRecord[] }>(
      `/api/conversations/${encodeURIComponent(id)}`,
    );
  },

  deleteConversation(id: string) {
    return request<{ deleted: boolean; id: string }>(
      `/api/conversations/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },
};

/**
 * Progressive Server-Sent Events client for POST /api/chat.
 */
export async function streamChatMessage(params: {
  message: string;
  conversationId?: string;
  signal?: AbortSignal;
  onEvent: (event: GenieSseEvent) => void;
}): Promise<void> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE_URL}/api/chat`, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({
      message: params.message,
      conversation_id: params.conversationId,
      stream: true,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const text = await res.text();
    let message = `Chat request failed (${res.status}).`;
    let code = 'INTERNAL_ERROR';
    try {
      const json = JSON.parse(text) as { error?: { code?: string; message?: string } };
      if (json.error?.message) message = json.error.message;
      if (json.error?.code) code = json.error.code;
    } catch {
      // Keep fallback message.
    }
    throw new ApiClientError(res.status, code, message);
  }

  if (!res.body) {
    throw new ApiClientError(500, 'INTERNAL_ERROR', 'Streaming response body missing.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventType: GenieSseEventType = 'text_delta';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim() as GenieSseEventType;
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      params.onEvent({ type: eventType, data: parsed });
    } catch {
      params.onEvent({ type: eventType, data: { text: rawData } });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let separatorIdx = buffer.indexOf('\n\n');
    while (separatorIdx !== -1) {
      const block = buffer.slice(0, separatorIdx).trim();
      buffer = buffer.slice(separatorIdx + 2);
      if (block) dispatchBlock(block);
      separatorIdx = buffer.indexOf('\n\n');
    }
  }

  const tail = buffer.trim();
  if (tail) dispatchBlock(tail);
}

export interface HealthCheckResult {
  ok: boolean;
  databaseStatus?: string;
}

/**
 * Single safe, read-only GET /health probe with timeout.
 */
export async function checkBackendHealth(
  timeoutMs = 5000,
  signal?: AbortSignal,
): Promise<HealthCheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(`${API_BASE_URL}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false };
    const json = (await res.json().catch(() => ({}))) as {
      status?: string;
      database?: { status?: string };
    };
    return {
      ok: json.status === 'ok',
      databaseStatus: json.database?.status,
    };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Bounded exponential-backoff retry strictly for safe read-only GET /health cold-start waking.
 * Never used for non-idempotent mutations (orders, cart edits, or chat).
 */
export async function wakeBackendWithBackoff(options: {
  signal?: AbortSignal;
  onWaking?: (attempt: number) => void;
  maxAttempts?: number;
}): Promise<boolean> {
  // Generous bounded wake window (~75–90s) so Render Free cold starts (30–60s)
  // never prematurely display an Offline error. Only safe GET /health is retried.
  const maxAttempts = options.maxAttempts ?? 9;
  const delaysMs = [0, 3000, 5000, 6000, 7000, 8000, 9000, 10000, 12000];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) return false;
    const waitMs = delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 12000;
    if (waitMs > 0) {
      options.onWaking?.(attempt);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        options.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
    if (options.signal?.aborted) return false;

    const result = await checkBackendHealth(8000, options.signal);
    if (result.ok) return true;
    if (attempt === 1) options.onWaking?.(attempt);
  }

  return false;
}
