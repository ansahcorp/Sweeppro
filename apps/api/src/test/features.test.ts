// Feature tests for the Phase 2/3/4/5 feature router (apps/api/src/features.ts).
// Runs against the real Express app (in-memory store, no listen, no cron jobs)
// via supertest. NODE_ENV=test is set by vitest.config.ts.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { app } from '../index.js';
import { emailOutbox } from '../mailer.js';
import { resetEmailThrottle } from '../emailThrottle.js';
import { db, brandName } from '../store.js';
import { prisma } from '../prisma.js';

let userToken: string;
let adminToken: string;
let secondToken: string; // second user — the checker in maker/checker tests

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// Rows this file creates carry real-clock timestamps; anything at/after this
// mark belongs to this suite (files run sequentially in one fork).
const fileStart = new Date();
const walletBalanceSnap = new Map<string, number>();

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  userToken = res.body.token;

  const sec = await request(app).post('/api/auth/login').send({ email: 'user2@sweep.pro', password: 'demo1234' });
  expect(sec.status).toBe(200);
  secondToken = sec.body.token;

  const adm = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(adm.status).toBe(200);
  adminToken = adm.body.token;

  for (const w of db.wallets) walletBalanceSnap.set(w.id, w.balance);
});

// ── Cash position & exports ────────────────────────────────────────────────

describe('cash position & exports', () => {
  it('GET /api/cash-position returns consolidated snapshot', async () => {
    const res = await request(app).get('/api/cash-position').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(typeof res.body.totalAvailable).toBe('number');
    expect(typeof res.body.netPosition).toBe('number');
    expect(Array.isArray(res.body.byCurrency)).toBe(true);
    expect(Array.isArray(res.body.banks)).toBe(true);
    expect(Array.isArray(res.body.wallets)).toBe(true);
    expect(Array.isArray(res.body.portfolios)).toBe(true);
    expect(res.body.repo).toHaveProperty('outstanding');
  });

  it('GET /api/export/:dataset.csv returns CSV text', async () => {
    const res = await request(app).get('/api/export/wallet-transactions.csv').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(typeof res.text).toBe('string');
    expect(res.text.length).toBeGreaterThan(0);
  });

  it('GET /api/export/beneficiaries.csv works even with no beneficiaries', async () => {
    const res = await request(app).get('/api/export/beneficiaries.csv').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
  });

  it('rejects unknown export datasets', async () => {
    const res = await request(app).get('/api/export/not-a-dataset.csv').set(auth(userToken));
    expect(res.status).toBe(404);
  });
});

// ── Alert rules CRUD ───────────────────────────────────────────────────────

describe('alert rules CRUD', () => {
  let ruleId: string;

  it('POST /api/alert-rules creates a rule', async () => {
    const res = await request(app).post('/api/alert-rules')
      .set(auth(userToken))
      .send({ type: 'balance_below', label: 'Operating floor', threshold: 25_000, currency: 'USD', channel: ['in_app'] });
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('balance_below');
    expect(res.body.active).toBe(true);
    ruleId = res.body.id;
  });

  it('PATCH /api/alert-rules/:id toggles and re-labels', async () => {
    const res = await request(app).patch(`/api/alert-rules/${ruleId}`).set(auth(userToken))
      .send({ label: 'Operating floor (tightened)', threshold: 30_000, active: false });
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('Operating floor (tightened)');
    expect(Number(res.body.threshold)).toBe(30_000);
    expect(res.body.active).toBe(false);
  });

  it('DELETE /api/alert-rules/:id removes it', async () => {
    const res = await request(app).delete(`/api/alert-rules/${ruleId}`).set(auth(userToken));
    expect(res.status).toBe(204);
  });

  it('rejects invalid rule types', async () => {
    const res = await request(app).post('/api/alert-rules')
      .set(auth(userToken))
      .send({ type: 'not-a-type', label: 'x', channel: ['in_app'] });
    expect(res.status).toBe(400);
  });
});

// ── Beneficiaries CRUD ─────────────────────────────────────────────────────

describe('beneficiaries CRUD', () => {
  let benId: string;

  it('POST /api/beneficiaries creates one', async () => {
    const res = await request(app).post('/api/beneficiaries')
      .set(auth(userToken))
      .send({ name: 'Acme Vendors', identifier: 'GB29NWBK60161331926819', currency: 'GBP', institution: 'NatWest' });
    expect(res.status).toBe(201);
    expect(res.body.verified).toBe(false);
    expect(res.body.currency).toBe('GBP');
    benId = res.body.id;
  });

  it('PATCH verifies and marks used', async () => {
    const res = await request(app).patch(`/api/beneficiaries/${benId}`).set(auth(userToken))
      .send({ verified: true, markUsed: true });
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    expect(res.body.lastUsedAt).toBeTruthy();
  });

  it('rejects short identifiers', async () => {
    const res = await request(app).post('/api/beneficiaries')
      .set(auth(userToken))
      .send({ name: 'x', identifier: 'ab', currency: 'USD' });
    expect(res.status).toBe(400);
  });

  it('DELETE /api/beneficiaries/:id removes it', async () => {
    const res = await request(app).delete(`/api/beneficiaries/${benId}`).set(auth(userToken));
    expect(res.status).toBe(204);
  });
});

// ── FX quote ───────────────────────────────────────────────────────────────

describe('fx quote', () => {
  it('GET /api/fx/quote returns a locked, spread-disclosed quote', async () => {
    const res = await request(app).get('/api/fx/quote?from=USD&to=EUR&amount=10000').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body.fromCurrency).toBe('USD');
    expect(res.body.toCurrency).toBe('EUR');
    expect(res.body.clientRate).toBeLessThan(res.body.midRate);
    expect(res.body.spreadPct).toBeGreaterThan(0);
    expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(res.body.toAmount).toBeCloseTo(10000 * res.body.clientRate, 0);
  });

  it('rejects identical currencies and unknown codes', async () => {
    const same = await request(app).get('/api/fx/quote?from=USD&to=USD&amount=100').set(auth(userToken));
    expect(same.status).toBe(400);
    const unknown = await request(app).get('/api/fx/quote?from=USD&to=XYZ&amount=100').set(auth(userToken));
    expect(unknown.status).toBe(400);
  });

  it('requires auth', async () => {
    const res = await request(app).get('/api/fx/quote?from=USD&to=EUR&amount=100');
    expect(res.status).toBe(401);
  });
});

// ── Dual authorization (maker/checker) ─────────────────────────────────────

describe('dual auth & approvals', () => {
  const origThreshold = { enabled: false, threshold: 50_000 };

  beforeAll(async () => {
    const cur = await request(app).get('/api/approvals/settings').set(auth(userToken));
    if (cur.status === 200) Object.assign(origThreshold, cur.body);
  });

  afterAll(async () => {
    // Restore the original settings so other tests are unaffected
    await request(app).patch('/api/approvals/settings').set(auth(userToken)).send(origThreshold);
  });

  it('settings round-trip', async () => {
    const res = await request(app).patch('/api/approvals/settings').set(auth(userToken)).send({ enabled: true, threshold: 5_000 });
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.threshold).toBe(5_000);
  });

  it('wallet send above threshold queues an approval instead of executing', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    expect(wallets.body.length).toBeGreaterThan(0);
    const wallet = wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];

    const before = wallet.balance;
    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'send', amount: 7_500, counterparty: 'Acme Corp' });
    expect(res.status).toBe(202);
    expect(res.body.approvalRequired).toBe(true);
    // No money moved
    const after = (await request(app).get('/api/wallets').set(auth(userToken)))
      .body.find((w: { id: string }) => w.id === wallet.id).balance;
    expect(after).toBe(before);
  });

  it('wallet send below threshold executes immediately', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const wallet = wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];

    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'send', amount: 500, counterparty: 'Coffee' });
    expect(res.status).toBe(201);
    expect(res.body.approvalRequired).toBeUndefined();
  });

  it('approve → execute moves funds and records the transaction', async () => {
    // Create a fresh approval through the wallet-ops path
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const wallet = wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];
    const queued = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'send', amount: 6_000, counterparty: 'Payroll' });
    expect(queued.status).toBe(202);
    const approvalId = queued.body.approvalId as string;

    // Separation of duties: a SECOND human (the seeded treasurer) decides.
    const decision = await request(app).post(`/api/approvals/${approvalId}/decision`).set(auth(secondToken))
      .send({ decision: 'approve', note: 'ok' });
    expect(decision.status).toBe(200);
    expect(decision.body.status).toBe('approved');

    // Execute
    const exec = await request(app).post(`/api/approvals/${approvalId}/execute`).set(auth(userToken));
    expect(exec.status).toBe(200);
    expect(exec.body.ok).toBe(true);
    expect(exec.body.transactionId).toBeTruthy();

    // Balance reflects the executed send
    const after = (await request(app).get('/api/wallets').set(auth(userToken)))
      .body.find((w: { id: string }) => w.id === wallet.id).balance;
    expect(after).toBe(wallet.balance - 6_000);
    // Transaction recorded
    const txs = await request(app).get('/api/wallet-transactions').set(auth(userToken));
    expect(txs.body.some((t: { id: string }) => t.id === exec.body.transactionId)).toBe(true);
  });

  it('reject an approval', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const wallet = wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];
    const queued = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'send', amount: 5_500, counterparty: 'Suspicious vendor' });
    const approvalId = queued.body.approvalId as string;
    const decision = await request(app).post(`/api/approvals/${approvalId}/decision`).set(auth(secondToken))
      .send({ decision: 'reject', note: 'nope' });
    expect(decision.status).toBe(200);
    expect(decision.body.status).toBe('rejected');

    // Executing a rejected approval must fail
    const exec = await request(app).post(`/api/approvals/${approvalId}/execute`).set(auth(userToken));
    expect(exec.status).toBe(404);
  });
});

// ── Wallet deposit / withdraw (bank ↔ wallet) ───────────────────────────────

describe('wallet deposit & withdraw', () => {
  const getUsdWallet = async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    return wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];
  };
  const getAccounts = async () => {
    const res = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    return res.body.data as { id: string; currency: string; balance: number }[];
  };

  it('deposit moves funds from a linked bank account into the wallet', async () => {
    const wallet = await getUsdWallet();
    const acct = (await getAccounts()).find(a => a.currency === wallet.currency);
    expect(acct).toBeTruthy();
    const acctBefore = acct!.balance;

    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'deposit', amount: 250, bankAccountId: acct!.id, memo: 'top up' });
    expect(res.status).toBe(201);
    expect(res.body.transaction.type).toBe('deposit');

    const after = await getUsdWallet();
    expect(after.balance).toBe(wallet.balance + 250);
    const accts = await getAccounts();
    expect(accts.find(a => a.id === acct!.id)!.balance).toBe(acctBefore - 250);
  });

  it('withdraw moves funds from the wallet back to the bank account', async () => {
    const wallet = await getUsdWallet();
    const acct = (await getAccounts()).find(a => a.currency === wallet.currency)!;
    const acctBefore = acct.balance;

    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'withdraw', amount: 100, bankAccountId: acct.id });
    expect(res.status).toBe(201);
    expect(res.body.transaction.type).toBe('withdraw');

    const accts = await getAccounts();
    expect(accts.find(a => a.id === acct.id)!.balance).toBe(acctBefore + 100);
  });

  it('deposit without bankAccountId is rejected', async () => {
    const wallet = await getUsdWallet();
    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'deposit', amount: 100 });
    expect(res.status).toBe(400);
  });

  it('currency mismatch between bank account and wallet is rejected', async () => {
    const wallet = await getUsdWallet();
    const accounts = await getAccounts();
    const mismatch = accounts.find(a => a.currency !== wallet.currency);
    if (!mismatch) return; // no cross-currency account seeded — nothing to assert
    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'deposit', amount: 100, bankAccountId: mismatch.id });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/convert/i);
  });

  it('another user\'s bank account cannot fund the wallet', async () => {
    // u1's wallet + ba3 (belongs to u2) — ownership check must 404.
    const wallet = await getUsdWallet();
    const res = await request(app).post(`/api/wallets/${wallet.id}/operations`)
      .set(auth(userToken))
      .send({ type: 'deposit', amount: 100, bankAccountId: 'ba3' });
    expect(res.status).toBe(404);
  });
});

// ── Bank connections: link dedupe, sync, reconnect ─────────────────────────

describe('bank connections', () => {
  // No DELETE /accounts route exists — remove test rows from Prisma + the
  // memory mirror directly so reruns don't accumulate debris.
  const cleanupAccount = async (id: string) => {
    const i = db.bankAccounts.findIndex(a => a.id === id);
    if (i !== -1) db.bankAccounts.splice(i, 1);
    await prisma.bankAccount.delete({ where: { id } }).catch(() => {});
  };

  it('re-linking the same provider account dedupes instead of duplicating', async () => {
    // Unique per run — linked accounts persist in the shared dev DB.
    const extId = `ext-dedupe-${Date.now()}`;
    const draft = {
      provider: 'plaid', institutionName: 'Dedupe Bank', accountName: 'Ops', mask: '0001',
      currency: 'USD', balance: 10_000, mode: 'simulated', externalAccountId: extId,
    };
    const first = await request(app).post('/api/accounts/link').set(auth(userToken)).send(draft);
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/accounts/link').set(auth(userToken)).send(draft);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.id).toBe(first.body.id);

    const accounts = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    const matches = accounts.body.data.filter((a: { id: string }) => a.id === first.body.id);
    expect(matches).toHaveLength(1);
    await cleanupAccount(first.body.id);
  });

  it('sync pulls the feed and persists lastSyncAt/health to the account row', async () => {
    const link = await request(app).post('/api/accounts/link').set(auth(userToken)).send({
      provider: 'mono', institutionName: 'Sync Bank', accountName: 'Main', mask: '7777',
      currency: 'USD', balance: 5_000, mode: 'simulated', externalAccountId: `ext-sync-${Date.now()}`,
    });
    expect(link.status).toBe(201);

    const before = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    const stale = before.body.data.find((a: { id: string }) => a.id === link.body.id);
    expect(new Date(stale.lastSyncAt).getTime()).toBeLessThanOrEqual(Date.now());

    const sync = await request(app).post(`/api/accounts/${link.body.id}/sync`).set(auth(userToken));
    expect(sync.status).toBe(200);
    expect(sync.body.lastSyncAt).toBeTruthy();

    // Read-after-write: the paginated accounts endpoint (Prisma) reflects it.
    const after = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    const fresh = after.body.data.find((a: { id: string }) => a.id === link.body.id);
    expect(new Date(fresh.lastSyncAt).getTime()).toBeGreaterThanOrEqual(new Date(sync.body.lastSyncAt).getTime() - 1000);
    await cleanupAccount(link.body.id);
  });

  it('reconnect runs a real sync instead of cosmetic green', async () => {
    const link = await request(app).post('/api/accounts/link').set(auth(userToken)).send({
      provider: 'salt_edge', institutionName: 'Reconnect Bank', accountName: 'Ops', mask: '8888',
      currency: 'USD', balance: 3_000, mode: 'simulated', externalAccountId: `ext-reconnect-${Date.now()}`,
    });
    expect(link.status).toBe(201);
    const res = await request(app).post(`/api/accounts/${link.body.id}/reconnect`).set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('livePulled');
    expect(res.body).toHaveProperty('deltaApplied');
    expect(res.body.lastSyncAt).toBeTruthy();
    await cleanupAccount(link.body.id);
  });
});

// ── Magic link & email verification ────────────────────────────────────────

describe('magic link & email verification', () => {
  // The per-address email throttle (1/min) would otherwise swallow the second
  // test's sign-in link and lastMail() would return the already-consumed token.
  beforeEach(() => resetEmailThrottle());

  /** Pull the most recent email with the given subject from the in-process outbox. */
  const lastMail = (subject: string) => {
    const emails = emailOutbox.filter(e => e.subject === subject);
    return emails[emails.length - 1];
  };
  const tokenFrom = (text: string, path: string) => {
    const match = text.match(new RegExp(`https?://[^\\s]+${path}\\?token=([^\\s]+)`));
    return match?.[1];
  };

  it('magic-link sign-in round-trip (enable → request → consume → session)', async () => {
    // Enable magic-link sign-in for the account first
    const enable = await request(app).patch('/api/auth/magic-link').set(auth(userToken)).send({ enabled: true });
    expect(enable.status).toBe(200);
    expect(enable.body.magicLinkEnabled).toBe(true);

    const req = await request(app).post('/api/auth/magic-link/request').send({ email: 'user@sweep.pro' });
    expect(req.status).toBe(200);
    expect(req.body.sent).toBe(true);

    const mail = lastMail(`${brandName()} — Your sign-in link`);
    expect(mail).toBeTruthy();
    const token = tokenFrom(mail!.text, '/magic-login');
    expect(token).toBeTruthy();

    const login = await request(app).post('/api/auth/magic-login').send({ token });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();
    expect(login.body.user.email).toBe('user@sweep.pro');
  });

  it('magic-login rejects a reused token', async () => {
    const req = await request(app).post('/api/auth/magic-link/request').send({ email: 'user@sweep.pro' });
    expect(req.status).toBe(200);
    const mail = lastMail(`${brandName()} — Your sign-in link`);
    const token = tokenFrom(mail!.text, '/magic-login');

    const first = await request(app).post('/api/auth/magic-login').send({ token });
    expect(first.status).toBe(200);
    const second = await request(app).post('/api/auth/magic-login').send({ token });
    expect(second.status).toBe(401);
  });

  it('magic-login rejects garbage tokens', async () => {
    const res = await request(app).post('/api/auth/magic-login').send({ token: 'garbage' });
    expect(res.status).toBe(401);
  });

  it('magic-link request never discloses account existence', async () => {
    const res = await request(app).post('/api/auth/magic-link/request').send({ email: 'nobody@example.com' });
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
  });

  it('email verify round-trip', async () => {
    // If a previous run already verified this account, just assert the status.
    const status0 = await request(app).get('/api/auth/email/status').set(auth(userToken));
    if (status0.body.emailVerified === true) {
      expect(status0.status).toBe(200);
      return;
    }

    const res = await request(app).post('/api/auth/email/verify-request').set(auth(userToken));
    expect(res.status).toBe(200);
    const mail = lastMail(`${brandName()} — Verify your email`);
    expect(mail).toBeTruthy();
    const token = tokenFrom(mail!.text, '/verify-email');
    expect(token).toBeTruthy();

    const consume = await request(app).post('/api/auth/token/consume').send({ token, kind: 'email_verify' });
    expect(consume.status).toBe(200);
    expect(consume.body.verified).toBe(true);
    // Status endpoint reflects it
    const status = await request(app).get('/api/auth/email/status').set(auth(userToken));
    expect(status.body.emailVerified).toBe(true);
  });
});

// ── Stripe webhook ─────────────────────────────────────────────────────────

describe('stripe webhook', () => {
  const SECRET = 'whsec_test_secret';
  let origEnv: string | undefined;

  beforeAll(() => { origEnv = process.env.STRIPE_WEBHOOK_SECRET; process.env.STRIPE_WEBHOOK_SECRET = SECRET; });
  afterAll(() => { process.env.STRIPE_WEBHOOK_SECRET = origEnv; });

  const sign = (payload: string, t: number) =>
    `t=${t},v1=${crypto.createHmac('sha256', SECRET).update(`${t}.${payload}`).digest('hex')}`;

  it('rejects requests without a signature', async () => {
    const res = await request(app).post('/api/billing/stripe/webhook')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } }));
    expect(res.status).toBe(400);
  });

  it('rejects tampered payloads (signature mismatch)', async () => {
    const good = JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } });
    const tampered = JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference_id: 'u1' } } });
    // Sign the ORIGINAL payload, send the TAMPERED one
    const res = await request(app).post('/api/billing/stripe/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', sign(good, Math.floor(Date.now() / 1000)))
      .send(tampered);
    expect(res.status).toBe(400);
  });

  it('accepts a correctly signed checkout.session.completed and links the customer', async () => {
    const payload = JSON.stringify({
      type: 'checkout.session.completed',
      data: { object: { client_reference_id: 'u1', customer: 'cus_test123', metadata: { plan: 'growth' } } },
    });
    const res = await request(app).post('/api/billing/stripe/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', sign(payload, Math.floor(Date.now() / 1000)))
      .send(payload);
    expect(res.status).toBe(200);
  });
});

// ── Dual authorization (maker/checker) end-to-end ──────────────────────────
// Walks the complete golden path: queue on threshold breach (no money moves),
// approve → execute (replayed through the same wallet math), reject → dead end.

describe('dual-auth approval loop (end-to-end)', () => {
  let walletId: string;
  let balanceBefore: number;

  beforeAll(async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const usd = wallets.body.find((w: { currency: string; balance: number }) => w.currency === 'USD' && w.balance > 20_000);
    walletId = usd.id;
    balanceBefore = usd.balance;

    // Force the seeded canonical state (enabled @ 5,000) — this suite trains
    // the exact behaviors parity.test.ts re-asserts, so the fixture is pinned
    // rather than ambient.
    const patch = await request(app).patch('/api/approvals/settings').set(auth(userToken))
      .send({ enabled: true, threshold: 5000 });
    expect(patch.status).toBe(200);
    expect(patch.body.enabled).toBe(true);
  });

  afterAll(async () => {
    // Restore the canonical SEEDED state (enabled @ 5,000) rather than echoing
    // back whatever was ambient at setup — snapshot-restore of drifted state
    // self-perpetuates crashes into later suites (it broke parity.test.ts
    // persistently). origSettings is still captured for the diagnostics path.
    await request(app).patch('/api/approvals/settings').set(auth(userToken))
      .send({ enabled: true, threshold: 5000 });
  });

  const balanceOf = async () => {
    const res = await request(app).get('/api/wallets').set(auth(userToken));
    return res.body.find((w: { id: string }) => w.id === walletId).balance as number;
  };

  it('executes sends below the threshold immediately (201, money moves)', async () => {
    const res = await request(app).post(`/api/wallets/${walletId}/operations`)
      .set(auth(userToken)).send({ type: 'send', amount: 500, counterparty: 'E2E Below Threshold' });
    expect(res.status).toBe(201);
    expect(res.body.approvalRequired).toBeUndefined();
    expect(res.body.transaction.type).toBe('send');
    expect(await balanceOf()).toBe(balanceBefore - 500);
  });

  it('queues sends at/above the threshold WITHOUT moving money (202)', async () => {
    const res = await request(app).post(`/api/wallets/${walletId}/operations`)
      .set(auth(userToken)).send({ type: 'send', amount: 7500, counterparty: 'E2E Acme Corp' });
    expect(res.status).toBe(202);
    expect(res.body.approvalRequired).toBe(true);
    expect(res.body.approvalId).toBeTruthy();
    expect(await balanceOf()).toBe(balanceBefore - 500); // unchanged — queued, not executed

    const list = await request(app).get('/api/approvals').set(auth(userToken));
    const row = list.body.find((a: { id: string }) => a.id === res.body.approvalId);
    expect(row).toBeTruthy();
    expect(row.status).toBe('pending');
    expect(row.amount).toBe(7500);
    expect(row.kind).toBe('wallet_send');
  });

  it('approve → execute replays through the same wallet math and marks executed', async () => {
    // Queue a fresh request
    const q = await request(app).post(`/api/wallets/${walletId}/operations`)
      .set(auth(userToken)).send({ type: 'send', amount: 6000, counterparty: 'E2E Payroll' });
    expect(q.status).toBe(202);
    const approvalId = q.body.approvalId;

    // Approve it (maker/checker decision)
    const decision = await request(app).post(`/api/approvals/${approvalId}/decision`)
      .set(auth(secondToken)).send({ decision: 'approve', note: 'e2e approved' });
    expect(decision.status).toBe(200);
    expect(decision.body.status).toBe('approved');

    // Execute — replays the payload through the shared executor
    const exec = await request(app).post(`/api/approvals/${approvalId}/execute`).set(auth(userToken));
    expect(exec.status).toBe(200);
    expect(exec.body.ok).toBe(true);
    expect(exec.body.transactionId).toMatch(/^wt/);

    // Balance reflects exactly the approved amount
    expect(await balanceOf()).toBe(balanceBefore - 500 - 6000);

    // Approval record shows executed with the transaction linked
    const list = await request(app).get('/api/approvals').set(auth(userToken));
    const row = list.body.find((a: { id: string }) => a.id === approvalId);
    expect(row.status).toBe('executed');
    expect(row.executedTransactionId).toBe(exec.body.transactionId);

    // The executed transaction exists in the wallet ledger
    const txs = await request(app).get('/api/wallet-transactions').set(auth(userToken));
    const tx = txs.body.find((t: { id: string }) => t.id === exec.body.transactionId);
    expect(tx).toBeTruthy();
    expect(tx.type).toBe('send');
    expect(tx.amount).toBe(6000);
  });

  it('reject leaves the request dead — execute returns 404, no money moves', async () => {
    const q = await request(app).post(`/api/wallets/${walletId}/operations`)
      .set(auth(userToken)).send({ type: 'send', amount: 5500, counterparty: 'E2E Suspicious' });
    expect(q.status).toBe(202);
    const approvalId = q.body.approvalId;
    const bal = await balanceOf();

    const decision = await request(app).post(`/api/approvals/${approvalId}/decision`)
      .set(auth(secondToken)).send({ decision: 'reject', note: 'e2e rejected' });
    expect(decision.status).toBe(200);
    expect(decision.body.status).toBe('rejected');

    const exec = await request(app).post(`/api/approvals/${approvalId}/execute`).set(auth(userToken));
    expect(exec.status).toBe(404);
    expect(await balanceOf()).toBe(bal);
  });

  it('validates decisions: bad value → 400 (on a real request), non-pending re-decision → 404', async () => {
    // Existence is checked first: a fake ID 404s even with an invalid decision
    const fake = await request(app).post('/api/approvals/ap_fake/decision')
      .set(auth(userToken)).send({ decision: 'maybe' });
    expect(fake.status).toBe(404);

    // Bad decision value on a REAL pending request → 400
    const q = await request(app).post(`/api/wallets/${walletId}/operations`)
      .set(auth(userToken)).send({ type: 'send', amount: 5200, counterparty: 'E2E Validation' });
    const approvalId = q.body.approvalId;
    const bad = await request(app).post(`/api/approvals/${approvalId}/decision`)
      .set(auth(secondToken)).send({ decision: 'maybe' });
    expect(bad.status).toBe(400);

    // Approve, then a second decision can't find it pending → 404
    await request(app).post(`/api/approvals/${approvalId}/decision`)
      .set(auth(secondToken)).send({ decision: 'approve' });
    const again = await request(app).post(`/api/approvals/${approvalId}/decision`)
      .set(auth(secondToken)).send({ decision: 'reject' });
    expect(again.status).toBe(404);
  });
});

// Debris hygiene (P1): the dual-auth approval flow tests execute real wallet
// sends with fixture counterparties ('E2E Below Threshold', 'E2E Payroll') —
// their persisted rows are test-named debris visible on /app. Every suite
// must remove its own rows (the 2026-10-15 sweep removed dozens).
afterAll(async () => {
  try {
    // Every wallet send this file executed leaves a walletTransaction row and
    // a balance debit — the historic 'E2E …' note-match only covered two of
    // the fixture counterparties ('Coffee', 'Payroll', … leaked). Sweep the
    // whole window instead, then put balances back exactly.
    await prisma.walletTransaction.deleteMany({ where: { createdAt: { gte: fileStart } } });
    await prisma.approvalRequest.deleteMany({ where: { createdAt: { gte: fileStart } } });
    // Same rows live in the shared in-memory mirror — drop them there too so
    // later files don't see 'Coffee'/'Payroll' debris in list endpoints.
    for (let i = db.walletTransactions.length - 1; i >= 0; i--) {
      const t = db.walletTransactions[i]!;
      if (t.createdAt && Date.parse(t.createdAt) >= fileStart.getTime()) db.walletTransactions.splice(i, 1);
    }
    for (const [id, bal] of walletBalanceSnap) {
      const mw = db.wallets.find(w => w.id === id);
      if (mw) mw.balance = bal;
      await prisma.wallet.update({ where: { id }, data: { balance: bal } }).catch(() => {});
    }
    await prisma.walletTransaction.deleteMany({ where: { note: { in: ['E2E Below Threshold', 'E2E Payroll'] } } });
  } catch { /* DB-less mode — in-memory seeds only */ }
});
