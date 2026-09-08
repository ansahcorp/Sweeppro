// Provider runtime configuration — encrypted credential store.
// Admins configure real provider credentials (Plaid, QuickBooks, Xero, Slack,
// …) from the Integrations console. Values are encrypted at rest with
// AES-256-GCM and never leave the API. Every provider ships a real
// connectivity test so "Test connection" actually proves the credentials work.
//
// The store is the primary source of credentials; process.env is the fallback
// so existing deployments keep working without touching the console.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { CONFIG } from './config.js';

const KEY = process.env.PROVIDER_CONFIG_KEY
  ?? (process.env.JWT_SECRET ? scryptSync(process.env.JWT_SECRET, 'sweeppro-provider-config-v1', 32) : scryptSync('sweeppro-dev-only-key', 'sweeppro-provider-config-v1', 32));

export interface ProviderField {
  key: string;
  label: string;
  secret?: boolean;      // masked in listings, never sent to the client
  placeholder?: string;
  required?: boolean;
}

export interface ProviderDef {
  id: string;
  name: string;
  category: 'bank' | 'accounting' | 'market_data' | 'repo_execution' | 'collaboration' | 'kyc' | 'file';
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
    ],
    docsUrl: 'https://docs.mono.co/',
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
];

// ── Encrypted storage ──────────────────────────────────────────────────────────

interface StoredValue { v: string }   // 'iv:tag:ciphertext'
interface ProviderEntry { _updatedAt: string; [k: string]: StoredValue | string }
type Store = Record<string, ProviderEntry>;

export const providerStore: Store = {};

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

export function decryptSecret(payload: string): string {
  try {
    const [ivB64, tagB64, dataB64] = payload.split(':');
    const decipher = createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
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

export function providerConfigured(provider: string): boolean {
  const def = providerDef(provider);
  if (!def) return false;
  return def.fields.some(f => !!getCredential(provider, f.key));
}

export function saveProviderConfig(provider: string, values: Record<string, string>): { configured: boolean; updatedAt: string } {
  const def = providerDef(provider);
  if (!def) throw new Error(`Unknown provider: ${provider}`);
  const entry: Store[string] = { _updatedAt: new Date().toISOString() };
  for (const f of def.fields) {
    if (values[f.key]) entry[f.key] = { v: encryptSecret(String(values[f.key]).trim()) };
  }
  providerStore[provider] = entry;
  return { configured: def.fields.some(f => !!getCredential(provider, f.key)), updatedAt: entry._updatedAt };
}

export function clearProviderConfig(provider: string): void {
  delete providerStore[provider];
}

/** Masked view for the admin console — secrets are never revealed. */
export function providerConfigView(provider: string): { provider: string; configured: boolean; fields: { key: string; label: string; set: boolean; secret: boolean }[]; updatedAt?: string } {
  const def = providerDef(provider);
  const entry = providerStore[provider];
  if (!def) return { provider, configured: false, fields: [] };
  return {
    provider,
    configured: def.fields.some(f => !!getCredential(provider, f.key)),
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
          client_name: 'SweepPro', user: { client_user_id: 'sweeppro-connection-test' },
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
      return oauthCredentialProbe(`https://accounts.zoho.${dc}/oauth/v2/token`,
        new URLSearchParams({ grant_type: 'authorization_code', code: 'sweeppro-test', redirect_uri: 'https://sweeppro.local/cb', client_id: clientId, client_secret: clientSecret }),
        { 'Content-Type': 'application/x-www-form-urlencoded' });
    }
    case 'slack': {
      const url = getCredential('slack', 'webhook_url');
      if (!url) return { ok: false, latencyMs: 0, detail: 'Incoming webhook URL required.' };
      const { res, latencyMs } = await timed(() => fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '✅ SweepPro connection test — your Slack channel is wired up.' }),
      }));
      const text = await res.text().catch(() => '');
      if (res.ok && /^ok$/i.test(text.trim())) return { ok: true, latencyMs, detail: 'Test message delivered to the Slack channel.' };
      return { ok: false, latencyMs, detail: text.trim() || `HTTP ${res.status}` };
    }
    case 'teams': {
      const url = getCredential('teams', 'webhook_url');
      if (!url) return { ok: false, latencyMs: 0, detail: 'Workflow webhook URL required.' };
      const { res, latencyMs } = await timed(() => fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'message',
          attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
            body: [{ type: 'TextBlock', text: '✅ SweepPro connection test', weight: 'Bolder' }, { type: 'TextBlock', text: 'Your Teams channel is wired up.', wrap: true }],
          } }],
        }),
      }));
      const text = await res.text().catch(() => '');
      if (res.ok) return { ok: true, latencyMs, detail: 'Test card delivered to the Teams channel.' };
      return { ok: false, latencyMs, detail: text.trim() || `HTTP ${res.status}` };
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