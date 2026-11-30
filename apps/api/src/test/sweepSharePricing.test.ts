// Revenue-share pricing: SweepPro takes a tiered share of the INTEREST each
// sweep earns — 50% on $100k–$999k, 40% on $1M–$10M, 30% on $10M+ — locked at
// placement and applied only to interest actually credited at settlement.
// Principal is never shared; manual repo orders (no locked share) bear no fee.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { DailySettlementReport } from '@sweeppro/shared';
import { sweepInterestSharePct } from '@sweeppro/shared';
import { app } from '../index.js';
import { db, globalSettings, sharePctForSweep, sweepRangeForPlan } from '../store.js';
import { repoTrades } from '../repoBroker.js';

let token = '';
const auth = () => ({ Authorization: `Bearer ${token}` });
const r2 = (n: number) => Math.round(n * 100) / 100;

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

describe('sweepInterestSharePct bands', () => {
  it('resolves the tiered share by swept amount', () => {
    expect(sweepInterestSharePct(99_999)).toBe(50);    // below floor → lowest band
    expect(sweepInterestSharePct(100_000)).toBe(50);
    expect(sweepInterestSharePct(999_999)).toBe(50);
    expect(sweepInterestSharePct(1_000_000)).toBe(40);
    expect(sweepInterestSharePct(9_999_999)).toBe(40);
    expect(sweepInterestSharePct(10_000_000)).toBe(30);
    expect(sweepInterestSharePct(50_000_000)).toBe(30);
  });

  it('honors admin-configured bands via sharePctForSweep', () => {
    const orig = globalSettings.pricing.shareTiers;
    try {
      globalSettings.pricing.shareTiers = [
        { minAmount: 0, sharePct: 60 },
        { minAmount: 1_000_000, sharePct: 25 },
      ];
      expect(sharePctForSweep(500_000)).toBe(60);
      expect(sharePctForSweep(2_000_000)).toBe(25);
      // Unsorted input still resolves deterministically (resolver sorts).
      globalSettings.pricing.shareTiers = [
        { minAmount: 1_000_000, sharePct: 25 },
        { minAmount: 0, sharePct: 60 },
      ];
      expect(sharePctForSweep(2_000_000)).toBe(25);
    } finally {
      globalSettings.pricing.shareTiers = orig;
    }
  });

  it('prefers a plan’s own bands, then the platform table, then defaults', () => {
    const origPlans = globalSettings.pricing.plans;
    const origGlobal = globalSettings.pricing.shareTiers;
    try {
      globalSettings.pricing.shareTiers = [{ minAmount: 0, sharePct: 10 }];
      globalSettings.pricing.plans = [
        { id: 'core', name: 'Core', feePct: 0, minMonthlyFee: 0, features: [], shareTiers: [{ minAmount: 0, sharePct: 70 }] },
        // Strip any persisted per-plan bands so 'professional' truly inherits
        // the platform table (dev snapshots may carry admin-edited bands).
        ...origPlans.filter(p => p.id !== 'core').map(p => ({ ...p, shareTiers: undefined })),
      ];
      // Plan bands beat the platform table for that plan only.
      expect(sharePctForSweep(500_000, 'core')).toBe(70);
      expect(sharePctForSweep(500_000, 'professional')).toBe(10);
      expect(sharePctForSweep(500_000)).toBe(10);
      // An empty plan table inherits the platform bands.
      globalSettings.pricing.plans = origPlans.map(p => p.id === 'core' ? { ...p, shareTiers: [] } : p);
      expect(sharePctForSweep(500_000, 'core')).toBe(10);
      // No plan bands + no platform table → published defaults.
      globalSettings.pricing.shareTiers = undefined;
      globalSettings.pricing.plans = origPlans.map(p => ({ ...p, shareTiers: undefined }));
      expect(sharePctForSweep(2_000_000, 'core')).toBe(40);
    } finally {
      globalSettings.pricing.plans = origPlans;
      globalSettings.pricing.shareTiers = origGlobal;
    }
  });
});

describe('sweepRangeForPlan', () => {
  it('prefers a plan’s own range, then the platform range, then derives from bands', () => {
    const origPlans = globalSettings.pricing.plans;
    const origRange = globalSettings.pricing.sweepRange;
    const origTiers = globalSettings.pricing.shareTiers;
    try {
      globalSettings.pricing.sweepRange = { min: 50_000, max: 5_000_000 };
      globalSettings.pricing.plans = [
        { id: 'core', name: 'Core', feePct: 0, minMonthlyFee: 0, features: [], sweepRange: { min: 250_000, max: null } },
        ...origPlans.filter(p => p.id !== 'core'),
      ];
      // Plan range beats the platform range; null max = uncapped.
      expect(sweepRangeForPlan('core')).toEqual({ min: 250_000, max: null });
      expect(sweepRangeForPlan('professional')).toEqual({ min: 50_000, max: 5_000_000 });
      // No plan id → platform range.
      expect(sweepRangeForPlan()).toEqual({ min: 50_000, max: 5_000_000 });
      // Plan range null (explicit inherit) falls back to platform — and strip
      // persisted plan bands so band derivation sees the platform table.
      globalSettings.pricing.plans = origPlans.map(p => p.id === 'core'
        ? { ...p, sweepRange: null, shareTiers: undefined }
        : { ...p, shareTiers: undefined });
      expect(sweepRangeForPlan('core')).toEqual({ min: 50_000, max: 5_000_000 });
      // No platform range → derived from the lowest share-band threshold, uncapped.
      globalSettings.pricing.sweepRange = undefined;
      globalSettings.pricing.shareTiers = [{ minAmount: 75_000, sharePct: 50 }];
      expect(sweepRangeForPlan('core')).toEqual({ min: 75_000, max: null });
      // Garbage platform range falls through to the band derivation.
      globalSettings.pricing.sweepRange = { min: Number.NaN, max: 10 };
      expect(sweepRangeForPlan('core')).toEqual({ min: 75_000, max: null });
    } finally {
      globalSettings.pricing.plans = origPlans;
      globalSettings.pricing.sweepRange = origRange;
      globalSettings.pricing.shareTiers = origTiers;
    }
  });
});

describe('settlement interest share', () => {
  const date = '2049-06-15';
  const stamp = Date.now();
  const pushed: unknown[] = [];

  const sweep = (id: string, amount: number, interest: number, sharePct?: number, status: 'returned' | 'earned' = 'returned') => ({
    id, userId: 'u1', ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
    amount, interestAmount: interest, sharePct, status,
    sweptOutAt: `${date}T08:00:00.000Z`, returnedAt: `${date}T18:00:00.000Z`, hash: 'x'.repeat(64),
  });

  const repoTrade = (id: string, interest: number, sharePct?: number) => ({
    id, orderId: `ro-${id}`, userId: 'u1', providerId: 'bny' as never,
    portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
    openDate: '2049-05-01', maturityDate: date, amount: 2_000_000, currency: 'USD',
    ratePct: 4.2, interestAmount: interest, collateralValue: 2_000_000, marginCallAmount: 0,
    status: 'matured' as never, createdAt: new Date().toISOString(),
    sharePct, hash: 'x'.repeat(64),
  });

  // Legacy rows resolve bands through the sweeping user's plan — strip any
  // persisted per-plan bands so the platform table / published defaults apply
  // deterministically regardless of admin edits in the dev snapshot.
  const origPlans = globalSettings.pricing.plans;

  beforeAll(() => {
    globalSettings.pricing.plans = origPlans.map(p => ({ ...p, shareTiers: undefined }));
    // Locked share wins over the band table: $2M would resolve 40% by amount,
    // but this row was placed under a 30% promo → the locked 30% applies.
    const locked = sweep(`sw-lock-${stamp}`, 2_000_000, 800, 30);
    // Legacy row without sharePct → band fallback: $500k → 50%.
    const legacy = sweep(`sw-legacy-${stamp}`, 500_000, 100, undefined, 'earned');
    // Sweep-placed repo trade: share locked on the order → fee on interest.
    const repoShared = repoTrade(`rt-shared-${stamp}`, 200, 40);
    // Manual repo order: no sharePct → interest is fee-free.
    const repoManual = repoTrade(`rt-manual-${stamp}`, 150, undefined);
    db.sweepTransactions.push(locked as never, legacy as never);
    repoTrades.push(repoShared as never, repoManual as never);
    pushed.push(locked, legacy, repoShared, repoManual);
  });

  afterAll(() => {
    const ids = new Set(pushed.map((p) => (p as { id: string }).id));
    for (let i = db.sweepTransactions.length - 1; i >= 0; i--) {
      if (ids.has(db.sweepTransactions[i].id)) db.sweepTransactions.splice(i, 1);
    }
    for (let i = repoTrades.length - 1; i >= 0; i--) {
      if (ids.has(repoTrades[i].id)) repoTrades.splice(i, 1);
    }
    globalSettings.pricing.plans = origPlans;
  });

  it('charges the locked share on sweep interest and the band fallback on legacy rows', async () => {
    const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;

    const lockedInt = body.items.find(i => i.type === 'sweep_interest' && i.refs?.sweepId === `sw-lock-${stamp}`);
    expect(lockedInt?.gross).toBe(800);
    expect(lockedInt?.fees).toBe(r2(800 * 0.30)); // locked 30%, not the 40% band

    const legacySettle = body.items.find(i => i.type === 'sweep_settlement' && i.refs?.sweepId === `sw-legacy-${stamp}`);
    expect(legacySettle?.fees).toBe(0); // principal never shared
    const legacyInt = body.items.find(i => i.type === 'sweep_interest' && i.refs?.sweepId === `sw-legacy-${stamp}`);
    expect(legacyInt?.fees).toBe(r2(100 * 0.50)); // $500k → 50% band fallback
  });

  it('charges repo interest only when the trade carries a locked share', async () => {
    const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;

    const sharedInt = body.items.find(i => i.type === 'repo_interest' && i.refs?.repoTradeId === `rt-shared-${stamp}`);
    expect(sharedInt?.fees).toBe(r2(200 * 0.40));

    const manualInt = body.items.find(i => i.type === 'repo_interest' && i.refs?.repoTradeId === `rt-manual-${stamp}`);
    expect(manualInt?.gross).toBe(150);
    expect(manualInt?.fees).toBe(0);
  });

  it('applies admin-configured bands to legacy sweeps but never overrides a locked share', async () => {
    const orig = globalSettings.pricing.shareTiers;
    try {
      globalSettings.pricing.shareTiers = [{ minAmount: 0, sharePct: 10 }];
      const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
      expect(res.status).toBe(200);
      const body = res.body as DailySettlementReport;

      // Legacy row (no locked sharePct) resolves through the live bands.
      const legacyInt = body.items.find(i => i.type === 'sweep_interest' && i.refs?.sweepId === `sw-legacy-${stamp}`);
      expect(legacyInt?.fees).toBe(r2(100 * 0.10));
      // The locked 30% survives a band-table change.
      const lockedInt = body.items.find(i => i.type === 'sweep_interest' && i.refs?.sweepId === `sw-lock-${stamp}`);
      expect(lockedInt?.fees).toBe(r2(800 * 0.30));
    } finally {
      globalSettings.pricing.shareTiers = orig;
    }
  });
});
