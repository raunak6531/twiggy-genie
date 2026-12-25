# Twiggy Genie — Architecture Documentation

Authoritative architecture reference following **Final Architecture Blueprint v3**.

## High-Level Flow

```mermaid
flowchart TD
    Web["Next.js Frontend (apps/web)"] -->|"REST /api/* (Express)"| API["Express API Routes"]
    Web -->|"POST /api/chat (Bearer JWT)"| Agent["Genie Agent (State Machine + Gemini)"]
    Eval["Eval Script (scripts/eval.ts)"] -->|"POST /api/eval/token"| API
    Eval -->|"POST /api/chat (Bearer JWT)"| Agent
    Agent -->|"MCP Client (@modelcontextprotocol/client) + Bearer JWT"| MCP["Streamable HTTP /mcp"]
    ExtMCP["External MCP Clients"] -->|"Streamable HTTP /mcp (Bearer JWT)"| MCP

    subgraph Backend["apps/api (Node.js 22 + Express + TypeScript ESM)"]
        API --> Services["Shared Domain Services"]
        MCP --> Services
    end

    Agent -->|"Conversation state (agent_conversations)"| DB[("Supabase PostgreSQL")]
    Services --> DB
```

---

## Database Entity Relationship Diagram

All 13 domain tables (plus internal `schema_migrations` ledger) enforce integrity using PostgreSQL `CHECK`, `UNIQUE`, and **composite foreign keys**.

```mermaid
erDiagram
    users ||--o{ addresses : "owns"
    users ||--o| carts : "has one"
    users ||--o{ order_confirmations : "creates"
    users ||--o{ orders : "places"
    users ||--o{ agent_conversations : "has"
    users ||--o{ audit_logs : "logs"

    restaurants ||--o{ dishes : "serves (25 each)"
    restaurants ||--o{ carts : "selected in"
    restaurants ||--o{ order_confirmations : "previewed for"
    restaurants ||--o{ orders : "fulfills"

    carts ||--o| cart_constraints : "enforces"
    carts ||--o{ cart_items : "contains"
    dishes ||--o{ cart_items : "added to"

    addresses ||--o{ order_confirmations : "composite FK (address_id, user_id)"
    order_confirmations ||--o| order_confirmations : "parent composite FK (parent_confirmation_id, user_id)"
    order_confirmations ||--o| orders : "composite FK (confirmation_id, user_id)"
    order_confirmations ||--o{ agent_conversations : "confirmation & challenge composite FKs"

    orders ||--o{ order_items : "snapshots"
    orders ||--o{ order_events : "records lifecycle"
    dishes ||--o{ order_items : "ordered as"

    users {
        uuid id PK
        text email UK
        text password_hash
        text full_name
        text role
        boolean is_eval
        text diet "veg | jain | eggetarian | nonveg"
        text[] allergens "GIN indexed"
        text city
        int budget_limit
        timestamptz created_at
        timestamptz updated_at
    }

    addresses {
        uuid id PK
        uuid user_id FK
        text label
        text line1
        text city
        double lat
        double lng
        boolean is_default
        timestamptz created_at
    }

    restaurants {
        text id PK "R001..R120"
        text name
        text city
        text cuisine
        text description "raw, fenced for LLM"
        double lat
        double lng
        numeric rating
        text open_hours
        boolean is_open
        smallint price_band "1..4"
    }

    dishes {
        text id PK "D0001..D3000"
        text restaurant_id FK
        text name "duplicates allowed"
        text veg_type "veg | egg | nonveg"
        boolean jain_friendly
        smallint spice_level "0..5"
        text[] allergens "GIN indexed"
        int price "INR integer"
        int prep_minutes
        numeric rating
    }

    carts {
        uuid id PK
        uuid user_id UK
        text restaurant_id FK
        timestamptz updated_at
    }

    cart_constraints {
        uuid cart_id PK
        text[] extra_excluded_allergens "GIN indexed"
        int max_total "order-level cap"
        int max_eta_minutes
        text diet_override "stricter-only"
        timestamptz updated_at
    }

    cart_items {
        uuid id PK
        uuid cart_id FK
        text dish_id FK
        int quantity "1..50"
        timestamptz created_at
        timestamptz updated_at
    }

    order_confirmations {
        uuid id PK
        uuid user_id FK
        uuid address_id FK
        text restaurant_id FK
        jsonb address_snapshot
        jsonb cart_snapshot
        text cart_hash
        int subtotal
        int delivery_fee
        int tax
        int total
        int eta_minutes
        boolean requires_high_value_confirm
        text confirmation_stage "STANDARD | HIGH_VALUE_CHALLENGE | HIGH_VALUE_FINAL"
        text status "READY | AWAITING_HIGH_VALUE_CONFIRM | SUPERSEDED | USED | EXPIRED"
        uuid parent_confirmation_id FK
        uuid high_value_challenge_id UK
        timestamptz high_value_challenge_expires_at
        timestamptz high_value_confirmed_at
        text[] warnings
        timestamptz expires_at
        timestamptz used_at
        timestamptz created_at
    }

    orders {
        text id PK
        uuid user_id FK
        text restaurant_id FK
        jsonb address_snapshot
        text status "PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED"
        int subtotal
        int delivery_fee
        int tax
        int total
        int eta_minutes
        uuid confirmation_id UK
        timestamptz created_at
        timestamptz updated_at
    }

    order_items {
        uuid id PK
        text order_id FK
        text dish_id FK
        text dish_name
        int unit_price
        int quantity
    }

    order_events {
        uuid id PK
        text order_id FK
        text status
        text note
        timestamptz created_at
    }

    agent_conversations {
        uuid id PK
        uuid user_id FK
        text state "IDLE | AWAITING_HIGH_VALUE_CONFIRM | AWAITING_ORDER_CONFIRM"
        uuid pending_confirmation_id FK
        uuid pending_challenge_id FK
        int pending_total
        text pending_cart_hash
        timestamptz prompted_at
        timestamptz created_at
        timestamptz updated_at
    }

    audit_logs {
        uuid id PK
        uuid user_id FK
        text source "rest | mcp | agent | eval | system"
        text action
        jsonb metadata
        timestamptz created_at
    }
```

See [docs/DATABASE.md](./docs/DATABASE.md) for table explanations, migration workflow, seeding, and validation commands.

---

## Milestone 2: Shared Domain Services & REST API

All business rules live inside reusable service modules in `apps/api/src/services/`. Express route handlers only validate inputs with Zod, derive `req.user` from verified authentication, call a service, and serialize JSON responses.

### Service Modules
- **`authService.ts`** — `bcrypt` password hashing, JWT signing/verification, user profile CRUD, address CRUD with ownership enforcement, sanitized audit logging.
- **`evalTokenService.ts`** — implements `POST /api/eval/token` (fresh isolated `is_eval = true` user + deterministic city default address + `{ token }` HTTP 200).
- **`etaService.ts`** — distance-based travel time and dish/cart ETA using `packages/shared/src/eta.ts`.
- **`guardrailService.ts`** — diet strictness lattice (`nonveg < eggetarian < veg < jain`), additive allergen union, `max_price` vs order-level `max_total`, `max_eta_minutes`, closed-restaurant & city-mismatch checks, and untrusted restaurant description fencing.
- **`catalogService.ts`** — parameterized restaurant/menu queries with dish-level ETA filtering; `restaurants.description` never influences search filtering or ranking.
- **`cartService.ts`** — transactional cart mutations (`increment`, `set`, `remove`, `clear`), single-restaurant rule, persisted `cart_constraints`, non-weakening enforcement, and full revalidation on every mutation.
- **`confirmationService.ts`** — canonical cart snapshot + SHA-256 `cart_hash`, expiring user-bound single-use confirmations, atomic `FOR UPDATE` + conditional `UPDATE` replay protection, and two-stage ₹2,000+ challenge (`HIGH_VALUE_CHALLENGE` → `SUPERSEDED` → `HIGH_VALUE_FINAL`).
- **`lifecycleService.ts`** — exact lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` plus `CANCELLED` from `PLACED`/`ACCEPTED`), timestamp-driven restart-safe reconciliation (default `10s / 25s / 45s / 70s`), and pure testable schedule helpers.
- **`orderService.ts`** — transactional façade for `previewOrder`, `confirmHighValueOrder`, `placeOrder`, `listOrders`, `trackOrder`, `cancelOrder`, and guarded `advanceOrderForTest`.

### Authentication Flow
1. `POST /api/auth/register` or `POST /api/auth/login` verifies credentials and signs a JWT (`sub`, `email`, `role`, `is_eval`).
2. Protected REST routes accept either `Authorization: Bearer <token>` or the `HttpOnly` `twiggy_token` cookie.
3. `POST /api/eval/token` creates a fresh user per call and returns a Bearer JWT usable by both REST and future `/mcp` requests.
4. `user_id` is never read from untrusted request bodies.

### Budget Constraint Distinction
- **Dish-level `max_price`:** filters individual dish price (`dish.price <= max_price`).
- **Cart order-level `cart_constraints.max_total`:** HARD block on cart mutations & order preview (`subtotal + delivery_fee + tax <= max_total`).
- **Profile `users.budget_limit`:** emits a `BUDGET_WARNING` in cart & preview warnings without blocking the separate ₹2,000+ high-value challenge flow during evaluation.

---

## Milestone 3: Remote Streamable HTTP MCP Server (`/mcp`)

### Packages & Transport
- `@modelcontextprotocol/server` (`McpServer`, `OAuthError`, `OAuthErrorCode`)
- `@modelcontextprotocol/express` (`createMcpExpressApp`, `requireBearerAuth`)
- `@modelcontextprotocol/node` (`NodeStreamableHTTPServerTransport`)
- `@modelcontextprotocol/client` (`Client`, `StreamableHTTPClientTransport` — integration tests & upcoming Genie client)

### Request & Auth Lifecycle
1. Client sends `POST /mcp`, `GET /mcp`, or `DELETE /mcp` with `Authorization: Bearer <JWT>`.
2. `requireBearerAuth` delegates token verification to `authService.verifyAuthToken()` and rejects missing, malformed, invalid, or expired JWTs with HTTP `401` and `WWW-Authenticate: Bearer`.
3. Verified user identity is attached to `req.auth.extra.user`. No global mutable `currentUserId` exists anywhere.
4. `POST /mcp` creates a fresh `McpServer` bound strictly to that request's user plus a stateless `NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`, connects them, handles the request, and closes both when the HTTP response closes.
5. `GET /mcp` and `DELETE /mcp` require Bearer authentication and return `405 Method Not Allowed` with JSON-RPC error `-32000` (stateless Streamable HTTP mode).

### Exact Eight Tools & Error Handling
- `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
- Every tool validates inputs with Zod v4 `z.object(...)`, derives `user.id` strictly from the verified JWT closure, delegates directly to shared domain services (`source: 'mcp'`), wraps restaurant descriptions in `<untrusted_restaurant_info>...</untrusted_restaurant_info>` with a trust notice, and returns machine-readable `{ isError: true, content: [{ type: 'text', text: '{"error":{"code":"...","message":"..."}}' }] }` on domain/validation failures without leaking credentials or stack traces.

---

## Milestone 4: Gemini-Powered Genie Agent

### Core Boundary
`Genie Agent (apps/api/src/agent/*)` → `@modelcontextprotocol/client` (`StreamableHTTPClientTransport`) → `POST /mcp` (user Bearer JWT) → Shared Domain Services → Supabase PostgreSQL.

Automated static tests guarantee zero direct imports of `catalogService`, `cartService`, `guardrailService`, `confirmationService`, or `orderService` anywhere in `apps/api/src/agent/`.

### Modules
- **`mcpClient.ts`** — Connects to `/mcp`, calls `client.listTools()`, dynamically converts MCP JSON schemas into Gemini `FunctionT` declarations (allow-listed to the exact 8 tools), executes `client.callTool()`, and always closes cleanly.
- **`geminiClient.ts`** — `@google/genai@3.12.0` Interactions API adapter (`stream: true`, `store: false`, bounded 429/503 retries, `AbortSignal.timeout`, token usage capture, honest configurable cost estimator returning `null` when pricing env vars are unset).
- **`constraintExtractor.ts`** — Deterministic extraction & persistence of diets, allergens, dish `max_price`, order `max_total`, ETA, and spice preferences; merges additively across multi-turn follow-ups without weakening profile restrictions.
- **`confirmationParser.ts`** — Deterministic approval parser separating `AFFIRMATIVE`, `HIGH_VALUE_AFFIRMATIVE`, `NEGATIVE`, `AMBIGUOUS`, and `OTHER`.
- **`conversationStore.ts`** — Persists multi-turn state and bounded history (`MAX_HISTORY_MESSAGES = 24`) in `agent_conversations` + `agent_messages` (`002_agent_messages.sql`) with strict user isolation and expiry.
- **`genieAgent.ts`** — Serializes concurrent messages per conversation, runs the bounded tool loop (`MAX_TOOL_ITERATIONS = 8`), enforces same-turn and high-value confirmation gates in TypeScript, and emits structured SSE events.
- **`chatRoutes.ts`** — `POST /api/chat` (SSE streaming + JSON mode) and `/api/conversations` CRUD.

---

## Milestone 5: Next.js Frontend (`apps/web`)

- **Framework:** Next.js 16 App Router (Turbopack), React 19, TypeScript, Tailwind CSS v4.
- **Presentation-level menu grouping (`apps/web/src/lib/menu-grouping.ts`):** Groups repeated `(restaurant_id, name)` dishes under one heading as selectable variant pills (or collapses truly identical entries — 2 across the 3,000-dish dataset: `R031` and `R092`) while preserving every original `dish_id` and keeping all 3,000 database records and backend APIs untouched.
- **Two-stage confirmation UX:** The cart panel CTA is strictly **`Review Order →`**, opening `OrderReceiptModal` which enforces Stage 1 (`AWAITING_HIGH_VALUE_CONFIRM`) → Stage 2 (`READY` → separate `Confirm & Place Order` click) for orders over ₹2,000.
- **Client security boundary:** No backend secrets or `GEMINI_API_KEY` ever enter browser bundles; SSE streams never emit JWTs.

---

## Security Architecture Summary

| Threat / Control | Enforcement Layer |
| --- | --- |
| Missing / invalid / expired JWT | `requireAuth` (REST) & `requireBearerAuth` (`/mcp`, HTTP `401` + `WWW-Authenticate: Bearer`) |
| Cross-user cart / address / order / challenge access | JWT-derived `user_id`, service ownership checks, **composite foreign keys** in PostgreSQL |
| Concurrent multi-user MCP leakage | Stateless per-request `McpServer` + `NodeStreamableHTTPServerTransport` (zero global state) |
| Diet (`veg`, `jain`, `eggetarian`, `nonveg`) & allergen traps | Shared `guardrailService` lattice + additive allergen union (cannot be weakened by cart/LLM) |
| Closed restaurants & city mismatches | Authoritative `is_open` & city checks on cart mutations, preview, and placement |
| Confirmation replay / tampering / expiry | Canonical SHA-256 `cart_hash`, 5-min TTL, transactional `FOR UPDATE` single-use consumption |
| Orders > ₹2,000 | Server-side expiring `HIGH_VALUE_CHALLENGE` → separate `HIGH_VALUE_FINAL` confirmation |
| Same-turn / ambiguous Genie placement | Server-side `agent_conversations` state machine + deterministic `confirmationParser.ts` |
| Restaurant description prompt injections (all 8) | Data fenced in `<untrusted_restaurant_info>`, ignored by search/ranking, backend enforces safety |

---

## Deployed Production Architecture (100% Free Tier)

- **GitHub:** https://github.com/raunak6531/twiggy-genie
- **Frontend (Vercel Hobby):** https://twiggy-genie-rouge.vercel.app
- **Backend + `/mcp` (Render Free):** https://twiggy-genie-api-c3s2.onrender.com

```mermaid
flowchart LR
    Browser["User Browser"] -->|HTTPS| Vercel["Vercel Hobby (apps/web Next.js 16)"]
    Vercel -->|"REST + SSE (/api/*) + Bearer JWT"| Render["Render Free (apps/api Express + /mcp)"]
    ExtClient["External MCP Clients / Evaluators"] -->|"Streamable HTTP HTTPS (/mcp)"| Render
    Render -->|"Interactions API (HTTPS)"| Gemini["Google AI Studio Free Tier (gemini-3.5-flash-lite)"]
    Render -->|"SSL Pooled SQL (15s timeout, keepAlive)"| Supabase["Supabase Free PostgreSQL (13 tables + ledger)"]
```

### Production Hardening Implemented & Deployed
1. **`apps/api/src/routes/authRoutes.ts`:** Production auth cookies use `SameSite=None; Secure; HttpOnly` (matching `clearCookie`) for cross-site Vercel ↔ Render auth alongside `Authorization: Bearer`.
2. **`apps/api/src/app.ts`:** `app.set('trust proxy', 1)` enabled for Render's reverse proxy headers.
3. **`apps/api/src/config/env.ts`:** `MCP_SERVER_URL` derives `http://127.0.0.1:${PORT}/mcp` dynamically from runtime `PORT` when unset.
4. **`apps/api/src/db/pool.ts` & `authService.ts`:** `connectionTimeoutMillis: 15_000`, `keepAlive: true`, and read-only transient retry (`queryReadWithRetry`) on `/mcp` JWT user lookup.
5. **Stage B confirmation hardening (`9b472a1`):** `cartService.mutateCart()` atomically marks `READY` / `AWAITING_HIGH_VALUE_CONFIRM` rows as `SUPERSEDED` inside the cart transaction on every successful mutation (closing A→B→A cart-restore reuse), and `confirmationService.ts` enforces canonical `carts → order_confirmations` lock ordering.
6. **Render config (`render.yaml`, `plan: free`):** Root `.`, Build `npm ci --include=dev && npm run build -w @twiggy/shared && npm run build -w @twiggy/api && npm prune --omit=dev`, Start `node apps/api/dist/index.js`, Health Check `/health`, `ENABLE_LIFECYCLE_ADVANCE_ENDPOINT="false"`, `EVAL_TOKEN_ENABLED="true"`, `LIFECYCLE_AUTO_ADVANCE="true"` (`10/25/45/70s`), `GEMINI_MODEL=gemini-3.5-flash-lite`.
7. **Vercel config:** Root Directory `apps/web`, Framework `Next.js`, build-time `NEXT_PUBLIC_API_URL=https://twiggy-genie-api-c3s2.onrender.com`.

### Free-Tier Hosting Notes
- **Render Free:** Spins down after 15 minutes idle (30–60s cold start; frontend handles safely via `GET /health` retries showing `Waking up Twiggy...` without blindly retrying mutations).
- **Supabase Free:** Pauses after 7 days of inactivity; holds 100% of persistent state.
- **Google AI Studio Free Tier:** Subject to RPM/RPD quotas; `gemini-3.5-flash-lite` is deployed on Render for reliability (`gemini-3.8-flash` local default saw intermittent `503` spikes).
