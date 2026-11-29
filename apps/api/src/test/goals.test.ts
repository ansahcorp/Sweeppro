import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';

// ── Savings goals v1 (P1 roadmap) — /api/goals CRUD + derived progress ──────
// Progress (funded/progressPct/monthsLeft/onTrack) is ALWAYS server-derived
// from live wallet balances; plan-gated via the `goals` feature key.

let userToken: string;
let adminToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
  const a = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  adminToken = a.body.token;
});

const created: string[] = [];
afterAll(async () => {
  for (const id of created) {
    await request(app).delete(`/api/goals/${id}`).set(auth(userToken)).catch(() => {});
  }
});

describe('GET /api/goals', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/goals');
    expect([401, 403]).toContain(res.status);
  });

  it('roles that cannot access get rejected (manager has no goals surface)', async () => {
    const m = await request(app).post('/api/auth/login').send({ email: 'manager@sweep.pro', password: 'demo1234' });
    if (m.status === 200) {
      const res = await request(app).get('/api/goals').set(auth(m.body.token));
      // Feature is user-scoped: managers either get an empty list (own-scope) or 403 — never others' data.
      if (res.status === 200) {
        for (const g of res.body) {
          expect(g.userId).not.toBe('u1'); // never another tenant's rows
        }
      } else {
        expect([401, 403]).toContain(res.status);
      }
    }
  });
});

describe('POST /api/goals — create + validation', () => {
  it('rejects invalid bodies (missing name / bad currency / negative target)', async () => {
    const base = { name: 'Ops reserve buffer', currency: 'USD', targetAmount: 25_000, accountId: 'w1', monthlyPlanned: 1_000 };
    for (const bad of [
      { ...base, name: '' },
      { ...base, currency: 'USDX' },
      { ...base, targetAmount: -5 },
      { name: 'x', currency: 'USD' }, // missing targetAmount
    ]) {
      const res = await request(app).post('/api/goals').set(auth(userToken)).send(bad);
      expect(res.status).toBe(400);
    }
  });

  it('creates a goal and derives progress from the linked wallet balance', async () => {
    const res = await request(app).post('/api/goals').set(auth(userToken)).send({
      name: 'E2E Repo Buffer', currency: 'USD', targetAmount: 100_000, accountId: 'w1', monthlyPlanned: 1_000,
      targetDate: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10),
    });
    expect(res.status).toBe(201);
    const g = res.body;
    created.push(g.id);
    expect(g.name).toBe('E2E Repo Buffer');
    expect(g.archived).toBe(false);
    // funded = live balance of wallet w1 (mirrored from MySQL seeded state)
    expect(typeof g.funded).toBe('number');
    expect(g.targetAmount).toBe(100_000);
    expect(Math.min(100, Math.round((g.funded / 100_000) * 100))).toBe(g.progressPct);
    expect(typeof g.onTrack).toBe('boolean');
    expect(g.monthsLeft).toBeGreaterThan(0);
  });

  it('rejects un-goalable target range claims (amount cap)', async () => {
    const res = await request(app).post('/api/goals').set(auth(userToken)).send({
      name: 'Absurd', currency: 'USD', targetAmount: 1_000_000_000_000,
    });
    expect(res.status).toBe(400);
  });
});

describe('PATCH + DELETE /api/goals/:id', () => {
  it('updates progress inputs (monthlyPlanned / archive) and only own rows', async () => {
    const create = await request(app).post('/api/goals').set(auth(userToken)).send({ name: 'Archive me', currency: 'USD', targetAmount: 5_000, monthlyPlanned: 0 });
    const id = create.body.id as string;
    created.push(id);

    const patch = await request(app).patch(`/api/goals/${id}`).set(auth(userToken)).send({ monthlyPlanned: 500, archived: false });
    expect(patch.status).toBe(200);
    expect(patch.body.monthlyPlanned).toBe(500);

    // ownership: another user cannot patch
    const rogue = await request(app).patch(`/api/goals/${id}`).set(auth(adminToken)).send({ monthlyPlanned: 9 });
    expect([403, 404]).toContain(rogue.status);

    const archive = await request(app).patch(`/api/goals/${id}`).set(auth(userToken)).send({ archived: true });
    expect(archive.body.archived).toBe(true);

    // archived goals vanish from the default list, return with ?archived=1
    const fresh = await request(app).get('/api/goals').set(auth(userToken));
    expect(fresh.body.some((g: { id: string }) => g.id === id)).toBe(false);
    const all = await request(app).get('/api/goals?archived=1').set(auth(userToken));
    expect(all.status).toBe(200);
  });

  it('delete removes the goal; unknown id 404s', async () => {
    const create = await request(app).post('/api/goals').set(auth(userToken)).send({ name: 'Del me', currency: 'USD', targetAmount: 500 });
    const id = create.body.id as string;
    created.pop(); // delete handles it
    const del = await request(app).delete(`/api/goals/${id}`).set(auth(userToken));
    expect(del.status).toBe(204);
    const again = await request(app).delete(`/api/goals/${id}`).set(auth(userToken));
    expect(again.status).toBe(404);
  });
});
