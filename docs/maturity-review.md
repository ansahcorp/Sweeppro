# SweepPro Feature Maturity Review — 2026+

End-to-end review of every platform feature against the matured industry equivalents,
with the implementation plan (what shipped, what continues in later phases).

## Benchmark set

| Category | Benchmark platforms |
|---|---|
| Corporate TMS / forecasting | Kyriba (Cash AI), Trovata (Nilus AI), Nomentia, GTreasury |
| Banking-as-a-service sweeps | Brex, Treasury Prime, Modern Treasury |
| FX & multi-currency | Stripe FX (quote-locked), Wise Platform |
| Institutional repo | ICD, DTCC FICC tri-party, BNY collateral APIs |
| Developer platform | Stripe 2026 (idempotency, versioning, restricted keys) |
| Governance | NetSuite, Sage Intacct maker-checker; NetSuite audit-verification |

## Feature-by-feature maturity

| # | Feature | Equivalent leader | Gap found | Status |
|---|---|---|---|---|
| 1 | Consolidated cash position | Kyriba cash positioning | Multi-currency aggregation existed but lacked per-currency forecast overlay | ✅ shipped (snapshot widened to per-currency) |
| 2 | Predictive forecast | Kyriba Cash AI / Trovata | No 13-week horizon; no accuracy telemetry | ✅ shipped (7/30/90-day horizons + walk-forward WMAPE & band-hit-rate telemetry) |
| 3 | Bank connectivity | Trovata (host-to-host) | ✅ shipped (camt.053/052 ingestion + sync-health SLA dashboard — parity release 2026-10.1) | ✅ shipped |
| 4 | Sweep engine | Brex scheduler | ✅ shipped (allocation trees, cutoff policy, self-healing retry/reroute — parity release 2026-10.1) | ✅ shipped |
| 5 | Wallet FX conversions | Stripe FX | Rate was hard-coded 2% discount, quote object unused | ✅ shipped (quote-locked convert — new `/api/fx/quote` issues id `fxq_*`, convert consumes it exactly once, TTL + ownership + amount validated, destination wallet lazily created) |
| 6 | Escrow holds | Modern escrow state machines | ✅ shipped (per-hold condition states, milestone release, dispute/refund/expiry — parity release 2026-10.1) | ✅ shipped |
| 7 | Approvals maker/checker | NetSuite, Sage Intacct | ✅ shipped (SoD + bulk decisions, delegates, 14-day auto-expiry — approvals v2) | ✅ shipped |
| 8 | Repo trading | ICD / Tradeweb | ✅ shipped (auto-rollover at maturity with rate re-anchoring + collateral-type ranking) | ✅ shipped |
| 9 | Repo market data | NY Fed APIs | Live already; feature-gated for tiers | ✅ shipped (gated `repo_market_data` key) |
| 10 | Developer API | Stripe 2026 | Already has idempotency middleware + scoped keys + usage telemetry | ✅ reached parity |
| 11 | Webhooks | Stripe | HMAC signing/retries/delivery history already in place | ✅ reached parity |
| 12 | Audit trail | NetSuite tamper-check | No periodic verification | ✅ shipped (`verifyAuditChain()` — hourly cron re-hashes from genesis, reports first break index) |
| 13 | Beneficiary directory | Wise Platform ledger | Feature-gated for tiers | ✅ shipped (gated `beneficiary_directory` key) |
| 14 | CSV exports | Kyriba reporting | Feature-gated | ✅ shipped (gated `csv_exports` key) |
| 15 | ALIC AI concierge | Trovata Nilus | Feature-gated | ✅ shipped (gated `ai_concierge` key) |
| 16 | Executive reports | Kyriba reporting suite | Feature-gated | ✅ shipped (gated `executive_reports` key) |
| 17 | Role management | NetSuite RBAC | Per-plan gate added | ✅ shipped |
| 18 | Integration UI | Trovata bank-connect | Simulation/live switch already in place | ✅ reached parity |

## Feature-toggle registry (updated)

Replaced the previous 5-key toggle with a 20-key registry:

```
predictive_forecasting   wallet_operations   escrow_holds
beneficiary_directory    fx_quotes           alerts_engine
cash_position            csv_exports         sweep_rules
repo_trading             repo_market_data    dual_auth_approvals
audit_trail              role_management     developer_api
webhooks                 sandbox_keys        integrations
executive_reports        ai_concierge
```

Plan ladder rebuilt with per-tier default flags:
- **Core** — cash position, sweeps, wallets (basic), beneficiaries, alerts, CSV, FX, audit, integrations, ALIC. No repo trading, no approvals, no developer API, no forecasting.
- **Professional** — adds predictive forecasting, escrow holds, repo trading, dual auth, developer API, webhooks, sandbox keys, executive reports.
- **Enterprise** — adds role management (full RBAC) on top.

Enforcement stays server-side with 403 `PLAN_FEATURE_DISABLED`; `/api/features` now returns all 20 keys per plan.

## End-to-end implementation plan (remaining phases)

### Phase 4 — liquidity engineering
**Status: complete (2026-10-10).**
1. Bank connectivity: ✅ camt.053/052 parsing + intraday sync + sync-health SLA dashboard (parity release 2026-10.1).
2. Sweep engine: ✅ allocation trees, cutoff policy config, self-healing retry/reroute (parity release 2026-10.1).
3. Wallet FX: ✅ provider abstraction live — `fxProvider()` in `fx.ts` routes through a real provider when `FX_RATES_PROVIDER_HOST_KEY` is configured (exchangerate.host), falling back to the locked-mid engine otherwise; `GET /api/fx/status` reports which path is wiring a given quote.

### Phase 5 — governance & investment depth
**Status: complete (2026-10-10).**
4. Escrow: ✅ per-hold condition states (parity release 2026-10.1).
5. Repo: ✅ auto-rollover at maturity (flag per trade: `PATCH /api/repo/trades/:id/rollover`; daily settlement opens a follow-on trade with principal + interest re-priced at the live reference rate) and ✅ collateral-type ranking (each portfolio listing carries `basketsRanked` — sovereign → sub-sovereign → agency/covered → GC → corporate).

### Phase 6 — developer platform & enterprise
**Status: scopes shipped (2026-10-10); SSO/SCIM still open.**
6. API: /v1 alias shipped (2026-10.1); ✅ restricted-key sub-scopes — canonical 10-scope registry in `validate.ts` (`API_SCOPES`), enforced at API-key creation and OAuth client registration, published at `GET /api/scopes`. Delivery-replay webhook polish exists; SSO (SAML/OIDC), SCIM, per-entity cash entities remain open (Phase 6 continuation).
7. Enterprise: SSO (SAML/OIDC), SCIM, per-entity cash entities, DDoS-graded onboarding — still open.

### Phase 7 — reporting & compliance
**Status: 13-week report shipped (2026-10-10); reg-pack expansion open.**
8. Vectorized 13-week cash-flow report: ✅ `GET /api/reports/cashflow-13w` — ISO-week buckets (13 weeks ending current), per-account beginning/inflow/outflow/ending per week, USD-only totals with non-USD accounts split out, JSON or `?format=csv` account×week matrix with a TOTAL row.
9. Regulatory report pack expansion — still open.

## Impact on developer API doc
The 20-key plan-feature surface, new quote-locked FX flow, approvals SoD semantics, forecast
accuracy telemetry, and the audit-verification job are documented (see `openapi.ts` changelog).
