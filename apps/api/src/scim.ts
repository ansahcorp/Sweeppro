// SCIM 2.0 provisioning — RFC 7644 core subset for the platform.
//
// Identity providers (Okta, Entra ID, Google, JumpCloud, …) push user and
// group changes to these endpoints using a long-lived SCIM bearer token
// (`scim_…`). Scope of this module:
//
//   • GET    /scim/v2/Users           — filterable list (userName / externalId)
//   • GET    /scim/v2/Users/:id       — lookup by id OR externalId
//   • POST   /scim/v2/Users           — CREATE (RFC 7643 User schema)
//   • PUT    /scim/v2/Users/:id       — full replace
//   • PATCH  /scim/v2/Users/:id       — RFC 7644 `Operations` (often just active)
//   • DELETE /scim/v2/Users/:id       — deprovision (status → suspended)
//
// Provisioning model: SCIM-created users carry SCIM `externalId` and are
// stored with `status: 'active'`, `organization` = the connection's org, and
// NO password (SAML/OIDC SSO or a magic link is their credential path).
// Deprovision marks the account `suspended` — matching SCIM semantics — which
// the login route already rejects with 403.
//
// Token model: one token per SCIM connection, stored hashed. Regenerate
// destroys the previous value (shown once, like OAuth client secrets).

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { User } from '@sweeppro/shared';
import { db } from './store.js';
import { mirrorUserUpsert, mirrorUserPatch } from './dataLayer.js';

// Audit hook — set at wire-up time (avoids a circular import with index.ts).
let auditFn: (actorId: string, action: string, entity: string, entityId: string) => void = () => {};
export function wireScimAudit(fn: typeof auditFn) { auditFn = fn; }
function audit(actorId: string, action: string, entity: string, entityId: string) { auditFn(actorId, action, entity, entityId); }


export interface ScimConnection {
  id: string;                       // scim_<orgkey>
  organization: string;
  enabled: boolean;
  tokenHash: string;                // sha256 of the raw bearer token
  tokenHint: string;                // last-4 hint for the admin UI
  createdAt: string;
  lastSyncAt?: string;
  provisionedCount: number;
  deprovisionedCount: number;
}

export const scimConnections: ScimConnection[] = [];

function scimSha(token: string): string { return createHash('sha256').update(token).digest('hex'); }

function orgKey(organization: string): string {
  return organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'org';
}

function orgMatchesPattern(org: string, filter: string): boolean {
  const m = filter.match(/(\w+)\s+eq\s+"([^"]+)"/i);
  if (!m) return true;
  const [, field, value] = m;
  if (field.toLowerCase() === 'username') return org === value.toLowerCase();
  if (field.toLowerCase() === 'externalid') return org === value.toLowerCase();
  return true;
}

export interface ScimUpsert {
  organization: string;
  token?: string;                 // explicit token (rotation / import)
  enabled?: boolean;
}

/** Create a SCIM connection for an org, or rotate its token. */
export function upsertScimConnection(input: ScimUpsert, actorId: string): { connection: ScimConnection; token?: string } {
  const org = input.organization;
  const existing = scimConnections.find(c => c.organization === org);
  const token = input.token ?? `scim_${randomBytes(24).toString('base64url')}`;
  const connection: ScimConnection = existing ?? {
    id: `scim_${orgKey(org)}`,
    organization: org,
    enabled: input.enabled ?? true,
    tokenHash: '',
    tokenHint: '',
    createdAt: new Date().toISOString(),
    provisionedCount: 0,
    deprovisionedCount: 0,
  };
  connection.enabled = input.enabled ?? connection.enabled;
  connection.tokenHash = scimSha(token);
  connection.tokenHint = token.slice(-4);
  if (!existing) scimConnections.push(connection);
  audit(actorId, 'scim.connection.' + (input.token ? 'rotated' : 'created'), 'scim_connection', connection.id);
  return { connection, token };
}

export function scimView(c: ScimConnection) {
  return { ...c, tokenHash: undefined, tokenHint: `••••${c.tokenHint}` };
}

/** Bearer-token auth for SCIM routes — timing-safe compare against a connection. */
export function authenticateScim(authorization: string | undefined): ScimConnection | undefined {
  if (!authorization?.startsWith('Bearer ')) return undefined;
  const raw = authorization.slice(7).trim();
  const candidate = scimSha(raw);
  const conn = scimConnections.find(c => c.tokenHash.length === candidate.length && timingSafeEqual(Buffer.from(c.tokenHash), Buffer.from(candidate)));
  if (conn && conn.enabled) return conn;
  return undefined;
}

// ── RFC 7644 wire types ───────────────────────────────────────────────────────

export interface ScimUserResource {
  schemas: string[];
  id: string;
  userName: string;
  name?: { givenName?: string; familyName?: string; formatted?: string };
  displayName?: string;
  emails: { value: string; primary: boolean }[];
  active: boolean;
  externalId?: string;
  meta: { resourceType: 'User'; created: string; lastModified: string; location: string };
}

type ScimError = { status: string; detail: string };

function fullName(u: User): string {
  return u.name || u.email;
}

function userToScim(u: User, baseUrl: string): ScimUserResource {
  const [given = '', ...rest] = fullName(u).split(' ');
  return {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id: u.id,
    userName: u.email,
    name: { givenName: given || u.email, familyName: rest.join(' ') || undefined, formatted: fullName(u) },
    displayName: fullName(u),
    emails: [{ value: u.email, primary: true }],
    active: u.status === 'active',
    externalId: undefined,
    meta: { resourceType: 'User', created: u.createdAt, lastModified: u.createdAt, location: `${baseUrl}/scim/v2/Users/${u.id}` },
  };
}

export function scimError(status: number, detail: string): { status: number; body: ScimError } {
  return { status, body: { status: String(status), detail } };
}

// ── Provision / update / list / deprovision ──────────────────────────────────

function localParts(name: string): { first: string; last?: string } {
  const parts = name.trim().split(/\s+/);
  return { first: parts[0] ?? name, last: parts.length > 1 ? parts.slice(1).join(' ') : undefined };
}

/** Parse a SCIM POST/PUT body into platform fields. Throws on schema errors. */
export function parseScimUserBody(body: Record<string, unknown>): {
  userName: string; name: string; active: boolean; externalId?: string;
} {
  const emails = Array.isArray(body.emails) ? body.emails as { value?: string; primary?: boolean }[] : [];
  const emailRaw = body.userName ?? emails.find(e => e.primary)?.value ?? emails[0]?.value;
  const userName = String(emailRaw ?? '').toLowerCase().trim();
  if (!userName || !userName.includes('@')) throw new Error('A valid userName (or primary email) is required');
  const displayName = String(body.displayName ?? '') || String((body.name as { formatted?: string } | undefined)?.formatted ?? '') || userName;
  const { first, last } = localParts(String((body.name as { givenName?: string } | undefined)?.givenName ?? displayName));
  const name = last ? `${first} ${last}` : displayName;
  const active = body.active === undefined ? true : !!body.active;
  const externalId = body.externalId ? String(body.externalId).slice(0, 255) : undefined;
  return { userName, name: name.slice(0, 120), active, externalId };
}

const SCIM_BASE = '/scim/v2/Users';

export function makeScimUser(
  conn: ScimConnection,
  parsed: { userName: string; name: string; active: boolean; externalId?: string },
  baseUrl: string,
): User {
  const now = new Date().toISOString();
  const u: User = {
    id: `scim${randomBytes(8).toString('hex')}`,
    name: parsed.name,
    email: parsed.userName,
    role: 'user',
    organization: conn.organization,
    createdAt: now,
    status: parsed.active ? 'active' : 'suspended',
  };
  mirrorUserUpsert(u);
  // No password — SSO users must sign in via SAML/OIDC or a magic link.
  if (parsed.externalId) {
    mirrorUserPatch(u.id, { externalId: parsed.externalId } as Record<string, unknown>);
  }
  conn.provisionedCount++;
  conn.lastSyncAt = now;
  audit('scim', 'scim.user.provisioned', 'user', u.id);
  return u;
}

export function listScimUsers(conn: ScimConnection, filter: string | undefined, startIndex: number, count: number, baseUrl: string) {
  const users = db.users.filter(u => u.organization === conn.organization && orgMatchesPattern(u.email, filter?.replace(/username eq "([^"]+)"/i, (_, v) => `userName eq "${v.toLowerCase()}"`) ?? ''));
  const start = Math.max(0, startIndex - 1);
  const paged = users.slice(start, start + Math.min(count, 200));
  return {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
    totalResults: users.length,
    startIndex,
    itemsPerPage: paged.length,
    Resources: paged.map(u => userToScim(u, baseUrl)),
  };
}

export function getScimUser(conn: ScimConnection, idOrExternalId: string, baseUrl: string): { user: User; resource: ScimUserResource } | undefined {
  const u = db.users.find(x => x.organization === conn.organization && (x.id === idOrExternalId || x.email === idOrExternalId.toLowerCase()));
  if (!u) return undefined;
  return { user: u, resource: userToScim(u, baseUrl) };
}

/** Full replace (PUT). */
export function replaceScimUser(
  conn: ScimConnection, id: string, body: Record<string, unknown>, baseUrl: string,
): { status: number; body: unknown } {
  const found = db.users.find(x => x.organization === conn.organization && x.id === id);
  if (!found) return scimError(404, 'User not found');
  let parsed;
  try { parsed = parseScimUserBody(body); } catch (e) { return scimError(400, e instanceof Error ? e.message : 'Bad request'); }
  const patch: Record<string, unknown> = { name: parsed.name, status: parsed.active ? 'active' : 'suspended' };
  if (parsed.userName && parsed.userName !== found.email) return scimError(400, 'userName is immutable — DELETE + re-POST to change identity');
  mirrorUserPatch(found.id, patch);
  found.name = parsed.name;
  found.status = parsed.active ? 'active' : 'suspended';
  const now = new Date().toISOString();
  conn.lastSyncAt = now;
  audit('scim', 'scim.user.replaced', 'user', found.id);
  return { status: 200, body: userToScim(found, baseUrl) };
}

/** RFC 7644 PATCH — commonly used for deactivation (active → false). */
export function patchScimUser(
  conn: ScimConnection, id: string, body: { Operations?: { op: string; path?: string; value?: unknown }[] }, baseUrl: string,
): { status: number; body: unknown } {
  const found = db.users.find(x => x.organization === conn.organization && x.id === id);
  if (!found) return scimError(404, 'User not found');
  if (!Array.isArray(body.Operations) || body.Operations.length === 0) return scimError(400, 'Operations array required');
  const patch: Record<string, unknown> = {};
  let sawReplace = false;
  for (const op of body.Operations) {
    const verb = String(op.op ?? '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(verb)) return scimError(400, `Unsupported op "${op.op}"`);
    sawReplace = true;
    if (verb === 'remove') return scimError(400, 'Remove is not supported — use DELETE to deprovision');
    const value = op.value ?? {};
    if (op.path?.toLowerCase() === 'active' || (typeof value === 'object' && value !== null && 'active' in (value as Record<string, unknown>))) {
      const active = op.path ? !!value : !!(value as Record<string, unknown>).active;
      patch.status = active ? 'active' : 'suspended';
    } else if (op.path?.toLowerCase() === 'displayname' || op.path?.toLowerCase() === 'name.formatted') {
      patch.name = String(op.path ? value : (value as Record<string, unknown>).displayName ?? '').slice(0, 120);
    } else {
      return scimError(400, `Unsupported attribute "${op.path ?? JSON.stringify(value)}"`);
    }
  }
  if (!sawReplace) return scimError(400, 'No supported operations');
  mirrorUserPatch(found.id, patch);
  Object.assign(found, patch);
  const now = new Date().toISOString();
  conn.lastSyncAt = now;
  audit('scim', 'scim.user.patched', 'user', found.id);
  return { status: 200, body: userToScim(found, baseUrl) };
}

/** Deprovision — SCIM DELETE semantics: deactivate the account. */
export function deleteScimUser(conn: ScimConnection, id: string): { status: number; body?: unknown } {
  const found = db.users.find(x => x.organization === conn.organization && x.id === id);
  if (!found) return scimError(404, 'User not found');
  mirrorUserPatch(found.id, { status: 'suspended' });
  found.status = 'suspended';
  const now = new Date().toISOString();
  conn.deprovisionedCount++;
  conn.lastSyncAt = now;
  audit('scim', 'scim.user.deprovisioned', 'user', found.id);
  return { status: 204 };
}
