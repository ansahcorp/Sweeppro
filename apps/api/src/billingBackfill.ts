// Billing-row backfill — every account should own an explicit plan row.
//
// Entitlements resolve from `BillingCustomer.planId` (see planFeatures.ts) and
// fall back to the platform default when the row is missing. That fallback is a
// safety net, not a design: without a row an account has nowhere to record the
// plan its owner picked, and support cannot answer "which plan is this customer
// on?" from the data. This module backfills existing accounts and keeps new
// signups from drifting back into the gap.
//
// Run: npm run db:backfill:billing -w apps/api   (add -- --dry-run to preview)
//
// Idempotent: rows are matched on `userId` and duplicates skipped, so re-running
// after a partial failure — or against a live database — is safe.

import { prisma } from './prisma.js';

/** Plan recorded for accounts that had no row — the historical platform default. */
export const BACKFILL_PLAN_ID = 'professional';

const DEFAULT_BATCH_SIZE = 500;

export type BackfillResult = {
  planId: string;
  scannedUsers: number;
  /** Accounts found without a row (or, on a dry run, that would get one). */
  missingRows: number;
  /** Rows actually written; always 0 on a dry run. */
  created: number;
  dryRun: boolean;
};

export type BackfillOptions = {
  planId?: string;
  dryRun?: boolean;
  batchSize?: number;
};

/** Give one account an explicit plan row; leaves an existing row untouched. */
export async function ensureBillingCustomer(userId: string, planId: string = BACKFILL_PLAN_ID): Promise<void> {
  if (!userId) return;
  await prisma.billingCustomer.upsert({
    where: { userId },
    create: { userId, planId },
    update: {},
  });
}

/**
 * Create a plan row for every account that lacks one.
 *
 * Pages over users by id rather than looping on "users without a row", because
 * a dry run writes nothing and the missing set would never shrink.
 */
export async function backfillBillingCustomers(options: BackfillOptions = {}): Promise<BackfillResult> {
  const planId = options.planId ?? BACKFILL_PLAN_ID;
  const dryRun = options.dryRun ?? false;
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);

  const result: BackfillResult = { planId, scannedUsers: 0, missingRows: 0, created: 0, dryRun };
  let cursor: string | undefined;

  for (;;) {
    const users = await prisma.user.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (users.length === 0) break;
    cursor = users[users.length - 1].id;
    result.scannedUsers += users.length;

    const ids = users.map(u => u.id);
    const existing = await prisma.billingCustomer.findMany({
      where: { userId: { in: ids } },
      select: { userId: true },
    });
    const owned = new Set(existing.map(r => r.userId));
    const missing = ids.filter(id => !owned.has(id));
    result.missingRows += missing.length;
    if (missing.length === 0 || dryRun) continue;

    const written = await prisma.billingCustomer.createMany({
      data: missing.map(userId => ({ userId, planId })),
      skipDuplicates: true,
    });
    result.created += written.count;
  }

  return result;
}
