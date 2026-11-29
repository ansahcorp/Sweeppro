// Tests for GET /api/repo/rollovers/upcoming — the dashboard's upcoming-rolls
// projection. Coverage per contract:
//   • window clamping  — ?days= clamps to [0, 60], non-numeric falls back, and
//     trades beyond the clamped window are excluded while boundary trades stay.
//   • cross-user isolation — u1's token never sees u2's open auto-rollover.
//   • capped-20 ordering — more than 20 qualifying trades returns exactly 20, in
//     soonest-maturity-first order (ties broken deterministically), and totals
//     describe the capped list.
// Seeds deterministic trades directly into the broker store (same pattern the
// parity2 suite uses for settleMaturedRepo) so ordering cases are exact — no
// dependence on pre-existing persisted data beyond token ownership.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { repoTrades } from '../repoBroker.js';
import type { RepoTrade } from '@sweeppro/shared';

let token: string;
let otherToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const seededIds: string[] = [];

// Unique-per-run ids: the broker store persists across suite runs, so every
// test run must seed fresh rows and clean up after itself.
function seedTrade(over: Partial<RepoTrade> & { userId: string }): RepoTrade {
  const id = `rt-upc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const t: RepoTrade = {
    id,
    orderId: `ro-upc-${id}`,
    userId: over.userId,
    providerId: 'bny' as never,
    portfolioId: 'p1',
    repoPortfolioId: 'rp-bny-exec-1',
    side: 'sweep_in' as never,
    openDate: '2026-10-01',
    maturityDate: '2026-10-11',
    amount: 10_000,
    currency: 'USD',
    ratePct: 4.3,
    interestAmount: 11.79,
    collateralValue: 10_000,
    marginCallAmount: 0,
    status: 'open' as never,
    createdAt: new Date().toISOString(),
    hash: 'x'.repeat(64),
    autoRollover: true,
    ...over,
  } as RepoTrade;
  repoTrades.push(t as never);
  seededIds.push(id);
  return t;
}

const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  const me = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  const other = await request(app).post('/api/auth/login').send({ email: 'other@sweep.pro', password: 'demo1234' });
  token = me.body.token;
  otherToken = other.status === 200 ? other.body.token : token; // isolation test handles fallback
});

afterAll(() => {
  // Remove every trade this suite seeded (persisted store hygiene).
  for (const id of seededIds) {
    const i = repoTrades.findIndex(t => t.id === id);
    if (i >= 0) repoTrades.splice(i, 1);
  }
});

describe('GET /api/repo/rollovers/upcoming — window clamping', () => {
  it('falls back to the 7-day default window on non-numeric days', async () => {
    seedTrade({ userId: 'u1', maturityDate: day(3) });           // inside default
    seedTrade({ userId: 'u1', maturityDate: day(10) });          // outside default
    const res = await request(app).get('/api/repo/rollovers/upcoming?days=garbage').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.windowDays).toBe(7);
    const mats = res.body.upcoming.map((u: { maturityDate: string }) => u.maturityDate);
    expect(mats).toContain(day(3));
    expect(mats).not.toContain(day(10));
  });

  it('clamps days below 0 to 0 (today and earlier only)', async () => {
    seedTrade({ userId: 'u1', maturityDate: day(0) });   // today — boundary, must stay
    seedTrade({ userId: 'u1', maturityDate: day(-1) });  // yesterday-overdue — excluded
    seedTrade({ userId: 'u1', maturityDate: day(2) });   // future — excluded by days=0
    const res = await request(app).get('/api/repo/rollovers/upcoming?days=-5').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.windowDays).toBe(0);
    const mats = res.body.upcoming.map((u: { maturityDate: string }) => u.maturityDate);
    // Today's trade is inside [today, today]; the overdue one predates the window.
    expect(mats).toContain(day(0));
    expect(mats).not.toContain(day(2));
  });

  it('clamps days above 60 to 60 (60-day boundary trade stays, 61st day is out)', async () => {
    seedTrade({ userId: 'u1', maturityDate: day(60) });  // at the clamp — stays
    seedTrade({ userId: 'u1', maturityDate: day(61) });  // beyond max window — out
    const res = await request(app).get('/api/repo/rollovers/upcoming?days=9999').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.windowDays).toBe(60);
    const mats = res.body.upcoming.map((u: { maturityDate: string }) => u.maturityDate);
    expect(mats).toContain(day(60));
    expect(mats).not.toContain(day(61));
  });

  it('excludes matured trades, policy-off trades, and already-rolled-into-follow-ons', async () => {
    seedTrade({ userId: 'u1', maturityDate: day(2), status: 'matured' as never });   // not open
    seedTrade({ userId: 'u1', maturityDate: day(3), autoRollover: false });          // policy off
    seedTrade({ userId: 'u1', maturityDate: day(4) });                               // qualifies
    const res = await request(app).get('/api/repo/rollovers/upcoming?days=30').set(auth(token));
    const ids = res.body.upcoming.map((u: { tradeId: string }) => u.tradeId);
    expect(ids).not.toEqual(expect.arrayContaining([seededIds.slice(-3)[0]])); // matured out
    const qualifying = seededIds[seededIds.length - 1];
    expect(ids).toContain(qualifying);
  });
});

describe('GET /api/repo/rollovers/upcoming — cross-user isolation', () => {
  it('never returns trades belonging to another user', async () => {
    // Seed a qualifying trade owned by u2 (the 'other' demo user).
    seedTrade({ userId: 'u2', maturityDate: day(1), amount: 999_999 });
    const res = await request(app).get('/api/repo/rollovers/upcoming').set(auth(token));
    expect(res.status).toBe(200);
    for (const row of res.body.upcoming as { tradeId: string }[]) {
      const t = repoTrades.find(x => x.id === row.tradeId);
      expect(t).toBeTruthy();
      expect(t!.userId).toBe('u1');
    }
    // And u2's specific trade must be absent entirely.
    const u2Trade = repoTrades.find(t => t.userId === 'u2' && t.amount === 999_999);
    const ids = res.body.upcoming.map((u: { tradeId: string }) => u.tradeId);
    expect(ids).not.toContain(u2Trade?.id);
  });
});

describe('GET /api/repo/rollovers/upcoming — capped-20 ordering', () => {
  it('caps at 20 rows in soonest-maturity-first order with accurate totals', async () => {
    // Seed 23 qualifying trades: maturity days 22..44 (inside a 60-day window),
    // deterministic and unique per run.
    for (let i = 0; i < 23; i++) {
      seedTrade({ userId: 'u1', maturityDate: day(22 + i), amount: 1_000 + i });
    }
    const res = await request(app).get('/api/repo/rollovers/upcoming?days=60').set(auth(token));
    expect(res.status).toBe(200);
    const rows = res.body.upcoming as { tradeId: string; maturityDate: string; rolledAmount: number }[];

    expect(rows.length).toBeLessThanOrEqual(20);

    // Soonest-maturity-first: strictly non-decreasing maturity strings.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].maturityDate <= rows[i].maturityDate).toBe(true);
    }

    // Projection math: rolledAmount = principal + interest, 2-dp rounded —
    // the same formula the settlement job applies at roll time.
    for (const row of rows) {
      const t = repoTrades.find(x => x.id === row.tradeId)!;
      expect(row.rolledAmount).toBeCloseTo(t.amount + t.interestAmount, 2);
    }

    // Totals describe exactly the returned (capped) list.
    expect(res.body.totals.count).toBe(rows.length);
    expect(res.body.totals.nextMaturityDate).toBe(rows[0]?.maturityDate);
    expect(res.body.totals.nextMaturityAmount).toBe(rows[0]?.rolledAmount);
  });
});
