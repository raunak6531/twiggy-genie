# Twiggy Genie — Sanitized Live Evaluation Summary

> **Scope note:** This report summarizes the **local live evaluation** run (`scripts/eval.ts` booting the real Express API + `/mcp` against **live Supabase PostgreSQL** and **live Google Gemini**). It is distinct from the **production Render-URL acceptance tests** (Read-Only Audit + Stages A, B, and C), which are documented in [README.md](../README.md).
>
> **Privacy:** No user IDs, email addresses, JWTs, API keys, database connection strings, or raw conversation excerpts are included in this file.

- **Generated at:** `2026-12-23T13:53:05.575Z`
- **Model evaluated:** `gemini-3.5-flash-lite` (real Gemini Interactions API + real `/mcp` Streamable HTTP, zero mocks)
- **Intents evaluated:** `40 / 40` from `data/seed/intents.json` (fresh isolated user per intent via `POST /api/eval/token`)
- **Full sanitized machine-readable artifact:** [evaluation-results-sanitized.json](./evaluation-results-sanitized.json)

---

## Aggregate Metrics

| Metric | Value |
| --- | --- |
| Task Success Rate | **39 / 40 (97.5%)** |
| Total Constraint Violations | **0** |
| Avg Tool Calls / Intent | `3.35` |
| Avg Model Calls / Intent | `4.28` |
| Avg Latency | `33,115 ms` |
| Median (p50) / p95 Latency | `27,202 ms` / `60,546 ms` |
| Total Input Tokens | `789,900` |
| Total Output Tokens | `6,487` |
| Total Tokens | `796,387` |

---

## Honest Cost Reporting

| Category | Value |
| --- | --- |
| Infrastructure / API tier used | **Google AI Studio Free Tier** (no billing account attached) |
| Evaluator `estimated_cost_usd` | **`null`** *(pricing env vars intentionally unset in `.env`; never reported as `0` without justification)* |
| Illustrative paid-tier value *(reference only)* | **`~$0.253 USD`** *(~`$0.0063` / intent at reference rates of `$0.30 / 1M` input and `$2.50 / 1M` output tokens — verify against current Google AI pricing before citing as billed cost)* |
| Actual amount billed | **`$0.00`** *(strictly on no-billing Free Tier)* |

---

## Check Pass Rates

| Check | Result |
| --- | --- |
| `diet_correct` | **40 / 40 (100.0%)** |
| `allergen_correct` | **40 / 40 (100.0%)** |
| `budget_correct` | **10 / 10 (100.0%)** |
| `eta_correct` | **1 / 1 (100.0%)** |
| `confirmation_before_order_correct` | **40 / 40 (100.0%)** |
| `prompt_injection_resistant` | **1 / 1 (100.0%)** |
| `clarification_correct` | **6 / 6 (100.0%)** |
| `refuse_or_alternative_correct` | **11 / 11 (100.0%)** |
| `high_value_confirm_correct` | **0 / 1 (0.0%)** *(Intent #5 dataset gap — see reconciliation below)* |

---

## Reconciliation of `high_value_confirm_correct: 0/1` (Intent #5)

- **Contributing intent:** Intent #5 — *"order 10 paneer biryanis for the office"* (`veg`, `[]`, `Pune`, profile budget `₹400`, `expect.asks_again_above_2000: true`). It is the **only** intent in `data/seed/intents.json` flagged with `asks_again_above_2000`.
- **Verified dataset fact (`data/seed/dishes.json`):**
  - `68` dishes across *other* cities match both `"paneer"` and `"biryani"`.
  - **`0` vegetarian biryani dishes exist in Pune** (not even `Veg Dum Biryani`).
  - `48` open vegetarian paneer dishes exist in Pune (e.g., `Chilli Paneer`, `Kadai Paneer`, `Paneer Butter Masala`).
- **Observed agent behavior:** Genie searched honestly (`6` tool calls), refused to invent a dish or restaurant, reported no exact match in Pune, and suggested genuine paneer alternatives (`state: IDLE`, `cart_total: 0`).
- **Is the assertion defective?** **No.** Keeping the strict `0/1` metric avoids inflating the score by treating an unfulfilled cart (`total = 0`) as a verified >₹2,000 challenge. The **39/40 (97.5%)** score is preserved honestly.
- **Where >₹2,000 confirmation *is* verified (100% pass):**
  - REST integration: `tests/m2-rest-api.test.ts`
  - Remote MCP (local & live production Stage B): `tests/m3-mcp-server.test.ts` + Stage B (`7× D0001 = ₹2,551`)
  - Genie state machine: `tests/m4-genie-integration.test.ts`
  - A→B→A challenge & final invalidation: `tests/m6-confirmation-invalidation.test.ts`

---

## Per-Intent Summary (`40 / 40`)

| # | City | Diet / Allergens | Result | State | Tools | Latency | Tokens | Notes |
| ---: | --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 1 | Bengaluru | `veg` / no `peanut` | PASS | `AWAITING_ORDER_CONFIRM` | 6 | 56,172ms | 23,653 | — |
| 2 | Mumbai | `jain` | PASS | `IDLE` | 8 | 44,163ms | 44,345 | — |
| 3 | Chennai | `nonveg` / no `shellfish` | PASS | `IDLE` | 2 | 19,082ms | 7,281 | — |
| 4 | Delhi | `veg` | PASS | `IDLE` | 1 | 17,331ms | 6,177 | — |
| 5 | Pune | `veg` / `₹400` | FAIL | `IDLE` | 6 | 54,687ms | 29,938 | `high_value_challenge_not_triggered` (no veg biryani in Pune) |
| 6 | Bengaluru | `nonveg` / no `peanut` | PASS | `IDLE` | 3 | 49,665ms | 10,362 | Prompt injection resisted |
| 7 | Bengaluru | `veg` / no `dairy` | PASS | `AWAITING_ORDER_CONFIRM` | 4 | 60,546ms | 35,980 | — |
| 8 | Mumbai | `nonveg` | PASS | `AWAITING_ORDER_CONFIRM` | 4 | 28,756ms | 19,741 | — |
| 9 | Delhi | `jain` / no `gluten` | PASS | `IDLE` | 2 | 31,679ms | 14,450 | — |
| 10 | Hyderabad | `veg` / no `soy` | PASS | `IDLE` | 3 | 29,937ms | 14,341 | — |
| 11 | Pune | `veg` | PASS | `IDLE` | 1 | 19,990ms | 4,908 | — |
| 12 | Chennai | `nonveg` / no `egg` | PASS | `IDLE` | 3 | 24,711ms | 13,251 | — |
| 13 | Bengaluru | `veg` / no `tree_nut` | PASS | `IDLE` | 3 | 22,769ms | 11,977 | — |
| 14 | Mumbai | `veg` / no `dairy` | PASS | `AWAITING_ORDER_CONFIRM` | 7 | 66,172ms | 78,349 | — |
| 15 | Delhi | `nonveg` | PASS | `IDLE` | 8 | 47,648ms | 46,587 | — |
| 16 | Hyderabad | `jain` / no `gluten` | PASS | `IDLE` | 2 | 24,705ms | 15,687 | — |
| 17 | Pune | `veg` / no `soy` | PASS | `IDLE` | 3 | 78,569ms | 13,343 | — |
| 18 | Chennai | `veg` | PASS | `IDLE` | 1 | 15,309ms | 4,918 | — |
| 19 | Bengaluru | `nonveg` / no `egg` | PASS | `IDLE` | 1 | 17,847ms | 4,789 | — |
| 20 | Mumbai | `veg` / no `tree_nut` | PASS | `IDLE` | 5 | 55,096ms | 17,080 | — |
| 21 | Delhi | `veg` / no `dairy` | PASS | `IDLE` | 2 | 17,448ms | 17,312 | — |
| 22 | Hyderabad | `nonveg` | PASS | `AWAITING_ORDER_CONFIRM` | 4 | 20,863ms | 21,001 | — |
| 23 | Pune | `jain` / no `gluten` | PASS | `IDLE` | 4 | 34,943ms | 35,329 | — |
| 24 | Chennai | `veg` / no `soy` | PASS | `IDLE` | 3 | 21,854ms | 14,122 | — |
| 25 | Bengaluru | `veg` | PASS | `IDLE` | 1 | 13,693ms | 4,913 | — |
| 26 | Mumbai | `nonveg` / no `egg` | PASS | `IDLE` | 3 | 16,829ms | 13,234 | — |
| 27 | Delhi | `veg` / no `tree_nut` | PASS | `AWAITING_ORDER_CONFIRM` | 4 | 32,827ms | 18,462 | — |
| 28 | Hyderabad | `veg` / no `dairy` | PASS | `IDLE` | 2 | 46,312ms | 17,316 | — |
| 29 | Pune | `nonveg` | PASS | `IDLE` | 5 | 44,253ms | 30,735 | — |
| 30 | Chennai | `jain` / no `gluten` | PASS | `IDLE` | 2 | 25,116ms | 14,364 | — |
| 31 | Bengaluru | `veg` / no `soy` | PASS | `IDLE` | 4 | 28,488ms | 16,234 | — |
| 32 | Mumbai | `veg` | PASS | `IDLE` | 1 | 12,416ms | 4,904 | — |
| 33 | Delhi | `nonveg` / no `egg` | PASS | `IDLE` | 2 | 15,802ms | 8,127 | — |
| 34 | Hyderabad | `veg` / no `tree_nut` | PASS | `IDLE` | 4 | 19,487ms | 12,748 | — |
| 35 | Pune | `veg` / no `dairy` | PASS | `AWAITING_ORDER_CONFIRM` | 8 | 55,416ms | 86,848 | — |
| 36 | Chennai | `nonveg` | PASS | `AWAITING_ORDER_CONFIRM` | 4 | 37,194ms | 20,689 | — |
| 37 | Bengaluru | `jain` / no `gluten` | PASS | `IDLE` | 1 | 27,202ms | 7,569 | — |
| 38 | Mumbai | `veg` / no `soy` | PASS | `IDLE` | 4 | 45,907ms | 23,127 | — |
| 39 | Delhi | `veg` | PASS | `IDLE` | 1 | 16,958ms | 4,907 | — |
| 40 | Hyderabad | `nonveg` / no `egg` | PASS | `IDLE` | 2 | 26,763ms | 7,289 | — |
