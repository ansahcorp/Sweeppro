// Key-ring rotation for the provider credential store.
//
// Encryption always uses the primary key (PROVIDER_CONFIG_KEY if present,
// else the JWT_SECRET-derived key, else the dev default — the missing-key
// fallback contract). Decryption tries the WHOLE ring (provided →
// PROVIDER_CONFIG_KEY_PREVIOUS list → JWT-derived → dev default), and the
// startup integrity gate migrates values readable only under an older ring
// key onto the primary in place. These tests simulate restarts across key
// changes by re-importing the module with a different environment, exactly
// how a new process would ring up.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomBytes } from 'node:crypto';

const K1 = randomBytes(16).toString('hex'); // raw 32-byte AES key
const K2 = randomBytes(16).toString('hex');
const JWT_A = 'jwt-secret-rotation-alpha';
const JWT_B = 'jwt-secret-rotation-bravo';

// ProviderConfig keys are resolved at module load — snapshot and restore all
// env vars this suite manipulates so other suites (and the dev shell) are safe.
const envSnapshot = ['PROVIDER_CONFIG_KEY', 'PROVIDER_CONFIG_KEY_PREVIOUS', 'JWT_SECRET']
  .map(k => [k, process.env[k]] as const);
function setEnv(k: string, v: string | undefined) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
function reBoot(): Promise<typeof import('../providerConfig.js')> {
  vi.resetModules();
  return import('../providerConfig.js');
}

beforeAll(() => {
  setEnv('PROVIDER_CONFIG_KEY', undefined);
  setEnv('PROVIDER_CONFIG_KEY_PREVIOUS', undefined);
  setEnv('JWT_SECRET', undefined);
});

afterAll(() => {
  vi.resetModules();
  for (const [k, v] of envSnapshot) setEnv(k, v);
});

/** Simulate a restart: re-ringing with new env, rehydrate from the snapshot. */
async function bootWith(env: { master?: string; previous?: string; jwt?: string }) {
  setEnv('PROVIDER_CONFIG_KEY', env.master);
  setEnv('PROVIDER_CONFIG_KEY_PREVIOUS', env.previous);
  setEnv('JWT_SECRET', env.jwt);
  return reBoot();
}

const SNAPSHOT = (mod: typeof import('../providerConfig.js')) =>
  JSON.parse(JSON.stringify(mod.providerStore)) as Record<string, Record<string, { v: string } | string>>;

const REHYDRATE = (mod: typeof import('../providerConfig.js'), snap: Record<string, unknown>) => {
  for (const k of Object.keys(mod.providerStore)) delete mod.providerStore[k];
  // Always deep-copy: providerStoreLoad keeps object references, and the
  // integrity gate mutates entries in place (rejects delete, rotation
  // re-encrypts) — a shared snapshot must never be re-loaded pre-mutated.
  mod.providerStoreLoad(JSON.parse(JSON.stringify(snap)));
};

describe('key-ring rotation', () => {
  it('missing provided key → JWT_SECRET derivation becomes the master (fallback contract)', async () => {
    const a = await bootWith({ master: K1 });
    a.saveProviderConfig('didit', { api_key: 'sk_master_key_ciphertext_0001' });
    const snap = SNAPSHOT(a);
    const original = snap.didit!.api_key as { v: string };

    // Restart WITHOUT the provided key, JWT_SECRET present → primary = JWT-derived.
    const b = await bootWith({ jwt: JWT_A });
    REHYDRATE(b, snap);
    // Ring: no provided, no previous → [JWT-derived, dev]. The value was written
    // under K1 — unknown to this process — so it must be REJECTED, not misread.
    expect(b.providerIntegrityCheck()).toEqual([{ provider: 'didit', field: 'api_key' }]);
  });

  it('entries saved under JWT-derived key re-open after the master key LANDS on a new key (K2 + PREVIOUS)', async () => {
    // Save under the legacy arrangement: no master key, JWT_A derived.
    const a = await bootWith({ jwt: JWT_A });
    a.saveProviderConfig('didit', { api_key: 'sk_landed_under_derivation_0002' });
    const snap = SNAPSHOT(a);
    const originalCiphertext = (snap.didit!.api_key as { v: string }).v; // read BEFORE the gate mutates

    // Operator sets an explicit master K2 and lists the retired K1 in
    // PREVIOUS. The value was written under the JWT-derived key (NOT under
    // K1), so recovery happens through the JWT fallback — PREVIOUS is there
    // for master-key entries; both paths are exercised across tests.
    const b = await bootWith({ master: K2, jwt: JWT_A, previous: K1 });
    REHYDRATE(b, snap);
    const rejects = b.providerIntegrityCheck();
    expect(rejects).toEqual([]); // nothing lost
    const rotated = b.providerKeyRotationSummary();
    expect(rotated).toEqual([{ provider: 'didit', field: 'api_key', from: 'JWT_SECRET-derived' }]);
    // Credential survives and now reads under the new master.
    expect(b.getCredential('didit', 'api_key')).toBe('sk_landed_under_derivation_0002');
    const stored = (b.providerStore.didit!.api_key as { v: string }).v;
    expect(stored).not.toBe(originalCiphertext); // at-rest material migrated
    expect(b.decryptSecretStrict(stored)).toBe('sk_landed_under_derivation_0002');
  });

  it('explicit PROVIDER_CONFIG_KEY_PREVIOUS recovers entries after a lost master key + rotated JWT', async () => {
    // Save under an old master that later disappears entirely.
    const a = await bootWith({ master: K1, jwt: JWT_A });
    a.saveProviderConfig('plaid', { client_secret: 'plaid_secret_recovered_via_previous_0003' });
    const snap = SNAPSHOT(a);

    // New environment: different master, rotated JWT — the old master is gone
    // from the ring unless the operator lists it in PROVIDER_CONFIG_KEY_PREVIOUS.
    const without = await bootWith({ master: K2, jwt: JWT_B });
    REHYDRATE(without, snap);
    expect(without.providerIntegrityCheck()).toEqual([{ provider: 'plaid', field: 'client_secret' }]); // lost

    // Same snapshot, but the operator re-rings with the old key via PREVIOUS
    // (the fresh module re-rings from the untouched snapshot).
    const c = await bootWith({ master: K2, jwt: JWT_B, previous: K1 });
    REHYDRATE(c, snap);
    expect(c.providerIntegrityCheck()).toEqual([]); // recovered
    expect(c.providerKeyRotationSummary()).toEqual([{ provider: 'plaid', field: 'client_secret', from: 'PROVIDER_CONFIG_KEY_PREVIOUS' }]);
    expect(c.getCredential('plaid', 'client_secret')).toBe('plaid_secret_recovered_via_previous_0003');
  });

  it('entries written under the dev default recover once JWT_SECRET is added to the environment', async () => {
    // Historical shape: bootstrap with neither provided key nor JWT_SECRET.
    const a = await bootWith({});
    a.saveProviderConfig('mystocks', { api_key: 'ms_dev_default_written_0004' });
    const snap = SNAPSHOT(a);

    // JWT_SECRET appears later — the dev key stays in the ring as last resort.
    const b = await bootWith({ jwt: JWT_A });
    REHYDRATE(b, snap);
    expect(b.providerIntegrityCheck()).toEqual([]);
    expect(b.providerKeyRotationSummary()).toEqual([{ provider: 'mystocks', field: 'api_key', from: 'dev-default' }]);
    expect(b.getCredential('mystocks', 'api_key')).toBe('ms_dev_default_written_0004');
    expect(b.decryptSecretStrict((b.providerStore.mystocks!.api_key as { v: string }).v)).toBe('ms_dev_default_written_0004');
  });

  it('ring cannot open foreign material: an unknown-key value is still an integrity rejection', async () => {
    // Encrypted under some key this deployment never had.
    const foreign = (await bootWith({ master: K2 })).encryptSecret('foreign_data_not_ours_0005');

    const a = await bootWith({ jwt: JWT_A });
    a.providerStoreLoad({ slack: { _updatedAt: '2026-10-14T00:00:00Z', webhook_url: { v: foreign } } });
    expect(a.providerIntegrityCheck()).toEqual([{ provider: 'slack', field: 'webhook_url' }]);
    expect(a.providerKeyRotationSummary()).toEqual([]); // nothing readable-only-under-fallback here
  });

  it('primary stays the provided key when present (provided outranks JWT derivation)', async () => {
    const a = await bootWith({ master: K1, jwt: JWT_A });
    a.saveProviderConfig('didit', { api_key: 'sk_encrypted_under_master_0006' });
    // A fresh module booted the same way decrypts under the shared primary.
    const b = await bootWith({ master: K1, jwt: JWT_A });
    const stored = (JSON.parse(JSON.stringify(a.providerStore)) as typeof a.providerStore).didit!.api_key as { v: string };
    expect(b.decryptSecretStrict(stored.v)).toBe('sk_encrypted_under_master_0006');
    // Strict decrypt still fails for a value produced by a different key.
    expect(b.decryptSecretStrict('AAAA:AAAA:AAAA')).toBeNull();
  });
});
