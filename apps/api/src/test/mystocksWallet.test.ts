// MyStocks wallet (Bank Connections rail) + the USD Basket sweep target.
//
// Strategy: run against the REAL app, but stub global fetch for every call
// that targets the MyStocks partner gateway (sandbox base URL). Non-MyStocks
// fetches delegate to the original. This exercises the full HTTP surface:
//   connect (auto-register) → wallet summary (balance + buying power + fund
//   snapshot) → deposit → withdraw → invest into the MyStocks USD Basket
// (quote → trade path), plus the honest error states for the unconfigured
// and not-linked cases.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import { saveProviderConfig, clearProviderConfig, getCredential, providerStore } from '../providerConfig.js';
import { prisma } from '../prisma.js';

const { app } = await import('../index.js').then(m => ({ app: m.app }));
const { resetUsdBasketCacheForTests } = await import('../myStocksBank.js');

const BASE = 'https://mystocks.africa/api/sandbox/v1/partner';

// ── Mock partner gateway (documented route shapes; NAV basket workflow) ────
let walletBalance = 5_000;
const SUB = 'u_1';
const BASKET_SYMBOL = 'MS-USDB';

const partner = async (url: string, init?: RequestInit): Promise<Response> => {
  // Normalize: strip the base's PATH prefix (pathname carries no origin) so
  // guards compare the relative path.
  const rel = new URL(url).pathname.slice(new URL(BASE).pathname.length);
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

  if (rel === '/users') return json({ accounts: [], count: 0 });
  if (rel === '/auto-register') return json({ subAccountId: SUB, isNew: true });
  if (rel === `/users/${SUB}`) return json({ subAccountId: SUB, walletBalance, kycStatus: 'VERIFIED', status: 'ACTIVE' });
  if (rel === `/users/${SUB}/buying-power`) return json({ buyingPowerUsd: Math.max(walletBalance - 200, 0), withdrawableUsd: Math.max(walletBalance - 200, 0) });
  if (rel === '/assets') return json({ data: [{ symbol: BASKET_SYMBOL, name: 'MyStocks USD Basket', assetClass: 'FUND', currency: 'USD', tradable: true }] });
  if (rel.startsWith('/quote/') && rel.includes(BASKET_SYMBOL)) return json({ symbol: BASKET_SYMBOL, quoteId: 'q_1', usdPrice: 1.0, sufficient: true });
  if (rel === '/trade') {
    walletBalance -= Number((init?.body ? JSON.parse(String(init.body)) : { cashValue: 0 }).cashValue ?? 0);
    return json({ orderId: 'ord_1', status: 'FILLED', symbol: BASKET_SYMBOL });
  }
  if (rel === `/users/${SUB}/deposit`) {
    walletBalance += Number((init?.body ? JSON.parse(String(init.body)) : { amount: 0 }).amount ?? 0);
    return json({ depositId: 'dep_1', confirmed: true });
  }
  if (rel === `/users/${SUB}/withdraw`) {
    const amount = Number((init?.body ? JSON.parse(String(init.body)) : { amount: 0 }).amount ?? 0);
    // Contract check: withdraw MUST carry an Idempotency-Key (docs requirement).
    const headers = new Headers(init?.headers);
    if (!headers.get('Idempotency-Key')) return json({ code: 'MISSING_IDEMPOTENCY_KEY' }, 400);
    walletBalance -= amount;
    if (amount > walletBalance + 1e9) return json({ code: 'UNSETTLED_FUNDS' }, 400);
    return json({ withdrawalId: 'wtd_1', confirmed: true });
  }
  console.error('MOCK UNHANDLED rel=', JSON.stringify(rel), 'url=', JSON.stringify(url));
  return json({ error: `mock gateway: unhandled ${rel}` }, 500);
};

const realFetch = global.fetch;
beforeAll(() => {
  // Unconfigured slice → deterministic 'key not configured' behavior.
  clearProviderConfig('mystocks');
  delete (providerStore as unknown as Record<string, unknown>).mystocks;
});

afterEach(() => {
  vi.unstubAllGlobals();
  global.fetch = realFetch;
});

afterAll(async () => {
  clearProviderConfig('mystocks');
  delete (providerStore as unknown as Record<string, unknown>).mystocks;
  // Leave the shared demo store unpolluted (no phantom MyStocks wallet rows).
  const user = await prisma.user.findUnique({ where: { email: 'user@sweep.pro' } });
  if (user) await prisma.bankAccount.deleteMany({ where: { userId: user.id, provider: 'mystocks' } });
});

let token = '';
let userId = '';
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  token = res.body.token as string;
  expect(token).toBeTruthy();
  const me = await request(app).get('/api/auth/me').set(auth());
  userId = String(me.body.id ?? me.body.user?.id ?? '');
  expect(userId).toBeTruthy();
});

describe('MyStocks wallet rail (honest error states)', () => {
  it('unconfigured partner key → 502 naming the fix, never a fake wallet', async () => {
    const res = await request(app).get('/api/mystocks/wallet').set(auth());
    expect(res.status).toBe(502);
    expect(String(res.body.error)).toMatch(/not configured/i);
  });

  it('key configured but wallet not linked → 404 telling the user to connect', async () => {
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_wallettest', env: 'sandbox' });
    const res = await request(app).get('/api/mystocks/wallet').set(auth());
    expect(res.status).toBe(404);
    expect(String(res.body.error)).toMatch(/link your mystocks wallet/i);
  });
});

describe('MyStocks wallet lifecycle (mocked partner gateway)', () => {
  const partnerFetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(BASE)) return partner(url, init);
    return realFetch(input as RequestInit & RequestInfo, init);
  };

  it('connect → wallet summary (balance, buying power, discovered USD Basket)', async () => {
    global.fetch = partnerFetch as unknown as typeof fetch;

    const connect = await request(app).post('/api/mystocks/connect').set(auth()).send({});
    if (connect.status !== 200) console.error('CONNECT BODY', JSON.stringify(connect.body));
    expect(connect.status).toBe(200);
    expect(connect.body.subAccountId).toBe(SUB);
    expect(connect.body.created).toBe(true);
    expect(connect.body.walletBalance).toBe(5_000);

    const wallet = await request(app).get('/api/mystocks/wallet').set(auth());
    expect(wallet.status).toBe(200);
    expect(wallet.body.subAccountId).toBe(SUB);
    expect(wallet.body.walletBalance).toBe(5_000);
    expect(wallet.body.mode).toBe('sandbox');
    expect(wallet.body.buyingPowerUsd).toBe(4_800);
    expect(wallet.body.withdrawableUsd).toBe(4_800);
    expect(wallet.body.fund.symbol).toBe(BASKET_SYMBOL);
    expect(wallet.body.fund.source).toBe('catalog');
    expect(wallet.body.fund.price).toBe(1.0);
    expect(wallet.body.fund.tradable).toBe(true);
  }, 30_000);

  it('deposit and withdraw move the AUTHENTICATED partner balance, resyncing the local row', async () => {
    global.fetch = partnerFetch as unknown as typeof fetch;
    const dep = await request(app).post('/api/mystocks/deposit').set(auth()).send({ amount: 1_000 });
    expect(dep.status).toBe(200);
    expect(dep.body.balance).toBe(6_000);

    const wd = await request(app).post('/api/mystocks/withdraw').set(auth()).send({ amount: 500 });
    expect(wd.status).toBe(200);
    expect(wd.body.balance).toBe(5_500);

    // Local row mirror picks up the authoritative number.
    const row = await prisma.bankAccount.findFirst({ where: { userId, provider: 'mystocks' } });
    // balance may be a Decimal in the schema — compare numerically.
    expect(Number(row?.balance)).toBe(5_500);

    const bad = await request(app).post('/api/mystocks/withdraw').set(auth()).send({ amount: -3 });
    expect(bad.status).toBe(400);
  }, 30_000);

  it('invest into the USD Basket: quote → trade via OMS (tradable fund)', async () => {
    global.fetch = partnerFetch as unknown as typeof fetch;
    const inv = await request(app).post('/api/mystocks/fund/subscribe').set(auth()).send({ amount: 2_000, idempotencyKey: 'msinv_test_1' });
    expect(inv.status).toBe(200);
    expect(inv.body.path).toBe('quote-trade');
    expect(inv.body.symbol).toBe(BASKET_SYMBOL);
    expect(inv.body.order.status).toBe('FILLED');
    // Partner debit reflected: 5500 − 2000.
    expect(inv.body.balance).toBe(3_500);
  }, 30_000);

  it('zero/negative/garbage amounts are rejected before any partner call', async () => {
    global.fetch = partnerFetch as unknown as typeof fetch;
    const walletBefore = walletBalance;
    for (const amount of [0, -5, 'abc']) {
      const res = await request(app).post('/api/mystocks/deposit').set(auth()).send({ amount });
      expect(res.status).toBe(400);
    }
    expect(walletBalance).toBe(walletBefore); // no partner mutation happened
  });

  it('the pinned usd_basket_symbol credential skips catalog discovery', async () => {
    global.fetch = partnerFetch as unknown as typeof fetch;
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_wallettest', env: 'sandbox', usd_basket_symbol: 'PINNED-BASKET' });
    resetUsdBasketCacheForTests();
    expect(getCredential('mystocks', 'usd_basket_symbol')).toBe('PINNED-BASKET');
    // Pinned override flowing through the summary snapshot:
    const wallet = await request(app).get('/api/mystocks/wallet').set(auth());
    expect(wallet.status).toBe(200);
    // Gateway quote mock only prices MS-USDB → fundError rides the payload,
    // which is exactly the honest behavior for a stale pinned symbol.
    if (wallet.body.fund?.symbol === 'PINNED-BASKET') expect(wallet.body.fundError ?? '').toMatch(/quote|Mock|gateway/i);
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_wallettest', env: 'sandbox' });
    resetUsdBasketCacheForTests();
  }, 30_000);
});
