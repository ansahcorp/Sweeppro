import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../index.js';
import { db, passwords } from '../store.js';
import { repoTrades } from '../repoBroker.js';
import { settleMaturedRepo } from '../repoBroker.js';
import type { RepoTrade } from '@sweeppro/shared';

// ── Wallet ledger: per-user isolation, provisioning, money-event coverage ────
// The wallet transaction feed is the single ledger of each user's money
// movements. Oversight roles (manager/admin) see ONLY their own wallets —
// there is no cross-user wallet endpoint. Every account gets a wallet on
// first access, and money movements on other rails (sweeps, repo) are
// recorded as ledger events without touching wallet balances.

const SYNTH_EMAIL = 'walletledger@sweep.pro';
const SYNTH_ID = 'u-walletledger';
let synthToken = '';
let managerToken = '';
let adminToken = '';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function login(email: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password: 'demo1234' });
  expect(res.status).toBe(200);
  return res.body.token;
}

const walletsOf = (userId: string) => db.wallets.filter(w => w.userId === userId);
const txsOf = (userId: string) => db.walletTransactions.filter(t => t.userId === userId);

beforeAll(async () => {
  for (let i = db.users.length - 1; i >= 0; i--) {
    if (db.users[i].email === SYNTH_EMAIL || db.users[i].id === SYNTH_ID) db.users.splice(i, 1);
  }
  db.users.push({
    id: SYNTH_ID, name: 'Wallet Ledger', email: SYNTH_EMAIL, role: 'user',
    organization: 'Ledger Test Co', status: 'active',
    createdAt: new Date().toISOString(),
  } as never);
  passwords[SYNTH_EMAIL] = bcrypt.hashSync('demo1234', 10);
  synthToken = await login(SYNTH_EMAIL);
  managerToken = await login('manager@sweep.pro');
  adminToken = await login('admin@sweep.pro');
});

afterAll(() => {
  for (let i = db.users.length - 1; i >= 0; i--) {
    if (db.users[i].email === SYNTH_EMAIL || db.users[i].id === SYNTH_ID) db.users.splice(i, 1);
  }
  for (let i = db.wallets.length - 1; i >= 0; i--) {
    if (db.wallets[i].userId === SYNTH_ID) db.wallets.splice(i, 1);
  }
  for (let i = db.walletTransactions.length - 1; i >= 0; i--) {
    if (db.walletTransactions[i].userId === SYNTH_ID) db.walletTransactions.splice(i, 1);
  }
  for (let i = repoTrades.length - 1; i >= 0; i--) {
    if (repoTrades[i].userId === SYNTH_ID) repoTrades.splice(i, 1);
  }
});

describe('wallet isolation — every account sees only its own wallets', () => {
  it('manager portal wallets endpoint returns only the manager\'s wallets', async () => {
    const res = await request(app).get('/api/wallets').set(auth(managerToken));
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const w of res.body) expect(w.userId).toBe('m1');
    // u1's seeded wallets must never appear
    expect(res.body.some((w: { id: string }) => ['w1', 'w2', 'w3'].includes(w.id))).toBe(false);
  });

  it('admin portal wallets endpoint returns only the admin\'s wallets', async () => {
    const res = await request(app).get('/api/wallets').set(auth(adminToken));
    expect(res.status).toBe(200);
    for (const w of res.body) expect(w.userId).toBe('a1');
  });

  it('cross-user wallet endpoints are gone (404)', async () => {
    for (const t of [managerToken, adminToken]) {
      expect((await request(app).get('/api/manager/wallets').set(auth(t))).status).toBe(404);
      expect((await request(app).get('/api/admin/wallets').set(auth(t))).status).toBe(404);
    }
  });
});

describe('wallet provisioning', () => {
  it('provisions a default USD wallet on first access, idempotently', async () => {
    expect(walletsOf(SYNTH_ID).length).toBe(0);
    const res = await request(app).get('/api/wallets').set(auth(synthToken));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].currency).toBe('USD');
    expect(res.body[0].balance).toBe(0);
    // Second call must not duplicate
    const res2 = await request(app).get('/api/wallets').set(auth(synthToken));
    expect(res2.body).toHaveLength(1);
  });
});

describe('unified money ledger', () => {
  it('records ledger events without mutating wallet balances', async () => {
    const wallet = walletsOf(SYNTH_ID)[0];
    const before = wallet.balance;
    const tx = (await import('../walletLedger.js')).recordMoneyEvent({
      userId: SYNTH_ID, type: 'sweep_out', amount: 12_500, currency: 'USD',
      counterparty: 'Test Portfolio', memo: 'unit test',
    });
    expect(tx.walletId).toBe(wallet.id);
    expect(tx.type).toBe('sweep_out');
    expect(wallet.balance).toBe(before); // mirror event — balance untouched
    expect(txsOf(SYNTH_ID).some(t => t.id === tx.id)).toBe(true);
  });

  it('lazily creates the currency wallet a money event settles in', async () => {
    const eur = walletsOf(SYNTH_ID).find(w => w.currency === 'EUR');
    expect(eur).toBeUndefined();
    const tx = (await import('../walletLedger.js')).recordMoneyEvent({
      userId: SYNTH_ID, type: 'income_in', amount: 320, currency: 'EUR',
      counterparty: 'Sweep interest — Test',
    });
    const created = walletsOf(SYNTH_ID).find(w => w.id === tx.walletId);
    expect(created?.currency).toBe('EUR');
    expect(created?.balance).toBe(0);
  });

  it('repo maturity writes repo_in + income_in ledger events', async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    repoTrades.push({
      id: `rt-ledger-${Date.now()}`, orderId: 'ro-ledger', userId: SYNTH_ID,
      providerId: 'simulated', providerTradeRef: undefined,
      portfolioId: 'p1', repoPortfolioId: 'rp1', side: 'placement',
      openDate: yesterday, maturityDate: yesterday,
      amount: 40_000, currency: 'USD', ratePct: 5.2, interestAmount: 571.23,
      collateralValue: 40_000, marginCallAmount: 0, status: 'open',
      createdAt: new Date().toISOString(), hash: 'test',
    } as RepoTrade);
    const batch = settleMaturedRepo(SYNTH_ID);
    expect(batch.matured.length).toBe(1);
    const types = txsOf(SYNTH_ID).map(t => t.type);
    expect(types).toContain('repo_in');
    expect(types).toContain('income_in');
    const repoIn = txsOf(SYNTH_ID).find(t => t.type === 'repo_in' && t.amount === 40_000);
    expect(repoIn?.counterparty).toContain('Repo maturity');
  });
});
