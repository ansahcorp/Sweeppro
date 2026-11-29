// Executive report money figures must agree with the billing statement and the
// daily settlement report:
//   • fees are charged per EXECUTED sweep, so only settled principal counts;
//   • deployed cash is principal still in flight, not every row in the window
//     (pending/cancelled/failed sweeps never left the account, and returned
//     principal is back).
//
// Runs against the in-memory ledger — generateReport is pure + pdfkit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Plan } from '@sweeppro/shared';
import { db, PLANS } from '../store.js';
import { generateReport } from '../reports.js';

const userId = 'u1';
const from = '2050-05-01';
const to = '2050-05-31';
const stamp = Date.now();
const plan = PLANS[1] as Plan;
const feePct = plan.feePct / 100;

const row = (suffix: string, status: string, amount: number, sweptOutAt: string) => ({
  id: `rp-settled-${stamp}-${suffix}`, userId, ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
  amount, interestAmount: 0, status, sweptOutAt, returnedAt: null, hash: 'x'.repeat(64),
});

// settled (returned + legacy earned), unsettled in-window, and one in-flight
// row OUTSIDE the window that must still count as deployed.
const seeded = [
  row('returned', 'returned', 100_000, `${from}T10:00:00.000Z`),
  row('legacy', 'earned', 50_000, '2050-05-11T10:00:00.000Z'),
  row('pending', 'pending', 500_000, '2050-05-12T10:00:00.000Z'),
  row('cancelled', 'cancelled', 250_000, '2050-05-13T10:00:00.000Z'),
  row('failed', 'failed', 300_000, '2050-05-14T10:00:00.000Z'),
  row('inflight', 'swept_out', 400_000, '2050-05-15T10:00:00.000Z'),
  row('inflight-old', 'swept_out', 60_000, '2049-01-05T10:00:00.000Z'),
];

// The demo ledger already holds in-flight sweeps, so deployed cash is asserted
// as a delta over whatever was deployed before this suite seeded its rows.
let baselineDeployed = 0;
beforeAll(() => {
  baselineDeployed = db.sweepTransactions
    .filter(t => t.userId === userId && t.status === 'swept_out')
    .reduce((a, t) => a + t.amount, 0);
  for (const r of seeded) db.sweepTransactions.push(r as never);
});

afterAll(() => {
  const ids = new Set(seeded.map(r => r.id));
  for (let i = db.sweepTransactions.length - 1; i >= 0; i--) {
    if (ids.has(db.sweepTransactions[i].id)) db.sweepTransactions.splice(i, 1);
  }
});

describe('executive report money figures', () => {
  it('charges fees on settled principal and reports only in-flight cash as deployed', async () => {
    const out = await generateReport({
      templateId: 'monthly', templateName: 'Monthly Report', from, to, userId, plan,
    });

    // Window volume still describes everything that moved in the window.
    expect(out.meta.volume).toBe(1_600_000);
    // Fees: settled principal only (returned 100k + legacy earned 50k).
    expect(out.meta.settledVolume).toBe(150_000);
    expect(out.meta.fees).toBe(Math.round(150_000 * feePct));
    // Deployed: in-flight sweeps across the whole ledger, window-independent.
    expect(out.meta.deployed).toBe(baselineDeployed + 460_000);

    const usdBalance = db.bankAccounts
      .filter(a => a.userId === userId && (a.currency || 'USD') === 'USD')
      .reduce((sum, a) => sum + a.balance, 0);
    expect(out.meta.idleCash).toBe(Math.max(0, usdBalance - baselineDeployed - 460_000));

    // The narrative states the settled basis so a reader can reconcile the line.
    expect(out.content).toContain('settled');
    expect(out.content).not.toContain('NaN');
  });
});
