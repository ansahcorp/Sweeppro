// Admin System Status aggregator.
//
// Introspects every subsystem that has a real engine with a deterministic
// fallback and reports whether the platform is currently running on LIVE
// data (live API keys configured, live market/FX feeds reachable) or on the
// documented BASELINE fallback - plus runtime health of the API process.
//
// Every entry names its engine and what would make it go live, so admins can
// see at a glance exactly what is real and what needs credentials.

import type { SystemStatusReport, SystemSubsystemStatus } from '@sweeppro/shared';
import { prisma } from './prisma.js';
import { db } from './store.js';
import { fxStatus } from './fx.js';
import { getRepoMarketSnapshot } from './repoMarket.js';
import { providerConfigured, getCredential } from './providerConfig.js';
import { diditConfigured } from './didit.js';
import { personaConfigured } from './persona.js';
import { stripeConfigured } from './features.js';
import { bnyMode } from './bnyMellon.js';
import { myStocksConfigured } from './mystocksClient.js';
import { webPushConfigured } from './push.js';

function nodeEnv(): string {
  return process.env.NODE_ENV ?? 'development';
}

/** Fire a probe, never throwing - failures become a 'baseline' result. */
async function probe<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/** Sweeps execute on demand (manual sweeps, scheduled-rule submissions, retries). */
function lastSweepAt(): string | undefined {
  const times = db.sweepTransactions
    .map(s => new Date(s.sweptOutAt).getTime())
    .filter(t => Number.isFinite(t));
  if (times.length === 0) return undefined;
  return new Date(Math.max(...times)).toISOString();
}

export async function buildSystemStatus(): Promise<SystemStatusReport> {
  // ── Runtime ────────────────────────────────────────────────────────────────
  const mu = process.memoryUsage();
  const runtime = {
    uptimeSeconds: Math.round(process.uptime()),
    heapUsedMb: Math.round(mu.heapUsed / 1048576),
    heapTotalMb: Math.round(mu.heapTotal / 1048576),
    rssMb: Math.round(mu.rss / 1048576),
    nodeVersion: process.version,
    environment: nodeEnv(),
  };

  // ── Database ──────────────────────────────────────────────────────────────
  const database = await probe(async () => {
    await prisma.$queryRaw`SELECT 1`;
    return 'MySQL (Prisma) - connected';
  });
  const dbStatus: SystemSubsystemStatus = database.ok
    ? { key: 'database', label: 'Database (MySQL)', mode: 'live', detail: database.value }
    : { key: 'database', label: 'Database (MySQL)', mode: 'baseline', detail: 'Unreachable - the app is running on the in-memory store (data resets on restart)' };

  // ── FX rates ──────────────────────────────────────────────────────────────
  const fx = fxStatus();
  const fxStatusEntry: SystemSubsystemStatus = {
    key: 'fx', label: 'FX Rates', mode: fx.source === 'live' ? 'live' : 'baseline',
    detail: fx.source === 'live'
      ? `Live reference mid rates (open.er-api.com), ${fx.currencies} currencies, 1h cache`
      : 'Offline static baseline table (live feed unreachable) - every conversion is still FX-correct, just not market-fresh',
    asOf: fx.fetchedAt,
  };

  // ── Repo market data ──────────────────────────────────────────────────────
  const market = await probe(() => getRepoMarketSnapshot());
  const marketEntry: SystemSubsystemStatus = market.ok
    ? {
        key: 'repo_market', label: 'Repo Market Data',
        mode: market.value.stale ? 'baseline' : 'live',
        detail: market.value.stale
          ? `Serving last-good snapshot (${market.value.sources.filter(s => s.status === 'ok').length}/${market.value.sources.length} sources reachable) - feeds are republished daily, staleness is normal intraday`
          : `Live: ${market.value.sources.filter(s => s.status === 'ok').map(s => s.name).join(', ') || 'NY Fed / OFR / BOC'}`,
        asOf: market.value.fetchedAt,
      }
    : { key: 'repo_market', label: 'Repo Market Data', mode: 'baseline', detail: 'All market sources failed and no prior snapshot - repo pricing falls back to documented anchor rates' };

  // ── Integrations (credential-gated) ───────────────────────────────────────
  // Readiness resolves through the provider store first (Admin → Integrations)
  // then env fallbacks — the same contract the live paths use, so this panel
  // can't claim 'live' for a provider whose credentials only half-exist.
  const kycLive = diditConfigured() || personaConfigured();
  const bankingLive = providerConfigured('plaid') || providerConfigured('salt_edge') || providerConfigured('mono');
  const accountingLive = ['quickbooks', 'xero', 'sage', 'freshbooks', 'zoho'].some(p => providerConfigured(p));
  const integrations: SystemSubsystemStatus[] = [
    {
      key: 'kyc', label: 'Identity Verification (Didit / Persona)',
      mode: kycLive ? 'live' : 'unconfigured',
      detail: kycLive
        ? `Live KYC/AML engine${diditConfigured() ? ' (Didit)' : ''}${personaConfigured() ? ' (Persona)' : ''} - sessions, hosted verification, and webhook decisions active`
        : 'No KYC provider credentials - verification page is disabled and onboarding identity checks route to manual review',
    },
    {
      key: 'payments', label: 'Payments (Stripe)',
      mode: stripeConfigured() ? 'live' : 'unconfigured',
      detail: stripeConfigured()
        ? 'Live Checkout + webhook subscription billing'
        : 'Keys not set - billing runs in demo mode (plan changes apply without charge)',
    },
    {
      key: 'custody', label: 'Custody & Transfers (BNY Mellon)',
      mode: bnyMode() === 'live' ? 'live' : 'unconfigured',
      detail: bnyMode() === 'live'
        ? 'BNY OAuth2 credentials configured - account validation, transfers and FX run against the BNY API'
        : 'BNY credentials not set - custody balances/transfers run on the simulated desk',
    },
    {
      key: 'brokerage', label: 'Brokerage (MyStocks Africa)',
      mode: myStocksConfigured() ? 'live' : 'unconfigured',
      detail: myStocksConfigured()
        ? `MyStocks partner API active (${getCredential('mystocks', 'env') === 'production' ? 'production' : 'sandbox'} base)`
        : 'MyStocks partner key not set - wallet/trading rail is unavailable',
    },
    {
      key: 'accounting', label: 'Accounting Sync (QB / Xero / Sage / FreshBooks / Zoho)',
      mode: accountingLive ? 'live' : 'unconfigured',
      detail: accountingLive
        ? 'At least one accounting OAuth connection is configured - books sync serves live balances'
        : 'No accounting provider credentials - bookkeeping serves the simulated books',
    },
    {
      key: 'email', label: 'Email (SMTP)',
      mode: process.env.SMTP_HOST ? 'live' : 'baseline',
      detail: process.env.SMTP_HOST
        ? `SMTP delivery via ${process.env.SMTP_HOST}`
        : 'SMTP_HOST not set - all email is logged to the outbox instead of delivered',
    },
    {
      key: 'sms', label: 'SMS (Twilio)',
      mode: process.env.TWILIO_ACCOUNT_SID ? 'live' : 'unconfigured',
      detail: process.env.TWILIO_ACCOUNT_SID
        ? 'Twilio SMS delivery active'
        : 'Credentials not set - SMS codes and notifications log to console',
    },
    {
      key: 'banking', label: 'Bank Aggregation',
      mode: bankingLive ? 'live' : 'unconfigured',
      detail: bankingLive
        ? 'Open-banking sessions available (Plaid / Salt Edge / Mono configured)'
        : 'Aggregator credentials not set - accounts link manually or via the demo connector',
    },
    {
      key: 'push', label: 'Web Push',
      mode: webPushConfigured() ? 'live' : 'unconfigured',
      detail: webPushConfigured()
        ? 'VAPID keys configured - browser push notifications active'
        : 'VAPID keys not set - push subscriptions cannot be delivered',
    },
  ];

  const subsystems = [dbStatus, fxStatusEntry, marketEntry, ...integrations];

  // ── Overall + score ──────────────────────────────────────────────────────
  // Degraded if the database fell back to memory; baseline when any real
  // engine is running on fallback data; otherwise operational.
  const live = subsystems.filter(s => s.mode === 'live').length;
  const score = Math.round((live / subsystems.length) * 100);
  const overall: SystemStatusReport['overall'] = dbStatus.mode === 'baseline'
    ? 'degraded'
    : marketEntry.mode === 'baseline' || fx.source !== 'live'
      ? 'baseline'
      : 'operational';

  const lastSweep = lastSweepAt();
  return {
    overall,
    runtime,
    subsystems,
    score,
    generatedAt: new Date().toISOString(),
    ...(lastSweep ? { lastSweepAt: lastSweep } : {}),
  };
}
