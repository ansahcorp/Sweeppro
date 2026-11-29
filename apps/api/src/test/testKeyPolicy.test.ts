// Test-key (sk_test_) mutation policy: sandbox credentials may read everything
// but mutate only the allowlisted non-money surface — fail closed. The
// route-table test introspects the live Express router so a new endpoint can
// never ship unclassified: it must land in the safe allowlist, the money
// denylist (manager keys), or the explicit own-auth protocol set.

import { describe, it, expect } from 'vitest';
import { app } from '../index.js';
import { isTestKeyAllowedMutation, isTestKeyNeverMutation, isMoneyMovementRequest } from '../testKeyPolicy.js';

describe('isTestKeyAllowedMutation', () => {
  it('always allows reads', () => {
    expect(isTestKeyAllowedMutation('GET', '/api/sweeps/manual')).toBe(true);
    expect(isTestKeyAllowedMutation('HEAD', '/api/wallets/w1/operations')).toBe(true);
  });

  it('allows non-money config mutations', () => {
    for (const [m, p] of [
      ['POST', '/api/rules'],
      ['PATCH', '/api/rules/r1'],
      ['POST', '/api/accounts/link'],
      ['POST', '/api/accounts/ba1/sync'],
      ['POST', '/api/portfolios'],
      ['POST', '/api/alert-rules'],
      ['POST', '/api/goals'],
      ['POST', '/api/beneficiaries'],
      ['POST', '/api/webhooks'],
      ['POST', '/api/webhooks/wh1/ping'],
      ['POST', '/api/sandbox-keys'],
      ['POST', '/api/chat'],
      ['POST', '/api/chat/threads'],
      ['POST', '/api/mystocks/connect'],
      ['POST', '/api/mystocks/sync/ba1'],
      ['POST', '/api/bny/account-validation'],
      ['POST', '/api/plaid/exchange-token'],
      ['PATCH', '/api/settings/account'],
      ['POST', '/api/auth/2fa/enroll'],
      ['POST', '/api/onboarding/draft'],
      ['POST', '/api/team'],
      ['POST', '/api/notifications/n1/read'],
      ['POST', '/api/ai/scenario'],
    ] as const) {
      expect(isTestKeyAllowedMutation(m, p), `${m} ${p}`).toBe(true);
    }
  });

  it('allows role-gated admin and manager surfaces (requireRole still applies)', () => {
    expect(isTestKeyAllowedMutation('POST', '/api/admin/users/u1/reset-password')).toBe(true);
    expect(isTestKeyAllowedMutation('PATCH', '/api/manager/pools/p1/capacity')).toBe(true);
    expect(isTestKeyAllowedMutation('POST', '/api/manager/pools/rebalance')).toBe(true);
  });

  it('blocks every money-moving mutation', () => {
    for (const [m, p] of [
      ['POST', '/api/sweeps/manual'],
      ['POST', '/api/sweeps/sw1/cancel'],
      ['POST', '/api/sweeps/sw1/retry'],
      ['POST', '/api/wallets/w1/operations'],
      ['POST', '/api/wallets/import'],
      ['POST', '/api/bny/transfers'],
      ['POST', '/api/bny/transfers/bny-wire-1/cancel'],
      ['POST', '/api/bny/fx/quote'],
      ['POST', '/api/mystocks/deposit'],
      ['POST', '/api/mystocks/withdraw'],
      ['POST', '/api/mystocks/fund/subscribe'],
      ['POST', '/api/repo/orders'],
      ['POST', '/api/repo/orders/ro1/cancel'],
      ['PATCH', '/api/repo/trades/rt1/rollover'],
      ['POST', '/api/escrow/holds'],
      ['POST', '/api/escrow/holds/eh1/release'],
      ['DELETE', '/api/escrow/holds/eh1'],
      ['POST', '/api/billing/plan'],
      ['POST', '/api/billing/checkout'],
      ['POST', '/api/bank-statements'],
    ] as const) {
      expect(isTestKeyAllowedMutation(m, p), `${m} ${p}`).toBe(false);
      expect(isMoneyMovementRequest(m, p), `${m} ${p}`).toBe(true);
    }
  });

  it('blocks the whole approvals workflow — execute moves money, create spams it', () => {
    for (const [m, p] of [
      ['POST', '/api/approvals'],
      ['POST', '/api/approvals/ap1/decision'],
      ['POST', '/api/approvals/bulk-decision'],
      ['POST', '/api/approvals/ap1/execute'],
      ['PATCH', '/api/approvals/settings'],
      ['PUT', '/api/approvals/policy/delegates'],
    ] as const) {
      expect(isTestKeyAllowedMutation(m, p), `${m} ${p}`).toBe(false);
      expect(isMoneyMovementRequest(m, p), `${m} ${p}`).toBe(true);
    }
  });

  it('blocks credential-provisioning endpoints — a test key must never mint stronger keys', () => {
    for (const [m, p] of [
      ['POST', '/api/apikeys'],
      ['POST', '/api/apikeys/k1'],
      ['DELETE', '/api/apikeys/k1'],
      ['POST', '/api/oauth/clients'],
      ['PATCH', '/api/oauth/clients/oc1'],
      ['DELETE', '/api/oauth/clients/oc1'],
    ] as const) {
      expect(isTestKeyAllowedMutation(m, p), `${m} ${p}`).toBe(false);
    }
  });

  it('blocks protocol endpoints that carry their own auth', () => {
    for (const [m, p] of [
      ['POST', '/oauth/token'],
      ['POST', '/oauth/authorize'],
      ['POST', '/scim/v2/Users'],
      ['DELETE', '/scim/v2/Users/u1'],
      ['POST', '/sso/acs/org1'],
      ['POST', '/mcp'],
      ['DELETE', '/mcp'],
    ] as const) {
      expect(isTestKeyAllowedMutation(m, p), `${m} ${p}`).toBe(false);
    }
  });
});

describe('isMoneyMovementRequest (manager-key denylist)', () => {
  it('covers the full money surface including approvals execute and statement rebase', () => {
    expect(isMoneyMovementRequest('POST', '/api/approvals/ap1/execute')).toBe(true);
    expect(isMoneyMovementRequest('POST', '/api/approvals')).toBe(true);
    expect(isMoneyMovementRequest('POST', '/api/bank-statements')).toBe(true);
    expect(isMoneyMovementRequest('POST', '/api/wallets/import')).toBe(true);
    expect(isMoneyMovementRequest('POST', '/api/bny/fx/quote')).toBe(true);
    expect(isMoneyMovementRequest('GET', '/api/sweeps/manual')).toBe(false);
    expect(isMoneyMovementRequest('POST', '/api/rules')).toBe(false);
  });
});

// ── Live route-table classification ─────────────────────────────────────────

interface RouteLayer { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: RouteLayer[] } }

function collectMutations(stack: RouteLayer[], out: { method: string; path: string }[] = []): { method: string; path: string }[] {
  for (const layer of stack ?? []) {
    if (layer.route) {
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on && method !== 'get' && method !== 'head') out.push({ method: method.toUpperCase(), path: layer.route.path });
      }
    } else if (layer.handle?.stack) {
      collectMutations(layer.handle.stack, out);
    }
  }
  return out;
}

describe('route-table classification', () => {
  const routes = collectMutations((app as unknown as { _router: { stack: RouteLayer[] } })._router.stack);

  it('finds the registered mutation surface', () => {
    expect(routes.length).toBeGreaterThan(80);
  });

  it('every mutating route is explicitly classified for test keys', () => {
    const unclassified = routes.filter(r =>
      !isTestKeyAllowedMutation(r.method, r.path) &&
      !isMoneyMovementRequest(r.method, r.path) &&
      !isTestKeyNeverMutation(r.method, r.path) &&
      // Protocol endpoints authenticate with their own credentials (OAuth
      // client secrets, SCIM tokens, SAML) — an sk_test_ bearer is meaningless
      // there, so "unreachable" is their correct classification.
      !/^\/(oauth|scim|sso|mcp)(\/|$)/.test(r.path),
    );
    expect(unclassified, `Unclassified mutating routes — add to testKeyPolicy.ts:\n${unclassified.map(r => `${r.method} ${r.path}`).join('\n')}`).toEqual([]);
  });

  it('no route is simultaneously safe-listed and money-denied', () => {
    const ambiguous = routes.filter(r => isTestKeyAllowedMutation(r.method, r.path) && isMoneyMovementRequest(r.method, r.path));
    expect(ambiguous.map(r => `${r.method} ${r.path}`)).toEqual([]);
  });

  it('every money-denied route is also denied for test keys', () => {
    const leaks = routes.filter(r => isMoneyMovementRequest(r.method, r.path) && isTestKeyAllowedMutation(r.method, r.path));
    expect(leaks.map(r => `${r.method} ${r.path}`)).toEqual([]);
  });
});
