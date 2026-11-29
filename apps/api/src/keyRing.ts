// Shared AES-256-GCM key-ring encryption for persisted secret slices.
//
// Extracted from providerConfig.ts so ANY persisted-secret surface (provider
// credentials, OAuth client secrets, SSO IdP secrets/certs) can ride the same
// rotation-survival contract:
//
//   Ring order (first available first, decryption tries the whole ring):
//     1. PROVIDER_CONFIG_KEY         — explicit 32-byte master.
//     2. PROVIDER_CONFIG_KEY_PREVIOUS — comma-separated retired masters during
//                                       a rotation window.
//     3. JWT_SECRET-derived (scrypt) — automatic fallback when the master is
//                                      missing (missing-key contract).
//     4. dev-default constant        — bootstrap-only last resort.
//
//   Encrypt always uses the primary (ring index 0). Decrypt tries every key.
//   A value readable ONLY under a non-primary key is a rotation in progress:
//   callers re-encrypt it onto the primary at boot (see rotationSummary()).
//   A value NO ring key opens is tamper/corruption: strict decrypt returns
//   null so callers can reject it outright instead of silently degrading.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

interface KeyRingEntry { key: Buffer; source: string }

function deriveKey(plain: string): Buffer {
  return scryptSync(plain, 'sweeppro-secret-ring-v1', 32);
}

let derivedJwtKey: Buffer | null = null;
let derivedDevKey: Buffer | null = null;

function explicitKeyEntries(): KeyRingEntry[] {
  const entries: KeyRingEntry[] = [];
  const provided = process.env.PROVIDER_CONFIG_KEY;
  if (provided && provided.length > 0) entries.push({ key: Buffer.from(provided, 'utf8'), source: 'PROVIDER_CONFIG_KEY' });
  for (const prev of (process.env.PROVIDER_CONFIG_KEY_PREVIOUS ?? '').split(',').filter(Boolean)) {
    entries.push({ key: Buffer.from(prev.trim(), 'utf8'), source: 'PROVIDER_CONFIG_KEY_PREVIOUS' });
  }
  return entries;
}

function fallbackKeyEntries(): KeyRingEntry[] {
  const entries: KeyRingEntry[] = [];
  if (process.env.JWT_SECRET) {
    derivedJwtKey ??= deriveKey(process.env.JWT_SECRET);
    entries.push({ key: derivedJwtKey, source: 'JWT_SECRET-derived' });
  }
  derivedDevKey ??= deriveKey('sweeppro-dev-only-key');
  entries.push({ key: derivedDevKey, source: 'dev-default' });
  return entries;
}

export function ring(): KeyRingEntry[] {
  return [...explicitKeyEntries(), ...fallbackKeyEntries()];
}

/** Index 0 encrypts everything; decryption tries the ring in order. */
function primaryKey(): Buffer {
  return ring()[0].key;
}

/** Ring identity — changes whenever key material changes (test hook). */
export function ringFingerprint(): string {
  return ring().map(e => `${e.source}:${e.key.toString('base64').slice(0, 8)}`).join('|');
}

/** Ring-order source label for a decrypt keyIndex (for rotation summaries). */
export function ringSourceAt(keyIndex: number): string {
  return ring()[keyIndex]?.source ?? 'unknown';
}

export interface DecryptResult { plain: string; keyIndex: number }

/** Decrypt trying the whole ring; null when no key authenticates the value. */
export function decryptWithRing(payload: string): DecryptResult | null {
  const parts = payload.split(':');
  if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  for (const [keyIndex, entry] of ring().entries()) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', entry.key, iv);
      decipher.setAuthTag(tag);
      return { plain: Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'), keyIndex };
    } catch { /* wrong key for this value — GCM tag rejects; try the next */ }
  }
  return null;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', primaryKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

/** Strict decrypt: null on ANY failure (or empty plaintext) — never ''. */
export function decryptSecretStrict(payload: string): string | null {
  const dec = decryptWithRing(payload);
  if (dec === null || dec.plain.length === 0) return null;
  return dec.plain;
}

export interface RingRotation { slice: string; key: string; field: string; from: string }

/**
 * Migrate a persisted slice's encrypted fields onto the current master.
 * Walk the slice's objects; every `{ v: ciphertext }` member is rotated in
 * place (re-encrypted under ring index 0) when it was readable only under an
 * older ring position. Callers decide the fate of UNREADABLE values (reject
 * / delete / alert) — this helper only reports them.
 */
export function migrateSliceToPrimary(
  slice: unknown,
  pathOf: (obj: Record<string, unknown>, key: string) => string,
): { rotated: RingRotation[]; rejected: RingRotation[] } {
  const rotated: RingRotation[] = [];
  const rejected: RingRotation[] = [];
  const walk = (node: unknown, container: Record<string, unknown> | null, key: string) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, container, key);
      return;
    }
    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      // Encrypted member: { v: 'iv:tag:ct' }
      const v = obj['v'];
      if (typeof v === 'string' && /^\S+:\S+:\S+$/.test(v)) {
        const dec = decryptWithRing(v);
        if (dec === null) {
          rejected.push({ slice: '', key, field: pathOf(container!, key), from: 'unreadable' });
        } else if (dec.keyIndex > 0) {
          obj['v'] = encryptSecret(dec.plain);
          rotated.push({ slice: '', key, field: pathOf(container!, key), from: ring()[dec.keyIndex].source });
        }
        return; // do not descend into encrypted payloads
      }
      for (const [k, inner] of Object.entries(obj)) walk(inner, obj, k);
    }
  };
  walk(slice, null, '');
  return { rotated, rejected };
}
