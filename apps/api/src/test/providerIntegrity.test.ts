// Startup integrity gate for the provider credential store.
//
// providerIntegrityCheck() must strictly verify every persisted AES-GCM
// ciphertext and reject (delete) any entry whose auth tag no longer validates,
// instead of letting the lenient runtime decrypt swallow it into ''.
import { describe, it, expect, beforeAll } from 'vitest';
import { randomBytes } from 'node:crypto';

// providerConfig.ts resolves its key from process env at module load — set a
// deterministic non-default key so tests do not depend on the dev fallback.
// The env value is used as the raw AES-256 key, so it must be a 32-byte string.
process.env.PROVIDER_CONFIG_KEY ??= randomBytes(16).toString('hex');

let encryptSecret: (plain: string) => string;
let decryptSecret: (payload: string) => string;
let decryptSecretStrict: (payload: string) => string | null;
let providerIntegrityCheck: () => { provider: string; field: string }[];
let providerStore: Record<string, Record<string, { v: string } | string>>;

beforeAll(async () => {
  const mod = await import('../providerConfig.js');
  encryptSecret = mod.encryptSecret;
  decryptSecret = mod.decryptSecret;
  decryptSecretStrict = mod.decryptSecretStrict;
  providerIntegrityCheck = mod.providerIntegrityCheck;
  // Fresh store for this suite (the module-level store starts empty here).
  providerStore = mod.providerStore as unknown as typeof providerStore;
});

/** Flip ciphertext bytes and re-encode base64 — real tampering simulation. */
function tamperTag(payload: string): string {
  const [iv, tag, data] = payload.split(':');
  const tagBuf = Buffer.from(tag, 'base64');
  tagBuf[0] ^= 0xff;
  return `${iv}:${tagBuf.toString('base64')}:${data}`;
}

describe('decryptSecretStrict', () => {
  it('round-trips a real encrypted value', () => {
    const payload = encryptSecret('sk_sandbox_integrity_probe');
    expect(decryptSecretStrict(payload)).toBe('sk_sandbox_integrity_probe');
  });

  it('returns null on a tampered auth tag (decryptSecret silently hides this)', () => {
  const payload = encryptSecret('sk_secret_value_0123456789abcdef');
  expect(decryptSecret(tamperTag(payload))).toBe(''); // the lenient path hides the failure
  expect(decryptSecretStrict(tamperTag(payload))).toBeNull();
  });
});

describe('providerIntegrityCheck', () => {
  it('clean store: validates every entry and reports nothing', () => {
    providerStore.mystocks = { _updatedAt: '2026-10-13T00:00:00Z', api_key: { v: encryptSecret('sk_live_clean_entry_ok') } };
    providerStore.didit = { _updatedAt: '2026-10-13T00:00:00Z', api_key: { v: encryptSecret('dk_live_didit_ok_@@@@') }, kyc_workflow_id: { v: encryptSecret('wf-kyc-1') } };

    expect(providerIntegrityCheck()).toEqual([]);
    // Clean entries survive untouched.
    expect(providerStore.mystocks!.api_key).toBeTruthy();
    expect(providerStore.didit!.kyc_workflow_id).toBeTruthy();
  });

  it('rejects (deletes) a tampered credential and reports exactly what it rejected', () => {
    providerStore.plaid = {
      _updatedAt: '2026-10-13T00:00:00Z',
      client_id: { v: encryptSecret('client-id-untampered-ok') },
      client_secret: { v: tamperTag(encryptSecret('plaid-secret-tampered-0000')) },
    };
    const issues = providerIntegrityCheck();
    expect(issues).toEqual([{ provider: 'plaid', field: 'client_secret' }]);
    // Tampered value gone; valid sibling value kept; entry survives (not nuked).
    expect(providerStore.plaid!.client_secret).toBeUndefined();
    expect(providerStore.plaid!.client_id).toBeTruthy();
    // Idempotent: nothing else to report on a second pass.
    expect(providerIntegrityCheck()).toEqual([]);
  });

  it('rejects structurally malformed values, not just tag failures', () => {
    providerStore.slack = {
      _updatedAt: '2026-10-13T00:00:00Z',
      webhook_url: { v: 'not-an-iv-tag-ct-triple' } as unknown as { v: string },
      webhook_url2: 'raw-string-shape' as unknown as { v: string },
    };
    const issues = providerIntegrityCheck();
    expect(issues).toEqual(
      expect.arrayContaining([
        { provider: 'slack', field: 'webhook_url' },
        { provider: 'slack', field: 'webhook_url2' },
      ]),
    );
  });

  it('rejects a whole entry of the wrong shape', () => {
    providerStore.persona = [] as unknown as Record<string, { v: string }>;
    expect(providerIntegrityCheck()).toEqual([{ provider: 'persona', field: '<entry>' }]);
    expect(providerStore.persona).toBeUndefined();
  });
});
