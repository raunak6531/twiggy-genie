# Database Guide — Twiggy Genie (Supabase PostgreSQL)

## Beginner-Friendly Design Overview

The schema contains **13 domain tables** plus **1 internal tracking table** (`schema_migrations`):

1. **`users`** — Stores accounts, authentication hashes, saved city, budget limit, allergen list, and canonical diet (`veg`, `jain`, `eggetarian`, `nonveg`). `is_eval` marks fresh temporary accounts created by `POST /api/eval/token`.
2. **`addresses`** — Saved delivery addresses with `(lat, lng)` coordinates for ETA math. Has `UNIQUE (id, user_id)` so other tables can prove in SQL that an address belongs to the same user.
3. **`restaurants`** — The 120 seeded restaurants (`R001`–`R120`). Raw `description` strings (including the 8 prompt-injected descriptions) are preserved verbatim and will be fenced as untrusted data whenever passed to the AI agent.
4. **`dishes`** — The 3,000 seeded dishes (`D0001`–`D3000`). Intentionally has **no** uniqueness constraint on `(restaurant_id, name)` because the source dataset contains 882 duplicate pairs. Allows `spice_level` from `0` to `5` (430 dishes have `0`). Prices are integer INR.
5. **`carts`** — One active single-restaurant cart per user.
6. **`cart_constraints`** — Temporary per-order constraints (`extra_excluded_allergens`, order-level `max_total`, `max_eta_minutes`, stricter-only `diet_override`). These can tighten—never weaken—profile restrictions.
7. **`cart_items`** — Line items inside a cart (`quantity` bounded `1..50`).
8. **`order_confirmations`** — Powers single-use, expiring, cart-hash-bound order confirmation and the **two-stage ₹2,000+ challenge**. A `CHECK` constraint prevents any `HIGH_VALUE_CHALLENGE` row from ever being marked `READY`.
9. **`orders`** — Immutable placed orders using the exact lifecycle (`PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`).
10. **`order_items`** — Price snapshot of each dish at order time so future menu price edits never rewrite past receipts.
11. **`order_events`** — Chronological status history for `track_order`.
12. **`agent_conversations`** — Server-side state machine for Genie (`IDLE`, `AWAITING_HIGH_VALUE_CONFIRM`, `AWAITING_ORDER_CONFIRM`), preventing same-turn or ambiguous auto-ordering.
13. **`audit_logs`** — Sanitized trail across REST, MCP, Genie, and evaluation actions (never stores passwords or tokens).
14. **`schema_migrations`** *(internal)* — Tracks applied migration versions and SHA-256 checksums so migrations are repeatable and tamper-evident.
15. **`agent_messages`** *(added in `002_agent_messages.sql`, extended in `003_agent_messages_steps.sql`)* — Persists bounded, turn-safe multi-turn `user_input`, `thought` (including `signature` and `summary`), `function_call`, `function_result`, and `model_output` steps ordered deterministically by `(turn_number, step_index, seq)` for stateless Gemini Interactions API (`store: false`) replay. Also adds `title`, `active_constraints`, `last_interaction_id`, and `expires_at` to `agent_conversations`.

### Why Composite Foreign Keys Matter

Normal foreign keys only prove a row *exists*. Composite foreign keys prove a row **exists AND belongs to the same user** — even if application code ever had a bug:

- `order_confirmations (address_id, user_id)` → `addresses (id, user_id)`
- `order_confirmations (parent_confirmation_id, user_id)` → `order_confirmations (id, user_id)`
- `orders (confirmation_id, user_id)` → `order_confirmations (id, user_id)`
- `agent_conversations (pending_confirmation_id, user_id)` → `order_confirmations (id, user_id)`
- `agent_conversations (pending_challenge_id, user_id)` → `order_confirmations (high_value_challenge_id, user_id)`

---

## Commands

Ensure `.env` exists at the repository root with your Supabase `DATABASE_URL` and `DATABASE_SSL=true`. Never commit `.env`.

### 1. Run Migrations (Safe & Repeatable)

```powershell
npm run db:migrate
```

What `apps/api/src/db/migrate.ts` does:
- Prints existing tables in `public` before making changes.
- Creates `schema_migrations` if missing.
- Skips already-applied migrations (and fails loudly if an applied migration's checksum changed).
- Applies each pending `.sql` file from `apps/api/src/db/migrations/` inside a `BEGIN ... COMMIT` transaction.
- Never drops, truncates, or overwrites unrelated tables.

Authoritative DDL snapshot: `apps/api/src/db/schema.sql` (verified identical to `apps/api/src/db/migrations/001_initial_schema.sql` by automated tests).

### 2. Seed Dataset (Idempotent)

```powershell
npm run db:seed
```

What `apps/api/src/db/seed.ts` does:
- Reads `data/seed/restaurants.json` (120 rows) and `data/seed/dishes.json` (3,000 rows) strictly read-only.
- Validates every row with Zod before writing anything.
- Upserts in parameterized batches (`ON CONFLICT (id) DO UPDATE`) inside a single transaction.
- Never imports `data/seed/intents.json` into `restaurants` or `dishes`.
- Safe to rerun any number of times.

### 3. Validate Seeded Data

```powershell
npm run db:validate
```

Verifies row counts, distinct IDs, zero orphans, all 6 cities, all 9 closed restaurants, all 8 prompt-injected descriptions verbatim, allergen arrays, `veg_type` / `jain_friendly`, spice levels including `0`, and duplicate dish names.
