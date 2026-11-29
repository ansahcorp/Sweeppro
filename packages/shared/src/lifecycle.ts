// Declarative lifecycles — the single source of truth for every stateful record.
//
// Why this file exists: every status field in SweepPro (sweep, repo order, escrow
// hold, approval, onboarding, Didit session, …) used to be an implicit state
// machine. The legal transitions lived in ad-hoc `if` chains in the API, the
// user-facing labels lived in page-local tone maps, and the enum lived again in
// Prisma and in the OpenAPI spec. Those copies drifted: `earned` became
// unreachable while settlements still filtered on it, `pending` became a
// permanently empty UI column, and the public spec advertised four sweep states
// where the API returns five.
//
// The table below is the ONE place a state is declared, so three readers can
// agree without drifting:
//   • API  — `lifecycle.assert(from, event)` enforces a transition; error text
//            names the machine, the state and the legal events.
//   • UI   — `stateMeta(lifecycle, value)` gives label + tone, and
//            `lifecycle.actions(from)` gives the buttons that can legally fire.
//   • Agents — `GET /api/meta/lifecycles` serialises the whole registry
//            (`describeLifecycles()`), so an agent can enumerate states and
//            transitions instead of reverse-engineering handlers.
//
// Rules for editing a table:
//   • `states` is exhaustive over the domain union — adding a state to a union
//     is a compile error until it gets a label and a tone.
//   • A state marked `legacy: true` exists only in historic/seed rows. It is
//     exempt from the reachability ratchet and hidden from action lists.
//   • Transitions encode observed behaviour, not aspiration. Tightening a guard
//     is a behaviour change and must ship as its own commit with a regression
//     test (see docs/lifecycle-map.md).
import type {
  ApprovalStatus,
  BankAccount,
  DiditStatus,
  OnboardingCheckStatus,
  OnboardingStatus,
  ReconciliationExceptionStatus,
  RepoOrderStatus,
  SweepStatus,
  UserStatus,
} from './index.js';

/** Badge tone vocabulary shared by every portal (matches components/ui Badge). */
export type StateTone = 'green' | 'gold' | 'blue' | 'red' | 'gray';

/** Who has to act for the record to move again. Surfaces as "what happens next". */
export type StateOwner = 'system' | 'user' | 'operator';

export interface LifecycleStateDef {
  /** User-facing name. One label per state, everywhere. */
  label: string;
  tone: StateTone;
  /** No transition leaves this state. */
  terminal?: boolean;
  /**
   * The customer's part is over: entering this state stamps a completion time
   * and the record stops being resumable. Distinct from `terminal`, which means
   * no transition can leave the state at all.
   */
  completed?: boolean;
  /** Declared in the domain type / historic data only — the app never writes it. */
  legacy?: boolean;
  owner?: StateOwner;
  /** One-line explanation of what the state means for the record's money. */
  hint?: string;
}

export interface LifecycleTransitionDef<S extends string, E extends string> {
  event: E;
  from: readonly S[];
  to: S;
  actor?: StateOwner;
  /** Button/verb copy for `actions()` consumers. */
  label?: string;
}

export interface LifecycleDefinition<S extends string, E extends string> {
  /** Stable machine id, e.g. `sweep_transaction` (matches audit entity names). */
  id: string;
  title: string;
  initial: S;
  states: Record<S, LifecycleStateDef>;
  transitions: readonly LifecycleTransitionDef<S, E>[];
}

export interface LifecycleAction<S extends string, E extends string> {
  event: E;
  to: S;
  label?: string;
  actor?: StateOwner;
}

export interface SerializedLifecycle {
  id: string;
  title: string;
  initial: string;
  states: { state: string; label: string; tone: StateTone; terminal: boolean; completed: boolean; legacy: boolean; owner?: StateOwner; hint?: string }[];
  transitions: { event: string; from: string[]; to: string; actor?: StateOwner; label?: string }[];
}

/** Thrown by `assert()`. Deterministic text so agents can self-correct from it. */
export class LifecycleError extends Error {
  readonly code = 'ILLEGAL_TRANSITION';
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly event: string,
    readonly allowed: readonly string[],
  ) {
    super(
      `Illegal transition on ${machine}: '${event}' is not legal from '${from}'` +
      (allowed.length ? `; legal events from '${from}': ${allowed.join(', ')}` : `; '${from}' is terminal`),
    );
    this.name = 'LifecycleError';
  }
}

export interface Lifecycle<S extends string, E extends string> extends LifecycleDefinition<S, E> {
  /** Declared states in declaration order (drives filters and status boards). */
  readonly stateList: readonly S[];
  is(value: unknown): value is S;
  can(from: S | string, event: E): boolean;
  /** Target state for a legal transition, else undefined. */
  target(from: S | string, event: E): S | undefined;
  /** Target state, or throws LifecycleError. */
  assert(from: S | string, event: E): S;
  /** Events leaving `from` — the ONLY actions a UI should offer. */
  actions(from: S | string): LifecycleAction<S, E>[];
  state(value: string): LifecycleStateDef | undefined;
  describe(): SerializedLifecycle;
}

/**
 * Build a lifecycle from a plain table. Pure data + four lookups: no runtime
 * machinery, no dependency, safe on both server and client.
 */
export function defineLifecycle<S extends string, E extends string>(
  def: LifecycleDefinition<S, E>,
): Lifecycle<S, E> {
  const stateList = Object.keys(def.states) as S[];
  const byState = new Map<string, Map<string, LifecycleTransitionDef<S, E>>>();
  for (const t of def.transitions) {
    for (const from of t.from) {
      let events = byState.get(from);
      if (!events) { events = new Map(); byState.set(from, events); }
      if (events.has(t.event)) {
        throw new Error(`Duplicate transition ${def.id}: '${t.event}' declared twice from '${from}'`);
      }
      events.set(t.event, t);
    }
  }
  const stateSet = new Set<string>(stateList);
  const find = (from: string, event: string): LifecycleTransitionDef<S, E> | undefined =>
    byState.get(from)?.get(event);

  const lifecycle: Lifecycle<S, E> = {
    ...def,
    stateList,
    is: (value: unknown): value is S => typeof value === 'string' && stateSet.has(value),
    can: (from, event) => find(String(from), event) !== undefined,
    target: (from, event) => find(String(from), event)?.to,
    assert: (from, event) => {
      const t = find(String(from), event);
      if (!t) {
        throw new LifecycleError(def.id, String(from), String(event), lifecycle.actions(from).map(a => a.event));
      }
      return t.to;
    },
    actions: (from) => {
      const events = byState.get(String(from));
      if (!events) return [];
      return [...events.values()].map(t => ({ event: t.event, to: t.to, label: t.label, actor: t.actor }));
    },
    state: (value) => (stateSet.has(value) ? def.states[value as S] : undefined),
    describe: () => ({
      id: def.id,
      title: def.title,
      initial: def.initial,
      states: stateList.map(state => {
        const s = def.states[state];
        return {
          state, label: s.label, tone: s.tone,
          terminal: !!s.terminal, completed: !!s.completed, legacy: !!s.legacy,
          owner: s.owner, hint: s.hint,
        };
      }),
      transitions: def.transitions.map(t => ({
        event: String(t.event), from: [...t.from] as string[], to: t.to,
        actor: t.actor, label: t.label,
      })),
    }),
  };
  return lifecycle;
}

/**
 * Presentation metadata for a state value that may not be in the table.
 * Never throws: an unknown/legacy string from the database or a partner renders
 * as a neutral badge instead of crashing the page (`TONE[value].tone` did).
 */
export function stateMeta(
  lifecycle: Lifecycle<string, string> | undefined,
  value: string,
): { label: string; tone: StateTone; hint?: string } {
  const def = lifecycle?.state(value);
  if (def) return { label: def.label, tone: def.tone, hint: def.hint };
  const label = String(value ?? '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
  return { label: label || 'Unknown', tone: 'gray' };
}

// ═══════════════════════════════════════════════════════════════════════════
// Sweep transaction — overnight cash deployment (jobs.ts, /api/sweeps/*)
// ═══════════════════════════════════════════════════════════════════════════

export type SweepEvent = 'deploy' | 'settle' | 'fail' | 'retry' | 'cancel';

export const sweepLifecycle = defineLifecycle<SweepStatus, SweepEvent>({
  id: 'sweep_transaction',
  title: 'Sweep transaction',
  initial: 'pending',
  states: {
    pending: { label: 'Pending', tone: 'gray', owner: 'system', hint: 'Queued for the next sweep window.' },
    swept_out: { label: 'In Progress', tone: 'gold', owner: 'system', hint: 'Funds are deployed and return automatically at maturity.' },
    returned: { label: 'Returned', tone: 'blue', terminal: true, owner: 'system', hint: 'Principal and interest are back in the operating account.' },
    // Seed/historic rows carry 'earned'; the settlement job writes 'returned'.
    // Kept so those rows still render, but nothing transitions into it.
    earned: { label: 'Completed', tone: 'green', terminal: true, legacy: true },
    failed: { label: 'Failed', tone: 'red', owner: 'user', hint: 'Retrying re-deploys this amount on the next cycle.' },
    // User-initiated stop while the cash is still in the account. Terminal:
    // nothing was deployed, so there is nothing to settle or retry.
    cancelled: { label: 'Cancelled', tone: 'gray', terminal: true, owner: 'user', hint: 'Stopped before deployment — the cash never left the account.' },
  },
  transitions: [
    { event: 'deploy', from: ['pending'], to: 'swept_out', actor: 'system', label: 'Deploy' },
    { event: 'settle', from: ['swept_out'], to: 'returned', actor: 'system', label: 'Settle' },
    { event: 'fail', from: ['pending', 'swept_out'], to: 'failed', actor: 'system', label: 'Fail' },
    { event: 'retry', from: ['failed'], to: 'swept_out', actor: 'user', label: 'Retry' },
    // Only from `pending`: once the sweep is in flight the principal is at the
    // venue and returns at maturity, so cancelling there would strand the money
    // on a terminal row.
    { event: 'cancel', from: ['pending'], to: 'cancelled', actor: 'user', label: 'Cancel' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Repo orders and trades (repoBroker.ts)
// ═══════════════════════════════════════════════════════════════════════════

export type RepoOrderEvent = 'submit' | 'match' | 'settle' | 'reject' | 'cancel' | 'fail';

export const repoOrderLifecycle = defineLifecycle<RepoOrderStatus, RepoOrderEvent>({
  id: 'repo_order',
  title: 'Repo order',
  initial: 'drafted',
  states: {
    drafted: { label: 'Drafted', tone: 'gray', owner: 'user' },
    submitted: { label: 'Submitted', tone: 'blue', owner: 'system', hint: 'At the venue, awaiting an auction match.' },
    matched: { label: 'Matched', tone: 'blue', owner: 'system', hint: 'Filled, booking the trade.' },
    settled: { label: 'Settled', tone: 'green', terminal: true, owner: 'system' },
    rejected: { label: 'Rejected', tone: 'red', terminal: true, owner: 'user', hint: 'Venue declined the order — see the reason.' },
    cancelled: { label: 'Cancelled', tone: 'gray', terminal: true, owner: 'user' },
    failed: { label: 'Failed', tone: 'red', terminal: true, owner: 'user', hint: 'No venue confirmation — safe to retry.' },
  },
  transitions: [
    { event: 'submit', from: ['drafted'], to: 'submitted', actor: 'user', label: 'Submit' },
    { event: 'match', from: ['submitted'], to: 'matched', actor: 'system' },
    // Live adapters can confirm straight from submitted, skipping the paper-desk match step.
    { event: 'settle', from: ['submitted', 'matched'], to: 'settled', actor: 'system' },
    { event: 'reject', from: ['submitted', 'matched'], to: 'rejected', actor: 'system' },
    { event: 'cancel', from: ['drafted', 'submitted', 'matched'], to: 'cancelled', actor: 'user', label: 'Cancel' },
    { event: 'fail', from: ['drafted', 'submitted', 'matched'], to: 'failed', actor: 'system' },
  ],
});

export type RepoTradeStatus = 'open' | 'matured' | 'closed' | 'failed';
export type RepoTradeEvent = 'mature' | 'close' | 'fail';

export const repoTradeLifecycle = defineLifecycle<RepoTradeStatus, RepoTradeEvent>({
  id: 'repo_trade',
  title: 'Repo trade',
  initial: 'open',
  states: {
    open: { label: 'Open', tone: 'blue', owner: 'system', hint: 'Principal deployed, interest accruing.' },
    matured: { label: 'Matured', tone: 'gold', owner: 'system', hint: 'Principal + interest due; may auto-roll into a new leg.' },
    closed: { label: 'Closed', tone: 'green', terminal: true, owner: 'system' },
    failed: { label: 'Failed', tone: 'red', terminal: true, owner: 'operator' },
  },
  transitions: [
    { event: 'mature', from: ['open'], to: 'matured', actor: 'system' },
    { event: 'close', from: ['open', 'matured'], to: 'closed', actor: 'system' },
    { event: 'fail', from: ['open'], to: 'failed', actor: 'system' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Escrow holds (features/governance.ts)
// ═══════════════════════════════════════════════════════════════════════════

export type EscrowHoldState = 'held' | 'partially_released' | 'released' | 'disputed' | 'expired';
export type EscrowHoldEvent = 'release' | 'release_remainder' | 'dispute' | 'refund' | 'expire';

export const escrowHoldLifecycle = defineLifecycle<EscrowHoldState, EscrowHoldEvent>({
  id: 'escrow_hold',
  title: 'Escrow hold',
  initial: 'held',
  states: {
    held: { label: 'Held', tone: 'gold', owner: 'user', hint: 'Funds are locked against the release conditions.' },
    partially_released: { label: 'Partially released', tone: 'blue', owner: 'user', hint: 'Some milestones are paid; the remainder stays locked.' },
    released: { label: 'Released', tone: 'green', terminal: true, owner: 'system' },
    disputed: { label: 'Disputed', tone: 'red', owner: 'operator', hint: 'Release is on hold pending resolution; funds remain locked.' },
    expired: { label: 'Expired', tone: 'gray', terminal: true, owner: 'system', hint: 'Expiry policy returned the remaining funds to the wallet.' },
  },
  transitions: [
    { event: 'release', from: ['held', 'partially_released'], to: 'partially_released', actor: 'user', label: 'Release milestone' },
    { event: 'release_remainder', from: ['held', 'partially_released'], to: 'released', actor: 'user', label: 'Release remainder' },
    { event: 'dispute', from: ['held', 'partially_released'], to: 'disputed', actor: 'user', label: 'Dispute' },
    // Disputed holds leave only by full refund (DELETE /api/escrow/holds/:id).
    { event: 'refund', from: ['held', 'partially_released', 'disputed'], to: 'released', actor: 'user', label: 'Refund' },
    { event: 'expire', from: ['held', 'partially_released'], to: 'expired', actor: 'system' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Approvals — maker/checker (features.ts decision + governance.ts bulk/expiry)
// ═══════════════════════════════════════════════════════════════════════════

export type ApprovalEvent = 'approve' | 'reject' | 'execute' | 'cancel';

export const approvalLifecycle = defineLifecycle<ApprovalStatus, ApprovalEvent>({
  id: 'approval_request',
  title: 'Approval request',
  initial: 'pending',
  states: {
    pending: { label: 'Pending', tone: 'gold', owner: 'operator', hint: 'A second person must decide before it can execute.' },
    approved: { label: 'Approved', tone: 'blue', owner: 'user', hint: 'Cleared by the checker — the requester can now execute it.' },
    rejected: { label: 'Rejected', tone: 'red', terminal: true, owner: 'user' },
    executed: { label: 'Executed', tone: 'green', terminal: true, owner: 'system' },
    // Expiry (14 days without a decision) is recorded as cancelled.
    cancelled: { label: 'Cancelled', tone: 'gray', terminal: true, owner: 'system' },
  },
  transitions: [
    { event: 'approve', from: ['pending'], to: 'approved', actor: 'operator', label: 'Approve' },
    { event: 'reject', from: ['pending'], to: 'rejected', actor: 'operator', label: 'Reject' },
    { event: 'execute', from: ['approved'], to: 'executed', actor: 'user', label: 'Execute' },
    { event: 'cancel', from: ['pending'], to: 'cancelled', actor: 'system', label: 'Expire' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Reconciliation exceptions — the reference implementation (reconciliation.ts)
// ═══════════════════════════════════════════════════════════════════════════

export type ReconciliationEvent = 'begin_review' | 'resolve' | 'waive' | 'reopen';

export const reconciliationLifecycle = defineLifecycle<ReconciliationExceptionStatus, ReconciliationEvent>({
  id: 'reconciliation_exception',
  title: 'Reconciliation exception',
  initial: 'open',
  states: {
    open: { label: 'Open', tone: 'gold', owner: 'operator', hint: 'Unresolved mismatch in the queue.' },
    in_review: { label: 'In review', tone: 'blue', owner: 'operator' },
    resolved: { label: 'Resolved', tone: 'green', owner: 'system', hint: 'Books now agree — reopenable if the fix proves wrong.' },
    waived: { label: 'Waived', tone: 'gray', owner: 'system', hint: 'Variance knowingly accepted; reopenable for follow-up.' },
  },
  transitions: [
    { event: 'begin_review', from: ['open'], to: 'in_review', actor: 'operator', label: 'Start review' },
    { event: 'resolve', from: ['open', 'in_review'], to: 'resolved', actor: 'operator', label: 'Resolve' },
    { event: 'waive', from: ['open', 'in_review'], to: 'waived', actor: 'operator', label: 'Waive' },
    { event: 'reopen', from: ['in_review', 'resolved', 'waived'], to: 'open', actor: 'operator', label: 'Reopen' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Compliance onboarding — KYC / KYB / EDD (index.ts /api/onboarding/*)
// ═══════════════════════════════════════════════════════════════════════════

const ONBOARDING_ACTIVE: OnboardingStatus[] = ['not_started', 'identity_collection', 'edd_review', 'bank_verification'];
export type OnboardingEvent =
  | 'prescreen' | 'prescreen_reject' | 'submit' | 'submit_edd'
  | 'verify_bank' | 'verify_bank_mismatch' | 'approve_edd' | 'approve' | 'reject' | 'request_info';

export const onboardingLifecycle = defineLifecycle<OnboardingStatus, OnboardingEvent>({
  id: 'onboarding_application',
  title: 'Onboarding application',
  initial: 'not_started',
  states: {
    not_started: { label: 'Not started', tone: 'gray', owner: 'user' },
    identity_collection: { label: 'Identity collection', tone: 'gold', owner: 'user', hint: 'Waiting on the applicant’s details and documents.' },
    // Declared in the domain type; no handler writes these two. Historic rows only.
    verification: { label: 'Verification', tone: 'blue', owner: 'system', legacy: true },
    risk_assessment: { label: 'Risk assessment', tone: 'blue', owner: 'system', legacy: true },
    edd_review: { label: 'EDD review', tone: 'gold', owner: 'operator', hint: 'Enhanced due diligence requires a compliance decision.' },
    bank_verification: { label: 'Bank verification', tone: 'blue', owner: 'user', hint: 'Confirm the bank account holder matches the verified identity.' },
    approved: { label: 'Approved', tone: 'green', terminal: true, owner: 'system' },
    rejected: { label: 'Rejected', tone: 'red', terminal: true, owner: 'operator' },
  },
  transitions: [
    { event: 'prescreen', from: ONBOARDING_ACTIVE, to: 'identity_collection', actor: 'user' },
    { event: 'prescreen_reject', from: ONBOARDING_ACTIVE, to: 'rejected', actor: 'system' },
    { event: 'submit', from: ONBOARDING_ACTIVE, to: 'bank_verification', actor: 'user' },
    { event: 'submit_edd', from: ONBOARDING_ACTIVE, to: 'edd_review', actor: 'system' },
    { event: 'verify_bank', from: ['bank_verification'], to: 'approved', actor: 'user' },
    { event: 'verify_bank_mismatch', from: ['bank_verification'], to: 'edd_review', actor: 'system' },
    { event: 'approve_edd', from: ['edd_review', 'bank_verification'], to: 'bank_verification', actor: 'operator', label: 'Approve EDD' },
    { event: 'approve', from: ['edd_review', 'bank_verification'], to: 'approved', actor: 'operator', label: 'Approve' },
    // Admin reject / request-info accept any non-terminal application;
    // `approved` and `rejected` are terminal, so neither can reopen one.
    { event: 'reject', from: ONBOARDING_ACTIVE, to: 'rejected', actor: 'operator', label: 'Reject' },
    { event: 'request_info', from: ONBOARDING_ACTIVE, to: 'identity_collection', actor: 'operator', label: 'Request info' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Didit identity sessions — a VENDOR-mirrored machine (didit.ts)
// ═══════════════════════════════════════════════════════════════════════════

const DIDIT_STATES: DiditStatus[] = [
  'Not Started', 'In Progress', 'Awaiting User', 'In Review',
  'Approved', 'Declined', 'Resubmitted', 'Abandoned', 'Expired', 'Kyc Expired',
];
// Didit may replay events out of order, so progress moves are accepted from any
// state except a final identity expiry — that one must never be resurrected.
const DIDIT_FROM_ANY = DIDIT_STATES.filter(s => s !== 'Kyc Expired');
// `Approved` is final for a session: out-of-order vendor replays must never walk
// a verified identity back to In Progress/In Review/Declined. Identity expiry is
// the one legitimate post-approval move, so it keeps the wider source set.
const DIDIT_DOWNGRADABLE = DIDIT_STATES.filter(s => s !== 'Kyc Expired' && s !== 'Approved');
export type DiditEvent =
  | 'start' | 'progress' | 'await_user' | 'review' | 'resubmit'
  | 'approve' | 'decline' | 'abandon' | 'expire' | 'kyc_expire';

export const diditLifecycle = defineLifecycle<DiditStatus, DiditEvent>({
  id: 'didit_session',
  title: 'Didit identity session',
  initial: 'Not Started',
  states: {
    'Not Started': { label: 'Not started', tone: 'gray', owner: 'user' },
    'In Progress': { label: 'In progress', tone: 'gold', owner: 'user' },
    'Awaiting User': { label: 'Awaiting user', tone: 'gold', owner: 'user' },
    'In Review': { label: 'In review', tone: 'blue', completed: true, owner: 'operator' },
    Approved: { label: 'Approved', tone: 'green', completed: true, owner: 'system', hint: 'Verified — unlocks sweep and investment features.' },
    Declined: { label: 'Declined', tone: 'red', completed: true, owner: 'user', hint: 'A fresh session is required to try again.' },
    Resubmitted: { label: 'Resubmitted', tone: 'gold', owner: 'system' },
    Abandoned: { label: 'Abandoned', tone: 'gray', completed: true, owner: 'user' },
    Expired: { label: 'Expired', tone: 'red', completed: true, owner: 'user' },
    'Kyc Expired': { label: 'KYC expired', tone: 'red', terminal: true, completed: true, owner: 'user', hint: 'Identity must be re-verified in a new session.' },
  },
  transitions: [
    { event: 'start', from: ['Not Started'], to: 'In Progress', actor: 'user' },
    { event: 'progress', from: DIDIT_DOWNGRADABLE, to: 'In Progress', actor: 'system' },
    { event: 'await_user', from: DIDIT_DOWNGRADABLE, to: 'Awaiting User', actor: 'system' },
    { event: 'review', from: DIDIT_DOWNGRADABLE, to: 'In Review', actor: 'system' },
    { event: 'resubmit', from: DIDIT_DOWNGRADABLE, to: 'Resubmitted', actor: 'system' },
    { event: 'approve', from: DIDIT_FROM_ANY, to: 'Approved', actor: 'system' },
    { event: 'decline', from: DIDIT_DOWNGRADABLE, to: 'Declined', actor: 'system' },
    { event: 'abandon', from: DIDIT_DOWNGRADABLE, to: 'Abandoned', actor: 'system' },
    { event: 'expire', from: DIDIT_FROM_ANY, to: 'Expired', actor: 'system' },
    { event: 'kyc_expire', from: DIDIT_FROM_ANY, to: 'Kyc Expired', actor: 'system' },
  ],
});

/**
 * Didit statuses that stamp `completedAt` and stop being resumable. Derived
 * from the table's `completed` flags: the webhook cannot disagree with the
 * machine about which statuses end the customer's part of the flow.
 */
export const DIDIT_COMPLETED_STATUSES: DiditStatus[] = diditLifecycle.stateList.filter(
  state => diditLifecycle.states[state].completed === true,
);

/** The single customer-facing result a Didit transition reports (webhook action). */
export type DiditOutcome =
  | 'approved' | 'declined' | 'review' | 'resubmit' | 'expired' | 'progress';

/**
 * Event → outcome. The notification a user receives is decided by the
 * transition the table applied, never by a status literal: a renamed or newly
 * added status cannot change what the customer is told by accident, and a new
 * event fails to compile until its outcome is chosen here.
 */
export const DIDIT_OUTCOME_FOR: Record<DiditEvent, DiditOutcome> = {
  start: 'progress',
  progress: 'progress',
  await_user: 'progress',
  review: 'review',
  resubmit: 'resubmit',
  approve: 'approved',
  decline: 'declined',
  abandon: 'expired',
  expire: 'expired',
  kyc_expire: 'expired',
};

// ═══════════════════════════════════════════════════════════════════════════
// User account status (auth, SCIM, Persona/Didit webhooks, onboarding approve)
// ═══════════════════════════════════════════════════════════════════════════

const USER_STATES: UserStatus[] = ['active', 'onboarding', 'suspended', 'rejected'];
export type UserAccountEvent = 'activate' | 'begin_onboarding' | 'suspend' | 'reject';

export const userAccountLifecycle = defineLifecycle<UserStatus, UserAccountEvent>({
  id: 'user_account',
  title: 'User account',
  initial: 'onboarding',
  states: {
    onboarding: { label: 'Onboarding', tone: 'gold', owner: 'user', hint: 'KYC/KYB incomplete — fund-moving calls are blocked.' },
    active: { label: 'Active', tone: 'green', owner: 'user' },
    suspended: { label: 'Suspended', tone: 'red', owner: 'operator', hint: 'Access revoked pending an admin decision.' },
    rejected: { label: 'Rejected', tone: 'red', owner: 'operator' },
  },
  // Admin PATCH and partner webhooks can currently set any of the four states,
  // so every event is declared from every state. Tightening this is a
  // behaviour change (docs/lifecycle-map.md → open items).
  transitions: [
    { event: 'activate', from: USER_STATES, to: 'active', actor: 'system' },
    { event: 'begin_onboarding', from: USER_STATES, to: 'onboarding', actor: 'system' },
    { event: 'suspend', from: USER_STATES, to: 'suspended', actor: 'operator' },
    { event: 'reject', from: USER_STATES, to: 'rejected', actor: 'operator' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Connection / delivery health machines
// ═══════════════════════════════════════════════════════════════════════════

export type BankHealth = BankAccount['health'];
export type BankHealthEvent = 'degrade' | 'disconnect' | 'recover';

export const bankHealthLifecycle = defineLifecycle<BankHealth, BankHealthEvent>({
  id: 'bank_account_health',
  title: 'Bank connection health',
  initial: 'healthy',
  states: {
    healthy: { label: 'Healthy', tone: 'green', owner: 'system' },
    attention: { label: 'Attention needed', tone: 'gold', owner: 'user', hint: 'Stale feed or a recent failed sweep — reconnect to recover.' },
    disconnected: { label: 'Disconnected', tone: 'red', owner: 'user', hint: 'Repeated failures; sweeps on this account cannot run.' },
  },
  transitions: [
    { event: 'degrade', from: ['healthy'], to: 'attention', actor: 'system' },
    { event: 'disconnect', from: ['healthy', 'attention'], to: 'disconnected', actor: 'system' },
    { event: 'recover', from: ['attention', 'disconnected'], to: 'healthy', actor: 'user', label: 'Reconnect' },
  ],
});

export type RepoConnectionState = 'connected' | 'degraded' | 'disconnected';
export type RepoConnectionEvent = 'connect' | 'degrade' | 'disconnect';

export const repoConnectionLifecycle = defineLifecycle<RepoConnectionState, RepoConnectionEvent>({
  id: 'repo_provider_connection',
  title: 'Repo provider connection',
  initial: 'disconnected',
  states: {
    connected: { label: 'Connected', tone: 'green', owner: 'system' },
    degraded: { label: 'Degraded', tone: 'gold', owner: 'operator', hint: 'Credentials present but no verified market anchor yet.' },
    disconnected: { label: 'Disconnected', tone: 'gray', owner: 'operator', hint: 'Credentials missing — orders are rejected.' },
  },
  transitions: [
    { event: 'connect', from: ['degraded', 'disconnected'], to: 'connected', actor: 'system' },
    { event: 'degrade', from: ['connected'], to: 'degraded', actor: 'system' },
    { event: 'disconnect', from: ['connected', 'degraded'], to: 'disconnected', actor: 'system' },
  ],
});

export type WebhookDeliveryState = 'sending' | 'delivered' | 'failed';
export type WebhookDeliveryEvent = 'deliver' | 'fail';

export const webhookDeliveryLifecycle = defineLifecycle<WebhookDeliveryState, WebhookDeliveryEvent>({
  id: 'webhook_delivery',
  title: 'Webhook delivery',
  initial: 'sending',
  states: {
    sending: { label: 'Sending', tone: 'gold', owner: 'system', hint: 'Retries with jittered backoff up to 3 attempts.' },
    delivered: { label: 'Delivered', tone: 'green', terminal: true, owner: 'system' },
    failed: { label: 'Failed', tone: 'red', terminal: true, owner: 'user', hint: 'Endpoint exhausted its retries — redeliver from the delivery log.' },
  },
  transitions: [
    { event: 'deliver', from: ['sending'], to: 'delivered', actor: 'system' },
    { event: 'fail', from: ['sending'], to: 'failed', actor: 'system' },
  ],
});

export type ReportDeliveryState = 'queued' | 'sent' | 'failed' | 'retrying' | 'dead_letter';
export type ReportDeliveryEvent = 'send' | 'fail' | 'retry' | 'exhaust' | 'redeliver';

export const reportDeliveryLifecycle = defineLifecycle<ReportDeliveryState, ReportDeliveryEvent>({
  id: 'report_delivery',
  title: 'Scheduled report delivery',
  initial: 'queued',
  states: {
    queued: { label: 'Queued', tone: 'gray', owner: 'system' },
    sent: { label: 'Sent', tone: 'green', terminal: true, owner: 'system' },
    failed: { label: 'Failed', tone: 'red', owner: 'system', hint: 'One failed attempt; retries are scheduled automatically.' },
    retrying: { label: 'Retrying', tone: 'gold', owner: 'system', hint: 'Backed off; the next scheduler run re-attempts with fresh data.' },
    dead_letter: { label: 'Dead-lettered', tone: 'red', owner: 'operator', hint: 'Retry budget exhausted — an admin must redeliver.' },
  },
  transitions: [
    { event: 'send', from: ['queued'], to: 'sent', actor: 'system' },
    // A scheduled attempt that fails schedules the retry ledger entry.
    { event: 'fail', from: ['queued'], to: 'failed', actor: 'system' },
    { event: 'retry', from: ['failed'], to: 'retrying', actor: 'system' },
    { event: 'send', from: ['retrying'], to: 'sent', actor: 'system' },
    { event: 'exhaust', from: ['retrying'], to: 'dead_letter', actor: 'system' },
    { event: 'redeliver', from: ['failed', 'dead_letter'], to: 'queued', actor: 'operator', label: 'Redeliver' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Single-use artefacts: auth tokens and FX quotes share one shape
// ═══════════════════════════════════════════════════════════════════════════

export type SingleUseState = 'issued' | 'consumed' | 'expired';
export type SingleUseEvent = 'consume' | 'expire';

export const authTokenLifecycle = defineLifecycle<SingleUseState, SingleUseEvent>({
  id: 'auth_token',
  title: 'Auth token (email verify / magic link)',
  initial: 'issued',
  states: {
    issued: { label: 'Issued', tone: 'blue', owner: 'user', hint: 'Single use, expires on a fixed clock.' },
    consumed: { label: 'Used', tone: 'green', terminal: true, owner: 'system' },
    expired: { label: 'Expired', tone: 'gray', terminal: true, owner: 'user' },
  },
  transitions: [
    { event: 'consume', from: ['issued'], to: 'consumed', actor: 'user' },
    { event: 'expire', from: ['issued'], to: 'expired', actor: 'system' },
  ],
});

export const fxQuoteLifecycle = defineLifecycle<SingleUseState, SingleUseEvent>({
  id: 'fx_quote',
  title: 'FX quote',
  initial: 'issued',
  states: {
    issued: { label: 'Live quote', tone: 'blue', owner: 'user', hint: 'Rate is locked until expiry; single use.' },
    consumed: { label: 'Converted', tone: 'green', terminal: true, owner: 'system' },
    expired: { label: 'Expired', tone: 'gray', terminal: true, owner: 'user', hint: 'Fetch a fresh quote to convert.' },
  },
  transitions: [
    { event: 'consume', from: ['issued'], to: 'consumed', actor: 'user' },
    { event: 'expire', from: ['issued'], to: 'expired', actor: 'system' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Suspicious activity reports (BSA/AML) — PATCH /api/compliance/sar/:id
// ═══════════════════════════════════════════════════════════════════════════

export type SarState = 'draft' | 'under_review' | 'filed' | 'dismissed';
const SAR_STATES: SarState[] = ['draft', 'under_review', 'filed', 'dismissed'];
export type SarEvent = 'review' | 'file' | 'dismiss' | 'reopen';

export const sarLifecycle = defineLifecycle<SarState, SarEvent>({
  id: 'suspicious_activity_report',
  title: 'Suspicious activity report',
  initial: 'draft',
  states: {
    draft: { label: 'Draft', tone: 'gray', owner: 'operator' },
    under_review: { label: 'Under review', tone: 'blue', owner: 'operator' },
    filed: { label: 'Filed', tone: 'green', owner: 'system', hint: 'Filed with the regulator; reopenable if corrected.' },
    dismissed: { label: 'Dismissed', tone: 'gray', owner: 'operator' },
  },
  // The endpoint only allowlists the four values — any → any is legal today.
  transitions: [
    { event: 'review', from: SAR_STATES, to: 'under_review', actor: 'operator', label: 'Start review' },
    { event: 'file', from: SAR_STATES, to: 'filed', actor: 'operator', label: 'File' },
    { event: 'dismiss', from: SAR_STATES, to: 'dismissed', actor: 'operator', label: 'Dismiss' },
    { event: 'reopen', from: SAR_STATES, to: 'draft', actor: 'operator', label: 'Reopen' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Registry — the agent- and UI-facing surface
// ═══════════════════════════════════════════════════════════════════════════
// Onboarding checks — one verdict per control row (stage 1-5 checklists)
// ═══════════════════════════════════════════════════════════════════════════

export type OnboardingCheckEvent = 'pass' | 'flag' | 'fail' | 'retest' | 'invalidate';

export const onboardingCheckLifecycle = defineLifecycle<OnboardingCheckStatus, OnboardingCheckEvent>({
  id: 'onboarding_check',
  title: 'Onboarding check',
  initial: 'pending',
  states: {
    pending: { label: 'Pending', tone: 'gray', owner: 'system', hint: 'Not evaluated yet — a re-run puts the check back here.' },
    passed: { label: 'Passed', tone: 'green', owner: 'system', hint: 'Control satisfied; it no longer blocks activation.' },
    flagged: { label: 'Flagged', tone: 'gold', owner: 'operator', hint: 'Needs a human decision — manual review or EDD.' },
    failed: { label: 'Failed', tone: 'red', owner: 'operator', hint: 'Blocks approval until the customer fixes the input and the check is re-run.' },
  },
  transitions: [
    { event: 'pass', from: ['pending', 'flagged'], to: 'passed', actor: 'system', label: 'Pass' },
    { event: 'flag', from: ['pending'], to: 'flagged', actor: 'system', label: 'Flag for review' },
    { event: 'fail', from: ['pending', 'flagged'], to: 'failed', actor: 'operator', label: 'Fail' },
    { event: 'retest', from: ['failed', 'flagged'], to: 'pending', actor: 'operator', label: 'Re-run check' },
    { event: 'invalidate', from: ['passed'], to: 'pending', actor: 'operator', label: 'Invalidate result' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Onboarding documents — evidence vault rows behind each requirement
// ═══════════════════════════════════════════════════════════════════════════

export type OnboardingDocumentState = 'pending' | 'verified' | 'rejected';
export type OnboardingDocumentEvent = 'verify' | 'reject' | 'replace';

export const onboardingDocumentLifecycle = defineLifecycle<OnboardingDocumentState, OnboardingDocumentEvent>({
  id: 'onboarding_document',
  title: 'Onboarding document',
  initial: 'pending',
  states: {
    pending: { label: 'Pending review', tone: 'gray', owner: 'operator', hint: 'Uploaded but not accepted — does not satisfy its requirement yet.' },
    verified: { label: 'Verified', tone: 'green', owner: 'system', hint: 'Accepted evidence: the requirement it covers is satisfied.' },
    rejected: { label: 'Rejected', tone: 'red', owner: 'user', hint: 'Unusable as uploaded; the customer must send a replacement.' },
  },
  transitions: [
    { event: 'verify', from: ['pending'], to: 'verified', actor: 'system', label: 'Verify' },
    { event: 'reject', from: ['pending', 'verified'], to: 'rejected', actor: 'operator', label: 'Reject' },
    { event: 'replace', from: ['rejected'], to: 'pending', actor: 'user', label: 'Upload replacement' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════
// Team seats — invited collaborators vs people who can actually sign in
// ═══════════════════════════════════════════════════════════════════════════

export type TeamMemberState = 'invited' | 'active';
export type TeamMemberEvent = 'accept' | 'invite';

export const teamMemberLifecycle = defineLifecycle<TeamMemberState, TeamMemberEvent>({
  id: 'team_member',
  title: 'Team member seat',
  initial: 'invited',
  states: {
    invited: { label: 'Invited', tone: 'gold', owner: 'user', hint: 'Seat reserved; the teammate has no access until they accept.' },
    active: { label: 'Active', tone: 'green', owner: 'user', hint: 'Can sign in and act within the seat role.' },
  },
  transitions: [
    { event: 'accept', from: ['invited'], to: 'active', actor: 'user', label: 'Accept invite' },
    { event: 'invite', from: ['active'], to: 'invited', actor: 'operator', label: 'Re-invite' },
  ],
});

// ═══════════════════════════════════════════════════════════════════════════

/**
 * Every lifecycle the platform declares, keyed by short name. UI code uses the
 * key (`<StateBadge lifecycle="sweep" …>`), the API serialises the whole map.
 */
export const LIFECYCLES = {
  sweep: sweepLifecycle,
  repoOrder: repoOrderLifecycle,
  repoTrade: repoTradeLifecycle,
  escrowHold: escrowHoldLifecycle,
  approval: approvalLifecycle,
  reconciliation: reconciliationLifecycle,
  onboarding: onboardingLifecycle,
  didit: diditLifecycle,
  userAccount: userAccountLifecycle,
  bankHealth: bankHealthLifecycle,
  repoConnection: repoConnectionLifecycle,
  webhookDelivery: webhookDeliveryLifecycle,
  reportDelivery: reportDeliveryLifecycle,
  authToken: authTokenLifecycle,
  fxQuote: fxQuoteLifecycle,
  sar: sarLifecycle,
  onboardingCheck: onboardingCheckLifecycle,
  onboardingDocument: onboardingDocumentLifecycle,
  teamMember: teamMemberLifecycle,
} as const;

export type LifecycleKey = keyof typeof LIFECYCLES;

/** Look up a lifecycle by its stable machine id (`sweep_transaction`, …). */
export function lifecycleById(id: string): Lifecycle<string, string> | undefined {
  const found = Object.values(LIFECYCLES).find(l => l.id === id);
  return found as Lifecycle<string, string> | undefined;
}

/** Serialised registry for `GET /api/meta/lifecycles` and generated docs. */
export function describeLifecycles(): SerializedLifecycle[] {
  return Object.values(LIFECYCLES).map(l => (l as Lifecycle<string, string>).describe());
}
