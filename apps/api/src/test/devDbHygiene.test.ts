import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../prisma.js';
import { dbHealthy } from '../kv.js';

// Dev-DB hygiene guard (P1 roadmap) — FAILS the suite when test-fixture debris
// exists in the persistent dev database, so the demo data real users see never
// silently rots again (learning from the 2026-10-15 sweep: golden*@ users and
// test-named wallet transactions had leaked into /app).
//
// Semantics: this guard processes runs CONCURRENTLY with the other suites and
// the shared dev DB. Rows created *after this run started* are transient
// fixtures of suites that clean up after themselves in afterAll (enforced at
// the source in goldenpath + dataLayer.statusAlerts since 2026-10-15), so only
// PRE-EXISTING debris blocks — deterministic, never flaky mid-batch.
//
// Remediation when this test fails: npm run cleanup:debris -w apps/api
// Add new smells in BOTH the cleanup script and this file (the structural test
// below keeps the two in sync — one of them failing flags a forgotten other).

const DEBRIS_SMELL_COUNTERPARTIES = ['Mirror Test', 'Canonical taxonomy test', 'owner negative-control', 'E2E Payroll', 'E2E Below Threshold'];

/** Rows created before the guard's recalibrated watermark are pre-existing. */
const WATERMARK = new Date(Date.now() - 60_000); // 60 s grace covers a full suite batch

describe('dev-DB hygiene guard (skips silently when no DB in CI)', () => {
  beforeAll(async () => {
    if (!dbHealthy()) return;
    // Fail loudly if the watermark logic is broken (clock skew under test).
    expect(Date.now() - WATERMARK.getTime()).toBeGreaterThan(0);
  });

  it('no pre-existing golden*@ test users in the User table', async () => {
    if (!dbHealthy()) return; // in-memory seed mode — nothing to guard
    const debris = await prisma.user.findMany({
      where: { email: { contains: 'golden' }, createdAt: { lte: WATERMARK } },
      select: { id: true, email: true },
    });
    expect(debris).toEqual([]);
  });

  it('no pre-existing test-smell wallet transactions in the WalletTransaction table', async () => {
    if (!dbHealthy()) return;
    const debris = await prisma.walletTransaction.findMany({
      where: { note: { in: DEBRIS_SMELL_COUNTERPARTIES }, createdAt: { lte: WATERMARK } },
      select: { id: true, note: true },
    });
    expect(debris).toEqual([]);
  });

  it('cleanup script constants match the guard (single source of truth)', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const { dirname, join } = await import('node:path');
    const here = dirname(fileURLToPath(import.meta.url));
    const script = readFileSync(join(here, '../../scripts/cleanup-test-debris.mjs'), 'utf-8');
    for (const smell of DEBRIS_SMELL_COUNTERPARTIES) expect(script).toContain(smell);
    expect(script).toContain('/^golden/i');
  });
});
