// Provider runtime configuration — encrypted credential store.
// Admins configure real provider credentials (Plaid, QuickBooks, Xero, Slack,
// …) from the Integrations console. Values are encrypted at rest with
// AES-256-GCM and never leave the API. Every provider ships a real
// connectivity test so "Test connection" actually proves the credentials work.
//
// The store is the primary source of credentials; process.env is the fallback
// so existing deployments keep working without touching the console.

// Credential values are encrypted at rest via the SHARED key ring module
// (keyRing.ts — extracted so OAuth client secrets and SSO IdP secrets ride the
// same rotation-survival contract). Everything below delegates to it.

import { decryptWithRing, decryptSecretStrict as ringDecryptStrict, encryptSecret as ringEncrypt, ringSourceAt, ring as ringEntriesForReport } from './keyRing.js';
import { CONFIG } from './config.js';
import { brandName } from './store.js';
import { ssrfSafeFetch, assertSafeOutboundUrl, SsrfError } from './ssrfGuard.js';
import { markDirty } from './persist.js';

// ── Credential-store key ring ─────────────────────────────────────────────────
//
// Delegates to keyRing.ts (ring order, fallback keys and rotation semantics
// are documented there — identical contract, one shared module).

export function encryptSecret(plain: string): string {
  return ringEncrypt(plain);
}

/**
 * Decrypt once with key ring position info ({ plain, keyIndex });
 * keyIndex > 0 means the value was readable only under an older ring key —
 * the startup gate re-encrypts those onto the current master.
 */
function decryptWithRingIndex(payload: string): { plain: string; keyIndex: number } | null {
  return decryptWithRing(payload);
}

export interface ProviderField {
  key: string;
  label: string;
  secret?: boolean;      // masked in listings, never sent to the client
  placeholder?: string;
  /** Helper settings that do NOT authenticate the provider — never flip it
   *  "live". Defaults to true (credential-bearing field). */
  configures?: boolean;
  required?: boolean;
}

export interface ProviderDef {
  id: string;
  name: string;
  category: 'bank' | 'accounting' | 'investment' | 'market_data' | 'repo_execution' | 'collaboration' | 'kyc' | 'file';
  description: string;
  fields: ProviderField[];
  docsUrl?: string;
}

export const PROVIDER_CATALOG: ProviderDef[] = [
  {
    id: 'plaid', name: 'Plaid', category: 'bank',
    description: 'Bank links (US/CA) — Link token + public-token exchange.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'env', label: 'Environment', placeholder: 'sandbox | production' },
    ],
    docsUrl: 'https://plaid.com/docs/',
  },
  {
    id: 'salt_edge', name: 'Salt Edge', category: 'bank',
    description: 'Bank links (EU/UK) — Connect Widget sessions.',
    fields: [
      { key: 'app_id', label: 'App ID', required: true },
      { key: 'secret', label: 'Secret', secret: true, required: true },
    ],
    docsUrl: 'https://docs.saltedge.com/',
  },
  {
    id: 'mono', name: 'Mono', category: 'bank',
    description: 'Bank links (Africa) — Mono Connect widget.',
    fields: [
      { key: 'secret_key', label: 'Secret key', secret: true, required: true },
      // Browser-safe public key for the Mono Connect widget (@mono.co/connect.js).
      // Not required for providerConfigured — live API calls only need the secret.
      { key: 'public_key', label: 'Public key (Connect widget)', placeholder: 'pk_… from the Mono dashboard' },
    ],
    docsUrl: 'https://docs.mono.co/',
  },
  {
    // Investment provider — African equities/ETFs/bonds/funds via the MyStocks
    // partner API (see docs/mystocks-integration-plan.md). Sandbox-first: the
    // 'env' field selects the base URL and the client is inert (simulated mode)
    // until an API key is configured here or via MYSTOCKS_* env vars.
    id: 'mystocks', name: 'MyStocks', category: 'investment',
    description: 'Investment/brokerage (Africa) — sub-account wallets, quotes, trade execution, portfolios, price alerts.',
    fields: [
      { key: 'api_key', label: 'Partner API key', secret: true, required: true, placeholder: 'sk_sandbox_… / pk_live_…' },
      { key: 'env', label: 'Environment', placeholder: 'sandbox | production (default: sandbox)' },
      { key: 'webhook_secret', label: 'Webhook secret', secret: true },
      { key: 'usd_basket_symbol', label: 'USD Basket symbol', configures: false, placeholder: 'auto-discovered from GET /assets when blank (MyStocks USD Basket)' },
    ],
    docsUrl: 'https://partners.mystocks.africa/partners/docs',
  },
  {
    // BNY Mellon — custodian bank rails (cash & custody plane; validation,
    // balances, funds transfer, FX). Uses the SAME OAuth2 client as the
    // tri-party repo executor (repoBroker reads BNY_CLIENT_ID / BNY_CLIENT_SECRET,
    // which are exactly this id's env fallbacks for client_id/client_secret), so
    // one configuration flips BOTH planes live. Until then everything runs in
    // simulated mode with deterministic mock accounts — same contract shapes.
    id: 'bny', name: 'BNY Mellon', category: 'bank',
    description: 'Custodian rails (US) — Bank Links custody accounts, account validation, balances, funds transfer, FX via Global Payments & Trade. Simulated until the OAuth2 client is configured.',
    fields: [
      { key: 'client_id', label: 'Client ID (OAuth2)', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'env', label: 'Environment', placeholder: 'sandbox | production (default: sandbox)' },
    ],
    docsUrl: 'https://developer.bny.com/app/open/docs/global-payments-trade/overview',
  },
  {
    id: 'quickbooks', name: 'QuickBooks', category: 'accounting',
    description: 'Accounting sync via OAuth 2.0 PKCE.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'redirect_uri', label: 'Redirect URI', placeholder: 'https://api.yourdomain.com/api/integrations/quickbooks/callback' },
    ],
    docsUrl: 'https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization',
  },
  {
    id: 'xero', name: 'Xero', category: 'accounting',
    description: 'Accounting sync via OAuth 2.0 PKCE.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'redirect_uri', label: 'Redirect URI', placeholder: 'https://api.yourdomain.com/api/integrations/xero/callback' },
    ],
    docsUrl: 'https://developer.xero.com/documentation/guides/oauth2/auth-flow/',
  },
  {
    id: 'sage', name: 'Sage', category: 'accounting',
    description: 'Sage Accounting sync via OAuth 2.0.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'redirect_uri', label: 'Redirect URI' },
    ],
    docsUrl: 'https://developer.sage.com/',
  },
  {
    id: 'freshbooks', name: 'FreshBooks', category: 'accounting',
    description: 'FreshBooks accounting sync via OAuth 2.0.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'redirect_uri', label: 'Redirect URI' },
    ],
    docsUrl: 'https://www.freshbooks.com/api/start',
  },
  {
    id: 'zoho', name: 'Zoho Books', category: 'accounting',
    description: 'Zoho Books sync via OAuth 2.0.',
    fields: [
      { key: 'client_id', label: 'Client ID', required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
      { key: 'redirect_uri', label: 'Redirect URI' },
      { key: 'data_center', label: 'Data center', placeholder: 'com | eu | in | com.cn | com.au' },
    ],
    docsUrl: 'https://www.zoho.com/books/api/v3/',
  },
  {
    id: 'slack', name: 'Slack', category: 'collaboration',
    description: 'Post sweep/alert notifications to a Slack channel (incoming webhook).',
    fields: [
      { key: 'webhook_url', label: 'Incoming webhook URL', secret: true, required: true },
    ],
    docsUrl: 'https://api.slack.com/messaging/webhooks',
  },
  {
    id: 'teams', name: 'Microsoft Teams', category: 'collaboration',
    description: 'Post sweep/alert notifications to a Teams channel (workflow URL).',
    fields: [
      { key: 'webhook_url', label: 'Workflow webhook URL', secret: true, required: true },
    ],
    docsUrl: 'https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook',
  },
  {
    id: 'persona', name: 'Persona', category: 'kyc',
    description: 'KYC/KYB identity verification and inquiry webhooks.',
    fields: [
      { key: 'api_key', label: 'API key', secret: true, required: true },
      { key: 'webhook_secret', label: 'Webhook secret', secret: true },
    ],
    docsUrl: 'https://docs.withpersona.com/',
  },
  {
    // Didit — the primary KYC/KYB engine (didit.ts). The runtime reads these
    // through getCredential (store first, DIDIT_* env fallback), so one config
    // here flips the whole verification flow live. Session creation is
    // pay-per-call on Didit's side, which is why "Test connection" probes the
    // read-only GET /v3/workflows/ endpoint instead of minting a session.
    id: 'didit', name: 'Didit', category: 'kyc',
    description: 'KYC/KYB identity verification — hosted verification sessions, ID + liveness + AML screening, webhook decisions.',
    fields: [
      { key: 'api_key', label: 'API key', secret: true, required: true },
      { key: 'kyc_workflow_id', label: 'KYC workflow ID', placeholder: 'from the Didit console — used by user identity verification' },
      { key: 'kyb_workflow_id', label: 'KYB workflow ID', placeholder: 'from the Didit console — used by business verification' },
      { key: 'webhook_secret', label: 'Webhook secret', secret: true },
    ],
    docsUrl: 'https://docs.didit.me/',
  },
];

// ── Encrypted storage ──────────────────────────────────────────────────────────

interface StoredValue { v: string }   // 'iv:tag:ciphertext'
interface ProviderEntry { _updatedAt: string; [k: string]: StoredValue | string }
type Store = Record<string, ProviderEntry>;

export const providerStore: Store = {};

export function decryptSecret(payload: string): string {
  return decryptWithRingIndex(payload)?.plain ?? '';
}

/**
 * Strict decrypt for integrity checks. Unlike decryptSecret (which swallows
 * every failure into ''), this distinguishes a genuine AES-GCM auth-tag
 * failure — corrupted or tampered ciphertext, or a rotated/lost config key —
 * from a successful decrypt, by returning null on ANY failure and null for a
 * decrypt that yields nothing. The whole key ring is tried, so a value still
 * readable under an older/fallback key (an in-progress rotation) validates.
 */
export interface ProviderIntegrityIssue { provider: string; field: string }

export interface ProviderKeyRotation { provider: string; field: string; from: string }

/** Per-entry encryption-key state for the admin Health surface.
 *  keySource — which ring key currently opens the stored ciphertext
 *  ('PROVIDER_CONFIG_KEY' = the current master, i.e. fully migrated).
 *  migrationPending — true when the value reads under a NON-primary ring
 *  position (an older master or the JWT/dev fallback); the next save or boot
 *  gate re-encrypts it onto the current master. unreadable — tamper/key loss.
 *  No key material is ever echoed. */
export interface ProviderKeyStateRow {
  provider: string;
  field: string;
  keySource: string;
  migrationPending: boolean;
  unreadable: boolean;
}

export function providerKeyStateReport(): { primary: string; primaryIsProvided: boolean; previousCount: number; jwtFallbackActive: boolean; entries: ProviderKeyStateRow[] } {
  const ringNow = ringEntriesForReport();
  const entries: ProviderKeyStateRow[] = [];
  for (const [provider, entry] of Object.entries(providerStore)) {
    if (!entry || typeof entry !== 'object') continue;
    for (const [field, stored] of Object.entries(entry as ProviderEntry)) {
      if (field === '_updatedAt') continue;
      const v = (stored as StoredValue | undefined)?.v;
      if (typeof v !== 'string' || !/\S+:\S+:\S+/.test(v)) {
        // Pre-encryption legacy plaintext or malformed row.
        entries.push({ provider, field, keySource: 'plaintext-at-rest', migrationPending: true, unreadable: false });
        continue;
      }
      const dec = decryptWithRingIndex(v);
      if (dec === null) {
        entries.push({ provider, field, keySource: 'unreadable (tamper or lost key)', migrationPending: false, unreadable: true });
      } else {
        const source = ringSourceAt(dec.keyIndex);
        entries.push({ provider, field, keySource: source, migrationPending: dec.keyIndex > 0, unreadable: false });
      }
    }
  }
  return {
    primary: ringNow[0]?.source ?? 'none',
    primaryIsProvided: ringNow[0]?.source === 'PROVIDER_CONFIG_KEY',
    previousCount: ringNow.filter(e => e.source === 'PROVIDER_CONFIG_KEY_PREVIOUS').length,
    jwtFallbackActive: ringNow[0]?.source === 'JWT_SECRET-derived',
    entries,
  };
}

/** What the latest startup gate re-encrypted onto the current master key. */
let lastRotation: ProviderKeyRotation[] = [];
export function providerKeyRotationSummary(): ProviderKeyRotation[] { return lastRotation; }

/**
 * Startup integrity gate over the rehydrated store: every stored value is
 * strictly verified (decryptSecretStrict) and every value readable ONLY under
 * a non-primary ring key — an in-progress key rotation — is transparently
 * RE-ENCRYPTED onto the primary key in place, so at-rest material migrates to
 * the current master without operator action and the next flush writes the
 * migrated ciphertext back to disk.
 *
 * A value that NO ring key can open can never be decrypted again — keeping it
 * would just hide inside the lenient runtime decrypt and silently degrade to
 * ''/env-fallback — so those entries are REJECTED here: deleted from the
 * store, and the rejected set is returned so the caller can alert the admin
 * and flush the cleaned store back to disk.
 *
 * Typical reject causes: the sweeppro-data.json file was edited/tampered with,
 * a partial/corrupt write, or a key rotation without PROVIDER_CONFIG_KEY_PREVIOUS
 * (the JWT_SECRET-derived and dev-default fallbacks cover the common cases).
 */
export function providerIntegrityCheck(): ProviderIntegrityIssue[] {
  const rejected: ProviderIntegrityIssue[] = [];
  const rotated: ProviderKeyRotation[] = [];
  for (const [provider, entry] of Object.entries(providerStore)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      // Structure the store never produces at save time — reject the entry whole.
      delete providerStore[provider];
      rejected.push({ provider, field: '<entry>' });
      continue;
    }
    for (const [field, stored] of Object.entries(entry as ProviderEntry)) {
      if (field === '_updatedAt') continue; // metadata, not a credential
      const unreadable = !stored || typeof stored !== 'object' || Array.isArray(stored)
        || typeof stored.v !== 'string';
      const dec = unreadable ? null : decryptWithRingIndex(stored.v);
      if (unreadable || dec === null || dec.plain.length === 0) {
        delete entry[field];
        rejected.push({ provider, field });
      } else if (dec.keyIndex > 0) {
        // Readable only under an older/fallback key → migrate to the master.
        (stored as StoredValue).v = encryptSecret(dec.plain);
        rotated.push({ provider, field, from: ringSourceAt(dec.keyIndex) });
      }
    }
  }
  lastRotation = rotated;
  return rejected;
}

/** Serialised form for persistence (encrypted values only). */
export function providerStoreSerializable(): Record<string, unknown> {
  return providerStore as unknown as Record<string, unknown>;
}

/** Rehydrate the store from a persisted snapshot. */
export function providerStoreLoad(saved: Record<string, unknown>): void {
  for (const [provider, entry] of Object.entries(saved)) {
    if (entry && typeof entry === 'object') {
      providerStore[provider] = entry as ProviderEntry;
    }
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export function providerDef(id: string): ProviderDef | undefined {
  return PROVIDER_CATALOG.find(p => p.id === id);
}

/**
 * Strict decrypt for integrity checks. Unlike decryptSecret (which swallows
 * every failure into ''), this distinguishes a genuine AES-GCM auth-tag
 * failure — corrupted or tampered ciphertext, or a rotated/lost config key —
 * from a successful decrypt, by returning null on ANY failure and null for a
 * decrypt that yields nothing. The whole key ring is tried, so a value still
 * readable under an older/fallback key (an in-progress rotation) validates.
 */
export function decryptSecretStrict(payload: string): string | null {
  return ringDecryptStrict(payload);
}

export function getCredential(provider: string, field: string): string | undefined {
  const entry = providerStore[provider];
  const stored = entry?.[field];
  if (stored && typeof stored === 'object') {
    const dec = decryptSecret(stored.v);
    if (dec) return dec;
  }
  // env fallback: PLAID_CLIENT_ID style, or QUICKBOOKS_CLIENT_ID, SALTEDGE_APP_ID, etc.
  const envName = `${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${field.toUpperCase()}`;
  const envName2 = envName.replace('_SECRET', '_CLIENT_SECRET').replace('_APP_ID', '_APPID');
  const v = process.env[envName] ?? process.env[envName2];
  return v && v.length > 0 ? v : undefined;
}

/**
 * A provider counts as configured only when EVERY required field resolves —
 * "any credential present" previously flipped providers live with partial
 * credentials (e.g. BNY with a client_id but no secret).
 */
export function providerConfigured(provider: string): boolean {
  const def = providerDef(provider);
  if (!def) return false;
  const configurable = def.fields.filter(f => f.configures !== false);
  const required = configurable.filter(f => f.required);
  const needed = required.length ? required : configurable;
  return needed.length > 0 && needed.every(f => !!getCredential(provider, f.key));
}

export function saveProviderConfig(provider: string, values: Record<string, string>): { configured: boolean; updatedAt: string } {
  const def = providerDef(provider);
  if (!def) throw new Error(`Unknown provider: ${provider}`);
  const entry: Store[string] = { _updatedAt: new Date().toISOString() };
  for (const f of def.fields) {
    if (values[f.key]) entry[f.key] = { v: encryptSecret(String(values[f.key]).trim()) };
  }
  providerStore[provider] = entry;
  markDirty(); // providerStore is part of the persisted snapshot — flush it
  return { configured: providerConfigured(provider), updatedAt: entry._updatedAt };
}

export function clearProviderConfig(provider: string): void {
  delete providerStore[provider];
  markDirty();
}

/** Masked view for the admin console — secrets are never revealed. */
export function providerConfigView(provider: string): { provider: string; configured: boolean; fields: { key: string; label: string; set: boolean; secret: boolean }[]; updatedAt?: string } {
  const def = providerDef(provider);
  const entry = providerStore[provider];
  if (!def) return { provider, configured: false, fields: [] };
  return {
    provider,
    configured: providerConfigured(provider),
    fields: def.fields.map(f => ({
      key: f.key,
      label: f.label,
      secret: !!f.secret,
      set: !!getCredential(provider, f.key),
    })),
    updatedAt: entry ? (entry._updatedAt as string) : undefined,
  };
}

// ── Real connectivity tests ────────────────────────────────────────────────────
// Each test exercises the provider's live API with the configured credentials
// and no side effects (or a benign one in the case of chat webhooks, where a
// visible test message is the point).

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
}

// ── MyStocks (investment) ─────────────────────────────────────────────────────
// Sandbox-first: base URLs are fixed per environment — the 'env' credential is
// a two-value selector, never an interpolated host, so there is no URL-injection
// surface here (mirrors the Plaid sandbox/production switch).
/** Base URL for the MyStocks partner API from the configured environment. */
export function mystocksBaseUrl(): string {
  return (getCredential('mystocks', 'env') ?? process.env.MYSTOCKS_ENV) === 'production'
    ? 'https://mystocks.africa/api/v1/partner'
    : 'https://mystocks.africa/api/sandbox/v1/partner';
}

async function timed(fn: () => Promise<Response>, timeoutMs = CONFIG.providers.testTimeoutMs): Promise<{ res: Response; latencyMs: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fn().finally(() => clearTimeout(t));
    return { res, latencyMs: Date.now() - started };
  } catch (e) {
    clearTimeout(t);
    throw e instanceof Error && e.name === 'AbortError'
      ? new Error(`Timed out after ${timeoutMs / 1000}s`)
      : e;
  }
}

/** Distinguish invalid_client (bad creds) from invalid_grant (creds OK) on OAuth token endpoints. */
function oauthCredentialProbe(
  tokenUrl: string,
  body: URLSearchParams,
  headers: Record<string, string>,
): Promise<ConnectionTestResult> {
  return (async () => {
    const { res, latencyMs } = await timed(() => fetch(tokenUrl, { method: 'POST', headers, body: body.toString() }));
    let json: Record<string, unknown> = {};
    try { json = await res.json() as Record<string, unknown>; } catch { /* non-JSON body */ }
    const err = String(json.error ?? '');
    if (err === 'invalid_grant' || err === 'unauthorized_client') {
      return { ok: true, latencyMs, detail: 'OAuth credentials verified (token endpoint reachable, client authenticates).' };
    }
    if (err === 'invalid_client') {
      return { ok: false, latencyMs, detail: 'Credentials rejected by the provider (invalid_client).' };
    }
    if (res.ok) return { ok: true, latencyMs, detail: 'Credentials verified — token endpoint accepted the client.' };
    return { ok: false, latencyMs, detail: `Provider returned HTTP ${res.status} (${err || 'unknown response'}).` };
  })();
}

export async function testProviderConnection(provider: string): Promise<ConnectionTestResult> {
  const def = providerDef(provider);
  if (!def) return { ok: false, latencyMs: 0, detail: `Unknown provider: ${provider}` };

  switch (provider) {
    case 'plaid': {
      const clientId = getCredential('plaid', 'client_id');
      const secret = getCredential('plaid', 'client_secret');
      if (!clientId || !secret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      const base = getCredential('plaid', 'env') === 'production' ? 'https://production.plaid.com' : 'https://sandbox.plaid.com';
      const { res, latencyMs } = await timed(() => fetch(`${base}/link/token/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': clientId, 'PLAID-SECRET': secret },
        body: JSON.stringify({
          client_id: clientId, secret,
          client_name: brandName(), user: { client_user_id: 'sweeppro-connection-test' },
          products: ['auth'], country_codes: ['US'], language: 'en',
        }),
      }));
      const json = await res.json().catch(() => ({})) as { link_token?: string; error_message?: string };
      if (res.ok && json.link_token) return { ok: true, latencyMs, detail: 'Plaid Link token created successfully.' };
      return { ok: false, latencyMs, detail: json.error_message ?? `HTTP ${res.status}` };
    }
    case 'salt_edge': {
      const appId = getCredential('salt_edge', 'app_id');
      const secret = getCredential('salt_edge', 'secret');
      if (!appId || !secret) return { ok: false, latencyMs: 0, detail: 'App ID and secret required.' };
      const { res, latencyMs } = await timed(() => fetch('https://www.saltedge.com/api/v6/customers', {
        headers: { 'Content-Type': 'application/json', 'App-id': appId, 'Secret': secret },
      }));
      const json = await res.json().catch(() => ({})) as { error?: { message: string } };
      if (res.ok) return { ok: true, latencyMs, detail: 'Salt Edge API authenticated.' };
      return { ok: false, latencyMs, detail: json.error?.message ?? `HTTP ${res.status}` };
    }
    case 'mono': {
      const secret = getCredential('mono', 'secret_key');
      if (!secret) return { ok: false, latencyMs: 0, detail: 'Secret key required.' };
      const { res, latencyMs } = await timed(() => fetch('https://api.withmono.com/organisation', {
        headers: { 'mono-sec-key': secret },
      }));
      const json = await res.json().catch(() => ({})) as { message?: string };
      if (res.ok) return { ok: true, latencyMs, detail: 'Mono API authenticated.' };
      return { ok: false, latencyMs, detail: json.message ?? `HTTP ${res.status}` };
    }
    case 'quickbooks': {
      const clientId = getCredential('quickbooks', 'client_id');
      const clientSecret = getCredential('quickbooks', 'client_secret');
      if (!clientId || !clientSecret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      return oauthCredentialProbe('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
        new URLSearchParams({ grant_type: 'client_credentials' }),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` });
    }
    case 'xero': {
      const clientId = getCredential('xero', 'client_id');
      const clientSecret = getCredential('xero', 'client_secret');
      if (!clientId || !clientSecret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      return oauthCredentialProbe('https://identity.xero.com/connect/token',
        new URLSearchParams({ grant_type: 'authorization_code', code: 'sweeppro-test', redirect_uri: 'https://sweeppro.local/cb' }),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` });
    }
    case 'sage': {
      const clientId = getCredential('sage', 'client_id');
      const clientSecret = getCredential('sage', 'client_secret');
      if (!clientId || !clientSecret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      return oauthCredentialProbe('https://oauth.sage.com/token',
        new URLSearchParams({ grant_type: 'authorization_code', code: 'sweeppro-test' }),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` });
    }
    case 'freshbooks': {
      const clientId = getCredential('freshbooks', 'client_id');
      const clientSecret = getCredential('freshbooks', 'client_secret');
      if (!clientId || !clientSecret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      return oauthCredentialProbe('https://api.freshbooks.com/auth/oauth/token',
        new URLSearchParams({ grant_type: 'authorization_code', code: 'sweeppro-test', redirect_uri: 'https://sweeppro.local/cb' }),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` });
    }
    case 'zoho': {
      const clientId = getCredential('zoho', 'client_id');
      const clientSecret = getCredential('zoho', 'client_secret');
      if (!clientId || !clientSecret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      const dc = getCredential('zoho', 'data_center') ?? 'com';
      // The data_center value is interpolated into the hostname — an
      // unrestricted string could pivot the whole host. Whitelist the real
      // Zoho DCs; anything else is rejected before fetch.
      const DC_WHITELIST = new Set(['com', 'eu', 'in', 'com.au', 'jp']);
      if (!DC_WHITELIST.has(dc)) return { ok: false, latencyMs: 0, detail: `Blocked: data_center must be one of ${[...DC_WHITELIST].join(', ')}` };
      return oauthCredentialProbe(`https://accounts.zoho.${dc}/oauth/v2/token`,
        new URLSearchParams({ grant_type: 'authorization_code', code: 'sweeppro-test', redirect_uri: 'https://sweeppro.local/cb', client_id: clientId, client_secret: clientSecret }),
        { 'Content-Type': 'application/x-www-form-urlencoded' });
    }
    case 'slack': {
      const url = getCredential('slack', 'webhook_url');
      if (!url) return { ok: false, latencyMs: 0, detail: 'Incoming webhook URL required.' };
      // SSRF guard: the URL is admin-supplied free text — validate scheme +
      // DNS before the server dials it (blocks internal/metadata endpoints).
      let safeUrl: string;
      try { safeUrl = await assertSafeOutboundUrl(url); } catch (e) { return { ok: false, latencyMs: 0, detail: `Blocked: ${e instanceof SsrfError ? e.detail : 'invalid URL'}` }; }
      const { res, latencyMs } = await timed(() => ssrfSafeFetch(safeUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `✅ ${brandName()} connection test — your Slack channel is wired up.` }),
      }));
      const text = await res.text().catch(() => '');
      if (res.ok && /^ok$/i.test(text.trim())) return { ok: true, latencyMs, detail: 'Test message delivered to the Slack channel.' };
      return { ok: false, latencyMs, detail: text.trim() || `HTTP ${res.status}` };
    }
    case 'teams': {
      const url = getCredential('teams', 'webhook_url');
      if (!url) return { ok: false, latencyMs: 0, detail: 'Workflow webhook URL required.' };
      // SSRF guard (same reasoning as the Slack case above).
      let safeUrl: string;
      try { safeUrl = await assertSafeOutboundUrl(url); } catch (e) { return { ok: false, latencyMs: 0, detail: `Blocked: ${e instanceof SsrfError ? e.detail : 'invalid URL'}` }; }
      const { res, latencyMs } = await timed(() => ssrfSafeFetch(safeUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'message',
          attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
            body: [{ type: 'TextBlock', text: `✅ ${brandName()} connection test`, weight: 'Bolder' }, { type: 'TextBlock', text: 'Your Teams channel is wired up.', wrap: true }],
          } }],
        }),
      }));
      const text = await res.text().catch(() => '');
      if (res.ok) return { ok: true, latencyMs, detail: 'Test card delivered to the Teams channel.' };
      return { ok: false, latencyMs, detail: text.trim() || `HTTP ${res.status}` };
    }
    case 'mystocks': {
      const apiKey = getCredential('mystocks', 'api_key');
      if (!apiKey) return { ok: false, latencyMs: 0, detail: 'Partner API key required.' };
      // Keyless probe of the sandbox/production Gateway: market status is a
      // harmless read that still exercises bearer authentication end-to-end.
      const base = mystocksBaseUrl();
      const { res, latencyMs } = await timed(() => fetch(`${base}/market/status`, {
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Accept': 'application/json' },
      }));
      if (res.ok) return { ok: true, latencyMs, detail: `MyStocks API authenticated (${base.startsWith('https://mystocks.africa/api/sandbox') ? 'sandbox' : 'production'}).` };
      const json = await res.json().catch(() => ({})) as { error?: string; message?: string };
      return { ok: false, latencyMs, detail: json.error ?? json.message ?? `HTTP ${res.status}` };
    }
    case 'bny': {
      // OAuth2 client-credentials probe — the same grant repoBroker's tri-party
      // executor uses. Token endpoint per the BNY developer marketplace;
      // invalid_client = credentials rejected, invalid_grant/unauthorized =
      // client authenticates (probe code is synthetic by design).
      const clientId = getCredential('bny', 'client_id');
      const secret = getCredential('bny', 'client_secret');
      if (!clientId || !secret) return { ok: false, latencyMs: 0, detail: 'Client ID and client secret required.' };
      const envsel = getCredential('bny', 'env') ?? process.env.BNY_ENV;
      const base = envsel === 'production' ? 'https://api.bnymellon.com' : 'https://sandbox.apis.bnymellon.com';
      return oauthCredentialProbe(`${base}/oauth/token`,
        new URLSearchParams({ grant_type: 'client_credentials' }),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}` });
    }
    case 'didit': {
      // Read-only keyed probe of the Management API's workflow list
      // (GET /v3/workflows/). Deliberately NOT a session-creation call:
      // Didit sessions are pay-per-call, so the probe must cost nothing.
      // 200 = authenticated (empty result list is still a pass);
      // 401 = invalid/missing key; 403 = key valid but scoped/IP-restricted.
      const apiKey = getCredential('didit', 'api_key');
      if (!apiKey) return { ok: false, latencyMs: 0, detail: 'API key required.' };
      const { res, latencyMs } = await timed(() => fetch('https://verification.didit.me/v3/workflows/', {
        headers: { 'x-api-key': apiKey, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(15_000),
      }));
      if (res.ok) return { ok: true, latencyMs, detail: 'Didit API authenticated — workflows endpoint reachable.' };
      const json = await res.json().catch(() => ({})) as { detail?: string; message?: string };
      const detail = json.detail ?? json.message;
      return { ok: false, latencyMs, detail: detail ?? (res.status === 401 ? 'Didit rejected the API key.' : `HTTP ${res.status}`) };
    }
    case 'persona': {
      const apiKey = getCredential('persona', 'api_key');
      if (!apiKey) return { ok: false, latencyMs: 0, detail: 'API key required.' };
      const { res, latencyMs } = await timed(() => fetch('https://api.withpersona.com/api/v1/inquiries?page%5Bnumber%5D=1&page%5Bsize%5D=1', {
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Persona-Version': '2023-01-05' },
      }));
      if (res.ok) return { ok: true, latencyMs, detail: 'Persona API authenticated.' };
      return { ok: false, latencyMs, detail: `HTTP ${res.status}` };
    }
    default:
      return { ok: false, latencyMs: 0, detail: `No connectivity test defined for ${def.name}.` };
  }
}