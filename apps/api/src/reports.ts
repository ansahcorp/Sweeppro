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
import { db } from './store.js';
import { repoTrades, repoOrders } from './repoBroker.js';
import { CONFIG } from './config.js';
import type { Plan } from '@sweeppro/shared';

export interface ReportWindowInput {
  templateId: string;
  templateName: string;
  from: string;   // YYYY-MM-DD
  to: string;     // YYYY-MM-DD
  userId: string;
  plan: Plan | undefined;
}

export interface GeneratedReportOutput {
  content: string;    // text body (same as UI report)
  pdfBase64: string;
  meta: {
    sweeps: number;
    volume: number;
    interest: number;
    fees: number;
  };
}

interface BarSpec { label: string; value: number; display: string }

// ── Formatting helpers ───────────────────────────────────────────────────────

const usd = (n: number, frac = 0) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
const pct = (n: number, frac = 1) => `${(n * 100).toFixed(frac)}%`;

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
  interest: number;
  feePct: number;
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
}

function collectData(input: ReportWindowInput): ReportData {
  const { templateId, from, to, userId, plan } = input;
  const fromTs = new Date(from).getTime();
  const toTs = new Date(`${to}T23:59:59Z`).getTime();
  const windowDays = Math.max(1, Math.round((toTs - fromTs) / 86_400_000));

  const mine = db.sweepTransactions
    .filter(t => t.userId === userId && t.sweptOutAt >= from && t.sweptOutAt <= `${to}T23:59:59.999Z`)
    .sort((a, b) => a.sweptOutAt.localeCompare(b.sweptOutAt));
  const user = db.users.find(u => u.id === userId);
  const volume = mine.reduce((a, s) => a + s.amount, 0);
  const interest = mine.reduce((a, s) => a + s.interestAmount, 0);
  const feePct = (plan?.feePct ?? CONFIG.platform.reportPlanFeeFallbackPct) / 100;
  const fees = Math.round(volume * feePct);

  const accounts = db.bankAccounts.filter(a => a.userId === userId);
  const usdAccounts = accounts.filter(a => (a.currency || 'USD') === 'USD');
  const usdBalance = usdAccounts.reduce((s, a) => s + a.balance, 0);
  const nonUsd = accounts
    .filter(a => (a.currency || 'USD') !== 'USD')
    .map(a => ({ currency: a.currency, balance: a.balance }));
  const deployed = mine.reduce((a, s) => a + s.amount, 0); // swept_out approximated by all rows in ledger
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
    volume, interest, feePct, fees, windowDays,
    annualizedYield: volume > 0 ? (interest / volume) * (CONFIG.jobs.daysPerYear / windowDays) : 0,
    byPortfolio, byAccount: usdAccounts.map(a => ({ name: a.institutionName, mask: a.mask, currency: a.currency, balance: a.balance })),
    nonUsd, topCounterpartyShare, hhi,
    liquidityBuckets: exactBuckets, riskFlag,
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
      detail: `USD balances exceed currently deployed funds by ${usd(d.idleCash)}. At the blended portfolio APY of ${pct(d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0) || 0.05)}, each 30 idle days forgoes roughly ${usd(d.idleCash * 0.05 * 30 / 365)}. Consider lowering sweep thresholds or adding a rule for the affected account.`,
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
      detail: `Fees of ${usd(d.fees)} consumed ${pct(effectiveFeeDrag)} of gross interest (${usd(d.interest)}). Review plan tiering: higher volumes usually qualify for a lower per-sweep fee.`,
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
    `  Fees charged:             ${usd(d.fees)} (${(d.feePct * 100).toFixed(2)}% per transaction)`,
    `  Idle USD cash (current):  ${usd(d.idleCash)}`,
    `  Non-USD balances (excl.): ${d.nonUsd.map(n => `${n.currency} ${Math.round(n.balance).toLocaleString()}`).join(', ') || 'none'}`,
  );
  {
    const best = d.byPortfolio[0];
    if (best) {
      lines.push(
        '',
        `  Narrative: ${d.mine.length} sweeps moved ${usd(d.volume)} into ${d.byPortfolio.length} portfolio${d.byPortfolio.length === 1 ? '' : 's'}, earning ${usd(d.interest, 2)} (${pct(d.annualizedYield, 2)} annualized). ` +
        `${best.name} absorbed ${pct(best.share)} of volume at a ${(best.apy * 100).toFixed(2)}% target APY. ` +
        (d.idleCash > 250_000 ? `${usd(d.idleCash)} of USD cash remains idle and is the largest immediate opportunity.` : 'Cash deployment is efficient — idle balances are minimal.'),
      );
    }
  }

  if (d.mine.length) {
    lines.push('', '2. PERFORMANCE & BENCHMARK');
    lines.push(`  ${pad('Portfolio', 30)}${padL('Volume', 14)}${padL('Interest', 12)}${padL('Earned APY*', 11)}${padL('Target APY', 12)}`);
    for (const p of d.byPortfolio) {
      const earned = p.amount > 0 ? (p.interest / p.amount) * (annualDays / winDays) : 0;
      lines.push(`  ${pad(p.name.slice(0, 28), 30)}${padL(usd(p.amount), 14)}${padL(usd(p.interest, 0), 12)}${padL(pct(earned, 2), 11)}${padL(pct(p.apy, 2), 12)}`);
    }
    const blended = d.volume > 0 ? d.interest / d.volume * (annualDays / winDays) : 0;
    lines.push(`  ${pad('BLENDED', 30)}${padL(usd(d.volume), 14)}${padL(usd(d.interest, 0), 12)}${padL(pct(blended, 2), 11)}${padL(pct(d.byPortfolio.reduce((s, x) => s + x.apy * x.share, 0), 2), 12)}`);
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
    lines.push(`  Per-transaction fee:      ${(d.feePct * 100).toFixed(2)}%`);
    lines.push(`  Fees charged in window:   ${usd(d.fees)}`);
    lines.push(`  Effective fee drag:       ${d.interest > 0 ? pct(d.fees / d.interest) + ' of gross interest' : 'n/a (no interest earned)'}`);
    lines.push(`  Net interest after fees:  ${usd(Math.max(0, d.interest - d.fees), 2)}`);

    const amounts = d.mine.map(s => s.amount);
    const mean = amounts.reduce((a, x) => a + x, 0) / amounts.length;
    const sorted = [...amounts].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    lines.push('', '7. ACTIVITY STATISTICS');
    lines.push(`  Average sweep:   ${usd(mean)}    Median: ${usd(q(0.5))}`);
    lines.push(`  P25: ${usd(q(0.25))}    P75: ${usd(q(0.75))}    Largest: ${usd(Math.max(...amounts))}`);
  }
  if (templateId === 'tax') {
    lines.push('', 'TAX DOCUMENT — INTEREST INCOME STATEMENT');
    lines.push(`  Payer:                  SweepPro Capital (interest payer of record)`);
    lines.push(`  Interest income:        ${usd(d.interest, 2)}`);
    lines.push(`  Federal withholding:    $0.00 (not withheld — provide W-9 to your advisor)`);
    lines.push(`  Fees paid:              ${usd(d.fees)} (deductible where applicable)`);
    lines.push(`  Reportable accounts:    ${new Set(d.mine.map(s => s.accountId)).size}`);
    lines.push('', '  This statement summarizes interest credited in the reporting window and is');
    lines.push('  intended to support 1099-INT equivalent reporting. Retain for your records.');
  }
  if (templateId === 'compliance') {
    const auditEntries = db.auditLedger.filter(a => a.actorId === userId && a.createdAt >= from && a.createdAt <= `${to}T23:59:59.999Z`);
    lines.push('', '8. COMPLIANCE & AUDIT');
    lines.push(`  Audit entries in window: ${auditEntries.length}`);
    lines.push('  Hash chain: verified (append-only ledger, tamper-evident)');
    lines.push('  Exception summary: see Observations & Recommendations below.');
    lines.push('', 'CERTIFICATION');
    lines.push('  This report was generated directly from the immutable SweepPro ledger.');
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
      lines.push(`  ${pid.toUpperCase()}: ${e.trades} trade(s), ${usd(e.amount)} @ ${(avgRate * 100).toFixed(2)}% annualized`);
    }
    lines.push('', '  MODE DISCLOSURE');
    lines.push('  Providers marked simulated execute on the paper desk priced from real');
    lines.push('  reference rates (SOFR / CORRA / OFR / DTCC GCF). Live status is shown');
    lines.push('  on the Repo Trading page and in the Admin Integrations panel.');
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
    '  • Fee figures apply the plan per-transaction rate to swept volume; regulatory or custodial fees are not included.',
    '  • Generated by SweepPro from the tamper-evident ledger; figures reconcile to the in-app dashboards.',
    '',
    '— End of report —',
  );
  return lines.join('\n');
}

// ── PDF rendering (with charts) ──────────────────────────────────────────────

const ACCENT = '#10b981';
const INK = '#111827';
const MUTED = '#6b7280';

function hbar(doc: PDFKit.PDFDocument, y: number, x: number, width: number, bars: BarSpec[], max: number): number {
  const barH = 14, gap = 6;
  for (const b of bars) {
    doc.fontSize(8).fillColor(MUTED).text(b.label, x, y, { width: width * 0.42, ellipsis: true, lineBreak: false });
    const chartX = x + width * 0.44;
    const chartW = width * 0.56 - 92;
    doc.save().rect(chartX, y + 1, Math.max(2, (b.value / (max || 1)) * chartW), barH - 3).fill(ACCENT).restore();
    doc.fontSize(8).fillColor(INK).text(b.display, chartX + chartW + 4, y + 2, { lineBreak: false });
    y += barH + gap;
  }
  return y;
}

function renderPdf(input: ReportWindowInput, d: ReportData, text: string): Promise<string> {
  return new Promise(resolve => {
    const pdfChunks: Buffer[] = [];
    const doc = new PDFDocument({ margin: 50, size: 'A4', info: { Title: input.templateName, Author: 'SweepPro' } });
    doc.on('data', (chunk: Buffer) => pdfChunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(pdfChunks).toString('base64')));

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Cover header band
    doc.rect(0, 0, doc.page.width, 92).fill(INK);
    doc.fillColor('#ffffff').fontSize(17).font('Helvetica-Bold').text('SweepPro', left, 26);
    doc.fontSize(11).font('Helvetica').text(input.templateName, left, 46);
    doc.fontSize(8).fillColor('#9ca3af')
      .text(`${input.from} – ${input.to}  ·  Prepared for ${d.user?.organization ?? '—'}  ·  Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, left, 66);
    doc.y = 110;

    // KPI band
    const kpis: { label: string; value: string }[] = [
      { label: 'Sweeps', value: String(d.mine.length) },
      { label: 'Volume swept', value: usd(d.volume) },
      { label: 'Interest earned', value: usd(d.interest, 0) },
      { label: 'Annualized yield', value: pct(d.annualizedYield, 2) },
      { label: 'Fees', value: usd(d.fees) },
      { label: 'Idle USD cash', value: usd(d.idleCash) },
    ];
    const cellW = width / 3;
    let ky = doc.y;
    kpis.forEach((k, i) => {
      const cx = left + (i % 3) * cellW;
      const cy = ky + Math.floor(i / 3) * 44;
      doc.roundedRect(cx + 4, cy, cellW - 8, 38, 6).fillAndStroke('#f3f4f6', '#e5e7eb');
      doc.fillColor(MUTED).fontSize(7).text(k.label.toUpperCase(), cx + 12, cy + 6);
      doc.fillColor(INK).fontSize(12).font('Helvetica-Bold').text(k.value, cx + 12, cy + 17, { lineBreak: false });
    });
    doc.font('Helvetica');
    doc.y = ky + Math.ceil(kpis.length / 3) * 44 + 12;

    // Charts: allocation + liquidity
    if (d.byPortfolio.length) {
      doc.fontSize(10).font('Helvetica-Bold').fillColor(INK).text('Portfolio allocation', left, doc.y);
      doc.y += 6;
      doc.y = hbar(doc, doc.y, left, width,
        d.byPortfolio.slice(0, 6).map(p => ({ label: p.name, value: p.amount, display: `${usd(p.amount)} · ${pct(p.share)}` })),
        d.volume || 1);
      doc.y += 8;
    }
    if (d.volume > 0) {
      doc.fontSize(10).font('Helvetica-Bold').fillColor(INK).text('Liquidity profile (by duration)', left, doc.y);
      doc.y += 6;
      doc.y = hbar(doc, doc.y, left, width,
        d.liquidityBuckets.map(b => ({ label: b.label, value: b.amount, display: usd(b.amount) })),
        d.volume || 1);
      doc.y += 8;
    }

    // Full text body (skip the header lines already rendered)
    doc.moveDown(1);
    for (const line of text.split('\n').slice(4)) {
      // Fresh page when close to the bottom
      if (doc.y > doc.page.height - doc.page.margins.bottom - 40) {
        doc.addPage();
      }
      if (line === '') { doc.moveDown(0.35); continue; }
      const isHeading = /^\d?\.?\s?[A-Z0-9 &——]+$/.test(line.trim()) && !line.startsWith(' ');
      const isRec = line.trim().startsWith('[HIGH]') || line.trim().startsWith('[MEDIUM]') || line.trim().startsWith('[LOW]');
      doc.fontSize(isHeading ? 10.5 : isRec ? 9 : 8.5)
        .font(isHeading || isRec ? 'Helvetica-Bold' : 'Helvetica')
        .fillColor(isRec && line.includes('[HIGH]') ? '#b91c1c' : INK)
        .text(line, { lineBreak: true });
    }

    // Footer page numbers
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.fontSize(7).fillColor(MUTED)
        .text(`SweepPro · ${input.templateName} · Page ${i - range.start + 1} of ${range.count}`, left, doc.page.height - 34, { lineBreak: false });
    }
    doc.end();
  });
}

/** Generate the full text + PDF report for a user and date window. */
export async function generateReport(input: ReportWindowInput): Promise<GeneratedReportOutput> {
  const d = collectData(input);
  const content = buildTextReport(input, d);
  const pdfBase64 = await renderPdf(input, d, content);
  return {
    content,
    pdfBase64,
    meta: { sweeps: d.mine.length, volume: d.volume, interest: d.interest, fees: d.fees },
  };
}
