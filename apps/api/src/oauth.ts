// SweepPro OAuth 2.0 provider.
// Full OAuth2 server: client registration (via the developer portal),
// authorization-code + PKCE flow with a consent screen, opaque access tokens,
// rotating refresh tokens, and token introspection for the API layer.
//
// Flow:  GET /oauth/authorize?client_id=..&redirect_uri=..&response_type=code
//        → consent page → POST /oauth/authorize (approve) → 302 with ?code=
//        POST /oauth/token { grant_type: authorization_code, code, verifier? }
//        → { access_token, refresh_token, expires_in }
//        POST /oauth/token { grant_type: refresh_token } → rotated pair
//        GET  /oauth/userinfo  (Bearer access token)

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { CONFIG } from './config.js';
import { brandName } from './store.js';

// ── Client registry (persisted via index.ts) ─────────────────────────────────

export interface OAuthClient {
  id: string;
  name: string;
  userId: string;            // owning developer (the integration's developer)
  clientSecretHash?: string; // HMAC'd secret — plaintext only shown once
  redirectUris: string[];
  scopes: string[];
  createdAt: string;
  logoUrl?: string;
  website?: string;
  description?: string;
}

export const oauthClients: OAuthClient[] = [];

// ── Runtime stores ───────────────────────────────────────────────────────────

interface PendingAuth {
  clientId: string;
  userId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge?: string;
  codeChallengeMethod?: 'S256' | 'plain';
  state?: string;
  expires: number;
  used?: boolean;
}
export const pendingAuths = new Map<string, PendingAuth>();   // code -> pending

interface TokenEntry {
  userId: string;
  clientId: string;
  scopes: string[];
  type: 'access' | 'refresh';
  expires: number;
  refreshFor?: string;       // access token hash this refresh token belongs to
}
export const tokenStore = new Map<string, TokenEntry>();      // tokenHash -> entry

const CODE_TTL_MS = CONFIG.oauth.authCodeTtlMinutes * 60_000;
const ACCESS_TTL_MS = CONFIG.oauth.accessTokenTtlMinutes * 60_000;
const REFRESH_TTL_MS = CONFIG.oauth.refreshTokenTtlDays * 86_400_000;

function sha256hex(input: string): string { return createHash('sha256').update(input).digest('hex'); }
/** RFC 7636 S256: BASE64URL(SHA256(verifier)) — base64url, not hex. */
function pkceChallenge(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}
export function newOauthClientId(): string { return `oa_${randomBytes(12).toString('hex')}`; }

/** Create a registered client. Returns the plaintext secret once. */
export function registerOAuthClient(input: {
  name: string; userId: string; redirectUris: string[]; scopes: string[];
  website?: string; description?: string; logoUrl?: string;
}): { client: OAuthClient; clientSecret: string } {
  const clientSecret = `ocs_${randomBytes(CONFIG.oauth.clientSecretBytes).toString('base64url')}`;
  const client: OAuthClient = {
    id: newOauthClientId(),
    name: input.name.slice(0, 60),
    userId: input.userId,
    clientSecretHash: sha256hex(clientSecret),
    redirectUris: input.redirectUris.map(u => u.trim()).filter(u => /^https?:\/\//.test(u)).slice(0, 5),
    scopes: input.scopes.filter(s => s.length < 64).slice(0, 10),
    createdAt: new Date().toISOString(),
    website: input.website?.slice(0, 200),
    description: input.description?.slice(0, 400),
    logoUrl: input.logoUrl?.slice(0, 400),
  };
  oauthClients.push(client);
  return { client, clientSecret };
}

export function verifyOAuthClientSecret(client: OAuthClient, secret: string): boolean {
  if (!client.clientSecretHash) return false;
  const a = Buffer.from(client.clientSecretHash);
  const b = Buffer.from(sha256hex(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Start an authorization request. Returns the pending auth id. */
export function beginAuthorization(input: {
  clientId: string; userId: string; redirectUri: string; scopes: string[];
  codeChallenge?: string; codeChallengeMethod?: 'S256' | 'plain'; state?: string;
}): { authId: string; client: OAuthClient } {
  const client = oauthClients.find(c => c.id === input.clientId);
  if (!client) throw new OAuthError('invalid_request', 'Unknown client_id');
  if (!client.redirectUris.includes(input.redirectUri)) {
    throw new OAuthError('invalid_request', 'redirect_uri not registered for this client');
  }
  const allowed = client.scopes;
  const scopes = input.scopes.filter(s => allowed.includes(s));
  if (scopes.length === 0 && input.scopes.length > 0) {
    throw new OAuthError('invalid_scope', 'No requested scopes are permitted for this client');
  }
  const authId = randomUUID();
  pendingAuths.set(authId, {
    clientId: client.id, userId: input.userId, redirectUri: input.redirectUri,
    scopes: input.scopes, codeChallenge: input.codeChallenge,
    codeChallengeMethod: input.codeChallengeMethod, state: input.state,
    expires: Date.now() + CODE_TTL_MS,
  });
  return { authId, client };
}

/** Resolve a pending authorization into an authorization code. */
export function issueAuthorizationCode(authId: string): { code: string; redirectUri: string; state?: string } {
  const pending = pendingAuths.get(authId);
  if (!pending || pending.expires < Date.now()) {
    pendingAuths.delete(authId);
    throw new OAuthError('invalid_request', 'Authorization session expired — restart the flow.');
  }
  pendingAuths.delete(authId);
  const code = randomBytes(24).toString('base64url');
  pendingAuths.set(code, { ...pending, expires: Date.now() + CODE_TTL_MS });
  return { code, redirectUri: pending.redirectUri, state: pending.state };
}

export class OAuthError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** Exchange an authorization code (+ optional PKCE verifier) for tokens. */
export function exchangeAuthorizationCode(body: {
  code: string; redirectUri?: string; clientId: string;
  clientSecret?: string; codeVerifier?: string;
}): { accessToken: string; refreshToken: string; expiresIn: number; scope: string; userId: string } {
  const pending = pendingAuths.get(body.code);
  if (!pending || pending.expires < Date.now() || pending.used) {
    pendingAuths.delete(body.code);
    throw new OAuthError('invalid_grant', 'Authorization code is invalid or expired');
  }
  pending.used = true;
  const client = oauthClients.find(c => c.id === body.clientId);
  if (!client) throw new OAuthError('invalid_client', 'Unknown client');
  if (client.clientSecretHash && (!body.clientSecret || !verifyOAuthClientSecret(client, body.clientSecret))) {
    throw new OAuthError('invalid_client', 'Client authentication failed');
  }
  if (body.redirectUri && body.redirectUri !== pending.redirectUri) {
    throw new OAuthError('invalid_grant', 'redirect_uri mismatch');
  }
  if (pending.codeChallenge) {
    if (!body.codeVerifier) throw new OAuthError('invalid_grant', 'PKCE code_verifier required');
    const method = pending.codeChallengeMethod ?? 'S256';
    const check = method === 'S256' ? pkceChallenge(body.codeVerifier) : body.codeVerifier;
    if (check !== pending.codeChallenge) throw new OAuthError('invalid_grant', 'PKCE verification failed');
  }
  const accessToken = randomBytes(32).toString('base64url');
  const refreshToken = randomBytes(32).toString('base64url');
  const atHash = sha256hex(accessToken);
  tokenStore.set(atHash, {
    userId: pending.userId, clientId: client.id, scopes: pending.scopes,
    type: 'access', expires: Date.now() + ACCESS_TTL_MS,
  });
  tokenStore.set(sha256hex(refreshToken), {
    userId: pending.userId, clientId: client.id, scopes: pending.scopes,
    type: 'refresh', expires: Date.now() + REFRESH_TTL_MS, refreshFor: atHash,
  });
  pendingAuths.delete(body.code);
  return {
    accessToken, refreshToken, expiresIn: ACCESS_TTL_MS / 1000,
    scope: pending.scopes.join(' '), userId: pending.userId,
  };
}

/** Rotate a refresh token into a fresh access/refresh pair. */
export function rotateRefreshToken(refreshToken: string): { accessToken: string; refreshToken: string; expiresIn: number; scope: string; userId: string } {
  const entry = tokenStore.get(sha256hex(refreshToken));
  if (!entry || entry.type !== 'refresh' || entry.expires < Date.now()) {
    throw new OAuthError('invalid_grant', 'Refresh token is invalid or expired');
  }
  tokenStore.delete(sha256hex(refreshToken));   // rotation: old refresh token dies
  const accessToken = randomBytes(32).toString('base64url');
  const newRefresh = randomBytes(32).toString('base64url');
  tokenStore.set(sha256hex(accessToken), {
    userId: entry.userId, clientId: entry.clientId, scopes: entry.scopes,
    type: 'access', expires: Date.now() + ACCESS_TTL_MS,
  });
  tokenStore.set(sha256hex(newRefresh), {
    userId: entry.userId, clientId: entry.clientId, scopes: entry.scopes,
    type: 'refresh', expires: Date.now() + REFRESH_TTL_MS,
  });
  return {
    accessToken, refreshToken: newRefresh, expiresIn: ACCESS_TTL_MS / 1000,
    scope: entry.scopes.join(' '), userId: entry.userId,
  };
}

/** Introspect an access token → identity + scopes (used by /oauth/userinfo). */
export function introspectAccessToken(token: string): TokenEntry | null {
  const entry = tokenStore.get(sha256hex(token));
  if (!entry || entry.type !== 'access' || entry.expires < Date.now()) return null;
  return entry;
}

/** Periodically drop expired tokens so the map stays bounded. */
export function sweepExpiredTokens(): void {
  const now = Date.now();
  for (const [hash, e] of tokenStore) if (e.expires < now) tokenStore.delete(hash);
  for (const [id, p] of pendingAuths) if (p.expires < now) pendingAuths.delete(id);
}
setInterval(sweepExpiredTokens, 60_000).unref();

// ── Consent page (server-rendered, matches the app's visual language) ─────────

export function consentPageHtml(opts: {
  clientName: string; scopes: string[]; redirectUri: string; authId: string;
  userEmail: string; userOrganization: string;
}): string {
  const scopeLabels: Record<string, string> = {
    'read:accounts': 'View your bank accounts and balances',
    'read:sweeps': 'View sweep rules and transaction history',
    'write:sweeps': 'Create and update sweep rules',
    'read:portfolios': 'View portfolio data and analytics',
    'read:reports': 'Download generated reports',
    'write:webhooks': 'Register and manage webhook endpoints',
  };
  const items = opts.scopes.map(s => `<li>${scopeLabels[s] ?? s}</li>`).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Authorize ${opts.clientName} — ${brandName()}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background:#0a0e16; color:#e7ecf5; display:grid; place-items:center; min-height:100vh; }
  .card { background:#111827; border:1px solid rgba(148,163,184,.15); border-radius:20px; padding:40px; max-width:440px; width:100%; box-shadow:0 24px 60px rgba(0,0,0,.45); }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { color:#94a3b8; font-size:13px; margin-bottom:24px; }
  .client { display:flex; gap:12px; align-items:center; padding:14px; background:#0f172a; border-radius:12px; margin-bottom:20px; }
  .client .dot { width:40px; height:40px; border-radius:10px; background:linear-gradient(135deg,#22d3ee,#6366f1); display:grid; place-items:center; font-weight:800; font-size:18px; }
  .client .name { font-weight:600; font-size:14px; }
  .client .uri { color:#64748b; font-size:12px; word-break:break-all; }
  ul { margin:0 0 24px; padding-left:20px; color:#cbd5e1; font-size:13.5px; display:grid; gap:8px; }
  .as { color:#94a3b8; font-size:12.5px; margin-bottom:24px; background:#0f172a; padding:12px 14px; border-radius:10px; }
  .actions { display:flex; gap:10px; }
  button { flex:1; border-radius:10px; padding:12px; font-weight:600; font-size:14px; cursor:pointer; border:1px solid transparent; }
  .allow { background:linear-gradient(135deg,#22d3ee,#6366f1); color:#0b1020; }
  .deny { background:transparent; border-color:#334155; color:#cbd5e1; }
  .foot { color:#475569; font-size:11.5px; margin-top:20px; text-align:center; }
</style>
</head>
<body>
  <form class="card" method="post" action="/oauth/authorize">
    <h1>Authorize ${opts.clientName.replace(/[<>]/g, '')}</h1>
    <p class="sub">This app is requesting access to your ${brandName()} account</p>
    <div class="client">
      <div class="dot">${(opts.clientName[0] ?? '?').toUpperCase()}</div>
      <div><div class="name">${opts.clientName.replace(/[<>]/g, '')}</div><div class="uri">${opts.redirectUri.replace(/[<>]/g, '')}</div></div>
    </div>
    <ul>${items}</ul>
    <div class="as">Signed in as <strong>${opts.userEmail}</strong> · ${opts.userOrganization}</div>
    <input type="hidden" name="auth_id" value="${opts.authId}" />
    <div class="actions">
      <button type="submit" name="decision" value="allow" class="allow">Allow</button>
      <button type="submit" name="decision" value="deny" class="deny">Deny</button>
    </div>
    <div class="foot">This authorization follows OAuth 2.0 (RFC 6749) with PKCE support.</div>
  </form>
</body>
</html>`;
}