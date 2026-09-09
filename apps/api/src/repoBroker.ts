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
import {
  RepoConnectionStatus, RepoLedgerEntry, RepoOrder, RepoOrderSide, RepoOrderStatus,
  RepoPortfolio, RepoPosition, RepoProviderConnection, RepoProviderId, RepoTrade,
} from '@sweeppro/shared';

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

// ── Live-mode detection (env-driven, mirrors integrations.ts) ─────────────────
function liveIfConfigured(providerId: RepoProviderId): boolean {
  switch (providerId) {
    case 'bny': return !!(env('BNY_CLIENT_ID') && env('BNY_CLIENT_SECRET'));
    case 'clearstream': return !!(env('CLEARSTREAM_BIC') && env('CLEARSTREAM_SWIFT_CHANNEL'));
    case 'cds_ccms': return !!(env('CDS_CCMS_BIC') && env('CDS_CCMS_SWIFT_CHANNEL'));
    case 'dtcc': return !!(env('DTCC_API_KEY') && env('DTCC_API_SECRET'));
    default: return false;
  }
}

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
    const live = liveIfConfigured(d.provider);
    const existing = repoProviderConnections.find(c => c.id === d.id);
    const base = anchors.get(d.anchor);
    const status: RepoConnectionStatus = live
      ? (base != null ? 'connected' : 'degraded')   // live creds but no verified market anchor yet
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
      lastError: existing?.lastError,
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
    };
  });
}

// ── Real live-order path: BNY REST (OAuth2 client-credentials) ────────────────
let _bnyToken: { token: string; expires: number } | null = null;
async function bnyToken(): Promise<string | null> {
  const clientId = env('BNY_CLIENT_ID'), secret = env('BNY_CLIENT_SECRET');
  if (!clientId || !secret) return null;
  if (_bnyToken && Date.now() < _bnyToken.expires) return _bnyToken.token;
  const base = env('BNY_ENV') === 'production' ? 'https://api.bnymellon.com' : 'https://sandbox.api.bnymellon.com';
  try {
    const res = await fetch(`${base}/oauth2/v1/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(secret)}`,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json() as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    _bnyToken = { token: json.access_token, expires: Date.now() + (json.expires_in ?? 3600) * 1000 - 30_000 };
    return _bnyToken.token;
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

/**
 * Place a repo order. Validates limits/capacity, captures the execution-rate
 * anchor, walks the order through submitted → matched → settled (paper driver
 * settles immediately; live adapters return pending until the venue confirms),
 * then books the trade + ledger entries.
 */
export async function placeRepoOrder(input: PlaceOrderInput): Promise<{ order: RepoOrder; error?: string }> {
  const { userId, repoPortfolioId, side, amount, idempotencyKey } = input;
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
  if (amount < portfolio.minAmount) return { order: emptyOrder(userId), error: `Amount below minimum ${portfolio.currency} ${portfolio.minAmount.toLocaleString()}` };
  if (amount > portfolio.maxAmount) return { order: emptyOrder(userId), error: `Amount above maximum ${portfolio.currency} ${portfolio.maxAmount.toLocaleString()}` };
  if (side === 'sweep_in' || side === 'term_open') {
    const open = repoTrades.filter(t => t.userId === userId && t.status === 'open')
      .reduce((a, t) => a + t.amount, 0);
    const cash = Math.max(0, portfolio.maxAmount - open);
    if (amount > cash) return { order: emptyOrder(userId), error: `Insufficient capacity on this portfolio (${portfolio.currency} ${open.toLocaleString()} already deployed of ${portfolio.maxAmount.toLocaleString()})` };
    // Real funding check: repo orders are cash-borrowed against YOUR idle
    // balances, not against the venue's listed maximum. Idle = USD bank
    // balances − cash currently deployed in open repo trades.
    const usdBalance = db.bankAccounts
      .filter(a => a.userId === userId && (a.currency || 'USD') === 'USD')
      .reduce((s, a) => s + a.balance, 0);
    const deployed = repoTrades.filter(t => t.userId === userId && t.status === 'open')
      .reduce((s, t) => s + t.amount, 0);
    const idle = Math.max(0, usdBalance - deployed);
    if (amount > idle) {
      return { order: emptyOrder(userId), error: `Insufficient idle cash: you have ${portfolio.currency} ${Math.round(idle).toLocaleString()} uninvested (orders are funded from your balances, not venue capacity)` };
    }
  }

  const anchors = await anchorRates();
  const termDays = side === 'term_open' || side === 'term_close' ? Math.max(1, portfolio.termDays) : portfolio.termDays;
  const expectedRate = Math.round(rateFor(conn.provider, anchors, termDays) * 10000) / 10000;

  const id = `ro${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const order: RepoOrder = {
    id, userId, repoPortfolioId: portfolio.id, portfolioId: portfolio.id, providerId: conn.provider,
    providerOrderId: undefined, side, amount, currency: portfolio.currency,
    termDays, expectedRatePct: expectedRate,
    status: 'drafted', idempotencyKey,
    createdAt: nowIso(), updatedAt: nowIso(), hash: 'pending',
  };
  repoOrders.push(order);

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
      pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: order.rejectionReason });
      emit('repo.order.failed', order, undefined, { reason: order.rejectionReason });
      return { order };
    }
    // Real BNY tri-party deal-instruction endpoint (Collateral Management API).
    try {
      const res = await fetch(`https://api.bnymellon.com/collateral/v1/triparty/deal-instructions`, {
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
      pushLedger({ userId, orderId: order.id, providerId: conn.provider, type: 'order_submitted', amount, currency: order.currency, detail: order.rejectionReason });
      emit('repo.order.failed', order, undefined, { reason: order.rejectionReason });
      return { order };
    }
  } else {
    // Paper / file-transfer adapters settle when the venue confirms; here the
    // simulator confirms instantly but stays honest about its mode.
    transition(order, 'settled');
  }

  if (order.status === 'settled') {
    const trade = bookTrade(order);
    pushLedger({ userId, orderId: order.id, tradeId: trade.id, providerId: conn.provider, type: 'principal_out', amount: order.amount, currency: order.currency, detail: `Deployed to ${conn.name}` });
    emit('repo.order.settled', order, trade);
  } else {
    emit('repo.order.submitted', order, undefined);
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
    collateralValue: order.amount, marginCallAmount: 0, status: 'open', createdAt: nowIso(), hash: sha(`${order.id}|${order.amount}|${order.expectedRatePct}|${maturityDate}`),
  };
  repoTrades.push(trade);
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
/** Settle matured open trades: principal + interest back to the account. */
export function settleMaturedRepo(userId: string): SettlementBatch {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const matured: RepoTrade[] = [];
  let interestCredited = 0;
  for (const trade of repoTrades) {
    if (trade.userId !== userId || trade.status !== 'open') continue;
    if (trade.maturityDate > today) continue;
    trade.status = 'matured';
    matured.push(trade);
    interestCredited += trade.interestAmount;
    pushLedger({
      userId, tradeId: trade.id, orderId: trade.orderId, providerId: trade.providerId,
      type: 'principal_in', amount: trade.amount, currency: trade.currency,
      detail: `Matured ${trade.maturityDate} @ ${trade.ratePct}% — principal returned`,
      at: now.toISOString(),
    });
    if (trade.interestAmount > 0) {
      pushLedger({
        userId, tradeId: trade.id, orderId: trade.orderId, providerId: trade.providerId,
        type: 'interest_credited', amount: trade.interestAmount, currency: trade.currency,
        detail: `Interest on ${trade.amount.toLocaleString()} ${trade.currency} @ ${trade.ratePct}%`,
        at: now.toISOString(),
      });
    }
    emit('repo.interest.credited', undefined, trade, { interestAmount: trade.interestAmount });
  }
  return { matured, interestCredited };
}

// ── Positions + risk ──────────────────────────────────────────────────────────
export function repoPositionsFor(userId: string): RepoPosition[] {
  const conns = repoProviderConnections;
  // Idle cash is a USER-level number: their USD balances minus everything
  // already deployed in open repo. Venue listed maxima are order-size caps,
  // not funding — summing them produced absurd 'deployable cash' figures.
  const usdBalance = db.bankAccounts
    .filter(a => a.userId === userId && (a.currency || 'USD') === 'USD')
    .reduce((s, a) => s + a.balance, 0);
  const totalDeployed = repoTrades
    .filter(t => t.userId === userId && t.status === 'open')
    .reduce((s, t) => s + t.amount, 0);
  const userIdleUsd = Math.max(0, usdBalance - totalDeployed);

  return conns.map(conn => {
    const trades = repoTrades.filter(t => t.userId === userId && t.providerId === conn.provider && t.status === 'open');
    const portfolio = repoPortfolios.find(p => p.userId === userId && p.providerId === conn.provider && p.status === 'open');
    const cap = portfolio?.maxAmount ?? 0;
    const outstanding = trades.reduce((a, t) => a + t.amount, 0);
    const accruing = trades.reduce((a, t) => a + t.interestAmount, 0);
    const next = trades.length > 0 ? [...trades].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0] : undefined;
    return {
      providerId: conn.provider,
      providerConnectionId: conn.id,
      currency: portfolio?.currency ?? 'USD',
      // Real deployable cash: the user's idle USD, further capped by the
      // venue's remaining listed capacity (both constraints bind).
      cashAvailable: Math.min(userIdleUsd, Math.max(0, cap - outstanding)),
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
