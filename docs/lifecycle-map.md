# Lifecycle Map — the explicit state machines behind SweepPro

Every stateful record in SweepPro used to carry an *implicit* state machine: legal
transitions lived in `if` chains inside handlers, user-facing labels lived in
page-local `STATUS_TONE` maps, and the enum was declared again in Prisma and in the
OpenAPI spec. The copies drifted, and the drift caused real defects (see
[Open items](#open-items--known-defects)).

One table now declares each machine:
[`packages/shared/src/lifecycle.ts`](../packages/shared/src/lifecycle.ts).

## Three readers, one table

| Reader | Entry point | What it gets |
|---|---|---|
| API | `lifecycle.assert(from, event)` / `.can()` | A guard that cannot accept a state the machine forbids. Refusals throw `LifecycleError` naming the machine, the state and the legal events. |
| UI | `<StateBadge lifecycle="…" state={…} />` + `lifecycle.actions(state)` | Label, tone and the *only* buttons that can legally fire. Unknown values render neutral instead of crashing. |
| Agents | `GET /api/meta/lifecycles` (public, in the OpenAPI spec) | The whole registry: states, labels, tones, terminal/legacy flags, next actor, and every transition with its source states. |

To change behaviour, edit the table. Adding a state to a domain union is a compile
error until the state has a label and a tone, and the ratchet tests
([`apps/api/src/test/lifecycle.test.ts`](../apps/api/src/test/lifecycle.test.ts))
fail on: a transition to an undeclared state, an unreachable state, a dead-end
state, a duplicate `(state, event)` pair, or drift from the Prisma enums.

## Machines

| Machine id | States | Notes |
|---|---|---|
| `sweep_transaction` | pending → swept_out → returned · failed → swept_out (retry) · pending → cancelled · **earned** | `earned` is legacy: seed rows carry it, nothing writes it. Cancel is only legal from `pending`; retry only from `failed`. |
| `repo_order` | drafted → submitted → matched → settled · rejected · cancelled · failed | Live adapters may settle straight from `submitted`. |
| `repo_trade` | open → matured → closed · failed | `closed`/`failed` are not written yet. |
| `escrow_hold` | held → partially_released → released · disputed → released (refund) · expired | No `resolve` transition from `disputed`; only a full refund. |
| `approval_request` | pending → approved → executed · rejected · cancelled | `cancelled` is also the 14-day expiry outcome. |
| `reconciliation_exception` | open ⇄ in_review → resolved / waived (reopenable) | Reference implementation: enforced, history-logged, hash-chained. |
| `onboarding_application` | not_started → identity_collection → bank_verification / edd_review → approved · rejected | `verification` and `risk_assessment` are declared in the union but not persistable — flagged legacy. |
| `didit_session` | 10 vendor literals | Vendor-mirrored: progress events are accepted from any state except `Kyc Expired`. |
| `user_account` | onboarding ⇄ active ⇄ suspended · rejected | Admin PATCH and partner webhooks can set any state. |
| `bank_account_health` | healthy ⇄ attention ⇄ disconnected | Three writers: read-derivation, sync engine, reconnect. Clients cannot PATCH it. |
| `repo_provider_connection` | connected ⇄ degraded ⇄ disconnected | Derived from credential + market-anchor presence. |
| `webhook_delivery` | sending → delivered · failed | Retries happen inside the delivery attempt. |
| `report_delivery` | queued → sent · failed → retrying → sent / dead_letter · redeliver | State is derived from a KV retry ledger, not a column. |
| `auth_token` / `fx_quote` | issued → consumed · expired | Same single-use shape, deliberately one machine twice. |
| `suspicious_activity_report` | draft → under_review → filed · dismissed (any → any) | The endpoint only allowlists values; no transition guard yet. |
| `onboarding_check` | pending → passed / flagged / failed · flagged → pending / failed · failed → pending (re-run) · passed → pending (invalidate) | The stage checklists. `retest`/`invalidate` are declared for the review UI; no endpoint writes them yet. |
| `onboarding_document` | pending → verified · pending / verified → rejected → pending (replace) | Evidence vault rows. The upload endpoint verifies accepted files directly; `reject` is declared for review, not written yet. |
| `team_member` | invited → active (accept) · active → invited (re-invite) | Removing a teammate deletes the row — that is not a state. |

## Deliberately not machines

A status column is not automatically a lifecycle. These carry a state-like value
and stay out of the registry on purpose:

| Value | Why it is not a machine |
|---|---|
| `BankAccount.verified` (boolean) | One-way flag with no reopen path; `bank_account_health` already models what the UI shows. |
| `SystemSubsystemStatus.mode` (`live`/`baseline`/`unconfigured`) | Configuration mode, not record progress: nothing transitions between them at runtime. |
| `Portfolio.status` (`open`/`closed`) | Declared in the type, never written to `closed`; there is no transition to encode. |
| Support tickets (`status: open`) | Single-shot intake: no close/resolve endpoint, so no second state exists. |
| Compliance dashboard rows (`compliant`/`review`/`action_needed`, `open`/`investigating`/`resolved`) | Read-only seeded demo data with no writer, still rendered from page-local maps. |
| `emailOutbox[].status` (`logged`/`sent`/`failed`) | Per-attempt delivery result (like `webhook_delivery`), not a persisted record with transitions. |
## Open items — known defects

These are the concrete consequences of the machinery having been implicit. Each is
a behaviour change and must ship as its own commit with a regression test.

1. ~~**Sweep retry has no status guard**~~ — **fixed**: `POST /api/sweeps/:id/retry`
   now rejects any state but `failed` with 409 (`sweepLifecycle.can(status, 'retry')`).
   Note the cash side is still status-only: a historic `failed` row may or may not
   have been debited, so no balance mirror is applied (see the handler comment).
2. ~~**Daily settlements only count `earned`**~~ — **fixed**: the builder accepts
   `returned` (job) and `earned` (legacy), and keeps the deployment debit for a
   sweep that already returned, so a same-day round trip reports both legs.
3. ~~**Cancellation is recorded as `failed`**~~ — **fixed**: cancel writes `cancelled`
   (Prisma enum + `20261110000000_sweep_cancelled` migration) and is only legal from
   `pending`; cancelling in-flight cash returns 409 instead of stranding it.
4. **Stale repo orders change status without re-hashing** (`apps/api/src/jobs.ts`),
   so `hash` no longer matches the record that `hashOf` describes.
5. ~~**Bank health is client-writable and unvalidated**~~ — **fixed**:
   `PATCH /api/accounts/:id` answers 400 (`FIELD_NOT_WRITABLE`) to a `health`
   field instead of persisting an arbitrary string, and the BankLinks badge now
   reads the `bankHealth` lifecycle, so a stray stored value renders neutral
   instead of crashing on `HEALTH[value].tone`.
6. ~~**`request-info` / `reject` accept any onboarding state**~~ — **fixed**: both
   handlers guard on `onboardingLifecycle.can(status, ...)` and return 409 once the
   application is `approved`/`rejected`, leaving the account status untouched.
   `/approve` is guarded too (`edd_review | bank_verification`), so a rejected
   applicant can no longer be activated.
7. ~~**A late Didit webhook can overwrite `Approved`**~~ — **fixed**: the webhook
   asks `diditLifecycle.can(...)` and acknowledges-but-ignores illegal transitions,
   so `Approved` survives replays while `Expired`/`Kyc Expired` still apply.
   `verified` now derives from `DIDIT_VERIFIED_STATUSES` for every declared state,
   and a ratchet test fails if the constant names a state the machine doesn't have.
   `completedAt` likewise derives from the table's `completed` flags
   (`DIDIT_COMPLETED_STATUSES`): the resumable / not-resumable split lives in one
   place, so a new status cannot silently make a session resumable again.
   The webhook action (and therefore the notification copy) derives from the
   transition that was applied (`DIDIT_OUTCOME_FOR`), so no status literal
   remains in `didit.ts`.
8. **The public spec advertises four sweep states** (missing `earned`) and a
   `/api/transactions` route that does not exist.
9. **Repository/onboarding enums disagree**: shared declares 8 onboarding states,
   Prisma can store 6. The two extra are now flagged `legacy` and covered by a
   ratchet test instead of being silently unusable.
10. **Onboarding document review and check re-runs have no endpoint** — the two new
    machines declare `reject` / `retest` / `invalidate` so a review UI can offer them,
    but nothing calls them yet. The upload path still writes `verified` directly,
    skipping `pending` — a follow-up commit, not a silent behaviour change here.
