// Target-balancing sweep-rule mode: target/max balance band.
// API surface (create/patch validation) + engine behavior — pull-back below
// the target (matured sweeps returned FIFO with interest), sweep-out above
// max, silence in-band, and the whole-transaction overshoot guard bounded by
// the ceiling. Engine runs use an injected weekday timestamp so the pass is
// deterministic; all memory state touched is restored in finally blocks so
// the suite's later tests see pristine ghosts.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';
import { runNightlySweeps } from '../jobs.js';
import { mirrorAccountPatch, mirrorPortfolioPatch } from '../dataLayer.js';
import { prisma } from '../prisma.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

// Tuesday 18:00 UTC — a classic nightly-run instant, deterministic weekday.
const NOW = new Date('2026-10-13T18:00:00.000Z');
const STAMP = Date.now();

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

/** Isolate this suite's engine pass: park every pre-existing rule, run, then
 *  restore actives. Only rules created by this suite stay armed. */
const originalActive = new Map<string, boolean>();
afterAll(() => {
  for (const r of db.sweepRules) {
    if (originalActive.has(r.id)) r.active = originalActive.get(r.id)!;
  }
});

function parkRules(): void {
  for (const r of db.sweepRules) {
    if (!originalActive.has(r.id)) originalActive.set(r.id, r.active);
    r.active = false;
  }
}

async function seedMaturedSweep(id: string, accountId: string, portfolioId: string, amount: number, interest: number): Promise<void> {
  db.sweepTransactions.push({
    id, userId: 'u1', accountId, portfolioId,
    amount, interestAmount: interest, status: 'swept_out',
    sweptOutAt: new Date(NOW.getTime() - 30 * 86_400_000).toISOString(), returnedAt: undefined,
    hash: 'x'.repeat(64),
  } as never);
}

function snapIds(): Set<string> {
  return new Set(db.sweepTransactions.map(t => t.id));
}

function cleanupAdded(snap: Set<string>): void {
  for (let i = db.sweepTransactions.length - 1; i >= 0; i--) {
    if (!snap.has(db.sweepTransactions[i].id)) db.sweepTransactions.splice(i, 1);
  }
}

describe('target-band rule validation', () => {
  it('rejects a target rule without the band pair (targetBalance required first)', async () => {
    const res = await request(app).post('/api/rules').set(auth()).send({
      name: 'Target missing bounds', accountId: 'ba1', portfolioId: 'p1', triggerType: 'target',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/targetBalance/);
  });

  it('rejects maxBalance ≤ targetBalance', async () => {
    const res = await request(app).post('/api/rules').set(auth()).send({
      name: 'Inverted band', accountId: 'ba1', portfolioId: 'p1', triggerType: 'target',
      targetBalance: 500_000, maxBalance: 400_000,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/maxBalance must be greater/);
  });

  it('creates a valid target rule and echoes the band back', async () => {
    const res = await request(app).post('/api/rules').set(auth()).send({
      name: `Target band ${STAMP}`, accountId: 'ba1', portfolioId: 'p1', triggerType: 'target',
      targetBalance: 400_000, maxBalance: 600_000, schedule: 'daily', timeOfDay: '18:00',
    });
    expect(res.status).toBe(201);
    expect(res.body.triggerType).toBe('target');
    expect(Number(res.body.targetBalance)).toBe(400_000);
    expect(Number(res.body.maxBalance)).toBe(600_000);
    // Not deleted until afterAll — but this suite parks pre-existing rules and
    // the band is far below ba1's balance, so a stray engine pass would sweep;
    // delete immediately to keep the suite hermetic.
    await request(app).delete(`/api/rules/${res.body.id}`).set(auth());
  });

  it('still requires threshold for classic modes when omitted', async () => {
    const res = await request(app).post('/api/rules').set(auth()).send({
      name: 'Classic missing threshold', accountId: 'ba1', portfolioId: 'p1',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/threshold/);
  });

  it('PATCH flipping a legacy rule to target without bounds is rejected', async () => {
    // Create a classic rule directly.
    const create = await request(app).post('/api/rules').set(auth()).send({
      name: `Legacy ${STAMP}`, accountId: 'ba1', portfolioId: 'p1', threshold: 50_000, schedule: 'daily', timeOfDay: '18:00',
    });
    expect(create.status).toBe(201);
    const id = create.body.id;
    try {
      const res = await request(app).patch(`/api/rules/${id}`).set(auth()).send({ triggerType: 'target' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/targetBalance/);
      // Classic rules may still be edited normally
      const ok = await request(app).patch(`/api/rules/${id}`).set(auth()).send({ threshold: 55_000 });
      expect(ok.status).toBe(200);
      expect(Number(ok.body.threshold)).toBe(55_000);
    } finally {
      await request(app).delete(`/api/rules/${id}`).set(auth());
    }
  });

  it('PATCH completes a legacy rule into a target rule when bounds arrive together', async () => {
    const create = await request(app).post('/api/rules').set(auth()).send({
      name: `Legacy convert ${STAMP}`, accountId: 'ba1', portfolioId: 'p1', threshold: 50_000, schedule: 'daily', timeOfDay: '18:00',
    });
    const id = create.body.id;
    try {
      const res = await request(app).patch(`/api/rules/${id}`).set(auth())
        .send({ triggerType: 'target', targetBalance: 300_000, maxBalance: 350_000 });
      expect(res.status).toBe(200);
      expect(res.body.triggerType).toBe('target');
    } finally {
      await request(app).delete(`/api/rules/${id}`).set(auth());
    }
  });
});

describe('target-band engine', () => {
  // Engine scenarios run on a dedicated throwaway bank account so the shared
  // dev database's real/matured sweeps for ba1 can never leak into the FIFO
  // candidate set of a parallel test run. Cleaned up (memory + MySQL).
  let acctId = '';
  beforeAll(async () => {
    const res = await request(app).post('/api/accounts/link').set(auth()).send({
      name: 'Engine probe', bank: 'Diagnostic Bank', accountName: 'Target-band probe',
      accountType: 'checking', balance: 100_000, currency: 'USD',
      institutionName: 'Diagnostic Bank', mask: 'TB01', mode: 'simulated',
    });
    expect(res.status).toBe(201);
    acctId = res.body.id;
  });

  afterAll(async () => {
    if (!acctId) return;
    // SweepTransaction.accountId has no cascade — dependent rows must go first
    // or the account delete fails silently and the probe account leaks into
    // the shared dev DB (this is how 20+ Diagnostic Bank rows accumulated).
    await prisma.sweepTransaction.deleteMany({ where: { accountId: acctId } }).catch(() => {});
    await prisma.bankAccount.delete({ where: { id: acctId } }).catch(() => {});
    const i = db.bankAccounts.findIndex(a => a.id === acctId);
    if (i !== -1) db.bankAccounts.splice(i, 1);
  });

  it('pulls matured sweeps back (principal + interest, FIFO) to restore the floor', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === acctId)!;
    const p1 = db.portfolios.find(p => p.id === 'p1')!;
    const balBefore = acct!.balance;
    const p1UtilBefore = p1.utilized;
    const seededId = `tbs-${STAMP}-a`;
    await seedMaturedSweep(seededId, acctId, 'p1', 50_000, 5);
    const snap = snapIds();

    let ruleId = '';
    try {
      const create = await request(app).post('/api/rules').set(auth()).send({
        name: `Pullback ${STAMP}`, accountId: acctId, portfolioId: 'p1', triggerType: 'target',
        targetBalance: balBefore + 30_000, maxBalance: balBefore + 130_000,
        maxSweepAmount: 250_000, schedule: 'daily', timeOfDay: '18:00',
      });
      expect(create.status).toBe(201);
      ruleId = create.body.id;

      await runNightlySweeps(NOW);

      // Only one rule was armed, so the balance delta is that rule's pull-back.
      expect(acct.balance).toBe(balBefore + 50_005); // principal + interest in exact cents
      const tx = db.sweepTransactions.find(t => t.id === seededId)!;
      expect(tx.status).toBe('returned');
      expect(tx.returnedAt).toBe(NOW.toISOString());
      expect(p1.utilized).toBe(p1UtilBefore - 50_000);
      const rule = db.sweepRules.find(r => r.id === ruleId)!;
      expect(rule.lastRunAt).toBe(NOW.toISOString());
      // Pull-back must not have spawned a sweep-out transaction.
      expect(Array.from(snapIds()).filter(id => !snap.has(id)).filter(id => id !== seededId)).toHaveLength(0);
    } finally {
      cleanupAdded(snap);
      // The seeded tx itself was flipped 'returned' by the engine — remove it.
      const i = db.sweepTransactions.findIndex(t => t.id === seededId);
      if (i !== -1) db.sweepTransactions.splice(i, 1);
      mirrorPortfolioPatch('p1', { utilized: p1UtilBefore });
    }
  });

  it('never pulls back a whole transaction past the ceiling (overshoot guard)', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === acctId)!;
    const balBefore = acct.balance;
    const seededId = `tbs-${STAMP}-b`;
    await seedMaturedSweep(seededId, acctId, 'p1', 60_000, 0);
    const snap = snapIds();

    let ruleId = '';
    try {
      // Band is only 20k tall: returning the whole 60k sweep would overshoot
      // the ceiling, so the pull-back is skipped and the balance is untouched.
      const create = await request(app).post('/api/rules').set(auth()).send({
        name: `Overshoot ${STAMP}`, accountId: acctId, portfolioId: 'p1', triggerType: 'target',
        targetBalance: balBefore + 30_000, maxBalance: balBefore + 50_000,
        schedule: 'daily', timeOfDay: '18:00',
      });
      expect(create.status).toBe(201);
      ruleId = create.body.id;

      await runNightlySweeps(NOW);

      expect(acct.balance).toBe(balBefore);
      expect(db.sweepTransactions.find(t => t.id === seededId)!.status).toBe('swept_out');
    } finally {
      cleanupAdded(snap);
    }
  });

  it('sweeps the excess back out above the ceiling (classic path on maxBalance)', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === acctId)!;
    const balBefore = acct.balance;
    // The engine still honors per-client portfolio caps, so pick a venue the
    // seeded user actually has headroom at (the engine's own tryPlace logic).
    const venue = ['p4', 'p1', 'p3'].map(id => db.portfolios.find(p => p.id === id)!)
      .find(p => {
        if (!p || p.status !== 'open') return false;
        const clientUsed = db.sweepTransactions
          .filter(t => t.userId === 'u1' && t.portfolioId === p.id && t.status !== 'failed')
          .reduce((a, t) => a + t.amount, 0);
        return Math.min(p.capacity - p.utilized, p.maxPerClient ? Math.max(0, p.maxPerClient - clientUsed) : Infinity) >= 10_000;
      });
    expect(venue).toBeTruthy();
    const venueId = venue!.id;
    const venueUtilBefore = venue!.utilized;

    let ruleId = '';
    try {
      const create = await request(app).post('/api/rules').set(auth()).send({
        name: `Ceiling ${STAMP}`, accountId: acctId, portfolioId: venueId, triggerType: 'target',
        targetBalance: balBefore - 20_000, maxBalance: balBefore - 5_000,
        maxSweepAmount: 250_000, schedule: 'daily', timeOfDay: '18:00',
      });
      expect(create.status).toBe(201);
      ruleId = create.body.id;

      await runNightlySweeps(NOW);

      const deploy = db.sweepTransactions.find(t => t.ruleId === ruleId && t.sweptOutAt === NOW.toISOString());
      expect(deploy).toBeTruthy();
      expect(deploy!.amount).toBe(5_000); // excess = balance − maxBalance
      expect(deploy!.status).toBe('swept_out');
      expect(Date.parse(deploy!.sweptOutAt)).toBe(NOW.getTime());
      expect(acct.balance).toBe(balBefore - 5_000);
      expect(venue!.utilized).toBe(venueUtilBefore + 5_000);
    } finally {
      if (venue?.id) mirrorPortfolioPatch(venueId, { utilized: venueUtilBefore });
      if (ruleId) await request(app).delete(`/api/rules/${ruleId}`).set(auth());
    }
  });

  it('stays silent inside the band (no money, no transactions)', async () => {
    parkRules();
    const acct = db.bankAccounts.find(a => a.id === acctId)!;
    const balBefore = acct.balance;
    const snap = snapIds();

    let ruleId = '';
    try {
      const create = await request(app).post('/api/rules').set(auth()).send({
        name: `Band ${STAMP}`, accountId: acctId, portfolioId: 'p1', triggerType: 'target',
        targetBalance: balBefore - 10_000, maxBalance: balBefore + 10_000,
        schedule: 'daily', timeOfDay: '18:00',
      });
      expect(create.status).toBe(201);
      ruleId = create.body.id;

      await runNightlySweeps(NOW);

      expect(acct.balance).toBe(balBefore);
      expect(Array.from(snapIds()).filter(id => !snap.has(id))).toHaveLength(0);
    } finally {
      cleanupAdded(snap);
    }
  });
});
