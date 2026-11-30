// Nightly balance-drift reconciliation: baseline → drift → auto-enqueue.
// Hermetic: the KV layer persists between runs, so every test clears the
// reconciliation baselines first and restores consistent baseline state after
// mutating account balances. Ledger-neutrality comes from a baseline timestamp
// beyond every seeded transaction (the job then sees zero ledger deltas).

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { ReconciliationException } from '@sweeppro/shared';
import { app } from '../index.js';
import { db, reconciliationExceptions } from '../store.js';
import { kvGet, kvSet } from '../kv.js';
import { prisma } from '../prisma.js';
import { runNightlyReconciliation } from '../jobs.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

/** kvSet(key, null) reads back as kvGet → null — the KV layer's "delete".
 *  Baselines persist in PlatformSetting across runs AND parallel workers
 *  hydrate accounts after beforeAll — clear the whole prefix, not just the
 *  entities visible right now. */
async function clearAllBaselines(): Promise<void> {
  await prisma.platformSetting.deleteMany({ where: { key: { startsWith: 'recon-baseline:' } } }).catch(() => {});
  for (const a of db.bankAccounts) await kvSet(`recon-baseline:${a.id}`, null);
  for (const w of db.wallets) await kvSet(`recon-baseline:w:${w.id}`, null);
}

const exceptionsFor = (entityId: string) => reconciliationExceptions.filter(e => e.entityId === entityId);

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' }).expect(200);
  token = res.body.token;
  await clearAllBaselines();
});

describe('nightly balance-drift reconciliation', () => {
  it('first pass baselines every account + wallet (checks, enqueues nothing)', async () => {
    const report = await runNightlyReconciliation(new Date('2026-10-13T07:30:00Z'));
    expect(report.accountsChecked).toBe(db.bankAccounts.length);
    expect(report.walletsChecked).toBe(db.wallets.length);
    // Pass-through custody: only bank accounts carry reconcilable balances.
    // Wallets are custody-checked (stored balance must be zero), not baselined.
    expect(report.accountsBaselined).toBe(db.bankAccounts.length);
    expect(report.exceptionsEnqueued).toBe(0);
    // Baselines are in KV and restart-safe.
    const baseline = await kvGet<{ balance: number; at: string }>(`recon-baseline:${db.bankAccounts[0].id}`);
    expect(baseline?.balance).toBe(db.bankAccounts[0].balance);
  });

  it('detects injected drift beyond the threshold and auto-enqueues an exception (fan-out to the queue API)', async () => {
    const acct = db.bankAccounts[0];
    // Ledger-neutral window: a baseline timestamp beyond every seeded
    // transaction means zero ledger deltas, so expected = baseline exactly —
    // the injected delta is provably pure drift, not ledger activity.
    await kvSet(`recon-baseline:${acct.id}`, { balance: 1_000, at: '2099-01-01T00:00:00.000Z' });
    const before = exceptionsFor(acct.id).length;

    const real = acct.balance;
    acct.balance = 1_092.5; // +92.50 drift ≥ max(1.0, 1000×0.0005 = 0.50)

    const report = await runNightlyReconciliation(new Date('2026-10-13T07:30:00Z'));
    expect(report.exceptionsEnqueued).toBeGreaterThanOrEqual(1);
    expect(exceptionsFor(acct.id).length).toBe(before + 1);

    const ex = exceptionsFor(acct.id)[exceptionsFor(acct.id).length - 1];
    expect(ex.kind).toBe('balance_drift');
    expect(ex.source).toBe('scheduled_reconciliation');
    expect(ex.userId).toBe(acct.userId);
    expect(ex.expected).toBe(1_000);
    expect(ex.actual).toBe(1_092.5);
    expect(ex.variance).toBe(92.5);
    expect(ex.status).toBe('open');
    expect(ex.detail).toContain('Nightly reconciliation');

    // Landed in the queue API (user-visible); webhook fan-out fires at record time.
    const queue = await request(app).get('/api/reconciliation/exceptions?status=open').set(auth());
    expect((queue.body as ReconciliationException[]).some(e => e.id === ex.id)).toBe(true);

    // Baseline refreshed to the drifted balance: a repeat pass is silent for
    // THIS account (idempotent). Keep the window ledger-neutral for the re-check
    // (the first pass itself refreshes `at` to its run time, which is NOT beyond
    // seeded activity). Job-wide counts are environment-dependent here — other
    // accounts' balances legitimately move during the suite — so idempotence is
    // asserted per-account, which is exactly the property under test.
    await kvSet(`recon-baseline:${acct.id}`, { balance: 1_092.5, at: '2099-01-01T00:00:00.000Z' });
    await runNightlyReconciliation(new Date('2026-10-14T07:30:00Z'));
    expect(exceptionsFor(acct.id).length).toBe(before + 1);

    // Leave the world consistent for later passes (test + real job alike).
    acct.balance = real;
    await kvSet(`recon-baseline:${acct.id}`, { balance: acct.balance, at: new Date().toISOString() });
  });

  it('sub-threshold drift stays silent (relative gate, not noise)', async () => {
    const acct = db.bankAccounts[0];
    const real = acct.balance;
    // Baseline sits 0.20 under the observed balance in a ledger-neutral window:
    // drift 0.20 < max(1.0, expected×0.0005 ≈ 1,200 for this balance) → silent.
    await kvSet(`recon-baseline:${acct.id}`, { balance: real - 0.2, at: '2099-01-01T00:00:00.000Z' });
    const before = exceptionsFor(acct.id).length;

    const report = await runNightlyReconciliation(new Date('2026-10-13T07:30:00Z'));
    // Scope to the account under test: other accounts legitimately drift when
    // the shared store/DB carries ledger activity from sibling suites (same
    // environment-dependence as the idempotence case above), so the job-wide
    // count is not a stable invariant for THIS property.
    expect(exceptionsFor(acct.id).length).toBe(before);
    expect(report.accountsChecked).toBe(db.bankAccounts.length);

    // Restore a consistent baseline for later passes.
    const baselineNow = await kvGet<{ balance: number; at: string }>(`recon-baseline:${acct.id}`);
    const currentAt = baselineNow?.at ?? new Date().toISOString();
    await kvSet(`recon-baseline:${acct.id}`, { balance: acct.balance, at: currentAt });
  });
});
