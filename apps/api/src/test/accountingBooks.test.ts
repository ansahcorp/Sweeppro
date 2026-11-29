// Bookkeeping endpoint feeding the user portal's Connected books panel.
// Covers the honest dual-mode contract:
//   • no link  → simulated book clearly labeled, deterministic accounts
//   • no live provider credentials are needed for the simulated path, so this
//     suite runs with (or without) any providerConfig present — but a live
//     fetch failure must NEVER fabricate balances: mode 'live' + error +
//     zero accounts when the provider rejects.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { clearAccountingLink, accountingLinks } from '../accountingSync.js';

const { app } = await import('../index.js').then(m => ({ app: m.app }));

let token = '';
const auth = () => ({ Authorization: `Bearer ${token}` });
beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  token = res.body.token as string;
  expect(token).toBeTruthy();
  // Start unlinkeness clean for this user (the shared store may carry state).
  clearAccountingLink(res.body.user?.id ?? '', 'quickbooks');
  for (const uid of Object.keys(accountingLinks)) {
    if (uid) { clearAccountingLink(uid, 'quickbooks'); clearAccountingLink(uid, 'xero'); }
  }
});

describe('GET /api/integrations/accounting/accounts', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/integrations/accounting/accounts')).status).toBe(401);
  });

  it('unlinked → simulated book with clearly labeled, plausible accounts', async () => {
    const res = await request(app).get('/api/integrations/accounting/accounts').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('simulated');
    expect(res.body.error).toBeUndefined();
    expect(res.body.accounts.length).toBeGreaterThanOrEqual(3);
    for (const a of res.body.accounts) {
      expect(a.name).toBeTruthy();
      expect(typeof a.balance).toBe('number');
      expect(a.currency).toBeTruthy();
    }
  });

  it('linked with a broken token → live mode, verbatim error, no fabricated balances', async () => {
    // Forge a link with a garbage access token against real provider endpoints:
    // the API call must fail honestly and the response must NOT contain balances.
    const { upsertAccountingLink } = await import('../accountingSync.js');
    const me = await request(app).get('/api/auth/me').set(auth());
    const userId = me.body.id as string;
    expect(userId).toBeTruthy();
    upsertAccountingLink(userId, 'xero', {
      tenantId: 'not-a-tenant',
      accessToken: 'deliberately-invalid-access-token',
      refreshToken: 'deliberately-invalid-refresh-token',
      accessTokenExpiresAt: Date.now() + 3600_000,
    }, []);
    try {
      const res = await request(app).get('/api/integrations/accounting/accounts').set(auth());
      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('live');
      expect(String(res.body.error ?? '')).toMatch(/xero/i);   // verbatim provider error
      expect(res.body.accounts).toEqual([]);                   // last-known snapshot was empty → nothing invented
    } finally {
      clearAccountingLink(userId, 'xero');
    }
  }, 30_000);
});
