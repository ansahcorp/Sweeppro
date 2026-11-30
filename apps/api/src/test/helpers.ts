// Shared machinery for the OpenAPI spec-contract ratchet test.
// specContract.test.ts asserts with these; regen-spec-baseline.ts generates the
// baseline with the same functions — one source of truth for "documented".

import type { Express } from 'express';
import { openApiSpec, adminOpenApiSpec } from '../openapi.js';

export interface RouteHit { method: string; path: string }

/** Pull (METHOD, path) pairs out of the real Express stack. */
export function extractRoutes(server: Express): RouteHit[] {
  const out = new Map<string, RouteHit>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stack = (server as any)._router?.stack ?? (server as any).router?.stack ?? [];
  for (const layer of stack) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const route = (layer as any).route;
    if (!route?.path || !route?.methods) continue; // middleware — not a contract route
    for (const [method, on] of Object.entries(route.methods)) {
      if (!on || method === '_all' || method === 'head') continue; // HEAD mirrors GET
      const path = route.path as string;
      // Express stores string paths AND RegExp catch-alls (SPA fallback etc.).
      // A RegExp is not a describable contract route — skip rather than crash
      // introspection with 'path.startsWith is not a function'.
      if (typeof path !== 'string') continue;
      const key = `${method.toUpperCase()} ${path}`;
      if (!out.has(key)) out.set(key, { method: method.toUpperCase(), path });
    }
  }
  return [...out.values()];
}

/** Express route → OpenAPI path template (:id → {id}, /v1/… → /api/…). */
export function normalizePath(expressPath: string): string {
  let p = expressPath;
  if (p.startsWith('/v1/')) p = `/api/${p.slice(4)}`;
  if (p === '/v1') p = '/api';
  return p.replace(/:([A-Za-z0-9_]+)(\([^)]*\))?[?+*]*/g, (_m, name) => `{${name}}`);
}

/** METHOD+PATH set across public + internal spec views. */
export function specMethodIndex(): Set<string> {
  const set = new Set<string>();
  for (const specView of [openApiSpec, adminOpenApiSpec]) {
    for (const [path, ops] of Object.entries(specView.paths as Record<string, Record<string, unknown>>)) {
      for (const method of Object.keys(ops)) {
        if (['parameters', 'summary', 'description', 'servers'].includes(method)) continue;
        set.add(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return set;
}

/** Routes that are deliberately NOT in a developer-facing reference. */
export const ALLOWED_UNDOCUMENTED: { match: RegExp; reason: string }[] = [
  { match: /^GET \/api\/openapi\.json$/, reason: 'the spec document itself' },
  { match: /^GET \/api\/admin\/openapi\.json$/, reason: 'internal spec document' },
  { match: /^GET \/docs$/, reason: 'Scalar UI page (HTML, not an API resource)' },
  { match: /^(GET|POST|PUT|DELETE|PATCH) \/v1($|\/)/, reason: 'versioned rewrite of an /api route (normalized and checked as /api/…)' },
  // Platform system settings — branding, app configuration, feature flags and
  // provider test-connection probes are managed through the admin UI
  // (Admin → Global Settings / Integrations), deliberately not API surface.
  { match: /^(GET|PATCH) \/api\/admin\/global-settings$/, reason: 'platform system settings — admin-UI managed, intentionally undocumented' },
  { match: /^POST \/api\/admin\/global-settings\/test\/(email|sms)$/, reason: 'settings test-connection probes — admin-UI managed, intentionally undocumented' },
  { match: /^(GET|PATCH) \/api\/admin\/config$/, reason: 'system configuration + feature flags — admin-UI managed, intentionally undocumented' },
  { match: /^PATCH \/api\/admin\/config\/flags\/\{id\}$/, reason: 'feature-flag toggle — admin-UI managed, intentionally undocumented' },
  { match: /^(GET|PATCH) \/api\/admin\/settings$/, reason: 'platform sweep/maintenance settings — admin-UI managed, intentionally undocumented' },
  { match: /^(PUT|DELETE) \/api\/admin\/integrations\/\{provider\}\/config$/, reason: 'provider credential storage — admin-UI managed, intentionally undocumented' },
  { match: /^POST \/api\/admin\/integrations\/\{provider\}\/test$/, reason: 'provider connectivity probe — admin-UI managed, intentionally undocumented' },
];

export function allowlisted(method: string, path: string): string | undefined {
  return ALLOWED_UNDOCUMENTED.find(a => a.match.test(`${method} ${path}`))?.reason;
}
