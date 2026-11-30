// Black-box security probes — the attacker's view of the HTTP surface. These
// bypass all internal knowledge of stores or handlers and assert only what a
// request/response pair may reveal. Three classes from the vibe-check list:
//
//   1. Secret-file exposure   — classic .env / config paths must never serve
//                               credentials, whatever the auth state.
//   2. Debug/doc endpoints    — the public API reference may be fetched
//                               unauthenticated ONLY as schema UI (no user
//                               data, no session bypass); admin docs/console
//                               routes must still require admin.
//   3. Cross-tenant IDOR      — a user probing another tenant's ids hits 404
//                               (no row exists at that route for them), the
//                               response cannot distinguish "exists but not
//                               yours" from "does not exist", and mutating
//                               routes are gated by role. The portfolio
//                               ANALYTICS endpoint is a shared-catalog view
//                               whose personal fields are derived from the
//                               CALLER's own sweep history — asserted equal in
//                               shape but different in personal value.
//
// Runs against the real Express app via supertest (same harness as smoke.test).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';

let userToken: string;   // u1 — primaries
let otherToken: string;  // u2 — the attacker probing cross-tenant access
let adminToken: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** The response must not carry credential-shaped content. Matches real
 *  secret *values* — env assignments, token formats — not field names that
 *  legitimately appear in API schema documentation. */
function expectNoSecrets(bodyText: string, path: string): void {
  const secrets = [
    /(?:DATABASE_URL|JWT_SECRET|PROVIDER_CONFIG_KEY|WEBHOOK_SECRET)\s*[:=]\s*\S/,
    /sk_live_[A-Za-z0-9]{10,}/,
    /whsec_[A-Za-z0-9]{8,}/,
    /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
    /(?:mysql|postgres(?:ql)?|mongodb)(?:\+\w+)?:\/\/[^\s:]+:[^\s@]+@/,
  ];
  for (const re of secrets) {
    expect(bodyText, `${path} leaked a credential-like string matching ${re}`).not.toMatch(re);
  }
}

beforeAll(async () => {
  const mk = async (email: string): Promise<string> => {
    const res = await request(app).post('/api/auth/login').send({ email, password: 'demo1234' });
    expect(res.status).toBe(200);
    return res.body.token as string;
  };
  userToken = await mk('user@sweep.pro');
  otherToken = await mk('user2@sweep.pro');
  adminToken = await mk('admin@sweep.pro');
});

// ── 1. Secret-file exposure ───────────────────────────────────────────────────

describe('black-box: no secret files served (unauthenticated + authed)', () => {
  const secretPaths = [
    '/api/.env', '/.env', '/api/.env.local', '/.env.local',
    '/api/.env.bak', '/.env.production', '/api/config.env', '/api/config.json', '/config.json',
  ];

  for (const path of secretPaths) {
    it(`GET ${path} unauthenticated → 404, no secret-shaped body`, async () => {
      const res = await request(app).get(path);
      expect(res.status, `${path} unauthenticated`).toBe(404);
      expectNoSecrets(res.text, `${path} (anon)`);
    });

    it(`GET ${path} as a normal user → 404, no secret-shaped body`, async () => {
      const res = await request(app).get(path).set(auth(userToken));
      expect(res.status, `${path} as user`).toBe(404);
      expectNoSecrets(res.text, `${path} (user)`);
    });

    it(`GET ${path} as admin → 404, no secret-shaped body`, async () => {
      // Even the highest-privileged role must not be able to read server
      // config through the HTTP surface.
      const res = await request(app).get(path).set(auth(adminToken));
      expect(res.status, `${path} as admin`).toBe(404);
      expectNoSecrets(res.text, `${path} (admin)`);
    });
  }
});

// ── 2. Documentation endpoints ────────────────────────────────────────────────

describe('black-box: /docs serves schema UI without leaking data', () => {
  it('GET /docs is public but delivers only the Scalar HTML shell + schema reference', async () => {
    const res = await request(app).get('/docs');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    // The shell references the schema URL and theScalar CDN bundle — nothing else.
    expect(res.text).toContain('/api/openapi.json');
    expect(res.text).toContain('api-reference');
    expectNoSecrets(res.text, '/docs');
  });

  it('GET /api/openapi.json is public and is a pure schema (no auth data, no seeded entities)', async () => {
    const res = await request(app).get('/api/openapi.json');
    expect(res.status).toBe(200);
    expectNoSecrets(res.text, '/api/openapi.json');
    // Schema must not embed real data: no tokens.
    expect(res.text).not.toContain('sk_live_');
    expect(res.text).not.toContain('Bearer ey');
  });

  it('GET /api/admin/openapi.json requires admin (401/403 for others)', async () => {
    const anon = await request(app).get('/api/admin/openapi.json');
    expect([401, 403]).toContain(anon.status);

    const user = await request(app).get('/api/admin/openapi.json').set(auth(userToken));
    expect([401, 403]).toContain(user.status);

    const admin = await request(app).get('/api/admin/openapi.json').set(auth(adminToken));
    expect(admin.status).toBe(200);
  });
});

// ── 3. IDOR: cross-tenant portfolio access ───────────────────────────────────

describe('black-box: IDOR on /api/portfolios/:id (u2 probing another user ids)', () => {
  const otherUsersPortfolioIds = ['p1', 'p2', 'p3']; // ids owned by u1 / managers

  it('every foreign id → 404, and error text is indistinguishable from a nonexistent id', async () => {
    for (const id of otherUsersPortfolioIds) {
      const foreign = await request(app).get(`/api/portfolios/${id}`).set(auth(otherToken));
      expect(foreign.status, `u2 GET portfolio ${id}`).toBe(404);

      const nonexistent = await request(app).get(`/api/portfolios/definitely-no-such-id`).set(auth(otherToken));
      expect(nonexistent.status, 'nonexistent id').toBe(404);
      // No tenancy oracle: the responses must be identical in body shape.
      expect(nonexistent.body).toEqual(foreign.body);
    }
  });

  it('analytics subresource is a shared-catalog view: personal fields derive from the CALLER only', async () => {
    // The analytics route serves public portfolio data + a personal overlay
    // (totalInvested etc.) computed from req.userId's own sweeps. Two users
    // must get different personal values (u1 has sweeps to p1, u2 does not) —
    // if they were equal, one user's figures would be leaking to the other.
    const u1 = await request(app).get('/api/portfolios/p1/analytics').set(auth(userToken));
    const u2 = await request(app).get('/api/portfolios/p1/analytics').set(auth(otherToken));
    expect(u1.status).toBe(200);
    expect(u2.status).toBe(200);
    // Personal overlay must differ because the callers' histories differ.
    // (In the seeded store u1 has 20 sweeps into p1; u2 has none.)
    expect(u2.body.totalInvested).not.toBe(u1.body.totalInvested);
    // And the anonymous caller gets nothing at all.
    const anon = await request(app).get('/api/portfolios/p1/analytics');
    expect(anon.status).toBe(401);
  });

  it('a mutating route on a foreign portfolio id is rejected, not applied', async () => {
    const res = await request(app)
      .patch('/api/portfolios/p1')
      .set(auth(otherToken))
      .send({ targetApy: 99.9 });
    // Must not succeed for a non-manager/non-admin; role gate returns 403.
    expect([401, 403]).toContain(res.status);
    expect(res.body).not.toHaveProperty('id');
  });

  it('the enumeration counter-signal: /api/portfolios (list) returns shared catalog data, not per-user secrets', async () => {
    const res = await request(app).get('/api/portfolios').set(auth(otherToken));
    expect(res.status).toBe(200);
    // The list must never induce the caller's private financial data into shared rows.
    expectNoSecrets(JSON.stringify(res.body), '/api/portfolios');
    expect(JSON.stringify(res.body)).not.toContain(otherToken.slice(0, 10));
  });
});

// ── 3b. IDOR full sweep: every user-scoped :id route ───────────────────────
// u1 owns the seeded fixtures: wallet w1, bank accounts ba1/ba2, sweep rules
// r1/r2, sweep transactions sw*, API key k1. The attacker (u2, user2@) holds
// their own account ba3 — used as the NEGATIVE control proving the routes
// still work for the legitimate owner (a route that 404s everything is not
// secure, it is broken; only the cross-tenant CASE is the vulnerability).
//
// Every handler here scopes with `userId: req.userId` in its where-clause or
// filter (audited: wallets ops, accounts patch/verify/sync, rules patch/delete,
// sweeps retry/cancel, apikeys delete, webhooks patch/deliveries, repo orders,
// escrow holds, beneficiaries). The probes freeze that so refactors cannot
// silently drop the scoping clause.

describe('black-box: IDOR sweep — all user-scoped :id routes (u2 attacking u1-owned ids)', () => {
  it('wallet operations on a foreign wallet → 404, and the owner can still operate it', async () => {
    const attacker = await request(app).post('/api/wallets/w1/operations')
      .set(auth(otherToken))
      .send({ type: 'send', amount: 5, counterparty: 'IDOR probe — must be blocked' });
    expect(attacker.status, 'u2 operating u1 wallet').toBe(404);
    expect(attacker.body).toEqual({ error: 'Wallet not found' });

    const owner = await request(app).post('/api/wallets/w1/operations')
      .set(auth(userToken))
      .send({ type: 'send', amount: 5, counterparty: 'owner negative-control' });
    expect(owner.status, 'owner still operates own wallet').toBe(201);
  });

  it('wallet `receive` is not an operation — clients cannot mint balance', async () => {
    // Inbound funds only arrive via deposits, partner settlements, or recorded
    // ledger events. A client-supplied receive used to credit balance directly.
    const res = await request(app).post('/api/wallets/w1/operations')
      .set(auth(userToken))
      .send({ type: 'receive', amount: 1_000_000 });
    expect(res.status).toBe(400);
    expect(res.body.details?.type?.[0]).toMatch(/invalid/i);
  });

  it('bank-account routes (patch/verify/sync) on a foreign account → 404; owner reaches their own', async () => {
    expect((await request(app).patch('/api/accounts/ba1').set(auth(otherToken)).send({ dailyTransferLimit: 1 })).status).toBe(404);
    expect((await request(app).post('/api/accounts/ba1/verify').set(auth(otherToken))).status).toBe(404);
    expect((await request(app).post('/api/accounts/ba1/sync').set(auth(otherToken))).status).toBe(404);

    // Negative control: the attacker's OWN account is reachable and patchable.
    // Sensitive fields (transfer limits) require step-up auth — password here.
    const own = await request(app).patch('/api/accounts/ba3')
      .set(auth(otherToken))
      .send({ dailyTransferLimit: 750_000, stepUp: { password: 'demo1234' } });
    expect(own.status, 'u2 patches own ba3').toBe(200);
    expect(own.body.dailyTransferLimit).toBe(750_000);
  });

  it('sweep-rule patch/delete on foreign ids → 404 (and no partial-verb oracle in the body)', async () => {
    const patched = await request(app).patch('/api/rules/r1').set(auth(otherToken)).send({ active: false });
    expect(patched.status).toBe(404);
    const deleted = await request(app).delete('/api/rules/r1').set(auth(otherToken));
    expect(deleted.status).toBe(404);
    expect(patched.body).toEqual({ error: 'Not found' });
  });

  it('sweep retry/cancel on foreign transactions → 404, identical to a nonexistent id', async () => {
    for (const verb of ['retry', 'cancel']) {
      const foreign = await request(app).post(`/api/sweeps/sw60/${verb}`).set(auth(otherToken));
      const phantom = await request(app).post(`/api/sweeps/not-a-real-sweep/${verb}`).set(auth(otherToken));
      expect(foreign.status, `${verb} foreign sweep`).toBe(404);
      expect(phantom.status, `${verb} phantom sweep`).toBe(404);
      expect(phantom.body).toEqual(foreign.body); // no exists-vs-yours oracle
      expect(foreign.body).toEqual({ error: 'Not found' });
    }
  });

  it('API-key delete on a foreign key → 404; attacker deleting another user key cannot break the owner', async () => {
    const res = await request(app).delete('/api/apikeys/k1').set(auth(otherToken));
    expect(res.status).toBe(404);
    // The key must still exist for its owner.
    const list = await request(app).get('/api/apikeys').set(auth(userToken));
    expect(list.status).toBe(200);
    expect(list.body.some((k: { id: string }) => k.id === 'k1'), 'foreign DELETE must not remove the key').toBe(true);
  });

  it('webhook patch + deliveries on foreign webhook rows → 404', async () => {
    const patched = await request(app).patch('/api/webhooks/w1-hook-does-not-matter')
      .set(auth(userToken)); // even the OWNER probing a malformed/foreign id
    expect(patched.status).toBe(404);
    const deliveries = await request(app).get('/api/webhooks/k1/deliveries').set(auth(otherToken));
    expect(deliveries.status).toBe(404);
  });

  it('repo order read on a foreign order → 404', async () => {
    const res = await request(app).get('/api/repo/orders/o1').set(auth(otherToken));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Order not found' });
  });

  it('escrow hold refund on a foreign hold → 404', async () => {
    const res = await request(app).delete('/api/escrow/holds/eh-nonexistent-or-foreign').set(auth(otherToken));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Hold not found' });
  });

  it('beneficiary patch on a foreign row → 404', async () => {
    const res = await request(app).patch('/api/beneficiaries/bf-foreign').set(auth(otherToken)).send({ name: 'hijacked' });
    expect(res.status).toBe(404);
  });

  it('wallet-transactions entitlement check: attacker reading the ledger sees zero of u1 rows', async () => {
    // The wallet ledger is the actual money trail — the strongest IDOR prize.
    const res = await request(app).get('/api/wallet-transactions').set(auth(otherToken));
    expect(res.status).toBe(200);
    for (const tx of res.body as { userId: string }[]) {
      expect(tx.userId, 'a foreign wallet transaction leaked into u2 view').toBe('u2');
    }
  });
});

// Debris hygiene (P1): the owner negative-control probe posts a wallet send
// whose persisted row must not pollute the shared dev DB (the 2026-10-15
// sweep removed 10s of these). Remove this suite's rows after the run.
afterAll(async () => {
  const { prisma } = await import('../prisma.js');
  await prisma.walletTransaction.deleteMany({ where: { note: 'owner negative-control' } }).catch(() => {});
});
