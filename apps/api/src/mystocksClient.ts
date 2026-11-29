// MyStocks Africa — partner API client (Phase 0 base layer).
// Docs: https://partners.mystocks.africa/partners/docs · plan: docs/mystocks-integration-plan.md
//
// Sandbox-first: the base URL is selected by the provider's 'env' credential
// (see mystocksBaseUrl in providerConfig.ts) — sandbox default, production is
// an explicit switch. The client is inert until an API key is configured.
//
// Auth: every call sends `Authorization: Bearer <partner api key>`.
// Writes (money movement, trading, KYC, webhook creation) MUST carry an
// `Idempotency-Key` — MyStocks deduplicates on it for 24 h and returns 409 for
// a concurrent replay. Callers pass business keys (e.g. a sweep-execution id);
// without one the transport mints a random UUID so a retry cannot mutate twice.
// African equity quotes are 15-minute delayed per the docs — callers must not
// treat display quotes as real-time tick data (SSE/webhooks are state events).

import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { getCredential, mystocksBaseUrl } from './providerConfig.js';

export class MyStocksApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export function myStocksConfigured(): boolean {
  return !!(getCredential('mystocks', 'api_key') ?? process.env.MYSTOCKS_API_KEY);
}

function apiKey(): string {
  const key = String(getCredential('mystocks', 'api_key') ?? process.env.MYSTOCKS_API_KEY ?? '');
  if (!key) {
    throw new MyStocksApiError(0, 'MyStocks partner API key is not configured (Admin → Integrations, or MYSTOCKS_API_KEY).');
  }
  return key;
}

interface RequestOptions {
  body?: unknown;
  /** Stable business key for writes (deduplicated by MyStocks for 24 h). */
  idempotencyKey?: string;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

async function request<T>(path: string, opts: RequestOptions = {}, attempt = 1): Promise<T> {
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${apiKey()}`,
    'Accept': 'application/json',
  };
  const isWrite = opts.body !== undefined;
  if (isWrite) headers['Idempotency-Key'] = opts.idempotencyKey ?? randomUUID();
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`${mystocksBaseUrl()}${path}`, {
      method: isWrite ? 'POST' : 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    if (attempt < 2) return request<T>(path, opts, attempt + 1);
    throw new MyStocksApiError(0, `MyStocks request failed: ${e instanceof Error ? e.message : e}`);
  }

  if (RETRYABLE.has(res.status) && attempt < 2) {
    await new Promise(r => setTimeout(r, 250));
    return request<T>(path, opts, attempt + 1);
  }
  if (!res.ok) {
    const json = await res.json().catch(() => ({}) as Record<string, unknown>);
    // Provider bodies nest detail inconsistently (string or object under error/message).
    const detail = typeof json.error === 'string'
      ? json.error
      : typeof json.message === 'string'
        ? json.message
        : json.error != null
          ? JSON.stringify(json.error)
          : `HTTP ${res.status}`;
    const code = typeof json.code === 'string' ? json.code : undefined;
    throw new MyStocksApiError(res.status, detail, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ── Domain calls (verified endpoints from the partner docs) ─────────────────
// Thin typed wrappers — Phase 1+ features dispatch on these; nothing routes
// to them yet in Phase 0 (wiring lands with each phase, sandbox-first).

export interface MyStocksAsset {
  symbol: string; exchange?: string; name?: string;
  assetClass?: 'STOCK' | 'ETF' | 'BOND' | 'FUND';
  tradable?: boolean; currency?: string;
  [k: string]: unknown;
}

/** `GET /assets` — normalized instrument catalog (stocks/ETFs/bonds/funds). */
export function listAssets(params: { assetClass?: string; exchange?: string; status?: string; tradable?: boolean; search?: string; limit?: number; cursor?: string } = {}): Promise<{ data: MyStocksAsset[]; nextCursor?: string }> {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]));
  const qs = q.toString();
  return request(`/assets${qs ? `?${qs}` : ''}`);
}

export interface MyStocksQuote {
  symbol: string; quoteId: string;
  localPrice?: number; usdPrice?: number;
  fees?: unknown; sufficient?: boolean;
  [k: string]: unknown;
}

/** `GET /quote/{symbol}` — single-use pre-trade quote; valid 60 s. */
export function getQuote(symbol: string, params: { type: 'BUY' | 'SELL'; quantity?: number; cashValue?: number } & { subAccountId?: string }): Promise<MyStocksQuote> {
  if (params.quantity != null && params.cashValue != null) {
    throw new MyStocksApiError(400, 'getQuote: quantity and cashValue are mutually exclusive per the docs.');
  }
  const q = new URLSearchParams({ type: params.type });
  if (params.quantity != null) q.set('quantity', String(params.quantity));
  if (params.cashValue != null) q.set('cashValue', String(params.cashValue));
  if (params.subAccountId) q.set('subAccountId', params.subAccountId);
  return request(`/quote/${encodeURIComponent(symbol)}?${q}`);
}

/** `POST /trade` — place an order against a live quoteId. Pass `subAccountId`
 *  when the order should be attributed to a sub-account explicitly (the quote
 *  already binds it when fetched with subAccountId). */
export function placeTrade(input: { symbol: string; type: 'BUY' | 'SELL'; quoteId: string; quantity?: number; cashValue?: number; subAccountId?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request('/trade', { body: input, idempotencyKey });
}

/** `DELETE /orders/{orderId}` — cancel a working order. */
export function cancelOrder(orderId: string, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request(`/orders/${encodeURIComponent(orderId)}`, { body: {}, idempotencyKey });
}

/** `PATCH /orders/{orderId}` — amend limit/stop price and/or quantity. */
export function replaceOrder(orderId: string, patch: Record<string, unknown>, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request(`/orders/${encodeURIComponent(orderId)}`, { body: patch, idempotencyKey });
}

/** `POST /users` — create an isolated sub-account per end customer. */
export function createSubAccount(input: { externalId: string; displayName?: string; email?: string; phone?: string; country?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request('/users', { body: input, idempotencyKey });
}

/** `POST /auto-register` — idempotent on the partner-side uid. */
export function autoRegister(input: { uid: string; displayName?: string; email?: string; phone?: string; country?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request('/auto-register', { body: input, idempotencyKey });
}

/** `POST /users/{userId}/kyc` — assert SweepPro's own KYC verdict. */
export function assertKyc(userId: string, assertion: { status: 'VERIFIED' | 'REJECTED' | 'PENDING' | 'NONE'; level?: 'BASIC' | 'FULL'; reference?: string; reason?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request(`/users/${encodeURIComponent(userId)}/kyc`, { body: assertion, idempotencyKey });
}

/** `POST /users/{userId}/deposit` — fund a sub-account wallet (managed FX). */
export function deposit(userId: string, input: { amount: number; currency?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request(`/users/${encodeURIComponent(userId)}/deposit`, { body: input, idempotencyKey });
}

/** `POST /users/{userId}/withdraw` — move sub-account wallet funds back to the
 *  partner master wallet (docs/Order & Money Lifecycles). Idempotency-Key is
 *  REQUIRED for withdraw; exceeding withdrawableUsd fails with
 *  400 UNSETTLED_FUNDS when settlement holds are enabled (surfaced verbatim). */
export function withdraw(userId: string, input: { amount: number; currency?: string }, idempotencyKey: string): Promise<Record<string, unknown>> {
  return request(`/users/${encodeURIComponent(userId)}/withdraw`, { body: input, idempotencyKey });
}

/** `GET /users/{userId}/buying-power` — wallet headroom: buyingPowerUsd and
 *  withdrawableUsd (withdrawable < walletBalance when settlement holds exist). */
export function getBuyingPower(userId: string): Promise<{ buyingPowerUsd?: number; withdrawableUsd?: number; [k: string]: unknown }> {
  return request(`/users/${encodeURIComponent(userId)}/buying-power`);
}

/** `POST /users/{userId}/subscribe` — fund subscription (FUND products, e.g. a
 *  USD cash-basket). Used as the fallback purchase path when a fund asset is
 *  not directly quote-and-trade tradable on the partner's OMS. */
export function subscribeFund(userId: string, input: { fundSymbol: string; amount: number }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request(`/users/${encodeURIComponent(userId)}/subscribe`, { body: input, idempotencyKey });
}

/** `GET /users/{userId}` — sub-account detail incl. `walletBalance` (the
 *  documented balance-check call for Bank Connections). 404 when unknown. */
export function getSubAccount(userId: string): Promise<{ subAccountId?: string; externalId?: string; walletBalance?: number; kycStatus?: string; status?: string; [k: string]: unknown }> {
  return request(`/users/${encodeURIComponent(userId)}`);
}

/** `GET /users?externalId=…` — exact partner-side lookup (find-before-create). */
export function findSubAccountsByExternalId(externalId: string): Promise<{ accounts?: Record<string, unknown>[]; users?: Record<string, unknown>[]; count?: number }> {
  return request(`/users?externalId=${encodeURIComponent(externalId)}`);
}

/** `GET /portfolio/performance` (+ or sub-account equivalent). */
export function portfolioPerformance(subAccountId?: string): Promise<Record<string, unknown>> {
  return request(subAccountId ? `/users/${encodeURIComponent(subAccountId)}/portfolio/performance` : '/portfolio/performance');
}

/** `GET /portfolio/history` (+ or sub-account equivalent). */
export function portfolioHistory(subAccountId?: string): Promise<Record<string, unknown>> {
  return request(subAccountId ? `/users/${encodeURIComponent(subAccountId)}/portfolio/history` : '/portfolio/history');
}

/** `GET /market/quotes?symbols=…` — display quotes, up to 50 symbols. */
export function marketQuotes(symbols: string[]): Promise<Record<string, unknown>> {
  if (symbols.length > 50) throw new MyStocksApiError(400, 'marketQuotes: at most 50 symbols per call.');
  return request(`/market/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
}

/** `GET /market/status` — sessions/holidays; also the connectivity probe. */
export function marketStatus(): Promise<Record<string, unknown>> {
  return request('/market/status');
}

/** `GET /market/settlement` — exchange settlement cycles + live-fill target. */
export function marketSettlement(exchange?: string): Promise<Record<string, unknown>> {
  return request(exchange ? `/market/settlement?exchange=${encodeURIComponent(exchange)}` : '/market/settlement');
}

/** `POST /price-alerts` — partner-wide active-alert budget is 200. */
export function createPriceAlert(input: { symbol: string; exchange: string; condition: 'above' | 'below'; threshold: number; repeat?: boolean; clientAlertId?: string }, idempotencyKey?: string): Promise<Record<string, unknown>> {
  return request('/price-alerts', { body: input, idempotencyKey });
}

/** `DELETE /price-alerts/{alertId}`. */
export function deletePriceAlert(alertId: string, idempotencyKey?: string): Promise<void> {
  return request(`/price-alerts/${encodeURIComponent(alertId)}`, { body: {}, idempotencyKey });
}

// ── Webhook signature verification ────────────────────────────────────────────
// MyStocks signs deliveries with `x-mystocks-signature`: HMAC-SHA256 over the
// RAW request body. Verify against the raw bytes from the provider config's
// webhook_secret; the constant-time compare avoids length/timing leakage.

export function verifyMyStocksWebhook(rawBody: string, signatureHeader: string | undefined): boolean {
  const secret = getCredential('mystocks', 'webhook_secret') ?? process.env.MYSTOCKS_WEBHOOK_SECRET;
  if (!secret || !signatureHeader) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
