# SweepPro Improvement Roadmap — Phased (2026-10-15)

Scoped from the sweep + two benchmark passes this week:
[wealth-maturity-gap-analysis.md](wealth-maturity-gap-analysis.md) (Orion / Addepar / Wealthbox /
Empower) and [maturity-gap-analysis.md](maturity-gap-analysis.md) (Kyriba/FIS treasury lens).
Phases are sprint-sized with a fixed test bar, per the agreed process: **every phase ships with
Vitest coverage in `apps/api/src/test` and page-route verification in the walked-preview flow.**

## P0 — Ship hygiene (complete this week)

| Item | Detail | Test |
|---|---|---|
| E2E page sweep + fixes | 49 routes walked; fixed: branding **logo/favicon upload format** (data-URI ≤512 KB, PDF-embeddability guided), **legal pages as admin text editor** (markdown CMS, safe renderer, built-in-default fallback), target-band rules risk cell default (`conservative` persisted, `—` display) | ✅ `legalDocs.test.ts` (11 tests, 413 green) + web build + live re-verify (publish→public render→revert) |
| OpenAPI contract | New legal-doc routes documented in public + admin specs so the spec ratchet stays green | ✅ specContract ratchet passes |
| Preview env | Live preview registered (Vite :5173 + API :4000), [.freebuff/run.md](../.freebuff/run.md) run doc | ✅ registered |

**Operator-blocked (not code):** re-enter valid SMTP credentials to restore transactional email
(currently `535` invalid login — fails closed); optional one-off clean of dev-DB test debris.

## P1 — Client engagement & notifications (next sprint)

Outcome: SweepPro's daily value (cash visibility, alerts) becomes proactive and reachable anywhere.

1. **Browser/web push notifications (W13)** — service worker + VAPID keys, per-user subscription
   management in Account Settings, alert-rule fanout to push alongside in-app/email.
   *Tests:* push subscription CRUD via API tests; fanout integration test with a stubbed
   web-push transport; UI route check for the Subscribe flow.
2. **Goals engine v1 (W9)** — user goals tied to accounts (target amount/date, funding progress
   bars, contribution plan), surfaced on Dashboard.
   *Tests:* goals endpoints + validation, progress math edge cases, plan gating (feature key).
3. **Login hero from branding (operator polish)** — return a minimal public branding endpoint
   (name/tagline/headline/favicon only) and wire AuthLayout to it.
   *Tests:* public endpoint exposes no sensitive fields; login page renders override.
4. **Debris cleanup pipeline** — one-off cleaner + CI guard that fails if `golden*@` test users or
   `owner negative-control` debris re-appear in the dev DB.
   *Tests:* the guard itself is a vitest case run against the shared DB in test mode.

## P2 — Workflow & documents (P1 + 1)

Outcome: advisor/ops users work Wealthbox-class fast against SweepPro's data.

1. **Task & pipeline layer (W11)** — tasks with owners/due dates/overdue alerts, onboarding and
   servicing pipelines with stage transitions, records linkable to clients/portfolios; inline
   row editing in the audit/users/tables that already exist.
   *Tests:* task+stage transition state machine (invalid transition 409s), ownership scoping,
   overdue fanout to notifications.
2. **Document vault (W12)** — R2-backed per-user folders, upload (type/size sanitized like the
   existing upload rules), versioning, asset/entity linking, permission inheritance from teams.
   *Tests:* upload matrix (type/size/owner), version chain integrity, access-scoping (one user
   cannot enumerate another's docs), webhook `document.shared` emission.
3. **Billing engine lifecycle (W7)** — periodic invoicing of management/exit fees with
   forecast→final bill runs, adjustment/credit notes, run-comparison report.
   *Tests:* forecast vs final determinism, adjustment application rules, currency rounding, CSV
   statement export.
4. **Fee analyzer (W10)** — client-facing per-account fee drag table.
   *Tests:* fee math vs portfolio managementFeePct/exitFeePct, plan gating.

## P3 — Wealth-system depth (the big bets, 2–3 sprints each)

1. **Performance & attribution service (W2)** — money/time-weighted return series from sweep +
   wallet + repo ledgers (they already capture every flow), daily NAV snapshots, per-portfolio and
   composite rollups; GIPS-style composite membership export.
   *Tests:* TWR/IRR golden cases (known flows → known result to cent), composite rollup math,
   snapshot job idempotency (re-run == first run).
2. **Entity/household trees + look-through (W4)** — nested orgs with ownership %, consolidated
   net worth, branch-level visibility rules (persona sharing from W14 lands here).
   *Tests:* cycle detection, rollup math, permission inheritance + revocation.
3. **Alternatives ledgers (W5)** — commitments/calls/distributions/valuations entities + TVPI, RVPI,
   DPI; document-extraction hook from the P3 vault.
   *Tests:* lifecycle math golden cases, unknown-call idempotency, valuation source audit trail.
4. **Rebalancing/trade engine (W1)** — first as *proposals* (drift detection against model
   allocations → recommend trades → operator approve → settle via held rails), which matches SoD
   already in place; TLH/wash-sale follow-on.
   *Tests:* drift detection math, proposal→approval→execution SoD enforcement, wash-sale window.
5. **Stress library (W8/W6)** — pacing/scenario runs over commitments + liquidity horizons,
   parameterized scenarios persisted with results.
   *Tests:* scenario determinism, persistence, permission gating.

## Standing test bar (every phase)

- API: vitest in `apps/api/src/test` — new endpoints ship with authz (401/403), validation,
  ownership, and golden-math tests; OpenAPI ratchet must stay green (no undocumented route).
- Web: `npm run build` (tsc) green; changed routes re-walked in the live preview (`register_preview`
  flow already in place) with zero console/network errors.
- Whole suite green before any phase is called complete: `npx vitest run` in `apps/api`
  (currently 37 files / 413 tests).

## Deferred / operator track

- SMTP credentials re-entry (P0, user action); verify with Admin → Global Settings → test email.
- SOC 2 trust artefacts (W19) — gather & publish (process, no code).
- WCAG audit (W16) — third-party pass vs a targeted fix list.
