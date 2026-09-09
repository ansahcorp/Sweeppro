// Status alerting for admins.
//
// Periodically evaluates the system-status aggregator (same engine that powers
// the admin Health page) and raises notifications when the platform degrades:
//
//   - overall: operational → baseline/degraded (or score drops ≥ 15 points)
//   - any subsystem slipping to 'baseline' / 'unconfigured' from live
//   - recovery: overall returns to operational (single recovery notification)
//
// Delivery: in-app notifications to every admin (appears in their bell + the
// Health page) and email to each admin address when SMTP is configured.
//
// Alert discipline: one open incident at a time; while an incident is open,
// repeated evaluations refresh its severity instead of spamming. Closing fires
// exactly one recovery message. State is kept in memory (restart = fresh), and
// an alert is never raised during the first grace period after boot.

import type { SystemStatusReport } from '@sweeppro/shared';
import { buildSystemStatus } from './systemStatus.js';
import { db } from './store.js';
import { sendNotificationEmail } from './mailer.js';
import { logger } from './logger.js';

const CHECK_INTERVAL_MS = Number(process.env.STATUS_ALERT_INTERVAL_MS ?? 5 * 60_000);
const GRACE_PERIOD_MS = 60_000; // ignore the cold-boot window (FX/market warm-up)
const SCORE_DROP_THRESHOLD = 15;

interface Incident {
  openedAt: string;
  worstScore: number;
  degradedSubsystems: string[];
  overall: SystemStatusReport['overall'];
}

let openIncident: Incident | null = null;
let lastScore: number | null = null;
let timer: NodeJS.Timeout | null = null;

function adminUsers(): { id: string; email: string; name: string }[] {
  return db.users
    .filter(u => u.role === 'admin')
    .map(u => ({ id: u.id, email: u.email, name: u.name }));
}

function notifyAdmins(title: string, detail: string): void {
  for (const a of adminUsers()) {
    // In-app: through the same notification pipeline user alerts flow
    // (wired by index.ts at boot, before the first evaluation runs).
    pushInApp(a.id, 'alert', title, detail);
    // Email when the mailer is configured (falls back to console logging otherwise).
    void sendNotificationEmail(a.email, title, detail).catch(() => {});
  }
}

function pushInApp(userId: string, kind: import('@sweeppro/shared').AppNotification['kind'], title: string, detail: string): void {
  const wire = (globalThis as { __sweepNotify?: (userId: string, kind: import('@sweeppro/shared').AppNotification['kind'], title: string, detail: string) => void }).__sweepNotify;
  wire?.(userId, kind, title, detail);
}

/** Wire the notify function so in-app alerts reach the same store user alerts use. */
export function wireStatusNotify(fn: (userId: string, kind: import('@sweeppro/shared').AppNotification['kind'], title: string, detail: string) => void): void {
  (globalThis as { __sweepNotify?: unknown }).__sweepNotify = fn;
}

function summarize(r: SystemStatusReport): string {
  const worst = r.subsystems
    .filter(s => s.mode !== 'live')
    .map(s => `${s.label}: ${s.mode}`)
    .join(', ');
  return `Status ${r.overall} (score ${r.score}/100). Non-live subsystems: ${worst || 'none'}.`;
}

async function evaluateOnce(injected?: SystemStatusReport): Promise<void> {
  // Injected reports (tests) bypass the grace period and the aggregator.
  if (!injected && process.uptime() * 1000 < GRACE_PERIOD_MS) return;
  let report: SystemStatusReport;
  if (injected) {
    report = injected;
  } else {
    try {
      report = await buildSystemStatus();
    } catch (e) {
      logger.warn({ err: e }, '[statusAlerts] evaluation failed');
      return;
    }
  }

  const now = new Date().toISOString();
  const degraded = report.subsystems.filter(s => s.mode === 'baseline' || s.mode === 'unconfigured').map(s => s.key);
  const scoreDropped = lastScore != null && lastScore - report.score >= SCORE_DROP_THRESHOLD;
  const isDegraded = report.overall !== 'operational' || scoreDropped;

  if (isDegraded && !openIncident) {
    openIncident = { openedAt: now, worstScore: report.score, degradedSubsystems: degraded, overall: report.overall };
    const reason = scoreDropped && report.overall === 'operational'
      ? `Health score dropped ${lastScore} → ${report.score}`
      : `Overall status is ${report.overall}`;
    notifyAdmins(
      `System status: ${report.overall}`,
      `${reason} at ${now}. ${summarize(report)}`,
    );
    logger.warn({ overall: report.overall, score: report.score }, '[statusAlerts] incident opened');
  } else if (isDegraded && openIncident) {
    // Incident continues: track the worst score, refresh the degraded set.
    openIncident.worstScore = Math.min(openIncident.worstScore, report.score);
    openIncident.degradedSubsystems = degraded;
    openIncident.overall = report.overall;
  } else if (!isDegraded && openIncident) {
    const durationMin = Math.max(1, Math.round((Date.now() - new Date(openIncident.openedAt).getTime()) / 60_000));
    notifyAdmins(
      'System status: recovered',
      `Platform returned to operational at ${now} after ~${durationMin} min (worst score ${openIncident.worstScore}/100). ${summarize(report)}`,
    );
    openIncident = null;
  }
  lastScore = report.score;
}

/** Start the background evaluation loop (no-op in tests). */
export function startStatusAlerts(): void {
  if (process.env.NODE_ENV === 'test') return;
  if (timer) return;
  // First evaluation after the grace period, then on the interval.
  timer = setInterval(() => { void evaluateOnce(); }, CHECK_INTERVAL_MS);
  timer.unref();
  setTimeout(() => { void evaluateOnce(); }, GRACE_PERIOD_MS + 5_000).unref();
}

/** Test hook: run one evaluation synchronously, optionally with an injected report. */
export async function evaluateStatusOnce(report?: SystemStatusReport): Promise<void> {
  await evaluateOnce(report);
}

/** Test hook: current incident state. */
export function statusIncident(): Incident | null {
  return openIncident;
}
