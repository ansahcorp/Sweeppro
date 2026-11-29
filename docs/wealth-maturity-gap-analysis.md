# SweepPro vs Wealth-Management Platforms — Maturity Gap Analysis (2026-10-15)

Companion to [maturity-review.md](maturity-review.md) (corporate-TMS benchmarks: Kyriba/FIS) and
[maturity-gap-analysis.md](maturity-gap-analysis.md). This pass scores SweepPro against the
**wealth-management reference set** the analysis was scoped to: Orion Advisor, Addepar/Altoo/Eton
(private-wealth), Wealthbox/Redtail (advisor workflow CRM), and Empower/Monarch/Kubera (client
engagement). Evidence per category came from researched vendor documentation (2026); SweepPro claims
were verified by walking all 49 live pages e2e on 2026-10-15 (log:
[research-notes/e2e-sweep-log.md](../research-notes/e2e-sweep-log.md)) and by the API suite
(37 files / 413 tests green post-fixes).

## How SweepPro currently maps

**Where SweepPro is genuinely strong for its class (verified):** overnight cash sweep automation
(threshold/target-band/hybrid triggers, allocation trees, cutoffs, self-healing reroute) — no
wealth benchmark even offers this; repo trading with auto-rollover and hash-chained ledger;
multi-currency wallets with quote-locked FX + escrow state machine; SoD approvals; hash-chained
audit with hourly tamper verification; developer platform (10-scope keys, OAuth PKCE, signed
webhooks + replay, OpenAPI ratchet); SSO/SCIM; executive-report engine with live letterhead +
branding uploads + editable legal CMS (shipped this pass); alert rules and reconciliation
exception workflow; 13-week cash flow forecast with accuracy telemetry.

**Where the wealth-management set is materially ahead** — 14 scored gaps across the four scopes.

## Lens 1 — Core portfolio & wealth features

| # | Capability | Best-in-class (benchmark) | SweepPro today | Gap | Benchmarks |
|---|---|---|---|---|---|
| W1 | Rebalancing + trade execution | Orion Advisor Trading: advisor-directed trading under firm permissions, model inheritance, tax-smart transitions (TLH, wash-sale, gains budget) | Sweep engine moves cash; no portfolio rebalancing/trade order engine on holdings | **Large** | Orion |
| W2 | Performance measurement & attribution | Orion GIPS composite data exports; time-weighted returns, sector/security attribution | Target APY / risk map only; no realized TWR/IRR series per portfolio or holding | **Large** | Orion |
| W3 | Multi-custodial investment consolidation | Addepar: hundreds of custodian feeds, public+private unified book | Bank aggregation (Plaid/SaltEdge/Mono) + camt; no custodian/brokerage feeds for securities | **Large** | Addepar |
| W4 | Household/entity look-through ownership | Addepar nested entities w/ look-through %, Altoo ownership maps | Single org per user; no entity trees/consolidated net worth across branches | **Large** | Addepar/Altoo |
| W5 | Alternatives accounting (PE/RE/CA): commitments→calls→NAV→TVPI/RVPI | Addepar document extraction + fund benchmarks; Altoo/AtlasFive fund accounting | Absent (repo books only) | **Large** | Addepar/Eton |
| W6 | Liquidity & commitments modeling | Addepar Navigator call/distribution forecasts, bull/bear/pacing scenarios | 13-week cash-flow + forecast accuracy telemetry; no commitments/pacing engine | **Medium** | Addepar |
| W7 | Billing/fee engine depth | Orion billing: forecast→final bills, schedule search, corrections/adjustments, run comparison | Per-sweep fee % + plan feature gating; no invoice lifecycle/adjustments | **Medium** | Orion |
| W8 | Stress testing library | Orion Risk Intelligence scenarios + risk questionnaires | Insight scenarios + forecast bands exist; no structured stress library/risk profiling | **Medium** | Orion |
| W9 | Client goals & planning | Empower retirement planner w/ life events; Monarch goals funding progress | No goals engine wired to accounts | **Medium** | Empower/Monarch |
| W10 | Fee analyzer | Empower fee analyzer across accounts | Exceptions: management/exit fee fields exist per portfolio; no client-facing fee analyzer | **Small** | Empower |

## Lens 2 — Client & advisor UX journeys

| # | Capability | Best-in-class | SweepPro today | Gap | Benchmarks |
|---|---|---|---|---|---|
| W11 | Advisor workflow: pipelines, tasks, email/SMS sync, meeting notes | Wealthbox drag-and-drop workflows w/ conditional branches + inline editing; Redtail Speak compliant SMS | Encrypted team chat + approvals only; zero task/pipeline/email-sync layer | **Large** | Wealthbox/Redtail |
| W12 | Document vault | Altoo asset-linked docs; AtlasFive vault (deeds/wills/statements); versioning/permissions | No document storage/vault at all — only generated PDFs | **Large** | Altoo/Eton |
| W13 | Browser push + mobile app | Monarch/Origin push alerts; Empower mobile depth | In-app bell + email; no service-worker/VAPID push, no mobile app/PWA | **Medium** | Empower/Monarch |
| W14 | Persona-grade sharing + white-label | Altoo "property adviser sees only real estate"; Addepar per-portal branding + Q4 2025 team-level email branding | Team roles but not object-level visibility; branding is platform-global (admin-uploaded logo/favicon now, not per-team) | **Medium** | Altoo/Addepar |
| W15 | Configurable fields/saved views | Wealthbox custom fields/objects/record lists | Fixed schemas per table; filters only | **Small** | Wealthbox |
| W16 | Accessibility | Industry-wide unverified; treat as diligence item | No WCAG audit evidence | **Small (verify)** | all |

## Lens 3 — Operations: billing, docs, compliance

| # | Capability | Best-in-class | SweepPro today | Gap | Benchmarks |
|---|---|---|---|---|---|
| W17 | Regulatory pack | Orion ADV data workflows; FIS reg reporting | 13-week vector + plan-gated report kit; no ADV-style extracts, tax statements, LCR-style stress artefacts | **Medium** | Orion/FIS |
| W18 | Data retention & DSAR ops | Privacy-center-grade DSAR workflows | Retention-config surface + audit retention; no self-serve DSAR queue | **Small** | Empower |
| W19 | Security assurance posture | Addepar SOC 2 Type II + white-paper; Altoo crypto/HSM writeups | Claims on /legal/security "in progress"; no trust-center artefacts in-product | **Small (process)** | Addepar/Altoo |

*(W19 overlaps governance work already planned elsewhere; tracked here for completeness.)*

## Lens 4 — Platform: integrations, API, extensibility

SweepPro's developer platform is **already a differentiator at or above the reference set** in
contract hygiene: verified OpenAPI ratchet (no undocumented routes), canonical 10-scope registry,
OAuth PKCE, HMAC webhooks with replay protection, idempotency middleware. Remaining shortfalls:

| # | Capability | Best-in-class | SweepPro today | Gap | Benchmarks |
|---|---|---|---|---|---|
| W20 | Bulk BI/data-warehouse export | Addepar saved-views API (JSON/CSV/TSV/XLSX, async big exports); Power BI feeds | CSV only on settlements/reports; no object-level async bulk export | **Medium** | Addepar |
| W21 | AI-connect surface | Kubera/Altoo MCP endpoints for assistants | ALIC concierge in-product; no external AI/MCP integration point | **Small** | Kubera/Altoo |
| W22 | Partner integration directory | Orion 100s of integrations; Wealthbox 150+ | 10+ built-in providers; not a directory/registry model for third parties | **Small** | Orion/Wealthbox |

## Deferred from this pass (environment/operator items, not code)

1. **Transactional email down** — Maildog SMTP rejects credentials (`535 5.7.8`). All email
   delivery (password reset, notifications, report delivery) fails until valid credentials are
   re-entered in Admin → Integrations. Needs operator action; **fails closed, no data loss**.
2. **Dev-DB debris** — test-named wallet transactions/"golden" user remnants pollute demo history
   (recommend a one-off cleanup pipeline before pilot demos).
3. **Login hero headline setting** is stored in GlobalSettings but not yet applied to the login
   page (AuthLayout hardcodes the copy) — folded into P1 below.

## The four bench patterns SweepPro should adopt first

1. **Orion pattern:** turn portfolio data into an operating workflow — model inheritance → drift
   monitoring → remediation → compliance record (drives W1/W2/W8).
2. **Altoo pattern:** asset-linked documents + persona-level sharing for HNW families (drives
   W12/W14).
3. **Wealthbox pattern:** low-friction capture — inline editing, saved views, meeting context
   next to records (drives W11/W15).
4. **Addepar pattern:** complete data portability — async bulk exports with lineage (drives W20).

Phased remediation with per-phase tests is in [roadmap.md](roadmap.md).
