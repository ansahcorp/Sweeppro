import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The API keeps mutable state in module-level singletons — run files in a
    // single process so tests share one store instance deterministically.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 20_000,
    globals: false,
  },
});
