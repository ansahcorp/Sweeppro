// Golden-path end-to-end test: walks a brand-new user through the exact
// production journey — registration → onboarding (prescreen, compliance
// submit, bank ownership verification) → automatic activation → bank account
// link → manual sweep → dashboard reflects the deployed cash.
//
// This is the test that fails if any seam between the auth, onboarding,
// banking, and sweep systems breaks (e.g. Prisma-registered users never
// appearing in the in-memory store the onboarding routes read).

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

let token = '';
let userId = '';

beforeAll(async () => {
  const res = await request(app).post('/api/auth/register').send({
    name: 'Golden Path',
    email: `golden${Date.now()}@sweep.pro`,
    password: 'GoldenP@ss1',
    organization: 'Golden Path Co',
  });
  expect(res.status).toBe(201);
  token = res.body.token;
  userId = res.body.user.id;
  expect(res.body.user.status).toBe('onboarding');
});

describe('golden path: signup → onboarding → activation → sweep', () => {
  it('prescreens the jurisdiction', async () => {
    const res = await request(app)
      .post('/api/onboarding/prescreen')
      .set(auth(token))
      .send({ entityType: 'individual', country: 'United States' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('identity_collection');
    expect(res.body.checks[0].status).toBe('passed');
  });

  it('submits the compliance application (identity checks honest without Didit)', async () => {
    const res = await request(app)
      .post('/api/onboarding/submit')
      .set(auth(token))
      .send({
        entityType: 'individual',
        country: 'United States',
        personal: {
          fullLegalName: 'Golden Path',
          dateOfBirth: '1990-05-15',
          nationality: 'US',
          residentialAddress: '1 Main Street, Springfield',
          taxId: '123-45-6789',
          idType: 'passport',
          idNumber: 'P1234567',
          sourceOfFunds: 'salary and savings',
        },
        documents: [
          { category: 'government_id', name: 'passport.pdf', size: 248_300 },
          { category: 'selfie', name: 'selfie.jpg', size: 182_100 },
          { category: 'proof_of_address', name: 'utility_bill.pdf', size: 91_400 },
        ],
        declarations: { accurate: true, sanctions: true, beneficialOwnership: true },
      });
    expect(res.status).toBe(200);
    // Without a Didit session the identity/sanctions checks disclose 'flagged'
    // (manual review) instead of asserting simulated passes.
    const identity = res.body.checks.find((c: { id: string }) => c.id === 'identity');
    expect(identity.status).toBe('flagged');
    // Low-risk individual → straight to bank ownership verification
    expect(res.body.status).toBe('bank_verification');
    expect(res.body.riskTier).toBe(1);
  });

  it('verifies bank ownership and auto-activates the tier-1 account', async () => {
    const res = await request(app)
      .post('/api/onboarding/bank-verification')
      .set(auth(token))
      .send({ accountHolder: 'Golden Path' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('approved');
    const bankCheck = res.body.checks.find((c: { id: string }) => c.id === 'bank-ownership');
    expect(bankCheck.status).toBe('passed');

    // The session user is now ACTIVE in the persisted database
    const me = await request(app).get('/api/auth/me').set(auth(token));
    expect(me.status).toBe(200);
    expect(me.body.user?.status ?? me.body.status).toBe('active');
  });

  it('links a bank account and executes a funded manual sweep', async () => {
    const acct = await request(app)
      .post('/api/accounts/link')
      .set(auth(token))
      .send({ name: 'Operating', bank: 'First Republic', accountType: 'checking', balance: 250_000, currency: 'USD' });
    expect(acct.status).toBe(201);

    const portfolios = await request(app).get('/api/portfolios').set(auth(token));
    expect(portfolios.status).toBe(200);
    expect(portfolios.body.length).toBeGreaterThan(0);
    const open = portfolios.body.find((p: { status?: string }) => !p.status || p.status === 'open') ?? portfolios.body[0];

    const sweep = await request(app)
      .post('/api/sweeps/manual')
      .set(auth(token))
      .send({ accountId: acct.body.id, portfolioId: open.id, amount: 50_000 });
    expect(sweep.status).toBe(201);
    expect(sweep.body.status).toBe('swept_out');
    // Interest is computed from the live portfolio target APY, not a constant
    expect(Number(sweep.body.interestAmount)).toBeGreaterThan(0);

    // Account balance debited in the ledger
    const accounts = await request(app).get('/api/accounts').set(auth(token));
    const updated = accounts.body.find((a: { id: string }) => a.id === acct.body.id);
    expect(Number(updated.balance)).toBe(200_000);
  });

  it('reflects the deployed cash and real alerts on the dashboard', async () => {
    const res = await request(app).get('/api/dashboard').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.totalSwept).toBeGreaterThanOrEqual(50_000);
    expect(res.body.ytdEarnings).toBeGreaterThan(0);
    // Blended APY comes from the live portfolio target rates
    expect(res.body.blendedApy).toBeGreaterThan(0);
    // Idle cash = 250k linked − 50k deployed = 200k → real idle-cash alert
    expect(res.body.idleCashUsd).toBe(200_000);
    const idleAlert = res.body.alerts.find((a: { id: string }) => a.id === 'al-idle');
    expect(idleAlert).toBeDefined();
    expect(idleAlert.detail).toContain('200,000');
  });

  it('rejects sweeping more than the account holds', async () => {
    const accounts = await request(app).get('/api/accounts').set(auth(token));
    const acct = accounts.body[0];
    const portfolios = await request(app).get('/api/portfolios').set(auth(token));
    const res = await request(app)
      .post('/api/sweeps/manual')
      .set(auth(token))
      .send({ accountId: acct.id, portfolioId: portfolios.body[0].id, amount: Number(acct.balance) + 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/exceeds/i);
  });
});
