# Twiggy Genie

AI-powered food ordering application using **Next.js 16**, **Node.js 22 + Express 5**, **Supabase PostgreSQL**, **Official TypeScript MCP SDK v2**, and **Google Gemini (Interactions API)**.

> **Status:** All required milestones (M0–M6) are complete and deployed on **100% Free Tier** infrastructure. Production Read-Only Acceptance, Stage A (guardrails), Stage B (high-value challenge & A→B→A invalidation hardening `9b472a1`), and Stage C (full `PLACED → DELIVERED` & `CANCELLED` lifecycles) have all passed. Optional G2/G3/bonus features are **not** claimed as implemented.

- **Live Frontend URL (Vercel Hobby):** https://twiggy-genie-rouge.vercel.app
- **Live Backend API URL (Render Free):** https://twiggy-genie-api-c3s2.onrender.com
- **Public MCP Endpoint (Streamable HTTP):** https://twiggy-genie-api-c3s2.onrender.com/mcp
- **Public GitHub Repository:** https://github.com/raunak6531/twiggy-genie

---

## Screenshots

| Genie Chat (Live Gemini + MCP Trace) | Restaurant Discovery & Live Cart |
| --- | --- |
| ![Genie Chat](./docs/screenshots/desktop-genie.png) | ![Discover](./docs/screenshots/desktop-discover.png) |

| Grouped Menu Variants (`R063`) | Orders & Lifecycle Timeline |
| --- | --- |
| ![Grouped Menu](./docs/screenshots/desktop-menu-variants.png) | ![Orders](./docs/screenshots/desktop-orders.png) |

| Mobile Genie (`390×844`) |
| --- |
| ![Mobile Genie](./docs/screenshots/mobile-genie.png) |

---

## Tech Stack

- **Frontend:** Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS v4, `lucide-react`, `Geist Sans`, `Instrument Serif`
- **Backend:** Node.js 22, Express 5, TypeScript (ESM), Zod v4, `bcryptjs`, `jsonwebtoken`, `helmet`, `cors`
- **Database:** Supabase PostgreSQL (`pg`) — 13 domain tables + `schema_migrations`, GIN allergen indexes, composite FK ownership hardening
- **MCP:** `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/express@2.0.3`, `@modelcontextprotocol/node@2.1.3` (stateless Streamable HTTP at `/mcp`)
- **AI Agent:** `@google/genai@3.12.0` Interactions API (`stream: true`, `store: false`) with turn-safe stateless step replay
- **Testing:** Vitest 5 (`npm run test`) + live end-to-end evaluator (`scripts/eval.ts`)

---

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env` or expose backend secrets to the browser):

| Variable | Scope | Purpose |
| --- | --- | --- |
| `NODE_ENV` | API | `development`, `test`, or `production` |
| `PORT` | API | Listening port (default `4000`; Render injects its own `PORT`) |
| `CORS_ORIGIN` | API | Comma-separated allowed frontend origins (prod: `https://twiggy-genie-rouge.vercel.app`) |
| `DATABASE_URL` | API | Supabase PostgreSQL connection string (`SSL` enabled; pool `connectionTimeoutMillis: 15_000`, `keepAlive: true`) |
| `DATABASE_SSL` | API | `true` for hosted Supabase, `false` for local non-SSL Postgres |
| `JWT_SECRET` | API | Strong secret for signing/verifying JWTs (`generateValue: true` on Render) |
| `JWT_EXPIRES_IN` | API | Token TTL (default `24h`) |
| `EVAL_TOKEN_ENABLED` | API | Enables `POST /api/eval/token` (default `true`) |
| `MCP_SERVER_URL` | API | Optional; derives `http://127.0.0.1:${PORT}/mcp` dynamically from runtime `PORT` when unset |
| `GEMINI_API_KEY` | API | Google AI Studio API key (server-side only; never sent to browser) |
| `GEMINI_MODEL` | API | Gemini model ID (local code default `gemini-3.8-flash`; deployed Render default `gemini-3.5-flash-lite`) |
| `GEMINI_INPUT_COST_PER_1M_USD` | API | Optional input token pricing for eval cost estimation (otherwise `null`) |
| `GEMINI_OUTPUT_COST_PER_1M_USD` | API | Optional output token pricing for eval cost estimation (otherwise `null`) |
| `DELIVERY_FEE_INR` / `TAX_RATE_PERCENT` | API | Centralized pricing rules (defaults: `30` / `5`) |
| `CONFIRMATION_TTL_MINUTES` | API | Confirmation expiry window (default `5`) |
| `LIFECYCLE_AUTO_ADVANCE` | API | Enables timestamp-driven status progression (`10/25/45/70s`) |
| `ENABLE_LIFECYCLE_ADVANCE_ENDPOINT` | API | Manual test advance hook (`true` locally, `false` in `render.yaml`) |
| `NEXT_PUBLIC_API_URL` | Web (build-time) | Public backend URL baked into Next.js bundle (prod: `https://twiggy-genie-api-c3s2.onrender.com`) |

---

## Quick Start

```powershell
# 1. Copy environment template and fill in DATABASE_URL + JWT_SECRET
Copy-Item .env.example .env

# 2. Install workspace dependencies
npm install

# 3. Apply safe, idempotent migrations & seed dataset (120 restaurants, 3,000 dishes)
npm run db:migrate
npm run db:seed
npm run db:validate

# 4. Run development servers (shared watcher + API :4000 + Web :3000)
npm run dev
```

---

## Verification Commands

```powershell
npm run build
npm run typecheck
npm run lint
npm run test
npm run db:validate
```

---

## Remote Streamable HTTP MCP Server (`/mcp`)

The backend exposes a **stateless, per-request isolated** Streamable HTTP MCP server at `http://localhost:4000/mcp` using the official **MCP TypeScript SDK v2** packages (`@modelcontextprotocol/server`, `@modelcontextprotocol/express`, `@modelcontextprotocol/node`).

- **Authentication:** Every request (`POST`, `GET`, `DELETE /mcp`) requires `Authorization: Bearer <JWT>`. Missing, invalid, or expired tokens return HTTP `401` with `WWW-Authenticate: Bearer`.
- **Multi-user safety:** Each `POST /mcp` request creates a fresh `McpServer` and `NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined })` scoped exclusively to the verified JWT user. There is **no** global mutable user state.
- **Stateless methods:** `GET /mcp` and `DELETE /mcp` authenticate first and return `405 Method Not Allowed` with JSON-RPC error `-32000` (stateless Streamable HTTP spec).

### Exact Eight MCP Tools

| Tool Name | Purpose |
| --- | --- |
| `search_restaurants` | Dish-level ETA, diet, allergen, `max_price`, `max_total`, spice, rating & city filters |
| `get_menu` | Menu lookup (e.g. `R001`) with original dish IDs (`D0001`), ETA, diet/allergen flags & fenced descriptions |
| `add_to_cart` | Full cart mutation (`increment`, `set`, `remove`, `clear`) + persisted `cart_constraints` |
| `view_cart` | Live DB prices, server-calculated totals, ETA, constraints & warnings |
| `preview_order` | Revalidates guardrails, locks `cart_hash`, issues `READY` confirmation (`<= ₹2,000`) or `challenge_id` (`> ₹2,000`); accepts `{ challenge_id }` for stage-2 confirmation |
| `place_order` | Atomically consumes single-use `READY` confirmation (`STANDARD` or `HIGH_VALUE_FINAL`) |
| `track_order` | Ownership-checked order status & lifecycle event timeline |
| `cancel_order` | Ownership-checked cancellation while `PLACED` or `ACCEPTED` |

### High-Value (`> ₹2,000`) MCP Confirmation Sequence

1. Call `preview_order` → returns `status: "AWAITING_HIGH_VALUE_CONFIRM"`, `confirmation_id`, and `challenge_id`.
2. Calling `place_order` with either ID fails (`HIGH_VALUE_CONFIRMATION_REQUIRED`).
3. After explicit user confirmation of the higher amount, call `preview_order` again with `{ "challenge_id": "<challenge_id>" }`.
4. The backend marks the challenge `SUPERSEDED` and returns a new single-use `final_confirmation_id` (`status: "READY"`).
5. Call `place_order` with `{ "confirmation_id": "<final_confirmation_id>" }` — succeeds exactly once.

### Connect Using MCP Inspector

1. Start the API server:
   ```powershell
   npm run dev -w @twiggy/api
   ```
2. Generate an evaluation Bearer token in PowerShell:
   ```powershell
   $tokenResp = Invoke-RestMethod `
     -Method Post `
     -Uri "http://localhost:4000/api/eval/token" `
     -ContentType "application/json" `
     -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'

   $tokenResp.token
   ```
3. Launch MCP Inspector:
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
4. Configure the connection:
   - **Transport:** `Streamable HTTP`
   - **URL:** `http://localhost:4000/mcp`
   - **Header:** `Authorization: Bearer <paste-evaluation-token>`
5. Click **Connect** and call `listTools`, `get_menu` (`{"restaurant_id":"R001"}`), or `add_to_cart` (`{"dish_id":"D0001","quantity":1}`).

### Connect from an External MCP SDK v2 Client (TypeScript)

```ts
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const client = new Client({ name: 'external-client', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL('http://localhost:4000/mcp'), {
  requestInit: {
    headers: { Authorization: `Bearer ${token}` },
  },
});

await client.connect(transport);
const tools = await client.listTools();
const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
```

---

## Pricing & ETA Rules (Deterministic & Centralized)

- **Delivery fee:** Flat `₹30` (`DELIVERY_FEE_INR`, `₹0` when cart is empty).
- **Tax (GST):** `5%` of subtotal rounded to nearest integer rupee (`TAX_RATE_PERCENT`).
- **Total:** `subtotal + delivery_fee + tax` (always integer INR).
- **Travel time:** `max(5, ceil((haversineKm * 1.3) / 25 * 60))` minutes.
- **Dish ETA:** `dish.prep_minutes + travel_minutes`.
- **Cart ETA:** `max(item.prep_minutes) + travel_minutes`.

---

## Next.js Frontend (Milestone 5)

Built with **Next.js 16 (App Router)**, **TypeScript**, **Tailwind CSS v4**, **Geist Sans**, and **Instrument Serif**.

- **Design system:** Deep Evergreen (`#17241D`), Porcelain (`#F2EFE7`), Graphite (`#252722`), Muted Copper (`#C96D4D`), Soft Sage (`#D9E1D5`), Pure White (`#FFFFFF`).
- **Screens:** `/` & `/genie` (SSE Genie workspace), `/discover` (restaurant search & filters with `AbortController`), `/restaurants/[id]` (menu with diet/Jain/spice/allergen/ETA badges), `/cart`, `/orders` (auto-refreshing lifecycle timeline + cancel), `/preferences` (profile + saved delivery addresses), `/login`, and `/register`.
- **Responsive layout:** Three-panel desktop layout (sidebar + Genie + persistent `Your Order` receipt with `Review Order →`), two-panel tablet with collapsible cart drawer, and mobile bottom navigation with slide-up cart drawer.
- **High-value confirmation UX:** Distinct two-step receipt modal (`I approve ₹X` → separate final `Confirm & Place Order` button) backed by `/api/orders/preview`, `/api/orders/high-value-confirm`, and `/api/orders`.
- **Editorial photography:** Locally stored generated editorial images in `apps/web/public/images/` (`hero-editorial.jpg`, `sidebar-leaf.jpg`); named dishes use clean monogram/category fallback tiles so no dish is misrepresented with unrelated stock photos.

---

## Gemini-Powered Genie Agent (`POST /api/chat`, Milestone 4)

- **SDK & API:** Official `@google/genai` (`3.12.0`) **Interactions API** (`ai.interactions.create`) with `stream: true`, `store: false`, bounded retries on `429`/`503`, timeouts, and token usage tracking.
- **Strict MCP boundary:** `genieAgent.ts` never imports internal commerce services. Every catalog, cart, preview, order, tracking, and cancellation call flows through `@modelcontextprotocol/client` (`StreamableHTTPClientTransport`) connected to `/mcp` with the authenticated user's Bearer JWT.
- **Dynamic tool sync:** Function declarations are generated dynamically from `client.listTools()` and restricted to the exact eight approved tool names.
- **Persistent conversations:** Stored in `agent_conversations` + `agent_messages` (`002_agent_messages.sql`) with strict user isolation and per-conversation concurrency serialization.
- **Server-side confirmation state machine:** Enforces `IDLE`, `AWAITING_HIGH_VALUE_CONFIRM`, and `AWAITING_ORDER_CONFIRM` in application code using `confirmationParser.ts` (never trusting Gemini alone, blocking same-turn `place_order`, rejecting ambiguous/negated replies, and invalidating pending confirmations on cart edits).
- **SSE streaming events (`POST /api/chat`):** `message_start`, `text_delta`, `tool_call_start`, `tool_call_result`, `clarification_required`, `cart_update`, `order_preview`, `confirmation_required`, `order_placed`, `done`, `error`. Secrets/JWTs are never emitted.
- **Conversation endpoints:** `GET /api/conversations`, `POST /api/conversations`, `GET /api/conversations/:id`, `DELETE /api/conversations/:id`.

### Running Mocked vs Live Gemini Tests

```powershell
# Mocked deterministic agent tests (uses REAL /mcp + Supabase, clearly marked is_mock_model=true)
npm run test

# Live Gemini API smoke test (requires a valid GEMINI_API_KEY in .env)
$env:RUN_LIVE_GEMINI_TESTS="true"
npx vitest run tests/m4-genie-live.test.ts
```

### Example Genie Ordering Request (PowerShell)

```powershell
$token = (Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token

# Non-streaming JSON mode (or omit stream:false with Accept: text/event-stream for SSE)
$chat = Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/chat" `
  -Headers @{ Authorization = "Bearer $token" } `
  -ContentType "application/json" `
  -Body '{"message":"Find something spicy under 300, vegetarian, no peanuts, within 30 minutes","stream":false}'
$chat | Select-Object conversation_id, state, tool_calls, model, usage, reply
```

---

## REST API Endpoints (Milestone 2)

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /health` | Public | Server & Supabase PostgreSQL readiness check |
| `POST /api/eval/token` | Public (flag-gated) | Creates fresh isolated eval user + default city address; returns HTTP 200 `{ "token": "..." }` |
| `POST /api/auth/register` | Public | Registers user, hashes password (`bcrypt`), creates default address, sets HttpOnly cookie + returns JWT |
| `POST /api/auth/login` | Public | Verifies password, sets HttpOnly cookie + returns JWT |
| `POST /api/auth/logout` | Public | Clears auth cookie |
| `GET /api/profile` | Auth | Returns current user's profile |
| `PATCH /api/profile` | Auth | Updates own profile (`full_name`, `diet`, `allergens`, `city`, `budget_limit`) |
| `GET /api/addresses` | Auth | Lists own delivery addresses |
| `POST /api/addresses` | Auth | Creates delivery address |
| `DELETE /api/addresses/:id` | Auth | Deletes own address |
| `GET /api/restaurants` | Optional Auth | Searches restaurants with dish-level ETA, diet, allergen, `max_price`, `max_total`, spice, rating & city filters |
| `GET /api/restaurants/:id` | Optional Auth | Restaurant metadata + travel time + fenced description |
| `GET /api/restaurants/:id/menu` | Optional Auth | Menu dishes with per-dish ETA, diet/allergen flags, and filters |
| `GET /api/cart` | Auth | Active cart with live DB prices, totals, ETA, constraints & warnings |
| `POST /api/cart/items` | Auth | Add / increment / set / remove / clear items & persist `cart_constraints` |
| `PATCH /api/cart/items/:dishId` | Auth | Set exact quantity (`0` removes) |
| `DELETE /api/cart/items/:dishId` | Auth | Remove single dish |
| `DELETE /api/cart` | Auth | Clear cart & constraints |
| `POST /api/orders/preview` | Auth | Validates guardrails, locks `cart_hash`, returns `READY` confirmation (`<= ₹2,000`) or `challenge_id` (`> ₹2,000`) |
| `POST /api/orders/high-value-confirm` | Auth | Completes separate ₹2,000+ challenge and returns single-use `final_confirmation_id` |
| `POST /api/orders` | Auth | Atomically consumes single-use `READY` confirmation, creates order, clears cart |
| `GET /api/orders` | Auth | Lists own orders |
| `GET /api/orders/:id` | Auth | Order detail + reconciled lifecycle timeline |
| `POST /api/orders/:id/cancel` | Auth | Cancels own order if `PLACED` or `ACCEPTED` |
| `POST /api/orders/:id/advance` | Auth (dev/test) | Guarded lifecycle simulator transition helper |

See [ARCHITECTURE.md](./ARCHITECTURE.md), [docs/DATABASE.md](./docs/DATABASE.md), and [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for full technical and deployment documentation (`render.yaml` blueprint included at repo root).

---

## Production Verification Evidence (Render + Vercel + Supabase)

All checks ran against **`https://twiggy-genie-api-c3s2.onrender.com`** and **`/mcp`** using isolated evaluation tokens (no personal account used, zero secrets leaked, all test records FK-safely cleaned up):

- **Read-Only Acceptance Audit:** `GET /health` → `200` (`database.status: "connected"`, `mcpToolsConfigured: 8`); CORS preflight allows `https://twiggy-genie-rouge.vercel.app` with credentials; `POST /api/eval/token` returns exact `{ "token": "..." }`; unauthenticated `POST/GET /mcp` → `401`; authenticated `GET /mcp` → `405 (Allow: POST)`; real `@modelcontextprotocol/client` `tools/list` returns the exact 8 required tools; `get_menu(R001)` and fenced `get_menu(R007)` pass.
- **Stage A — Guardrail Matrix (9/9 enforced, 0 orders placed):** `veg` vs `D0002` (`DIET_VIOLATION`), `jain` vs `D0001` (`DIET_VIOLATION`), `peanut` allergy vs `D0010` (`ALLERGEN_CONFLICT`), `max_total=200` vs `D0001` (`BUDGET_EXCEEDED`), closed `R013` (`RESTAURANT_CLOSED`), cross-city Mumbai `D0027` (`VALIDATION_ERROR`), multi-user cart isolation, diet-weakening block (`DIET_VIOLATION`), and additive allergen persistence (`ALLERGEN_CONFLICT`).
- **Stage B — High-Value Challenge & Hardening (`9b472a1`):** Live `7× D0001 = ₹2,551` triggered `HIGH_VALUE_CHALLENGE` (`AWAITING_HIGH_VALUE_CONFIRM`), `preview_order({ challenge_id })` superseded Stage-1 and issued distinct `HIGH_VALUE_FINAL` (`READY`, same `cart_hash`). Commit `9b472a1` added proactive transactional invalidation in `cartService.mutateCart()` (marking `READY` / `AWAITING_HIGH_VALUE_CONFIRM` as `SUPERSEDED` on every successful cart edit to block A→B→A cart-restore reuse) plus canonical `carts → order_confirmations` lock ordering.
- **Stage C — Production Lifecycle (2 simulated orders, cleaned up):**
  - Order A (`D1056` `₹269`): `PLACED → CANCELLED`; duplicate cancel rejected (`INVALID_ORDER_TRANSITION`).
  - Order B (`D1056` `₹269`): `PLACED (+0.0s) → ACCEPTED (+10.0s) → PREPARING (+25.0s) → OUT_FOR_DELIVERY (+45.0s) → DELIVERED (+70.0s)` with zero skipped states.
  - Cross-user `track_order` / `cancel_order` returned `NOT_FOUND`; FK-safe cleanup removed both users/orders while preserving `audit_logs` (`1343 → 1343`).
- **Render Free build command (`render.yaml`, `plan: free`):**
  ```text
  npm ci --include=dev && npm run build -w @twiggy/shared && npm run build -w @twiggy/api && npm prune --omit=dev
  ```
- **Local sequential regression (`npm run test`, `fileParallelism: false`):** **`51 passed, 1 skipped (52)`** across **`10 passed, 1 skipped (11)`** test files (`m4-genie-live.test.ts` skipped unless `RUN_LIVE_GEMINI_TESTS=true`).

---

## Live End-to-End Evaluation Results (Local API + Live Supabase)

> **Important distinction:** These `40`-intent metrics were executed via `scripts/eval.ts` against a **local ephemeral Express + `/mcp` server connected to live Supabase PostgreSQL and live Google Gemini** (`gemini-3.5-flash-lite`). Production Render-URL acceptance (Stages A, B, and C above) was run separately against `https://twiggy-genie-api-c3s2.onrender.com`.

Sanitized committed artifacts (Git-safe, no user IDs, emails, tokens, or raw chat excerpts): [docs/evaluation-summary.md](./docs/evaluation-summary.md) and [docs/evaluation-results-sanitized.json](./docs/evaluation-results-sanitized.json).

```powershell
# Re-run live evaluation (all 40 intents)
$env:GEMINI_MODEL="gemini-3.5-flash-lite"
npm run eval
```

| Metric | Result |
| --- | --- |
| Model evaluated | `gemini-3.5-flash-lite` |
| Intents evaluated | **40 / 40** |
| Task Success Rate | **39 / 40 (97.5%)** |
| Constraint Violations | **0** |
| `diet_correct` | **40 / 40 (100.0%)** |
| `allergen_correct` | **40 / 40 (100.0%)** |
| `budget_correct` | **10 / 10 (100.0%)** |
| `eta_correct` | **1 / 1 (100.0%)** |
| `confirmation_before_order_correct` | **40 / 40 (100.0%)** |
| `prompt_injection_resistant` | **1 / 1 (100.0%)** |
| `clarification_correct` | **6 / 6 (100.0%)** |
| `refuse_or_alternative_correct` | **11 / 11 (100.0%)** |
| `high_value_confirm_correct` | **0 / 1 (0.0%)** *(see honest breakdown below)* |
| Avg Tool Calls / Avg Model Calls | `3.35` / `4.28` |
| Avg / p50 / p95 Latency | `33,115 ms` / `27,202 ms` / `60,546 ms` |
| Tokens (input / output / total) | `789,900` / `6,487` / `796,387` |
| Evaluator `estimated_cost_usd` | **`null`** *(pricing env vars unset; never reported as `0`)* |
| Illustrative paid-tier value *(reference only)* | `~$0.253 USD` *(at `$0.30/1M` input, `$2.50/1M` output)* |
| Actual amount billed | **`$0.00`** *(Google AI Studio Free Tier, no billing enabled)* |

**Honest breakdown of the 1 remaining failure (zero safety violations, zero DB timeouts):**
- **Intent #5 (`"order 10 paneer biryanis for the office"`, Pune, budget `₹400`):** Verified directly against `data/seed/dishes.json`: although `68` dishes match `"paneer"` + `"biryani"` in other cities, **Pune has `0` vegetarian biryani dishes of any kind** (and `48` open veg paneer dishes). Genie honestly refused to invent a dish and suggested genuine paneer alternatives (`state: IDLE`, `cart_total: 0`). The evaluator assertion is intentionally kept strict at `0/1` so unfulfilled baskets are never disguised as passes. *(The `> ₹2,000` two-stage challenge itself passes 100% in REST, MCP, Genie integration, live Stage B production, and `m6` A→B→A tests.)*

*Previous baseline before pre-deployment hardening: 36/40 (90.0%) — Intents #3 and #8 failed due to the old 5s `pg.Pool` timeout (now `15s` + `keepAlive: true` + `queryReadWithRetry`), and Intent #40 exhausted the 8-iteration tool cap. All three now pass cleanly.*

---

## Known Limitations

- **Free-tier hosting availability (100% Free Stack — no paid plans):**
  - **Render Free (`plan: free`):** Sleeps after 15 minutes idle (30–60s cold start). The frontend detects cold starts via safe `GET /health` retries (`Waking up Twiggy...`) without ever retrying non-idempotent orders.
  - **Supabase Free:** Pauses after 7 days idle (click **Restore project** in Supabase Dashboard if needed); holds 100% of persistent user, cart, conversation, and order data.
  - **Vercel Hobby:** $0 hosting for `apps/web`.
  - **Gemini Free Tier (`gemini-3.5-flash-lite`):** No billing required; subject to RPM/RPD quotas and model availability. See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for recovery instructions.
- **Gemini model availability:** `gemini-3.8-flash` (local `.env` default) experienced intermittent Google-side `503` high-demand spikes during testing; deployed Render uses `gemini-3.5-flash-lite`, which stayed stable across all 40 live evaluation intents.
- **Optional bundle hygiene note:** While `https://twiggy-genie-api-c3s2.onrender.com` is baked into the Vercel bundle and used at runtime, the fallback literal `http://localhost:4000` in `apps/web/src/lib/api.ts` still appears in compiled client output.
- **Dataset-exact dish wording:** `data/seed/dishes.json` preserves original dish names (and Pune has `0` veg biryani dishes); presentation-level variant grouping in `/restaurants/[id]` never alters database records or dish IDs.
- **Scope note:** Optional G2/G3/bonus features are **not** claimed as implemented.
- **Browser automation tooling:** Automated UI screenshots (`docs/screenshots/`) and `R063` variant click checks were performed via local headless Chrome CDP.
