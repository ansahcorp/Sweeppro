// Reconciliation feeders: escrow release variance (mirror vs holds ledger)
// and repo maturity rollup (successor audit). Zero drift must stay silent —
// the queue's clean-pass contract — so every test asserts BOTH directions.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { markDirty } from '../persist.js';
import { db, reconciliationExceptions } from '../store.js';
import { repoTrades, repoPortfolios } from '../repoBroker.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

const exceptionsFor = (kind: string, entityId: string) =>
  reconciliationExceptions.filter(e => e.kind === kind && e.entityId === entityId);

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' }).expect(200);
  token = res.body.token;
});

describe('escrow release variance feeder', () => {
  it('stays silent on a clean release (mirror matches the holds ledger)', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth());
    const usd = wallets.body.find((w: { currency: string; balance: number }) => w.currency === 'USD' && w.balance > 5_000);
    expect(usd).toBeTruthy();

    const hold = await request(app).post('/api/escrow/holds').set(auth())
      .send({ walletId: usd.id, amount: 2_000, counterparty: 'Feeder test (clean)' }).expect(201);
    const before = exceptionsFor('escrow_release_variance', usd.id).length;

    const release = await request(app).post(`/api/escrow/holds/${hold.body.id}/release`).set(auth()).send({ amount: 2_000, note: 'clean path' });
    expect(release.status).toBe(200);
    // Zero drift = silent: nothing enqueued for this wallet.
    expect(exceptionsFor('escrow_release_variance', usd.id).length).toBe(before);
  });

  it('enqueues an escrow_release_variance exception when the mirror has drifted pre-release', async () => {
    const wallets = await request(app).get('/api/wallets').set(auth());
    const usd = wallets.body.find((w: { currency: string; balance: number }) => w.currency === 'USD' && w.balance > 5_000);
    expect(usd).toBeTruthy();

    const hold = await request(app).post('/api/escrow/holds').set(auth())
      .send({ walletId: usd.id, amount: 1_500, counterparty: 'Feeder test (drift)' }).expect(201);

    // Anchor point: the BOOKS are the holds ledger itself — sum the active
    // holds for this wallet. (GET /api/wallets escrowBalance is now the
    // instruction-reservation view, a different source; the feeder compares
    // the wallet's synced escrowBalance mirror against activeHeldSum.)
    const holdsAfterCreate = await request(app).get('/api/escrow/holds').set(auth());
    const books = holdsAfterCreate.body
      .filter((h: { walletId: string; state: string }) => h.walletId === usd.id && ['held', 'partially_released'].includes(h.state))
      .reduce((a: number, h: { amount: number }) => a + h.amount, 0);

    // Corrupt the escrow mirror by a known amount: books stay at `books`.
    const storeWallet = (db.wallets as unknown as { id: string; escrowBalance: number }[]).find(w => w.id === usd.id);
    expect(storeWallet).toBeTruthy();
    const before = exceptionsFor('escrow_release_variance', usd.id).length;
    try {
      storeWallet!.escrowBalance = books - 300;

      const release = await request(app).post(`/api/escrow/holds/${hold.body.id}/release`).set(auth()).send({ amount: 1_500, note: 'drift path' });
      expect(release.status).toBe(200);

      const ex = exceptionsFor('escrow_release_variance', usd.id);
      expect(ex.length).toBe(before + 1);
      expect(ex[ex.length - 1].expected).toBe(books);        // books (holds ledger)
      // books − 300 in float math is x.4499999…; the feeder rounds to 2dp.
      expect(ex[ex.length - 1].actual).toBeCloseTo(books - 300, 2);
      expect(ex[ex.length - 1].variance).toBe(-300);   // actual − expected: mirror below books
      expect(ex[ex.length - 1].detail).toContain('Escrow release pre-check');
      // Landed open in the queue API (webhook fan-out fires at record time).
      const queue = await request(app).get('/api/reconciliation/exceptions?status=open').set(auth());
      expect(queue.body.some((e: { id: string }) => e.id === ex[ex.length - 1].id)).toBe(true);
    } finally {
      // Restoration is UNCONDITIONAL and ledger-derived: the corrupted mirror
      // must never leak across tests (a failure mid-release would otherwise
      // persist the corrupted value into the shared data file and rot later
      // suites). The holds ledger is the books — recompute the mirror from it
      // the way syncWalletEscrowMirror would.
      const holdsAfter = await request(app).get('/api/escrow/holds').set(auth());
      const activeSum = holdsAfter.body
        .filter((h: { walletId: string; state: string }) => h.walletId === usd.id && ['held', 'partially_released'].includes(h.state))
        .reduce((a: number, h: { amount: number }) => a + h.amount, 0);
      storeWallet!.escrowBalance = Math.round(activeSum * 100) / 100;
      // Flush the healed value SYNCHRONOUSLY-AFTER-SCHEDULING: persist flushes
      // via setImmediate after request mutations, so without markDirty the file
      // keeps the value that was live during the release request — the
      // corrupted one — and the next run hydrates the poison back. Awaiting a
      // setImmediate tick guarantees the scheduled flush actually executes
      // before the fork exits.
      markDirty();
      await new Promise<void>(resolve => setImmediate(() => resolve()));
    }
  });
});

describe('repo maturity rollup feeder', () => {
  it('stays silent when a roll books its successor exactly (no drift)', async () => {
    const stamp = Date.now();
    const t = {
      id: `rt-fdr${stamp}a`, orderId: `ro-fdr-${stamp}a`, userId: 'u1', providerId: 'bny' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
      openDate: '2026-09-01', maturityDate: '2026-10-01', amount: 40_000, currency: 'USD',
      ratePct: 4.3, interestAmount: 47.12, collateralValue: 40_000, marginCallAmount: 0,
      status: 'open' as never, createdAt: new Date().toISOString(),
      hash: 'x'.repeat(64), autoRollover: true,
    };
    repoTrades.push(t as never);
    const before = exceptionsFor('repo_maturity_rollup', t.id).length + exceptionsFor('repo_maturity_rollup', t.orderId).length;

    const batch = (await import('../repoBroker.js')).settleMaturedRepo('u1');
    expect(batch.matured.some(m => m.id === t.id)).toBe(true);
    // Exact successor booked → zero drift → nothing enqueued for this chain.
    const successor = repoTrades.find(x => x.orderId === t.orderId && x.id !== t.id);
    expect(successor).toBeTruthy();
    const chainExceptions = reconciliationExceptions.filter(
      e => e.kind === 'repo_maturity_rollup' && (e.entityId === successor!.id || e.entityId === t.id),
    );
    expect(chainExceptions.length).toBe(before);
  });

  it('enqueues a rollup exception when NO successor could be booked (venue/portfolio gone)', async () => {
    const stamp = Date.now();
    // NB: the rollover lookup falls back to ANY open portfolio for the same
    // provider, so a 'bny' trade usually finds one. To exercise the
    // missing-successor leg deterministically, use a provider with no open
    // portfolio and (defensively, shared state) stash away any that exist.
    const stashed = repoPortfolios.filter(p => p.providerId === 'dtcc');
    for (const p of stashed) repoPortfolios.splice(repoPortfolios.indexOf(p), 1);
    try {
    const t = {
      id: `rt-fdr${stamp}b`, orderId: `ro-fdr-${stamp}b`, userId: 'u1', providerId: 'dtcc' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-nonexistent-venue', side: 'sweep_in' as never,
      openDate: '2026-09-01', maturityDate: '2026-10-01', amount: 12_345.67, currency: 'USD',
      ratePct: 4.3, interestAmount: 14.55, collateralValue: 12_345.67, marginCallAmount: 0,
      status: 'open' as never, createdAt: new Date().toISOString(),
      hash: 'y'.repeat(64), autoRollover: true,
    };
    repoTrades.push(t as never);
    const before = exceptionsFor('repo_maturity_rollup', t.id).length;

    const { settleMaturedRepo } = await import('../repoBroker.js');
    const batch = settleMaturedRepo('u1');
    expect(batch.matured.some(m => m.id === t.id)).toBe(true);

    const ex = exceptionsFor('repo_maturity_rollup', t.id);
    expect(ex.length).toBe(before + 1);
    expect(ex[ex.length - 1].expected).toBe(12_360.22);   // principal + interest
    expect(ex[ex.length - 1].actual).toBe(0);             // no successor deployed
    expect(ex[ex.length - 1].variance).toBe(-12_360.22);  // actual − expected: below books
    expect(ex[ex.length - 1].detail).toContain('no successor could be booked');
    // Policy marked off after the fallback, chain trail clean.
    expect(t.autoRollover).toBe(false);
    expect(t.rolledIntoTradeId).toBeUndefined();
    } finally {
      // Restore stashed portfolios (shared singleton state).
      repoPortfolios.push(...stashed);
    }
  });
});
