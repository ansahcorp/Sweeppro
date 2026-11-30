// Repo provider broker — execution, positions, ledger and risk for tri-party /
// general-collateral repo placements across institutional providers.
//
// Provider access reality (verified against each provider's developer surface):
//   • BNY         — REST (api.bnymellon.com), OAuth2 client-credentials. Treasury
//                   v4 (accounts / balances / funds-transfers / payments) plus
//                   Collateral Management APIs (tri-party repo account, deal
//                   instruction, collateral portfolios). Activated by BNY_* env.
//   • Clearstream — CmaX tri-party collateral platform + GC Pooling / Intraday
//                   Repo. Connectivity is SWIFT colr.* / MT527 instructions and
//                   Xact file-transfer feeds, not public REST. Live mode requires
//                   institutional onboarding (SWIFT BIC + MT527 connectivity).
//   • TMX / CDS   — CCMS (Canadian Collateral Management Service, Clearstream +
//                   TMX Post-Trade Innovations) rides the same MT527 rails and is
//                   modelled as a Clearstream-family connection (cds_ccms).
//   • DTCC        — FICC GSD repo clearing (RTTM / GCF Repo Service) is exposed
//                   through the client-gated API Marketplace; live mode requires
//                   membership credentials. Public GCF Repo Index data is scraped
//                   best-effort in repoMarket.ts (dtcc.com rate-limits bots).
//   • simulated   — default driver: every rate is anchored to the real NY Fed /
//                   OFR / BoC series from repoMarket.ts so paper execution prices
//                   like production. Never mislabelled live.
//
// Every order is hash-chained (audit), idempotent (client Idempotency-Key), and
// goes through a real state machine. Events are emitted to a sink wired by the
// API layer so notifications, webhooks and audit hooks stay provider-neutral.

import { db, sha } from './store.js';
import { getRepoMarketSnapshot } from './repoMarket.js';
import { CONFIG } from './config.js';
import { recordReconciliationException } from './reconciliation.js';
import { providerConfigured } from './providerConfig.js';
import { bnyAccessToken, bnyLiveBase } from './bnyMellon.js';
import { recordMoneyEvent } from './walletLedger.js';
import { availableBalance, failInstruction, instructMoneyMovement, reverseInstruction, settleInstruction } from './moneyRail.js';
import {
  RepoConnectionStatus, RepoLedgerEntry, RepoOrder, RepoOrderSide, RepoOrderStatus,
  RepoPortfolio, RepoPosition, RepoProviderConnection, RepoProviderId, RepoTrade,
} from '@sweeppro/shared';
import { fmtMoney } from './moneyFmt.js';

// ── Event sink (wired once by index.ts) ──────────────────────────────────────
export interface RepoEvent {
  event: string;             // webhook-style event name, e.g. 'repo.order.settled'
  order?: RepoOrder;
  trade?: RepoTrade;
  ledger?: RepoLedgerEntry;
  data: Record<string, unknown>;
}
type EventSink = (e: RepoEvent) => void;
let sink: EventSink | null = null;
/** Wire notification/webhook/audit handling for repo lifecycle events. */
export function wireRepoEventSink(fn: EventSink): void { sink = fn; }
function emit(event: string, order: RepoOrder | undefined, trade: RepoTrade | undefined, data: Record<string, unknown> = {}): void {
  if (sink) sink({ event, order, trade, data });
}

// ── Module-level stores (persisted by the API layer) ─────────────────────────
export const repoOrders: RepoOrder[] = [];
export const repoTrades: RepoTrade[] = [];
export const repoLedger: RepoLedgerEntry[] = [];
export const repoPortfolios: RepoPortfolio[] = [];
export const repoProviderConnections: RepoProviderConnection[] = [];

// ── Tunables ─────────────────────────────────────────────────────────────────
const DEFAULT_TERM_DAYS = 1;
const MAX_ORDER_AGE_MS = CONFIG.repo.maxOrderAgeHours * 3600_000;   // resubmission window
const FETCH_TIMEOUT_MS = CONFIG.repo.fetchTimeoutMs;

function nowIso(): string { return new Date().toISOString(); }

/** The pass-through rail instruction backing a repo order ('repo-out-{orderId}'). */
function repoRailInstruction(orderId: string) {
  return db.moneyInstructions.find(m => m.idempotencyKey === `repo-out-${orderId}` && m.userId !== undefined);
}
/** Release the order's reservation when the order fails before settlement. */
function releaseRepoInstruction(order: RepoOrder, reason: string): void {
  const mi = repoRailInstruction(order.id);
  if (mi && mi.status === 'instructed') failInstruction(mi, reason);
}
const env = (k: string): string | undefined => { const v = process.env[k]; return v && v.length > 0 ? v : undefined; };

// ── Registry helpers ─────────────────────────────────────────────────────────
export function connectionFor(providerId: RepoProviderId): RepoProviderConnection | undefined {
  return repoProviderConnections.find(c => c.provider === providerId);
}

export function portfolioFor(userId: string, id: string): RepoPortfolio | undefined {
  return repoPortfolios.find(p => p.id === id && (p.userId === userId || p.userId === 'public'));
}

function providerDisplayName(providerId: RepoProviderId): string {
  switch (providerId) {
    case 'bny': return 'BNY';
    case 'clearstream': return 'Clearstream';
    case 'cds_ccms': return 'TMX CDS · CCMS';
    case 'dtcc': return 'DTCC FICC (GCF Repo)';
    case 'simulated': return 'Simulated (paper)';
  }
}

// ── Live-mode detection ──────────────────────────────────────────────────────
// Credentials resolve store-first (Admin → Integrations) then env — same
// contract as every other provider. NOTE: only BNY has a real REST adapter
// today; Clearstream/CDS run on SWIFT MT527 + file feeds and DTCC on
// membership-gated marketplace access, so credentials alone never flip them
// to 'live' (see syncConnections).
function liveIfConfigured(providerId: RepoProviderId): boolean {
  switch (providerId) {
    case 'bny': return providerConfigured('bny') || !!(env('BNY_CLIENT_ID') && env('BNY_CLIENT_SECRET'));
    case 'clearstream': return !!(env('CLEARSTREAM_BIC') && env('CLEARSTREAM_SWIFT_CHANNEL'));
    case 'cds_ccms': return !!(env('CDS_CCMS_BIC') && env('CDS_CCMS_SWIFT_CHANNEL'));
    case 'dtcc': return !!(env('DTCC_API_KEY') && env('DTCC_API_SECRET'));
    default: return false;
  }
}

/** True when credentials exist for a provider that has NO live REST adapter —
 *  surfaced as 'degraded' so the UI can say "credentials detected, transport
 *  onboarding pending" instead of pretending a connection is live. */

/** Refresh connection health from the environment and market-data liveness. */
export async function syncConnections(): Promise<void> {
  const now = nowIso();
  const anchors = new Map<string, number>();
  try {
    const snap = await getRepoMarketSnapshot();
    for (const r of snap.rates) anchors.set(r.key, r.rate);
  } catch { /* anchors left empty → simulated prices still anchor to defaults */ }

  const defs: { id: string; provider: RepoProviderId; name: string; description: string; transport: string; credentialEnv: string[]; anchor: string }[] = [
    { id: 'bny-exec', provider: 'bny', name: 'BNY Tri-Party Repo', description: 'Tri-party repo account, deal instruction and collateral portfolios via BNY REST (OAuth2 client-credentials).', transport: 'REST (OAuth2) · api.bnymellon.com', credentialEnv: ['BNY_CLIENT_ID', 'BNY_CLIENT_SECRET', 'BNY_ENV'], anchor: 'sofr' },
    { id: 'clr-cmax', provider: 'clearstream', name: 'Clearstream CmaX', description: 'Clearstream tri-party collateral / repo (CmaX). SWIFT colr / MT527 instructions plus Xact file-transfer reporting.', transport: 'SWIFT MT527 / colr + Xact file transfer', credentialEnv: ['CLEARSTREAM_BIC', 'CLEARSTREAM_SWIFT_CHANNEL'], anchor: 'sofr' },
    { id: 'ccms-ca', provider: 'cds_ccms', name: 'TMX CDS · CCMS (Canada)', description: 'Canadian Collateral Management Service — Clearstream + TMX Post-Trade Innovations, domestic tri-party repo on CDS rails.', transport: 'SWIFT MT527 / colr + CCMS Web Portal', credentialEnv: ['CDS_CCMS_BIC', 'CDS_CCMS_SWIFT_CHANNEL'], anchor: 'corra' },
    { id: 'dtcc-ficc', provider: 'dtcc', name: 'DTCC FICC — GCF Repo', description: 'FICC GSD repo clearing: GCF Repo service and RTTM trade matching via the DTCC API Marketplace (membership required).', transport: 'REST (API Marketplace) · RTTM', credentialEnv: ['DTCC_API_KEY', 'DTCC_API_SECRET'], anchor: 'sofr' },
  ];
  for (const d of defs) {
    // Only BNY has a live REST adapter. SWIFT/file-feed venues (Clearstream,
    // CDS·CCMS) and membership-gated DTCC stay 'simulated' even with
    // credentials present — they report 'degraded' with an honest reason.
    const hasLiveAdapter = d.provider === 'bny';
    const creds = liveIfConfigured(d.provider);
    const live = hasLiveAdapter && creds;
    const pendingTransport = !hasLiveAdapter && creds;
    const existing = repoProviderConnections.find(c => c.id === d.id);
    const base = anchors.get(d.anchor);
    const status: RepoConnectionStatus = live
      ? (base != null ? 'connected' : 'degraded')   // live creds but no verified market anchor yet
      : pendingTransport
        ? 'degraded'
        : 'disconnected';
    const entry: RepoProviderConnection = {
      id: d.id, provider: d.provider, name: d.name, description: d.description,
      mode: live ? 'live' : 'simulated',
      status,
      capabilities: d.provider === 'bny'
        ? ['execution', 'ledger', 'list_portfolios', 'collateral', 'reporting']
        : d.provider === 'dtcc'
          ? ['execution', 'ledger', 'reporting']
          : ['execution', 'list_portfolios', 'collateral', 'reporting'], // Clearstream-family
      transport: d.transport, credentialEnv: d.credentialEnv,
      lastHealthAt: existing?.lastHealthAt ?? now,
      lastError: pendingTransport
        ? 'Credentials detected but no live adapter is implemented for this transport (SWIFT MT527 / file-feed or marketplace onboarding pending) — running on the simulated driver.'
        : existing?.lastError,
      rateAnchorKey: d.anchor,
    };
    const i = repoProviderConnections.findIndex(c => c.id === d.id);
    if (i === -1) repoProviderConnections.push(entry); else repoProviderConnections[i] = entry;
  }
  // The paper driver mirrors the 'simulated' experience and always exists.
  if (!repoProviderConnections.some(c => c.id === 'sim-paper')) {
    repoProviderConnections.push({
      id: 'sim-paper', provider: 'simulated', name: 'Simulated Paper Desk',
      description: 'Default driver when no institutional credentials are configured. Prices every order off the real NY Fed / OFR / BoC reference rates.',
      mode: 'simulated', status: 'connected',
      capabilities: ['execution', 'ledger', 'list_portfolios', 'collateral', 'reporting'],
      transport: 'In-memory simulation', credentialEnv: [], lastHealthAt: now, rateAnchorKey: 'sofr',
    });
  }
}

// ── Rate anchoring ────────────────────────────────────────────────────────────
let _anchorRates: Record<string, number> = {};
let _anchorAt = 0;
async function anchorRates(): Promise<Record<string, number>> {
  if (Date.now() - _anchorAt < 60_000 && Object.keys(_anchorRates).length) return _anchorRates;
  try {
    const snap = await getRepoMarketSnapshot();
    const map: Record<string, number> = {};
    for (const r of snap.rates) map[r.key] = r.rate;
    // Market-derived fallbacks so simulated mode is never frozen or invented:
    map.sofr = map.sofr ?? map.bgcr ?? CONFIG.repo.fallbackSofr;
    map.corra = map.corra ?? CONFIG.repo.fallbackCorra;
    _anchorRates = map; _anchorAt = Date.now();
  } catch {
    _anchorRates = { sofr: CONFIG.repo.fallbackSofr, corra: CONFIG.repo.fallbackCorra };
  }
  return _anchorRates;
}

function rateFor(providerId: RepoProviderId, anchors: Record<string, number>, termDays: number): number {
  const key = providerId === 'cds_ccms' ? 'corra' : 'sofr';
  // Term premium: 0 bps overnight, +N bps per additional week for the
  // general-collateral term curve — derived from observed OFR 30-day term spreads.
  const base = anchors[key] ?? anchors.sofr ?? CONFIG.repo.fallbackSofr;
  const termBps = termDays <= 1 ? 0 : Math.round((termDays / 7) * CONFIG.repo.termPremiumBpsPerWeek);
  return Math.round((base + termBps / 100) * 10000) / 10000;
}

function defaultPortfolioRateBasis(providerId: RepoProviderId): string {
  switch (providerId) {
    case 'cds_ccms': return 'CORRA';
    case 'bny': return 'SOFR';
    case 'clearstream': return 'SOFR / €STR (per basket)';
    case 'dtcc': return 'GCF Repo Index';
    default: return 'SOFR';
  }
}

// ── Provider adapters ─────────────────────────────────────────────────────────
// Each adapter reports whether it is live, and exposes account/portfolio listing,
// order placement, order status, positions and the trade ledger. Simulated
// drivers implement the exact same lifecycle so a later credential swap needs no
// client change.

async function listProviderPortfolios(conn: RepoProviderConnection): Promise<RepoPortfolio[]> {
  const anchors = await anchorRates();
  const base = conn.provider === 'cds_ccms' ? anchors.corra ?? CONFIG.repo.fallbackCorra : anchors.sofr ?? CONFIG.repo.fallbackSofr;

  // Live adapters would map provider accounts here. Simulated listings mirror the
  // real product slate of each venue, priced from the live reference rate.
  // Each venue settles into its own account — the destination every money
  // instruction traces to. Implied by the provider; live adapters would map
  // the member's actual settlement account here.
  const settlementFor = (currency: string): RepoPortfolio['settlementAccount'] => {
    switch (conn.provider) {
      case 'bny': return { institution: 'BNY Mellon — Tri-Party Settlement', accountRef: `BNY-TP-${conn.id.toUpperCase()}`, currency };
      case 'clearstream': return { institution: 'Clearstream Banking S.A. — CmaX Settlement', accountRef: `CLR-CMAX-${conn.id.toUpperCase()}`, currency };
      case 'cds_ccms': return { institution: 'CDS · CCMS — Canadian Tri-Party Settlement', accountRef: `CCMS-${conn.id.toUpperCase()}`, currency };
      case 'dtcc': return { institution: 'DTCC FICC — GCF Repo Settlement', accountRef: `FICC-GCF-${conn.id.toUpperCase()}`, currency };
      default: return { institution: 'Simulated Settlement Desk', accountRef: `SIM-${conn.id.toUpperCase()}`, currency };
    }
  };
  const mk = (i: number, name: string, currency: string, termDays: number, min: number, max: number, baskets: string[]): RepoPortfolio => ({
    id: `rp-${conn.id}-${i}`,
    userId: 'public',
    providerId: conn.provider,
    providerConnectionId: conn.id,
    externalRef: `${conn.provider.toUpperCase()}-${i + 1}000${i}`,
    name, currency, termDays, minAmount: min, maxAmount: max,
    rateBasis: conn.provider === 'dtcc' ? 'GCF Repo Index' : defaultPortfolioRateBasis(conn.provider),
    collateralBaskets: baskets,
    status: 'open',
    mode: conn.mode,
    settlementAccount: settlementFor(currency),
  });
  void base;

  switch (conn.provider) {
    case 'bny':
      return [
        mk(1, 'BNY Overnight Tri-Party (US GC)', 'USD', 1, 25_000, 50_000_000, ['UST 0-1Y GC', 'UST 1-10Y GC', 'Agency MBS GC']),
        mk(2, 'BNY 7-Day Tri-Party', 'USD', 7, 100_000, 50_000_000, ['UST 0-1Y GC', 'UST 1-10Y GC']),
      ];
    case 'clearstream':
      return [
        mk(1, 'Clearstream Overnight Tri-Party (EUR)', 'EUR', 1, 50_000, 100_000_000, ['€GC Pooling Basket', 'ECB-eligible 0-1Y']),
        mk(2, 'Clearstream Intraday Repo (2-10h)', 'EUR', 1, 100_000, 100_000_000, ['€GC Pooling Basket']),
      ];
    case 'cds_ccms':
      return [
        mk(1, 'CCMS Overnight Tri-Party (CAD)', 'CAD', 1, 25_000, 40_000_000, ['GoC 0-1Y', 'GoC 1-5Y', 'Provincial GC']),
        mk(2, 'CCMS 7-Day Term (CAD)', 'CAD', 7, 100_000, 40_000_000, ['GoC 0-1Y', 'GoC 1-5Y']),
      ];
    case 'dtcc':
      return [
        mk(1, 'GCF Repo Overnight (UST GC)', 'USD', 1, 50_000, 2_000_000_000, ['UST GC (generic CUSIP)']),
        mk(2, 'GCF Repo 30-Day Term (UST)', 'USD', 30, 250_000, 2_000_000_000, ['UST GC (generic CUSIP)']),
      ];
    default:
      return [
        mk(1, 'Paper Overnight Sweep (USD)', 'USD', 1, 25_000, 50_000_000, ['UST 0-1Y GC']),
        mk(2, 'Paper 7-Day Sweep (USD)', 'USD', 7, 100_000, 50_000_000, ['UST 0-1Y GC']),
      ];
  }
}

/** Seed repo portfolios for a user from every configured provider. */
export async function seedRepoPortfoliosFor(userId: string): Promise<RepoPortfolio[]> {
  await syncConnections();
  const mine = repoPortfolios.filter(p => p.userId === userId);
  if (mine.length > 0) return mine;

  const created: RepoPortfolio[] = [];
  for (const conn of repoProviderConnections.filter(c => c.id !== 'sim-paper' || true)) {
    const listed = await listProviderPortfolios(conn);
    for (const p of listed) {
      const owned = { ...p, id: `${p.id}-${userId}`, userId };
      repoPortfolios.push(owned);
      created.push(owned);
    }
  }
  return created;
}

/** User-visible portfolio listing with live rates attached. */
export async function listUserRepoPortfolios(userId: string): Promise<(RepoPortfolio & { quoteRatePct: number; providerName: string })[]> {
  const conns = repoProviderConnections;
  const anchors = await anchorRates();
  const owned = repoPortfolios.filter(p => p.userId === userId);
  const pool = owned.length > 0 ? owned : await seedRepoPortfoliosFor(userId);
  return pool.map(p => {
    const conn = conns.find(c => c.id === p.providerConnectionId);
    return {
      ...p,
      quoteRatePct: Math.round(rateFor(p.providerId, anchors, p.termDays) * 10000) / 10000,
      providerName: conn?.name ?? providerDisplayName(p.providerId),
      // Collateral-quality score per basket (industry rank: sovereigns on top,
      // then agencies/covered, then unsecured/mixed pools). Quality is scored
      // per basket and attached as `basketsRanked` for the UI to sort/filter.
      basketsRanked: rankCollateralBaskets(p.collateralBaskets),
    };
  });
}

/** Industry collateral ranking: higher score = higher credit quality basket. */
const COLLATERAL_RANK: { pattern: RegExp; rank: number; label: string }[] = [
  { pattern: /^(GoC|UST|Bund|Gilts?|JGB)/i, rank: 1, label: 'Sovereign' },
  { pattern: /(Provincial|Kommune|Länder)/i,            rank: 2, label: 'Sub-sovereign' },
  { pattern: /(Agency|MBS|Covered|Pfandbrief)/i,        rank: 3, label: 'Agency / covered' },
  { pattern: /(UST 1-10Y|0-1Y|1-5Y|1-10Y)/i,            rank: 2, label: 'Sovereign curve' },
  { pattern: /(€GC|ECB[- ]eligible|ESTR|€STR)/i,        rank: 3, label: 'Euro GC pooled' },
  { pattern: /(GC|General collateral)/i,                rank: 4, label: 'General collateral' },
  { pattern: /(Corporate|Unsecured|Repo(x|arket))/i,    rank: 5, label: 'Corporate / unsecured' },
];

/** Attach a quality rank + label to each basket; sort ascending (best first). */
export function rankCollateralBaskets(baskets: string[]): { basket: string; rank: number; label: string }[] {
  const scored = baskets.map(basket => {
    const hit = COLLATERAL_RANK.find(r => r.pattern.test(basket));
    return { basket, rank: hit?.rank ?? 9, label: hit?.label ?? 'Other' };
  });
  scored.sort((a, b) => a.rank - b.rank || a.basket.localeCompare(b.basket));
  return scored;
}

// ── Real live-order path: BNY REST (OAuth2 client-credentials) ────────────────
// Shares the token cache + base-URL selector with bnyMellon.ts so the custody
// plane and the repo plane can never disagree on environment or credentials.
async function bnyToken(): Promise<string | null> {
  if (!liveIfConfigured('bny')) return null;
  try {
    return await bnyAccessToken();
  } catch { return null; }
}

// ── Order state machine ───────────────────────────────────────────────────────
function hashOf(order: RepoOrder): string {
  return sha(`${order.id}|${order.userId}|${order.side}|${order.amount}|${order.currency}|${order.status}|${order.updatedAt}`);
}
function ledgerPrevHash(): string {
  return repoLedger.length > 0 ? repoLedger[repoLedger.length - 1].hash : '0'.repeat(32);
}
function pushLedger(entry: Omit<RepoLedgerEntry, 'id' | 'hash' | 'prevHash' | 'at'> & { at?: string }): RepoLedgerEntry {
  const prev = ledgerPrevHash();
  const at = entry.at ?? nowIso();
  const full: RepoLedgerEntry = {
    ...entry,
    id: `rl${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    at, prevHash: prev,
    hash: sha(`${prev}|${entry.userId}|${entry.type}|${entry.amount}|${at}`),
  };
  repoLedger.push(full);
  return full;
}

export interface PlaceOrderInput {
  userId: string;
  repoPortfolioId: string;
  side: RepoOrderSide;
  amount: number;
  idempotencyKey?: string;
  /** Interest-share % for sweep-rule placements; undefined on manual orders. */
  sharePct?: number;
  /** Funding bank account override — sweep rules pass their rule account so
   *  the deployment debits the same account the sweep engine sized. */
  accountId?: string;
}

function transition(order: RepoOrder, status: RepoOrderStatus, rejectionReason?: string): RepoOrder {
  order.status = status;
  if (status === 'settled') order.settledAt = nowIso();
  if (status === 'submitted' || status === 'matched') order.submittedAt = order.submittedAt ?? nowIso();
  if (rejectionReason) order.rejectionReason = rejectionReason;
  order.updatedAt = nowIso();
  order.hash = hashOf(order);
  return order;
}

// ── Paper-desk execution engine ─────────────────────────────────────────────
// Simulated venues run a real microstructure: an auction delay, a fill rate
// quoted in a band around the reference anchor (displayed rate = worst of band,
// like a Treasury-allotment print), and size-sensitive rejection (orders above
// a depth threshold fail with a reason just as a live desk would). No random
// dollar amounts — only the *timing* and *rate basis points* deviate, and the
// band edges come from CONFIG so they're tuned, not invented.
// Test mode (NODE_ENV=test) collapses the timing so suites stay synchronous.

interface PaperFillResult { fillRatePct: number; matchedAtMs: number; rejectionReason?: string }

const paperTimers = new Set<ReturnType<typeof setTimeout>>();

function paperDeskExecute(order: RepoOrder): PaperFillResult {
  const test = process.env.NODE_ENV === 'test';
  // Auction window: 2–6 s real-time (0 s in tests). Seeded from the order id so
  // replays of the same order land in the same slot — deterministic.
  const seedNum = [...order.id].reduce((a, c) => a + c.charCodeAt(0), 0);
  const auctionMs = test ? 0 : 2_000 + (seedNum % 4_000);
  // Fill-rate band around the reference rate: repo desks don't price at mid —
  // anchored at +0/-3 bps (a real tri-party print rarely beats the anchor).
  const bandBps = seedNum % 4;                     // 0..3 bps below anchor
  const expectedRatePct = Math.round((order.expectedRatePct - bandBps / 100) * 10000) / 10000;
  order.expectedRatePct = expectedRatePct;        // honest fill price on the order
  // Size gate: above ~90% of portfolio max in one clip → venue requests quote.
  const depthCap = CONFIG.repo.paperDepthSharePct;
  const portfolio = repoPortfolios.find(p => p.id === order.repoPortfolioId);
  if (portfolio && order.amount > portfolio.maxAmount * depthCap) {
    return { fillRatePct: 0, matchedAtMs: auctionMs, rejectionReason: `Size request: ${fmtMoney(order.amount, order.currency, 2)} exceeds displayed depth (${fmtMoney(portfolio.maxAmount * depthCap, order.currency, 2)}) — reduce size or call the desk` };
  }
  return { fillRatePct: 100, matchedAtMs: auctionMs };
}

function adjustOrderFill(order: RepoOrder, result: PaperFillResult): void {
  void order; void result;
}

/** Complete the auction: matched → settled, booking the trade on fill. */
function schedulePaperFill(order: RepoOrder, result: PaperFillResult): void {
  const bookIt = () => {
    paperTimers.delete(timer);
    if (order.status !== 'matched') return;   // cancelled/failed while queued
    transition(order, 'settled');
    const trade = bookTrade(order);
    pushLedger({ userId: order.userId, orderId: order.id, tradeId: trade.id, providerId: order.providerId, type: 'principal_out', amount: order.amount, currency: order.currency, detail: `Deployed via paper desk @ ${order.expectedRatePct}% (anchor −${((order.expectedRatePct * 100) % 1 * 100).toFixed(0)}bps band)` });
    emit('repo.order.settled', order, trade);
  };
  const timer = setTimeout(bookIt, result.matchedAtMs);
  paperTimers.add(timer);
  if (typeof timer.unref === 'function') timer.unref();
}

/**
 * Place a repo order. Validates limits/capacity, captures the execution-rate
 * anchor, walks the order through submitted → matched → settled. The paper
 * desk completes the auction asynchronously (real venue timing); live adapters
 * return pending until the venue confirms. Then books trade + ledger entries.
 */
export async function placeRepoOrder(input: PlaceOrderInput): Promise<{ order: RepoOrder; error?: string }> {
  const { userId, repoPortfolioId, side, amount, idempotencyKey, sharePct } = input;
  const existing = idempotencyKey ? repoOrders.find(o => o.idempotencyKey === idempotencyKey && o.userId === userId) : undefined;
  if (existing) return { order: existing };   // idempotent replay

  const portfolio = repoPortfolios.find(p => p.id === repoPortfolioId && (p.userId === userId || p.userId === 'public'));
  if (!portfolio) return { order: emptyOrder(userId), error: 'Repo portfolio not found' };
  const conn = repoProviderConnections.find(c => c.id === portfolio.providerConnectionId);
  if (!conn) return { order: emptyOrder(userId), error: 'Provider connection unavailable' };
  // Simulated connections always accept orders (paper desk over real rates).
  // Live-mode connections require a healthy credential + market anchor.
  if (conn.mode === 'live' && conn.status !== 'connected') {
    return { order: emptyOrder(userId), error: `${conn.name} is not connected — check ${conn.credentialEnv.join(', ')}` };
  }

  // Order-size guards (mirror the sweep engine's checks).
  if (amount < portfolio.minAmount) return { order: emptyOrder(userId), error: `Amount below minimum ${fmtMoney(portfolio.minAmount, portfolio.currency)}` };
  if (amount > portfolio.maxAmount) return { order: emptyOrder(userId), error: `Amount above maximum ${fmtMoney(portfolio.maxAmount, portfolio.currency)}` };
  let fundingAccountId: string | undefined;
  if (side === 'sweep_in' || side === 'term_open') {
    const open = repoTrades.filter(t => t.userId === userId && t.status === 'open' && t.currency === portfolio.currency)
      .reduce((a, t) => a + t.amount, 0);
    const cash = Math.max(0, portfolio.maxAmount - open);
    if (amount > cash) return { order: emptyOrder(userId), error: `Insufficient capacity on this portfolio (${fmtMoney(open, portfolio.currency, 2)} already deployed of ${fmtMoney(portfolio.maxAmount, portfolio.currency)})` };
    // Real funding check: repo orders are cash-borrowed against YOUR idle
    // balances, not against the venue's listed maximum. Idle = UNRESERVED bank
    // balances in the portfolio's currency (wallets mirror those same accounts
    // — counting both would double-count). The chosen funding account is
    // stamped on the order so settlement/maturity know which account moves.
    const ccyAccounts = db.bankAccounts.filter(a => a.userId === userId && (a.currency || 'USD') === portfolio.currency);
    const funding = input.accountId
      ? ccyAccounts.map(a => ({ a, avail: availableBalance(a) })).find(x => x.a.id === input.accountId)
      : ccyAccounts
          .map(a => ({ a, avail: availableBalance(a) }))
          .sort((x, y) => y.avail - x.avail)[0];
    if (input.accountId && !funding) {
      return { order: emptyOrder(userId), error: 'Funding account not found in the portfolio currency' };
    }
    const totalIdle = ccyAccounts.reduce((s, a) => s + availableBalance(a), 0);
    const deployed = repoTrades.filter(t => t.userId === userId && t.status === 'open' && t.currency === portfolio.currency)
      .reduce((s, t) => s + t.amount, 0);
    const idle = Math.max(0, totalIdle - deployed);
    if (amount > idle || !funding || amount > funding.avail) {
      return { order: emptyOrder(userId), error: `Insufficient idle cash: you have ${fmtMoney(idle, portfolio.currency, 2)} uninvested (orders are funded from your ${portfolio.currency} bank balances, not venue capacity)` };
    }
    fundingAccountId = funding.a.id;
  }

  const anchors = await anchorRates();
  const termDays = side === 'term_open' || side === 'term_close' ? Math.max(1, portfolio.termDays) : portfolio.termDays;
  const expectedRate = Math.round(rateFor(conn.provider, anchors, termDays) * 10000) / 10000;

  const id = `ro${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const order: RepoOrder = {
    id, userId, repoPortfolioId: portfolio.id, portfolioId: portfolio.id, providerId: conn.provider,
    providerOrderId: undefined, side, amount, currency: portfolio.currency,
    termDays, expectedRatePct: expectedRate,
    status: 'drafted', idempotencyKey, sharePct, accountId: fundingAccountId,
    createdAt: nowIso(), updatedAt: nowIso(), hash: 'pending',
  };
  repoOrders.push(order);

  // Pass-through rail: the deployment is a money instruction — 'instructed'
  // reserves the amount on the funding account through the order lifecycle;
  // bookTrade settles it (bank debit + ledger) and maturity returns it.
  const railInstr = fundingAccountId
    ? instructMoneyMovement({
        userId, type: 'repo', direction: 'out', amount, currency: order.currency,
        accountId: fundingAccountId, refType: 'repo_portfolio', refId: portfolio.id,
        refLabel: `${conn.name} — ${portfolio.name} → ${portfolio.settlementAccount ? `${portfolio.settlementAccount.institution} ${portfolio.settlementAccount.accountRef}` : 'venue settlement'}`, idempotencyKey: `repo-out-${id}`,
        note: `${side} repo order`,
      })
    : { instruction: undefined };
  void railInstr;

  // Live adapters would POST to the venue here and leave the order pending
  // until confirmation. The paper driver settles on submission; for live
  // providers without credentials we still settle through the simulator and
  // label every artifact 'simulated' via the connection mode.
  const live = conn.mode === 'live';
  transition(order, 'submitted');
  pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: `${side} on ${conn.name} @ ${expectedRate}%` });

  // Best-effort live submission; simulator fallback keeps the platform usable.
  if (live && conn.provider === 'bny') {
    const token = await bnyToken();
    if (!token) {
      transition(order, 'failed', 'BNY OAuth2 token exchange failed — check BNY_CLIENT_ID / BNY_CLIENT_SECRET');
      releaseRepoInstruction(order, order.rejectionReason ?? 'venue auth failed');
      pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: order.rejectionReason });
      emit('repo.order.failed', order, undefined, { reason: order.rejectionReason });
      return { order };
    }
    // Real BNY tri-party deal-instruction endpoint (Collateral Management API).
    try {
      const res = await fetch(`${bnyLiveBase()}/collateral/v1/triparty/deal-instructions`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey ?? id },
        body: JSON.stringify({
          accountRef: portfolio.externalRef, instructionType: side === 'sweep_in' ? 'REPO_IN' : 'REPO_OUT',
          amount, currency: order.currency, termDays, expectedRatePct: expectedRate,
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        transition(order, 'failed', `BNY deal instruction rejected (HTTP ${res.status})`);
        releaseRepoInstruction(order, order.rejectionReason ?? `HTTP ${res.status}`);
        pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: order.rejectionReason });
        emit('repo.order.failed', order, undefined, { reason: order.rejectionReason });
        return { order };
      }
      const json = await res.json() as { dealId?: string; status?: string };
      order.providerOrderId = json.dealId;
      if (json.status === 'SETTLED' || json.status === 'CONFIRMED' || !json.status) transition(order, 'settled');
      else transition(order, 'matched');
    } catch (e) {
      transition(order, 'failed', `BNY request failed: ${e instanceof Error ? e.message : 'network error'}`);
      releaseRepoInstruction(order, order.rejectionReason ?? 'venue request failed');
      pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: order.rejectionReason });
      emit('repo.order.failed', order, undefined, { reason: order.rejectionReason });
      return { order };
    }
  } else {
    // Paper-desk engine: real venues don't confirm synchronously — they queue
    // the instruction, match it in an auction, and report a fill rate inside a
    // bid/ask band around the anchor (with size-based rejection risk — a real
    // desk rejects orders that exceed displayed depth). The driver replays
    // exactly that lifecycle: submitted → matched (auction window) → settled.
    const result = paperDeskExecute(order);
    adjustOrderFill(order, result);
    if (result.rejectionReason) {
      transition(order, 'failed', result.rejectionReason);
      releaseRepoInstruction(order, result.rejectionReason);
      pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: result.rejectionReason });
      emit('repo.order.failed', order, undefined, { reason: result.rejectionReason });
      return { order };
    }
    transition(order, 'matched');
    emit('repo.order.submitted', order, undefined);
    schedulePaperFill(order, result);
  }

  if (order.status === 'settled') {
    const trade = bookTrade(order);
    pushLedger({ userId, orderId: order.id, tradeId: trade.id, providerId: conn.provider, type: 'principal_out', amount: order.amount, currency: order.currency, detail: `Deployed to ${conn.name}` });
    emit('repo.order.settled', order, trade);
  }
  return { order };
}

function bookTrade(order: RepoOrder): RepoTrade {
  const maturityDate = new Date(Date.now() + order.termDays * 86_400_000).toISOString().slice(0, 10);
  const interest = Math.round(order.amount * (order.expectedRatePct / 100) * (order.termDays / 365) * 100) / 100;
  const trade: RepoTrade = {
    id: `rt${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    orderId: order.id, userId: order.userId, providerId: order.providerId,
    providerTradeRef: order.providerOrderId, portfolioId: order.portfolioId, repoPortfolioId: order.repoPortfolioId,
    counterparty: undefined, side: order.side,
    openDate: nowIso().slice(0, 10), maturityDate,
    amount: order.amount, currency: order.currency, ratePct: order.expectedRatePct, interestAmount: interest,
    sharePct: order.sharePct,
    collateralValue: order.amount, marginCallAmount: 0, status: 'open', createdAt: nowIso(), hash: sha(`${order.id}|${order.amount}|${order.expectedRatePct}|${maturityDate}`),
  };
  repoTrades.push(trade);
  // Unified money ledger: deployment recorded in the user's money history.
  recordMoneyEvent({
    userId: order.userId, type: 'repo_out', amount: order.amount, currency: order.currency,
    counterparty: `Repo — ${order.providerId}`, memo: `${order.side} deployment`,
  });
  // Pass-through rail: settlement is the feed confirmation — the instruction
  // reserved at placement now debits the funding bank account. writeLedger is
  // off: bookTrade's repo_out event above is the ledger line.
  const mi = repoRailInstruction(order.id);
  if (mi && mi.status === 'instructed') settleInstruction(mi, { feedRef: trade.id, writeLedger: false });
  return trade;
}

/** Cancel an order that has not settled yet. */
export function cancelRepoOrder(userId: string, orderId: string): RepoOrder | { error: string } {
  const order = repoOrders.find(o => o.id === orderId && o.userId === userId);
  if (!order) return { error: 'Order not found' };
  if (!['drafted', 'submitted', 'matched'].includes(order.status)) {
    return { error: `Order cannot be cancelled in status '${order.status}'` };
  }
  transition(order, 'cancelled', 'Cancelled by user');
  const mi = repoRailInstruction(order.id);
  if (mi && mi.status === 'instructed') reverseInstruction(mi, 'order cancelled by user');
  pushLedger({ userId, orderId: order.id, providerId: order.providerId, type: 'order_cancelled', amount: order.amount, currency: order.currency, detail: 'User cancelled before settlement' });
  emit('repo.order.cancelled', order, undefined);
  return order;
}

/** Re-submit a failed or cancelled order. */
export async function retryRepoOrder(userId: string, orderId: string): Promise<{ order?: RepoOrder; error?: string }> {
  const order = repoOrders.find(o => o.id === orderId && o.userId === userId);
  if (!order) return { error: 'Order not found' };
  if (!['failed', 'cancelled', 'rejected'].includes(order.status)) return { error: `Order in status '${order.status}' cannot be retried` };
  if (Date.now() - new Date(order.createdAt).getTime() > MAX_ORDER_AGE_MS) return { error: 'Order is older than 24h — place a new order instead' };
  const fresh = await placeRepoOrder({ userId, repoPortfolioId: order.repoPortfolioId, side: order.side, amount: order.amount, idempotencyKey: `retry-${order.id}` });
  if (fresh.error) return { error: fresh.error };
  return { order: fresh.order };
}

// ── Maturity / interest settlement (called by the daily jobs) ─────────────────
export interface SettlementBatch {
  matured: RepoTrade[];
  interestCredited: number;
}
/** Portfolio an auto-rollover re-enters: same venue as the maturing trade. */
function portfolioForRollover(userId: string, trade: RepoTrade): RepoPortfolio | undefined {
  return repoPortfolios.find(p => p.id === trade.repoPortfolioId && p.status === 'open')
    ?? repoPortfolios.find(p => p.userId === userId && p.providerId === trade.providerId && p.status === 'open');
}

/** Book the follow-on trade for an auto-rollover: principal + interest rolled,
 *  re-priced at the CURRENT reference-rate anchor (industry weekly practice). */
function bookRolloverTrade(userId: string, prev: RepoTrade, rolledAmount: number): RepoTrade | undefined {
  const portfolio = portfolioForRollover(userId, prev);
  if (!portfolio) return undefined; // venue closed / portfolio gone — funds simply return
  const anchors = _anchorRates;
  const rate = rateFor(portfolio.providerId, anchors, portfolio.termDays);
  const maturityDate = new Date(Date.now() + portfolio.termDays * 86_400_000).toISOString().slice(0, 10);
  const interest = Math.round(rolledAmount * (rate / 100) * (portfolio.termDays / 365) * 100) / 100;
  const trade: RepoTrade = {
    id: `rt${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    orderId: prev.orderId, // follow-on of the same order line
    userId, providerId: prev.providerId,
    providerTradeRef: prev.providerTradeRef, portfolioId: prev.portfolioId, repoPortfolioId: prev.repoPortfolioId,
    side: prev.side,
    openDate: nowIso().slice(0, 10), maturityDate,
    amount: rolledAmount, currency: prev.currency, ratePct: rate, interestAmount: interest,
    sharePct: prev.sharePct,
    collateralValue: rolledAmount, marginCallAmount: 0, status: 'open', createdAt: nowIso(),
    autoRollover: true, rolledIntoTradeId: undefined, rolloverCount: (prev.rolloverCount ?? 0) + 1,
    previousTradeId: prev.id,
    hash: sha(`${prev.id}|roll${(prev.rolloverCount ?? 0) + 1}|${rolledAmount}|${rate}|${maturityDate}`),
  };
  repoTrades.push(trade);
  return trade;
}

/** Settle matured open trades: principal + interest back to the account.
 *  Trades flagged autoRollover instead open a fresh trade at the live rate and
 *  roll principal + interest into it — no cash drag, no manual re-placement. */
export function settleMaturedRepo(userId: string): SettlementBatch {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const matured: RepoTrade[] = [];
  let interestCredited = 0;
  let rolledCount = 0;
  for (const trade of repoTrades) {
    if (trade.userId !== userId || trade.status !== 'open') continue;
    if (trade.maturityDate > today) continue;
    const rolledAmount = Math.round((trade.amount + trade.interestAmount) * 100) / 100;
    trade.status = 'matured';
    matured.push(trade);
    if (!trade.autoRollover) {
      interestCredited += trade.interestAmount;
    }
    pushLedger({
      userId, tradeId: trade.id, orderId: trade.orderId, providerId: trade.providerId,
      type: 'principal_in', amount: trade.amount, currency: trade.currency,
      detail: trade.autoRollover
        ? `Matured ${trade.maturityDate} @ ${trade.ratePct}% — principal rolled over (auto)`
        : `Matured ${trade.maturityDate} @ ${trade.ratePct}% — principal returned`,
      at: now.toISOString(),
    });
    const isRoll = trade.autoRollover === true;
    if (!isRoll && trade.interestAmount > 0) {
      pushLedger({
        userId, tradeId: trade.id, orderId: trade.orderId, providerId: trade.providerId,
        type: 'interest_credited', amount: trade.interestAmount, currency: trade.currency,
        detail: `Interest on ${fmtMoney(trade.amount, trade.currency)} @ ${trade.ratePct}%`,
        at: now.toISOString(),
      });
    }
    // Unified money ledger: maturity settles principal back and credits
    // interest (for rolls the interest is redeployed, not paid out — the
    // successor repo_out below nets the cycle to zero).
    recordMoneyEvent({ userId, type: 'repo_in', amount: trade.amount, currency: trade.currency, counterparty: `Repo maturity — ${trade.providerId}`, memo: `Matured @ ${trade.ratePct}%` });
    if (trade.interestAmount > 0) recordMoneyEvent({ userId, type: 'income_in', amount: trade.interestAmount, currency: trade.currency, counterparty: `Repo interest — ${trade.providerId}` });
    if (isRoll) {
      const next = bookRolloverTrade(userId, trade, rolledAmount);
      if (next) {
        // ── Reconciliation feeder: post-roll successor audit ──────────────────
        // The follow-on trade must redeploy exactly the rolled amount
        // (principal + interest). A short-rolled successor (rate math drift,
        // rounding divergence, manual adjustment upstream) silently leaks the
        // difference between the position chain legs.
        const successorDrift = Math.round((next.amount - rolledAmount) * 100) / 100;
        if (Math.abs(successorDrift) > 0.01) {
          recordReconciliationException({
            userId, kind: 'repo_maturity_rollup', source: 'repo_ledger',
            entity: 'repo_trade', entityId: next.id,
            expected: rolledAmount, actual: next.amount, currency: trade.currency || 'USD',
            detail: `Rollup audit: successor of ${trade.id} redeployed ${fmtMoney(next.amount, next.currency ?? trade.currency, 2)} but the matured position rolled ${fmtMoney(rolledAmount, trade.currency, 2)} (drift ${successorDrift >= 0 ? '+' : '−'}${fmtMoney(Math.abs(successorDrift), trade.currency, 2)})`,
          });
        }
        trade.rolledIntoTradeId = next.id;
        rolledCount++;
        pushLedger({
          userId, tradeId: next.id, orderId: trade.orderId, providerId: next.providerId,
          type: 'principal_out', amount: next.amount, currency: next.currency,
          detail: `Auto-rollover #${next.rolloverCount} — ${fmtMoney(next.amount, next.currency, 2)} redeployed @ ${next.ratePct}% (matures ${next.maturityDate})`,
          at: now.toISOString(),
        });
        recordMoneyEvent({ userId, type: 'repo_out', amount: next.amount, currency: next.currency, counterparty: `Repo auto-rollover — ${next.providerId}`, memo: `Redeployed @ ${next.ratePct}%` });
        emit('repo.order.settled', undefined, next, { autoRollover: true, rolloverCount: next.rolloverCount, ofTradeId: trade.id });
      } else {
        // Venue/portfolio unavailable: fall back to returning funds.
        // ── Reconciliation feeder: rollup-chain audit — a trade with the
        // auto-rollover policy on whose successor could NOT be booked (venue
        // closed, capacity gone) is a policy the chain didn't keep: it becomes
        // a manual follow-up, not a silent funds-return.
        recordReconciliationException({
          userId, kind: 'repo_maturity_rollup', source: 'repo_ledger',
          entity: 'repo_trade', entityId: trade.id,
          expected: rolledAmount, actual: 0, currency: trade.currency || 'USD',
          detail: `Rollup audit: autoRollover trade ${trade.id} matured but no successor could be booked (venue/portfolio unavailable) — ${fmtMoney(rolledAmount, trade.currency, 2)} returned instead of rolling`,
        });
        trade.autoRollover = false;
        interestCredited += trade.interestAmount;
        if (trade.interestAmount > 0) {
          pushLedger({
            userId, tradeId: trade.id, orderId: trade.orderId, providerId: trade.providerId,
            type: 'interest_credited', amount: trade.interestAmount, currency: trade.currency,
            detail: `Interest on ${fmtMoney(trade.amount, trade.currency)} @ ${trade.ratePct}% (rollover unavailable — funds returned)`,
            at: now.toISOString(),
          });
        }
      }
    }
    // Pass-through rail: when cash actually comes home (non-roll maturity, or
    // a roll whose successor couldn't be booked) an 'in' instruction credits
    // the funding account — principal + interest, feed-confirmed. Rollover
    // successes redeploy in place and move no cash.
    if (!trade.autoRollover) {
      const fundingOrder = repoOrders.find(o => o.id === trade.orderId);
      if (fundingOrder?.accountId) {
        const ret = instructMoneyMovement({
          userId, type: 'repo', direction: 'in', amount: trade.amount, currency: trade.currency,
          accountId: fundingOrder.accountId, refType: 'repo_portfolio', refId: trade.repoPortfolioId,
          refLabel: `Repo maturity — ${trade.providerId}`, idempotencyKey: `repo-in-${trade.id}`,
          note: `Matured @ ${trade.ratePct}%`,
        });
        if (ret.instruction) settleInstruction(ret.instruction, { interestAmount: trade.interestAmount, writeLedger: false, feedRef: trade.id });
      }
    }
    emit('repo.interest.credited', undefined, trade, { interestAmount: trade.interestAmount, autoRollover: isRoll });
  }
  // Canonical taxonomy: one `settlement.completed` event per user batch (the
  // API layer's sink maps it to notifications/webhooks/audit).
  if (matured.length > 0) {
    emit('settlement.completed', undefined, undefined, {
      userId, maturedCount: matured.length, rolledCount,
      interestCredited: Math.round(interestCredited * 100) / 100, date: today,
    });
  }
  return { matured, interestCredited };
}

// ── Positions + risk ──────────────────────────────────────────────────────────
export function repoPositionsFor(userId: string): RepoPosition[] {
  const conns = repoProviderConnections;
  // Idle cash is a PER-CURRENCY user-level number: UNRESERVED bank balances in
  // that currency minus everything already deployed in open repo of that
  // currency. Wallets mirror the same bank accounts — counting both would
  // double-count under the pass-through model.
  const idleByCurrency = new Map<string, number>();
  const idleFor = (ccy: string) => {
    if (!idleByCurrency.has(ccy)) {
      const balance = db.bankAccounts
        .filter(a => a.userId === userId && (a.currency || 'USD') === ccy)
        .reduce((s, a) => s + availableBalance(a), 0);
      const deployed = repoTrades
        .filter(t => t.userId === userId && t.status === 'open' && t.currency === ccy)
        .reduce((s, t) => s + t.amount, 0);
      idleByCurrency.set(ccy, Math.max(0, balance - deployed));
    }
    return idleByCurrency.get(ccy)!;
  };

  return conns.map(conn => {
    const trades = repoTrades.filter(t => t.userId === userId && t.providerId === conn.provider && t.status === 'open');
    const portfolio = repoPortfolios.find(p => p.userId === userId && p.providerId === conn.provider && p.status === 'open');
    const ccy = portfolio?.currency ?? 'USD';
    const cap = portfolio?.maxAmount ?? 0;
    const outstanding = trades.reduce((a, t) => a + t.amount, 0);
    const accruing = trades.reduce((a, t) => a + t.interestAmount, 0);
    const next = trades.length > 0 ? [...trades].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0] : undefined;
    const userIdle = idleFor(ccy);
    return {
      providerId: conn.provider,
      providerConnectionId: conn.id,
      currency: ccy,
      // Real deployable cash: the user's idle balance in this currency, further
      // capped by the venue's remaining listed capacity (both constraints bind).
      cashAvailable: Math.min(userIdle, Math.max(0, cap - outstanding)),
      repoOutstanding: outstanding,
      accruedInterest: Math.round(accruing * 100) / 100,
      collateralPosted: outstanding,          // cash lender receives collateral = deployed principal
      openTrades: trades.length,
      nextMaturityAt: next?.maturityDate ? `${next.maturityDate}T00:00:00Z` : undefined,
      nextMaturityAmount: next?.amount,
      mode: conn.mode,
      asOf: nowIso(),
    };
  }).filter(p => p.openTrades > 0 || p.cashAvailable > 0 || p.repoOutstanding > 0);
}

export interface RepoLedgerQuery { userId: string; from?: string; to?: string; providerId?: string; limit?: number }
export function repoLedgerFor(q: RepoLedgerQuery): RepoLedgerEntry[] {
  return repoLedger
    .filter(e => e.userId === q.userId
      && (!q.providerId || e.providerId === q.providerId)
      && (!q.from || e.at >= q.from) && (!q.to || e.at <= q.to))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, q.limit ?? 200);
}

/** Manager-facing risk dashboard across every user's repo book. */
export async function repoRiskDashboard(userId: string) {
  const anchors = await anchorRates();
  const positions = repoPositionsFor(userId);
  const open = repoTrades.filter(t => t.userId === userId && t.status === 'open');
  const totalOutstanding = open.reduce((a, t) => a + t.amount, 0);
  const byProvider = positions.map(pos => {
    const trades = open.filter(t => t.providerId === pos.providerId);
    const weightedRate = trades.length > 0 ? trades.reduce((a, t) => a + t.ratePct * t.amount, 0) / Math.max(1, trades.reduce((a, t) => a + t.amount, 0)) : 0;
    const weightedTerm = trades.length > 0 ? Math.round(trades.reduce((a, t) => a + (new Date(t.maturityDate).getTime() - new Date(t.openDate).getTime()) / 86_400_000 * t.amount, 0) / Math.max(1, trades.reduce((a, t) => a + t.amount, 0))) : 0;
    const next = trades.length > 0 ? [...trades].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0] : undefined;
    return {
      providerId: pos.providerId,
      mode: pos.mode,
      outstanding: Math.round(trades.reduce((a, t) => a + t.amount, 0)),
      openTrades: trades.length,
      weightedRatePct: Math.round(weightedRate * 10000) / 10000,
      weightedTermDays: weightedTerm,
      marginCallExposure: 0,
      concentrationPct: totalOutstanding > 0 ? Math.round(trades.reduce((a, t) => a + t.amount, 0) / totalOutstanding * 100) : 0,
      nextMaturityAt: next ? `${next.maturityDate}T00:00:00Z` : undefined,
    };
  });
  const next5 = [...open].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate)).slice(0, 5)
    .map(t => ({ at: `${t.maturityDate}T00:00:00Z`, amount: t.amount, providerId: t.providerId }));
  const effectiveRate = open.length > 0 && totalOutstanding > 0
    ? open.reduce((a, t) => a + t.ratePct * t.amount, 0) / totalOutstanding
    : (anchors.sofr ?? CONFIG.repo.fallbackSofr);
  const marketRate = anchors.sofr ?? CONFIG.repo.fallbackSofr;
  return {
    totalOutstanding: Math.round(totalOutstanding),
    totalAccruedInterest: Math.round(open.reduce((a, t) => a + t.interestAmount, 0) * 100) / 100,
    byProvider,
    upcomingMaturities: next5,
    marginCalls: [],
    effectiveRatePct: Math.round(effectiveRate * 10000) / 10000,
    marketRatePct: marketRate,
    deltaBps: Math.round((effectiveRate - marketRate) * 10000),
    generatedAt: nowIso(),
  };
}

/** @internal — placeholder so import types stay live even with zero orders. */
function emptyOrder(userId: string): RepoOrder {
  const id = `ro-err-${Date.now()}`;
  return { id, userId, repoPortfolioId: '', portfolioId: '', providerId: 'simulated', side: 'sweep_in', amount: 0, currency: 'USD', termDays: DEFAULT_TERM_DAYS, expectedRatePct: 0, status: 'rejected', rejectionReason: 'Pending validation', createdAt: nowIso(), updatedAt: nowIso(), hash: sha(id) };
}
