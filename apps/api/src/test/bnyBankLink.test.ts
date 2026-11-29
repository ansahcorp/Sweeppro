// BNY Mellon as a Bank Links provider: the custody account list (Global
// Payments & Trade balances API) is the connect surface — no widget handshake.
// Unconfigured → deterministic simulated fixtures; configured → live balances.
// Linked rows ride the standard /accounts/link dedupe + KV credential store,
// and live-mode rows pull balances through bankSync's provider switch.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { db } from '../store.js';
import { prisma } from '../prisma.js';
import { bnyMode } from '../bnyMellon.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

async function cleanupAccount(id: string): Promise<void> {
  const i = db.bankAccounts.findIndex(a => a.id === id);
  if (i !== -1) db.bankAccounts.splice(i, 1);
  await prisma.bankAccount.delete({ where: { id } }).catch(() => {});
}

describe('BNY Mellon bank connection', () => {
  it('lists linkable custody accounts (simulated fixtures when unconfigured)', async () => {
    const res = await request(app).get('/api/linkable-accounts/bny').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    for (const a of res.body) {
      expect(a.provider).toBe('bny');
      expect(a.institutionName).toBe('BNY Mellon');
      expect(a.externalAccountId).toBeTruthy();
      expect(a.mode).toBe(bnyMode());
      expect(a.currency).toBe('USD');
      expect(a.balance).toBeGreaterThan(0);
    }
  });

  it('bank-providers/status exposes the bny flag', async () => {
    const res = await request(app).get('/api/bank-providers/status').set(auth());
    expect(res.status).toBe(200);
    expect(typeof res.body.bny).toBe('boolean');
  });

  it('links a custody account and dedupes on re-link', async () => {
    const list = await request(app).get('/api/linkable-accounts/bny').set(auth());
    const draft = list.body[0];
    expect(draft).toBeTruthy();

    const first = await request(app).post('/api/accounts/link').set(auth()).send(draft);
    expect(first.status).toBe(201);
    expect(first.body.provider).toBe('bny');
    expect(first.body.plaidAccountId ?? first.body.externalAccountId).toBeTruthy();

    const second = await request(app).post('/api/accounts/link').set(auth()).send(draft);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.id).toBe(first.body.id);

    // Simulated-mode rows take the mirror-delta sync path (no live pull).
    const sync = await request(app).post(`/api/accounts/${first.body.id}/sync`).set(auth());
    expect(sync.status).toBe(200);
    expect(sync.body.provider).toBe('bny');
    expect(sync.body.livePulled).toBe(false);

    await cleanupAccount(first.body.id);
  });

  it('unknown providers are still rejected', async () => {
    const res = await request(app).get('/api/linkable-accounts/not-a-provider').set(auth());
    expect(res.status).toBe(400);
  });
});
