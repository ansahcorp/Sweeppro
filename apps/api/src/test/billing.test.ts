// Billing interest statement: SweepPro's fee is a share of the interest each
// settled sweep earned (band-tiered by swept amount, locked at placement), so
// it may only ever be computed over sweeps whose principal actually settled
// (`returned`, or the legacy `earned`). The statement used to sum every sweep
// row in the month — pending, in-flight, cancelled and failed rows were all
// billed as if they had executed.
//
// Hermetic: the Prisma module is mocked (same pattern as
// providerIntegrity.boot.test.ts), so no database is needed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { BillingInfo } from '@sweeppro/shared';

const { rows } = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));

vi.mock('../prisma.js', () => {
  const reject = () => Promise.reject(new Error('hermetic billing test — Prisma mocked'));
  const sweepTransaction = {
    findMany: async (args: {
      where?: { userId?: string; status?: { in?: string[] }; sweptOutAt?: { gte?: Date } };
      orderBy?: { sweptOutAt?: 'asc' | 'desc' };
      take?: number;
    } = {}) => {
      const w = args.where ?? {};
      let out = rows.filter(r => (w.userId ? r.userId === w.userId : true));
      if (w.status?.in) out = out.filter(r => w.status!.in!.includes(r.status as string));
      if (w.sweptOutAt?.gte) {
        const from = new Date(w.sweptOutAt.gte).getTime();
        out = out.filter(r => (r.sweptOutAt as Date).getTime() >= from);
      }
      out = [...out].sort((a, b) => (b.sweptOutAt as Date).getTime() - (a.sweptOutAt as Date).getTime());
      return args.take ? out.slice(0, args.take) : out;
    },
    findFirst: async () => null,
    update: async () => ({}),
    count: async () => 0,
  };
  const otherModel = new Proxy({}, { get: () => () => reject() });
  const client = new Proxy({}, {
    get: (_t, prop) => (prop === '$connect' || prop === '$disconnect' ? () => Promise.resolve()
      : prop === 'sweepTransaction' ? sweepTransaction
      : otherModel),
  });
  return { prisma: client };
});

import { app } from '../index.js';
import { globalSettings } from '../store.js';

const r2 = (n: number) => Math.round(n * 100) / 100;
let token = '';
let userId = '';
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
  userId = res.body.user.id;

  const now = new Date();
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 2, 12, 0, 0);
  const row = (id: string, status: string, amount: number, interestAmount = 0) => ({
    id, userId, ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
    amount, interestAmount, status, sweptOutAt: thisMonth, returnedAt: null,
  });
  rows.push(
    row('sw-settled', 'returned', 100_000, 100),   // $100k band → 50% share → fee 50
    row('sw-legacy', 'earned', 50_000, 40),        // sub-band floor → 50% → fee 20
    row('sw-pending', 'pending', 500_000, 999),
    row('sw-inflight', 'swept_out', 400_000, 888),
    row('sw-cancelled', 'cancelled', 250_000, 777),
    row('sw-failed', 'failed', 300_000, 666),
  );
});

// Band lookup fallback: these rows carry no locked sharePct, so the statement
// resolves the tier from the swept amount (both land in the 50% band). Strip
// persisted per-plan bands so the published defaults apply deterministically —
// dev snapshots may carry admin-edited plan tables.
const shareOf = (amount: number) => (amount >= 10_000_000 ? 30 : amount >= 1_000_000 ? 40 : 50);
const origPlans = globalSettings.pricing.plans;
beforeAll(() => {
  globalSettings.pricing.plans = origPlans.map(p => ({ ...p, shareTiers: undefined }));
});
afterAll(() => {
  globalSettings.pricing.plans = origPlans;
});

describe('billing interest statement', () => {
  it('charges the interest share only on settled sweeps', async () => {
    const res = await request(app).get('/api/billing').set(auth());
    expect(res.status).toBe(200);
    const body = res.body as BillingInfo;

    // Settled principal only: returned 100k + legacy earned 50k.
    expect(body.volumeThisMonth).toBe(150_000);
    // Interest: 100 + 40 = 140; share 50% → fee 70, kept 70.
    expect(body.interestThisMonth).toBe(140);
    expect(body.feesThisMonth).toBe(70);
    expect(body.keptThisMonth).toBe(70);
    expect(body.blendedSharePct).toBe(50);

    // The statement lists charged fees only — never a pending/in-flight row.
    expect(body.recentFees.map(f => f.sweepId).sort()).toEqual(['sw-legacy', 'sw-settled']);
    for (const f of body.recentFees) {
      const interest = f.sweepId === 'sw-settled' ? 100 : 40;
      const volume = f.sweepId === 'sw-settled' ? 100_000 : 50_000;
      expect(f.interest).toBe(interest);
      expect(f.volume).toBe(volume);
      expect(f.sharePct).toBe(shareOf(volume));
      expect(f.fee).toBe(r2(interest * f.sharePct / 100));
      expect(f.net).toBe(r2(interest - f.fee));
    }
  });

  it('bills nothing when no sweep has settled', async () => {
    const snapshot = rows.splice(0, rows.length);
    rows.push(
      { id: 'sw-only-pending', userId, accountId: 'a1', portfolioId: 'p1', amount: 900_000, interestAmount: 500, status: 'pending', sweptOutAt: new Date(), returnedAt: null },
      { id: 'sw-only-cancelled', userId, accountId: 'a1', portfolioId: 'p1', amount: 700_000, interestAmount: 400, status: 'cancelled', sweptOutAt: new Date(), returnedAt: null },
    );
    try {
      const res = await request(app).get('/api/billing').set(auth());
      expect(res.status).toBe(200);
      const body = res.body as BillingInfo;
      expect(body.feesThisMonth).toBe(0);
      expect(body.interestThisMonth).toBe(0);
      expect(body.keptThisMonth).toBe(0);
      expect(body.volumeThisMonth).toBe(0);
      expect(body.blendedSharePct).toBe(0);
      expect(body.recentFees).toHaveLength(0);
    } finally {
      rows.splice(0, rows.length, ...snapshot);
    }
  });
});
