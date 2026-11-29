// Persistence round-trip: provider credentials must survive a simulated
// restart. Exercises the real persist.ts pipeline (markDirty → serialized
// atomic write → loadPersistedData) against a temp data file, plus the
// persistExtra/readExtra bridge used by usage telemetry.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir = '';
let dataPath = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sweeppro-persist-'));
  dataPath = join(dir, 'data.json');
  process.env.DATA_PATH = dataPath;
});

afterAll(() => {
  delete process.env.DATA_PATH;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// persist.ts resolves DATA_PATH at module load — this suite must be the only
// one importing it (vitest isolates modules per test file, so one DATA_PATH
// per file is fine even though other suites also import persist transitively
// via index.ts; they run in separate workers).
async function freshPersist() {
  return import('../persist.js');
}

describe('persistence safety + round trip', () => {
  it('markDirty flush writes state atomically and preserves unknown keys', async () => {
    const persist = await freshPersist();
    // Pre-seed the file with a key the wired state does NOT own — it must
    // survive the next flush (no whole-file clobber).
    writeFileSync(dataPath, JSON.stringify({ usageRecords: [{ keep: true }] }), 'utf-8');

    persist.wirePersistence({ providerConfig: { mystocks: { _updatedAt: '2026-10-13T00:00:00Z' } } });
    persist.markDirty();
    await persist.__drainForTests();

    const onDisk = JSON.parse(readFileSync(dataPath, 'utf-8')) as Record<string, never>;
    expect((onDisk.providerConfig as never as Record<string, { _updatedAt: string }>).mystocks._updatedAt).toBe('2026-10-13T00:00:00Z');
    expect(onDisk.usageRecords).toEqual([{ keep: true }]);
    // tmp file is cleaned up after the atomic rename
    expect(existsSync(`${dataPath}.tmp`)).toBe(false);
  });

  it('saveProviderConfig → flush → simulated restart → decryptSecret round trip', async () => {
    const persist = await freshPersist();
    const { saveProviderConfig, providerStore, decryptSecret } = await import('../providerConfig.js');

    // Save through the real admin path (encrypts at rest).
    saveProviderConfig('mystocks', { api_key: 'sk_sandbox_roundtrip_probe_key', env: 'sandbox' });
    persist.wirePersistence({ providerConfig: providerStore as unknown as Record<string, unknown> });
    persist.markDirty();
    await persist.__drainForTests();

    // Discard the in-memory store → simulate a process restart.
    for (const k of Object.keys(providerStore)) delete (providerStore as Record<string, unknown>)[k];
    expect(Object.keys(providerStore)).toHaveLength(0);

    const persist2 = await freshPersist();
    persist2.loadPersistedData({ providerConfig: { obj: providerStore as unknown as Record<string, unknown> } });

    const entry = (providerStore as Record<string, Record<string, { v: string } | string>>).mystocks as Record<string, { v: string }>;
    expect(entry.api_key).toBeTruthy();
    // Ciphertext must not contain the plaintext.
    expect(entry.api_key.v).not.toContain('roundtrip_probe_key');
    // Decrypts back to what was saved — the full save→disk→restart→read path.
    expect(decryptSecret(entry.api_key.v)).toBe('sk_sandbox_roundtrip_probe_key');
    expect(decryptSecret(entry.env.v)).toBe('sandbox');
  });

  it('persistExtra/readExtra share the file without clobbering state keys', async () => {
    const persist = await freshPersist();
    persist.persistExtra('usageRecords', [{ at: 1, ok: true }]);
    await persist.__drainForTests();
    const readBack = persist.readExtra<{ ok: boolean }[]>('usageRecords', []);
    expect(readBack[0]?.ok).toBe(true);
    const onDisk = JSON.parse(readFileSync(dataPath, 'utf-8')) as { providerConfig?: Record<string, unknown> };
    expect(onDisk.providerConfig).toBeTruthy();
  });

  it('corrupt on-disk snapshot does not block a fresh flush', async () => {
    const persist = await freshPersist();
    writeFileSync(dataPath, '{not json', 'utf-8');
    persist.markDirty();
    await persist.__drainForTests();
    const onDisk = JSON.parse(readFileSync(dataPath, 'utf-8')) as { providerConfig?: unknown };
    expect(onDisk.providerConfig).toBeTruthy();
  });

  it('serialization failure leaves the previous snapshot intact (no truncation)', async () => {
    const persist = await freshPersist();
    const onDiskBefore = readFileSync(dataPath, 'utf-8');
    // A circular reference makes JSON.stringify throw inside the flush job —
    // the pipeline must swallow it and leave the good snapshot untouched.
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    persist.wirePersistence({ boom: circular });
    persist.markDirty();
    await persist.__drainForTests(); // resolves; error only logged
    expect(readFileSync(dataPath, 'utf-8')).toBe(onDiskBefore);
  });
});
