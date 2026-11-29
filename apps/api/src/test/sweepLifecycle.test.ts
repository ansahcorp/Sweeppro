// Regression tests for the two sweep-lifecycle defects:
//   1. retry accepted ANY state, so a settled sweep could be moved back to
//      `swept_out` after the principal was returned;
//   2. cancel was recorded as `failed`, inflating failed-sweep counts, risk
//      flags and account-health deductions.
//
// Hermetic: the Prisma module is mocked (same pattern as
// providerIntegrity.boot.test.ts) so this suite never needs a database.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';

const { rows } = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>() }));

vi.mock('../prisma.js', () => {
  const reject = () => Promise.reject(new Error('hermetic sweep-lifecycle test — Prisma mocked'));
  const sweepTransaction = {
    findFirst: async ({ where }: { where: { id: string; userId: string } }) => {
      const row = rows.get(where.id);
      return row && row.userId === where.userId ? row : null;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = { ...rows.get(where.id), ...data } as Record<string, unknown>;
      rows.set(where.id, row);
      return row;
    },
    findMany: async () => [],
    count: async () => 0,
  };
  const auditEntry = { create: async () => ({}), findMany: async () => [] };
  const otherModel = new Proxy({}, { get: () => () => reject() });
  const client = new Proxy({}, {
    get: (_t, prop) => (prop === '$connect' || prop === '$disconnect' ? () => Promise.resolve()
      : prop === 'sweepTransaction' ? sweepTransaction
      : prop === 'auditEntry' ? auditEntry
      : otherModel),
  });
  return { prisma: client };
});

import { app } from '../index.js';
import { db } from '../store.js';
import { sweepLifecycle } from '@sweeppro/shared';

let token = '';
let userId = '';
const auth = () => ({ Authorization: `Bearer ${token}` });
const seeded: string[] = [];

function seed(id: string, status: string): void {
  rows.set(id, {
    id, userId, ruleId: null, accountId: 'a1', portfolioId: 'p1',
    amount: 25_000, interestAmount: 0, status,
    sweptOutAt: new Date('2026-10-01T18:00:00.000Z'),
    returnedAt: null,
  });
  seeded.push(id);
}

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
  userId = res.body.user.id;
});

afterAll(() => {
  // absorbSweep() mirrors each handled row into the shared in-memory store.
  for (let i = db.sweepTransactions.length - 1; i >= 0; i--) {
    if (seeded.includes(db.sweepTransactions[i].id)) db.sweepTransactions.splice(i, 1);
  }
  for (const id of seeded) rows.delete(id);
});

describe('sweep retry guard', () => {
  it('refuses to retry a settled sweep (regression: no status guard)', async () => {
    seed('sw-test-returned', 'returned');
    const res = await request(app).post('/api/sweeps/sw-test-returned/retry').set(auth());
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/failed sweep/i);
    expect(rows.get('sw-test-returned')!.status).toBe('returned');
  });

  it('refuses to retry an in-flight or cancelled sweep', async () => {
    seed('sw-test-inflight', 'swept_out');
    seed('sw-test-cancelled', 'cancelled');
    for (const id of ['sw-test-inflight', 'sw-test-cancelled']) {
      const res = await request(app).post(`/api/sweeps/${id}/retry`).set(auth());
      expect(res.status, id).toBe(409);
    }
  });

  it('retries a failed sweep back to swept_out', async () => {
    seed('sw-test-failed', 'failed');
    const res = await request(app).post('/api/sweeps/sw-test-failed/retry').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('swept_out');
    expect(new Date(res.body.sweptOutAt).getTime()).toBeGreaterThan(Date.parse('2026-10-01T18:00:00.000Z'));
  });
});

describe('sweep cancellation', () => {
  it('records a pending cancel as `cancelled`, not `failed`', async () => {
    seed('sw-test-pending', 'pending');
    const res = await request(app).post('/api/sweeps/sw-test-pending/cancel').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.status).not.toBe('failed');
  });

  it('refuses to cancel an in-flight sweep (cash is already at the venue)', async () => {
    seed('sw-test-cancel-inflight', 'swept_out');
    const res = await request(app).post('/api/sweeps/sw-test-cancel-inflight/cancel').set(auth());
    expect(res.status).toBe(409);
    expect(rows.get('sw-test-cancel-inflight')!.status).toBe('swept_out');
  });

  it('is terminal and reachable in the registry', () => {
    expect(sweepLifecycle.can('pending', 'cancel')).toBe(true);
    expect(sweepLifecycle.target('pending', 'cancel')).toBe('cancelled');
    expect(sweepLifecycle.states.cancelled.terminal).toBe(true);
    expect(sweepLifecycle.actions('cancelled')).toHaveLength(0);
  });
});
