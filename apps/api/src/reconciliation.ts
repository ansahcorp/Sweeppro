// ── Reconciliation exception queue ───────────────────────────────────────────
//
// When a reconciliation pass (bank-statement closing balance, escrow release,
// repo maturity rollup, …) finds a mismatch it cannot clear on its own, it
// lands here as an exception with a resolvable lifecycle:
//
//   open ──→ in_review ──→ resolved          (operator path)
//     │            │  └──→ waived            (acknowledged-and-accepted)
//     │            └──→ open                 (sent backfor more evidence)
//     └──→ resolved | waived                 (self-healed / accepted directly)
//   resolved | waived ──→ open               (reopenfollow-up)
//
// Every status change appends to `statusHistory` and extends a global
// tamper-evident hash chain (like the audit ledger). Creation and legal
// status transitions dispatch the 'reconciliation.exception' webhook event
// through the wired sink (notifications + webhooks + audit, wired by index.ts
// in the same style as wireRepoEventSink).

import { reconciliationExceptions } from './store.js';
import { sha } from './store.js';
import type {
  ReconciliationException, ReconciliationExceptionStatus, ReconciliationStatusChange,
} from '@sweeppro/shared';
import { reconciliationLifecycle } from '@sweeppro/shared';

// ── Resolvable lifecycle ─────────────────────────────────────────────────────

export const EXCEPTION_TRANSITIONS: Record<ReconciliationExceptionStatus, ReconciliationExceptionStatus[]> = {
  open: reconciliationLifecycle.actions('open').map(a => a.to),
  in_review: reconciliationLifecycle.actions('in_review').map(a => a.to),
  resolved: reconciliationLifecycle.actions('resolved').map(a => a.to),
  waived: reconciliationLifecycle.actions('waived').map(a => a.to),
};

export function canTransition(from: ReconciliationExceptionStatus, to: ReconciliationExceptionStatus): boolean {
  return EXCEPTION_TRANSITIONS[from].includes(to);
}

// ── Subscription sink (notifications + HMAC webhooks + audit, wired late) ────

interface ReconciliationEvent {
  event: 'reconciliation.exception';
  exception: ReconciliationException;
  action: 'created' | 'status_changed';
  data: Record<string, unknown>;
}
type ReconciliationSink = (e: ReconciliationEvent) => void;
let recSink: ReconciliationSink | null = null;
export function wireReconciliationSink(fn: ReconciliationSink): void { recSink = fn; }

function fire(exception: ReconciliationException, action: ReconciliationEvent['action'], data: Record<string, unknown>): void {
  if (recSink) recSink({ event: 'reconciliation.exception', exception, action, data });
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const nowIso = (): string => new Date().toISOString();

// ── Recording ────────────────────────────────────────────────────────────────

export interface ReconciliationExceptionDraft {
  userId: string;
  kind: string;
  source: string;
  entity: string;
  entityId?: string;
  expected: number;
  actual: number;
  currency?: string;
  detail?: string;
}

/** Record a mismatch as an exception. Zero-variance calls are ignored
 *  (idempotent reconcile — a clean pass must not enqueue anything). */
export function recordReconciliationException(draft: ReconciliationExceptionDraft): ReconciliationException | undefined {
  const variance = r2(draft.actual - draft.expected);
  if (variance === 0) return undefined;
  const now = nowIso();
  const prevHash = reconciliationExceptions[reconciliationExceptions.length - 1]?.hash ?? '0'.repeat(32);
  const id = `rcx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const statusChange: ReconciliationStatusChange = {
    status: 'open', at: now,
    actorId: 'system', note: variance > 0 ? 'Actual exceeds expected' : 'Actual below expected',
  };
  const exception: ReconciliationException = {
    id,
    userId: draft.userId,
    kind: draft.kind,
    source: draft.source,
    entity: draft.entity,
    entityId: draft.entityId,
    expected: r2(draft.expected),
    actual: r2(draft.actual),
    variance,
    currency: draft.currency ?? 'USD',
    detail: draft.detail,
    status: 'open',
    statusHistory: [statusChange],
    createdAt: now,
    updatedAt: now,
    hash: sha(`${prevHash}|${id}|open|${now}`),
    prevHash,
  };
  reconciliationExceptions.push(exception);
  fire(exception, 'created', { userId: draft.userId, status: 'open', variance, kind: draft.kind, source: draft.source });
  return exception;
}

// ── Listing ──────────────────────────────────────────────────────────────────

/** Exceptions for a user, newest first; `status` narrows the queue view.
 *  `outstanding=true` = open + in_review only. */
export function listReconciliationExceptions(userId: string, opts: { status?: ReconciliationExceptionStatus; outstanding?: boolean } = {}): ReconciliationException[] {
  let list = reconciliationExceptions.filter(e => e.userId === userId);
  if (opts.status) list = list.filter(e => e.status === opts.status);
  if (opts.outstanding) list = list.filter(e => e.status === 'open' || e.status === 'in_review');
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findReconciliationException(userId: string, id: string): ReconciliationException | undefined {
  return reconciliationExceptions.find(e => e.id === id && e.userId === userId);
}

// ── Status transitions ───────────────────────────────────────────────────────

export type TransitionResult =
  | { ok: true; exception: ReconciliationException }
  | { ok: false; httpStatus: 400 | 404; error: string };

/** Move an exception through its resolvable lifecycle with an (optional but
 *  recommended) operator note. Illegal jumps return 400 — status tracking is
 *  enforced, not just recorded. */
export function transitionReconciliationException(
  userId: string, id: string, next: ReconciliationExceptionStatus, note?: string,
): TransitionResult {
  const ex = findReconciliationException(userId, id);
  if (!ex) return { ok: false, httpStatus: 404, error: 'Reconciliation exception not found' };
  if (!canTransition(ex.status, next)) {
    return { ok: false, httpStatus: 400, error: `Illegal transition ${ex.status} → ${next}` };
  }
  const now = nowIso();
  const entry: ReconciliationStatusChange = { status: next, at: now, actorId: userId, ...(note ? { note } : {}) };
  ex.status = next;
  ex.statusHistory.push(entry);
  ex.updatedAt = now;
  ex.prevHash = ex.hash;
  ex.hash = sha(`${ex.prevHash}|${id}|${next}|${now}|${note ?? ''}`);
  fire(ex, 'status_changed', { userId, status: next, previous: ex.statusHistory[ex.statusHistory.length - 2]?.status, note });
  return { ok: true, exception: ex };
}

/** Queue counters for badges/dashboards. */
export function queueCounts(userId: string): Record<ReconciliationExceptionStatus | 'total', number> {
  const mine = reconciliationExceptions.filter(e => e.userId === userId);
  return {
    open: mine.filter(e => e.status === 'open').length,
    in_review: mine.filter(e => e.status === 'in_review').length,
    resolved: mine.filter(e => e.status === 'resolved').length,
    waived: mine.filter(e => e.status === 'waived').length,
    total: mine.length,
  };
}
