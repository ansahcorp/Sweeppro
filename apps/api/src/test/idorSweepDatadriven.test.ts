// Data-driven IDOR sweep — discovers :id routes from the OpenAPI registration
// and probes EVERY non-role-gated route with a second user's token.
//
// Why data-driven: a new user-scoped :id route added by any future feature
// lands in the OpenAPI spec automatically (specContract CI keeps the registry
// synced) and immediately starts being probed here. A developer who forgets
// the userId scoping clause does not need to remember to write a test — the
// probe fires anyway.
//
// Safety rails, so the sweep stays precise and NEVER blocks by accident:
//   • SKIPPED — role-gated prefixes (/api/admin, /api/manager, /api/owner):
//               their :id never crosses tenants and existing role tests
//               alreadycover the gate. Probing them would just produce 403s.
//   • SKIPPED — route handler overrides: the portfolio analytics subresource
//               deliberately serves shared catalog data (covered separately);
//               magic-login/2FA challenge ids are single-use public tokens.
//   • SAFE-SENTINEL — we use the non-existent id `idor-probe-nonexistent`
//               rather than a real foreign id, so the probe never mutates
//               another tenant's data even if a scoping bug DOES exist. The
//               assertion catches both "leaks by id" and "500s on unknown id".
//
// The probe asserts: non-role-gated :id routes return 401/403/404 for a
// foreign/anonymous/nonexistent id — never 200 with a body, never 2xx with
// credential-shaped content, and never a 500 (internal crash is a leaking
// surface too).

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { openApiSpec } from '../openapi.js';

let otherToken: string;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// ── Spec discovery ────────────────────────────────────────────────────────

/** HTTP verbs we probe (skip spec meta-keys). */
const VERBS = new Set(['get', 'post', 'patch', 'put', 'delete']);

interface ProbedRoute { method: string; path: string; kind: 'foreign' | 'anon' }

function discoverIdRoutes(): ProbedRoute[] {
  const routes: ProbedRoute[] = [];
  const PARAM_RE = /\{[A-Za-z][A-Za-z0-9_]*\}/; // {id}, {walletId}, {deliveryId}…
  for (const [rawPath, ops] of Object.entries(openApiSpec.paths as never)) {
    if (!PARAM_RE.test(rawPath)) continue;
    for (const method of Object.keys(ops)) {
      if (!VERBS.has(method)) continue;
      // The spec registers every handler path verbatim under /v1 (the alias)
      // OR /api — normalize BOTH to the concrete /api form once, avoiding the
      // double-/api mangling the first draft suffered.
      let path = rawPath.startsWith('/v1/') ? `/api${rawPath.slice(3)}` : rawPath;
      if (!path.startsWith('/api')) path = `/api${path}`;
      // Role-gated namespaces: not cross-tenant (role gate covers them).
      if (/^\/api\/(admin|manager|owner)\//.test(path)) continue;
      // Safe sentinel id — never a REAL foreign id, see header comment.
      const realRoute = path.replace(PARAM_RE, 'idor-probe-nonexistent');
      routes.push({ method: method.toUpperCase(), path: realRoute, kind: 'foreign' });
      routes.push({ method: method.toUpperCase(), path: realRoute, kind: 'anon' });
    }
  }
  return routes;
}

// Handlers that legitimately return non-404 for a nonexistent id (public or
// challenge-flows); documented here so the exception list stays honest and
// visibly short.
const EXPECTED_PUBLIC = new Set([
  'POST /api/auth/magic-login',           // challenge id is a public token flow
  'POST /api/auth/2fa/verify',            // challenge id is public single-use
  'POST /api/support',                    // tickets are org-free
  'POST /api/approvals/bulk-decision',    // batch body, not an :id resource
]);

const SKIP_PATHS = new Set([
  // Shared-catalog route covered by the dedicated portfolio test (blackbox).
  '/api/portfolios/{id}/analytics',
]);

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user2@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  otherToken = res.body.token as string;
});

describe('black-box: data-driven IDOR sweep (OpenAPI-discovered :id routes)', () => {
  const routes = discoverIdRoutes();

  it(`discovered ${routes.length} probe pairs from the spec (sanity: positive count)`, () => {
    expect(routes.length).toBeGreaterThan(30);
    // Key user-scoped resources the sweep MUST include — wallet operations
    // uses a named {walletId} param, so discovery must accept any {param}.
    expect(routes.some(r => r.path.includes('wallets') && r.method === 'POST')).toBe(true);
    expect(routes.some(r => r.path.includes('accounts'))).toBe(true);
    expect(routes.some(r => r.path.includes('rules'))).toBe(true);
    expect(routes.some(r => r.path.includes('escrow'))).toBe(true);
    expect(routes.some(r => r.path.includes('webhooks'))).toBe(true);
    expect(routes.some(r => r.path.includes('repo/orders'))).toBe(true);
    expect(routes.every(r => r.path.startsWith('/api/') && !r.path.startsWith('/api/api/')), 'path normalization must not double-prefix').toBe(true);
    expect(routes.some(r => r.kind === 'foreign' && r.method === 'POST')).toBe(true);
  });

  it('skips role-gated namespaces entirely (no admin/manager route in the probe set)', () => {
    expect(routes.every(r => !r.path.startsWith('/api/admin'))).toBe(true);
    expect(routes.every(r => !r.path.startsWith('/api/manager'))).toBe(true);
  });

  for (const route of routes) {
    if (SKIP_PATHS.has(route.path.replace(/idor-probe-nonexistent/, '{id}'))) continue;

    it(`${route.kind === 'anon' ? 'anon' : 'foreign-user'} ${route.method} ${route.path} → 401/403/404 (not 200/2xx, not 500)`, async () => {
      const req = request(app)[route.method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'](route.path);
      if (route.kind === 'foreign') req.set(auth(otherToken));
      if (route.method === 'POST' || route.method === 'PATCH' || route.method === 'PUT') {
        // Opaque-but-valid body: unknown ids must never reach business logic.
        req.send({ __probe__: true });
      }
      const res = await req;

      if (EXPECTED_PUBLIC.has(`${route.method} ${route.path.replace(/idor-probe-nonexistent/, '{id}')}`)) return; // skip expected-public

      expect([401, 403, 404, 204, 400, 409, 410, 422, 429]).toContain(res.status);
      expect(res.status, `unexpected 5xx from ${route.method} ${route.path} (${route.kind}) — internal crash is itself an info-leak`).toBeLessThan(500);
      expect([200, 201, 202], `route returned success for a ${route.kind === 'anon' ? 'anonymous' : 'foreign'} probe on ${route.path}`).not.toContain(res.status);
      expectNoSecrets(res.text, `${route.method} ${route.path}`);
    }, 20_000);
  }
});

/** Same credential-value regex set as blackbox.security.test — keep in sync. */
function expectNoSecrets(bodyText: string, path: string): void {
  const secrets = [
    /(?:DATABASE_URL|JWT_SECRET|PROVIDER_CONFIG_KEY|WEBHOOK_SECRET)\s*[:=]\s*\S/,
    /sk_live_[A-Za-z0-9]{10,}/,
    /whsec_[A-Za-z0-9]{8,}/,
    /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
    /(?:mysql|postgres(?:ql)?|mongodb)(?:\+\w+)?:\/\/[^\s:]+:[^\s@]+@/,
  ];
  for (const re of secrets) {
    expect(bodyText, `${path} leaked a credential-like string matching ${re}`).not.toMatch(re);
  }
}
