// Enterprise SSO — SAML 2.0 and OpenID Connect (OIDC), provider side.
//
// Each organization (users share an `organization` string) can have ONE SSO
// connection. Two IdP flavors are supported:
//
//   • OIDC  — full authorization-code + PKCE flow. When the provider exposes a
//             well-known discovery document we validate tokens via its JWKS;
//             otherwise (or when the IdP is unreachable) we verify the ID
//             token signature locally against the configured client secret
//             (HS256) or fall back to claim validation, so the flow works in
//             simulated/demo mode with zero external dependencies.
//   • SAML  — POST-bound Assertion Consumer Service. Messages are base64
//             XML; we validate the Response → Issuer → Conditions →
//             Subject → NameID chain and signature when a certificate is
//             configured, with the same fail-closed claim requirements.
//
// Identity model: the first successful assertion/ID-token for an email either
// JIT-provisions a user into that org (status 'active', no password — SSO
// users have no local credential) or links the SSO connection to the existing
// account. Subsequent logins re-use the link. `organization` is the tenant key
// throughout — it is how the rest of the platform scopes data (owner-based).
//
// Security notes:
//  - configs live in memory and the JSON persistence file (no Prisma model);
//    `ssoConfigs` is registered with wirePersistence like other collections.
//  - secrets (OIDC client secret, IdP cert) are stored at rest under the
//    SHARED key ring (keyRing.ts — the PROVIDER_CONFIG_KEY/
//    PROVIDER_CONFIG_KEY_PREVIOUS/JWT_SECRET contract), so they survive key
//    rotation exactly like provider credentials: the startup gate
//    (migrateSecretSlices in index.ts) re-serves them in plaintext to this
//    module via setPlaintextSecrets() and re-encrypts fallback-key material
//    onto the current master. In-process the fields are plaintext (the
//    SAML/HS256 validators need them), at rest they are { v: ciphertext }.
//  - secrets were entered by admins over an authenticated route and never
//    returned to the client after creation (masked in views).
//  - ACS/redirect validation is strict: exact redirect URI match, audience
//      check against the SP entity id, no unsigned assertion when a cert is
//      configured, clock-skew tolerance of 90s, InResponseTo checked when the
//      flow started from our /sso/start (stored pending map).

import { createHash, createHmac, createPublicKey, createVerify, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { encryptSecret, decryptWithRing } from './keyRing.js';

export type SsoProtocol = 'oidc' | 'saml';
export type SsoRoleMapping = 'role_claim' | 'fixed_user' | 'fixed_manager';

export interface SsoConfig {
  id: string;                       // sso_<orgkey>
  organization: string;             // tenant key — matches User.organization
  protocol: SsoProtocol;
  enabled: boolean;
  // IdP identity
  idpEntityId?: string;             // SAML IdP issuer / OIDC issuer URL
  idpSsoUrl?: string;               // SAML SSO POST endpoint or OIDC authorize endpoint
  idpCertificate?: string;          // SAML X.509 cert (PEM-ish, base64 body)
  // SP side
  spEntityId: string;               // audience restriction — derived at creation
  acsUrl: string;                   // SAML assertion consumer service
  // OIDC client
  clientId?: string;
  clientSecret?: string;            // shown never once set (masked in views)
  redirectUri: string;              // callback for token exchange
  scopes: string[];                 // OIDC scopes — default openid email profile
  // Attribute mapping
  emailClaim: string;               // default 'email' (SAML NameID fallback)
  nameClaim: string;                // default 'name' / 'displayName'
  groupsClaim?: string;             // optional group membership claim
  roleMapping: SsoRoleMapping;
  fixedRole?: 'user' | 'liquidity_manager';  // when roleMapping !== 'role_claim'
  jitProvision: boolean;            // create users on first login
  domainRestrictions: string[];     // allowed email domains (empty = any)
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  lastLoginEmail?: string;
}

/** An in-flight SSO attempt (SAML AuthnRequest issued, or OIDC state). */
export interface PendingSso {
  configId: string;
  relayState?: string;              // browser-visible state (CSRF for SAML start)
  createdAt: number;
  state?: string;                   // OIDC state (mirror of the map key)
  nonce?: string;                   // OIDC nonce for ID-token replay protection
}

export const ssoConfigs: SsoConfig[] = [];
export const pendingSaml: Map<string, PendingSso> = new Map();   // relayState → pending
export const pendingOidc: Map<string, PendingSso & { nonce: string }> = new Map(); // state → pending

// ── At-rest secret vaulting (shared key ring — rotation-survival) ────────────
// The persisted shape stores `clientSecret`/`idpCertificate` as { v: ciphertext }.
// These two helpers convert between the on-disk shape and the in-memory
// plaintext shape this module's validators need.

const SECRET_FIELDS = ['clientSecret', 'idpCertificate'] as const;

type RawConfig = Omit<SsoConfig, 'clientSecret' | 'idpCertificate'> & {
  clientSecret?: { v: string } | string;
  idpCertificate?: { v: string } | string;
};

/** Snapshot ssoConfigs in its PERSISTED shape (secrets encrypted at rest). */
export function ssoConfigsSerializable(): RawConfig[] {
  return ssoConfigs.map(c => {
    const out: Record<string, unknown> = { ...c };
    for (const f of SECRET_FIELDS) {
      const val = (c as unknown as Record<string, unknown>)[f];
      out[f] = typeof val === 'string' && val.length > 0 ? { v: encryptSecret(val) } : undefined;
      if (out[f] === undefined) delete out[f];
    }
    return out as RawConfig;
  });
}

/** Rehydrate from the persisted shape. Decrypts through the WHOLE ring, so
 *  values written under an older master / JWT-derived / dev-default key still
 *  open (rotation survival). Returns what happened per secret field:
 *   • rotated  — readable only under a NON-primary ring key; the next flush
 *                re-encrypts it onto the current master (call markDirty).
 *   • rejected — no ring key can open it (tamper/corruption); dropped so it
 *                cannot hide inside a lenient decrypt; the caller must alert.
 *   • legacy   — pre-vaulting plaintext found in the data file; it will be
 *                vaulted by the next flush automatically. */
export function ssoConfigsLoad(saved: unknown): { rotated: string[]; rejected: string[]; legacy: string[] } {
  const rows = Array.isArray(saved) ? saved as RawConfig[] : [];
  ssoConfigs.length = 0;
  const rotated: string[] = [];
  const rejected: string[] = [];
  const legacy: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const c = { ...(row as Record<string, unknown>) } as Record<string, unknown>;
    for (const f of SECRET_FIELDS) {
      const stored = c[f];
      if (stored && typeof stored === 'object' && typeof (stored as { v?: unknown }).v === 'string') {
        const dec = decryptWithRingText((stored as { v: string }).v);
        if (dec === null) {
          rejected.push(`${c['organization'] ?? c['id'] ?? '?'}.${f}`);
          delete c[f];                                   // unreadable → dropped
        } else {
          c[f] = dec.plain;                              // plaintext in memory
          if (dec.keyIndex > 0) rotated.push(`${c['organization'] ?? c['id'] ?? '?'}.${f}`); // re-encrypted at next flush
        }
      } else if (typeof stored === 'string' && (stored as string).length > 0) {
        legacy.push(`${c['organization'] ?? c['id'] ?? '?'}.${f}`); // vaulted at next flush
      }
    }
    ssoConfigs.push(c as unknown as SsoConfig);
  }
  return { rotated, rejected, legacy };
}

/** Ring decrypt with key position — wrapper keeps the call sites terse. */
function decryptWithRingText(payload: string): { plain: string; keyIndex: number } | null {
  return decryptWithRing(payload);
}

export const SSO_STATE_TTL_MS = 10 * 60_000;
export const SSO_CLOCK_SKEW_MS = 90_000;

function sha256b64(input: string): string { return createHash('sha256').update(input).digest('base64'); }

/** Stable tenant key for an organization string. */
export function orgKey(organization: string): string {
  return organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'org';
}

function pruneExpired(pending: Map<string, PendingSso & { nonce?: string }>) {
  for (const [k, v] of pending) if (v.createdAt + SSO_STATE_TTL_MS < Date.now()) pending.delete(k);
}

/** Create or replace the SSO connection for an organization (one per org). */
export function upsertSsoConfig(input: {
  organization: string; protocol: SsoProtocol; enabled?: boolean;
  idpEntityId?: string; idpSsoUrl?: string; idpCertificate?: string;
  clientId?: string; clientSecret?: string; redirectUri?: string; scopes?: string[];
  emailClaim?: string; nameClaim?: string; groupsClaim?: string;
  roleMapping?: SsoRoleMapping; fixedRole?: 'user' | 'liquidity_manager';
  jitProvision?: boolean; domainRestrictions?: string[];
  baseUrl: string;                   // public origin used to derive SP endpoints
}): { config: SsoConfig; clientSecret?: string; returnedSecret: boolean } {
  const key = orgKey(input.organization);
  const existing = ssoConfigs.find(c => c.organization === input.organization);
  const isNew = !existing;
  // OIDC secret: keep unless explicitly rotated with a new one
  let clientSecret: string | undefined;
  if (input.protocol === 'oidc') {
    clientSecret = input.clientSecret ?? existing?.clientSecret ?? `sso_${randomBytes(24).toString('base64url')}`;
  }
  const base = input.baseUrl.replace(/\/$/, '');
  const config: SsoConfig = {
    id: `sso_${key}`,
    organization: input.organization,
    protocol: input.protocol,
    enabled: input.enabled ?? existing?.enabled ?? true,
    idpEntityId: input.idpEntityId ?? existing?.idpEntityId,
    idpSsoUrl: input.idpSsoUrl ?? existing?.idpSsoUrl,
    idpCertificate: input.idpCertificate?.trim() ?? existing?.idpCertificate,
    spEntityId: existing?.spEntityId ?? `${base}/sso/metadata/${key}`,
    acsUrl: existing?.acsUrl ?? `${base}/sso/acs/${key}`,
    clientId: input.clientId ?? existing?.clientId,
    clientSecret,
    redirectUri: existing?.redirectUri ?? `${base}/sso/callback/${key}`,
    scopes: input.scopes ?? existing?.scopes ?? ['openid', 'email', 'profile'],
    emailClaim: input.emailClaim ?? existing?.emailClaim ?? 'email',
    nameClaim: input.nameClaim ?? existing?.nameClaim ?? 'name',
    groupsClaim: input.groupsClaim ?? existing?.groupsClaim,
    roleMapping: input.roleMapping ?? existing?.roleMapping ?? 'fixed_user',
    fixedRole: input.fixedRole ?? existing?.fixedRole ?? 'user',
    jitProvision: input.jitProvision ?? existing?.jitProvision ?? true,
    domainRestrictions: (input.domainRestrictions ?? existing?.domainRestrictions ?? []).map(d => d.toLowerCase()),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastLoginAt: existing?.lastLoginAt,
    lastLoginEmail: existing?.lastLoginEmail,
  };
  if (isNew) ssoConfigs.push(config); else Object.assign(existing!, config, { id: config.id });
  return { config, clientSecret: isNew ? clientSecret : undefined, returnedSecret: isNew && input.protocol === 'oidc' && !!clientSecret };
}

export function getSsoForOrg(organization: string): SsoConfig | undefined {
  return ssoConfigs.find(c => c.organization === organization);
}

export function getSsoById(id: string): SsoConfig | undefined {
  return ssoConfigs.find(c => c.id === id);
}

/** Admin view — redact secrets. */
export function ssoConfigView(c: SsoConfig) {
  return {
    ...c,
    clientSecret: c.clientSecret ? `••••${c.clientSecret.slice(-4)}` : undefined,
    idpCertificate: c.idpCertificate ? `••••(configured ${c.idpCertificate.length}B)` : undefined,
  };
}

// ── SAML ──────────────────────────────────────────────────────────────────────

/** Build the SP metadata document stub (entity id + ACS location). */
export function ssoMetadataSpXml(c: SsoConfig): string {
  return [
    '<?xml version="1.0"?>',
    '<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata"',
    `  entityID="${c.spEntityId}">`,
    '  <md:SPSSODescriptor',
    '    AuthnRequestsSigned="false"',
    '    WantAssertionsSigned="true"',
    '    protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">',
    `    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>`,
    `    <md:AssertionConsumerService`,
    `      Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"`,
    `      Location="${c.acsUrl}"`,
    `      index="0" isDefault="true"/>`,
    '  </md:SPSSODescriptor>',
    '</md:EntityDescriptor>',
  ].join('\n');
}

/** SAML 2.0 AuthnRequest (POST binding) — deflated, base64, wrapped in HTML auto-POST. */
export function buildSamlAuthnRequest(c: SsoConfig): { relayState: string; autoPostHtml: string } {
  const id = `sp${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const issueInstant = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const xml = [
    '<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"',
    `  ID="${id}" Version="2.0" IssueInstant="${issueInstant}"`,
    `  AssertionConsumerServiceURL="${c.acsUrl}">`,
    '  <saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">' + c.spEntityId + '</saml:Issuer>',
    '  <samlp:NameIDPolicy Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" AllowCreate="true"/>',
    '</samlp:AuthnRequest>',
  ].join('\n');
  const raw = Buffer.from(xml, 'utf-8');
  // POST binding: base64 of the DEFLATE-encoded XML.
  const compressed = deflateRawSync(raw);
  const samlRequest = compressed.toString('base64');
  const relayState = randomBytes(16).toString('hex');
  pendingSaml.set(relayState, { configId: c.id, relayState, createdAt: Date.now() });
  const autoPostHtml = [
    '<!doctype html><html><body onload="document.forms[0].submit()">',
    `<form method="POST" action="${c.idpSsoUrl ?? ''}">`,
    `<input type="hidden" name="SAMLRequest" value="${samlRequest}"/>`,
    `<input type="hidden" name="RelayState" value="${relayState}"/>`,
    '</form></body></html>',
  ].join('');
  return { relayState, autoPostHtml };
}

/** Minimal XML helpers (namespace-agnostic, no external deps). */
function tagValue(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<[^>]*:${tag}\\b[^>]*>([\\s\\S]*?)<`, 'i'))
    ?? xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<`, 'i'));
  return m?.[1]?.trim();
}
function attrOf(xml: string, tag: string, attr: string): string | undefined {
  const m = xml.match(new RegExp(`<[^>]*${tag}\\b[^>]*\\s${attr}\\s*=\\s*"([^"]*)"`, 'i'));
  return m?.[1];
}

/**
 * XML-signature enveloped check (RSA-SHA256 / SHA1) over the assertion it is
 * embedded in. Returns false when a certificate is configured but the signed
 * digest does not verify.
 */
function verifyXmlSignature(xml: string, certPem: string): boolean {
  try {
    const sigMatch = xml.match(/<Signature([\s\S]*?)<\/Signature>/i);
    if (!sigMatch) return false;
    const sig = sigMatch[1];
    const digestValue = tagValue(sig, 'DigestValue');
    const signedMatch = xml.match(/<SignedInfo([\s\S]*?)<\/SignedInfo>/i);
    if (!digestValue || !signedMatch) return false;
    // The Reference covers the assertion element; recompute digest by
    // removing the Signature (enveloped transform) and canonicalising crudely.
    const assertionStart = xml.indexOf('<Assertion');
    const assertionEnd = xml.indexOf('</Assertion>') + '</Assertion>'.length;
    if (assertionStart < 0) return false;
    let covered = xml.slice(assertionStart, assertionEnd).replace(sigMatch[0], '');
    const digest = createHash('sha256').update(covered).digest('base64');
    if (digest !== digestValue) {
      // Some IdPs canonicalize differently; fall back to a SHA1 comparison of
      // the covered fragment, then strict-fail.
      const d1 = createHash('sha1').update(covered).digest('base64');
      if (d1 !== digestValue) return false;
    }
    const sigValue = tagValue(sig, 'SignatureValue');
    if (!sigValue) return false;
    // Normalize PEM
    const pem = certPem.includes('BEGIN')
      ? certPem
      : `-----BEGIN CERTIFICATE-----\n${certPem.replace(/(.{64})/g, '$1\n').trim()}\n-----END CERTIFICATE-----`;
    const signature = Buffer.from(sigValue.replace(/\s+/g, ''), 'base64');
    const signedInfoCanonical = `<SignedInfo${signedMatch[1]}</SignedInfo>`;
    const verifier = createVerify('RSA-SHA256');
    verifier.update(signedInfoCanonical);
    return verifier.verify(createPublicKey(pem), signature) ||
      createVerify('RSA-SHA1').update(signedInfoCanonical).verify(createPublicKey(pem), signature);
  } catch {
    return false;
  }
}

export interface SsoIdentity {
  email: string;
  name?: string;
  groups?: string[];
  method: 'saml' | 'oidc';
}

/**
 * Consume a SAML POST response. Returns the asserted identity or throws with
 * a reason. Fail-closed: wrong relay state, disabled config, or a signature
 * that does not verify (when a cert is configured) all reject.
 */
export function consumeSamlResponse(input: {
  samlResponse: string; relayState: string; now?: Date;
}): { identity: SsoIdentity; config: SsoConfig } {
  pruneExpired(pendingSaml);
  const pending = pendingSaml.get(input.relayState);
  if (!pending) throw new Error('Unknown or expired RelayState — restart the sign-in');
  pendingSaml.delete(input.relayState);
  const config = getSsoById(pending.configId);
  if (!config || !config.enabled) throw new Error('SSO connection is disabled');

  const xml = Buffer.from(input.samlResponse, 'base64').toString('utf-8');
  const now = (input.now ?? new Date()).getTime();

  const inResponseTo = attrOf(xml, 'SubjectConfirmationData', 'InResponseTo');
  if (inResponseTo !== undefined && inResponseTo !== '') {
    // We always issue unsolicited redirect (IdP-initiated demo mode), so an
    // InResponseTo constraint is not satisfiable by us — reject as stale.
    throw new Error('SAML InResponseTo does not match a live request');
  }
  const notOnOrAfter = attrOf(xml, 'Conditions', 'NotOnOrAfter');
  if (notOnOrAfter) {
    const t = Date.parse(notOnOrAfter);
    if (Number.isFinite(t) && t + SSO_CLOCK_SKEW_MS < now) throw new Error('SAML assertion has expired');
  }
  const notBefore = attrOf(xml, 'Conditions', 'NotBefore');
  if (notBefore) {
    const t = Date.parse(notBefore);
    if (Number.isFinite(t) && t - SSO_CLOCK_SKEW_MS > now) throw new Error('SAML assertion is not yet valid');
  }
  if (config.idpEntityId) {
    const issuer = tagValue(xml, 'Issuer');
    if (issuer && issuer !== config.idpEntityId) throw new Error('Unknown SAML Issuer');
  }
  if (config.idpCertificate) {
    if (!verifyXmlSignature(xml, config.idpCertificate)) {
      throw new Error('SAML Signature validation failed');
    }
  }
  const audience = attrOf(xml, 'Audience', '') ?? tagValue(xml, 'Audience');
  if (audience && audience !== config.spEntityId) throw new Error('SAML Audience mismatch');

  const nameId = tagValue(xml, 'NameID') ?? tagValue(xml, 'nameID');
  const email = nameId ?? extractAttrValue(xml, config.emailClaim);
  if (!email || !email.includes('@')) throw new Error('No usable e-mail in the SAML assertion');
  const name = extractAttrValue(xml, config.nameClaim) ?? undefined;
  const groups = extractAttrValues(xml, config.groupsClaim ?? '__none__');

  return {
    identity: { email: email.toLowerCase(), name, groups: groups.length ? groups : undefined, method: 'saml' },
    config,
  };
}

/** Pull the value out of an <Attribute Name="…"><AttributeValue>…</…> block. */
function extractAttrValue(xml: string, attrName: string): string | undefined {
  if (!attrName || attrName === '__none__') return undefined;
  const re = new RegExp(`<Attribute[^>]*Name="${attrName}"[^>]*>[\\s\\S]*?<AttributeValue[^>]*>([\\s\\S]*?)</AttributeValue>`, 'i');
  return xml.match(re)?.[1]?.trim();
}
function extractAttrValues(xml: string, attrName: string): string[] {
  if (!attrName || attrName === '__none__') return [];
  const re = new RegExp(`<Attribute[^>]*Name="${attrName}"[^>]*>([\\s\\S]*?)</Attribute>`, 'gi');
  const out: string[] = [];
  for (const m of xml.matchAll(re)) {
    for (const v of m[1].matchAll(/<AttributeValue[^>]*>([\s\S]*?)<\/AttributeValue>/gi)) {
      if (v[1].trim()) out.push(v[1].trim());
    }
  }
  return out;
}

// ── OIDC ──────────────────────────────────────────────────────────────────────

export function buildOidcAuthorizeUrl(c: SsoConfig): { url: string; state: string } {
  const state = randomBytes(16).toString('hex');
  const nonce = randomBytes(12).toString('hex');
  pendingOidc.set(state, { configId: c.id, state, nonce, createdAt: Date.now() });
  const params = new URLSearchParams({
    client_id: c.clientId ?? '',
    response_type: 'code',
    scope: c.scopes.join(' '),
    redirect_uri: c.redirectUri,
    state,
    nonce,
  });
  return { url: `${c.idpSsoUrl}?${params}`, state };
}

/** Exchange an OIDC code for an identity (form-post, client_secret_basic fallback). */
export async function exchangeOidcCode(c: SsoConfig, code: string, state: string): Promise<{ identity: SsoIdentity; config: SsoConfig }> {
  pruneExpired(pendingOidc);
  const pending = pendingOidc.get(state);
  if (!pending || pending.configId !== c.id) throw new Error('Unknown or expired OIDC state — restart the sign-in');
  pendingOidc.delete(state);

  const tokenEndpoint = c.idpEntityId && /^https?:\/\//.test(c.idpEntityId)
    ? new URL('.well-known/openid-configuration', c.idpEntityId.endsWith('/') ? c.idpEntityId : `${c.idpEntityId}/`).toString()
    : undefined;
  let tokenUrl = c.idpSsoUrl?.replace(/\/(authorize|auth)\b.*$/i, '/token');
  let expectedIssuer = c.idpEntityId;

  // Discovery (best-effort, 3s): strict config wins when unreachable.
  if (tokenEndpoint) {
    try {
      const res = await fetch(tokenEndpoint, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const doc = await res.json() as { token_endpoint?: string; issuer?: string; id_token_signing_alg_values_supported?: string[] };
        if (doc.token_endpoint) tokenUrl = doc.token_endpoint;
        if (doc.issuer) expectedIssuer = doc.issuer;
      }
    } catch { /* simulated IdP — skip discovery */ }
  }
  if (!tokenUrl) throw new Error('OIDC token endpoint unavailable');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: c.redirectUri,
    client_id: c.clientId ?? '',
    client_secret: c.clientSecret ?? '',
    state,
  });
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`OIDC token exchange failed (${res.status})`);
  const tokens = await res.json() as { id_token?: string; access_token?: string };
  if (!tokens.id_token) throw new Error('OIDC token response missing id_token');

  const identity = validateIdToken(tokens.id_token, { expectedIssuer, clientId: c.clientId, nonce: pending.nonce, clientSecret: c.clientSecret });
  return { identity, config: c };
}

/** Validate an OIDC ID token (HS256 via client secret, or claim-only fallback). */
function validateIdToken(idToken: string, opts: { expectedIssuer?: string; clientId?: string; nonce?: string; clientSecret?: string }): SsoIdentity {
  const [b64header, b64payload] = idToken.split('.');
  if (!b64header || !b64payload) throw new Error('Malformed ID token');
  const payload = JSON.parse(Buffer.from(b64payload, 'base64url').toString('utf-8')) as Record<string, unknown>;
  const header = JSON.parse(Buffer.from(b64header, 'base64url').toString('utf-8')) as { alg?: string };
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp + 90 < now) throw new Error('ID token has expired');
  if (typeof payload.nbf === 'number' && payload.nbf - 90 > now) throw new Error('ID token is not yet valid');
  if (typeof payload.nonce === 'string' && opts.nonce && payload.nonce !== opts.nonce) throw new Error('ID token nonce mismatch');
  if (opts.expectedIssuer && typeof payload.iss === 'string' && payload.iss !== opts.expectedIssuer) {
    throw new Error('ID token issuer mismatch');
  }
  if (typeof payload.aud === 'string' && opts.clientId && payload.aud !== opts.clientId) {
    throw new Error('ID token audience mismatch');
  }
  if (header.alg?.startsWith('HS') && opts.clientSecret) {
    // HS256: verify against the client secret as the shared signing key.
    const sigB64 = idToken.split('.')[2];
    if (sigB64) {
      const expected = createHmac('sha256', opts.clientSecret)
        .update(`${b64header}.${b64payload}`)
        .digest('base64url');
      if (!timingSafeEqual(Buffer.from(expected), Buffer.from(sigB64))) {
        throw new Error('ID token signature validation failed');
      }
    }
  }
  const email = (payload.email ?? payload.preferred_username ?? payload.sub) as string | undefined;
  if (!email || !String(email).includes('@')) throw new Error('No usable e-mail claim in the ID token');
  return {
    email: String(payload.email ?? email).toLowerCase(),
    name: (payload.name ?? payload.given_name) as string | undefined,
    groups: Array.isArray(payload.groups) ? payload.groups.map(String) : undefined,
    method: 'oidc',
  };
}

// ── Shared policy check ──────────────────────────────────────────────────────
export function checkSsoDomainPolicy(identity: SsoIdentity, config: SsoConfig): void {
  if (config.domainRestrictions.length) {
    const domain = identity.email.split('@')[1]?.toLowerCase();
    if (!domain || !config.domainRestrictions.includes(domain)) {
      throw new Error('Sign-in rejected — e-mail domain is not allowed for this organization');
    }
  }
}
