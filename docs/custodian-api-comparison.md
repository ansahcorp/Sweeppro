# Custodian API Comparison — BNY × JPMorgan × Goldman (Treasury Sweep Use Case)

Researched 2026-10 from public developer documentation. Companion to
[bny-integration-design.md](bny-integration-design.md) and
[provider-ownership-map.md](provider-ownership-map.md). Honest baseline first: **none of the
three offers a fully self-service production platform** — all are relationship/onboarding
gated; the contest is over documentation quality, mock access, capability fit, and our
existing integration trajectory.

## Scorecard

| Criterion | BNY | JPMorgan | Goldman |
|---|---|---|---|
| Public developer docs quality | Moderate (catalog pages JS-rendered; API-library index readable) | **Strong** (payments developer portal, quick-starts, per-capability guides) | Weak (official docs blocked/unfetchable; most detail is secondary-source) |
| Mock/sandbox access | Marketplace sandbox "may include" test data — not self-service | **Best**: documented Mock environment (`api-mock.payments.jpmorgan.com`), mock creds, minutes-level signup | Reported test endpoint for TxB, but access not demonstrated |
| Auth | OAuth2 (+ client-certificate grant tokens, mTLS unverified) | OAuth2: client-secret in Mock; **signed-JWT + certificates in testing/production**; mTLS/signatures product-dependent | TxB: reported mTLS + IP allowlisting + per-call JWT step-up (secondary-sourced) |
| Account validation | Account Validation Service (US, single + bulk) | **Validation Services** (US Standard + Global — SurePay/Kinexys) | Not evidenced |
| Balance reporting | Current-day balance API listed | **Business Direct Connect** (consented DDA data, stated use for cash position + sweep funding/reconciliation); Embedded balances real-time | TxB balance/transaction activity |
| Payments execution | Funds Transfer / credit transfer + track/search; ACH; wires; RTP/FedNow marketed | **Global Payments API** multi-country multi-rail; Embedded Payments transfers | TxB payments incl. wire drawdowns (partnership-documented) |
| FX | FX API (quotes, deals, reversals) | Embedded payout FX + FX Rate Sheet API (24h validity); payout-focused | FX within payments; standalone dealing unverified |
| Sweep / MMF program | **LiquidityDirect** product-rich but no verified sweep API | No verified sweep API | **Mosaic APIs**: fund data, trade submission, balance reconciliation — clearest MMF-trading API evidence |
| Tri-party repo / collateral | **Collateral Mgmt APIs (AccessEdge)** — data + instructions, strongest fit (matches our repoBroker) | Not evidenced | Not evidenced (GS DAP = tokenization, not custody-sweeps) |
| Onboarding time estimate | Relationship-managed | **4–6 weeks documented** | Relationship-led |

## Verdict

**Primary custodian: BNY — retained.** The choice is not purely capability-by-capability:

1. **Fit already built**: BNY is the only one of the three with a credible collateral/
   tri-party repo API, and our repoBroker executor + `bny` provider are already wired for its
   OAuth2 client-credentials model.
2. **Sweep-execution reality is equal everywhere**: none of the three exposes a verified
   threshold-triggered sweep API. SweepPro keeps rule logic in-house and uses bank rails for
   execution — our design already assumes this (ownership map §Conflicts).
3. **Goldman's Mosaic is the one genuinely differentiated piece** — an MMF trade/reconcile
   API. If BNY cannot certify sweep-to-MMF execution at onboarding, Mosaic is the fallback
   for the investment leg (bank cash still needs a payments leg from TxB — a split detail we
   avoid unless forced).
4. **JPMorgan earns the runner-up slot and a specific role**: its Validation Services
   (Global, not US-only) and best-in-class mock environment make it attractive if SweepPro's
   non-US validation or payment-visibility needs grow — but its auth stack (signed-JWT +
   certificates) is heavier than what we built for, and payments-first, custody-light.

**Recommend with the caveat**: this verdict is built on public evidence; every bank's real
answer comes from onboarding entitlement discussions. The decision is *provisionally locked
to BNY* and the certification checklist in [bny-integration-design.md §5](bny-integration-design.md)
is exactly what to put in front of BNY first.

## What to confirm with each bank (the diligence list)

- BNY: exact sweep-to-MMF execution path (or explicit "not API-enabled"), balance freshness/
  fields, funds-transfer rail entitlements, sandbox access terms, mTLS requirements.
- JPMorgan (if pursued): Business Direct Connect consent flow for our users, Validation
  Services global coverage, Global Payments API rail list, cert-provisioning timeline.
- Goldman (if pursued): TxB + Mosaic joined-workflow contractual support, unified sandbox,
  auto-sweep trigger authority, redemption-to-cash timing.

## Impact on the codebase

- No current code changes owed: the BNY provider layer already matches the decision.
- Goldman/JPM adapters would slot into the same provider pattern if the fallback is ever
  exercised (`bny` id precedent exists); no work starts until the fallback triggers.
