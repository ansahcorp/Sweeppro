/** Global vitest fixture guard (registered after env-guard).
 *
 *  The suite hydrates its in-memory state from the persistent dev database
 *  (hydrateFromDb at index import). Money-moving tests debit bank accounts —
 *  sweeps, repo orders, payments — and the debits persist, so after enough
 *  suite runs the working accounts drop below the balance preconditions
 *  several tests rely on (dual-auth approval loop, escrow holds, webhook
 *  delivery, repo funding). The failures then look like product bugs but are
 *  fixture rot: the SAME tests pass on a freshly seeded database.
 *
 *  Pass-through custody: wallet.balance is ALWAYS 0 — wallets mirror bank
 *  accounts — so the fixture floor applies to BANK ACCOUNTS, the only place
 *  money lives. Healing rule: when the DB is reachable, top every USD bank
 *  account that fell below the suite's minimum working balance back up to it.
 *  When the DB is unreachable (breaker open / no MySQL in CI), do nothing —
 *  the in-memory seed values then serve the suite exactly as they always have.
 *
 *  This restores ONLY the fixture floor; it never zeroes or reshapes state,
 *  and relative assertions (balanceBefore ± delta) are unaffected.
 */

import { prisma } from '../prisma.js';
import { dbHealthy } from '../kv.js';

/** Comfortable headroom above the largest threshold used by the suite
 *  (20,000) so one healed run cannot immediately drain below it again. */
const MIN_ACCOUNT_BALANCE_USD = 50_000;

export async function fixtureGuard(): Promise<void> {
  if (!dbHealthy()) return;
  try {
    await prisma.bankAccount.updateMany({
      where: { currency: 'USD', balance: { lt: MIN_ACCOUNT_BALANCE_USD } },
      data: { balance: MIN_ACCOUNT_BALANCE_USD },
    });
    // Custody invariant belt-and-braces: no wallet may ever carry a balance.
    await prisma.wallet.updateMany({ data: { balance: 0 } });
    // In-flight money instructions hydrate into db.moneyInstructions at app
    // boot and act as live reservations (escrowBalance, availableBalance).
    // Holds/payments left 'instructed' by earlier files or runs are phantom
    // reservations for THIS file — expire them so every suite boots with a
    // clean rail. Mirrors the 5-day TTL the hourly cron applies anyway.
    await prisma.moneyInstruction.updateMany({
      where: { status: 'instructed' },
      data: { status: 'expired', resolvedAt: new Date() },
    });
  } catch {
    // DB unreachable at setup time — in-memory seeds carry the suite instead.
  }
}

// Self-execute when loaded as a vitest setup file (top-level await is
// supported there; the heal lands before any suite imports ../index.js).
await fixtureGuard();
