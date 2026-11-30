// Unified data layer.
//
// The API keeps business state in typed in-memory collections (the `db` store)
// that are persisted to a JSON file, while mutations from HTTP routes are also
// written through to MySQL via Prisma. Historically some routes wrote only to
// Prisma and some only to memory, which caused split-brain bugs (e.g. the
// manual-sweep route debited balances in MySQL while wallet/CSV/repo routes
// still read the stale in-memory copy).
//
// This module makes the invariant explicit and mechanical:
//
//   1. HYDRATE  — at boot, MySQL rows are merged into the memory mirror
//                 (existing rows updated in place by id, new rows appended).
//                 Memory rows that do not exist in MySQL (demo/test data)
//                 survive, so the app keeps working with or without a DB.
//   2. MIRROR   — every mutating route calls the matching `mirror*` helper,
//                 which writes to MySQL (when reachable) AND updates the
//                 in-memory collections the other routes read.
//
// All helpers are resilient: when MySQL is unreachable (no DATABASE_URL,
// connection refused, timeout) they degrade to memory-only and trip the same
// circuit breaker the kv layer uses, so no route ever hangs on a dead DB.

import { prisma } from './prisma.js';
import { db } from './store.js';
import { withDbTimeout, dbHealthy } from './kv.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { Decimal } from '@prisma/client/runtime/library.js';
import type {
  BankAccount, MoneyInstruction, Portfolio, SweepRule, SweepTransaction, User, Wallet, WalletTransaction,
} from '@sweeppro/shared';

function dbEnabled(): boolean {
  return !!process.env.DATABASE_URL && !process.env.DB_DISABLED;
}

/** True when MySQL is considered reachable (breaker not tripped). */
export function dbLive(): boolean {
  return dbEnabled() && dbHealthy();
}

// ── serialisation helpers ─────────────────────────────────────────────────────

/** JSON-safe a Prisma row: Decimal → number, Date → ISO string. */
function ser(row: unknown): any {
  return JSON.parse(JSON.stringify(row, (_k, v) => {
    if (v !== null && typeof v === 'object') {
      const ctor = (v as { constructor?: { name?: string } }).constructor?.name;
      if (ctor === 'Decimal') return parseFloat(String(v));
      if (ctor === 'Date') return new Date(v as Date).toISOString();
    }
    return v;
  }));
}

/**
 * JSON-safe any value for a response boundary — the canonical serializer.
 * Decimal → number, Date → ISO string, bigint → string. Other routes and
 * feature modules delegate here so no boundary leaks a Prisma Decimal as a
 * string while a sibling route returns the same field as a number.
 *
 * NOTE: this must be a manual deep walk, not a JSON.stringify replacer — the
 * replacer runs AFTER Decimal.toJSON(), by which point the value is already
 * the string the leak we guard against.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toPlainJson(value: unknown): any {
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  // instanceof, not constructor.name: the prisma client bundle minifies the
  // class, so a name check sees 'i' and lets Decimals slip through the walk.
  if (value instanceof Decimal) return parseFloat(String(value));
  if (Array.isArray(value)) return value.map(toPlainJson);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'constructor') continue; // minified Decimal instances enumerate a bogus own key
    out[k] = toPlainJson(v);
  }
  return out;
}

const n = (v: unknown, fallback = 0): number => {
  const x = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(x) ? x : fallback;
};
const iso = (v: unknown, fallback?: string): string | undefined => {
  if (v == null) return fallback;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
};

/** Merge incoming rows into a memory array by id: update in place or append. */
function mergeById<T extends { id: string }>(arr: T[], incoming: T[], merge?: (cur: T, inc: T) => void): void {
  for (const inc of incoming) {
    const cur = arr.find(x => x.id === inc.id);
    if (cur) (merge ?? ((c: T, i: T) => Object.assign(c as object, i)))(cur, inc);
    else arr.push(inc);
  }
}

// ── row mappers: Prisma row → shared type shape ──────────────────────────────

function mapUser(r: any): User {
  return {
    id: r.id, name: r.name, email: r.email, role: r.role, organization: r.organization,
    createdAt: iso(r.createdAt) ?? new Date().toISOString(), status: r.status,
  };
}

function mapAccount(r: any): BankAccount {
  return {
    id: r.id, userId: r.userId,
    provider: (r.provider ?? 'internal') as BankAccount['provider'],
    institutionName: r.institutionName ?? r.bank ?? 'Unknown',
    accountName: r.accountName ?? r.name ?? 'Account',
    mask: r.mask ?? '',
    currency: r.currency ?? 'USD',
    balance: n(r.balance),
    linkedAt: iso(r.linkedAt, iso(r.createdAt) ?? new Date().toISOString())!,
    mode: (r.mode ?? 'live') as BankAccount['mode'],
    health: (r.health ?? 'healthy') as BankAccount['health'],
    lastSyncAt: iso(r.lastSyncAt, iso(r.updatedAt) ?? new Date().toISOString())!,
    purpose: Array.isArray(r.purpose) ? r.purpose : ['source', 'destination'],
    verified: !!r.verified,
    dailyTransferLimit: n(r.dailyTransferLimit, 1_000_000),
    monthlyTransferLimit: n(r.monthlyTransferLimit, 5_000_000),
    singleTransferLimit: n(r.singleTransferLimit, 250_000),
  };
}

function mapPortfolio(r: any): Portfolio {
  return {
    id: r.id, name: r.name, code: r.code ?? undefined, type: r.type ?? 'money_market',
    managerId: r.managerId ?? 'm1', targetApy: n(r.targetApy),
    riskLevel: (r.riskLevel ?? 'medium') as Portfolio['riskLevel'], riskScore: r.riskScore ?? 3,
    capacity: n(r.capacity), utilized: n(r.utilized),
    minInvestment: n(r.minInvestment, 10_000), maxPerClient: r.maxPerClient == null ? undefined : n(r.maxPerClient),
    softClosePct: r.softClosePct ?? 90, liquidityDays: r.liquidityDays ?? 1,
    instruments: Array.isArray(r.instruments) ? r.instruments : ['T-Bills'],
    strategy: r.strategy ?? undefined, minCreditRating: r.minCreditRating ?? undefined,
    avgDurationDays: r.avgDurationDays ?? undefined,
    managementFeePct: r.managementFeePct == null ? 0.25 : n(r.managementFeePct),
    exitFeePct: r.exitFeePct == null ? 0 : n(r.exitFeePct),
    benchmark: r.benchmark ?? undefined, custodian: r.custodian ?? undefined,
    investorCount: r.investorCount ?? 0, status: (r.status ?? 'open') as Portfolio['status'],
  };
}

function mapRule(r: any): SweepRule {
  return {
    id: r.id, userId: r.userId, name: r.name, accountId: r.accountId, portfolioId: r.portfolioId,
    allocations: Array.isArray(r.allocations) ? r.allocations : undefined,
    triggerType: (r.triggerType ?? 'threshold') as SweepRule['triggerType'],
    targetBalance: r.targetBalance == null ? undefined : n(r.targetBalance),
    maxBalance: r.maxBalance == null ? undefined : n(r.maxBalance),
    threshold: n(r.threshold), minBalance: n(r.minBalance), maxSweepAmount: n(r.maxSweepAmount),
    schedule: (r.schedule ?? 'daily') as SweepRule['schedule'], timeOfDay: r.timeOfDay ?? '18:00',
    weekdaysOnly: r.weekdaysOnly ?? true,
    retainBuffer: n(r.retainBuffer),
    riskTolerance: (r.riskTolerance ?? 'moderate') as SweepRule['riskTolerance'],
    active: r.active ?? true, createdAt: iso(r.createdAt) ?? new Date().toISOString(),
    lastRunAt: iso(r.lastRunAt),
  };
}

function mapSweep(r: any): SweepTransaction {
  return {
    id: r.id, userId: r.userId, accountId: r.accountId, portfolioId: r.portfolioId,
    ruleId: r.ruleId ?? undefined, amount: n(r.amount), interestAmount: n(r.interestAmount),
    sharePct: r.sharePct == null ? undefined : n(r.sharePct),
    status: (r.status ?? 'pending') as SweepTransaction['status'],
    sweptOutAt: iso(r.sweptOutAt) ?? new Date().toISOString(),
    returnedAt: r.returnedAt == null ? undefined : iso(r.returnedAt),
    hash: r.hashChain ?? '',
  };
}

function mapWallet(r: any): Wallet {
  return {
    id: r.id, userId: r.userId, currency: r.currency ?? 'USD', label: 'Wallet',
    balance: n(r.balance), escrowBalance: 0,
  };
}

function mapMoneyInstruction(r: any): MoneyInstruction {
  return {
    id: r.id, userId: r.userId,
    type: (r.type ?? 'sweep') as MoneyInstruction['type'],
    direction: (r.direction ?? 'out') as MoneyInstruction['direction'],
    amount: n(r.amount), currency: r.currency ?? 'USD',
    feeAmount: n(r.feeAmount), feeCurrency: r.feeCurrency ?? 'USD',
    interestAmount: n(r.interestAmount) || undefined,
    accountId: r.accountId ?? undefined,
    refType: r.refType ?? undefined, refId: r.refId ?? undefined,
    refLabel: r.refLabel ?? undefined,
    status: (r.status ?? 'instructed') as MoneyInstruction['status'],
    idempotencyKey: r.idempotencyKey ?? undefined,
    instructedAt: iso(r.instructedAt) ?? new Date().toISOString(),
    feedConfirmedAt: iso(r.feedConfirmedAt) ?? undefined,
    resolvedAt: iso(r.resolvedAt) ?? undefined,
    note: r.note ?? undefined,
    hash: r.hash ?? '',
  };
}

function mapWalletTx(r: any): WalletTransaction {
  const w = db.wallets.find(x => x.id === r.walletId);
  return {
    id: r.id, walletId: r.walletId, userId: w?.userId ?? r.userId ?? '',
    type: (r.type ?? 'receive') as WalletTransaction['type'],
    amount: n(r.amount), currency: r.currency ?? 'USD',
    counterparty: r.note ?? 'Transfer', hash: '',
    createdAt: iso(r.createdAt) ?? new Date().toISOString(),
  };
}

// ── hydration ────────────────────────────────────────────────────────────────

/**
 * Merge MySQL rows into the in-memory mirror. Rows are matched by id:
 * existing memory rows are updated in place (preserving object references
 * other code may hold), unknown ids are appended. Memory-only rows (demo
 * data, offline-created records) are left untouched.
 */
export async function hydrateFromDb(): Promise<void> {
  if (!dbEnabled()) return;
  try {
    const [users, wallets, accounts, portfolios, rules, sweeps, walletTxs, moneyInstr] = await Promise.all([
      withDbTimeout(prisma.user.findMany(), 'hydrate users'),
      withDbTimeout(prisma.wallet.findMany(), 'hydrate wallets'),
      withDbTimeout(prisma.bankAccount.findMany(), 'hydrate accounts'),
      withDbTimeout(prisma.portfolio.findMany(), 'hydrate portfolios'),
      withDbTimeout(prisma.sweepRule.findMany(), 'hydrate rules'),
      withDbTimeout(prisma.sweepTransaction.findMany({ orderBy: { sweptOutAt: 'asc' } }), 'hydrate sweeps'),
      withDbTimeout(prisma.walletTransaction.findMany({ orderBy: { createdAt: 'asc' } }), 'hydrate wallet txs'),
      withDbTimeout(prisma.moneyInstruction.findMany(), 'hydrate money instructions'),
    ]);

    mergeById(db.users as unknown as User[], ser(users).map(mapUser));
    // Wallets: keep the memory escrowBalance when updating an existing row
    // (the DB schema has no escrow column — escrow lives in memory only).
    mergeById<Wallet>(db.wallets as unknown as Wallet[], ser(wallets).map(mapWallet),
      (cur, inc) => { cur.balance = inc.balance; cur.userId = inc.userId; });
    mergeById(db.bankAccounts as unknown as BankAccount[], ser(accounts).map(mapAccount));
    mergeById(db.portfolios as unknown as Portfolio[], ser(portfolios).map(mapPortfolio));
    mergeById(db.sweepRules as unknown as SweepRule[], ser(rules).map(mapRule));
    mergeById(db.sweepTransactions as unknown as SweepTransaction[], ser(sweeps).map(mapSweep));
    // Wallet transactions are append-only from the DB side (memory rows carry
    // richer fields — counterparty, memo, hash — that DB rows lack).
    mergeById(db.walletTransactions as unknown as WalletTransaction[], ser(walletTxs).map(mapWalletTx),
      () => { /* keep memory row as-is */ });
    mergeById(db.moneyInstructions as unknown as MoneyInstruction[], ser(moneyInstr).map(mapMoneyInstruction),
      (cur, inc) => { Object.assign(cur, inc); });

    console.log(`[dataLayer] hydrated from MySQL: ${users.length} users, ${accounts.length} accounts, ${portfolios.length} portfolios, ${rules.length} rules, ${sweeps.length} sweeps, ${walletTxs.length} wallet txs, ${moneyInstr.length} instructions`);
  } catch (e) {
    console.warn('[dataLayer] hydration skipped (database unreachable) — running on memory store:',
      e instanceof Error ? e.message : e);
  }
}

// ── write mirroring ──────────────────────────────────────────────────────────
// Each helper: persist to MySQL when live, then update the in-memory mirror.
// Fire-and-forget semantics — route handlers do not await these (matching the
// existing `prisma...catch(() => {})` style) except where noted.

function fire(p: Promise<unknown>, what: string): Promise<unknown> {
  return p.catch(e => {
    console.warn(`[dataLayer] ${what} mirror failed:`, e instanceof Error ? e.message : e);
  });
}

export function mirrorAccountUpsert(row: Partial<BankAccount> & { id: string }): void {
  const existing = db.bankAccounts.find(a => a.id === row.id);
  if (existing) Object.assign(existing, row);
  else db.bankAccounts.push(row as BankAccount);
  if (!dbLive()) return;
  const { institutionName, accountName, ...r } = row as BankAccount & { userId?: string };
  fire(withDbTimeout(prisma.bankAccount.upsert({
    where: { id: row.id },
    create: { ...r, name: accountName, bank: institutionName } as never,
    update: { ...r, name: accountName, bank: institutionName } as never,
  }), 'account upsert'), 'account');
}

export function mirrorAccountPatch(id: string, patch: Record<string, unknown>): Promise<unknown> {
  const acct = db.bankAccounts.find(a => a.id === id);
  if (acct) Object.assign(acct, patch);
  if (!dbLive()) return Promise.resolve();
  return fire(withDbTimeout(prisma.bankAccount.update({ where: { id }, data: patch as never }).catch(() => {}), 'account patch'), 'account');
}

export function mirrorPortfolioUpsert(row: Partial<Portfolio> & { id: string }): void {
  const existing = db.portfolios.find(p => p.id === row.id);
  if (existing) Object.assign(existing, row);
  else db.portfolios.push(row as Portfolio);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.portfolio.upsert({
    where: { id: row.id },
    create: row as never,
    update: row as never,
  }), 'portfolio upsert'), 'portfolio');
}

export function mirrorPortfolioPatch(id: string, patch: Record<string, unknown>): void {
  const p = db.portfolios.find(x => x.id === id);
  if (p) Object.assign(p, patch);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.portfolio.update({ where: { id }, data: patch as never }).catch(() => {}), 'portfolio patch'), 'portfolio');
}

export function mirrorRuleUpsert(row: Partial<SweepRule> & { id: string }): void {
  const existing = db.sweepRules.find(r => r.id === row.id);
  if (existing) Object.assign(existing, row);
  else db.sweepRules.push(row as SweepRule);
  if (!dbLive()) return;
  const { minBalance, maxSweepAmount, retainBuffer, lastRunAt, allocations, riskTolerance, triggerType, weekdaysOnly, ...r } = row as SweepRule;
  fire(withDbTimeout(prisma.sweepRule.upsert({
    where: { id: row.id },
    create: {
      ...r,
      minBalance, maxSweepAmount, retainBuffer,
      lastRunAt: lastRunAt ? new Date(lastRunAt) : undefined,
      allocations: allocations as never,
      riskTolerance, triggerType: triggerType ?? 'threshold', weekdaysOnly: weekdaysOnly ?? true,
    } as never,
    update: {
      ...r,
      minBalance, maxSweepAmount, retainBuffer,
      lastRunAt: lastRunAt ? new Date(lastRunAt) : undefined,
      allocations: allocations as never,
      riskTolerance, triggerType: triggerType ?? 'threshold', weekdaysOnly: weekdaysOnly ?? true,
    } as never,
  }), 'rule upsert'), 'rule');
}

export function mirrorRulePatch(id: string, patch: Record<string, unknown>): void {
  const r = db.sweepRules.find(x => x.id === id);
  if (r) Object.assign(r, patch);
  if (!dbLive()) return;
  const { lastRunAt, allocations, ...data } = patch as Record<string, unknown> & { lastRunAt?: string };
  fire(withDbTimeout(prisma.sweepRule.update({
    where: { id },
    data: {
      ...data,
      lastRunAt: lastRunAt ? new Date(lastRunAt) : undefined,
      allocations: allocations as never,
    } as never,
  }).catch(() => {}), 'rule patch'), 'rule');
}

export function mirrorRuleDelete(id: string): void {
  const i = db.sweepRules.findIndex(r => r.id === id);
  if (i !== -1) db.sweepRules.splice(i, 1);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.sweepRule.delete({ where: { id } }).catch(() => {}), 'rule delete'), 'rule');
}

export function mirrorSweepInsert(tx: Partial<SweepTransaction> & { id: string }): void {
  if (!db.sweepTransactions.find(s => s.id === tx.id)) db.sweepTransactions.unshift(tx as SweepTransaction);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.sweepTransaction.create({
    data: {
      id: tx.id, userId: tx.userId!, accountId: tx.accountId!, portfolioId: tx.portfolioId!,
      ruleId: tx.ruleId, amount: tx.amount ?? 0, interestAmount: tx.interestAmount ?? 0,
      sharePct: tx.sharePct ?? null,
      status: (tx.status ?? 'swept_out') as never,
      sweptOutAt: tx.sweptOutAt ? new Date(tx.sweptOutAt) : new Date(),
      returnedAt: tx.returnedAt ? new Date(tx.returnedAt) : null,
      hashChain: tx.hash,
    },
  }).catch(() => {}), 'sweep insert'), 'sweep');
}

export function mirrorSweepUpdate(id: string, patch: { status?: SweepTransaction['status']; returnedAt?: string }): void {
  const s = db.sweepTransactions.find(x => x.id === id);
  if (s) {
    if (patch.status) (s as unknown as { status: string }).status = patch.status;
    if (patch.returnedAt) (s as unknown as { returnedAt?: string }).returnedAt = patch.returnedAt;
  }
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.sweepTransaction.update({
    where: { id },
    data: { status: patch.status as never, returnedAt: patch.returnedAt ? new Date(patch.returnedAt) : undefined },
  }).catch(() => {}), 'sweep update'), 'sweep');
}

export function mirrorUserUpsert(u: Partial<User> & { id: string }): void {
  const existing = db.users.find(x => x.id === u.id);
  if (existing) Object.assign(existing, u);
  else db.users.push({ ...u, createdAt: u.createdAt ?? new Date().toISOString(), status: u.status ?? 'onboarding', role: u.role ?? 'user', organization: u.organization ?? 'Personal' } as User);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.user.upsert({
    where: { id: u.id },
    create: {
      id: u.id, email: u.email!, name: u.name ?? u.id, organization: u.organization ?? 'Personal',
      role: (u.role ?? 'user') as never, status: (u.status ?? 'onboarding') as never,
      createdAt: u.createdAt ? new Date(u.createdAt) : undefined,
    } as never,
    update: {
      name: u.name, organization: u.organization,
      role: u.role as never, status: u.status as never,
    } as never,
  }), 'user upsert'), 'user');
}

export function mirrorUserPatch(id: string, patch: Record<string, unknown>): void {
  const u = db.users.find(x => x.id === id);
  if (u) Object.assign(u, patch);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.user.update({ where: { id }, data: patch as never }).catch(() => {}), 'user patch'), 'user');
}

export function mirrorWalletBalance(w: Pick<Wallet, 'id' | 'userId' | 'currency' | 'balance' | 'escrowBalance'>): void {
  const m = db.wallets.find(x => x.id === w.id);
  if (m) { m.balance = w.balance; m.escrowBalance = w.escrowBalance; }
  if (!dbLive()) return;
  // NB: escrowBalance is deliberately NOT persisted to the DB (no column in
  // the Wallet model — escrow is memory/data-file level by design; the DB
  // source of truth is the escrowHold ledger itself, which hydrates live).
  fire(withDbTimeout(prisma.wallet.upsert({
    where: { id: w.id },
    // Pass-through custody invariant enforced at the persistence boundary:
    // the DB Wallet.balance column is always 0 — wallets mirror bank accounts
    // and never custody funds. A non-zero value here would be a custody leak.
    create: { id: w.id, userId: w.userId, currency: w.currency, balance: 0 },
    update: { balance: 0 },
  }), 'wallet balance'), 'wallet');
}

// ── absorb: route wrote via Prisma, mirror the row into memory ───────────────
// The counterpart of the mirror* helpers: after a route persists through
// Prisma directly, these map the saved row and merge it into the in-memory
// collections so memory-readers stay consistent (write-in-place by id).

export function absorbUser(row: unknown): User {
  const m = mapUser(ser(row));
  mergeById(db.users as unknown as User[], [m]);
  return m;
}

export function absorbAccount(row: unknown): BankAccount {
  const m = mapAccount(ser(row));
  mergeById(db.bankAccounts as unknown as BankAccount[], [m]);
  return m;
}

export function absorbPortfolio(row: unknown): Portfolio {
  const m = mapPortfolio(ser(row));
  mergeById(db.portfolios as unknown as Portfolio[], [m]);
  return m;
}

export function absorbRule(row: unknown): SweepRule {
  const m = mapRule(ser(row));
  mergeById(db.sweepRules as unknown as SweepRule[], [m]);
  return m;
}

export function absorbSweep(row: unknown): SweepTransaction {
  const m = mapSweep(ser(row));
  mergeById(db.sweepTransactions as unknown as SweepTransaction[], [m]);
  return m;
}

/** Remove a rule from memory only (caller already deleted the DB row). */
export function evictRule(id: string): void {
  const i = db.sweepRules.findIndex(r => r.id === id);
  if (i !== -1) db.sweepRules.splice(i, 1);
}

/** Patch the in-memory user only (caller already persisted via Prisma). */
export function patchMemoryUser(id: string, patch: Partial<User>): void {
  const u = db.users.find(x => x.id === id);
  if (u) Object.assign(u, patch);
}

export function mirrorWalletTxInsert(tx: Partial<WalletTransaction> & { id: string; walletId: string }): void {
  if (!db.walletTransactions.find(t => t.id === tx.id)) db.walletTransactions.unshift(tx as WalletTransaction);
  if (!dbLive()) return;
  fire(withDbTimeout(prisma.walletTransaction.create({
    data: {
      id: tx.id, walletId: tx.walletId, type: tx.type ?? 'receive',
      amount: tx.amount ?? 0, currency: tx.currency ?? 'USD',
      note: tx.counterparty || tx.memo || undefined,
      createdAt: tx.createdAt ? new Date(tx.createdAt) : new Date(),
    },
  }).catch(() => {}), 'wallet tx insert'), 'wallet tx');
}

/** Ledger-event insert for money movements that settle on other rails
 *  (sweeps, repo, partner transfers). Unlike mirrorWalletTxInsert this does
 *  NOT create a wallet row implicitly — it upserts the wallet FIRST so the
 *  walletTransaction FK (walletId → wallet.id) can never race a lazily-created
 *  wallet, then inserts the event row. Balance is untouched: these are
 *  history events, not wallet balance mutations. */
export function mirrorWalletLedgerInsert(w: Wallet, tx: WalletTransaction): void {
  if (!db.walletTransactions.find(t => t.id === tx.id)) db.walletTransactions.unshift(tx);
  if (!dbLive()) return;
  fire(withDbTimeout(
    prisma.wallet.upsert({
      where: { id: w.id },
      create: { id: w.id, userId: w.userId, currency: w.currency, balance: 0 },
      update: {},
    }).then(() => prisma.walletTransaction.create({
      data: {
        id: tx.id, walletId: tx.walletId, type: tx.type,
        amount: tx.amount, currency: tx.currency,
        note: tx.counterparty || tx.memo || undefined,
        createdAt: new Date(tx.createdAt),
      },
    })).catch(() => {}), 'wallet ledger insert'), 'wallet ledger');
}

// ── MoneyInstruction persistence (pass-through money rail) ───────────────────

/** Insert a money instruction into memory + MySQL. Status transitions go
 *  through mirrorInstructionUpdate so the DB row tracks the lifecycle. */
export function mirrorInstructionInsert(mi: MoneyInstruction): Promise<unknown> {
  if (!db.moneyInstructions.find(m => m.id === mi.id)) db.moneyInstructions.push(mi);
  if (!dbLive()) return Promise.resolve();
  return fire(withDbTimeout(prisma.moneyInstruction.create({
    data: {
      id: mi.id, userId: mi.userId, type: mi.type, direction: mi.direction,
      amount: mi.amount, currency: mi.currency,
      feeAmount: mi.feeAmount, feeCurrency: mi.feeCurrency,
      accountId: mi.accountId, refType: mi.refType, refId: mi.refId, refLabel: mi.refLabel,
      status: mi.status, idempotencyKey: mi.idempotencyKey,
      instructedAt: new Date(mi.instructedAt),
      feedConfirmedAt: mi.feedConfirmedAt ? new Date(mi.feedConfirmedAt) : undefined,
      resolvedAt: mi.resolvedAt ? new Date(mi.resolvedAt) : undefined,
      note: mi.note, hash: mi.hash,
      // interestAmount lands with the next `prisma generate` — cast keeps the
      // write compiling against the stale client (create is failure-swallowed
      // until then, same as every schema-ahead field in this file).
      interestAmount: mi.interestAmount ?? 0,
    } as never,
  }).catch(() => {}), 'money instruction insert'), 'money instruction');
}

export function mirrorInstructionUpdate(mi: MoneyInstruction): Promise<unknown> {
  if (!dbLive()) return Promise.resolve();
  return fire(withDbTimeout(prisma.moneyInstruction.update({
    where: { id: mi.id },
    data: {
      status: mi.status,
      // amount/feeAmount must persist too — shrinkInstruction() reduces an
      // escrow hold's reservation as milestones pay out; without these the
      // DB row rehydrates at the original size and overstates reservations.
      amount: mi.amount, feeAmount: mi.feeAmount,
      feedConfirmedAt: mi.feedConfirmedAt ? new Date(mi.feedConfirmedAt) : undefined,
      resolvedAt: mi.resolvedAt ? new Date(mi.resolvedAt) : undefined,
      note: mi.note, hash: mi.hash, interestAmount: mi.interestAmount ?? 0,
    } as never,
  }).catch(() => {}), 'money instruction update'), 'money instruction');
}
