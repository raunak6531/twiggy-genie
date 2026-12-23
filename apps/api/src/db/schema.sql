-- Twiggy Genie — Authoritative PostgreSQL Schema (Final Architecture Blueprint v3)
-- Non-destructive, idempotent DDL: never drops or truncates existing tables.

-- 1. Users & Profiles
CREATE TABLE IF NOT EXISTS users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email          TEXT UNIQUE NOT NULL,
  password_hash  TEXT NOT NULL,
  full_name      TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'user'
                   CHECK (role IN ('user', 'admin')),
  is_eval        BOOLEAN NOT NULL DEFAULT false,
  diet           TEXT NOT NULL DEFAULT 'nonveg'
                   CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  city           TEXT NOT NULL DEFAULT 'Bengaluru',
  budget_limit   INTEGER
                   CHECK (budget_limit IS NULL OR budget_limit > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_allergens ON users USING GIN (allergens);

-- 2. Saved Delivery Addresses
-- UNIQUE (id, user_id) enables composite foreign keys proving address ownership in SQL.
CREATE TABLE IF NOT EXISTS addresses (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  line1       TEXT NOT NULL,
  city        TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  is_default  BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_addresses_user ON addresses (user_id);

-- 3. Restaurants (seeded verbatim: R001–R120)
CREATE TABLE IF NOT EXISTS restaurants (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  city         TEXT NOT NULL,
  cuisine      TEXT NOT NULL,
  description  TEXT NOT NULL,
  lat          DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating       NUMERIC(2,1) NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours   TEXT NOT NULL,
  is_open      BOOLEAN NOT NULL DEFAULT true,
  price_band   SMALLINT NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_cuisine ON restaurants (city, cuisine);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants (city, is_open);

-- 4. Dishes (seeded verbatim: D0001–D3000)
-- Intentionally NO UNIQUE constraint on (restaurant_id, name): seed contains 882 duplicate pairs.
-- spice_level allows 0..5 because seed contains 430 dishes with spice_level = 0.
CREATE TABLE IF NOT EXISTS dishes (
  id             TEXT PRIMARY KEY,
  restaurant_id  TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  veg_type       TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  BOOLEAN NOT NULL DEFAULT false,
  spice_level    SMALLINT NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  price          INTEGER NOT NULL CHECK (price > 0),
  prep_minutes   INTEGER NOT NULL CHECK (prep_minutes > 0),
  rating         NUMERIC(2,1) NOT NULL CHECK (rating >= 0 AND rating <= 5),
  CHECK (NOT jain_friendly OR veg_type = 'veg')
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_allergens ON dishes USING GIN (allergens);
CREATE INDEX IF NOT EXISTS idx_dishes_diet ON dishes (veg_type, jain_friendly);
CREATE INDEX IF NOT EXISTS idx_dishes_eta_lookup ON dishes (restaurant_id, prep_minutes, price);

-- 5. User Carts (one active cart per user, single restaurant per cart)
CREATE TABLE IF NOT EXISTS carts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id  TEXT REFERENCES restaurants(id),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Temporary Per-Order Cart Constraints (cannot weaken profile diet/allergens)
CREATE TABLE IF NOT EXISTS cart_constraints (
  cart_id                  UUID PRIMARY KEY REFERENCES carts(id) ON DELETE CASCADE,
  extra_excluded_allergens TEXT[] NOT NULL DEFAULT '{}',
  max_total                INTEGER CHECK (max_total IS NULL OR max_total > 0),
  max_eta_minutes          INTEGER CHECK (max_eta_minutes IS NULL OR max_eta_minutes > 0),
  diet_override            TEXT CHECK (
                             diet_override IS NULL
                             OR diet_override IN ('veg', 'jain', 'eggetarian', 'nonveg')
                           ),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cart_constraints_allergens
  ON cart_constraints USING GIN (extra_excluded_allergens);

-- 7. Cart Items
CREATE TABLE IF NOT EXISTS cart_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id     UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id     TEXT NOT NULL REFERENCES dishes(id),
  quantity    INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cart_id, dish_id)
);
CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON cart_items (cart_id);

-- 8. Two-Stage Single-Use Order Confirmations
-- Composite UNIQUE constraints enforce ownership for orders, parent links, and agent_conversations.
CREATE TABLE IF NOT EXISTS order_confirmations (
  id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address_id                      UUID NOT NULL,
  address_snapshot                JSONB NOT NULL,
  restaurant_id                   TEXT NOT NULL REFERENCES restaurants(id),
  cart_snapshot                   JSONB NOT NULL,
  cart_hash                       TEXT NOT NULL,
  subtotal                        INTEGER NOT NULL CHECK (subtotal >= 0),
  delivery_fee                    INTEGER NOT NULL CHECK (delivery_fee >= 0),
  tax                             INTEGER NOT NULL CHECK (tax >= 0),
  total                           INTEGER NOT NULL CHECK (total >= 0),
  eta_minutes                     INTEGER NOT NULL CHECK (eta_minutes > 0),
  requires_high_value_confirm     BOOLEAN NOT NULL DEFAULT false,
  confirmation_stage              TEXT NOT NULL CHECK (confirmation_stage IN (
                                    'STANDARD',
                                    'HIGH_VALUE_CHALLENGE',
                                    'HIGH_VALUE_FINAL'
                                  )),
  status                          TEXT NOT NULL CHECK (status IN (
                                    'READY',
                                    'AWAITING_HIGH_VALUE_CONFIRM',
                                    'SUPERSEDED',
                                    'USED',
                                    'EXPIRED'
                                  )),
  parent_confirmation_id          UUID,
  high_value_challenge_id         UUID UNIQUE,
  high_value_challenge_expires_at TIMESTAMPTZ,
  high_value_confirmed_at         TIMESTAMPTZ,
  warnings                        TEXT[] NOT NULL DEFAULT '{}',
  expires_at                      TIMESTAMPTZ NOT NULL,
  used_at                         TIMESTAMPTZ,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (total = subtotal + delivery_fee + tax),
  CHECK (
    (confirmation_stage = 'HIGH_VALUE_CHALLENGE' AND high_value_challenge_id IS NOT NULL)
    OR (confirmation_stage <> 'HIGH_VALUE_CHALLENGE' AND high_value_challenge_id IS NULL)
  ),
  CHECK (
    confirmation_stage <> 'HIGH_VALUE_CHALLENGE'
    OR status <> 'READY'
  ),
  UNIQUE (id, user_id),
  UNIQUE (high_value_challenge_id, user_id),
  FOREIGN KEY (address_id, user_id) REFERENCES addresses (id, user_id),
  FOREIGN KEY (parent_confirmation_id, user_id) REFERENCES order_confirmations (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_confirmations_user ON order_confirmations (user_id);
CREATE INDEX IF NOT EXISTS idx_confirmations_status_expires
  ON order_confirmations (status, expires_at);

-- 9. Orders (immutable server-computed totals; composite FK binds confirmation owner)
CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  user_id           UUID NOT NULL REFERENCES users(id),
  restaurant_id     TEXT NOT NULL REFERENCES restaurants(id),
  address_snapshot  JSONB NOT NULL,
  status            TEXT NOT NULL CHECK (status IN (
                      'PLACED',
                      'ACCEPTED',
                      'PREPARING',
                      'OUT_FOR_DELIVERY',
                      'DELIVERED',
                      'CANCELLED'
                    )),
  subtotal          INTEGER NOT NULL CHECK (subtotal >= 0),
  delivery_fee      INTEGER NOT NULL CHECK (delivery_fee >= 0),
  tax               INTEGER NOT NULL CHECK (tax >= 0),
  total             INTEGER NOT NULL CHECK (total >= 0),
  eta_minutes       INTEGER NOT NULL CHECK (eta_minutes > 0),
  confirmation_id   UUID UNIQUE NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (total = subtotal + delivery_fee + tax),
  FOREIGN KEY (confirmation_id, user_id) REFERENCES order_confirmations (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant ON orders (restaurant_id);

-- 10. Order Items (price snapshot at order placement)
CREATE TABLE IF NOT EXISTS order_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id     TEXT NOT NULL REFERENCES dishes(id),
  dish_name   TEXT NOT NULL,
  unit_price  INTEGER NOT NULL CHECK (unit_price > 0),
  quantity    INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

-- 11. Order Events (status audit timeline)
CREATE TABLE IF NOT EXISTS order_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN (
                'PLACED',
                'ACCEPTED',
                'PREPARING',
                'OUT_FOR_DELIVERY',
                'DELIVERED',
                'CANCELLED'
              )),
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_events_order_created ON order_events (order_id, created_at);

-- 12. Server-Side Genie Conversation State Machine
-- Composite FKs guarantee neither pending_confirmation_id nor pending_challenge_id
-- can ever reference another user's row in order_confirmations.
CREATE TABLE IF NOT EXISTS agent_conversations (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state                    TEXT NOT NULL DEFAULT 'IDLE' CHECK (state IN (
                             'IDLE',
                             'AWAITING_HIGH_VALUE_CONFIRM',
                             'AWAITING_ORDER_CONFIRM'
                           )),
  pending_confirmation_id  UUID,
  pending_challenge_id     UUID,
  pending_total            INTEGER CHECK (pending_total IS NULL OR pending_total >= 0),
  pending_cart_hash        TEXT,
  prompted_at              TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (pending_confirmation_id, user_id)
    REFERENCES order_confirmations (id, user_id),
  FOREIGN KEY (pending_challenge_id, user_id)
    REFERENCES order_confirmations (high_value_challenge_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_conversations_user ON agent_conversations (user_id);

-- 13. Audit Logs (security & evaluation trail; never store passwords or JWTs)
CREATE TABLE IF NOT EXISTS audit_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  source      TEXT NOT NULL CHECK (source IN ('rest', 'mcp', 'agent', 'eval', 'system')),
  action      TEXT NOT NULL,
  metadata    JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_source_action ON audit_logs (source, action);
