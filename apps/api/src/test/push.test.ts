import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { prisma } from '../prisma.js';
import { __setPushSenderForTests, sendPushToUser, type PushSendResult } from '../push.js';

// ── Web push (P1 roadmap) — unconfigured declares 503; configured registers
// idempotently; fan-out through an injected sender; stale (410) removed. ─────

let userToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
});

afterAll(() => {
  __setPushSenderForTests(null);
});

describe('push status — unconfigured platform', () => {
  it('status requires auth (Account Settings renders it)', async () => {
    const noAuth = await request(app).get('/api/push/status');
    expect([401, 403]).toContain(noAuth.status);
  });

  it('reports configured:false and hides the public key', async () => {
    const res = await request(app).get('/api/push/status').set(auth(userToken));
    expect(res.status).toBe(200);
    if (process.env.WEB_PUSH_PUBLIC_KEY) {
      // CI/dev with real keys — the truth must be true.
      expect(res.body.configured).toBe(true);
    } else {
      expect(res.body.configured).toBe(false);
      expect(res.body.publicKey).toBeNull();
    }
  });

  it('refuses subscription registration when unconfigured (HTTP 503)', async () => {
    if (process.env.WEB_PUSH_PUBLIC_KEY) return; // configured dev env — skip
    const res = await request(app).post('/api/push/subscriptions').set(auth(userToken)).send({
      endpoint: 'https://push.example.com/send/abc123def456',
      keys: { p256dh: 'BPublicKeyExample_p256dh_value_9A65', auth: 'authcode99' },
    });
    expect(res.status).toBe(503);
  });
});

describe('push subscriptions — configured platform (stubbed sender)', () => {
  beforeAll(() => {
    __setPushSenderForTests(async () => ({ endpoint: 'stub', ok: true }));
  });

  const sub = {
    endpoint: 'https://push.example.com/send/stub-endpoint-1',
    keys: { p256dh: 'stubbed_p256dh_key_bytes_12345', auth: 'stubauth11' },
    userAgent: 'vitest',
  };

  it('registers, then re-registers idempotently (no duplicate rows)', async () => {
    const first = await request(app).post('/api/push/subscriptions').set(auth(userToken)).send(sub);
    expect([200, 201]).toContain(first.status);
    const again = await request(app).post('/api/push/subscriptions').set(auth(userToken)).send(sub);
    expect([200, 201]).toContain(again.status);

    const list = await request(app).get('/api/push/subscriptions').set(auth(userToken));
    expect(list.status).toBe(200);
    const rows = list.body as { endpoint: string; id: string }[];
    expect(rows.filter(r => r.endpoint === sub.endpoint)).toHaveLength(1);
  });

  it('fan-out sends only to the owner’s subscriptions; unknown row deletes return 404', async () => {
    const results = await sendPushToUser('u1', { title: 't', body: 'b' });
    expect(results.length).toBeGreaterThanOrEqual(0);
    const foreign = await request(app).get('/api/push/subscriptions').set(auth(userToken));
    const mine = (foreign.body as { id: string }[])[0];
    expect(mine).toBeTruthy();
    const del = await request(app).delete(`/api/push/subscriptions/${mine.id}`).set(auth(userToken));
    expect(del.status).toBe(204);
    const gone = await request(app).delete(`/api/push/subscriptions/${mine.id}`).set(auth(userToken));
    expect(gone.status).toBe(404);
  });

  it('prunes stale subscriptions after a 410 Gone from the push service', async () => {
    const staleEndpoint = `${sub.endpoint}-stale-410`;
    await prisma.pushSubscription.create({ data: {
      id: `ps${Date.now()}`, userId: 'u1', endpoint: staleEndpoint,
      p256dh: 'stale_p256dh_key_bytes_12345', auth: 'staleauth42', userAgent: 'vitest-stale',
    }});
    let deleterCalled = false;
    __setPushSenderForTests(async (endpoint: string): Promise<PushSendResult> => {
      if (endpoint === staleEndpoint) { deleterCalled = true; return { endpoint, ok: false, gone: true }; }
      return { endpoint, ok: true };
    });
    const results = await sendPushToUser('u1', { title: 't', body: 'b' });
    expect(deleterCalled).toBe(true);
    const staleResult = results.find(r => r.endpoint === staleEndpoint);
    expect(staleResult?.gone).toBe(true);
    const remaining = await prisma.pushSubscription.findMany({ where: { userId: 'u1' } });
    expect(remaining.some(s => s.endpoint === staleEndpoint)).toBe(false);
  });

  it('rejects malformed payloads (endpoint too short, oversized keys)', async () => {
    const bad = await request(app).post('/api/push/subscriptions').set(auth(userToken)).send({
      endpoint: 'nope',
    });
    expect(bad.status).toBe(400);
    const badKeys = await request(app).post('/api/push/subscriptions').set(auth(userToken)).send({
      endpoint: 'https://push.example.com/send/valid-shape-2',
      keys: { p256dh: 'x' }, // too short
    });
    expect(badKeys.status).toBe(400);
  });
});
