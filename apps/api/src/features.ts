// features.ts — Phase 2/3/4/5 backend: cash position, alerts, dual auth,
// beneficiaries, FX quotes, exports, repo settlement calendar, email
// verification + magic links, Stripe billing, sandbox keys, API changelog.
//
// Mounted by index.ts as `app.use(featureRouter)` after the auth middleware is
// registered — it reuses the same request augmentation (req.userId / req.role).

import { Router, type Request, type Response } from 'express';
import { requireFeature, setPlanForUser, planForUser } from './planFeatures.js';
import { fxMid as liveFxMid, usdPerUnit, fxStatus } from './fx.js';
import crypto from 'node:crypto';
import {
  CashPositionSnapshot, ApprovalRequest, Beneficiary, FxQuote,
  RepoSettlementCalendar, RepoSettlementItem,
  Goal, GoalProgress,
} from '@sweeppro/shared';
import { prisma } from './prisma.js';
import { db, sha, PLANS, brandName, sharePctForSweep } from './store.js';
import { dailySeries, forecast, optimizeThreshold } from './forecast.js';
import { repoTrades, repoPositionsFor, repoLedger } from './repoBroker.js';
import { dispatchWebhook } from './webhooks.js';
import { sendEmail, sendNotificationEmail, authEmailHtml } from './mailer.js';
import { logger } from './logger.js';
import { allowEmailSend } from './emailThrottle.js';
import { kvGet, kvSet } from './kv.js';
import { mirrorSweepInsert, mirrorPortfolioPatch, toPlainJson } from './dataLayer.js';
import { availableBalance, flushRailWrites, instructMoneyMovement, settleInstruction } from './moneyRail.js';
import { validate, validateQuery, PaginationSchema, GoalCreateSchema, GoalPatchSchema, PushSubscriptionSchema, SWEEP_RULE_PATCH_FIELDS, sweepRuleBandError, sweepRuleTypeError } from './validate.js';
import { webPushConfigured, publicKey } from './push.js';
import type { AppNotification } from '@sweeppro/shared';

/** Fire-and-forget notification email (branded HTML, graceful on failure). */
async function notifyEmail(to: string, subject: string, text: string): Promise<void> {
  try {
    const prefix = `${brandName()} — `;
    const title = subject.startsWith(prefix) ? subject.slice(prefix.length) : subject;
    await sendNotificationEmail(to, title, text);
  } catch { /* side-effect free when unconfigured */ }
}

// ── Request augmentation + helpers shared with index.ts ─────────────────────

type Aug = Request & { userId?: string; role?: string; userEmail?: string };

/** In-app notification + optional email; mirrors index.ts notify() shape. */
const notifications: AppNotification[] = [];
let notifyFn: (userId: string, kind: AppNotification['kind'], title: string, detail: string) => void = () => {};
let pushSse: (userId: string, event: string, data: unknown) => void = () => {};
let allHooksFor: (userId: string) => { id: string; url: string; secret?: string; events: string[]; active: boolean }[] = () => [];
/** Org roster handed over by index.ts at mount time — used to resolve eligible
 *  approvers (owner + treasurers) for separation-of-duties in maker/checker. */
let teamsFor: (ownerId: string) => { id: string; ownerId: string; email: string; role: string; status: string }[] = () => [];
/** Hash-chained audit writer owned by index.ts — appended through from here so
 *  feature-router actions land in the same tamper-evident ledger. */
let audit: (actorId: string, action: string, entity: string, entityId: string) => void = () => {};

/** Called by index.ts at mount time to hand over its live notify()/SSE helpers. */
export function wireFeatureHelpers(input: {
  notify: typeof notifyFn;
  pushSseEvent: typeof pushSse;
  allHooksFor: typeof allHooksFor;
  notificationsStore: AppNotification[];
  teams?: typeof teamsFor;
  audit?: typeof audit;
}) {
  notifyFn = input.notify;
  pushSse = input.pushSseEvent;
  allHooksFor = input.allHooksFor;
  if (input.teams) teamsFor = input.teams;
  if (input.audit) audit = input.audit;
  notifications.length = 0;
  notifications.push(...input.notificationsStore);
}

// Delegates to the canonical dataLayer serializer (single source of truth for
// Decimal→number, Date→ISO, bigint→string across every response boundary).
function plain<T>(obj: T): T {
  return toPlainJson(obj) as T;
}

function num(v: unknown, fallback = 0): number {
  let n: number;
  if (typeof v === 'string') n = parseFloat(v);
  else if (typeof v === 'number') n = v;
  else if (v !== null && typeof v === 'object' && typeof (v as { toNumber?: unknown }).toNumber === 'function') n = (v as { toNumber(): number }).toNumber(); // Prisma Decimal
  else n = NaN;
  return Number.isFinite(n) ? n : fallback;
}

function dec(v: unknown): number { return num(v); }

// ── FX rate table (transparent, sourced; replaceable by a live feed) ────────
// Mid rates are anchored to published central-bank reference rates and are
// re-computed with a slow drift so quotes never look frozen. The spread is
// disclosed per quote — no hidden margins.
//
// Rates are LIVE: refreshed hourly from open.er-api.com (see fx.ts) with the
// static table as offline baseline. All consumers route through fxMid().
const FX_SPREAD_PCT = 0.45; // disclosed 45 bps retail spread
const FX_QUOTE_TTL_MS = 5 * 60_000;

/** Rate converting `from` → `to`. Backed by the live FX engine. */
export function fxMid(from: string, to: string): number {
  return liveFxMid(from, to);
}

function drift(mid: number): number {
  // ±7 bps slow pseudo-drift, deterministic per 10-minute bucket
  const bucket = Math.floor(Date.now() / 600_000);
  const wobble = Math.sin(bucket % 360) * 0.0007;
  return mid * (1 + wobble);
}

// ═════════════════════════════════════════════════════════════════════════════
// Cash position — consolidated banks + wallets + portfolios + repo, with the
// 7-day Holt forecast overlaid on actual balances.
// ═════════════════════════════════════════════════════════════════════════════

const featureRouter = Router();

featureRouter.get('/api/cash-position', authOf, requireFeature('cash_position'), async (req: Aug, res: Response) => {
  const userId = req.userId!;
  const accounts = db.bankAccounts.filter(a => a.userId === userId);
  const wallets = db.wallets.filter(w => w.userId === userId);
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const sweeps = db.sweepTransactions.filter(s => s.userId === userId);
  const positions = repoPositionsFor(userId);

  // Portfolio balances: sweeps deployed into each portfolio, net of returns
  const investedByPortfolio = new Map<string, number>();
  for (const s of sweeps) {
    const cur = investedByPortfolio.get(s.portfolioId) ?? 0;
    investedByPortfolio.set(s.portfolioId, cur + (s.status === 'swept_out' ? s.amount : s.status === 'returned' ? -s.amount : 0));
  }

  const totalAvailable = accounts.reduce((a, x) => a + num(x.balance), 0)
    + wallets.reduce((a, x) => a + num(x.balance), 0);
  const totalInvested = [...investedByPortfolio.values()].reduce((a, x) => a + Math.max(0, x), 0)
    + positions.reduce((a, p) => a + p.repoOutstanding, 0);
  const totalEscrow = wallets.reduce((a, x) => a + num(x.escrowBalance), 0);

  // 7-day forecast over the observed sweep-amount series (Holt engine)
  let forecastOut: CashPositionSnapshot['forecast'] = [];
  let forecastAvailable = false;
  try {
    const since = new Date(Date.now() - 400 * 86_400_000);
    const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId, sweptOutAt: { gte: since } }, orderBy: { sweptOutAt: 'asc' } });
    const series = dailySeries(plain(rawTxs) as never[], 'amount');
    if (series.length >= 5) {
      const f = forecast(series, 7);
      // Anchor the forecast to today's actual net position, not raw sweep amounts
      const today = totalAvailable;
      const lastActual = series[series.length - 1]?.value ?? 0;
      forecastOut = f.points.map(p => ({
        date: p.date,
        projectedBalance: Math.round(today + (p.projectedBalance - lastActual)),
        lower: Math.round(today + (p.lower - lastActual)),
        upper: Math.round(today + (p.upper - lastActual)),
      }));
      forecastAvailable = true;
    }
  } catch { /* forecast is an enhancement — never block the snapshot */ }

  const byCurrency = new Map<string, { currency: string; available: number; invested: number }>();
  for (const a of accounts) {
    const e = byCurrency.get(a.currency) ?? { currency: a.currency, available: 0, invested: 0 };
    e.available += num(a.balance); byCurrency.set(a.currency, e);
  }
  // Wallets are read-only mirrors of bank accounts under the pass-through
  // rail — their balances are already counted via `accounts` above, so they
  // contribute nothing here (counting them would double-count the same cash).
  void wallets;
  for (const [pid, amt] of investedByPortfolio) {
    const p = portfolios.find(x => x.id === pid);
    const cur = p ? 'USD' : 'USD'; // portfolio book is USD-denominated
    const e = byCurrency.get(cur) ?? { currency: cur, available: 0, invested: 0 };
    e.invested += Math.max(0, amt); byCurrency.set(cur, e);
  }

  const snap: CashPositionSnapshot = {
    asOf: new Date().toISOString(),
    totalAvailable: Math.round(totalAvailable),
    totalInvested: Math.round(totalInvested),
    totalEscrow: Math.round(totalEscrow),
    netPosition: Math.round(totalAvailable + totalInvested + totalEscrow),
    banks: accounts.map(a => ({
      id: a.id, institutionName: a.institutionName, accountName: a.accountName,
      mask: a.mask, currency: a.currency, balance: num(a.balance), health: a.health, mode: a.mode,
    })),
    wallets: wallets.map(w => ({
      id: w.id, name: w.label, currency: w.currency,
      // Mirror balance: Σ the user's bank accounts in this currency.
      balance: Math.round(accounts.filter(a => a.userId === w.userId && a.currency === w.currency)
        .reduce((s, a) => s + num(a.balance), 0) * 100) / 100,
      escrowBalance: num(w.escrowBalance),
    })),
    portfolios: [...investedByPortfolio.entries()].map(([pid, amt]) => {
      const p = portfolios.find(x => x.id === pid);
      // Clamp at zero to match totalInvested: seeded return records can outweigh
      // in-memory sweep rows for a portfolio, and a deployed balance can never
      // legitimately be negative.
      return { id: pid, name: p?.name ?? pid, type: p?.type ?? 'money_market', currency: 'USD', balance: Math.round(Math.max(0, amt)), targetApy: p?.targetApy ?? 0 };
    }),
    repo: {
      outstanding: Math.round(positions.reduce((a, p) => a + p.repoOutstanding, 0)),
      accruedInterest: Math.round(positions.reduce((a, p) => a + p.accruedInterest, 0) * 100) / 100,
      openTrades: positions.reduce((a, p) => a + p.openTrades, 0),
    },
    forecast: forecastOut,
    forecastAvailable,
    byCurrency: [...byCurrency.values()].map(e => ({ ...e, available: Math.round(e.available), invested: Math.round(e.invested) })),
  };
  res.json(snap);
});

// ── Alerts engine — user-configurable rules evaluated by the scheduler ──────

const ALERT_TYPES = ['balance_below', 'balance_above', 'sweep_failed', 'rate_move', 'large_transaction'] as const;

const AlertRuleSchema = {
  safeParse(body: unknown) {
    const b = body as Record<string, unknown>;
    if (!b || typeof b !== 'object') return { success: false as const, error: 'Body required' };
    if (!ALERT_TYPES.includes(b.type as never)) return { success: false as const, error: `type must be one of ${ALERT_TYPES.join(', ')}` };
    if (typeof b.label !== 'string' || b.label.length < 1 || b.label.length > 120) return { success: false as const, error: 'label required (1-120 chars)' };
    const needsThreshold = b.type === 'balance_below' || b.type === 'balance_above' || b.type === 'rate_move' || b.type === 'large_transaction';
    if (needsThreshold && !Number.isFinite(num(b.threshold))) return { success: false as const, error: 'threshold (number) required for this rule type' };
    const channel = Array.isArray(b.channel) && b.channel.length ? b.channel.filter((c: unknown) => c === 'in_app' || c === 'email') : ['in_app'];
    return { success: true as const, data: { ...b, channel } };
  },
};

featureRouter.get('/api/alert-rules', authOf, async (req: Aug, res: Response) => {
  // Cursor pagination (shared envelope): ?limit=<1-100> &cursor=<id> of the
  // last row of the previous page. Ordered newest-first, consistent with the
  // repo-trades and accounts envelopes.
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  const lim = q.limit ?? 20;
  const rows = await prisma.alertRule.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: lim + 1 });
  const hasMore = rows.length > lim;
  const page = hasMore ? rows.slice(0, lim) : rows;
  const dto = (r: typeof page[number]) => ({
    id: r.id, userId: r.userId, type: r.type, label: r.label,
    threshold: dec(r.threshold) || undefined, currency: r.currency ?? undefined,
    channel: (r.channel as string[]), active: r.active,
    lastTriggeredAt: r.lastTriggeredAt?.toISOString(), triggerCount: r.triggerCount,
    createdAt: r.createdAt.toISOString(),
  });
  res.json({
    data: page.map(dto),
    nextCursor: hasMore ? page[page.length - 1]?.id : undefined,
    total: await prisma.alertRule.count({ where: { userId: req.userId! } }),
  });
});

featureRouter.post('/api/alert-rules', authOf, requireFeature('alerts_engine'), async (req: Aug, res: Response) => {
  const parsed = AlertRuleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: (parsed as { error: string }).error });
  const b = parsed.data as Record<string, unknown>;
  const count = await prisma.alertRule.count({ where: { userId: req.userId! } });
  if (count >= 25) return res.status(400).json({ error: 'Maximum of 25 alert rules per user' });
  const r = await prisma.alertRule.create({
    data: {
      id: `ar${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
      userId: req.userId!, type: String(b.type), label: String(b.label).slice(0, 120),
      threshold: b.threshold != null ? num(b.threshold) : null,
      currency: typeof b.currency === 'string' ? b.currency.toUpperCase().slice(0, 3) : null,
      channel: b.channel as string[], active: b.active !== false,
    },
  });
  res.status(201).json(plain(r));
});

featureRouter.patch('/api/alert-rules/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.alertRule.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const b = req.body as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  if (typeof b.label === 'string') data.label = b.label.slice(0, 120);
  if (typeof b.active === 'boolean') data.active = b.active;
  if (b.threshold != null && Number.isFinite(num(b.threshold))) data.threshold = num(b.threshold);
  if (Array.isArray(b.channel)) data.channel = b.channel.filter((c: unknown) => c === 'in_app' || c === 'email');
  const r = await prisma.alertRule.update({ where: { id: existing.id }, data });
  res.json(plain(r));
});

featureRouter.delete('/api/alert-rules/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.alertRule.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.alertRule.delete({ where: { id: existing.id } });
  res.status(204).end();
});

/** Evaluate all active alert rules for one user against current state. Called by jobs.ts. */
export async function evaluateAlertRules(userId: string): Promise<number> {
  const rules = await prisma.alertRule.findMany({ where: { userId, active: true } });
  if (rules.length === 0) return 0;
  const accounts = db.bankAccounts.filter(a => a.userId === userId);
  const wallets = db.wallets.filter(w => w.userId === userId);
  const sweeps = db.sweepTransactions.filter(s => s.userId === userId);
  const usdTotal = accounts.filter(a => a.currency === 'USD').reduce((a, x) => a + num(x.balance), 0)
    + wallets.filter(w => w.currency === 'USD').reduce((a, x) => a + num(x.balance), 0);
  const fired: string[] = [];

  for (const rule of rules) {
    const threshold = dec(rule.threshold);
    let hit = false;
    let title = '';
    let detail = '';
    switch (rule.type) {
      case 'balance_below':
        if (threshold > 0 && usdTotal < threshold) { hit = true; title = `Balance below ${(threshold).toLocaleString()}`; detail = `Total available balance is ${Math.round(usdTotal).toLocaleString()} USD — below your ${(threshold).toLocaleString()} alert threshold.`; }
        break;
      case 'balance_above':
        if (threshold > 0 && usdTotal > threshold) { hit = true; title = `Balance above ${(threshold).toLocaleString()}`; detail = `Total available balance is ${Math.round(usdTotal).toLocaleString()} USD — idle cash above your ${(threshold).toLocaleString()} threshold. Consider sweeping.`; }
        break;
      case 'sweep_failed': {
        const recent = sweeps.filter(s => s.status === 'failed' && Date.now() - new Date(s.sweptOutAt).getTime() < 24 * 3600_000);
        if (recent.length > 0) { hit = true; title = `${recent.length} sweep${recent.length > 1 ? 's' : ''} failed in 24h`; detail = 'Bank authorization was declined. Review the sweep rule and retry.'; }
        break;
      }
      case 'rate_move': {
        // Rate move alerts compare today's portfolio target APY against the
        // value observed when the rule last triggered (or creation).
        const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
        const best = [...portfolios].sort((a, b) => num(b.targetApy) - num(a.targetApy))[0];
        if (best) {
          const last = await kvGet<number>(`alert-rate-baseline:${rule.id}`);
          const apyPct = num(best.targetApy) * 100;
          if (last != null && Math.abs(apyPct - last) * 100 >= threshold) {
            hit = true; title = `Rate moved ${(apyPct - last).toFixed(2)}% on ${best.name}`; detail = `Target APY is now ${apyPct.toFixed(2)}% (was ${last.toFixed(2)}%).`;
          }
          if (last == null || hit) await kvSet(`alert-rate-baseline:${rule.id}`, apyPct);
        }
        break;
      }
      case 'large_transaction': {
        const recent = db.walletTransactions.filter(t => t.userId === userId
          && (t.type === 'send' || t.type === 'receive' || t.type === 'deposit' || t.type === 'withdraw')
          && num(t.amount) >= threshold
          && Date.now() - new Date(t.createdAt).getTime() < 24 * 3600_000);
        if (recent.length > 0) { hit = true; title = `${recent.length} large transaction${recent.length > 1 ? 's' : ''} in 24h`; detail = `Transactions at or above ${threshold.toLocaleString()} ${recent[0].currency} were recorded.`; }
        break;
      }
    }
    if (hit) {
      fired.push(rule.id);
      const channels = (rule.channel as string[]) ?? ['in_app'];
      if (channels.includes('in_app')) notifyFn(userId, 'alert', title, detail);
      if (channels.includes('email')) {
        const user = db.users.find(u => u.id === userId);
        if (user) void notifyEmail(user.email, `${brandName()} alert: ${title}`, `${detail}\n\nManage your alerts in the ${brandName()} portal.`);
      }
      dispatchWebhook(allHooksFor(userId) as never, 'platform.alert', { userId, ruleId: rule.id, title, detail });
      pushSse(userId, 'alert', { title, detail });
      await prisma.alertRule.update({
        where: { id: rule.id },
        data: { triggerCount: { increment: 1 }, lastTriggeredAt: new Date() },
      });
    }
  }
  return fired.length;
}

// ── Sweep-rule income preview — wire the optimizer into rule creation ───────

featureRouter.post('/api/rules/preview', authOf, async (req: Aug, res: Response) => {
  const b = req.body as { threshold?: unknown; portfolioId?: unknown; accountId?: unknown };
  const threshold = num(b.threshold);
  if (!(threshold > 0)) return res.status(400).json({ error: 'threshold (number) required' });
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const portfolio = portfolios.find(p => p.id === b.portfolioId) ?? portfolios[0];
  const apy = num(portfolio?.targetApy, 0.051);
  const since = new Date(Date.now() - 400 * 86_400_000);
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId!, sweptOutAt: { gte: since } }, orderBy: { sweptOutAt: 'asc' } });
  const series = dailySeries(plain(rawTxs) as never[], 'amount');
  if (series.length < 5) {
    // Not enough history for the simulator — give a transparent static estimate
    return res.json({
      available: false,
      reason: 'Not enough sweep history to simulate — showing a static estimate instead.',
      staticEstimate: { threshold, apyPct: apy * 100, projectedAnnualInterest: Math.round(threshold * apy) },
    });
  }
  const result = optimizeThreshold(series, apy, threshold);
  res.json({
    available: true,
    portfolioName: portfolio?.name,
    apyPct: Math.round(apy * 10000) / 100,
    threshold,
    projectedAnnualInterest: result.currentInterest !== result.optimalInterest
      ? Math.round((result.optimalInterest + (result.currentInterest - result.optimalInterest) * 0) * 100) / 100
      : result.currentInterest,
    // What the optimizer would earn at the *optimal* threshold for comparison
    optimalThreshold: result.optimalThreshold,
    optimalInterest: result.optimalInterest,
    currentInterest: result.currentInterest,
    projectedAdditionalAnnualYield: result.projectedAdditionalAnnualYield,
    simulation: result.simulation,
    daysSimulated: series.length,
  });
});

// ── Dual authorization (maker/checker) ──────────────────────────────────────

const ApprovalCreateSchema = {
  safeParse(body: unknown) {
    const b = body as Record<string, unknown>;
    if (!b || typeof b !== 'object') return { success: false as const, error: 'Body required' };
    if (!['wallet_send', 'manual_sweep', 'wallet_convert'].includes(b.kind as string)) return { success: false as const, error: 'kind must be wallet_send | manual_sweep | wallet_convert' };
    if (!(num(b.amount) > 0)) return { success: false as const, error: 'amount must be positive' };
    if (typeof b.summary !== 'string' || !b.summary.trim()) return { success: false as const, error: 'summary required' };
    return { success: true as const, data: b };
  },
};

/** Org dual-auth settings (threshold + enabled) — per org owner, KV-backed. */
export interface DualAuthSettings { enabled: boolean; threshold: number }
export async function dualAuthSettingsFor(orgOwnerId: string): Promise<DualAuthSettings> {
  return (await kvGet<DualAuthSettings>(`dual-auth:${orgOwnerId}`)) ?? { enabled: false, threshold: 50_000 };
}

featureRouter.get('/api/approvals/settings', authOf, async (req: Aug, res: Response) => {
  res.json(await dualAuthSettingsFor(req.userId!));
});

featureRouter.patch('/api/approvals/settings', authOf, async (req: Aug, res: Response) => {
  const b = req.body as Record<string, unknown>;
  const cur = await dualAuthSettingsFor(req.userId!);
  const next: DualAuthSettings = {
    enabled: typeof b.enabled === 'boolean' ? b.enabled : cur.enabled,
    threshold: Number.isFinite(num(b.threshold)) && num(b.threshold) > 0 ? num(b.threshold) : cur.threshold,
  };
  await kvSet(`dual-auth:${req.userId!}`, next);
  res.json(next);
});

featureRouter.get('/api/approvals', authOf, async (req: Aug, res: Response) => {
  // Requests I must approve (I am the org owner) + requests I created
  const rows = await prisma.approvalRequest.findMany({
    where: { OR: [{ orgOwnerId: req.userId! }, { requesterId: req.userId! }] },
    orderBy: { createdAt: 'desc' }, take: 100,
  });
  res.json(rows.map(r => ({
    id: r.id, orgOwnerId: r.orgOwnerId, requesterId: r.requesterId,
    requesterName: '', // enriched client-side from the team list
    kind: r.kind as ApprovalRequest['kind'], amount: dec(r.amount), currency: r.currency, summary: r.summary,
    payload: r.payload as Record<string, unknown>, walletId: r.walletId ?? undefined,
    status: r.status as ApprovalRequest['status'], approverId: r.approverId ?? undefined,
    decidedAt: r.decidedAt?.toISOString(), decisionNote: r.decisionNote ?? undefined,
    executedTransactionId: r.executedTransactionId ?? undefined,
    createdAt: r.createdAt.toISOString(),
  } satisfies ApprovalRequest)));
});

featureRouter.post('/api/approvals', authOf, requireFeature('dual_auth_approvals'), async (req: Aug, res: Response) => {
  const parsed = ApprovalCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: (parsed as { error: string }).error });
  const b = parsed.data as Record<string, unknown>;
  const requester = db.users.find(u => u.id === req.userId);
  if (!requester) return res.status(404).json({ error: 'Requester not found' });
  // Separation of duties: if the caller is a team MEMBER (named in someone
  // else's roster), their approval routes UP to that org owner. Org owners
  // stay their own approver; SoD is enforced at decision time (a second
  // human must exist for the checker step to be meaningful).
  const memberOf = teamsFor(requester.id).find(t => t.id !== '' && t.email === requester.email && t.role !== 'owner' && t.ownerId !== requester.id);
  const orgOwnerId = memberOf?.ownerId ?? requester.id;
  const settings = await dualAuthSettingsFor(orgOwnerId);
  const amount = num(b.amount);
  if (settings.enabled && amount < settings.threshold) {
    return res.status(400).json({ error: `Amount below the dual-auth threshold (${settings.threshold.toLocaleString()}). Execute directly.` });
  }
  const r = await prisma.approvalRequest.create({
    data: {
      id: `ap${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
      orgOwnerId, requesterId: requester.id,
      kind: String(b.kind), amount, currency: typeof b.currency === 'string' ? b.currency.toUpperCase().slice(0, 3) : 'USD',
      summary: String(b.summary).slice(0, 300),
      payload: (b.payload as object) ?? {}, walletId: typeof b.walletId === 'string' ? b.walletId : null,
      status: 'pending',
    },
  });
  notifyFn(orgOwnerId, 'team', 'Approval request submitted', `${String(b.summary).slice(0, 80)} — awaiting your approval (dual authorization).`);
  pushSse(orgOwnerId, 'approval', { id: r.id, status: 'pending' });
  res.status(201).json(plain(r));
});

featureRouter.post('/api/approvals/:id/decision', authOf, async (req: Aug, res: Response) => {
  // Org owner (primary approver) or an ACTIVE member of the owner's roster may
  // act as checker — that is what makes maker/checker work with >1 user.
  const r = await prisma.approvalRequest.findFirst({ where: { id: req.params.id, status: 'pending' } });
  if (!r) return res.status(404).json({ error: 'Pending approval not found (you must be the org approver or an active team member)' });
  if (r.orgOwnerId !== req.userId) {
    // Not the owner — check the OWNER's roster for the caller's email among
    // active non-owner members.
    const me = db.users.find(u => u.id === req.userId);
    const ownerRoster = teamsFor(r.orgOwnerId);
    const member = ownerRoster.find(t => me && t.email === me.email && t.status === 'active' && t.role !== 'owner');
    if (!member) return res.status(404).json({ error: 'Pending approval not found (you must be the org approver or an active team member)' });
  }
  // Maker/checker invariant: the requester cannot decide their own request
  // UNLESS no second human exists to act as checker (solo operator). That
  // waiver is written to the hash-chained audit ledger so it can never be
  // silently hidden — every self-approval is a flagged, greppable event.
  if (r.requesterId === req.userId) {
    const hasSecondHuman = teamsFor(req.userId!).some(t => t.ownerId === req.userId && t.role !== 'owner' && t.status === 'active');
    audit(req.userId!, hasSecondHuman ? 'approval.self_approval_denied' : 'approval.self_approved_solo', 'approval_request', r.id);
    if (hasSecondHuman) return res.status(403).json({ error: 'Separation of duties: the requester cannot approve or reject their own request. A second user must decide it.' });
  }
  const b = req.body as { decision?: unknown; note?: unknown };
  const decision = b.decision === 'approve' ? 'approved' : b.decision === 'reject' ? 'rejected' : null;
  if (!decision) return res.status(400).json({ error: 'decision must be "approve" or "reject"' });
  const updated = await prisma.approvalRequest.update({
    where: { id: r.id },
    data: { status: decision, approverId: req.userId!, decidedAt: new Date(), decisionNote: typeof b.note === 'string' ? b.note.slice(0, 300) : null },
  });
  notifyFn(r.requesterId, 'team', `Approval ${decision}`, `${r.summary} was ${decision} by your approver.`);
  pushSse(r.requesterId, 'approval', { id: r.id, status: decision });
  res.json(plain(updated));
});

/**
 * Execute an approved request. The payload is replayed internally against the
 * same handlers the live endpoints use, so maker/checker and direct execution
 * can never diverge.
 */
export interface ExecutableApproval { kind: string; payload: Record<string, unknown>; requesterId: string; id: string }

export async function findExecutableApproval(userId: string, approvalId: string): Promise<ExecutableApproval | null> {
  const r = await prisma.approvalRequest.findFirst({ where: { id: approvalId, requesterId: userId, status: 'approved' } });
  if (!r) return null;
  return { kind: r.kind, payload: r.payload as Record<string, unknown>, requesterId: r.requesterId, id: r.id };
}

export async function markApprovalExecuted(approvalId: string, transactionId: string): Promise<void> {
  await prisma.approvalRequest.update({ where: { id: approvalId }, data: { status: 'executed', executedTransactionId: transactionId } });
}

// ── Beneficiary address book ────────────────────────────────────────────────

const BeneficiarySchema = {
  safeParse(body: unknown) {
    const b = body as Record<string, unknown>;
    if (typeof b?.name !== 'string' || b.name.trim().length < 1) return { success: false as const, error: 'name required' };
    if (typeof b?.identifier !== 'string' || b.identifier.trim().length < 4) return { success: false as const, error: 'identifier required (min 4 chars)' };
    if (typeof b?.currency !== 'string' || b.currency.length !== 3) return { success: false as const, error: 'currency must be a 3-letter code' };
    return { success: true as const, data: b };
  },
};

featureRouter.get('/api/beneficiaries', authOf, async (req: Aug, res: Response) => {
  const rows = await prisma.beneficiary.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map(r => ({
    id: r.id, userId: r.userId, name: r.name, identifier: r.identifier,
    institution: r.institution ?? undefined, currency: r.currency, verified: r.verified,
    createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString(),
  } satisfies Beneficiary)));
});

featureRouter.post('/api/beneficiaries', authOf, requireFeature('beneficiary_directory'), async (req: Aug, res: Response) => {
  const parsed = BeneficiarySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: (parsed as { error: string }).error });
  const b = parsed.data as Record<string, unknown>;
  const count = await prisma.beneficiary.count({ where: { userId: req.userId! } });
  if (count >= 100) return res.status(400).json({ error: 'Maximum of 100 beneficiaries' });
  const r = await prisma.beneficiary.create({
    data: {
      id: `bf${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
      userId: req.userId!, name: String(b.name).slice(0, 120), identifier: String(b.identifier).slice(0, 200),
      institution: typeof b.institution === 'string' ? b.institution.slice(0, 120) : null,
      currency: String(b.currency).toUpperCase(), verified: false,
    },
  });
  res.status(201).json(plain(r));
});

featureRouter.patch('/api/beneficiaries/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const b = req.body as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  if (typeof b.name === 'string') data.name = b.name.slice(0, 120);
  if (typeof b.identifier === 'string') data.identifier = b.identifier.slice(0, 200);
  if (typeof b.institution === 'string') data.institution = b.institution.slice(0, 120);
  if (typeof b.verified === 'boolean') data.verified = b.verified;
  if (b.markUsed) data.lastUsedAt = new Date();
  const r = await prisma.beneficiary.update({ where: { id: existing.id }, data });
  res.json(plain(r));
});

featureRouter.delete('/api/beneficiaries/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.beneficiary.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.beneficiary.delete({ where: { id: existing.id } });
  res.status(204).end();
});

// ── Savings goals (v1) — target + funding progress derived from live balances ─

const GOAL_MAX = 50;

interface PrismaGoalLike {
  id: string; userId: string; name: string; currency: string;
  targetAmount: unknown; targetDate: Date | null; accountId: string | null;
  monthlyPlanned: unknown; note: string | null; archived: boolean;
  createdAt: Date; updatedAt: Date;
}

function goalRow(r: PrismaGoalLike): Goal {
  return {
    id: r.id, userId: r.userId, name: r.name, currency: r.currency,
    targetAmount: Number(r.targetAmount), targetDate: r.targetDate?.toISOString(),
    accountId: r.accountId ?? undefined, monthlyPlanned: Number(r.monthlyPlanned),
    note: r.note ?? undefined, archived: r.archived,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

/** Funding-account balance lookup: `wa:*` (wallet) or bare id (bank account).
 *  wallet ids are keyed `w<userId>-<ccy>` in the store; bank balances in db. */
function fundedFor(goal: Goal): number {
  if (!goal.accountId) return 0;
  const wa = goal.accountId.startsWith('wa:') ? goal.accountId.slice(3) : goal.accountId;
  const wallet = db.wallets.find(w => w.id === wa && w.userId === goal.userId);
  if (wallet) {
    // Pass-through mirror: a wallet "balance" is the user's bank cash in that
    // currency — never a custodial figure.
    return db.bankAccounts
      .filter(a => a.userId === goal.userId && a.currency === wallet.currency)
      .reduce((s, a) => s + a.balance, 0);
  }
  const account = db.bankAccounts.find(a => a.id === wa && a.userId === goal.userId);
  if (account) return account.balance;
  return 0;
}

function withProgress(g: Goal): GoalProgress {
  const funded = fundedFor(g) as number;
  const target = g.targetAmount || 1;
  const progressPct = Math.max(0, Math.min(100, Math.round((funded / target) * 100)));
  const monthsLeft = g.targetDate
    ? Math.max(0, Math.ceil((new Date(g.targetDate).getTime() - Date.now()) / (2_592_000_000)))
    : null;
  const remaining = Math.max(0, g.targetAmount - funded);
  const projected = monthsLeft !== null ? g.monthlyPlanned * monthsLeft : g.monthlyPlanned;
  const onTrack = funded >= g.targetAmount || projected >= remaining;
  return { ...g, funded, progressPct, monthsLeft, onTrack: monthsLeft !== null ? onTrack && g.monthlyPlanned > 0 : onTrack || g.monthlyPlanned > 0 };
}

featureRouter.get('/api/goals', authOf, requireFeature('goals'), async (req: Aug, res: Response) => {
  const includeArchived = req.query.archived === '1';
  const rows = await prisma.goal.findMany({
    where: { userId: req.userId!, ...(includeArchived ? {} : { archived: false }) },
    orderBy: { createdAt: 'desc' },
  });
  res.json(rows.map(r => withProgress(goalRow(r as unknown as PrismaGoalLike))));
});

featureRouter.post('/api/goals', authOf, requireFeature('goals'), async (req: Aug, res: Response) => {
  const body = validate(req, res, GoalCreateSchema); if (!body) return;
  // Archived goals don't consume slots — they're hidden from the list, so
  // counting them would permanently lock a user out of the feature.
  const count = await prisma.goal.count({ where: { userId: req.userId!, archived: false } });
  if (count >= GOAL_MAX) return res.status(400).json({ error: `Maximum of ${GOAL_MAX} goals` });
  const r = await prisma.goal.create({
    data: {
      id: `gl${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
      userId: req.userId!,
      name: body.name.slice(0, 120),
      currency: body.currency.toUpperCase(),
      targetAmount: body.targetAmount,
      targetDate: body.targetDate ? new Date(body.targetDate) : null,
      accountId: body.accountId ?? null,
      monthlyPlanned: body.monthlyPlanned ?? 0,
      note: body.note ?? null,
    },
  });

  res.status(201).json(withProgress(goalRow(r as unknown as PrismaGoalLike)));
});

featureRouter.patch('/api/goals/:id', authOf, requireFeature('goals'), async (req: Aug, res: Response) => {
  const existing = await prisma.goal.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const body = validate(req, res, GoalPatchSchema); if (!body) return;
  const data: Record<string, unknown> = {};
  if (body.name !== undefined) (data as { name?: unknown }).name = body.name.slice(0, 120);
  if (body.targetAmount !== undefined) (data as { targetAmount?: unknown }).targetAmount = body.targetAmount;
  if (body.monthlyPlanned !== undefined) (data as { monthlyPlanned?: unknown }).monthlyPlanned = body.monthlyPlanned;
  if (body.note !== undefined) (data as { note?: unknown }).note = body.note;
  if (body.archived !== undefined) (data as { archived?: unknown }).archived = body.archived;
  if (body.accountId !== undefined) (data as { accountId?: unknown }).accountId = body.accountId;
  if (body.targetDate !== undefined) (data as { targetDate?: unknown }).targetDate = body.targetDate ? new Date(body.targetDate) : null;
  const r = await prisma.goal.update({ where: { id: existing.id }, data });
  res.json(withProgress(goalRow(r as unknown as PrismaGoalLike)));
});

featureRouter.delete('/api/goals/:id', authOf, requireFeature('goals'), async (req: Aug, res: Response) => {
  const existing = await prisma.goal.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.goal.delete({ where: { id: existing.id } });
  res.status(204).end();
});

// ── Web push — subscriptions + platform status (P1 roadmap) ──────────────────

featureRouter.get('/api/push/status', authOf, (_req: Aug, res: Response) => {
  res.json({ configured: webPushConfigured(), publicKey: webPushConfigured() ? publicKey() : null });
});

featureRouter.get('/api/push/subscriptions', authOf, async (req: Aug, res: Response) => {
  const rows = await prisma.pushSubscription.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map(r => ({
    id: r.id, endpoint: r.endpoint, userAgent: r.userAgent ?? undefined, createdAt: r.createdAt.toISOString(),
  })));
});

featureRouter.post('/api/push/subscriptions', authOf, async (req: Aug, res: Response) => {
  if (!webPushConfigured()) return res.status(503).json({ error: 'Web push is not configured on this platform' });
  const body = validate(req, res, PushSubscriptionSchema); if (!body) return;
  // Idempotent per unique endpoint: a re-subscribe (permission re-grant, browser
  // refresh) updates the keys instead of duplicating the row.
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: (body as { endpoint: string }).endpoint } });
  const data = {
    userId: req.userId!,
    endpoint: (body as { endpoint: string }).endpoint,
    p256dh: (body as { keys?: { p256dh?: string; auth?: string } }).keys?.p256dh ?? '',
    auth: (body as { keys?: { p256dh?: string; auth?: string } }).keys?.auth ?? '',
    userAgent: (body as { userAgent?: string }).userAgent ?? null,
  };
  const row = existing
    ? await prisma.pushSubscription.update({ where: { endpoint: existing.endpoint }, data })
    : await prisma.pushSubscription.create({ data: { ...data, id: `ps${Date.now()}${crypto.randomBytes(2).toString('hex')}` } });
  res.status(existing ? 200 : 201).json({ id: row.id, endpoint: row.endpoint });
});

featureRouter.delete('/api/push/subscriptions/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.pushSubscription.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.pushSubscription.delete({ where: { id: existing.id } });
  res.status(204).end();
});

// ── FX quotes — transparent rate + spread disclosure with expiry ────────────

/**
 * Quote-locked FX conversions (industry practice: Stripe FX / Wise Platform).
 * The client fetches a quote, receives a single-use authenticated quote id,
 * and submits that id with the conversion. The rate stays locked for the TTL
 * and the quote is consumed exactly once — replays return the stored result
 * idempotently, and an expired quote is rejected with a fresh-quote hint.
 */
interface LockedQuote extends FxQuote { userId: string }
/** quoteId → locked quote + (once executed) the result transaction id. */
const fxQuoteStore = new Map<string, { quote: LockedQuote; resultTxId?: string }>();
/** Prune expired/consumed quotes lazily — the store is bounded to 500 entries. */
function pruneFxQuotes(): void {
  const now = Date.now();
  for (const [id, entry] of fxQuoteStore) {
    if (new Date(entry.quote.expiresAt).getTime() < now - FX_QUOTE_TTL_MS) fxQuoteStore.delete(id);
  }
  while (fxQuoteStore.size > 500) {
    const oldest = fxQuoteStore.keys().next().value;
    if (oldest === undefined) break;
    fxQuoteStore.delete(oldest);
  }
}

// FX integration status — which provider is wired, how fresh the rates are.
featureRouter.get('/api/fx/status', authOf, (req: Aug, res: Response) => {
  res.json(fxStatus());
});

featureRouter.get('/api/fx/quote', authOf, requireFeature('fx_quotes'), (req: Aug, res: Response) => {
  pruneFxQuotes();
  const from = String(req.query.from ?? '').toUpperCase();
  const to = String(req.query.to ?? '').toUpperCase();
  const amount = num(req.query.amount);
  if (from.length !== 3 || to.length !== 3) return res.status(400).json({ error: 'from/to must be 3-letter currency codes' });
  if (!(amount > 0)) return res.status(400).json({ error: 'amount must be positive' });
  if (from === to) return res.status(400).json({ error: 'from and to currencies must differ' });
  if (usdPerUnit(from) === 1 && from !== 'USD') return res.status(400).json({ error: `Unsupported currency: ${from}` });
  if (usdPerUnit(to) === 1 && to !== 'USD') return res.status(400).json({ error: `Unsupported currency: ${to}` });

  const mid = drift(fxMid(from, to));
  const fx = fxStatus();
  const clientRate = mid * (1 - FX_SPREAD_PCT / 100);
  const id = `fxq_${crypto.randomBytes(8).toString('hex')}`;
  const rateOrigin = fx.provider.mode === 'live'
    ? `live provider rates (${fx.provider.name})`
    : fx.source === 'live' ? 'live reference mid rates' : 'offline reference mid rates (live feed unavailable)';
  const quote: FxQuote = {
    id,
    fromCurrency: from, toCurrency: to,
    midRate: Math.round(mid * 1e6) / 1e6,
    spreadPct: FX_SPREAD_PCT,
    clientRate: Math.round(clientRate * 1e6) / 1e6,
    fromAmount: amount,
    toAmount: Math.round(amount * clientRate * 100) / 100,
    expiresAt: new Date(Date.now() + FX_QUOTE_TTL_MS).toISOString(),
    source: `${rateOrigin.charAt(0).toUpperCase() + rateOrigin.slice(1)} refreshed ${fx.fetchedAt} - disclosed 0.45% retail spread. Quote locks for 5 minutes.`,
  };
  fxQuoteStore.set(id, { quote: { ...quote, userId: req.userId! } });
  res.json(quote);
});

/**
 * Attempt a quote-locked conversion: validates ownership, single-use and TTL,
 * then hands the locked clientRate to a callback that performs the balance
 * mutation. The callback must be idempotent-safe (it is called at most once
 * per quote) and returns the created transaction id on success.
 */
export function consumeFxQuoteEntry(quoteId: string, userId: string): { ok: true; quote: LockedQuote; txId?: string } | { ok: false; error: string; code?: 'expired' | 'consumed' | 'not_found' } {
  const entry = fxQuoteStore.get(quoteId);
  if (!entry || entry.quote.userId !== userId) return { ok: false, error: 'Quote not found — fetch a fresh quote', code: 'not_found' };
  if (entry.resultTxId) return { ok: false, error: 'Quote already consumed', code: 'consumed' };
  if (new Date(entry.quote.expiresAt).getTime() < Date.now()) return { ok: false, error: 'Quote expired — fetch a fresh quote', code: 'expired' };
  return { ok: true, quote: entry.quote };
}

/** Record the outcome of consuming a quote (single-use marker). */
export function markFxQuoteConsumed(quoteId: string, txId: string): void {
  const entry = fxQuoteStore.get(quoteId);
  if (entry) { entry.resultTxId = txId; entry.quote.consumedAt = new Date().toISOString(); }
}

/**
 * Execute an approved dual-auth request by replaying its payload against the
 * same in-memory store the live wallet/sweep endpoints use. Keeping the replay
 * here (instead of duplicating balance math in the decision handler) means
 * maker/checker and direct execution can never diverge.
 */
export async function executeApprovedRequest(approval: ExecutableApproval): Promise<{ ok: true; transactionId: string } | { ok: false; error: string }> {
  const { kind, payload, requesterId } = approval;
  const p = payload as Record<string, unknown>;

  // Funding-source change on a sweep rule — approved patch replays through
  // the same whitelist + validators as PATCH /api/rules/:id. No money moves;
  // amount is unused (0 on the approval row).
  if (kind === 'account_funding_change') {
    const ruleId = String(p.ruleId ?? '');
    const patch = (p.patch && typeof p.patch === 'object' ? p.patch : {}) as Record<string, unknown>;
    const rule = await prisma.sweepRule.findFirst({ where: { id: ruleId, userId: requesterId } });
    if (!rule) return { ok: false, error: 'Sweep rule not found for requester' };
    const data: Record<string, unknown> = {};
    for (const k of SWEEP_RULE_PATCH_FIELDS) if (k in patch) data[k] = patch[k];
    if (!Object.keys(data).length) return { ok: false, error: 'Approval payload carries no applicable fields' };
    const effective = { ...(toPlainJson(rule) as Record<string, unknown>), ...data };
    const err = sweepRuleBandError(effective) ?? sweepRuleTypeError(effective);
    if (err) return { ok: false, error: err };
    await prisma.sweepRule.update({ where: { id: ruleId }, data });
    const mem = db.sweepRules.find(r => r.id === ruleId);
    if (mem) Object.assign(mem, data);
    return { ok: true, transactionId: ruleId };
  }

  const amount = num(p.amount);
  if (!(amount > 0)) return { ok: false, error: 'Invalid amount in approval payload' };

  const wallets = db.wallets as unknown as { id: string; userId: string; currency: string; label: string; balance: number; escrowBalance: number }[];
  const txId = `wt${Date.now()}${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();

  // Manual sweeps are funded from a bank account, not a wallet — their payload
  // carries { accountId, portfolioId, amount } and the approval row's walletId
  // is null. Only resolve the wallet for wallet-funded kinds.
  let wallet: (typeof wallets)[number] | undefined;
  if (kind === 'wallet_send' || kind === 'wallet_convert') {
    const walletId = typeof p.walletId === 'string' ? p.walletId : '';
    wallet = wallets.find(w => w.id === walletId && w.userId === requesterId);
    if (!wallet) return { ok: false, error: 'Wallet not found for requester' };
  }
  // Narrowed defined above for wallet kinds; manual_sweep never touches it.
  const w = wallet!;

  if (kind === 'wallet_send') {
    // Pass-through rail: a send is a payment instruction funded from the
    // requester's bank account in the wallet's currency — the app never
    // holds the funds.
    const funding = (db.bankAccounts as unknown as { id: string; userId: string; currency?: string; balance: number }[])
      .filter(a => a.userId === requesterId && (a.currency || 'USD') === w.currency)
      .map(a => ({ a, avail: availableBalance(a as never) }))
      .sort((x, y) => y.avail - x.avail)[0];
    if (!funding || amount > funding.avail) return { ok: false, error: 'Insufficient available bank balance at execution time' };
    const leg = instructMoneyMovement({
      userId: requesterId, type: 'payment', direction: 'out', amount, currency: w.currency,
      accountId: funding.a.id, refType: 'beneficiary', refLabel: String(p.counterparty ?? 'payment'),
      idempotencyKey: `pay-${txId}`, note: typeof p.memo === 'string' ? p.memo : undefined,
    });
    if (!leg.instruction) return { ok: false, error: leg.error ?? 'Payment instruction refused' };
    settleInstruction(leg.instruction);
    await flushRailWrites();
    // transactionId = the unified-ledger event id (what /api/wallet-transactions lists)
    return { ok: true, transactionId: leg.instruction.ledgerTxId ?? txId };
  }

  if (kind === 'wallet_convert') {
    // Currency conversion happens at the user's own bank under the
    // pass-through model — the app records balances, it never converts.
    return { ok: false, error: 'Currency conversion is executed at your bank — the app only mirrors the resulting balances' };
  }

  if (kind === 'manual_sweep') {
    const portfolios = db.portfolios as unknown as { id: string; status: string; targetApy: number; utilized: number; name: string; custodian?: string }[];
    const portfolio = portfolios.find(x => x.id === p.portfolioId);
    if (!portfolio || portfolio.status !== 'open') return { ok: false, error: 'Portfolio not found or closed at execution time' };
    const accountId = String(p.accountId ?? '');
    const accounts = db.bankAccounts as unknown as { id: string; userId: string; balance: number; currency?: string }[];
    const account = accounts.find(a => a.id === accountId && a.userId === requesterId);
    if (!account) return { ok: false, error: 'Account not found for requester' };
    const interest = Math.round(amount * portfolio.targetApy / 365 * 100) / 100;
    const planId = (await planForUser(requesterId)).id;
    const sweepTxId = `sw${Date.now()}`;
    // Pass-through rail: instruction reserves + settle debits the bank
    // account and writes the sweep_out ledger line — no custodial balance.
    const leg = instructMoneyMovement({
      userId: requesterId, type: 'sweep', direction: 'out', amount,
      currency: account.currency ?? 'USD', accountId,
      refType: 'portfolio', refId: portfolio.id,
      refLabel: portfolio.custodian ? `${portfolio.name} · custodian ${portfolio.custodian}` : portfolio.name,
      idempotencyKey: `sweep-out-approved-${sweepTxId}`, note: 'Approved manual sweep',
    });
    if (!leg.instruction) return { ok: false, error: leg.error ?? 'Insufficient available balance at execution time' };
    const sweepTx = {
      id: sweepTxId, userId: requesterId, accountId, portfolioId: portfolio.id,
      amount, interestAmount: interest, sharePct: sharePctForSweep(amount, planId), status: 'swept_out' as const, sweptOutAt: now,
      hash: sha(`sweep:${amount}:${sweepTxId}`),
    };
    // Persist through the unified layer (MySQL + memory mirror in sync).
    mirrorSweepInsert(sweepTx);
    settleInstruction(leg.instruction);
    portfolio.utilized += amount;
    mirrorPortfolioPatch(portfolio.id, { utilized: portfolio.utilized });
    await flushRailWrites();
    return { ok: true, transactionId: sweepTxId };
  }

  return { ok: false, error: `Unsupported approval kind '${kind}'` };
}

// ── CSV exports — every core table ──────────────────────────────────────────

function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    let s = v == null ? '' : String(v);
    // Formula injection guard: neutralize cells that spreadsheets would
    // interpret as formulas (=, +, -, @, tab, CR) before quoting.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n');
}

featureRouter.get('/api/export/:dataset.csv', authOf, requireFeature('csv_exports'), (req: Aug, res: Response) => {
  const userId = req.userId!;
  const dataset = req.params.dataset;
  let rows: Record<string, unknown>[] = [];
  switch (dataset) {
    case 'wallet-transactions':
      rows = db.walletTransactions.filter(t => t.userId === userId).map(t => ({
        id: t.id, date: t.createdAt, type: t.type, amount: t.amount, currency: t.currency, counterparty: t.counterparty, memo: t.memo ?? '', hash: t.hash,
      }));
      break;
    case 'sweeps':
      rows = db.sweepTransactions.filter(s => s.userId === userId).map(s => ({
        id: s.id, date: s.sweptOutAt, returnedAt: s.returnedAt ?? '', amount: s.amount, interest: s.interestAmount, status: s.status, portfolioId: s.portfolioId, accountId: s.accountId,
      }));
      break;
    case 'audit':
      rows = db.auditLedger.filter(a => a.actorId === userId).map(a => ({
        id: a.id, at: a.createdAt, action: a.action, entity: a.entity, entityId: a.entityId, hash: a.hash, prevHash: a.prevHash,
      }));
      break;
    case 'repo-ledger':
      rows = repoLedgerOf(userId).map(e => ({ id: e.id, at: e.at, type: e.type, providerId: e.providerId, amount: e.amount, currency: e.currency, detail: e.detail ?? '' }));
      break;
    case 'beneficiaries':
      // emitted synchronously below via prisma — handled in the async branch
      break;
    default:
      return res.status(404).json({ error: `Unknown dataset '${dataset}' — available: wallet-transactions, sweeps, audit, repo-ledger` });
  }
  const csv = toCsv(rows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="sweeppro-${dataset}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

featureRouter.get('/api/export/beneficiaries.csv', authOf, requireFeature('csv_exports'), async (req: Aug, res: Response) => {
  const rows = (await prisma.beneficiary.findMany({ where: { userId: req.userId! } })).map(r => ({
    id: r.id, name: r.name, identifier: r.identifier, institution: r.institution ?? '', currency: r.currency, verified: r.verified, createdAt: r.createdAt.toISOString(),
  }));
  const csv = toCsv(rows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sweeppro-beneficiaries.csv"');
  res.send(csv);
});

// ── Repo settlement calendar ────────────────────────────────────────────────

featureRouter.get('/api/repo/settlement-calendar', authOf, async (req: Aug, res: Response) => {
  const userId = req.userId!;
  const today = new Date().toISOString().slice(0, 10);
  const in30 = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  const PROVIDER_NAMES: Record<string, string> = { bny: 'BNY', clearstream: 'Clearstream', dtcc: 'DTCC FICC', cds_ccms: 'TMX CDS CCMS', simulated: 'Simulated Paper Desk' };

  const open = repoTrades.filter(t => t.userId === userId && t.status === 'open');
  const upcoming: RepoSettlementItem[] = open
    .filter(t => t.maturityDate <= in30)
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
    .map(t => ({
      tradeId: t.id, providerId: t.providerId, providerName: PROVIDER_NAMES[t.providerId] ?? t.providerId,
      amount: t.amount, currency: t.currency, ratePct: t.ratePct, maturityDate: t.maturityDate,
      principalReturn: t.amount, interestDue: Math.round(t.interestAmount * 100) / 100,
      daysUntil: Math.max(0, Math.round((new Date(`${t.maturityDate}T00:00:00Z`).getTime() - Date.now()) / 86400_000)),
      status: t.maturityDate <= today ? 'matured' : 'open',
    }));

  const cutoff = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const settled = repoTrades.filter(t => t.userId === userId && (t.status === 'matured' || t.status === 'closed') && t.maturityDate >= cutoff);
  const byDay = new Map<string, { date: string; principalReturned: number; interestCredited: number; trades: number }>();
  for (const t of settled) {
    const e = byDay.get(t.maturityDate) ?? { date: t.maturityDate, principalReturned: 0, interestCredited: 0, trades: 0 };
    e.principalReturned += t.amount; e.interestCredited += Math.round(t.interestAmount * 100) / 100; e.trades += 1;
    byDay.set(t.maturityDate, e);
  }

  const cal: RepoSettlementCalendar = {
    asOf: new Date().toISOString(),
    upcoming,
    settledLast30Days: [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date)),
    totals: {
      upcomingPrincipal: Math.round(upcoming.reduce((a, t) => a + t.principalReturn, 0)),
      upcomingInterest: Math.round(upcoming.reduce((a, t) => a + t.interestDue, 0) * 100) / 100,
      settledPrincipal30d: Math.round(settled.reduce((a, t) => a + t.amount, 0)),
      settledInterest30d: Math.round(settled.reduce((a, t) => a + t.interestAmount, 0) * 100) / 100,
    },
  };
  res.json(cal);
});

// ── Auth: email verification + magic links ──────────────────────────────────

function tokenHash(token: string): string { return crypto.createHash('sha256').update(token).digest('hex'); }

featureRouter.post('/api/auth/email/verify-request', authOf, async (req: Aug, res: Response) => {
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const state = await prisma.userEmailState.upsert({
    where: { userId: user.id }, create: { userId: user.id }, update: {},
  });
  if (state.emailVerified) return res.json({ alreadyVerified: true });
  if (state.lastVerifySentAt && Date.now() - state.lastVerifySentAt.getTime() < 60_000) {
    return res.status(429).json({ error: 'Verification email already sent — check your inbox (retry in a minute).' });
  }
  const raw = crypto.randomBytes(24).toString('base64url');
  await prisma.authToken.create({
    data: { id: `at${Date.now()}${crypto.randomBytes(4).toString('hex')}`, userId: user.id, tokenHash: tokenHash(raw), kind: 'email_verify', expiresAt: new Date(Date.now() + 24 * 3600_000) },
  });
  await prisma.userEmailState.update({ where: { userId: user.id }, data: { lastVerifySentAt: new Date() } });
  const base = process.env.APP_BASE_URL ?? 'http://localhost:5173';
  const url = `${base}/verify-email?token=${raw}`;
  const r = await sendEmail({
    to: user.email,
    subject: `${brandName()} — Verify your email`,
    text: `Welcome to ${brandName()}.\n\nConfirm your email address:\n${url}\n\nThe link expires in 24 hours. If you didn't request this, ignore this email.`,
    html: authEmailHtml('Verify email', url, 'The link expires in 24 hours and can be used once.'),
  });
  if (!r.ok) {
    // Roll the rate-limit stamp back so the user can retry immediately.
    await prisma.userEmailState.update({ where: { userId: user.id }, data: { lastVerifySentAt: new Date(0) } });
    logger.error({ err: r.error }, 'verify-email delivery failed');
    return res.status(502).json({ error: 'Email delivery failed — please retry shortly.' });
  }
  res.json({ sent: true, expiresInSeconds: 24 * 3600 });
});

featureRouter.post('/api/auth/email/verify', async (req: Request, res: Response) => {
  const token = String((req.body as { token?: unknown })?.token ?? '');
  if (!token) return res.status(400).json({ error: 'token required' });
  const row = await prisma.authToken.findUnique({ where: { tokenHash: tokenHash(token) } });
  if (!row || row.kind !== 'email_verify' || row.usedAt || row.expiresAt < new Date()) {
    return res.status(400).json({ error: 'Invalid or expired verification link' });
  }
  await prisma.$transaction([
    prisma.authToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
    prisma.userEmailState.upsert({ where: { userId: row.userId }, create: { userId: row.userId, emailVerified: true }, update: { emailVerified: true } }),
  ]);
  res.json({ verified: true });
});

featureRouter.get('/api/auth/email/status', authOf, async (req: Aug, res: Response) => {
  const state = await prisma.userEmailState.findUnique({ where: { userId: req.userId! } });
  res.json({ emailVerified: state?.emailVerified ?? false, magicLinkEnabled: state?.magicLinkEnabled ?? false });
});

featureRouter.patch('/api/auth/magic-link', authOf, async (req: Aug, res: Response) => {
  const enabled = Boolean((req.body as { enabled?: unknown })?.enabled);
  await prisma.userEmailState.upsert({
    where: { userId: req.userId! },
    create: { userId: req.userId!, magicLinkEnabled: enabled },
    update: { magicLinkEnabled: enabled },
  });
  res.json({ magicLinkEnabled: enabled });
});

featureRouter.post('/api/auth/magic-link/request', async (req: Request, res: Response) => {
  // Unauthenticated endpoint that sends email to any address: budget it per IP
  // (a mail cannon) and per target address (an inbox flood).
  const ip = String(req.ip ?? 'unknown');
  if (!allowEmailSend(`magic:ip:${ip}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many sign-in link requests — try again later' });
  }
  const email = String((req.body as { email?: unknown })?.email ?? '').toLowerCase().trim();
  // Same silent 200 as an unknown account: never disclose whether the address exists.
  if (email && !allowEmailSend(`magic:to:${email}`, 1, 60_000)) return res.json({ sent: true });
  const user = db.users.find(u => u.email.toLowerCase() === email);
  // Always return 200 — never disclose whether the account exists
  if (user) {
    const state = await prisma.userEmailState.findUnique({ where: { userId: user.id } });
    if (state?.magicLinkEnabled) {
      const raw = crypto.randomBytes(24).toString('base64url');
      await prisma.authToken.create({
        data: { id: `at${Date.now()}${crypto.randomBytes(4).toString('hex')}`, userId: user.id, tokenHash: tokenHash(raw), kind: 'magic_link', expiresAt: new Date(Date.now() + 15 * 60_000) },
      });
      const base = process.env.APP_BASE_URL ?? 'http://localhost:5173';
      const url = `${base}/magic-login?token=${raw}`;
      // Auth-critical: the user is locked out if this fails, so surface errors
      // in logs (response stays 200 — never disclose account existence).
      const r = await sendEmail({
        to: user.email,
        subject: `${brandName()} — Your sign-in link`,
        text: `Sign in with one click:\n${url}\n\nThe link expires in 15 minutes and can be used once.`,
        html: authEmailHtml(`Sign in to ${brandName()}`, url, 'The link expires in 15 minutes and can be used once.'),
      });
      if (!r.ok) logger.error({ err: r.error }, 'magic-link delivery failed');
    }
  }
  res.json({ sent: true });
});

/** Magic-link login: consumes the token and issues a normal session. */
export async function consumeMagicLinkToken(token: string): Promise<{ userId: string } | null> {
  const row = await prisma.authToken.findUnique({ where: { tokenHash: tokenHash(token) } });
  if (!row || row.kind !== 'magic_link' || row.usedAt || row.expiresAt < new Date()) return null;
  await prisma.authToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
  return { userId: row.userId };
}

/**
 * Consume a magic-link or email-verification token over HTTP. index.ts mounts
 * this with its own auth/session helpers, so the route stays here (shared
 * token hashing + Prisma access) while session issuing stays with the owner of
 * JWT_SECRET. Returns { userId } on success; the caller issues the session.
 */
featureRouter.post('/api/auth/token/consume', async (req: Request, res: Response) => {
  const token = String((req.body as { token?: unknown })?.token ?? '');
  const kind = String((req.body as { kind?: unknown })?.kind ?? 'magic_link');
  if (!token) return res.status(400).json({ error: 'token required' });
  if (!['magic_link', 'email_verify'].includes(kind)) return res.status(400).json({ error: 'Unknown token kind' });
  const row = await prisma.authToken.findUnique({ where: { tokenHash: tokenHash(token) } });
  if (!row || row.kind !== kind || row.usedAt || row.expiresAt < new Date()) {
    return res.status(400).json({ error: 'Invalid or expired link — request a new one' });
  }
  if (kind === 'email_verify') {
    await prisma.$transaction([
      prisma.authToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
      prisma.userEmailState.upsert({
        where: { userId: row.userId }, create: { userId: row.userId, emailVerified: true }, update: { emailVerified: true },
      }),
    ]);
    return res.json({ verified: true, userId: row.userId });
  }
  // magic_link: single-use consume; index.ts then issues the session
  const consumed = await consumeMagicLinkToken(token);
  if (!consumed) return res.status(400).json({ error: 'Invalid or expired link — request a new one' });
  res.json({ login: true, userId: consumed.userId });
});

// ── Billing: Stripe when configured, demo mode otherwise ────────────────────

const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY ?? '';
// Keys are the platform plan ids (core | professional | enterprise). The
// legacy starter/growth aliases are honoured so existing deployments keep
// working without renaming their Stripe dashboard prices.
const STRIPE_PRICE: Record<string, string | undefined> = {
  core: process.env.STRIPE_PRICE_CORE ?? process.env.STRIPE_PRICE_STARTER,
  professional: process.env.STRIPE_PRICE_PROFESSIONAL ?? process.env.STRIPE_PRICE_GROWTH,
  enterprise: process.env.STRIPE_PRICE_ENTERPRISE,
};
export function stripeConfigured(): boolean { return STRIPE_SECRET.startsWith('sk_'); }

featureRouter.get('/api/billing/payment-method', authOf, async (req: Aug, res: Response) => {
  const row = await prisma.billingCustomer.findUnique({ where: { userId: req.userId! } });
  res.json({
    configured: stripeConfigured(),
    demoMode: !stripeConfigured(),
    hasPaymentMethod: Boolean(row?.paymentMethodBrand),
    brand: row?.paymentMethodBrand ?? null, last4: row?.paymentMethodLast4 ?? null,
  });
});

featureRouter.post('/api/billing/checkout', authOf, async (req: Aug, res: Response) => {
  const plan = String((req.body as { plan?: unknown })?.plan ?? '');
  if (!PLANS.some(p => p.id === plan)) return res.status(400).json({ error: 'Unknown plan' });
  if (!stripeConfigured()) {
    // Demo mode — plan flips without payment, clearly disclosed. Only THIS
    // user's entitlement changes; the platform default is left alone.
    await setPlanForUser(req.userId!, plan);
    return res.json({ mode: 'demo', plan, message: 'Stripe is not configured — plan changed in demo mode.' });
  }
  // Live Stripe mode: create a Checkout Session over the REST API (no SDK dep)
  const price = STRIPE_PRICE[plan];
  if (!price) return res.status(500).json({ error: `Stripe price for plan '${plan}' is not configured (STRIPE_PRICE_${plan.toUpperCase()})` });
  const customer = await prisma.billingCustomer.upsert({
    where: { userId: req.userId! }, create: { userId: req.userId! }, update: {},
  });
  const origin = process.env.APP_BASE_URL ?? 'http://localhost:5173';
  const params = new URLSearchParams({
    mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1',
    success_url: `${origin}/app/billing?checkout=success`, cancel_url: `${origin}/app/billing?checkout=cancelled`,
    client_reference_id: req.userId!,
    // The webhook grants the plan from metadata — without this every
    // checkout would fall through to the 'professional' default.
    'metadata[plan]': plan,
    'subscription_data[metadata][plan]': plan,
    'subscription_data[metadata][sweeppro_user_id]': req.userId!,
  });
  if (customer.stripeCustomerId) params.set('customer', customer.stripeCustomerId);
  else params.set('customer_email', req.userEmail ?? '');
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${STRIPE_SECRET}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const session = await r.json() as { id?: string; url?: string; error?: { message?: string } };
  if (!r.ok || !session.url) return res.status(502).json({ error: session.error?.message ?? 'Stripe checkout failed' });
  res.json({ mode: 'stripe', checkoutUrl: session.url });
});

/**
 * Stripe webhook — registered in index.ts (NOT on featureRouter) so it can run
 * BEFORE the global express.json() parser with express.raw(): Stripe's
 * t=..,v1=.. signature covers the exact bytes of the request body, so the
 * handler must verify against the raw Buffer, not a re-parsed object.
 */
// Replay protection state (module-level — must outlive individual requests).
// Signature verification authenticates Stripe, but doesn't stop double-apply:
// Stripe retries deliveries, and a replayed checkout.session.completed would
// re-run the plan grant. Bounded set of recently-processed event ids.
const processedStripeEvents = new Set<string>();

export async function stripeWebhookHandler(req: Request, res: Response): Promise<void> {
  const secret = process.env.STRIPE_WEBHOOK_SECRET ?? '';
  const signature = req.headers['stripe-signature'] as string | undefined;
  // Prefer the raw bytes stashed by the global JSON parser's verify callback;
  // fall back to req.body for direct mounting (e.g. tests).
  const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? (req.body as Buffer);
  if (!secret || !signature) { res.status(400).json({ error: 'Webhook not configured' }); return; }
  // Verify Stripe's t=..,v1=.. scheme manually (HMAC-SHA256 of `${t}.${payload}`)
  const parts = Object.fromEntries(signature.split(',').map(p => p.split('='))) as Record<string, string>;
  if (!parts.t || !parts.v1) { res.status(400).json({ error: 'Malformed signature' }); return; }
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw.toString('utf8')}`).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(parts.v1);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { res.status(400).json({ error: 'Invalid signature' }); return; }

  const event = JSON.parse(raw.toString('utf8')) as { id?: string; type: string; data: { object: Record<string, unknown> } };
  // Dedup on Stripe's event id (present on every delivery).
  if (event.id) {
    if (processedStripeEvents.has(event.id)) { res.json({ received: true, deduped: true }); return; }
    processedStripeEvents.add(event.id);
    // Bound memory: kidneys the oldest after 5k events by clearing (Stripe
    // replays are rare and recent — a full clear is safe: worst case the
    // repeated grant is idempotent at the upsert level).
    if (processedStripeEvents.size > 5_000) processedStripeEvents.clear();
  }
  if (event.type === 'checkout.session.completed') {
    const obj = event.data.object as { client_reference_id?: unknown; customer?: unknown; metadata?: Record<string, unknown> };
    const userId = String(obj.client_reference_id ?? '');
    const customer = String(obj.customer ?? '');
    if (userId) {
      await prisma.billingCustomer.upsert({
        where: { userId }, create: { userId, stripeCustomerId: customer, demoMode: false }, update: { stripeCustomerId: customer, demoMode: false },
      });
      const plan = String(obj.metadata?.plan ?? '');
      if (PLANS.some(p => p.id === plan)) {
        await setPlanForUser(userId, plan);
        notifyFn(userId, 'billing', 'Subscription active', `Your ${plan} plan is now active. Invoice available in Billing.`);
      } else {
        notifyFn(userId, 'billing', 'Subscription active', 'Your subscription is now active. Invoice available in Billing.');
      }
    }
  } else if (event.type === 'customer.subscription.deleted' || event.type === 'customer.subscription.paused') {
    // Subscription ended — drop the account back to the entry plan.
    const sub = event.data.object as { metadata?: Record<string, unknown> };
    const userId = String(sub.metadata?.sweeppro_user_id ?? '');
    if (userId) {
      await setPlanForUser(userId, 'core');
      notifyFn(userId, 'billing', 'Subscription ended', 'Your subscription has ended — your account is now on the Core plan.');
    }
  }
  res.json({ received: true });
}

// ── Sandbox keys (sk_test_) ─────────────────────────────────────────────────

featureRouter.get('/api/sandbox-keys', authOf, async (req: Aug, res: Response) => {
  const rows = await prisma.sandboxKey.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map(({ keyHash: _h, ...r }) => ({ ...r, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() })));
});

featureRouter.post('/api/sandbox-keys', authOf, requireFeature('sandbox_keys'), async (req: Aug, res: Response) => {
  const name = String((req.body as { name?: unknown })?.name ?? 'Sandbox key').slice(0, 120);
  const count = await prisma.sandboxKey.count({ where: { userId: req.userId! } });
  if (count >= 5) return res.status(400).json({ error: 'Maximum of 5 sandbox keys per user' });
  const rand = crypto.randomBytes(16).toString('hex');
  const rawKey = `sk_test_${rand}`;
  const r = await prisma.sandboxKey.create({
    data: { id: `sb${Date.now()}`, userId: req.userId!, name, maskedKey: `sk_test_••••••••${rand.slice(-4)}`, keyHash: tokenHash(rawKey) },
  });
  res.status(201).json({ id: r.id, name: r.name, maskedKey: r.maskedKey, createdAt: r.createdAt.toISOString(), rawKey });
});

featureRouter.delete('/api/sandbox-keys/:id', authOf, async (req: Aug, res: Response) => {
  const existing = await prisma.sandboxKey.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.sandboxKey.delete({ where: { id: existing.id } });
  res.status(204).end();
});

/**
 * Hash lookup used by the API-key auth branch in index.ts: lets keys created
 * via POST /api/sandbox-keys (persisted in Prisma) authenticate API requests.
 * Returns the owning user, or null when the hash matches nothing.
 */
export async function sandboxKeyByHash(tokenHash: string): Promise<{ id: string; userId: string } | null> {
  try {
    const row = await prisma.sandboxKey.findUnique({ where: { keyHash: tokenHash }, select: { id: true, userId: true, lastUsedAt: true } });
    if (!row) return null;
    // Fire-and-forget last-used stamp (throttled to once per hour per key)
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 3_600_000) {
      prisma.sandboxKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return { id: row.id, userId: row.userId };
  } catch {
    return null;
  }
}

// ── API changelog ───────────────────────────────────────────────────────────

export const API_CHANGELOG: { version: string; date: string; title: string; changes: { type: 'added' | 'changed' | 'deprecated' | 'removed' | 'fixed'; text: string }[] }[] = [
  {
    version: '2026-11.13', date: '2026-12-04', title: 'Admin-configurable sweep size range on pricing cards',
    changes: [
      { type: 'added', text: 'GET /api/public/pricing now returns sweepRange { min, max } per plan (max null = uncapped) — the sweep size window advertised on each landing-page pricing card.' },
      { type: 'added', text: 'PATCH /api/admin/global-settings accepts pricing.sweepRange (platform default) and plans[].sweepRange (per-plan override; null clears back to inherit). Sanitized on save: min ≥ 0, max clamped ≥ min, blank max = no cap.' },
      { type: 'changed', text: 'PricingPlanConfig/PricingSettings gain optional sweepRange — resolution order: plan range → platform pricing.sweepRange → derived from the lowest share-band threshold with no ceiling.' },
    ],
  },
  {
    version: '2026-11.12', date: '2026-12-03', title: 'Multi-currency wallets + local-currency repo investing',
    changes: [
      { type: 'added', text: 'POST /api/wallets — open a wallet in any ISO 4217 currency ({ currency, label? }); idempotent per (user, currency). The shared package now exports the full CURRENCIES list (code + name) used by wallet creation and the FX convert picker.' },
      { type: 'fixed', text: 'Repo funding is now per-currency: order placement and position capacity check idle cash in the portfolio\'s own currency (bank accounts + wallets of that currency) instead of hardcoded USD — EUR (Clearstream) and CAD (CDS·CCMS) venues now fund from local-currency balances. Venue capacity checks are likewise scoped per currency.' },
    ],
  },
  {
    version: '2026-11.11', date: '2026-12-03', title: 'Per-plan interest-share bands + public pricing projection',
    changes: [
      { type: 'added', text: 'GET /api/public/pricing — unauthenticated plan names + resolved share bands per plan, feeding the landing-page pricing cards. Admin → Global Settings → Pricing now carries a band table inside each plan card; resolution order is plan bands → platform pricing.shareTiers → published defaults (empty plan table inherits).' },
      { type: 'changed', text: 'Sweep share resolution is now plan-aware end-to-end: nightly engine, manual sweeps, approval-executed sweeps, /api/billing, settlements (daily/range/csv — now async), executive reports, and the admin revenue dashboard all resolve the band table for the sweeping user\'s plan. Locked sharePct semantics unchanged — band edits still apply to new sweeps only.' },
      { type: 'changed', text: 'PATCH /api/admin/global-settings sanitizes plans[].shareTiers with the same rules as the platform table (0–100%, sorted, max 10).' },
    ],
  },
  {
    version: '2026-11.10', date: '2026-12-03', title: 'Admin-configurable pricing — plan names, sweep bands, interest shares',
    changes: [
      { type: 'added', text: 'Global Settings → Pricing now edits the revenue model itself: sweep share bands (min swept amount → % of interest) are admin-configurable rows, sanitized and sorted on save into globalSettings.pricing.shareTiers. Every placement and fee reader resolves through the live bands; band edits apply to new sweeps only — in-flight sweeps keep their locked sharePct. Plan names now propagate to live billing on save (previously only features/feePct did).' },
      { type: 'changed', text: 'GET /api/admin/global-settings pricing section carries shareTiers?: { minAmount, sharePct }[]; PATCH /api/admin/global-settings accepts and sanitizes it (clamped 0–100%, sorted ascending, max 10 bands). Absent → published defaults (50%/40%/30% on $100k/$1M/$10M+).' },
    ],
  },
  {
    version: '2026-11.9', date: '2026-12-03', title: 'Revenue-share pricing — SweepPro takes a tiered share of sweep interest',
    changes: [
      { type: 'changed', text: 'Sweep pricing moved from fee-per-transaction to share-of-interest: SweepPro earns 50% of interest on $100k–$999k sweeps, 40% on $1M–$10M, and 30% on $10M+. The share % is locked onto each sweep at placement (SweepTransaction.sharePct) and applied only to interest actually credited at settlement — principal is never charged, and a sweep earning no interest costs nothing. Sweep-rule placements into repo venues carry the same locked share through the order → trade → rollover chain; manual repo orders bear no share.' },
      { type: 'changed', text: 'GET /api/billing now returns the interest statement: feesThisMonth/interestThisMonth/keptThisMonth/blendedSharePct plus recentFees rows shaped { volume, interest, sharePct, fee, net }. Plan feePct is deprecated — plans now gate feature access only and no longer change pricing.' },
      { type: 'changed', text: 'Daily settlement reports and executive/PDF reports charge fees on the interest line (sweep_interest, repo_interest, rolled repo settlements) instead of swept principal; report fee figures are the share of settled interest with a blended-share disclosure.' },
      { type: 'deprecated', text: 'Plan.feePct, PricingSettings.largeVolumeThreshold/largeVolumeFeePct and CONFIG.platform.reportPlanFeeFallbackPct are retained for API compatibility but no longer drive billing math.' },
    ],
  },
  {
    version: '2026-11.8', date: '2026-12-02', title: 'API docs reorganized by service + system-settings endpoints undocumented',
    changes: [
      { type: 'changed', text: 'The OpenAPI document is reorganized into service-domain tag groups (Platform, Auth, Accounts, Rules, Transactions, Portfolios, Wallets, Payments, FX, Repo, Reports, Analytics, Integrations, Webhooks, Developers, …) with a rebuilt tag index; admin operations are tagged domain-first with Admin secondary.' },
      { type: 'removed', text: 'System-settings endpoints are no longer documented in either spec — they are managed through the admin UI, not the API: GET/PATCH /api/admin/settings, GET/PATCH /api/admin/global-settings (+ /test/email|sms probes), GET/PATCH /api/admin/config, PATCH /api/admin/config/flags/{id}, PUT/DELETE /api/admin/integrations/{provider}/config and POST /api/admin/integrations/{provider}/test. The routes themselves are unchanged; they are now listed in the spec-contract ALLOWED_UNDOCUMENTED registry with reasons.' },
    ],
  },
  {
    version: '2026-11.7', date: '2026-12-02', title: 'Rate-limit coverage for cost/abuse surfaces + UI dialog alignment',
    changes: [
      { type: 'changed', text: 'Per-user rate limits added to previously unguarded cost/abuse surfaces: POST /api/chat (AI concierge, 20/min), /api/chat/threads/:id/messages (60/min — each message notifies the other participant), /api/ai/scenario (20/min), /api/onboarding/prescreen|submit|bank-verification (KYC provider calls), /api/integrations/slack/send + /api/integrations/teams/send (outbound notify), /api/webhooks/:id/ping + /redeliver/:deliveryId (outbound fetch amplification), and /api/repo/orders (20/min money rail). Global per-IP and per-key buckets still apply on top.' },
      { type: 'fixed', text: 'Web app: native window.confirm/window.alert replaced with the design-system ConfirmDialog (Dev Portal key revoke + webhook delete, admin Integrations credential clear) and an inline error banner on Repo Trading (rollover toggle + CSV export failures). New shared ConfirmDialog + .btn-danger styles.' },
    ],
  },
  {
    version: '2026-11.6', date: '2026-12-02', title: 'Test-key lockdown hardening + TOTP secrets encrypted at rest',
    changes: [
      { type: 'changed', text: '`sk_test_` keys now run on a fail-closed mutation allowlist (was: money-path denylist). Reads are unrestricted; writes are limited to non-money config surfaces. Newly blocked for test keys: the entire approvals workflow (create/decision/bulk/**execute** — execute replays approved wallet sends, converts and manual sweeps), credential provisioning (POST /api/apikeys could mint unrestricted `sk_live_` keys; POST /api/oauth/clients), POST /api/wallets/import (writes `receive` ledger rows), POST /api/bank-statements (`applyBalance` rebases the balance the nightly sweep engine funds from), POST /api/bny/fx/quote, and every money rail already covered. Manager keys keep the (now complete) money denylist.' },
      { type: 'fixed', text: 'TOTP secrets are encrypted at rest with the shared AES-256-GCM key ring (User.totpSecretEnc). The legacy plaintext column is a read-only fallback: existing rows are re-encrypted and cleared at startup; new enrollments never touch plaintext. Disable clears both columns.' },
      { type: 'fixed', text: 'Chat attachments now pass content sniffing in addition to the extension blocklist: data-URL MIME types (text/html, image/svg+xml, javascript), HTML/SVG/script markup signatures, PHP tags, and MZ/ELF/shebang magic bytes are rejected regardless of filename — a renamed payload can no longer ride through as "safe.png".' },
    ],
  },
  {
    version: '2026-11.5', date: '2026-12-01', title: 'BNY Mellon bank connections (Global Payments & Trade)',
    changes: [
      { type: 'added', text: 'BNY Mellon is now a Bank Links provider: GET /api/linkable-accounts/bny returns the caller\'s linkable custody accounts — live balances from the Global Payments & Trade current-balances API when the OAuth2 client is configured (Admin → Integrations → BNY Mellon, or BNY_CLIENT_ID/BNY_CLIENT_SECRET), deterministic simulated fixtures otherwise. Linking rides the standard /api/accounts/link dedupe + server-side credential store; live-mode rows pull authoritative balances through the sync engine (GET includes the new `bny` flag on /api/bank-providers/status).' },
    ],
  },
  {
    version: '2026-11.4', date: '2026-12-01', title: 'Repo venues as sweep-rule allocation targets',
    changes: [
      { type: 'added', text: 'Sweep-rule allocations can now target repo portfolios: the "Portfolio allocation" picker in Create/Edit sweep rule lists every open fund portfolio AND the user\'s repo venues (live quote rate, provider, currency, term). A repo allocation deploys nightly as a repo `sweep_in` order through the same venue pipeline as manual repo orders — order minimums, venue maxAmount headroom (net of open trades and pending orders), currency match, and the plan\'s `repo_trading` feature gate all apply. Placement is async; rejected/failed orders simply don\'t count as placed and the self-healing pass reroutes the remainder to other allocations. Repo deployments book `repo_out` money events on settlement — no double-counted `sweep_out`.' },
      { type: 'changed', text: '`SweepRule.portfolioId` / `allocations[].portfolioId` are now soft references (DB foreign key dropped): they may name a fund portfolio or a repo venue id. Engine behavior for fund portfolios is unchanged.' },
    ],
  },
  {
    version: '2026-11.3', date: '2026-12-01', title: 'Security hardening — wallet mint fix, transfer ownership, webhook SSRF guard',
    changes: [
      { type: 'fixed', text: 'Wallet operations no longer accept `receive`: POST /api/wallets/:id/operations previously credited arbitrary balances with no funding source. Inbound funds now arrive only through deposits, partner settlements (MyStocks/BNY), or recorded ledger events — the Wallets page Receive button is removed.' },
      { type: 'fixed', text: 'BNY transfer ownership enforced: GET /api/bny/transfers/:id and POST /api/bny/transfers/:id/cancel now verify the caller owns the transfer (persisted owner map, 404 — not 403 — for foreign ids so existence is never confirmed).' },
      { type: 'fixed', text: 'Webhook SSRF guard: POST /api/webhooks and POST /api/admin/webhooks reject internal/unsafe URLs at registration, and every delivery attempt (send, ping, redeliver) now routes through the SSRF guard — loopback, RFC1918, link-local and cloud-metadata targets are unreachable in production. Non-production keeps a private-host escape hatch so dev/test receivers work.' },
      { type: 'fixed', text: 'Password reset hardened: POST /api/auth/reset is rate-limited (5/10min/IP) and now revokes all existing sessions on success — a stolen JWT no longer survives a password reset.' },
      { type: 'fixed', text: 'GET /api/users/directory is rate-limited per user (30/min) — the PII directory can no longer be scraped wholesale by one account.' },
      { type: 'fixed', text: 'Chat attachments: .html/.htm/.svg added to the blocked file types; WEBHOOK_SECRET no longer falls back to a hardcoded public value (random per-boot secret + warning when unset); RegisterSchema no longer accepts a dead `role` field.' },
    ],
  },
  {
    version: '2026-11.2', date: '2026-11-30', title: 'Passkeys, backup codes, and passwordless sign-in',
    changes: [
      { type: 'added', text: 'Passkeys (WebAuthn): POST /api/auth/passkey/register/options + /register/verify enroll a platform or roaming authenticator (Face ID, Touch ID, Windows Hello, security keys); POST /api/auth/passkey/login/options + /login/verify sign in with it — user verification required, signature + sign-count verified, single-use 5-minute challenges, per-IP rate limits, uniform no-enumeration responses. GET /api/auth/passkeys lists credentials; DELETE /api/auth/passkeys/{id} removes one. A successful passkey login satisfies MFA on its own (no TOTP step).' },
      { type: 'added', text: 'TOTP backup codes: POST /api/auth/2fa/backup-codes generates 10 one-time XXXX-XXXX codes (sha256-stored, shown once). POST /api/auth/2fa/verify now accepts a backup code in place of the 6-digit TOTP code; each code is consumed on first use.' },
      { type: 'added', text: 'Magic-link sign-in on the login page: POST /api/auth/magic-link/request emails a single-use 15-minute link (silent-200 anti-enumeration); POST /api/auth/magic-login exchanges it for a session.' },
      { type: 'changed', text: 'Auth pages restyled: shared AuthLayout now drives a roomier type scale (15px inputs, 11px tracked labels, larger buttons) and VerifyEmail/MagicLogin consume-pages were moved onto the same shell — every authentication screen shares one design.' },
      { type: 'added', text: 'Admin portal developer surface: /admin/developer reuses the API Keys & Webhooks portal (userId-scoped keys/webhooks/usage) — keys minted by admins authenticate with role admin.' },
    ],
  },
  {
    version: '2026-11.1', date: '2026-11-29', title: 'Wallet ledger completeness + developer-docs hardening',
    changes: [
      { type: 'added', text: 'POST /api/wallets/:id/operations now supports deposit and withdraw with bankAccountId — move funds between a linked bank account and a wallet. Same-currency enforced, the account\'s singleTransferLimit applies, balances update atomically, and KYC-restricted users count withdrawals toward their daily/monthly caps.' },
      { type: 'added', text: 'Unified money ledger: every money movement is recorded in GET /api/wallet-transactions — sweep deployments/returns (sweep_out, sweep_in, income_in) and repo trades (repo_out, repo_in, income_in) appear alongside wallet ops. These are ledger events only; wallet balances are never mutated by them.' },
      { type: 'changed', text: 'Wallet isolation: GET /api/wallets is strictly self-scoped for every role — liquidity managers and admins see only their own wallets. The cross-user wallet overview endpoints were removed.' },
      { type: 'added', text: 'GET /api/admin/audit/events — paginated audit event feed with derived category/status for the admin Audit Trail (admin-only, not in the public reference).' },
      { type: 'changed', text: 'GET /api/admin/ai-admin/status now reports serviceRunning/adminEnabled alongside enabled; the AI administrator toggles at runtime via globalSettings.aiAdmin.enabled (persisted, checked every tick — no restart needed).' },
      { type: 'changed', text: 'Developer docs hardened: the public OpenAPI reference (/api/openapi.json, rendered at /docs) is now a curated integration surface — user endpoints plus the liquidity-manager API-key surface. Withheld from public view: every /api/admin operation, user-directory PII enumeration, partner/inbound webhooks, wallet bulk import, KYC onboarding drafts, account password/2FA/session settings, and interactive 2FA enrollment. They remain documented in the admin-only internal reference (/admin-docs).' },
      { type: 'added', text: 'Public reference completed: previously undocumented core endpoints are now specified — GET /api/wallets, GET /api/wallet-transactions, GET /api/sweeps, GET /api/cash-position, alert-rule CRUD, approvals queue/settings/decision/execute, beneficiary list/create, GET /api/features, GET /api/changelog, GET /api/audit(+export), GET /api/billing(+plan change), GET /api/developer/usage, GET /api/monitor, GET /api/ai/suggestions, CSV dataset export, POST /api/rules/preview, GET /api/repo/settlement-calendar, report history/delivery, integration connect/disconnect, POST /api/auth/magic-login, and the full liquidity-manager surface (clients, pools, rates, risk, vesting, alloc-rules, stress, maturity, market-rates, repo risk).' },
      { type: 'fixed', text: 'Spec accuracy: POST /api/sweeps was documented but the real route is POST /api/sweeps/manual — the operation moved to the correct path and GET /api/sweeps (paginated list) is now documented.' },
    ],
  },
  {
    version: '2026-10.3', date: '2026-10-10', title: 'Phase 6 — enterprise SSO (SAML/OIDC) and SCIM 2.0 provisioning',
    changes: [
      { type: 'added', text: 'Enterprise SSO: per-organization SAML 2.0 and OIDC connections (PUT /api/admin/sso/:organization). Public flows: GET /sso/:org starts the browser sign-in (SAML POST binding auto-form or OIDC redirect), POST /sso/acs/:organization consumes SAML assertions (RelayState CSRF, Condition validation, certificate-verified signatures when configured), GET /sso/callback/:organization completes the OIDC authorization-code exchange, SP metadata at /sso/metadata/:org. First sign-in JIT-provisions an active user (no password — SSO is the credential); domain restrictions, fixed/claim role mapping, and suspended-account rejection all enforced.' },
      { type: 'added', text: 'SCIM 2.0 (RFC 7644) provisioning: per-organization bearer connections (PUT /api/admin/scim/:organization issues a scim_ token shown once). /scim/v2/Users supports list (filter, startIndex, count), create (409 on idempotent re-provision), read (by id or userName), full replace (PUT, userName immutable), RFC 7644 PATCH Operations (active/displayName), and DELETE deprovision (account suspended). Provisioned users carry production mirrors into MySQL when a database is configured.' },
      { type: 'added', text: 'GET /api/admin/enterprise/status summarizes both: SSO connections by protocol with last-login timestamp, SCIM connections with provision/deprovision counters.' },
    ],
  },
  {
    version: '2026-10.2', date: '2026-10-10', title: 'Parity completion — repo auto-rollover, collateral ranking, key scope registry, FX provider layer, 13-week cash-flow report',
    changes: [
      { type: 'added', text: 'Repo auto-rollover: PATCH /api/repo/trades/:id/rollover flips the policy on an open trade; at settlement the daily job opens a follow-on trade with principal + interest re-priced at the live reference rate (chain tracked via rolloverCount / rolledIntoTradeId fields; falls back to returning funds if the venue is unavailable).' },
      { type: 'added', text: 'Collateral-type ranking: /api/repo/portfolios responses now carry basketsRanked — each basket scored sovereign → sub-sovereign → agency/covered → general collateral → corporate, sorted best-first.' },
      { type: 'added', text: 'Restricted-key sub-scopes: canonical 10-scope registry (GET /api/scopes) enforced at API-key creation and OAuth client registration — unknown scopes now 400 with the valid list.' },
      { type: 'added', text: 'FX provider layer: when FX_RATES_PROVIDER_HOST_KEY is set, rate refresh routes through ExchangeRate.host (executive provider); otherwise the reference-mid engine stays the fallback. GET /api/fx/status reports provider, freshness and currency count; /api/fx/quote discloses which source priced it.' },
      { type: 'added', text: 'GET /api/reports/cashflow-13w: vectorized 13-week cash-flow (ISO-week buckets, per-account beginning/inflow/outflow/ending), USD-only totals with non-USD accounts flagged, JSON or ?format=csv account×week matrix with a TOTAL row.' },
      { type: 'fixed', text: 'Money arithmetic hardening in the new report path: Prisma Decimal values serialized as strings are coerced to numbers before any aggregation (string concatenation produced scientific-notation garbage on first exposure).' },
    ],
  },
  {
    version: '2026-10.1', date: '2026-10-10', title: 'Parity release — escrow state machine, approvals v2, camt ingestion, /v1 alias',
    changes: [
      { type: 'changed', text: '/v1/* is now a first-class alias of /api/* (Stripe-style dual-serve). Existing /api/* integrations keep working; responses now carry Deprecation + X-API-Deprecation headers pointing new integrations at /v1.' },
      { type: 'added', text: 'Escrow holds ledger with condition states: POST/GET /api/escrow/holds, release (milestone-index or amount — partial releases become partially_released), dispute, refund, and hourly expiry that returns funds to the wallet. wallet.escrowBalance is now the sum of active holds (backward compatible).' },
      { type: 'added', text: 'Approvals v2: delegated approvers (PUT /api/approvals/policy/delegates), GET /api/approvals/policy, POST /api/approvals/bulk-decision (1–100 ids, same separation-of-duties rules per item), and automatic expiry of pending requests after 14 days (status: cancelled).' },
      { type: 'added', text: 'ISO 20022 bank-statement ingestion: POST /api/bank-statements accepts camt.053/052 XML, parses entries server-side (signed amounts, dates, counterparty, per-entry SHA-256 double-import guard), reconciles the closing balance against the aggregator (returns variance + variancePct), and can rebase the account balance with applyBalance=true.' },
      { type: 'added', text: 'GET /api/sync-health — per-account sync SLA dashboard: last-sync age vs 24h target, breach flags, and camt statement coverage over the last 7 days.' },
      { type: 'changed', text: 'Sweep engine hardening (nightly job): allocation trees place primary-venue shares first, overflow self-heals into the fallback portfolio then any open allocation, and only the amount actually placed is debited from the account (no more phantom debits when venues are capped).' },
    ],
  },
  {
    version: '2026-10', date: '2026-10-09', title: 'Maturity release — feature registry, quote-locked FX, separation of duties, forecast accuracy',
    changes: [
      { type: 'changed', text: 'Feature gating expanded to a 20-key registry (fx_quotes, alerts_engine, csv_exports, sweep_rules, escrow_holds, beneficiary_directory, cash_position, repo_market_data, audit_trail, role_management, webhooks, sandbox_keys, integrations, executive_reports, ai_concierge…). GET /api/features now returns every key for the caller plan; disabled features return 403 with code PLAN_FEATURE_DISABLED.' },
      { type: 'changed', text: 'GET /api/fx/quote now returns an id (fxq_…) that locks the disclosed rate for 5 minutes. POST /api/wallets/:id/operations with type=convert REQUIRES to (3-letter currency) and quoteId; the source wallet is debited and the destination wallet credited at the locked clientRate — destination wallets are created on first conversion. Consuming a quote twice returns 400 code=consumed; an expired quote returns 410 code=expired.' },
      { type: 'fixed', text: 'Dual-authorization approvals enforce separation of duties: the org owner or an active named team member may decide, the requester cannot approve their own request when a second human exists (403), amounts below the dual-auth threshold are rejected with guidance to execute directly, and true solo operators may self-approve only with a waiver written to the hash-chained audit ledger.' },
      { type: 'added', text: 'GET /api/ai/forecast now accepts days=7|30|90 (13-week strategic horizon) and returns accuracy telemetry — walk-forward WMAPE, MAPE and 95%-band hit-rate computed from the caller’s own sweep history.' },
      { type: 'added', text: 'Audit trail: hourly chain-verification job re-hashes the hash-chained ledger from genesis and surfaces any tamper break to admins.' },
      { type: 'changed', text: 'Plan ladder rebuilt with per-tier featureFlags (Core / Professional / Enterprise) and updated feePct — pricing reads and enforces from the same flags.' },
    ],
  },
  {
    version: '2026-09', date: '2026-09-06', title: 'Phase 2 platform release',
    changes: [
      { type: 'added', text: 'GET /api/cash-position — consolidated balances across banks, wallets, portfolios and repo with a 7-day forecast overlay.' },
      { type: 'added', text: 'Alert rules CRUD (/api/alert-rules) with balance, sweep-failure, rate-move and large-transaction triggers.' },
      { type: 'added', text: 'Dual authorization queue (/api/approvals) for maker/checker workflows on sends, sweeps and conversions.' },
      { type: 'added', text: 'Beneficiary address book (/api/beneficiaries) with verification flags.' },
      { type: 'added', text: 'GET /api/fx/quote — transparent FX quotes with disclosed spread and 5-minute lock.' },
      { type: 'added', text: 'CSV exports: /api/export/{dataset}.csv for wallet-transactions, sweeps, audit, repo-ledger, beneficiaries.' },
      { type: 'added', text: 'GET /api/repo/settlement-calendar — upcoming maturities and 30-day settlement history.' },
      { type: 'added', text: 'POST /api/rules/preview — projected annual interest for a candidate sweep threshold.' },
      { type: 'added', text: 'Sandbox API keys (sk_test_) authenticate against every /api endpoint with sandbox rate limits (100 req/min).' },
      { type: 'added', text: 'GET /api/changelog — this document, served as JSON.' },
      { type: 'added', text: 'Email verification and magic-link sign-in endpoints under /api/auth/*.' },
    ],
  },
];

featureRouter.get('/api/changelog', authOf, (_req: Request, res: Response) => {
  res.json({ currentVersion: API_CHANGELOG[0]?.version ?? '1.0.0', entries: API_CHANGELOG });
});

// ── helpers ──────────────────────────────────────────────────────────────────

function repoLedgerOf(userId: string) {
  return repoLedger.filter(e => e.userId === userId).slice(0, 5_000);
}

/** auth middleware injected by index.ts at mount time (avoids circular import). */
let authMiddleware: (req: Request, res: Response, next: () => void) => void = (_req, _res, next) => next();
export function setFeatureAuth(fn: typeof authMiddleware) { authMiddleware = fn; }
function authOf(req: Request, res: Response, next: () => void) { authMiddleware(req, res, next); }

export { featureRouter };

// ── Today's Fund Flow (real-time sweep monitor) ──────────────────────────────
// One payload powering the "Today's Fund Flow" panel and the "Fund Flow
// Visualization" on the Real-Time Monitor page. Sources: SweepTransaction for
// flows (banks → portfolios), SweepRule/BankAccount for health, Wallet for
// targets, AlertRule for violations.

/** Sweep statuses that represent money that actually moved. */
const SWEEP_OK = ['swept_out', 'returned', 'earned'] as const;

// Short-lived cache for the fund-flow snapshot: the dashboard polls every 15s
// and the aggregation runs ~6 queries; an 8s TTL collapses that to at most
// one query burst per user per window without feeling stale.
const fundFlowCache = new Map<string, { body: unknown; at: number }>();
const FUND_FLOW_TTL_MS = 8_000;

featureRouter.get('/api/fund-flow/today', authOf, async (req: Aug, res: Response) => {
  const userId = req.userId!;
  const cached = fundFlowCache.get(userId);
  if (cached && Date.now() - cached.at < FUND_FLOW_TTL_MS) {
    res.json(cached.body);
    return;
  }
  try {
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const weekAgo = new Date(Date.now() - 7 * 86_400_000);
    const [todaySweeps, weekSweeps, rules, wallets, alerts] = await Promise.all([
      prisma.sweepTransaction.findMany({
        where: { userId, sweptOutAt: { gte: dayStart } },
        orderBy: { sweptOutAt: 'desc' },
        take: 50,
      }),
      prisma.sweepTransaction.findMany({
        where: { userId, sweptOutAt: { gte: weekAgo }, status: { in: [...SWEEP_OK] } },
        orderBy: { sweptOutAt: 'asc' },
      }),
      prisma.sweepRule.findMany({ where: { userId }, select: { active: true } }),
      prisma.wallet.findMany({ where: { userId }, orderBy: { balance: 'desc' } }),
      prisma.alertRule.findMany({ where: { userId, active: true } }),
    ]);

    // Flows for the Sankey: banks (source) → portfolios (target). Successful
    // sweeps today win; fall back to the busiest recent day so the diagram is
    // never empty on a fresh account.
    const okStatus = (s: { status: string }) => (SWEEP_OK as readonly string[]).includes(s.status);
    let flows = todaySweeps.filter(okStatus);
    if (!flows.length) {
      const anySweeps = await prisma.sweepTransaction.findMany({
        where: { userId, status: { in: [...SWEEP_OK] } },
        orderBy: { sweptOutAt: 'desc' }, take: 40,
      });
      const byDay = new Map<string, typeof anySweeps>();
      for (const s of anySweeps) {
        const d = new Date(s.sweptOutAt); d.setHours(0, 0, 0, 0);
        const k = String(d.getTime());
        (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(s);
      }
      let best: typeof anySweeps = [];
      for (const v of byDay.values()) if (v.length > best.length) best = v;
      flows = best;
    }

    const accounts = flows.length
      ? await prisma.bankAccount.findMany({ where: { userId, id: { in: [...new Set(flows.map(s => s.accountId))] } } })
      : [];
    /** Sweep amount normalized to USD via the source account's currency. */
    const usdOf = (s: { accountId: string; amount: unknown }) =>
      num(s.amount) * fxMid(accounts.find(a => a.id === s.accountId)?.currency ?? 'USD', 'USD');
    const portfolios = flows.length
      ? await prisma.portfolio.findMany({ where: { id: { in: [...new Set(flows.map(s => s.portfolioId))] } } })
      : [];

    // Aggregate ribbons: source label → target label, normalized to USD so
    // multi-currency sweeps (e.g. an NGN weekly sweep) render on one scale.
    const merged = new Map<string, number>();
    let totalVolume = 0;
    for (const s of flows) {
      const acc = accounts.find(a => a.id === s.accountId);
      const port = portfolios.find(p => p.id === s.portfolioId);
      const src = acc ? `${acc.institutionName || acc.bank} ••${acc.mask ?? '0000'}` : 'Unlinked account';
      const dst = port?.name ?? 'Treasury pool';
      const usdAmount = num(s.amount) * fxMid(acc?.currency ?? 'USD', 'USD');
      merged.set(`${src}→${dst}`, (merged.get(`${src}→${dst}`) ?? 0) + usdAmount);
      totalVolume += usdAmount;
    }
    const ribbons = [...merged.entries()]
      .map(([k, amount]) => { const [source, target] = k.split('→'); return { source, target, amount }; })
      .sort((a, b) => b.amount - a.amount);

    // KPI sparklines: per-hour (today) and per-day (7d) series.
    const todaySeries = hourlySeries(todaySweeps);
    const weekSeries = dailySeries(plain(weekSweeps) as never[], 'amount');

    const all24h = await prisma.sweepTransaction.count({ where: { userId, sweptOutAt: { gte: new Date(Date.now() - 86_400_000) } } });
    const failedAll24h = await prisma.sweepTransaction.count({ where: { userId, sweptOutAt: { gte: new Date(Date.now() - 86_400_000) }, status: 'failed' } });
    const successRate = all24h > 0 ? ((all24h - failedAll24h) / all24h) * 100 : 100;

    const violations = alerts.filter(a => {
      const th = num(a.threshold);
      if (a.type === 'balance_below') {
        const m = wallets.find(w => w.currency === (a.currency ?? 'USD'));
        return m ? num(m.balance) < th : false;
      }
      if (a.type === 'large_transaction') {
        return todaySweeps.some(s => num(s.amount) > th);
      }
      return false;
    }).map(a => ({
      id: a.id, name: a.label,
      detail: a.type === 'balance_below'
        ? `${a.currency ?? 'USD'} wallet below ${fmtMoneyFixed(num(a.threshold))}`
        : `Sweep above ${fmtMoneyFixed(num(a.threshold))} detected today`,
    }));

    const body = {
      kpis: {
        totalSwept: todaySweeps.filter(okStatus).reduce((a, s) => a + usdOf(s), 0),
        sweptSparkline: todaySeries,
        sweptChangePct: pctChange(todaySeries),
        interestEarnings: weekSweeps.reduce((a, s) => a + num(s.interestAmount) * fxMid(accounts.find(a2 => a2.id === s.accountId)?.currency ?? 'USD', 'USD'), 0),
        earningsSparkline: weekSeries.map(p => p.value),
        earningsChangePct: pctChange(weekSeries.map(p => p.value)),
        activeRules: rules.filter(r => r.active).length,
        successRate: Math.round(successRate * 10) / 10,
      },
      flows: ribbons,
      totalFlows: flows.length,
      totalVolume: Math.round(totalVolume),
      targetAccounts: [
        ...wallets.slice(0, 4).map(w => ({ id: w.id, name: `${w.currency} Wallet`, type: 'Sweep Wallet', currency: w.currency,
          balance: Math.round(accounts.filter(a => a.userId === w.userId && a.currency === w.currency).reduce((s, a) => s + num(a.balance), 0)) })),
        // Portfolio targets from today's flows (used for right-side card icons).
        ...portfolios.filter(p => flows.some(s => s.portfolioId === p.id)).map(p => ({ id: p.id, name: p.name, type: 'Sweep Portfolio', currency: 'USD', balance: 0 })),
      ].slice(0, 6),
      violations,
      recent: todaySweeps.slice(0, 8).map(s => {
        const acc = accounts.find(a => a.id === s.accountId);
        const port = portfolios.find(p => p.id === s.portfolioId);
        return {
          id: s.id,
          description: `${port?.name ?? 'Sweep'} — ${acc ? (acc.institutionName || acc.bank) : 'Account'}${acc && acc.currency !== 'USD' ? ` (${acc.currency})` : ''}`,
          amount: Math.round(num(s.amount) * fxMid(acc?.currency ?? 'USD', 'USD')),
          status: s.status as 'pending' | 'swept_out' | 'returned' | 'earned' | 'failed',
          at: new Date(s.sweptOutAt).toISOString(),
        };
      }),
      generatedAt: new Date().toISOString(),
    };
    if (fundFlowCache.size > 500) fundFlowCache.clear(); // crude bound; per-user entries are tiny
    fundFlowCache.set(userId, { body, at: Date.now() });
    res.json(body);
  } catch (err) {
    logger.error({ err }, 'fund-flow/today failed');
    res.status(500).json({ error: 'Failed to build fund flow' });
  }
});

// ── Fund-flow helpers ────────────────────────────────────────────────────────

/** Count of sweeps per hour for the last `hours` hours (oldest first). */
function hourlySeries(rows: { sweptOutAt: Date; amount: unknown }[], hours = 12): number[] {
  const out = new Array(hours).fill(0);
  const nowHour = new Date(); nowHour.setMinutes(0, 0, 0);
  for (const r of rows) {
    const d = new Date(r.sweptOutAt);
    d.setMinutes(0, 0, 0);
    const idx = hours - 1 - Math.round((nowHour.getTime() - d.getTime()) / 3_600_000);
    if (idx >= 0 && idx < hours) out[idx] += num(r.amount);
  }
  return out;
}

/** Percentage change from the first to the last point of a series (basis for KPI deltas). */
function pctChange(series: number[]): number {
  const first = series.find(v => v > 0);
  const last = series[series.length - 1] ?? 0;
  if (!first || !Number.isFinite(first)) return 0;
  return Math.round(((last - first) / first) * 1000) / 10;
}

function fmtMoneyFixed(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}
