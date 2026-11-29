# Platform Ownership Map — MyStocks × BNY across SweepPro workflows

Companion to [mystocks-integration-plan.md](mystocks-integration-plan.md). Both inventories
were researched 2026-10 (BNY developer catalog; MyStocks partner docs — PlanDoc source). This
doc records **which platform owns which SweepPro workflow** and the tie-break rules.

## Decision rules (applied in order)

1. **Follow the asset**: the platform that holds/moves the money or instruments owns the
   workflow around it. Custodial cash at BNY → BNY rails; brokerage positions at MyStocks
   → MyStocks rails.
2. **Follow the geography**: African venue instruments (NSE, NGX, JSE, GSE, …) → MyStocks;
   US/global custody & USD wires → BNY.
3. **Capability beats ambition**: unverified features (BNY sweep-rule API, MyStocks tri-party
   repo) stay with the side that has verified routes — or in-house.
4. **Cheap approval wins the prototype**: MyStocks sandbox/KYB is fast; BNY is institutional.
   Sandbox-first integrations bias to MyStocks for phase-1 ships, with BNY as the custody
   back end later.

## Ownership verdict per workflow

| # | SweepPro workflow | Owner | Runner-up | Rationale |
|---|---|---|---|---|
| 1 | Onboarding / KYC | **MyStocks** (sub-account + KYC assertion) | Persona (existing KYC vendor stays source of truth) | MyStocks requires partner-asserted KYC per sub-account; we keep Persona/our store as the verdict source |
| 2 | Wallets: funding, deposits, withdrawals | **MyStocks** (master wallet → sub-account deposits, managed FX) | BNY Funds Transfer | Sub-account wallets match our per-user USD ledger; BNY wires remain for custody moves |
| 3 | External bank-link aggregation | **Existing providers** (Plaid / Salt Edge / Mono) + **BNY Account Validation** for US accounts | — | MyStocks has no aggregation API verified; refines the earlier "converge on MyStocks": convergence applies to wallets/invest, not external aggregation |
| 4 | Cash position / balances | **Dual ingestion**: BNY balance APIs (bank) + MyStocks wallet/portfolio endpoints (invested) | — | Two ledgers, one dashboard; owner = aggregator (in-house dataLayer) |
| 5 | Sweep-rule execution → invest surplus | **MyStocks** (150ms quote → trade with 60s quoteId) | BNY Funds Transfer into MMF/custody | Brokerage execution is the direct rail for "move cash into instrument"; BNY wins only when the target is a BNY-held money-market account |
| 6 | Sweep execution → custody target | **BNY** (Funds Transfer / Credit Transfer, cancel, track) | MyStocks deposit | When the swept cash lands in a BNY custody/money-market account |
| 7 | Portfolios: holdings, performance, history | **MyStocks** for brokerage; **BNY IAS Inquiry** for custody books | — | Same dual rule as #4 |
| 8 | Repo trading / tri-party collateral | **BNY** (Collateral Management APIs, AccessEdge; Credit/Cash/Liquidity Summary) | MyStocks BOND/FUND venue trading | MyStocks offers venue bond/fund instruments, not tri-party repo — keep repo screens on BNY/collateral APIs |
| 9 | Settlements | **Split**: MyStocks `GET /market/settlement` (venue cycles) + BNY custody reporting | — | Cycle metadata vs custody settlement are different facts |
| 10 | FX conversion | **BNY** (FX API custodial execution; Custody FX Ad-hoc/Securities; EM pre-trade approval) | MyStocks managed FX for funding conversion | Real FX risk/executions belong to custody; MyStocks FX is incidental funding conversion only |
| 11 | Price/market alerts | **MyStocks** (≤200 partner-wide) feeding our AlertRules engine | BNY iFlow (analytics context) | Engine logic stays in-house; MyStocks is the sensor for African equities |
| 12 | Market data / insights | **MyStocks** (African equities, 15-min delayed) + in-house EWMA forecast (`ai.ts`) | BNY iFlow | No verified BNY retail market-data API; forecast has no external API on either side |
| 13 | Dividends / corporate actions | **MyStocks** events for held instruments; **BNY Corporate Actions API** for custody assets | — | Follow the asset |
| 14 | Statements / report data | **MyStocks** statements domain (Phase 4) → reportDelivery | BNY (unverified reporting APIs) | Verified MyStocks routes; BNY reporting API names could not be verified |
| 15 | Real-time events | **MyStocks** webhooks (HMAC, retries) + SSE | BNY (webhook support unverified) | Only platform with a verified eventing contract |
| 16 | Admin provider status | **Both**, via each one's event/status surface | — | Health page renders both |
| 17 | Audit trail | **In-house** (hash-chained ledger ingesting both) | — | Never outsource the audit of record |

## Conflicts this settles

- **"Converge on MyStocks" is scoped**: MyStocks owns wallets/investment; external bank
  aggregation stays with Plaid/Salt Edge/Mono until MyStocks proves coverage — there is no
  verified aggregation API to converge onto.
- **Overlapping money movement**: sweep execution routes by *target*: instrument targets go
  through MyStocks trade; custody-account targets go through BNY funds transfer. The sweep
  rule executor picks the rail per rule (`rail: 'mystocks-trades' | 'bny-transfer'`).
- **FX**: MyStocks managed FX is used only when funding a sub-account (convenience, priced
  in the deposit response); any standalone FX workflow belongs to BNY.
- **Overnight depositary sweeps / MMF sweep programs** (LiquidityDirect): stay out of scope
  of APIs until BNY verifies an endpoint; execution keeps using BNY funds transfer against
  a configured target account.

## Sequencing implication

MyStocks (sandbox-first, phases 0-5 in the plan doc) is the **prototype and early-ship rail**
for wallets/invest/alerts; BNY is the **custody and institutional back end** whose APIs are
pursued on the scheduled BNY integration track (Tier-1 reporting + transfer first). No
workflow is left double-owned: where both platforms can technically deliver, the table
assigns exactly one owner and records the runner-up as fallback.
