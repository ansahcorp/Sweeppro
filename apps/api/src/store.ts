import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { CONFIG } from './config.js';
import {
  AiSuggestion, AnomalyAlert, ApiKeyInfo, AuditEntry, AuditEvent, BankAccount, BillingInfo, Plan,
  MonitorStage, MoneyInstruction, OnboardingApplication, OnboardingCheck, Portfolio, PortfolioAnalytics, SweepRule, SweepTransaction, User,
  Wallet, WalletTransaction, PlatformSettings, WebhookInfo,
} from '@sweeppro/shared';

// Cryptographic SHA-256 hash for the audit chain and transaction integrity
export function sha(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function daysAgo(n: number): Date { return new Date(Date.now() - n * 86400_000); }
function pad(n: number): string { return n.toString().padStart(2, '0'); }
function iso(d: Date): string { return d.toISOString(); }

const users: User[] = [
  { id: 'u1', name: 'Amara Okafor', email: 'user@sweep.pro', role: 'user', organization: 'Northwind Trading Co.', createdAt: iso(daysAgo(220)), status: 'active' },
  { id: 'u2', name: 'Daniel Reyes', email: 'user2@sweep.pro', role: 'user', organization: 'Helios Manufacturing', createdAt: iso(daysAgo(140)), status: 'active' },
  { id: 'u5', name: 'Elena Petrova', email: 'applicant@sweep.pro', role: 'user', organization: 'Aurora Commodities Ltd', createdAt: iso(daysAgo(2)), status: 'onboarding' },
  { id: 'm1', name: 'Priya Nair', email: 'manager@sweep.pro', role: 'liquidity_manager', organization: 'SweepPro Capital Desk', createdAt: iso(daysAgo(400)), status: 'active' },
  { id: 'a1', name: 'Grace Chen', email: 'admin@sweep.pro', role: 'admin', organization: 'SweepPro', createdAt: iso(daysAgo(500)), status: 'active' },
];

export const passwords: Record<string, string> = {
  'user@sweep.pro': bcrypt.hashSync('demo1234', 10),
  'user2@sweep.pro': bcrypt.hashSync('demo1234', 10),
  'applicant@sweep.pro': bcrypt.hashSync('demo1234', 10),
  'manager@sweep.pro': bcrypt.hashSync('demo1234', 10),
  'admin@sweep.pro': bcrypt.hashSync('demo1234', 10),
};

const passedCheck = (id: string, stage: number, label: string, detail: string): OnboardingCheck => ({
  id, stage, label, status: 'passed', detail, checkedAt: iso(daysAgo(1)),
});

export const onboardingApplications: OnboardingApplication[] = [
  {
    id: 'ob1', userId: 'u1', status: 'approved', entityType: 'individual', country: 'United States',
    personal: {
      fullLegalName: 'Amara Okafor', dateOfBirth: '1988-04-14', nationality: 'United States',
      residentialAddress: '425 Market Street, San Francisco, CA', taxId: '***-**-0192',
      idType: 'passport', idNumber: 'P••••4821', sourceOfFunds: 'Corporate treasury income and investment proceeds',
      isPep: false,
    },
    documents: [
      { id: 'doc1', category: 'government_id', name: 'passport.pdf', size: 812_400, uploadedAt: iso(daysAgo(215)), sha256: sha('ob1-passport'), status: 'verified' },
      { id: 'doc2', category: 'proof_of_address', name: 'utility-bill.pdf', size: 281_300, uploadedAt: iso(daysAgo(215)), sha256: sha('ob1-address'), status: 'verified' },
      { id: 'doc3', category: 'selfie', name: 'liveness-check.png', size: 1_240_000, uploadedAt: iso(daysAgo(215)), sha256: sha('ob1-selfie'), status: 'verified' },
    ],
    checks: [
      passedCheck('oc1', 2, 'Document authenticity', 'ID forensic analysis passed'),
      passedCheck('oc2', 2, 'Identity match', 'Biometric match confidence 98.7%'),
      passedCheck('oc3', 2, 'Sanctions screening', 'No sanctions or watchlist match'),
      passedCheck('oc4', 2, 'Address verification', 'Address confirmed within 90 days'),
      passedCheck('oc5', 5, 'Bank account ownership', 'Account holder matches verified identity'),
    ],
    riskScore: 14, riskTier: 1, requiresEdd: false, bankAccountHolder: 'Amara Okafor', bankVerified: true,
    submittedAt: iso(daysAgo(215)), reviewedBy: 'Automated Compliance Engine', reviewedAt: iso(daysAgo(214)),
    reviewNotes: 'Tier 1 standard due diligence approved.', nextVerificationDue: iso(daysAgo(-150)),
    createdAt: iso(daysAgo(216)), updatedAt: iso(daysAgo(214)),
  },
  {
    id: 'ob5', userId: 'u5', status: 'edd_review', entityType: 'corporate', country: 'United Kingdom',
    corporate: {
      legalName: 'Aurora Commodities Ltd', registrationNumber: 'AC-884120', incorporationJurisdiction: 'United Kingdom',
      registeredAddress: '25 Old Broad Street, London', operatingAddress: '25 Old Broad Street, London',
      industry: 'Commodity trading', foundedYear: 2025, expectedMonthlyVolume: 12_000_000,
      sourceOfFunds: 'Commodity trading revenue', corporateStructure: 'Two-layer holding structure',
      beneficialOwners: [
        { name: 'Elena Petrova', ownershipPct: 65, nationality: 'United Kingdom', address: 'London, UK', isPep: true },
        { name: 'Sofia Marin', ownershipPct: 35, nationality: 'Bulgaria', address: 'Sofia, Bulgaria', isPep: false },
      ],
      authorizedSignatories: 'Elena Petrova, Sofia Marin', boardResolutionConfirmed: true,
    },
    documents: [
      { id: 'doc51', category: 'incorporation', name: 'certificate-of-incorporation.pdf', size: 512_000, uploadedAt: iso(daysAgo(1)), sha256: sha('ob5-incorporation'), status: 'verified' },
      { id: 'doc52', category: 'ownership', name: 'beneficial-ownership-chart.pdf', size: 421_000, uploadedAt: iso(daysAgo(1)), sha256: sha('ob5-ownership'), status: 'verified' },
      { id: 'doc53', category: 'authority', name: 'board-resolution.pdf', size: 322_000, uploadedAt: iso(daysAgo(1)), sha256: sha('ob5-authority'), status: 'pending' },
      { id: 'doc54', category: 'financials', name: 'source-of-funds-pack.zip', size: 1_920_000, uploadedAt: iso(daysAgo(1)), sha256: sha('ob5-financials'), status: 'pending' },
    ],
    checks: [
      passedCheck('oc51', 2, 'Document authenticity', 'Corporate registry documents validated'),
      passedCheck('oc52', 2, 'Entity registry verification', 'Entity active and in good standing'),
      passedCheck('oc53', 2, 'Sanctions screening', 'No confirmed sanctions match'),
      { id: 'oc54', stage: 2, label: 'PEP screening', status: 'flagged', detail: 'Beneficial owner is a politically exposed person — EDD required', checkedAt: iso(daysAgo(1)) },
      { id: 'oc55', stage: 2, label: 'Adverse media screening', status: 'flagged', detail: 'Commodity sanctions coverage requires manual review', checkedAt: iso(daysAgo(1)) },
    ],
    riskScore: 82, riskTier: 3, requiresEdd: true, bankVerified: false,
    submittedAt: iso(daysAgo(1)), createdAt: iso(daysAgo(2)), updatedAt: iso(daysAgo(1)),
  },
];

export const bankAccounts: BankAccount[] = [
  { id: 'ba1', userId: 'u1', provider: 'plaid', institutionName: 'First Republic', accountName: 'Operating', mask: '4471', currency: 'USD', balance: 1_284_500, linkedAt: iso(daysAgo(180)), mode: 'simulated', health: 'healthy', lastSyncAt: iso(daysAgo(0)), purpose: ['source', 'destination'], dailyTransferLimit: 2_000_000, monthlyTransferLimit: 10_000_000, singleTransferLimit: 500_000, verified: true },
  { id: 'ba2', userId: 'u1', provider: 'mono', institutionName: 'GTBank', accountName: 'NGN Reserve', mask: '9012', currency: 'NGN', balance: 96_400_000, linkedAt: iso(daysAgo(90)), mode: 'simulated', health: 'attention', lastSyncAt: iso(daysAgo(2)), purpose: ['source'], dailyTransferLimit: 100_000_000, monthlyTransferLimit: 400_000_000, singleTransferLimit: 25_000_000, verified: true },
  { id: 'ba3', userId: 'u2', provider: 'salt_edge', institutionName: 'Barclays', accountName: 'Treasury GBP', mask: '2231', currency: 'GBP', balance: 740_000, linkedAt: iso(daysAgo(60)), mode: 'simulated', health: 'healthy', lastSyncAt: iso(daysAgo(0)), purpose: ['source', 'destination'], dailyTransferLimit: 1_000_000, monthlyTransferLimit: 5_000_000, singleTransferLimit: 250_000, verified: true },
];

export const portfolios: Portfolio[] = [
  { id: 'p1', name: 'Liquid Alpha MMF', code: 'LAMMF', type: 'money_market', managerId: 'm1', targetApy: 0.051, riskLevel: 'low', riskScore: 2, capacity: 50_000_000, utilized: 31_500_000, minInvestment: 10_000, maxPerClient: 5_000_000, softClosePct: 90, liquidityDays: 1, instruments: ['T-Bills', 'Commercial Paper', 'Repo'], strategy: 'Preserve principal with overnight T-bill and repo laddering; returns credited daily.', minCreditRating: 'AA+', avgDurationDays: 7, managementFeePct: 0.25, exitFeePct: 0, benchmark: 'ICE BofA 0-3 Month T-Bill Index', custodian: 'State Street Bank', investorCount: 127, status: 'open' },
  { id: 'p2', name: 'Sovereign Bond Ladder', code: 'SBOND', type: 'bonds', managerId: 'm1', targetApy: 0.062, riskLevel: 'medium', riskScore: 4, capacity: 30_000_000, utilized: 12_800_000, minInvestment: 50_000, maxPerClient: 5_000_000, softClosePct: 90, liquidityDays: 7, instruments: ['US Treasuries', 'UK Gilts', 'Corporate Bonds'], strategy: 'Laddered sovereign duration targeting benchmark +60bps with weekly liquidity.', minCreditRating: 'AA', avgDurationDays: 90, managementFeePct: 0.3, exitFeePct: 0.1, benchmark: 'Bloomberg US Treasury Index', custodian: 'Northern Trust', investorCount: 64, status: 'open' },
  { id: 'p3', name: 'Short Duration Credit', code: 'SDC', type: 'short_term', managerId: 'm1', targetApy: 0.068, riskLevel: 'medium', riskScore: 5, capacity: 20_000_000, utilized: 9_200_000, minInvestment: 25_000, maxPerClient: 3_000_000, softClosePct: 85, liquidityDays: 3, instruments: ['A-Rated CP', 'CDs', 'Floating Rate Notes'], strategy: 'A-rated commercial paper and FRNs; credit research-driven, 3-day liquidity window.', minCreditRating: 'A', avgDurationDays: 45, managementFeePct: 0.35, exitFeePct: 0.1, benchmark: 'ICE BofA 1-3 Month CP Index', custodian: 'State Street Bank', investorCount: 43, status: 'open' },
  { id: 'p4', name: 'Overnight Treasury Sweep', code: 'ONTS', type: 'treasury', managerId: 'm1', targetApy: 0.047, riskLevel: 'low', riskScore: 1, capacity: 100_000_000, utilized: 44_000_000, minInvestment: 5_000, maxPerClient: 10_000_000, softClosePct: 95, liquidityDays: 1, instruments: ['ON Repo', 'T-Bill Overnight'], strategy: 'Pure overnight: repo and T-bill roll with same-day settlement.', minCreditRating: 'AA+', avgDurationDays: 1, managementFeePct: 0.15, exitFeePct: 0, benchmark: 'Effective Fed Funds Rate', custodian: 'BNY Mellon', investorCount: 210, status: 'open' },
];

export const sweepRules: SweepRule[] = [
  { id: 'r1', userId: 'u1', name: 'Daily Excess Cash Sweep', accountId: 'ba1', portfolioId: 'p1', allocations: [{ portfolioId: 'p1', percent: 60 }, { portfolioId: 'p2', percent: 40 }], triggerType: 'threshold', threshold: 500_000, minBalance: 250_000, maxSweepAmount: 500_000, schedule: 'daily', timeOfDay: '18:00', weekdaysOnly: true, retainBuffer: 250_000, riskTolerance: 'conservative', active: true, createdAt: iso(daysAgo(120)), lastRunAt: iso(daysAgo(1)) },
  { id: 'r2', userId: 'u1', name: 'NGN Weekly Reserve Sweep', accountId: 'ba2', portfolioId: 'p4', allocations: [{ portfolioId: 'p4', percent: 100 }], triggerType: 'hybrid', threshold: 50_000_000, minBalance: 20_000_000, maxSweepAmount: 40_000_000, schedule: 'weekly', timeOfDay: '17:00', weekdaysOnly: true, retainBuffer: 20_000_000, riskTolerance: 'moderate', active: true, createdAt: iso(daysAgo(45)), lastRunAt: iso(daysAgo(3)) },
];

function seedSweeps(): SweepTransaction[] {
  const out: SweepTransaction[] = [];
  for (let i = 60; i >= 1; i--) {
    const amount = 400_000 + ((i * 7919) % 23) * 15_000;
    const interest = Math.round(amount * 0.051 / 365 * 100) / 100;
    const d = daysAgo(i);
    const sweptOut = new Date(d); sweptOut.setHours(18, 0, 0, 0);
    const returned = new Date(sweptOut.getTime() + 16 * 3600_000);
    out.push({
      id: `sw${i}`, userId: 'u1', accountId: 'ba1', portfolioId: 'p1', ruleId: 'r1',
      amount, interestAmount: interest,
      status: i === 1 ? 'swept_out' : 'earned',
      sweptOutAt: iso(sweptOut), returnedAt: i === 1 ? undefined : iso(returned),
      hash: sha(`sw${i}:${amount}`),
    });
  }
  return out;
}
export const sweepTransactions = seedSweeps();

// Pass-through custody: wallet.balance is ALWAYS 0 in storage — wallets are
// read-only mirrors of linked bank accounts (GET /api/wallets computes the
// mirror). Any non-zero stored balance is a custody violation the nightly
// reconciliation flags. escrowBalance is the in-memory holds mirror only.
export const wallets: Wallet[] = [
  { id: 'w1', userId: 'u1', currency: 'USD', label: 'Main USD Wallet', balance: 0, escrowBalance: 75_000 },
  { id: 'w2', userId: 'u1', currency: 'EUR', label: 'EUR Settlement', balance: 0, escrowBalance: 0 },
  { id: 'w3', userId: 'u1', currency: 'NGN', label: 'NGN Float', balance: 0, escrowBalance: 5_000_000 },
  { id: 'w4', userId: 'u2', currency: 'USD', label: 'USD Wallet', balance: 0, escrowBalance: 0 },
  { id: 'w5', userId: 'm1', currency: 'USD', label: 'Treasury USD Wallet', balance: 0, escrowBalance: 0 },
  { id: 'w6', userId: 'a1', currency: 'USD', label: 'Operations USD Wallet', balance: 0, escrowBalance: 0 },
];

export const walletTransactions: WalletTransaction[] = [
  { id: 'wt1', walletId: 'w1', userId: 'u1', type: 'receive', amount: 250_000, currency: 'USD', counterparty: 'Acme Corp — Invoice 8841', hash: sha('wt1'), createdAt: iso(daysAgo(2)) },
  { id: 'wt2', walletId: 'w1', userId: 'u1', type: 'escrow_lock', amount: 75_000, currency: 'USD', counterparty: 'Vendor: LogiChain', memo: 'Q3 logistics contract', hash: sha('wt2'), createdAt: iso(daysAgo(4)) },
  { id: 'wt3', walletId: 'w2', userId: 'u1', type: 'convert', amount: 50_000, currency: 'EUR', counterparty: 'USD → EUR @ 0.92', hash: sha('wt3'), createdAt: iso(daysAgo(6)) },
  { id: 'wt4', walletId: 'w1', userId: 'u1', type: 'send', amount: 96_500, currency: 'USD', counterparty: 'Payroll — Gusto', hash: sha('wt4'), createdAt: iso(daysAgo(8)) },
  { id: 'wt5', walletId: 'w3', userId: 'u1', type: 'sweep', amount: 20_000_000, currency: 'NGN', counterparty: 'Overnight Treasury Sweep', hash: sha('wt5'), createdAt: iso(daysAgo(3)) },
  { id: 'wt6', walletId: 'w1', userId: 'u1', type: 'receive', amount: 1_940_210, currency: 'USD', counterparty: 'Sweep returns + interest (30d)', hash: sha('wt6'), createdAt: iso(daysAgo(30)) },
];

// Append-only hash-chained audit ledger
function buildAudit(): AuditEntry[] {
  const events = [
    { actorId: 'u1', action: 'sweep.executed', entity: 'sweep_transaction', entityId: 'sw1' },
    { actorId: 'u1', action: 'wallet.escrow.locked', entity: 'wallet_transaction', entityId: 'wt2' },
    { actorId: 'm1', action: 'portfolio.created', entity: 'portfolio', entityId: 'p3' },
    { actorId: 'u1', action: 'rule.created', entity: 'sweep_rule', entityId: 'r2' },
    { actorId: 'a1', action: 'settings.updated', entity: 'platform_settings', entityId: 'global' },
    { actorId: 'u2', action: 'bank.linked', entity: 'bank_account', entityId: 'ba3' },
    { actorId: 'm1', action: 'portfolio.capacity.increased', entity: 'portfolio', entityId: 'p4' },
  ];
  let prevHash = '0'.repeat(32);
  return events.map((e, i) => {
    const createdAt = iso(daysAgo(events.length - i));
    const hash = sha(`${prevHash}|${e.actorId}|${e.action}|${e.entityId}|${createdAt}`);
    const entry: AuditEntry = { id: `au${i + 1}`, ...e, hash, prevHash, createdAt };
    prevHash = hash;
    return entry;
  });
}
export const auditLedger = buildAudit();

export const settings: PlatformSettings = {
  minSweepAmount: 5_000,
  defaultReturnTime: '06:00',
  maintenanceWindow: 'Sun 02:00–04:00 UTC',
  allowWeekendSweeps: false,
};

// Transfer ceilings for accounts whose KYC/onboarding was rejected. These
// users keep limited transact ability (requireVerifiedOrRestricted) instead
// of a hard block; the values are stamped onto their bank accounts so the
// automated sweep engine caps itself via account.singleTransferLimit.
export const NON_APPROVED_LIMITS = { daily: 10_000, monthly: 50_000, single: 5_000 } as const;

// ---- Real-time monitor: processing stages per sweep status ----
const STAGE_NAMES = ['Rule triggered', 'Bank authorization', 'Funds debited', 'Funds in transit', 'Portfolio allocation', 'Confirmation'];

export function stagesFor(status: SweepTransaction['status'], ageMinutes: number): MonitorStage[] {
  // For an active sweep the stage advances with age; completed sweeps show all done.
  if (status === 'earned' || status === 'returned') return STAGE_NAMES.map(n => ({ name: n, state: 'done' as const }));
  if (status === 'failed') {
    const failAt = ageMinutes > 2 ? 1 : 0;
    return STAGE_NAMES.map((n, i) => ({ name: n, state: i < failAt ? ('done' as const) : i === failAt ? ('active' as const) : ('pending' as const) }));
  }
  const active = Math.min(STAGE_NAMES.length - 1, Math.floor(ageMinutes / 1.5));
  return STAGE_NAMES.map((n, i) => ({ name: n, state: i < active ? ('done' as const) : i === active ? ('active' as const) : ('pending' as const) }));
}

// ---- Portfolio analytics — all metrics computed from real math, no synthetic noise ----
export function portfolioAnalytics(tx: SweepTransaction[], portfolios: Portfolio[], portfolioId: string): PortfolioAnalytics | null {
  const p = portfolios.find(x => x.id === portfolioId);
  if (!p) return null;
  const ptx = tx.filter(t => t.portfolioId === portfolioId);
  const totalInvested = ptx.reduce((a, t) => a + t.amount, 0) || p.utilized * 0.1;
  const interest      = ptx.reduce((a, t) => a + t.interestAmount, 0);
  const currentValue  = totalInvested + interest;
  const allInterest   = tx.reduce((a, t) => a + t.interestAmount, 0) || 1;

  // ── Returns: compound interest (1+r)^n − 1 ─────────────────────────────────
  const dr = p.targetApy / CONFIG.jobs.daysPerYear;
  const now  = new Date();
  const jan1 = new Date(now.getFullYear(), 0, 1);
  const ytdDays = Math.max(1, Math.floor((now.getTime() - jan1.getTime()) / 86400_000));
  const cpd = (days: number) => Math.round(((1 + dr) ** days - 1) * 10000) / 100;
  const returns = [
    { label: 'Daily',      value: Math.round(dr * 10000) / 100 },
    { label: 'Weekly',     value: cpd(7) },
    { label: 'Monthly',    value: cpd(30) },
    { label: 'YTD',        value: cpd(ytdDays) },
    { label: 'Annualized', value: cpd(365) },
  ];

  // ── NAV history: compound accumulation + duration-based rate sensitivity ────
  //
  // Fixed-income NAV moves inversely to market interest rates.  We model a
  // deterministic annual rate cycle (±50 bps peak-to-trough) and apply the
  // portfolio's modified duration to convert rate changes into price impact.
  //
  //   modified duration ≈ Macaulay duration / (1 + yield/2)
  //   Macaulay duration  ≈ avgDurationDays / 365  (years)
  //   ΔP/P = −modDur × Δrate
  //
  // Money-market and overnight funds have negligible duration so their NAV is
  // essentially flat (as in reality); bond/credit funds show meaningful but
  // bounded oscillation.
  const modDuration   = ((p.avgDurationDays ?? 1) / CONFIG.jobs.daysPerYear) / (1 + p.targetApy / 2);
  const benchmarkApy  = p.targetApy - CONFIG.analytics.benchmarkSpread; // mandate benchmark spread
  const bdr           = benchmarkApy / CONFIG.jobs.daysPerYear;

  const history = Array.from({ length: 90 }, (_, i) => {
    const d = new Date(Date.now() - (89 - i) * 86400_000);
    // Deterministic synthetic rate cycle: ±amplitude over ~period trading days
    const rateShift  = CONFIG.analytics.rateCycleAmplitude * Math.sin(2 * Math.PI * i / CONFIG.analytics.rateCyclePeriodDays);
    const priceImpact = -modDuration * rateShift;
    const value      = Math.round(CONFIG.analytics.navBase * (1 + dr)  ** i * (1 + priceImpact));
    const benchmark  = Math.round(CONFIG.analytics.navBase * (1 + bdr) ** i * (1 + priceImpact * CONFIG.analytics.benchmarkSensitivity));
    return { date: d.toISOString().slice(0, 10), value, benchmark };
  });

  // ── Risk metrics computed from history ──────────────────────────────────────
  const n = history.length - 1;
  const portRet  = history.slice(1).map((h, i) => (h.value     - history[i].value)     / history[i].value);
  const benchRet = history.slice(1).map((h, i) => (h.benchmark - history[i].benchmark) / history[i].benchmark);

  const meanP = portRet.reduce( (a, r) => a + r, 0) / Math.max(1, n);
  const meanB = benchRet.reduce((a, r) => a + r, 0) / Math.max(1, n);

  const varP = n > 1 ? portRet.reduce( (a, r) => a + (r - meanP) ** 2, 0) / (n - 1) : 0;
  const varB = n > 1 ? benchRet.reduce((a, r) => a + (r - meanB) ** 2, 0) / (n - 1) : 0;
  const stdAnnP = Math.sqrt(varP) * Math.sqrt(252);

  // Sortino denominator: downside deviation relative to risk-free daily rate
  const rfDaily = CONFIG.analytics.riskFreeDaily;
  const downside = portRet.filter(r => r < rfDaily);
  const sortinoVar = downside.length
    ? downside.reduce((a, r) => a + (r - rfDaily) ** 2, 0) / downside.length
    : varP;
  const sortinoStdAnn = Math.sqrt(sortinoVar) * Math.sqrt(252);

  // Beta = Cov(portfolio, benchmark) / Var(benchmark)
  const cov  = n > 1 ? portRet.reduce((a, r, i) => a + (r - meanP) * (benchRet[i] - meanB), 0) / (n - 1) : 0;
  const beta = varB > 1e-12 ? cov / varB : 1;

  const annReturn = (1 + meanP) ** CONFIG.analytics.tradingDaysPerYear - 1;
  const rfAnnual  = CONFIG.analytics.riskFreeRate;
  const sharpe    = stdAnnP     > 1e-8 ? (annReturn - rfAnnual) / stdAnnP     : 0;
  const sortino   = sortinoStdAnn > 1e-8 ? (annReturn - rfAnnual) / sortinoStdAnn : 0;

  // Maximum drawdown from NAV history
  let peak = history[0].value, maxDD = 0;
  for (const h of history) {
    if (h.value > peak) peak = h.value;
    const dd = (h.value - peak) / peak;
    if (dd < maxDD) maxDD = dd;
  }

  return {
    portfolio: p,
    currentValue,
    totalInvested,
    unrealizedGain: interest,
    share: Math.round((interest / allInterest) * 100),
    returns,
    currentYield: p.targetApy,
    effectiveAnnualYield: Math.round(((1 + dr) ** 365 - 1) * 10000) / 100,
    benchmarkDelta: Math.round((p.targetApy - benchmarkApy) * 10000) / 100,
    treasuryDelta:  Math.round((p.targetApy - CONFIG.analytics.treasuryFloorApy) * 10000) / 100,
    history,
    risk: {
      standardDeviation: Math.round(stdAnnP       * 10000) / 100,
      beta:              Math.round(beta           * 100)   / 100,
      sharpe:            Math.round(sharpe         * 100)   / 100,
      sortino:           Math.round(sortino        * 100)   / 100,
      maxDrawdown:       Math.round(maxDD          * 10000) / 100,
      category: (p.riskScore ?? 3) <= 2 ? 'Low' : (p.riskScore ?? 3) <= 4 ? 'Low to Moderate' : 'Moderate',
    },
  };
}

// ---- AI v2 ----
export const aiSuggestions: AiSuggestion[] = [
  { id: 's1', title: 'Lower threshold from $500K to $400K', rationale: 'You maintain excess cash above $500K 65% of the time; an extra $100K could be earning nightly.', impact: '+$125/month estimated additional interest', risk: 'low', applyRuleId: 'r1', applyThreshold: 400_000 },
  { id: 's2', title: 'Increase Short Duration Credit allocation 25% → 35%', rationale: 'Higher yield with acceptable risk given your liquidity buffer.', impact: '+0.3% annual return', risk: 'moderate', applyPortfolioId: 'p3' },
  { id: 's3', title: 'Add Friday catch-up sweep', rationale: 'Weekend-disabled settings leave large Friday deposits idle for 48 hours.', impact: '+$45/month average', risk: 'none' },
];

export const anomalies: AnomalyAlert[] = [
  { id: 'an1', severity: 'red', title: 'Sweep amount 3× higher than average', explanation: "Monday's sweep of $1.42M is 3.1 standard deviations above your 60-day mean of $470K.", suggestedAction: 'Verify the triggering deposit and confirm the rule threshold is intended.', at: iso(daysAgo(1)) },
  { id: 'an2', severity: 'yellow', title: 'Portfolio return 2 std dev below expected', explanation: 'Sovereign Bond Ladder returned 0.02% this week vs an expected 0.12%.', suggestedAction: 'Review benchmark deviation in Portfolio Analysis; no action needed if within policy.', at: iso(daysAgo(4)) },
  { id: 'an3', severity: 'blue', title: 'New sweep pattern detected', explanation: 'The AI model is learning a recurring month-end $2M inflow; forecast confidence will rise over the next two cycles.', suggestedAction: 'No action needed. Consider a month-end rule once confidence exceeds 90%.', at: iso(daysAgo(6)) },
];

// ---- Billing (fee-per-transaction) ----
export const PLANS: Plan[] = [
  { id: 'core', name: 'Core', feePct: 0.15,
    features: ['Unlimited sweep rules', 'Overnight money-market portfolios', 'Bank links via Plaid, Salt Edge & Mono', 'Real-time monitoring', 'Email support'],
    featureFlags: { predictive_forecasting: false, wallet_operations: true, escrow_holds: false, beneficiary_directory: true, fx_quotes: true, alerts_engine: true, cash_position: true, csv_exports: true, sweep_rules: true, repo_trading: false, repo_market_data: true, dual_auth_approvals: false, audit_trail: true, role_management: false, developer_api: false, webhooks: false, sandbox_keys: false, integrations: true, executive_reports: false, ai_concierge: true } },
  { id: 'professional', name: 'Professional', feePct: 0.10,
    features: ['Everything in Core', 'Multi-portfolio allocation (bonds & credit)', 'Predictive forecasting engine', 'Threshold optimizer & anomaly detection', 'Wallet operations (send, convert, escrow)', 'Priority support'],
    featureFlags: { predictive_forecasting: true, wallet_operations: true, escrow_holds: true, beneficiary_directory: true, fx_quotes: true, alerts_engine: true, cash_position: true, csv_exports: true, sweep_rules: true, repo_trading: true, repo_market_data: true, dual_auth_approvals: true, audit_trail: true, role_management: false, developer_api: true, webhooks: true, sandbox_keys: true, integrations: true, executive_reports: true, ai_concierge: true } },
  { id: 'enterprise', name: 'Enterprise', feePct: 0.06,
    features: ['Everything in Professional', 'Custom portfolio mandates', 'Dedicated liquidity manager', 'API access & webhooks', 'SLA guarantee & white-glove onboarding'],
    featureFlags: { predictive_forecasting: true, wallet_operations: true, escrow_holds: true, beneficiary_directory: true, fx_quotes: true, alerts_engine: true, cash_position: true, csv_exports: true, sweep_rules: true, repo_trading: true, repo_market_data: true, dual_auth_approvals: true, audit_trail: true, role_management: true, developer_api: true, webhooks: true, sandbox_keys: true, integrations: true, executive_reports: true, ai_concierge: true } },
];

export const billing: { planId: Plan['id']; cards: BillingInfo['cards'] } = {
  planId: 'professional',
  cards: [
    { id: 'c1', brand: 'Visa', last4: '4242', exp: '12/2026', primary: true },
    { id: 'c2', brand: 'Mastercard', last4: '5555', exp: '03/2027', primary: false },
  ],
};

// ---- Liquidity Manager domain ----
import {
  ManagerClient, PortfolioRate, RiskLimits, VestingConfig,
} from '@sweeppro/shared';

export const rateConfigs: PortfolioRate[] = portfolios.map((p, i) => ({
  portfolioId: p.id,
  baseApy: Math.round(p.targetApy * 10000) / 100,
  tiers: [
    { minAmount: 0, apy: Math.round(p.targetApy * 10000) / 100 },
    { minAmount: 250_000, apy: Math.round(p.targetApy * 10400) / 100 },
    { minAmount: 1_000_000, apy: Math.round(p.targetApy * 10800) / 100 },
  ],
  dynamicPricing: i % 2 === 0,
  history: Array.from({ length: 12 }, (_, k) => {
    const d = new Date(); d.setMonth(d.getMonth() - (11 - k));
    // Linear glide: rates were ~40 bps lower 12 months ago; reflect the post-2022 rate environment
    const bpsFromTarget = Math.round((-40 + k * (40 / 11)) * 10) / 10;
    return {
      date: d.toISOString().slice(0, 10),
      apy:  Math.round((p.targetApy * 10000 + bpsFromTarget) / 100 * 10) / 10,
    };
  }),
}));

export const vestingConfigs: VestingConfig[] = portfolios.map((p, i) => ({
  portfolioId: p.id,
  lockUpDays: [1, 7, 3, 1][i] ?? 30,
  vestingPeriodDays: [7, 90, 30, 7][i] ?? 90,
  cliffDays: [1, 14, 7, 1][i] ?? 14,
  earlyWithdrawalPenaltyPct: [0, 0.1, 0.15, 0][i] ?? 0.1,
  penaltyWaiverAfterDays: 30,
}));

export const riskLimits: RiskLimits[] = portfolios.map((p, i) => ({
  portfolioId: p.id,
  maxUtilizationPct: [95, 90, 85, 98][i] ?? 90,
  maxSingleClientPct: [15, 20, 12, 10][i] ?? 15,
  maxInstrumentPct: [40, 50, 35, 60][i] ?? 40,
  varLimitPct: [0.5, 1.5, 2.0, 0.3][i] ?? 1,
  stressLossPct: [0.4, 1.2, 1.8, 0.2][i] ?? 1,
  compliance: [
    { name: 'Concentration limit', status: (i === 2 ? 'review' : 'pass') as 'pass' | 'review', lastChecked: iso(daysAgo(1)) },
    { name: 'Duration mandate', status: 'pass' as const, lastChecked: iso(daysAgo(1)) },
    { name: 'Credit rating floor', status: 'pass' as const, lastChecked: iso(daysAgo(2)) },
    { name: 'Liquidity coverage ratio', status: (i === 1 ? 'review' : 'pass') as 'pass' | 'review', lastChecked: iso(daysAgo(3)) },
  ],
}));

export const managerClients: ManagerClient[] = [
  { id: 'c1', name: 'Amara Okafor', organization: 'Northwind Trading Co.', email: 'user@sweep.pro', tier: 'institutional', status: 'active', since: iso(daysAgo(220)), totalAllocated: 1_850_000, allocations: [{ portfolioId: 'p1', amount: 1_200_000 }, { portfolioId: 'p2', amount: 650_000 }], preferences: { riskAppetite: 'conservative', liquidityNeedDays: 1, preferredContact: 'Email' }, kycStatus: 'verified', kycProvider: 'Persona', kycReference: 'inq_NWT-1042', kycCompletedAt: iso(daysAgo(218)), amlStatus: 'clear', amlScreenedAt: iso(daysAgo(218)) },
  { id: 'c2', name: 'Daniel Reyes', organization: 'Helios Manufacturing', email: 'user2@sweep.pro', tier: 'professional', status: 'active', since: iso(daysAgo(140)), totalAllocated: 740_000, allocations: [{ portfolioId: 'p4', amount: 740_000 }], preferences: { riskAppetite: 'moderate', liquidityNeedDays: 7, preferredContact: 'Phone' }, kycStatus: 'verified', kycProvider: 'Didit', kycReference: 'didit_HM-7731', kycCompletedAt: iso(daysAgo(138)), amlStatus: 'clear', amlScreenedAt: iso(daysAgo(138)) },
  { id: 'c3', name: 'Sofia Lindqvist', organization: 'Nordic Freight AS', email: 'sofia@nordicfreight.no', tier: 'institutional', status: 'active', since: iso(daysAgo(320)), totalAllocated: 3_200_000, allocations: [{ portfolioId: 'p1', amount: 2_000_000 }, { portfolioId: 'p3', amount: 1_200_000 }], preferences: { riskAppetite: 'moderate', liquidityNeedDays: 3, preferredContact: 'Email' }, kycStatus: 'verified', kycProvider: 'Persona', kycReference: 'inq_NFA-2098', kycCompletedAt: iso(daysAgo(318)), amlStatus: 'clear', amlScreenedAt: iso(daysAgo(318)) },
  { id: 'c4', name: 'Tunde Bakare', organization: 'Lagos Logistics Ltd', email: 'tunde@lagoslog.ng', tier: 'standard', status: 'onboarding', since: iso(daysAgo(12)), totalAllocated: 0, allocations: [], preferences: { riskAppetite: 'conservative', liquidityNeedDays: 1, preferredContact: 'Email' }, kycStatus: 'in_review', kycProvider: 'Didit', amlStatus: 'pending' },
  { id: 'c5', name: 'Mei Wong', organization: 'Pearl River Holdings', email: 'mei@pearlriver.hk', tier: 'institutional', status: 'active', since: iso(daysAgo(500)), totalAllocated: 5_400_000, allocations: [{ portfolioId: 'p2', amount: 2_900_000 }, { portfolioId: 'p3', amount: 2_500_000 }], preferences: { riskAppetite: 'aggressive', liquidityNeedDays: 7, preferredContact: 'In-app' }, kycStatus: 'verified', kycProvider: 'Persona', kycReference: 'inq_PRH-3310', kycCompletedAt: iso(daysAgo(498)), amlStatus: 'clear', amlScreenedAt: iso(daysAgo(498)), commLog: [
    { date: iso(daysAgo(3)), channel: 'call', note: 'Quarterly review — happy with Short Duration Credit yield, asked about raising allocation.' },
    { date: iso(daysAgo(31)), channel: 'meeting', note: 'Onsite at HK office; discussed Q3 liquidity needs and bond ladder positioning.' },
  ] },
];

// ---- Admin portal domain ----
import {
  ComplianceData, FeatureFlag, HealthData, PermissionDef, RoleDef, SystemConfig,
} from '@sweeppro/shared';

export const featureFlags: FeatureFlag[] = [
  { id: 'ff-ai', name: 'AI Analytics Engine', description: 'Predictive forecasting, optimizer, and anomaly detection for user portals.', enabled: true },
  { id: 'ff-alic', name: 'ALIC Concierge', description: 'Gemini-powered conversational liquidity concierge chat widget.', enabled: true },
  { id: 'ff-weekend', name: 'Weekend Sweeps', description: 'Allow sweep execution on weekends and holidays.', enabled: false },
  { id: 'ff-multi-currency', name: 'Multi-Currency Wallets', description: 'FX conversion and non-USD settlement wallets.', enabled: true },
  { id: 'ff-api', name: 'Public API Access', description: 'API keys and webhooks for external integrations.', enabled: true },
  { id: 'ff-escrow', name: 'Wallet Escrow', description: 'Lock funds in escrow for vendor contracts.', enabled: true },
];

export const systemConfigData: SystemConfig = {
  global: settings,
  featureFlags,
  processing: { sweepCutoffTime: '18:00', returnTime: '06:00', batchIntervalMinutes: 15, maxRetries: 3, retryBackoffMinutes: 10 },
  limits: { systemDailyMax: 250_000_000, perUserDailyDefault: 10_000_000, largeTxApprovalThreshold: 5_000_000 },
  maintenance: { enabled: false, window: 'Sun 02:00–04:00 UTC', message: 'Scheduled maintenance — sweeps will resume automatically.', notifyHoursBefore: 24 },
};

export const PERMISSIONS: PermissionDef[] = [
  { key: 'sweeps.execute', category: 'Sweeps', label: 'Execute sweeps' },
  { key: 'sweeps.rules.manage', category: 'Sweeps', label: 'Manage sweep rules' },
  { key: 'wallets.operate', category: 'Wallets', label: 'Send / convert / escrow' },
  { key: 'portfolios.view', category: 'Portfolios', label: 'View portfolios' },
  { key: 'portfolios.manage', category: 'Portfolios', label: 'Create / configure portfolios' },
  { key: 'rates.manage', category: 'Portfolios', label: 'Configure interest rates' },
  { key: 'clients.manage', category: 'Portfolios', label: 'Manage client relationships' },
  { key: 'ai.use', category: 'Analytics', label: 'Use AI analytics' },
  { key: 'reports.generate', category: 'Analytics', label: 'Generate reports' },
  { key: 'audit.view', category: 'Compliance', label: 'View audit trail' },
  { key: 'compliance.manage', category: 'Compliance', label: 'Manage compliance' },
  { key: 'users.manage', category: 'Administration', label: 'Manage users' },
  { key: 'system.configure', category: 'Administration', label: 'Configure platform' },
  { key: 'integrations.manage', category: 'Administration', label: 'Manage integrations' },
  { key: 'repo.view', category: 'Repo', label: 'View repo portfolios & positions' },
  { key: 'repo.execute', category: 'Repo', label: 'Place repo orders (sweep in / out)' },
  { key: 'repo.orders.manage', category: 'Repo', label: 'Manage repo orders (cancel / retry)' },
  { key: 'repo.ledger.read', category: 'Repo', label: 'Read repo trade ledger' },
  { key: 'repo.risk.view', category: 'Repo', label: 'View repo risk exposure' },
];

export const roleDefs: RoleDef[] = [
  { id: 'user', name: 'User', description: 'Corporate treasurers and HNW individuals — sweep and wallet operations.', builtIn: true, permissions: ['sweeps.execute', 'sweeps.rules.manage', 'wallets.operate', 'portfolios.view', 'ai.use', 'reports.generate', 'audit.view', 'repo.view', 'repo.execute', 'repo.orders.manage', 'repo.ledger.read'], userCount: 3 },
  { id: 'liquidity_manager', name: 'Liquidity Manager', description: 'Investment managers creating and configuring portfolios.', builtIn: true, permissions: ['portfolios.view', 'portfolios.manage', 'rates.manage', 'clients.manage', 'reports.generate', 'audit.view', 'repo.view', 'repo.execute', 'repo.orders.manage', 'repo.ledger.read', 'repo.risk.view'], userCount: 1 },
  { id: 'admin', name: 'Administrator', description: 'Full platform access including system configuration.', builtIn: true, permissions: PERMISSIONS.map(p => p.key), userCount: 1 },
  { id: 'auditor', name: 'Auditor (read-only)', description: 'External auditor with read-only compliance access.', builtIn: false, permissions: ['audit.view', 'reports.generate'], userCount: 0 },
];

export const complianceData: ComplianceData = {
  frameworks: [
    { name: 'SOC 2 Type II', status: 'compliant', lastAudit: iso(daysAgo(120)), nextAudit: iso(daysAgo(-245)) },
    { name: 'PCI DSS', status: 'compliant', lastAudit: iso(daysAgo(90)), nextAudit: iso(daysAgo(-275)) },
    { name: 'GDPR', status: 'review', lastAudit: iso(daysAgo(60)), nextAudit: iso(daysAgo(-305)) },
    { name: 'ISO 27001', status: 'action_needed', lastAudit: iso(daysAgo(400)), nextAudit: iso(daysAgo(-35)) },
  ],
  upcomingAudits: [
    { id: 'au1', name: 'ISO 27001 Surveillance Audit', type: 'External', date: iso(daysAgo(-35)), auditor: 'BSI Group' },
    { id: 'au2', name: 'Quarterly Internal Compliance Review', type: 'Internal', date: iso(daysAgo(-12)), auditor: 'Compliance Team' },
    { id: 'au3', name: 'SOC 2 Readiness Assessment', type: 'External', date: iso(daysAgo(-60)), auditor: 'Deloitte' },
  ],
  violations: [
    { id: 'v1', title: 'Access review overdue for 2 accounts', severity: 'medium', detected: iso(daysAgo(8)), status: 'investigating', detail: 'Quarterly access recertification not completed for manager and auditor accounts.' },
    { id: 'v2', title: 'Data retention policy gap (ISO 27001)', severity: 'high', detected: iso(daysAgo(15)), status: 'open', detail: 'Log retention for API gateway is 90 days; policy requires 365.' },
    { id: 'v3', title: 'Late GDPR data request response', severity: 'low', detected: iso(daysAgo(22)), status: 'resolved', detail: 'Subject access request answered in 32 days; SLA is 30. Process updated.' },
  ],
  policies: [
    { id: 'pol1', name: 'Information Security Policy', version: '4.2', updated: iso(daysAgo(45)), status: 'active' },
    { id: 'pol2', name: 'AML / KYC Policy', version: '2.8', updated: iso(daysAgo(80)), status: 'active' },
    { id: 'pol3', name: 'Data Retention Policy', version: '3.0', updated: iso(daysAgo(14)), status: 'draft' },
  ],
};

export const healthData: HealthData = {
  services: [
    { name: 'Sweep Engine', status: 'healthy', latencyMs: 42, uptime30d: 99.99 },
    { name: 'API Gateway', status: 'healthy', latencyMs: 18, uptime30d: 99.98 },
    { name: 'Auth Service', status: 'healthy', latencyMs: 25, uptime30d: 100 },
    { name: 'Wallet Ledger', status: 'healthy', latencyMs: 38, uptime30d: 99.97 },
    { name: 'Bank Aggregation (Plaid)', status: 'healthy', latencyMs: 210, uptime30d: 99.95 },
    { name: 'Bank Aggregation (Mono)', status: 'degraded', latencyMs: 890, uptime30d: 99.2 },
    { name: 'Notification Service', status: 'healthy', latencyMs: 55, uptime30d: 99.99 },
  ],
  performance: Array.from({ length: 24 }, (_, i) => ({
    time: `${pad(new Date(Date.now() - (23 - i) * 3600_000).getHours())}:00`,
    cpu: Math.round(28 + 22 * Math.abs(Math.sin(i / 3.2))),
    memory: Math.round(45 + 18 * Math.abs(Math.cos(i / 4.1))),
    latencyMs: Math.round(60 + 45 * Math.abs(Math.sin(i / 2.4 + 1))),
  })),
  apiIntegrations: [
    { name: 'Plaid', status: 'simulated', responseMs: 210, successRate: 99.9 },
    { name: 'Salt Edge', status: 'simulated', responseMs: 340, successRate: 99.7 },
    { name: 'Mono', status: 'simulated', responseMs: 890, successRate: 97.8 },
    { name: 'QuickBooks', status: 'simulated', responseMs: 450, successRate: 99.4 },
    { name: 'Gemini (ALIC)', status: 'simulated', responseMs: 620, successRate: 99.1 },
  ],
  errors: [
    { id: 'e1', time: iso(daysAgo(0.02)), service: 'Bank Aggregation (Mono)', message: 'Upstream timeout after 5000ms (retry 2/3)', count: 14 },
    { id: 'e2', time: iso(daysAgo(0.2)), service: 'Sweep Engine', message: 'Bank authorization declined — sweep held for review', count: 2 },
    { id: 'e3', time: iso(daysAgo(1.1)), service: 'API Gateway', message: 'Rate limit exceeded for API key k1 (429)', count: 31 },
    { id: 'e4', time: iso(daysAgo(2.4)), service: 'Wallet Ledger', message: 'Escrow release reconciliation mismatch (auto-resolved)', count: 1 },
  ],
  uptimeSeries: Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400_000);
    const dip = i === 12 ? 98.4 : i === 23 ? 99.3 : 99.95 + ((i * 7) % 5) / 1000;
    return { date: d.toISOString().slice(0, 10), uptime: Math.round(dip * 10000) / 10000 };
  }),
};

// ---- Global settings (platform-wide configuration) ----
import { GlobalSettings, SWEEP_INTEREST_SHARE_TIERS, sweepInterestSharePct } from '@sweeppro/shared';

export const globalSettings: GlobalSettings = {
  branding: {
    platformName: 'SweepPro', tagline: 'Engine-Powered Liquidity Management',
    logoUrl: '', faviconUrl: '', primaryColor: '#10b981', accentColor: '#eab308',
    loginHeroHeadline: 'Turn idle cash into earning assets — automatically.',
    supportEmail: 'support@sweep.pro', supportPhone: '+1 (800) 555-0199',
    customDomain: 'app.sweeppro.com', customDomainVerified: true,
  },
  localization: {
    defaultLanguage: 'English', enabledLanguages: ['English', 'Français', 'Español', 'Português', 'Deutsch'],
    defaultTimezone: 'America/New_York', defaultCurrency: 'USD',
    dateFormat: 'MM/DD/YYYY', numberFormat: '1,234.56', firstDayOfWeek: 'monday',
  },
  email: {
    enabled: true, provider: 'smtp', smtpHost: '', smtpPort: 587,
    smtpUser: 'apikey', encryption: 'tls',
    fromAddress: 'notifications@sweep.pro', fromName: 'SweepPro', replyTo: 'no-reply@sweep.pro',
  },
  sms: {
    enabled: true, provider: 'twilio', senderId: 'SWEEPPRO',
    apiEndpoint: 'https://api.twilio.com/2010-04-01', monthlyMessageLimit: 10_000,
  },
  notifications: {
    emailEnabled: true, smsEnabled: true, inAppEnabled: true,
    quietHoursStart: '22:00', quietHoursEnd: '06:00', digestDay: 'monday',
  },
  security: {
    passwordMinLength: 10, requireUppercase: true, requireNumber: true, requireSymbol: true,
    sessionTimeoutMinutes: 60, maxFailedLogins: 5, lockoutMinutes: 30,
    ipAllowlist: '', enforce2faForAdmins: true,
  },
  api: {
    rateLimitPerMin: 120, burstLimit: 300, corsOrigins: 'https://app.sweeppro.com',
    webhookTimeoutSec: 10, maxApiKeysPerUser: 5, sandboxMode: false,
  },
  pricing: {
    currency: 'USD', billingDayOfMonth: 1, largeVolumeThreshold: 50_000_000, largeVolumeFeePct: 0.04,
    shareTiers: SWEEP_INTEREST_SHARE_TIERS.map(t => ({ ...t })),
    sweepRange: { min: 100_000, max: null },
    plans: [
      // shareTiers intentionally unset — plans inherit the platform band table
      // (pricing.shareTiers) until an admin gives a plan its own bands.
      { id: 'core', name: 'Core', feePct: 0.15, minMonthlyFee: 0, features: ['Unlimited sweep rules', 'Overnight money-market portfolios', 'Bank links', 'Real-time monitoring', 'Email support'], featureFlags: { developer_api: false } },
      { id: 'professional', name: 'Professional', feePct: 0.10, minMonthlyFee: 0, features: ['Everything in Core', 'Multi-portfolio allocation', 'Predictive forecasting engine', 'Wallet operations', 'Priority support'], featureFlags: {} },
      { id: 'enterprise', name: 'Enterprise', feePct: 0.06, minMonthlyFee: 2_500, features: ['Everything in Professional', 'Custom mandates', 'Dedicated manager', 'API & webhooks', 'SLA guarantee'], featureFlags: {} },
    ],
  },
  legal: {
    termsUrl: 'https://sweep.pro/terms', privacyUrl: 'https://sweep.pro/privacy',
    dpaUrl: 'https://sweep.pro/dpa', cookieBannerEnabled: true, marketingOptOutLink: true,
  },
  data: {
    auditRetentionYears: 7, transactionRetentionYears: 7,
    nightlyBackup: true, backupRetentionDays: 90,
    anonymizeInactiveAfterMonths: 24, exportFormat: 'both',
  },
  aiAdmin: { enabled: true },
};

/** Admin-configured sweep share bands for a plan (Global Settings → Pricing).
 *  Resolution order: the plan's own shareTiers → the platform-level
 *  pricing.shareTiers → the published SWEEP_INTEREST_SHARE_TIERS defaults.
 *  An empty list counts as "not set" so an admin can clear a plan's bands to
 *  inherit the platform table. */
export function configuredShareTiers(planId?: string): { minAmount: number; sharePct: number }[] {
  const pricing = globalSettings.pricing;
  const planTiers = planId ? pricing?.plans?.find(p => p.id === planId)?.shareTiers : undefined;
  const t = (Array.isArray(planTiers) && planTiers.length ? planTiers : pricing?.shareTiers);
  return Array.isArray(t) && t.length ? t : SWEEP_INTEREST_SHARE_TIERS.map(x => ({ ...x }));
}

/** Resolve SweepPro's interest share for a swept amount under the live
 *  admin-configured bands for the user's plan. Every placement path (nightly
 *  engine, manual sweep, approval execution) and every fee reader (billing,
 *  settlements, reports, admin revenue) must go through this so edits apply
 *  consistently. `planId` omitted → platform-level bands. */
export function sharePctForSweep(amount: number, planId?: string): number {
  return sweepInterestSharePct(amount, configuredShareTiers(planId));
}

/** Admin-configured sweep size range for a plan (Global Settings → Pricing),
 *  shown on the public pricing cards. Resolution order mirrors the bands:
 *  the plan's own sweepRange → the platform pricing.sweepRange → derived
 *  from the resolved band table (lowest threshold, no ceiling). `max: null`
 *  means uncapped. */
export function sweepRangeForPlan(planId?: string): { min: number; max: number | null } {
  const pricing = globalSettings.pricing;
  const planRange = planId ? pricing?.plans?.find(p => p.id === planId)?.sweepRange : undefined;
  const r = planRange ?? pricing?.sweepRange;
  if (r && Number.isFinite(r.min)) {
    return { min: Math.max(0, r.min), max: r.max != null && Number.isFinite(r.max) && r.max > 0 ? r.max : null };
  }
  const tiers = configuredShareTiers(planId);
  return { min: tiers[0]?.minAmount ?? 0, max: null };
}

/** Live platform display name — Admin → Global Settings → Branding. Falls back
 *  to the product default so emails, PDFs, notifications and UI chrome all
 *  follow a rename without code changes. */
export function brandName(): string {
  return (globalSettings.branding?.platformName as string)?.trim() || 'SweepPro';
}
/** Marketing site URL for email footers/links — branding.customDomain wins. */
export function brandSiteUrl(): string {
  const d = (globalSettings.branding?.customDomain as string)?.trim();
  return d ? `https://${d}` : 'https://sweep.pro';
}

// ---- API access ----
export const apiKeys: ApiKeyInfo[] = [
  { id: 'k1', name: 'Custom Reporting Tool', maskedKey: 'sk_live_••••••••7f3a', permissions: ['read:accounts', 'read:transactions'], createdAt: iso(daysAgo(80)), lastUsedAt: iso(daysAgo(1)), expiresAt: iso(daysAgo(-285)) },
];

export const webhooks: WebhookInfo[] = [
  { id: 'wh1', url: 'https://myapp.com/sweeppro-webhook', events: ['sweep.completed', 'sweep.failed', 'interest.received'], active: true },
];

// ---- Reconciliation exception queue (tamper-evident, resolvable) ----

import { ReconciliationException } from '@sweeppro/shared';

export function seedReconciliationExceptions(): ReconciliationException[] {
  const mk = (
    prevHash: string,
    id: string,
    userId: string,
    kind: string,
    source: string,
    entity: string,
    entityId: string,
    expected: number,
    actual: number,
    currency: string,
    detail: string,
    history: { status: ReconciliationException['status']; agoHours: number; actorId: string; note?: string }[],
  ): ReconciliationException => {
    const variance = Math.round((actual - expected) * 100) / 100;
    const createdAt = iso(daysAgo(history[0].agoHours));
    const last = history[history.length - 1];
    const hash = sha(`${prevHash}|${id}|${last.status}|${createdAt}`);
    return {
      id, userId, kind, source, entity, entityId, expected, actual, variance,
      currency, detail, status: last.status,
      statusHistory: history.map(h => ({
        status: h.status, at: iso(daysAgo(h.agoHours)), actorId: h.actorId, ...(h.note ? { note: h.note } : {}),
      })),
      createdAt, updatedAt: iso(daysAgo(last.agoHours)), hash, prevHash,
    };
  };

  const e1 = mk(
    '0'.repeat(32), 'rcx1', 'u1', 'balance_variance', 'bank_statement', 'bank_account', 'ba1',
    2_450_000, 2_447_312.4, 'USD',
    'camt.053 closing balance differs from the aggregator balance by −2,687.60 USD',
    [{ status: 'open', agoHours: 3.2, actorId: 'system', note: 'Variance detected at statement import' }],
  );
  const e2 = mk(
    e1.hash, 'rcx2', 'u1', 'wallet_escrow', 'wallet_ledger', 'wallet', 'w2',
    180_000, 179_250, 'USD',
    'Escrow release credited −750.00 USD to the wallet ledger',
    [
      { status: 'open', agoHours: 6, actorId: 'system', note: 'Variance detected at escrow release' },
      { status: 'in_review', agoHours: 4.5, actorId: 'u1', note: 'Comparing escrow contract terms' },
      { status: 'resolved', agoHours: 2, actorId: 'system', note: 'Auto-resolved — release fee posting arrived late' },
    ],
  );
  return [e1, e2];
}

export const reconciliationExceptions: ReconciliationException[] = seedReconciliationExceptions();

export function seedUserAudit(): AuditEvent[] {
  const events: { actorId: string; action: string; entity: string; entityId: string; category: AuditEvent['category']; ip: string; status: AuditEvent['status']; detail?: string }[] = [
    { actorId: 'u1', action: 'login.success', entity: 'session', entityId: 's1', category: 'security', ip: '102.89.44.12', status: 'success' },
    { actorId: 'u1', action: 'rule.updated', entity: 'sweep_rule', entityId: 'r1', category: 'data', ip: '102.89.44.12', status: 'success', detail: 'Threshold $600K → $500K; Portfolio split 50/50 → 60/40' },
    { actorId: 'system', action: 'sweep.executed', entity: 'sweep_transaction', entityId: 'sw1', category: 'financial', ip: '—', status: 'success' },
    { actorId: 'system', action: 'interest.paid', entity: 'wallet_transaction', entityId: 'wt6', category: 'financial', ip: '—', status: 'success' },
    { actorId: 'u1', action: 'report.generated', entity: 'report', entityId: 'rep9', category: 'user', ip: '102.89.44.12', status: 'success' },
    { actorId: 'u1', action: 'login.failed', entity: 'session', entityId: 's2', category: 'security', ip: '41.58.101.7', status: 'failed', detail: 'Incorrect password (2nd attempt)' },
    { actorId: 'system', action: 'rate.updated', entity: 'portfolio', entityId: 'p3', category: 'system', ip: '—', status: 'success', detail: 'Target APY 6.5% → 6.8%' },
    { actorId: 'u1', action: 'bank.linked', entity: 'bank_account', entityId: 'ba2', category: 'user', ip: '102.89.44.12', status: 'success' },
  ];
  let prevHash = '0'.repeat(32);
  return events.map((e, i) => {
    const createdAt = iso(daysAgo(events.length - i));
    const hash = sha(`${prevHash}|${e.actorId}|${e.action}|${createdAt}`);
    const entry: AuditEvent = { id: `ua${i + 1}`, ...e, hash, prevHash, createdAt };
    prevHash = hash;
    return entry;
  });
}

// Pass-through money rail: every movement the app orchestrates is an
// instruction the bank feed confirms — the app never custodies funds.
export const moneyInstructions: MoneyInstruction[] = [];

export const db = {
  users, onboardingApplications, bankAccounts, portfolios, sweepRules, sweepTransactions, wallets, walletTransactions, moneyInstructions, auditLedger, settings,
};
