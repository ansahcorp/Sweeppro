// Passkeys (WebAuthn) — registration, authentication, credential management.
// Phishing-resistant sign-in: a registered authenticator (platform or roaming
// security key) satisfies second-factor requirements on its own, so a
// successful passkey login issues a full session without a TOTP step.
//
// Deps are injected by index.ts (auth middleware, session issuer, user store)
// so this module stays mountable like features.ts.

import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { AuthenticatorTransport } from '@simplewebauthn/server';
import { prisma } from './prisma.js';
import { brandName } from './store.js';
import { logger } from './logger.js';
import type { User } from '@sweeppro/shared';

export const passkeyRouter = Router();

type AuthMw = (req: Request, res: Response, next: () => void) => void;
type FindUser = (id: string) => Promise<{ id: string; email: string; name: string; role: string; organization: string; status: string; createdAt: Date | string } | null>;
type IssueSession = (user: User, req: Request) => string;
type Audit = (actorId: string, action: string, entity: string, entityId: string, detail?: string | null) => void;
type RateLimit = (key: string, max: number, windowMs: number) => boolean;

let authMw: AuthMw = (_req, _res, next) => next();
let findUserById: FindUser = async () => null;
let toUserFn: (u: never) => User = u => u as unknown as User;
let issueSessionFn: IssueSession = () => '';
let auditFn: Audit = () => {};
let rateLimitFn: RateLimit = () => true;

export function setPasskeyDeps(input: {
  auth: AuthMw;
  findUserById: FindUser;
  toUser: (u: never) => User;
  issueSession: IssueSession;
  audit: Audit;
  rateLimit: RateLimit;
}) {
  authMw = input.auth;
  findUserById = input.findUserById;
  toUserFn = input.toUser;
  issueSessionFn = input.issueSession;
  auditFn = input.audit;
  rateLimitFn = input.rateLimit;
}

// ── WebAuthn ceremony state ─────────────────────────────────────────────────
// Challenges are single-use and short-lived; an in-memory map matches the
// existing TOTP-challenge pattern (restart simply forces re-authentication).
const ceremonies = new Map<string, { userId: string; challenge: string; kind: 'register' | 'auth'; expires: number }>();
const CEREMONY_TTL = 5 * 60_000;

function originConfig() {
  const origin = process.env.PASSKEY_ORIGIN ?? process.env.APP_BASE_URL ?? 'http://localhost:5173';
  return { origin, rpID: new URL(origin).hostname, rpName: brandName() };
}

function b64urlToBuf(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

async function listCredentials(userId: string) {
  return prisma.webAuthnCredential.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: { id: true, credentialId: true, transports: true, deviceName: true, createdAt: true, lastUsedAt: true },
  });
}

// POST /api/auth/passkey/register/options — begin enrollment (authenticated)
passkeyRouter.post('/api/auth/passkey/register/options', authMw, async (req: Request, res: Response) => {
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
  const user = await findUserById(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { rpID, rpName } = originConfig();
  const existing = await listCredentials(userId);
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: new TextEncoder().encode(userId),
    userName: user.email,
    userDisplayName: user.name || user.email,
    attestationType: 'none',
    excludeCredentials: existing.map(c => ({ id: c.credentialId, transports: (c.transports ?? '').split(',').filter(Boolean) as AuthenticatorTransport[] })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
  });
  ceremonies.set(options.challenge, { userId, challenge: options.challenge, kind: 'register', expires: Date.now() + CEREMONY_TTL });
  res.json({ options });
});

// POST /api/auth/passkey/register/verify — finish enrollment (authenticated)
passkeyRouter.post('/api/auth/passkey/register/verify', authMw, async (req: Request, res: Response) => {
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
  const { response, deviceName } = (req.body ?? {}) as { response?: unknown; deviceName?: string };
  if (!response || typeof response !== 'object') return res.status(400).json({ error: 'WebAuthn response required' });
  const clientChallenge = (response as { response?: { clientDataJSON?: string } }).response?.clientDataJSON;
  let challengeKey = '';
  if (clientChallenge) {
    try {
      const cd = JSON.parse(b64urlToBuf(clientChallenge).toString('utf8')) as { challenge?: string };
      challengeKey = cd.challenge ?? '';
    } catch { /* fall through */ }
  }
  const ceremony = challengeKey ? ceremonies.get(challengeKey) : undefined;
  if (!ceremony || ceremony.kind !== 'register' || ceremony.userId !== userId || ceremony.expires < Date.now()) {
    return res.status(400).json({ error: 'Registration ceremony expired — start again' });
  }
  ceremonies.delete(challengeKey);
  const { origin, rpID } = originConfig();
  try {
    const verification = await verifyRegistrationResponse({
      response: response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
      expectedChallenge: ceremony.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ error: 'Passkey verification failed' });
    }
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const transports = (credential.transports ?? []).join(',');
    const name = String(deviceName ?? '').slice(0, 120) || (credentialDeviceType === 'multiDevice' ? 'Synced passkey' : 'Security key');
    await prisma.webAuthnCredential.create({
      data: {
        userId,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64'),
        counter: BigInt(credential.counter),
        transports: transports || null,
        deviceName: name,
      },
    });
    auditFn(userId, 'security.passkey.enrolled', 'user', userId, name);
    res.json({ ok: true, credentialBackedUp, deviceName: name });
  } catch (e) {
    logger.warn({ err: e }, 'passkey registration verify failed');
    res.status(400).json({ error: 'Passkey verification failed — try again' });
  }
});

// POST /api/auth/passkey/login/options — begin sign-in (public, email-keyed)
passkeyRouter.post('/api/auth/passkey/login/options', async (req: Request, res: Response) => {
  if (!rateLimitFn(`pkopt:${req.ip ?? 'unknown'}`, 10, 5 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again later' });
  }
  const email = String((req.body as { email?: unknown })?.email ?? '').toLowerCase().trim();
  // Uniform response whether or not the account/passkey exists — the client
  // falls back to password sign-in when options is null.
  const empty = { options: null as unknown };
  if (!email) return res.json(empty);
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, status: true } });
  if (!user || user.status === 'suspended') return res.json(empty);
  const creds = await prisma.webAuthnCredential.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
  if (!creds.length) return res.json(empty);
  const { rpID } = originConfig();
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    allowCredentials: creds.map(c => ({ id: c.credentialId, transports: (c.transports ?? '').split(',').filter(Boolean) as AuthenticatorTransport[] })),
  });
  ceremonies.set(options.challenge, { userId: user.id, challenge: options.challenge, kind: 'auth', expires: Date.now() + CEREMONY_TTL });
  res.json({ options });
});

// POST /api/auth/passkey/login/verify — finish sign-in (public)
passkeyRouter.post('/api/auth/passkey/login/verify', async (req: Request, res: Response) => {
  if (!rateLimitFn(`pkverify:${req.ip ?? 'unknown'}`, 10, 5 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again later' });
  }
  const { response } = (req.body ?? {}) as { response?: unknown };
  if (!response || typeof response !== 'object') return res.status(400).json({ error: 'WebAuthn response required' });
  const clientChallenge = (response as { response?: { clientDataJSON?: string } }).response?.clientDataJSON;
  let challengeKey = '';
  if (clientChallenge) {
    try {
      const cd = JSON.parse(b64urlToBuf(clientChallenge).toString('utf8')) as { challenge?: string };
      challengeKey = cd.challenge ?? '';
    } catch { /* fall through */ }
  }
  const ceremony = challengeKey ? ceremonies.get(challengeKey) : undefined;
  if (!ceremony || ceremony.kind !== 'auth' || ceremony.expires < Date.now()) {
    return res.status(400).json({ error: 'Sign-in ceremony expired — try again' });
  }
  ceremonies.delete(challengeKey);
  const credentialId = String((response as { id?: unknown }).id ?? '');
  const stored = await prisma.webAuthnCredential.findUnique({ where: { credentialId } });
  if (!stored || stored.userId !== ceremony.userId) {
    return res.status(400).json({ error: 'Unknown passkey' });
  }
  const { origin, rpID } = originConfig();
  try {
    const verification = await verifyAuthenticationResponse({
      response: response as Parameters<typeof verifyAuthenticationResponse>[0]['response'],
      expectedChallenge: ceremony.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: stored.credentialId,
        publicKey: new Uint8Array(b64urlToBuf(stored.publicKey)),
        counter: Number(stored.counter),
        transports: (stored.transports ?? '').split(',').filter(Boolean) as AuthenticatorTransport[],
      },
    });
    if (!verification.verified) return res.status(400).json({ error: 'Passkey verification failed' });
    await prisma.webAuthnCredential.update({
      where: { id: stored.id },
      data: { counter: BigInt(verification.authenticationInfo.newCounter), lastUsedAt: new Date() },
    });
    const dbUser = await findUserById(ceremony.userId);
    if (!dbUser) return res.status(404).json({ error: 'User not found' });
    if (dbUser.status === 'suspended') return res.status(403).json({ error: 'Account is suspended — contact your administrator' });
    const user = toUserFn(dbUser as never);
    const token = issueSessionFn(user, req);
    auditFn(user.id, 'auth.passkey_login', 'user', user.id);
    res.json({ token, user });
  } catch (e) {
    logger.warn({ err: e }, 'passkey login verify failed');
    res.status(400).json({ error: 'Passkey verification failed — try again' });
  }
});

// GET /api/auth/passkeys — list the caller's registered passkeys
passkeyRouter.get('/api/auth/passkeys', authMw, async (req: Request, res: Response) => {
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
  const creds = await listCredentials(userId);
  res.json(creds.map(c => ({
    id: c.id,
    deviceName: c.deviceName,
    transports: c.transports,
    createdAt: c.createdAt,
    lastUsedAt: c.lastUsedAt,
  })));
});

// DELETE /api/auth/passkeys/:id — remove one of the caller's passkeys
passkeyRouter.delete('/api/auth/passkeys/:id', authMw, async (req: Request, res: Response) => {
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
  const id = String(req.params.id ?? '');
  const cred = await prisma.webAuthnCredential.findFirst({ where: { id, userId } });
  if (!cred) return res.status(404).json({ error: 'Passkey not found' });
  await prisma.webAuthnCredential.delete({ where: { id: cred.id } });
  auditFn(userId, 'security.passkey.removed', 'user', userId, cred.deviceName ?? cred.credentialId.slice(0, 12));
  res.status(204).end();
});

// ── TOTP backup codes ───────────────────────────────────────────────────────
// 10 one-time codes (XXXX-XXXX, unambiguous charset). Stored as sha256 hashes
// on User.backupCodes (JSON array); each code is consumed on first use.

const BACKUP_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1

function generateBackupCodes(): string[] {
  const codes: string[] = [];
  for (let i = 0; i < 10; i++) {
    let s = '';
    for (let j = 0; j < 8; j++) s += BACKUP_CHARSET[crypto.randomInt(BACKUP_CHARSET.length)];
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return codes;
}

function hashBackupCode(code: string): string {
  return crypto.createHash('sha256').update(code.replace(/-/g, '').toUpperCase()).digest('hex');
}

/** POST /api/auth/2fa/backup-codes — generate a fresh set (requires TOTP enrolled) */
passkeyRouter.post('/api/auth/2fa/backup-codes', authMw, async (req: Request, res: Response) => {
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { totpEnrolled: true } });
  if (!user?.totpEnrolled) return res.status(400).json({ error: 'Enable authenticator-app 2FA before generating backup codes' });
  const codes = generateBackupCodes();
  await prisma.user.update({ where: { id: userId }, data: { backupCodes: JSON.stringify(codes.map(hashBackupCode)) } });
  auditFn(userId, 'security.2fa.backup_codes_generated', 'user', userId);
  res.json({ codes });
});

/** Remaining unused backup codes for the caller (0 when none generated). */
export async function backupCodesRemaining(userId: string): Promise<number> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { backupCodes: true } });
  if (!u?.backupCodes) return 0;
  try { return (JSON.parse(u.backupCodes) as string[]).length; } catch { return 0; }
}

/**
 * Try to consume a backup code during the 2FA challenge. Returns true when the
 * code matched and was burned (single-use). Called by index.ts's
 * /api/auth/2fa/verify after TOTP verification fails.
 */
export async function consumeBackupCode(userId: string, code: string): Promise<boolean> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { backupCodes: true } });
  if (!u?.backupCodes) return false;
  let hashes: string[];
  try { hashes = JSON.parse(u.backupCodes) as string[]; } catch { return false; }
  const h = hashBackupCode(code);
  const idx = hashes.indexOf(h);
  if (idx < 0) return false;
  hashes.splice(idx, 1);
  await prisma.user.update({ where: { id: userId }, data: { backupCodes: hashes.length ? JSON.stringify(hashes) : null } });
  return true;
}
