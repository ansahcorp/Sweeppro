# SweepPro × MyStocks Africa — Integration Plan

Source: https://partners.mystocks.africa/partners/docs (researched 2026-10). Decisions locked
with product: **sandbox-first**, **full trading stack**, **SweepPro asserts its own KYC**,
**full asset-class menu**, **converge on MyStocks** (cover overlaps the existing bank-link
providers served, planning to retire those paths where MyStocks takes over).

---

## 1. Services SweepPro requires (determined from the product surface)

| # | SweepPro capability (code surface) | Required external service |
|---|---|---|
| 1 | Onboarding + KYC gate ([Onboarding.tsx], `user.role`/tenant) | Sub-account creation + KYC assertion |
| 2 | Wallets — USD/global ledger, deposits, withdrawals ([Wallets.tsx]) | Partner wallet funding, deposit/withdrawal, managed FX |
| 3 | Bank links / account connections ([BankLinks.tsx]) | (Converging on MyStocks: sub-accounts + funding replace aggregation rails where they cover) |
| 4 | Cash position / balances ([CashPosition.tsx], Dashboard) | Wallet + portfolio balance reporting |
| 5 | Sweep rules → execution ([SweepRules.tsx], jobs.ts) | Quote → trade execution rails (cash into tradable instruments) |
| 6 | Portfolios — holdings, performance, history ([Portfolios.tsx]) | Portfolio holdings/performance/history, investment products |
| 7 | Repo trading ([RepoTrading.tsx]) | Bond/FUND instrument coverage where listed tradable |
| 8 | Settlements + cycles ([Settlements.tsx], settlements.ts) | Settlement-cycle reporting, fill targets |
| 9 | Reconciliation ([Reconciliation.tsx]) | Entry/statement of credits/debits on wallets |
| 10 | FX conversion (Wallet convert) | Managed FX on funding; settled pricing |
| 11 | Alerts ([AlertRules.tsx], Monitor) | Price alerts, market-status, incident events |
| 12 | Insights/forecast (ai.ts EWMA engine) | Quotes/asset catalog as input to our in-house forecast |
| 13 | Dividends / asset-service events | Dividends + corporate actions event feed |
| 14 | Statements/reports (reportDelivery) | Statement/report data endpoints |
| 15 | Real-time updates (Notification pipeline, SSE) | Webhooks (HMAC-SHA256) + SSE |
| 16 | Admin provider status ([Health.tsx]/[GlobalSettings.tsx]) | Provider health incidents via events + status checks |
| 17 | Audit trail (hash-chained ledger) | Event mediation mapped into our audit chain |

## 2. MyStocks partner API — verified inventory (what research could confirm)

**Domains:** Partner credentials/OAuth; users/sub-account + per-user KYC assertion; wallets,
deposits, withdrawals with managed FX; quotes (`GET /quote/{symbol}`, 60 s single-use, fees +
sufficiency), `POST /trade` with idempotency-key, order history/cancel (`DELETE`)/amend
(`PATCH /orders/{id}`); portfolio holdings/performance/history; market data (assets catalog
STOCK/ETF/BOND/FUND with tradability flags, batch display quotes up to 50 symbols, market
status/holidays, candles/histories, profiles/news); `GET /market/settlement` (exchange
settlement cycles + live-fill target); price alerts (max 200 active/partner, above/below
thresholds); webhooks (`POST /webhooks`, HMAC-SHA256 `x-mystocks-signature`, ≥1 delivery,
8 s 2xx ack, retries: 0/5 s/30 s/5 m/30 m/2 h, delivery history + test event) and SSE
(`GET /stream` with `Last-Event-ID`).

**Auth:** Bearer key (`sk_sandbox_…` / `pk_live_…`, shown once, hashed at rest), optional
client-credentials OAuth (15-min token, must be enabled), read-only `pk_data_…` sub-keys.
Writes require `Idempotency-Key` (dedup 24 h; concurrent duplicate → 409).
**Base URLs:** prod `https://mystocks.africa/api/v1/partner`; sandbox
`https://mystocks.africa/api/sandbox/v1/partner` (virtual funds, $100 k demo master wallet,
KYC-free testing).

**Exchanges:** 12 listed — NSE, NGX, JSE, GSE, BRVM, BSE, LuSE, EGX, DSE, USE, CSE, SEM.
**Equity prices are 15-min delayed** (900 s refresh target in coverage window; EOD outside).

## 3. Mapping (SweepPro requirement → MyStocks service)

| SweepPro req | MyStocks service | Integration approach |
|---|---|---|
| 1 Onboarding/KYC | `POST /users` or `POST /auto-register` (idempotent on uid) + `POST /users/{userId}/kyc` | Trigger at SweepPro onboarding completion; assert `VERIFIED`/level from our own KYC store; map `kyc.updated` webhooks back |
| 2 Wallets/FX | `POST /users/{id}/deposit`; wallet endpoints; managed FX | Master wallet funds sub-account; record SweepPro-side ledger twice (partner + local) |
| 4 Cash position | Wallet balances + portfolio endpoints | Balance adapter feeding Dashboard/CashPosition |
| 5 Sweep execution | `GET /quote/{symbol}` → `POST /trade` | Extend sweep-rule executor: quote (60 s) → sized trade (qty or cashValue) → order tracking; idempotency-key = sweep execution id |
| 6 Portfolios | Portfolio holdings/performance/history endpoints | New investment-account connector in dataLayer alongside simulated ones |
| 7 Bond/FUND | `GET /assets` (`assetClass=BOND,FUND`, `tradable=true`) | Catalog-driven eligibility; no synthetic repo market data |
| 8 Settlements | `GET /market/settlement` | Feed exchange cycle + fill-target into settlement screens |
| 10 FX | Managed FX on deposits + FX settlement domain | Conversion metadata persisted for reports |
| 11 Alerts | `POST /price-alerts` (≤200/partner) + market status/incident events | Mirror our AlertRules to MyStocks; clientAlertId ↔ our rule id |
| 13 Dividends/CA | Dividends + corporate-actions events | Events land as transactions on portfolio view |
| 14 Statements | Statements/reporting domain (routes pre-verified) | PDF-report data source |
| 15 Real-time | Webhooks (primary) + SSE (backup/recovery) | Dedicated `/api/partner/mystocks/webhook` route; verify HMAC raw-body; persist dedup; ack <8 s |
| 16 Admin health | `incident.declared/resolved`, `market.status` | Wire into Health/provider status |
| 17 Audit | All inbound events | Emit into hash-chained audit ledger |

**Not mapped (keep in-house):** cash forecasting (our EWMA engine in `ai.ts` — no verified
forecast API), repo-market analytics (Insights tab stays with real verified sources),
bank aggregation for external non-MyStocks accounts (no verified coverage → note as the
one place "converge on MyStocks" retains a divider until they confirm coverage).

## 4. Phased execution plan

**Phase 0 — credentials + provider skeleton (sandbox)**
- Register at portal → `sk_sandbox_…` key; store via Infisical (`MYSTOCKS_*` in dev env);
  add provider entry in `providerConfig.ts`: `mystocks` with `simulated|live` mode.
- Base-client wrapper: bearer auth, `Idempotency-Key` on all writes, 24 h dedup awareness,
  retry-safe transport (mirror mailer withRetry pattern), 15-min-delay awareness for UI.

**Phase 1 — identity + wallets**
- Auto-register sub-account per SweepPro user (uid ↦ externalId persisted), KYC assertion
  endpoint + status sync; deposit/withdrawal flows with managed-FX metadata.
- Local ledger parity check job (discrepancy → admin alert, reusing dead-letter alert path).

**Phase 2 — catalog, quotes, trading**
- `GET /assets` cache per asset class incl. BOND/FUND tradability; quote→trade executor for
  sweep disbursement; order bookkeeping (pending/filled/rejected/cancelled/replaced) aligned
  to our delivery-status model; amend/cancel mapped to admin actions.

**Phase 3 — events**
- Webhook endpoint with HMAC verification, dedup (delivery ids), <8 s ack via background
  hand-off (same fire-and-forget discipline as report scheduling); SSE fallback with
  `Last-Event-ID` resumption on deploy/restart.

**Phase 4 — portfolio/settlement/alerts/reports + statements**
- Portfolio screens data switch, `GET /market/settlement` feed, price-alert mirroring
  (≤200 rule with header-room check), dividends/corporate-actions ingestion,
  statements → report-delivery pipeline.

**Phase 5 — sandbox certification → live cutover**
- Full sandbox pass; production KYB approval; rotate to `pk_live_…`; retire overlapping
  bank-link provider paths per "converge" decision; audit-trail review.

## 5. Risks / unverified items (blockers to resolve with MyStocks)

1. Complete 209-operation inventory (routes for statements, NAV/fund pricing, full wallet
   set were not retrievable) — request the full reference export.
2. Numeric rate limits — unknown; needs documented quota.
3. Money-market funds / T-bills tradability for the "full asset-class menu" — catalog
   classification verified, live offerings unconfirmed.
4. Production approval timeline + KYB prerequisites.
5. Master-wallet funding rails in production (partner collects real payments first —
   confirm our deposit-confirmation flow against their model).
