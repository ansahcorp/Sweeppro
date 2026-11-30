// SweepPro shared domain types

/**
 * Portfolio utilization percentage (0–100, integer-rounded).
 *
 * Single source of truth for every utilization bar + percentage label in the
 * UI (manager Allocations table, manager Portfolios cards + platform-wide
 * strip, user Portfolios). Previously each call site hand-rolled
 * `Math.round((utilized / capacity) * 100)` and at least one forgot the
 * Number() coercion — MySQL DECIMALs arrive as strings, so `string / number`
 * produced NaN and string-concatenating sums produced 9.8e+21-class garbage.
 *
 * Rules:
 *   • inputs are Number()-coerced, so strings from the API are safe;
 *   • capacity <= 0 (unconfigured portfolio) → 0, never NaN/Infinity;
 *   • over-capacity positions clamp to 100 for the BAR, but the raw ratio is
 *     exposed via `rawPct` so callers can still flag >100% utilization.
 */
export function utilizationPct(utilized: number | string, capacity: number | string): { pct: number; rawPct: number } {
  const u = Number(utilized);
  const c = Number(capacity);
  // Unusable denominator or junk input → 0: a bar of 0% is honest, NaN width
  // ("NaN%") is what the DOM would render without the guard.
  if (!Number.isFinite(u) || !Number.isFinite(c) || c <= 0) return { pct: 0, rawPct: 0 };
  const raw = (u / c) * 100;
  return { pct: Math.min(100, Math.max(0, Math.round(raw))), rawPct: Math.round(raw * 100) / 100 };
}

export type Role = 'user' | 'liquidity_manager' | 'admin';
export type UserStatus = 'active' | 'onboarding' | 'suspended' | 'rejected';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  organization: string;
  createdAt: string;
  status: UserStatus;
}

/** Admin list row: a User plus the plan that account is entitled to.
 *  Admin-only data — never returned on self-facing endpoints. */
export interface AdminUserRow extends User {
  planId: string;
  planName: string;
  /** true = the account has its own billing row; false = platform default. */
  planExplicit: boolean;
}

/** One entry of the plan catalog an admin picks from. */
export interface AdminPlanOption {
  id: string;
  name: string;
  feePct: number;
}

export type AccountChangeKind = 'plan' | 'role' | 'status';

/** One administrator-issued change to an account, newest first. */
export interface AccountChangeEntry {
  at: string;
  kind: AccountChangeKind;
  actorId: string;
  /** Administrator label — never empty, even if their account is gone. */
  actorName: string;
  actorEmail: string | null;
  /** Stored value; null on entries written before the ledger kept it. */
  from: string | null;
  to: string | null;
  /** Display labels resolved server-side (plan name, role, status). */
  fromLabel: string | null;
  toLabel: string | null;
}

/** One account slice of the audit ledger, for the grouped audit page. */
export interface AccountAuditGroup {
  userId: string;
  name: string;
  email: string | null;
  /** Entries attributed to this account before the recent-entries cap. */
  entryCount: number;
  lastAt: string;
  /** Plan/role/status changes for this account, newest first. */
  history: AccountChangeEntry[];
  /** Newest entries attributed to this account (capped server-side). */
  entries: AuditEntry[];
}

export type Provider = 'plaid' | 'salt_edge' | 'mono' | 'mystocks' | 'bny' | 'internal';

export interface BankAccount {
  id: string;
  userId: string;
  provider: Provider;
  institutionName: string;
  accountName: string;
  mask: string;
  currency: string;
  balance: number;
  linkedAt: string;
  mode: 'live' | 'simulated';
  health: 'healthy' | 'attention' | 'disconnected';
  lastSyncAt: string;
  purpose: ('source' | 'destination' | 'reserve')[];
  verified: boolean;
  dailyTransferLimit: number;
  monthlyTransferLimit: number;
  singleTransferLimit: number;
}

export type PortfolioType = 'money_market' | 'bonds' | 'short_term' | 'treasury';

export interface Portfolio {
  id: string;
  name: string;
  code?: string;
  type: PortfolioType;
  managerId: string;
  targetApy: number;
  riskLevel: 'low' | 'medium' | 'high';
  riskScore?: number; // 1-10
  capacity: number;
  utilized: number;
  minInvestment: number;
  maxPerClient?: number;
  softClosePct?: number; // restrict new investors above this utilization
  liquidityDays: number;
  instruments: string[];
  strategy?: string;
  minCreditRating?: string;
  avgDurationDays?: number;
  managementFeePct?: number;
  exitFeePct?: number;
  benchmark?: string;
  custodian?: string;
  investorCount?: number;
  status: 'open' | 'closed';
}

export interface RuleAllocation {
  portfolioId: string;
  percent: number; // 0-100, total must equal 100
}

/**
 * 'target' = target-band balancing: keep the operating account between
 * `targetBalance` (floor) and `maxBalance` (ceiling) — excess above the
 * ceiling sweeps out each night and shortfalls below the floor are
 * automatically pulled back from matured sweeps (return funds + interest).
 */
export type TriggerType = 'threshold' | 'time' | 'hybrid' | 'target';

export interface SweepRule {
  id: string;
  userId: string;
  name: string;
  accountId: string;
  portfolioId: string; // primary portfolio (back-compat)
  allocations?: RuleAllocation[];
  triggerType: TriggerType;
  /** target-band mode: floor the account is automatically restored to. */
  targetBalance?: number;
  /** target-band mode: ceiling above which excess sweeps out each night. */
  maxBalance?: number;
  threshold: number;
  minBalance: number;
  maxSweepAmount: number;
  schedule: 'daily' | 'weekly' | 'monthly';
  timeOfDay: string; // "18:00"
  weekdaysOnly: boolean;
  startDate?: string;
  endDate?: string;
  retainBuffer: number;
  riskTolerance: 'conservative' | 'moderate' | 'aggressive';
  active: boolean;
  createdAt: string;
  lastRunAt?: string;
}

export type SweepStatus = 'pending' | 'swept_out' | 'returned' | 'earned' | 'failed' | 'cancelled';

export interface SweepTransaction {
  id: string;
  userId: string;
  accountId: string;
  portfolioId: string;
  ruleId?: string;
  amount: number;
  interestAmount: number;
  /** Interest-share % locked at placement; absent on legacy rows — consumers
   *  fall back to sweepInterestSharePct(amount). */
  sharePct?: number;
  status: SweepStatus;
  sweptOutAt: string;
  returnedAt?: string;
  hash: string; // blockchain-style audit hash
}

// 'sweep_*'/'repo_*'/'income_in' are ledger-mirror events: they record money
// movements that settle through other rails (sweep engine, repo desk) so the
// wallet transaction feed is the complete money history. They never mutate
// wallet.balance — funds move between bank accounts and venues, not the wallet.
export type WalletTxType =
  | 'send' | 'receive' | 'convert' | 'escrow_lock' | 'escrow_release'
  | 'sweep' | 'deposit' | 'withdraw'
  | 'sweep_out' | 'sweep_in' | 'repo_out' | 'repo_in' | 'income_in';

export interface Wallet {
  id: string;
  userId: string;
  currency: string;
  label: string;
  /** Mirror of linked bank-account balances — the app never custodies funds. */
  balance: number;
  /** Sum of active escrow-hold reservations in this currency. */
  escrowBalance: number;
  /** In-flight (instructed, unsettled) outflow reservations, excl. escrow. */
  pendingOut?: number;
  /** Per-account mirror breakdown (GET /api/wallets only). */
  accounts?: { id: string; label: string; balance: number; currency: string; health: string }[];
}

export interface WalletTransaction {
  id: string;
  walletId: string;
  userId: string;
  type: WalletTxType;
  amount: number;
  currency: string;
  counterparty: string;
  memo?: string;
  hash: string;
  createdAt: string;
}

// ---- Pass-through money rail ----
// The app never holds funds. Every money movement is a two-phase instruction:
// 'instructed' reserves the amount against the source bank account, the bank
// feed confirms settlement, and a contradicting feed auto-reverses. Wallets
// are read-only mirrors of linked bank accounts — balances are never stored
// as custodial truth here.
export type MoneyInstructionType = 'sweep' | 'repo' | 'payment' | 'hold' | 'return';
export type MoneyInstructionStatus = 'instructed' | 'settled' | 'reversed' | 'failed' | 'expired';

export interface MoneyInstruction {
  id: string;
  userId: string;
  type: MoneyInstructionType;
  /** 'out' = user bank account → destination; 'in' = destination → user account (returns/maturity). */
  direction: 'out' | 'in';
  amount: number;
  currency: string;
  /** Bank transfer fee borne by the user — reported transparently, never netted silently. */
  feeAmount: number;
  feeCurrency: string;
  /** Interest returned with an 'in' leg (sweep/repo maturity) — split from
   *  principal so revenue-share settlement and reconciliation see both lines. */
  interestAmount?: number;
  /** User's bank account funding (direction 'out') or receiving (direction 'in') the movement. */
  accountId?: string;
  /** What the money moves to/from: portfolio, repo venue, beneficiary, or own account. */
  refType?: 'portfolio' | 'repo_portfolio' | 'beneficiary' | 'bank_account';
  refId?: string;
  refLabel?: string;
  status: MoneyInstructionStatus;
  idempotencyKey?: string;
  instructedAt: string;
  feedConfirmedAt?: string;
  resolvedAt?: string;
  note?: string;
  hash: string;
  /** Id of the unified-ledger WalletTransaction written at settlement
   *  (memory-only trace link — not persisted on the instruction row). */
  ledgerTxId?: string;
}

export interface ForecastPoint {
  date: string;
  inflow: number;
  outflow: number;
  projectedBalance: number;
  lower?: number;
  upper?: number;
}

export interface EngineForecastResponse {
  points: ForecastPoint[];
  method: string;
  mae: number;
  residualStd: number;
  trendPerDay: number;
  weekdayProfile: { day: string; avg: number; index: number }[];
}

export interface EngineOptimization {
  currentThreshold: number;
  optimalThreshold: number;
  currentInterest: number;
  optimalInterest: number;
  projectedAdditionalAnnualYield: number;
  sweepCountDelta: number;
  headline: string;
  detail: string;
  suggestedPortfolioId: string;
  confidence: number;
}

export interface AiRecommendation {
  id: string;
  userId: string;
  headline: string;
  detail: string;
  suggestedThreshold: number;
  suggestedPortfolioId: string;
  projectedAdditionalAnnualYield: number;
  confidence: number;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  hash: string;
  prevHash: string;
  createdAt: string;
  /** Optional explanatory payload (e.g. the plan transition). Never hashed. */
  detail?: string | null;
}

export interface IntegrationStatus {
  provider: string;
  category: 'bank' | 'accounting' | 'investment' | 'market_data' | 'repo_execution' | 'collaboration' | 'kyc' | 'file';
  mode: 'live' | 'simulated';
}

// ---- Repo provider execution domain (Clearstream / TMX-CCMS / BNY / DTCC) ----

export type RepoProviderId = 'bny' | 'clearstream' | 'dtcc' | 'cds_ccms' | 'simulated';

export type RepoConnectionStatus = 'connected' | 'degraded' | 'disconnected';

export interface RepoProviderConnection {
  id: string;
  provider: RepoProviderId;
  name: string;
  description: string;
  mode: 'live' | 'simulated';
  status: RepoConnectionStatus;
  capabilities: ('execution' | 'ledger' | 'list_portfolios' | 'collateral' | 'reporting')[];
  transport: string;                 // 'REST (OAuth2)' | 'SWIFT MT527 / colr' | 'File transfer (Xact)' | 'In-memory simulation'
  credentialEnv: string[];           // env var names that activate live mode (never values)
  lastHealthAt?: string;
  lastError?: string;
  rateAnchorKey?: string;            // repoMarket series key this provider prices against (e.g. 'sofr', 'corra')
}

export interface RepoPortfolio {
  id: string;
  userId: string;
  providerId: RepoProviderId;
  providerConnectionId: string;
  externalRef: string;               // account / deal code at the provider
  name: string;
  currency: string;
  rateBasis: string;                 // 'SOFR', 'CORRA', 'GCF Index', 'Tri-party VWAP', …
  termDays: number;                  // 1 = overnight, 7, 30, …
  minAmount: number;
  maxAmount: number;
  collateralBaskets: string[];
  status: 'open' | 'closed';
  mode: 'live' | 'simulated';
  /** The venue's own settlement account — implied by the portfolio/provider.
   *  Money instructions reference it so every movement traces bank-account →
   *  investment settlement account directly (the app never intermediates). */
  settlementAccount?: { institution: string; accountRef: string; currency: string };
}

export type RepoOrderSide = 'sweep_in' | 'sweep_out' | 'term_open' | 'term_close';
export type RepoOrderStatus = 'drafted' | 'submitted' | 'matched' | 'settled' | 'rejected' | 'cancelled' | 'failed';

export interface RepoOrder {
  id: string;
  userId: string;
  portfolioId: string;               // SweepPro portfolio that maps to the repo portfolio
  repoPortfolioId: string;
  providerId: RepoProviderId;
  providerOrderId?: string;          // external trade/order id when live
  side: RepoOrderSide;
  amount: number;
  currency: string;
  termDays: number;
  expectedRatePct: number;           // execution-rate anchor captured at submission
  status: RepoOrderStatus;
  rejectionReason?: string;
  idempotencyKey?: string;
  /** Interest-share % locked at placement for sweep-rule deployments; absent
   *  on manual repo orders (no revenue share applies). */
  sharePct?: number;
  /** User bank account funding this order — the pass-through rail debits it
   *  at settlement and credits it at maturity. */
  accountId?: string;
  submittedAt?: string;
  settledAt?: string;
  createdAt: string;
  updatedAt: string;
  hash: string;                      // audit-chain hash
}

export interface RepoTrade {
  id: string;
  orderId: string;
  userId: string;
  providerId: RepoProviderId;
  providerTradeRef?: string;
  portfolioId: string;
  repoPortfolioId: string;
  counterparty?: string;
  side: RepoOrderSide;
  openDate: string;                  // value date (settlement)
  maturityDate: string;
  amount: number;
  currency: string;
  ratePct: number;
  interestAmount: number;
  /** Interest-share % locked when the originating sweep placed the order;
   *  absent on manual repo trades. Inherited by rollover legs. */
  sharePct?: number;
  collateralValue?: number;
  marginCallAmount?: number;
  /** Auto-rollover policy: at maturity, open a fresh same-amount trade and
   *  roll principal + interest into it (industry weekly-rollover practice). */
  autoRollover?: boolean;
  /** Set when an auto-rollover spawned a follow-on trade. */
  rolledIntoTradeId?: string;
  rolloverCount?: number;            // how many consecutive rolls this position has had
  /** Set on follow-on trades: the matured trade whose funds rolled into this one. */
  previousTradeId?: string;
  status: 'open' | 'matured' | 'closed' | 'failed';
  createdAt: string;
  hash: string;
}

export interface RepoPosition {
  providerId: RepoProviderId;
  providerConnectionId: string;
  currency: string;
  cashAvailable: number;             // un-deployed cash at the provider
  repoOutstanding: number;           // principal deployed in open repo trades
  accruedInterest: number;
  collateralPosted: number;          // market value of collateral held (cash lender perspective)
  openTrades: number;
  nextMaturityAt?: string;
  nextMaturityAmount?: number;
  mode: 'live' | 'simulated';
  asOf: string;
}

export type RepoLedgerType =
  | 'order_submitted' | 'order_cancelled' | 'principal_out' | 'principal_in'
  | 'interest_credited' | 'margin_call' | 'collateral_substituted' | 'reconciliation';

export interface RepoLedgerEntry {
  id: string;
  userId: string;
  orderId?: string;
  tradeId?: string;
  providerId: RepoProviderId;
  type: RepoLedgerType;
  amount: number;
  currency: string;
  detail?: string;
  at: string;
  hash: string;
  prevHash: string;
}

// ---- Reconciliation exception queue ----

export type ReconciliationExceptionStatus = 'open' | 'in_review' | 'resolved' | 'waived';

export interface ReconciliationStatusChange {
  status: ReconciliationExceptionStatus;
  at: string;
  actorId: string;
  note?: string;
}

/** One unresolvable-at-import mismatch in the reconciliation queue. Every
 *  status change appends to statusHistory and extends the tamper-evident hash
 *  chain (hash of the previous record), platform-wide like the audit ledger. */
export interface ReconciliationException {
  id: string;
  userId: string;
  kind: string;                       // 'balance_variance' | 'wallet_escrow' | 'repo_maturity' | …
  source: string;                     // 'bank_statement' | 'wallet_ledger' | 'repo_ledger'
  entity: string;                     // e.g. 'bank_account' | 'wallet' | 'repo_trade'
  entityId?: string;
  expected: number;                   // per the books (aggregator/ledger)
  actual: number;                     // per the observed record (statement/venue)
  variance: number;                   // actual − expected (rounded 2dp)
  currency: string;
  detail?: string;
  status: ReconciliationExceptionStatus;
  statusHistory: ReconciliationStatusChange[];
  createdAt: string;
  updatedAt: string;
  hash: string;                       // hash of this record (chained)
  prevHash: string;                   // hash of the previous record in the chain
}

// ---- Daily settlements (Stripe-style daily settlement view) ----

export type SettlementSource = 'sweep' | 'wallet' | 'repo';

export interface SettlementLineItem {
  id: string;
  source: SettlementSource;
  type: string;                       // 'sweep_settlement' | 'sweep_interest' | 'sweep_deploy' | 'wallet_send' | …
  description: string;
  direction: 'credit' | 'debit';
  gross: number;                      // item currency
  fees: number;                       // item currency (plan fee on sweep principal settlements)
  net: number;                        // gross − fees (item currency)
  currency: string;
  fxRate: number;                     // currency → USD mid used for the translation
  netUsd: number;                     // base-currency net
  fxImpact: number;                   // FX translation effect in USD (0 for USD items)
  at: string;
  refs?: {
    sweepId?: string;
    walletTransactionId?: string;
    repoTradeId?: string;
    accountId?: string;
    portfolioId?: string;
  };
}

export interface DailySettlementSummary {
  gross: number;                      // USD-normalized gross across items
  fees: number;                       // USD
  fx: number;                         // USD FX translation effect (may be negative)
  net: number;                        // gross − fees + fx  (= Σ netUsd)
  credits: number;                    // USD-normalized gross credits
  debits: number;                     // USD-normalized gross debits
  itemCounts: { sweep: number; wallet: number; repo: number; total: number };
  /** USD-normalized gross split by source — chart stacking feed. */
  bySource?: { sweep: number; wallet: number; repo: number };
}

export interface DailySettlementReport {
  date: string;                       // settlement date (YYYY-MM-DD, UTC)
  generatedAt: string;
  baseCurrency: 'USD';
  summary: DailySettlementSummary;    // always over the FULL day (independent of pagination)
  items: SettlementLineItem[];        // newest first, paginated via nextCursor when present
  itemCap: number;                    // page size applied to this response
  /** Total line items in the day (may exceed items.length when pages remain). */
  itemTotal: number;
  /** Opaque cursor for the next page; absent when everything is returned. */
  nextCursor?: string;
  fx: { source: 'live' | 'baseline'; fetchedAt: string; provider: string };
}

/** Per-day rollup of the daily settlements aggregate (empty days still appear, zeroed).
 *  Days with `projected: true` are forward-looking maturity forecasts, not
 *  cleared history — their summaries come from pending sweeps/repo positions. */
export interface SettlementRangeDay {
  date: string;
  summary: DailySettlementSummary;
  projected?: boolean;
}

/**
 * Multi-day settlements view for charting (week/month): one rollup per UTC
 * day in range plus the range totals. Item-level pages live on the daily
 * endpoint; this one is summary-only so it stays cheap.
 */
export interface SettlementRangeReport {
  from: string;                       // YYYY-MM-DD, UTC, inclusive
  to: string;                         // YYYY-MM-DD, UTC, inclusive
  generatedAt: string;
  baseCurrency: 'USD';
  days: SettlementRangeDay[];         // ascending, one per day (inclusive); projected days append AFTER `to`
  totals: DailySettlementSummary;     // Σ actual (cleared) days — identity holds: net = gross − fees + fx
  /** Σ projected days (present only when the range included projections). */
  projectedTotals?: DailySettlementSummary;
  maxDays: number;                    // the server-side range cap that was applied/enforced
  fx: { source: 'live' | 'baseline'; fetchedAt: string; provider: string };
}

export interface RepoProviderRiskSummary {
  providerId: RepoProviderId;
  mode: 'live' | 'simulated';
  outstanding: number;               // total repo principal outstanding
  openTrades: number;
  weightedRatePct: number;
  weightedTermDays: number;
  marginCallExposure: number;        // outstanding collateral calls
  concentrationPct: number;          // % of user repo book in this provider
  nextMaturityAt?: string;
}

export interface RepoRiskDashboard {
  totalOutstanding: number;
  totalAccruedInterest: number;
  byProvider: RepoProviderRiskSummary[];
  upcomingMaturities: { at: string; amount: number; providerId: RepoProviderId }[];
  marginCalls: { tradeId: string; amount: number; providerId: RepoProviderId; at: string }[];
  effectiveRatePct: number;
  marketRatePct: number;             // same-period market anchor (SOFR/CORRA blended)
  deltaBps: number;
  generatedAt: string;
}

export interface PlatformSettings {
  minSweepAmount: number;
  defaultReturnTime: string;
  maintenanceWindow: string;
  allowWeekendSweeps: boolean;
}

// ---- 13-week cash-flow report (GET /api/reports/cashflow-13w) ----

/** One ISO-week bucket for one account: flows within the week and the
 *  running balance at week end. Buckets run oldest → newest; the LAST bucket
 *  is the current week (the window is trailing, not forward-looking). */
export interface CashflowWeek {
  week: number;       // 1..13, oldest = 1
  weekStart: string;  // YYYY-MM-DD (Monday)
  inflow: number;     // sweeps returned / credited during the week
  outflow: number;    // sweeps swept out during the week
  ending: number;     // running balance at end of week (opening + Σinflow − Σoutflow)
}

/** Per-account 13-week series. Non-USD accounts are listed but excluded from
 *  `totals` (currencies are never unit-summed); see `nonUsdAccounts`. */
export interface CashflowAccount {
  accountId: string;
  name: string;       // accountName
  currency: string;
  beginning: number;  // balance at the start of week 1 (derived from current balance − window flows)
  weeks: CashflowWeek[]; // always length 13
}

/** Envelope of GET /api/reports/cashflow-13w. */
export interface Cashflow13wReport {
  generatedAt: string;
  currency: 'USD';    // totals are USD-normalized
  weeks: 13;
  weekStarts: string[];                       // 13 × YYYY-MM-DD, oldest → newest
  accounts: CashflowAccount[];
  totals: { beginning: number; ending: number; inflow: number; outflow: number }; // USD accounts only
  nonUsdAccounts: { accountId: string; currency: string; name: string }[];
}

// ---- Real-time monitor ----
export interface MonitorStage {
  name: string;
  state: 'done' | 'active' | 'pending';
}

export interface MonitorSweep {
  transaction: SweepTransaction;
  stages: MonitorStage[];
  etaSeconds?: number;
}

// ---- Portfolio analytics ----
export interface PortfolioAnalytics {
  portfolio: Portfolio;
  currentValue: number;
  totalInvested: number;
  unrealizedGain: number;
  share: number; // % of user total
  returns: { label: string; value: number }[];
  currentYield: number;
  effectiveAnnualYield: number;
  benchmarkDelta: number;
  treasuryDelta: number;
  history: { date: string; value: number; benchmark: number }[];
  risk: {
    standardDeviation: number;
    beta: number;
    sharpe: number;
    sortino: number;
    maxDrawdown: number;
    category: string;
  };
}

// ---- AI analytics v2 ----
export interface AiSuggestion {
  id: string;
  title: string;
  rationale: string;
  impact: string;
  risk: 'low' | 'moderate' | 'none';
  applyRuleId?: string;
  applyThreshold?: number;
  applyPortfolioId?: string;
  applied?: boolean;
  dismissed?: boolean;
}

export interface ScenarioInput {
  threshold: number;
  allocation: { portfolioId: string; percent: number }[];
  frequencyPerWeek: number;
}

export interface ScenarioResult {
  expectedAnnualInterest: number;
  effectiveApy: number;
  liquidityDays: number;
  riskScore: number;
  /** USD excess above the scenario threshold that can be deployed. */
  deployableUsd: number;
  /** Share of the year cash is actually deployed (freq × duration), in %. */
  utilizationPct: number;
  /** Total USD (USD-currency accounts only) feeding the excess computation. */
  totalBalanceUsd: number;
  /** Sum of free capacity across the allocated portfolios (deployment cap). */
  capacityCapUsd: number;
  /** Which constraint bound the deployable figure: excess cash or capacity. */
  cappedBy: 'excess' | 'capacity';
  /** Non-USD balances excluded from deployment (FX conversion out of scope). */
  nonUsdExcluded: { currency: string; usdEquivalent: number }[];
}

export interface AnomalyAlert {
  id: string;
  severity: 'red' | 'yellow' | 'blue';
  title: string;
  explanation: string;
  suggestedAction: string;
  at: string;
}

// ---- Billing (revenue-share on sweep interest) ----
/** SweepPro's share of the interest each sweep earns, tiered by swept amount.
 *  Locked onto the sweep at placement time; applies only to interest actually
 *  credited at settlement — principal is never shared. */
export const SWEEP_INTEREST_SHARE_TIERS = [
  { minAmount: 100_000, sharePct: 50 },
  { minAmount: 1_000_000, sharePct: 40 },
  { minAmount: 10_000_000, sharePct: 30 },
] as const;

/** Resolve the share percentage for a swept amount. Amounts below the lowest
 *  band floor resolve to that band's rate (the $100k product minimum is a
 *  platform setting, not enforced here). `tiers` defaults to the published
 *  band table; the API passes the admin-configured bands from settings. */
export function sweepInterestSharePct(
  amount: number,
  tiers: readonly { minAmount: number; sharePct: number }[] = SWEEP_INTEREST_SHARE_TIERS,
): number {
  const sorted = [...tiers].sort((a, b) => a.minAmount - b.minAmount);
  let pct = sorted[0]?.sharePct ?? SWEEP_INTEREST_SHARE_TIERS[0].sharePct;
  for (const t of sorted) if (amount >= t.minAmount) pct = t.sharePct;
  return pct;
}

// ---- Currencies ----
/** Active ISO 4217 currency codes with display names — the single source of
 *  truth for wallet creation, FX targets and bank-account currency pickers.
 *  Codes are uppercase 3-letter; `fund` marks currencies commonly used for
 *  cash management (listed first in pickers). */
export interface CurrencyInfo { code: string; name: string; fund?: boolean }

export const CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'AED', name: 'UAE Dirham', fund: true },
  { code: 'AFN', name: 'Afghan Afghani' },
  { code: 'ALL', name: 'Albanian Lek' },
  { code: 'AMD', name: 'Armenian Dram' },
  { code: 'ANG', name: 'Netherlands Antillean Guilder' },
  { code: 'AOA', name: 'Angolan Kwanza' },
  { code: 'ARS', name: 'Argentine Peso' },
  { code: 'AUD', name: 'Australian Dollar', fund: true },
  { code: 'AWG', name: 'Aruban Florin' },
  { code: 'AZN', name: 'Azerbaijani Manat' },
  { code: 'BAM', name: 'Bosnia-Herzegovina Convertible Mark' },
  { code: 'BBD', name: 'Barbadian Dollar' },
  { code: 'BDT', name: 'Bangladeshi Taka' },
  { code: 'BGN', name: 'Bulgarian Lev' },
  { code: 'BHD', name: 'Bahraini Dinar' },
  { code: 'BIF', name: 'Burundian Franc' },
  { code: 'BMD', name: 'Bermudian Dollar' },
  { code: 'BND', name: 'Brunei Dollar' },
  { code: 'BOB', name: 'Bolivian Boliviano' },
  { code: 'BOV', name: 'Bolivian Mvdol' },
  { code: 'BRL', name: 'Brazilian Real', fund: true },
  { code: 'BSD', name: 'Bahamian Dollar' },
  { code: 'BTN', name: 'Bhutanese Ngultrum' },
  { code: 'BWP', name: 'Botswana Pula' },
  { code: 'BYN', name: 'Belarusian Ruble' },
  { code: 'BZD', name: 'Belize Dollar' },
  { code: 'CAD', name: 'Canadian Dollar', fund: true },
  { code: 'CDF', name: 'Congolese Franc' },
  { code: 'CHE', name: 'WIR Euro' },
  { code: 'CHF', name: 'Swiss Franc', fund: true },
  { code: 'CHW', name: 'WIR Franc' },
  { code: 'CLF', name: 'Chilean Unit of Account (UF)' },
  { code: 'CLP', name: 'Chilean Peso' },
  { code: 'CNY', name: 'Chinese Yuan' },
  { code: 'COP', name: 'Colombian Peso' },
  { code: 'COU', name: 'Colombian Real Value Unit' },
  { code: 'CRC', name: 'Costa Rican Colon' },
  { code: 'CUP', name: 'Cuban Peso' },
  { code: 'CVE', name: 'Cape Verdean Escudo' },
  { code: 'CZK', name: 'Czech Koruna' },
  { code: 'DJF', name: 'Djiboutian Franc' },
  { code: 'DKK', name: 'Danish Krone' },
  { code: 'DOP', name: 'Dominican Peso' },
  { code: 'DZD', name: 'Algerian Dinar' },
  { code: 'EGP', name: 'Egyptian Pound' },
  { code: 'ERN', name: 'Eritrean Nakfa' },
  { code: 'ETB', name: 'Ethiopian Birr' },
  { code: 'EUR', name: 'Euro', fund: true },
  { code: 'FJD', name: 'Fijian Dollar' },
  { code: 'FKP', name: 'Falkland Islands Pound' },
  { code: 'GBP', name: 'British Pound', fund: true },
  { code: 'GEL', name: 'Georgian Lari' },
  { code: 'GHS', name: 'Ghanaian Cedi', fund: true },
  { code: 'GIP', name: 'Gibraltar Pound' },
  { code: 'GMD', name: 'Gambian Dalasi' },
  { code: 'GNF', name: 'Guinean Franc' },
  { code: 'GTQ', name: 'Guatemalan Quetzal' },
  { code: 'GYD', name: 'Guyanese Dollar' },
  { code: 'HKD', name: 'Hong Kong Dollar', fund: true },
  { code: 'HNL', name: 'Honduran Lempira' },
  { code: 'HTG', name: 'Haitian Gourde' },
  { code: 'HUF', name: 'Hungarian Forint' },
  { code: 'IDR', name: 'Indonesian Rupiah' },
  { code: 'ILS', name: 'Israeli New Shekel', fund: true },
  { code: 'INR', name: 'Indian Rupee', fund: true },
  { code: 'IQD', name: 'Iraqi Dinar' },
  { code: 'IRR', name: 'Iranian Rial' },
  { code: 'ISK', name: 'Icelandic Krona' },
  { code: 'JMD', name: 'Jamaican Dollar' },
  { code: 'JOD', name: 'Jordanian Dinar' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'KES', name: 'Kenyan Shilling', fund: true },
  { code: 'KGS', name: 'Kyrgyzstani Som' },
  { code: 'KHR', name: 'Cambodian Riel' },
  { code: 'KMF', name: 'Comorian Franc' },
  { code: 'KPW', name: 'North Korean Won' },
  { code: 'KRW', name: 'South Korean Won' },
  { code: 'KWD', name: 'Kuwaiti Dinar' },
  { code: 'KYD', name: 'Cayman Islands Dollar' },
  { code: 'KZT', name: 'Kazakhstani Tenge' },
  { code: 'LAK', name: 'Lao Kip' },
  { code: 'LBP', name: 'Lebanese Pound' },
  { code: 'LKR', name: 'Sri Lankan Rupee' },
  { code: 'LRD', name: 'Liberian Dollar' },
  { code: 'LSL', name: 'Lesotho Loti' },
  { code: 'LYD', name: 'Libyan Dinar' },
  { code: 'MAD', name: 'Moroccan Dirham' },
  { code: 'MDL', name: 'Moldovan Leu' },
  { code: 'MGA', name: 'Malagasy Ariary' },
  { code: 'MKD', name: 'Macedonian Denar' },
  { code: 'MMK', name: 'Myanmar Kyat' },
  { code: 'MNT', name: 'Mongolian Tugrik' },
  { code: 'MOP', name: 'Macanese Pataca' },
  { code: 'MRU', name: 'Mauritanian Ouguiya' },
  { code: 'MUR', name: 'Mauritian Rupee' },
  { code: 'MVR', name: 'Maldivian Rufiyaa' },
  { code: 'MWK', name: 'Malawian Kwacha' },
  { code: 'MXN', name: 'Mexican Peso', fund: true },
  { code: 'MXV', name: 'Mexican Unidad de Inversion' },
  { code: 'MYR', name: 'Malaysian Ringgit' },
  { code: 'MZN', name: 'Mozambican Metical' },
  { code: 'NAD', name: 'Namibian Dollar' },
  { code: 'NGN', name: 'Nigerian Naira', fund: true },
  { code: 'NIO', name: 'Nicaraguan Cordoba Oro' },
  { code: 'NOK', name: 'Norwegian Krone' },
  { code: 'NPR', name: 'Nepalese Rupee' },
  { code: 'NZD', name: 'New Zealand Dollar', fund: true },
  { code: 'OMR', name: 'Omani Rial' },
  { code: 'PAB', name: 'Panamanian Balboa' },
  { code: 'PEN', name: 'Peruvian Sol' },
  { code: 'PGK', name: 'Papua New Guinean Kina' },
  { code: 'PHP', name: 'Philippine Peso', fund: true },
  { code: 'PKR', name: 'Pakistani Rupee' },
  { code: 'PLN', name: 'Polish Zloty' },
  { code: 'PYG', name: 'Paraguayan Guarani' },
  { code: 'QAR', name: 'Qatari Riyal' },
  { code: 'RON', name: 'Romanian Leu' },
  { code: 'RSD', name: 'Serbian Dinar' },
  { code: 'RUB', name: 'Russian Ruble' },
  { code: 'RWF', name: 'Rwandan Franc' },
  { code: 'SAR', name: 'Saudi Riyal', fund: true },
  { code: 'SBD', name: 'Solomon Islands Dollar' },
  { code: 'SCR', name: 'Seychellois Rupee' },
  { code: 'SDG', name: 'Sudanese Pound' },
  { code: 'SEK', name: 'Swedish Krona' },
  { code: 'SGD', name: 'Singapore Dollar', fund: true },
  { code: 'SHP', name: 'Saint Helena Pound' },
  { code: 'SLE', name: 'Sierra Leonean Leone' },
  { code: 'SOS', name: 'Somali Shilling' },
  { code: 'SRD', name: 'Surinamese Dollar' },
  { code: 'SSP', name: 'South Sudanese Pound' },
  { code: 'STN', name: 'Sao Tome and Principe Dobra' },
  { code: 'SVC', name: 'Salvadoran Colon' },
  { code: 'SYP', name: 'Syrian Pound' },
  { code: 'SZL', name: 'Swazi Lilangeni' },
  { code: 'THB', name: 'Thai Baht' },
  { code: 'TJS', name: 'Tajikistani Somoni' },
  { code: 'TMT', name: 'Turkmenistani Manat' },
  { code: 'TND', name: 'Tunisian Dinar' },
  { code: 'TOP', name: 'Tongan Paanga' },
  { code: 'TRY', name: 'Turkish Lira' },
  { code: 'TTD', name: 'Trinidad and Tobago Dollar' },
  { code: 'TWD', name: 'New Taiwan Dollar' },
  { code: 'TZS', name: 'Tanzanian Shilling' },
  { code: 'UAH', name: 'Ukrainian Hryvnia' },
  { code: 'UGX', name: 'Ugandan Shilling' },
  { code: 'USD', name: 'US Dollar', fund: true },
  { code: 'USN', name: 'US Dollar (Next day)' },
  { code: 'UYI', name: 'Uruguayan Peso en Unidades Indexadas' },
  { code: 'UYU', name: 'Uruguayan Peso' },
  { code: 'UYW', name: 'Uruguayan Unidad Previsional' },
  { code: 'UZS', name: 'Uzbekistani Som' },
  { code: 'VED', name: 'Venezuelan Digital Bolivar' },
  { code: 'VES', name: 'Venezuelan Bolivar Soberano' },
  { code: 'VND', name: 'Vietnamese Dong' },
  { code: 'VUV', name: 'Vanuatu Vatu' },
  { code: 'WST', name: 'Samoan Tala' },
  { code: 'XAF', name: 'CFA Franc BEAC' },
  { code: 'XAG', name: 'Silver (troy ounce)' },
  { code: 'XAU', name: 'Gold (troy ounce)' },
  { code: 'XBA', name: 'European Composite Unit' },
  { code: 'XBB', name: 'European Monetary Unit' },
  { code: 'XBC', name: 'European Unit of Account 9' },
  { code: 'XBD', name: 'European Unit of Account 17' },
  { code: 'XCD', name: 'East Caribbean Dollar' },
  { code: 'XCG', name: 'Caribbean Guilder' },
  { code: 'XDR', name: 'IMF Special Drawing Rights' },
  { code: 'XOF', name: 'CFA Franc BCEAO' },
  { code: 'XPD', name: 'Palladium (troy ounce)' },
  { code: 'XPF', name: 'CFP Franc' },
  { code: 'XPT', name: 'Platinum (troy ounce)' },
  { code: 'XSU', name: 'Sucre' },
  { code: 'XTS', name: 'Testing Code' },
  { code: 'XUA', name: 'ADB Unit of Account' },
  { code: 'XXX', name: 'No Currency' },
  { code: 'YER', name: 'Yemeni Rial' },
  { code: 'ZAR', name: 'South African Rand', fund: true },
  { code: 'ZMW', name: 'Zambian Kwacha' },
  { code: 'ZWL', name: 'Zimbabwean Dollar' },
];

/** Set of valid ISO 4217 codes for validation. */
export const CURRENCY_CODES = new Set(CURRENCIES.map(c => c.code));

export interface Plan {
  id: 'core' | 'professional' | 'enterprise';
  name: string;
  /** @deprecated superseded by SWEEP_INTEREST_SHARE_TIERS — retained for API
   *  compatibility; sweep fees are a share of interest, not per-transaction. */
  feePct: number;
  features: string[];
  /** Per-plan feature availability, enforced server-side via requireFeature(). */
  featureFlags?: Partial<Record<PlanFeatureKey, boolean>>;
}

/** Enforceable, plan-gated platform features. Toggles live in Admin → Global
 *  Settings → Pricing and are enforced by requireFeature() middleware. */
export type PlanFeatureKey =
  // — Core treasury —
  | 'predictive_forecasting'   // /api/ai/forecast (Insights forecast + suggestions)
  | 'wallet_operations'        // wallet send/convert/escrow operations
  | 'escrow_holds'             // wallet escrow balance freeze/release
  | 'beneficiary_directory'    // beneficiary address book (
  | 'fx_quotes'                // transparent, quote-locked FX conversions
  | 'alerts_engine'            // user-configurable alert rules
  | 'cash_position'            // consolidated cash snapshot + forecast overlay
  | 'csv_exports'              // CSV exports of core datasets
  | 'sweep_rules'              // creating/editing sweep rules
  // — Investment —
  | 'repo_trading'             // repo order placement
  | 'repo_market_data'         // live repo market data feeds
  // — Control & governance —
  | 'dual_auth_approvals'      // creating maker/checker approval requests
  | 'audit_trail'              // hash-chained tamper-evident audit ledger
  | 'role_management'          // organization roles & delegation (admin)
  // — Developer platform —
  | 'developer_api'            // sandbox API keys
  | 'webhooks'                 // outbound event webhooks
  | 'sandbox_keys'             // sk_test_ keys (subset of developer_api)
  // — Platform —
  | 'integrations'             // bank integrations (Plaid / Salt Edge / Mono)
  | 'executive_reports'        // scheduled + on-demand reports
  | 'goals'                    // savings goals engine (client engagement)
  | 'ai_concierge';            // ALIC chat assistant

export interface PlanFeatureDef {
  key: PlanFeatureKey;
  label: string;
  description: string;
}

export const PLAN_FEATURES: PlanFeatureDef[] = [
  { key: 'predictive_forecasting', label: 'Predictive forecasting', description: 'Liquidity forecast, threshold optimizer & AI suggestions' },
  { key: 'wallet_operations', label: 'Wallet operations', description: 'Send, convert, and escrow wallet transactions' },
  { key: 'escrow_holds', label: 'Escrow holds', description: 'Freeze and release wallet funds under escrow conditions' },
  { key: 'beneficiary_directory', label: 'Beneficiary directory', description: 'Address book for payment counterparties' },
  { key: 'fx_quotes', label: 'FX quotes & conversions', description: 'Transparent, quote-locked FX conversions with disclosed spread' },
  { key: 'alerts_engine', label: 'Alert rules engine', description: 'User-configurable balance, rate and transaction alerts' },
  { key: 'cash_position', label: 'Consolidated cash position', description: 'Real-time bank+wallet+portfolio+repo cash snapshot with forecast overlay' },
  { key: 'csv_exports', label: 'CSV exports', description: 'Download transactions, sweeps, audit and ledger data' },
  { key: 'sweep_rules', label: 'Sweep rules', description: 'Create and automate overnight sweep rules' },
  { key: 'repo_trading', label: 'Repo trading', description: 'Place and manage repo orders with providers' },
  { key: 'repo_market_data', label: 'Repo market data', description: 'Live SOFR / EFFR / repo benchmark feeds' },
  { key: 'dual_auth_approvals', label: 'Dual-authorization approvals', description: 'Maker/checker queue for high-value operations' },
  { key: 'audit_trail', label: 'Audit trail', description: 'Hash-chained tamper-evident ledger of every operation' },
  { key: 'role_management', label: 'Role management', description: 'Organization roles, delegation and access control' },
  { key: 'developer_api', label: 'Developer API', description: 'Create and manage sandbox API keys' },
  { key: 'webhooks', label: 'Webhooks', description: 'Event-driven HTTP push with HMAC-SHA256 signing and retries' },
  { key: 'sandbox_keys', label: 'Sandbox keys', description: 'Isolated test keys against sandbox data' },
  { key: 'integrations', label: 'Bank integrations', description: 'Plaid, Salt Edge and Mono bank links' },
  { key: 'executive_reports', label: 'Executive reports', description: 'Scheduled and on-demand executive treasury reports' },
  { key: 'goals', label: 'Savings goals', description: 'Goal-based saving and funding progress tracking' },
  { key: 'ai_concierge', label: 'ALIC AI concierge', description: 'AI liquidity assistant with natural-language queries' },
];

export interface FeatureStatus {
  key: PlanFeatureKey;
  label: string;
  description: string;
  enabled: boolean;
}

export interface FeaturesResponse {
  planId: string;
  planName: string;
  features: FeatureStatus[];
}

export interface FeeStatement {
  id: string;
  sweepId: string;
  date: string;
  volume: number;          // swept principal
  interest: number;        // interest earned at settlement
  sharePct: number;        // our share of that interest (locked at sweep time)
  fee: number;             // sharePct × interest
  net: number;             // interest the user keeps
}

export interface BillingInfo {
  plan: Plan;
  /** SweepPro's share of settled sweep interest this month. */
  feesThisMonth: number;
  /** Total interest earned by settled sweeps this month. */
  interestThisMonth: number;
  /** Interest the user kept (interest − fees). */
  keptThisMonth: number;
  /** Principal volume of settled sweeps this month. */
  volumeThisMonth: number;
  /** fees ÷ interest × 100 across settled sweeps (0 when no interest). */
  blendedSharePct: number;
  recentFees: FeeStatement[];
  cards: { id: string; brand: string; last4: string; exp: string; primary: boolean }[];
}

// ---- Executive reports ----
export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  cadence: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'on-demand';
  audience: string;
}

export interface GeneratedReport {
  id: string;
  templateId: string;
  name: string;
  from: string;
  to: string;
  generatedAt: string;
  content: string;
  pdfBase64?: string;
  /** Key figures for card display (absent on legacy rows). */
  meta?: ReportMeta;
}

export interface ReportMeta {
  sweeps: number;
  volume: number;
  interest: number;
  fees: number;
}

export interface DeliverySettings {
  email: string;
  enabled: boolean;
  frequency: 'daily' | 'weekly' | 'monthly';
  includeCharts: boolean;
  recipients: string[];
  /** Optional user-chosen report template for scheduled deliveries; empty/
   *  unknown falls back to the frequency-matched default template. */
  templateId?: string;
}

/** One scheduled-report delivery attempt (jobs.ts runReportDelivery). */
/** Effective SMTP transport health for the admin Health panel — mirrors
 *  mailer.smtpHealth(): named provider, endpoint, credential PRESENCE (never
 *  values) and the last verify handshake result. */
export interface SmtpMailHealth {
  provider: string;
  host: string;
  port: number;
  secure: boolean;                 // implicit TLS when true, STARTTLS when false
  configured: boolean;             // endpoint resolvable from env/preset
  credsPresent: boolean;           // SMTP_USER + SMTP_PASS present (boolean only)
  transportReady: boolean;         // live transport resolved in-process
  lastVerifyAt?: string;           // absent until the first verify handshake ran
  lastVerifyOk?: boolean;
  lastVerifyError?: string;
}

export interface ReportDeliveryRecord {
  at: string;          // ISO timestamp of the delivery attempt
  frequency: 'daily' | 'weekly' | 'monthly';
  template: string;    // report template name as titled in the email
  recipients: string[]; // primary recipient + every extra recipient actually emailed
  pdfSizeBytes: number;
  status: 'sent' | 'failed';
  error?: string;      // set when status === 'failed' (trimmed)
}

/** Per-user report-delivery overview for the admin panel. */
export interface ReportDeliveryAccountOverview {
  userId: string;
  userName: string;
  userEmail: string;
  deliveryEnabled: boolean;
  frequency: DeliverySettings['frequency'] | null;
  history: ReportDeliveryRecord[]; // latest first, bounded
}

// ---- Account settings ----
export interface NotificationPrefs {
  sweepCompletion: boolean;
  sweepFailures: boolean;
  interestMilestones: boolean;
  weeklyDigest: boolean;
  thresholdSuggestions: boolean;
  securityAlerts: boolean;
  channel: 'email' | 'in_app' | 'both';
}

export interface AccountSettings {
  name: string;
  email: string;
  organization: string;
  phone: string;
  timezone: string;
  language: string;
  twoFactorEnabled: boolean;
  notifications: NotificationPrefs;
  privacy: {
    dataSharing: boolean;
    productAnalytics: boolean;
    marketingEmails: boolean;
    auditDataRetentionYears: number;
  };
}

export interface ActiveSession {
  id: string;
  device: string;
  location: string;
  ip: string;
  lastActive: string;
  current: boolean;
}
// ---- Liquidity Manager domain ----
export interface RateTier {
  minAmount: number; // allocation above this earns the tier APY
  apy: number;       // percent, e.g. 5.4
}

export interface PortfolioRate {
  portfolioId: string;
  baseApy: number;   // percent
  tiers: RateTier[];
  dynamicPricing: boolean; // adjust rate with utilization
  history: { date: string; apy: number }[];
}

export interface VestingConfig {
  portfolioId: string;
  lockUpDays: number;
  vestingPeriodDays: number;
  cliffDays: number;
  earlyWithdrawalPenaltyPct: number;
  penaltyWaiverAfterDays: number;
}

export interface RiskLimits {
  portfolioId: string;
  maxUtilizationPct: number;
  maxSingleClientPct: number;
  maxInstrumentPct: number;
  varLimitPct: number;
  stressLossPct: number;
  compliance: { name: string; status: 'pass' | 'review' | 'fail'; lastChecked: string }[];
}

export interface ManagerClient {
  id: string;
  name: string;
  organization: string;
  email: string;
  tier: 'institutional' | 'professional' | 'standard';
  status: 'active' | 'onboarding' | 'suspended';
  since: string;
  totalAllocated: number;
  allocations: { portfolioId: string; amount: number }[];
  preferences: { riskAppetite: 'conservative' | 'moderate' | 'aggressive'; liquidityNeedDays: number; preferredContact: string };
  commLog?: CommLogEntry[];
  // KYC/AML — managers run verification on behalf of clients before onboarding approval.
  kycStatus?: 'not_started' | 'in_progress' | 'in_review' | 'verified' | 'failed';
  kycProvider?: string;
  kycReference?: string;
  kycCompletedAt?: string;
  amlStatus?: 'pending' | 'clear' | 'flagged';
  amlScreenedAt?: string;
}

export interface ManagerDashboardSummary {
  activePortfolios: number;
  totalAum: number;
  avgYield: number;
  clientCount: number;
  utilizationSeries: { date: string; aum: number }[];
  topPortfolios: { id: string; name: string; aum: number; yield: number }[];
  alerts: string[];
  performance: {
    totalInterest: number;
    realizedApy: number;
    benchmarkDelta: number;
  };
  activityToday: { id: string; clientName: string; portfolioName: string; amount: number; at: string; status: string }[];
  pendingActions: { id: string; kind: 'onboarding' | 'compliance' | 'capacity' | 'alert'; title: string; detail: string; link: string }[];
}

export interface AllocationRule {
  id: string;
  portfolioId: string;
  priority: number;
  maxSharePct: number;
  active: boolean;
}

export interface MarketRate {
  category: string;
  marketApy: number;
  ourApy: number;
  delta: number;
}

// ── Real-time repo market data (NY Fed / OFR STFM / Bank of Canada) ───────────

export interface RepoRateSeries {
  key: string;            // stable identifier, e.g. 'sofr', 'corra'
  label: string;          // display name
  rate: number;           // percent, e.g. 3.68
  asOf: string;           // YYYY-MM-DD effective date of the observation
  volume?: number;        // observation-day volume (billions, currency units as noted)
  volumeUnit?: 'USD' | 'CAD';
  history: { date: string; value: number }[];  // most recent N points, oldest → newest
  source: 'NY Fed' | 'OFR STFM' | 'Bank of Canada' | 'DTCC GCF' | 'TMX Analytics';
  sourceUrl: string;
  note?: string;
}

export interface RepoOperation {
  operationId: string;
  operationDate: string;
  operationType: 'Reverse Repo' | 'Repo';
  method: string;
  term: string;
  awardRatePct: number | null;
  offeringRatePct: number | null;
  totalAmtAccepted: number;
  totalAmtSubmitted: number;
  participatingCpty: number | null;
  securityType: string | null;
}

export interface RepoMarketSnapshot {
  fetchedAt: string;
  stale: boolean;
  rates: RepoRateSeries[];
  operations: RepoOperation[];
  marketContext: {
    usOvernightBpsRange: [number, number] | null;
    triPartyDvpSpreadBps: number | null;
    corraSofrSpreadBps: number | null;
  };
  sources: { name: string; status: 'ok' | 'failed'; detail?: string }[];
}

export interface StressScenario {
  id: string;
  name: string;
  description: string;
  /** Signed impact on annual income (USD/yr). */
  impactAmount: number;
  /** impactAmount as a percentage of annualIncome. */
  impactPct: number;
  /** Signed mark-to-market impact on AUM (USD), when the scenario moves prices. */
  navImpactAmount?: number;
  /** navImpactAmount as a percentage of totalAum. */
  navImpactPct?: number;
  severity: 'low' | 'medium' | 'high';
}

export interface MaturityItem {
  id: string;
  clientName: string;
  portfolioName: string;
  amount: number;
  investedAt: string;
  maturesAt: string;
  earlyPenaltyPct: number;
}

export interface CommLogEntry {
  date: string;
  channel: 'email' | 'call' | 'meeting' | 'in-app';
  note: string;
}

// ---- Admin portal ----
export interface AdminDashboardSummary {
  systemStatus: 'operational' | 'degraded' | 'maintenance';
  activeUsers: number;
  suspendedUsers: number;
  newUsers30d: number;
  userGrowth: { date: string; users: number }[];
  txVolume: { date: string; volume: number; count: number }[];
  revenue: { totalFees: number; thisMonth: number; projectedAnnual: number };
  criticalAlerts: { id: string; severity: 'red' | 'yellow'; title: string; detail: string }[];
}

export interface FeatureFlag {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
}

export interface ProcessingRules {
  sweepCutoffTime: string;
  returnTime: string;
  batchIntervalMinutes: number;
  maxRetries: number;
  retryBackoffMinutes: number;
}

export interface TransactionLimits {
  systemDailyMax: number;
  perUserDailyDefault: number;
  largeTxApprovalThreshold: number;
}

export interface MaintenanceConfig {
  enabled: boolean;
  window: string;
  message: string;
  notifyHoursBefore: number;
}

export interface SystemConfig {
  global: PlatformSettings;
  featureFlags: FeatureFlag[];
  processing: ProcessingRules;
  limits: TransactionLimits;
  maintenance: MaintenanceConfig;
}

export interface RoleDef {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  permissions: string[]; // permission keys
  userCount: number;
}

export interface PermissionDef {
  key: string;
  category: string;
  label: string;
}

export interface ComplianceData {
  frameworks: { name: string; status: 'compliant' | 'review' | 'action_needed'; lastAudit: string; nextAudit: string }[];
  upcomingAudits: { id: string; name: string; type: string; date: string; auditor: string }[];
  violations: { id: string; title: string; severity: 'low' | 'medium' | 'high'; detected: string; status: 'open' | 'investigating' | 'resolved'; detail: string }[];
  policies: { id: string; name: string; version: string; updated: string; status: 'active' | 'draft' }[];
}

export interface HealthData {
  services: { name: string; status: 'healthy' | 'degraded' | 'down'; latencyMs: number; uptime30d: number }[];
  performance: { time: string; cpu: number; memory: number; latencyMs: number }[];
  apiIntegrations: { name: string; status: 'live' | 'simulated'; responseMs: number; successRate: number }[];
  errors: { id: string; time: string; service: string; message: string; count: number }[];
  uptimeSeries: { date: string; uptime: number }[];
}

export interface UserActivity {
  userId: string;
  lastLogin: string;
  loginCount30d: number;
  sweeps30d: number;
  volume30d: number;
  events: { action: string; at: string; ip: string }[];
  /** Plan, role and status changes made by administrators, newest first. */
  history: AccountChangeEntry[];
}

// ---- Global settings (platform-wide configuration) ----
export interface BrandingSettings {
  platformName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  loginHeroHeadline: string;
  supportEmail: string;
  supportPhone: string;
  customDomain: string;
  customDomainVerified: boolean;
}

// ---- Savings goals (P1 roadmap) ----
/** A client goal: target amount/currency by target date, optional funding
 *  account and monthly contribution plan. `progress`/`funded`/`onTrack` come
 *  from the API derived from live balances — never sent by the client. */
export interface Goal {
  id: string;
  userId: string;
  name: string;
  currency: string;
  targetAmount: number;
  targetDate?: string;          // ISO date
  accountId?: string;           // funding wallet/account id
  monthlyPlanned: number;
  note?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Goal + server-derived progress for the Dashboard widget. */
export interface GoalProgress extends Goal {
  funded: number;               // current balance of the funding account (0 if none)
  progressPct: number;          // 0–100, clamped
  monthsLeft: number | null;    // from targetDate when set
  onTrack: boolean;             // monthlyPlanned × monthsLeft ≥ remaining (heuristic)
}

/** Public projection of branding — safe to serve unauthenticated (no secrets,
 *  no URLs beyond the uploaded logo/favicon). Consumed by the auth pages so
 *  the login hero headline and wordmark follow Admin → Global Settings →
 *  Branding instead of hardcoded copy. */
export interface PublicBranding {
  platformName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  loginHeroHeadline: string;
  /** Public legal-document links from Admin → Global Settings → Legal. */
  legal?: {
    termsUrl: string;
    privacyUrl: string;
    dpaUrl: string;
    cookieBannerEnabled: boolean;
  };
}

export interface LocalizationSettings {
  defaultLanguage: string;
  enabledLanguages: string[];
  defaultTimezone: string;
  defaultCurrency: string;
  dateFormat: 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
  numberFormat: '1,234.56' | '1.234,56' | "1'234.56";
  firstDayOfWeek: 'monday' | 'sunday';
}

export interface EmailSettings {
  enabled: boolean;
  provider: 'smtp' | 'sendgrid' | 'postmark' | 'ses' | 'maildog';
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  encryption: 'none' | 'tls' | 'ssl';
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

export interface SmsSettings {
  enabled: boolean;
  provider: 'twilio' | 'africastalking' | 'vonage' | 'termii';
  senderId: string;
  apiEndpoint: string;
  monthlyMessageLimit: number;
}

export interface NotificationDefaults {
  emailEnabled: boolean;
  smsEnabled: boolean;
  inAppEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  digestDay: 'monday' | 'friday' | 'sunday';
}

export interface SecurityPolicySettings {
  passwordMinLength: number;
  requireUppercase: boolean;
  requireNumber: boolean;
  requireSymbol: boolean;
  sessionTimeoutMinutes: number;
  maxFailedLogins: number;
  lockoutMinutes: number;
  ipAllowlist: string;
  enforce2faForAdmins: boolean;
}

export interface ApiSettings {
  rateLimitPerMin: number;
  burstLimit: number;
  corsOrigins: string;
  webhookTimeoutSec: number;
  maxApiKeysPerUser: number;
  sandboxMode: boolean;
}

export interface PricingPlanConfig {
  id: string;
  name: string;
  feePct: number;
  minMonthlyFee: number;
  features: string[];
  featureFlags?: Partial<Record<PlanFeatureKey, boolean>>;
  /** Per-plan sweep share bands: SweepPro's % of interest earned, resolved by
   *  swept amount (ascending minAmount). Absent/empty → the platform-level
   *  pricing.shareTiers apply, then the published defaults. */
  shareTiers?: { minAmount: number; sharePct: number }[];
  /** Per-plan sweep size range shown on the pricing card. `max: null` = no
   *  ceiling; the range itself `null`/absent → inherit the platform
   *  pricing.sweepRange. */
  sweepRange?: { min: number; max: number | null } | null;
}

export interface PricingSettings {
  currency: string;
  billingDayOfMonth: number;
  largeVolumeThreshold: number;
  largeVolumeFeePct: number;
  plans: PricingPlanConfig[];
  /** Platform fallback sweep share bands (Global Settings → Pricing). A plan's
   *  own shareTiers win when set; this applies to plans without bands, then
   *  SWEEP_INTEREST_SHARE_TIERS is the final default. New sweeps lock the
   *  resolved share at placement; edits never re-rate existing sweeps. */
  shareTiers?: { minAmount: number; sharePct: number }[];
  /** Platform default sweep size range for pricing cards. A plan's own
   *  sweepRange wins when set; absent everywhere → derived from the lowest
   *  share-band threshold with no ceiling. */
  sweepRange?: { min: number; max: number | null };
}

export interface LegalSettings {
  termsUrl: string;
  privacyUrl: string;
  dpaUrl: string;
  cookieBannerEnabled: boolean;
  marketingOptOutLink: boolean;
}

export interface DataManagementSettings {
  auditRetentionYears: number;
  transactionRetentionYears: number;
  nightlyBackup: boolean;
  backupRetentionDays: number;
  anonymizeInactiveAfterMonths: number;
  exportFormat: 'json' | 'csv' | 'both';
}

export interface AiAdminSettings {
  /** Admin-console kill switch for the in-app AI administrator service. */
  enabled: boolean;
}

export interface GlobalSettings {
  branding: BrandingSettings;
  localization: LocalizationSettings;
  email: EmailSettings;
  sms: SmsSettings;
  notifications: NotificationDefaults;
  security: SecurityPolicySettings;
  api: ApiSettings;
  pricing: PricingSettings;
  legal: LegalSettings;
  data: DataManagementSettings;
  aiAdmin: AiAdminSettings;
}

// ---- Chat / notifications / teams ----
export interface ChatAttachment {
  name: string;
  type: string;
  size: number;
  dataUrl?: string; // inline for small files
}

export interface ChatMessage {
  id: string;
  threadId: string;
  senderId: string;
  senderName: string;
  content: string;
  attachments: ChatAttachment[];
  reactions: { emoji: string; userId: string }[];
  createdAt: string;
  encrypted: boolean;
}

export interface ChatThreadInfo {
  id: string;
  participants: { id: string; name: string; organization: string }[];
  lastMessage: { content: string; senderName: string; at: string } | null;
  updatedAt: string;
}

/** Live snapshot served on SSE connect and after each balance-moving event. */
export interface RealtimeSnapshot {
  totalBalance: number;
  accounts: number;
  timestamp: string;
}

export interface AppNotification {
  id: string;
  userId: string;
  kind: 'sweep' | 'alert' | 'chat' | 'team' | 'billing' | 'security' | 'compliance' | 'repo';
  title: string;
  detail: string;
  /** In-app deep link (SPA route, e.g. /wallets). Clicking the notification
   *  navigates here; empty string = no destination (bell stays on read-toggle). */
  link: string;
  at: string;
  read: boolean;
}

export interface TeamMember {
  id: string;
  ownerId: string;
  name: string;
  email: string;
  role: 'owner' | 'treasurer' | 'analyst' | 'viewer';
  status: 'active' | 'invited';
  invitedAt: string;
}

export interface CustomVestingTerm {
  id: string;
  clientId: string;
  clientName: string;
  lockUpDays: number;
  penaltyPct: number;
  createdAt: string;
}

// ---- API access ----
export interface ApiKeyInfo {
  id: string;
  name: string;
  maskedKey: string;
  /** 'live' keys get the 1000 req/min tier and full endpoint access;
   *  'test' keys (sk_test_…) are rate-limited to 100 req/min and hard-blocked
   *  from every money-moving endpoint. */
  mode?: 'live' | 'test';
  permissions: string[];
  createdAt: string;
  lastUsedAt?: string;
  expiresAt: string;
}

export interface WebhookInfo {
  id: string;
  url: string;
  events: string[];
  active: boolean;
}

export interface AuditEvent extends AuditEntry {
  category: 'user' | 'system' | 'security' | 'data' | 'financial';
  ip: string;
  status: 'success' | 'failed' | 'pending';
  detail?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

// ---- Compliance onboarding (KYC / KYB / AML) ----
export type KycEntityType = 'individual' | 'corporate' | 'trust';
export type OnboardingStatus =
  | 'not_started'
  | 'identity_collection'
  | 'verification'
  | 'risk_assessment'
  | 'edd_review'
  | 'bank_verification'
  | 'approved'
  | 'rejected';
export type OnboardingRiskTier = 1 | 2 | 3;
export type OnboardingCheckStatus = 'pending' | 'passed' | 'flagged' | 'failed';

export type OnboardingDocumentCategory =
  | 'government_id' | 'selfie' | 'proof_of_address'
  | 'incorporation' | 'ownership' | 'authority' | 'financials'
  | 'bank_letter' | 'source_of_wealth';

export interface OnboardingCheck {
  id: string;
  stage: number;
  label: string;
  status: OnboardingCheckStatus;
  detail: string;
  checkedAt: string;
}

export interface OnboardingDocument {
  id: string;
  category: OnboardingDocumentCategory;
  name: string;
  size: number;
  uploadedAt: string;
  sha256: string;
  status: 'pending' | 'verified' | 'rejected';
}

export interface BeneficialOwner {
  name: string;
  ownershipPct: number;
  nationality: string;
  address: string;
  isPep: boolean;
}

export interface PersonalKycData {
  fullLegalName: string;
  dateOfBirth: string;
  nationality: string;
  residentialAddress: string;
  taxId: string;
  idType: 'passport' | 'drivers_license' | 'national_id';
  idNumber: string;
  sourceOfFunds: string;
  isPep: boolean;
  pepDetails?: string;
}

export interface CorporateKybData {
  legalName: string;
  registrationNumber: string;
  incorporationJurisdiction: string;
  registeredAddress: string;
  operatingAddress: string;
  industry: string;
  foundedYear: number;
  expectedMonthlyVolume: number;
  sourceOfFunds: string;
  corporateStructure: string;
  beneficialOwners: BeneficialOwner[];
  authorizedSignatories: string;
  boardResolutionConfirmed: boolean;
}

/** Dynamic risk-assessment questionnaire answers (scored server-side into
 *  the 1/2/3 risk tier and EDD requirement). */
export interface OnboardingRiskAnswers {
  industry: string;
  expectedMonthlyVolumeUsd: number;
  /** Free-text jurisdictions the entity operates in / serves. */
  operatingJurisdictions: string[];
  sourceOfFunds: string;
  cryptoExposure: 'none' | 'occasional' | 'frequent';
  pepExposure: 'none' | 'self' | 'family_member' | 'close_associate';
  cashIntensive: boolean;
}

/** Watchlist a screening hit came from (rules-based engine — no external API). */
export type ScreeningListId =
  | 'ofac_sdn' | 'un_sc_sanctions' | 'eu_sanctions' | 'peps'
  | 'adverse_media' | 'fatf_high_risk';

export interface OnboardingScreeningHit {
  list: ScreeningListId;
  listLabel: string;
  /** The name/entity that was screened. */
  subject: string;
  subjectRole: string;
  /** Watchlist entry or keyword that produced the hit. */
  matchedEntry: string;
  /** Fuzzy-match confidence 0..1 (1 = exact normalized match). */
  score: number;
  decision: 'match' | 'possible';
  detail: string;
}

/** Result of the rules-based AML/sanctions screening pass stored on the
 *  application. Re-runnable by compliance via the admin rescreen endpoint. */
export interface OnboardingScreening {
  engine: 'rules';
  screenedAt: string;
  subjects: { name: string; role: string }[];
  listsChecked: ScreeningListId[];
  hits: OnboardingScreeningHit[];
  clear: boolean;
}

/** Versioned consent/terms acceptance recorded at submission. */
export interface OnboardingConsent {
  id: string;
  document: 'terms' | 'privacy' | 'aml' | 'data_processing';
  version: string;
  acceptedAt: string;
}

export type OnboardingBankVerifyStatus = 'pending' | 'verified' | 'flagged';
export type OnboardingBankVerifyMethod = 'account_link' | 'micro_deposit' | 'admin_confirm' | 'name_match';

export interface OnboardingBankVerification {
  status: OnboardingBankVerifyStatus;
  method: OnboardingBankVerifyMethod;
  bankAccountId?: string;
  accountHolder: string;
  /** Simulated micro-deposit amounts in cents the applicant must echo back.
   *  Only ever returned to the account owner (this is their own application);
   *  admins see status, not the amounts. */
  depositAmounts?: number[];
  attempts: number;
  createdAt: string;
  verifiedAt?: string;
  confirmedBy?: string;
}

/** One round of the requested-information loop (admin → applicant). */
export interface OnboardingInfoRequest {
  note: string;
  at: string;
  by: string;
}

export interface OnboardingApplication {
  id: string;
  userId: string;
  status: OnboardingStatus;
  entityType?: KycEntityType;
  country?: string;
  personal?: PersonalKycData;
  corporate?: CorporateKybData;
  documents: OnboardingDocument[];
  checks: OnboardingCheck[];
  riskScore?: number;
  riskTier?: OnboardingRiskTier;
  requiresEdd: boolean;
  bankAccountHolder?: string;
  bankVerified: boolean;
  /** Bank-source verification state (micro-deposit / admin confirm). */
  bankVerification?: OnboardingBankVerification;
  /** Risk questionnaire answers captured during the wizard. */
  questionnaire?: OnboardingRiskAnswers;
  /** Rules-based AML/sanctions screening result (re-runnable by compliance). */
  screening?: OnboardingScreening;
  /** Versioned consent records captured at submission. */
  consents?: OnboardingConsent[];
  /** Extra document categories required because EDD was triggered. */
  eddDocuments?: OnboardingDocumentCategory[];
  /** Requested-information loop log (admin notes to the applicant). */
  infoRequests?: OnboardingInfoRequest[];
  /** Wizard step the draft autosave last parked on (resume hint). */
  draftStep?: number;
  /** Default per-account transfer limits implied by the assigned risk tier,
   *  applied to the applicant's bank accounts at approval. */
  transferLimits?: { daily: number; monthly: number; single: number };
  submittedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  nextVerificationDue?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingSubmitInput {
  entityType: KycEntityType;
  country: string;
  personal?: PersonalKycData;
  corporate?: CorporateKybData;
  documents: { category: OnboardingDocumentCategory; name: string; size: number }[];
  declarations: {
    accurate: boolean;
    sanctions: boolean;
    beneficialOwnership: boolean;
  };
  /** Dynamic risk questionnaire answers (optional for API compatibility —
   *  the wizard always sends them). */
  questionnaire?: OnboardingRiskAnswers;
  /** Versioned consent acceptances (terms/privacy/aml/data_processing). */
  consents?: { document: OnboardingConsent['document']; version: string }[];
}

/** Autosave payload for the onboarding wizard draft (all fields optional). */
export interface OnboardingDraftInput {
  entityType?: KycEntityType;
  country?: string;
  personal?: PersonalKycData;
  corporate?: CorporateKybData;
  draftStep?: number;
}

/** Bank-source verification during onboarding: declare/link the account,
 *  then confirm the simulated micro-deposit amounts (or let compliance
 *  confirm manually for higher-risk files). */
export interface OnboardingBankVerificationInput {
  accountHolder: string;
  /** Existing bank account id (must belong to the applicant). */
  bankAccountId?: string;
  /** Or declare a new account to be created unverified. */
  bank?: {
    institutionName: string;
    accountName: string;
    mask?: string;
    currency?: string;
  };
  /** Micro-deposit confirmation: the amounts (cents) shown to the applicant. */
  depositAmounts?: number[];
}

export interface OnboardingCase extends OnboardingApplication {
  user: Pick<User, 'id' | 'name' | 'email' | 'organization' | 'role' | 'status'>;
}

export interface DashboardSummary {
  totalSwept: number;
  projectedAnnualYield: number;
  activeRules: number;
  ytdEarnings: number;
  interestMtd: number;
  activePortfolios: number;
  nextSweepAt?: string;
  earningsSeries: { date: string; earnings: number; balance: number }[];
  /** Idle cash in USD: USD-account balances minus currently-deployed sweeps.
   *  Computed server-side so multi-currency balances are FX-normalized. */
  idleCashUsd: number;
  /** Total treasury in USD (USD accounts only) for context. */
  totalBalanceUsd: number;
}

export interface Alert {
  id: string;
  severity: 'red' | 'yellow' | 'blue' | 'green';
  title: string;
  detail: string;
  at: string;
}

// ---- Phase 2: user-portal feature completeness ----

/** Consolidated cash position across banks, wallets, portfolios and repo. */
export interface CashPositionSnapshot {
  asOf: string;
  totalAvailable: number;          // banks + wallets (liquid)
  totalInvested: number;           // portfolios + repo outstanding
  totalEscrow: number;             // wallet escrow locks
  netPosition: number;             // available + invested + escrow
  banks: { id: string; institutionName: string; accountName: string; mask: string; currency: string; balance: number; health: string; mode: string }[];
  wallets: { id: string; name: string; currency: string; balance: number; escrowBalance: number }[];
  portfolios: { id: string; name: string; type: string; currency: string; balance: number; targetApy: number }[];
  repo: { outstanding: number; accruedInterest: number; openTrades: number };
  forecast: { date: string; projectedBalance: number; lower: number; upper: number }[];
  forecastAvailable: boolean;
  byCurrency: { currency: string; available: number; invested: number }[];
}

/** User-configurable alert rules evaluated by the jobs scheduler. */
export type AlertRuleType = 'balance_below' | 'balance_above' | 'sweep_failed' | 'rate_move' | 'large_transaction';

export interface AlertRule {
  id: string;
  userId: string;
  type: AlertRuleType;
  label: string;
  threshold?: number;              // balance_below/above: amount; rate_move: bps; large_transaction: amount
  currency?: string;               // for balance rules
  channel: ('in_app' | 'email')[];
  active: boolean;
  lastTriggeredAt?: string;
  triggerCount: number;
  createdAt: string;
}

/** Pending dual-authorization request (maker/checker). */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'cancelled';
export type ApprovalKind = 'wallet_send' | 'manual_sweep' | 'wallet_convert';

export interface ApprovalRequest {
  id: string;
  orgOwnerId: string;              // approver (team owner)
  requesterId: string;             // maker
  requesterName: string;
  kind: ApprovalKind;
  amount: number;
  currency: string;
  summary: string;                 // human-readable description of the action
  payload: Record<string, unknown>; // replayable operation body
  walletId?: string;
  status: ApprovalStatus;
  approverId?: string;
  decidedAt?: string;
  decisionNote?: string;
  executedTransactionId?: string;
  createdAt: string;
}

/** Beneficiary address book entry for wallet sends. */
export interface Beneficiary {
  id: string;
  userId: string;
  name: string;
  identifier: string;              // account number / IBAN / wallet address
  institution?: string;
  currency: string;
  verified: boolean;
  createdAt: string;
  lastUsedAt?: string;
}

/** FX quote with transparent rate + spread disclosure. */
export interface FxQuote {
  id: string;                      // opaque quote id — submit on convert to consume
  fromCurrency: string;
  toCurrency: string;
  midRate: number;                 // market mid rate
  spreadPct: number;               // applied spread, percent
  clientRate: number;              // rate the client actually receives
  fromAmount: number;
  toAmount: number;                // fromAmount × clientRate
  expiresAt: string;               // quote lock expiry (5 min)
  consumedAt?: string;             // set once executed (single-use, idempotent)
  source: string;                  // rate source disclosure
}

/** Repo settlement calendar entry — upcoming maturities across the book. */
export interface RepoSettlementItem {
  tradeId: string;
  providerId: string;
  providerName: string;
  amount: number;
  currency: string;
  ratePct: number;
  maturityDate: string;            // YYYY-MM-DD
  principalReturn: number;
  interestDue: number;
  daysUntil: number;
  status: 'open' | 'matured';
}

export interface RepoSettlementCalendar {
  asOf: string;
  upcoming: RepoSettlementItem[];
  settledLast30Days: { date: string; principalReturned: number; interestCredited: number; trades: number }[];
  totals: { upcomingPrincipal: number; upcomingInterest: number; settledPrincipal30d: number; settledInterest30d: number };
}

// ---- Today's Fund Flow / Fund Flow Visualization (real-time sweep monitor) ----
export interface FundFlowRibbon {
  source: string;                  // bank label, e.g. "JPMorgan Chase ••4321"
  target: string;                  // portfolio / wallet label
  amount: number;
}

export interface FundFlowViolation {
  id: string;
  name: string;
  detail: string;
}

export interface TodayFundFlow {
  kpis: {
    totalSwept: number;
    sweptSparkline: number[];      // per-hour volumes, oldest first
    sweptChangePct: number;
    interestEarnings: number;      // trailing 7 days
    earningsSparkline: number[];   // per-day volumes, oldest first
    earningsChangePct: number;
    activeRules: number;
    successRate: number;           // percent, last 24h
  };
  flows: FundFlowRibbon[];         // banks → targets for the Sankey
  totalFlows: number;
  totalVolume: number;
  targetAccounts: { id: string; name: string; type: string; currency: string; balance: number }[];
  violations: FundFlowViolation[]; // currently-firing alert rules
  recent: { id: string; description: string; amount: number; status: 'pending' | 'swept_out' | 'returned' | 'earned' | 'failed' | 'cancelled'; at: string }[];
  generatedAt: string;
}

// ── Repo auto-rollover events ──────────────────────────────────────

/** One upcoming auto-rollover: an open trade with the policy on. */
export interface UpcomingRollover {
  tradeId: string;
  providerId: string;
  currency: string;
  amount: number;
  ratePct: number;
  interestAmount: number;
  /** Amount that will roll: principal + accrued interest. */
  rolledAmount: number;
  maturityDate: string;   // YYYY-MM-DD
  /** Calendar days until maturity (floored at 0). */
  daysUntil: number;
  /** Chain depth already behind this trade (0 = first leg). */
  rolloverCount: number;
  openDate: string;
}

/** Envelope of GET /api/repo/rollovers/upcoming. */
export interface UpcomingRolloversResponse {
  asOf: string;
  upcoming: UpcomingRollover[];
  totals: {
    count: number;
    nextMaturityDate?: string;
    nextMaturityAmount?: number;
  };
}

// ── Didit identity verification ───────────────────────────────────────────────

/** Literal Didit session status strings — compare case-sensitively. */
export type DiditStatus =
  | 'Not Started' | 'In Progress' | 'Awaiting User' | 'In Review'
  | 'Approved' | 'Declined' | 'Resubmitted' | 'Abandoned' | 'Expired' | 'Kyc Expired';

/** Terminal-active statuses that unlock verified features. */
export const DIDIT_VERIFIED_STATUSES: DiditStatus[] = ['Approved'];

export interface DiditSessionDto {
  sessionId: string;
  status: DiditStatus;
  kind: 'kyc' | 'kyb';
  url: string;
  environment: 'live' | 'sandbox';
  createdAt: string;
  completedAt: string | null;
}

/** Projection of GET /v3/session/{id}/decision/ used by the UI. */
export interface DiditDecisionSummary {
  fullName: string | null;
  dateOfBirth: string | null;
  nationality: string | null;
  documentType: string | null;
  documentNumber: string | null;
  expirationDate: string | null;
  warnings: string[];
  livenessScore: number | null;
  faceMatchScore: number | null;
  amlScore: number | null;
  amlTotalHits: number | null;
  ipCountry: string | null;
  isVpnOrTor: boolean | null;
}

export interface DiditStatusDto {
  session: DiditSessionDto | null;
  decision: DiditDecisionSummary | null;
  verified: boolean;
  configured: boolean;
}

// ── Admin System Status ─────────────────────────────────────────────────────

/** Per-subsystem view: what the platform integrates with and whether it is live. */
export interface SystemSubsystemStatus {
  key: string;
  label: string;
  /** 'live' = real external engine in use; 'baseline' = deterministic fallback; 'unconfigured' = needs credentials. */
  mode: 'live' | 'baseline' | 'unconfigured';
  detail: string;
  /** When the underlying data was fetched/refreshed, if applicable (ISO string). */
  asOf?: string;
}

/** Runtime health of the API process itself. */
export interface SystemRuntimeStatus {
  uptimeSeconds: number;
  heapUsedMb: number;
  heapTotalMb: number;
  rssMb: number;
  nodeVersion: string;
  environment: string;
}

/** Aggregate status panel payload for admins. */
export interface SystemStatusReport {
  overall: 'operational' | 'degraded' | 'baseline';
  runtime: SystemRuntimeStatus;
  subsystems: SystemSubsystemStatus[];
  /** Whole-number 0-100 health score computed from subsystem modes. */
  score: number;
  generatedAt: string;
  /** Most recent sweep execution, when any exists. */
  lastSweepAt?: string;
}

// ── Lifecycle registry ───────────────────────────────────────────────────────
// Every stateful record's states + legal transitions, declared once. API guards,
// UI badges/actions and GET /api/meta/lifecycles all read this table.
export * from './lifecycle.js';
