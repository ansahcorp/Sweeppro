// ── Daily + ranged settlements (Stripe-style: aggregate + line items) ────────
//
// A settlement day groups every money event that cleared for a user on that
// UTC date:
//   • sweeps     — sweeps deployed out that day (debit) and principal returned
//                  the same day (credit — principal is never shared under
//                  revenue-share pricing), plus interest payouts carrying
//                  SweepPro's share of the interest earned. A
//                  sweep that returns the same day reports BOTH legs; nothing
//                  disappears from a past day when the status later moves on.
//   • wallet txs — ledger operations across all settlement wallets.
//   • repo trades— trades maturing that day (principal + interest back; when
//                  auto-rolled, principal + interest credited and redeployed as
//                  a fresh trade) and fresh deployments opening that day.
//
// Every item is translated to the USD base with the platform FX mids
// (fxMid — same source as /api/fx). For USD items the translation effect is
// exactly 0, so `net = gross − fees + fx` holds item-by-item and in the
// aggregate summary. The builder is READ-ONLY: it views planned/executed
// settlement records for the day and never mutates stores.
//
// Two published views:
//   • dailySettlements  — one UTC day: full-day summary + paginated items
//                         (cursor pagination; a heavy day no longer truncates,
//                         it pages — `nextCursor` when more items remain).
//   • dailySettlementRange — a week/month: per-day rollup summaries (items
//                         omitted) + range totals, one entry per day inclusive,
//                         for charting.

import { db, sharePctForSweep } from './store.js';
import { planForUser } from './planFeatures.js';
import { repoTrades } from './repoBroker.js';
import { fxMid, fxStatus } from './fx.js';
import type {
  DailySettlementReport, DailySettlementSummary, SettlementLineItem,
  SettlementRangeDay, SettlementRangeReport, SweepStatus,
} from '@sweeppro/shared';

/** Default page size for the daily line-item list (query `limit` overrides). */
export const ITEM_CAP = 500;
/** Hard cap on `limit` (and the range length) so a request can never explode. */
export const MAX_PAGE_ITEMS = 2000;
export const MAX_RANGE_DAYS = 120;

const r2 = (n: number): number => Math.round(n * 100) / 100;
const fin = (n: number, fallback = 0): number => (Number.isFinite(n) ? n : fallback);
/** SweepPro's revenue share on a sweep's interest: the share % locked onto
 *  the transaction at placement, with a band-table fallback for legacy rows
 *  that predate the sharePct column. `planId` selects the plan's band table
 *  for that fallback (all sweeps in a report belong to one user/plan). */
const sweepSharePct = (s: { amount: number; sharePct?: number }, planId?: string): number =>
  s.sharePct ?? sharePctForSweep(s.amount, planId);
/** Repo trades placed by sweep rules carry sharePct; manual repo orders do
 *  not — the repo-trading product bears no sweep revenue share. */
const repoSharePct = (tr: { sharePct?: number }): number => tr.sharePct ?? 0;

interface ItemDraft {
  id: string;
  source: SettlementLineItem['source'];
  type: string;
  description: string;
  direction: 'credit' | 'debit';
  gross: number;
  fees: number;
  currency: string;
  at: string;
  refs?: SettlementLineItem['refs'];
}

/** Draft translation — item invariants hold exactly: net = gross − fees,
 *  netUsd = net × fxRate (8dp published mid), fxImpact = netUsd − net. */
function translated(d: ItemDraft): SettlementLineItem {
  const currency = d.currency || 'USD';
  // Publish the mid at 8dp and translate with THAT value, so the report is
  // self-consistent: netUsd = net × fxRate holds exactly (verified by tests).
  const fxRate = Math.round(fin(fxMid(currency, 'USD'), 1) * 1e8) / 1e8;
  const gross = r2(fin(Math.abs(d.gross)));
  const fees = r2(fin(Math.abs(d.fees)));
  const net = r2(gross - fees);
  const netUsd = r2(net * fxRate);
  return {
    id: d.id,
    source: d.source,
    type: d.type,
    description: d.description,
    direction: d.direction,
    gross,
    fees,
    net,
    currency,
    fxRate,
    netUsd,
    fxImpact: r2(netUsd - net),
    at: d.at,
    refs: d.refs,
  };
}

/** Aggregate a day's drafts into a summary — always over the FULL set, so the
 *  summary is independent of the line-item pagination window. */
function summarize(drafts: ItemDraft[]): DailySettlementSummary {
  const items = drafts.map(translated);
  const sum = (pick: (i: SettlementLineItem) => number) => r2(items.reduce((a, i) => a + fin(pick(i)), 0));
  const grossUsd = sum(i => i.gross * i.fxRate);
  const feesUsd = sum(i => i.fees * i.fxRate);
  const fxUsd = sum(i => i.fxImpact);
  const sources: SettlementLineItem['source'][] = ['sweep', 'wallet', 'repo'];
  return {
    gross: grossUsd,
    fees: feesUsd,
    fx: fxUsd,
    net: r2(grossUsd - feesUsd + fxUsd),
    credits: sum(i => (i.direction === 'credit' ? i.gross * i.fxRate : 0)),
    debits: sum(i => (i.direction === 'debit' ? i.gross * i.fxRate : 0)),
    itemCounts: {
      sweep: items.filter(i => i.source === 'sweep').length,
      wallet: items.filter(i => i.source === 'wallet').length,
      repo: items.filter(i => i.source === 'repo').length,
      total: items.length,
    },
    // Stacked-bar feed: USD-normalized gross per source.
    bySource: Object.fromEntries(sources.map((s) => [s, sum(i => (i.source === s ? i.gross * i.fxRate : 0))])) as
      { sweep: number; wallet: number; repo: number },
  };
}

/** Sweep states meaning the principal actually left the operating account.
 *  `pending` was never deployed and `cancelled` was stopped first; `failed` is
 *  ambiguous (it can follow a deploy or a pre-deploy cancel), so it is not
 *  booked as a deployment. Keeping `returned`/`earned` here is what makes a
 *  same-day round trip show BOTH legs instead of losing its debit as soon as
 *  the status moves on. */
const DEPLOYED: ReadonlySet<SweepStatus> = new Set<SweepStatus>(['swept_out', 'returned', 'earned']);

/** Sweep states meaning the principal is back in the account. The return job
 *  (jobs.runInterestCredit) writes `returned`; `earned` is the legacy spelling
 *  of the same terminal outcome, so historic rows still settle instead of
 *  silently dropping their principal, interest and plan fee. */
export const SETTLED_SWEEP_STATUSES: ReadonlySet<SweepStatus> = new Set<SweepStatus>(['returned', 'earned']);

/** Every money event of `date` (UTC) for the user across the three sources. */
function collectDrafts(userId: string, date: string, planId?: string): ItemDraft[] {
  const drafts: ItemDraft[] = [];

  // ── Sweeps ──────────────────────────────────────────────────────────────────
  const sweeps = db.sweepTransactions.filter(t => t.userId === userId);
  const accountCurrency = (accountId: string): string =>
    db.bankAccounts.find(a => a.id === accountId)?.currency || 'USD';
  for (const s of sweeps) {
    const ccy = accountCurrency(s.accountId);
    // Deployment: settlement debit when the sweep leaves the operating account.
    if (s.sweptOutAt.slice(0, 10) === date && DEPLOYED.has(s.status)) {
      drafts.push({
        id: `st-${s.id}-out`, source: 'sweep', type: 'sweep_deploy',
        description: `Sweep deployed — ${db.portfolios.find(p => p.id === s.portfolioId)?.name ?? s.portfolioId}`,
        direction: 'debit', gross: s.amount, fees: 0,
        currency: ccy, at: s.sweptOutAt, refs: { sweepId: s.id, accountId: s.accountId, portfolioId: s.portfolioId },
      });
    }
    // Principal returned that day: settlement credit. Under revenue-share
    // pricing the principal is never charged — only interest is shared.
    if (s.returnedAt?.slice(0, 10) === date && SETTLED_SWEEP_STATUSES.has(s.status)) {
      drafts.push({
        id: `st-${s.id}-in`, source: 'sweep', type: 'sweep_settlement',
        description: 'Sweep principal settled back',
        direction: 'credit', gross: s.amount, fees: 0,
        currency: ccy, at: s.returnedAt, refs: { sweepId: s.id, accountId: s.accountId, portfolioId: s.portfolioId },
      });
    }
    // Interest payout that day — SweepPro's share of the interest earned is
    // the only fee on a sweep.
    if (s.returnedAt?.slice(0, 10) === date && SETTLED_SWEEP_STATUSES.has(s.status) && s.interestAmount !== 0) {
      drafts.push({
        id: `st-${s.id}-int`, source: 'sweep', type: 'sweep_interest',
        description: 'Sweep interest credited',
        direction: 'credit', gross: s.interestAmount, fees: r2(s.interestAmount * sweepSharePct(s, planId) / 100),
        currency: ccy, at: s.returnedAt, refs: { sweepId: s.id, accountId: s.accountId },
      });
    }
  }

  // ── Wallet ledger ───────────────────────────────────────────────────────────
  // Mirror types (sweep_*/repo_*/income_in) duplicate movements already reported
  // by the native sweep and repo sources above — skip them here or every sweep
  // and repo event would be counted twice. send/receive cover partner transfers
  // (MyStocks, BNY) which have no native settlement source, so they DO count.
  const MIRROR_TYPES = new Set(['sweep_out', 'sweep_in', 'repo_out', 'repo_in', 'income_in']);
  const DEBIT_TYPES = new Set(['send', 'escrow_lock', 'withdraw']);
  for (const t of db.walletTransactions) {
    if (MIRROR_TYPES.has(t.type)) continue;
    if (t.userId !== userId || t.createdAt.slice(0, 10) !== date) continue;
    drafts.push({
      id: `st-${t.id}`, source: 'wallet', type: `wallet_${t.type}`,
      description: t.counterparty ? `${t.type.replace('_', ' ')} — ${t.counterparty}` : `${t.type.replace('_', ' ')}${t.memo ? ` — ${t.memo}` : ''}`,
      direction: DEBIT_TYPES.has(t.type) ? 'debit' : 'credit',
      gross: t.amount, fees: 0,
      currency: t.currency, at: t.createdAt, refs: { walletTransactionId: t.id },
    });
  }

  // ── Repo trades ─────────────────────────────────────────────────────────────
  const mine = repoTrades.filter(t => t.userId === userId);
  for (const tr of mine) {
    // Maturing that day: principal (plus interest when the position rolled —
    // the interest never touched a wallet, it was redeployed with principal).
    if (tr.maturityDate === date && tr.status === 'matured') {
      const rolled = !!tr.rolledIntoTradeId;
      drafts.push({
        id: `st-${tr.id}-mature`, source: 'repo', type: rolled ? 'repo_settlement_rolled' : 'repo_principal_return',
        description: `Repo ${tr.providerId} matured @ ${tr.ratePct}%${rolled ? ' — auto-rolled' : ''}`,
        // Rolled positions redeploy principal + interest together — the share
        // still applies to the interest portion of that gross.
        direction: 'credit', gross: rolled ? tr.amount + tr.interestAmount : tr.amount,
        fees: rolled ? r2(tr.interestAmount * repoSharePct(tr) / 100) : 0,
        currency: tr.currency, at: `${date}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
      });
      if (!rolled && tr.interestAmount !== 0) {
        drafts.push({
          id: `st-${tr.id}-int`, source: 'repo', type: 'repo_interest',
          description: `Repo interest credited @ ${tr.ratePct}%`,
          direction: 'credit', gross: tr.interestAmount, fees: r2(tr.interestAmount * repoSharePct(tr) / 100),
          currency: tr.currency, at: `${date}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
        });
      }
      // Follow-on: the rolled principal leaves the position as a new deployment.
      const successor = rolled ? repoTrades.find(x => x.id === tr.rolledIntoTradeId) : undefined;
      if (successor) {
        drafts.push({
          id: `st-${successor.id}-roll`, source: 'repo', type: 'repo_rollover_deploy',
          description: `Auto-rollover redeployed @ ${successor.ratePct}% (matures ${successor.maturityDate})`,
          direction: 'debit', gross: successor.amount, fees: 0,
          currency: successor.currency, at: `${date}T00:00:00.000Z`, refs: { repoTradeId: successor.id },
        });
      }
    }
    // Fresh (non-roll) deployment opening that day.
    if (tr.openDate === date && !tr.previousTradeId && tr.status === 'open') {
      drafts.push({
        id: `st-${tr.id}-open`, source: 'repo', type: 'repo_deploy',
        description: `Repo deployed @ ${tr.ratePct}% (matures ${tr.maturityDate})`,
        direction: 'debit', gross: tr.amount, fees: 0,
        currency: tr.currency, at: `${date}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
      });
    }
  }
  return drafts;
}

/** Stable, collision-free ordering key for a draft (cursor material). */
const sortKeyOf = (d: ItemDraft): string => `${d.at}|${d.id}`;

export interface SettlementPagination {
  /** Page size (pre-validated by the route: integer, 1..MAX_PAGE_ITEMS). */
  limit: number;
  /** Opaque cursor from the previous page's `nextCursor` (last item's sort key). */
  cursor?: string;
}

export async function dailySettlements(
  userId: string,
  dateParam?: string,
  pagination?: SettlementPagination,
): Promise<DailySettlementReport> {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam ?? '')
    ? (dateParam as string)
    : new Date().toISOString().slice(0, 10);
  const limit = pagination?.limit ?? ITEM_CAP;
  const planId = (await planForUser(userId)).id;

  const drafts = collectDrafts(userId, date, planId);
  // Newest first, with a deterministic tiebreak (same-moment events order by
  // item id) so cursor paging is stable across re-requests.
  const sorted = drafts.sort((a, b) => sortKeyOf(b).localeCompare(sortKeyOf(a)));
  const itemTotal = sorted.length;

  // Cursor resume: skip everything strictly newer than the last item the
  // client has (descending sort). Position-based, so an item deleted between
  // pages can never duplicate entries; pages after a mutation may repeat/
  // require re-fetch — the same trade Stripes-style cursors make.
  let start = 0;
  if (pagination?.cursor) {
    const cursorKey = pagination.cursor;
    for (const [i, d] of sorted.entries()) {
      // Strictly older than the cursor → first item the client has not seen
      // (the cursor item itself was the previous page's last, never re-send).
      if (sortKeyOf(d).localeCompare(cursorKey) < 0) { start = i; break; }
      if (i === sorted.length - 1) start = sorted.length; // cursor beyond the day → empty page
    }
  }

  const page = sorted.slice(start, start + limit);
  const nextCursor = page.length && start + limit < itemTotal ? sortKeyOf(page[page.length - 1]) : undefined;
  const items = page.map(translated);
  const summary = summarize(sorted);

  const fx = fxStatus();
  return {
    date,
    generatedAt: new Date().toISOString(),
    baseCurrency: 'USD',
    summary,
    items,
    itemCap: limit,
    itemTotal,
    nextCursor,
    fx: { source: fx.source, fetchedAt: fx.fetchedAt, provider: fx.provider.name },
  };
}

/** Zeroed summary for an empty settlement day (kept so charts always align). */
function emptySummary(): DailySettlementSummary {
  return { gross: 0, fees: 0, fx: 0, net: 0, credits: 0, debits: 0, itemCounts: { sweep: 0, wallet: 0, repo: 0, total: 0 } };
}

/** Zeroed summary including the stacked-bar feed (extra fields are additive,
 *  but constructors must stay complete — the aggregate walks summaries). */
function emptySummaryFull(): DailySettlementSummary {
  return { ...emptySummary(), bySource: { sweep: 0, wallet: 0, repo: 0 } };
}

function addSummaries(a: DailySettlementSummary, b: DailySettlementSummary): DailySettlementSummary {
  const bySource = {} as { sweep: number; wallet: number; repo: number };
  for (const s of ['sweep', 'wallet', 'repo'] as const) {
    bySource[s] = r2((a.bySource?.[s] ?? 0) + (b.bySource?.[s] ?? 0));
  }
  return {
    gross: r2(a.gross + b.gross),
    fees: r2(a.fees + b.fees),
    fx: r2(a.fx + b.fx),
    net: r2(a.net + b.net),
    credits: r2(a.credits + b.credits),
    debits: r2(a.debits + b.debits),
    itemCounts: {
      sweep: a.itemCounts.sweep + b.itemCounts.sweep,
      wallet: a.itemCounts.wallet + b.itemCounts.wallet,
      repo: a.itemCounts.repo + b.itemCounts.repo,
      total: a.itemCounts.total + b.itemCounts.total,
    },
    bySource,
  };
}

// ─── Projected settlements (forward-looking maturity forecasts) ─────────────
//
// Day summaries can also come from positions that have NOT cleared yet:
//   • swept_out sweeps — expected to return principal + interest on
//     sweptOutAt + portfolio.liquidityDays (the same maturity clock the
//     interest-credit job uses, jobs.runInterestCredit);
//   • open repo trades — principal + interest at maturityDate; auto-rollover
//     policy additionally redepoloys principal + interest that same day
//     (one hop: the successor's own later maturity is not speculated).
//
// Expected dates at or before the range's `to` are skipped: those dates are
// inside cleared history (or will clear naturally — the daily builder treats
// them as real settlements once the engine flips status).
/** Projected settlement drafts keyed by expected UTC settlement date
 *  (dates strictly after `afterDate`, ascending). */
function collectProjectedDrafts(userId: string, afterDate: string, planId?: string): Map<string, ItemDraft[]> {
  const byDate = new Map<string, ItemDraft[]>();
  const add = (date: string, d: ItemDraft): void => {
    if (date <= afterDate) return;
    (byDate.get(date) ?? byDate.set(date, []).get(date)!).push(d);
  };

  // ── Sweeps still out in the market ─────────────────────────────────────
  const accountCurrency = (accountId: string): string =>
    db.bankAccounts.find(a => a.id === accountId)?.currency || 'USD';
  for (const s of db.sweepTransactions) {
    if (s.userId !== userId || s.status !== 'swept_out') continue;
    const liqDays = db.portfolios.find(p => p.id === s.portfolioId)?.liquidityDays ?? 1;
    const ms = new Date(s.sweptOutAt).getTime() + Math.max(1, liqDays) * 86_400_000;
    if (!Number.isFinite(ms)) continue;
    const date = new Date(ms).toISOString().slice(0, 10);
    const ccy = accountCurrency(s.accountId);
    add(date, {
      id: `st-${s.id}-out-proj`, source: 'sweep', type: 'sweep_settlement',
      description: 'Sweep principal expected back',
      direction: 'credit', gross: s.amount, fees: 0,
      currency: ccy, at: `${date}T00:00:00.000Z`, refs: { sweepId: s.id, accountId: s.accountId, portfolioId: s.portfolioId },
    });
    if (s.interestAmount !== 0) {
      add(date, {
        id: `st-${s.id}-int-proj`, source: 'sweep', type: 'sweep_interest',
        description: 'Sweep interest expected',
        direction: 'credit', gross: s.interestAmount, fees: r2(s.interestAmount * sweepSharePct(s, planId) / 100),
        currency: ccy, at: `${date}T00:00:00.000Z`, refs: { sweepId: s.id, accountId: s.accountId },
      });
    }
  }

  // ── Open repo trades still to mature ─────────────────────────────────
  for (const tr of repoTrades) {
    if (tr.userId !== userId || tr.status !== 'open') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tr.maturityDate)) continue;
    const rolled = !!tr.autoRollover;
    add(tr.maturityDate, {
      id: `st-${tr.id}-mature-proj`, source: 'repo', type: rolled ? 'repo_settlement_rolled' : 'repo_principal_return',
      description: `Repo ${tr.providerId} matures @ ${tr.ratePct}%${rolled ? ' — auto-rollover' : ''}`,
      direction: 'credit', gross: rolled ? tr.amount + tr.interestAmount : tr.amount,
      fees: rolled ? r2(tr.interestAmount * repoSharePct(tr) / 100) : 0,
      currency: tr.currency, at: `${tr.maturityDate}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
    });
    if (!rolled && tr.interestAmount !== 0) {
      add(tr.maturityDate, {
        id: `st-${tr.id}-int-proj`, source: 'repo', type: 'repo_interest',
        description: `Repo interest expected @ ${tr.ratePct}%`,
        direction: 'credit', gross: tr.interestAmount, fees: r2(tr.interestAmount * repoSharePct(tr) / 100),
        currency: tr.currency, at: `${tr.maturityDate}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
      });
    }
    if (rolled) {
      add(tr.maturityDate, {
        id: `st-${tr.id}-roll-proj`, source: 'repo', type: 'repo_rollover_deploy',
        description: `Auto-rollover expected redeploy @ ${tr.ratePct}%`,
        direction: 'debit', gross: tr.amount + tr.interestAmount, fees: 0,
        currency: tr.currency, at: `${tr.maturityDate}T00:00:00.000Z`, refs: { repoTradeId: tr.id },
      });
    }
  }

  return byDate;
}

/** Per-day settlement rollups over an inclusive UTC date range (chart feed).
 *  Requires both params as YYYY-MM-DD and from <= to; the range is capped at
 *  MAX_RANGE_DAYS days by the calling route (404-class validation there).
 *
 *  With `projectDays` (default on), pending sweeps and open repo trades whose
 *  expected settlement falls after `to` are appended as `projected: true` days
 *  — forward-looking forecasts, never mixed into `totals`. */
export async function dailySettlementRange(
  userId: string,
  fromParam: string,
  toParam: string,
  opts?: { projectDays?: boolean },
): Promise<SettlementRangeReport> {
  const from = (fromParam as string).slice(0, 10);
  const to = (toParam as string).slice(0, 10);
  const projectDays = opts?.projectDays !== false;
  const planId = (await planForUser(userId)).id;

  const days: SettlementRangeDay[] = [];
  // Iterate UTC days inclusive; rebuild each day from scratch (cheap — the
  // collector is three filtered scans over in-memory stores).
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  let totals = emptySummaryFull();
  for (let ms = fromMs; ms <= toMs; ms += 86_400_000) {
    const date = new Date(ms).toISOString().slice(0, 10);
    // DST-free zone: UTC calendar days step by exactly 86,400,000 ms.
    const daySummary = summarize(collectDrafts(userId, date, planId));
    days.push({ date, summary: daySummary });
    totals = addSummaries(totals, daySummary);
  }

  // Forward-looking: pending sweeps + open repo maturities after `to`.
  let projectedTotals: DailySettlementSummary | undefined;
  if (projectDays) {
    for (const [date, drafts] of [...collectProjectedDrafts(userId, to, planId).entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const summary = summarize(drafts);
      days.push({ date, summary, projected: true });
      projectedTotals = addSummaries(projectedTotals ?? emptySummaryFull(), summary);
    }
  }

  const fx = fxStatus();
  return {
    from,
    to,
    generatedAt: new Date().toISOString(),
    baseCurrency: 'USD',
    days,
    totals,
    ...(projectedTotals ? { projectedTotals } : {}),
    maxDays: MAX_RANGE_DAYS,
    fx: { source: fx.source, fetchedAt: fx.fetchedAt, provider: fx.provider.name },
  };
}

// ─── Line-item CSV download (GET /api/settlements/daily.csv) ───────────────
// Deprecated shape guard: this is a dataset download, so rows run oldest →
// newest (chronological), unlike the paginated daily JSON which reads
// newest-first. Same FX/fee invariants — every row is `translated()` output.

const csvCell = (v: string | number): string => {
  const s = String(v);
  // RFC 4180: quote cells containing delimiters, quotes or newlines.
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** RFC 4180 CSV of every settlement line item on `date` (whole day, no caps
 *  worth respecting: dataset downloads page nothing). */
export async function dailySettlementCsv(userId: string, dateParam?: string): Promise<string> {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam ?? '')
    ? (dateParam as string)
    : new Date().toISOString().slice(0, 10);
  const planId = (await planForUser(userId)).id;
  const drafts = collectDrafts(userId, date, planId)
    .sort((a, b) => sortKeyOf(a).localeCompare(sortKeyOf(b))); // oldest → newest
  const rows: string[] = [
    'date,at,source,type,description,direction,currency,gross,fees,net,fx_rate,net_usd',
  ];
  for (const d of drafts) {
    const i = translated(d);
    rows.push([
      date,
      i.at,
      i.source,
      i.type,
      i.description,
      i.direction,
      i.currency,
      i.gross.toFixed(2),
      i.fees.toFixed(2),
      i.net.toFixed(2),
      i.fxRate.toFixed(8),
      i.netUsd.toFixed(2),
    ].map(csvCell).join(','));
  }
  // Terminal newline keeps the last record valid per RFC 4180.
  return `${rows.join('\n')}\n`;
}
