# System-Analyst Maturity Review — SweepPro vs Kyriba (and a note on "ItrezsFocus")

Date: 2026-10-14 · Benchmarks verified via public vendor documentation (web-researched 2026-10-14).
This review replaces speculation with verified facts and a costed, phased remediation plan.

## On the requested benchmark "ItrezsFocus"

**No treasury or wealth-management product under any spelling of "ItrezsFocus"
(iTrezzsFocus, Itrezz Focus, TreasuryFocus, iTreasuryFocus) could be verified** in vendor
directories, product catalogs, or search indexes ([research log](../../../research-notes/itrezs-focus-lookup.md)).
The closest name-adjacent real product line is **FIS Treasury and Risk Manager (Integrity /
Quantum Editions)** — a plausible intended target given the "treasury … focus" shape of the
name, but unconfirmed. Rather than benchmark against a name that cannot even be resolved,
this review benchmarks against the strong global reference the user named —
**Kyriba** — and notes FIS as the secondary frame where relevant. If ItrezsFocus is a
regional/private product, its vendor marketing collateral would be needed to score it.

## Benchmark: Kyriba's verified capability set (public docs, 2026)

| Area | Kyriba (documented) |
|---|---|
| Cash management | Cash visibility/positioning, bank reconciliation, **bank-account governance** (structures, signatories, documentation, controls, audit trail) |
| Liquidity planning | Liquidity plans across horizons, governed modeling, scenario analysis, variance analysis |
| Forecasting | **ML-driven cash-flow forecasting** (pattern detection on real-time data), AI forecast accuracy tooling |
| Payments | Centralized payments, payment formats/ISO 20022, **AI real-time fraud detection**, configurable screening (duplicate detection, first-time payees, policy rules) |
| Financial transactions | Debt, FX, interest-rate, commodity, **investment** transactions in one book |
| Risk | FX / interest-rate / commodity exposure, hedging analytics, hedge-accounting reference |
| In-house bank | In-house banking, **cash pooling, intercompany netting** at scale |
| Accounting | Journal-entry generation, GL posting, ERP integration |
| Reporting | Treasury data & analytics; audit trails; (no single turnkey "regulatory pack" claimed publicly) |
| Connectivity | Bank/ERP/API integration layer, ISO 20022 |

FIS (secondary frame): cash positioning/forecasting, payments, FX, **debt and investment
management**, accounting, compliance/reporting — essentially the same gap set as Kyriba's.

## SweepPro's current standing (verified in this codebase, 2026-10-14)

Verified strengths (tested: 36 files / 410 tickets green; E2E walked all ~40 screens):
overnight sweep engine (threshold/banner/target/hybrid triggers, allocation trees, cutoffs,
self-healing retry), quote-locked FX, escrow state machine, repo auto-rollover +
collateral ranking, camt.053/052 ingestion, MyStocks partner rail (wallet/deposit/withdraw/
fund subscription, honest error surfacing), hash-chained audit + hourly tamper check,
SoD approvals v2, RBAC + 20-feature plan registry, OpenAPI contract ratchet, SSO
(SAML/OIDC) + SCIM routes with rotation-tested key ring, restricted-key 10-scope API,
webhook HMAC + replay protection, 13-week cash-flow report, executive report engine.

## Gap register — scored against the benchmark above

| # | Capability | Kyriba | FIS | SweepPro | Gap size |
|---|---|---|---|---|---|
| G1 | Debt/loan book (drawdowns, amortization, covenants) | ✔ | ✔ | ✗ | **Large** |
| G2 | FX exposure & hedging (net exposure, forwards/swaps, hedge accounting-lite) | ✔ | ✔ | ✗ | **Large** |
| G3 | In-house bank: entity trees, cash pooling, intercompany netting proposals | ✔ | ✔ | ✗ | **Large** |
| G4 | Payment fraud screening (dup-payee, first-time-payee, policy rules) | ✔ (AI) | ✔ | partially (SoD + approvals only) | Medium |
| G5 | ML forecast accuracy management (per-model WMAPE dashboards, champion/challenger retraining) | ✔ | ✔ | telemetry exists; no champion/challenger | Medium |
| G6 | Commodity & interest-rate derivatives book | ✔ | ✔ | ✗ | Medium (out of char. for now) |
| G7 | Regulatory reporting pack (LCR-style stress, large-exposures) | partial* | ✔ | partial (13-wk, reg vectors planned) | Medium |
| G8 | Bank-account governance (signatories, documentation, machine-readable mandates) | ✔ | ✔ | partial (account purposes, limits, health) | Small-Medium |
| G9 | Journal-entry/GL posting loop fully closed into accounting sync | ✔ | ✔ | accountingSync exists; not a full JE engine | Small-Medium |
| G10 | Treasury data & analytics (self-serve BI on treasury objects) | ✔ | ✔ | dashboards exist; no object-level BI export | Small |
| G11 | ISO 20022 end-to-end (pain/camt into payments messages) | ✔ | ✔ | camt.053/052 ingest only | Small-Medium |
| G12 | Mobile-first companion/PWA | ✔ (web) | ✔ | responsive web only | Small |

\* Kyriba's public pages do not claim a single turnkey regulatory-reporting module; scoring
is "partial" where public evidence is incomplete rather than absent.

## Phased remediation plan (each phase lands tested, mirroring the house test contract)

### Phase 1 — Debt & risk book (G1, G2 foundations) · 3–4 sprints
1. `Loans`/`Facility` model: facilities with drawdowns, amortization schedules, rate reset
   (SOFR/prime), covenant checks feeding the alert engine.
2. FX exposure ledger: per-currency net position from wallets/sweep/repo flows; forward
   booking (simple for later pricing), maturity ladder.
3. Tests: `loans.test.ts` (schedule math + covenant breach), `fxExposure.test.ts`
   (netting across legs + rate revaluation parity), contract-ratchet entries in `openapi.ts`.

### Phase 2 — In-house bank & pooling (G3) · 3 sprints
1. Entity tree (holding/subsidiary), per-entity cash position aggregation.
2. Cash-pool header structures (physical/sweep-only pools reusing sweep engine semantics);
   intercompany-loan recognition on netting day.
3. Tests: `cashEntities.test.ts`, `pooling.test.ts` (multi-entity netting + zero-drift
   reconciliation exceptions), plus parity check against existing per-user totals.

### Phase 3 — Payments fraud screening (G4) · 2 sprints
1. Screening-rule engine: duplicate-amount/duplicate-payee windows, first-payee velocity,
   policy thresholds, tempo anomalies.
2. Wire into payments + manual sweep confirmations; approved list/allow-listing.
3. Tests: `fraudRules.test.ts` (rule truth table), `fraudFlow.test.ts` (blocked payment
   lands in reconciliation queue + admin notification).

### Phase 4 — Forecast champion/challenger + BI (G5, G10) · 2 sprints
1. Track per-model (EWMA/Holt/etc.) WMAPE over rolling windows; expose "champion" model
   per entity; nightly auto-tuning of smoothing params.
2. Object-level BI export endpoint (rules/txns/positions/exceptions as typed CSV/JSON).
3. Tests: `forecastChampion.test.ts` (champion selection on synthetic drift),
   `biExport.test.ts` (schema + row counts).

### Phase 5 — Regulatory pack v1 + ISO 20022 write (G7, G11) · 2–3 sprints
1. LCR-style stress template over forecast bands; large-exposure schedule; CSV+PDF.
2. Emit camt.053-shaped statement objects from our own sweep ledger as the first
   write-side ISO 20022 artifact (payment messages later with rail work).
3. Tests: `regulatoryReports.test.ts` (golden totals), `iso20022.test.ts` (schema validation).

### Phase 6 — Mobile/PWA (G12) · 1 sprint, opportunistically
1. PWA manifest + service worker + installable layout; offline-safe dashboards read-only.
2. Test: basic Lighthouse/PWA smoke in CI; `pwHealthy` boolean in system status.

### Out of scope (deliberate, revisit on demand)
- Commodity/rates derivatives book (G6): too far from current product surface.
- A true AI fraud-detection ML layer: start with the deterministic screeners in Phase 3,
  re-evaluate once volume data exists. (Honest note: the "ItrezsFocus" benchmark could not
  be verified, so no gap was attributed to it.)

## Sequencing rationale
Phases 1–3 attack the three **Large** gaps that genuinely separate a modern TMS from
SweepPro; Phase 4–5 round out analytics/compliance depth after the operating core exists;
Phase 6 is low-cost polish. Every phase follows the same shipped-elsewhere pattern in the
codebase: engine first, tests in the same PR, then the UI surface.
