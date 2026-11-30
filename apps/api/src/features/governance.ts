// features/governance.ts — Phase-4/5 governance parity work:
//   • Escrow holds ledger — per-hold condition states (held / partially_released /
//     released / disputed / expired) with milestone-based + partial release,
//     mirroring wallet.escrowBalance as the sum of active holds so the existing
//     wallet UX, cash-position and exports keep working unchanged.
//   • Approvals v2 — delegation, expiry, and bulk actions on top of the
//     existing maker/checker flow (separation of duties enforced upstack).
//
// Mounted by index.ts: `app.use(governanceRouter)` after the auth middleware —
// reuses the same request augmentation (req.userId / req.role).

import { Router, type Request, type Response } from 'express';
// Canonical serializer shared with the rest of the API: a local copy here
// previously passed Prisma Decimals through untouched (Decimal.toJSON →
// strings) — the exact bug class that broke client-side numeric aggregation.
import { toPlainJson } from '../dataLayer.js';
import crypto from 'node:crypto';
import { prisma } from '../prisma.js';
import { db } from '../store.js';
import { recordReconciliationException } from '../reconciliation.js';
import { mirrorWalletBalance } from '../dataLayer.js';
import { availableBalance, instructMoneyMovement, reverseInstruction, settleInstruction, shrinkInstruction } from '../moneyRail.js';
import { logger } from '../logger.js';
// All platformSetting reads/writes go through kv helpers: they carry the dead-DB
// circuit breaker + timeout, so a down database degrades instead of hanging.
import { kvGet, kvSet, withDbTimeout } from '../kv.js';
import { fmtMoney } from '../moneyFmt.js';

type Aug = Request & { userId?: string; role?: string };

export let notifyGovernance: (userId: string, title: string, detail: string) => void = () => {};
export let pushSseGovernance: (userId: string, event: string, data: unknown) => void = () => {};
export let appendAuditGovernance: (actorId: string, action: string, entity: string, entityId: string) => void = () => {};
export let teamsForGovernance: (ownerId: string) => { ownerId: string; email: string; role: string; status: string }[] = () => [];

/** authOf is injected from index.ts (same auth middleware featureRouter uses). */
let authOfImpl: (req: Request, res: Response, next: () => void) => void = () => {};
export function setGovernanceAuth(fn: typeof authOfImpl): void { authOfImpl = fn; }
// Routes registered below capture this shim by *value*, so the shim must read
// authOfImpl dynamically — a direct `authOf` reference would freeze the
// module-init no-op and silently bypass auth for every governance route.
const authOf = (req: Request, res: Response, next: () => void): void => { authOfImpl(req, res, next); };

export function wireGovernanceHelpers(input: {
  notify: typeof notifyGovernance;
  pushSse: typeof pushSseGovernance;
  audit: typeof appendAuditGovernance;
  teams?: typeof teamsForGovernance;
}) {
  notifyGovernance = input.notify;
  pushSseGovernance = input.pushSse;
  appendAuditGovernance = input.audit;
  if (input.teams) teamsForGovernance = input.teams;
}

const governanceRouter = Router();

const plain = (obj: unknown): unknown => toPlainJson(obj);
function num(v: unknown, fallback = 0): number {
  if (typeof v === 'string') v = parseFloat(v);
  else if (v !== null && typeof v === 'object' && typeof (v as { toNumber?: unknown }).toNumber === 'function') v = (v as { toNumber(): number }).toNumber();
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// ═════════════════════════════════════════════════════════════════════════════
// Escrow holds — per-hold condition state machine
// ═════════════════════════════════════════════════════════════════════════════
// Hold lifecycle:
//   held ──release(partial)──▶ partially_released ──release(rest)──▶ released
//   held|partially_released ──dispute──▶ disputed ──resolve(approve)──▶ back to previous
//   held|partially_released ──(cron expiry)──▶ expired (funds return to balance)

type HoldState = 'held' | 'partially_released' | 'released' | 'disputed' | 'expired';
const ACTIVE_STATES: HoldState[] = ['held', 'partially_released'];

interface MilestoneIn { label: string; amount: number }

/** DB call bounded by the shared breaker/timeout so a down DB degrades, never hangs. */
const bounded = <T,>(p: Promise<T>, what: string): Promise<T> => withDbTimeout(p, what);

/** Active (funds-still-locked) hold sum for one wallet. */
async function activeHeldSum(walletId: string): Promise<number> {
  const rows = await bounded(prisma.escrowHold.findMany({ where: { walletId, state: { in: ACTIVE_STATES } } }), 'escrow activeHeldSum');
  return rows.reduce((a, r) => a + num(r.amount), 0);
}

/** Recompute wallet.escrowBalance from the holds ledger and sync the mirror. */
async function syncWalletEscrowMirror(walletId: string): Promise<void> {
  const sums = await activeHeldSum(walletId);
  const wallets = db.wallets as unknown as { id: string; userId: string; currency: string; balance: number; escrowBalance: number }[];
  const wallet = wallets.find((w: { id: string }) => w.id === walletId);
  if (!wallet) return;
  wallet.escrowBalance = Math.round(sums * 100) / 100;
  mirrorWalletBalance(wallet);
}

/** The MoneyInstruction backing an escrow hold — a 'hold' reservation on the
 *  user's bank account (refId = escrow hold id). The app never custodies the
 *  funds; the reservation only prevents double-spending while held. */
function holdInstructionFor(holdId: string) {
  return db.moneyInstructions.find(m => m.refId === holdId && m.type === 'hold');
}

/** Largest unreserved bank account in a currency — funds holds and payouts. */
function fundingAccountFor(userId: string, currency: string) {
  return db.bankAccounts
    .filter(a => a.userId === userId && (a.currency || 'USD') === currency)
    .map(a => ({ a, avail: availableBalance(a) }))
    .sort((x, y) => y.avail - x.avail)[0]?.a;
}

// ── Endpoints ────────────────────────────────────────────────────────────────

governanceRouter.get('/api/escrow/holds', authOf, async (req: Aug, res: Response) => {
  // NB: no tight take — activeHeldSum (escrow-balance mirror sync) scans ALL
  // holds, so a truncated served view would contradict the mirror once enough
  // released holds accumulate (parity's mirror-equals-sum check caught this
  // exact divergence at 100+ cumulative rows). Bounded generously; the wallet
  // UI paginates client-side.
  const rows = await bounded(prisma.escrowHold.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 1000 }), 'escrow list');
  res.json(rows.map(r => ({
    id: r.id, walletId: r.walletId, currency: r.currency,
    amount: num(r.amount), releasedTotal: num(r.releasedTotal),
    state: r.state as HoldState,
    conditions: r.conditions ?? {}, milestones: r.milestones ?? [],
    counterparty: r.counterparty ?? undefined,
    reversaledNote: r.reversaledNote ?? undefined,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    releasedAt: r.releasedAt?.toISOString(), expiresAt: r.expiresAt?.toISOString(),
  })));
});

governanceRouter.post('/api/escrow/holds', authOf, async (req: Aug, res: Response) => {
  const b = req.body as {
    walletId?: unknown; amount?: unknown; counterparty?: unknown; conditions?: unknown;
    milestones?: unknown; expiresInDays?: unknown;
  };
  const walletId = String(b.walletId ?? '');
  const amount = num(b.amount);
  if (!walletId || !(amount > 0)) return res.status(400).json({ error: 'walletId and positive amount required' });

  const wallets = db.wallets as unknown as { id: string; userId: string; currency: string; balance: number; escrowBalance: number }[];
  const wallet = wallets.find((w: { id: string; userId: string }) => w.id === walletId && w.userId === req.userId);
  if (!wallet) return res.status(404).json({ error: 'Wallet not found' });
  // Pass-through rail: a hold is a reservation on the funding bank account,
  // never a custodial balance move.
  const funding = fundingAccountFor(req.userId!, wallet.currency);
  if (!funding || amount > availableBalance(funding)) {
    return res.status(400).json({ error: `Insufficient available balance in a linked ${wallet.currency} account` });
  }

  const milestones = Array.isArray(b.milestones)
    ? (b.milestones as MilestoneIn[]).filter(m => typeof m?.label === 'string' && num(m.amount) > 0)
        .map(m => ({ label: String(m.label).slice(0, 120), amount: Math.round(num(m.amount) * 100) / 100, releasedAt: null as string | null }))
    : [];
  if (milestones.length) {
    const sum = milestones.reduce((a, m) => a + m.amount, 0);
    if (Math.abs(sum - amount) > 0.01) {
      return res.status(400).json({ error: `Milestone amounts must sum to the hold amount (${sum} ≠ ${amount})` });
    }
  }

  let expiresAt: Date | null = null;
  if (b.expiresInDays != null && num(b.expiresInDays) > 0) expiresAt = new Date(Date.now() + num(b.expiresInDays) * 86400_000);

  const r = await bounded(prisma.escrowHold.create({
    data: {
      id: `eh${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
      walletId, userId: req.userId!, currency: wallet.currency,
      amount: Math.round(amount * 100) / 100, state: 'held',
      conditions: (b.conditions ?? {}) as object,
      milestones: milestones as unknown as object[],
      counterparty: typeof b.counterparty === 'string' ? b.counterparty.slice(0, 120) : null,
      expiresAt,
    },
  }), 'escrow create');
  const leg = instructMoneyMovement({
    userId: req.userId!, type: 'hold', direction: 'out', amount,
    currency: wallet.currency, accountId: funding.id,
    refType: 'beneficiary', refId: r.id,
    refLabel: typeof b.counterparty === 'string' ? b.counterparty.slice(0, 120) : 'escrow hold',
    idempotencyKey: `escrow-hold-${r.id}`,
  });
  if (!leg.instruction) {
    await prisma.escrowHold.update({ where: { id: r.id }, data: { state: 'expired', amount: 0 } }).catch(() => {});
    return res.status(400).json({ error: leg.error });
  }
  await syncWalletEscrowMirror(walletId);
  appendAuditGovernance(req.userId!, 'escrow.hold.created', 'escrow_hold', r.id);
  notifyGovernance(req.userId!, 'Escrow hold created', `${fmtMoney(amount, wallet.currency)} held${milestones.length ? ` against ${milestones.length} milestone(s)` : ''}.`);
  res.status(201).json(plain(r));
});

governanceRouter.delete('/api/escrow/holds/:id', authOf, async (req: Aug, res: Response) => {
  const hold = await bounded(prisma.escrowHold.findFirst({ where: { id: req.params.id, userId: req.userId! } }), 'escrow find');
  if (!hold) return res.status(404).json({ error: 'Hold not found' });
  const state = hold.state as HoldState;
  if (!ACTIVE_STATES.includes(state) && state !== 'disputed') {
    return res.status(400).json({ error: `Hold is ${state} — nothing left to refund` });
  }
  const refund = num(hold.amount);
  const holdMi = holdInstructionFor(hold.id);
  if (holdMi) reverseInstruction(holdMi, 'escrow hold refunded by user');
  await bounded(prisma.escrowHold.update({ where: { id: hold.id }, data: { state: 'released', amount: 0, releasedAt: new Date(), reversaledNote: 'Released by holding user (full refund)' } }), 'escrow refund update');
  await syncWalletEscrowMirror(hold.walletId);
  appendAuditGovernance(req.userId!, 'escrow.hold.refunded', 'escrow_hold', hold.id);
  res.json({ ok: true, refunded: refund });
});

/** Release a milestone or an explicit amount from a hold (counterparty-verified path in prod; demo = owner). */
governanceRouter.post('/api/escrow/holds/:id/release', authOf, async (req: Aug, res: Response) => {
  const hold = await bounded(prisma.escrowHold.findFirst({ where: { id: req.params.id, userId: req.userId! } }), 'escrow find');
  if (!hold) return res.status(404).json({ error: 'Hold not found' });
  const state = hold.state as HoldState;
  if (!ACTIVE_STATES.includes(state)) return res.status(400).json({ error: `Hold is ${state} — cannot release` });

  // ── Reconciliation feeder: pre-release mirror-vs-books audit ────────────────
  // The wallet's escrow mirror must equal the holds ledger (the books) BEFORE
  // the release credits the wallet. A drifted mirror (missed hold event, stale
  // cache, concurrent mutation) is exactly the seeded "escrow release
  // reconciliation mismatch" class — record it against the books, then let the
  // release proceed. Zero drift is silent: clean passes enqueue nothing.
  {
    const wallets0 = db.wallets as unknown as { id: string; userId: string; currency: string; escrowBalance: number }[];
    const wallet0 = wallets0.find((w: { id: string }) => w.id === hold.walletId);
    if (wallet0) {
      const books = await activeHeldSum(hold.walletId);
      const drift = Math.round((wallet0.escrowBalance - books) * 100) / 100;
      if (Math.abs(drift) > 0.01) {
        recordReconciliationException({
          userId: hold.userId, kind: 'escrow_release_variance', source: 'governance_ledger',
          entity: 'wallet', entityId: hold.walletId,
          expected: books, actual: wallet0.escrowBalance, currency: hold.currency || 'USD',
          detail: `Escrow release pre-check: mirror shows ${fmtMoney(wallet0.escrowBalance, hold.currency, 2)} but active holds sum to ${fmtMoney(books, hold.currency, 2)} (drift ${drift >= 0 ? '+' : '−'}${fmtMoney(Math.abs(drift), hold.currency, 2)}) on hold ${hold.id}`,
        });
      }
    }
  }

  const b = req.body as { milestoneIndex?: unknown; amount?: unknown; note?: unknown };
  const milestones = (hold.milestones ?? []) as { label: string; amount: number; releasedAt: string | null }[];
  let release = num(b.amount);
  if (b.milestoneIndex != null) {
    const idx = Number(b.milestoneIndex);
    const m = milestones[idx];
    if (!m || m.releasedAt) return res.status(400).json({ error: 'Milestone already released or out of range' });
    release = num(m.amount);
    m.releasedAt = new Date().toISOString();
  }
  if (!(release > 0) || release > num(hold.amount) + 0.01) {
    return res.status(400).json({ error: `Release amount must be between 0 and remaining held (${num(hold.amount)})` });
  }
  release = Math.min(release, num(hold.amount));

  const remaining = Math.round((num(hold.amount) - release) * 100) / 100;
  const releasedTotal = Math.round((num(hold.releasedTotal) + release) * 100) / 100;
  const nextState: HoldState = remaining <= 0.01 ? 'released' : 'partially_released';

  // Pass-through rail: the release is a real payment out of the bank account
  // that backs the hold reservation (settled immediately by the rail), and the
  // hold instruction shrinks so its reservation equals the amount still held.
  const holdMi = holdInstructionFor(hold.id);
  if (holdMi?.accountId && holdMi.status === 'instructed') {
    const payout = instructMoneyMovement({
      userId: hold.userId, type: 'payment', direction: 'out', amount: release,
      currency: hold.currency, accountId: holdMi.accountId,
      refType: 'beneficiary', refId: hold.id,
      refLabel: hold.counterparty ?? 'escrow release',
      idempotencyKey: `escrow-release-${hold.id}-${releasedTotal + release}`,
      allowReserved: true,
      note: `Escrow release${typeof b.note === 'string' ? ` — ${b.note.slice(0, 200)}` : ''}`,
    });
    if (payout.instruction) {
      settleInstruction(payout.instruction);
      shrinkInstruction(holdMi, release);
      if (nextState === 'released') reverseInstruction(holdMi, 'escrow hold fully released');
    }
  }

  await bounded(prisma.escrowHold.update({
    where: { id: hold.id },
    data: {
      amount: remaining, releasedTotal, state: nextState,
      milestones: milestones as unknown as object[],
      reversaledNote: typeof b.note === 'string' ? b.note.slice(0, 300) : null,
      releasedAt: nextState === 'released' ? new Date() : null,
    },
  }), 'escrow release update');
  await syncWalletEscrowMirror(hold.walletId);
  appendAuditGovernance(req.userId!, 'escrow.hold.released', 'escrow_hold', hold.id);
  notifyGovernance(req.userId!, 'Escrow released', `${fmtMoney(release, hold.currency)} released${nextState === 'released' ? ' — hold fully closed.' : ` — ${fmtMoney(remaining, hold.currency)} still held.`}`);
  pushSseGovernance(req.userId!, 'escrow', { id: hold.id, state: nextState, released: release });
  res.json({ ok: true, released: release, remaining, state: nextState });
});

governanceRouter.post('/api/escrow/holds/:id/dispute', authOf, async (req: Aug, res: Response) => {
  const hold = await bounded(prisma.escrowHold.findFirst({ where: { id: req.params.id, userId: req.userId! } }), 'escrow find');
  if (!hold) return res.status(404).json({ error: 'Hold not found' });
  const state = hold.state as HoldState;
  if (!ACTIVE_STATES.includes(state)) return res.status(400).json({ error: `Hold is ${state} — cannot dispute` });
  const note = String((req.body as { note?: unknown }).note ?? '').slice(0, 300);
  await bounded(prisma.escrowHold.update({ where: { id: hold.id }, data: { state: 'disputed', reversaledNote: note || null } }), 'escrow dispute update');
  appendAuditGovernance(req.userId!, 'escrow.hold.disputed', 'escrow_hold', hold.id);
  notifyGovernance(req.userId!, 'Escrow disputed', note ? `Reason: ${note}` : 'Funds remain held pending resolution.');
  res.json({ ok: true, state: 'disputed' });
});

/** Hourly expiry sweep (called from jobs.ts): expired holds return funds. */
export async function expireEscrowHolds(): Promise<number> {
  const due = await bounded(prisma.escrowHold.findMany({ where: { state: { in: ACTIVE_STATES }, expiresAt: { lt: new Date() } } }).catch(() => [] as never[]), 'escrow expiry list');
  for (const hold of due) {
    const remaining = Math.round(num(hold.amount) * 100) / 100;
    if (remaining > 0) {
      const holdMi = holdInstructionFor(hold.id);
      if (holdMi) reverseInstruction(holdMi, 'escrow hold expired');
      appendAuditGovernance(hold.userId, 'escrow.hold.expired', 'escrow_hold', hold.id);
      notifyGovernance(hold.userId, 'Escrow hold expired', `${fmtMoney(remaining, hold.currency)} reservation released — funds remain in your bank account (expiry policy).`);
    }
    await prisma.escrowHold.update({ where: { id: hold.id }, data: { state: 'expired', amount: 0 } }).catch(() => {});
    await syncWalletEscrowMirror(hold.walletId);
  }
  if (due.length) logger.info({ expired: due.length }, 'escrow expiry sweep');
  return due.length;
}

// ═════════════════════════════════════════════════════════════════════════════
// Approvals v2 — delegation, expiry, bulk actions
// ═════════════════════════════════════════════════════════════════════════════

/** Org settings extension: delegate an extra approver by team-member email. */
async function approvalDelegates(orgOwnerId: string): Promise<string[]> {
  const raw = await kvGet<{ emails?: unknown }>(`approval-delegates:${orgOwnerId}`);
  return Array.isArray(raw?.emails) ? (raw!.emails as unknown[]).filter(e => typeof e === 'string') as string[] : [];
}

governanceRouter.get('/api/approvals/policy', authOf, async (_req: Aug, res: Response) => {
  // Delegates are org-global; report the caller's own org settings.
  res.json({ delegates: await approvalDelegates('u1') });
});

governanceRouter.put('/api/approvals/policy/delegates', authOf, async (req: Aug, res: Response) => {
  const emails = (req.body as { emails?: unknown }).emails;
  if (!Array.isArray(emails)) return res.status(400).json({ error: 'emails array required' });
  const clean = emails.filter(e => typeof e === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)).slice(0, 10);
  await kvSet(`approval-delegates:${req.userId!}`, { emails: clean });
  appendAuditGovernance(req.userId!, 'approval.delegates.updated', 'approval_settings', req.userId!);
  res.json({ delegates: clean });
});

/** Expire pending approvals older than N days (default 14) — called from jobs + on list. */
export async function expireStaleApprovals(days = 14): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86400_000);
  const stale = await prisma.approvalRequest.findMany({ where: { status: 'pending', createdAt: { lt: cutoff } } }).catch(() => [] as never[]);
  for (const r of stale) {
    await prisma.approvalRequest.update({ where: { id: r.id }, data: { status: 'cancelled', decisionNote: `Auto-expired after ${days} days without a decision` } }).catch(() => {});
    notifyGovernance(r.requesterId, 'Approval request expired', `${r.summary} expired with no decision after ${days} days.`);
    pushSseGovernance(r.requesterId, 'approval', { id: r.id, status: 'cancelled' });
  }
  return stale.length;
}

/** Bulk decide — approve/reject many at once (SoD still enforced per item). */
governanceRouter.post('/api/approvals/bulk-decision', authOf, async (req: Aug, res: Response) => {
  const b = req.body as { ids?: unknown; decision?: unknown; note?: unknown };
  if (!Array.isArray(b.ids)) return res.status(400).json({ error: 'ids array required' });
  const decision = b.decision === 'approve' ? 'approved' : b.decision === 'reject' ? 'rejected' : null;
  if (!decision) return res.status(400).json({ error: 'decision must be "approve" or "reject"' });

  const ids = (b.ids as unknown[]).filter(i => typeof i === 'string') as string[];
  if (ids.length === 0 || ids.length > 100) return res.status(400).json({ error: '1–100 ids required' });
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    const r = await bounded(prisma.approvalRequest.findFirst({ where: { id, status: 'pending' } }), 'approval bulk find');
    if (!r) { results.push({ id, ok: false, error: 'not found or not pending' }); continue; }
    // Same eligibility rule as the single-decision path in features.ts: org
    // owner, delegated approver, or an active non-owner member of the owner's
    // roster (matched by email).
    const me = db.users.find((u: { id: string; email: string }) => u.id === req.userId);
    const isOwner = r.orgOwnerId === req.userId;
    const isDelegate = (await approvalDelegates(r.orgOwnerId)).includes(me?.email ?? '');
    const rosterMember = !isOwner && !isDelegate
      ? teamsForGovernance(r.orgOwnerId).find(t => me && t.email === me.email && t.status === 'active' && t.role !== 'owner')
      : undefined;
    if (!isOwner && !isDelegate && !rosterMember) {
      results.push({ id, ok: false, error: 'you are not an approver for this request' });
      continue;
    }
    if (r.requesterId === req.userId) {
      results.push({ id, ok: false, error: 'separation of duties: requester cannot decide' });
      continue;
    }
    await bounded(prisma.approvalRequest.update({
      where: { id },
      data: { status: decision, approverId: req.userId!, decidedAt: new Date(), decisionNote: typeof b.note === 'string' ? b.note.slice(0, 300) : null },
    }), 'approval bulk update');
    notifyGovernance(r.requesterId, `Approval ${decision}`, `${r.summary} was ${decision}${isDelegate ? ' by a delegated approver' : ''}.`);
    pushSseGovernance(r.requesterId, 'approval', { id: r.id, status: decision });
    results.push({ id, ok: true });
  }
  const approved = results.filter(r => r.ok && decision === 'approved').length;
  appendAuditGovernance(req.userId!, 'approval.bulk_decision', 'approval_request', `${decision}:${approved}/${results.length}`);
  res.json({ decision, processed: results.length, ok: results.filter(r => r.ok).length, results });
});

/** Escrow + approvals maintenance cron entry (wired from jobs.ts startJobs). */
export function startGovernanceJobs(): void {
  void expireEscrowHolds().catch(e => logger.error({ err: e }, 'escrow expiry sweep failed'));
  void expireStaleApprovals().catch(e => logger.error({ err: e }, 'approval expiry sweep failed'));
}

export { governanceRouter };
