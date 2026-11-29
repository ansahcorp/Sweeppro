import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  userFindMany: vi.fn(),
  customerFindMany: vi.fn(),
  createMany: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock('../prisma.js', () => ({
  prisma: {
    user: { findMany: h.userFindMany },
    billingCustomer: {
      findMany: h.customerFindMany,
      createMany: h.createMany,
      upsert: h.upsert,
    },
  },
}));

import { BACKFILL_PLAN_ID, backfillBillingCustomers, ensureBillingCustomer } from '../billingBackfill.js';

/** In-memory stand-in for User + BillingCustomer rows. */
function seed(accountIds: string[], accountsWithRow: string[] = []): Set<string> {
  const owned = new Set(accountsWithRow);
  h.userFindMany.mockImplementation(async ({ take, cursor, skip }: { take: number; cursor?: { id: string }; skip?: number }) => {
    const start = cursor ? accountIds.indexOf(cursor.id) + (skip ?? 0) : 0;
    return accountIds.slice(start, start + take).map(id => ({ id }));
  });
  h.customerFindMany.mockImplementation(async ({ where }: { where: { userId: { in: string[] } } }) =>
    where.userId.in.filter(id => owned.has(id)).map(userId => ({ userId })),
  );
  h.createMany.mockImplementation(async ({ data }: { data: { userId: string; planId: string }[] }) => {
    let count = 0;
    for (const row of data) {
      if (!owned.has(row.userId)) {
        owned.add(row.userId);
        count += 1;
      }
    }
    return { count };
  });
  return owned;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('backfillBillingCustomers', () => {
  it('gives every account without a row the default plan', async () => {
    seed(['u1', 'u2', 'u3']);

    const r = await backfillBillingCustomers();

    expect(r).toEqual({ planId: 'professional', scannedUsers: 3, missingRows: 3, created: 3, dryRun: false });
    expect(h.createMany).toHaveBeenCalledWith({
      data: [
        { userId: 'u1', planId: BACKFILL_PLAN_ID },
        { userId: 'u2', planId: BACKFILL_PLAN_ID },
        { userId: 'u3', planId: BACKFILL_PLAN_ID },
      ],
      skipDuplicates: true,
    });
  });

  it('leaves accounts that already have an explicit plan alone', async () => {
    seed(['u1', 'u2', 'u3'], ['u1', 'u3']);

    const r = await backfillBillingCustomers();

    expect(r.missingRows).toBe(1);
    expect(r.created).toBe(1);
    expect(h.createMany).toHaveBeenCalledTimes(1);
    expect(h.createMany.mock.calls[0][0].data).toEqual([{ userId: 'u2', planId: 'professional' }]);
  });

  it('writes nothing on a dry run but reports the gap', async () => {
    seed(['u1', 'u2'], []);

    const r = await backfillBillingCustomers({ dryRun: true });

    expect(r).toEqual({ planId: 'professional', scannedUsers: 2, missingRows: 2, created: 0, dryRun: true });
    expect(h.createMany).not.toHaveBeenCalled();
  });

  it('pages past the batch size and stops on the empty page', async () => {
    seed(['u1', 'u2', 'u3', 'u4', 'u5']);

    const r = await backfillBillingCustomers({ batchSize: 2 });

    expect(r.scannedUsers).toBe(5);
    expect(r.created).toBe(5);
    expect(h.userFindMany).toHaveBeenCalledTimes(4);
  });

  it('honours an explicit plan and is a no-op when every account has a row', async () => {
    seed(['u1', 'u2'], ['u1', 'u2']);

    const r = await backfillBillingCustomers({ planId: 'enterprise' });

    expect(r).toEqual({ planId: 'enterprise', scannedUsers: 2, missingRows: 0, created: 0, dryRun: false });
    expect(h.createMany).not.toHaveBeenCalled();
  });
});

describe('ensureBillingCustomer', () => {
  it('creates a row at the default plan without touching an existing one', async () => {
    h.upsert.mockResolvedValue({ id: 'bc1' });

    await ensureBillingCustomer('u1');

    expect(h.upsert).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      create: { userId: 'u1', planId: 'professional' },
      update: {},
    });
  });

  it('ignores an empty user id', async () => {
    await ensureBillingCustomer('');
    expect(h.upsert).not.toHaveBeenCalled();
  });
});
