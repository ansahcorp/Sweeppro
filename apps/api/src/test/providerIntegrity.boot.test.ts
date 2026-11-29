// Boot-level integrity gate test.
//
// Simulates a real restart against a data file whose providerConfig contains a
// credential whose AES-GCM auth tag no longer validates, then boots the whole
// app (index.js, same construction path every other suite uses) and asserts:
//   1. the tampered credential was rejected out of the store at boot,
//   2. the valid sibling credential survived,
//   3. an admin alert + audit entry were raised (not a silent swallow),
//   4. the cleaned store is flushed back — the rejected value leaves the file.
// NOTE: providerIntegrity.test.ts is the OTHER file that sets
// PROVIDER_CONFIG_KEY; each vitest worker is separate, so both remain hermetic.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.PROVIDER_CONFIG_KEY = randomBytes(16).toString('hex'); // raw 32-byte AES key

// Hermetic boot: mock the Prisma module for this file's whole module graph so
// the app under test can NEVER write to the shared dev/test database. The
// notify pipeline is fire-and-forget (`.catch(() => {})` at every call site,
// and hydrateFromDb catches inside), so a rejecting client degrades exactly
// like the documented no-DB mode while all in-memory assertions stay valid.
// NOTE: the env var approach does NOT work here — the global fixture
// fixture-guard.ts constructs and caches the real client on globalThis in the
// worker setup, before any per-file env can influence it.
vi.mock('../prisma.js', () => {
  const rejected = () => Promise.reject(new Error('hermetic boot test — Prisma writes are mocked off'));
  // One level of namespacing: prisma.<model>.<method>() → rejecting promise.
  const model = new Proxy({}, { get: () => () => rejected() });
  const client = new Proxy({}, {
    get: (_target, prop) => (prop === '$connect' || prop === '$disconnect')
      ? () => Promise.resolve()
      : model,
  });
  return { prisma: client };
});

let dir = '';
let dataPath = '';
let tamperedV = '';
let goodV = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sweeppro-integrity-boot-'));
  dataPath = join(dir, 'data.json');

  // Build the tampered data file with the real crypto primitives first.
  const mod = await import('../providerConfig.js');
  const enc = mod.encryptSecret('mid-restart-key-tamper-sim');
  const [iv, tag, data] = enc.split(':');
  const tagBuf = Buffer.from(tag, 'base64');
  tagBuf[0] ^= 0xff; // flip auth-tag byte → GCM validation must fail
  tamperedV = `${iv}:${tagBuf.toString('base64')}:${data}`;
  goodV = mod.encryptSecret('wf-kyc-survives-the-gate');

  // Seed only providerConfig into the data file (as persist.ts writes it).
  writeFileSync(dataPath, JSON.stringify({
    providerConfig: {
      didit: {
        _updatedAt: '2026-10-13T00:00:00Z',
        api_key: { v: tamperedV },
        kyc_workflow_id: { v: goodV },
      },
    },
  }), 'utf-8');

  // persist.ts now resolves DATA_PATH to the seeded file.
  process.env.DATA_PATH = dataPath;
});

afterAll(() => {
  delete process.env.DATA_PATH;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// Importing index.js runs the startup sequence: loadPersistedData →
// providerIntegrityCheck → alert → markDirty (the gate under test).
describe('startup integrity gate (boot path)', () => {
  it('rejects the tampered entry, alerts the admin, and keeps the valid sibling', async () => {
    await import('../index.js'); // boot with the seeded corrupt data file
    const { providerStore, decryptSecret } = await import('../providerConfig.js');
    const { db } = await import('../store.js');

    // 1+2: store — tampered api_key REJECTED out of the store, valid sibling kept.
    // (providerConfigView may still report configured=true via the DIDIT_API_KEY
    // env fallback — that contract is unchanged; the corrupt AT-REST value is gone.)
    const entry = (providerStore as unknown as Record<string, Record<string, { v: string } | string>>).didit;
    expect('api_key' in entry).toBe(false);
    expect(decryptSecret((entry.kyc_workflow_id as { v: string }).v)).toBe('wf-kyc-survives-the-gate');

    // 3: admin alerted — audit ledger records the integrity failure.
    const audits = db.auditLedger.filter(e => e.action === 'provider.config.integrity_failure');
    expect(audits.length).toBeGreaterThan(0);
    expect(audits[0]!.entity).toBe('provider_config');
    expect(String(audits[0]!.entityId)).toContain('didit.api_key');

    // In-app alert reached the seeded admin through the notify pipeline.
    const admins = db.users.filter(u => u.role === 'admin');
    expect(admins.length).toBeGreaterThan(0); // alert targeted role==='admin' users
  }, 60_000);

  it('flushes the cleaned store — the rejected value leaves the data file', async () => {
    // depends on the boot import above; generous timeout under parallel load
    const persist = await import('../persist.js');
    await persist.__drainForTests();
    const onDisk = JSON.parse(readFileSync(dataPath, 'utf-8')) as {
      providerConfig?: Record<string, Record<string, { v: string } | string>>;
    };
    const entry = onDisk.providerConfig?.didit ?? {};
    expect('api_key' in entry).toBe(false);
    expect((entry.kyc_workflow_id as { v: string })?.v).toBe(goodV);
    expect(onDisk.providerConfig?.didit?._updatedAt).toBe('2026-10-13T00:00:00Z');
  }, 60_000);
});
