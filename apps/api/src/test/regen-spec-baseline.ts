// Regenerates the spec-contract baseline: records every live API route not
// documented in the OpenAPI spec as the reviewed backlog.
//
// Usage (from apps/api):
//   npx tsx src/test/regen-spec-baseline.ts
// Then ALWAYS review the diff before committing:
//   git diff src/test/spec-contract-baseline.json
//
// A route LEAVING the baseline (now documented) is always good. A route
// ENTERING the baseline means a new route shipped undocumented — the commit
// message must say why.

process.env.NODE_ENV = 'test';

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractRoutes, normalizePath, specMethodIndex, allowlisted } from './helpers.js';

const { app } = await import('../index.js');

const live = extractRoutes(app);
const spec = specMethodIndex();

const entries: Record<string, string> = {};
for (const hit of live) {
  if (!hit.path.startsWith('/api') && !hit.path.startsWith('/v1')) continue;
  const key = `${hit.method} ${normalizePath(hit.path)}`;
  if (spec.has(key)) continue;
  if (allowlisted(hit.method, hit.path)) continue;
  entries[key] = 'documented? no — ratcheted at adoption (add reason when fixing)';
}

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'spec-contract-baseline.json');
const out = {
  note: 'Spec-contract ratchet baseline. Entries here are ALLOWED to stay undocumented; anything not listed AND not allowlisted fails CI. Shrink freely; grow only with a commit-message reason.',
  reviewed: new Date().toISOString().slice(0, 10),
  undocumented: Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))),
};
writeFileSync(FILE, JSON.stringify(out, null, 2) + '\n');
console.log(`Baseline written: ${Object.keys(entries).length} undocumented routes recorded.`);
