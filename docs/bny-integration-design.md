# BNY Mellon — Integration Design (SweepPro)

Written 2026-10 as the counterpart to [mystocks-integration-plan.md](mystocks-integration-plan.md)
and [provider-ownership-map.md](provider-ownership-map.md). The provider layer is already
built and shipping in simulated mode (`bny` catalog entry + connectivity probe in
[providerConfig.ts](../apps/api/src/providerConfig.ts), all four cash & custody services in
[bnyMellon.ts](../apps/api/src/bnyMellon.ts), six routes in
[index.ts](../apps/api/src/index.ts)); this doc records the integration contracts behind it.
Catalog caveat carried from research (maintained throughout): the developer catalog renders as a JS
application, so paths below follow the published API-library names and **need BNY's
onboarding certification of exact paths + entitlements before the live plane is exercised**.

## 1. Auth model

| Aspect | Decision |
|---|---|
| Grant | **OAuth2 client-credentials** — the institutional standard for machine-to-machine treasury APIs |
| Credential planes | ONE identity for both consumption planes: the cash & custody provider (`bny` catalog id) and the tri-party repo executor (`repoBroker`) read the same `BNY_CLIENT_ID` / `BNY_CLIENT_SECRET`. One config flips both rows Live in Admin → Integrations. |
| Credential source | Infisical is the deployment-plane source (`BNY_CLIENT_ID`, `BNY_CLIENT_SECRET`, `BNY_ENV` — see [secrets-inventory.md](secrets-inventory.md)); the encrypted admin store wins at runtime where configured. Values never transit chat or git. |
| Token handling | Cached ~9 min against the documented short TTL; `bnyMellon.bnyLive()` re-authenticates transparently on expiry; a token-endpoint failure surfaces as a typed `BnyApiError` (status + provider message) — never a retried mutation. |
| Environments | `bnyLiveBase()`: sandbox `https://sandbox.apis.bnymellon.com`, production `https://api.bnymellon.com`. The env field is a two-value selector — never an interpolated host (no SSRF surface; mirrors the Plaid switch). |
| Connectivity probe | `testProviderConnection('bny')` posts client-credentials to the token endpoint; `invalid_client` = credentials rejected, `invalid_grant`/`unauthorized` on the synthetic probe code = client authenticates. |
| CI/production | Universal note: interactive login is forbidden outside local dev; machine identity (client credentials) only — consistent with the Infisical CI section of the README. |

## 2. Endpoint mappings per service

Base: `{base} = bnyLiveBase()`. Auth: `Authorization: Bearer <token>` on every call;
writes carry the api-layer idempotency key (dedup contract from the client layer, mirroring
the MyStocks discipline).

| SweepPro surface | Service | Live endpoint (cert-pending) | Implemented in |
|---|---|---|---|
| BankLinks / sweep target intake | **Account Validation Service** | `POST {base}/payment/account-validation` | `validateBnyAccount()` |
| Cash position dashboard | **Balances / current-day account balance** | `GET {base}/payment/accounts/balances/current` | `listBnyAccounts()` |
| Sweep execution → custody targets | **Funds Transfer** + status + cancel | `POST {base}/payment/funds-transfer` · `GET /payment/funds-transfer/{id}` · `POST .../{id}/cancel` | `initiateBnyTransfer()` / `getBnyTransfer()` / `cancelBnyTransfer()` |
| Wallet convert / FX conversion | **Foreign Exchange API** (quote/execute) | `POST {base}/fx/quotes` (+ deal execution at certificate) | `quoteBnyFx()` |
| Repo trading screen | **Tri-party repo** — deal instructions, positions | OAuth2 REST per repoBroker's publish contract (`api.bnymellon.com`) | `repoBroker.ts` (executor) |
| Collateral ops | **Collateral Management APIs** (AccessEdge) — tri-party account/deal/position data | Tenant-scoped at certification | planned — owns the repo/collateral workflows per the ownership map |
| Intraday liquidity | **Credit, Cash and Liquidity Summary API** | Tenant-scoped at certification | planned — feeds the intraday view |
| Custodial holdings | **IAS Inquiry** | Tenant-scoped at certification | planned — custody book |
| Custody FX / EM FX | **Custody FX Ad-hoc / Securities / Pre-Trade Approval** | Tenant-scoped at certification | planned |
| Asset servicing | **Corporate Actions API** | Tenant-scoped at certification | planned |
| Market-flow insight | **iFlow** | Analytics context only (no treasury plumbing) | reference-only |

## 3. Fallback behavior per service

Fail-closed when money or irrevocable state is involved; fail-open (last-good with a stale
flag) when the surface is read-only.

| Service | On failure (live) | Simulated fallback | Rationale |
|---|---|---|---|
| Account validation | **Fail-closed**: sweep target intake blocks on a non-`validated` result; typed error propagates as 4xx | Luhn-modeled verdicts, clearly labeled `mode: 'simulated'` | Accepting an unvalidated target would book money wrong |
| Balances | Dashboards render last-known with the stale flag instead of blocking the console | Three deterministic USD custody accounts (Operating / Sweeps / MMF) | Balances are advisory reads; inventing numbers is forbidden |
| Funds transfer | **No auto-retry** — idempotency key makes replays safe but retries stay explicit (admin action / job reschedule); a booked transfer is never double-sent | In-memory ledger: `pending` → `booked` on first status poll (modeled T+0); `cancel` pending-only (409 after) | The 24h-dedup discipline mirrors MyStocks; a broken mailer-style retry would be wrong for money movement |
| FX | Quote unavailable → routes surface the typed error; conversion workflows fall back to the internal reference-mid engine in `fx.ts` | Reference-mid with 25bp modeled spread, `rateType: 'reference-mid'`, 120 s expiry | FX quotes are perishable; only custody-held FX executes against BNY |
| Tri-party repo (executor) | Order transitions to `failed` with the provider's error message (`transition(order, 'failed', …)`) | sim-paper connection (`simulated` row in Integrations) | Executions must be visibly failed, never silently dropped |
| Market data (informational) | Not a BNY plane — repo analytics already keep the last-good snapshot flagged stale across NY Fed / OFR / BoC | Stale snapshot, no synthetic rates | Insights tab policy everywhere: real data or nothing |
| Connectivity probe | `ok: false` with latency + provider detail; mode stays `simulated` | n/a | A test failure must never flip the plane live |

## 4. Configuration & rotation

1. Keys land via Infisical first (Tier-3 in the inventory), or a user-provided private file
   — never via chat.
2. The admin console (encrypted store, AES-256-GCM with `PROVIDER_CONFIG_KEY`-derived key)
   overrides env at runtime; environments select the base via the `env` field (`sandbox` default).
3. Rotation is a planned event: new client credentials are provisioned next to the old, the
   probe is run against the new pair, then the old is revoked (no secret ever in git).

## 5. Sequencing & open items

1. **Certified paths**: BNY onboarding confirms the exact route names/versions in §2 — the
   live plane is transport-ready but gated on it (flagged in code comments).
2. **LiquidityDirect sweep-rule API**: unverified — sweep-rule CRUD stays in-house; BNY
   executes transfers against configured targets only (ownership-map decision).
3. **Webhook/eventing**: unverified for the BNY cash plane — status polling via
   `GET /payment/funds-transfer/{id}` is the contract of record until BNY authenticates an
   event model.
4. Track order: Tier-1 reporting + transfer first (already built), then collateral/intraday,
   then custody FX + IAS, with iFlow as analytics context only.
