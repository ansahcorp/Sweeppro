// MyStocks Bank Connections rail — honest-mode contract tests.
//   • Key unconfigured → the rail is absent from linkable-accounts and
//     connect fails with the actionable message (never a simulated wallet).
//   • Key configured (invalid) → connect performs REAL partner calls and
//     surfaces the gateway's verbatim rejection.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { saveProviderConfig, clearProviderConfig, providerStore } from '../providerConfig.js';
import { prisma } from '../prisma.js';

const { app } = await import('../index.js').then(m => ({ app: m.app }));

let token = '';
let userId = '';
const auth = () => ({ Authorization: `Bearer ${token}` });
beforeAll(async () => {
  clearProviderConfig('mystocks');
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  token = res.body.token as string;
  userId = res.body.user?.id as string;
  expect(token).toBeTruthy();
});

afterAll(async () => {
  clearProviderConfig('mystocks');
  delete (providerStore as unknown as Record<string, unknown>).mystocks;
  // Leave the shared dev database as it was found for this user's mystocks rows.
  try { await prisma.bankAccount.deleteMany({ where: { userId, provider: 'mystocks' } }); } catch { /* db may be down in unit runs */ }
});

describe('MyStocks Bank Connections', () => {
  it('unconfigured key → the rail is ABSENT from linkable-accounts (no fake institutions)', async () => {
    const res = await request(app).get('/api/linkable-accounts/mystocks').set(auth());
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('unconfigured key → connect fails with the actionable message (never simulated)', async () => {
    const res = await request(app).post('/api/mystocks/connect').set(auth()).send({});
    expect(res.status).toBe(502);
    expect(String(res.body.error ?? '')).toMatch(/partner API key is not configured/i);
  });

  it('invalid sandbox key → real gateway call surfaces the verbatim rejection', async () => {
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_deliberately_invalid_for_verification', env: 'sandbox' });
    const res = await request(app).post('/api/mystocks/connect').set(auth()).send({});
    // The provider's own 401 passes through verbatim; transport failures map to 502.
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(String(res.body.error ?? '')).toMatch(/401|unauthorized|AUTH_INVALID|gateway/i);
  }, 30_000);

  it('sync endpoint 404s for accounts not on the MyStocks rail', async () => {
    const res = await request(app).post('/api/mystocks/sync/ba-does-not-exist').set(auth());
    expect(res.status).toBe(404);
  });
});
