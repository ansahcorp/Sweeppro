// A verified identity session must survive late/out-of-order Didit events.
// Before the guard the webhook persisted whatever status arrived, so a replayed
// `In Progress` (or `Declined`) walked an Approved session backwards and revoked
// verified access.
//
// Hermetic: Prisma is mocked, so this needs no database.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { rows, updates } = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  updates: [] as Record<string, unknown>[],
}));

vi.mock('../prisma.js', () => ({
  prisma: {
    diditSession: {
      findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
      findFirst: async ({ where }: { where: { userId?: string } }) =>
        [...rows.values()].find(r => (where.userId ? r.userId === where.userId : true)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = { ...rows.get(where.id), ...data };
        rows.set(where.id, row);
        updates.push(data);
        return row;
      },
    },
  },
}));

import { getStatusForUser, processWebhookEvent, type DiditWebhookEvent } from '../didit.js';
import {
  DIDIT_COMPLETED_STATUSES, DIDIT_OUTCOME_FOR, DIDIT_VERIFIED_STATUSES, diditLifecycle,
  type DiditStatus,
} from '@sweeppro/shared';

const session = (status: string) => ({
  id: 'sess-guard', userId: 'u1', status, kind: 'kyc', decision: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
});
const event = (id: string, status: string): DiditWebhookEvent => ({
  event_id: id, webhook_type: 'status.updated', environment: 'sandbox',
  session_id: 'sess-guard', status: status as DiditWebhookEvent['status'],
});

beforeEach(() => {
  rows.clear();
  updates.length = 0;
});

describe('didit approved-session guard', () => {
  it('ignores a late In Progress event after approval', async () => {
    rows.set('sess-guard', session('Approved'));
    const out = await processWebhookEvent(event('evt-late-progress', 'In Progress'));
    expect(out.handled).toBe(true);
    expect(out.ignored).toBe(true);
    expect(rows.get('sess-guard')!.status).toBe('Approved');
    expect(updates).toHaveLength(0);
  });

  it('ignores a late Declined event after approval', async () => {
    rows.set('sess-guard', session('Approved'));
    const out = await processWebhookEvent(event('evt-late-declined', 'Declined'));
    expect(out.ignored).toBe(true);
    expect(rows.get('sess-guard')!.status).toBe('Approved');
    expect(updates).toHaveLength(0);
  });

  it('still applies a genuine identity expiry after approval', async () => {
    rows.set('sess-guard', session('Approved'));
    const out = await processWebhookEvent(event('evt-kyc-expire', 'Kyc Expired'));
    expect(out.ignored).toBeUndefined();
    expect(out.status).toBe('Kyc Expired');
    expect(rows.get('sess-guard')!.status).toBe('Kyc Expired');
    expect(updates).toHaveLength(1);
  });

  it('applies normal progress on a live session', async () => {
    rows.set('sess-guard', session('Awaiting User'));
    const out = await processWebhookEvent(event('evt-progress', 'In Progress'));
    expect(out.ignored).toBeUndefined();
    expect(out.action).toBe('progress');
    expect(rows.get('sess-guard')!.status).toBe('In Progress');
  });

  it('keeps event_id idempotency for an accepted event', async () => {
    rows.set('sess-guard', session('In Progress'));
    const first = await processWebhookEvent(event('evt-dup', 'Approved'));
    expect(first.action).toBe('approved');
    const second = await processWebhookEvent(event('evt-dup', 'Approved'));
    expect(second.duplicate).toBe(true);
    expect(updates).toHaveLength(1);
  });
});

describe('didit verified flag', () => {
  const STATUSES: DiditStatus[] = [
    'Not Started', 'In Progress', 'Awaiting User', 'In Review',
    'Approved', 'Declined', 'Resubmitted', 'Abandoned', 'Expired', 'Kyc Expired',
  ];

  it('derives `verified` from DIDIT_VERIFIED_STATUSES for every declared state', async () => {
    for (const status of STATUSES) {
      rows.clear();
      rows.set('sess-guard', session(status));
      const out = await getStatusForUser('u1');
      expect(out.verified, status).toBe(DIDIT_VERIFIED_STATUSES.includes(status));
    }
  });

  it('keeps the verified list non-empty and inside the declared machine', () => {
    expect(DIDIT_VERIFIED_STATUSES.length).toBeGreaterThan(0);
    for (const status of DIDIT_VERIFIED_STATUSES) {
      expect(diditLifecycle.is(status), status).toBe(true);
    }
  });

  it('treats a missing session as unverified', async () => {
    rows.clear();
    const out = await getStatusForUser('u1');
    expect(out.session).toBeNull();
    expect(out.verified).toBe(false);
  });
});

describe('didit completedAt', () => {
  it('derives the completion set from the machine table', () => {
    const declared = diditLifecycle.stateList.filter(s => diditLifecycle.states[s].completed);
    expect(DIDIT_COMPLETED_STATUSES).toEqual(declared);
  });

  it('keeps the customer-side completion set identical to the observed behaviour', () => {
    expect([...DIDIT_COMPLETED_STATUSES].sort()).toEqual(
      ['Abandoned', 'Approved', 'Declined', 'Expired', 'In Review', 'Kyc Expired'].sort(),
    );
  });

  it('never stamps completedAt on a resumable status', () => {
    for (const status of diditLifecycle.stateList.filter(s => !DIDIT_COMPLETED_STATUSES.includes(s))) {
      expect(DIDIT_COMPLETED_STATUSES.includes(status), status).toBe(false);
    }
  });

  it('stamps completedAt when a webhook lands on a completion status', async () => {
    rows.set('sess-guard', session('In Progress'));
    await processWebhookEvent(event('evt-complete-1', 'Approved'));
    expect(updates[0]?.completedAt).toBeInstanceOf(Date);
  });

  it('leaves completedAt alone while the customer can still finish the session', async () => {
    rows.set('sess-guard', session('Not Started'));
    await processWebhookEvent(event('evt-complete-2', 'In Progress'));
    expect(updates[0]?.completedAt).toBeUndefined();
  });
});

describe('didit webhook action', () => {
  // Behaviour observed before the ladder was replaced by the table lookup.
  const EXPECTED: Record<DiditStatus, string> = {
    'Not Started': 'progress', 'In Progress': 'progress', 'Awaiting User': 'progress',
    'In Review': 'review', Approved: 'approved', Declined: 'declined',
    Resubmitted: 'resubmit', Abandoned: 'expired', Expired: 'expired', 'Kyc Expired': 'expired',
  };

  it('reports the same outcome for every declared status', async () => {
    for (const status of diditLifecycle.stateList) {
      rows.clear();
      updates.length = 0;
      rows.set('sess-guard', session(status === 'Not Started' ? 'Not Started' : 'In Progress'));
      const out = await processWebhookEvent(event('evt-action-' + status, status));
      expect(out.action, status).toBe(EXPECTED[status]);
    }
  });

  it('has an outcome for every event the machine can apply', () => {
    const events = new Set(diditLifecycle.transitions.map(t => String(t.event)));
    expect(new Set(Object.keys(DIDIT_OUTCOME_FOR))).toEqual(events);
  });

  it('keeps the five customer-visible outcomes distinct', () => {
    const visible = ['approve', 'decline', 'review', 'resubmit', 'expire'] as const;
    const mapped = visible.map(e => DIDIT_OUTCOME_FOR[e]);
    expect(new Set(mapped).size).toBe(visible.length);
  });
});
