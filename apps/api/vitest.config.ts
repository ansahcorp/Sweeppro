import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Outbound-channel guard: clears SMTP_* before any suite imports the app
    // so tests always use the mailer's dev-log fallback, never real sends.
    // setupFiles run before each test file's import chain, so the heal lands
    // BEFORE index.ts hydrates state from the DB. The env-guard pattern of
    // mutating process.env is not needed here: the heal writes via Prisma.
    setupFiles: ['./src/test/env-guard.ts', './src/test/fixture-guard.ts'],
    // Suite-debris cleanup: global-setup stamps the start time and returns
    // global-teardown as its teardown hook (Vitest 5 has no globalTeardown
    // option) — every DB row the suite created is removed afterwards.
    globalSetup: ['./src/test/global-setup.ts'],
    // The API keeps mutable state in module-level singletons — run files in a
    // single process so tests share one store instance deterministically.
    pool: 'forks',
    singleFork: true,
    testTimeout: 20_000,
    globals: false,
  },
});
