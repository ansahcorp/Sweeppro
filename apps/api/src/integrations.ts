// Integration layer.
// Each provider activates when its env vars are present; otherwise it falls back
// to a realistic simulated mode so the app remains fully functional without keys.
//
// Providers:
//   Plaid      — bank link (US) via Link token + public-token exchange
//   Salt Edge  — bank link (EU/UK) via Connect Widget sessions
//   Mono       — bank link (Africa) via Connect Widget + account auth
//   QuickBooks — accounting sync via OAuth 2.0 PKCE
//   Xero       — accounting sync via OAuth 2.0 PKCE
//   Bloomberg  — market data (BLPAPI); falls back to FRED (St. Louis Fed) when absent

import { IntegrationStatus } from '@sweeppro/shared';
import { brandName } from './store.js';
import { repoProviderConnections } from './repoBroker.js';
import { getCredential, providerConfigured, providerDef } from './providerConfig.js';
import { ssrfSafeFetch } from './ssrfGuard.js';

export function envStatus(name: string): string | undefined {
  const v = process.env[name];
  return v && v.length > 0 ? v : undefined;
}
const env = envStatus;

// ── Status ────────────────────────────────────────────────────────────────────
// Market-data providers are keyless public APIs, so 'live' means a verified
// successful fetch from that source in the current snapshot — not a hardcoded flag.

export async function integrationStatuses(): Promise<IntegrationStatus[]> {
  let nyFed = false, ofr = false, boc = false;
  try {
    const snap = await getRepoMarketSnapshot();
    nyFed = snap.rates.some(r => r.source === 'NY Fed') || snap.operations.length > 0;
    ofr   = snap.rates.some(r => r.source === 'OFR STFM');
    boc   = snap.rates.some(r => r.source === 'Bank of Canada');
  } catch { /* no snapshot yet — providers report as not-live */ }

  const accounting = (id: string) => (providerConfigured(id) ? 'live' : 'simulated');
  return [
    { provider: 'Plaid',      category: 'bank',        mode: providerConfigured('plaid') ? 'live' : 'simulated' },
    { provider: 'Salt Edge',  category: 'bank',        mode: providerConfigured('salt_edge') ? 'live' : 'simulated' },
    { provider: 'Mono',       category: 'bank',        mode: providerConfigured('mono') ? 'live' : 'simulated' },
    // BNY Mellon cash & custody plane (repo execution is reported separately via
    // repoProviderConnections). Same OAuth2 client as repoBroker — one config
    // flips both planes live.
    { provider: 'BNY Mellon', category: 'bank',        mode: providerConfigured('bny') ? 'live' : 'simulated' },
    { provider: 'QuickBooks', category: 'accounting',  mode: accounting('quickbooks') },
    { provider: 'Xero',       category: 'accounting',  mode: accounting('xero') },
    { provider: 'Sage',       category: 'accounting',  mode: accounting('sage') },
    { provider: 'FreshBooks', category: 'accounting',  mode: accounting('freshbooks') },
    { provider: 'Zoho Books', category: 'accounting',  mode: accounting('zoho') },
    // MyStocks: an investment (brokerage/market-data/payment rails) provider.
    // Mode follows the same rule as accounting: keys configured → live.
    { provider: 'MyStocks',   category: 'investment',  mode: providerConfigured('mystocks') ? 'live' : 'simulated' },
    { provider: 'Slack',      category: 'collaboration', mode: providerConfigured('slack') ? 'live' : 'simulated' },
    { provider: 'Teams',      category: 'collaboration', mode: providerConfigured('teams') ? 'live' : 'simulated' },
    // Didit — the primary KYC/KYB engine; surfaced here so admins can see and
    // configure it beside Persona (the experience mirrors "live" when its
    // credential is saved in the store or set as DIDIT_API_KEY in env).
    { provider: 'Didit',      category: 'kyc',           mode: providerConfigured('didit') ? 'live' : 'simulated' },
    { provider: 'NY Fed Markets API',             category: 'market_data', mode: nyFed ? 'live' : 'simulated' },
    { provider: 'OFR Short-Term Funding Monitor', category: 'market_data', mode: ofr   ? 'live' : 'simulated' },
    { provider: 'Bank of Canada Valet',           category: 'market_data', mode: boc   ? 'live' : 'simulated' },
    ...repoProviderConnections
      .filter(c => c.id !== 'sim-paper')
      .map(c => ({ provider: c.name, category: 'repo_execution' as const, mode: c.mode })),
  ];
}

// ── Shared types ──────────────────────────────────────────────────────────────

export interface LinkedAccountDraft {
  provider: 'plaid' | 'salt_edge' | 'mono';
  institutionName: string;
  accountName: string;
  mask: string;
  currency: string;
  balance: number;
  mode: 'live' | 'simulated';
  accessToken?: string;   // stored server-side, never sent to client
  externalAccountId?: string;
  customerId?: string;    // Salt Edge customer the connection belongs to
  connectionId?: string;  // Salt Edge connection the account was pulled from
}

// ── Simulated data (fallback) ─────────────────────────────────────────────────

const SIM_INSTITUTIONS: Record<string, { name: string; currency: string; balance: number }[]> = {
  plaid:     [{ name: 'Chase', currency: 'USD', balance: 315_000 }, { name: 'Bank of America', currency: 'USD', balance: 542_800 }, { name: 'Wells Fargo', currency: 'USD', balance: 128_400 }],
  salt_edge: [{ name: 'HSBC', currency: 'EUR', balance: 410_000 }, { name: 'Barclays', currency: 'GBP', balance: 265_000 }],
  mono:      [{ name: 'Zenith Bank', currency: 'NGN', balance: 58_000_000 }, { name: 'Access Bank', currency: 'NGN', balance: 31_500_000 }],
};

function simAccounts(provider: 'plaid' | 'salt_edge' | 'mono'): LinkedAccountDraft[] {
  return (SIM_INSTITUTIONS[provider] ?? []).map((s, i) => ({
    provider, institutionName: s.name,
    accountName: `${s.name} ${provider === 'mono' ? 'Corporate' : 'Business'}`,
    mask: String(1000 + i * 1111).slice(-4),
    currency: s.currency, balance: s.balance,
    mode: 'simulated' as const,
  }));
}

// ── Plaid ─────────────────────────────────────────────────────────────────────
//  Flow: frontend calls GET /api/plaid/link-token → opens Plaid Link → user
//        authenticates → Plaid returns public_token → frontend sends it to
//        POST /api/plaid/exchange-token → we call itemPublicTokenExchange → get
//        access_token + item_id → store them → fetch balances via
//        accountsBalanceGet.

function plaidBase(): string {
  return (getCredential('plaid', 'env') ?? env('PLAID_ENV')) === 'production'
    ? 'https://production.plaid.com'
    : 'https://sandbox.plaid.com';
}

function plaidHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'PLAID-CLIENT-ID': getCredential('plaid', 'client_id') ?? '',
    'PLAID-SECRET':    getCredential('plaid', 'client_secret') ?? '',
  };
}

/** Create a Plaid Link token. Returns null when running in simulated mode. */
export async function createPlaidLinkToken(userId: string): Promise<string | null> {
  const clientId = getCredential('plaid', 'client_id'), secret = getCredential('plaid', 'client_secret');
  if (!clientId || !secret) return null;
  const res = await fetch(`${plaidBase()}/link/token/create`, {
    method: 'POST',
    headers: plaidHeaders(),
    body: JSON.stringify({
      client_id: clientId, secret,
      user: { client_user_id: userId },
      client_name: brandName(),
      products: ['transactions', 'auth'],
      country_codes: ['US', 'GB', 'CA'],
      language: 'en',
    }),
  });
  const json = await res.json() as { link_token?: string; error_message?: string };
  if (!res.ok) throw new Error(`Plaid link/token/create: ${json.error_message ?? res.status}`);
  return json.link_token ?? null;
}

/** Exchange a public_token for an access_token, then fetch accounts. */
export async function exchangePlaidToken(publicToken: string): Promise<LinkedAccountDraft[]> {
  const clientId = getCredential('plaid', 'client_id'), secret = getCredential('plaid', 'client_secret');
  if (!clientId || !secret) return simAccounts('plaid');

  // Step 1: exchange public_token → access_token
  const exchRes = await fetch(`${plaidBase()}/item/public_token/exchange`, {
    method: 'POST',
    headers: plaidHeaders(),
    body: JSON.stringify({ client_id: clientId, secret, public_token: publicToken }),
  });
  const exchJson = await exchRes.json() as { access_token?: string; item_id?: string; error_message?: string };
  if (!exchRes.ok) throw new Error(`Plaid token exchange: ${exchJson.error_message ?? exchRes.status}`);
  const accessToken = exchJson.access_token!;

  // Step 2: fetch account balances
  const balRes = await fetch(`${plaidBase()}/accounts/balance/get`, {
    method: 'POST',
    headers: plaidHeaders(),
    body: JSON.stringify({ client_id: clientId, secret, access_token: accessToken }),
  });
  const balJson = await balRes.json() as {
    accounts?: { account_id: string; name: string; mask: string; type: string; balances: { current: number; iso_currency_code: string } }[];
    item?: { institution_id: string };
    error_message?: string;
  };
  if (!balRes.ok) throw new Error(`Plaid accounts/balance/get: ${balJson.error_message ?? balRes.status}`);

  return (balJson.accounts ?? []).map(a => ({
    provider: 'plaid' as const,
    institutionName: a.name,
    accountName: `${a.name} (${a.type})`,
    mask: a.mask ?? '****',
    currency: a.balances.iso_currency_code ?? 'USD',
    balance: a.balances.current ?? 0,
    mode: 'live' as const,
    accessToken,
    externalAccountId: a.account_id,
  }));
}

/** Sync latest balances for an existing Plaid-linked account. */
export async function refreshPlaidBalance(accessToken: string, accountId: string): Promise<number | null> {
  const clientId = getCredential('plaid', 'client_id'), secret = getCredential('plaid', 'client_secret');
  if (!clientId || !secret) return null;
  const res = await fetch(`${plaidBase()}/accounts/balance/get`, {
    method: 'POST',
    headers: plaidHeaders(),
    body: JSON.stringify({ client_id: clientId, secret, access_token: accessToken, options: { account_ids: [accountId] } }),
  });
  const json = await res.json() as { accounts?: { account_id: string; balances: { current: number } }[] };
  return json.accounts?.find(a => a.account_id === accountId)?.balances.current ?? null;
}

/** List linkable accounts (simulated when no credentials).
 *  When the provider IS credentialed this returns an empty catalogue on
 *  purpose: real accounts only exist after the provider's own connect flow
 *  (Plaid Link token, Salt Edge Connect session, Mono Connect widget) —
 *  serving the simulated fixtures here would offer fake banks to link. */
export async function listLinkableAccounts(provider: 'plaid' | 'salt_edge' | 'mono'): Promise<LinkedAccountDraft[]> {
  if (providerConfigured(provider)) return [];
  return simAccounts(provider);
}

// ── Salt Edge ─────────────────────────────────────────────────────────────────
//  Flow: POST /api/saltedge/sessions → returns {connect_url, session_secret}.
//        User visits connect_url in a pop-up → authenticates with their bank →
//        Salt Edge POSTs a callback to SALTEDGE_CALLBACK_URL.
//        GET /api/saltedge/accounts?customer_id=X → returns linked accounts.

const SE_BASE = 'https://www.saltedge.com/api/v6';

function seHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'App-id':  getCredential('salt_edge', 'app_id') ?? '',
    'Secret':  getCredential('salt_edge', 'secret') ?? '',
  };
}

export async function createSaltEdgeCustomer(externalId: string): Promise<string> {
  if (!providerConfigured('salt_edge')) throw new Error('Salt Edge not configured');
  const res = await fetch(`${SE_BASE}/customers`, {
    method: 'POST',
    headers: seHeaders(),
    body: JSON.stringify({ data: { identifier: externalId } }),
  });
  const json = await res.json() as { data?: { id: string }; error?: { message: string } };
  if (!res.ok) throw new Error(`Salt Edge customer create: ${json.error?.message ?? res.status}`);
  return json.data!.id;
}

/** Find-or-create the Salt Edge customer for a platform user (identifier =
 *  userId). Reused by the connect-session route so repeat connects land on the
 *  same customer instead of stacking duplicates. */
export async function ensureSaltEdgeCustomer(externalId: string): Promise<string> {
  if (!providerConfigured('salt_edge')) throw new Error('Salt Edge not configured');
  try {
    const res = await fetch(`${SE_BASE}/customers?identifier=${encodeURIComponent(externalId)}`, { headers: seHeaders() });
    if (res.ok) {
      const json = await res.json() as { data?: { id: string }[] };
      const existing = json.data?.[0]?.id;
      if (existing) return existing;
    }
  } catch { /* fall through to create */ }
  return createSaltEdgeCustomer(externalId);
}

export async function createSaltEdgeConnectSession(customerId: string, returnTo: string): Promise<{ connectUrl: string; expiresAt: string }> {
  if (!providerConfigured('salt_edge')) throw new Error('Salt Edge not configured');
  const res = await fetch(`${SE_BASE}/connect_sessions/create`, {
    method: 'POST',
    headers: seHeaders(),
    body: JSON.stringify({
      data: {
        customer_id: customerId,
        consent: { scopes: ['account_details', 'transactions_details'], from_date: new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10) },
        attempt: { return_to: returnTo, store_credentials: true },
      },
    }),
  });
  const json = await res.json() as { data?: { connect_url: string; expires_at: string }; error?: { message: string } };
  if (!res.ok) throw new Error(`Salt Edge connect session: ${json.error?.message ?? res.status}`);
  return { connectUrl: json.data!.connect_url, expiresAt: json.data!.expires_at };
}

export async function fetchSaltEdgeAccounts(customerId: string): Promise<LinkedAccountDraft[]> {
  if (!providerConfigured('salt_edge')) return simAccounts('salt_edge');
  // List connections for this customer, then fetch accounts for each connection
  const connRes = await fetch(`${SE_BASE}/connections?customer_id=${customerId}`, { headers: seHeaders() });
  const connJson = await connRes.json() as { data?: { id: string; provider_name: string }[]; errors?: { title?: string }[] };
  if (!connRes.ok) throw new Error(`Salt Edge connections: ${connJson.errors?.[0]?.title ?? connRes.status}`);
  // Credentialed but no connections yet is a REAL empty state — returning the
  // simulated HSBC/Barclays fixtures here would silently fabricate accounts.
  if (!connJson.data?.length) return [];

  const out: LinkedAccountDraft[] = [];
  for (const conn of connJson.data) {
    const accRes = await fetch(`${SE_BASE}/accounts?connection_id=${conn.id}`, { headers: seHeaders() });
    const accJson = await accRes.json() as { data?: { id: string; name: string; account_number?: { iban?: string }; balance: number; currency_code: string }[] };
    for (const a of accJson.data ?? []) {
      out.push({
        provider: 'salt_edge',
        institutionName: conn.provider_name,
        accountName: a.name,
        mask: (a.account_number?.iban ?? a.id).slice(-4),
        currency: a.currency_code,
        balance: a.balance,
        mode: 'live',
        externalAccountId: a.id,
        customerId,
        connectionId: conn.id,
      });
    }
  }
  return out;
}

/** Live balance pull for one Salt Edge account (used by the sync engine).
 *  The account object carries `balance` in major currency units — same field
 *  fetchSaltEdgeAccounts reads when listing. */
export async function fetchSaltEdgeAccountBalance(customerId: string, accountId: string): Promise<number | null> {
  if (!providerConfigured('salt_edge')) return null;
  const res = await fetch(`${SE_BASE}/accounts/${encodeURIComponent(accountId)}`, { headers: seHeaders() });
  const json = await res.json() as { data?: { balance?: number }; errors?: { title?: string }[] };
  if (!res.ok) throw new Error(`Salt Edge account balance: ${json.errors?.[0]?.title ?? res.status}`);
  return json.data?.balance ?? null;
}

// ── Mono ──────────────────────────────────────────────────────────────────────
//  Flow: frontend opens Mono Connect widget with the public key →
//        widget returns a code → POST /api/mono/exchange-token with {code} →
//        we call POST /account/auth → get accountId → fetch balance.

const MONO_BASE = 'https://api.withmono.com';

function monoHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'mono-sec-key': getCredential('mono', 'secret_key') ?? '',
  };
}

export async function exchangeMonoToken(code: string): Promise<LinkedAccountDraft[]> {
  if (!providerConfigured('mono')) return simAccounts('mono');

  // Exchange code for account ID
  const authRes = await fetch(`${MONO_BASE}/account/auth`, {
    method: 'POST',
    headers: monoHeaders(),
    body: JSON.stringify({ code }),
  });
  const authJson = await authRes.json() as { id?: string; error?: string };
  if (!authRes.ok) throw new Error(`Mono auth exchange: ${authJson.error ?? authRes.status}`);
  const accountId = authJson.id!;

  // Fetch account details
  const accRes = await fetch(`${MONO_BASE}/accounts/${accountId}`, { headers: monoHeaders() });
  const accJson = await accRes.json() as {
    meta?: { name: string; account_number: string };
    balance?: number;
    currency?: string;
    institution?: { name: string };
  };
  return [{
    provider: 'mono',
    institutionName: accJson.institution?.name ?? 'Mono Bank',
    accountName: accJson.meta?.name ?? 'Current Account',
    mask: (accJson.meta?.account_number ?? accountId).slice(-4),
    currency: accJson.currency ?? 'NGN',
    balance: (accJson.balance ?? 0) / 100,
    mode: 'live',
    externalAccountId: accountId,
  }];
}

export async function refreshMonoBalance(accountId: string): Promise<number | null> {
  if (!providerConfigured('mono')) return null;
  const res = await fetch(`${MONO_BASE}/accounts/${accountId}`, { headers: monoHeaders() });
  const json = await res.json() as { balance?: number };
  return json.balance != null ? json.balance / 100 : null;
}

// ── QuickBooks ────────────────────────────────────────────────────────────────
//  OAuth 2.0 PKCE flow. Callback URL must be registered in Intuit developer portal.
//  Scopes: com.intuit.quickbooks.accounting

const QB_AUTH = 'https://appcenter.intuit.com/connect/oauth2';
const QB_TOKEN = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const QB_API   = 'https://quickbooks.api.intuit.com/v3/company';

export function buildQuickBooksAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id:     getCredential('quickbooks', 'client_id') ?? '',
    redirect_uri:  getCredential('quickbooks', 'redirect_uri') ?? env('QUICKBOOKS_REDIRECT_URI') ?? '',
    response_type: 'code',
    scope:         'com.intuit.quickbooks.accounting',
    state,
  });
  return `${QB_AUTH}?${params}`;
}

export async function exchangeQuickBooksCode(code: string): Promise<{ accessToken: string; refreshToken: string; realmId: string }> {
  const clientId = getCredential('quickbooks', 'client_id')!, secret = getCredential('quickbooks', 'client_secret')!;
  if (!clientId || !secret) throw new Error('QuickBooks not configured');
  const res = await fetch(QB_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
      'Accept': 'application/json',
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: getCredential('quickbooks', 'redirect_uri') ?? env('QUICKBOOKS_REDIRECT_URI') ?? '' }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok) throw new Error(`QuickBooks token exchange: ${json.error ?? res.status}`);
  // realmId comes from the state/callback query param — callers must pass it through
  return { accessToken: json.access_token!, refreshToken: json.refresh_token!, realmId: '' };
}

export async function fetchQuickBooksAccounts(accessToken: string, realmId: string): Promise<{ id: string; name: string; balance: number; currency: string }[]> {
  const res = await fetch(`${QB_API}/${realmId}/query?query=SELECT * FROM Account WHERE Active=true`, {
    headers: { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' },
  });
  if (!res.ok) throw new Error(`QuickBooks accounts: ${res.status} ${res.statusText}`); // 401/4xx must surface, not fabricate an empty book
  const json = await res.json() as { QueryResponse?: { Account?: { Id: string; Name: string; CurrentBalance: number; CurrencyRef?: { value: string } }[] } };
  return (json.QueryResponse?.Account ?? []).map(a => ({
    id: a.Id, name: a.Name, balance: a.CurrentBalance, currency: a.CurrencyRef?.value ?? 'USD',
  }));
}

// ── Xero ──────────────────────────────────────────────────────────────────────
//  OAuth 2.0 PKCE. Callback URL must be registered in Xero developer portal.

const XERO_AUTH  = 'https://login.xero.com/identity/connect/authorize';
const XERO_TOKEN = 'https://identity.xero.com/connect/token';
const XERO_API   = 'https://api.xero.com/api.xro/2.0';

export function buildXeroAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     getCredential('xero', 'client_id') ?? '',
    redirect_uri:  getCredential('xero', 'redirect_uri') ?? env('XERO_REDIRECT_URI') ?? '',
    scope:         'openid profile email accounting.transactions accounting.settings offline_access',
    state,
  });
  return `${XERO_AUTH}?${params}`;
}

export async function exchangeXeroCode(code: string): Promise<{ accessToken: string; refreshToken: string; tenantId: string }> {
  const clientId = getCredential('xero', 'client_id')!, secret = getCredential('xero', 'client_secret')!;
  if (!clientId || !secret) throw new Error('Xero not configured');
  const res = await fetch(XERO_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: getCredential('xero', 'redirect_uri') ?? env('XERO_REDIRECT_URI') ?? '' }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok) throw new Error(`Xero token exchange: ${json.error ?? res.status}`);

  // Get the tenant ID (organisation) from the connections endpoint
  const connRes = await fetch('https://api.xero.com/connections', {
    headers: { 'Authorization': `Bearer ${json.access_token}`, 'Content-Type': 'application/json' },
  });
  const connections = await connRes.json() as { tenantId: string; tenantName: string }[];
  const tenantId = connections[0]?.tenantId ?? '';

  return { accessToken: json.access_token!, refreshToken: json.refresh_token!, tenantId };
}

export async function fetchXeroAccounts(accessToken: string, tenantId: string): Promise<{ id: string; name: string; balance: number; currency: string }[]> {
  const headers = { 'Authorization': `Bearer ${accessToken}`, 'Xero-Tenant-Id': tenantId, 'Accept': 'application/json' };
  const res = await fetch(`${XERO_API}/Accounts?where=Status%3D%3D%22ACTIVE%22%20AND%20Type%3D%3D%22BANK%22`, { headers });
  if (!res.ok) throw new Error(`Xero accounts: ${res.status} ${res.statusText}`); // 401/4xx must surface, not fabricate an empty book
  const json = await res.json() as { Accounts?: { AccountID: string; Code?: string; Name: string; BankAccountNumber?: string; CurrencyCode?: string }[] };
  const accounts = json.Accounts ?? [];
  // The Accounts resource carries no balance — enrich from the TrialBalance
  // report (Debit − Credit per account code), best-effort so a report-scope
  // failure still returns the chart of accounts.
  const balances = new Map<string, number>();
  try {
    const tbRes = await fetch(`${XERO_API}/Reports/TrialBalance`, { headers });
    if (tbRes.ok) {
      const tb = await tbRes.json() as { Reports?: { Rows?: XeroReportRow[] }[] };
      const walk = (rows: XeroReportRow[] | undefined) => {
        for (const row of rows ?? []) {
          if (row.RowType === 'Row' && row.Cells && row.Cells.length >= 3) {
            const key = String(row.Cells[0]?.Value ?? '');
            const debit = Number(row.Cells[1]?.Value ?? 0) || 0;
            const credit = Number(row.Cells[2]?.Value ?? 0) || 0;
            if (key) balances.set(key, (balances.get(key) ?? 0) + debit - credit);
          }
          walk(row.Rows);
        }
      };
      for (const report of tb.Reports ?? []) walk(report.Rows);
    }
  } catch { /* balance enrichment is best-effort */ }
  return accounts.map(a => ({
    id: a.AccountID, name: a.Name,
    balance: (a.Code !== undefined ? balances.get(a.Code) : undefined) ?? balances.get(a.Name) ?? 0,
    currency: a.CurrencyCode ?? 'USD',
  }));
}

interface XeroReportRow {
  RowType?: string;
  Cells?: { Value?: string | number }[];
  Rows?: XeroReportRow[];
}

// ── Market data: NY Fed / OFR STFM / Bank of Canada (real-time repo markets) ─
//  Bloomberg B-PIPE requires institutional access and a licensed SDK, so the
//  market-data layer uses the three official public sources wired in
//  repoMarket.ts: NY Fed reference rates + ON RRP operations, the OFR
//  Short-Term Funding Monitor (segmented US repo), and the Bank of Canada
//  Valet API (CORRA + term-repo facility).  No synthetic fallback: when every
//  source fails, repoMarket serves the last-good snapshot flagged stale.

import { getRepoMarketSnapshot } from './repoMarket.js';

export interface MarketRates {
  fedFundsRate: number;   // EFFR — Effective Federal Funds Rate (NY Fed)
  sofr: number;           // SOFR — Secured Overnight Financing Rate (NY Fed)
  repoTerm30: number;     // OFR 30-day general-collateral term repo VWAP
  corra: number;          // CORRA — Canadian overnight repo rate (BoC)
  fetchedAt: string;
  stale: boolean;
}

export async function getMarketRates(): Promise<MarketRates> {
  const snap = await getRepoMarketSnapshot();
  const pick = (key: string): number | undefined =>
    snap.rates.find(r => r.key === key)?.rate;

  const sofr = pick('sofr');
  const effr = pick('effr') ?? pick('obfr');
  const term30 = pick('ofr_dvp_term30');
  const corra = pick('corra');

  // All four benchmarks must be present for a usable rate set; otherwise the
  // snapshot is too incomplete to price against — surface nothing rather than
  // invent numbers.
  if (sofr == null || effr == null || term30 == null || corra == null) {
    throw new Error(
      `Repo market snapshot incomplete: sofr=${sofr} effr=${effr} term30=${term30} corra=${corra}`,
    );
  }
  return {
    fedFundsRate: effr,
    sofr,
    repoTerm30: term30,
    corra,
    fetchedAt: snap.fetchedAt,
    stale: snap.stale,
  };
}

// ── Sage (OAuth 2.0) ───────────────────────────────────────────────────────────
// Sage Accounting (UK/US). Token endpoint validates client credentials.

const SAGE_AUTH  = 'https://www.sageone.com/oauth2/auth/central';
const SAGE_TOKEN = 'https://oauth.sage.com/token';
const SAGE_API   = 'https://api.accounting.sage.com/v3.1';

export function buildSageAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     getCredential('sage', 'client_id') ?? '',
    redirect_uri:  getCredential('sage', 'redirect_uri') ?? '',
    scope:         'full_access',
    state,
  });
  return `${SAGE_AUTH}?${params}`;
}

export async function exchangeSageCode(code: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const clientId = getCredential('sage', 'client_id')!, secret = getCredential('sage', 'client_secret')!;
  if (!clientId || !secret) throw new Error('Sage not configured');
  const res = await fetch(SAGE_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: getCredential('sage', 'redirect_uri') ?? '' }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok) throw new Error(`Sage token exchange: ${json.error ?? res.status}`);
  return { accessToken: json.access_token!, refreshToken: json.refresh_token!, expiresIn: json.expires_in ?? 3600 };
}

export async function fetchSageAccounts(accessToken: string): Promise<{ id: string; name: string; balance: number; currency: string }[]> {
  const auth = { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' };
  // Sage scopes every read to a business — resolve the first one, then pass
  // it via the X-Business-Accept header the v3.1 API expects.
  const bizRes = await fetch(`${SAGE_API}/businesses`, { headers: auth });
  if (!bizRes.ok) throw new Error(`Sage businesses: ${bizRes.status}`);
  const bizJson = await bizRes.json() as { businesses?: { id?: string }[]; results?: { id?: string }[] };
  const businessId = (bizJson.businesses ?? bizJson.results ?? [])[0]?.id;
  if (!businessId) return [];
  const res = await fetch(`${SAGE_API}/bank_accounts`, { headers: { ...auth, 'X-Business-Accept': businessId } });
  if (!res.ok) throw new Error(`Sage bank accounts: ${res.status}`);
  const json = await res.json() as { results?: { id: string; bank_account_details?: { account_name?: string }; balance?: number; currency?: { iso_code?: string } }[] };
  return (json.results ?? []).map(a => ({
    id: a.id, name: a.bank_account_details?.account_name ?? a.id, balance: a.balance ?? 0, currency: a.currency?.iso_code ?? 'GBP',
  }));
}

// ── FreshBooks (OAuth 2.0) ─────────────────────────────────────────────────────

const FB_AUTH  = 'https://auth.freshbooks.com/service/auth';
const FB_TOKEN = 'https://api.freshbooks.com/auth/oauth/token';
const FB_API   = 'https://api.freshbooks.com/accounting/account';

export function buildFreshBooksAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     getCredential('freshbooks', 'client_id') ?? '',
    redirect_uri:  getCredential('freshbooks', 'redirect_uri') ?? '',
    scope:         'user:profile user:read',
    state,
  });
  return `${FB_AUTH}?${params}`;
}

export async function exchangeFreshBooksCode(code: string): Promise<{ accessToken: string; refreshToken: string }> {
  const clientId = getCredential('freshbooks', 'client_id')!, secret = getCredential('freshbooks', 'client_secret')!;
  if (!clientId || !secret) throw new Error('FreshBooks not configured');
  const res = await fetch(FB_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: getCredential('freshbooks', 'redirect_uri') ?? '' }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok) throw new Error(`FreshBooks token exchange: ${json.error ?? res.status}`);
  return { accessToken: json.access_token!, refreshToken: json.refresh_token! };
}

export async function fetchFreshBooksAccounts(accessToken: string): Promise<{ id: string; name: string; balance: number; currency: string }[]> {
  const auth = { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' };
  // Resolve the account id first (the API returns one account per auth session)
  const accRes = await fetch(`${FB_API}`, { headers: auth });
  if (!accRes.ok) throw new Error(`FreshBooks account: ${accRes.status}`);
  const accJson = await accRes.json() as { id?: string };
  const accountId = accJson?.id;
  if (!accountId) return [];
  const res = await fetch(`${FB_API}/${accountId}/accounting/accounts/ledger_accounts?limit=100`, { headers: auth });
  if (!res.ok) throw new Error(`FreshBooks ledger accounts: ${res.status}`);
  const json = await res.json() as { ledger_accounts?: { account_id?: string; name?: string }[] };
  // Ledger accounts carry no balance in FreshBooks — surface names/types only.
  return (json.ledger_accounts ?? []).map(a => ({ id: a.account_id ?? '', name: a.name ?? '', balance: 0, currency: 'USD' }));
}

// ── Zoho Books (OAuth 2.0) ─────────────────────────────────────────────────────

function zohoDc(): string {
  const dc = getCredential('zoho', 'data_center') ?? 'com';
  return ['us', 'eu', 'in', 'com', 'com.au', 'jp', 'ca', 'uk', 'sa', 'ae'].includes(dc) ? dc : 'com';
}

export function buildZohoAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     getCredential('zoho', 'client_id') ?? '',
    redirect_uri:  getCredential('zoho', 'redirect_uri') ?? '',
    scope:         'ZohoBooks.fullaccess.all',
    access_type:   'offline',
    state,
  });
  return `https://accounts.zoho.${zohoDc()}/oauth/v2/auth?${params}`;
}

export async function exchangeZohoCode(code: string): Promise<{ accessToken: string; refreshToken: string; orgId?: string }> {
  const clientId = getCredential('zoho', 'client_id')!, secret = getCredential('zoho', 'client_secret')!;
  if (!clientId || !secret) throw new Error('Zoho Books not configured');
  const res = await fetch(`https://accounts.zoho.${zohoDc()}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code,
      client_id: clientId, client_secret: secret,
      redirect_uri: getCredential('zoho', 'redirect_uri') ?? '',
    }).toString(),
  });
  const json = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok) throw new Error(`Zoho token exchange: ${json.error ?? res.status}`);
  const accessToken = json.access_token!;
  // Resolve the first organization so API calls can pass organization_id.
  let orgId: string | undefined;
  try {
    const orgRes = await fetch(`https://books.zoho.${zohoDc()}/api/v3/organizations`, {
      headers: { 'Authorization': `Zoho-oauthtoken ${accessToken}`, 'Accept': 'application/json' },
    });
    const orgJson = await orgRes.json() as { organizations?: { organization_id?: string }[] };
    orgId = orgJson.organizations?.[0]?.organization_id;
  } catch { /* best-effort */ }
  return { accessToken, refreshToken: json.refresh_token!, orgId };
}

export async function fetchZohoAccounts(accessToken: string, orgId?: string): Promise<{ id: string; name: string; balance: number; currency: string }[]> {
  const qs = orgId ? `?organization_id=${encodeURIComponent(orgId)}` : '';
  const res = await fetch(`https://books.zoho.${zohoDc()}/api/v3/bankaccounts${qs}`, {
    headers: { 'Authorization': `Zoho-oauthtoken ${accessToken}`, 'Accept': 'application/json' },
  });
  if (!res.ok) throw new Error(`Zoho bank accounts: ${res.status}`);
  const json = await res.json() as { bankaccounts?: { account_id?: string; account_name?: string; currency_code?: string; current_balance?: number }[] };
  return (json?.bankaccounts ?? []).map(a => ({
    id: a.account_id ?? '', name: a.account_name ?? '', balance: a.current_balance ?? 0, currency: a.currency_code ?? 'USD',
  }));
}

// ── Slack / Teams — channel notifications via configured webhooks ──────────────
// These are real deliveries to the configured channel. Called by the API layer
// (and optionally by the notification sink) whenever a user turns them on.

export async function postToSlack(text: string, channelHint?: string): Promise<{ ok: boolean; detail: string }> {
  const url = getCredential('slack', 'webhook_url');
  if (!url) throw new Error('Slack incoming webhook not configured');
  const res = await ssrfSafeFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, channel: channelHint }),
  });
  const body = await res.text().catch(() => '');
  if (res.ok && /^ok$/i.test(body.trim())) return { ok: true, detail: 'Message delivered to Slack.' };
  throw new Error(`Slack delivery failed: ${body.trim() || `HTTP ${res.status}`}`);
}

export async function postToTeams(title: string, text: string): Promise<{ ok: boolean; detail: string }> {
  const url = getCredential('teams', 'webhook_url');
  if (!url) throw new Error('Teams workflow webhook not configured');
  const res = await ssrfSafeFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'message',
      attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
        body: [
          { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium' },
          { type: 'TextBlock', text, wrap: true },
        ],
      } }],
    }),
  });
  const body = await res.text().catch(() => '');
  if (res.ok) return { ok: true, detail: 'Card delivered to Teams.' };
  throw new Error(`Teams delivery failed: ${body.trim() || `HTTP ${res.status}`}`);
}

// ── OFX / CSV import — real file parsing, no simulation ───────────────────────
// OFX (Open Financial Exchange) is the format exported by most bank portals.
// We parse SGML/XML OFX and map STMTTRN rows into wallet transactions.

export interface ImportedTransaction {
  date: string;
  amount: number;
  description: string;
  type: string;
  fitId?: string;
  memo?: string;
  currency: string;
}

/** Parse OFX 1.x (SGML) and 2.x (XML) statement text into transactions. */
export function parseOfx(ofx: string): ImportedTransaction[] {
  const out: ImportedTransaction[] = [];
  const blocks = ofx.match(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/g) ?? [];
  for (const block of blocks) {
    const tag = (name: string): string | undefined => {
      const m = block.match(new RegExp(`<${name}>([^<]*)</${name}>`, 'i'));
      return m ? m[1].trim() : undefined;
    };
    const dt = tag('DTPOSTED') ?? tag('DTPOSTED') ?? tag('DTUSER');
    const amt = tag('TRNAMT');
    if (dt == null || amt == null) continue;
    // OFX timestamps: YYYYMMDD or YYYYMMDDHHMMSS[.XXX][GMT-sign]
    const ds = dt.replace(/[^0-9]/g, '').slice(0, 8);
    const date = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
    out.push({
      date,
      amount: parseFloat(amt) || 0,
      description: tag('NAME') ?? tag('MEMO') ?? 'Imported transaction',
      type: (tag('TRNTYPE') ?? 'OTHER').toLowerCase(),
      fitId: tag('FITID'),
      memo: tag('MEMO'),
      currency: 'USD',
    });
  }
  return out;
}

/** Parse a bank CSV export. Auto-detects common column layouts. */
export function parseCsvTransactions(csv: string): ImportedTransaction[] {
  const lines = csv.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].toLowerCase();
  const idx = {
    date: header.split(',').findIndex(c => /date/.test(c)),
    amount: header.split(',').findIndex(c => /amount|value|credit|debit/.test(c)),
    desc: header.split(',').findIndex(c => /description|narrative|payee|memo|detail/.test(c)),
  };
  const pick = (cols: string[], i: number) => (i >= 0 ? cols[i]?.trim().replace(/^"|"$/g, '') ?? '' : '');
  const out: ImportedTransaction[] = [];
  for (const line of lines.slice(1)) {
    const cols = line.split(',');
    const dateStr = pick(cols, idx.date);
    const amountStr = pick(cols, idx.amount);
    if (!dateStr || !amountStr) continue;
    const amount = parseFloat(amountStr.replace(/[^0-9.\-]/g, '')) || 0;
    out.push({
      date: dateStr.slice(0, 10),
      amount,
      description: pick(cols, idx.desc) || 'Imported transaction',
      type: amount < 0 ? 'debit' : 'credit',
      currency: 'USD',
    });
  }
  return out;
}

/** Build a tax-export CSV (interest income per portfolio + sweep totals). */
export function buildTaxExportCsv(rows: { date: string; description: string; amount: number; currency: string }[]): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const header = ['Date', 'Description', 'Amount', 'Currency'].map(esc).join(',');
  const body = rows.map(r => [r.date, r.description, r.amount, r.currency].map(esc).join(',')).join('\n');
  return `${header}\n${body}\n`;
}

export { providerDef };

