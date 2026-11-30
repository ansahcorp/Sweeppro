// Sweep-rule allocations targeting repo venues: the nightly engine must place
// a repo order (sweep_in) instead of a fund SweepTransaction, respect venue
// ownership (a foreign user's repo portfolio id is silently skipped), and
// still debit the account only by what was actually placed.
// Engine runs are awaited (repo placement is async); all memory/DB state
// touched is restored so the suite stays hermetic.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';
import { runNightlySweeps } from '../jobs.js';
import { mirrorAccountPatch } from '../dataLayer.js';
import { availableBalance, reverseInstruction } from '../moneyRail.js';
import {
  repoOrders, repoTrades, repoPortfolios, repoLedger, repoProviderConnections,
  seedRepoPortfoliosFor,
} from '../repoBroker.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

// Tuesday 18:00 UTC — same deterministic nightly-run instant as targetBalance.
const NOW = new Date('2026-10-13T18:00:00.000Z');
const STAMP = Date.now();

const ACCT = 'ba1';
const USER = 'u1';

let repoVenueId = '';
let foreignVenueId = '';
let origBalance = 0;
const createdRuleIds: string[] = [];

// Snapshot lengths so cleanup can truncate everything the run appended.
const snap = {
  orders: 0, trades: 0, portfolios: 0, ledger: 0, conns: 0,
  sweepTx: 0,
};

const originalActive = new Map<string, boolean>();

function parkRules(): void {
  for (const r of db.sweepRules) {
    if (!originalActive.has(r.id)) originalActive.set(r.id, r.active);
    r.active = false;
  }
}

function unparkRules(): void {
  for (const r of db.sweepRules) {
    if (originalActive.has(r.id)) r.active = originalActive.get(r.id)!;
  }
  originalActive.clear();
}

async function createRule(body: Record<string, unknown>): Promise<string> {
  const res = await request(app).post('/api/rules').set(auth()).send({
    name: `Repo alloc ${STAMP} ${Math.random().toString(36).slice(2, 6)}`,
    accountId: ACCT, schedule: 'daily', timeOfDay: '18:00', ...body,
  });
  expect(res.status).toBe(201);
  createdRuleIds.push(res.body.id);
  return res.body.id;
}

async function waitForOrderStatus(orderId: string, wanted: string[], timeoutMs = 8000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const o = repoOrders.find(x => x.id === orderId);
    const s = o?.status ?? 'missing';
    if (wanted.includes(s)) return s;
    if (Date.now() - start > timeoutMs) return s;
    await new Promise(r => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;

  snap.orders = repoOrders.length;
  snap.trades = repoTrades.length;
  snap.portfolios = repoPortfolios.length;
  snap.ledger = repoLedger.length;
  snap.conns = repoProviderConnections.length;
  snap.sweepTx = db.sweepTransactions.length;

  const acct = db.bankAccounts.find(a => a.id === ACCT);
  expect(acct).toBeTruthy();
  origBalance = acct!.balance;

  // Pass-through rail isolation: hydrated 'instructed' instructions from
  // other suites reserve ACCT's cash and shrink availableBalance — release
  // them so this file's excess math is deterministic.
  for (const mi of db.moneyInstructions) {
    if (mi.accountId === ACCT && mi.status === 'instructed') reverseInstruction(mi, 'test isolation');
  }

  // Seed repo venues for u1 (USD simulated desk) and u2 (the foreign venue).
  const mine = await seedRepoPortfoliosFor(USER);
  const usd = mine.find(p => p.currency === 'USD' && p.status === 'open' && p.providerId === 'simulated');
  expect(usd, 'expected a USD simulated repo venue for u1').toBeTruthy();
  repoVenueId = usd!.id;

  await seedRepoPortfoliosFor('u2');
  const foreign = repoPortfolios.find(p => p.userId === 'u2' && p.currency === 'USD');
  expect(foreign, 'expected a u2-owned repo venue to exist').toBeTruthy();
  foreignVenueId = foreign!.id;
});

afterAll(async () => {
  unparkRules();
  for (const id of createdRuleIds) {
    await request(app).delete(`/api/rules/${id}`).set(auth()).catch(() => {});
  }
  // Truncate every repo-store append and restore the account balance.
  repoOrders.length = snap.orders;
  repoTrades.length = snap.trades;
  repoPortfolios.length = snap.portfolios;
  repoLedger.length = snap.ledger;
  repoProviderConnections.length = snap.conns;
  for (let i = db.sweepTransactions.length - 1; i >= snap.sweepTx; i--) db.sweepTransactions.splice(i, 1);
  // Release any still-instructed reservations on the test account BEFORE the
  // balance restore — a late paper-desk fill must not debit the restored cash.
  for (const mi of db.moneyInstructions) {
    if (mi.accountId === ACCT && mi.status === 'instructed') reverseInstruction(mi, 'test cleanup');
  }
  mirrorAccountPatch(ACCT, { balance: origBalance });
});

describe('sweep allocations into repo venues', () => {
  it('places a repo order for a 100% repo allocation and debits the account once', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === ACCT)!;
    const sweepAmt = 100_000;
    // threshold = balance − sweepAmt ⇒ excess == sweepAmt (singleTransferLimit
    // and maxSweepAmount are set generously above it).
    const threshold = Math.round(acct.balance - sweepAmt);

    const ruleId = await createRule({
      portfolioId: repoVenueId,
      threshold,
      maxSweepAmount: sweepAmt,
      retainBuffer: 0,
      allocations: [{ portfolioId: repoVenueId, percent: 100 }],
    });

    const ordersBefore = repoOrders.length;
    const tradesBefore = repoTrades.length;
    const txBefore = db.sweepTransactions.length;
    const balBefore = acct.balance;

    await runNightlySweeps(NOW);

    // Exactly one new repo order, sweep_in, full allocation amount.
    expect(repoOrders.length).toBe(ordersBefore + 1);
    const order = repoOrders[repoOrders.length - 1];
    expect(order.userId).toBe(USER);
    expect(order.repoPortfolioId).toBe(repoVenueId);
    expect(order.side).toBe('sweep_in');
    expect(order.amount).toBe(sweepAmt);
    expect(['submitted', 'matched', 'settled']).toContain(order.status);

    // Pass-through rail: placement creates a money instruction that RESERVES
    // the amount on the funding account — pending outflows reduce available
    // balance immediately; the bank debit itself lands when the feed confirms
    // settlement (asserted below after the paper desk fills).
    const rail = db.moneyInstructions.filter(m => m.idempotencyKey === `repo-out-${order.id}`);
    expect(rail.length).toBe(1);
    expect(rail[0].status).not.toBe('reversed');
    expect(availableBalance(acct)).toBeCloseTo(balBefore - sweepAmt, 2);

    // No fund SweepTransaction was created for the repo venue id.
    expect(db.sweepTransactions.length).toBe(txBefore);
    expect(db.sweepTransactions.some(t => t.portfolioId === repoVenueId)).toBe(false);

    // The rule recorded its run.
    const rule = db.sweepRules.find(r => r.id === ruleId)!;
    expect(rule.lastRunAt).toBe(NOW.toISOString());

    // Paper desk settles async (0ms under NODE_ENV=test) → trade + repo_out.
    const finalStatus = await waitForOrderStatus(order.id, ['settled', 'failed', 'rejected', 'cancelled']);
    expect(finalStatus).toBe('settled');
    expect(repoTrades.length).toBe(tradesBefore + 1);
    const trade = repoTrades[repoTrades.length - 1];
    expect(trade.userId).toBe(USER);
    expect(trade.repoPortfolioId).toBe(repoVenueId);
    expect(trade.amount).toBe(sweepAmt);
    expect(trade.status).toBe('open');
    // Settlement confirmed → the bank account mirror was actually debited.
    expect(acct.balance).toBeCloseTo(balBefore - sweepAmt, 2);
  });

  it('silently skips a foreign user\'s repo portfolio id (no order, no debit)', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === ACCT)!;
    const sweepAmt = 100_000;
    const threshold = Math.round(acct.balance - sweepAmt);

    await createRule({
      portfolioId: foreignVenueId,
      threshold,
      maxSweepAmount: sweepAmt,
      retainBuffer: 0,
      allocations: [{ portfolioId: foreignVenueId, percent: 100 }],
    });

    const ordersBefore = repoOrders.length;
    const tradesBefore = repoTrades.length;
    const txBefore = db.sweepTransactions.length;
    const balBefore = acct.balance;

    await runNightlySweeps(NOW);

    expect(repoOrders.length).toBe(ordersBefore);
    expect(repoTrades.length).toBe(tradesBefore);
    expect(db.sweepTransactions.length).toBe(txBefore);
    expect(acct.balance).toBe(balBefore);
  });

  it('leaves the remainder for fund portfolios when the repo venue is below its minimum', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === ACCT)!;
    // Sweep only 10k — under the simulated venue's 25k minimum, over the 5k
    // platform minSweep. 100% repo alloc ⇒ nothing places, nothing debits.
    const sweepAmt = 10_000;
    const threshold = Math.round(acct.balance - sweepAmt);

    await createRule({
      portfolioId: repoVenueId,
      threshold,
      maxSweepAmount: sweepAmt,
      retainBuffer: 0,
      allocations: [{ portfolioId: repoVenueId, percent: 100 }],
    });

    const ordersBefore = repoOrders.length;
    const balBefore = acct.balance;

    await runNightlySweeps(NOW);

    expect(repoOrders.length).toBe(ordersBefore);
    expect(acct.balance).toBe(balBefore);
  });
});
