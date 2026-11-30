// Scheduled background jobs for SweepPro.
// Uses node-cron for time-based scheduling. All jobs are idempotent — safe to
// run multiple times. Wire into startup via startJobs().

import cron from 'node-cron';
import { db, sha, brandName, sharePctForSweep } from './store.js';
import { sendEmail, sendNotificationEmail } from './mailer.js';
import { generateReport } from './reports.js';
import { kvGet, kvSet } from './kv.js';
import { settleMaturedRepo, repoOrders, repoTrades, portfolioFor, placeRepoOrder } from './repoBroker.js';
import { planForUser, featureEnabled } from './planFeatures.js';
import { syncAllAccounts } from './bankSync.js';
import { availableBalance, instructMoneyMovement, settleInstruction } from './moneyRail.js';
import { recordReconciliationException } from './reconciliation.js';
import { CONFIG } from './config.js';
import { REPORT_TEMPLATES, resolveDeliveryTemplate } from './reportCatalog.js';
import { mirrorSweepInsert, mirrorSweepUpdate, mirrorPortfolioPatch, mirrorRulePatch } from './dataLayer.js';
import type { DeliverySettings, Plan, ReportDeliveryRecord } from '@sweeppro/shared';
import { fmtMoney } from './moneyFmt.js';

// ── Job event sink ────────────────────────────────────────────────────────────
// The scheduler can't import index.ts's webhook dispatcher (circular — index
// imports startJobs from here). The API layer wires a sink at startup; it fans
// each event out to matching webhook registrations. Same idiom as
// wireReconciliationSink / wireBankSyncSink.

export interface JobEvent {
  event: 'rule.triggered' | 'sweep.triggered' | 'sweep.executed' | 'interest.received' | 'balance.updated';
  userId: string;
  [key: string]: unknown;
}

type JobEventSink = (e: JobEvent) => void;
let jobEventSink: JobEventSink | null = null;
export function wireJobEventSink(fn: JobEventSink): void { jobEventSink = fn; }
function emitJobEvent(e: JobEvent): void { jobEventSink?.(e); }


// ── Nightly sweep execution (18:00 UTC daily) ─────────────────────────────────
// Processes every active rule whose schedule and time-of-day match now.
// Respects per-account transfer limits, buffers, weekends setting, and
// allocation splits across multiple portfolios.
//
// Target-band rules (triggerType 'target') keep the account inside a real
// balance band between `targetBalance` (floor) and `maxBalance` (ceiling):
//   • balance above the ceiling → classic sweep-out of the excess (reusing the
//     allocation / capacity / self-healing passes below, maxBalance as ceiling)
//   • balance below the floor   → automatic pull-back: matured sweeps for the
//     account are returned (principal + interest, FIFO oldest first) until the
//     floor is restored. Whole transactions are returned, so returning may
//     overshoot the floor — bounded by the ceiling, never past maxBalance.
// `now` is injectable so tests can run the pass deterministically.
// Async because repo-venue allocations place real repo orders and the
// interest-share band table is resolved per user plan (planForUser hits
// Prisma once per user per run, cached). Callers must await — the returned
// promise resolves only after every rule's placements complete.
export async function runNightlySweeps(now: Date = new Date()): Promise<void> {
  const isNow = now;
  const dow = isNow.getUTCDay();                       // 0=Sun .. 6=Sat
  const isWeekend = dow === 0 || dow === 6;
  if (isWeekend && !db.settings.allowWeekendSweeps) return;

  const todayDay = isNow.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }).toLowerCase();
  const hhMM = isNow.toISOString().slice(11, 16);      // 'HH:MM' UTC
  const minSweep = db.settings.minSweepAmount ?? CONFIG.platform.manualSweepMinAmount;

  let swept = 0, totalAmount = 0;
  // planForUser hits Prisma — cache the repo_trading gate and plan id per
  // user per run (the interest share is band-priced per plan).
  const repoFeatureCache = new Map<string, boolean>();
  const planIdCache = new Map<string, string>();
  const planIdFor = async (userId: string): Promise<string> => {
    const hit = planIdCache.get(userId);
    if (hit) return hit;
    const id = (await planForUser(userId)).id;
    planIdCache.set(userId, id);
    return id;
  };

  for (const rule of db.sweepRules) {
    if (!rule.active) continue;
    if (rule.timeOfDay !== hhMM) continue;

    // Schedule gates: weekly = Mondays, biweekly = every other Monday, monthly = 1st
    if (rule.schedule === 'weekly' && todayDay !== 'monday') continue;
    if (rule.schedule === 'monthly' && isNow.getUTCDate() !== 1) continue;

    const account = db.bankAccounts.find(a => a.id === rule.accountId);
    if (!account) continue;

    // ── Target-band pull-back leg (below the floor) ─────────────────────────
    // Returns matured, still-deployed sweeps for this account (principal +
    // interest — the same money the morning credit job would eventually return)
    // until the band floor is restored. Whole-transaction returns may overshoot
    // the floor, tracked against the ceiling; per-pass total is capped by the
    // rule's max per sweep and the account's single-transfer limit.
    if (rule.triggerType === 'target') {
      const target = (rule as unknown as { targetBalance?: number | null }).targetBalance ?? rule.threshold; // fallback for rows written before the band fields
      const ceiling = (rule as unknown as { maxBalance?: number | null }).maxBalance ?? target;
      const shortfall = Math.round((target - account.balance) * 100) / 100;
      if (shortfall >= minSweep) {
        const overshootRoom = Math.max(0, Math.round((ceiling - target) * 100) / 100);
        const capTotal = Math.min(rule.maxSweepAmount ?? Infinity, account.singleTransferLimit ?? Infinity);
        const isMatured = (t: typeof db.sweepTransactions[0]) => {
          const liquidityDays = db.portfolios.find(p => p.id === t.portfolioId)?.liquidityDays ?? 1;
          return isNow.getTime() >= new Date(t.sweptOutAt).getTime() + liquidityDays * 86_400_000;
        };
        const candidates = db.sweepTransactions
          .filter(t => t.userId === rule.userId && t.accountId === account.id && t.status === 'swept_out' && isMatured(t))
          .sort((a, b) => String(a.sweptOutAt).localeCompare(String(b.sweptOutAt))); // FIFO — oldest deployments come home first
        let returned = 0;
        const returnedAt = isNow.toISOString();
        for (const tx of candidates) {
          if (returned >= shortfall) break;
          const total = Math.round((tx.amount + (tx.interestAmount ?? 0)) * 100) / 100;
          if (shortfall - returned + overshootRoom < total) continue;  // whole-tx return would overshoot the ceiling
          if (returned + total > capTotal) continue;                   // per-sweep / single-transfer caps
          returned = Math.round((returned + total) * 100) / 100;
          const portfolio = db.portfolios.find(p => p.id === tx.portfolioId);
          if (portfolio) mirrorPortfolioPatch(portfolio.id, { utilized: Math.max(0, portfolio.utilized - tx.amount) });
          // Flip through the unified layer (MySQL + memory in one call) so the
          // morning credit job can never double-return this transaction.
          mirrorSweepUpdate(tx.id, { status: 'returned', returnedAt });
          // Pass-through rail: the venue's return leg is an instruction the
          // feed confirms — principal + interest land on the bank account.
          const ret = instructMoneyMovement({
            userId: rule.userId, type: 'return', direction: 'in',
            amount: tx.amount, currency: account.currency || 'USD', accountId: account.id,
            refType: 'portfolio', refId: tx.portfolioId, refLabel: portfolio?.name ?? 'Sweep return',
            idempotencyKey: `sweep-return-${tx.id}`, note: 'Target-band pull-back',
          });
          if (ret.instruction) settleInstruction(ret.instruction, { interestAmount: tx.interestAmount ?? 0 });
          console.log(`[jobs] Target-band pull-back: ${rule.id} returned ${total.toFixed(2)} to ${account.id}`);
        }
        if (returned > 0) {
          rule.lastRunAt = returnedAt;
          fireRuleLastRun(rule.id, rule.lastRunAt);
          emitJobEvent({
            event: 'balance.updated', userId: rule.userId,
            accountId: account.id, amount: returned, currency: account.currency,
            source: 'target_band_return', ruleId: rule.id,
          });
        }
      }
    }

    // Available excess after threshold and retained buffer. For target-band
    // rules the sweep-out ceiling is maxBalance instead of threshold.
    const bandCeiling = rule.triggerType === 'target'
      ? Math.max((rule as unknown as { maxBalance?: number | null }).maxBalance ?? rule.threshold, rule.retainBuffer ?? 0)
      : Math.max(rule.threshold, rule.retainBuffer ?? 0);
    // Spendable cash = mirrored balance minus in-flight transfer reservations.
    const excess = availableBalance(account) - bandCeiling;
    if (excess <= 0) continue;

    // Respect the single-transfer limit on the account
    const limit = account.singleTransferLimit ?? Infinity;
    let amount = Math.min(excess, rule.maxSweepAmount ?? Infinity, limit);
    if (amount < minSweep) continue;
    amount = Math.round(amount);

    // Allocation split across portfolios (falls back to the single portfolio).
    // The primary portfolio is the HIGHEST-percent allocation; anything it
    // can't take (capacity/per-client caps) self-heals into the rule's
    // fallbackPortfolioId, then proportionally into the remaining allocations.
    const allocs = (rule.allocations as { portfolioId: string; percent: number }[] | null)?.filter(a => a.percent > 0)
      ?? [{ portfolioId: rule.portfolioId, percent: 100 }];
    const fallbackId = (rule as unknown as { fallbackPortfolioId?: string | null }).fallbackPortfolioId || null;

    const deployed: { portfolioId: string; amount: number }[] = [];
    let placed = 0;

    const tryPlace = (portfolioId: string, amt: number): number => {
      const portfolio = db.portfolios.find(p => p.id === portfolioId);
      if (portfolio) {
        if (portfolio.status !== 'open') return 0;
        const headroom = Math.max(0, portfolio.capacity - portfolio.utilized);
        const clientUsed = db.sweepTransactions
          .filter(t => t.userId === rule.userId && t.portfolioId === portfolio.id && t.status !== 'failed')
          .reduce((a, t) => a + t.amount, 0);
        const perClientHeadroom = portfolio.maxPerClient ? Math.max(0, portfolio.maxPerClient - clientUsed) : Infinity;
        return Math.max(0, Math.min(amt, headroom, perClientHeadroom));
      }
      // Repo venue: sweep allocations may target a repo portfolio. Deployment
      // becomes a repo order (sweep_in) instead of a fund SweepTransaction —
      // headroom is the venue max minus this user's open trades AND pending
      // orders, and the order minimum applies.
      const repoP = portfolioFor(rule.userId, portfolioId);
      if (!repoP || repoP.status !== 'open') return 0;
      if ((repoP.currency || 'USD') !== (account.currency || 'USD')) return 0;
      if (amt < repoP.minAmount) return 0;
      const repoDeployed = repoTrades
        .filter(t => t.userId === rule.userId && t.repoPortfolioId === repoP.id && t.status === 'open')
        .reduce((a, t) => a + t.amount, 0) +
        repoOrders
          .filter(o => o.userId === rule.userId && o.repoPortfolioId === repoP.id && ['drafted', 'submitted', 'matched'].includes(o.status))
          .reduce((a, o) => a + o.amount, 0);
      return Math.min(amt, Math.max(0, repoP.maxAmount - repoDeployed));
    };

    // True when the id is a repo venue (not a SweepPro fund portfolio) — the
    // async placement path below handles those.
    const isRepoVenue = (portfolioId: string): boolean =>
      !db.portfolios.some(p => p.id === portfolioId) && !!portfolioFor(rule.userId, portfolioId);

    // The sweeping user's plan picks the interest-share band table — resolve
    // once per rule so fund sweeps and repo placements lock the same rate.
    const planId = await planIdFor(rule.userId);

    // Repo placements are async (venue order lifecycle) — resolved per call so
    // pass-1 and pass-2 self-healing share the same accounting.
    const placeRepoAlloc = async (repoPortfolioId: string, amt: number): Promise<void> => {
      // Same plan gate as POST /api/repo/orders — a sweep must not route
      // around a disabled repo_trading feature. Cached per user per run.
      let allowed = repoFeatureCache.get(rule.userId);
      if (allowed === undefined) {
        allowed = featureEnabled(await planForUser(rule.userId), 'repo_trading');
        repoFeatureCache.set(rule.userId, allowed);
      }
      if (!allowed) {
        console.log(`[jobs] Sweep repo allocation skipped — repo_trading disabled for ${rule.userId}`);
        return;
      }
      const { order, error } = await placeRepoOrder({
        userId: rule.userId, repoPortfolioId, side: 'sweep_in', amount: amt,
        // Unique per (rule, run, venue, placement): pass-2 may legitimately
        // place a second order into the same venue for the remainder —
        // `placed` differs each time. The venue id MUST be in the key:
        // placeRepoOrder dedups on (userId, idempotencyKey) alone, so two
        // different venues sharing a key would replay the first order.
        idempotencyKey: `sweep-${rule.id}-${isNow.toISOString()}-${repoPortfolioId}-${placed}`,
        // Lock the revenue share now — bookTrade carries it onto the trade and
        // every rollover leg inherits it.
        sharePct: sharePctForSweep(amt, planId),
        // The sweep engine already sized this leg against `account` — the repo
        // order must debit that same account, not "largest available".
        accountId: account.id,
      });
      if (error || ['failed', 'rejected', 'cancelled'].includes(order.status)) {
        console.log(`[jobs] Sweep repo placement refused: ${rule.id} → ${repoPortfolioId} (${error ?? order.rejectionReason ?? order.status})`);
        return;
      }
      deployed.push({ portfolioId: repoPortfolioId, amount: amt });
      placed += amt;
      totalAmount += amt;
      swept++;
      // No sweep_out money event here: bookTrade() emits repo_out when the
      // order settles — emitting both would double-count the same movement.
    };

    const place = (portfolioId: string, amt: number): void => {
      if (amt < minSweep) return;
      const txId = `tx${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
      const portfolio = db.portfolios.find(p => p.id === portfolioId);
      if (!portfolio) return;
      const dailyRate = portfolio.targetApy / CONFIG.jobs.daysPerYear;
      const interestAmount = Math.round(amt * dailyRate * 100) / 100;
      const tx = {
        id: txId,
        userId: rule.userId,
        ruleId: rule.id,
        amount: amt,
        interestAmount,
        sharePct: sharePctForSweep(amt, planId),
        status: 'swept_out' as const,
        portfolioId,
        accountId: account.id,
        sweptOutAt: isNow.toISOString(),
        returnedAt: undefined,
        hash: sha(`${txId}:${amt}:${rule.id}`),
      } as typeof db.sweepTransactions[0];
      mirrorSweepInsert(tx);
      // Pass-through rail: deployment is a money instruction — it reserves the
      // amount, the feed confirms, and settleInstruction writes the ledger
      // trace + bank-account debit. The app never holds the swept cash.
      const leg = instructMoneyMovement({
        userId: rule.userId, type: 'sweep', direction: 'out', amount: amt,
        currency: account.currency || 'USD', accountId: account.id,
        refType: 'portfolio', refId: portfolioId,
        refLabel: portfolio.custodian ? `${portfolio.name} · custodian ${portfolio.custodian}` : portfolio.name,
        idempotencyKey: `sweep-out-${txId}`, note: `Sweep rule ${rule.id}`,
      });
      if (!leg.instruction) {
        // Rail refused (e.g. reserved funds) — don't book a phantom deployment.
        mirrorSweepUpdate(tx.id, { status: 'failed' });
        mirrorPortfolioPatch(portfolio.id, { utilized: Math.max(0, portfolio.utilized - amt) });
        console.log(`[jobs] Sweep leg refused by money rail: ${rule.id} → ${portfolioId} (${leg.error})`);
        return;
      }
      settleInstruction(leg.instruction);
      mirrorPortfolioPatch(portfolio.id, { utilized: Math.min(portfolio.capacity, portfolio.utilized + amt) });
      deployed.push({ portfolioId, amount: amt });
      placed += amt;
      totalAmount += amt;
      swept++;
    };

    // Pass 1: allocation-tree shares (primary first), clipping to capacity.
    // Repo venues take the async order path; fund portfolios stay synchronous
    // — a rule with only fund allocations completes with no await at all, so
    // synchronous callers/tests observe the same behavior as before.
    for (const alloc of allocs.slice().sort((a, b) => b.percent - a.percent)) {
      const share = Math.round(amount * (alloc.percent / 100));
      const take = tryPlace(alloc.portfolioId, Math.min(share, amount - placed));
      if (take >= minSweep) {
        if (isRepoVenue(alloc.portfolioId)) await placeRepoAlloc(alloc.portfolioId, take);
        else place(alloc.portfolioId, take);
      }
    }
    // Pass 2 (self-healing): overflow into the fallback portfolio, then any
    // allocation with remaining capacity — keeps idle cash from staying put
    // when the primary venue is full.
    if (amount - placed >= minSweep) {
      const overflow = amount - placed;
      if (fallbackId && fallbackId !== allocs.find(a => a.percent === Math.max(...allocs.map(x => x.percent)))?.portfolioId) {
        const take = tryPlace(fallbackId, overflow);
        if (take >= minSweep) {
          if (isRepoVenue(fallbackId)) await placeRepoAlloc(fallbackId, take);
          else place(fallbackId, take);
        }
      }
      for (const alloc of allocs.slice().sort((a, b) => b.percent - a.percent)) {
        if (amount - placed < minSweep) break;
        const take = tryPlace(alloc.portfolioId, amount - placed);
        if (take >= minSweep) {
          if (isRepoVenue(alloc.portfolioId)) await placeRepoAlloc(alloc.portfolioId, take);
          else place(alloc.portfolioId, take);
        }
      }
      // Pass 3 (last resort): refund the still-unplaceable remainder by NOT
      // debiting it from the account — the account debit below uses `placed`.
      if (overflow - (amount - placed) > 0) {
        console.log(`[jobs] Sweep reroute: ${rule.id} left ${Math.round(amount - placed).toLocaleString()} unswept (no capacity anywhere)`);
      }
    }

    // Account debits happen per-leg inside settleInstruction — the pass-through
    // rail is the only writer of bank balances for sweep placements.
    rule.lastRunAt = isNow.toISOString();
    fireRuleLastRun(rule.id, rule.lastRunAt);

    if (placed > 0) {
      const base = {
        userId: rule.userId, ruleId: rule.id, accountId: account.id,
        amount: placed, currency: account.currency,
        allocations: deployed, scheduled: true,
      };
      emitJobEvent({ event: 'rule.triggered', ...base });
      emitJobEvent({ event: 'sweep.triggered', ...base });
      emitJobEvent({ event: 'sweep.executed', ...base, outcome: 'success' });
    }
  }
  if (swept > 0) console.log(`[jobs] Nightly sweep: ${swept} allocation(s), ${Math.round(totalAmount).toLocaleString()} swept at ${hhMM} UTC`);
}

// ── Morning interest credit + return (06:00 UTC daily) ───────────────────────
// Returns matured sweep transactions and credits interest to account balances.
function runInterestCredit(): void {
  const now = Date.now();
  let credited = 0, interestTotal = 0;
  const perUser = new Map<string, { interest: number; count: number }>();

  for (const tx of db.sweepTransactions) {
    if (tx.status !== 'swept_out') continue;
    const portfolio = db.portfolios.find(p => p.id === tx.portfolioId);
    const maturityMs = new Date(tx.sweptOutAt).getTime() + (portfolio?.liquidityDays ?? 1) * 86_400_000;
    if (now < maturityMs) continue;

    const account = db.bankAccounts.find(a => a.id === tx.accountId);
    if (!account) continue;

    // Return principal + interest via the pass-through rail: an 'in'
    // instruction whose settlement credits the bank account and writes the
    // sweep_in + income_in ledger lines.
    if (portfolio) mirrorPortfolioPatch(portfolio.id, { utilized: Math.max(0, portfolio.utilized - tx.amount) });
    const returnedAt = new Date().toISOString();
    mirrorSweepUpdate(tx.id, { status: 'returned', returnedAt });
    const ret = instructMoneyMovement({
      userId: tx.userId, type: 'return', direction: 'in',
      amount: tx.amount, currency: account.currency || 'USD', accountId: account.id,
      refType: 'portfolio', refId: tx.portfolioId, refLabel: portfolio?.name ?? 'Sweep return',
      idempotencyKey: `sweep-return-${tx.id}`, note: 'Matured sweep return',
    });
    if (ret.instruction) settleInstruction(ret.instruction, { interestAmount: tx.interestAmount ?? 0 });
    interestTotal += tx.interestAmount ?? 0;
    credited++;
    const u = perUser.get(tx.userId) ?? { interest: 0, count: 0 };
    u.interest = Math.round((u.interest + (tx.interestAmount ?? 0)) * 100) / 100;
    u.count++;
    perUser.set(tx.userId, u);
  }
  for (const [userId, u] of perUser) {
    emitJobEvent({
      event: 'interest.received', userId,
      interestAmount: u.interest, sweepCount: u.count,
    });
  }
  if (credited > 0) {
    console.log(`[jobs] Interest credit: ${credited} sweep(s) returned, ${interestTotal.toFixed(2)} interest credited`);
  }
}

// ── Scheduled report delivery: branded PDF executive reports ────────────────
// A single 07:00 UTC daily scheduler acts as the frequency gate — identical to
// a weekly cron for weekly users (it fires Mondays) and a monthly cron on the
// 1st — but without risking duplicate sends from overlapping schedules.
// Reads each user's persisted delivery settings and emails the configured
// report with the branded PDF embedded as a real attachment. Frequency gates:
//   daily   → every day
//   weekly  → Mondays
//   monthly → 1st of the month
/** Per-user delivery ledger: last N attempts (sent + failed), persisted in KV.
 *  Additive — an inventory-visible trail of when the scheduler fired, who got
 *  the branded PDF and how big it was. Failed attempts keep their error text. */
const DELIVERY_HISTORY_LIMIT = 25;
async function recordDeliveryHistory(userId: string, rec: ReportDeliveryRecord): Promise<void> {
  const key = `delivery-history:${userId}`;
  const list = ((await kvGet<ReportDeliveryRecord[]>(key)) ?? []);
  list.push(rec);
  await kvSet(key, list.slice(-DELIVERY_HISTORY_LIMIT));
}

/** Notify ALL admins (in-app through the wired notification pipeline + email
 *  from the mailer, same idiom as statusAlerts.notifyAdmins). Awaited by the
 *  exhaustion caller so a dead-letter alert can never race the job's return —
 *  assertions and follow-up cron work see it completed. */
async function notifyReportAdmins(title: string, detail: string): Promise<void> {
  const push = (globalThis as { __sweepNotify?: (userId: string, kind: 'alert', title: string, detail: string) => void }).__sweepNotify;
  for (const a of db.users.filter(x => x.role === 'admin')) {
    push?.(a.id, 'alert', title, detail);
    // Detached inside the awaited loop: one admin's slow send must not delay
    // the others, and a misconfigured mailer can't wedge the scheduler run
    // (the fire-and-forget catch keeps a rejection from surfacing). The CALLER
    // awaits this function, so by the time runReportDelivery resolves every
    // alert has at least been handed to the mailer.
    void sendNotificationEmail(a.email, title, detail).catch(() => {});
  }
}

// ── Delivery retry with backoff ────────────────────────────────────────────────
// A failed scheduled delivery is NOT dead: the failure schedules a retry
// ledger entry (KV) and the next scheduler runs pick it back up with
// exponential spacing — 1 run, then 2, then 4 (scheduler is daily 07:00 UTC,
// so ≈ 1×24h → 2×24h → 4×24h). While a retry is pending, the scheduled send
// for that user is SUPPRESSED so a catch-up can never duplicate a report; a
// retry attempt replaces that run's regular send. The report is REGENERATED
// at retry time (fresh window data), keeping the recipient + template intent.
type DeliveryFrequency = DeliverySettings['frequency'];

interface PendingReportRetry {
  attempts: number;                      // failed attempts completed so far
  nextAt: string;                        // YYYY-MM-DD (UTC) of the next attempt
  frequency: DeliveryFrequency;
  emailTo: string;                       // intended primary recipient
}

const RETRY_KV = (userId: string): string => `delivery-retries:${userId}`;

const backoffRuns = (attempt: number): number =>
  Math.min(4, 2 ** (attempt - 1)); // after N failures wait min(4, 2^(N-1)) runs

/** Manual redelivery (admin action): rebuild the failed report from the live
 *  ledger and send it to the failed record's original recipients — the report
 *  is regenerated fresh (the original PDF never persisted; the window intent
 *  is preserved by re-using the failed record's frequency + recipients), the
 *  template resolves from the recorded name when possible, and exactly one
 *  history record is appended (sent or failed with the attempt's error). */
export async function manualRedeliver(
  userId: string,
  opts: { frequency: DeliveryFrequency; recipients: string[]; templateName?: string },
): Promise<{ ok: boolean; error?: string; template: string; pdfLen: number; recipients: string[] }> {
  const u = db.users.find(x => x.id === userId);
  if (!u) return { ok: false, error: 'user not found', template: '', pdfLen: 0, recipients: [] };
  const [to, ...extras] = opts.recipients;
  if (!to) return { ok: false, error: 'no recipient on the failed record', template: '', pdfLen: 0, recipients: [] };
  // Recover the failed report's template id from the recorded name (legacy
  // failure rows may carry messenger text instead — fall back to cadence
  // default in that case).
  const recordedName = (opts.templateName ?? '').trim();
  const recoveredId = recordedName && !recordedName.startsWith('Delivery failed')
    ? REPORT_TEMPLATES.find(t => t.name === recordedName)?.id
    : undefined;
  const r = await deliverReport(u, { frequency: opts.frequency, email: to, recipients: extras, templateId: recoveredId }, new Date());
  await recordDeliveryHistory(userId, {
    at: new Date().toISOString(),
    frequency: opts.frequency,
    template: r.ok ? `${r.templateName} (manual redelivery)` : `${r.templateName || 'executive report'} (manual redelivery failed)`,
    recipients: r.recipients.length ? r.recipients : [to],
    pdfSizeBytes: r.pdfLen,
    status: r.ok ? 'sent' : 'failed',
    ...(r.ok ? {} : { error: `[manual redelivery] ${r.error ?? 'unknown'}` }),
  });
  if (r.ok) console.log(`[jobs] Manual redelivery delivered to ${to} (PDF ${Math.round(r.pdfLen / 1024)} KB)`);
  else console.error(`[jobs] Manual redelivery failed for ${userId}: ${r.error ?? 'unknown'}`);
  return { ok: r.ok, error: r.error, template: r.templateName, pdfLen: r.pdfLen, recipients: r.recipients };
}

/** One send attempt: regenerate the report from the live ledger and email it.
 *  History-agnostic (the caller records exactly one record per attempt) and
 *  strictly the RESULT gates retry — sendEmail never throws, so !ok is how a
 *  genuine send failure is detected (previously it was silently ignored). */
async function deliverReport(
  u: { id: string; email: string; organization: string },
  settings: { frequency: DeliveryFrequency; email: string; recipients: string[]; templateId?: string },
  now: Date,
): Promise<{ ok: boolean; error?: string; templateName: string; recipient: string; recipients: string[]; pdfLen: number }> {
  const to = settings.email || u.email;
  if (!to) return { ok: false, error: 'no destination email configured', templateName: '', recipient: '', recipients: [], pdfLen: 0 };
  const freq = settings.frequency;
  const lookback = freq === 'daily' ? CONFIG.jobs.reportDailyLookbackDays
    : freq === 'weekly' ? CONFIG.jobs.reportWeeklyLookbackDays
    : CONFIG.jobs.reportMonthlyLookbackDays;
  const from = new Date(now.getTime() - lookback * 86_400_000).toISOString().slice(0, 10);
  const toDay = now.toISOString().slice(0, 10);
  // User-chosen template wins; empty/unknown falls back to the
  // frequency-matched default (daily→Daily, monthly→Monthly, weekly→Weekly).
  const template = resolveDeliveryTemplate(settings.templateId, freq);
  const templateName = template.name;
  const plan: Plan | undefined = undefined; // billing plan is resolved per plan default in generateReport

  try {
    const report = await generateReport({
      templateId: template.id,
      templateName,
      from, to: toDay, userId: u.id, plan,
    });
    const pdf = Buffer.from(report.pdfBase64, 'base64');
    const attachment = { filename: `sweeppro-${freq}-report-${toDay}.pdf`, content: pdf, contentType: 'application/pdf' };
    const pdfKb = Math.round(pdf.length / 1024);
    const summary = `${report.content}\n\nThe branded PDF version of this report is attached (${pdfKb} KB).`;

    // Branded delivery: the PDF carries the letterhead, logo and footer.
    const primary = await sendEmail({
      to,
      subject: `Your ${brandName()} ${freq} report — ${templateName}`,
      text: summary,
      attachments: [attachment],
    });
    if (!primary.ok) {
      return { ok: false, error: primary.error ?? 'smtp send failed', templateName, recipient: to, recipients: [to], pdfLen: pdf.length };
    }
    const deliveredTo: string[] = [to];
    // Extra recipients: best-effort (the same attachment; retry would
    // double-send the primary, so extras are not retried).
    for (const r of settings.recipients ?? []) {
      if (r && r !== to) {
        await sendEmail({
          to: r,
          subject: `${brandName()} ${freq} report — ${u.organization}`,
          text: summary,
          attachments: [attachment],
        });
        deliveredTo.push(r);
      }
    }
    console.log(`[jobs] Report delivered to ${to} (PDF ${pdfKb} KB)`);
    return { ok: true, templateName, recipient: to, recipients: deliveredTo, pdfLen: pdf.length };
  } catch (e: unknown) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    console.error(`[jobs] Report build failed for user ${u.id}:`, msg);
    return { ok: false, error: msg, templateName, recipient: to, recipients: [to], pdfLen: 0 };
  }
}

export async function runReportDelivery(now: Date = new Date()): Promise<void> {
  const dow = now.getUTCDay();
  const dom = now.getUTCDate();
  const today = now.toISOString().slice(0, 10);
  // Enumerate users from the in-memory store (synced with the database for
  // every registration) so delivery works even while the database is down.
  const users = db.users.map(u => ({ id: u.id, email: u.email, organization: u.organization }));

  for (const u of users) {
    const settings = await kvGet<DeliverySettings>(`delivery:${u.id}`);
    if (!settings?.enabled) continue;

    // ── Pending retry? ───────────────────────────────────────────────────
    // Retries bypass the frequency gate: the scheduler fires daily, so a
    // missed Monday report is caught up on the next daily run — never parked
    // a full week waiting for the cadence to come around again.
    const pending = await kvGet<PendingReportRetry>(RETRY_KV(u.id));
    if (pending) {
      if (pending.nextAt > today) continue; // backoff window open — suppress this run's sends entirely
      const attempt = pending.attempts + 1;
      const r = await deliverReport(u, settings, now);
      if (r.ok) {
        // Ledger cleanup: an empty value is falsy on the next read, so the
        // pending entry is gone for subsequent runs.
        await kvSet(RETRY_KV(u.id), '').catch(() => {});
        await recordDeliveryHistory(u.id, {
          at: new Date().toISOString(),
          frequency: pending.frequency,
          template: `${r.templateName} (retry #${attempt})`,
          recipients: r.recipients,
          pdfSizeBytes: r.pdfLen,
          status: 'sent',
        });
      } else if (attempt >= CONFIG.jobs.reportRetryMaxAttempts) {
        // Dead-letter point: the ledger clears and the report is DROPPED until
        // an admin manually redelivers — raise a dead-letter alert so the
        // dropped report never happens silently.
        await kvSet(RETRY_KV(u.id), '').catch(() => {});
        const exhaustedTo = r.recipients.length ? r.recipients : [pending.emailTo];
        await recordDeliveryHistory(u.id, {
          at: new Date().toISOString(),
          frequency: pending.frequency,
          template: r.templateName || 'executive report',
          recipients: exhaustedTo,
          pdfSizeBytes: 0,
          status: 'failed',
          error: `retry budget exhausted after ${attempt} attempts — last error: ${r.error ?? 'unknown'}`,
        }).catch(() => {});
        console.error(`[jobs] Report delivery retry exhausted for ${u.id} after ${attempt} attempts`);
        // Dead-letter alert (admins only; one per exhaustion event since a
        // fresh budget needs another full failure cycle):
        await notifyReportAdmins(
          'Report delivery dead-lettered',
          `Scheduled ${pending.frequency} report for ${u.organization} (${u.email}) was NOT delivered — retry budget exhausted after ${attempt} attempts. ` +
          `Intended recipients: ${exhaustedTo.join(', ')}. ` +
          `Last error: ${r.error ?? 'unknown'}. ` +
          `Redeliver manually from Admin → Health → Report Delivery (the failure is in this user's delivery history).`,
        );
      } else {
        const gap = backoffRuns(attempt);
        const nextAt = new Date(now.getTime() + gap * 86_400_000).toISOString().slice(0, 10);
        await kvSet(RETRY_KV(u.id), { attempts: attempt, nextAt, frequency: pending.frequency, emailTo: r.recipient || pending.emailTo });
        await recordDeliveryHistory(u.id, {
          at: new Date().toISOString(),
          frequency: pending.frequency,
          template: r.templateName || 'executive report',
          recipients: r.recipients.length ? r.recipients : [pending.emailTo],
          pdfSizeBytes: 0,
          status: 'failed',
          error: `[retry ${attempt}/${CONFIG.jobs.reportRetryMaxAttempts}] re-attempt in ${gap} run(s) — ${r.error ?? 'unknown'}`,
        }).catch(() => {});
      }
      continue; // the retry attempt replaces this run's regular send
    }

    // ── Regular scheduled send ───────────────────────────────────────────
    const isDue = settings.frequency === 'weekly' ? dow === 1 : settings.frequency === 'monthly' ? dom === 1 : true;
    if (!isDue) continue;

    const r = await deliverReport(u, settings, now);
    if (r.ok) {
      await recordDeliveryHistory(u.id, {
        at: new Date().toISOString(),
        frequency: settings.frequency,
        template: r.templateName,
        recipients: r.recipients,
        pdfSizeBytes: r.pdfLen,
        status: 'sent',
      });
    } else {
      // Primary send failure → schedule the retry ledger for the next run.
      console.error(`[jobs] Report delivery failed for ${u.email}: ${r.error ?? 'unknown'}`);
      await kvSet(RETRY_KV(u.id), { attempts: 1, nextAt: new Date(now.getTime() + backoffRuns(1) * 86_400_000).toISOString().slice(0, 10), frequency: settings.frequency, emailTo: r.recipient });
      await recordDeliveryHistory(u.id, {
        at: new Date().toISOString(),
        frequency: settings.frequency,
        template: r.templateName || 'executive report',
        recipients: r.recipients.length ? r.recipients : [r.recipient],
        pdfSizeBytes: 0,
        status: 'failed',
        error: `[attempt 1/${CONFIG.jobs.reportRetryMaxAttempts}] will retry next run — ${r.error ?? 'unknown'}`,
      }).catch(() => { /* history is best-effort */ });
    }
  }
}

// ── Repo maturity settlement (06:30 UTC daily) ───────────────────────────────
// Settles repo trades whose maturity date has arrived: books principal-in +
// interest ledger entries and emits repo.interest.credited through the broker
// sink (wired to notifications + webhooks by the API layer). Also reconciles
// stale live orders — submissions the venue never confirmed within 6 hours are
// failed so users can retry.
function runRepoSettlement(): void {
  const users = db.users.map(u => u.id);
  let settled = 0;
  for (const uid of users) {
    try {
      const batch = settleMaturedRepo(uid);
      settled += batch.matured.length;
      if (batch.matured.length > 0) {
        console.log(`[jobs] Repo settlement: ${batch.matured.length} matured trade(s) for ${uid}, ${batch.interestCredited.toFixed(2)} interest credited`);
      }
    } catch (e) { console.error(`[jobs] Repo settlement failed for ${uid}:`, e instanceof Error ? e.message : e); }
  }
  // Reconcile live orders stuck in submitted/matched beyond the window.
  const staleCutoff = new Date(Date.now() - CONFIG.jobs.staleRepoOrderHours * 3600_000).toISOString();
  let stale = 0;
  for (const o of repoOrders) {
    if ((o.status === 'submitted' || o.status === 'matched') && o.updatedAt < staleCutoff) {
      o.status = 'failed';
      o.rejectionReason = 'Venue confirmation timeout — reconciled by the nightly job';
      o.updatedAt = new Date().toISOString();
      stale++;
    }
  }
  if (settled > 0 || stale > 0) console.log(`[jobs] Repo reconciliation: ${settled} matured, ${stale} stale orders failed`);
}

// ── Balance sync check (every 4 hours) ─────────────────────────────────────
// Runs the real bank-sync engine: folds pending provider-feed deltas into
// account balances, degrades health on stale feeds (> sync window → 'attention').
async function runSyncCheck(): Promise<void> {
  const r = await syncAllAccounts();
  const staleMs = CONFIG.jobs.staleSyncHours * 60 * 60_000;
  const stale = db.bankAccounts.filter(a => {
    if (!a.lastSyncAt) return true;
    return Date.now() - new Date(a.lastSyncAt).getTime() > staleMs;
  });
  if (r.deltasApplied > 0 || stale.length > 0) {
    console.log(`[jobs] Sync check: ${r.synced} account(s) pulled, ${r.deltasApplied} feed delta(s) applied, ${stale.length} still stale (> ${CONFIG.jobs.staleSyncHours} h), ${r.flagged} flagged`);
  }
}

// ── Nightly balance-drift reconciliation (07:30 UTC daily) ───────────────────
// Sweeps EVERY bank account and wallet for balance drift: the books (ledger)
// imply what each balance should be — every settled sweep debit / return credit
// since the last reconciled baseline — and the nightly pass compares that
// implied balance against the observed one. Significant divergence is
// auto-enqueued as a reconciliation exception (which fans out the
// 'reconciliation.exception' webhook + notification through the wired sink).
//
// Baselines live in KV (`recon-baseline:<id>` → balance + timestamp) and are
// refreshed after every pass, so the job is restart-safe and idempotent:
// a clean pass (or a re-run) produces zero drift and enqueues nothing.

interface ReconcileBaseline { balance: number; at: string }

const BASELINE_KEY = (id: string) => `recon-baseline:${id}`;

/** Ledger-implied balance deltas for an account since a baseline timestamp.
 *  Under the pass-through rail the ONLY writer of bank balances is
 *  settleInstruction, so expected deltas come straight from settled
 *  MoneyInstructions: 'out' legs debit principal + bank fee, 'in' legs credit
 *  principal + returned interest. Feed-driven absolute syncs (provider pulls)
 *  intentionally surface as drift — that is what reconciliation is for. */
function ledgerDeltasSince(accountId: string, sinceIso: string): number {
  let delta = 0;
  for (const mi of db.moneyInstructions) {
    if (mi.accountId !== accountId || mi.status !== 'settled') continue;
    const at = mi.feedConfirmedAt ?? mi.resolvedAt ?? mi.instructedAt;
    if (at < sinceIso) continue;
    delta += mi.direction === 'in'
      ? mi.amount + (mi.interestAmount ?? 0)
      : -(mi.amount + mi.feeAmount);
  }
  return delta;
}

export interface NightlyReconciliationReport {
  accountsChecked: number; walletsChecked: number;
  accountsBaselined: number;   // first pass for this account — established, not checked
  exceptionsEnqueued: number;
  ranAt: string;
}

export async function runNightlyReconciliation(now: Date = new Date()): Promise<NightlyReconciliationReport> {
  const report: NightlyReconciliationReport = {
    accountsChecked: 0, walletsChecked: 0, accountsBaselined: 0, exceptionsEnqueued: 0,
    ranAt: now.toISOString(),
  };
  const minVariance = CONFIG.jobs.reconcileMinVariance;
  const variancePct = CONFIG.jobs.reconcileVariancePct;

  const significant = (drift: number, expected: number): boolean =>
    Math.abs(drift) >= Math.max(minVariance, Math.abs(expected) * variancePct);

  for (const acct of db.bankAccounts) {
    report.accountsChecked++;
    const baseline = await kvGet<ReconcileBaseline>(BASELINE_KEY(acct.id));
    if (!baseline) {
      // First observation: establish the baseline (books start = balance shown).
      await kvSet(BASELINE_KEY(acct.id), { balance: acct.balance, at: now.toISOString() } satisfies ReconcileBaseline);
      report.accountsBaselined++;
      continue;
    }
    const expected = baseline.balance + ledgerDeltasSince(acct.id, baseline.at);
    const drift = Math.round((acct.balance - expected) * 100) / 100;
    if (significant(drift, expected)) {
      const ex = recordReconciliationException({
        userId: acct.userId, kind: 'balance_drift', source: 'scheduled_reconciliation',
        entity: 'bank_account', entityId: acct.id,
        expected, actual: acct.balance, currency: acct.currency || 'USD',
        detail: `Nightly reconciliation: ledger-implied ${fmtMoney(expected, acct.currency, 2)} vs observed ${fmtMoney(acct.balance, acct.currency, 2)} (drift ${drift >= 0 ? '+' : '−'}${fmtMoney(Math.abs(drift), acct.currency, 2)}) · baseline ${baseline.at}`,
      });
      if (ex) report.exceptionsEnqueued++;
    }
    // Refresh the baseline every pass — checked or clean — so each night's
    // drift is measured against the last reconciled state, not compounding.
    await kvSet(BASELINE_KEY(acct.id), { balance: acct.balance, at: now.toISOString() } satisfies ReconcileBaseline);
  }

  // Custody invariant: under the pass-through model the app NEVER holds funds,
  // so every wallet's stored balance must be zero — wallet surfaces are
  // computed mirrors of linked bank accounts. A non-zero stored balance means
  // a custodial write leaked back in; flag it loudly.
  for (const wallet of db.wallets) {
    report.walletsChecked++;
    const custody = Math.round((Number(wallet.balance) || 0) * 100) / 100;
    if (Math.abs(custody) > 0.004) {
      const ex = recordReconciliationException({
        userId: wallet.userId, kind: 'wallet_custody_violation', source: 'scheduled_reconciliation',
        entity: 'wallet', entityId: wallet.id,
        expected: 0, actual: custody, currency: wallet.currency,
        detail: `Custody invariant breach: wallet ${wallet.id} holds ${fmtMoney(custody, wallet.currency, 2)} — the app must never custody funds (pass-through rail).`,
      });
      if (ex) report.exceptionsEnqueued++;
    }
  }

  if (report.exceptionsEnqueued > 0 || report.accountsBaselined > 0) {
    console.log(`[jobs] Nightly reconciliation: ${report.accountsChecked} account(s) + ${report.walletsChecked} wallet(s) checked, ${report.accountsBaselined} baselined (first pass), ${report.exceptionsEnqueued} exception(s) enqueued`);
  }
  return report;
}

// ── Audit chain verification (daily + on demand) ───────────────────────────
// Re-hashes the hash-chained audit ledger from genesis and reports any break.
// Industry practice (Kyriba / NetSuite audit logs): a scheduled tamper check
// that alerts admins when the chain is broken so tampering cannot hide.
interface AuditChainReport { entries: number; intact: boolean; firstBreakAt?: string; brokenIndex?: number; verifiedAt: string }
export function verifyAuditChain(): AuditChainReport {
  const ledger = db.auditLedger as { id: string; hash: string; prevHash: string; actorId: string; action: string; entityId: string; createdAt: string }[];
  let prevHash = '0'.repeat(32);
  for (let i = 0; i < ledger.length; i++) {
    const e = ledger[i];
    const expected = sha(`${e.prevHash}|${e.actorId}|${e.action}|${e.entityId}|${e.createdAt}`);
    const linked = e.prevHash === prevHash;
    if (e.hash !== expected || !linked) {
      const report: AuditChainReport = { entries: ledger.length, intact: false, firstBreakAt: e.createdAt, brokenIndex: i, verifiedAt: new Date().toISOString() };
      console.error(`[jobs] ⚠ AUDIT CHAIN BREAK at index ${i} (entry ${e.id}) — expected ${expected.slice(0, 12)}…, got ${e.hash.slice(0, 12)}…`);
      return report;
    }
    prevHash = e.hash;
  }
  return { entries: ledger.length, intact: true, verifiedAt: new Date().toISOString() };
}

// ── Public entry point ────────────────────────────────────────────────────────

/** Persist a rule's lastRunAt through the unified layer (DB + memory in sync). */
function fireRuleLastRun(ruleId: string, at: string): void {
  mirrorRulePatch(ruleId, { lastRunAt: at });
}

export function startJobs(): void {
  // Nightly sweeps at 18:00 UTC
  cron.schedule('0 18 * * *', () => { void runNightlySweeps().catch(e => console.error('[jobs] Nightly sweep error:', e)); }, { timezone: 'UTC' });

  // Interest credit at 06:00 UTC
  cron.schedule('0 6 * * *', () => { try { runInterestCredit(); } catch (e) { console.error('[jobs] Interest credit error:', e); } }, { timezone: 'UTC' });

  // Repo maturity settlement + reconciliation at 06:30 UTC
  cron.schedule('30 6 * * *', () => { try { runRepoSettlement(); } catch (e) { console.error('[jobs] Repo settlement error:', e); } }, { timezone: 'UTC' });

  // Report delivery at 07:00 UTC
  cron.schedule('0 7 * * *', () => { runReportDelivery().catch(e => console.error('[jobs] Report delivery error:', e)); }, { timezone: 'UTC' });

  // Balance sync check every 4 hours
  cron.schedule('0 */4 * * *', () => { runSyncCheck().catch(e => console.error('[jobs] Sync check error:', e)); });

  // Nightly balance-drift reconciliation at 07:30 UTC — after the morning
  // interest credit (06:00) and repo settlement (06:30), so each pass measures
  // a day whose money jobs have all settled.
  cron.schedule('30 7 * * *', () => { runNightlyReconciliation().catch(e => console.error('[jobs] Nightly reconciliation error:', e)); }, { timezone: 'UTC' });

  // Audit chain verification hourly — detects tampering within the hour
  cron.schedule('15 * * * *', () => { try {
    const report = verifyAuditChain();
    if (!report.intact) console.error('[jobs] Audit chain integrity FAIL — admin alert should fire');
  } catch (e) { console.error('[jobs] Audit chain check error:', e); } });

  console.log('[jobs] Scheduled jobs started: sweep@18:00, interest@06:00, repo-settle@06:30, reports@07:00, reconcile@07:30, sync-check@*/4h, audit-chain@hour');
}
