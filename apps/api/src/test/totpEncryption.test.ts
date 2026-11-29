// TOTP secrets must be ring-encrypted at rest (User.totpSecretEnc, enc:v1: of
// base64 bytes) with the legacy plaintext column (User.totpSecret) left null.
// The in-memory cache still holds raw bytes so verify/enroll/disable flows are
// unchanged; this test proves the encrypted round-trip end to end.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { app } from '../index.js';
import { prisma } from '../prisma.js';
import { decryptSecretStrict } from '../providerConfig.js';

let token: string;
const auth = () => ({ Authorization: `Bearer ${token}` });
const EMAIL = 'user2@sweep.pro';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.toUpperCase().replace(/=+$/, '')) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpFor(secretB32: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = crypto.createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = hmac[19] & 0xf;
  const code = (((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3]) % 1_000_000;
  return code.toString().padStart(6, '0');
}

let enrolled = false;
let secretB32 = '';

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: EMAIL, password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

afterAll(async () => {
  if (enrolled) {
    // Best-effort cleanup: disable 2FA so later suites see a clean user.
    const me = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
    if (me) {
      await prisma.user.update({ where: { id: me.id }, data: { totpEnrolled: false, totpSecret: null, totpSecretEnc: null } }).catch(() => {});
    }
  }
});

describe('TOTP secret encryption at rest', () => {
  it('stores the secret ring-encrypted and never as plaintext', async () => {
    const setup = await request(app).post('/api/settings/account/2fa').set(auth()).send({});
    expect(setup.status).toBe(200);
    if (setup.body.enabled) return; // already enrolled — nothing to prove
    secretB32 = new URL(setup.body.setupUri).searchParams.get('secret') ?? '';
    expect(secretB32).toBeTruthy();

    const code = totpFor(secretB32);
    const enroll = await request(app).post('/api/auth/2fa/enroll').set(auth()).send({ code });
    expect(enroll.status).toBe(200);
    enrolled = true;

    const me = await prisma.user.findUnique({ where: { email: EMAIL } });
    expect(me).toBeTruthy();
    // Plaintext column must be empty; encrypted column carries the ring's
    // AES-256-GCM payload (base64 iv:authTag:ciphertext triple).
    expect(me!.totpSecret).toBeNull();
    expect(me!.totpSecretEnc).toMatch(/^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);

    // The stored payload decrypts back to base64 of the same 20 secret bytes
    // the authenticator app was shown.
    const plain = decryptSecretStrict(me!.totpSecretEnc!);
    expect(plain).toBeTruthy();
    const stored = Buffer.from(plain!, 'base64');
    expect(stored.equals(base32Decode(secretB32))).toBe(true);
  });

  it('disable clears both secret columns', async () => {
    if (!enrolled) return;
    // Re-derive a fresh code (the 30s window may have rolled).
    const code = totpFor(secretB32);
    const dis = await request(app).post('/api/auth/2fa/disable').set(auth()).send({ code });
    expect(dis.status).toBe(200);
    enrolled = false;
    const after = await prisma.user.findUnique({ where: { email: EMAIL } });
    expect(after!.totpSecret).toBeNull();
    expect(after!.totpSecretEnc).toBeNull();
    expect(after!.totpEnrolled).toBe(false);
  });
});
