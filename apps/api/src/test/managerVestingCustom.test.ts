import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';

// ── Manager vesting custom terms ─────────────────────────────────────────────
// Custom Terms create/list/delete per-client bespoke lock-up + penalty, and
// the maturity calendar applies the custom penalty over the portfolio default.

let managerToken = '';
let userToken = '';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
let createdId = '';

beforeAll(async () => {
  const m = await request(app).post('/api/auth/login').send({ email: 'manager@sweep.pro', password: 'demo1234' });
  managerToken = m.body.token;
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  userToken = u.body.token;
});

afterAll(async () => {
  if (createdId) await request(app).delete(`/api/manager/vesting/custom/${createdId}`).set(auth(managerToken));
});

describe('custom vesting terms', () => {
  it('rejects non-manager roles', async () => {
    expect((await request(app).get('/api/manager/vesting/custom')).status).toBe(401);
    expect((await request(app).post('/api/manager/vesting/custom').set(auth(userToken))
      .send({ clientId: 'c1', lockUpDays: 30, penaltyPct: 1 })).status).toBe(403);
  });

  it('creates a term with percent-unit penalty (>1% now accepted)', async () => {
    const res = await request(app).post('/api/manager/vesting/custom')
      .set(auth(managerToken))
      .send({ clientId: 'c1', lockUpDays: 45, penaltyPct: 2.5 });
    expect(res.status).toBe(201);
    createdId = res.body.id;
    expect(res.body.clientName).toBeTruthy();
    expect(res.body.penaltyPct).toBe(2.5);
  });

  it('rejects penaltyPct above 100 and unknown clients', async () => {
    expect((await request(app).post('/api/manager/vesting/custom').set(auth(managerToken))
      .send({ clientId: 'c1', lockUpDays: 30, penaltyPct: 101 })).status).toBe(400);
    expect((await request(app).post('/api/manager/vesting/custom').set(auth(managerToken))
      .send({ clientId: 'nope', lockUpDays: 30, penaltyPct: 1 })).status).toBe(404);
  });

  it('maturity calendar applies the custom penalty for that client', async () => {
    const res = await request(app).get('/api/manager/maturity').set(auth(managerToken));
    expect(res.status).toBe(200);
    const mine = (res.body as { id: string; earlyPenaltyPct: number }[]).filter(m => m.id.startsWith('mat-c1-'));
    expect(mine.length).toBeGreaterThan(0);
    for (const m of mine) expect(m.earlyPenaltyPct).toBe(2.5);
  });
});
