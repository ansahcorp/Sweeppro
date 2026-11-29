// Investment endpoints feeding the user portal Investment screens.
// Covers the three honest modes: simulated (no key), sandbox live-calls with a
// deliberately invalid partner key (the REAL gateway must respond 401 and the
// error must surface on the payload), and determinism of the simulated dataset.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import request from 'supertest';
import { saveProviderConfig, providerStore, clearProviderConfig } from '../providerConfig.js';

const { app } = await import('../index.js').then(m => ({ app: m.app }));
// Import AFTER index (module registry sharing) so state matches the wired app.
const { investmentsGatewayInfo } = await import('../investments.js');

let token = '';
const auth = () => ({ Authorization: `Bearer ${token}` });
beforeAll(async () => {
  // The worker shares the real data file (test cwd = apps/api), which carries
  // live providerConfig — clear the MyStocks slice for the unconfigured cases.
  clearProviderConfig('mystocks');
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  token = res.body.token as string;
  expect(token).toBeTruthy();
});

afterAll(() => {
  clearProviderConfig('mystocks');           // leave the shared in-test store clean
  delete (providerStore as unknown as Record<string, unknown>).mystocks;
});

describe('GET /api/investments/market', () => {
  it('unconfigured → simulated mode with a deterministic African-universe dataset', async () => {
    const a = await request(app).get('/api/investments/market').set(auth());
    expect(a.status).toBe(200);
    expect(a.body.mode).toBe('simulated');
    expect(a.body.quotes.length).toBeGreaterThanOrEqual(5);
    for (const q of a.body.quotes) expect(q.price).toBeGreaterThan(0);
    expect(a.body.delayedMinutes).toBeNull();
    const b = await request(app).get('/api/investments/market').set(auth());
    expect(b.body.quotes[0].price).toBe(a.body.quotes[0].price); // deterministic per bucket
  });

  it('configured sandbox key (invalid) → LIVE call to the real gateway surfaces its 401 honestly', async () => {
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_deliberately_invalid_for_verification', env: 'sandbox' });
    expect(investmentsGatewayInfo().base).toContain('/api/sandbox/v1/partner');

    const res = await request(app).get('/api/investments/market').set(auth());
    expect(res.status).toBe(200);                       // screen keeps rendering
    expect(res.body.mode).toBe('sandbox');              // REAL call made, mode honest
    expect(res.body.delayedMinutes).toBe(15);           // partner docs: 15-min delayed
    expect(res.body.quotes).toEqual([]);                // provider rejected the key — no fake quotes
    expect(String(res.body.error ?? '')).toMatch(/401|sandbox gateway/i);
  }, 30_000);
});

describe('GET /api/investments/portfolio', () => {
  it('unconfigured → simulated positions, total and 90-day series', async () => {
    clearProviderConfig('mystocks'); // the market suite may have configured it
    const res = await request(app).get('/api/investments/portfolio').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('simulated');
    expect(res.body.positions.length).toBeGreaterThanOrEqual(5);
    expect(res.body.series.length).toBe(90);
    expect(res.body.totalValue).toBeGreaterThan(0);
    expect(res.body.positions.every((p: { value: number }) => p.value > 0)).toBe(true);
  });

  it('configured sandbox key (invalid) → error rides the payload, no fabricated portfolio', async () => {
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_deliberately_invalid_for_verification', env: 'sandbox' });
    const res = await request(app).get('/api/investments/portfolio').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('sandbox');
    expect(res.body.positions).toEqual([]);
    expect(res.body.series).toEqual([]);
    expect(String(res.body.error ?? '')).toMatch(/401|sandbox gateway/i);
  }, 30_000);
});
