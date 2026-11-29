// Per-user accounting bookkeeping store for QuickBooks / Xero OAuth connections.
// The OAuth callbacks (index.ts) persist the exchanged tokens and the accounts
// they link here so the user portal can serve REAL account balances from the
// provider's API instead of fabricated/simulated ones. Tokens are server-side
// only — never returned to the client (same contract as LinkedAccountDraft).
//
// Dual contract for every response, honest by construction:
//   • A provider link exists  → 'live' mode: balances come from a fresh call to
//     the provider's API using the stored (refreshed) access token; if that
//     call fails, the error is surfaced on the payload and NO numbers are made
//     up (empty list + error field, mirroring the MyStocks pattern).
//   • No provider link exists → 'simulated' mode: a clearly-labeled
//     deterministic demo book, so the portal keeps rendering before any real
//     connection exists. Demo numbers are static per user, not per request.

import { getCredential } from './providerConfig.js';
import {
  fetchQuickBooksAccounts,
  fetchXeroAccounts,
  fetchSageAccounts,
  fetchFreshBooksAccounts,
  fetchZohoAccounts,
} from './integrations.js';

// ── Types ────────────────────────────────────────────────────────────────────

export type AccountingProvider = 'quickbooks' | 'xero' | 'sage' | 'freshbooks' | 'zoho';

/** What one OAuth callback hands us after a successful code exchange. */
export interface AccountingLink {
  provider: AccountingProvider;
  realmId?: string;     // QuickBooks company id (required for its API calls)
  tenantId?: string;    // Xero organisation id
  orgId?: string;       // Zoho organization id / Sage business id
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;  // epoch ms — for refresh scheduling
  connectedAt: string;
  // Snapshot of the accounts fetched at connect time (first paint before a
  // refresh succeeds; also the only bookkeeping content if the provider's API
  // goes offline later — disclosed as a stale-live snapshot, never simulated).
  accounts: AccountingAccount[];
  fetchedAt: string;
}

export interface AccountingAccount {
  id: string;
  name: string;
  balance: number;
  currency: string;
}

export interface AccountingAccountsResponse {
  mode: 'live' | 'simulated';
  error?: string;        // set when a live fetch FAILED — no numbers invented
  stale?: boolean;       // live snapshot served from connect-time cache
  accounts: AccountingAccount[];
  fetchedAt?: string;
}

const QUICKBOOKS_TTL_MS = 45 * 60_000;   // QB access tokens live ~1h; refresh early
const XERO_TTL_MS = 25 * 60_000;         // Xero access tokens live ~30m
const OAUTH_TTL_MS = 50 * 60_000;        // Sage/FreshBooks/Zoho default (~1h)

// ── Store (plain object so persist.ts's loaded/wired JSON round-trip works) ───

/** userId → provider → link. Keyed per user; one link per provider per user. */
export const accountingLinks: Record<string, Partial<Record<AccountingProvider, AccountingLink>>> = {};

function linksFor(userId: string): Partial<Record<AccountingProvider, AccountingLink>> {
  accountingLinks[userId] ??= {};
  return accountingLinks[userId]!;
}

/** Record/update a link — called by the OAuth callback after a real exchange. */
export function upsertAccountingLink(
  userId: string,
  provider: AccountingProvider,
  data: Omit<AccountingLink, 'provider' | 'connectedAt' | 'fetchedAt' | 'accounts'>,
  accounts: AccountingAccount[],
): void {
  const now = new Date().toISOString();
  const prev = linksFor(userId)[provider];
  linksFor(userId)[provider] = {
    provider,
    ...data,
    connectedAt: prev?.connectedAt ?? now, // preserve the original link date
    accounts,
    fetchedAt: now,
  };
}

/** Drop a user's link (integration disconnect / credential clear). */
export function clearAccountingLink(userId: string, provider: AccountingProvider): boolean {
  const m = accountingLinks[userId];
  if (!m || !m[provider]) return false;
  delete m[provider];
  return true;
}

function connectedProviders(userId: string): AccountingProvider[] {
  const m = accountingLinks[userId];
  if (!m) return [];
  return (Object.keys(m) as AccountingProvider[]).filter(p => !!m[p]);
}

// ── Token refresh (real providers, real endpoints) ───────────────────────────

async function refreshQuickBooksToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  // Same Basic-auth token endpoint the authorization exchange uses.
  const QUICKBOOKS_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
  const clientId = getCredential('quickbooks', 'client_id');
  const clientSecret = getCredential('quickbooks', 'client_secret');
  if (!clientId || !clientSecret) throw new Error('QuickBooks not configured');
  const res = await fetch(QUICKBOOKS_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`QuickBooks token refresh: ${json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in ?? 3600 };
}

async function refreshXeroToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const XERO_TOKEN_URL = 'https://identity.xero.com/connect/token';
  const clientId = getCredential('xero', 'client_id');
  const clientSecret = getCredential('xero', 'client_secret');
  if (!clientId || !clientSecret) throw new Error('Xero not configured');
  const res = await fetch(XERO_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`Xero token refresh: ${json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in ?? 1800 };
}

async function refreshSageToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const clientId = getCredential('sage', 'client_id');
  const clientSecret = getCredential('sage', 'client_secret');
  if (!clientId || !clientSecret) throw new Error('Sage not configured');
  const res = await fetch('https://oauth.sage.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`Sage token refresh: ${json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in ?? 3600 };
}

async function refreshFreshBooksToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const clientId = getCredential('freshbooks', 'client_id');
  const clientSecret = getCredential('freshbooks', 'client_secret');
  if (!clientId || !clientSecret) throw new Error('FreshBooks not configured');
  const res = await fetch('https://api.freshbooks.com/auth/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`FreshBooks token refresh: ${json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in ?? 86400 };
}

async function refreshZohoToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const clientId = getCredential('zoho', 'client_id');
  const clientSecret = getCredential('zoho', 'client_secret');
  const dc = getCredential('zoho', 'data_center') ?? 'com';
  if (!clientId || !clientSecret) throw new Error('Zoho Books not configured');
  const res = await fetch(`https://accounts.zoho.${dc}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: refreshToken,
      client_id: clientId, client_secret: clientSecret,
    }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`Zoho token refresh: ${json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in ?? 3600 };
}

const REFRESHERS: Record<AccountingProvider, (rt: string) => Promise<{ accessToken: string; refreshToken: string; expiresIn: number }>> = {
  quickbooks: refreshQuickBooksToken,
  xero: refreshXeroToken,
  sage: refreshSageToken,
  freshbooks: refreshFreshBooksToken,
  zoho: refreshZohoToken,
};

const TOKEN_TTL: Record<AccountingProvider, number> = {
  quickbooks: QUICKBOOKS_TTL_MS,
  xero: XERO_TTL_MS,
  sage: OAUTH_TTL_MS,
  freshbooks: OAUTH_TTL_MS,
  zoho: OAUTH_TTL_MS,
};

/** Ensure the stored accessToken is fresh; refresh it in place when due. */
async function ensureFreshToken(userId: string, provider: AccountingProvider, link: AccountingLink): Promise<void> {
  const ttl = TOKEN_TTL[provider];
  if (Date.now() < link.accessTokenExpiresAt - ttl * 0.25) return; // still fresh
  const refreshed = await REFRESHERS[provider](link.refreshToken);
  link.accessToken = refreshed.accessToken;
  link.refreshToken = refreshed.refreshToken;
  link.accessTokenExpiresAt = Date.now() + refreshed.expiresIn * 1000;
}

// ── Live fetchers (per provider) ─────────────────────────────────────────────

async function fetchAccountsFor(userId: string, provider: AccountingProvider): Promise<{ accounts: AccountingAccount[]; stale: boolean }> {
  const link = linksFor(userId)[provider];
  if (!link) throw new Error(`${provider} not linked`);
  await ensureFreshToken(userId, provider, link);
  let accounts: AccountingAccount[];
  switch (provider) {
    case 'quickbooks':
      accounts = await fetchQuickBooksAccounts(link.accessToken, link.realmId ?? '');
      break;
    case 'xero':
      accounts = await fetchXeroAccounts(link.accessToken, link.tenantId ?? '');
      break;
    case 'sage':
      accounts = await fetchSageAccounts(link.accessToken);
      break;
    case 'freshbooks':
      accounts = await fetchFreshBooksAccounts(link.accessToken);
      break;
    case 'zoho':
      accounts = await fetchZohoAccounts(link.accessToken, link.orgId);
      break;
  }
  // Refresh the connect-time snapshot so a later live outage serves the last
  // GOOD numbers (stale-live mode), not a simulation.
  link.accounts = accounts;
  link.fetchedAt = new Date().toISOString();
  return { accounts, stale: false };
}

// ── Simulated fallback book (deterministic per provider, clearly labeled) ─────

const SIM_BOOKS: Record<AccountingProvider, { name: string; balance: number; currency: string }[]> = {
  quickbooks: [
    { name: 'Main Checking',    balance: 482_300.00, currency: 'USD' },
    { name: 'Payroll Account',  balance: 118_940.55, currency: 'USD' },
    { name: 'Savings',          balance: 350_000.00, currency: 'USD' },
  ],
  xero: [
    { name: 'Business Bank Account', balance: 274_517.20, currency: 'USD' },
    { name: 'Foreign Currency',      balance:  41_802.00, currency: 'EUR' },
  ],
  sage: [
    { name: 'Business Current Account', balance: 198_440.10, currency: 'GBP' },
    { name: 'Savings',                 balance:  75_000.00, currency: 'GBP' },
  ],
  freshbooks: [
    { name: 'Business Checking', balance: 96_210.40, currency: 'USD' },
    { name: 'Expense Account',   balance:      0.00, currency: 'USD' },
  ],
  zoho: [
    { name: 'Current Account', balance: 310_775.60, currency: 'USD' },
    { name: 'Petty Cash',      balance:   2_500.00, currency: 'USD' },
  ],
};

/**
 * Public entry point for GET /api/integrations/accounting/accounts.
 * Returns the honest dual-mode payload described at the top of this file.
 */
export async function accountingAccountsFor(userId: string): Promise<AccountingAccountsResponse> {
  const linked = connectedProviders(userId);
  if (linked.length === 0) {
    return { mode: 'simulated', accounts: simAccountsPayload() };
  }
  // Live mode: fetch every connected provider, aggregate; on any failure
  // surface the verbatim provider error and keep only numbers we actually got.
  const accounts: AccountingAccount[] = [];
  let stale = false;
  const errors: string[] = [];
  for (const provider of linked) {
    try {
      const r = await fetchAccountsFor(userId, provider);
      accounts.push(...r.accounts);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${provider}: ${msg}`);
      // Fall back to the last-good snapshot from connect time (stale-live),
      // so accounting books still show numbers that really came from the
      // provider earlier — disclosed with stale: true and the error ride-along.
      const snap = linksFor(userId)[provider]?.accounts ?? [];
      if (snap.length) { stale = true; accounts.push(...snap); }
    }
  }
  const response: AccountingAccountsResponse = {
    mode: 'live',
    accounts,
    fetchedAt: new Date().toISOString(),
    ...(stale ? { stale: true } : {}),
    ...(errors.length ? { error: errors.join(' · ') } : {}),
  };
  return response;
}

function simAccountsPayload(): AccountingAccount[] {
  return [
    ...SIM_BOOKS.quickbooks.map(a => ({ ...a, id: `sim-qb-${a.name.replace(/\W+/g, '-').toLowerCase()}` })),
    ...SIM_BOOKS.xero.map(a => ({ ...a, id: `sim-xero-${a.name.replace(/\W+/g, '-').toLowerCase()}` })),
  ];
}
