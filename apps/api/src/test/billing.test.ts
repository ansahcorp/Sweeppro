// Billing fee statement: a fee is charged per executed sweep, so it may only
// ever be computed over sweeps whose principal actually settled (`returned`,
// or the legacy `earned`). The statement used to sum every sweep row in the
// month — pending, in-flight, cancelled and failed rows were all billed as if
// they had executed.
//
// Hermetic: the Prisma module is mocked (same pattern as
// providerIntegrity.boot.test.ts), so no database is needed.
import { describe, it, expect, beforeAll, vi } from 'vitest';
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
import { PLANS, billing } from '../store.js';
import { CONFIG } from '../config.js';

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
  const row = (id: string, status: string, amount: number) => ({
    id, userId, ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
    amount, interestAmount: 0, status, sweptOutAt: thisMonth, returnedAt: null,
  });
  rows.push(
    row('sw-settled', 'returned', 100_000),
    row('sw-legacy', 'earned', 50_000),
    row('sw-pending', 'pending', 500_000),
    row('sw-inflight', 'swept_out', 400_000),
    row('sw-cancelled', 'cancelled', 250_000),
    row('sw-failed', 'failed', 300_000),
  );
});

const feePct = () => (PLANS.find(p => p.id === billing.planId)?.feePct ?? CONFIG.platform.reportPlanFeeFallbackPct) / 100;

describe('billing fee statement', () => {
  it('charges the plan fee only on settled sweeps', async () => {
    const res = await request(app).get('/api/billing').set(auth());
    expect(res.status).toBe(200);
    const body = res.body as BillingInfo;

    // Settled principal only: returned 100k + legacy earned 50k.
    expect(body.volumeThisMonth).toBe(150_000);
    expect(body.feesThisMonth).toBe(r2(150_000 * feePct()));

    // The statement lists charged fees only — never a pending/in-flight row.
    expect(body.recentFees.map(f => f.sweepId).sort()).toEqual(['sw-legacy', 'sw-settled']);
    for (const f of body.recentFees) {
      expect(f.fee).toBe(r2(f.volume * feePct()));
      expect(f.feePct).toBe(PLANS.find(p => p.id === billing.planId)?.feePct ?? CONFIG.platform.reportPlanFeeFallbackPct);
    }
  });

  it('bills nothing when no sweep has settled', async () => {
    const snapshot = rows.splice(0, rows.length);
    rows.push(
      { id: 'sw-only-pending', userId, accountId: 'a1', portfolioId: 'p1', amount: 900_000, interestAmount: 0, status: 'pending', sweptOutAt: new Date(), returnedAt: null },
      { id: 'sw-only-cancelled', userId, accountId: 'a1', portfolioId: 'p1', amount: 700_000, interestAmount: 0, status: 'cancelled', sweptOutAt: new Date(), returnedAt: null },
    );
    try {
      const res = await request(app).get('/api/billing').set(auth());
      expect(res.status).toBe(200);
      const body = res.body as BillingInfo;
      expect(body.feesThisMonth).toBe(0);
      expect(body.volumeThisMonth).toBe(0);
      expect(body.recentFees).toHaveLength(0);
    } finally {
      rows.splice(0, rows.length, ...snapshot);
    }
  });
});
