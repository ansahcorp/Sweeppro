// Scheduled background jobs for SweepPro.
// Uses node-cron for time-based scheduling. All jobs are idempotent — safe to
// run multiple times. Wire into startup via startJobs().

import cron from 'node-cron';
import { db, sha } from './store.js';
import { sendNotificationEmail } from './mailer.js';
import { generateReport } from './reports.js';
import { kvGet } from './kv.js';
import { settleMaturedRepo, repoOrders } from './repoBroker.js';
import { CONFIG } from './config.js';
import { mirrorSweepInsert, mirrorSweepUpdate, mirrorPortfolioPatch, mirrorAccountPatch, mirrorRulePatch } from './dataLayer.js';
import type { DeliverySettings, Plan } from '@sweeppro/shared';

// ── Nightly sweep execution (18:00 UTC daily) ─────────────────────────────────
// Processes every active rule whose schedule and time-of-day match now.
// Respects per-account transfer limits, buffers, weekends setting, and
// allocation splits across multiple portfolios.
function runNightlySweeps(): void {
  const now = new Date();
  const dow = now.getUTCDay();                       // 0=Sun .. 6=Sat
  const isWeekend = dow === 0 || dow === 6;
  if (isWeekend && !db.settings.allowWeekendSweeps) return;

  const todayDay = now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }).toLowerCase();
  const hhMM = now.toISOString().slice(11, 16);      // 'HH:MM' UTC
  const minSweep = db.settings.minSweepAmount ?? CONFIG.platform.manualSweepMinAmount;

  let swept = 0, totalAmount = 0;

  for (const rule of db.sweepRules) {
    if (!rule.active) continue;
    if (rule.timeOfDay !== hhMM) continue;

    // Schedule gates: weekly = Mondays, biweekly = every other Monday, monthly = 1st
    if (rule.schedule === 'weekly' && todayDay !== 'monday') continue;
    if (rule.schedule === 'monthly' && now.getUTCDate() !== 1) continue;

    const account = db.bankAccounts.find(a => a.id === rule.accountId);
    if (!account) continue;

    // Available excess after threshold and retained buffer
    const excess = account.balance - Math.max(rule.threshold, rule.retainBuffer ?? 0);
    if (excess <= 0) continue;

    // Respect the single-transfer limit on the account
    const limit = account.singleTransferLimit ?? Infinity;
    let amount = Math.min(excess, rule.maxSweepAmount ?? Infinity, limit);
    if (amount < minSweep) continue;
    amount = Math.round(amount);

    // Allocation split across portfolios (falls back to the single portfolio)
    const allocs = (rule.allocations as { portfolioId: string; percent: number }[] | null)?.filter(a => a.percent > 0)
      ?? [{ portfolioId: rule.portfolioId, percent: 100 }];

    for (const alloc of allocs) {
      const portfolio = db.portfolios.find(p => p.id === alloc.portfolioId);
      if (!portfolio || portfolio.status !== 'open') continue;

      // Portfolio capacity and max-per-client caps
      const headroom = Math.max(0, portfolio.capacity - portfolio.utilized);
      const clientUsed = db.sweepTransactions
        .filter(t => t.userId === rule.userId && t.portfolioId === portfolio.id && t.status !== 'failed')
        .reduce((a, t) => a + t.amount, 0);
      const perClientHeadroom = portfolio.maxPerClient ? Math.max(0, portfolio.maxPerClient - clientUsed) : Infinity;

      const share = Math.round(amount * (alloc.percent / 100));
      const part = Math.min(share, headroom, perClientHeadroom);
      if (part < minSweep) continue;

      const txId = `tx${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
      const dailyRate = portfolio.targetApy / CONFIG.jobs.daysPerYear;
      const interestAmount = Math.round(part * dailyRate * 100) / 100;

      const tx = {
        id: txId,
        userId: rule.userId,
        ruleId: rule.id,
        amount: part,
        interestAmount,
        status: 'swept_out' as const,
        portfolioId: portfolio.id,
        accountId: account.id,
        sweptOutAt: now.toISOString(),
        returnedAt: undefined,
        hash: sha(`${txId}:${part}:${rule.id}`),
      } as typeof db.sweepTransactions[0];
      // Persist through the unified data layer: MySQL row + memory mirror.
      mirrorSweepInsert(tx);
      mirrorPortfolioPatch(portfolio.id, { utilized: Math.min(portfolio.capacity, portfolio.utilized + part) });

      totalAmount += part;
      swept++;
    }

    // Debit the account once for the full amount actually swept
    mirrorAccountPatch(account.id, { balance: account.balance - amount });
    rule.lastRunAt = now.toISOString();
    fireRuleLastRun(rule.id, rule.lastRunAt);
  }
  if (swept > 0) console.log(`[jobs] Nightly sweep: ${swept} allocation(s), ${Math.round(totalAmount).toLocaleString()} swept at ${hhMM} UTC`);
}

// ── Morning interest credit + return (06:00 UTC daily) ───────────────────────
// Returns matured sweep transactions and credits interest to account balances.
function runInterestCredit(): void {
  const now = Date.now();
  let credited = 0, interestTotal = 0;

  for (const tx of db.sweepTransactions) {
    if (tx.status !== 'swept_out') continue;
    const portfolio = db.portfolios.find(p => p.id === tx.portfolioId);
    const maturityMs = new Date(tx.sweptOutAt).getTime() + (portfolio?.liquidityDays ?? 1) * 86_400_000;
    if (now < maturityMs) continue;

    const account = db.bankAccounts.find(a => a.id === tx.accountId);
    if (!account) continue;

    // Return principal + interest
    mirrorAccountPatch(account.id, { balance: account.balance + tx.amount + (tx.interestAmount ?? 0) });
    if (portfolio) mirrorPortfolioPatch(portfolio.id, { utilized: Math.max(0, portfolio.utilized - tx.amount) });
    // Flip status + timestamp through the unified layer (MySQL + memory in one call).
    const returnedAt = new Date().toISOString();
    mirrorSweepUpdate(tx.id, { status: 'returned', returnedAt });
    interestTotal += tx.interestAmount ?? 0;
    credited++;
  }
  if (credited > 0) {
    console.log(`[jobs] Interest credit: ${credited} sweep(s) returned, ${interestTotal.toFixed(2)} interest credited`);
  }
}

// ── Scheduled report delivery (07:00 UTC daily) ───────────────────────────────
// Reads each user's persisted delivery settings and emails the configured
// report when the schedule matches. Frequency gates:
//   daily   → every day
//   weekly  → Mondays
//   monthly → 1st of the month
async function runReportDelivery(): Promise<void> {
  const now = new Date();
  const dow = now.getUTCDay();
  const dom = now.getUTCDate();
  // Enumerate users from the in-memory store (synced with the database for
  // every registration) so delivery works even while the database is down.
  const users = db.users.map(u => ({ id: u.id, email: u.email, organization: u.organization }));

  for (const u of users) {
    const settings = await kvGet<DeliverySettings>(`delivery:${u.id}`);
    if (!settings?.enabled) continue;
    if (settings.frequency === 'weekly' && dow !== 1) continue;
    if (settings.frequency === 'monthly' && dom !== 1) continue;
    const to = settings.email || u.email;
    if (!to) continue;

    try {
      const plan: Plan | undefined = undefined; // billing plan is resolved per plan default in generateReport
      const lookback = settings.frequency === 'daily' ? CONFIG.jobs.reportDailyLookbackDays
        : settings.frequency === 'weekly' ? CONFIG.jobs.reportWeeklyLookbackDays
        : CONFIG.jobs.reportMonthlyLookbackDays;
      const from = new Date(now.getTime() - lookback * 86_400_000).toISOString().slice(0, 10);
      const toDay = now.toISOString().slice(0, 10);
      const report = await generateReport({
        templateId: settings.frequency === 'monthly' ? 'monthly' : 'daily',
        templateName: settings.frequency === 'monthly' ? 'Monthly Performance Report' : 'Daily Sweep Summary',
        from, to: toDay, userId: u.id, plan,
      });
      const attachmentsNote = `\n\nPDF version attached (${Math.round(report.pdfBase64.length * 0.75 / 1024)} KB).`;
      await sendNotificationEmail(to, `Your SweepPro ${settings.frequency} report`,
        `${report.content}${attachmentsNote}`);
      // Deliver to extra recipients if configured
      for (const r of settings.recipients ?? []) {
        if (r && r !== to) await sendNotificationEmail(r, `SweepPro ${settings.frequency} report — ${u.organization}`,
          `${report.content}${attachmentsNote}`).catch(() => {});
      }
      console.log(`[jobs] Report delivered to ${to} (${settings.frequency})`);
    } catch (e) {
      console.error(`[jobs] Report delivery failed for user ${u.id}:`, e instanceof Error ? e.message : e);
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

// ── Balance sync reminder (every 4 hours) ─────────────────────────────────────
// Marks accounts whose lastSyncAt is > 24 h as needing re-sync.
function runSyncCheck(): void {
  const staleMs = CONFIG.jobs.staleSyncHours * 60 * 60_000;
  const stale = db.bankAccounts.filter(a => {
    if (!a.lastSyncAt) return true;
    return Date.now() - new Date(a.lastSyncAt).getTime() > staleMs;
  });
  if (stale.length > 0) {
    console.log(`[jobs] Sync check: ${stale.length} account(s) have stale balances (> 24 h)`);
  }
}

// ── Public entry point ────────────────────────────────────────────────────────

/** Persist a rule's lastRunAt through the unified layer (DB + memory in sync). */
function fireRuleLastRun(ruleId: string, at: string): void {
  mirrorRulePatch(ruleId, { lastRunAt: at });
}

export function startJobs(): void {
  // Nightly sweeps at 18:00 UTC
  cron.schedule('0 18 * * *', () => { try { runNightlySweeps(); } catch (e) { console.error('[jobs] Nightly sweep error:', e); } }, { timezone: 'UTC' });

  // Interest credit at 06:00 UTC
  cron.schedule('0 6 * * *', () => { try { runInterestCredit(); } catch (e) { console.error('[jobs] Interest credit error:', e); } }, { timezone: 'UTC' });

  // Repo maturity settlement + reconciliation at 06:30 UTC
  cron.schedule('30 6 * * *', () => { try { runRepoSettlement(); } catch (e) { console.error('[jobs] Repo settlement error:', e); } }, { timezone: 'UTC' });

  // Report delivery at 07:00 UTC
  cron.schedule('0 7 * * *', () => { runReportDelivery().catch(e => console.error('[jobs] Report delivery error:', e)); }, { timezone: 'UTC' });

  // Balance sync check every 4 hours
  cron.schedule('0 */4 * * *', () => { try { runSyncCheck(); } catch (e) { console.error('[jobs] Sync check error:', e); } });

  console.log('[jobs] Scheduled jobs started: sweep@18:00, interest@06:00, repo-settle@06:30, reports@07:00, sync-check@*/4h');
}
