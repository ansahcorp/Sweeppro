import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../index.js';
import { db, passwords } from '../store.js';

// ── KYC-rejected users: limited transact ability ─────────────────────────────
// requireVerifiedOrRestricted lets status='rejected' users through money-moving
// endpoints, but kycRestrictedBlock caps them at NON_APPROVED_LIMITS
// (single 5,000 / daily 10,000 / monthly 50,000). Non-money endpoints keep the
// hard requireVerified block.
//
// Uses a dedicated synthetic user — mutating the shared seeded user@sweep.pro
// raced parallel test files that log in as that user (403 on login while the
// status was 'rejected').

const EMAIL = 'kycrestricted@sweep.pro';
const USER_ID = 'u-kycrestricted';
let token = '';
const auth = { Authorization: '' };
const setAuth = (t: string) => { auth.Authorization = `Bearer ${t}`; };

const user = () => db.users.find(u => u.email === EMAIL)!;

async function login(): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email: EMAIL, password: 'demo1234' });
  expect(res.status).toBe(200);
  return res.body.token;
}

beforeAll(async () => {
  // Drop any stale copy leaked into the data file by an earlier run, then push
  // fresh — db.users.find returns the FIRST email match.
  for (let i = db.users.length - 1; i >= 0; i--) {
    if (db.users[i].email === EMAIL || db.users[i].id === USER_ID) db.users.splice(i, 1);
  }
  db.users.push({
    id: USER_ID, name: 'KYC Restricted', email: EMAIL, role: 'user',
    organization: 'Restricted Test Co', status: 'rejected',
    createdAt: new Date().toISOString(),
  } as never);
  passwords[EMAIL] = bcrypt.hashSync('demo1234', 10);
  token = await login();
  setAuth(token);
});

afterAll(() => {
  for (let i = db.users.length - 1; i >= 0; i--) {
    if (db.users[i].email === EMAIL || db.users[i].id === USER_ID) db.users.splice(i, 1);
  }
  delete passwords[EMAIL];
});

describe('KYC-rejected restricted limits', () => {
  it('blocks amounts over the single-transaction cap', async () => {
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 6_000 });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/single-transaction limit/);
  });

  it('does not apply the single-transaction cap to sub-cap amounts', async () => {
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 100 });
    // Under the 5k single cap → the single-limit 403 must NOT fire. A 403 is
    // still possible from the rolling daily/monthly ceilings, so assert on
    // the error text.
    expect(res.body.error ?? '').not.toMatch(/single-transaction limit/);
  });

  it('still hard-blocks non-money endpoints', async () => {
    const res = await request(app).post('/api/rules').set(auth).send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Complete KYC/);
  });

  it('rejected users can sign in (restricted, not locked out)', async () => {
    expect(user().status).toBe('rejected');
    await expect(login()).resolves.toBeTruthy();
  });

  it('active users are unaffected by the cap', async () => {
    user().status = 'active';
    token = await login();
    setAuth(token);
    const res = await request(app).post('/api/sweeps/manual').set(auth)
      .send({ accountId: 'nonexistent', portfolioId: 'p4', amount: 6_000 });
    // No kycRestricted flag → cap skipped; fails on account lookup instead.
    expect(res.status).not.toBe(403);
    user().status = 'rejected';
  });
});
