// Admin account history — one chronological view of who changed a customer's
// plan, role or status, read from the same hash-chained ledger the Audit Trail
// page shows. They are separate fields but support asks one question ("what has
// happened to this account?"), so they share an entry shape and a reader.
//
// The ledger's hash covers actor / target / timing only. New entries carry the
// `from`/`to` payload in `detail`; older ones predate the column and surface with
// the transition unset rather than being dropped from the history.

import type { AccountAuditGroup, AccountChangeEntry, AccountChangeKind, AuditEntry } from '@sweeppro/shared';
import { adminActorLabel } from './adminUserPlans.js';
import { PLANS } from './store.js';

/** Ledger action per change kind. Each writes `{ from, to }` as its detail. */
export const ACCOUNT_CHANGE_ACTIONS: Record<AccountChangeKind, string> = {
  plan: 'user.plan.changed',
  role: 'user.role.changed',
  status: 'user.status.changed',
};

const ACTION_KIND = new Map<string, AccountChangeKind>(
  (Object.entries(ACCOUNT_CHANGE_ACTIONS) as [AccountChangeKind, string][]).map(
    ([kind, action]): [string, AccountChangeKind] => [action, kind],
  ),
);

const ROLE_LABELS: Record<string, string> = {
  user: 'User',
  liquidity_manager: 'Liquidity Manager',
  admin: 'Admin',
  auditor: 'Auditor',
};

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  suspended: 'Suspended',
  onboarding: 'Onboarding',
  rejected: 'Rejected',
};

/** The subset of an audit row this module reads. */
export type AccountAuditRow = {
  actorId: string;
  action: string;
  entityId: string;
  detail?: string | null;
  createdAt: string;
};

/** Encode one change into the ledger entry the modal reads back. */
export function changeDetail(from: string, to: string): string {
  return JSON.stringify({ from, to });
}

function readEnds(detail: string | null | undefined): { from: string | null; to: string | null } {
  if (!detail) return { from: null, to: null };
  try {
    const parsed = JSON.parse(detail) as { from?: unknown; to?: unknown };
    return {
      from: typeof parsed.from === 'string' ? parsed.from : null,
      to: typeof parsed.to === 'string' ? parsed.to : null,
    };
  } catch {
    // Hand-written or pre-column rows must not break the support modal.
    return { from: null, to: null };
  }
}

/**
 * Human label for a stored value. An id the catalog no longer has stays unnamed
 * instead of resolving to some other plan, so history cannot rewrite itself.
 */
function labelOf(kind: AccountChangeKind, value: string | null): string | null {
  if (!value) return null;
  if (kind === 'plan') return PLANS.find(p => p.id === value)?.name ?? null;
  if (kind === 'role') return ROLE_LABELS[value] ?? value;
  return STATUS_LABELS[value] ?? value;
}

/**
 * One account's plan/role/status history, newest first.
 *
 * Only the three change actions count — the `user.updated` row written by the
 * same request is not a change to any of these fields. Rows belonging to other
 * accounts are ignored. Ties (several changes in one request, same millisecond)
 * keep reverse insertion order so the newest write still reads first.
 */
export function accountHistory(
  userId: string,
  rows: AccountAuditRow[],
  actorOf: (actorId: string) => { name?: string | null; email?: string | null } | null | undefined,
): AccountChangeEntry[] {
  const found: { entry: AccountChangeEntry; index: number }[] = [];
  rows.forEach((r, index) => {
    if (r.entityId !== userId) return;
    const kind = ACTION_KIND.get(r.action);
    if (!kind) return;
    const { from, to } = readEnds(r.detail);
    const actor = actorOf(r.actorId);
    found.push({
      index,
      entry: {
        at: r.createdAt,
        kind,
        actorId: r.actorId,
        actorName: adminActorLabel(actor),
        actorEmail: (actor?.email ?? '').trim() || null,
        from,
        to,
        fromLabel: labelOf(kind, from),
        toLabel: labelOf(kind, to),
      },
    });
  });
  return found
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.index - a.index)
    .map(f => f.entry);
}

/** How many recent ledger entries travel with each account group. */
export const RECENT_ENTRIES_PER_ACCOUNT = 20;

/** Account shape the grouper needs; the directory (or a stub) supplies it. */
export type AuditAccount = { id?: string; name?: string | null; email?: string | null };

/**
 * Group the whole ledger by the account it concerns.
 *
 * A row whose entity is the `user` record is about that user, so it belongs in
 * their group. Every other row (a sweep, a bank link, a settings change) has no
 * account column, so it is attributed to the actor who performed it — the same
 * person the Audit Trail already names. Groups are ordered by most recent
 * activity, and each carries the account's plan/role/status history computed
 * from the *whole* ledger, not just the rows that landed in the group.
 */
export function groupAuditByAccount(
  entries: AuditEntry[],
  accountOf: (userId: string) => AuditAccount | null | undefined,
): AccountAuditGroup[] {
  const byAccount = new Map<string, AuditEntry[]>();
  for (const e of entries) {
    const key = e.entity === 'user' ? e.entityId : e.actorId;
    const rows = byAccount.get(key);
    if (rows) rows.push(e);
    else byAccount.set(key, [e]);
  }

  return [...byAccount.entries()]
    .map(([userId, rows]) => {
      const sorted = rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const acct = accountOf(userId);
      return {
        userId,
        name: (acct?.name ?? '').trim() || 'Unknown account',
        email: (acct?.email ?? '').trim() || null,
        entryCount: rows.length,
        lastAt: sorted[0].createdAt,
        history: accountHistory(userId, entries, accountOf),
        entries: sorted.slice(0, RECENT_ENTRIES_PER_ACCOUNT),
      };
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.name.localeCompare(b.name));
}
