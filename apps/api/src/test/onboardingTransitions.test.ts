// Admin onboarding decisions are guarded by the shared lifecycle table:
//   • request_info must not send an APPROVED applicant back to
//     `identity_collection` (the account stays active, the KYC queue reopens);
//   • reject must not flip an approved applicant, nor re-decide a rejected one.
// Both handlers were unguarded — every status was accepted.
//
// Everything here is in-memory (`db.onboardingApplications`), so no DB is needed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';

const stamp = Date.now();
const userId = `ob-guard-user-${stamp}`;
const approvedAppId = `ob-guard-approved-${stamp}`;
const rejectedAppId = `ob-guard-rejected-${stamp}`;
const liveAppId = `ob-guard-live-${stamp}`;
const eddAppId = `ob-guard-edd-${stamp}`;

let adminToken = '';
const auth = () => ({ Authorization: `Bearer ${adminToken}` });

const application = (id: string, status: string) => ({
  id, userId, status, documents: [], checks: [],
  requiresEdd: false, bankVerified: false,
  submittedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  adminToken = res.body.token;

  db.users.push({
    id: userId, name: 'Onboarding Guard', email: `${userId}@sweep.pro`,
    role: 'user', organization: 'Guard Co', status: 'active',
    createdAt: new Date().toISOString(),
  } as never);
  db.onboardingApplications.push(
    application(approvedAppId, 'approved') as never,
    application(rejectedAppId, 'rejected') as never,
    application(liveAppId, 'identity_collection') as never,
    application(eddAppId, 'edd_review') as never,
  );
});

afterAll(() => {
  const appIds = new Set([approvedAppId, rejectedAppId, liveAppId, eddAppId]);
  for (let i = db.onboardingApplications.length - 1; i >= 0; i--) {
    if (appIds.has(db.onboardingApplications[i].id)) db.onboardingApplications.splice(i, 1);
  }
  const ui = db.users.findIndex(u => u.id === userId);
  if (ui !== -1) db.users.splice(ui, 1);
});

const findApp = (id: string) => db.onboardingApplications.find(a => a.id === id)!;
const userStatus = () => db.users.find(u => u.id === userId)!.status;

describe('admin onboarding transitions', () => {
  it('refuses to request more information from an approved application', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${approvedAppId}/request-info`)
      .set(auth()).send({ note: 'Please re-upload your passport.' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/approved/);
    expect(findApp(approvedAppId).status).toBe('approved');
  });

  it('refuses to reject an approved application and leaves the account active', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${approvedAppId}/reject`)
      .set(auth()).send({ reason: 'Changed my mind.' });
    expect(res.status).toBe(409);
    expect(findApp(approvedAppId).status).toBe('approved');
    expect(userStatus()).toBe('active');
  });

  it('refuses to reopen a rejected application', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${rejectedAppId}/request-info`)
      .set(auth()).send({ note: 'Send us more documents.' });
    expect(res.status).toBe(409);
    expect(findApp(rejectedAppId).status).toBe('rejected');
  });

  it('refuses to approve a rejected application', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${rejectedAppId}/approve`)
      .set(auth()).send({ note: 'Reconsidered.' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/rejected/);
    expect(findApp(rejectedAppId).status).toBe('rejected');
  });

  it('refuses to approve an already approved application', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${approvedAppId}/approve`)
      .set(auth()).send({ note: 'Approve again.' });
    expect(res.status).toBe(409);
    expect(findApp(approvedAppId).status).toBe('approved');
  });

  it('still approves a case that is genuinely awaiting a decision', async () => {
    const res = await request(app)
      .post(`/api/admin/onboarding/${eddAppId}/approve`)
      .set(auth()).send({ note: 'EDD cleared.' });
    expect(res.status).toBe(200);
    // EDD approval without bank verification moves to the bank step, not active.
    expect(res.body.status).toBe('bank_verification');
    expect(res.body.requiresEdd).toBe(false);
    expect(res.body.reviewedBy).toBe('Grace Chen');
    expect(findApp(eddAppId).status).toBe('bank_verification');
  });

  it('still allows request-info and reject on a live application', async () => {
    const info = await request(app)
      .post(`/api/admin/onboarding/${liveAppId}/request-info`)
      .set(auth()).send({ note: 'Please provide proof of address.' });
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('identity_collection');
    expect(info.body.reviewNotes).toBe('Please provide proof of address.');

    const rejected = await request(app)
      .post(`/api/admin/onboarding/${liveAppId}/reject`)
      .set(auth()).send({ reason: 'Sanctions match.' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('rejected');
    expect(resIdentity(rejected.body)).toBe(true);
    expect(userStatus()).toBe('rejected');
  });
});

/** The response body is the application itself; kept as a tiny helper so the
 *  assertion above reads as intent rather than a property check. */
function resIdentity(body: { id: string }): boolean {
  return body.id === liveAppId && findApp(liveAppId).status === 'rejected';
}
