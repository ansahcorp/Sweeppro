/** Global vitest fixture guard (registered after env-guard).
 *
 *  The suite hydrates its in-memory state from the persistent dev database
 *  (hydrateFromDb at index import). Money-moving tests debit those wallets —
 *  and the debits persist — so after enough suite runs the USD wallet drops
 *  below the balance-threshold preconditions several tests rely on
 *  (dual-auth approval loop `> 20,000`, escrow holds `> 3,000`, webhook
 *  delivery `> 20,000`). The failures then look like product bugs but are
 *  fixture rot: the SAME tests pass on a freshly seeded database.
 *
 *  Healing rule: when the DB is reachable, top every USD wallet that fell
 *  below the suite's minimum working balance back up to it. When the DB is
 *  unreachable (breaker open / no MySQL in CI), do nothing — the in-memory
 *  seed values then serve the suite exactly as they always have.
 *
 *  This restores ONLY the fixture floor; it never zeroes or reshapes state,
 *  and relative assertions (balanceBefore ± delta) are unaffected.
 */

import { prisma } from '../prisma.js';
import { dbHealthy } from '../kv.js';

/** Comfortable headroom above the largest threshold used by the suite
 *  (20,000) so one healed run cannot immediately drain below it again. */
const MIN_WALLET_BALANCE_USD = 50_000;

export async function fixtureGuard(): Promise<void> {
  if (!dbHealthy()) return;
  try {
    await prisma.wallet.updateMany({
      where: { currency: 'USD', balance: { lt: MIN_WALLET_BALANCE_USD } },
      data: { balance: MIN_WALLET_BALANCE_USD },
    });
  } catch {
    // DB unreachable at setup time — in-memory seeds carry the suite instead.
  }
}

// Self-execute when loaded as a vitest setup file (top-level await is
// supported there; the heal lands before any suite imports ../index.js).
await fixtureGuard();
