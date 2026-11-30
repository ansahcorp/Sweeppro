// BNY Mellon — cash & custody provider services.
// Owner workflows (docs/provider-ownership-map.md): external US account
// validation, custody balances, funds transfer to custody targets, FX.
// Tri-party repo stays in repoBroker.ts — same OAuth2 client, separate plane.
//
// Mode contract (like every provider): credentials configured (Admin →
// Integrations, or BNY_CLIENT_ID/BNY_CLIENT_SECRET env — this id's fallbacks)
// → 'live'; otherwise 'simulated' with deterministic mock accounts so the
// dashboards, routes and tests work keyless.
//
// Simulated contracts mirror the documented BNY API shapes from the developer
// marketplace research (2026-10). The live paths follow the Global Payments &
// Trade library names; BNY certifies exact paths + entitlements at onboarding,
// so live wiring is transport-ready but flagged for that certification.

import { getCredential, providerConfigured } from './providerConfig.js';
import { persistExtra, readExtra } from './persist.js';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';

export type BnyMode = 'live' | 'simulated';

export function bnyMode(): BnyMode {
  return providerConfigured('bny') ? 'live' : 'simulated';
}

export function bnyLiveBase(): string {
  return (getCredential('bny', 'env') ?? process.env.BNY_ENV) === 'production'
    ? 'https://api.bnymellon.com'
    : 'https://sandbox.apis.bnymellon.com';
}

// ── Shared shapes ─────────────────────────────────────────────────────────────

export interface BnyAccount {
  accountId: string;
  name: string;
  type: 'Operating USD' | 'Sweeps USD' | 'Custody MMF';
  currency: 'USD';
  balance: number;
  available: number;
  maskedAccountNumber: string;
}

export interface BnyValidation {
  status: 'validated' | 'invalid' | 'not_found';
  mode: BnyMode;
  accountName?: string;
  institution?: string;
  detail: string;
}

export interface BnyTransfer {
  id: string;
  status: 'pending' | 'booked' | 'cancelled';
  amount: number;
  currency: 'USD';
  debitAccountId: string;
  creditAccountNumber: string;
  memo?: string;
  createdAt: string;
  settledAt?: string;
  /** In simulated mode the modeled ledger ends here; live returns the bank ref. */
  bankReference?: string;
}

export interface BnyFxQuote {
  quoteId: string;
  base: string;
  counter: string;
  amount: number;
  convertedAmount: number;
  rate: number;
  rateType: 'reference-mid' | 'bny-deal';
  expiresAt: string;
}

// ── Live transport (client-credentials OAuth2, mirrors repoBroker) ────────────

const TOKEN_CACHE = { token: '', exp: 0 };

export class BnyApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function liveToken(): Promise<string> {
  const clientId = String(getCredential('bny', 'client_id') ?? process.env.BNY_CLIENT_ID ?? '');
  const secret = String(getCredential('bny', 'client_secret') ?? process.env.BNY_CLIENT_SECRET ?? '');
  const res = await fetch(`${bnyLiveBase()}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json().catch(() => ({}) as { access_token?: string; error?: string });
  if (!res.ok || !json.access_token) {
    throw new BnyApiError(res.status, json.error ?? `BNY OAuth2 token exchange failed (HTTP ${res.status})`);
  }
  TOKEN_CACHE.token = json.access_token;
  TOKEN_CACHE.exp = Date.now() + 9 * 60_000;
  return TOKEN_CACHE.token;
}

/** Cached access token for other BNY planes (repoBroker shares the same
 *  OAuth2 client). Throws BnyApiError on failure — callers that prefer a
 *  nullable token wrap it. */
export async function bnyAccessToken(): Promise<string> {
  return TOKEN_CACHE.exp > Date.now() && TOKEN_CACHE.token ? TOKEN_CACHE.token : liveToken();
}

async function bnyLive<T>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
  const doFetch = async (token: string) => fetch(`${bnyLiveBase()}${path}`, {
    method,
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  let token = TOKEN_CACHE.exp > Date.now() ? TOKEN_CACHE.token : await liveToken();
  let res = await doFetch(token);
  // Expired tokens surface as 401 — drop the cache, re-auth once, retry once.
  if (res.status === 401) {
    TOKEN_CACHE.exp = 0;
    token = await liveToken();
    res = await doFetch(token);
  }
  if (!res.ok) throw new BnyApiError(res.status, await res.text().catch(() => `HTTP ${res.status}`));
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// ── Simulated state (in-memory demo ledger; disposable by design) ─────────────

const SIM_ACCOUNTS: BnyAccount[] = [
  { accountId: 'bny-op-main',  name: 'Corporate Operating',     type: 'Operating USD', currency: 'USD', balance: 2_410_500, available: 2_410_500,  maskedAccountNumber: '••••4821' },
  { accountId: 'bny-sw-main',  name: 'Sweep Destination',       type: 'Sweeps USD',    currency: 'USD', balance:   875_250, available:   875_250,  maskedAccountNumber: '••••7735' },
  { accountId: 'bny-mmf-ex1',  name: 'Inst MMF — Federal Govt', type: 'Custody MMF',   currency: 'USD', balance: 4_986_012.4, available: 4_986_012.4, maskedAccountNumber: '••••9017' },
];

const simTransfers = new Map<string, BnyTransfer>();

// ── Transfer ownership (IDOR guard) ──────────────────────────────────────────
// BNY transfer ids are bearer secrets: whoever holds the id could previously
// read or cancel ANY transfer. Every transfer initiated through this API is
// bound to its creator here (persisted, so it survives restarts and covers
// live-mode transfers whose records live at BNY, not locally).
const TRANSFER_OWNERS_KEY = 'bnyTransferOwners';
const transferOwners: Record<string, string> = readExtra<Record<string, string>>(TRANSFER_OWNERS_KEY, {});

function noteTransferOwner(id: string, userId: string): void {
  transferOwners[id] = userId;
  persistExtra(TRANSFER_OWNERS_KEY, transferOwners);
}

/** Throws 404 (not 403) so transfer existence is never confirmed cross-user. */
function assertTransferOwner(id: string, userId: string): void {
  if (transferOwners[id] !== userId) throw new BnyApiError(404, `Transfer not found: ${id}`);
}

// Deterministic sanity check: 10–17 digits, Luhn-valid while in simulated mode.
function luhnValid(digits: string): boolean {
  let sum = 0, dbl = false;
  for (let i = digits.length - 1; i >= 0; i--, dbl = !dbl) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Simulated FX: reference mids with a 25bp modeled spread (marked 'reference-mid').
const SIM_MID_USD: Record<string, number> = { EUR: 0.918, GBP: 0.785, NGN: 1_640, KES: 129.4, CAD: 1.372, JPY: 151.2 };

function simMid(counter: string): number {
  if (counter === 'USD') return 1;
  if (SIM_MID_USD[counter]) return SIM_MID_USD[counter];
  throw new BnyApiError(400, `Unsupported counter currency in simulated FX: ${counter}`);
}

// ── Providers ────────────────────────────────────────────────────────────────

/** Draft shape consumed by POST /api/accounts/link (Bank Links picker). */
export interface BnyLinkableAccount {
  provider: 'bny';
  institutionName: string;
  accountName: string;
  mask: string;
  currency: string;
  balance: number;
  mode: BnyMode;
  /** Custody account id — persisted as the provider account ref for live syncs. */
  externalAccountId: string;
}

/**
 * Bank Links catalogue: the caller's linkable BNY custody accounts. Live mode
 * returns the real Global Payments & Trade balance list; simulated mode returns
 * the deterministic fixtures — same contract either way, so the picker works
 * keyless. Unlike widget aggregators there is no connect handshake: the
 * custody account list IS the connection surface.
 */
export async function listBnyLinkableAccounts(): Promise<{ mode: BnyMode; accounts: BnyLinkableAccount[] }> {
  const { mode, accounts } = await listBnyAccounts();
  return {
    mode,
    accounts: accounts.map(a => ({
      provider: 'bny' as const,
      institutionName: 'BNY Mellon',
      accountName: a.name,
      mask: (a.maskedAccountNumber.match(/\d/g) ?? []).slice(-4).join('') || '••••',
      currency: a.currency,
      balance: a.balance,
      mode,
      externalAccountId: a.accountId,
    })),
  };
}

/** Balances — custody column (sim: three USD custody accounts; live: current-balance API). */
export async function listBnyAccounts(): Promise<{ mode: BnyMode; accounts: BnyAccount[] }> {
  if (bnyMode() === 'simulated') return { mode: 'simulated', accounts: SIM_ACCOUNTS };
  const accounts = await bnyLive<BnyAccount[]>('GET', '/payment/accounts/balances/current');
  return { mode: 'live', accounts };
}

/** Account Validation Service — validates US account status/ownership before a sweep target is accepted. */
export async function validateBnyAccount(accountNumber: string): Promise<BnyValidation> {
  if (bnyMode() === 'simulated') {
    const digits = accountNumber.replace(/ /g, '');
    return luhnValid(digits)
      ? { status: 'validated', mode: 'simulated', accountName: 'Corporate Checking', institution: 'Simulated Custodian', detail: 'Luhn-valid simulated account — ownership modeled as verified.' }
      : { status: 'invalid', mode: 'simulated', detail: 'Checksum failed in simulated mode — modeled as unknown ownership.' };
  }
  const out = await bnyLive<BnyValidation>('POST', '/payment/account-validation', { accountNumber });
  return { ...out, mode: 'live' };
}

/** Funds Transfer — books a transfer into a custody target. Idempotent on the supplied key. */
export async function initiateBnyTransfer(input: { amount: number; currency: 'USD'; debitAccountId: string; creditAccountNumber: string; memo?: string; idempotencyKey: string; ownerUserId: string }): Promise<BnyTransfer> {
  if (bnyMode() === 'simulated') {
    const source = SIM_ACCOUNTS.find(a => a.accountId === input.debitAccountId);
    if (!source) throw new BnyApiError(400, `Unknown debit account: ${input.debitAccountId}`);
    if (input.amount > source.available) throw new BnyApiError(400, `Insufficient available balance in ${source.name}: ${source.available} < ${input.amount}`);
    const wire: BnyTransfer = {
      id: `bny-wire-${randomUUID()}`,
      status: 'pending', amount: Math.round(input.amount * 100) / 100, currency: 'USD',
      debitAccountId: source.accountId, creditAccountNumber: input.creditAccountNumber,
      memo: input.memo, createdAt: new Date().toISOString(),
    };
    wire.bankReference = `SIM-${createHmac('sha256', 'bny-sim').update(wire.id).digest('hex').slice(0, 12).toUpperCase()}`;
    simTransfers.set(wire.id, wire);
    noteTransferOwner(wire.id, input.ownerUserId);
    return wire;
  }
  // Live: the debit account must come from the custody account list — never
  // validate against simulated fixtures on the live path.
  const { accounts } = await listBnyAccounts();
  if (!accounts.some(a => a.accountId === input.debitAccountId)) {
    throw new BnyApiError(400, `Unknown debit account: ${input.debitAccountId}`);
  }
  const { idempotencyKey, ownerUserId, ...payload } = input;
  const out = await bnyLive<BnyTransfer>('POST', '/payment/funds-transfer', payload, {
    'Idempotency-Key': idempotencyKey,
  });
  noteTransferOwner(out.id, ownerUserId);
  return out;
}

/** Funds Transfer status — simulated ledger books on the first poll (modeled T+0 settlement). */
export async function getBnyTransfer(id: string): Promise<BnyTransfer> {
  if (bnyMode() === 'simulated') {
    const t = simTransfers.get(id);
    if (!t) throw new BnyApiError(404, `Transfer not found: ${id}`);
    if (t.status === 'pending') { t.status = 'booked'; t.settledAt = new Date().toISOString(); }
    return t;
  }
  return bnyLive<BnyTransfer>('GET', `/payment/funds-transfer/${encodeURIComponent(id)}`);
}

/** Cancel a pending transfer (simulated: pending→cancelled; live mirrors funds-transfer cancel). */
export async function cancelBnyTransfer(id: string): Promise<BnyTransfer> {
  if (bnyMode() === 'simulated') {
    const t = simTransfers.get(id);
    if (!t) throw new BnyApiError(404, `Transfer not found: ${id}`);
    if (t.status !== 'pending') throw new BnyApiError(409, `Transfer not cancelable in status ${t.status}`);
    t.status = 'cancelled';
    return t;
  }
  return bnyLive<BnyTransfer>('POST', `/payment/funds-transfer/${encodeURIComponent(id)}/cancel`, {});
}

/** Ownership-checked reads/writes for the HTTP layer — raw fns stay for tests/admin tooling. */
export async function getBnyTransferForUser(id: string, userId: string): Promise<BnyTransfer> {
  assertTransferOwner(id, userId);
  return getBnyTransfer(id);
}

export async function cancelBnyTransferForUser(id: string, userId: string): Promise<BnyTransfer> {
  assertTransferOwner(id, userId);
  return cancelBnyTransfer(id);
}

/** FX quote — custody FX execution preview (sim: reference-mid with 25bp spread; live: deal API). */
export async function quoteBnyFx(base: 'USD', counter: string, amount: number): Promise<BnyFxQuote> {
  if (bnyMode() === 'simulated') {
    if (base !== 'USD') throw new BnyApiError(400, 'Simulated FX quotes are USD-based (custody ledger is USD).');
    const mid = simMid(counter);
    const rate = mid * 1.0025; // modeled 25bp
    return {
      quoteId: `bny-fx-${randomUUID()}`, base, counter, amount,
      convertedAmount: Math.round(amount * rate * 100) / 100,
      rate: Math.round(rate * 10000) / 10000, rateType: 'reference-mid',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
  }
  const out = await bnyLive<BnyFxQuote>('POST', '/fx/quotes', { base, counter, amount });
  return out;
}

/** Exposed for tests: reset the simulated transfer ledger between suites. */
export function resetBnySim(): void {
  simTransfers.clear();
}

/** Timing-safe digest check for integrations screens displaying mode provenance. */
export function bnyModeDigestMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected), b = Buffer.from(actual);
  return timingSafeEqual(a, b);
}
