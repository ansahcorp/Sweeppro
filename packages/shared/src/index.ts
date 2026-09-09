// SweepPro shared domain types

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

export type Provider = 'plaid' | 'salt_edge' | 'mono' | 'internal';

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

export type TriggerType = 'threshold' | 'time' | 'hybrid';

export interface SweepRule {
  id: string;
  userId: string;
  name: string;
  accountId: string;
  portfolioId: string; // primary portfolio (back-compat)
  allocations?: RuleAllocation[];
  triggerType: TriggerType;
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

export type SweepStatus = 'pending' | 'swept_out' | 'returned' | 'earned' | 'failed';

export interface SweepTransaction {
  id: string;
  userId: string;
  accountId: string;
  portfolioId: string;
  ruleId?: string;
  amount: number;
  interestAmount: number;
  status: SweepStatus;
  sweptOutAt: string;
  returnedAt?: string;
  hash: string; // blockchain-style audit hash
}

export type WalletTxType = 'send' | 'receive' | 'convert' | 'escrow_lock' | 'escrow_release' | 'sweep';

export interface Wallet {
  id: string;
  userId: string;
  currency: string;
  label: string;
  balance: number;
  escrowBalance: number;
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
}

export interface IntegrationStatus {
  provider: string;
  category: 'bank' | 'accounting' | 'market_data' | 'repo_execution' | 'collaboration' | 'kyc' | 'file';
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
  collateralValue?: number;
  marginCallAmount?: number;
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

// ---- Billing (fee-per-transaction model) ----
export interface Plan {
  id: 'core' | 'professional' | 'enterprise';
  name: string;
  feePct: number; // fee per swept transaction, e.g. 0.10 = 0.10%
  features: string[];
  /** Per-plan feature availability, enforced server-side via requireFeature(). */
  featureFlags?: Partial<Record<PlanFeatureKey, boolean>>;
}

/** Enforceable, plan-gated platform features. Toggles live in Admin → Global
 *  Settings → Pricing and are enforced by requireFeature() middleware. */
export type PlanFeatureKey =
  | 'predictive_forecasting'   // /api/ai/forecast (Insights forecast + suggestions)
  | 'wallet_operations'        // wallet send/convert/escrow operations
  | 'repo_trading'             // repo order placement
  | 'dual_auth_approvals'      // creating maker/checker approval requests
  | 'developer_api';           // sandbox API keys

export interface PlanFeatureDef {
  key: PlanFeatureKey;
  label: string;
  description: string;
}

export const PLAN_FEATURES: PlanFeatureDef[] = [
  { key: 'predictive_forecasting', label: 'Predictive forecasting', description: 'Liquidity forecast, threshold optimizer & AI suggestions' },
  { key: 'wallet_operations', label: 'Wallet operations', description: 'Send, convert, and escrow wallet transactions' },
  { key: 'repo_trading', label: 'Repo trading', description: 'Place and manage repo orders with providers' },
  { key: 'dual_auth_approvals', label: 'Dual-authorization approvals', description: 'Maker/checker queue for high-value operations' },
  { key: 'developer_api', label: 'Developer API', description: 'Create and manage sandbox API keys' },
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
  volume: number;
  feePct: number;
  fee: number;
}

export interface BillingInfo {
  plan: Plan;
  feesThisMonth: number;
  volumeThisMonth: number;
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
  pendingActions: { id: string; kind: 'onboarding' | 'compliance' | 'capacity' | 'alert'; title: string; detail: string }[];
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
  impactAmount: number;
  impactPct: number;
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
  provider: 'smtp' | 'sendgrid' | 'postmark' | 'ses';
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
}

export interface PricingSettings {
  currency: string;
  billingDayOfMonth: number;
  largeVolumeThreshold: number;
  largeVolumeFeePct: number;
  plans: PricingPlanConfig[];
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

export interface AppNotification {
  id: string;
  userId: string;
  kind: 'sweep' | 'alert' | 'chat' | 'team' | 'billing' | 'security' | 'compliance' | 'repo';
  title: string;
  detail: string;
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
  category: 'government_id' | 'selfie' | 'proof_of_address' | 'incorporation' | 'ownership' | 'authority' | 'financials';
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
  documents: { category: OnboardingDocument['category']; name: string; size: number }[];
  declarations: {
    accurate: boolean;
    sanctions: boolean;
    beneficialOwnership: boolean;
  };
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
  fromCurrency: string;
  toCurrency: string;
  midRate: number;                 // market mid rate
  spreadPct: number;               // applied spread, percent
  clientRate: number;              // rate the client actually receives
  fromAmount: number;
  toAmount: number;                // fromAmount × clientRate
  expiresAt: string;               // quote lock expiry (5 min)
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
  recent: { id: string; description: string; amount: number; status: 'pending' | 'swept_out' | 'returned' | 'earned' | 'failed'; at: string }[];
  generatedAt: string;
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
