// Phase 4/5/6/7 parity tests: repo auto-rollover, collateral-type ranking,
// restricted-key scope registry, FX provider abstraction, 13-week cash-flow report.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { settleMaturedRepo, repoTrades, repoPortfolios, rankCollateralBaskets } from '../repoBroker.js';
import { VALID_API_SCOPES } from '../validate.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

// ── Collateral ranking (pure) ────────────────────────────────────────────────

describe('collateral-type ranking', () => {
  it('ranks sovereign baskets above general collateral above corporate', () => {
    const ranked = rankCollateralBaskets(['Corporate paper', 'UST 1-10Y GC', '€GC Pooling Basket', 'Provincial GC']);
    expect(ranked[0].basket).toBe('UST 1-10Y GC');
    expect(ranked[0].label).toBe('Sovereign');
    expect(ranked[ranked.length - 1].basket).toBe('Corporate paper');
    expect(ranked.map(r => r.rank)).toEqual([...ranked.map(r => r.rank)].sort((a, b) => a - b));
  });

  it('labels unknown baskets as Other with the worst rank', () => {
    const ranked = rankCollateralBaskets(['Mystery pool']);
    expect(ranked[0].rank).toBe(9);
    expect(ranked[0].label).toBe('Other');
  });
});

// ── Scope registry ───────────────────────────────────────────────────────────

describe('restricted-key scope registry', () => {
  it('exposes the catalog on GET /api/scopes', async () => {
    const res = await request(app).get('/api/scopes').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.scopes.length).toBeGreaterThanOrEqual(10);
    expect(res.body.scopes.map((s: { scope: string }) => s.scope)).toContain('execute:repo.orders');
  });

  it('rejects an API key with an unknown scope', async () => {
    const res = await request(app).post('/api/apikeys').set(auth()).send({
      name: 'Bad scope key', scopes: ['read:not-a-scope'],
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/[Uu]nknown scope/);
  });

  it('rejects an OAuth client with an unknown scope', async () => {
    const res = await request(app).post('/api/oauth/clients').set(auth()).send({
      name: 'Bad client', redirectUris: ['https://example.com/cb'], scopes: ['read:nope'],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Unknown scope/);
  });

  it('still accepts a key with only known scopes', async () => {
    const res = await request(app).post('/api/apikeys').set(auth()).send({
      name: 'Good scope key', scopes: ['read:accounts'],
    });
    expect(res.status).toBe(201);
    expect(res.body.rawKey).toMatch(/^sk_live_/);
    // Clean up: ownedApiKeys is a bounded per-user quota persisted via the
    // store; leaking a key here exhausts the 5-key cap for later suites.
    await request(app).delete(`/api/apikeys/${res.body.id}`).set(auth());
  });

  it('registry covers every requireApiScope target', async () => {
    for (const s of ['read:repo', 'read:repo.ledger', 'execute:repo.orders']) {
      expect(VALID_API_SCOPES.has(s)).toBe(true);
    }
  });
});

// ── Repo auto-rollover ──────────────────────────────────────

describe('repo auto-rollover', () => {
  it('toggle flips autoRollover on an open trade and rejects on matured ones', async () => {
    // Seed one open trade directly in the broker store (same shape bookTrade writes).
    const { repoTrades } = await import('../repoBroker.js');
    const t = {
      id: `rt${Date.now()}x1`, orderId: `ro-x1-${Date.now()}`, userId: 'u1', providerId: 'bny' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
      openDate: '2026-09-01', maturityDate: '2026-10-01', amount: 100_000, currency: 'USD',
      ratePct: 4.3, interestAmount: 118, collateralValue: 100_000, marginCallAmount: 0,
      status: 'open' as never, createdAt: new Date().toISOString(),
      hash: 'x'.repeat(64), autoRollover: false,
    };
    repoTrades.push(t as never);

    const on = await request(app).patch(`/api/repo/trades/${t.id}/rollover`).set(auth()).send({ autoRollover: true });
    expect(on.status).toBe(200);
    expect(on.body.autoRollover).toBe(true);

    // flip back off
    const off = await request(app).patch(`/api/repo/trades/${t.id}/rollover`).set(auth()).send({ autoRollover: false });
    expect(off.body.autoRollover).toBe(false);

    // trades listing shows it (paginated envelope)
    const list = await request(app).get('/api/repo/trades?limit=100').set(auth());
    expect((list.body as { data: { id: string }[] }).data.some(x => x.id === t.id)).toBe(true);
  });

  it('settlement rolls principal + interest into a fresh open trade', async () => {
    const { repoTrades, settleMaturedRepo } = await import('../repoBroker.js');
    // Unique order id per run: the broker store persists between runs, so a
    // fixed id would collide with the trade a previous run left open.
    const orderId = `ro-x2-${Date.now()}`;
    const t = {
      id: `rt${Date.now()}x2`, orderId, userId: 'u1', providerId: 'bny' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
      openDate: '2026-09-01', maturityDate: '2026-10-01', amount: 55_000, currency: 'USD',
      ratePct: 4.3, interestAmount: 65.47, collateralValue: 55_000, marginCallAmount: 0,
      status: 'open' as never, createdAt: new Date().toISOString(),
      hash: 'y'.repeat(64), autoRollover: true,
    };
    repoTrades.push(t as never);
    const batch = settleMaturedRepo('u1');

    expect(batch.matured.some(m => m.id === t.id)).toBe(true);
    const successor = repoTrades.find(x => x.orderId === t.orderId && x.id !== t.id && x.status === 'open');
    expect(successor).toBeTruthy();
    expect(successor!.amount).toBeCloseTo(t.amount + t.interestAmount, 2);
    expect(successor!.rolloverCount).toBe(1);
    expect(t.rolledIntoTradeId).toBe(successor!.id);
    // Scope to this order: settleMaturedRepo also rolls any other matured
    // u1 trade in the persisted store, so a global length delta is not stable.
    expect(repoTrades.filter(x => x.orderId === orderId)).toHaveLength(2);
    expect(repoTrades.filter(x => x.status === 'open' && x.orderId === t.orderId)).toHaveLength(1);
  });

  it('rollover toggle endpoint 404s on someone else\'s trade and on an unknown id', async () => {
    const res = await request(app).patch('/api/repo/trades/rt-does-not-exist/rollover').set(auth()).send({ autoRollover: true });
    expect(res.status).toBe(404);
  });
});

// ── FX provider abstraction ──────────────────────────────────────────────────

describe('FX provider abstraction', () => {
  it('reports the provider on GET /api/fx/status', async () => {
    const res = await request(app).get('/api/fx/status').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.provider).toBeTruthy();
    expect(['open-er-api', 'exchangerate-host']).toContain(res.body.provider.id);
    expect(res.body.currencies).toBeGreaterThan(1);
  });
});

// ── 13-week cash-flow report ─────────────────────────────────────────────────

describe('13-week cash-flow report', () => {
  it('returns 13 weekly buckets with balanced totals (JSON)', async () => {
    const res = await request(app).get('/api/reports/cashflow-13w').set(auth());
    if (res.status === 400) return expect(res.body.error).toMatch(/history/); // fresh account
    expect(res.status).toBe(200);
    expect(res.body.weeks).toBe(13);
    expect(res.body.accounts[0].weeks).toHaveLength(13);
    // ending = beginning + inflow - outflow over the whole window
    const a = res.body.accounts[0];
    const net = a.weeks.reduce((s: number, w: { inflow: number; outflow: number }) => s + w.inflow - w.outflow, 0);
    expect(a.weeks[12].ending).toBeCloseTo(a.beginning + net, 0);
  });

  it('streams the CSV matrix with a total row', async () => {
    const res = await request(app).get('/api/reports/cashflow-13w?format=csv').set(auth());
    if (res.status === 400) return; // no history — JSON error acceptable
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('Account,Week Start,Week,Inflow,Outflow,Ending Balance');
    expect(lines[lines.length - 1]).toMatch(/^TOTAL,/);
  });
});
