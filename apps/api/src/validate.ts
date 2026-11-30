// Zod-based request validation helpers for SweepPro API routes.
// Usage: const body = validate(req, res, MySchema); if (!body) return;

import { z } from 'zod';
import type { Request, Response } from 'express';

export function validate<T>(req: Request, res: Response, schema: z.ZodType<T>): T | null {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: 'Validation error', details: z.flattenError(result.error).fieldErrors });
    return null;
  }
  return result.data;
}

export function validateQuery<T>(req: Request, res: Response, schema: z.ZodType<T>): T | null {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    res.status(400).json({ error: 'Validation error', details: z.flattenError(result.error).fieldErrors });
    return null;
  }
  return result.data;
}

// ── Reusable field schemas ────────────────────────────────────────────────────

export const zEmail = z.string().email().max(120);
export const zPassword = z.string().min(8).max(128);
export const zName = z.string().min(1).max(120).trim();
export const zCurrency = z.string().length(3).toUpperCase();
export const zAmount = z.number().positive().finite();
export const zId = z.string().min(1).max(64);

// ── Password policy (configurable via Admin → Global Settings → Security) ─────

export interface PasswordPolicy {
  passwordMinLength?: number;
  requireUppercase?: boolean;
  requireNumber?: boolean;
  requireSymbol?: boolean;
}

/** Returns an error message when the password violates policy, or null when acceptable. */
export function validatePasswordPolicy(password: string, policy?: PasswordPolicy): string | null {
  const min = policy?.passwordMinLength ?? 8;
  if (!password || password.length < min) return `Password must be at least ${min} characters`;
  if (policy?.requireUppercase && !/[A-Z]/.test(password)) return 'Password must contain at least one uppercase letter';
  if (policy?.requireNumber && !/[0-9]/.test(password)) return 'Password must contain at least one number';
  if (policy?.requireSymbol && !/[!@#$%^&*()\-_=+[\]{};'"|,.<>/?`~\\]/.test(password)) return 'Password must contain at least one special character';
  return null;
}

// ── Auth schemas ──────────────────────────────────────────────────────────────

export const RegisterSchema = z.object({
  name: zName,
  email: zEmail,
  password: zPassword,
  organization: z.string().max(120).optional(),
  // NOTE: no `role` field — signup role is always 'user' server-side.
  // Accepting it here would be a mass-assignment footgun.
});

export const LoginSchema = z.object({
  email: zEmail,
  password: z.string().min(1).max(128),
  totp: z.string().length(6).optional(),
});

export const ForgotPasswordSchema = z.object({
  email: zEmail,
});

export const ResetPasswordSchema = z.object({
  token: z.string().min(1),
  password: zPassword,
});

export const TotpEnrollSchema = z.object({
  code: z.string().length(6).regex(/^\d{6}$/),
});

// ── Account / bank schemas ────────────────────────────────────────────────────

export const AddBankAccountSchema = z.object({
  name: zName,
  bank: z.string().min(1).max(80),
  accountType: z.enum(['checking', 'savings', 'money_market']),
  balance: zAmount,
  currency: zCurrency.default('USD'),
});

export const PatchBankAccountSchema = AddBankAccountSchema.partial();

/**
 * POST /api/accounts/link accepts TWO payload shapes:
 *  • manual add — the AddBankAccountSchema fields (name/bank/accountType/…)
 *  • provider link — the LinkedAccountDraft shape returned by the Plaid /
 *    Salt Edge / Mono exchange endpoints (provider + institution/account/mask
 *    + optional server-side credential fields persisted to KV, never echoed).
 */
export const LinkBankAccountSchema = z.union([
  AddBankAccountSchema,
  z.object({
    provider: z.string().min(1).max(20),
    institutionName: z.string().max(120).optional(),
    accountName: z.string().max(80).optional(),
    mask: z.string().max(10).optional(),
    currency: z.string().max(10).optional(),
    balance: z.number().finite().optional(),
    mode: z.enum(['live', 'simulated']).optional(),
    accessToken: z.string().max(4000).optional(),
    externalAccountId: z.string().max(120).optional(),
    customerId: z.string().max(120).optional(),
    connectionId: z.string().max(120).optional(),
  }),
]);

// ── Sweep rule schemas ────────────────────────────────────────────────────────

export const SweepRuleSchema = z.object({
  name: zName,
  accountId: zId,
  portfolioId: zId,
  threshold: zAmount.optional(),
  schedule: z.enum(['daily', 'weekly', 'biweekly', 'monthly']).default('daily'),
  timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).default('18:00'),
  active: z.boolean().default(true),
  autoCompound: z.boolean().default(false),
  minBalance: z.number().nonnegative().optional(),
  maxSweepAmount: z.number().positive().optional(),
  retainBuffer: z.number().nonnegative().optional(),
  riskTolerance: z.enum(['conservative', 'moderate', 'aggressive']).optional(),
  allocations: z.array(z.object({
    portfolioId: zId,
    percent: z.number().min(0).max(100),
  })).optional(),
  triggerType: z.enum(['threshold', 'time', 'hybrid', 'target']).optional(),
  // Target-band rules: real balance band, validated in pairs below.
  targetBalance: z.number().positive().optional(),
  maxBalance: z.number().positive().optional(),
});

/** Threshold is only meaningful for the classic (non-target-band) modes. */
export function sweepRuleTypeError(input: { triggerType?: unknown; threshold?: unknown }): string | null {
  if (input.triggerType === 'target') return null;
  const t = input.threshold;
  if (typeof t === 'number' && Number.isFinite(t) && t >= 0) return null;
  return 'threshold (number ≥ 0) required for this rule type';
}

export const PatchSweepRuleSchema = SweepRuleSchema.partial();

/** Fields a PATCH may change on a sweep rule — shared by the route and the
 *  approval-execution replay so both apply exactly the same surface. */
export const SWEEP_RULE_PATCH_FIELDS = ['name', 'accountId', 'portfolioId', 'allocations', 'triggerType', 'threshold',
  'minBalance', 'maxSweepAmount', 'retainBuffer', 'schedule', 'timeOfDay', 'weekdaysOnly',
  'riskTolerance', 'active', 'targetBalance', 'maxBalance'] as const;

/**
 * Cross-field checks for target-band rules, reusable by the create + patch
 * routes against the EFFECTIVE row (existing values merged with a patch).
 */
export function sweepRuleBandError(input: {
  triggerType?: unknown; targetBalance?: unknown; maxBalance?: unknown;
}): string | null {
  if (input.triggerType !== 'target') return null;
  const target = input.targetBalance;
  const max = input.maxBalance;
  if (typeof target !== 'number' || !(target > 0)) return 'targetBalance (positive number) required for target-band rules';
  if (typeof max !== 'number' || !(max > 0)) return 'maxBalance (positive number) required for target-band rules';
  if (max <= target) return 'maxBalance must be greater than targetBalance';
  return null;
}

// ── Repo provider order schema ────────────────────────────────────────────────

export const RepoOrderSchema = z.object({
  repoPortfolioId: zId,
  side: z.enum(['sweep_in', 'sweep_out', 'term_open', 'term_close']),
  amount: z.number().positive().max(10_000_000_000).finite(),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export const RepoLedgerQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  providerId: z.enum(['bny', 'clearstream', 'dtcc', 'cds_ccms', 'simulated']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

// ── Scenario modeling schema ──────────────────────────────────────────────────

export const ScenarioSchema = z.object({
  allocation: z.record(z.string(), z.number().min(0).max(100)),
});

// ── Webhook schemas ───────────────────────────────────────────────────────────

export const WebhookSchema = z.object({
  url: z.string().url().max(512),
  events: z.array(z.string().min(1)).min(1),
  description: z.string().max(256).optional(),
});

// ── Profile / settings schemas ────────────────────────────────────────────────

export const UpdateProfileSchema = z.object({
  name: zName.optional(),
  organization: z.string().max(120).optional(),
  currency: zCurrency.optional(),
  timezone: z.string().max(64).optional(),
  language: z.string().max(10).optional(),
});

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: zPassword,
});

// ── Admin schemas ─────────────────────────────────────────────────────────────

export const AdminSettingsSchema = z.object({
  minSweepAmount: z.number().positive().optional(),
  defaultReturnTime: z.number().positive().optional(),
  maintenanceWindow: z.string().max(64).optional(),
  allowWeekendSweeps: z.boolean().optional(),
});

export const AdminResetPasswordSchema = z.object({
  userId: zId,
});

export const AdminRoleUpdateSchema = z.object({
  name: zName.optional(),
  permissions: z.array(z.string()).optional(),
  description: z.string().max(256).optional(),
});

// ── Manager schemas ───────────────────────────────────────────────────────────

export const ManagerClientSchema = z.object({
  name: zName.optional(),
  email: zEmail.optional(),
  phone: z.string().max(24).optional(),
  tier: z.enum(['standard', 'premium', 'enterprise']).optional(),
  notes: z.string().max(2000).optional(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
  assignedManagerId: zId.optional(),
  riskTolerance: z.enum(['conservative', 'moderate', 'aggressive']).optional(),
  targetApy: z.number().min(0).max(1).optional(),
});

export const VestingSchema = z.object({
  lockUpDays: z.number().int().nonnegative().optional(),
  vestingPeriodDays: z.number().int().positive().optional(),
  cliffDays: z.number().int().nonnegative().optional(),
  earlyExitPenaltyPct: z.number().min(0).max(1).optional(),
});

// ── Pagination query schema ───────────────────────────────────────────────────

export const PaginationSchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// ── API key schema ────────────────────────────────────────────────────────────

// Canonical scope registry — the single source of truth for every scope an
// API key or OAuth client may hold (Stripe-style restricted keys). Route
// guards (requireApiScope) must only ever check scopes listed here.
export const API_SCOPES: { scope: string; label: string; writes: boolean }[] = [
  { scope: 'read:accounts',        label: 'View bank accounts and balances',      writes: false },
  { scope: 'read:transactions',    label: 'View wallet transactions',              writes: false },
  { scope: 'read:sweeps',          label: 'View sweep rules and history',          writes: false },
  { scope: 'write:sweeps',         label: 'Create and update sweep rules',         writes: true  },
  { scope: 'read:portfolios',      label: 'View portfolio data and analytics',     writes: false },
  { scope: 'read:reports',         label: 'Download generated reports',            writes: false },
  { scope: 'read:repo',            label: 'View repo portfolios and positions',    writes: false },
  { scope: 'read:repo.ledger',     label: 'Export the hash-chained repo ledger',   writes: false },
  { scope: 'execute:repo.orders',  label: 'Place, cancel and roll repo orders',    writes: true  },
  { scope: 'write:webhooks',       label: 'Register and manage webhook endpoints', writes: true  },
];

export const VALID_API_SCOPES = new Set(API_SCOPES.map(s => s.scope));

export const ApiKeyCreateSchema = z.object({
  name: zName,
  // Optional: omitted scopes default to ['read:accounts'] at the route.
  scopes: z.array(z.string()).min(1)
    .refine(scopes => scopes.every(s => VALID_API_SCOPES.has(s)), {
      message: `Unknown scope - valid: ${[...VALID_API_SCOPES].join(', ')}`,
    })
    .optional(),
  // 'test' mints an sk_test_ key (sandbox rate limit, money movement blocked);
  // omitted mode defaults to 'live' for backward compatibility.
  mode: z.enum(['live', 'test']).optional(),
  expiresInDays: z.number().int().positive().max(3650).optional(),
});

// ── Notification schema ───────────────────────────────────────────────────────

export const NotificationSettingsSchema = z.object({
  email: z.boolean().optional(),
  sms: z.boolean().optional(),
  push: z.boolean().optional(),
  sweepAlerts: z.boolean().optional(),
  weeklyDigest: z.boolean().optional(),
});

// ── Manual sweep schema ───────────────────────────────────────────────────────

export const ManualSweepSchema = z.object({
  accountId: zId,
  portfolioId: zId,
  amount: zAmount,
});

// ── 2FA challenge verify schema ───────────────────────────────────────────────

export const TotpChallengeSchema = z.object({
  challengeId: z.string().min(1).max(64),
  // 6-digit TOTP, or a one-time backup code (XXXX-XXXX, unambiguous charset)
  code: z.string().min(6).max(9).regex(/^(\d{6}|[A-Za-z2-9]{4}-?[A-Za-z2-9]{4})$/),
});

// ── Chat message schema ───────────────────────────────────────────────────────

export const ChatMessageSchema = z.object({
  content: z.string().min(1).max(8000),
  attachments: z.array(z.object({
    name: z.string().max(256),
    type: z.string().max(64),
    dataUrl: z.string().max(100_000).optional(),
    data: z.string().max(100_000).optional(),
    size: z.number().int().nonnegative().default(0),
  })).max(5).optional(),
});

// ── Team member schema ────────────────────────────────────────────────────────

export const TeamInviteSchema = z.object({
  name: zName,
  email: zEmail,
  role: z.enum(['owner', 'admin', 'editor', 'viewer']),
});

export const TeamMemberEmailSchema = z.object({
  memberEmail: zEmail,
});

// ── Role creation/update schema ───────────────────────────────────────────────

export const RoleCreateSchema = z.object({
  name: zName,
  description: z.string().max(256).optional(),
  permissions: z.array(z.string().max(64)).min(1),
});

// ── Bulk user import schema ───────────────────────────────────────────────────

export const BulkUserImportSchema = z.object({
  rows: z.array(z.object({
    name: zName,
    email: zEmail,
    role: z.enum(['user', 'liquidity_manager', 'admin']),
    organization: z.string().max(120).optional(),
  })).min(1).max(500),
});

// ── Report generation schema ──────────────────────────────────────────────────

export const ReportGenerateSchema = z.object({
  templateId: zId,
  // Optional — the route defaults to the last 30 days when omitted.
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// ── Wallet operation schema ───────────────────────────────────────────────────

export const WalletCreateSchema = z.object({
  currency: z.string().trim().min(3).max(3),
  label: z.string().trim().min(1).max(60).optional(),
});

export const WalletOpSchema = z.object({
  // 'receive' is intentionally absent: crediting a wallet requires a real
  // inbound settlement (BNY credit / MyStocks deposit), which only
  // recordMoneyEvent() may write. A client-supplied receive would mint money.
  type: z.enum(['send', 'convert', 'escrow_lock', 'escrow_release', 'deposit', 'withdraw']),
  // Sanity ceiling — every op is balance-checked anyway, but a 1e308 amount
  // shouldn't reach the ledger math.
  amount: zAmount.max(1_000_000_000),
  counterparty: z.string().max(120).optional(),
  memo: z.string().max(256).optional(),
  bankAccountId: zId.optional(),
});

// ── Scenario modeling schema (already defined above, add forecast schema) ─────

export const ForecastQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(365).optional(),
  accountId: zId.optional(),
});

// ── Manager contact log schema ────────────────────────────────────────────────

export const ContactLogSchema = z.object({
  channel: z.enum(['email', 'call', 'meeting', 'in-app']),
  note: z.string().min(1).max(2000),
});

// ── Manager client KYC/AML ────────────────────────────────────────────────────

export const ClientKycInitiateSchema = z.object({
  provider: z.string().min(1).max(60).optional(),
});

export const ClientKycCompleteSchema = z.object({
  result: z.enum(['verified', 'failed']),
  provider: z.string().min(1).max(60),
  reference: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
});

export const ClientAmlScreenSchema = z.object({
  result: z.enum(['clear', 'flagged']),
  notes: z.string().max(2000).optional(),
});

// ── Onboarding schemas ────────────────────────────────────────────────────────

export const PrescreenSchema = z.object({
  entityType: z.enum(['individual', 'corporate', 'trust']),
  country: z.string().min(1).max(100).trim(),
});

export const BankVerificationSchema = z.object({
  accountHolder: z.string().min(1).max(120).trim(),
  bankAccountId: z.string().max(64).optional(),
  bank: z.object({
    institutionName: z.string().min(1).max(120).trim(),
    accountName: z.string().min(1).max(120).trim(),
    mask: z.string().max(20).optional(),
    currency: z.string().max(10).optional(),
  }).optional(),
  depositAmounts: z.array(z.number().int().min(1).max(1_000_000)).max(4).optional(),
});

export const OnboardingDraftSchema = z.object({
  entityType: z.enum(['individual', 'corporate', 'trust']).optional(),
  country: z.string().max(100).trim().optional(),
  draftStep: z.number().int().min(0).max(6).optional(),
  personal: z.object({
    fullLegalName: z.string().max(200).optional(),
    dateOfBirth: z.string().max(20).optional(),
    nationality: z.string().max(100).optional(),
    residentialAddress: z.string().max(500).optional(),
    taxId: z.string().max(100).optional(),
    idType: z.enum(['passport', 'drivers_license', 'national_id']).optional(),
    idNumber: z.string().max(100).optional(),
    sourceOfFunds: z.string().max(500).optional(),
    isPep: z.boolean().optional(),
    pepDetails: z.string().max(500).optional(),
  }).partial().optional(),
  corporate: z.object({
    legalName: z.string().max(200).optional(),
    registrationNumber: z.string().max(100).optional(),
    incorporationJurisdiction: z.string().max(100).optional(),
    registeredAddress: z.string().max(500).optional(),
    operatingAddress: z.string().max(500).optional(),
    industry: z.string().max(200).optional(),
    foundedYear: z.number().int().min(1800).max(2100).optional(),
    expectedMonthlyVolume: z.number().min(0).optional(),
    sourceOfFunds: z.string().max(500).optional(),
    corporateStructure: z.string().max(500).optional(),
    beneficialOwners: z.array(z.object({
      name: z.string().max(200),
      ownershipPct: z.number().min(0).max(100),
      nationality: z.string().max(100),
      address: z.string().max(500),
      isPep: z.boolean(),
    })).max(25).optional(),
    authorizedSignatories: z.string().max(500).optional(),
    boardResolutionConfirmed: z.boolean().optional(),
  }).partial().optional(),
}).refine(b => Object.values(b).some(v => v !== undefined), { message: 'Empty draft' });

// ── Integration token schemas ─────────────────────────────────────────────────

export const PlaidTokenSchema = z.object({
  publicToken: z.string().min(1).max(512),
});

export const SaltEdgeSessionSchema = z.object({
  customerId: z.string().max(128).optional(),
  returnTo: z.string().url().max(512).optional(),
});

export const MonoTokenSchema = z.object({
  code: z.string().min(1).max(512),
});

// ── BNY Mellon (cash & custody provider) schemas ─────────────────────────────

export const BnyValidateAccountSchema = z.object({
  accountNumber: z.string().regex(/^[0-9 ]{10,17}$/, '10–17 digits (spaces allowed)'),
});

export const BnyFundsTransferSchema = z.object({
  amount: z.number().positive().max(100_000_000),
  currency: z.string().length(3).toUpperCase(),
  debitAccountId: z.string().min(1).max(64),
  creditAccountNumber: z.string().min(4).max(34),
  memo: z.string().max(140).optional(),
  /** Client-supplied idempotency mirror of the api layer's own key (audit joins). */
  idempotencyKey: z.string().min(8).max(64).optional(),
});

export const BnyFxQuoteSchema = z.object({
  base: z.string().length(3).toUpperCase(),
  counter: z.string().length(3).toUpperCase(),
  amount: z.number().positive().max(100_000_000),
});

export const OAuthCallbackSchema = z.object({
  code: z.string().min(1).max(512),
  realmId: z.string().max(128).optional(),
  state: z.string().max(256).optional(),
});

// ── AI / scenario schemas ─────────────────────────────────────────────────────

export const AiScenarioSchema = z.object({
  threshold: z.number().positive().finite(),
  allocation: z.array(z.object({
    portfolioId: zId,
    percent: z.number().min(0).max(100),
  })).min(1),
  frequencyPerWeek: z.number().int().min(1).max(7),
});

export const ChatHistorySchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant', 'system']),
    content: z.string().min(1).max(8000),
  })).min(1).max(40),
});

// ── Manager operation schemas ─────────────────────────────────────────────────

export const RateConfigPatchSchema = z.object({
  baseApy: z.number().min(0).max(1).optional(),
  dynamicPricing: z.boolean().optional(),
  tiers: z.array(z.object({
    minAmount: z.number().nonnegative(),
    apy: z.number().min(0).max(100),
  })).optional(),
});

export const PoolCapacitySchema = z.object({
  capacity: z.number().positive().finite().optional(),
  softClosePct: z.number().min(0).max(100).optional(),
});

export const VestingCustomSchema = z.object({
  clientId: zId,
  lockUpDays: z.number().int().nonnegative().max(3650),
  // Percent units — matches VestingConfig.earlyWithdrawalPenaltyPct and the
  // "Penalty (%)" input (0–100), not a 0–1 fraction.
  penaltyPct: z.number().min(0).max(100),
});

// ── Chat / reaction schemas ───────────────────────────────────────────────────

export const MessageReactionSchema = z.object({
  emoji: z.string().min(1).max(8),
});

// ── Admin test schemas ────────────────────────────────────────────────────────

export const TestEmailSchema = z.object({
  to: z.string().email().max(120),
});

export const TestSmsSchema = z.object({
  to: z.string().min(7).max(24).regex(/^[+\d\s\-()\\.]+$/),
});

// ── Savings goals (P1) ───────────────────────────────────────────────────────

export const GoalCreateSchema = z.object({
  name: zName,
  currency: zCurrency,
  targetAmount: zAmount.max(1_000_000_000),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.string().max(64).optional(),
  monthlyPlanned: z.number().min(0).finite().max(1_000_000_000).optional(),
  note: z.string().max(500).trim().optional(),
});

export const GoalPatchSchema = z.object({
  name: zName.optional(),
  targetAmount: zAmount.max(1_000_000_000).optional(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.string().max(64).optional(),
  monthlyPlanned: z.number().min(0).finite().max(1_000_000_000).optional(),
  note: z.string().max(500).trim().optional(),
  archived: z.boolean().optional(),
});

// ── Web push subscription (P1) ──────────────────────────────

export const PushSubscriptionSchema = z.object({
  endpoint: z.string().min(20).max(500),
  keys: z.object({
    p256dh: z.string().min(10).max(200),
    auth: z.string().min(6).max(200),
  }).optional(),
  userAgent: z.string().max(200).optional(),
});

// ── Support ticket schema ──────────────────────────────────────────────────────

export const SupportMessageSchema = z.object({
  topic: z.enum(['Sweep issue', 'Bank connection', 'Billing', 'Other']),
  message: z.string().min(1).max(4000).trim(),
});
