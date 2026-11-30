// Unified data layer, status alerting, and boot-probe CI tests.
//
// The dataLayer tests run against the real in-memory store WITHOUT DATABASE_URL
// influence: with no reachable database, every mirror* helper must behave as a
// pure memory mutation (the documented no-DB runtime mode). Hydration is
// expected to no-op cleanly. Status alerting tests inject synthetic reports to
// exercise the incident lifecycle deterministically.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';
import { prisma } from '../prisma.js';
import {
  mirrorSweepInsert, mirrorSweepUpdate, mirrorAccountPatch, mirrorPortfolioPatch,
  mirrorRulePatch, evictRule, mirrorWalletBalance, mirrorWalletTxInsert,
  patchMemoryUser, hydrateFromDb,
} from '../dataLayer.js';
import {
  evaluateStatusOnce, statusIncident, wireStatusNotify,
} from '../statusAlerts.js';
import type { SystemStatusReport } from '@sweeppro/shared';

// ── helpers ───────────────────────────────────────────────────────────────────

let userToken: string;
let adminToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const acct = () => db.bankAccounts.find(a => a.id === 'ba1')!;
const port = () => db.portfolios.find(p => p.id === 'p1')!;
const wallet = () => db.wallets.find(w => w.id === 'w1')!;

/** Richest in-memory account for a user (hydration keeps memory aligned with DB). */
const richestAccount = (userId: string) =>
  [...db.bankAccounts].filter(a => a.userId === userId).sort((a, b) => b.balance - a.balance)[0];

const RUN_ID = `dl${Date.now().toString(36)}`; // unique per run — never collides with hydrated rows

// Route-created rows get platform ids (sw…/wt…), not the RUN_ID prefix — the
// 'dl' cleanup below can't see them. Capture ids at creation and reverse the
// balance effects in afterAll so every suite run leaves zero residue.
const createdSweepIds: string[] = [];
const createdWalletTxIds: string[] = [];

async function cleanupDbRows(): Promise<void> {
  // Test rows are mirrored into MySQL when the dev DB is reachable; remove them
  // so a later run's hydration never resurrects them.
  await prisma.sweepTransaction.deleteMany({ where: { id: { startsWith: 'dl' } } }).catch(() => {});
  await prisma.walletTransaction.deleteMany({ where: { id: { startsWith: 'dl' } } }).catch(() => {});
}

function report(over: Partial<SystemStatusReport> = {}): SystemStatusReport {
  return {
    overall: 'operational',
    score: 100,
    runtime: {
      uptimeSeconds: 10_000, heapUsedMb: 1, heapTotalMb: 2, rssMb: 3,
      nodeVersion: 'test', environment: 'test',
    },
    subsystems: [
      { key: 'database', label: 'Database', mode: 'live', detail: '' },
      { key: 'fx', label: 'FX', mode: 'live', detail: '' },
    ],
    generatedAt: new Date().toISOString(),
    ...over,
  };
}

beforeAll(async () => {
  await cleanupDbRows(); // remove any strays from an earlier failed run
  await hydrateFromDb(); // deterministic: hydration complete before any assertion
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
  const a = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(a.status).toBe(200);
  adminToken = a.body.token;
});

afterAll(async () => {
  // Memory + DB cleanup for every row this suite created.
  for (const id of [`${RUN_ID}-sw`, 'dl-test-1']) {
    const i = db.sweepTransactions.findIndex(s => s.id === id);
    if (i !== -1) db.sweepTransactions.splice(i, 1);
  }
  const wi = db.walletTransactions.findIndex(t => t.id === `${RUN_ID}-wt`);
  if (wi !== -1) db.walletTransactions.splice(wi, 1);
  // Debris hygiene (P1): the wallet-operation mirror test above posts a
  // 'Mirror Test' send — the historic source of test-named wallet debris that
  // leaked into the dev DB (visible on /app). Remove every row this smell.
  await prisma.walletTransaction.deleteMany({ where: { note: 'Mirror Test' } }).catch(() => {});
  const mirror = db.walletTransactions.findIndex(t => t.counterparty === 'Mirror Test');
  if (mirror !== -1) db.walletTransactions.splice(mirror, 1);

  // Reverse + remove the route-created rows captured above (manual sweep,
  // approval-replay sweep, wallet send): put the money back where the route
  // took it, then delete the ledger rows — memory and MySQL both.
  for (const id of createdSweepIds) {
    const mem = db.sweepTransactions.find(s => s.id === id);
    const row = await prisma.sweepTransaction.findUnique({ where: { id } }).catch(() => null);
    const amt = Number(row?.amount ?? mem?.amount ?? 0);
    const acctId = row?.accountId ?? mem?.accountId;
    const portId = row?.portfolioId ?? mem?.portfolioId;
    if (amt > 0 && acctId) {
      const ma = db.bankAccounts.find(a => a.id === acctId);
      if (ma) ma.balance += amt;
      await prisma.bankAccount.update({ where: { id: acctId }, data: { balance: { increment: amt } } }).catch(() => {});
    }
    if (amt > 0 && portId) {
      const mp = db.portfolios.find(p => p.id === portId);
      if (mp) mp.utilized = Math.max(0, mp.utilized - amt);
      await prisma.portfolio.update({ where: { id: portId }, data: { utilized: { decrement: amt } } }).catch(() => {});
    }
    const i = db.sweepTransactions.findIndex(s => s.id === id);
    if (i !== -1) db.sweepTransactions.splice(i, 1);
    await prisma.sweepTransaction.delete({ where: { id } }).catch(() => {});
  }
  for (const id of createdWalletTxIds) {
    const mem = db.walletTransactions.find(t => t.id === id);
    const row = await prisma.walletTransaction.findUnique({ where: { id } }).catch(() => null);
    const amt = Number(row?.amount ?? mem?.amount ?? 0);
    const walletId = row?.walletId ?? mem?.walletId;
    const type = row?.type ?? mem?.type;
    if (amt > 0 && walletId && type === 'send') {
      const mw = db.wallets.find(w => w.id === walletId);
      if (mw) mw.balance += amt;
      await prisma.wallet.update({ where: { id: walletId }, data: { balance: { increment: amt } } }).catch(() => {});
    }
    const i = db.walletTransactions.findIndex(t => t.id === id);
    if (i !== -1) db.walletTransactions.splice(i, 1);
    await prisma.walletTransaction.delete({ where: { id } }).catch(() => {});
  }
  await cleanupDbRows();
});

// ── 1. memory-mode mirroring (no DB): pure local mutation ─────────────────────

describe('dataLayer: memory-mode mirroring', () => {
  it('hydrateFromDb no-ops cleanly without a reachable database', async () => {
    await expect(hydrateFromDb()).resolves.toBeUndefined();
  });

  it('mirrorSweepInsert adds the sweep to memory; mirrorSweepUpdate flips status', () => {
    const before = db.sweepTransactions.length;
    const id = `${RUN_ID}-sw`;
    mirrorSweepInsert({
      id, userId: 'u1', accountId: 'ba1', portfolioId: 'p1',
      amount: 12_345, interestAmount: 1.72, status: 'swept_out',
      sweptOutAt: new Date().toISOString(), hash: 'testhash',
    });
    expect(db.sweepTransactions.length).toBe(before + 1);
    expect(db.sweepTransactions.find(s => s.id === id)).toBeTruthy();

    mirrorSweepUpdate(id, { status: 'returned', returnedAt: new Date().toISOString() });
    expect(db.sweepTransactions.find(s => s.id === id)?.status).toBe('returned');
  });

  it('mirrorAccountPatch and mirrorPortfolioPatch mutate memory in place', () => {
    const bal = acct().balance;
    const util = port().utilized;
    mirrorAccountPatch('ba1', { balance: bal + 500 });
    expect(acct().balance).toBe(bal + 500);
    mirrorPortfolioPatch('p1', { utilized: util + 500 });
    expect(port().utilized).toBe(util + 500);
    // restore
    mirrorAccountPatch('ba1', { balance: bal });
    mirrorPortfolioPatch('p1', { utilized: util });
  });

  it('mirrorWalletBalance + mirrorWalletTxInsert keep wallet state consistent', () => {
    const bal = wallet().balance;
    mirrorWalletBalance({ id: 'w1', userId: 'u1', currency: 'USD', balance: bal - 100, escrowBalance: 500 });
    expect(wallet().balance).toBe(bal - 100);
    expect(wallet().escrowBalance).toBe(500);

    const before = db.walletTransactions.length;
    mirrorWalletTxInsert({
      id: `${RUN_ID}-wt`, walletId: 'w1', userId: 'u1', type: 'send',
      amount: 100, currency: 'USD', counterparty: 'test', hash: 'h', createdAt: new Date().toISOString(),
    });
    expect(db.walletTransactions.length).toBe(before + 1);

    // restore
    mirrorWalletBalance({ id: 'w1', userId: 'u1', currency: 'USD', balance: bal, escrowBalance: 75_000 });
  });

  it('mirrorRulePatch updates lastRunAt; evictRule removes without touching others', () => {
    const rule = db.sweepRules.find(r => r.id === 'r1')!;
    const at = new Date().toISOString();
    mirrorRulePatch('r1', { lastRunAt: at });
    expect(rule.lastRunAt).toBe(at);

    const count = db.sweepRules.length;
    db.sweepRules.push({ ...rule, id: 'dl-rule-tmp' });
    evictRule('dl-rule-tmp');
    expect(db.sweepRules.length).toBe(count);
  });

  it('patchMemoryUser updates only the in-memory copy', () => {
    const u = db.users.find(x => x.id === 'u1')!;
    const name = u.name;
    patchMemoryUser('u1', { name: 'DataLayer Test' });
    expect(u.name).toBe('DataLayer Test');
    patchMemoryUser('u1', { name });
    expect(u.name).toBe(name);
  });
});

// ── 2. end-to-end consistency: routes leave both stores aligned ───────────────

describe('dataLayer: route/mirror consistency', () => {
  it('manual sweep persists (Prisma write) AND mirrors into memory', async () => {
    // Pick an account that can actually fund the sweep (min sweep is 5,000).
    const accountsRes = await request(app).get('/api/accounts').set(auth(userToken));
    expect(accountsRes.status).toBe(200);
    const fundable = (accountsRes.body as { data: { id: string; balance: number }[] }).data
      .find(a => a.balance >= 50_000);
    expect(fundable, 'no account with sufficient balance for the sweep test').toBeTruthy();
    const amount = 25_000;
    // Memory-side balance captured in THIS worker — deterministic regardless of
    // parallel suites mutating the shared Prisma rows for the same account.
    const memBefore = db.bankAccounts.find(a => a.id === fundable.id)!.balance;

    const portBefore = port() ? port().utilized : null;
    const res = await request(app)
      .post('/api/sweeps/manual')
      .set(auth(userToken))
      .send({ accountId: fundable.id, portfolioId: 'p1', amount });
    expect(res.status).toBe(201);
    const txId = res.body.id as string;
    createdSweepIds.push(txId);

    // Memory mirror sees the new sweep and the mutated balance/utilization.
    const memTx = db.sweepTransactions.find(s => s.id === txId);
    expect(memTx).toBeTruthy();
    expect(memTx!.amount).toBe(amount);
    const memAcct = db.bankAccounts.find(a => a.id === fundable.id)!;
    expect(memAcct.balance).toBeCloseTo(memBefore - amount, 2);
    if (portBefore != null && fundable.id === 'ba1') {
      expect(port().utilized).toBeCloseTo(portBefore + amount, 2);
    }

    // The sweep list endpoint (Prisma read, paginated envelope) also sees it.
    const list = await request(app).get('/api/sweeps').set(auth(userToken));
    expect(list.status).toBe(200);
    const rows: { id: string }[] = Array.isArray(list.body) ? list.body : list.body.data;
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.some(s => s.id === txId)).toBe(true);

    // Unified money ledger: the deployment lands in the user's wallet history
    // as a sweep_out mirror event (funds moved account→portfolio, not wallet).
    const wtx = await request(app).get('/api/wallet-transactions').set(auth(userToken));
    expect(wtx.status).toBe(200);
    const sweepEvent = (wtx.body as { type: string; amount: number; userId: string }[])
      .find(t => t.type === 'sweep_out' && t.amount === amount && t.userId === 'u1');
    expect(sweepEvent, 'manual sweep should record a sweep_out wallet ledger event').toBeTruthy();
  });

  it('wallet send mirrors through the rail: bank account debited, wallet untouched', async () => {
    // Pass-through custody: wallets hold no funds. A send is a payment
    // MoneyInstruction funded from the user's bank account — the wallet
    // balance (a mirror) and the unified ledger tell the story.
    const usdCash = () => db.bankAccounts
      .filter(a => a.userId === 'u1' && (a.currency || 'USD') === 'USD')
      .reduce((s, a) => s + a.balance, 0);
    const balBefore = wallet().balance;
    const cashBefore = usdCash();
    const res = await request(app)
      .post('/api/wallets/w1/operations')
      .set(auth(userToken))
      .send({ type: 'send', amount: 250, counterparty: 'Mirror Test' });
    expect(res.status).toBe(201);

    expect(wallet().balance).toBe(balBefore);          // mirror — never mutated
    expect(usdCash()).toBeCloseTo(cashBefore - 250, 2); // bank account debited
    const tx = db.walletTransactions.find(t => t.counterparty === 'Mirror Test');
    expect(tx).toBeTruthy();
    expect(tx!.amount).toBe(250);
    expect(tx!.type).toBe('send');
    const mi = db.moneyInstructions.find(m => m.userId === 'u1' && m.type === 'payment' && m.status === 'settled');
    expect(mi).toBeTruthy();
    createdWalletTxIds.push(tx!.id);
  });

  it('approval-executed manual sweep persists through the same layer', async () => {
    // Directly exercise the replay engine used by /api/approvals/:id/execute.
    const account = richestAccount('u1');
    expect(account, 'no u1 account to fund the replay test').toBeTruthy();
    const amount = Math.min(25_000, Math.floor(account.balance / 2));
    expect(amount).toBeGreaterThanOrEqual(1);
    const balBefore = account.balance;
    const { executeApprovedRequest } = await import('../features.js');
    const result = await executeApprovedRequest({
      kind: 'manual_sweep',
      payload: { accountId: account.id, portfolioId: 'p1', amount },
      requesterId: 'u1',
    } as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(db.sweepTransactions.find(s => s.id === result.transactionId)).toBeTruthy();
      expect(account.balance).toBe(balBefore - amount);
      createdSweepIds.push(result.transactionId);
    }
  });
});

// ── 3. status alerting: injected-report incident lifecycle ────────────────────

describe('statusAlerts: incident lifecycle', () => {
  const alerts: { userId: string; title: string; detail: string }[] = [];
  wireStatusNotify((userId, _kind, title, detail) => alerts.push({ userId, title, detail }));

  it('no incident opens when everything is operational', async () => {
    alerts.length = 0;
    await evaluateStatusOnce(report());
    expect(statusIncident()).toBeNull();
    expect(alerts.length).toBe(0);
  });

  it('opens one incident on degradation and notifies admins', async () => {
    alerts.length = 0;
    await evaluateStatusOnce(report({ overall: 'degraded', score: 60 }));
    const inc = statusIncident();
    expect(inc).not.toBeNull();
    expect(inc!.overall).toBe('degraded');
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0].title).toContain('degraded');
    expect(alerts.every(a => a.userId === 'a1')).toBe(true);
  });

  it('sustained degradation does NOT spam further alerts', async () => {
    alerts.length = 0;
    await evaluateStatusOnce(report({ overall: 'degraded', score: 55 }));
    expect(alerts.length).toBe(0); // incident already open → silent
  });

  it('fires exactly one recovery alert when status returns to operational', async () => {
    alerts.length = 0;
    await evaluateStatusOnce(report());
    expect(statusIncident()).toBeNull();
    expect(alerts.length).toBe(1);
    expect(alerts[0].title).toContain('recovered');
  });

  it('opens an incident on a score drop even when overall stays operational', async () => {
    await evaluateStatusOnce(report()); // baseline: operational, 100
    alerts.length = 0;
    await evaluateStatusOnce(report({ score: 70 })); // 30-point drop
    const inc = statusIncident();
    expect(inc).not.toBeNull();
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0].detail).toContain('score');
    // clean up the incident for later suites
    await evaluateStatusOnce(report());
    expect(statusIncident()).toBeNull();
  });
});

// ── 4. system-status endpoint is reachable and well-formed (admin) ────────────

describe('system status endpoint', () => {
  it('GET /api/admin/system-status returns a full report', async () => {
    const res = await request(app).get('/api/admin/system-status').set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.overall).toBeTruthy();
    expect(typeof res.body.score).toBe('number');
    expect(Array.isArray(res.body.subsystems)).toBe(true);
    expect(res.body.runtime?.nodeVersion).toBeTruthy();
  });
});
