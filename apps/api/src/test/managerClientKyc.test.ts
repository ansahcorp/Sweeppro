import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { managerClients } from '../store.js';

// ── Manager client KYC/AML — /api/manager/clients/:id/kyc|aml ────────────────
// Liquidity managers verify client identity and screen AML on behalf of
// clients; onboarding approval is gated on verified KYC + clear AML.

let managerToken: string;
let userToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// c4 (Tunde Bakare) is the seeded onboarding-status client.
const CLIENT = 'c4';
const client = () => managerClients.find(c => c.id === CLIENT)!;

beforeAll(async () => {
  const m = await request(app).post('/api/auth/login').send({ email: 'manager@sweep.pro', password: 'demo1234' });
  expect(m.status).toBe(200);
  managerToken = m.body.token;
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  userToken = u.body.token;
});

describe('role gating', () => {
  it('rejects unauthenticated and non-manager roles', async () => {
    expect((await request(app).post(`/api/manager/clients/${CLIENT}/kyc/initiate`)).status).toBe(401);
    expect((await request(app).post(`/api/manager/clients/${CLIENT}/kyc/initiate`).set(auth(userToken))).status).toBe(403);
    expect((await request(app).post(`/api/manager/clients/${CLIENT}/aml/screen`).set(auth(userToken))).status).toBe(403);
  });
});

describe('KYC lifecycle', () => {
  it('initiates a check and records provider', async () => {
    const res = await request(app).post(`/api/manager/clients/${CLIENT}/kyc/initiate`)
      .set(auth(managerToken)).send({ provider: 'Didit' });
    expect(res.status).toBe(200);
    expect(res.body.kycStatus).toBe('in_progress');
    expect(res.body.kycProvider).toBe('Didit');
  });

  it('completes with verified result + reference', async () => {
    const res = await request(app).post(`/api/manager/clients/${CLIENT}/kyc/complete`)
      .set(auth(managerToken))
      .send({ result: 'verified', provider: 'Didit', reference: 'didit_TB-9917', notes: 'Docs + liveness passed' });
    expect(res.status).toBe(200);
    expect(res.body.kycStatus).toBe('verified');
    expect(res.body.kycReference).toBe('didit_TB-9917');
    expect(res.body.kycCompletedAt).toBeTruthy();
    expect(res.body.commLog[0].note).toContain('KYC verified');
  });

  it('rejects invalid result values', async () => {
    const res = await request(app).post(`/api/manager/clients/${CLIENT}/kyc/complete`)
      .set(auth(managerToken)).send({ result: 'maybe', provider: 'Didit' });
    expect(res.status).toBe(400);
  });
});

describe('AML screening', () => {
  it('records a clear screen', async () => {
    const res = await request(app).post(`/api/manager/clients/${CLIENT}/aml/screen`)
      .set(auth(managerToken)).send({ result: 'clear', notes: 'No sanctions/PEP hits' });
    expect(res.status).toBe(200);
    expect(res.body.amlStatus).toBe('clear');
    expect(res.body.amlScreenedAt).toBeTruthy();
  });
});

describe('onboarding approval gate', () => {
  it('blocks onboarding→active until KYC verified + AML clear, then allows', async () => {
    const c = client();
    const snap = { status: c.status, kycStatus: c.kycStatus, amlStatus: c.amlStatus };
    try {
      // Force the gated state regardless of prior runs.
      c.status = 'onboarding';
      c.kycStatus = 'in_review';
      c.amlStatus = 'pending';

      const blocked = await request(app).patch(`/api/manager/clients/${CLIENT}`)
        .set(auth(managerToken)).send({ status: 'active' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/KYC verification and a clear AML screen/);
      expect(client().status).toBe('onboarding'); // unchanged

      // Complete the checks, then approval succeeds.
      await request(app).post(`/api/manager/clients/${CLIENT}/kyc/complete`)
        .set(auth(managerToken)).send({ result: 'verified', provider: 'Didit', reference: 'didit_TB-9917' });
      await request(app).post(`/api/manager/clients/${CLIENT}/aml/screen`)
        .set(auth(managerToken)).send({ result: 'clear' });
      const ok = await request(app).patch(`/api/manager/clients/${CLIENT}`)
        .set(auth(managerToken)).send({ status: 'active' });
      expect(ok.status).toBe(200);
      expect(client().status).toBe('active');
    } finally {
      // Restore prior state so the suite is re-runnable.
      Object.assign(client(), snap);
    }
  });
});
