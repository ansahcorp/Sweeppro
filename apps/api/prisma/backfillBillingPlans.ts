// CLI: give every existing account an explicit billing plan row.
//
// Usage:
//   npm run db:backfill:billing -w apps/api                       # apply
//   npm run db:backfill:billing -w apps/api -- --dry-run          # preview
//   npm run db:backfill:billing -w apps/api -- --plan=core        # different default
//
// Idempotent — safe to re-run; accounts that already have a row are left alone.

import { backfillBillingCustomers } from '../src/billingBackfill.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const planArg = args.find(a => a.startsWith('--plan='));
  const planId = planArg ? planArg.slice('--plan='.length) : undefined;

  const r = await backfillBillingCustomers({ planId, dryRun });

  if (r.missingRows === 0) {
    console.log(`Billing rows: all ${r.scannedUsers} accounts already have an explicit plan — nothing to do.`);
    return;
  }
  if (r.dryRun) {
    console.log(`Billing rows: scanned ${r.scannedUsers} accounts, ${r.missingRows} would get plan '${r.planId}'.`);
    console.log('Dry run — no rows written. Re-run without --dry-run to apply.');
    return;
  }
  console.log(`Billing rows: scanned ${r.scannedUsers} accounts, created ${r.created} at plan '${r.planId}'.`);
}

main().catch(err => {
  console.error('Backfill failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
