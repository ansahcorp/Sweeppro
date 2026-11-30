// MCP tool layer — the single registry every administration surface shares.
//
// The same tools are exposed three ways:
//   1. HTTP MCP endpoint (/mcp) for external MCP clients (Claude Desktop,
//      Cursor) authenticating with an admin JWT or an `mcp_` system token.
//   2. The apps/mcp stdio bridge, which forwards stdio ⇄ that HTTP endpoint.
//   3. The in-app AI administrator service, which calls dispatchTool()
//      in-process with actor 'ai_admin'.
//
// ── Money guardrail ─────────────────────────────────────────────────────────
// Tools marked risk:'money' NEVER execute for actor 'ai_admin'. They create an
// AiApprovalRequest instead; a human admin approves/denies it in the portal and
// the approved call re-enters this layer with a human actor holding the
// money:write scope. Human/machine credentials without money:write get a 403.

import {
  db, sha, PLANS, billing, apiKeys, webhooks,
  reconciliationExceptions, stagesFor, portfolioAnalytics, rateConfigs,
  vestingConfigs, riskLimits, managerClients, systemConfigData, roleDefs,
  PERMISSIONS, complianceData, healthData, globalSettings, featureFlags,
} from '../store.js';
import {
  repoOrders, repoTrades, repoPortfolios, repoProviderConnections,
  placeRepoOrder, cancelRepoOrder, retryRepoOrder, repoPositionsFor,
  repoRiskDashboard, repoLedgerFor,
} from '../repoBroker.js';
import { getRepoMarketSnapshot } from '../repoMarket.js';
import { transitionReconciliationException } from '../reconciliation.js';
import { listWaitlistEntries } from '../waitlist.js';
import { buildSystemStatus } from '../systemStatus.js';
import { verifyAuditChain } from '../jobs.js';
import { generateReport } from '../reports.js';
import { REPORT_TEMPLATES } from '../reportCatalog.js';
import { investmentsMarket, investmentsPortfolio } from '../investments.js';
import { absorbSweep } from '../dataLayer.js';
import { availableBalance, instructMoneyMovement, settleInstruction, reverseInstruction } from '../moneyRail.js';
import { recordMoneyEvent } from '../walletLedger.js';
import { aggregateUsage } from '../usage.js';
import { webhookDeliveries, generateWebhookSecret, type WebhookRegistration } from '../webhooks.js';
import { prisma } from '../prisma.js';
import { appendAudit } from '../index.js';
import { onboardingLifecycle, sweepLifecycle } from '@sweeppro/shared';
import type { SweepTransaction, SweepRule, Portfolio } from '@sweeppro/shared';
import { createApproval } from './approvals.js';

// ── Actor & result types ────────────────────────────────────────────────────

export type ToolRisk = 'read' | 'write' | 'money';

export interface ToolActor {
  kind: 'ai_admin' | 'admin' | 'user' | 'mcp';
  /** Stable id used for audit attribution (userId, token id, 'ai_admin'). */
  id: string;
  /** Human-readable label for audit/review notes. */
  label: string;
  /** Granted scopes for 'mcp' actors; admins/ai_admin bypass scope checks. */
  scopes?: string[];
}

export const AI_ADMIN_ACTOR: ToolActor = { kind: 'ai_admin', id: 'ai_admin', label: 'AI Administrator' };

export interface ToolCallResult {
  ok: boolean;
  /** Present when ok — the tool's return value. */
  result?: unknown;
  error?: string;
  status?: number;
  /** Present instead of result when a money tool was gated for the AI admin. */
  requiresApproval?: boolean;
  approvalId?: string;
}

interface ToolContext {
  actor: ToolActor;
  /** Free-text justification (approval reason, audit detail). */
  reason?: string;
}

type Handler = (args: Record<string, unknown>, ctx: ToolContext) => unknown | Promise<unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  risk: ToolRisk;
  handler: Handler;
}

// ── Small helpers ───────────────────────────────────────────────────────────

const obj = (properties: Record<string, unknown> = {}, required: string[] = []): Record<string, unknown> => ({
  type: 'object', properties, required, additionalProperties: false,
});
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });
const strArr = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

function argStr(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.length ? v : undefined;
}
function argNum(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function argBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  return typeof v === 'boolean' ? v : undefined;
}
function fail(error: string, status = 400): never {
  const e = new Error(error) as Error & { status?: number };
  e.status = status;
  throw e;
}
function audit(actor: ToolActor, action: string, entity: string, entityId: string, detail?: string) {
  appendAudit(actor.id, action, entity, entityId, detail ?? null);
}
const iso = () => new Date().toISOString();
const rid = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function sanitize(objIn: Record<string, unknown>, allowed: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of allowed) if (objIn[k] !== undefined) out[k] = objIn[k];
  return out;
}

// ── Money-moving handlers ───────────────────────────────────────────────────

/** Manual sweep — mirrors POST /api/sweeps/manual (Prisma first, memory mirror). */
async function execManualSweep(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const accountId = argStr(args, 'accountId');
  const portfolioId = argStr(args, 'portfolioId');
  const amount = argNum(args, 'amount');
  if (!userId || !accountId || !portfolioId || amount === undefined) fail('userId, accountId, portfolioId and amount are required');
  const account = db.bankAccounts.find(a => a.id === accountId && a.userId === userId);
  if (!account) fail('Account not found', 404);
  const portfolio = db.portfolios.find(p => p.id === portfolioId && p.status === 'open');
  if (!portfolio) fail('Portfolio not found or closed', 404);
  const minSweep = db.settings.minSweepAmount ?? 1000;
  if (amount < minSweep) fail(`Amount must be at least ${minSweep}`);
  // Pass-through rail: instruction reserves the amount (authoritative check is
  // mirrored balance − in-flight reservations), then the rail settles it.
  const leg = instructMoneyMovement({
    userId, type: 'sweep', direction: 'out', amount,
    currency: account.currency ?? 'USD', accountId,
    refType: 'portfolio', refId: portfolioId, refLabel: portfolio.name,
    idempotencyKey: `sweep-out-manual-${userId}-${accountId}-${portfolioId}-${amount}-${Date.now()}`,
    note: 'Manual sweep',
  });
  if (!leg.instruction) fail(leg.error ?? 'instruction refused');
  const interest = Math.round(amount * portfolio.targetApy / 365 * 100) / 100;
  const tx: SweepTransaction = {
    id: `sw${Date.now()}`, userId, accountId, portfolioId,
    ruleId: argStr(args, 'ruleId') ?? 'manual',
    amount, interestAmount: interest, status: 'swept_out',
    sweptOutAt: iso(), hash: sha(`sweep:${userId}:${accountId}:${amount}:${Date.now()}`),
  } as SweepTransaction;
  // Prisma-first with memory fallback — same dual-write discipline as the route.
  let persisted = false;
  try {
    const [row] = await prisma.$transaction([
      prisma.sweepTransaction.create({
        data: {
          id: tx.id, userId, accountId, portfolioId,
          amount, interestAmount: interest, status: 'swept_out', sweptOutAt: new Date(tx.sweptOutAt!),
        },
      }),
      prisma.portfolio.update({ where: { id: portfolioId }, data: { utilized: { increment: amount } } }),
    ]);
    absorbSweep(row);
    persisted = true;
  } catch { /* memory-only mode */ }
  if (!persisted) db.sweepTransactions.push(tx);
  portfolio.utilized += amount;
  settleInstruction(leg.instruction); // bank debit + sweep_out ledger event
  audit(ctx.actor, 'sweep.manual', 'sweep_transaction', tx.id, `${amount} ${account.currency} → ${portfolio.name}`);
  return { sweep: tx, interest };
}

/** Wallet operation — mirrors POST /api/wallets/:id/operations on the
 *  pass-through rail: ops create MoneyInstructions; the app never holds funds.
 *  convert/receive/deposit/withdraw are not wallet ops anymore. */
async function execWalletOperate(args: Record<string, unknown>, ctx: ToolContext) {
  const walletId = argStr(args, 'walletId');
  const userId = argStr(args, 'userId');
  const type = argStr(args, 'type');
  const amount = argNum(args, 'amount');
  if (!walletId || !userId || !type || amount === undefined || amount <= 0) fail('walletId, userId, type and a positive amount are required');
  const wallet = db.wallets.find(w => w.id === walletId && w.userId === userId);
  if (!wallet) fail('Wallet not found', 404);
  const counterparty = argStr(args, 'counterparty');
  const memo = argStr(args, 'memo');
  if (['convert', 'receive', 'deposit', 'withdraw'].includes(type)) {
    fail(type === 'convert'
      ? 'convert is no longer a wallet operation — convert currency at your bank; both balances mirror automatically'
      : `${type} is no longer a wallet operation — the app never holds funds; move money through your linked bank accounts`);
  }
  if (!['send', 'escrow_lock', 'escrow_release'].includes(type)) fail('Unknown operation');

  // Funding leg: largest unreserved bank account in the wallet's currency.
  const funding = db.bankAccounts
    .filter(a => a.userId === userId && (a.currency || 'USD') === wallet.currency)
    .map(a => ({ a, avail: availableBalance(a) }))
    .sort((x, y) => y.avail - x.avail)[0]?.a;

  let instruction;
  if (type === 'send') {
    if (!funding) fail(`No linked ${wallet.currency} bank account to fund this payment`);
    const leg = instructMoneyMovement({
      userId, type: 'payment', direction: 'out', amount, currency: wallet.currency,
      accountId: funding.id, refType: 'beneficiary', refLabel: counterparty || 'payment',
      idempotencyKey: `pay-${walletId}-${Date.now()}`, note: memo,
    });
    if (!leg.instruction) fail(leg.error ?? 'instruction refused');
    instruction = leg.instruction;
    settleInstruction(instruction); // rail confirms → bank debit + ledger 'send'
  } else if (type === 'escrow_lock') {
    if (!funding) fail(`No linked ${wallet.currency} bank account to hold funds against`);
    const leg = instructMoneyMovement({
      userId, type: 'hold', direction: 'out', amount, currency: wallet.currency,
      accountId: funding.id, refType: 'beneficiary', refLabel: counterparty || 'escrow hold',
      idempotencyKey: `hold-${walletId}-${Date.now()}`, note: memo,
    });
    if (!leg.instruction) fail(leg.error ?? 'instruction refused');
    instruction = leg.instruction; // stays 'instructed' — the reservation IS the hold
    recordMoneyEvent({ userId, type: 'escrow_lock', amount, currency: wallet.currency, counterparty: counterparty || 'Escrow hold', memo });
  } else {
    // escrow_release: cancel the active hold reservation — no money moves.
    const hold = [...db.moneyInstructions].reverse().find(m =>
      m.userId === userId && m.type === 'hold' && m.status === 'instructed' && m.currency === wallet.currency);
    if (!hold) fail('No active escrow hold in this currency');
    reverseInstruction(hold, 'escrow released');
    recordMoneyEvent({ userId, type: 'escrow_release', amount: hold.amount, currency: wallet.currency, counterparty: hold.refLabel ?? 'Escrow release', memo });
  }

  audit(ctx.actor, `wallet.${type.replace('_', '.')}`, 'money_instruction', instruction?.id ?? 'escrow_release');
  return { instruction, wallet };
}

/** Bank-to-bank transfer between two accounts owned by the same user. */
async function execBankTransfer(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const fromId = argStr(args, 'fromAccountId');
  const toId = argStr(args, 'toAccountId');
  const amount = argNum(args, 'amount');
  if (!userId || !fromId || !toId || amount === undefined) fail('userId, fromAccountId, toAccountId and amount are required');
  if (fromId === toId) fail('Source and destination accounts must differ');
  const from = db.bankAccounts.find(a => a.id === fromId && a.userId === userId);
  const to = db.bankAccounts.find(a => a.id === toId && a.userId === userId);
  if (!from || !to) fail('Account not found', 404);
  if (from.currency !== to.currency) fail('Cross-currency transfers are not supported by this tool — convert at your bank');
  if (amount <= 0) fail('Amount must be positive');
  // Pass-through rail: traced out-leg + in-leg instructions; the bank feed
  // confirms both sides. No custodial balance is ever held.
  const outLeg = instructMoneyMovement({
    userId, type: 'payment', direction: 'out', amount,
    currency: from.currency, accountId: fromId,
    refType: 'bank_account', refId: toId, refLabel: `${from.accountName ?? from.institutionName ?? fromId} → ${to.accountName ?? to.institutionName ?? toId}`,
    idempotencyKey: `xfer-${fromId}-${toId}-${amount}-${Date.now()}`,
    note: argStr(args, 'memo'),
  });
  if (!outLeg.instruction) fail(outLeg.error ?? 'instruction refused');
  const inLeg = instructMoneyMovement({
    userId, type: 'return', direction: 'in', amount,
    currency: to.currency, accountId: toId,
    refType: 'bank_account', refId: fromId, refLabel: `${from.accountName ?? from.institutionName ?? fromId} → ${to.accountName ?? to.institutionName ?? toId}`,
    idempotencyKey: `xfer-in-${fromId}-${toId}-${amount}-${Date.now()}`,
    note: argStr(args, 'memo'),
  });
  if (!inLeg.instruction) { reverseInstruction(outLeg.instruction, 'destination leg failed'); fail(inLeg.error ?? 'instruction refused'); }
  settleInstruction(outLeg.instruction);
  settleInstruction(inLeg.instruction);
  const txId = rid('tr');
  audit(ctx.actor, 'transfer.initiated', 'bank_transfer', txId, `${amount} ${from.currency} ${fromId} → ${toId}: ${argStr(args, 'memo') ?? ''}`);
  return { transferId: txId, instructions: [outLeg.instruction.id, inLeg.instruction.id], amount, currency: from.currency };
}

/** Retry a failed sweep — mirrors POST /api/sweeps/:id/retry. */
async function execSweepRetry(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const sweepId = argStr(args, 'sweepId') ?? argStr(args, 'id');
  if (!userId || !sweepId) fail('userId and sweepId are required');
  const tx = db.sweepTransactions.find(t => t.id === sweepId && t.userId === userId);
  if (!tx) fail('Sweep not found', 404);
  if (!sweepLifecycle.can(tx.status, 'retry')) fail('Only a failed sweep can be retried', 409);
  tx.status = 'swept_out';
  tx.sweptOutAt = iso();
  try { await prisma.sweepTransaction.update({ where: { id: tx.id }, data: { status: 'swept_out', sweptOutAt: new Date() } }); } catch { /* memory-only */ }
  audit(ctx.actor, 'sweep.retry', 'sweep_transaction', tx.id);
  return { sweep: tx };
}

/** Cancel a pending sweep — mirrors POST /api/sweeps/:id/cancel. */
async function execSweepCancel(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const sweepId = argStr(args, 'sweepId') ?? argStr(args, 'id');
  if (!userId || !sweepId) fail('userId and sweepId are required');
  const tx = db.sweepTransactions.find(t => t.id === sweepId && t.userId === userId);
  if (!tx) fail('Sweep not found', 404);
  if (!sweepLifecycle.can(tx.status, 'cancel')) fail('Only pending sweeps can be cancelled', 409);
  tx.status = 'cancelled';
  try { await prisma.sweepTransaction.update({ where: { id: tx.id }, data: { status: 'cancelled' } }); } catch { /* memory-only */ }
  audit(ctx.actor, 'sweep.cancelled', 'sweep_transaction', tx.id);
  return { sweep: tx };
}

/** Repo order placement — delegates to the repo broker (idempotent). */
async function execRepoOrder(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const repoPortfolioId = argStr(args, 'repoPortfolioId');
  const side = argStr(args, 'side');
  const amount = argNum(args, 'amount');
  if (!userId || !repoPortfolioId || !side || amount === undefined) fail('userId, repoPortfolioId, side and amount are required');
  const { order, error } = await placeRepoOrder({
    userId, repoPortfolioId, side: side as never, amount,
    idempotencyKey: argStr(args, 'idempotencyKey'),
  });
  if (error) fail(error, 400);
  audit(ctx.actor, 'repo.order.placed', 'repo_order', order.id, `${side} ${amount}`);
  return { order };
}

async function execRepoCancel(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const orderId = argStr(args, 'orderId');
  if (!userId || !orderId) fail('userId and orderId are required');
  const res = cancelRepoOrder(userId, orderId);
  if ('error' in res) fail(res.error, 404);
  audit(ctx.actor, 'repo.order.cancelled', 'repo_order', orderId);
  return { order: res };
}

async function execRepoRetry(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const orderId = argStr(args, 'orderId');
  if (!userId || !orderId) fail('userId and orderId are required');
  const res = await retryRepoOrder(userId, orderId);
  if (res.error) fail(res.error, 400);
  audit(ctx.actor, 'repo.order.retried', 'repo_order', orderId);
  return res;
}

/** Platform billing plan change — fee schedule is a money decision. */
function execBillingPlan(args: Record<string, unknown>, ctx: ToolContext) {
  const planId = argStr(args, 'planId');
  if (!planId || !PLANS.some(p => p.id === planId)) fail(`Unknown plan — valid: ${PLANS.map(p => p.id).join(', ')}`);
  const prev = billing.planId;
  billing.planId = planId as typeof billing.planId;
  audit(ctx.actor, 'billing.plan.changed', 'billing', 'platform', `${prev} → ${planId}`);
  return { planId: billing.planId, previous: prev };
}

// ── Write (non-money) handlers ──────────────────────────────────────────────

function execOnboardingApprove(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const app = db.onboardingApplications.find(a => a.id === id);
  if (!app) fail('Onboarding application not found', 404);
  const user = db.users.find(u => u.id === app.userId);
  if (!user) fail('Applicant user not found', 404);
  if (app.status === 'approved') fail('Application is already approved', 409);
  if (!app.submittedAt) fail('Application has not been submitted for review', 400);
  if (!onboardingLifecycle.can(app.status, 'approve')) {
    fail(app.status === 'rejected' ? 'Application was rejected — the applicant must start a new application' : `Onboarding is already ${app.status} — it cannot be approved`, 409);
  }
  const note = (argStr(args, 'note') ?? 'Compliance approved after manual/EDD review.').slice(0, 500);
  const now = iso();
  const reviewerName = ctx.actor.kind === 'ai_admin' ? 'AI Administrator' : ctx.actor.label;
  if (!app.bankVerified) {
    app.status = 'bank_verification';
    app.requiresEdd = false;
    app.reviewedBy = reviewerName;
    app.reviewedAt = now;
    app.reviewNotes = `${note} Proceed to bank ownership verification.`;
    app.updatedAt = now;
  } else {
    app.status = 'approved';
    app.reviewedBy = reviewerName;
    app.reviewedAt = now;
    app.reviewNotes = note;
    app.updatedAt = now;
    app.nextVerificationDue = new Date(Date.now() + (app.riskTier === 3 ? 90 : app.riskTier === 2 ? 180 : 365) * 86400_000).toISOString();
    user.status = 'active';
    void prisma.user.update({ where: { id: user.id }, data: { status: 'active' } }).catch(() => {});
  }
  audit(ctx.actor, 'onboarding.approved', 'onboarding_application', app.id);
  return app;
}

function execOnboardingReject(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const app = db.onboardingApplications.find(a => a.id === id);
  if (!app) fail('Onboarding application not found', 404);
  const user = db.users.find(u => u.id === app.userId);
  if (!user) fail('Applicant user not found', 404);
  if (!onboardingLifecycle.can(app.status, 'reject')) fail(`Onboarding is already ${app.status} — it cannot be rejected`, 409);
  const reason = (argStr(args, 'reason') ?? 'Application did not satisfy compliance requirements.').slice(0, 500);
  const now = iso();
  app.status = 'rejected';
  app.reviewedBy = ctx.actor.kind === 'ai_admin' ? 'AI Administrator' : ctx.actor.label;
  app.reviewedAt = now;
  app.reviewNotes = reason;
  app.updatedAt = now;
  user.status = 'rejected';
  audit(ctx.actor, 'onboarding.rejected', 'onboarding_application', app.id);
  return app;
}

function execOnboardingRequestInfo(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const app = db.onboardingApplications.find(a => a.id === id);
  if (!app) fail('Onboarding application not found', 404);
  if (!onboardingLifecycle.can(app.status, 'request_info')) fail(`Onboarding is already ${app.status} — no further information can be requested`, 409);
  const note = (argStr(args, 'note') ?? 'Please provide the requested supplementary KYC/KYB documentation.').slice(0, 500);
  app.status = 'identity_collection';
  app.reviewNotes = note;
  app.updatedAt = iso();
  audit(ctx.actor, 'onboarding.info.requested', 'onboarding_application', app.id);
  return app;
}

function execSweepRuleCreate(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const name = argStr(args, 'name');
  const accountId = argStr(args, 'accountId');
  const portfolioId = argStr(args, 'portfolioId');
  const allocations = args.allocations;
  if (!userId || !name || !accountId || !portfolioId || !Array.isArray(allocations) || allocations.length === 0) {
    fail('userId, name, accountId, portfolioId and non-empty allocations are required');
  }
  const account = db.bankAccounts.find(a => a.id === accountId && a.userId === userId);
  if (!account) fail('Account not found', 404);
  if (!db.portfolios.some(p => p.id === portfolioId)) fail('Portfolio not found', 404);
  const totalPct = allocations.reduce((s, a) => s + Number((a as { percent?: number }).percent ?? 0), 0);
  if (Math.abs(totalPct - 100) > 0.5) fail(`Allocations must sum to 100 (got ${totalPct})`);
  const rule: SweepRule = {
    id: rid('r'), userId, name, accountId, portfolioId,
    allocations: allocations as SweepRule['allocations'],
    triggerType: (argStr(args, 'triggerType') ?? 'threshold') as SweepRule['triggerType'],
    threshold: argNum(args, 'threshold'), minBalance: argNum(args, 'minBalance'),
    maxSweepAmount: argNum(args, 'maxSweepAmount'),
    schedule: (argStr(args, 'schedule') ?? 'daily') as SweepRule['schedule'],
    timeOfDay: argStr(args, 'timeOfDay') ?? '18:00',
    weekdaysOnly: argBool(args, 'weekdaysOnly') ?? true,
    retainBuffer: argNum(args, 'retainBuffer') ?? 0,
    riskTolerance: (argStr(args, 'riskTolerance') ?? 'moderate') as SweepRule['riskTolerance'],
    active: argBool(args, 'active') ?? true,
    createdAt: iso(),
  } as SweepRule;
  db.sweepRules.push(rule);
  audit(ctx.actor, 'rule.created', 'sweep_rule', rule.id, name);
  return rule;
}

function execSweepRuleUpdate(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const rule = db.sweepRules.find(r => r.id === id);
  if (!rule) fail('Sweep rule not found', 404);
  const patch = sanitize(args, [
    'name', 'accountId', 'portfolioId', 'allocations', 'triggerType', 'threshold',
    'minBalance', 'maxSweepAmount', 'schedule', 'timeOfDay', 'weekdaysOnly',
    'retainBuffer', 'riskTolerance', 'active',
  ]);
  Object.assign(rule, patch);
  audit(ctx.actor, 'rule.updated', 'sweep_rule', rule.id);
  return rule;
}

function execSweepRuleDelete(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const i = db.sweepRules.findIndex(r => r.id === id);
  if (i === -1) fail('Sweep rule not found', 404);
  const [removed] = db.sweepRules.splice(i, 1);
  audit(ctx.actor, 'rule.deleted', 'sweep_rule', id);
  return removed;
}

function execPortfolioCreate(args: Record<string, unknown>, ctx: ToolContext) {
  const name = argStr(args, 'name');
  const code = argStr(args, 'code');
  const type = argStr(args, 'type');
  const targetApy = argNum(args, 'targetApy');
  if (!name || !code || !type || targetApy === undefined) fail('name, code, type and targetApy are required');
  const p = {
    id: rid('p'), name, code, type, managerId: argStr(args, 'managerId') ?? 'm1',
    targetApy, riskLevel: argStr(args, 'riskLevel') ?? 'medium', riskScore: argNum(args, 'riskScore') ?? 3,
    capacity: argNum(args, 'capacity') ?? 10_000_000, utilized: 0,
    minInvestment: argNum(args, 'minInvestment') ?? 10_000, maxPerClient: argNum(args, 'maxPerClient') ?? 1_000_000,
    softClosePct: argNum(args, 'softClosePct') ?? 90, liquidityDays: argNum(args, 'liquidityDays') ?? 1,
    instruments: (args.instruments as string[] | undefined) ?? [],
    strategy: argStr(args, 'strategy') ?? '',
    minCreditRating: argStr(args, 'minCreditRating'), avgDurationDays: argNum(args, 'avgDurationDays'),
    managementFeePct: argNum(args, 'managementFeePct') ?? 0.25, exitFeePct: argNum(args, 'exitFeePct') ?? 0,
    benchmark: argStr(args, 'benchmark') ?? '', custodian: argStr(args, 'custodian') ?? '',
    investorCount: 0, status: 'open',
  } as unknown as Portfolio;
  db.portfolios.push(p);
  audit(ctx.actor, 'portfolio.created', 'portfolio', p.id, name);
  return p;
}

function execPortfolioUpdate(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const p = db.portfolios.find(x => x.id === id);
  if (!p) fail('Portfolio not found', 404);
  const patch = sanitize(args, [
    'name', 'targetApy', 'capacity', 'utilized', 'minInvestment', 'maxPerClient',
    'softClosePct', 'liquidityDays', 'riskLevel', 'riskScore', 'status',
    'managementFeePct', 'exitFeePct', 'benchmark', 'custodian', 'strategy',
  ]);
  Object.assign(p, patch);
  audit(ctx.actor, 'portfolio.updated', 'portfolio', p.id);
  return p;
}

function execFeatureFlagSet(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  const enabled = argBool(args, 'enabled');
  const flag = featureFlags.find(f => f.id === id);
  if (!flag) fail('Feature flag not found', 404);
  if (enabled === undefined) fail('enabled (boolean) is required');
  flag.enabled = enabled;
  audit(ctx.actor, 'feature_flag.updated', 'feature_flag', flag.id, `${flag.name} → ${enabled}`);
  return flag;
}

function execSettingsUpdate(args: Record<string, unknown>, ctx: ToolContext) {
  const patch = sanitize(args, [
    'minSweepAmount', 'defaultReturnTime', 'maintenanceWindow', 'allowWeekendSweeps',
  ]);
  if (Object.keys(patch).length === 0) fail('No updatable settings supplied');
  Object.assign(db.settings, patch);
  Object.assign(systemConfigData.global, patch);
  audit(ctx.actor, 'settings.updated', 'platform_settings', 'global');
  return db.settings;
}

function execGlobalSettingsUpdate(args: Record<string, unknown>, ctx: ToolContext) {
  const section = argStr(args, 'section');
  const patch = args.patch;
  if (!section || typeof patch !== 'object' || patch === null) fail('section and patch object are required');
  const target = (globalSettings as unknown as Record<string, Record<string, unknown>>)[section];
  if (!target) fail(`Unknown settings section "${section}"`);
  Object.assign(target, patch as Record<string, unknown>);
  audit(ctx.actor, 'global_settings.updated', 'global_settings', section);
  return globalSettings;
}

function execReconciliationTransition(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const id = argStr(args, 'id');
  const status = argStr(args, 'status');
  const note = argStr(args, 'note');
  if (!userId || !id || !status) fail('userId, id and status are required');
  const res = transitionReconciliationException(userId, id, status as never, note);
  if (!res.ok) fail(res.error, res.httpStatus);
  audit(ctx.actor, 'reconciliation.transitioned', 'reconciliation_exception', id, `${status}${note ? ` — ${note}` : ''}`);
  return res.exception;
}

function execWebhookRegister(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const url = argStr(args, 'url');
  const events = args.events;
  if (!userId || !url || !Array.isArray(events) || events.length === 0) fail('userId, url and events[] are required');
  const reg = {
    id: rid('wh'), userId, url,
    events: events.filter(e => typeof e === 'string') as string[],
    active: argBool(args, 'active') ?? true,
    secret: generateWebhookSecret(),
    createdAt: iso(),
  } as WebhookRegistration & { maskedSecret?: string };
  webhooks.push({ id: reg.id, url: reg.url, events: reg.events, active: reg.active } as never);
  audit(ctx.actor, 'webhook.registered', 'webhook', reg.id, url);
  return { id: reg.id, userId: reg.userId, url: reg.url, events: reg.events, active: reg.active, note: 'Endpoint registered in the store registry; live dispatch registrations are managed in the developer portal.' };
}

function execWebhookToggle(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  const active = argBool(args, 'active');
  const wh = webhooks.find(w => w.id === id);
  if (!wh) fail('Webhook not found', 404);
  if (active === undefined) fail('active (boolean) is required');
  wh.active = active;
  audit(ctx.actor, 'webhook.updated', 'webhook', wh.id, `active=${active}`);
  return wh;
}

function execWebhookDelete(args: Record<string, unknown>, ctx: ToolContext) {
  const id = argStr(args, 'id');
  if (!id) fail('id is required');
  const i = webhooks.findIndex(w => w.id === id);
  if (i === -1) fail('Webhook not found', 404);
  const [removed] = webhooks.splice(i, 1);
  audit(ctx.actor, 'webhook.deleted', 'webhook', id);
  return removed;
}

function execNotifyUser(args: Record<string, unknown>, ctx: ToolContext) {
  const userId = argStr(args, 'userId');
  const title = argStr(args, 'title');
  const detail = argStr(args, 'detail');
  const kind = argStr(args, 'kind') ?? 'alert';
  if (!userId || !title || !detail) fail('userId, title and detail are required');
  if (!db.users.some(u => u.id === userId)) fail('User not found', 404);
  const id = rid('nt');
  void prisma.notification.create({
    data: { id, userId, type: kind, title, detail, read: false },
  }).catch(() => {});
  audit(ctx.actor, 'notification.sent', 'notification', id, `${kind}: ${title}`);
  return { id, userId, kind, title, detail, at: iso() };
}

// ── Tool registry ───────────────────────────────────────────────────────────

const TOOLS: ToolDef[] = [
  // ── System & health ──
  { name: 'system_health', risk: 'read', description: 'Platform health: service status, latency, uptime, recent errors.',
    inputSchema: obj(), handler: async () => ({ health: healthData, status: await buildSystemStatus().catch(e => ({ error: String(e) })) }) },
  { name: 'system_status', risk: 'read', description: 'Build the live system-status report (subsystems, checks).',
    inputSchema: obj(), handler: () => buildSystemStatus() },
  { name: 'audit_verify', risk: 'read', description: 'Verify the hash-chained audit ledger integrity.',
    inputSchema: obj(), handler: () => verifyAuditChain() },
  { name: 'config_get', risk: 'read', description: 'Platform system configuration (processing, limits, maintenance).',
    inputSchema: obj(), handler: () => systemConfigData },
  { name: 'feature_flags_list', risk: 'read', description: 'All feature flags and their enabled state.',
    inputSchema: obj(), handler: () => featureFlags },
  { name: 'compliance_get', risk: 'read', description: 'Compliance frameworks, audits, violations, policies.',
    inputSchema: obj(), handler: () => complianceData },

  // ── Users, roles, onboarding ──
  { name: 'users_list', risk: 'read', description: 'List platform users (id, name, email, role, org, status).',
    inputSchema: obj({ role: str('Filter by role'), status: str('Filter by status') }),
    handler: (a) => db.users.filter(u =>
      (!argStr(a, 'role') || u.role === argStr(a, 'role')) &&
      (!argStr(a, 'status') || u.status === argStr(a, 'status'))) },
  { name: 'user_get', risk: 'read', description: 'Get one user by id.',
    inputSchema: obj({ userId: str('User id') }, ['userId']),
    handler: (a) => { const u = db.users.find(x => x.id === argStr(a, 'userId')); if (!u) fail('User not found', 404); return u; } },
  { name: 'roles_list', risk: 'read', description: 'Role definitions and the permission catalog.',
    inputSchema: obj(), handler: () => ({ roles: roleDefs, permissions: PERMISSIONS }) },
  { name: 'onboarding_list', risk: 'read', description: 'KYC/KYB onboarding queue — all applications with user context, newest first.',
    inputSchema: obj({ status: str('Filter by application status') }),
    handler: (a) => db.onboardingApplications
      .filter(x => !argStr(a, 'status') || x.status === argStr(a, 'status'))
      .map(application => ({ ...application, user: db.users.find(u => u.id === application.userId) }))
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)) },
  { name: 'onboarding_get', risk: 'read', description: 'Get one onboarding application by id.',
    inputSchema: obj({ id: str('Application id') }, ['id']),
    handler: (a) => { const x = db.onboardingApplications.find(y => y.id === argStr(a, 'id')); if (!x) fail('Not found', 404); return x; } },
  { name: 'onboarding_approve', risk: 'write', description: 'Approve an onboarding application (runs EDD→bank-verification→approved lifecycle like the admin route).',
    inputSchema: obj({ id: str('Application id'), note: str('Reviewer note') }, ['id']),
    handler: execOnboardingApprove },
  { name: 'onboarding_reject', risk: 'write', description: 'Reject an onboarding application with a reason.',
    inputSchema: obj({ id: str('Application id'), reason: str('Rejection reason') }, ['id']),
    handler: execOnboardingReject },
  { name: 'onboarding_request_info', risk: 'write', description: 'Request supplementary information — returns the application to identity_collection.',
    inputSchema: obj({ id: str('Application id'), note: str('What is needed') }, ['id']),
    handler: execOnboardingRequestInfo },
  { name: 'notify_user', risk: 'write', description: 'Send an in-app notification to a user (nudges, alerts, summaries).',
    inputSchema: obj({ userId: str('Target user id'), title: str('Title'), detail: str('Body'), kind: str('Notification kind (default alert)') }, ['userId', 'title', 'detail']),
    handler: execNotifyUser },

  // ── Bank accounts ──
  { name: 'bank_accounts_list', risk: 'read', description: 'List bank accounts (balances, health, limits, sync state).',
    inputSchema: obj({ userId: str('Filter by user id') }),
    handler: (a) => db.bankAccounts.filter(x => !argStr(a, 'userId') || x.userId === argStr(a, 'userId')) },
  { name: 'bank_account_get', risk: 'read', description: 'Get one bank account by id.',
    inputSchema: obj({ id: str('Account id') }, ['id']),
    handler: (a) => { const x = db.bankAccounts.find(y => y.id === argStr(a, 'id')); if (!x) fail('Not found', 404); return x; } },

  // ── Sweep rules & sweeps ──
  { name: 'sweep_rules_list', risk: 'read', description: 'List sweep rules, optionally for one user.',
    inputSchema: obj({ userId: str('Filter by user id') }),
    handler: (a) => db.sweepRules.filter(r => !argStr(a, 'userId') || r.userId === argStr(a, 'userId')) },
  { name: 'sweep_rule_get', risk: 'read', description: 'Get one sweep rule by id.',
    inputSchema: obj({ id: str('Rule id') }, ['id']),
    handler: (a) => { const r = db.sweepRules.find(x => x.id === argStr(a, 'id')); if (!r) fail('Not found', 404); return r; } },
  { name: 'sweep_rule_create', risk: 'write', description: 'Create a sweep rule for a user (allocations must sum to 100).',
    inputSchema: obj({
      userId: str('Owner user id'), name: str('Rule name'), accountId: str('Source bank account id'),
      portfolioId: str('Primary portfolio id'),
      allocations: { type: 'array', description: 'Allocation splits [{portfolioId, percent}] summing to 100', items: { type: 'object' } },
      triggerType: str('threshold|schedule|hybrid'), threshold: num('Trigger threshold'),
      minBalance: num('Minimum retained balance'), maxSweepAmount: num('Per-sweep cap'),
      schedule: str('daily|weekly'), timeOfDay: str('HH:MM'), weekdaysOnly: bool('Weekdays only'),
      retainBuffer: num('Buffer to retain'), riskTolerance: str('conservative|moderate|aggressive'),
      active: bool('Active flag'),
    }, ['userId', 'name', 'accountId', 'portfolioId', 'allocations']),
    handler: execSweepRuleCreate },
  { name: 'sweep_rule_update', risk: 'write', description: 'Patch a sweep rule (whitelisted fields only).',
    inputSchema: obj({ id: str('Rule id'), name: str(''), active: bool(''), threshold: num(''), maxSweepAmount: num(''), retainBuffer: num(''), schedule: str(''), timeOfDay: str(''), allocations: { type: 'array', items: { type: 'object' } } }, ['id']),
    handler: execSweepRuleUpdate },
  { name: 'sweep_rule_delete', risk: 'write', description: 'Delete a sweep rule.',
    inputSchema: obj({ id: str('Rule id') }, ['id']),
    handler: execSweepRuleDelete },
  { name: 'sweeps_list', risk: 'read', description: 'Sweep transactions — filter by user, status, account, portfolio.',
    inputSchema: obj({ userId: str(''), status: str(''), accountId: str(''), portfolioId: str(''), limit: num('Max rows (default 100)') }),
    handler: (a) => {
      const limit = Math.min(argNum(a, 'limit') ?? 100, 500);
      return [...db.sweepTransactions]
        .filter(t => (!argStr(a, 'userId') || t.userId === argStr(a, 'userId'))
          && (!argStr(a, 'status') || t.status === argStr(a, 'status'))
          && (!argStr(a, 'accountId') || t.accountId === argStr(a, 'accountId'))
          && (!argStr(a, 'portfolioId') || t.portfolioId === argStr(a, 'portfolioId')))
        .sort((x, y) => String(y.sweptOutAt ?? '').localeCompare(String(x.sweptOutAt ?? '')))
        .slice(0, limit);
    } },
  { name: 'sweep_get', risk: 'read', description: 'Get one sweep transaction (includes monitor stages).',
    inputSchema: obj({ id: str('Sweep id') }, ['id']),
    handler: (a) => {
      const t = db.sweepTransactions.find(x => x.id === argStr(a, 'id'));
      if (!t) fail('Not found', 404);
      const ageMin = t.sweptOutAt ? (Date.now() - Date.parse(t.sweptOutAt)) / 60000 : 0;
      return { ...t, stages: stagesFor(t.status, ageMin) };
    } },
  { name: 'sweep_execute', risk: 'money', description: 'MONEY: execute a manual sweep from a bank account into a portfolio. AI admin calls create an approval request.',
    inputSchema: obj({ userId: str(''), accountId: str(''), portfolioId: str(''), amount: num('Amount'), ruleId: str('Optional rule id'), reason: str('Why this sweep is needed (approval justification)') }, ['userId', 'accountId', 'portfolioId', 'amount']),
    handler: execManualSweep },
  { name: 'sweep_retry', risk: 'money', description: 'MONEY: retry a failed sweep (failed → swept_out).',
    inputSchema: obj({ userId: str(''), sweepId: str('Sweep transaction id'), reason: str('') }, ['userId', 'sweepId']),
    handler: execSweepRetry },
  { name: 'sweep_cancel', risk: 'write', description: 'Cancel a pending sweep (pending → cancelled; no funds move).',
    inputSchema: obj({ userId: str(''), sweepId: str('Sweep transaction id') }, ['userId', 'sweepId']),
    handler: execSweepCancel },
  { name: 'bank_transfer', risk: 'money', description: 'MONEY: move funds between two bank accounts owned by the same user (same currency).',
    inputSchema: obj({ userId: str(''), fromAccountId: str(''), toAccountId: str(''), amount: num(''), memo: str(''), reason: str('') }, ['userId', 'fromAccountId', 'toAccountId', 'amount']),
    handler: execBankTransfer },

  // ── Wallets ──
  { name: 'wallets_list', risk: 'read', description: 'List wallets with balances and escrow.',
    inputSchema: obj({ userId: str('') }),
    handler: (a) => db.wallets.filter(w => !argStr(a, 'userId') || w.userId === argStr(a, 'userId')) },
  { name: 'wallet_transactions_list', risk: 'read', description: 'Wallet transaction history.',
    inputSchema: obj({ userId: str(''), walletId: str(''), limit: num('') }),
    handler: (a) => db.walletTransactions
      .filter(t => (!argStr(a, 'userId') || t.userId === argStr(a, 'userId')) && (!argStr(a, 'walletId') || t.walletId === argStr(a, 'walletId')))
      .slice(-(argNum(a, 'limit') ?? 100)) },
  { name: 'wallet_operate', risk: 'money', description: 'MONEY: wallet send / receive / convert (quote-locked) / escrow_lock / escrow_release.',
    inputSchema: obj({
      userId: str(''), walletId: str(''), type: str('send|receive|convert|escrow_lock|escrow_release'),
      amount: num(''), counterparty: str(''), memo: str(''), to: str('Target currency for convert'),
      quoteId: str('FX quote id for convert'), reason: str(''),
    }, ['userId', 'walletId', 'type', 'amount']),
    handler: execWalletOperate },

  // ── Portfolios & investments ──
  { name: 'portfolios_list', risk: 'read', description: 'List investment portfolios (mandates, capacity, utilization).',
    inputSchema: obj({ status: str('') }),
    handler: (a) => db.portfolios.filter(p => !argStr(a, 'status') || p.status === argStr(a, 'status')) },
  { name: 'portfolio_get', risk: 'read', description: 'Get one portfolio by id.',
    inputSchema: obj({ id: str('Portfolio id') }, ['id']),
    handler: (a) => { const p = db.portfolios.find(x => x.id === argStr(a, 'id')); if (!p) fail('Not found', 404); return p; } },
  { name: 'portfolio_analytics', risk: 'read', description: 'Computed analytics (returns, NAV history, risk metrics) for a portfolio.',
    inputSchema: obj({ portfolioId: str(''), userId: str('Optional — scope sweep history to one user') }, ['portfolioId']),
    handler: (a) => {
      const pid = argStr(a, 'portfolioId')!;
      const uid = argStr(a, 'userId');
      const tx = uid ? db.sweepTransactions.filter(t => t.userId === uid) : db.sweepTransactions;
      const out = portfolioAnalytics(tx, db.portfolios, pid);
      if (!out) fail('Portfolio not found', 404);
      return out;
    } },
  { name: 'portfolio_create', risk: 'write', description: 'Create an investment portfolio mandate.',
    inputSchema: obj({
      name: str(''), code: str(''), type: str('money_market|bonds|short_term|treasury|custom'),
      targetApy: num('Target APY decimal (e.g. 0.05)'), managerId: str(''), riskLevel: str(''),
      riskScore: num(''), capacity: num(''), minInvestment: num(''), maxPerClient: num(''),
      liquidityDays: num(''), instruments: strArr(''), strategy: str(''), benchmark: str(''), custodian: str(''),
    }, ['name', 'code', 'type', 'targetApy']),
    handler: execPortfolioCreate },
  { name: 'portfolio_update', risk: 'write', description: 'Patch a portfolio (capacity, APY, limits, status, fees).',
    inputSchema: obj({ id: str(''), name: str(''), targetApy: num(''), capacity: num(''), utilized: num(''), status: str(''), riskLevel: str(''), riskScore: num(''), managementFeePct: num(''), exitFeePct: num(''), benchmark: str(''), custodian: str(''), strategy: str('') }, ['id']),
    handler: execPortfolioUpdate },
  { name: 'investments_market', risk: 'read', description: 'Live investments market snapshot (funds, rates).',
    inputSchema: obj(), handler: () => investmentsMarket() },
  { name: 'investments_portfolio', risk: 'read', description: 'Investments portfolio view for the seeded demo user.',
    inputSchema: obj(), handler: () => investmentsPortfolio() },
  { name: 'manager_clients_list', risk: 'read', description: 'Liquidity-manager client roster with allocations.',
    inputSchema: obj(), handler: () => managerClients },
  { name: 'manager_rates_list', risk: 'read', description: 'Portfolio rate configs and tier tables.',
    inputSchema: obj(), handler: () => rateConfigs },
  { name: 'manager_vesting_list', risk: 'read', description: 'Vesting/lock-up configs per portfolio.',
    inputSchema: obj(), handler: () => vestingConfigs },
  { name: 'manager_risk_limits_list', risk: 'read', description: 'Risk limits and compliance checks per portfolio.',
    inputSchema: obj(), handler: () => riskLimits },

  // ── Repo trading ──
  { name: 'repo_portfolios_list', risk: 'read', description: 'Repo portfolios offered by provider connections.',
    inputSchema: obj(), handler: () => repoPortfolios },
  { name: 'repo_orders_list', risk: 'read', description: 'Repo orders — filter by userId / status.',
    inputSchema: obj({ userId: str(''), status: str('') }),
    handler: (a) => repoOrders.filter(o => (!argStr(a, 'userId') || o.userId === argStr(a, 'userId')) && (!argStr(a, 'status') || o.status === argStr(a, 'status'))) },
  { name: 'repo_trades_list', risk: 'read', description: 'Repo trade ledger entries (admin view when no userId).',
    inputSchema: obj({ userId: str('') }),
    handler: (a) => argStr(a, 'userId') ? repoTrades.filter(t => t.userId === argStr(a, 'userId')) : repoTrades },
  { name: 'repo_positions', risk: 'read', description: 'Open repo positions for a user.',
    inputSchema: obj({ userId: str('') }, ['userId']),
    handler: (a) => repoPositionsFor(argStr(a, 'userId')!) },
  { name: 'repo_risk', risk: 'read', description: 'Repo risk dashboard for a user.',
    inputSchema: obj({ userId: str('') }, ['userId']),
    handler: (a) => repoRiskDashboard(argStr(a, 'userId')!) },
  { name: 'repo_ledger', risk: 'read', description: 'Repo ledger entries for a user.',
    inputSchema: obj({ userId: str('') }, ['userId']),
    handler: (a) => repoLedgerFor({ userId: argStr(a, 'userId')! }) },
  { name: 'repo_market', risk: 'read', description: 'Repo market snapshot (rates, tenors).',
    inputSchema: obj(), handler: () => getRepoMarketSnapshot() },
  { name: 'repo_connections_list', risk: 'read', description: 'Repo provider connections and their status.',
    inputSchema: obj(), handler: () => repoProviderConnections },
  { name: 'repo_order_place', risk: 'money', description: 'MONEY: place a repo order (sweep_in/sweep_out/term_open/term_close).',
    inputSchema: obj({ userId: str(''), repoPortfolioId: str(''), side: str('sweep_in|sweep_out|term_open|term_close'), amount: num(''), idempotencyKey: str(''), reason: str('') }, ['userId', 'repoPortfolioId', 'side', 'amount']),
    handler: execRepoOrder },
  { name: 'repo_order_cancel', risk: 'money', description: 'MONEY: cancel a repo order.',
    inputSchema: obj({ userId: str(''), orderId: str(''), reason: str('') }, ['userId', 'orderId']),
    handler: execRepoCancel },
  { name: 'repo_order_retry', risk: 'money', description: 'MONEY: retry a failed repo order.',
    inputSchema: obj({ userId: str(''), orderId: str(''), reason: str('') }, ['userId', 'orderId']),
    handler: execRepoRetry },

  // ── Billing, API keys, webhooks, usage ──
  { name: 'billing_get', risk: 'read', description: 'Current platform billing plan, fee, cards.',
    inputSchema: obj(), handler: () => ({ planId: billing.planId, plan: PLANS.find(p => p.id === billing.planId), plans: PLANS, cards: billing.cards }) },
  { name: 'billing_set_plan', risk: 'money', description: 'MONEY: change the platform billing plan (fee schedule).',
    inputSchema: obj({ planId: str('core|professional|enterprise'), reason: str('') }, ['planId']),
    handler: execBillingPlan },
  { name: 'api_keys_list', risk: 'read', description: 'Registered API keys (masked).',
    inputSchema: obj(), handler: () => apiKeys },
  { name: 'api_scopes_list', risk: 'read', description: 'Valid API key / OAuth scopes catalog.',
    inputSchema: obj(), handler: async () => (await import('../validate.js')).API_SCOPES },
  { name: 'webhooks_list', risk: 'read', description: 'Webhook endpoints (store registry) and recent deliveries.',
    inputSchema: obj({ limit: num('Max deliveries (default 50)') }),
    handler: (a) => ({ endpoints: webhooks, deliveries: webhookDeliveries.slice(0, Math.min(argNum(a, 'limit') ?? 50, 200)) }) },
  { name: 'webhook_register', risk: 'write', description: 'Register a webhook endpoint (URL + event names).',
    inputSchema: obj({ userId: str('Owning user id'), url: str('Endpoint URL'), events: strArr('Event names'), active: bool('') }, ['userId', 'url', 'events']),
    handler: execWebhookRegister },
  { name: 'webhook_toggle', risk: 'write', description: 'Activate or pause a webhook endpoint.',
    inputSchema: obj({ id: str('Webhook id'), active: bool('') }, ['id', 'active']),
    handler: execWebhookToggle },
  { name: 'webhook_delete', risk: 'write', description: 'Remove a webhook endpoint.',
    inputSchema: obj({ id: str('Webhook id') }, ['id']),
    handler: execWebhookDelete },
  { name: 'usage_get', risk: 'read', description: 'API usage telemetry for a user (optionally one key).',
    inputSchema: obj({ userId: str(''), apiKeyId: str('') }, ['userId']),
    handler: (a) => aggregateUsage(argStr(a, 'userId')!, argStr(a, 'apiKeyId')) },

  // ── Reports ──
  { name: 'reports_templates', risk: 'read', description: 'Available report templates.',
    inputSchema: obj(), handler: () => REPORT_TEMPLATES },
  { name: 'report_generate', risk: 'write', description: 'Generate an executive report for a user over a date window (returns text + truncated PDF).',
    inputSchema: obj({ userId: str(''), templateId: str(''), from: str('YYYY-MM-DD'), to: str('YYYY-MM-DD') }, ['userId', 'templateId', 'from', 'to']),
    handler: async (a) => {
      const userId = argStr(a, 'userId')!;
      const user = db.users.find(u => u.id === userId);
      if (!user) fail('User not found', 404);
      const t = REPORT_TEMPLATES.find(x => x.id === argStr(a, 'templateId'));
      if (!t) fail('Unknown report template', 404);
      const out = await generateReport({ templateId: t.id, templateName: t.name, from: argStr(a, 'from')!, to: argStr(a, 'to')!, userId, plan: PLANS.find(p => p.id === billing.planId) });
      audit({ kind: 'mcp', id: 'report', label: 'report' }, 'report.generated', 'report', userId);
      return { meta: out.meta, content: out.content, pdfBase64: out.pdfBase64.slice(0, 200) + '…(truncated)' };
    } },

  // ── Audit, reconciliation, waitlist, settings ──
  { name: 'audit_list', risk: 'read', description: 'Hash-chained audit ledger entries (newest first).',
    inputSchema: obj({ limit: num(''), actorId: str(''), action: str('') }),
    handler: (a) => {
      const limit = Math.min(argNum(a, 'limit') ?? 100, 500);
      return [...db.auditLedger]
        .filter(e => (!argStr(a, 'actorId') || e.actorId === argStr(a, 'actorId')) && (!argStr(a, 'action') || e.action.includes(argStr(a, 'action')!)))
        .sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, limit);
    } },
  { name: 'reconciliation_exceptions_list', risk: 'read', description: 'Reconciliation exception queue (all users when userId omitted).',
    inputSchema: obj({ userId: str(''), status: str(''), outstanding: bool('') }),
    handler: (a) => {
      const uid = argStr(a, 'userId');
      const status = argStr(a, 'status');
      const outstanding = argBool(a, 'outstanding');
      return reconciliationExceptions
        .filter(e => (!uid || e.userId === uid)
          && (!status || e.status === status)
          && (!outstanding || e.status === 'open' || e.status === 'in_review'))
        .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
    } },
  { name: 'reconciliation_exception_get', risk: 'read', description: 'Get one reconciliation exception with status history.',
    inputSchema: obj({ id: str(''), userId: str('Optional — narrows to one user') }, ['id']),
    handler: (a) => {
      const uid = argStr(a, 'userId');
      const e = reconciliationExceptions.find(x => x.id === argStr(a, 'id') && (!uid || x.userId === uid));
      if (!e) fail('Not found', 404);
      return e;
    } },
  { name: 'reconciliation_exception_transition', risk: 'write', description: 'Move a reconciliation exception through open→in_review→resolved|waived (enforced lifecycle).',
    inputSchema: obj({ userId: str(''), id: str(''), status: str('open|in_review|resolved|waived'), note: str('') }, ['userId', 'id', 'status']),
    handler: execReconciliationTransition },
  { name: 'waitlist_list', risk: 'read', description: 'Launch waitlist entries.',
    inputSchema: obj(), handler: () => listWaitlistEntries() },
  { name: 'settings_get', risk: 'read', description: 'Global platform settings (branding, security, api, pricing, legal, data).',
    inputSchema: obj(), handler: () => globalSettings },
  { name: 'settings_update', risk: 'write', description: 'Update sweep engine settings (min amount, return time, weekend sweeps, maintenance window).',
    inputSchema: obj({ minSweepAmount: num(''), defaultReturnTime: str(''), maintenanceWindow: str(''), allowWeekendSweeps: bool('') }),
    handler: execSettingsUpdate },
  { name: 'global_settings_update', risk: 'write', description: 'Patch one section of global settings (branding|localization|email|sms|notifications|security|api|pricing|legal|data).',
    inputSchema: obj({ section: str('Settings section key'), patch: { type: 'object', description: 'Fields to merge into the section' } }, ['section', 'patch']),
    handler: execGlobalSettingsUpdate },
  { name: 'feature_flag_set', risk: 'write', description: 'Enable or disable a platform feature flag.',
    inputSchema: obj({ id: str('Flag id'), enabled: bool('') }, ['id', 'enabled']),
    handler: execFeatureFlagSet },

  // ── AI administrator self-inspection ──
  { name: 'ai_approvals_list', risk: 'read', description: 'AI-admin approval queue (pending money-movement requests).',
    inputSchema: obj({ status: str('pending|approved|denied|executed|expired') }),
    handler: async (a) => (await import('./approvals.js')).listApprovals(argStr(a, 'status') as never) },
  { name: 'ai_actions_list', risk: 'read', description: 'Recent AI-administrator action log.',
    inputSchema: obj({ limit: num('') }),
    handler: async (a) => (await import('./approvals.js')).listAiActions(Math.min(argNum(a, 'limit') ?? 100, 500)) },
];

const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));

export function listTools(): { name: string; description: string; inputSchema: Record<string, unknown> }[] {
  return TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

export function getTool(name: string): ToolDef | undefined { return TOOL_MAP.get(name); }

// ── Scope enforcement ───────────────────────────────────────────────────────

const ADMIN_SCOPES = ['read', 'write', 'money:write', 'admin'];

function scopesFor(actor: ToolActor): string[] {
  if (actor.kind === 'ai_admin') return ['read', 'write']; // money is gated separately, never direct
  if (actor.kind === 'admin') return ADMIN_SCOPES;
  if (actor.kind === 'user') return ['read'];
  return actor.scopes ?? [];
}

function scopeCheck(tool: ToolDef, actor: ToolActor): string | null {
  const scopes = scopesFor(actor);
  if (tool.risk === 'read') return scopes.includes('read') || scopes.includes('admin') ? null : 'missing scope: read';
  if (tool.risk === 'write') {
    return scopes.some(s => s === 'write' || s === 'money:write' || s === 'admin') ? null : 'missing scope: write';
  }
  // money
  if (actor.kind === 'ai_admin') return null; // handled by approval gate below
  return scopes.includes('money:write') || scopes.includes('admin') ? null : 'missing scope: money:write';
}

// ── Dispatch ────────────────────────────────────────────────────────────────

/**
 * Execute a tool by name. This is THE choke point for every surface (MCP HTTP,
 * stdio bridge, AI admin service) — the money guardrail lives here and cannot
 * be bypassed by any caller.
 */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  actor: ToolActor,
  opts: { reason?: string } = {},
): Promise<ToolCallResult> {
  const tool = TOOL_MAP.get(name);
  if (!tool) return { ok: false, error: `Unknown tool: ${name}`, status: 404 };

  const scopeErr = scopeCheck(tool, actor);
  if (scopeErr) return { ok: false, error: `Forbidden — ${scopeErr}`, status: 403 };

  // ── THE money guardrail ──
  // AI-initiated money movement is impossible without an approved approval
  // record: we never reach tool.handler for actor 'ai_admin' + risk 'money'.
  if (tool.risk === 'money' && actor.kind === 'ai_admin') {
    const reason = opts.reason ?? argStr(args, 'reason') ?? `AI administrator requests ${name}`;
    const approval = await createApproval({ tool: name, args, reason });
    audit(actor, 'ai_admin.approval.requested', 'ai_approval', approval.id, `${name}: ${reason}`);
    return { ok: true, requiresApproval: true, approvalId: approval.id, result: { approval } };
  }

  try {
    const result = await tool.handler(args ?? {}, { actor, reason: opts.reason });
    return { ok: true, result };
  } catch (e) {
    const err = e as Error & { status?: number };
    return { ok: false, error: err.message || 'Tool execution failed', status: err.status ?? 500 };
  }
}

/** Execute an approved request — used by the admin approve endpoint. The
 *  stored tool+args are replayed verbatim under a human admin actor. */
export async function executeApprovedTool(
  approval: { tool: string; args: Record<string, unknown> },
  actor: ToolActor,
): Promise<ToolCallResult> {
  return callTool(approval.tool, approval.args, actor);
}
