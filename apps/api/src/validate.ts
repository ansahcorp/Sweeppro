// Zod-based request validation helpers for SweepPro API routes.
// Usage: const body = validate(req, res, MySchema); if (!body) return;

import { z, ZodSchema } from 'zod';
import type { Request, Response } from 'express';

export function validate<T>(req: Request, res: Response, schema: ZodSchema<T>): T | null {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: 'Validation error', details: result.error.flatten().fieldErrors });
    return null;
  }
  return result.data;
}

export function validateQuery<T>(req: Request, res: Response, schema: ZodSchema<T>): T | null {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    res.status(400).json({ error: 'Validation error', details: result.error.flatten().fieldErrors });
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
  role: z.enum(['user', 'liquidity_manager', 'admin']).optional(),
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

// ── Sweep rule schemas ────────────────────────────────────────────────────────

export const SweepRuleSchema = z.object({
  name: zName,
  accountId: zId,
  portfolioId: zId,
  threshold: zAmount,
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
});

export const PatchSweepRuleSchema = SweepRuleSchema.partial();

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

export const ApiKeyCreateSchema = z.object({
  name: zName,
  scopes: z.array(z.string()).min(1),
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
  code: z.string().length(6).regex(/^\d{6}$/),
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

export const WalletOpSchema = z.object({
  type: z.enum(['send', 'receive', 'convert', 'escrow_lock', 'escrow_release', 'deposit', 'withdraw']),
  amount: zAmount,
  counterparty: z.string().max(120).optional(),
  memo: z.string().max(256).optional(),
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

// ── Onboarding schemas ────────────────────────────────────────────────────────

export const PrescreenSchema = z.object({
  entityType: z.enum(['individual', 'corporate', 'trust']),
  country: z.string().min(1).max(100).trim(),
});

export const BankVerificationSchema = z.object({
  accountHolder: z.string().min(1).max(120).trim(),
});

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
  penaltyPct: z.number().min(0).max(1),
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

// ── Support ticket schema ─────────────────────────────────────────────────────

export const SupportMessageSchema = z.object({
  topic: z.enum(['Sweep issue', 'Bank connection', 'Billing', 'Other']),
  message: z.string().min(1).max(4000).trim(),
});
