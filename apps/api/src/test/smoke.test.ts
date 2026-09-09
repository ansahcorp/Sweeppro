// Smoke tests for the SweepPro API.
// Runs against the real Express app (in-memory store, no listen, no cron jobs)
// via supertest. NODE_ENV=test is set by vitest.config.ts.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';

let userToken: string;
let adminToken: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  userToken = res.body.token;

  const adm = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(adm.status).toBe(200);
  adminToken = adm.body.token;
});

describe('health & docs', () => {
  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /api/openapi.json is public and curated', async () => {
    const res = await request(app).get('/api/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBeTruthy();
  });

  it('GET /docs serves the Scalar reference', async () => {
    const res = await request(app).get('/docs');
    expect(res.status).toBe(200);
    expect(res.text).toContain('api-reference');
  });
});

describe('auth', () => {
  it('rejects bad credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'wrong' });
    expect(res.status).toBe(401);
  });

  it('rejects missing token', async () => {
    const res = await request(app).get('/api/dashboard');
    expect(res.status).toBe(401);
  });

  it('GET /api/auth/me returns the user', async () => {
    const res = await request(app).get('/api/auth/me').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('user@sweep.pro');
  });

  it('GET /api/admin/system-status reports subsystem modes (admin only)', async () => {
    const denied = await request(app).get('/api/admin/system-status').set(auth(userToken));
    expect(denied.status).toBe(403);

    const res = await request(app).get('/api/admin/system-status').set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(['operational', 'degraded', 'baseline']).toContain(res.body.overall);
    expect(res.body.score).toBeGreaterThanOrEqual(0);
    expect(res.body.score).toBeLessThanOrEqual(100);
    expect(res.body.runtime.uptimeSeconds).toBeGreaterThanOrEqual(0);
    const keys = res.body.subsystems.map((s: { key: string }) => s.key);
    expect(keys).toContain('database');
    expect(keys).toContain('fx');
    expect(keys).toContain('repo_market');
    for (const s of res.body.subsystems) expect(['live', 'baseline', 'unconfigured']).toContain(s.mode);
  });
});

describe('dashboard & core data', () => {
  it('GET /api/dashboard returns engine data', async () => {
    const res = await request(app).get('/api/dashboard').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(typeof res.body.totalSwept).toBe('number');
    expect(Array.isArray(res.body.earningsSeries)).toBe(true);
    expect(Array.isArray(res.body.accounts)).toBe(true);
  });

  it('GET /api/wallets lists wallets', async () => {
    const res = await request(app).get('/api/wallets').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('GET /api/rules lists sweep rules', async () => {
    const res = await request(app).get('/api/rules').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('GET /api/ai/forecast returns forecast points', async () => {
    const res = await request(app).get('/api/ai/forecast').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.points)).toBe(true);
    expect(typeof res.body.method).toBe('string');
  });
});

describe('rules CRUD', () => {
  let ruleId: string;

  it('POST /api/rules creates a rule', async () => {
    const res = await request(app).post('/api/rules')
      .set(auth(userToken))
      .send({ name: 'Test rule', accountId: 'ba1', portfolioId: 'p1', threshold: 50_000, schedule: 'daily' });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Test rule');
    ruleId = res.body.id;
  });

  it('PATCH /api/rules/:id updates it', async () => {
    const res = await request(app).patch(`/api/rules/${ruleId}`).set(auth(userToken)).send({ threshold: 45_000 });
    expect(res.status).toBe(200);
    // Prisma MySQL decimals serialize as strings — compare numerically
    expect(Number(res.body.threshold)).toBe(45_000);
  });

  it('DELETE /api/rules/:id removes it', async () => {
    const res = await request(app).delete(`/api/rules/${ruleId}`).set(auth(userToken));
    expect(res.status).toBe(204);
  });
});

describe('developer endpoints', () => {
  it('API key lifecycle: create, list, delete', async () => {
    const created = await request(app).post('/api/apikeys')
      .set(auth(userToken))
      .send({ name: 'test key', scopes: ['read:accounts'] });
    expect(created.status).toBe(201);
    expect(created.body.rawKey).toMatch(/^sk_live_/);

    const list = await request(app).get('/api/apikeys').set(auth(userToken));
    expect(list.status).toBe(200);
    expect(list.body.some((k: { id: string }) => k.id === created.body.id)).toBe(true);

    const del = await request(app).delete(`/api/apikeys/${created.body.id}`).set(auth(userToken));
    expect(del.status).toBe(204);
  });

  it('webhook lifecycle: create, ping, delete', async () => {
    const created = await request(app).post('/api/webhooks')
      .set(auth(userToken))
      .send({ url: 'https://example.com/hook', events: ['sweep.completed'] });
    expect(created.status).toBe(201);

    const ping = await request(app).post(`/api/webhooks/${created.body.id}/ping`).set(auth(userToken));
    expect(ping.status).toBe(200);

    const del = await request(app).delete(`/api/webhooks/${created.body.id}`).set(auth(userToken));
    expect(del.status).toBe(204);
  });
});

describe('role enforcement', () => {
  it('user cannot read admin users', async () => {
    const res = await request(app).get('/api/admin/users').set(auth(userToken));
    expect(res.status).toBe(403);
  });

  it('admin can read admin users', async () => {
    const res = await request(app).get('/api/admin/users').set(auth(adminToken));
    expect(res.status).toBe(200);
  });
});
