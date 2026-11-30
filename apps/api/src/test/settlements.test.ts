// Daily settlements API: aggregate summary + line items (gross, fees, FX, net)
// built from sweeps, wallet ledger operations and repo trades.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { DailySettlementReport, SettlementLineItem } from '@sweeppro/shared';
import { app } from '../index.js';
import { db, globalSettings } from '../store.js';
import { repoTrades } from '../repoBroker.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

const r2 = (n: number) => Math.round(n * 100) / 100;

describe('daily settlements', () => {
  it('rejects a non-YYYY-MM-DD date (400)', async () => {
    const res = await request(app).get('/api/settlements/daily?date=yesterday').set(auth());
    expect(res.status).toBe(400);
  });

  it('returns a consistent aggregate summary + line items for a (possibly empty) day', async () => {
    const res = await request(app).get('/api/settlements/daily').set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;
    expect(/^\d{4}-\d{2}-\d{2}$/.test(body.date)).toBe(true);
    expect(body.baseCurrency).toBe('USD');
    for (const i of body.items) {
      expect(['sweep', 'wallet', 'repo'] as const).toContain(i.source);
      expect(['credit', 'debit'] as const).toContain(i.direction);
      // Item invariant: net = gross − fees (item currency)
      expect(i.net).toBe(r2(i.gross - i.fees));
      // FX invariant: netUsd = net × fxRate (2dp), fxImpact = netUsd − net
      expect(i.netUsd).toBe(r2(i.net * i.fxRate));
      expect(i.fxImpact).toBe(r2(i.netUsd - i.net));
      if (i.currency === 'USD') {
        expect(i.fxRate).toBe(1);
        expect(i.fxImpact).toBe(0);
      }
      // Fees are SweepPro's share of interest — they appear only on interest
      // lines (sweep_interest, repo_interest, rolled repo settlements).
      if (i.fees !== 0) {
        expect(['sweep_interest', 'repo_interest', 'repo_settlement_rolled']).toContain(i.type);
      }
      // Every item belongs to the settlement day
      expect(i.at.slice(0, 10)).toBe(body.date);
    }
    // Summary covers the FULL day (independent of the pagination window), so
    // the recompute-from-items identity only holds when the page is complete.
    if (body.nextCursor) return;
    const gross = r2(body.items.reduce((a, i) => a + i.gross * i.fxRate, 0));
    const fees = r2(body.items.reduce((a, i) => a + i.fees * i.fxRate, 0));
    const fx = r2(body.items.reduce((a, i) => a + i.fxImpact, 0));
    expect(body.summary.gross).toBe(gross);
    expect(body.summary.fees).toBe(fees);
    expect(body.summary.fx).toBe(fx);
    expect(body.summary.net).toBe(r2(gross - fees + fx));
    expect(body.summary.credits).toBe(r2(body.items.filter(i => i.direction === 'credit').reduce((a, i) => a + i.gross * i.fxRate, 0)));
    expect(body.summary.debits).toBe(r2(body.items.filter(i => i.direction === 'debit').reduce((a, i) => a + i.gross * i.fxRate, 0)));
    expect(body.summary.itemCounts.total).toBe(body.items.length);
    expect(body.summary.itemCounts.sweep + body.summary.itemCounts.wallet + body.summary.itemCounts.repo)
      .toBe(body.summary.itemCounts.total);
  });

  it('picks up seeded wallet sweeps/CAD tx and repo rollover chain on the settlement day', async () => {
    const date = new Date().toISOString().slice(0, 10);
    const stamp = Date.now();

    // Wallet: a USD sweep-in credit and a CAD send debit — two currencies, one day.
    const usdTx = {
      id: `wt-set-${stamp}-usd`, walletId: 'w1', userId: 'u1', type: 'sweep' as const,
      amount: 1_234, currency: 'USD', counterparty: 'Settle test USD', hash: 'x'.repeat(64),
      createdAt: new Date().toISOString(),
    };
    const cadTx = {
      id: `wt-set-${stamp}-cad`, walletId: 'w1', userId: 'u1', type: 'send' as const,
      amount: 500, currency: 'CAD', counterparty: 'Settle test CAD', hash: 'x'.repeat(64),
      createdAt: new Date().toISOString(),
    };
    db.walletTransactions.push(usdTx, cadTx);

    // Repo: a matured, auto-rolled trade plus its follow-on, settled today.
    const prev = {
      id: `rt-set${stamp}p`, orderId: `ro-set-${stamp}`, userId: 'u1', providerId: 'bny' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
      openDate: '2026-09-01', maturityDate: date, amount: 55_000, currency: 'USD',
      ratePct: 4.3, interestAmount: 65.47, collateralValue: 55_000, marginCallAmount: 0,
      status: 'matured' as never, createdAt: new Date().toISOString(),
      hash: 'x'.repeat(64), autoRollover: true, rolledIntoTradeId: `rt-set${stamp}s`,
    };
    const succ = {
      id: `rt-set${stamp}s`, orderId: prev.orderId, userId: 'u1', providerId: 'bny' as never,
      portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
      openDate: date, maturityDate: '2026-12-01', amount: 55_065.47, currency: 'USD',
      ratePct: 4.35, interestAmount: 0, collateralValue: 55_065.47, marginCallAmount: 0,
      status: 'open' as never, createdAt: new Date().toISOString(), previousTradeId: prev.id,
      hash: 'x'.repeat(64), autoRollover: true, rolloverCount: 1,
    };
    repoTrades.push(prev as never, succ as never);

    const res = await request(app).get(`/api/settlements/daily?date=${date}`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;
    const find = (predicate: (i: SettlementLineItem) => boolean) => body.items.find(predicate);

    const usdItem = find(i => i.refs?.walletTransactionId === usdTx.id);
    expect(usdItem?.direction).toBe('credit');
    expect(usdItem?.gross).toBe(1234);

    const cadItem = find(i => i.refs?.walletTransactionId === cadTx.id);
    expect(cadItem?.direction).toBe('debit');
    expect(cadItem?.currency).toBe('CAD');
    expect(cadItem).toBeTruthy();
    if (cadItem) {
      expect(cadItem.fees).toBe(0);
      expect(cadItem.fxRate).toBeGreaterThanOrEqual(0);
      expect(cadItem.netUsd).toBe(r2(cadItem.net * cadItem.fxRate));
    }

    const rolled = find(i => i.type === 'repo_settlement_rolled' && i.refs?.repoTradeId === prev.id);
    expect(rolled?.direction).toBe('credit');
    expect(rolled?.gross).toBe(r2(prev.amount + prev.interestAmount));
    expect(rolled?.fees).toBe(0);
    // Rolled maturities must NOT double-report interest as a separate payout
    expect(find(i => i.type === 'repo_interest' && i.refs?.repoTradeId === prev.id)).toBeUndefined();

    const deploy = find(i => i.type === 'repo_rollover_deploy' && i.refs?.repoTradeId === succ.id);
    expect(deploy?.direction).toBe('debit');
    expect(deploy?.gross).toBe(succ.amount);
  });
});

import type { SettlementRangeReport } from '@sweeppro/shared';

describe('daily settlements — cursor pagination', () => {
  // Dedicated quiet day so parallel/other suites cannot add same-day items.
  const date = '2049-01-15';
  const stamp = Date.now();
  const seeded: string[] = [];
  const N = 7;
  beforeAll(async () => {
    for (let i = 0; i < N; i++) {
      const id = `wt-page-${stamp}-${i}`;
      seeded.push(id);
      db.walletTransactions.push({
        id, walletId: 'w1', userId: 'u1', type: 'receive' as const,
        amount: 10 + i, currency: 'USD', counterparty: `Page test ${i}`, hash: 'x'.repeat(64),
        createdAt: new Date(Date.parse(`${date}T00:00:00Z`) + i * 1000).toISOString(),
      });
    }
  });

  afterAll(() => {
    for (let i = db.walletTransactions.length - 1; i >= 0; i--) {
      if (seeded.includes(db.walletTransactions[i].id)) db.walletTransactions.splice(i, 1);
    }
  });

  it('rejects invalid limit and cursor params (400)', async () => {
    expect((await request(app).get('/api/settlements/daily?limit=0').set(auth())).status).toBe(400);
    expect((await request(app).get('/api/settlements/daily?limit=9999').set(auth())).status).toBe(400);
    expect((await request(app).get('/api/settlements/daily?cursor=garbage').set(auth())).status).toBe(400);
  });

  it('pages a heavy day completely: no items lost or duplicated, stable order', async () => {
    // Page 1: limit=5 of 7 items on the day.
    const p1 = await request(app).get(`/api/settlements/daily?date=${date}&limit=5`).set(auth());
    expect(p1.status).toBe(200);
    const b1 = p1.body as DailySettlementReport;
    expect(b1.items).toHaveLength(5);
    expect(b1.itemTotal).toBe(N);
    expect(b1.nextCursor).toBeTruthy();
    // Summary must cover the full day even before all pages are fetched.
    expect(b1.summary.itemCounts.total).toBe(N);
    // Newest first across the whole day.
    expect(b1.items[0].gross).toBe(16); // last seeded receive (10+6)

    // Page 2: resume on the cursor → the remaining 2, end of pages.
    const p2 = await request(app).get(`/api/settlements/daily?date=${date}&limit=5&cursor=${encodeURIComponent(String(b1.nextCursor))}`).set(auth());
    expect(p2.status).toBe(200);
    const b2 = p2.body as DailySettlementReport;
    expect(b2.items).toHaveLength(2);
    expect(b2.itemTotal).toBe(N);
    expect(b2.nextCursor).toBeUndefined();

    // Union: every seeded id exactly once, strict descending key order overall.
    const all = [...b1.items, ...b2.items];
    expect(all.map(i => i.refs?.walletTransactionId!).sort()).toEqual(seeded.sort());
    expect(new Set(all.map(i => i.id)).size).toBe(all.length);
    const keys = all.map(i => `${i.at}|${i.id}`);
    expect([...keys].sort().reverse()).toEqual(keys);
  });

  it('a single page below a modest size returns everything with no cursor', async () => {
    const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;
    expect(body.items).toHaveLength(N);
    expect(body.nextCursor).toBeUndefined();
  });
});

describe('settlements range — per-day rollups', () => {
  it('rejects malformed or oversized ranges (400)', async () => {
    expect((await request(app).get('/api/settlements/range?from=last-month&to=now').set(auth())).status).toBe(400);
    expect((await request(app).get('/api/settlements/range?from=2026-10-02&to=2026-10-01').set(auth())).status).toBe(400);
    // 121 days exceeds the cap
    expect((await request(app).get('/api/settlements/range?from=2026-01-01&to=2026-05-01').set(auth())).status).toBe(400);
  });

  it('matches the daily endpoint day-for-day, keeps totals identity, spans inclusive days', async () => {
    const date = new Date().toISOString().slice(0, 10); // the multi-source seeded day from the tests above
    const from = new Date(Date.parse(`${date}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
    const res = await request(app).get(`/api/settlements/range?from=${from}&to=${date}`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as SettlementRangeReport;

    // 4 inclusive days, ascending (intermediate busy/quiet days occur in this
    // shared dev DB, so emptiness is asserted hermetically in the next it).
    expect(body.days).toHaveLength(4);
    expect(body.days.map(d => d.date)).toEqual([...body.days.map(d => d.date)].sort());
    expect(body.days[0].date).toBe(from);
    expect(body.days[3].date).toBe(date);

    // Day rollup identity: revalidate with the daily endpoint for that day.
    const daily = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    const dailyBody = daily.body as DailySettlementReport;
    const last = body.days[3].summary;
    expect(last.gross).toBe(dailyBody.summary.gross);
    expect(last.fees).toBe(dailyBody.summary.fees);
    expect(last.fx).toBe(dailyBody.summary.fx);
    expect(last.net).toBe(dailyBody.summary.net);
    expect(last.itemCounts).toEqual(dailyBody.summary.itemCounts);

    // Totals = Σ days — and the identity carries the sum invariant.
    const sumOf = (pick: (d: { summary: { gross: number; fees: number; fx: number; credits: number; debits: number } }) => number) =>
      r2(body.days.reduce((a, d) => a + pick(d), 0));
    expect(body.totals.gross).toBe(sumOf(d => d.summary.gross));
    expect(body.totals.fees).toBe(sumOf(d => d.summary.fees));
    expect(body.totals.fx).toBe(sumOf(d => d.summary.fx));
    expect(body.totals.net).toBe(r2(body.totals.gross - body.totals.fees + body.totals.fx));
    expect(body.totals.credits).toBe(sumOf(d => d.summary.credits));
    expect(body.totals.debits).toBe(sumOf(d => d.summary.debits));
    expect(body.totals.itemCounts.total).toBe(sumOf(d => d.summary.itemCounts.total));
    expect(body.maxDays).toBe(120);
  });

  it('zeroes empty days and matches the daily endpoint on a quiet day (hermetic)', async () => {
    // Two back-to-back FAR-future synthetic days no other suite can touch:
    // three seeded items on `quiet`, nothing at all on the following day.
    const quiet = '2049-02-20';
    const silent = '2049-02-21';
    const stamp = Date.now();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = `wt-rng-${stamp}-${i}`;
      ids.push(id);
      db.walletTransactions.push({
        id, walletId: 'w1', userId: 'u1', type: 'receive' as const,
        amount: 100 + i, currency: 'USD', counterparty: `Range test ${i}`, hash: 'x'.repeat(64),
        createdAt: new Date(Date.parse(`${quiet}T00:00:00Z`) + i * 1000).toISOString(),
      });
    }
    try {
      const daily = await request(app).get(`/api/settlements/daily?date=${quiet}`).set(auth());
      const dailyBody = daily.body as DailySettlementReport;

      const res = await request(app).get(`/api/settlements/range?from=${quiet}&to=${silent}`).set(auth());
      expect(res.status).toBe(200);
      const body = res.body as SettlementRangeReport;
      expect(body.days).toHaveLength(2);

      // Quiet day: rollup identical to the daily endpoint's full-day summary.
      expect(body.days[0].summary).toEqual(dailyBody.summary);
      expect(body.days[0].summary.itemCounts.total).toBe(3);
      expect(body.totals.gross).toBe(303);

      // Empty day: zeroed rollup, still present so chart series align.
      expect(body.days[1].date).toBe(silent);
      expect(body.days[1].summary).toEqual({
        gross: 0, fees: 0, fx: 0, net: 0, credits: 0, debits: 0,
        itemCounts: { sweep: 0, wallet: 0, repo: 0, total: 0 },
        bySource: { sweep: 0, wallet: 0, repo: 0 },
      });
      expect(body.totals).toEqual(body.days[0].summary);
    } finally {
      for (let i = db.walletTransactions.length - 1; i >= 0; i--) {
        if (ids.includes(db.walletTransactions[i].id)) db.walletTransactions.splice(i, 1);
      }
    }
  });
});

describe('settlements range — projected future maturities (project=1, opt-in)', () => {
  // Far-future window no other suite touches: 2029 dates in sweep/repo fields.
  const stamp = Date.now();
  const sweepSeed = {
    id: `swd-proj-${stamp}`, userId: 'u1', accountId: 'a1', portfolioId: 'p1',
    ruleId: 'r1', amount: 1_000, interestAmount: 12.5, status: 'swept_out' as const,
    sweptOutAt: new Date(Date.parse('2029-02-25T18:00:00.000Z')).toISOString(),
    hash: 'x'.repeat(64) as never,
  } as never;
  const repoSeed = {
    id: `rt-proj-${stamp}`, orderId: `ro-proj-${stamp}`, userId: 'u1', providerId: 'bny' as never,
    portfolioId: 'p1', repoPortfolioId: 'rp-bny-exec-1', side: 'sweep_in' as never,
    openDate: '2029-02-01', maturityDate: '2029-02-27', amount: 2_000, currency: 'USD',
    ratePct: 4.3, interestAmount: 25, collateralValue: 2_000, marginCallAmount: 0,
    status: 'open' as never, createdAt: new Date().toISOString(),
    hash: 'x'.repeat(64) as never, autoRollover: false,
  } as never;

  beforeAll(() => {
    db.sweepTransactions.push(sweepSeed);
    repoTrades.push(repoSeed);
  });

  afterAll(() => {
    const si = db.sweepTransactions.indexOf(sweepSeed as never);
    if (si >= 0) db.sweepTransactions.splice(si, 1);
    const ri = repoTrades.indexOf(repoSeed as never);
    if (ri >= 0) repoTrades.splice(ri, 1);
  });

  it('appends projected days AFTER `to`, flags them, and keeps them out of totals', async () => {
    // Actual window ends 2029-02-24 (all quiet); the sweep expects settlement
    // 2029-02-26 (sweptOut 02-25 + liquidityDays 1) and the repo trade
    // matures 2029-02-27 — both strictly after `to`, so they become
    // projected days instead of cleared history.
    const from = '2029-02-20';
    const to = '2029-02-24';

    // Default / project=0: projections OFF — exactly the 5 historical days.
    const plain = await request(app).get(`/api/settlements/range?from=${from}&to=${to}`).set(auth());
    expect(plain.status).toBe(200);
    expect((plain.body as SettlementRangeReport).days).toHaveLength(5);
    expect((plain.body as SettlementRangeReport).projectedTotals).toBeUndefined();

    const res = await request(app).get(`/api/settlements/range?from=${from}&to=${to}&project=1`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as SettlementRangeReport;

    // 5 historical days first (ascending, no projected flag on them),
    // then the two projected days appended in ascending date order.
    expect(body.days).toHaveLength(7);
    expect(body.days.slice(0, 5).every(d => d.date >= from && d.date <= to && d.projected === undefined)).toBe(true);
    const proj = body.days.slice(5);
    expect(proj.map(d => d.date)).toEqual(['2029-02-26', '2029-02-27']);
    expect(proj.every(d => d.projected === true)).toBe(true);

    // Sweep day: principal + expected interest, both sweep-source credits.
    const sweepDay = proj[0].summary;
    expect(sweepDay.itemCounts).toEqual({ sweep: 2, wallet: 0, repo: 0, total: 2 });
    expect(sweepDay.gross).toBe(1_012.5);
    expect(sweepDay.credits).toBe(1_012.5);
    expect(sweepDay.debits).toBe(0);
    expect(r2(sweepDay.net + sweepDay.fees)).toBe(1_012.5); // net = gross − fees + FX(=0, USD)
    expect(sweepDay.bySource).toEqual({ sweep: 1_012.5, wallet: 0, repo: 0 });

    // Repo day: principal + separate interest item (no auto-rollover).
    const repoDay = proj[1].summary;
    expect(repoDay.itemCounts).toEqual({ sweep: 0, wallet: 0, repo: 2, total: 2 });
    expect(repoDay.gross).toBe(2_025);
    expect(repoDay.bySource).toEqual({ sweep: 0, wallet: 0, repo: 2_025 });

    // Totals identity: Σ ACTUAL days stays zeroed; projections live apart.
    expect(body.totals.gross).toBe(0);
    expect(body.days.slice(0, 5).reduce((a, d) => r2(a + d.summary.gross), 0)).toBe(body.totals.gross);
    expect(body.projectedTotals?.gross).toBe(r2(1_012.5 + 2_025));
    expect(body.projectedTotals?.bySource).toEqual({ sweep: 1_012.5, wallet: 0, repo: 2_025 });
  });
});

describe('GET /api/settlements/daily.csv — line-item download', () => {
  it('rejects a malformed date (400)', async () => {
    expect((await request(app).get('/api/settlements/daily.csv?date=soon').set(auth())).status).toBe(400);
  });

  it('serves RFC 4180 CSV of the whole day with attachment headers and the JSON invariants', async () => {
    const date = '2049-03-10';
    const stamp = Date.now();
    const ids: string[] = [];
    // Three items on a quiet far-future day, one with commas + quotes in the
    // description to exercise RFC 4180 escaping end to end.
    const counters = ['Plain counterparty', 'Test, with comma', `"Quoted" name, ${stamp}`];
    for (let i = 0; i < 3; i++) {
      const id = `wt-csv-${stamp}-${i}`;
      ids.push(id);
      db.walletTransactions.push({
        id, walletId: 'w1', userId: 'u1', type: 'receive' as const,
        amount: 50 + i, currency: 'USD', counterparty: counters[i], hash: 'x'.repeat(64),
        createdAt: new Date(Date.parse(`${date}T00:00:00Z`) + i * 1_000).toISOString(),
      });
    }
    try {
      const res = await request(app).get(`/api/settlements/daily.csv?date=${date}`).set(auth());
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      expect(res.headers['content-disposition']).toContain(`sweeppro-settlements-${date}.csv`);

      // Reference: the daily JSON for the same day — the CSV must be its
      // full-day line items, nothing paged away and nothing invented.
      const daily = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
      const dailyBody = daily.body as DailySettlementReport;

      const text = res.text;
      const lines = text.split('\n').filter((l) => l !== '');
      expect(lines).toHaveLength(1 + 3); // header + one row per item
      expect(lines[0]).toBe('date,at,source,type,description,direction,currency,gross,fees,net,fx_rate,net_usd');

      // Parse with a minimal RFC 4180 reader (quotes, embedded commas).
      const parseRow = (line: string): string[] => {
        const cells: string[] = [];
        let cell = '', inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const c = line[i];
          if (inQuotes) {
            if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
            else if (c === '"') inQuotes = false;
            else cell += c;
          } else if (c === '"') inQuotes = true;
          else if (c === ',') { cells.push(cell); cell = ''; }
          else cell += c;
        }
        cells.push(cell);
        return cells;
      };

      const rows = lines.slice(1).map(parseRow);
      // Chronological CSV (oldest → newest) mirrors at-order of the seeds.
      const ats = rows.map(r => r[1]);
      expect([...ats].sort()).toEqual(ats);
      expect(new Set(rows.map(r => r[0]))).toEqual(new Set([date]));

      let csvGross = 0, csvNet = 0;
      for (const row of rows) {
        const [d, at, source, type, , direction, currency, grossS, feesS, netS, fxS, netUsdS] = row;
        expect(d).toBe(date);
        expect(['sweep', 'wallet', 'repo']).toContain(source);
        expect(['credit', 'debit']).toContain(direction);
        expect(currency).toBe('USD');
        const gross = Number(grossS), fees = Number(feesS), net = Number(netS);
        expect(Number.isFinite(gross) && Number.isFinite(fees) && Number.isFinite(net)).toBe(true);
        expect(net).toBe(gross - fees); // item invariant preserved in the file
        expect(Number(netUsdS)).toBe(r2(net * Number(fxS))); // FX identity preserved
        expect(at.startsWith(date)).toBe(true);
        expect(dailyBody.items.some(i => i.at === at && i.type === type)).toBe(true);
        csvGross += gross; csvNet += net;
      }
      // File totals equal the daily report totals (same arithmetic, file form).
      expect(r2(csvGross)).toBe(dailyBody.summary.gross);
      // Downloaded file ends with a terminal newline.
      expect(text.endsWith('\n')).toBe(true);
    } finally {
      for (let i = db.walletTransactions.length - 1; i >= 0; i--) {
        if (ids.includes(db.walletTransactions[i].id)) db.walletTransactions.splice(i, 1);
      }
    }
  });
});

describe('settlements reconcile with the return job', () => {
  // The return job (jobs.runInterestCredit) flips a matured sweep to `returned`.
  // The builder filtered on `earned`, so principal, interest and the plan fee
  // never reached a live settlement day — the report showed nothing for the
  // money the user actually got back.
  const date = '2049-04-12';
  const stamp = Date.now();
  // $1,000 is below the lowest share band → 50% of interest. Strip persisted
  // per-plan bands so the published defaults resolve deterministically.
  const sharePct = 50;
  const origPlans = globalSettings.pricing.plans;

  const principal = 1_000;
  const interest = 12.5;
  const roundTrip = {
    id: `sw-ret-${stamp}`, userId: 'u1', ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
    amount: principal, interestAmount: interest, status: 'returned' as const,
    sweptOutAt: `${date}T18:00:00.000Z`, returnedAt: `${date}T18:05:00.000Z`, hash: 'x'.repeat(64),
  } as never;
  const cancelled = {
    id: `sw-can-${stamp}`, userId: 'u1', ruleId: 'r1', accountId: 'a1', portfolioId: 'p1',
    amount: 5_000, interestAmount: 0, status: 'cancelled' as const,
    sweptOutAt: `${date}T09:00:00.000Z`, hash: 'x'.repeat(64),
  } as never;

  beforeAll(() => {
    globalSettings.pricing.plans = origPlans.map(p => ({ ...p, shareTiers: undefined }));
    db.sweepTransactions.push(roundTrip, cancelled);
  });

  afterAll(() => {
    globalSettings.pricing.plans = origPlans;
    for (let i = db.sweepTransactions.length - 1; i >= 0; i--) {
      if ([roundTrip, cancelled].includes(db.sweepTransactions[i] as never)) db.sweepTransactions.splice(i, 1);
    }
  });

  it('books deployment, free principal credit, and shared interest for a `returned` sweep', async () => {
    const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;
    const mine = body.items.filter(i => i.refs?.sweepId === roundTrip.id);

    const deploy = mine.find(i => i.type === 'sweep_deploy');
    const settle = mine.find(i => i.type === 'sweep_settlement');
    const payout = mine.find(i => i.type === 'sweep_interest');

    expect(deploy).toMatchObject({ direction: 'debit', gross: principal, fees: 0 });
    // Principal is never shared — the settlement credit carries no fee.
    expect(settle).toMatchObject({ direction: 'credit', gross: principal, fees: 0 });
    expect(settle!.net).toBe(principal);
    // The interest line carries SweepPro's share of the interest earned.
    expect(payout).toMatchObject({ direction: 'credit', gross: interest });
    expect(payout!.fees).toBe(r2(interest * sharePct / 100));

    // The summary agrees with the legs it was built from.
    expect(body.summary.credits).toBe(r2(principal + interest));
    expect(body.summary.debits).toBe(principal);
    expect(body.summary.fees).toBe(r2(interest * sharePct / 100));
  });

  it('never books a cancelled sweep as money moved', async () => {
    const res = await request(app).get(`/api/settlements/daily?date=${date}&limit=2000`).set(auth());
    expect(res.status).toBe(200);
    const body = res.body as DailySettlementReport;
    expect(body.items.filter(i => i.refs?.sweepId === cancelled.id)).toHaveLength(0);
  });
});
