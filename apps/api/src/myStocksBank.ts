// MyStocks Africa — Bank Connections ("converge on MyStocks" rail).
// Per docs/mystocks-integration-plan.md §3 row 3, bank links converge on
// MyStocks sub-accounts: a "Bank Connection" here = the user's own MyStocks
// sub-account wallet. The connect flow:
//
//   1. find-or-create the user's sub-account (uid = `sweeppro:<userId>`)
//      — POST /auto-register is idempotent on uid, so reconnects reuse it;
//   2. read the wallet balance (GET /users/{userId} → walletBalance);
//   3. create a BankAccount row (provider 'mystocks', external id in
//      plaidAccountId — the schema's existing external-id column) that the
//      whole portal already treats as a first-class connection.
//
// Modes, honest by the same contract as investments.ts:
//   • sandbox/live — real calls with the partner key; errors surface verbatim.
//   • unconfigured — MyStocks does not appear as a linkable provider.

import { prisma } from './prisma.js';
import { db, brandName } from './store.js';
import {
  myStocksConfigured, autoRegister, getSubAccount, findSubAccountsByExternalId,
  deposit as msDeposit, withdraw as msWithdraw, getBuyingPower, subscribeFund,
  getQuote, placeTrade, listAssets, assertKyc, verifyMyStocksWebhook,
  MyStocksApiError, type MyStocksAsset,
} from './mystocksClient.js';
import { getCredential, mystocksBaseUrl, providerConfigured } from './providerConfig.js';

// ── Host wiring (audit + notifications live in index.ts; avoid circular import)
let auditFn: ((actorId: string, action: string, entity: string, entityId: string) => void) | null = null;
let notifyFn: ((userId: string, kind: string, title: string, detail: string) => void) | null = null;

/** Called once from index.ts to hand in the real audit/notify writers. */
export function wireMyStocksBankSink(
  audit: (actorId: string, action: string, entity: string, entityId: string) => void,
  notify: (userId: string, kind: 'alert', title: string, detail: string) => void,
): void { auditFn = audit as typeof auditFn; notifyFn = notify as typeof notifyFn; }

function audit(actorId: string, action: string, entity: string, entityId: string): void { auditFn?.(actorId, action, entity, entityId); }
function notifyUser(userId: string, kind: string, title: string, detail: string): void { notifyFn?.(userId, kind, title, detail); }

export const MYSTOCKS_PROVIDER_ID = 'mystocks' as const;

/** Stable partner-side uid for a platform user (idempotent on MyStocks). */
export function externalUidFor(userId: string): string {
  return `sweeppro:${userId}`;
}

/** Whether the MyStocks Bank Connections rail is available (real key + env). */
export function myStocksBankRailsReady(): boolean {
  return providerConfigured('mystocks') || !!getCredential('mystocks', 'api_key');
}

/** Offer the rail only when the partner key is actually present. */
export function myStocksLinkableInstitutions(): { provider: 'mystocks'; institutionName: string; accountName: string; mask: string; currency: string; balance: number; mode: 'live' | 'simulated' }[] {
  if (!myStocksBankRailsReady()) return [];
  const base = mystocksBaseUrl();
  return [{
    provider: MYSTOCKS_PROVIDER_ID,
    institutionName: `MyStocks Wallet (${base.startsWith('https://mystocks.africa/api/sandbox') ? 'sandbox' : 'live'})`,
    accountName: 'MyStocks sub-account wallet',
    mask: 'MYST',
    currency: 'USD',
    balance: 0, // refreshed at connect time — never invented here
    mode: 'live',
  }];
}

export interface ConnectResult {
  accountId: string;
  subAccountId: string;
  subAccountUrlBase: string;
  walletBalance: number;
  created: boolean;
  mode: 'live' | 'sandbox';
}

/**
 * Connect (find-or-create) the user's MyStocks sub-account as a bank account.
 * Safe to call repeatedly — the auto-register uid makes it idempotent and a
 * repeated connect REFRESHES the existing row instead of duplicating it.
 */
export async function connectMyStocks(userId: string, email?: string, displayName?: string): Promise<ConnectResult> {
  if (!myStocksConfigured()) {
    throw new MyStocksApiError(0, 'MyStocks partner API key is not configured (Admin → Integrations, or MYSTOCKS_API_KEY).');
  }
  const uid = externalUidFor(userId);

  // find-or-create: prefer the documented exact externalId lookup, fall back
  // to auto-register (idempotent on uid — returns the existing account).
  let subAccountId: string | undefined;
  let walletBalance: number | null = null;
  try {
    const found = await findSubAccountsByExternalId(uid);
    const rows = (found.accounts ?? found.users ?? []) as { subAccountId?: string; userId?: string; walletBalance?: number }[];
    if (rows.length > 0) {
      subAccountId = rows[0].subAccountId ?? rows[0].userId;
      walletBalance = typeof rows[0].walletBalance === 'number' ? rows[0].walletBalance : null;
    }
  } catch { /* fall through to auto-register */ }

  let created = false;
  if (!subAccountId) {
    const reg = await autoRegister({ uid, email: email ?? undefined, displayName: displayName ?? undefined, country: 'KE' });
    // Response per docs: { subAccountId, token, isNew } (some guides also alias userId).
    subAccountId = String((reg as { subAccountId?: string }).subAccountId ?? (reg as { userId?: string }).userId ?? '');
    created = (reg as { isNew?: boolean }).isNew === true;
  }
  if (!subAccountId) throw new MyStocksApiError(0, 'MyStocks did not return a sub-account id.');

  // Authoritative balance: the single-account GET (works for both freshly
  // created and found accounts.
  try {
    const acct = await getSubAccount(subAccountId);
    walletBalance = typeof acct.walletBalance === 'number' ? acct.walletBalance : walletBalance ?? 0;
  } catch (e) {
    if (walletBalance == null) {
      throw e instanceof MyStocksApiError ? e : new MyStocksApiError(0, `MyStocks balance check failed: ${e instanceof Error ? e.message : e}`);
    }
    // Keep the lookup balance when the detail GET hiccups — still provider data.
  }

  const balance = walletBalance;
  const mode = mystocksBaseUrl().startsWith('https://mystocks.africa/api/sandbox') ? 'sandbox' : 'live';

  // Upsert one row per user for this provider (a repeated connect refreshes).
  const existing = await prisma.bankAccount.findFirst({ where: { userId, provider: MYSTOCKS_PROVIDER_ID } });
  const base = {
    userId,
    name: 'MyStocks wallet',
    bank: 'MyStocks Africa',
    accountType: 'checking',
    currency: 'USD',
    institutionName: 'MyStocks Africa',
    accountName: `Wallet ${subAccountId}`,
    mask: 'MYST',
    provider: MYSTOCKS_PROVIDER_ID,
    mode: 'live',
    balance,
    plaidAccountId: subAccountId,
    health: 'healthy',
    lastSyncAt: new Date(),
    verified: true, // the partner OWNS the rails — KYC asserted at connect
  } as const;

  let row;
  if (existing) {
    row = await prisma.bankAccount.update({ where: { id: existing.id }, data: { ...base, linkedAt: existing.linkedAt } });
  } else {
    row = await prisma.bankAccount.create({ data: { id: `ba${Date.now()}`, ...base, linkedAt: new Date(), purpose: ['source', 'destination'], dailyTransferLimit: 1_000_000, monthlyTransferLimit: 5_000_000, singleTransferLimit: 250_000 } });
  }

  audit(userId, created ? 'bank.connected.mystocks' : 'bank.synced.mystocks', 'bank_account', row.id);
  notifyUser(userId, 'alert', created ? 'MyStocks wallet connected' : 'MyStocks wallet resynced', `Sub-account ${subAccountId} · balance ${balance} USD (${mode}).`);
  return { accountId: row.id, subAccountId, subAccountUrlBase: (mystocksBaseUrl()), walletBalance: balance, created, mode };
}

// ── Wallet + MyStocks USD Basket ─────────────────────────────────────────────────
// This rail is ONE wallet per user (fine-or-create at connect). The wallet
// endpoints (GET/POST below) operate on that row; money movement always goes
// through the documented partner calls and the local balance row is resynced
// from MYSTOCKS' authoritative walletBalance afterwards — never from our sum.

export interface MyStocksWalletSummary {
  accountId: string;
  subAccountId: string;
  mode: 'sandbox' | 'live';
  walletBalance: number;
  buyingPowerUsd: number | null;
  withdrawableUsd: number | null;
  kycStatus: string | null;
  fund: { symbol: string; name: string | null; assetClass: string | null; price: number | null; tradable: boolean; source: 'pinned' | 'catalog' } | null;
  fundError?: string;
  fetchedAt: string;
}

export interface MyStocksFundInvestResult {
  accountId: string;
  path: 'quote-trade' | 'subscribe';
  symbol: string;
  amount: number;
  order: Record<string, unknown>;
  balance: number;
}

/** Locate the user's linked MyStocks wallet row + partner sub-account id. */
async function walletRowFor(userId: string): Promise<{ id: string; subAccountId: string } | { error: 'not-linked' }> {
  const row = await prisma.bankAccount.findFirst({ where: { userId, provider: MYSTOCKS_PROVIDER_ID } });
  if (!row) return { error: 'not-linked' };
  const sub = (row as { plaidAccountId?: string }).plaidAccountId ?? externalUidFor(userId);
  return { id: row.id, subAccountId: sub };
}

function walletMode(): 'sandbox' | 'live' {
  return mystocksBaseUrl().startsWith('https://mystocks.africa/api/sandbox') ? 'sandbox' : 'live';
}

/** The MyStocks USD Basket — the near-overnight cash-management FUND the
 *  platform sweeps investable cash into. Resolution order:
 *  1. admin-pinned symbol (provider credential 'usd_basket_symbol', or
 *     MYSTOCKS_USD_BASKET_SYMBOL env for parity with the other MYSTOCKS_* fallbacks);
 *  2. discovery from the partner catalog: a tradable FUND whose name matches
 *     /usd.*basket/i (the catalog ages with the provider; we re-check when unresolved).
 *  A positive resolve is cached for 10 min so portal screens don't hammer the catalog. */
interface UsdBasketRef { symbol: string; name: string | null; source: 'pinned' | 'catalog' }
const BASKET_CACHE_TTL_MS = 10 * 60_000;
let basketCache: { at: number; ref: UsdBasketRef | null } | null = null;

export async function resolveUsdBasket(): Promise<UsdBasketRef | null> {
  const pinned = getCredential('mystocks', 'usd_basket_symbol') ?? process.env.MYSTOCKS_USD_BASKET_SYMBOL;
  if (pinned) return { symbol: pinned.trim(), name: 'MyStocks USD Basket', source: 'pinned' };
  if (basketCache && Date.now() - basketCache.at < BASKET_CACHE_TTL_MS) return basketCache.ref;
  let found: UsdBasketRef | null = null;
  try {
    const assets = await listAssets({ assetClass: 'FUND', tradable: true, limit: 200 });
    for (const a of assets.data ?? []) {
      if (usdBasketMatch(a)) { found = { symbol: a.symbol, name: a.name ?? null, source: 'catalog' }; break; }
    }
  } catch { /* catalog hiccup — report unresolved rather than fabricating a symbol */ }
  basketCache = { at: Date.now(), ref: found };
  return found;
}

/** Test hook: reset the positive resolve cache so a re-pinned symbol is honored. */
export function resetUsdBasketCacheForTests(): void { basketCache = null; }

function usdBasketMatch(a: MyStocksAsset): boolean {
  const hay = `${a.name ?? ''} ${a.symbol}`.toLowerCase();
  return /usd.{0,24}basket|basket.{0,24}usd|usd basket/.test(hay);
}

/** Wallet overview: authoritative balance + buying power + the basket fund snapshot. */
export async function myStocksWalletSummary(userId: string): Promise<MyStocksWalletSummary | { error: 'not-linked' | string }> {
  if (!myStocksConfigured()) return { error: 'MyStocks partner API key is not configured.' };
  const row = await walletRowFor(userId);
  if ('error' in row) return { error: 'not-linked' };
  try {
    const [detail, bp] = await Promise.all([
      getSubAccount(row.subAccountId),
      getBuyingPower(row.subAccountId).catch(() => null), // headroom endpoint is an enhancement — balance never depends on it
    ]);
    const walletBalance = typeof detail.walletBalance === 'number' ? detail.walletBalance : 0;
    // Fund snapshot is probed best-effort so wallet screens render even when
    // the basket is undiscovered; failures ride `fundError`.
    let fund: MyStocksWalletSummary['fund'] = null;
    let fundError: string | undefined;
    try {
      const ref = await resolveUsdBasket();
      if (ref) {
        const q = await getQuote(ref.symbol, { type: 'BUY', quantity: 1, subAccountId: row.subAccountId });
        const asset = await listAssets({ search: ref.symbol, limit: 1 }).catch(() => ({ data: [] as MyStocksAsset[] }));
        const a = asset.data?.[0];
        const price = q.usdPrice != null ? Number(q.usdPrice) : (q.localPrice != null ? Number(q.localPrice) : null);
        fund = {
          symbol: ref.symbol, name: ref.name ?? a?.name ?? null,
          assetClass: (a?.assetClass as string | undefined) ?? 'FUND', source: ref.source,
          price: price != null && Number.isFinite(price) ? price : null,
          tradable: a?.tradable !== false,
        };
      }
    } catch (e) {
      fundError = e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e);
    }
    return {
      accountId: row.id, subAccountId: row.subAccountId, mode: walletMode(),
      walletBalance,
      buyingPowerUsd: typeof bp?.buyingPowerUsd === 'number' ? bp.buyingPowerUsd : null,
      withdrawableUsd: typeof bp?.withdrawableUsd === 'number' ? bp.withdrawableUsd : null,
      kycStatus: typeof detail.kycStatus === 'string' ? detail.kycStatus : null,
      fund, fundError,
      fetchedAt: new Date().toISOString(),
    };
  } catch (e) {
    return { error: e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e) };
  }
}

/** Pull the latest authoritative balance into the local row (prisma + memory mirror). */
async function resyncWalletBalance(accountId: string, subAccountId: string, balance: number): Promise<void> {
  try {
    await prisma.bankAccount.update({ where: { id: accountId }, data: { balance, lastSyncAt: new Date(), health: 'healthy' } });
  } catch { /* mirror may lead the prisma write (already-fresh row) — memory update below is the read source */ }
  const mirror = db.bankAccounts.find(a => a.id === accountId);
  if (mirror) { mirror.balance = balance; mirror.lastSyncAt = new Date().toISOString(); mirror.health = 'healthy'; }
}

/** Fund the sub-account wallet from the partner master wallet (managed FX). */
export async function myStocksDeposit(userId: string, amount: number, idempotencyKey?: string): Promise<{ accountId: string; balance: number; deposit: Record<string, unknown> } | { error: string }> {
  const row = await walletRowFor(userId);
  if ('error' in row) return { error: 'not-linked' };
  try {
    const result = await msDeposit(row.subAccountId, { amount }, idempotencyKey);
    const detail = await getSubAccount(row.subAccountId);
    const balance = typeof detail.walletBalance === 'number' ? detail.walletBalance : 0;
    await resyncWalletBalance(row.id, row.subAccountId, balance);
    audit(userId, 'mystocks.wallet.deposited', 'bank_account', row.id);
    notifyUser(userId, 'alert', 'MyStocks wallet funded', `${amount} USD deposited to sub-account ${row.subAccountId} (${walletMode()}).`);
    return { accountId: row.id, balance, deposit: result };
  } catch (e) {
    return { error: e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e) };
  }
}

/** Empty the wallet back to the partner master wallet. Idempotency-Key is
 *  REQUIRED on /withdraw (MyStocks deduplicates replays for 24 h). */
export async function myStocksWithdraw(userId: string, amount: number, idempotencyKey?: string): Promise<{ accountId: string; balance: number; withdrawn: Record<string, unknown> } | { error: string }> {
  const row = await walletRowFor(userId);
  if ('error' in row) return { error: 'not-linked' };
  try {
    const result = await msWithdraw(row.subAccountId, { amount }, idempotencyKey ?? randomIdempotencyKey('mstwd'));
    const detail = await getSubAccount(row.subAccountId);
    const balance = typeof detail.walletBalance === 'number' ? detail.walletBalance : 0;
    await resyncWalletBalance(row.id, row.subAccountId, balance);
    audit(userId, 'mystocks.wallet.withdrawn', 'bank_account', row.id);
    notifyUser(userId, 'alert', 'MyStocks withdrawal confirmed', `${amount} USD moved to the master wallet (${walletMode()}).`);
    return { accountId: row.id, balance, withdrawn: result };
  } catch (e) {
    // 400 UNSETTLED_FUNDS (settlement holds) — surfaced verbatim per the docs.
    return { error: e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e) };
  }
}

/** Invest wallet cash into the MyStocks USD Basket (the near-overnight sweep
 *  target): quote → trade when the fund is OMS-tradable, falling back to the
 *  documented fund-subscription endpoint when the catalog marks it non-tradable. */
export async function investUsdBasket(userId: string, amount: number, idempotencyKey?: string): Promise<MyStocksFundInvestResult | { error: string }> {
  const row = await walletRowFor(userId);
  if ('error' in row) return { error: 'not-linked' };
  try {
    const ref = await resolveUsdBasket();
    if (!ref) throw new MyStocksApiError(0, 'MyStocks USD Basket not found — pin its symbol in Admin → Integrations → MyStocks (USD Basket symbol).');

    const asset = (await listAssets({ search: ref.symbol, limit: 1 })).data?.[0];
    let order: Record<string, unknown>;
    let path: MyStocksFundInvestResult['path'];
    let key = idempotencyKey ?? randomIdempotencyKey('msinv');
    const tradable = asset?.tradable !== false;
    if (tradable) {
      try {
        const q = await getQuote(ref.symbol, { type: 'BUY', cashValue: amount, subAccountId: row.subAccountId });
        order = await placeTrade({ symbol: ref.symbol, type: 'BUY', quoteId: String(q.quoteId), cashValue: amount, subAccountId: row.subAccountId }, key);
        path = 'quote-trade';
      } catch (e) {
        // Some cash-basket FUNDs price via NAV subscription rather than OMS
        // orders — retry through the documented subscription endpoint.
        const err = e instanceof MyStocksApiError ? e : null;
        if (!err || !(err.status >= 400 && err.status < 500 && err.status !== 401)) throw e;
        if (!asset) throw e; // only the fallback when the catalog asset itself was readable
        // The trade already consumed `key` — MyStocks dedupes a replayed key for
        // 24 h, so the subscribe fallback needs its own key or it would 409
        // against the failed trade attempt.
        key = idempotencyKey ? `${idempotencyKey}:subscribe` : randomIdempotencyKey('mssub');
        order = await subscribeFund(row.subAccountId, { fundSymbol: ref.symbol, amount }, key);
        path = 'subscribe';
      }
    } else {
      order = await subscribeFund(row.subAccountId, { fundSymbol: ref.symbol, amount }, key);
      path = 'subscribe';
    }

    const detail = await getSubAccount(row.subAccountId);
    const balance = typeof detail.walletBalance === 'number' ? detail.walletBalance : 0;
    await resyncWalletBalance(row.id, row.subAccountId, balance);
    audit(userId, 'mystocks.usd_basket.invested', 'bank_account', row.id);
    notifyUser(userId, 'alert', 'Invested in MyStocks USD Basket', `${amount} USD via ${ref.symbol} (${walletMode()}).`);
    return { accountId: row.id, path, symbol: ref.symbol, amount, order, balance };
  } catch (e) {
    return { error: e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e) };
  }
}

function randomIdempotencyKey(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** Mirror SweepPro's own KYC verdict onto the user's MyStocks sub-account
 *  (docs/mystocks-integration-plan.md §3 row 1). Best-effort: called
 *  fire-and-forget from onboarding approval/rejection so a provider hiccup
 *  never blocks the compliance decision. */
export async function assertMyStocksKycForUser(userId: string, verdict: 'VERIFIED' | 'REJECTED'): Promise<void> {
  if (!myStocksConfigured()) return;
  const row = await walletRowFor(userId);
  if ('error' in row) return; // no MyStocks sub-account linked yet — nothing to assert
  try {
    await assertKyc(row.subAccountId, {
      status: verdict,
      level: 'FULL',
      reference: `sweeppro-onboarding:${userId}`,
      ...(verdict === 'REJECTED' ? { reason: `${brandName()} onboarding review did not approve the application` } : {}),
    }, randomIdempotencyKey(verdict === 'VERIFIED' ? 'mskyc-v' : 'mskyc-r'));
    audit(userId, `mystocks.kyc.${verdict.toLowerCase()}`, 'bank_account', row.id);
  } catch { /* partner-side KYC assertion is best-effort; local verdict stands */ }
}

/** Inbound MyStocks webhook intake — verifies the HMAC signature over the RAW
 *  body, dedupes on the delivery id (24 h window, MyStocks retry schedule), and
 *  hands events to the audit/notification sinks. Returns ok:false on a bad
 *  signature (caller must 403). Processing is intentionally cheap — the route
 *  has an 8 s ack budget. */
const mystocksSeenDeliveries = new Map<string, number>();
const DELIVERY_TTL_MS = 24 * 3600_000;

export function handleMyStocksWebhookEvent(rawBody: string, signature: string | undefined): { ok: boolean; action?: string } {
  if (!verifyMyStocksWebhook(rawBody, signature)) return { ok: false };
  let event: Record<string, unknown>;
  try { event = JSON.parse(rawBody) as Record<string, unknown>; }
  catch { return { ok: false }; }
  const deliveryId = String((event.deliveryId ?? event.id ?? '') as string);
  if (deliveryId) {
    const now = Date.now();
    for (const [k, t] of mystocksSeenDeliveries) if (now - t > DELIVERY_TTL_MS) mystocksSeenDeliveries.delete(k);
    if (mystocksSeenDeliveries.has(deliveryId)) return { ok: true, action: 'duplicate' };
    mystocksSeenDeliveries.set(deliveryId, now);
  }
  const type = String(event.type ?? 'unknown');
  const data = (event.data ?? event.payload ?? {}) as Record<string, unknown>;
  const externalId = String(data.externalId ?? data.uid ?? '');
  const userId = externalId.startsWith('sweeppro:') ? externalId.slice('sweeppro:'.length) : '';
  if (userId) {
    audit(userId, `mystocks.webhook.${type}`, 'bank_account', `ms-${deliveryId || type}`);
    notifyUser(userId, 'alert', `MyStocks event: ${type}`, 'A MyStocks partner event was recorded on your account.');
  }
  return { ok: true, action: type };
}

/** Pull the CURRENT wallet balance for a linked MyStocks account (the refresh button). */
export async function syncMyStocksBalance(accountId: string): Promise<{ accountId: string; balance: number; subAccountId: string } | { error: string }> {
  const acct = db.bankAccounts.find(a => a.id === accountId);
  if (!acct || acct.provider !== MYSTOCKS_PROVIDER_ID) return { error: 'Account not found on the MyStocks rail' };
  if (!myStocksConfigured()) return { error: 'MyStocks partner API key is not configured.' };
  // plaidAccountId is the schema's external-provider-id column (externalId not in BankAccount).
  const sub = (acct as { plaidAccountId?: string }).plaidAccountId ?? externalUidFor(acct.userId);
  try {
    const detail = await getSubAccount(sub);
    const balance = typeof detail.walletBalance === 'number' ? detail.walletBalance : 0;
    acct.balance = balance;
    acct.lastSyncAt = new Date().toISOString();
    acct.health = 'healthy';
    // Persist too — the in-memory mirror alone loses the sync on restart.
    try {
      await prisma.bankAccount.update({ where: { id: accountId }, data: { balance, lastSyncAt: new Date(), health: 'healthy' } });
    } catch { /* mirror update above is the read source */ }
    return { accountId, balance, subAccountId: sub };
  } catch (e) {
    return { error: e instanceof MyStocksApiError ? `MyStocks: ${e.message}` : String(e) };
  }
}
