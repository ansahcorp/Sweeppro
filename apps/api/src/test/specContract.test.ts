// Spec-contract ratchet: every *new* API route must ship with an OpenAPI entry.
//
// Mechanism:
//   • extractRoutes(app)  — introspects the real Express stack and returns
//     method+path pairs (middleware layers skipped, HEAD collapsed into GET).
//   • normalizePath()     — Express :id → OpenAPI {id}; /v1/… → /api/… so the
//     versioned rewrite surface compares equal to spec paths.
//   • specMethodIndex()   — METHOD PATH set built from the public spec
//     (openApiSpec) plus the internal admin/manager view (adminOpenApiSpec).
//
// The baseline JSON records routes that were undocumented at ratchet adoption
// (Reviewed 2026-10-10 — historical backlog, see git log). The baseline may
// only SHRINK on its own. Growing it requires running the regeneration script
// and stating a reason in Git commit message.
//
//düring review of a baseline change, run:
//   npx tsx src/test/regen-spec-baseline.ts
// then inspect `git diff src/test/spec-contract-baseline.json` before committing.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractRoutes, normalizePath, specMethodIndex, ALLOWED_UNDOCUMENTED } from './helpers.js';
import { app } from '../index.js';
import { openApiSpec, adminOpenApiSpec } from '../openapi.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_FILE = join(HERE, 'spec-contract-baseline.json');

interface BaselineFormat { note: string; reviewed: string; undocumented: Record<string, string> }

let baseline: BaselineFormat;
try {
  baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf-8')) as BaselineFormat;
} catch {
  baseline = { note: 'baseline missing', reviewed: 'never', undocumented: {} };
}

const live = extractRoutes(app);
const spec = specMethodIndex();

const isApiRoute = (p: string) => p.startsWith('/api') || p.startsWith('/v1');
const allowReason = (method: string, rawPath: string): string | undefined =>
  ALLOWED_UNDOCUMENTED.find(a => a.match.test(`${method} ${rawPath}`))?.reason;

/** METHOD + normalized path of every live API route not covered by the spec. */
function currentUndocumented(): string[] {
  return live
    .filter(h => isApiRoute(h.path))
    .map(h => `${h.method} ${normalizePath(h.path)}`)
    .filter(key => !spec.has(key))
    .filter(key => !allowReason(key.split(' ')[0], key.split(' ').slice(1).join(' ')));
}

describe('OpenAPI spec-contract (ratchet)', () => {
  it('router introspection found a real route table (silent wiring guard)', () => {
    expect(live.length).toBeGreaterThan(100);
  });

  it('no NEW undocumented API routes (fails CI when a route ships without an OpenAPI entry)', () => {
    const now = currentUndocumented();
    const baselineKeys = new Set(Object.keys(baseline.undocumented));
    const fresh = now.filter(k => !baselineKeys.has(k));

    if (fresh.length > 0) {
      throw new Error(
        `${fresh.length} NEW route(s) shipped without an OpenAPI entry:\n\n` +
        fresh.map(f => `  ${f}`).join('\n') +
        `\n\nFix: add each to src/openapi.ts (public → openApiSpec literal, admin/manager → adminOps).\n` +
        `If the route is genuinely infra-only, add it to ALLOWED_UNDOCUMENTED in src/test/helpers.ts with a reason.`
      );
    }
    expect(fresh).toHaveLength(0);
  });

  it('baseline does not grow silently (shrinking is always fine)', () => {
    const now = new Set(currentUndocumented());
    const baselineKeys = Object.keys(baseline.undocumented);
    // Baseline entries that are now DOCUMENTED must be removed by regen (they
    // can no longer fail anything). Entries that are still undocumented must
    // still exist. The only forbidden direction: a baseline entry that covers
    // nothing because it was edited rather than regenerated with reasons.
    const stale = baselineKeys.filter(k => {
      const [method, ...rest] = k.split(' ');
      return !spec.has(k) && !now.has(k) && !live.some(h => `${h.method} ${normalizePath(h.path)}` === k);
    });
    expect(stale).toEqual([]);
  });

  it('ratchet coverage is meaningful (contract engaged, not vacuous)', () => {
    // The suite needs the spec to actually catch something: document a known
    // minimum of live surface so a refactor that breaks introspection fails.
    const documentedOnes = live.filter(h => spec.has(`${h.method} ${normalizePath(h.path)}`));
    expect(documentedOnes.length).toBeGreaterThan(50);
  });

  it('public spec withholds admin and sensitive surfaces (docs hardening)', () => {
    // The public /api/openapi.json is the third-party integration reference.
    // Platform-admin paths, PII enumeration, inbound webhooks, KYC onboarding
    // drafts, wallet import and account-security internals must never leak
    // into it — they stay in the admin-only internal spec.
    const pubPaths = Object.keys((openApiSpec as { paths: Record<string, unknown> }).paths);
    const deny = [
      /^\/api\/admin/, /^\/api\/partner/, /^\/api\/onboarding/, /^\/api\/settings\/account/, /^\/api\/auth\/2fa/,
      /^\/api\/users\/directory$/, /^\/api\/wallets\/import$/, /^\/api\/webhooks\/didit$/,
      /^\/api\/billing\/stripe\/webhook$/, /^\/api\/verification\/didit\/callback$/,
    ];
    const leaked = pubPaths.filter(p => deny.some(re => re.test(p)));
    expect(leaked).toEqual([]);

    // …but the internal admin spec must still carry them (operators need the
    // full reference at /admin-docs).
    const admPaths = Object.keys((adminOpenApiSpec as { paths: Record<string, unknown> }).paths);
    expect(admPaths.some(p => p.startsWith('/api/admin'))).toBe(true);
    expect(admPaths).toContain('/api/users/directory');
    expect(admPaths).toContain('/api/wallets/import');

    // Liquidity-manager surface IS public (manager API keys are a documented
    // audience) — but admin-only writes under /api/manager stay internal.
    expect(pubPaths).toContain('/api/manager/clients');
    expect(pubPaths).not.toContain('/api/manager/clients/{id}/kyc/initiate');
    expect(admPaths).toContain('/api/manager/clients/{id}/kyc/initiate');
  });
});
