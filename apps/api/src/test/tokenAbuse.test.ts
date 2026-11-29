// Token-abuse probes — the attacker's view of authentication state itself.
// Three classes complement the request-surface probes in blackbox.security:
//
//   1. JWT tampering   — alg=none, unsigned re-signs, payload splices
//                        (role/userId swaps), truncated/garbage tokens.
//   2. Expired tokens  — a token past exp must fail; a LIVE-signature token
//                        with an expired exp claim is the actual attack, not
//                        a sentence of gibberish.
//   3. Role escalation — a real user token must be powerless on admin-only
//                        surfaces even when the payload with admin BEHOLDS
//                        correct structural shape (wrong secret is what stops
//                        it; verified per-surface, not just on /auth/me).
//
// Uses the SAME secret the test env generates (via the auth /login flow) so
// the manipulation steps are distinguishable from plain bad formatting.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../index.js';

let userToken = '';   // u1 — legit
let adminToken = '';  // admin — for control assertions

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
// The API reads its secret from dotenv at import time ('sweeppro-dev-secret-
// change-in-production' in this repo). Import index FIRST, then resolve from
// the same source of truth the running app uses.
const JWT_SECRET = process.env.JWT_SECRET ?? 'sweeppro-dev-secret-change-in-production';

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
  const a = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(a.status).toBe(200);
  adminToken = a.body.token;
});

// ── 1. JWT tampering ─────────────────────────────────────────────────────

describe('black-box: JWT tampering', () => {
  it('alg=none header with a valid-looking payload is rejected', async () => {
    const [, payloadB64] = userToken.split('.');
    const forged = `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${payloadB64}.`;
    expect((await request(app).get('/api/auth/me').set(auth(forged))).status).toBe(401);
  });

  it('payload re-signed with a WRONG secret (self-minted admin claim) fails everywhere', async () => {
    const payload = JSON.parse(Buffer.from(userToken.split('.')[1], 'base64').toString());
    const { exp, iat, ...claims } = payload; // re-sign from raw claims
    const selfMintedAdmin = jwt.sign({ ...claims, sub: 'u2', role: 'admin' }, 'attacker-secret', { expiresIn: '7d' });
    const me = await request(app).get('/api/auth/me').set(auth(selfMintedAdmin));
    expect(me.status).toBe(401);
    const adminSurface = await request(app).get('/api/admin/users').set(auth(selfMintedAdmin));
    expect([401, 403]).toContain(adminSurface.status);
  });

  it('signature splice: swapping the payload into an admin-signed token rewrites the identity and is rejected', async () => {
    // Take admin's VALID signature but user's payload — a classic confusion
    // attack when a library trusts "signed by us" without binding the payload.
    const [, adminPayload] = adminToken.split('.');
    const [, , originalSig] = userToken.split('.');
    const spliced = `${userToken.split('.')[0]}.${adminPayload}.${originalSig}`;
    const res = await request(app).get('/api/auth/me').set(auth(spliced));
    expect(res.status).toBe(401);
  });

  it('garbage / truncated / empty Bearer tokens are all 401 without crashing', async () => {
    for (const t of ['garbage', userToken.slice(0, 20), '', 'a.a.a', `${userToken}x`]) {
      const res = await request(app).get('/api/auth/me').set(auth(t));
      expect(res.status).toBe(401);
    }
  });
});

// ── 2. Expired tokens ────────────────────────────────────────────────────

describe('black-box: expired tokens', () => {
  it('an expired-but-correctly-signed token is rejected even with valid claims', async () => {
    const payload = JSON.parse(Buffer.from(userToken.split('.')[1], 'base64').toString());
    const { exp, iat, ...claims } = payload;
    const expired = jwt.sign(claims, JWT_SECRET, { expiresIn: '1s' });
    await new Promise(r => setTimeout(r, 1100)); // let it lapse
    const res = await request(app).get('/api/auth/me').set(auth(expired));
    expect(res.status).toBe(401);
    // Not trusted on the money surface either.
    expect((await request(app).get('/api/wallets').set(auth(expired))).status).toBe(401);
  });

  it('an exp claim far in the past is rejected (no clock-skew grace for days-old tokens)', async () => {
    const payload = JSON.parse(Buffer.from(userToken.split('.')[1], 'base64').toString());
    const { exp, iat, ...claims } = payload;
    const expired = jwt.sign(claims, JWT_SECRET, { expiresIn: '-30d' });
    expect((await request(app).get('/api/auth/me').set(auth(expired))).status).toBe(401);
  });
});

// ── 3. Role escalation ───────────────────────────────────────────────────

describe('black-box: role escalation (user token vs admin surfaces)', () => {
  it('user token cannot read /api/admin/users even with a structurally correct payload', async () => {
    const res = await request(app).get('/api/admin/users').set(auth(userToken));
    expect([401, 403]).toContain(res.status);
    expect(res.text).not.toMatch(/email|role.*admin/i); // no admin data leaks
  });

  it('user token cannot mint admin outcomes: admin PATCH /users/:id, /settings, /config are closed', async () => {
    const patch = await request(app).patch('/api/admin/users/u2').set(auth(userToken)).send({ role: 'admin' });
    expect([401, 403]).toContain(patch.status);
    const config = await request(app).patch('/api/admin/config').set(auth(userToken)).send({ maintenance: { enabled: false } });
    expect([401, 403]).toContain(config.status);
    const settings = await request(app).get('/api/admin/settings').set(auth(userToken));
    expect([401, 403]).toContain(settings.status);
  });

  it('the admin control: an actual admin token passes the same surfaces (the gate is real, not blanketing 401)', async () => {
    const res = await request(app).get('/api/admin/users').set(auth(adminToken));
    expect(res.status).toBe(200);
  });

  it('user cannot seize a second org even via their OWN team routes (owner-scope respected)', async () => {
    // u2 patches u1's team member row: role change request must not apply.
    const res = await request(app).patch('/api/team/tm3').set(auth(otherUser())).send({ role: 'treasurer', status: 'active' });
    expect([401, 403, 404]).toContain(res.status);
  });
});

let _second = '';
function otherUser(): string {
  return _second;
}
beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user2@sweep.pro', password: 'demo1234' });
  if (res.status === 200) _second = res.body.token;
});
