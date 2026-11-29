// Vitest globalSetup — records the suite start time, then returns the
// teardown that globalTeardown.ts performs (Vitest 5 has no separate
// globalTeardown hook: a globalSetup module's returned function IS the
// teardown).
//
// Why this exists: tests share the dev MySQL, so money-moving suites leave
// sweeps, wallet transactions and approval requests behind on every run —
// the fixture-rot pattern fixture-guard.ts documents for wallet balances.

import { writeFileSync } from 'node:fs';
import teardown, { SUITE_MARKER } from './global-teardown.js';

export default function setup(): () => Promise<void> {
  try {
    writeFileSync(SUITE_MARKER, JSON.stringify({ start: Date.now(), pid: process.pid }));
  } catch { /* marker is best-effort — teardown no-ops without it */ }
  return teardown;
}
