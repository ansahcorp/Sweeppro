/**
 * Pass-through money rail — the app never custodies funds.
 *
 * Every money movement is a two-phase MoneyInstruction:
 *   1. instruct  — record created 'instructed'; the amount (+fee) is RESERVED
 *                  against the source bank account so it can't be double-spent.
 *   2. settle    — the bank feed (provider sync / simulated rail) confirms the
 *                  movement; bank account mirrors are updated, ledger events
 *                  written, status → 'settled'.
 *   3. reverse   — a contradicting feed (rejection, wrong amount/account)
 *                  releases the reservation and marks 'reversed'/'failed'.
 *
 * Reservations expire after INSTRUCTION_TTL_MS so a stuck instruction can't
 * freeze funds forever. Wallet balances are read-only mirrors of bank
 * accounts — nothing in this module touches wallet.balance as truth.
 */
import crypto from 'node:crypto';
import { db, sha } from './store.js';
import { mirrorAccountPatch, mirrorInstructionInsert, mirrorInstructionUpdate } from './dataLayer.js';
import { recordMoneyEvent } from './walletLedger.js';
import type { BankAccount, MoneyInstruction, WalletTxType } from '@sweeppro/shared';
import { fmtMoney } from './moneyFmt.js';

export const INSTRUCTION_TTL_MS = 5 * 24 * 3600_000; // 5 days — reservation expiry

const nowIso = () => new Date().toISOString();

/** In-flight mirror writes — routes await flushRailWrites() before responding
 *  so read-your-writes holds for prisma-backed reads (GET /api/accounts etc.). */
const pendingRailWrites: Promise<unknown>[] = [];
function track(p: Promise<unknown> | void): void { if (p) pendingRailWrites.push(p); }
export async function flushRailWrites(): Promise<void> {
  await Promise.allSettled(pendingRailWrites.splice(0));
}

/** Active reservations against an account: 'instructed' out-legs still in flight. */
export function reservedForAccount(accountId: string): number {
  return db.moneyInstructions
    .filter(m => m.accountId === accountId && m.direction === 'out' && m.status === 'instructed')
    .reduce((s, m) => s + m.amount + m.feeAmount, 0);
}

/** Spendable balance on a bank account = mirrored balance − in-flight reservations. */
export function availableBalance(account: BankAccount): number {
  return Math.max(0, account.balance - reservedForAccount(account.id));
}

export function instructionsFor(userId: string): MoneyInstruction[] {
  return db.moneyInstructions.filter(m => m.userId === userId);
}

export interface InstructInput {
  userId: string;
  type: MoneyInstruction['type'];
  direction: 'out' | 'in';
  amount: number;
  currency: string;
  accountId?: string;                    // source (out) or destination (in) bank account
  refType?: MoneyInstruction['refType'];
  refId?: string;
  refLabel?: string;
  feeAmount?: number;
  feeCurrency?: string;
  idempotencyKey?: string;
  note?: string;
  /** Skip the unreserved-balance check — used when the funds are already
   *  committed by a parent reservation (e.g. an escrow-hold milestone payout). */
  allowReserved?: boolean;
}

/**
 * Create a money instruction. For 'out' legs the account must belong to the
 * user, match the currency, and have enough UNRESERVED balance. Returns the
 * instruction or an error string — callers map to HTTP responses.
 */
export function instructMoneyMovement(input: InstructInput): { instruction?: MoneyInstruction; error?: string } {
  const { userId, type, direction, amount, currency } = input;
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Amount must be positive' };
  const ccy = currency.toUpperCase();

  if (input.idempotencyKey) {
    const existing = db.moneyInstructions.find(m => m.idempotencyKey === input.idempotencyKey && m.userId === userId);
    if (existing) return { instruction: existing };
  }

  let account: BankAccount | undefined;
  if (input.accountId) {
    account = db.bankAccounts.find(a => a.id === input.accountId && a.userId === userId);
    if (!account) return { error: 'Bank account not found' };
    if ((account.currency || 'USD') !== ccy) {
      return { error: `Account is ${account.currency} but instruction is ${ccy}` };
    }
    if (direction === 'out' && !input.allowReserved) {
      const need = amount + (input.feeAmount ?? 0);
      const avail = availableBalance(account);
      if (need > avail) {
        return { error: `Insufficient available balance: ${fmtMoney(avail, ccy, 2)} unreserved (balance ${fmtMoney(account.balance, ccy, 2)}, ${fmtMoney(reservedForAccount(account.id), ccy, 2)} already committed to pending transfers)` };
      }
    }
  } else if (direction === 'out') {
    return { error: 'Outbound instructions require a source bank account' };
  }

  const mi: MoneyInstruction = {
    id: `mi${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
    userId, type, direction, amount, currency: ccy,
    feeAmount: input.feeAmount ?? 0, feeCurrency: input.feeCurrency ?? ccy,
    accountId: input.accountId, refType: input.refType, refId: input.refId, refLabel: input.refLabel,
    status: 'instructed', idempotencyKey: input.idempotencyKey,
    instructedAt: nowIso(),
    note: input.note,
    hash: sha(`${type}:${direction}:${amount}:${ccy}:${userId}:${Date.now()}`),
  };
  db.moneyInstructions.push(mi);
  track(mirrorInstructionInsert(mi));
  return { instruction: mi };
}

/**
 * Settle an instructed movement: the rail/ feed confirmed the money moved.
 * Applies the balance effect to the bank-account mirrors (the only place
 * balances live), writes the unified-ledger events, marks 'settled'.
 *
 * 'out' debits the source account; 'in' credits the receiving account.
 * Non-bank destinations (portfolios, venues, beneficiaries) have no mirror —
 * the debit/credit on the user side is the entire on-platform effect.
 */
export function settleInstruction(mi: MoneyInstruction, opts: { feedRef?: string; note?: string; interestAmount?: number; writeLedger?: boolean } = {}): MoneyInstruction {
  if (mi.status !== 'instructed') return mi;
  const acct = mi.accountId ? db.bankAccounts.find(a => a.id === mi.accountId) : undefined;
  const interest = opts.interestAmount ?? 0;

  if (mi.direction === 'out' && acct) {
    const total = mi.amount + mi.feeAmount;
    if (acct.balance < total) {
      // Feed says it moved but mirror can't cover it — treat as contradiction.
      return reverseInstruction(mi, 'feed-confirmed amount exceeds mirrored balance');
    }
    acct.balance = Math.round((acct.balance - total) * 100) / 100;
    track(mirrorAccountPatch(acct.id, { balance: acct.balance }));
  } else if (mi.direction === 'in' && acct) {
    acct.balance = Math.round((acct.balance + mi.amount + interest) * 100) / 100;
    track(mirrorAccountPatch(acct.id, { balance: acct.balance }));
  }

  // Unified-ledger trace events (never mutate wallet balances — mirrors only).
  // 'in' legs may carry interest: principal and interest are separate ledger
  // lines so revenue-share settlement can see the split.
  if (opts.writeLedger !== false) {
    const who = mi.refLabel ?? mi.refId ?? 'counterparty';
    const feedTag = opts.feedRef ? ` · ref ${opts.feedRef}` : '';
    if (mi.direction === 'in' && interest > 0) {
      recordMoneyEvent({ userId: mi.userId, type: 'sweep_in', amount: mi.amount, currency: mi.currency, counterparty: `${who}${feedTag}`, memo: mi.note ?? mi.type });
      mi.ledgerTxId = recordMoneyEvent({ userId: mi.userId, type: 'income_in', amount: interest, currency: mi.currency, counterparty: `Interest — ${who}${feedTag}`, memo: 'Investment interest returned' }).id;
    } else {
      const txType: WalletTxType = mi.type === 'sweep' ? (mi.direction === 'out' ? 'sweep_out' : 'sweep_in')
        : mi.type === 'repo' ? (mi.direction === 'out' ? 'repo_out' : 'repo_in')
        : mi.type === 'hold' ? 'escrow_lock'
        : mi.direction === 'out' ? 'send' : 'receive';
      mi.ledgerTxId = recordMoneyEvent({
        userId: mi.userId, type: txType, amount: mi.amount + (mi.direction === 'in' ? interest : 0), currency: mi.currency,
        counterparty: `${who}${feedTag}`,
        memo: mi.note ?? mi.type,
      }).id;
    }
  }

  mi.status = 'settled';
  mi.feedConfirmedAt = nowIso();
  mi.resolvedAt = mi.feedConfirmedAt;
  mi.interestAmount = interest || undefined;
  if (opts.note) mi.note = opts.note;
  mi.hash = sha(`${mi.id}|settled|${mi.feedConfirmedAt}`);
  track(mirrorInstructionUpdate(mi));
  return mi;
}

/**
 * Reduce an 'instructed' instruction's amount (e.g. an escrow hold shrinking
 * as milestones pay out). The reservation shrinks with it; status untouched.
 */
export function shrinkInstruction(mi: MoneyInstruction, delta: number): MoneyInstruction {
  if (mi.status !== 'instructed' || !(delta > 0)) return mi;
  mi.amount = Math.max(0, Math.round((mi.amount - delta) * 100) / 100);
  mi.hash = sha(`${mi.id}|shrink|${mi.amount}|${Date.now()}`);
  track(mirrorInstructionUpdate(mi));
  return mi;
}

/** Mark an instruction failed/reversed — releases the reservation. */
export function reverseInstruction(mi: MoneyInstruction, reason: string): MoneyInstruction {
  if (mi.status !== 'instructed') return mi;
  mi.status = 'reversed';
  mi.resolvedAt = nowIso();
  mi.note = `${mi.note ? mi.note + ' · ' : ''}reversed: ${reason}`;
  mi.hash = sha(`${mi.id}|reversed|${mi.resolvedAt}`);
  track(mirrorInstructionUpdate(mi));
  return mi;
}

export function failInstruction(mi: MoneyInstruction, reason: string): MoneyInstruction {
  if (mi.status !== 'instructed') return mi;
  mi.status = 'failed';
  mi.resolvedAt = nowIso();
  mi.note = `${mi.note ? mi.note + ' · ' : ''}failed: ${reason}`;
  mi.hash = sha(`${mi.id}|failed|${mi.resolvedAt}`);
  track(mirrorInstructionUpdate(mi));
  return mi;
}

/** Expire 'instructed' reservations older than the TTL — funds unfreeze. */
export function expireStaleInstructions(): number {
  const cutoff = Date.now() - INSTRUCTION_TTL_MS;
  let n = 0;
  for (const mi of db.moneyInstructions) {
    if (mi.status === 'instructed' && new Date(mi.instructedAt).getTime() < cutoff) {
      mi.status = 'expired';
      mi.resolvedAt = nowIso();
      mi.hash = sha(`${mi.id}|expired|${mi.resolvedAt}`);
      track(mirrorInstructionUpdate(mi));
      n++;
    }
  }
  return n;
}
