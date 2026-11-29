// Canonical webhook taxonomy: sweep.executed, trade.filled,
// settlement.completed, balance.updated — subscribable AND really delivered,
// with legacy aliases still accepted for existing consumers.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import request from 'supertest';
import { app } from '../index.js';
import { dispatchWebhook, type WebhookRegistration } from '../webhooks.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

interface CapturedDelivery { event: string; data: Record<string, unknown> }
let deliveries: CapturedDelivery[] = [];
let http: Server | undefined;
let baseUrl = '';
const webhookIds: string[] = [];

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;

  // Local delivery receiver — webhook delivery uses plain fetch (no SSRF guard
  // on the outbound path), so loopback works.
  http = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw) as { event?: string; data?: Record<string, unknown> };
        if (body.event) deliveries.push({ event: body.event, data: body.data ?? {} });
      } catch { /* non-JSON ping body */ }
      res.writeHead(204).end();
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  baseUrl = `http://127.0.0.1:${(http.address() as { port: number }).port}/hook`;
});

afterAll(async () => {
  for (const id of webhookIds) await request(app).delete(`/api/webhooks/${id}`).set(auth());
  // Debris hygiene (P1): the balance.updated probe posts a wallet send with a
  // fixture counterparty — remove its persisted row (2026-10-15 sweep lesson).
  const { prisma } = await import('../prisma.js');
  await prisma.walletTransaction.deleteMany({ where: { note: 'Canonical taxonomy test' } }).catch(() => {});
  http?.close();
});

/** Poll until an event (or all of a set) is captured, with a bounded wait. */
async function waitForEvents(waitFor: string[], timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (waitFor.every(w => deliveries.some(d => d.event === w))) return;
    await new Promise(r => setTimeout(r, 150));
  }
}

describe('canonical webhook taxonomy', () => {
  it('accepts registration for the four canonical events', async () => {
    const res = await request(app).post('/api/webhooks').set(auth()).send({
      url: baseUrl,
      events: ['sweep.executed', 'trade.filled', 'settlement.completed', 'balance.updated'],
    });
    expect(res.status).toBe(201);
    expect(res.body.events).toEqual(expect.arrayContaining([
      'sweep.executed', 'trade.filled', 'settlement.completed', 'balance.updated',
    ]));
    webhookIds.push(res.body.id);
  });

  it('keeps the legacy aliases subscribed/deliverable (backward compatibility)', async () => {
    const res = await request(app).post('/api/webhooks').set(auth()).send({
      url: 'https://legacy.example.test/hook',
      events: ['sweep.completed', 'repo.order.settled', 'wallet.activity'],
    });
    expect(res.status).toBe(201);
    expect(res.body.events).toEqual(expect.arrayContaining(['sweep.completed', 'repo.order.settled', 'wallet.activity']));
    webhookIds.push(res.body.id);
  });

  it('delivers balance.updated (canonical, not the alias) when a wallet operation moves money', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth());
    const usd = wallets.body.find((w: { currency: string; balance: number }) => w.currency === 'USD' && w.balance > 20_000);
    expect(usd).toBeTruthy();

    // Ensure dual-auth is off so the send executes immediately (201).
    const settings = await request(app).get('/api/approvals/settings').set(auth());
    const wasEnabled = !!settings.body?.enabled;
    if (wasEnabled) await request(app).patch('/api/approvals/settings').set(auth()).send({ enabled: false, threshold: 5000 });

    const send = await request(app).post(`/api/wallets/${usd.id}/operations`).set(auth())
      .send({ type: 'send', amount: 625, counterparty: 'Canonical taxonomy test' });
    expect(send.status).toBe(201);

    await waitForEvents(['balance.updated']);
    const balance = deliveries.filter(d => d.event === 'balance.updated').at(-1);
    expect(balance).toBeTruthy();
    expect(balance!.data.operation).toBe('send');
    expect(balance!.data.delta).toBe(-625);
    expect(balance!.data.currency).toBe('USD');
    // The consumer subscribed only to canonical events: no legacy alias arrives.
    expect(deliveries.some(d => d.event === 'wallet.activity')).toBe(false); // dispatch filters by registration

    if (wasEnabled) await request(app).patch('/api/approvals/settings').set(auth()).send({ enabled: true, threshold: settings.body.threshold });
  });

  it('delivers the remaining canonical events at their dispatch sites (unit-level)', async () => {
    const reg = {
      id: 'whtest-canonical', userId: 'u1', url: baseUrl, events: ['sweep.executed', 'trade.filled', 'settlement.completed'],
      active: true, secret: 'sec'.repeat(20), scope: 'user', createdAt: new Date().toISOString(),
    } as unknown as WebhookRegistration;
    dispatchWebhook([reg], 'sweep.executed', { sweepId: 'sw1', outcome: 'success' });
    dispatchWebhook([reg], 'trade.filled', { tradeId: 'rt1', amount: 55000 });
    dispatchWebhook([reg], 'settlement.completed', { maturedCount: 2, rolledCount: 1 });
    await waitForEvents(['sweep.executed', 'trade.filled', 'settlement.completed']);
    expect(deliveries.find(d => d.event === 'sweep.executed')?.data.sweepId).toBe('sw1');
    expect(deliveries.find(d => d.event === 'trade.filled')?.data.tradeId).toBe('rt1');
    expect(deliveries.find(d => d.event === 'settlement.completed')?.data.maturedCount).toBe(2);
  });
});
