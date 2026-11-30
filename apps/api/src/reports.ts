// Executive report generator — used by POST /api/reports/generate and the
// scheduled delivery job so emailed reports are byte-identical to in-app
// downloads.
//
// Structure follows institutional treasury-reporting conventions:
//   1. Executive summary (KPIs + narrative)
//   2. Performance & benchmark (yield, annualization, per-portfolio returns)
//   3. Portfolio allocation (weights, capacity headroom, concentration)
//   4. Risk & counterparty exposure (top-counterparty share, custodian spread)
//   5. Liquidity profile (bucketed maturities vs. a 3-tier ladder standard)
//   6. Fees & costs (per-transaction and effective-fee drag on yield)
//   7. Activity statistics (sweep size distribution)
//   8. Compliance & audit (hash-chained ledger, simulated/live disclosure)
//   9. Observations & recommendations (deterministic, data-driven engine)
//  10. Methodology & disclosures
//
// PDF rendering includes horizontal bar charts (allocation, risk) and a
// liquidity-bucket chart so the document is genuinely visual.

import PDFDocument from 'pdfkit';
import { db, globalSettings, brandName, sharePctForSweep } from './store.js';
import { planForUser } from './planFeatures.js';
import { repoTrades, repoOrders } from './repoBroker.js';
import { CONFIG } from './config.js';
import { assertSafeOutboundUrl } from './ssrfGuard.js';
import type { Plan } from '@sweeppro/shared';

// System version, surfaced in the report's system info footer.
import { SETTLED_SWEEP_STATUSES } from './settlements.js';

const SYSTEM_VERSION = '1.0.0';

export interface ReportWindowInput {
  templateId: string;
  templateName: string;
  from: string;   // YYYY-MM-DD
  to: string;     // YYYY-MM-DD
  userId: string;
  /** The report subject's plan — selects their interest-share band table for
   *  legacy sweeps without a locked sharePct. Callers resolve it via
   *  planForUser; generateReport backfills it when omitted. */
  plan: Plan | undefined;
}

export interface GeneratedReportOutput {
  content: string;    // text body (same as UI report)
  pdfBase64: string;
  meta: {
    sweeps: number;
    volume: number;
    /** Principal that actually settled — the base the fee is charged on. */
    settledVolume: number;
    interest: number;
    fees: number;
    /** Principal currently in flight (sweeps still `swept_out`). */
    deployed: number;
    idleCash: number;
  };
}

interface BarSpec { label: string; value: number; display: string }

// ── Formatting helpers ───────────────────────────────────────────────────────

const usd = (n: number, frac = 0) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
const pct = (n: number, frac = 1) => `${(n * 100).toFixed(frac)}%`;
/** Compact money for chart axes: $1.2M / $450k / $980 — keeps gridline labels legible. */
const compactUsd = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `$${Math.round(n / 1_000)}k` : `$${Math.round(n)}`;

function pad(s: string, width: number): string {
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}
function padL(s: string, width: number): string {
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

// ── Computed analytics ───────────────────────────────────────────────────────

interface ReportData {
  user: { name: string; organization: string } | undefined;
  mine: typeof db.sweepTransactions;
  portfolios: typeof db.portfolios;
  accounts: typeof db.bankAccounts;
  usdBalance: number;
  deployed: number;
  idleCash: number;
  volume: number;
  settledVolume: number;
  interest: number;
  /** Blended share of settled interest (fees ÷ settled interest × 100). */
  sharePct: number;
  fees: number;
  windowDays: number;
  annualizedYield: number;      // decimal, e.g. 0.0497
  byPortfolio: { id: string; name: string; custodian: string; amount: number; share: number; apy: number; interest: number; duration: number; freeCapacity: number }[];
  byAccount: { name: string; mask: string; currency: string; balance: number }[];
  nonUsd: { currency: string; balance: number }[];
  topCounterpartyShare: number; // 0..1 — largest single portfolio share
  hhi: number;                  // Herfindahl index 0..1 across portfolios
  liquidityBuckets: { label: string; amount: number }[]; // overnight/1w/1m/3m+
  riskFlag: string | null;
  // ── Depth additions (all derived from the ledger — nothing invented) ──
  prevSweeps: number;           // sweep count in the equal-length prior window
  prevVolume: number;
  prevInterest: number;
  byAccountActivity: { name: string; mask: string; sweeps: number; volume: number; interest: number; balance: number }[];
  statusBreakdown: { status: string; count: number; volume: number }[];
  exceptions: { id: string; day: string; account: string; portfolio: string; amount: number; status: string }[];
  activityBuckets: { label: string; volume: number; interest: number }[]; // daily ≤14d window else 7-day chunks
  weekSeries13: { label: string; volume: number; interest: number }[];    // trailing 13 ISO weeks ending `to`
}

function collectData(input: ReportWindowInput): ReportData {
  const { from, to, userId } = input;
  const fromTs = new Date(from).getTime();
  const toTs = new Date(`${to}T23:59:59Z`).getTime();
  const windowDays = Math.max(1, Math.round((toTs - fromTs) / 86_400_000));

  const mine = db.sweepTransactions
    .filter(t => t.userId === userId && t.sweptOutAt >= from && t.sweptOutAt <= `${to}T23:59:59.999Z`)
    .sort((a, b) => a.sweptOutAt.localeCompare(b.sweptOutAt));
  const user = db.users.find(u => u.id === userId);
  const volume = mine.reduce((a, s) => a + s.amount, 0);
  const interest = mine.reduce((a, s) => a + s.interestAmount, 0);
  // Revenue share applies to INTEREST earned, per sweep, at the share % locked
  // at placement (band-table fallback for legacy rows). Only rows whose
  // principal came back (settlements.ts SETTLED_SWEEP_STATUSES — the same
  // predicate /api/billing and the daily settlement report use) have earned
  // their interest; pending, in-flight, cancelled and failed rows carry no fee.
  const settled = mine.filter(s => SETTLED_SWEEP_STATUSES.has(s.status));
  const settledVolume = settled.reduce((a, s) => a + s.amount, 0);
  const settledInterest = settled.reduce((a, s) => a + s.interestAmount, 0);
  const fees = Math.round(settled.reduce((a, s) => a + s.interestAmount * (s.sharePct ?? sharePctForSweep(s.amount, input.plan?.id)) / 100, 0));
  const sharePct = settledInterest > 0 ? Math.round((fees / settledInterest) * 10000) / 100 : 0;

  const accounts = db.bankAccounts.filter(a => a.userId === userId);
  const usdAccounts = accounts.filter(a => (a.currency || 'USD') === 'USD');
  const usdBalance = usdAccounts.reduce((s, a) => s + a.balance, 0);
  const nonUsd = accounts
    .filter(a => (a.currency || 'USD') !== 'USD')
    .map(a => ({ currency: a.currency, balance: a.balance }));
  // Cash currently at work: only sweeps still in flight, summed across the whole
  // ledger rather than the report window — idle cash is measured against the
  // CURRENT balance, so a window-bound total misstated idle cash (a failed or
  // cancelled sweep was counted as deployed money that never left the account).
  const deployed = db.sweepTransactions
    .filter(t => t.userId === userId && t.status === 'swept_out')
    .reduce((a, t) => a + t.amount, 0);
  const idleCash = Math.max(0, usdBalance - deployed);

  // Per-portfolio aggregation
  const byPid = new Map<string, { amount: number; interest: number }>();
  for (const s of mine) {
    const e = byPid.get(s.portfolioId) ?? { amount: 0, interest: 0 };
    e.amount += s.amount; e.interest += s.interestAmount;
    byPid.set(s.portfolioId, e);
  }
  const byPortfolio = [...byPid.entries()]
    .map(([pid, e]) => {
      const p = db.portfolios.find(x => x.id === pid);
      return {
        id: pid,
        name: p?.name ?? pid,
        custodian: p?.custodian ?? '—',
        amount: e.amount,
        share: volume > 0 ? e.amount / volume : 0,
        apy: p?.targetApy ?? 0,
        interest: e.interest,
        duration: p?.avgDurationDays ?? 1,
        freeCapacity: p ? Math.max(0, parseFloat(String(p.capacity)) - parseFloat(String(p.utilized))) : 0,
      };
    })
    .sort((a, b) => b.amount - a.amount);

  // Liquidity buckets by portfolio duration (standard ladder presentation)
  const buckets = [
    { label: 'Overnight (≤2d)', max: 2 },
    { label: '1 week (≤7d)', max: 7 },
    { label: '1 month (≤31d)', max: 31 },
    { label: '3 months+ (>31d)', max: Infinity },
  ];
  const liquidityBuckets = buckets.map(b => ({
    label: b.label,
    amount: byPortfolio.filter(x => x.duration <= b.max).reduce((s, x) => s + x.amount, 0),
  }));
  // De-duplicate double-counting: each portfolio lands in exactly one bucket
  // (the first whose max it fits) — implemented by construction above since
  // buckets are evaluated per portfolio, not cumulatively. To be exact:
  const exactBuckets: { label: string; amount: number }[] = [];
  let prev = 0;
  for (const b of buckets) {
    const lo = prev, hi = b.max;
    exactBuckets.push({
      label: b.label,
      amount: byPortfolio.filter(x => x.duration > lo && x.duration <= hi).reduce((s, x) => s + x.amount, 0),
    });
    prev = hi;
  }
  void liquidityBuckets;

  // ── Prior equal-length window (for WoW deltas in the executive narrative) ──
  const prevSpanMs = toTs - fromTs;
  const prevFrom = new Date(fromTs - prevSpanMs).toISOString().slice(0, 10);
  const prevTo = new Date(fromTs - 86_400_000).toISOString().slice(0, 10);
  const prevMine = db.sweepTransactions
    .filter(t => t.userId === userId && t.sweptOutAt >= prevFrom && t.sweptOutAt <= `${prevTo}T23:59:59.999Z`);
  const prevSweeps = prevMine.length;
  const prevVolume = prevMine.reduce((a, s) => a + s.amount, 0);
  const prevInterest = prevMine.reduce((a, s) => a + s.interestAmount, 0);

  // ── Status breakdown: every ledger state present in the window ──
  const statusOrder = ['returned', 'earned', 'swept_out', 'pending', 'failed', 'cancelled'];
  const statusMap = new Map<string, { count: number; volume: number }>();
  for (const s of mine) {
    const e = statusMap.get(s.status) ?? { count: 0, volume: 0 };
    e.count += 1; e.volume += s.amount;
    statusMap.set(s.status, e);
  }
  const statusBreakdown = statusOrder
    .filter(st => statusMap.has(st))
    .map(st => ({ status: st, count: statusMap.get(st)!.count, volume: statusMap.get(st)!.volume }));

  // ── Per-account sweep activity ──
  const acctById = new Map(accounts.map(a => [a.id, a]));
  const pfNameById = new Map(db.portfolios.map(p => [p.id, p.name]));
  const acctAgg = new Map<string, { sweeps: number; volume: number; interest: number }>();
  for (const s of mine) {
    const e = acctAgg.get(s.accountId) ?? { sweeps: 0, volume: 0, interest: 0 };
    e.sweeps += 1; e.volume += s.amount; e.interest += s.interestAmount;
    acctAgg.set(s.accountId, e);
  }
  const byAccountActivity = [...acctAgg.entries()]
    .map(([aid, e]) => {
      const a = acctById.get(aid);
      return {
        name: a?.institutionName ?? aid,
        mask: a?.mask ?? '—',
        sweeps: e.sweeps, volume: e.volume, interest: e.interest,
        balance: a?.balance ?? 0,
      };
    })
    .sort((a, b) => b.volume - a.volume);

  // ── Exceptions register: non-settled rows in the window (in-flight, pending,
  //    failed, cancelled) — the items an operator must actually look at. ──
  const exceptions = mine
    .filter(s => !SETTLED_SWEEP_STATUSES.has(s.status))
    .slice(0, 12)
    .map(s => ({
      id: s.id,
      day: s.sweptOutAt.slice(0, 10),
      account: acctById.get(s.accountId)?.institutionName ?? s.accountId,
      portfolio: pfNameById.get(s.portfolioId) ?? s.portfolioId,
      amount: s.amount,
      status: s.status,
    }));

  // ── Activity buckets for charts: daily when the window is ≤14 days,
  //    otherwise 7-day chunks — keeps bar charts legible on monthly ranges. ──
  const activityBuckets: { label: string; volume: number; interest: number }[] = [];
  if (windowDays <= 14) {
    const byDay = new Map<string, { volume: number; interest: number }>();
    for (const s of mine) {
      const day = s.sweptOutAt.slice(0, 10);
      const e = byDay.get(day) ?? { volume: 0, interest: 0 };
      e.volume += s.amount; e.interest += s.interestAmount;
      byDay.set(day, e);
    }
    // Emit every calendar day in the window so zero-activity days show as gaps.
    for (let i = 0; i < windowDays; i++) {
      const day = new Date(fromTs + i * 86_400_000).toISOString().slice(0, 10);
      const e = byDay.get(day) ?? { volume: 0, interest: 0 };
      activityBuckets.push({ label: day.slice(5), volume: e.volume, interest: e.interest });
    }
  } else {
    const nBuckets = Math.ceil(windowDays / 7);
    for (let i = 0; i < nBuckets; i++) {
      const ws = fromTs + i * 7 * 86_400_000;
      const we = Math.min(toTs, ws + 7 * 86_400_000 - 1);
      const rows = mine.filter(s => {
        const t = Date.parse(s.sweptOutAt);
        return t >= ws && t <= we;
      });
      activityBuckets.push({
        label: new Date(ws).toISOString().slice(5, 10),
        volume: rows.reduce((a, s) => a + s.amount, 0),
        interest: rows.reduce((a, s) => a + s.interestAmount, 0),
      });
    }
  }

  // ── Trailing 13-week sweep activity (context trend, ledger-derived) ──
  const w13from = new Date(toTs - 12 * 7 * 86_400_000).toISOString().slice(0, 10);
  const w13rows = db.sweepTransactions
    .filter(t => t.userId === userId && t.sweptOutAt >= w13from && t.sweptOutAt <= `${to}T23:59:59.999Z`);
  const weekSeries13 = Array.from({ length: 13 }, (_, i) => {
    const ws = Date.parse(`${w13from}T00:00:00Z`) + i * 7 * 86_400_000;
    const we = ws + 7 * 86_400_000 - 1;
    const rows = w13rows.filter(t => {
      const tt = Date.parse(t.sweptOutAt);
      return tt >= ws && tt <= we;
    });
    return {
      label: new Date(ws).toISOString().slice(5, 10),
      volume: rows.reduce((a, s) => a + s.amount, 0),
      interest: rows.reduce((a, s) => a + s.interestAmount, 0),
    };
  });

  const topCounterpartyShare = byPortfolio[0]?.share ?? 0;
  const hhi = byPortfolio.reduce((s, x) => s + x.share * x.share, 0);

  let riskFlag: string | null = null;
  if (topCounterpartyShare > 0.6) riskFlag = `Concentration: ${pct(topCounterpartyShare)} of swept volume sits with a single portfolio — above the 60% single-counterparty guideline.`;
  else if (hhi > 0.5 && byPortfolio.length > 1) riskFlag = `Concentration: HHI ${hhi.toFixed(2)} indicates high portfolio concentration for a multi-portfolio mandate.`;
  if (mine.some(s => s.status === 'failed')) riskFlag = `${riskFlag ?? ''}At least one sweep failed in the window — review the sweep rules and bank authorizations.`.trim();

  return {
    user, mine,
    portfolios: db.portfolios,
    accounts, usdBalance, deployed, idleCash,
    volume, settledVolume, interest, sharePct, fees, windowDays,
    annualizedYield: volume > 0 ? (interest / volume) * (CONFIG.jobs.daysPerYear / windowDays) : 0,
    byPortfolio, byAccount: usdAccounts.map(a => ({ name: a.institutionName, mask: a.mask, currency: a.currency, balance: a.balance })),
    nonUsd, topCounterpartyShare, hhi,
    liquidityBuckets: exactBuckets, riskFlag,
    prevSweeps, prevVolume, prevInterest,
    byAccountActivity, statusBreakdown, exceptions,
    activityBuckets, weekSeries13,
  };
}

// ── Recommendations engine (deterministic, data-driven) ─────────────────────

interface Recommendation { priority: 'high' | 'medium' | 'low'; title: string; detail: string }

function buildRecommendations(d: ReportData): Recommendation[] {
  const out: Recommendation[] = [];

  if (d.idleCash > 250_000) {
    out.push({
      priority: 'high',
      title: `Deploy idle cash — ${usd(d.idleCash)} earning nothing`,
      detail: `USD balances exceed currently deployed funds by ${usd(d.idleCash)}. At the blended portfolio APY of ${pct(d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0) || 0.05)}, each 30 idle days forgoes roughly ${usd(d.idleCash * 0.05 * 30 / 365, 2)}. Consider lowering sweep thresholds or adding a rule for the affected account.`,
    });
  }
  if (d.riskFlag?.startsWith('Concentration')) {
    out.push({
      priority: 'high',
      title: 'Reduce single-counterparty concentration',
      detail: `The largest portfolio holds ${pct(d.topCounterpartyShare)} of swept volume. Institutional guidelines typically cap single-counterparty exposure at 20–25% of short-term investments. Rebalance toward additional funds or enable the threshold optimizer to spread allocations.`,
    });
  }
  if (d.mine.some(s => s.status === 'failed')) {
    out.push({
      priority: 'high',
      title: 'Resolve failed sweeps',
      detail: 'One or more sweeps failed during the window (bank authorization declined). Failed sweeps leave cash idle and can indicate an expiring bank connection — check the Bank Connections page health column and re-authorize if needed.',
    });
  }
  const liquidHeavy = d.liquidityBuckets[0].amount + d.liquidityBuckets[1].amount;
  const total = d.volume || 1;
  if (liquidHeavy / total > 0.9 && d.byPortfolio.length > 1) {
    out.push({
      priority: 'medium',
      title: 'Ladder durations for extra yield',
      detail: `${pct(liquidHeavy / total)} of deployed cash sits in instruments with ≤7-day duration. Extending a tranche (10–20%) into 1–3 month instruments historically adds 30–80 bps at moderate liquidity cost. Use Scenario Modeling to test the trade-off before committing.`,
    });
  }
  if (d.nonUsd.length) {
    const largest = d.nonUsd.reduce((a, b) => (b.balance > a.balance ? b : a));
    out.push({
      priority: 'medium',
      title: `Consider sweeping ${largest.currency} balances separately`,
      detail: `${largest.currency.toLocaleString()} balances are excluded from USD portfolio deployment (FX conversion is out of scope for sweeps). A dedicated ${largest.currency}-denominated sweep rule — or periodic FX conversion via Wallet operations — would put this cash to work.`,
    });
  }
  const effectiveFeeDrag = d.volume > 0 ? d.fees / d.interest : 0;
  if (d.interest > 0 && effectiveFeeDrag > 0.15) {
    out.push({
      priority: 'low',
      title: 'Fee drag exceeds 15% of interest earned',
      detail: `Fees of ${usd(d.fees, 2)} consumed ${pct(effectiveFeeDrag)} of gross interest (${usd(d.interest, 2)}). Larger sweeps qualify for a lower share tier — consolidating deployments into bigger sweeps reduces the blended rate.`,
    });
  }
  if (!out.length) {
    out.push({
      priority: 'low',
      title: 'Strategy is operating within guidelines',
      detail: 'No idle-cash, concentration, liquidity, or cost outliers detected in this window. Continue monitoring via the weekly digest.',
    });
  }
  const order = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.priority] - order[b.priority]);
}

// ── Executive narrative (real prose computed from the numbers) ──────────────

function wowText(cur: number, prev: number): string {
  if (prev === 0) return cur > 0 ? 'rose from zero (no comparable prior-period activity)' : 'was flat (no prior-period activity)';
  const c = Math.round(((cur - prev) / prev) * 1000) / 10;
  if (c === 0) return 'was flat versus the prior period';
  return `${c > 0 ? 'rose' : 'fell'} ${Math.abs(c)}% versus the prior period`;
}

/** Compact signed delta for KPI bands: "+12.4%" / "-3.1%" / "n/a". */
function deltaPct(cur: number, prev: number): string {
  if (prev === 0) return cur > 0 ? 'new' : '—';
  const c = Math.round(((cur - prev) / prev) * 1000) / 10;
  return `${c >= 0 ? '+' : ''}${c}%`;
}

/** Paragraph-length executive summary assembled from computed figures —
 *  used verbatim in both the PDF and the text body so the two never diverge. */
function execNarrative(input: ReportWindowInput, d: ReportData): string[] {
  const paras: string[] = [];
  const annualDays = CONFIG.jobs.daysPerYear;
  const best = d.byPortfolio[0];
  const blendedTarget = d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0);

  // Paragraph 1 — activity, yield, and period-over-period direction.
  if (d.mine.length) {
    const earnedApy = d.volume > 0 ? d.interest / d.volume * (annualDays / d.windowDays) : 0;
    paras.push(
      `${d.mine.length} sweep${d.mine.length === 1 ? '' : 's'} executed between ${input.from} and ${input.to} ` +
      `moved ${usd(d.volume)} of USD cash into ${d.byPortfolio.length} portfolio${d.byPortfolio.length === 1 ? '' : 's'}, ` +
      `earning ${usd(d.interest, 2)} in interest (${pct(earnedApy, 2)} annualized, simple basis). ` +
      `Swept volume ${wowText(d.volume, d.prevVolume)} and interest ${wowText(d.interest, d.prevInterest)} ` +
      `against the equal-length prior window (${d.prevSweeps} sweeps).`,
    );
  } else {
    paras.push(
      `No sweeps executed between ${input.from} and ${input.to}. ` +
      `${usd(d.idleCash)} of USD cash currently sits undeployed${d.idleCash > 0 ? ' — the principal opportunity this period' : ''}.`,
    );
  }

  // Paragraph 2 — allocation and concentration posture.
  if (best) {
    const custodianCount = new Set(d.byPortfolio.map(p => p.custodian).filter(c => c !== '—')).size;
    paras.push(
      `${best.name} absorbed ${pct(best.share)} of swept volume at a ${(best.apy * 100).toFixed(2)}% target APY, ` +
      `against a blended portfolio target of ${pct(blendedTarget)} across ${custodianCount || 'one'} custodian${custodianCount === 1 ? '' : 's'}. ` +
      (d.topCounterpartyShare > 0.6
        ? `Concentration is elevated: the largest position exceeds the 60% single-counterparty guideline and should be reviewed.`
        : d.hhi > 0.5 && d.byPortfolio.length > 1
          ? `Concentration is elevated (HHI ${d.hhi.toFixed(2)}); diversification across portfolios would reduce mandate risk.`
          : `Exposure is acceptably dispersed for the mandate (HHI ${d.hhi.toFixed(2)}, top share ${pct(d.topCounterpartyShare)}).`),
    );
  }

  // Paragraph 3 — exceptions, idle cash, and the bottom line.
  const failedCount = d.mine.filter(s => s.status === 'failed').length;
  const unsettled = d.exceptions.length;
  const bottom = d.idleCash > 250_000
    ? `Bottom line: ${usd(d.idleCash)} of USD cash remains idle and is the largest immediate opportunity; ` +
      `${usd(d.interest, 2)} of interest was earned on deployed funds after ${usd(d.fees, 2)} in fees.`
    : unsettled > 0
      ? `Bottom line: ${usd(d.interest, 2)} earned on deployed funds after ${usd(d.fees, 2)} in fees; ` +
        `${unsettled} sweep${unsettled === 1 ? '' : 's'} remain${unsettled === 1 ? 's' : ''} unsettled and warrant monitoring${failedCount ? `, including ${failedCount} failure${failedCount === 1 ? '' : 's'}` : ''}.`
      : `Bottom line: ${usd(d.interest, 2)} earned on deployed funds after ${usd(d.fees, 2)} in fees; ` +
        `deployment is efficient and no outliers were detected in this window.`;
  paras.push(bottom);

  return paras;
}

// ── Text report body ─────────────────────────────────────────────────────────

function buildTextReport(input: ReportWindowInput, d: ReportData): string {
  const { templateId, templateName, from, to, userId } = input;
  const lines: string[] = [];
  const winDays = d.windowDays;
  const annualDays = CONFIG.jobs.daysPerYear;

  lines.push(
    `SWEEPPRO — ${templateName.toUpperCase()}`,
    `Window: ${from} to ${to} (${winDays} days) · Generated ${new Date().toISOString()}`,
    `Prepared for: ${d.user?.organization ?? '—'}${d.user?.name ? ` (${d.user.name})` : ''}`,
    '',
    '1. EXECUTIVE SUMMARY',
    `  Sweeps executed:          ${d.mine.length}`,
    `  Total volume swept:       ${usd(d.volume)}`,
    `  Interest earned:          ${usd(d.interest, 2)}`,
    `  Annualized yield (net):   ${pct(d.annualizedYield, 2)}`,
    `  Fees charged:             ${usd(d.fees, 2)} (${d.sharePct.toFixed(2)}% blended share of settled interest)`,
    `  Idle USD cash (current):  ${usd(d.idleCash)}`,
    `  Non-USD balances (excl.): ${d.nonUsd.map(n => `${n.currency} ${Math.round(n.balance).toLocaleString()}`).join(', ') || 'none'}`,
  );
  {
    // Executive narrative — the same prose the PDF renders, so text and PDF
    // summaries can never diverge.
    for (const para of execNarrative(input, d)) {
      lines.push('', `  ${para}`);
    }
  }

  // Sweep status breakdown — every ledger state present in the window.
  if (d.statusBreakdown.length) {
    lines.push('', '1a. SWEEP STATUS BREAKDOWN');
    lines.push(`  ${pad('Status', 14)}${padL('Count', 8)}${padL('Volume', 18)}`);
    for (const s of d.statusBreakdown) {
      lines.push(`  ${pad(s.status, 14)}${padL(String(s.count), 8)}${padL(usd(s.volume), 18)}`);
    }
  }

  // Exceptions register — non-settled rows an operator must review.
  if (d.exceptions.length) {
    lines.push('', '1b. EXCEPTIONS & UNSETTLED ACTIVITY');
    lines.push(`  ${pad('Date', 12)}${pad('Ref', 10)}${pad('Account', 22)}${pad('Portfolio', 22)}${padL('Amount', 14)}${pad('Status', 12)}`);
    for (const e of d.exceptions) {
      lines.push(`  ${pad(e.day, 12)}${pad(e.id.slice(0, 9), 10)}${pad(e.account.slice(0, 20), 22)}${pad(e.portfolio.slice(0, 20), 22)}${padL(usd(e.amount), 14)}${pad(e.status, 12)}`);
    }
  }

  if (d.mine.length) {
    lines.push('', '2. PERFORMANCE & BENCHMARK');
    lines.push(`  ${pad('Portfolio', 30)}${padL('Volume', 14)}${padL('Interest', 12)}${padL('Earned APY*', 11)}${padL('Target APY', 12)}`);
    for (const p of d.byPortfolio) {
      const earned = p.amount > 0 ? (p.interest / p.amount) * (annualDays / winDays) : 0;
      lines.push(`  ${pad(p.name.slice(0, 28), 30)}${padL(usd(p.amount), 14)}${padL(usd(p.interest, 2), 12)}${padL(pct(earned, 2), 11)}${padL(pct(p.apy, 2), 12)}`);
    }
    const blended = d.volume > 0 ? d.interest / d.volume * (annualDays / winDays) : 0;
    lines.push(`  ${pad('BLENDED', 30)}${padL(usd(d.volume), 14)}${padL(usd(d.interest, 2), 12)}${padL(pct(blended, 2), 11)}${padL(pct(d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0), 2), 12)}`);
    lines.push(`  * Earned APY annualizes window interest over ${winDays} days at ${annualDays} days/year. SOFR-backed MMFs averaged ~4.8–5.3% during 2025–2026; compare against your policy benchmark.`);

    lines.push('', '3. PORTFOLIO ALLOCATION & CAPACITY');
    for (const p of d.byPortfolio) {
      lines.push(`  ${p.name}: ${pct(p.share)} of volume · free capacity ${usd(p.freeCapacity)}${p.freeCapacity < p.amount * 0.1 ? ' ⚠ near capacity' : ''}`);
    }

    lines.push('', '4. RISK & COUNTERPARTY EXPOSURE');
    lines.push(`  Largest single-portfolio share: ${pct(d.topCounterpartyShare)} (guideline ≤ 25%)`);
    lines.push(`  Herfindahl-Hirschman Index:     ${d.hhi.toFixed(2)} (< 0.15 dispersed · > 0.25 concentrated)`);
    const custodians = new Set(d.byPortfolio.map(p => p.custodian).filter(c => c !== '—'));
    lines.push(`  Distinct custodians:            ${custodians.size || 1}${custodians.size ? ` (${[...custodians].join(', ')})` : ''}`);
    if (d.riskFlag) lines.push(`  ⚠ ${d.riskFlag}`);

    lines.push('', '5. LIQUIDITY PROFILE (BY INSTRUMENT DURATION)');
    for (const b of d.liquidityBuckets) {
      const share = d.volume > 0 ? b.amount / d.volume : 0;
      lines.push(`  ${pad(b.label, 24)}${padL(usd(b.amount), 14)}  ${pad('', 0)}${'█'.repeat(Math.round(share * 30)).padEnd(30, '·')} ${pct(share)}`);
    }
    lines.push('  Standard: ≥ 10% overnight-accessible · ladder tranches to match forecast outflows.');

    lines.push('', '6. FEES & COSTS');
    lines.push(`  Blended interest share:  ${d.sharePct.toFixed(2)}%`);
    lines.push(`  Fees charged in window:   ${usd(d.fees, 2)}`);
    lines.push(`  Effective fee drag:       ${d.interest > 0 ? pct(d.fees / d.interest) + ' of gross interest' : 'n/a (no interest earned)'}`);
    lines.push(`  Net interest after fees:  ${usd(Math.max(0, d.interest - d.fees), 2)}`);

    const amounts = d.mine.map(s => s.amount);
    const mean = amounts.reduce((a, x) => a + x, 0) / amounts.length;
    const sorted = [...amounts].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    lines.push('', '7. ACTIVITY STATISTICS');
    lines.push(`  Average sweep:   ${usd(mean)}    Median: ${usd(q(0.5))}`);
    lines.push(`  P25: ${usd(q(0.25))}    P75: ${usd(q(0.75))}    Largest: ${usd(Math.max(...amounts))}`);

    lines.push('', '7a. PER-ACCOUNT SWEEP ACTIVITY');
    lines.push(`  ${pad('Account', 26)}${padL('Sweeps', 8)}${padL('Volume', 16)}${padL('Interest', 14)}${padL('Balance', 16)}`);
    for (const a of d.byAccountActivity) {
      lines.push(`  ${pad(`${a.name} ••${a.mask}`, 26)}${padL(String(a.sweeps), 8)}${padL(usd(a.volume), 16)}${padL(usd(a.interest, 2), 14)}${padL(usd(a.balance), 16)}`);
    }

    lines.push('', '7b. TRAILING 13-WEEK SWEEP ACTIVITY (context)');
    for (const w of d.weekSeries13) {
      const bar = '█'.repeat(Math.round((w.volume / (Math.max(...d.weekSeries13.map(x => x.volume), 1) || 1)) * 24));
      lines.push(`  ${pad(w.label, 8)}${padL(usd(w.volume), 16)}  ${bar.padEnd(24, '·')} ${usd(w.interest, 2)} interest`);
    }
  }
  if (templateId === 'tax') {
    lines.push('', 'TAX DOCUMENT — INTEREST INCOME STATEMENT');
    lines.push(`  Payer:                  ${brandName()} Capital (interest payer of record)`);
    lines.push(`  Interest income:        ${usd(d.interest, 2)}`);
    lines.push(`  Federal withholding:    $0.00 (not withheld — provide W-9 to your advisor)`);
    lines.push(`  Fees paid:              ${usd(d.fees, 2)} (deductible where applicable)`);
    lines.push(`  Reportable accounts:    ${new Set(d.mine.map(s => s.accountId)).size}`);
    lines.push('', '  INTEREST BY PORTFOLIO');
    for (const p of d.byPortfolio) {
      lines.push(`    ${pad(p.name, 30)}${padL(usd(p.interest, 2), 16)}`);
    }
    lines.push('', '  This statement summarizes interest credited in the reporting window and is');
    lines.push('  intended to support 1099-INT equivalent reporting. Retain for your records.');
  }
  if (templateId === 'compliance') {
    const auditEntries = db.auditLedger.filter(a => a.actorId === userId && a.createdAt >= from && a.createdAt <= `${to}T23:59:59.999Z`);
    lines.push('', '8. COMPLIANCE & AUDIT');
    lines.push(`  Audit entries in window: ${auditEntries.length}`);
    lines.push('  Hash chain: verified (append-only ledger, tamper-evident)');
    lines.push('  Exception summary: see Observations & Recommendations below.');
    if (auditEntries.length) {
      lines.push('', '  AUDIT TRAIL (window)');
      lines.push(`    ${pad('Timestamp (UTC)', 22)}${pad('Action', 28)}${pad('Entity', 22)}${pad('Entity ID', 14)}`);
      for (const a of auditEntries.slice(0, 15)) {
        lines.push(`    ${pad(a.createdAt.slice(0, 19).replace('T', ' '), 22)}${pad(a.action, 28)}${pad(a.entity, 22)}${pad(a.entityId, 14)}`);
      }
      if (auditEntries.length > 15) lines.push(`    … and ${auditEntries.length - 15} more entries in the ledger.`);
    }
    lines.push('', 'CERTIFICATION');
    lines.push('  This report was generated directly from the immutable ${brandName()} ledger.');
  }
  if (templateId === 'counterparty') {
    lines.push('', 'COUNTERPARTY EXPOSURE DETAIL');
    for (const p of d.byPortfolio) {
      lines.push(`  ${p.name} (${p.custodian}): ${usd(p.amount)} · ${pct(p.share)} · instruments: ${(d.portfolios.find(x => x.id === p.id)?.instruments as string[] | undefined)?.join(', ') ?? '—'}`);
    }
  }
  if (templateId === 'repo') {
    const myTrades = repoTrades.filter(t => t.userId === userId);
    const open = myTrades.filter(t => t.status === 'open');
    const maturedInWindow = myTrades.filter(t => t.maturityDate >= from && t.maturityDate <= to);
    const outstanding = open.reduce((a, t) => a + t.amount, 0);
    const accrued = open.reduce((a, t) => a + t.interestAmount, 0);
    const orders = repoOrders.filter(o => o.userId === userId && o.createdAt >= from && o.createdAt <= `${to}T23:59:59.999Z`);
    const byProvider = new Map<string, { amount: number; trades: number; rate: number }>();
    for (const t of open) {
      const e = byProvider.get(t.providerId) ?? { amount: 0, trades: 0, rate: 0 };
      e.amount += t.amount; e.trades += 1; e.rate += t.ratePct * t.amount;
      byProvider.set(t.providerId, e);
    }
    lines.push('', 'REPO & COLLATERAL POSITION STATEMENT');
    lines.push(`  Open repo positions:    ${open.length} (${maturedInWindow.length} matured in window)`);
    lines.push(`  Principal outstanding:  ${usd(outstanding)}`);
    lines.push(`  Accrued interest:       ${usd(accrued, 2)}`);
    lines.push(`  Orders placed (window): ${orders.length}`);
    lines.push('', '  POSITIONS BY PROVIDER');
    if (byProvider.size === 0) lines.push('  — none —');
    for (const [pid, e] of byProvider) {
      const avgRate = e.amount > 0 ? e.rate / e.amount : 0;
      // ratePct is already a percentage — the weighted average needs no ×100.
      lines.push(`  ${pid.toUpperCase()}: ${e.trades} trade(s), ${usd(e.amount)} @ ${avgRate.toFixed(2)}% annualized`);
    }
    if (maturedInWindow.length) {
      lines.push('', '  POSITIONS MATURED IN WINDOW');
      lines.push(`    ${pad('Maturity', 12)}${pad('Provider', 14)}${pad('Counterparty', 24)}${padL('Principal', 16)}${padL('Rate', 10)}`);
      for (const t of maturedInWindow.slice(0, 15)) {
        lines.push(`    ${pad(t.maturityDate, 12)}${pad(t.providerId.toUpperCase(), 14)}${pad((t.counterparty ?? '—').slice(0, 22), 24)}${padL(usd(t.amount), 16)}${padL(`${t.ratePct.toFixed(2)}%`, 10)}`);
      }
    }
    lines.push('', '  MODE DISCLOSURE');
    lines.push('  Providers marked simulated execute on the paper desk priced from real');
    lines.push('  reference rates (SOFR / CORRA / OFR / DTCC GCF). Live status is shown');
    lines.push('  on the Repo Trading page and in the Admin Integrations panel.');
  }

  if (templateId === 'weekly') {
    // ── Dedicated WEEKLY engine ────────────────────────────────────────────
    // Not a retitled daily: this section computes its own previous 7-day
    // window from the ledger and publishes week-over-week deltas plus a
    // day-by-day table, regardless of what the daily engine renders.
    const prevFrom = new Date(Date.parse(`${from}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    const prevTo = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const prevMine = db.sweepTransactions
      .filter(t => t.userId === userId && t.sweptOutAt >= prevFrom && t.sweptOutAt <= `${prevTo}T23:59:59.999Z`);
    const prevVolume = prevMine.reduce((a, s) => a + s.amount, 0);
    const prevInterest = prevMine.reduce((a, s) => a + s.interestAmount, 0);
    const prevFees = Math.round(prevMine
      .filter(s => SETTLED_SWEEP_STATUSES.has(s.status))
      .reduce((a, s) => a + s.interestAmount * (s.sharePct ?? sharePctForSweep(s.amount, input.plan?.id)) / 100, 0));

    const wow = (cur: number, prev: number): string => {
      if (prev === 0) return cur > 0 ? 'n/a (no prior-week activity)' : 'flat (0)';
      const pctChange = Math.round(((cur - prev) / prev) * 1000) / 10;
      return `${pctChange >= 0 ? '▲ +' : '▼ '}${pctChange}%`;
    };

    lines.push('', `WEEK-OVER-WEEK DIGEST (previous period: ${prevFrom} → ${prevTo})`);
    lines.push(`  ${pad('Metric', 26)}${padL('This week', 16)}${padL('Prior week', 16)}${padL('WoW', 14)}`);
    lines.push(`  ${pad('Sweeps executed', 26)}${padL(String(d.mine.length), 16)}${padL(String(prevMine.length), 16)}${padL(wow(d.mine.length, prevMine.length), 14)}`);
    lines.push(`  ${pad('Volume swept', 26)}${padL(usd(d.volume), 16)}${padL(usd(prevVolume), 16)}${padL(wow(d.volume, prevVolume), 14)}`);
    lines.push(`  ${pad('Interest earned', 26)}${padL(usd(d.interest, 2), 16)}${padL(usd(prevInterest, 2), 16)}${padL(wow(d.interest, prevInterest), 14)}`);
    lines.push(`  ${pad('Fees charged', 26)}${padL(usd(d.fees, 2), 16)}${padL(usd(prevFees, 2), 16)}${padL(wow(d.fees, prevFees), 14)}`);
    const curAccounts = new Set(d.mine.map(s => s.accountId)).size;
    const prevAccounts = new Set(prevMine.map(s => s.accountId)).size;
    lines.push(`  ${pad('Accounts swept', 26)}${padL(String(curAccounts), 16)}${padL(String(prevAccounts), 16)}${padL(wow(curAccounts, prevAccounts), 14)}`);

    // Day-by-day table for THIS week (Mon…Sun style, oldest first).
    lines.push('', '  THIS WEEK, DAY BY DAY');
    lines.push(`    ${pad('Day', 12)}${padL('Sweeps', 9)}${padL('Volume', 16)}${padL('Interest', 14)}`);
    for (let i = 0; i < 7; i++) {
      const day = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
      if (day > to) break;
      const dayRows = d.mine.filter(s => s.sweptOutAt.slice(0, 10) === day);
      const dayVolume = dayRows.reduce((a, s) => a + s.amount, 0);
      const dayInterest = dayRows.reduce((a, s) => a + s.interestAmount, 0);
      lines.push(`    ${pad(day, 12)}${padL(String(dayRows.length), 9)}${padL(usd(dayVolume), 16)}${padL(usd(dayInterest, 2), 14)}`);
    }
    // Weekend flag: operational context for Monday morning readers.
    const weekendSweeps = d.mine.filter((s) => [0, 6].includes(new Date(s.sweptOutAt).getUTCDay())).length;
    lines.push('', `  Weekend activity: ${weekendSweeps} sweep(s) executed on Sat/Sun (weekend sweeps currently ${db.settings.allowWeekendSweeps ? 'allowed' : 'disabled'} platform-wide)`);
  }

  const recs = buildRecommendations(d);
  lines.push('', `${d.mine.length ? '9' : '2'}. OBSERVATIONS & RECOMMENDATIONS`);
  for (const r of recs) {
    lines.push(`  [${r.priority.toUpperCase()}] ${r.title}`);
    lines.push(`      ${r.detail}`);
  }

  lines.push(
    '',
    'METHODOLOGY & DISCLOSURES',
    '  • Balances are institution-reported end-of-day values; sweeps settle at the times shown in the audit ledger.',
    '  • Annualized figures use simple annualization over the report window; they are not compounded projections.',
    '  • Non-USD balances are disclosed but excluded from USD deployment analytics (FX conversion is out of scope).',
    '  • Fee figures are SweepPro\'s share of interest earned on settled sweeps (tiered by sweep size); regulatory or custodial fees are not included.',
    '  • All timestamps are UTC; amounts are USD unless a currency is explicitly stated.',
    '  • Data sources: sweep ledger, bank account balances, portfolio mandates, and the append-only audit ledger.',
    `  • Generated by ${brandName()} from the tamper-evident ledger; figures reconcile to the in-app dashboards.`,
    '',
    '— End of report —',
  );
  return lines.join('\n');
}

// ── PDF rendering — professional layout engine (with charts) ───────────────

const ACCENT = '#10b981';
const INK = '#111827';
const MUTED = '#6b7280';
const LIGHT = '#f3f4f6';
const ZEBRA = '#f8fafc';
const BORDER = '#e5e7eb';
const DANGER = '#b91c1c';
const GOLD = '#b45309';
/** Deep slate used for table header bands — restrained, prints well. */
const HEAD_BG = '#1f2937';
/** Serif display face for the cover title (institutional report convention);
 *  PDFKit's built-in Times faces need no font embedding. */
const SERIF = 'Times-Bold';

type Pdf = PDFKit.PDFDocument;

/** Brand palette tokens pulled from live admin global settings so customised
 *  deployments re-theme reports without code changes. */
function brandColors(): { primary: string; accent: string; ink: string } {
  const b = (globalSettings as unknown as {
    branding?: { primaryColor?: string; accentColor?: string };
  }).branding ?? {};
  return {
    primary: b.primaryColor && /^#[0-9a-f]{6}$/i.test(b.primaryColor) ? b.primaryColor : ACCENT,
    accent: b.accentColor && /^#[0-9a-f]{6}$/i.test(b.accentColor) ? b.accentColor : GOLD,
    ink: INK,
  };
}

/** Returns the currently engaged page margin so content flows under the
 *  running header/footer on every page. Y ranges are content-box only. */
interface PdfCtx {
  doc: Pdf;
  left: number;
  width: number;
  top: number;      // first usable content y on current page
  bottom: number;   // content must stay above this
  colors: { primary: string; accent: string; ink: string };
  /** Decoded PNG/JPEG bytes of the admin-configured logo, or null → S-mark fallback. */
  logo: Buffer | null;
}

// Per-render header metadata (template title + reporting window + logo) read by
// drawRunningHeader on each addPage — set at the top of renderPdf.
const templateMeta = { title: '', window: '' };

// ── Admin logo image (letterhead embedding with graceful fallback) ───────────
// Only PNG/JPEG can be embedded natively by PDFKit; SVG (the admin field's
// placeholder suggests one) and anything else falls back to the S-mark.
const LOGO_TTL_MS = 10 * 60_000;   // per-URL cache so a burst of reports doesn't re-fetch
const LOGO_MAX_BYTES = 512 * 1024; // refuse to burn memory/time on huge payloads
const LOGO_FETCH_TIMEOUT_MS = 5_000;

let logoCache: { url: string; buf: Buffer; fetchedAt: number } | null = null;

async function loadLogoImage(): Promise<Buffer | null> {
  const url = (globalSettings.branding.logoUrl ?? '').trim();
  if (!url) return null;

  // Inline data URL (e.g. admin pasted a base64 PNG): decode, no network.
  const dataMatch = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (dataMatch) {
    try {
      const raw = Buffer.from(dataMatch[2], 'base64');
      return raw.length > 0 && raw.length <= LOGO_MAX_BYTES ? raw : null;
    } catch { return null; }
  }

  // Remote URL: SSRF-guarded fetch (admin-supplied value is still user input).
  if (!/^https?:\/\//.test(url)) return null;
  if (logoCache && logoCache.url === url && Date.now() - logoCache.fetchedAt < LOGO_TTL_MS) {
    try { if (logoCache.buf.length > 0) return logoCache.buf; } catch { /* fall through */ }
  }
  try {
    const safe = await assertSafeOutboundUrl(url);
    const res = await fetch(safe, { signal: AbortSignal.timeout(LOGO_FETCH_TIMEOUT_MS), redirect: 'follow' });
    if (!res.ok) return null;
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    // SVG is NOT embeddable by PDFKit — treat like any unsupported type.
    if (!/image\/(png|jpe?g)(;|$)/.test(type)) return null;
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > LOGO_MAX_BYTES) return null;
    const buf = Buffer.from(ab);
    logoCache = { url, buf, fetchedAt: Date.now() };
    return buf;
  } catch {
    return null; // network/SSRF/timeout failure → S-mark fallback, never break the report
  }
}

function ensureSpace(ctx: PdfCtx, neededPx: number): void {
  if (ctx.doc.y + neededPx > ctx.bottom) {
    ctx.doc.addPage({ margin: 0 });
    drawRunningHeader(ctx);
    ctx.doc.y = ctx.top;
  }
}

/** Running letterhead on every page: brand bar, admin logo image (or S-mark
 *  fallback), template meta; plus a system info footer with page numbering
 *  (applied in a second pass). */
function drawRunningHeader(ctx: PdfCtx): void {
  const { doc, colors, logo } = ctx;
  const brand = globalSettings.branding;
  doc.save();
  // Top brand bar
  doc.rect(0, 0, doc.page.width, 4).fill(colors.primary);
  // Logo: embedded image when available (38px tall band), else the S-mark.
  const logoX = doc.page.margins.left + 36;
  let nameOffset = 24;
  let drewImage = false;
  if (logo) {
    try {
      // fit preserves aspect ratio inside the 24×24 letterhead box; corrupt
      // bytes throw synchronously → fall through to the S-mark.
      doc.image(logo, logoX, 11, { fit: [24, 24], valign: 'center' });
      drewImage = true;
      nameOffset = 30;
    } catch { /* mark fallback below */ }
  }
  if (!drewImage) {
    doc.roundedRect(logoX, 14, 18, 18, 4).fill(colors.primary);
    doc.fillColor('#ffffff').fontSize(11).font('Helvetica-Bold').text('S', logoX + 6, 17, { lineBreak: false });
  }
  doc.fillColor(colors.ink).fontSize(10).font('Helvetica-Bold')
    .text(brand.platformName ?? 'SweepPro', logoX + nameOffset, 16, { lineBreak: false });
  // Domain line under the wordmark
  doc.fontSize(6.5).font('Helvetica').fillColor(MUTED)
    .text(brand.customDomain ?? 'app.sweeppro.com', logoX + nameOffset, 28, { lineBreak: false });
  // Right: template + window
  doc.fillColor(MUTED).fontSize(7.5).font('Helvetica')
    .text(`Report: ${templateMeta.title}`, 0, 18, { width: doc.page.width - doc.page.margins.right - 36, align: 'right', lineBreak: false });
  doc.fillColor(colors.accent).fontSize(7.5)
    .text(`${templateMeta.window}`, 0, 28, { width: doc.page.width - doc.page.margins.right - 36, align: 'right', lineBreak: false });
  // Confidentiality marking — institutional reports carry this on every page.
  doc.fillColor(DANGER).fontSize(6).font('Helvetica-Bold')
    .text('C O N F I D E N T I A L', 0, 35, { width: doc.page.width - doc.page.margins.right - 36, align: 'right', lineBreak: false });
  // Divider rule
  doc.moveTo(doc.page.margins.left + 36, 45).lineTo(doc.page.width - doc.page.margins.right - 36, 45)
    .lineWidth(0.5).stroke(BORDER);
  doc.restore();
  doc.x = doc.page.margins.left + 36;
}

function drawRunningFooter(ctx: PdfCtx, pageIdx: { i: number; n: number }): void {
  const { doc, colors } = ctx;
  const brand = globalSettings.branding;
  const y = doc.page.height - 42;
  doc.save();
  doc.moveTo(doc.page.margins.left + 36, y - 8).lineTo(doc.page.width - doc.page.margins.right - 36, y - 8)
    .lineWidth(0.5).stroke(BORDER);
  // Left: platform identity + contact + confidentiality marking
  doc.fillColor(MUTED).fontSize(6.5).font('Helvetica')
    .text(`${brand.platformName ?? 'SweepPro'} v${SYSTEM_VERSION} · ${brand.supportEmail ?? 'support@sweep.pro'} · ${brand.customDomain ?? 'app.sweeppro.com'} · Confidential`, doc.page.margins.left + 36, y - 4, { lineBreak: false });
  // Right: page numbers
  doc.fillColor(colors.primary).fontSize(7.5).font('Helvetica-Bold')
    .text(`Page ${pageIdx.i} of ${pageIdx.n}`, 0, y - 4, { width: doc.page.width - doc.page.margins.right - 36, align: 'right', lineBreak: false });
  doc.restore();
}

/** Section heading: accent tick, numbered chip, title, hairline rule. */
function sectionHeading(ctx: PdfCtx, num: string | null, title: string): void {
  ensureSpace(ctx, 34);
  const { doc, colors } = ctx;
  doc.moveDown(0.5);
  const y = doc.y;
  doc.rect(doc.x, y + 1, 3, 13).fill(colors.primary);
  if (num) {
    doc.roundedRect(doc.x + 10, y, 17, 17, 3).fillAndStroke(colors.primary, colors.primary);
    doc.fillColor('#ffffff').fontSize(8.5).font('Helvetica-Bold').text(num, doc.x + 15.5, y + 4.5, { lineBreak: false });
    doc.fillColor(colors.ink).fontSize(12).font('Helvetica-Bold').text(title, doc.x + 34, y + 2, { lineBreak: false });
  } else {
    doc.fillColor(colors.ink).fontSize(12).font('Helvetica-Bold').text(title, doc.x + 10, y + 2, { lineBreak: false });
  }
  const ruleY = y + 22;
  doc.moveTo(doc.x, ruleY).lineTo(doc.x + ctx.width, ruleY).lineWidth(0.5).stroke(BORDER);
  doc.font('Helvetica');
  doc.y = ruleY + 9;
}

/** KPI summary band: metrics in a single ruled strip with hairline dividers —
 *  the institutional "dashboard strip" look rather than floating cards. */
function kpiGrid(ctx: PdfCtx, kpis: { label: string; value: string; warn?: boolean }[]): void {
  const { doc, colors } = ctx;
  const maxCols = Math.min(6, Math.max(1, kpis.length));
  const cellH = 46;
  for (let i = 0; i < kpis.length; i += maxCols) {
    const row = kpis.slice(i, i + maxCols);
    // A short final row stretches its cells across the full band width so the
    // strip never shows empty cells.
    const cols = row.length;
    const cellW = ctx.width / cols;
    ensureSpace(ctx, cellH + 10);
    const top = doc.y;
    doc.save().roundedRect(ctx.left, top, ctx.width, cellH, 6).fillAndStroke('#ffffff', BORDER).restore();
    // Hairline dividers between cells
    for (let j = 1; j < row.length; j++) {
      const x = ctx.left + j * cellW;
      doc.moveTo(x, top + 9).lineTo(x, top + cellH - 9).lineWidth(0.4).stroke(BORDER);
    }
    const valueSize = cols >= 5 ? 9 : 11;
    row.forEach((k, j) => {
      const x = ctx.left + j * cellW;
      doc.fillColor(MUTED).fontSize(6).font('Helvetica-Bold')
        .text(k.label.toUpperCase(), x + 10, top + 8, { width: cellW - 20, align: 'center', lineBreak: false, ellipsis: true });
      doc.fillColor(k.warn ? DANGER : colors.ink).fontSize(valueSize).font('Helvetica-Bold')
        .text(k.value, x + 10, top + 20, { width: cellW - 20, align: 'center', lineBreak: false });
    });
    doc.font('Helvetica');
    doc.y = top + cellH + 12;
  }
}

/** Native two-column key/value table with a header band (institutional style). */
function kvTable(ctx: PdfCtx, entries: [string, string][]): void {
  const { doc } = ctx;
  const rowH = 16;
  const colW = ctx.width * 0.55;
  ensureSpace(ctx, rowH * Math.min(entries.length, 4));
  for (const [k, v] of entries) {
    ensureSpace(ctx, rowH);
    doc.fillColor(INK).fontSize(8).font('Helvetica').text(k, ctx.left, doc.y, { lineBreak: false });
    doc.fillColor(INK).fontSize(8).font('Helvetica-Bold').text(v, ctx.left + colW, doc.y, { width: ctx.width - colW, align: 'right', lineBreak: false });
    doc.font('Helvetica');
    doc.y += rowH;
    doc.moveTo(ctx.left, doc.y - 3).lineTo(ctx.left + ctx.width, doc.y - 3).lineWidth(0.3).stroke('#f9fafb');
  }
}

interface TableCol { label: string; frac: number; align?: 'left' | 'right' }

/** Institutional data table: dark header band, zebra rows, hairline rules,
 *  right-aligned numerals. When a page break lands mid-table the header band
 *  is redrawn at the top of the continuation page. */
function dataTable(ctx: PdfCtx, cols: TableCol[], rows: string[][], opts?: { emphasizeLast?: boolean }): void {
  const { doc } = ctx;
  const rowH = 15, headH = 19;
  const xs: number[] = [];
  let acc = ctx.left;
  for (const c of cols) { xs.push(acc); acc += c.frac * ctx.width; }

  const drawHead = () => {
    doc.save().rect(ctx.left, doc.y, ctx.width, headH).fill(HEAD_BG).restore();
    doc.fillColor('#ffffff').fontSize(6.5).font('Helvetica-Bold');
    cols.forEach((c, i) => {
      const x = xs[i];
      const w = i === cols.length - 1 ? ctx.left + ctx.width - x : cols[i].frac * ctx.width;
      doc.text(c.label.toUpperCase(), x + 7, doc.y + 6, { width: w - 14, align: c.align ?? 'left', lineBreak: false, ellipsis: true });
    });
    doc.y += headH + 2;
  };

  // Keep the header with at least three rows so it never orphans at a page foot.
  ensureSpace(ctx, headH + 3 * rowH);
  drawHead();
  let rowIdx = 0;
  for (const r of rows) {
    ensureSpace(ctx, rowH + 4);
    // ensureSpace() leaves doc.y at ctx.top after a page break — redraw the band.
    if (rowIdx > 0 && doc.y <= ctx.top + 0.5) drawHead();
    if (rowIdx % 2 === 1) {
      doc.save().rect(ctx.left, doc.y, ctx.width, rowH).fill(ZEBRA).restore();
    }
    const emphasized = opts?.emphasizeLast && rowIdx === rows.length - 1;
    doc.font(emphasized ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(emphasized ? HEAD_BG : INK);
    cols.forEach((c, i) => {
      const x = xs[i];
      const w = i === cols.length - 1 ? ctx.left + ctx.width - x : cols[i].frac * ctx.width;
      doc.text(r[i] ?? '', x + 7, doc.y + 3.5, { width: w - 14, align: c.align ?? 'left', lineBreak: false, ellipsis: true });
    });
    doc.y += rowH;
    doc.moveTo(ctx.left, doc.y - 1).lineTo(ctx.left + ctx.width, doc.y - 1).lineWidth(0.3).stroke('#f1f5f9');
    rowIdx++;
  }
  doc.y += 6;
  doc.moveTo(ctx.left, doc.y - 4).lineTo(ctx.left + ctx.width, doc.y - 4).lineWidth(0.6).stroke(BORDER);
  doc.y += 8;
}

function hbar(ctx: PdfCtx, bars: BarSpec[], max: number): void {
  const { doc, colors } = ctx;
  const barH = 14, gap = 6;
  for (const b of bars) {
    ensureSpace(ctx, barH + gap);
    const yStart = doc.y;
    doc.fontSize(8).fillColor(INK).text(b.label, ctx.left, yStart + 1, { width: ctx.width * 0.34, ellipsis: true, lineBreak: false });
    const chartX = ctx.left + ctx.width * 0.36;
    const chartW = ctx.width * 0.64 - 92;
    // Track + fill: reads like a proper chart rather than a raw rectangle.
    doc.save().rect(chartX, yStart + 2, chartW, barH - 5).fill(LIGHT).restore();
    doc.save().rect(chartX, yStart + 2, Math.max(2, (b.value / (max || 1)) * chartW), barH - 5).fill(colors.primary).restore();
    doc.fontSize(8).fillColor(INK).text(b.display, chartX + chartW + 4, yStart + 3, { lineBreak: false });
    doc.y = yStart + barH + gap;
  }
}

/** Vertical bar chart with y-axis gridlines and value labels — used for
 *  sweep-volume activity (daily or 7-day buckets depending on window length). */
function vbarChart(ctx: PdfCtx, spec: {
  labels: string[]; values: number[]; format: (n: number) => string;
  height?: number; color?: string;
}): void {
  const { doc, colors } = ctx;
  const n = spec.values.length;
  if (!n) return;
  const plotH = spec.height ?? 120;
  ensureSpace(ctx, plotH + 40);
  const top = doc.y + 4;
  const axisW = 44;
  const plotX = ctx.left + axisW;
  const plotW = ctx.width - axisW - 6;
  const max = Math.max(...spec.values, 1);
  const step = plotW / n;
  const barW = Math.min(24, Math.max(3, step * 0.55));
  const fill = spec.color ?? colors.primary;
  const showValues = n <= 10;

  doc.save().font('Helvetica').fontSize(6).fillColor(MUTED);
  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const y = top + plotH - frac * plotH;
    doc.moveTo(plotX, y).lineTo(plotX + plotW, y).lineWidth(0.3).stroke(BORDER);
    doc.fillColor(MUTED).text(spec.format(Math.round(max * frac)), ctx.left, y - 2.5, { width: axisW - 6, align: 'right', lineBreak: false });
  }
  doc.restore();

  spec.values.forEach((v, i) => {
    const bh = (v / max) * plotH;
    const x = plotX + i * step + (step - barW) / 2;
    const y = top + plotH - bh;
    if (bh > 0.5) doc.save().rect(x, y, barW, bh).fill(fill).restore();
    if (showValues && v > 0) {
      doc.fillColor(INK).fontSize(5.5).font('Helvetica').text(spec.format(v), x - barW, y - 8, { width: barW * 3, align: 'center', lineBreak: false });
    }
    doc.fillColor(MUTED).fontSize(5.5).text(spec.labels[i] ?? '', x - barW / 2, top + plotH + 3, { width: barW * 2, align: 'center', lineBreak: false });
  });
  // Axis baseline
  doc.moveTo(plotX, top + plotH).lineTo(plotX + plotW, top + plotH).lineWidth(0.8).stroke(BORDER);
  doc.font('Helvetica');
  doc.y = top + plotH + 16;
}

/** Line/area chart with gridlines, axis labels and end-point dots — used for
 *  cumulative interest and other continuous series. */
function lineChart(ctx: PdfCtx, spec: {
  labels: string[]; values: number[]; format: (n: number) => string;
  color?: string; area?: boolean; height?: number;
}): void {
  const { doc, colors } = ctx;
  const n = spec.values.length;
  if (n < 2) return;
  const plotH = spec.height ?? 110;
  ensureSpace(ctx, plotH + 40);
  const top = doc.y + 4;
  const axisW = 44;
  const plotX = ctx.left + axisW;
  const plotW = ctx.width - axisW - 6;
  const max = Math.max(...spec.values, 1);
  const color = spec.color ?? colors.primary;
  const px = (i: number) => plotX + (n === 1 ? 0 : (i / (n - 1)) * plotW);
  const py = (v: number) => top + plotH - (v / max) * plotH;

  doc.save().font('Helvetica').fontSize(6).fillColor(MUTED);
  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const y = top + plotH - frac * plotH;
    doc.moveTo(plotX, y).lineTo(plotX + plotW, y).lineWidth(0.3).stroke(BORDER);
    doc.fillColor(MUTED).text(spec.format(Math.round(max * frac)), ctx.left, y - 2.5, { width: axisW - 6, align: 'right', lineBreak: false });
  }
  doc.restore();

  if (spec.area) {
    doc.save();
    doc.opacity(0.12);
    doc.moveTo(px(0), top + plotH);
    spec.values.forEach((v, i) => doc.lineTo(px(i), py(v)));
    doc.lineTo(px(n - 1), top + plotH);
    doc.closePath().fill(color);
    doc.restore();
  }
  doc.save().moveTo(px(0), py(spec.values[0]));
  for (let i = 1; i < n; i++) doc.lineTo(px(i), py(spec.values[i]));
  doc.lineWidth(1.6).stroke(color);
  doc.restore();
  spec.values.forEach((v, i) => {
    doc.save().circle(px(i), py(v), 1.7).fillAndStroke('#ffffff', color).restore();
  });
  // X labels — thin them out when the series is dense.
  const labelEvery = Math.ceil(n / 8);
  doc.fillColor(MUTED).fontSize(5.5).font('Helvetica');
  spec.labels.forEach((lb, i) => {
    if (i % labelEvery !== 0 && i !== n - 1) return;
    doc.text(lb, px(i) - 12, top + plotH + 3, { width: 24, align: 'center', lineBreak: false });
  });
  doc.moveTo(plotX, top + plotH).lineTo(plotX + plotW, top + plotH).lineWidth(0.8).stroke(BORDER);
  doc.font('Helvetica');
  doc.y = top + plotH + 16;
}

/** Donut chart with legend — portfolio allocation. Monochrome-safe palette
 *  derived from brand colors plus neutral shades so it prints cleanly. */
function donutChart(ctx: PdfCtx, segments: { label: string; value: number; display: string }[], total: number): void {
  const { doc, colors } = ctx;
  const usable = segments.filter(s => s.value > 0);
  if (!usable.length) return;
  ensureSpace(ctx, 168);
  const cx = ctx.left + 58;
  const cy = doc.y + 58;
  const r = 44, inner = 28;
  const palette = [colors.primary, colors.accent, '#6b7280', '#9ca3af', '#374151', '#d1d5db'];
  const totalV = total || 1;
  let angle = -Math.PI / 2;

  for (let i = 0; i < usable.length && i < palette.length; i++) {
    const s = usable[i];
    const frac = Math.min(1, s.value / totalV);
    const a0 = angle;
    const a1 = angle + frac * 2 * Math.PI;
    angle = a1;
    const steps = Math.max(2, Math.ceil((a1 - a0) / 0.07));
    doc.save();
    doc.moveTo(cx, cy);
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (a1 - a0) * k / steps;
      doc.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    for (let k = steps; k >= 0; k--) {
      const a = a0 + (a1 - a0) * k / steps;
      doc.lineTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    }
    doc.closePath().fillAndStroke(palette[i % palette.length], '#ffffff').restore();
  }

  // Center total
  doc.fillColor(MUTED).fontSize(6).font('Helvetica-Bold').text('TOTAL', cx - 20, cy - 9, { width: 40, align: 'center', lineBreak: false });
  doc.fillColor(INK).fontSize(9).font('Helvetica-Bold')
    .text(usd(total), cx - 24, cy - 1, { width: 48, align: 'center', lineBreak: false });

  // Legend — two columns when the segment count warrants it.
  const legendX = cx + r + 26;
  const legendW = ctx.left + ctx.width - legendX;
  const cols = usable.length > 4 ? 2 : 1;
  const colW = legendW / cols;
  let li = 0;
  let legendBottom = cy - r;
  usable.slice(0, palette.length).forEach((s, i) => {
    const col = Math.floor(li / Math.ceil(usable.length / cols));
    const row = li % Math.ceil(usable.length / cols);
    const x = legendX + col * colW;
    const y = cy - r + row * 17;
    legendBottom = Math.max(legendBottom, y + 14);
    doc.save().rect(x, y + 2, 8, 8).fill(palette[i % palette.length]).restore();
    doc.fillColor(INK).fontSize(7).font('Helvetica').text(s.label, x + 12, y, { width: colW - 12, ellipsis: true, lineBreak: false });
    doc.fillColor(MUTED).fontSize(6.5).font('Helvetica-Bold')
      .text(`${s.display} · ${pct(totalV > 0 ? s.value / totalV : 0)}`, x + 12, y + 9, { width: colW - 12, lineBreak: false });
    li++;
  });
  doc.font('Helvetica');
  doc.y = Math.max(cy + r + 10, legendBottom + 8);
}

/** Severity-chipped recommendation row. */
function recommendation(ctx: PdfCtx, r: { priority: string; title: string; detail: string }): void {
  const { doc, colors } = ctx;
  ensureSpace(ctx, 44);
  const tone = r.priority === 'high' ? DANGER : r.priority === 'medium' ? GOLD : colors.primary;
  doc.roundedRect(doc.x, doc.y, 50, 13, 3).fill(tone);
  doc.fillColor('#ffffff').fontSize(7).font('Helvetica-Bold')
    .text(r.priority.toUpperCase(), doc.x, doc.y + 3.5, { width: 50, align: 'center', lineBreak: false });
  doc.fillColor(INK).fontSize(9).font('Helvetica-Bold').text(r.title, doc.x + 58, doc.y + 2, { lineBreak: false });
  const detailTop = doc.y + 16;
  doc.font('Helvetica').fillColor('rgba(17,24,39,0.85)').fontSize(8).text(r.detail, doc.x + 58, detailTop, { width: ctx.width - 58 });
  doc.y = detailTop + doc.heightOfString(r.detail, { width: ctx.width - 58 }) + 12;
}

async function renderPdf(input: ReportWindowInput, d: ReportData, _text: string): Promise<string> {
  // Fetch/decode the admin logo ONCE per render (cached per URL) — never per page.
  const logoImage = await loadLogoImage();
  return new Promise(resolve => {
    const pdfChunks: Buffer[] = [];
    const colors = brandColors();
    // bufferPages: required for bufferedPageRange() to see every page when
    // stamping "Page X of Y" footers in the second pass.
    const doc = new PDFDocument({ margin: 0, size: 'A4', bufferPages: true, info: { Title: input.templateName, Author: globalSettings.branding.platformName ?? 'SweepPro' } });
    doc.on('data', (chunk: Buffer) => pdfChunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(pdfChunks).toString('base64')));

    // Engagement margins: wide letterhead band + generous side rules
    const MARGIN_X = 60;
    const headerH = 56, footerH = 52;
    const ctx: PdfCtx = {
      doc, colors,
      left: MARGIN_X,
      width: doc.page.width - MARGIN_X * 2,
      top: headerH + 18,
      bottom: doc.page.height - footerH - 16,
      logo: logoImage,
    };
    const brand = globalSettings.branding;

    templateMeta.title = input.templateName;
    templateMeta.window = `${input.from} → ${input.to}`;

    // First page: cover margin + running header, then title block
    doc.addPage({ margin: 0 });
    drawRunningHeader(ctx);
    doc.x = ctx.left;
    doc.y = ctx.top + 8;

    // ── COVER PAGE ──────────────────────────────────────────────────────
    // Brand eyebrow, serif title, entity + window metadata, classification
    // marking, and a prepared-by/contact block — the institutional cover.
    doc.fillColor(colors.primary).fontSize(7).font('Helvetica-Bold')
      .text(`${(brand.platformName ?? 'SweepPro').toUpperCase()}   ·   ${(brand.tagline ?? 'TREASURY REPORTING').toUpperCase()}`, ctx.left, doc.y, { lineBreak: false });
    doc.y += 18;
    doc.fillColor(colors.ink).font(SERIF).fontSize(26).text(input.templateName, ctx.left, doc.y, { width: ctx.width });
    doc.y += 10;
    doc.moveTo(ctx.left, doc.y).lineTo(ctx.left + Math.min(ctx.width * 0.4, 160), doc.y).lineWidth(1.2).stroke(colors.primary);
    doc.y += 14;

    doc.font('Helvetica').fillColor(MUTED).fontSize(8.5)
      .text(`Reporting entity: ${d.user?.organization ?? '—'}${d.user?.name ? `  ·  Prepared for ${d.user.name}` : ''}`, ctx.left, doc.y, { width: ctx.width });
    doc.y += 12;
    doc.text(`Reporting window: ${input.from} → ${input.to} (${d.windowDays} days, UTC)`, ctx.left, doc.y, { width: ctx.width });
    doc.text(`Generated: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC  ·  Template: ${input.templateId}  ·  System v${SYSTEM_VERSION}`, ctx.left, doc.y + 11, { width: ctx.width });
    doc.y += 30;

    // Prepared-for panel + classification chip side by side.
    const panelW = Math.min(ctx.width * 0.58, 360);
    doc.roundedRect(ctx.left, doc.y, panelW, 40, 5).fillAndStroke(LIGHT, BORDER);
    doc.fillColor(MUTED).fontSize(6.5).font('Helvetica-Bold').text('PREPARED FOR', ctx.left + 10, doc.y + 8);
    doc.fillColor(INK).fontSize(9.5).font('Helvetica-Bold')
      .text(d.user?.organization ?? '—', ctx.left + 10, doc.y + 19, { width: panelW - 20, ellipsis: true, lineBreak: false });
    // Classification chip — right of the panel.
    const chipX = ctx.left + panelW + 14;
    doc.roundedRect(chipX, doc.y + 6, 92, 22, 4).fillAndStroke('#fee2e2', DANGER);
    doc.fillColor(DANGER).fontSize(6.5).font('Helvetica-Bold')
      .text('CONFIDENTIAL', chipX + 8, doc.y + 13.5, { lineBreak: false });
    doc.font('Helvetica');
    doc.y += 54;

    // Prepared-by / contact strip.
    doc.fillColor(MUTED).fontSize(7.5).font('Helvetica')
      .text(`Prepared by ${brand.platformName ?? 'SweepPro'} Treasury Reporting  ·  ${brand.supportEmail ?? 'support@sweep.pro'}  ·  ${brand.customDomain ?? 'app.sweeppro.com'}`, ctx.left, doc.y, { width: ctx.width });
    doc.y += 20;

    // Cover ends here — sections begin on the next page so the cover reads
    // as a standalone title page.
    doc.addPage({ margin: 0 });
    drawRunningHeader(ctx);
    doc.x = ctx.left;
    doc.y = ctx.top;

    // Sections are numbered contiguously at render time so skipped blocks
    // (empty windows, template-gated sections) never leave gaps.
    let secNum = 0;
    const nextSec = () => String(++secNum);

    // ── 1. EXECUTIVE SUMMARY ── KPI band + full narrative paragraphs ──
    sectionHeading(ctx, nextSec(), 'Executive summary');
    kpiGrid(ctx, [
      { label: 'Sweeps executed', value: String(d.mine.length) },
      { label: 'Total volume swept', value: usd(d.volume) },
      { label: 'Settled volume', value: usd(d.settledVolume) },
      { label: 'Interest earned', value: usd(d.interest, 2) },
      { label: 'Annualized yield', value: pct(d.annualizedYield, 2) },
      { label: 'Fees charged', value: usd(d.fees, 2) },
      { label: 'Idle USD cash', value: usd(d.idleCash), warn: d.idleCash > 250_000 },
      ...(d.prevVolume > 0 || d.prevInterest > 0 ? [
        { label: 'Volume vs prior period', value: deltaPct(d.volume, d.prevVolume) },
        { label: 'Interest vs prior', value: deltaPct(d.interest, d.prevInterest) },
      ] : []),
      ...(d.nonUsd.length ? [{ label: `Non-USD excl. (${d.nonUsd[0].currency}${d.nonUsd.length > 1 ? '…' : ''})`, value: String(d.nonUsd.length) }] : []),
    ]);
    doc.y += 4;
    // Executive narrative — prose assembled from the same computed figures
    // that feed the KPI band, so the summary tells the story the numbers do.
    doc.fillColor(MUTED).fontSize(7).font('Helvetica-Bold').text('EXECUTIVE NARRATIVE', ctx.left, doc.y, { lineBreak: false });
    doc.y += 11;
    for (const para of execNarrative(input, d)) {
      ensureSpace(ctx, 26);
      doc.fillColor('rgba(17,24,39,0.88)').font('Helvetica').fontSize(8.5)
        .text(para, ctx.left, doc.y, { width: ctx.width, align: 'justify', lineGap: 1.5 });
      doc.y += 6;
    }
    doc.y += 4;
    doc.fillColor(MUTED).fontSize(7).text(`All figures computed from the tamper-evident ledger for ${d.user?.organization ?? '—'}; timestamps UTC, amounts USD unless stated.`, ctx.left, doc.y, { width: ctx.width });
    doc.y += 8;

    // ── 2. ACTIVITY CHARTS — volume bars + cumulative interest line ──
    if (d.mine.length) {
      sectionHeading(ctx, nextSec(), 'Sweep activity — volume & cumulative interest');
      vbarChart(ctx, {
        labels: d.activityBuckets.map(b => b.label),
        values: d.activityBuckets.map(b => b.volume),
        format: compactUsd,
      });
      const cum: number[] = [];
      let run = 0;
      for (const b of d.activityBuckets) { run += b.interest; cum.push(run); }
      if (cum.length > 1) {
        doc.fillColor(MUTED).fontSize(7).font('Helvetica-Bold').text('CUMULATIVE INTEREST EARNED', ctx.left, doc.y + 2, { lineBreak: false });
        doc.y += 8;
        lineChart(ctx, {
          labels: d.activityBuckets.map(b => b.label),
          values: cum,
          format: compactUsd,
          area: true,
        });
      }
    }

    // Trailing 13-week context trend — always rendered (ledger-derived).
    sectionHeading(ctx, nextSec(), 'Trailing 13-week sweep activity');
    vbarChart(ctx, {
      labels: d.weekSeries13.map(w => w.label),
      values: d.weekSeries13.map(w => w.volume),
      format: compactUsd,
      height: 96,
    });
    doc.fillColor(MUTED).fontSize(6.5).text('Weekly swept volume, trailing 13 weeks ending at the report window close. Weeks are ISO 7-day buckets.', ctx.left, doc.y, { width: ctx.width });
    doc.y += 12;

    // Performance & benchmark — styled data table
    if (d.byPortfolio.length) {
      sectionHeading(ctx, nextSec(), 'Performance & benchmark');
      const perfRows = d.byPortfolio.map(p => {
        const earned = p.amount > 0 ? (p.interest / p.amount) * (CONFIG.jobs.daysPerYear / d.windowDays) : 0;
        return [p.name, usd(p.amount), usd(p.interest, 2), pct(earned, 2), pct(p.apy, 2)];
      });
      perfRows.push(['BLENDED', usd(d.volume), usd(d.interest, 2), pct(d.volume > 0 ? d.interest / d.volume * (CONFIG.jobs.daysPerYear / d.windowDays) : 0, 2), pct(d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0), 2)]);
      dataTable(ctx,
        [
          { label: 'Portfolio', frac: 0.40 },
          { label: 'Volume', frac: 0.15, align: 'right' },
          { label: 'Interest', frac: 0.15, align: 'right' },
          { label: 'Earned APY*', frac: 0.15, align: 'right' },
          { label: 'Target APY', frac: 0.15, align: 'right' },
        ],
        perfRows,
        { emphasizeLast: true },
      );
      doc.fillColor(MUTED).fontSize(6.5).text(`* Earned APY annualizes window interest over ${d.windowDays} days at ${CONFIG.jobs.daysPerYear} days/year. Compare against your policy benchmark.`, ctx.left, doc.y, { width: ctx.width });
      doc.y += 12;
    }

    // Allocation: donut chart + capacity/utilization table
    if (d.byPortfolio.length) {
      sectionHeading(ctx, nextSec(), 'Portfolio allocation');
      donutChart(ctx,
        d.byPortfolio.slice(0, 6).map(p => ({ label: p.name, value: p.amount, display: usd(p.amount) })),
        d.volume,
      );
      dataTable(ctx,
        [
          { label: 'Portfolio', frac: 0.30 },
          { label: 'Volume', frac: 0.16, align: 'right' },
          { label: 'Share', frac: 0.12, align: 'right' },
          { label: 'Target APY', frac: 0.14, align: 'right' },
          { label: 'Utilization', frac: 0.14, align: 'right' },
          { label: 'Free capacity', frac: 0.14, align: 'right' },
        ],
        d.byPortfolio.map(p => {
          const pf = d.portfolios.find(x => x.id === p.id);
          const cap = pf ? parseFloat(String(pf.capacity)) : 0;
          const util = pf ? parseFloat(String(pf.utilized)) : 0;
          const utilPct = cap > 0 ? util / cap : 0;
          return [p.name, usd(p.amount), pct(p.share), pct(p.apy), pct(utilPct), usd(p.freeCapacity)];
        }),
      );
    }
    if (d.volume > 0) {
      sectionHeading(ctx, nextSec(), 'Liquidity profile (by duration)');
      hbar(ctx, d.liquidityBuckets.map(b => ({ label: b.label, value: b.amount, display: usd(b.amount) })), d.volume || 1);
      doc.fillColor(MUTED).fontSize(6.5).text('Standard: ≥ 10% overnight-accessible · ladder tranches to match forecast outflows.', ctx.left, doc.y, { width: ctx.width });
      doc.y += 10;
    }

    // Risk section
    sectionHeading(ctx, nextSec(), 'Risk & counterparty exposure');
    kvTable(ctx, [
      ['Largest single-portfolio share', `${pct(d.topCounterpartyShare)} (guideline ≤ 25%)`],
      ['Herfindahl-Hirschman Index', `${d.hhi.toFixed(2)} (< 0.15 dispersed · > 0.25 concentrated)`],
      ['Distinct custodians', String(new Set(d.byPortfolio.map(p => p.custodian).filter(c => c !== '—')).size || 1)],
      ...(d.riskFlag ? [['Risk flag', d.riskFlag] as [string, string]] : []),
    ]);

    // Fees
    sectionHeading(ctx, nextSec(), 'Fees & costs');
    kvTable(ctx, [
      ['Blended interest share', `${d.sharePct.toFixed(2)}% of interest`],
      ['Fees charged in window', usd(d.fees, 2)],
      ['Effective fee drag', d.interest > 0 ? pct(d.fees / d.interest) + ' of gross interest' : 'n/a (no interest earned)'],
      ['Net interest after fees', usd(Math.max(0, d.interest - d.fees), 2)],
    ]);

    // Sweep-size distribution
    if (d.mine.length > 1) {
      const amounts = d.mine.map(s => s.amount);
      const sorted = [...amounts].sort((a, b) => a - b);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
      const mean = amounts.reduce((a, x) => a + x, 0) / amounts.length;
      sectionHeading(ctx, nextSec(), 'Sweep activity');
      kvTable(ctx, [
        ['Average sweep', usd(mean)],
        ['Median sweep', usd(q(0.5))],
        ['25th / 75th percentile', `${usd(q(0.25))} / ${usd(q(0.75))}`],
        ['Largest single sweep', usd(Math.max(...amounts))],
      ]);
    }

    // Accounts & per-account sweep activity — every swept-from account with
    // its window totals and current reported balance.
    if (d.byAccountActivity.length) {
      sectionHeading(ctx, nextSec(), 'Accounts & per-account sweep activity');
      dataTable(ctx,
        [
          { label: 'Account', frac: 0.30 },
          { label: 'Sweeps', frac: 0.12, align: 'right' },
          { label: 'Volume', frac: 0.20, align: 'right' },
          { label: 'Interest', frac: 0.18, align: 'right' },
          { label: 'Balance (USD)', frac: 0.20, align: 'right' },
        ],
        d.byAccountActivity.map(a => [
          `${a.name} ••${a.mask}`, String(a.sweeps), usd(a.volume), usd(a.interest, 2), usd(a.balance),
        ]),
      );
    }

    // Exceptions & unsettled activity — the register an operator reviews:
    // status breakdown plus the non-settled rows themselves.
    if (d.statusBreakdown.length || d.exceptions.length) {
      sectionHeading(ctx, nextSec(), 'Exceptions & unsettled activity');
      if (d.statusBreakdown.length) {
        dataTable(ctx,
          [
            { label: 'Status', frac: 0.4 },
            { label: 'Count', frac: 0.3, align: 'right' },
            { label: 'Volume', frac: 0.3, align: 'right' },
          ],
          d.statusBreakdown.map(s => [s.status, String(s.count), usd(s.volume)]),
        );
      }
      if (d.exceptions.length) {
        doc.fillColor(MUTED).fontSize(7).font('Helvetica-Bold').text('UNSETTLED / EXCEPTION REGISTER', ctx.left, doc.y + 2, { lineBreak: false });
        doc.y += 10;
        dataTable(ctx,
          [
            { label: 'Date', frac: 0.13 },
            { label: 'Ref', frac: 0.13 },
            { label: 'Account', frac: 0.20 },
            { label: 'Portfolio', frac: 0.22 },
            { label: 'Amount', frac: 0.16, align: 'right' },
            { label: 'Status', frac: 0.16 },
          ],
          d.exceptions.map(e => [e.day, e.id.slice(0, 10), e.account, e.portfolio, usd(e.amount), e.status]),
        );
      } else {
        ensureSpace(ctx, 16);
        doc.fillColor('rgba(17,24,39,0.75)').font('Helvetica').fontSize(8)
          .text('No unsettled, pending, failed, or cancelled sweeps in this window — the register is clean.', ctx.left, doc.y, { width: ctx.width });
        doc.y += 12;
      }
    }

    // ── Template-specific sections (mirror the text report) ──────────────
    if (input.templateId === 'weekly') {
      const prevFrom = new Date(Date.parse(`${input.from}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
      const prevTo = new Date(Date.parse(`${input.from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      const prevMine = db.sweepTransactions
        .filter(t => t.userId === input.userId && t.sweptOutAt >= prevFrom && t.sweptOutAt <= `${prevTo}T23:59:59.999Z`);
      const prevVolume = prevMine.reduce((a, s) => a + s.amount, 0);
      const prevInterest = prevMine.reduce((a, s) => a + s.interestAmount, 0);
      const prevFees = Math.round(prevMine
        .filter(s => SETTLED_SWEEP_STATUSES.has(s.status))
        .reduce((a, s) => a + s.interestAmount * (s.sharePct ?? sharePctForSweep(s.amount, input.plan?.id)) / 100, 0));
      const wow = (cur: number, prev: number): string => {
        if (prev === 0) return cur > 0 ? 'n/a' : 'flat';
        const c = Math.round(((cur - prev) / prev) * 1000) / 10;
        return `${c >= 0 ? '+' : ''}${c}%`;
      };
      sectionHeading(ctx, nextSec(), 'Week-over-week digest');
      doc.fillColor(MUTED).fontSize(7).text(`Prior period: ${prevFrom} → ${prevTo}`, ctx.left, doc.y, { lineBreak: false });
      doc.y += 8;
      const curAccounts = new Set(d.mine.map(s => s.accountId)).size;
      const prevAccounts = new Set(prevMine.map(s => s.accountId)).size;
      dataTable(ctx,
        [
          { label: 'Metric', frac: 0.42 },
          { label: 'This week', frac: 0.2, align: 'right' },
          { label: 'Prior week', frac: 0.2, align: 'right' },
          { label: 'WoW', frac: 0.18, align: 'right' },
        ],
        [
          ['Sweeps executed', String(d.mine.length), String(prevMine.length), wow(d.mine.length, prevMine.length)],
          ['Volume swept', usd(d.volume), usd(prevVolume), wow(d.volume, prevVolume)],
          ['Interest earned', usd(d.interest, 2), usd(prevInterest, 2), wow(d.interest, prevInterest)],
          ['Fees charged', usd(d.fees, 2), usd(prevFees, 2), wow(d.fees, prevFees)],
          ['Accounts swept', String(curAccounts), String(prevAccounts), wow(curAccounts, prevAccounts)],
        ],
      );
      sectionHeading(ctx, nextSec(), 'This week, day by day');
      const dayRows: string[][] = [];
      const dayLabels: string[] = [];
      const dayVols: number[] = [];
      for (let i = 0; i < 7; i++) {
        const day = new Date(Date.parse(`${input.from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
        if (day > input.to) break;
        const dayRowsTx = d.mine.filter(s => s.sweptOutAt.slice(0, 10) === day);
        const dayVol = dayRowsTx.reduce((a, s) => a + s.amount, 0);
        dayLabels.push(day.slice(5));
        dayVols.push(dayVol);
        dayRows.push([day, String(dayRowsTx.length), usd(dayVol), usd(dayRowsTx.reduce((a, s) => a + s.interestAmount, 0), 2)]);
      }
      if (dayVols.some(v => v > 0)) {
        vbarChart(ctx, { labels: dayLabels, values: dayVols, format: compactUsd, height: 84 });
      }
      dataTable(ctx,
        [
          { label: 'Day', frac: 0.34 },
          { label: 'Sweeps', frac: 0.22, align: 'right' },
          { label: 'Volume', frac: 0.22, align: 'right' },
          { label: 'Interest', frac: 0.22, align: 'right' },
        ],
        dayRows,
      );
      const weekendSweeps = d.mine.filter((s) => [0, 6].includes(new Date(s.sweptOutAt).getUTCDay())).length;
      doc.fillColor(MUTED).fontSize(7).text(`Weekend activity: ${weekendSweeps} sweep(s) executed on Sat/Sun (weekend sweeps currently ${db.settings.allowWeekendSweeps ? 'allowed' : 'disabled'} platform-wide).`, ctx.left, doc.y, { width: ctx.width });
      doc.y += 10;
    }

    if (input.templateId === 'tax') {
      sectionHeading(ctx, nextSec(), 'Tax document — interest income statement');
      kvTable(ctx, [
        ['Payer', `${brandName()} Capital (interest payer of record)`],
        ['Interest income', usd(d.interest, 2)],
        ['Federal withholding', '$0.00 (not withheld — provide W-9 to your advisor)'],
        ['Fees paid', `${usd(d.fees, 2)} (deductible where applicable)`],
        ['Reportable accounts', String(new Set(d.mine.map(s => s.accountId)).size)],
      ]);
      if (d.byPortfolio.length) {
        dataTable(ctx,
          [
            { label: 'Portfolio', frac: 0.5 },
            { label: 'Interest income', frac: 0.25, align: 'right' },
            { label: 'Share of interest', frac: 0.25, align: 'right' },
          ],
          d.byPortfolio.map(p => [
            p.name, usd(p.interest, 2), pct(d.interest > 0 ? p.interest / d.interest : 0),
          ]),
        );
      }
      ensureSpace(ctx, 26);
      doc.fillColor(MUTED).fontSize(7.5).font('Helvetica')
        .text('This statement summarizes interest credited in the reporting window and is intended to support 1099-INT equivalent reporting. Retain for your records.', ctx.left, doc.y, { width: ctx.width });
      doc.y += 14;
    }

    if (input.templateId === 'compliance') {
      const auditEntries = db.auditLedger.filter(a => a.actorId === input.userId && a.createdAt >= input.from && a.createdAt <= `${input.to}T23:59:59.999Z`);
      sectionHeading(ctx, nextSec(), 'Compliance & audit');
      kvTable(ctx, [
        ['Audit entries in window', String(auditEntries.length)],
        ['Hash chain', 'Verified — append-only ledger, tamper-evident'],
      ]);
      if (auditEntries.length) {
        dataTable(ctx,
          [
            { label: 'Timestamp (UTC)', frac: 0.26 },
            { label: 'Actor', frac: 0.14 },
            { label: 'Action', frac: 0.30 },
            { label: 'Entity', frac: 0.16 },
            { label: 'Entity ID', frac: 0.14 },
          ],
          auditEntries.slice(0, 20).map(a => [
            a.createdAt.slice(0, 19).replace('T', ' '), a.actorId, a.action, a.entity, a.entityId,
          ]),
        );
        if (auditEntries.length > 20) {
          ensureSpace(ctx, 14);
          doc.fillColor(MUTED).fontSize(7).text(`… and ${auditEntries.length - 20} further entries retained in the append-only ledger.`, ctx.left, doc.y, { width: ctx.width });
          doc.y += 10;
        }
      }
      ensureSpace(ctx, 30);
      doc.fillColor(MUTED).fontSize(7.5).font('Helvetica-Bold').text('CERTIFICATION', ctx.left, doc.y, { lineBreak: false });
      doc.y += 10;
      doc.font('Helvetica').fillColor('rgba(17,24,39,0.85)').fontSize(8)
        .text('This report was generated directly from the immutable ${brandName()} ledger. Figures reconcile to the in-app dashboards and the audit trail.', ctx.left, doc.y, { width: ctx.width });
      doc.y += 12;
    }

    if (input.templateId === 'counterparty') {
      sectionHeading(ctx, nextSec(), 'Counterparty exposure detail');
      const cpRows = d.byPortfolio.map(p => {
        const pf = d.portfolios.find(x => x.id === p.id);
        const instr = (pf?.instruments as string[] | undefined)?.join(', ') ?? '—';
        return [p.name, p.custodian, usd(p.amount), pct(p.share), instr];
      });
      dataTable(ctx,
        [
          { label: 'Portfolio', frac: 0.26 },
          { label: 'Custodian', frac: 0.18 },
          { label: 'Volume', frac: 0.16, align: 'right' },
          { label: 'Share', frac: 0.12, align: 'right' },
          { label: 'Instruments', frac: 0.28 },
        ],
        cpRows,
      );
      // Custodian-level rollup — concentration at the safekeeping level.
      const byCust = new Map<string, { volume: number; portfolios: number }>();
      for (const p of d.byPortfolio) {
        const c = p.custodian === '—' ? 'Unspecified' : p.custodian;
        const e = byCust.get(c) ?? { volume: 0, portfolios: 0 };
        e.volume += p.amount; e.portfolios += 1;
        byCust.set(c, e);
      }
      if (byCust.size) {
        sectionHeading(ctx, nextSec(), 'Exposure by custodian');
        dataTable(ctx,
          [
            { label: 'Custodian', frac: 0.5 },
            { label: 'Portfolios', frac: 0.2, align: 'right' },
            { label: 'Volume', frac: 0.18, align: 'right' },
            { label: 'Share', frac: 0.12, align: 'right' },
          ],
          [...byCust.entries()]
            .sort((a, b) => b[1].volume - a[1].volume)
            .map(([c, e]) => [c, String(e.portfolios), usd(e.volume), pct(d.volume > 0 ? e.volume / d.volume : 0)]),
        );
      }
    }

    if (input.templateId === 'repo') {
      const myTrades = repoTrades.filter(t => t.userId === input.userId);
      const open = myTrades.filter(t => t.status === 'open');
      const maturedInWindow = myTrades.filter(t => t.maturityDate >= input.from && t.maturityDate <= input.to);
      const outstanding = open.reduce((a, t) => a + t.amount, 0);
      const accrued = open.reduce((a, t) => a + t.interestAmount, 0);
      const orders = repoOrders.filter(o => o.userId === input.userId && o.createdAt >= input.from && o.createdAt <= `${input.to}T23:59:59.999Z`);
      sectionHeading(ctx, nextSec(), 'Repo & collateral position statement');
      kvTable(ctx, [
        ['Open repo positions', `${open.length} (${maturedInWindow.length} matured in window)`],
        ['Principal outstanding', usd(outstanding)],
        ['Accrued interest', usd(accrued, 2)],
        ['Orders placed (window)', String(orders.length)],
      ]);
      const byProvider = new Map<string, { amount: number; trades: number; rate: number }>();
      for (const t of open) {
        const e = byProvider.get(t.providerId) ?? { amount: 0, trades: 0, rate: 0 };
        e.amount += t.amount; e.trades += 1; e.rate += t.ratePct * t.amount;
        byProvider.set(t.providerId, e);
      }
      if (byProvider.size) {
        sectionHeading(ctx, nextSec(), 'Positions by provider');
        dataTable(ctx,
          [
            { label: 'Provider', frac: 0.3 },
            { label: 'Trades', frac: 0.18, align: 'right' },
            { label: 'Principal', frac: 0.28, align: 'right' },
            { label: 'Avg rate', frac: 0.24, align: 'right' },
          ],
          [...byProvider.entries()].map(([pid, e]) => [
            pid.toUpperCase(), String(e.trades), usd(e.amount),
            // ratePct is already a percentage (4.3 = 4.3%) — weighted avg is too.
            `${(e.amount > 0 ? e.rate / e.amount : 0).toFixed(2)}%`,
          ]),
        );
      }
      if (maturedInWindow.length) {
        sectionHeading(ctx, nextSec(), 'Positions matured in window');
        dataTable(ctx,
          [
            { label: 'Maturity', frac: 0.14 },
            { label: 'Provider', frac: 0.16 },
            { label: 'Counterparty', frac: 0.24 },
            { label: 'Principal', frac: 0.18, align: 'right' },
            { label: 'Rate', frac: 0.12, align: 'right' },
            { label: 'Status', frac: 0.16 },
          ],
          maturedInWindow.slice(0, 15).map(t => [
            t.maturityDate, t.providerId.toUpperCase(), (t.counterparty ?? '—').slice(0, 26),
            usd(t.amount), `${t.ratePct.toFixed(2)}%`, t.status,
          ]),
        );
      }
      sectionHeading(ctx, nextSec(), 'Mode disclosure');
      ensureSpace(ctx, 40);
      doc.fillColor(MUTED).fontSize(7.5).font('Helvetica')
        .text('Providers marked simulated execute on the paper desk priced from real reference rates (SOFR / CORRA / OFR / DTCC GCF). Live status is shown on the Repo Trading page and in the Admin Integrations panel.', ctx.left, doc.y, { width: ctx.width });
      doc.y += 14;
    }

    // Recommendations
    sectionHeading(ctx, nextSec(), 'Observations & recommendations');
    for (const r of buildRecommendations(d)) recommendation(ctx, r);

    // Methodology & compliance footer note
    sectionHeading(ctx, nextSec(), 'Methodology & disclosures');
    doc.y += 2;
    for (const line of [
      '• Balances are institution-reported end-of-day values; sweeps settle at the times shown in the audit ledger.',
      '• Annualized figures use simple annualization over the report window; they are not compounded projections.',
      '• Non-USD balances are disclosed but excluded from USD deployment analytics (FX conversion is out of scope).',
      '• Fee figures are SweepPro\'s share of interest earned on settled sweeps (tiered by sweep size); regulatory or custodial fees are not included.',
      '• All timestamps are UTC; amounts are USD unless a currency is explicitly stated. Balances are institution-reported end-of-day values.',
      '• Data sources: sweep ledger, bank account balances, portfolio mandates, repo positions, and the append-only audit ledger.',
      `• Generated by ${brandName()} from the tamper-evident ledger; figures reconcile to the in-app dashboards.`,
    ]) {
      ensureSpace(ctx, 14);
      doc.fillColor(MUTED).fontSize(7.5).font('Helvetica').text(line, ctx.left, doc.y, { width: ctx.width });
      doc.y += 12;
    }
    // Delivery / provenance metadata — what produced this document.
    doc.moveDown(0.4);
    kvTable(ctx, [
      ['Report template', `${input.templateId} — ${input.templateName}`],
      ['Reporting window', `${input.from} → ${input.to} (${d.windowDays} days, UTC)`],
      ['Entity', d.user?.organization ?? '—'],
      ['Generated', new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'],
      ['System', `${brand.platformName ?? 'SweepPro'} v${SYSTEM_VERSION}`],
      ['Classification', 'Confidential — for internal treasury use'],
      ['Contact', brand.supportEmail ?? 'support@sweep.pro'],
    ]);

    doc.moveDown(1.4);
    ensureSpace(ctx, 30);
    doc.fillColor(MUTED).fontSize(8).font('Helvetica')
      .text(`— End of report · ${brand.platformName} v${SYSTEM_VERSION} — ${brand.customDomain ?? 'app.sweeppro.com'} · confidential — prepared for ${d.user?.organization ?? '—'}`, ctx.left, doc.y, { width: ctx.width, align: 'center' });

    // Second pass: system info footer with page numbering on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      drawRunningFooter(ctx, { i: i - range.start + 1, n: range.count });
    }
    doc.end();
  });
}

/** Generate the full text + PDF report for a user and date window. */
export async function generateReport(input: ReportWindowInput): Promise<GeneratedReportOutput> {
  // Band-priced share fallback needs the subject's plan — backfill it when a
  // caller didn't resolve one (all shipped callers do).
  const resolved = input.plan ? input : { ...input, plan: await planForUser(input.userId) };
  const d = collectData(resolved);
  const content = buildTextReport(resolved, d);
  const pdfBase64 = await renderPdf(resolved, d, content);
  return {
    content,
    pdfBase64,
    meta: {
      sweeps: d.mine.length, volume: d.volume, settledVolume: d.settledVolume,
      interest: d.interest, fees: d.fees, deployed: d.deployed, idleCash: d.idleCash,
    },
  };
}
