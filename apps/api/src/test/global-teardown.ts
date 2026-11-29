// Vitest globalTeardown — removes DB rows the suite created and reverses
// their balance effects. Runs once after ALL test files (singleFork), so it
// sees the union of every suite's writes against the shared dev database.
//
// Scope discipline:
//   • Only rows timestamped inside the suite window are touched — seeded and
//     pre-existing dev data are never candidates.
//   • Audit ledger entries are NEVER touched: the hash chain is append-only
//     by design and deleting rows would break verification.
//   • 'returned'/'earned' sweeps are left alone (money already came back;
//     reversing them would double-count).
//   • Wallet 'convert' rows are deleted but their two-sided balance effect is
//     not reversed (destination credit isn't recoverable from the row alone) —
//     same bounded drift the suite has always had, now without the debris.
//   • No-ops when the DB is unreachable (CI memory mode) or the marker is
//     missing/stale.

import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '../prisma.js';
import { dbHealthy, withDbTimeout } from '../kv.js';

export const SUITE_MARKER = join(tmpdir(), 'sweeppro-vitest-suite.json');

export default async function teardown(): Promise<void> {
  let start = 0;
  try {
    const marker = JSON.parse(readFileSync(SUITE_MARKER, 'utf-8')) as { start?: number };
    start = typeof marker.start === 'number' ? marker.start : 0;
  } catch { /* no marker — nothing to clean */ }
  rmSync(SUITE_MARKER, { force: true });
  if (!start || Date.now() - start > 6 * 3600_000 || !dbHealthy()) return;

  const since = new Date(start);
  const report = { sweeps: 0, walletTx: 0, approvals: 0, wallets: 0 };

  try {
    // ── Sweeps: reverse swept_out (money is out at the venue), delete the
    //    rest of the in-window lifecycle debris. ──
    const sweeps = await withDbTimeout(prisma.sweepTransaction.findMany({
      where: { sweptOutAt: { gte: since }, status: { in: ['swept_out', 'pending', 'failed', 'cancelled'] } },
    }), 'teardown sweep scan');
    for (const s of sweeps) {
      const amt = Number(s.amount);
      try {
        if (s.status === 'swept_out' && amt > 0) {
          await prisma.bankAccount.update({ where: { id: s.accountId }, data: { balance: { increment: amt } } });
          const port = await prisma.portfolio.findUnique({ where: { id: s.portfolioId } });
          if (port) {
            await prisma.portfolio.update({
              where: { id: s.portfolioId },
              data: { utilized: Math.max(0, Number(port.utilized) - amt) },
            });
          }
        }
        await prisma.sweepTransaction.delete({ where: { id: s.id } });
        report.sweeps++;
      } catch { /* row may already be gone — keep going */ }
    }

    // ── Wallet transactions: reverse balance deltas per wallet, then delete.
    //    escrowBalance is memory-only (no Prisma column — see dataLayer.ts),
    //    so only the persisted `balance` component is reversed here. ──
    const wtx = await prisma.walletTransaction.findMany({ where: { createdAt: { gte: since } } });
    const deltas = new Map<string, number>();
    const bump = (walletId: string, balance: number) => {
      deltas.set(walletId, (deltas.get(walletId) ?? 0) + balance);
    };
    for (const t of wtx) {
      const amt = Number(t.amount);
      switch (t.type) {
        case 'send':            bump(t.walletId, amt); break;  // money left → put it back
        case 'receive':         bump(t.walletId, -amt); break;
        case 'escrow_lock':     bump(t.walletId, amt); break;  // unlock returns to balance
        case 'escrow_release':  bump(t.walletId, -amt); break; // release spent the balance
        default: break; // convert: two-sided, not recoverable from the row — delete only
      }
    }
    for (const [walletId, d] of deltas) {
      if (d === 0) continue;
      try {
        const w = await prisma.wallet.findUnique({ where: { id: walletId } });
        if (!w) continue;
        await prisma.wallet.update({
          where: { id: walletId },
          data: { balance: Math.max(0, Number(w.balance) + d) },
        });
      } catch { /* wallet gone — skip */ }
    }
    if (wtx.length) {
      await prisma.walletTransaction.deleteMany({ where: { id: { in: wtx.map(t => t.id) } } });
      report.walletTx = wtx.length;
    }

    // ── Approval requests: every in-window row is suite-created (maker/
    //    checker, bulk, delegate and expiry probes all write here). ──
    const appr = await prisma.approvalRequest.deleteMany({ where: { createdAt: { gte: since } } });
    report.approvals = appr.count;
    // parity.test.ts's synthetic stale-approval probe back-dates createdAt to
    // 30 days ago so the window can't see it — match its id prefix instead.
    await prisma.approvalRequest.deleteMany({ where: { id: { startsWith: 'ap_stale_' } } }).catch(() => {});

    // ── Wallets created in-window (convert destinations etc.) — cascade
    //    removes their transaction rows too. ──
    const wal = await prisma.wallet.deleteMany({ where: { createdAt: { gte: since } } });
    report.wallets = wal.count;
  } catch (e) {
    console.warn('[teardown] cleanup failed:', e instanceof Error ? e.message : e);
  }

  if (report.sweeps + report.walletTx + report.approvals + report.wallets > 0) {
    console.log(`[teardown] removed suite debris: ${JSON.stringify(report)}`);
  }
}
