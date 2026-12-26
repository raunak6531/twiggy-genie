import type {
  ConfirmationStage,
  ConfirmationStatus,
  Diet,
  DishType,
  OrderStatus,
  SupportedCity,
} from '@twiggy/shared';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: 'user' | 'admin';
  is_eval: boolean;
  diet: Diet;
  allergens: string[];
  city: SupportedCity | string;
  budget_limit: number | null;
  preference_memory_enabled?: boolean;
  preference_memory_reset_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type {
  PreferenceMemoryCombo,
  PreferenceMemoryConfidence,
  PreferenceMemoryDish,
  PreferenceMemoryIneligibleReason,
  PreferenceMemoryLastOrder,
  PreferenceMemoryRestaurant,
  PreferenceMemorySummary,
} from '@twiggy/shared';

export interface UserAddress {
  id: string;
  user_id: string;
  label: string;
  line1: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: string;
}

export interface EffectiveConstraints {
  effective_diet: Diet;
  effective_allergens: string[];
  cart_max_total: number | null;
  profile_budget_limit: number | null;
  effective_max_total: number | null;
  effective_max_eta_minutes: number | null;
}

export interface StoredCartConstraints {
  extra_excluded_allergens: string[];
  max_total: number | null;
  max_eta_minutes: number | null;
  diet_override: Diet | null;
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  untrusted_description_fenced: string;
  contains_suspicious_instructions: boolean;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  orderable: boolean;
  price_band: number;
  travel_minutes: number;
  min_eligible_eta_minutes?: number | null;
  min_eligible_price?: number | null;
  matching_dish_count?: number;
}

export interface MenuDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  estimated_order_total: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  is_diet_safe: boolean;
  allergen_conflicts: string[];
  is_eligible: boolean;
}

export interface CartItemSummary {
  dish_id: string;
  dish_name: string;
  veg_type: DishType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartSummary {
  cart_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city: string | null;
  is_open: boolean | null;
  delivery_address_id: string | null;
  delivery_city: string;
  travel_minutes: number | null;
  eta_minutes: number | null;
  items: CartItemSummary[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  cart_constraints: StoredCartConstraints;
  effective_constraints: EffectiveConstraints;
  warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  final_confirmation_id?: string;
  stage: ConfirmationStage;
  status: ConfirmationStatus;
  requires_high_value_confirm: boolean;
  challenge_id: string | null;
  challenge_expires_at: string | null;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  address: UserAddress;
  items: CartItemSummary[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  effective_constraints: EffectiveConstraints;
  warnings: string[];
  cart_hash: string;
  next_step: string;
}

export interface OrderItemRecord {
  dish_id: string;
  dish_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface OrderEventRecord {
  status: OrderStatus;
  note: string | null;
  created_at: string;
}

export interface OrderDetail {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  address_snapshot: UserAddress;
  status: OrderStatus;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  confirmation_id: string;
  created_at: string;
  updated_at: string;
  items: OrderItemRecord[];
  events: OrderEventRecord[];
}

export type ConversationState =
  | 'IDLE'
  | 'AWAITING_HIGH_VALUE_CONFIRM'
  | 'AWAITING_ORDER_CONFIRM';

export interface ConversationConstraints {
  diet?: Diet;
  excluded_allergens: string[];
  max_total?: number;
  max_price?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
}

export interface ConversationRecord {
  id: string;
  user_id: string;
  title: string | null;
  state: ConversationState;
  pending_confirmation_id: string | null;
  pending_challenge_id: string | null;
  pending_total: number | null;
  pending_cart_hash: string | null;
  active_constraints: ConversationConstraints;
  prompted_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface AgentMessageRecord {
  id: string;
  conversation_id: string;
  role: 'user' | 'model' | 'thought' | 'function_call' | 'function_result';
  content: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export type GenieSseEventType =
  | 'message_start'
  | 'text_delta'
  | 'tool_call_start'
  | 'tool_call_result'
  | 'clarification_required'
  | 'cart_update'
  | 'order_preview'
  | 'confirmation_required'
  | 'order_placed'
  | 'done'
  | 'error';

export interface GenieSseEvent {
  type: GenieSseEventType;
  data: Record<string, unknown>;
}
