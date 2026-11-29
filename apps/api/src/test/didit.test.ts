// Didit identity-verification tests: webhook signature verification (V2
// canonicalization per docs), event_id idempotency, status state machine, and
// session creation/reuse with a stubbed Didit API.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { app } from '../index.js';
import { prisma } from '../prisma.js';
import {
  canonicalWebhookJson, verifyWebhookSignature, processWebhookEvent,
  type DiditWebhookEvent,
} from '../didit.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
let userToken = '';
let userId = '';

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  userToken = res.body.token;
  const me = await request(app).get('/api/auth/me').set(auth(userToken));
  userId = me.body.id;
});

afterAll(async () => {
  // Leave the demo user exactly as found (tests may flip user.status).
  await prisma.user.update({ where: { id: userId }, data: { status: 'active' } }).catch(() => {});
  await prisma.diditSession.deleteMany({ where: { userId } }).catch(() => {});
});

// ── Webhook signature (V2 canonicalization) ─────────────────────────────────

const SECRET = 'test-webhook-secret';
const envelope = (overrides: Partial<DiditWebhookEvent> = {}): DiditWebhookEvent => ({
  event_id: 'evt-1',
  webhook_type: 'status.updated',
  timestamp: 1_774_970_000,
  created_at: 1_774_969_994,
  application_id: 'app-1',
  environment: 'sandbox',
  session_id: 'sess-1',
  status: 'Approved',
  workflow_id: 'wf-1',
  workflow_version: 3,
  vendor_data: 'u1',
  ...overrides,
});

function sign(payload: unknown, secret = SECRET): string {
  return crypto.createHmac('sha256', secret).update(canonicalWebhookJson(payload), 'utf8').digest('hex');
}

describe('didit webhook signature verification', () => {
  beforeAll(() => { process.env.DIDIT_WEBHOOK_SECRET = SECRET; });
  afterAll(() => { delete process.env.DIDIT_WEBHOOK_SECRET; });

  it('accepts a valid V2 signature over a decision payload with floats', () => {
    const event = envelope({ decision: { liveness_checks: [{ score: 97.4, node_id: 'n1' }] } });
    const sig = sign(event);
    const result = verifyWebhookSignature(event, sig, Math.floor(Date.now() / 1000));
    expect(result).toEqual({ ok: true });
  });

  it('canonicalizes whole-number floats to integers (shortenFloats)', () => {
    const body = { a: 5.0, nested: { b: [2.0, 3], s: 'ok' } };
    expect(canonicalWebhookJson(body)).toBe('{"a":5,"nested":{"b":[2,3],"s":"ok"}}');
  });

  it('sorts object keys recursively and preserves array order', () => {
    const body = { z: 1, a: { c: 2, b: [{ y: 1, x: 2 }] } };
    expect(canonicalWebhookJson(body)).toBe('{"a":{"b":[{"x":2,"y":1}],"c":2},"z":1}');
  });

  it('rejects a stale timestamp beyond the 300s window', () => {
    const event = envelope();
    const result = verifyWebhookSignature(event, sign(event), Math.floor(Date.now() / 1000) - 301);
    expect(result).toEqual({ ok: false, reason: 'stale' });
  });

  it('rejects a signature computed over re-serialized-but-different JSON', () => {
    const event = envelope();
    const tampered = envelope({ status: 'Declined' });
    const result = verifyWebhookSignature(event, sign(tampered), Math.floor(Date.now() / 1000));
    expect(result).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('rejects the wrong secret', () => {
    const event = envelope();
    const result = verifyWebhookSignature(event, sign(event, 'other-secret'), Math.floor(Date.now() / 1000));
    expect(result).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('rejects when no secret is configured', () => {
    delete process.env.DIDIT_WEBHOOK_SECRET;
    const event = envelope();
    const result = verifyWebhookSignature(event, sign(event), Math.floor(Date.now() / 1000));
    expect(result).toEqual({ ok: false, reason: 'no-secret' });
    process.env.DIDIT_WEBHOOK_SECRET = SECRET;
  });
});

// ── State machine + event_id idempotency ────────────────────────────────────

describe('didit webhook event processing', () => {
  let sessionId: string;

  beforeAll(async () => {
    const row = await prisma.diditSession.create({
      data: {
        id: 'sess-test-1', userId, kind: 'kyc', status: 'In Progress',
        workflowId: 'wf-test', sessionToken: 'tok', url: 'https://verify.didit.me/session/tok',
        vendorData: userId, environment: 'sandbox',
      },
    });
    sessionId = row.id;
  });

  afterAll(async () => {
    await prisma.diditSession.deleteMany({ where: { id: sessionId } }).catch(() => {});
  });

  it('persists Approved + decision and returns action approved', async () => {
    const outcome = await processWebhookEvent(envelope({
      event_id: 'evt-approve-1',
      session_id: sessionId,
      status: 'Approved',
      decision: { id_verifications: [{ first_name: 'Ada', last_name: 'Lovelace' }] },
    }));
    expect(outcome.handled).toBe(true);
    expect(outcome.action).toBe('approved');
    const row = await prisma.diditSession.findUnique({ where: { id: sessionId } });
    expect(row?.status).toBe('Approved');
    expect(row?.completedAt).toBeTruthy();
    const decision = row?.decision as { id_verifications: { first_name: string }[] };
    expect(decision.id_verifications[0].first_name).toBe('Ada');
  });

  it('dedupes repeated event_ids (retries / fan-out)', async () => {
    const outcome = await processWebhookEvent(envelope({
      event_id: 'evt-approve-1', // same id as the previous test
      session_id: sessionId,
      status: 'Declined',
    }));
    expect(outcome.duplicate).toBe(true);
    const row = await prisma.diditSession.findUnique({ where: { id: sessionId } });
    expect(row?.status).toBe('Approved'); // unchanged
  });

  it('Approved is final — Declined/In Review replays are ignored, Expired still applies', async () => {
    // The session is Approved at this point: out-of-order vendor replays must
    // never downgrade a verified identity (diditLifecycle makes Approved final).
    const declined = await processWebhookEvent(envelope({ event_id: 'evt-dec', session_id: sessionId, status: 'Declined' }));
    expect(declined.handled).toBe(true);
    expect(declined.ignored).toBe(true);
    expect(declined.action).toBeUndefined();
    const review = await processWebhookEvent(envelope({ event_id: 'evt-rev', session_id: sessionId, status: 'In Review' }));
    expect(review.ignored).toBe(true);
    expect(review.action).toBeUndefined();
    // Identity expiry is the one legitimate post-approval move (FROM_ANY).
    const expired = await processWebhookEvent(envelope({ event_id: 'evt-exp', session_id: sessionId, status: 'Expired' }));
    expect(expired.action).toBe('expired');
    const row = await prisma.diditSession.findUnique({ where: { id: sessionId } });
    expect(row?.status).toBe('Expired');
  });

  it('ignores sessions it does not own', async () => {
    const outcome = await processWebhookEvent(envelope({ event_id: 'evt-foreign', session_id: 'sess-not-ours', status: 'Approved' }));
    expect(outcome.handled).toBe(false);
  });
});

// ── HTTP surface ────────────────────────────────────────────────────────────

describe('didit session routes', () => {
  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.DIDIT_API_KEY;
    delete process.env.DIDIT_KYC_WORKFLOW_ID;
    await prisma.diditSession.deleteMany({ where: { userId } }).catch(() => {});
  });

  it('status reports configured:false with no key', async () => {
    const res = await request(app).get('/api/verification/didit/status').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body.configured).toBe(false);
    expect(res.body.verified).toBe(false);
    expect(res.body.session).toBeNull();
  });

  it('session creation returns 503 when not configured', async () => {
    const res = await request(app).post('/api/verification/didit/session').set(auth(userToken)).send({});
    expect(res.status).toBe(503);
  });

  it('creates, reuses, and redirects to the hosted flow when configured', async () => {
    process.env.DIDIT_API_KEY = 'test-key';
    process.env.DIDIT_KYC_WORKFLOW_ID = 'wf-123';
    const createResponse = {
      session_id: 'sess-http-1',
      session_token: 'tokhttp12345',
      url: 'https://verify.didit.me/session/tokhttp12345',
      status: 'Not Started',
      vendor_data: userId,
      metadata: null,
      workflow_id: 'wf-123',
      workflow_version: 1,
      callback: 'http://localhost:5173/app/verification/callback',
      session_number: 1,
    };
    // Route the mock by URL — other subsystems (e.g. audit-trail webhook
    // dispatch) also fetch; they get a plain 404.
    const diditCalls: string[] = [];
    const decisionResponse = { status: 'Approved', decision: { liveness_checks: [{ score: 98.2 }] } };
    const fetchMock = vi.fn((input: unknown, init?: { headers?: Record<string, string> }) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (!url.includes('verification.didit.me')) {
        return Promise.resolve(new Response('', { status: 404 }));
      }
      diditCalls.push(url);
      if (diditCalls.length === 1) {
        return Promise.resolve(new Response(JSON.stringify(createResponse), { status: 201 }));
      }
      return Promise.resolve(new Response(JSON.stringify(decisionResponse), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await request(app).post('/api/verification/didit/session').set(auth(userToken)).send({});
    expect(first.status).toBe(201);
    expect(first.body.url).toContain('verify.didit.me');
    expect(first.body.status).toBe('Not Started');

    // Idempotent reuse while unfinished — no second Didit call.
    const second = await request(app).post('/api/verification/didit/session').set(auth(userToken)).send({});
    expect(second.status).toBe(201);
    expect(second.body.sessionId).toBe('sess-http-1');
    expect(diditCalls.length).toBe(1);
    // Filter by URL rather than assuming call[0]: background market-data
    // fetches (repo snapshot warm-up) can interleave into the mock window.
    const diditMockCalls = fetchMock.mock.calls.filter((c: unknown[]) => String(c[0]).includes('verification.didit.me'));
    expect(diditMockCalls.length).toBe(1);
    expect((diditMockCalls[0][1] as { headers: Record<string, string> }).headers['x-api-key']).toBe('test-key');

    // Callback pulls the decision through the shared pipeline.
    const cb = await request(app)
      .get('/api/verification/didit/callback?refresh=1&verificationSessionId=sess-http-1')
      .set(auth(userToken));
    expect(cb.status).toBe(200);
    expect(cb.body.action).toBe('approved');

    // A user with an Approved session is surfaced as verified.
    const status = await request(app).get('/api/verification/didit/status').set(auth(userToken));
    expect(status.body.verified).toBe(true);
    expect(status.body.session?.status).toBe('Approved');
    expect(status.body.decision?.livenessScore).toBe(98.2);
  });

  it('rejects unauthenticated access', async () => {
    const res = await request(app).get('/api/verification/didit/status');
    expect(res.status).toBe(401);
  });
});
