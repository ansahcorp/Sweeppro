import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';

// ── KYC-rejected users: limited transact ability ─────────────────────────────
// requireVerifiedOrRestricted lets status='rejected' users through money-moving
// endpoints, but kycRestrictedBlock caps them at NON_APPROVED_LIMITS
// (single 5,000 / daily 10,000 / monthly 50,000). Non-money endpoints keep the
// hard requireVerified block.

let token = '';
const auth = { Authorization: '' };
const setAuth = (t: string) => { auth.Authorization = `Bearer ${t}`; };

const user = () => db.users.find(u => u.email === 'user@sweep.pro')!;
const snap = { status: user().status };

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  token = u.body.token;
  setAuth(token);
});

afterAll(() => {
  user().status = snap.status;
});

describe('KYC-rejected restricted limits', () => {
  it('blocks amounts over the single-transaction cap', async () => {
    user().status = 'rejected';
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 6_000 });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/single-transaction limit/);
  });

  it('does not apply the single-transaction cap to sub-cap amounts', async () => {
    user().status = 'rejected';
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 100 });
    // Under the 5k single cap → the single-limit 403 must NOT fire. A 403 is
    // still possible from the rolling daily/monthly ceilings (shared dev DB
    // accumulates today's sweep outflows), so assert on the error text.
    expect(res.body.error ?? '').not.toMatch(/single-transaction limit/);
  });

  it('still hard-blocks non-money endpoints', async () => {
    user().status = 'rejected';
    const res = await request(app).post('/api/rules').set(auth).send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Complete KYC/);
  });

  it('active users are unaffected by the cap', async () => {
    user().status = 'active';
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 6_000 });
    // No kycRestricted flag → cap skipped; fails on account lookup instead.
    expect(res.status).not.toBe(403);
  });
});
