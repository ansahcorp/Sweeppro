// Plan feature toggles + executive report engine tests.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { PLANS } from '../store.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
let userToken = '';
let adminToken = '';

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  userToken = u.body.token;
  const a = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  adminToken = a.body.token;
});

describe('plan feature toggles', () => {
  it('returns the caller plan with feature statuses', async () => {
    const res = await request(app).get('/api/features').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body.planId).toBe('professional');
    expect(res.body.features.length).toBeGreaterThanOrEqual(5);
    for (const f of res.body.features) {
      expect(typeof f.enabled).toBe('boolean');
      expect(f.label).toBeTruthy();
    }
  });

  it('rejects unauthenticated access', async () => {
    expect((await request(app).get('/api/features')).status).toBe(401);
    expect((await request(app).patch('/api/features').send({})).status).toBe(401);
  });

  it('forbids non-admin PATCH', async () => {
    const res = await request(app).patch('/api/features').set(auth(userToken))
      .send({ planId: 'core', featureFlags: { developer_api: true } });
    expect(res.status).toBe(403);
  });

  it('admin can disable a feature and the enforcement middleware rejects usage; re-enable restores', async () => {
    // Disable wallet operations on the active (professional) plan.
    const off = await request(app).patch('/api/features').set(auth(adminToken))
      .send({ planId: 'professional', featureFlags: { wallet_operations: false } });
    expect(off.status).toBe(200);
    expect(off.body.featureFlags.wallet_operations).toBe(false);

    // The features endpoint reflects the toggle.
    const status = await request(app).get('/api/features').set(auth(userToken));
    expect(status.body.features.find((f: { key: string }) => f.key === 'wallet_operations').enabled).toBe(false);

    // Enforcement: wallet ops now 403 with the machine-readable code.
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    expect(wallets.status).toBe(200);
    const walletId = wallets.body[0]?.id;
    if (walletId) {
      const blocked = await request(app).post(`/api/wallets/${walletId}/operations`)
        .set(auth(userToken)).set('Idempotency-Key', 'feat-toggle-test-1')
        .send({ kind: 'send', amount: 1, currency: 'USD', destination: 'x' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('PLAN_FEATURE_DISABLED');
    }

    // Restore.
    const on = await request(app).patch('/api/features').set(auth(adminToken))
      .send({ planId: 'professional', featureFlags: { wallet_operations: true } });
    expect(on.status).toBe(200);
    expect(on.body.featureFlags.wallet_operations).toBe(true);
  });

  it('validates unknown plans and non-boolean flags', async () => {
    const badPlan = await request(app).patch('/api/features').set(auth(adminToken))
      .send({ planId: 'nope', featureFlags: { developer_api: true } });
    expect(badPlan.status).toBe(400);

    const badType = await request(app).patch('/api/features').set(auth(adminToken))
      .send({ planId: 'core', featureFlags: { developer_api: 'yes' } });
    expect(badType.status).toBe(400);

    const badKey = await request(app).patch('/api/features').set(auth(adminToken))
      .send({ planId: 'core', featureFlags: { teleport: true } });
    expect(badKey.status).toBe(400);
  });
});

describe('executive report engine', () => {
  it('generates a comprehensive report with meta and PDF', async () => {
    const res = await request(app).post('/api/reports/generate').set(auth(userToken))
      .send({ templateId: 'monthly' });
    expect(res.status).toBe(201);
    expect(res.body.meta).toBeTruthy();
    expect(typeof res.body.meta.volume).toBe('number');
    expect(res.body.pdfBase64?.length ?? 0).toBeGreaterThan(1000);

    const c: string = res.body.content;
    expect(c).toContain('1. EXECUTIVE SUMMARY');
    expect(c).toContain('2. PERFORMANCE & BENCHMARK');
    expect(c).toContain('RISK & COUNTERPARTY EXPOSURE');
    expect(c).toContain('LIQUIDITY PROFILE');
    expect(c).toContain('FEES & COSTS');
    expect(c).toContain('OBSERVATIONS & RECOMMENDATIONS');
    expect(c).toContain('METHODOLOGY & DISCLOSURES');
    // KPI transparency fields from the scenario/dashboard fixes:
    expect(c).not.toContain('NaN');
    expect(c).not.toContain('undefined');
  });

  it('rejects unknown templates', async () => {
    const res = await request(app).post('/api/reports/generate').set(auth(userToken))
      .send({ templateId: 'does-not-exist' });
    expect(res.status).toBe(400);
  });
});

describe('scenario model sanity', () => {
  it('caps deployable excess by capacity and reports the basis', async () => {
    const res = await request(app).post('/api/ai/scenario').set(auth(userToken))
      .send({ threshold: 500_000, allocation: [{ portfolioId: 'p4', percent: 100 }], frequencyPerWeek: 7 });
    expect(res.status).toBe(200);
    // p4 (Overnight Treasury Sweep) has ~56M free capacity — larger than the
    // USD excess (~784k), so the binding constraint is excess.
    expect(res.body.cappedBy).toBe('excess');
    expect(res.body.deployableUsd).toBeLessThanOrEqual(res.body.totalBalanceUsd);
    expect(res.body.utilizationPct).toBe(100); // daily sweeps × 1-day duration → continuous
    // NGN balances must be excluded, not FX-inflated. The endpoint reads
    // Prisma directly while /api/accounts serves the in-memory mirror, and the
    // dev server shares this MySQL — derive the expectation from the same
    // source the endpoint uses or live drift makes the test flaky.
    const { prisma } = await import('../prisma.js');
    const me = await prisma.user.findUnique({ where: { email: 'user@sweep.pro' } });
    const rows = await prisma.bankAccount.findMany({ where: { userId: me!.id } });
    const usdSum = rows
      .filter(a => (a.currency || 'USD') === 'USD')
      .reduce((s, a) => s + parseFloat(String(a.balance)), 0);
    expect(res.body.totalBalanceUsd).toBe(Math.round(usdSum));
    const ngn = res.body.nonUsdExcluded.find((n: { currency: string }) => n.currency === 'NGN');
    expect(ngn).toBeTruthy();
    expect(ngn.usdEquivalent).toBeLessThan(100_000); // 96.4M NGN ≈ $63k, not $96M
  });

  it('fully continuous utilization for daily sweeps into 7-day paper', async () => {
    const res = await request(app).post('/api/ai/scenario').set(auth(userToken))
      .send({ threshold: 100_000, allocation: [{ portfolioId: 'p1', percent: 100 }], frequencyPerWeek: 7 });
    expect(res.body.utilizationPct).toBe(100);
  });
});
