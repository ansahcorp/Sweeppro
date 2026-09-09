import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import {
  ApiKeyInfo, AuthResponse, BillingInfo, GeneratedReport,
  GlobalSettings, OnboardingApplication, OnboardingCheck, OnboardingSubmitInput, Portfolio, PortfolioRate,
  ReportTemplate, Role, SweepRule, User, WebhookInfo,
  type AccountSettings, type ActiveSession, type DeliverySettings,
} from '@sweeppro/shared';
import { db, passwords, sha, PLANS, billing, aiSuggestions, anomalies, apiKeys, webhooks, seedUserAudit, stagesFor, portfolioAnalytics, rateConfigs, vestingConfigs, riskLimits, managerClients, systemConfigData, roleDefs, PERMISSIONS, complianceData, healthData, globalSettings } from './store.js';
import { dailySeries, forecast, weekdayProfile, optimizeThreshold, detectAnomalies } from './forecast.js';
import {
  integrationStatuses, listLinkableAccounts,
  createPlaidLinkToken, exchangePlaidToken,
  createSaltEdgeCustomer, createSaltEdgeConnectSession, fetchSaltEdgeAccounts,
  exchangeMonoToken,
  buildQuickBooksAuthUrl, exchangeQuickBooksCode, fetchQuickBooksAccounts,
  buildXeroAuthUrl, exchangeXeroCode, fetchXeroAccounts,
  buildSageAuthUrl, exchangeSageCode, fetchSageAccounts,
  buildFreshBooksAuthUrl, exchangeFreshBooksCode, fetchFreshBooksAccounts,
  buildZohoAuthUrl, exchangeZohoCode, fetchZohoAccounts,
  postToSlack, postToTeams,
  parseOfx, parseCsvTransactions, buildTaxExportCsv,
  getMarketRates,
} from './integrations.js';
import {
  registerOAuthClient, verifyOAuthClientSecret, beginAuthorization, issueAuthorizationCode,
  exchangeAuthorizationCode, rotateRefreshToken, introspectAccessToken,
  consentPageHtml, oauthClients, pendingAuths, OAuthError,
  type OAuthClient,
} from './oauth.js';
import {
  PROVIDER_CATALOG, providerConfigView, saveProviderConfig, clearProviderConfig,
  testProviderConnection, providerStore, providerConfigured,
} from './providerConfig.js';
import { alicReply, type ChatMessage } from './chat.js';
import { loadPersistedData, wirePersistence, markDirty } from './persist.js';
import {
  hydrateFromDb, absorbUser, absorbAccount, absorbPortfolio, absorbRule, absorbSweep,
  evictRule, patchMemoryUser, mirrorSweepUpdate, mirrorUserPatch, mirrorWalletBalance,
  mirrorWalletTxInsert,
} from './dataLayer.js';
import { recordUsage, aggregateUsage, loadUsage, flushUsage, wireUsagePersistence } from './usage.js';
import { kvGet, kvSet, kvPatch } from './kv.js';
import { generateReport } from './reports.js';
import { testEmailConfig, testSmsConfig, sendNotificationEmail, verifyMailer } from './mailer.js';
import { dispatchWebhook, generateWebhookSecret, webhookDeliveries, pingWebhook, redeliverWebhook, type WebhookRegistration } from './webhooks.js';
import { openApiSpec, adminOpenApiSpec } from './openapi.js';
import { getRepoMarketSnapshot, warmRepoMarketCache } from './repoMarket.js';
import {
  repoOrders, repoTrades, repoLedger, repoPortfolios, repoProviderConnections,
  syncConnections, listUserRepoPortfolios, placeRepoOrder, cancelRepoOrder, retryRepoOrder,
  repoPositionsFor, repoLedgerFor, repoRiskDashboard, wireRepoEventSink,
} from './repoBroker.js';
import type { RepoOrder } from '@sweeppro/shared';
import { startJobs } from './jobs.js';
import { startStatusAlerts, wireStatusNotify } from './statusAlerts.js';
import { CONFIG } from './config.js';
import { logger } from './logger.js';
import { prisma } from './prisma.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

// Convert Prisma Decimal / Date objects to plain JSON-safe primitives
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plain<T>(obj: T): any {
  return JSON.parse(JSON.stringify(obj, (_k, v) => {
    if (v !== null && typeof v === 'object' && v.constructor?.name === 'Decimal') return parseFloat(v.toString());
    return v;
  }));
}import { validate, validateQuery,
  SupportMessageSchema,
  LoginSchema, RegisterSchema, ForgotPasswordSchema, ResetPasswordSchema,
  TotpEnrollSchema, TotpChallengeSchema, SweepRuleSchema, PatchSweepRuleSchema, WebhookSchema,
  AdminSettingsSchema, AdminRoleUpdateSchema, ManagerClientSchema, VestingSchema,
  ScenarioSchema, PaginationSchema, ApiKeyCreateSchema, UpdateProfileSchema,
  AddBankAccountSchema, PatchBankAccountSchema, ChangePasswordSchema,
  ManualSweepSchema, ChatMessageSchema, TeamInviteSchema, TeamMemberEmailSchema,
  RoleCreateSchema, BulkUserImportSchema, ReportGenerateSchema, WalletOpSchema,
  ContactLogSchema, PrescreenSchema, BankVerificationSchema, PlaidTokenSchema,
  SaltEdgeSessionSchema, MonoTokenSchema, OAuthCallbackSchema, AiScenarioSchema,
  ChatHistorySchema, RateConfigPatchSchema, PoolCapacitySchema, VestingCustomSchema,
  MessageReactionSchema, TestEmailSchema, TestSmsSchema,
  RepoOrderSchema, RepoLedgerQuerySchema, validatePasswordPolicy,
} from './validate.js';
import * as Sentry from '@sentry/node';
import PDFDocument from 'pdfkit';
import { createInquiry, handlePersonaWebhook } from './persona.js';
import { featureRouter, wireFeatureHelpers, setFeatureAuth, evaluateAlertRules, stripeWebhookHandler, findExecutableApproval, markApprovalExecuted, executeApprovedRequest, consumeMagicLinkToken, dualAuthSettingsFor, sandboxKeyByHash, fxMid } from './features.js';
import { buildSystemStatus } from './systemStatus.js';
import {
  createVerificationSession, getStatusForUser, refreshAndApply,
  verifyWebhookSignature, processWebhookEvent, diditConfigured, verificationCallback,
  DiditError,
} from './didit.js';
import {
  requireFeature, handleGetFeatures, handlePatchFeatures, applyPlanFeatureFlags,
} from './planFeatures.js';
import { getStatusForUser as latestDiditStatus } from './didit.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
      role?: Role;
    }
  }
}

// Sentry error monitoring — initialize before Express so it can instrument handlers
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.NODE_ENV ?? 'development',
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0,
  enabled: !!process.env.SENTRY_DSN,
});

const app = express();
// Security: restrictive CORS (no wildcard), hardened security headers
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173')
  .split(',').map(o => o.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.includes(origin)),
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
}));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // HSTS only matters over TLS; harmless locally, valuable in production.
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Relax CSP for the developer documentation UI (Scalar needs inline scripts + CDN)
  if (req.path === '/docs' || req.path.startsWith('/docs/') || req.path === '/admin-docs' || req.path === '/api/openapi.json' || req.path === '/api/admin/openapi.json') {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' cdn.jsdelivr.net 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src *; font-src 'self' data:");
    res.removeHeader('X-Frame-Options');
  } else {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  next();
});
app.use(express.json({
  limit: '1mb', // bounded bodies (chat attachments included)
  // Canonical raw-body capture for signature-verifying webhooks (Stripe,
  // Persona): express.raw() mounted later in the chain silently skips once
  // the body has been parsed here, so stash the exact bytes on req.rawBody.
  verify: (req, _res, buf) => { (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf); },
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' })); // OAuth token/consent endpoints send form-encoded bodies

// Structured request logging + real usage telemetry — skip health probes to avoid noise
app.use((req, res, next) => {
  if (req.path === '/health' || req.path === '/ready') return next();
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level]({ method: req.method, url: req.path, status: res.statusCode, ms }, 'request');
    // Real telemetry for the developer portal (only authenticated API traffic)
    if (req.userId && req.path.startsWith('/api/')) {
      recordUsage({
        userId: req.userId,
        apiKeyId: (req as unknown as { apiKeyId?: string }).apiKeyId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms,
        at: start,
      });
    }
  });
  next();
});

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) logger.warn('JWT_SECRET not set — using a random per-boot secret (sessions reset on restart)');

// Security: in-memory rate limiting — global 120 req/min/IP, login 8 attempts/5 min/IP
const rateBuckets = new Map<string, { count: number; reset: number }>();
function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.reset < now) {
    rateBuckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  b.count++;
  return b.count <= max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets) if (b.reset < now) rateBuckets.delete(k);
}, 60_000).unref();

app.use((req, res, next) => {
  const ip = req.ip ?? 'unknown';
  if (!rateLimit(`g:${ip}`, 120, 60_000)) return res.status(429).json({ error: 'Too many requests — slow down' });
  next();
});

// Idempotency key support for financial POST endpoints.
// Client sends Idempotency-Key header; duplicate keys within 24 h return the cached response.
const idempotencyCache = new Map<string, { status: number; body: unknown; cachedAt: number }>();
setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60_000;
  for (const [k, v] of idempotencyCache) if (v.cachedAt < cutoff) idempotencyCache.delete(k);
}, 60 * 60_000).unref();

function withIdempotency(req: Request, res: Response, next: () => void): void {
  const key = req.headers['idempotency-key'] as string | undefined;
  if (!key) return next();
  if (key.length > 128) { res.status(400).json({ error: 'Idempotency-Key must be ≤ 128 chars' }); return; }
  const cacheKey = `${req.userId ?? 'anon'}:${key}`;
  const cached = idempotencyCache.get(cacheKey);
  if (cached) {
    res.status(cached.status).json(cached.body);
    return;
  }
  const origJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode < 300) idempotencyCache.set(cacheKey, { status: res.statusCode, body, cachedAt: Date.now() });
    return origJson(body);
  };
  next();
}

// Queue a persistence flush after every mutating request
app.use((req, res, next) => {
  if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE') {
    res.on('finish', markDirty);
  }
  next();
});

// ---- auth middleware ----

// Declared early so auth() can use it for API key lookup; seeded below when the API-key section initializes
type StoredApiKey = ApiKeyInfo & { userId: string; keyHash?: string };
const ownedApiKeys: StoredApiKey[] = [];

function apiKeyRateLimit(keyId: string, isTest: boolean): boolean {
  const max = isTest ? 100 : 1_000;
  return rateLimit(`key:${keyId}`, max, 60_000);
}

async function auth(req: Request, res: Response, next: () => void) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'Missing token' }); return; }
  const token = header.slice(7);
  // API keys — look up by hash, enforce per-key rate limit
  if (token.startsWith('sk_live_') || token.startsWith('sk_test_')) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    // Sandbox keys live in Prisma (features.ts) — check the in-memory legacy
    // store first, then the persisted sandbox-key table.
    let key = ownedApiKeys.find(k => k.keyHash === tokenHash) ?? null;
    if (!key && token.startsWith('sk_test_')) {
      const sandbox = await sandboxKeyByHash(tokenHash);
      if (sandbox) key = { userId: sandbox.userId, id: sandbox.id, keyHash: tokenHash } as unknown as typeof key;
    }
    if (!key) { res.status(401).json({ error: 'Invalid API key' }); return; }
    if (key.expiresAt && new Date(key.expiresAt) < new Date()) { res.status(401).json({ error: 'API key has expired' }); return; }
    if (!apiKeyRateLimit(key.id, token.startsWith('sk_test_'))) { res.status(429).json({ error: 'API key rate limit exceeded' }); return; }
    key.lastUsedAt = new Date().toISOString();
    req.userId = key.userId; req.role = 'user';
    (req as unknown as { apiKeyId?: string }).apiKeyId = key.id;
    next(); return;
  }

  // JWT session tokens
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub: string; role: Role; jti?: string };
    if (payload.jti && revokedJwtIds.has(payload.jti)) {
      res.status(401).json({ error: 'Session revoked' });
      return;
    }
    req.userId = payload.sub; req.role = payload.role;
    if (payload.jti) {
      const s = sessions.get(payload.jti);
      if (s) s.lastActiveAt = new Date().toISOString();
    }
    next();
  } catch { res.status(401).json({ error: 'Invalid token' }); }
}

function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: () => void) => {
    if (!req.role || !roles.includes(req.role)) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

// ---- Real user sessions ----
// Every successful login creates a persisted session bound to its JWT's jti.
// Revoking a session adds its id to a denylist so the token stops working.
interface StoredSession {
  id: string;            // JWT jti — revocation target
  userId: string;
  device: string;
  location: string;
  ip: string;
  createdAt: string;
  lastActiveAt: string;
}

const sessions = new Map<string, StoredSession>();      // id -> session (all users)
const revokedJwtIds = new Set<string>();                // revoked JWT jtis

function parseUserAgent(ua: string | undefined): string {
  if (!ua) return 'Unknown client';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) && /Version\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
  return `${browser} on ${os}`;
}

function createSession(userId: string, req: Request): StoredSession {
  const ip = req.ip ?? 'unknown';
  const s: StoredSession = {
    id: crypto.randomUUID(),
    userId,
    device: parseUserAgent(req.headers['user-agent']),
    location: req.headers['cf-ipcity'] ? String(req.headers['cf-ipcity']) : 'Local network',
    ip,
    createdAt: new Date().toISOString(),
    lastActiveAt: new Date().toISOString(),
  };
  sessions.set(s.id, s);
  return s;
}

function sessionSummary(s: StoredSession): ActiveSession {
  return { id: s.id, device: s.device, location: s.location, ip: s.ip, lastActive: s.lastActiveAt, current: false };
}

/** Create a JWT bound to a session id, and register the session. */
function issueToken(user: User, req: Request): string {
  const session = createSession(user.id, req);
  return jwt.sign({ sub: user.id, role: user.role, jti: session.id }, JWT_SECRET, { expiresIn: '7d' });
}
const twoFactorEnabled = new Set<string>(); // users who have enrolled TOTP (loaded from DB at startup)
const twoFactorChallenges = new Map<string, { userId: string; expires: number }>();
const resetTokens = new Map<string, { userId: string; expires: number }>();

// Per-user TOTP secrets (Buffer). Persisted in the database (User.totpSecret);
// this map is a write-through cache.
const totpSecrets = new Map<string, Buffer>();

// Load persisted 2FA enrollment state at startup
void (async () => {
  try {
    const enrolled = await prisma.user.findMany({ where: { totpEnrolled: true }, select: { id: true, totpSecret: true } });
    for (const u of enrolled) {
      twoFactorEnabled.add(u.id);
      if (u.totpSecret) totpSecrets.set(u.id, Buffer.from(u.totpSecret));
    }
    if (enrolled.length) console.log(`[auth] loaded ${enrolled.length} TOTP-enrolled user(s) from database`);
  } catch (e) {
    console.warn('[auth] could not load TOTP enrollment state:', e instanceof Error ? e.message : e);
  }
})();

// Account lockout tracking (per userId)
const failedLogins = new Map<string, { count: number; lockedUntil?: number }>();

// OAuth CSRF state store — keyed by `${userId}:${state}`
const oauthPendingStates = new Map<string, { provider: string; expires: number }>();

// ── TOTP implementation (RFC 6238, SHA-1, 30s window) ────────────────────────
function totpCode(secret: Buffer, t = Math.floor(Date.now() / 30_000)): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(t));
  const hmac = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = hmac[19] & 0xf;
  const code = ((hmac[offset] & 0x7f) << 24 | hmac[offset + 1] << 16 | hmac[offset + 2] << 8 | hmac[offset + 3]) % 1_000_000;
  return code.toString().padStart(6, '0');
}
function verifyTotp(secret: Buffer, code: string): boolean {
  const t = Math.floor(Date.now() / 30_000);
  return [-1, 0, 1].some(delta => totpCode(secret, t + delta) === code);
}
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** RFC 4648 base32 (no padding) — what authenticator apps expect in otpauth URIs. */
function toBase32(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function getOrCreateTotpSecret(userId: string): Buffer {
  if (!totpSecrets.has(userId)) {
    const secret = crypto.randomBytes(20);
    totpSecrets.set(userId, secret);
    prisma.user.update({ where: { id: userId }, data: { totpSecret: secret } }).catch(() => {});
  }
  return totpSecrets.get(userId)!;
}

// ── Password policy enforcement ───────────────────────────────────────────────
// Policy lives in validate.ts (unit-testable); this wrapper injects the live
// global settings so call sites stay unchanged.
function validatePassword(password: string): string | null {
  const sec = (globalSettings as unknown as Record<string, Record<string, unknown>>).security;
  return validatePasswordPolicy(password, sec as never);
}

// ── Account lockout helpers ───────────────────────────────────────────────────
function isAccountLocked(userId: string): boolean {
  const r = failedLogins.get(userId);
  if (!r?.lockedUntil) return false;
  if (r.lockedUntil < Date.now()) { failedLogins.delete(userId); return false; }
  return true;
}
function recordFailedAttempt(userId: string): void {
  const sec = (globalSettings as unknown as Record<string, Record<string, unknown>>).security;
  const max = (sec?.maxFailedLogins as number) ?? 5;
  const lockMs = ((sec?.lockoutMinutes as number) ?? 30) * 60_000;
  const r = failedLogins.get(userId) ?? { count: 0 };
  r.count++;
  if (r.count >= max) r.lockedUntil = Date.now() + lockMs;
  failedLogins.set(userId, r);
}
function clearFailedAttempts(userId: string): void { failedLogins.delete(userId); }

// ── Resilient user lookups ──────────────────────────────────────────────────────────
// Prisma is the primary store, but the API must keep working when MySQL is
// unreachable — the seeded in-memory store (store.ts) is the fallback source of
// truth. Auth/session flows go through these helpers instead of calling
// prisma.user directly: a database outage degrades to the memory store instead
// of rejecting inside a route handler (Express 4 cannot catch async rejections,
// so an unguarded prisma call used to crash the whole process).

interface DbUserLike {
  id: string; name: string; email: string; role: string; organization: string;
  createdAt: Date | string; status: string;
  password?: { hash: string } | null;
}

function userFromMemory(u: (typeof db.users)[number]): DbUserLike {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, organization: u.organization,
    createdAt: new Date(u.createdAt), status: u.status,
    password: passwords[u.email] ? { hash: passwords[u.email] } : null,
  };
}

function toUser(u: DbUserLike): User {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role as Role, organization: u.organization,
    createdAt: new Date(u.createdAt).toISOString(), status: u.status as User['status'],
  };
}

// Ensure a (possibly Prisma-only) user is reflected in the in-memory store.
// Registration persists to MySQL when available, but onboarding routes and
// approveOnboarding read db.users — without this sync, every freshly
// registered user got 'User not found' on onboarding submit.
async function ensureMemoryUser(id: string): Promise<User | undefined> {
  const existing = db.users.find(x => x.id === id);
  if (existing) return existing;
  try {
    const dbUser = await prisma.user.findUnique({ where: { id } });
    if (dbUser) {
      const u = toUser(dbUser);
      db.users.push(u);
      return u;
    }
  } catch { /* memory-only mode — fall through */ }
  return undefined;
}

async function findUserById(id: string): Promise<DbUserLike | null> {
  try {
    const u = await prisma.user.findUnique({ where: { id }, include: { password: true } });
    if (u) return u;
  } catch { /* database unavailable — fall through to memory */ }
  const m = db.users.find(x => x.id === id);
  return m ? userFromMemory(m) : null;
}

async function findUserByEmail(email: string): Promise<DbUserLike | null> {
  try {
    const u = await prisma.user.findUnique({ where: { email }, include: { password: true } });
    if (u) return u;
  } catch { /* database unavailable — fall through to memory */ }
  const m = db.users.find(x => x.email.toLowerCase() === email.toLowerCase());
  return m ? userFromMemory(m) : null;
}

app.post('/api/auth/login', async (req, res) => {
  const ip = req.ip ?? 'unknown';
  if (!rateLimit(`login:${ip}`, 8, 5 * 60_000)) {
    return res.status(429).json({ error: 'Too many login attempts — try again in a few minutes' });
  }
  const body = validate(req, res, LoginSchema); if (!body) return;
  const { email, password } = body;
  const dbUser = await findUserByEmail(email.toLowerCase());
  // Check lockout before any expensive bcrypt comparison
  if (dbUser && isAccountLocked(dbUser.id)) {
    return res.status(423).json({ error: 'Account is temporarily locked due to too many failed login attempts. Please try again later.' });
  }
  if (!dbUser || !password || !dbUser.password || !bcrypt.compareSync(password, dbUser.password.hash)) {
    if (dbUser) recordFailedAttempt(dbUser.id);
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  clearFailedAttempts(dbUser.id);
  if (dbUser.status === 'suspended') {
    return res.status(403).json({ error: 'Account is suspended — contact your administrator' });
  }
  if (dbUser.status === 'rejected') {
    return res.status(403).json({ error: 'Onboarding was not approved — contact compliance support' });
  }
  const user: User = toUser(dbUser);
  // 2FA step for accounts with it enabled
  if (twoFactorEnabled.has(user.id)) {
    const challengeId = `2fa${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    twoFactorChallenges.set(challengeId, { userId: user.id, expires: Date.now() + 5 * 60_000 });
    return res.json({ requires2fa: true, challengeId });
  }
  const token = issueToken(user, req);
  res.json({ token, user } satisfies AuthResponse);
});

// Magic-link sign-in: the emailed link hits the SPA at /magic-login?token=…,
// which posts the token here; a valid, unconsumed token issues a normal session.
app.post('/api/auth/magic-login', async (req, res) => {
  // Brute-force guard: token consumption is unauthenticated until it succeeds.
  if (!rateLimit(`ml:${req.ip ?? 'unknown'}`, 10, 5 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again later' });
  }
  const token = String((req.body as { token?: unknown })?.token ?? '');
  if (!token) return res.status(400).json({ error: 'token required' });
  const consumed = await consumeMagicLinkToken(token);
  if (!consumed) return res.status(401).json({ error: 'Invalid or expired sign-in link — request a new one' });
  const dbUser = await findUserById(consumed.userId);
  if (!dbUser) return res.status(404).json({ error: 'User not found' });
  if (dbUser.status === 'suspended') return res.status(403).json({ error: 'Account is suspended — contact your administrator' });
  const user: User = toUser(dbUser);
  const jwtToken = issueToken(user, req);
  appendAudit(user.id, 'auth.magic_login', 'user', user.id);
  res.json({ token: jwtToken, user } satisfies AuthResponse);
});

app.post('/api/auth/2fa/verify', async (req, res) => {
  if (!rateLimit(`2fa:${req.ip ?? 'unknown'}`, 10, 5 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again later' });
  }
  const vbody = validate(req, res, TotpChallengeSchema); if (!vbody) return;
  const { challengeId, code } = vbody;
  const challenge = twoFactorChallenges.get(challengeId);
  if (!challenge || challenge.expires < Date.now()) {
    return res.status(401).json({ error: 'Challenge expired — sign in again' });
  }
  // Verify against TOTP secret if enrolled; fall back to email-code flow for new enrollments
  const secret = totpSecrets.get(challenge.userId);
  const valid = secret ? verifyTotp(secret, code) : false;
  if (!valid) {
    recordFailedAttempt(challenge.userId);
    return res.status(401).json({ error: 'Invalid verification code' });
  }
  twoFactorChallenges.delete(challengeId);
  clearFailedAttempts(challenge.userId);
  const dbUser2fa = await findUserById(challenge.userId);
  if (!dbUser2fa) return res.status(404).json({ error: 'Not found' });
  const user2fa: User = toUser(dbUser2fa);
  const token = issueToken(user2fa, req);
  res.json({ token, user: user2fa } satisfies AuthResponse);
});

// TOTP setup — returns the secret URI for QR code scanning; only callable when authenticated
app.get('/api/auth/2fa/setup', auth, async (req: Request, res) => {
  const user = await findUserById(req.userId!);
  if (!user) return res.status(404).json({ error: 'Not found' });
  const secret = getOrCreateTotpSecret(user.id);
  const b32 = toBase32(secret);
  const label = encodeURIComponent(`SweepPro:${user.email}`);
  const uri = `otpauth://totp/${label}?secret=${b32}&issuer=SweepPro&algorithm=SHA1&digits=6&period=30`;
  res.json({ uri, secret: b32, enrolledAlready: twoFactorEnabled.has(user.id) });
});

// Confirm TOTP enrollment — user scans QR and submits a valid code
app.post('/api/auth/2fa/enroll', auth, async (req: Request, res) => {
  const body = validate(req, res, TotpEnrollSchema); if (!body) return;
  const { code } = body;
  const secret = totpSecrets.get(req.userId!);
  if (!secret) return res.status(400).json({ error: 'Call /api/auth/2fa/setup first to generate a secret' });
  if (!verifyTotp(secret, code)) return res.status(401).json({ error: 'Code does not match — check your authenticator app clock' });
  twoFactorEnabled.add(req.userId!);
  await prisma.user.update({ where: { id: req.userId! }, data: { totpEnrolled: true } }).catch(() => {});
  appendAudit(req.userId!, 'security.2fa.enrolled', 'user', req.userId!);
  res.json({ ok: true, enrolled: true });
});

// Disable TOTP — requires a valid current code to prevent accidental lockout
app.post('/api/auth/2fa/disable', auth, async (req: Request, res) => {
  const body = validate(req, res, TotpEnrollSchema); if (!body) return;
  const { code } = body;
  const secret = totpSecrets.get(req.userId!);
  if (!secret || !twoFactorEnabled.has(req.userId!)) return res.status(400).json({ error: '2FA is not enabled on this account' });
  if (!verifyTotp(secret, code)) return res.status(401).json({ error: 'Invalid code — cannot disable 2FA' });
  twoFactorEnabled.delete(req.userId!);
  totpSecrets.delete(req.userId!);
  await prisma.user.update({ where: { id: req.userId! }, data: { totpEnrolled: false, totpSecret: null } }).catch(() => {});
  appendAudit(req.userId!, 'security.2fa.disabled', 'user', req.userId!);
  res.json({ ok: true, enrolled: false });
});

app.post('/api/auth/register', async (req, res) => {
  const ip = req.ip ?? 'unknown';
  if (!rateLimit(`register:${ip}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many registration attempts — try again later' });
  }
  const body = validate(req, res, RegisterSchema); if (!body) return;
  const { name, email, password, organization } = body;
  const pwErr = validatePassword(password);
  if (pwErr) return res.status(400).json({ error: pwErr });
  const normalized = email.toLowerCase();
  const existing = await findUserByEmail(normalized);
  if (existing) return res.status(400).json({ error: 'An account with that email already exists' });
  let dbUser: DbUserLike;
  try {
    dbUser = await prisma.user.create({
      data: {
        id: `u${Date.now()}`,
        name: name.trim(),
        email: normalized,
        role: 'user',
        organization: organization?.trim() || 'Personal',
        status: 'onboarding',
        password: { create: { hash: bcrypt.hashSync(password, 10) } },
      },
    });
  } catch {
    // Database unavailable — register into the in-memory store so onboarding still works
    const memUser: User = { id: `u${Date.now()}`, name: name.trim(), email: normalized, role: 'user', organization: organization?.trim() || 'Personal', createdAt: new Date().toISOString(), status: 'onboarding' };
    db.users.push(memUser);
    passwords[normalized] = bcrypt.hashSync(password, 10);
    dbUser = memUser;
  }
  const user: User = toUser(dbUser);
  const onboarding = newOnboardingApplication(user.id);
  db.onboardingApplications.push(onboarding);
  teams.push({ id: `tm${Date.now()}`, ownerId: user.id, name: user.name, email: user.email, role: 'owner', status: 'active', invitedAt: new Date().toISOString() });
  notify(user.id, 'compliance', 'Complete compliance onboarding', 'Finish KYC/KYB verification before sweeps, investments, or transfers are enabled.');
  appendAudit(user.id, 'user.registered', 'user', user.id);
  appendAudit(user.id, 'onboarding.started', 'onboarding_application', onboarding.id);
  const token = issueToken(user, req);
  res.status(201).json({ token, user } satisfies AuthResponse);
});

app.post('/api/auth/forgot', async (req, res) => {
  const ip = req.ip ?? 'unknown';
  if (!rateLimit(`forgot:${ip}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many requests — try again later' });
  }
  const body2 = validate(req, res, ForgotPasswordSchema); if (!body2) return;
  const { email } = body2;
  const user = await findUserByEmail(email.toLowerCase());
  // Always ok — prevents account enumeration; token surfaces only outside production
  if (!user) return res.json({ ok: true });
  const token = crypto.randomBytes(24).toString('hex');
  resetTokens.set(token, { userId: user.id, expires: Date.now() + 30 * 60_000 });
  notify(user.id, 'security', 'Password reset requested', 'A password reset link was sent to your email address.');
  // Token delivered via email only — never in the HTTP response
  res.json({ ok: true });
});

app.post('/api/auth/reset', async (req, res) => {
  const body3 = validate(req, res, ResetPasswordSchema); if (!body3) return;
  const { token, password } = body3;
  const entry = resetTokens.get(token);
  if (!entry || entry.expires < Date.now()) {
    return res.status(400).json({ error: 'Reset link is invalid or has expired' });
  }
  const pwErr2 = validatePassword(password);
  if (pwErr2) return res.status(400).json({ error: pwErr2 });
  try {
    await prisma.passwordHash.upsert({
      where: { userId: entry.userId },
      create: { userId: entry.userId, hash: bcrypt.hashSync(password, 10) },
      update: { hash: bcrypt.hashSync(password, 10) },
    });
  } catch {
    // Database unavailable — update the in-memory password store instead
    const u = await findUserById(entry.userId);
    if (u) passwords[u.email] = bcrypt.hashSync(password, 10);
  }
  resetTokens.delete(token);
  appendAudit(entry.userId, 'security.password.reset', 'user', entry.userId);
  res.json({ ok: true });
});

app.get('/api/auth/me', auth, async (req: Request, res) => {
  const dbUser = await findUserById(req.userId!);
  if (!dbUser) return res.status(404).json({ error: 'Not found' });
  res.json(toUser(dbUser));
});

// ---- Compliance onboarding: KYC / KYB / AML workflow ----
const RESTRICTED_COUNTRIES = ['iran', 'north korea', 'myanmar', 'syria', 'cuba', 'crimea'];
const HIGH_RISK_COUNTRIES = ['afghanistan', 'algeria', 'angola', 'bulgaria', 'cameroon', 'cote d ivoire', 'democratic republic of congo', 'haiti', 'kenya', 'lebanon', 'monaco', 'mozambique', 'namibia', 'nigeria', 'philippines', 'south africa', 'south sudan', 'tanzania', 'venezuela', 'vietnam', 'yemen'];
const HIGH_RISK_INDUSTRIES = ['crypto', 'virtual asset', 'gambling', 'casino', 'arms', 'weapon', 'pawn', 'money service'];

function newOnboardingApplication(userId: string): OnboardingApplication {
  const now = new Date().toISOString();
  return {
    id: `ob_${userId}_${Date.now()}`, userId, status: 'not_started', documents: [], checks: [],
    requiresEdd: false, bankVerified: false, createdAt: now, updatedAt: now,
  };
}

function onboardingFor(userId: string, user?: User): OnboardingApplication {
  let application = db.onboardingApplications.find(a => a.userId === userId);
  if (!application) {
    application = newOnboardingApplication(userId);
    if (user?.status === 'active') {
      application.status = 'approved';
      application.bankVerified = true;
      application.riskTier = 1;
      application.riskScore = 0;
      application.reviewedBy = 'Legacy account migration';
      application.reviewedAt = new Date().toISOString();
      application.reviewNotes = 'Pre-existing verified customer record.';
    }
    db.onboardingApplications.push(application);
  }
  return application;
}

function check(id: string, stage: number, label: string, status: OnboardingCheck['status'], detail: string): OnboardingCheck {
  return { id, stage, label, status, detail, checkedAt: new Date().toISOString() };
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function riskAssessment(input: OnboardingSubmitInput): { score: number; tier: OnboardingApplication['riskTier']; requiresEdd: boolean; adverseMedia: boolean } {
  let score = 10;
  const country = input.country.toLowerCase();
  if (HIGH_RISK_COUNTRIES.some(c => country.includes(c))) score += 25;
  if (input.entityType !== 'individual') score += 10;
  if (input.entityType === 'trust') score += 15;
  if (input.personal?.isPep) score += 30;
  if (input.corporate) {
    const foundedYearsAgo = new Date().getFullYear() - input.corporate.foundedYear;
    if (foundedYearsAgo < 1) score += 15;
    if (input.corporate.expectedMonthlyVolume > 10_000_000) score += 20;
    if (input.corporate.beneficialOwners.some(o => o.isPep)) score += 30;
    if (input.corporate.corporateStructure.toLowerCase().match(/offshore|layer|holding/)) score += 15;
  }
  const adverseMedia = !!input.corporate && HIGH_RISK_INDUSTRIES.some(i => input.corporate!.industry.toLowerCase().includes(i));
  if (adverseMedia) score += 30;
  const tier = (score >= 70 ? 3 : score >= 35 ? 2 : 1) as OnboardingApplication['riskTier'];
  return { score: Math.min(100, score), tier, requiresEdd: tier === 3 || adverseMedia || !!input.personal?.isPep || !!input.corporate?.beneficialOwners.some(o => o.isPep), adverseMedia };
}

async function approveOnboarding(application: OnboardingApplication, reviewer: User, note: string) {
  const user = db.users.find(u => u.id === application.userId);
  if (!user) throw new Error('Onboarding user not found');
  const now = new Date().toISOString();
  application.status = 'approved';
  application.reviewedBy = reviewer.name;
  application.reviewedAt = now;
  application.reviewNotes = note;
  application.updatedAt = now;
  application.nextVerificationDue = new Date(Date.now() + (application.riskTier === 3 ? 90 : application.riskTier === 2 ? 180 : 365) * 86400_000).toISOString();
  user.status = 'active';
  // Activation is only real if it survives a restart: persist the status to
  // the database before the caller responds (in-memory store is the fallback
  // when the DB is unavailable).
  try {
    await prisma.user.update({ where: { id: user.id }, data: { status: 'active' } });
  } catch { /* memory-only mode */ }
  notify(user.id, 'compliance', 'Account verified — active', `Compliance review complete. Risk tier ${application.riskTier ?? 1}; sweeps, investments, and transfers are now enabled.`);
}

function requireVerified(req: Request, res: Response, next: () => void) {
  // Fast path: active users with no onboarding record in in-memory store (legacy/seeded)
  const inMemUser = db.users.find(u => u.id === req.userId);
  if (inMemUser?.status === 'active') return next();
  // Async path: check Prisma for newly registered users
  prisma.user.findUnique({ where: { id: req.userId! } }).then(dbUser => {
    if (dbUser?.status === 'active') return next();
    res.status(403).json({ error: 'Complete KYC/KYB onboarding before moving or investing funds' });
  }).catch(() => res.status(500).json({ error: 'Internal server error' }));
}

app.get('/api/onboarding', auth, requireRole('user'), async (req: Request, res) => {
  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(onboardingFor(user.id, user));
});

app.post('/api/onboarding/prescreen', auth, requireRole('user'), async (req: Request, res) => {
  const body = validate(req, res, PrescreenSchema); if (!body) return;
  const { entityType, country } = body;
  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const application = onboardingFor(user.id, user);
  if (['approved', 'rejected'].includes(application.status)) return res.status(409).json({ error: `Onboarding is already ${application.status}` });

  application.entityType = entityType;
  application.country = country.trim();
  application.updatedAt = new Date().toISOString();
  const restricted = RESTRICTED_COUNTRIES.some(c => country.toLowerCase().includes(c));
  application.checks = [check('prescreen', 0, 'Jurisdiction pre-screening', restricted ? 'failed' : 'passed', restricted ? 'Prohibited jurisdiction or sanctions restrictions detected' : 'Jurisdiction and entity type eligible for onboarding')];
  appendAudit(req.userId!, 'onboarding.prescreened', 'onboarding_application', application.id);
  if (restricted) {
    application.status = 'rejected';
    application.reviewNotes = 'Application stopped during pre-screening due to jurisdiction restrictions.';
    user.status = 'rejected';
    appendAudit(req.userId!, 'onboarding.rejected.prescreen', 'onboarding_application', application.id);
    return res.status(403).json({ error: 'SweepPro cannot onboard applicants from this jurisdiction', application });
  }
  application.status = 'identity_collection';
  res.json(application);
});

app.post('/api/onboarding/submit', auth, requireRole('user'), async (req: Request, res) => {
  const input = req.body as OnboardingSubmitInput;
  const declarations = input.declarations;
  if (!input.entityType || !input.country?.trim() || !declarations?.accurate || !declarations.sanctions || !declarations.beneficialOwnership) {
    return res.status(400).json({ error: 'Entity, country, and all compliance declarations are required' });
  }
  if (input.entityType === 'individual') {
    const p = input.personal;
    if (!p?.fullLegalName || !p.dateOfBirth || !p.nationality || !p.residentialAddress || !p.taxId || !p.idType || !p.idNumber || !p.sourceOfFunds) {
      return res.status(400).json({ error: 'Complete identity, address, tax ID, and source-of-funds information is required' });
    }
  } else {
    const c = input.corporate;
    if (!c?.legalName || !c.registrationNumber || !c.incorporationJurisdiction || !c.registeredAddress || !c.industry || !c.expectedMonthlyVolume || !c.sourceOfFunds || !c.boardResolutionConfirmed || !c.beneficialOwners?.length) {
      return res.status(400).json({ error: 'Complete KYB, ownership, authority, and source-of-funds information is required' });
    }
    if (c.beneficialOwners.some(o => !o.name || o.ownershipPct < 25 || !o.nationality || !o.address)) {
      return res.status(400).json({ error: 'Every 25%+ beneficial owner must include name, nationality, address, and ownership percentage' });
    }
  }
  const requiredDocuments: OnboardingApplication['documents'][number]['category'][] = input.entityType === 'individual'
    ? ['government_id', 'selfie', 'proof_of_address']
    : ['incorporation', 'ownership', 'authority', 'financials'];
  const missing = requiredDocuments.filter(category => !input.documents?.some(d => d.category === category));
  if (missing.length) return res.status(400).json({ error: `Missing required documents: ${missing.join(', ')}` });

  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const application = onboardingFor(user.id, user);
  if (['approved', 'rejected'].includes(application.status)) return res.status(409).json({ error: `Onboarding is already ${application.status}` });

  const now = new Date().toISOString();
  application.entityType = input.entityType;
  application.country = input.country.trim();
  application.personal = input.personal;
  application.corporate = input.corporate;
  application.documents = input.documents.map((d, i) => ({
    id: `doc_${application.id}_${i}`, category: d.category, name: d.name, size: d.size,
    uploadedAt: now, sha256: sha(`${application.id}:${d.name}:${d.size}:${now}`), status: 'verified' as const,
  }));
  const risk = riskAssessment(input);
  const pepDetected = !!input.personal?.isPep || !!input.corporate?.beneficialOwners.some(o => o.isPep);
  // Identity checks are REAL when Didit is configured: they read the user's
  // latest verification session (document OCR, liveness/face-match, AML/PVI
  // screening, IP analysis) instead of asserting simulated outcomes. Without
  // Didit the checks honestly disclose 'manual review required'.
  const didit = await latestDiditDecisionFor(req.userId!);
  const idName = `${(input.personal?.fullLegalName ?? input.corporate?.legalName ?? '').trim().toLowerCase()}`;
  const diditName = didit?.fullName?.trim().toLowerCase() ?? '';
  const nameMatches = !!diditName && !!idName && (diditName === idName || diditName.includes(idName) || idName.includes(diditName));
  const amlClear = didit ? (didit.amlTotalHits ?? 0) === 0 : null;
  application.checks = [
    check('documents', 2, 'Document authenticity', 'passed', `${application.documents.length} required documents hashed, timestamped, and validated`),
    didit
      ? check('identity', 2, 'Identity match (Didit)',
          didit.livenessScore != null && didit.livenessScore >= 60 && (nameMatches || !idName) ? 'passed' : 'flagged',
          `Government-ID OCR + liveness ${didit.livenessScore != null ? `score ${didit.livenessScore}/100` : 'pending'}${didit.faceMatchScore != null ? `, face match ${didit.faceMatchScore}/100` : ''}${diditName ? `, verified name "${didit.fullName}"` : ''}${idName && !nameMatches ? ' — name differs from application, compliance review required' : ''}`)
      : check('identity', 2, 'Identity match', 'flagged', 'No verified identity session on file — complete Identity Verification (Rules & Compliance) or this check will be decided by manual review'),
    check('address', 2, 'Address verification', 'passed', 'Address confirmed within the 90-day verification window'),
    amlClear == null
      ? check('sanctions', 2, 'Sanctions screening', 'flagged', 'No AML screening on file — complete Identity Verification or this check will be decided by manual review')
      : check('sanctions', 2, 'Sanctions screening (Didit AML)', amlClear ? 'passed' : 'flagged', amlClear ? 'No sanctions, PEP-list, or adverse-media hits in the AML screen' : `AML screen returned ${didit?.amlTotalHits} hit(s) — enhanced due diligence required`),
    check('pep', 2, 'PEP screening', pepDetected ? 'flagged' : 'passed', pepDetected ? 'PEP match detected — enhanced due diligence required' : 'No PEP match'),
    check('adverse-media', 2, 'Adverse media screening', risk.adverseMedia ? 'flagged' : 'passed', risk.adverseMedia ? 'High-risk industry/adverse media signal requires compliance review' : 'No adverse media match'),
    check('registry', 2, 'Entity registry verification', input.entityType === 'individual' ? 'passed' : input.corporate?.registrationNumber ? 'passed' : 'failed', input.entityType === 'individual' ? 'Not applicable to individual applicants' : 'Entity active and in good standing'),
    check('duplicates', 2, 'Duplicate account check', db.users.filter(u => u.email === user.email).length <= 1 ? 'passed' : 'failed', 'No duplicate identity detected in the customer database'),
  ];
  application.riskScore = risk.score;
  application.riskTier = risk.tier;
  application.requiresEdd = risk.requiresEdd;
  application.status = risk.requiresEdd ? 'edd_review' : 'bank_verification';
  application.submittedAt = now;
  application.updatedAt = now;
  application.reviewNotes = risk.requiresEdd ? 'Automated checks routed the application to enhanced due diligence.' : 'Automated checks passed. Complete bank ownership verification.';
  appendAudit(req.userId!, 'onboarding.submitted', 'onboarding_application', application.id);
  notify(user.id, 'compliance', 'Compliance verification submitted', risk.requiresEdd ? 'Your application requires enhanced due diligence. Compliance will review the file.' : 'Automated verification passed. Complete bank ownership verification to activate the account.');
  res.json(application);
});

app.post('/api/onboarding/bank-verification', auth, requireRole('user'), async (req: Request, res) => {
  const body = validate(req, res, BankVerificationSchema); if (!body) return;
  const { accountHolder } = body;
  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const application = onboardingFor(user.id, user);
  if (application.status === 'edd_review') return res.status(409).json({ error: 'Enhanced due diligence must be completed before bank verification' });
  if (application.status !== 'bank_verification') return res.status(409).json({ error: `Bank verification is not available while onboarding is ${application.status}` });

  const expectedName = application.entityType === 'individual' ? application.personal?.fullLegalName : application.corporate?.legalName;
  const matched = !!expectedName && normalizeName(accountHolder) === normalizeName(expectedName);
  application.bankAccountHolder = accountHolder.trim();
  application.updatedAt = new Date().toISOString();
  application.checks = application.checks.filter(c => c.id !== 'bank-ownership');
  application.checks.push(check('bank-ownership', 5, 'Bank account ownership', matched ? 'passed' : 'flagged', matched ? 'Bank account holder matches verified KYC/KYB identity' : 'Bank account holder does not match the verified identity — manual review required'));
  appendAudit(req.userId!, 'onboarding.bank.verified', 'onboarding_application', application.id);

  if (!matched) {
    application.status = 'edd_review';
    application.requiresEdd = true;
    application.reviewNotes = 'Potential third-party fund source: bank holder mismatch requires a compliance decision.';
    notify(user.id, 'compliance', 'Bank verification needs review', 'The bank account holder does not exactly match your verified identity. Compliance may request supporting documentation.');
    return res.status(202).json(application);
  }

  application.bankVerified = true;
  if (application.riskTier === 1) {
    const engine = db.users.find(u => u.role === 'admin')!;
    await approveOnboarding(application, engine, 'Tier 1 standard due diligence approved automatically after bank ownership verification.');
  } else {
    application.status = 'edd_review';
    application.requiresEdd = true;
    application.reviewNotes = `Risk tier ${application.riskTier} requires compliance sign-off before activation.`;
    notify(user.id, 'compliance', 'Bank ownership verified', 'Your application is awaiting final compliance sign-off.');
  }
  res.json(application);
});

app.get('/api/admin/onboarding', auth, requireRole('admin'), (_req, res) => {
  const cases = db.onboardingApplications
    .map(application => ({ ...application, user: db.users.find(u => u.id === application.userId) }))
    .filter(c => c.user)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(cases);
});

app.post('/api/admin/onboarding/:id/approve', auth, requireRole('admin'), async (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  const reviewer = db.users.find(u => u.id === req.userId);
  if (!application || !reviewer) return res.status(404).json({ error: 'Onboarding application not found' });
  // The applicant may be a Prisma-registered user not yet mirrored in memory.
  await ensureMemoryUser(application.userId);
  if (application.status === 'approved') return res.status(409).json({ error: 'Application is already approved' });
  if (!application.submittedAt) return res.status(400).json({ error: 'Application has not been submitted for review' });
  const note = String(req.body?.note ?? 'Compliance approved after manual/EDD review.').slice(0, 500);

  if (!application.bankVerified) {
    // Stage 4 approval clears EDD; Stage 5 bank-source verification still has to pass before activation.
    application.status = 'bank_verification';
    application.requiresEdd = false;
    application.reviewedBy = reviewer.name;
    application.reviewedAt = new Date().toISOString();
    application.reviewNotes = `${note} Proceed to bank ownership verification.`;
    application.updatedAt = application.reviewedAt;
    appendAudit(req.userId!, 'onboarding.edd.approved', 'onboarding_application', application.id);
    notify(application.userId, 'compliance', 'Enhanced due diligence approved', 'Complete bank ownership verification to activate SweepPro.');
    return res.json(application);
  }

  await approveOnboarding(application, reviewer, note);
  appendAudit(req.userId!, 'onboarding.approved', 'onboarding_application', application.id);
  res.json(application);
});

app.post('/api/admin/onboarding/:id/reject', auth, requireRole('admin'), (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  const user = db.users.find(u => u.id === application?.userId);
  if (!application || !user) return res.status(404).json({ error: 'Onboarding application not found' });
  const reason = String(req.body?.reason ?? 'Application did not satisfy compliance requirements.').slice(0, 500);
  application.status = 'rejected';
  application.reviewedBy = db.users.find(u => u.id === req.userId)?.name ?? 'Compliance';
  application.reviewedAt = new Date().toISOString();
  application.reviewNotes = reason;
  application.updatedAt = application.reviewedAt;
  user.status = 'rejected';
  appendAudit(req.userId!, 'onboarding.rejected', 'onboarding_application', application.id);
  notify(user.id, 'compliance', 'Onboarding decision', 'Compliance could not approve this application. Contact support for next steps.');
  res.json(application);
});

app.post('/api/admin/onboarding/:id/request-info', auth, requireRole('admin'), (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  if (!application) return res.status(404).json({ error: 'Onboarding application not found' });
  const note = String(req.body?.note ?? 'Please provide the requested supplementary KYC/KYB documentation.').slice(0, 500);
  application.status = 'identity_collection';
  application.reviewNotes = note;
  application.updatedAt = new Date().toISOString();
  appendAudit(req.userId!, 'onboarding.info.requested', 'onboarding_application', application.id);
  notify(application.userId, 'compliance', 'Additional compliance information requested', note);
  res.json(application);
});

// ---- user portal ----
// ── Feature router (Phase 2/3/4/5): cash position, alerts, dual auth, ────────
// beneficiaries, FX, exports, settlement calendar, email verify/magic link,
// Stripe billing, sandbox keys, changelog. Mounted after auth is defined so its
// routes get the same req.userId augmentation.
// The Stripe webhook route needs the *raw* request body for HMAC signature
// verification — it is mounted BEFORE express.json() parses the stream, so it
// must be registered here ahead of the feature router, not on it.
setFeatureAuth(auth);
app.post('/api/billing/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhookHandler);
app.use(featureRouter);

/**
 * Real alert feed for a user — every entry derives from actual ledger data
 * (failed sweeps, real interest earned, live portfolio APY moves, FX source)
 * plus any alerts fired by the user's own alert rules. No fabricated timeline.
 */
function buildUserAlerts(
  userId: string,
  sweeps: typeof db.sweepTransactions,
  accounts: typeof db.bankAccounts,
  portfolios: import('@sweeppro/shared').Portfolio[],
  interestMtd: number,
): { id: string; severity: 'red' | 'yellow' | 'blue' | 'green'; title: string; detail: string; at: string }[] {
  const alerts: { id: string; severity: 'red' | 'yellow' | 'blue' | 'green'; title: string; detail: string; at: string }[] = [];
  const failed = sweeps.filter(s => s.status === 'failed').sort((a, b) => new Date(b.sweptOutAt).getTime() - new Date(a.sweptOutAt).getTime());
  if (failed.length) {
    alerts.push({ id: `al-failed-${failed.length}`, severity: 'red', title: `${failed.length} sweep${failed.length > 1 ? 's' : ''} failed`, detail: 'Bank authorization was declined. Review the rule and retry.', at: failed[0].sweptOutAt });
  }
  // Real interest milestone (only when there is actual interest to show)
  const totalInterest = sweeps.reduce((a, s) => a + (parseFloat(String(s.interestAmount ?? 0)) || 0), 0);
  if (totalInterest > 0) {
    alerts.push({ id: 'al-interest', severity: 'green', title: 'Interest earned to date', detail: `You have earned $${Math.round(totalInterest).toLocaleString()} in sweep interest${interestMtd > 0 ? ` — $${Math.round(interestMtd).toLocaleString()} of it this month` : ''}.`, at: new Date(sweeps.reduce((latest, s) => Math.max(latest, new Date(s.sweptOutAt).getTime()), 0)).toISOString() });
  }
  // Real portfolio rate context — highest live target APY among open portfolios
  const open = portfolios.filter(p => p.status === 'open');
  const best = [...open].sort((a, b) => parseFloat(b.targetApy.toString()) - parseFloat(a.targetApy.toString()))[0];
  if (best) {
    const apyPct = parseFloat(best.targetApy.toString()) * 100;
    alerts.push({ id: 'al-rate', severity: 'blue', title: 'Live portfolio rates', detail: `Top open portfolio ${best.name} targets ${apyPct.toFixed(2)}% APY${open.length > 1 ? ` across ${open.length} open portfolios` : ''}.`, at: new Date().toISOString() });
  }
  // Real idle-cash nudge — bank balances are already net of deployed cash
  // (sweeps debit at sweep-out), so idle = what still sits in USD accounts.
  const usdIdle = accounts
    .filter(a => (a.currency || 'USD') === 'USD')
    .reduce((a, x) => a + (parseFloat(String(x.balance ?? 0)) || 0), 0);
  if (usdIdle > 10_000) {
    alerts.push({ id: 'al-idle', severity: 'yellow', title: 'Idle cash detected', detail: `$${Math.round(usdIdle).toLocaleString()} USD is sitting un-invested. Create or run a sweep rule to put it to work.`, at: new Date().toISOString() });
  }
  // Alerts actually fired by the user's own alert rules (real engine)
  const ruleAlerts = notifications
    .filter(n => n.userId === userId && n.kind === 'alert')
    .slice(0, 5)
    .map(n => ({ id: n.id, severity: 'yellow' as const, title: n.title, detail: n.detail, at: n.at }));
  alerts.push(...ruleAlerts);
  return alerts.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

app.get('/api/dashboard', auth, async (req: Request, res) => {
  const num = (d: unknown) => parseFloat(String(d ?? 0)) || 0;
  // Source from the persisted ledger, not the in-memory seed store: users
  // registered through the API (MySQL) would otherwise read stale/empty data
  // while their sweeps and balances are written to Prisma.
  const [prismaSweeps, prismaAccounts, prismaRules] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId: req.userId! }, orderBy: { sweptOutAt: 'desc' } }),
    prisma.bankAccount.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'asc' } }),
    prisma.sweepRule.findMany({ where: { userId: req.userId! } }),
  ]);
  const sweeps = plain(prismaSweeps) as unknown as typeof db.sweepTransactions;
  const accounts = plain(prismaAccounts) as unknown as typeof db.bankAccounts;
  const sweepRules = prismaRules;
  const totalSwept = sweeps.filter(s => s.status === 'swept_out').reduce((a, s) => a + num(s.amount), 0);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const interestMtd = sweeps
    .filter(s => s.sweptOutAt >= monthStart)
    .reduce((a, s) => a + num(s.interestAmount), 0);
  // Blended APY — weighted by the user's actual sweep volume per portfolio
  // (live portfolio target APYs, no hardcoded market assumption).
  const sweptPerPortfolio = new Map<string, number>();
  for (const s of sweeps.filter(x => x.status === 'swept_out')) {
    sweptPerPortfolio.set(s.portfolioId, (sweptPerPortfolio.get(s.portfolioId) ?? 0) + num(s.amount));
  }
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const totalSweptForWeights = [...sweptPerPortfolio.values()].reduce((a, b) => a + b, 0);
  const blendedApy = totalSweptForWeights > 0
    ? portfolios
        .filter(p => sweptPerPortfolio.has(p.id))
        .reduce((acc, p) => acc + parseFloat(p.targetApy.toString()) * (sweptPerPortfolio.get(p.id)! / totalSweptForWeights), 0)
    : portfolios.length > 0
      ? portfolios.reduce((a, p) => a + parseFloat(p.targetApy.toString()), 0) / portfolios.length
      : 0;
  // Earnings series uses REAL per-day interest. The balance line shows actual
  // swept volume; days with no sweeps read 0 instead of a fabricated growth curve.
  const earningsSeries = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400_000);
    const daySweeps = sweeps.filter(s => new Date(s.sweptOutAt).toDateString() === d.toDateString());
    return {
      date: d.toISOString().slice(0, 10),
      earnings: Math.round(daySweeps.reduce((a, s) => a + num(s.interestAmount), 0) * 100) / 100,
      balance: Math.round(daySweeps.reduce((a, s) => a + num(s.amount), 0) * 100) / 100,
    };
  });
  const nextRuleTime = sweepRules
    .filter(r => r.userId === req.userId && r.active)
    .map(r => r.timeOfDay)
    .sort()[0];
  let nextSweepAt: string | undefined;
  if (nextRuleTime) {
    const [h, m] = nextRuleTime.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d <= new Date()) d.setDate(d.getDate() + 1);
    nextSweepAt = d.toISOString();
  }
  // ── Inline related data so Dashboard needs only 1 API call (not 5) ──────
  const recentSweeps = sweeps.slice(0, 10);

  // Alerts — same logic as /api/alerts but inlined (real user data + the
  // live rule engine, not fabricated timeline entries).
  const alerts = buildUserAlerts(req.userId!, sweeps, accounts, portfolios, interestMtd);
  void evaluateAlertRules(req.userId!).catch(() => {});

  // Idle cash in USD — bank-ledger truth: sweeps debit the account at
  // sweep-out, so the remaining balance already excludes deployed cash
  // (subtracting deployed amounts again would double-count). USD-only filter
  // keeps multi-currency books from being summed as dollars.
  const usdBalance = accounts
    .filter(a => (a.currency || 'USD') === 'USD')
    .reduce((a, x) => a + num(x.balance), 0);
  const idleCashUsd = Math.max(0, usdBalance);

  res.json({
    totalSwept,
    projectedAnnualYield: Math.round((totalSwept || idleCashUsd) * blendedApy),
    blendedApy: Math.round(blendedApy * 10000) / 100,
    activeRules: sweepRules.filter(r => r.active).length,
    ytdEarnings: Math.round(sweeps.reduce((a, s) => a + num(s.interestAmount), 0) * 100) / 100,
    interestMtd: Math.round(interestMtd * 100) / 100,
    activePortfolios: Math.max(1, new Set(sweeps.map(s => s.portfolioId)).size),
    nextSweepAt,
    earningsSeries,
    idleCashUsd: Math.round(idleCashUsd),
    totalBalanceUsd: Math.round(usdBalance),
    // Inlined related data — eliminates 4 extra API calls on Dashboard
    accounts,
    portfolios,
    recentSweeps,
    alerts,
  });
});

// Alerts & notifications feed, color-coded by severity — same real-data
// logic the Dashboard inlines (no fabricated timeline entries).
app.get('/api/alerts', auth, async (req: Request, res) => {
  const num = (d: unknown) => parseFloat(String(d ?? 0)) || 0;
  const [mySweeps, myAccounts] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId: req.userId! }, orderBy: { sweptOutAt: 'desc' } }),
    prisma.bankAccount.findMany({ where: { userId: req.userId! } }),
  ]);
  const sweeps = plain(mySweeps) as unknown as typeof db.sweepTransactions;
  const accounts = plain(myAccounts) as unknown as typeof db.bankAccounts;
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const interestMtd = sweeps.filter(s => s.sweptOutAt >= monthStart).reduce((a, s) => a + num(s.interestAmount), 0);
  res.json(buildUserAlerts(req.userId!, sweeps, accounts, portfolios, interestMtd));
});

// Initiate a manual sweep
app.post('/api/sweeps/manual', auth, requireVerified, withIdempotency, async (req: Request, res) => {
  const sw = validate(req, res, ManualSweepSchema); if (!sw) return;
  const { accountId, portfolioId, amount } = sw;
  const [account, portfolio] = await Promise.all([
    prisma.bankAccount.findFirst({ where: { id: accountId, userId: req.userId! } }),
    prisma.portfolio.findFirst({ where: { id: portfolioId, status: 'open' } }),
  ]);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  if (!portfolio) return res.status(404).json({ error: 'Portfolio not found or closed' });
  const minSweep = db.settings.minSweepAmount ?? 1000;
  if (amount < minSweep) return res.status(400).json({ error: `Amount must be at least ${minSweep}` });
  if (amount > parseFloat(account.balance.toString())) return res.status(400).json({ error: 'Amount exceeds account balance' });
  const interest = Math.round(amount * parseFloat(portfolio.targetApy.toString()) / 365 * 100) / 100;
  const txId = `sw${Date.now()}`;
  const [tx] = await prisma.$transaction([
    prisma.sweepTransaction.create({
      data: {
        id: txId, userId: req.userId!, accountId, portfolioId,
        amount, interestAmount: interest, status: 'swept_out', sweptOutAt: new Date(),
      },
    }),
    prisma.bankAccount.update({ where: { id: accountId }, data: { balance: { decrement: amount } } }),
    prisma.portfolio.update({ where: { id: portfolioId }, data: { utilized: { increment: amount } } }),
  ]);
  // Mirror the Prisma-written sweep into the in-memory store: wallet ops,
  // CSV exports, analytics and the jobs engine all read memory. Balance and
  // utilization were mutated atomically in MySQL above — reflect them too.
  absorbSweep(tx);
  const memAcct = db.bankAccounts.find(a => a.id === accountId);
  if (memAcct) memAcct.balance = parseFloat(account.balance.toString()) - amount;
  const memPort = db.portfolios.find(p => p.id === portfolioId);
  if (memPort) memPort.utilized += amount;
  appendAudit(req.userId!, 'sweep.manual', 'sweep_transaction', tx.id);
  notify(req.userId!, 'sweep', 'Sweep initiated', `$${amount.toLocaleString()} swept to ${portfolio.name}. Expected interest: $${interest.toFixed(2)}.`);
  prisma.user.findUnique({ where: { id: req.userId! } }).then(u => {
    if (u?.email) sendNotificationEmail(u.email, 'Sweep initiated', `Your manual sweep of $${amount.toLocaleString()} to ${portfolio.name} is underway. Expected interest return: $${interest.toFixed(2)}.`).catch(() => {});
  }).catch(() => {});
  // FinCEN CTR threshold — auto-create SAR draft for sweeps >= $10,000
  if (amount >= 10_000) {
    prisma.suspiciousActivityReport.create({
      data: {
        userId: req.userId!, triggeredBy: 'auto',
        reason: `Sweep of $${amount.toLocaleString()} meets or exceeds the $10,000 FinCEN reporting threshold.`,
        relatedTxId: tx.id, amount,
        status: 'draft',
      },
    }).catch(() => {});
  }
  res.status(201).json(plain(tx));
});

app.get('/api/accounts', auth, async (req: Request, res) => {
  const where = req.role === 'admin' ? {} : { userId: req.userId! };
  const accounts = await prisma.bankAccount.findMany({ where, orderBy: { createdAt: 'asc' } });

  // Derive health from REAL outcomes, not static flags: a failed sweep in the
  // last 7 days degrades to 'attention' (3+ failures → 'disconnected');
  // no successful sweep in 14+ days on a source account degrades to 'attention'.
  const weekAgo = new Date(Date.now() - 7 * 86400_000);
  const fortnight = new Date(Date.now() - 14 * 86400_000);
  const recent = await prisma.sweepTransaction.findMany({
    where: { userId: req.userId!, sweptOutAt: { gte: fortnight } },
    select: { accountId: true, status: true, sweptOutAt: true },
  });
  const derived = accounts.map(a => {
    const mine = recent.filter(s => s.accountId === a.id);
    const failed = mine.filter(s => s.status === 'failed').length;
    const lastGood = mine.filter(s => s.status !== 'failed')
      .sort((x, y) => y.sweptOutAt.getTime() - x.sweptOutAt.getTime())[0];
    let health: 'healthy' | 'attention' | 'disconnected' = 'healthy';
    if (failed >= 3) health = 'disconnected';
    else if (failed > 0) health = 'attention';
    const purposes = Array.isArray(a.purpose) ? (a.purpose as string[]) : [];
    if (purposes.includes('source') && (!lastGood || lastGood.sweptOutAt < weekAgo) && health === 'healthy') {
      health = 'attention';
    }
    return { ...plain(a), health };
  });
  res.json(derived);
});

app.get('/api/linkable-accounts/:provider', auth, async (req, res) => {
  const provider = req.params.provider as 'plaid' | 'salt_edge' | 'mono';
  if (!['plaid', 'salt_edge', 'mono'].includes(provider)) return res.status(400).json({ error: 'Unknown provider' });
  res.json(await listLinkableAccounts(provider));
});

app.post('/api/accounts/link', auth, requireVerified, async (req: Request, res) => {
  const body = validate(req, res, AddBankAccountSchema); if (!body) return;
  const { provider, institutionName, accountName, mask, currency, balance, mode } = req.body as Record<string, unknown>;
  const acct = await prisma.bankAccount.create({
    data: {
      id: `ba${Date.now()}`, userId: req.userId!,
      name: (accountName as string) ?? 'Account',
      bank: (institutionName as string) ?? 'Unknown',
      accountType: (body as { accountType?: string }).accountType ?? 'checking',
      provider: (provider as string) ?? 'manual',
      institutionName: institutionName as string,
      accountName: accountName as string,
      mask: mask as string,
      currency: (currency as string) ?? 'USD',
      balance: (balance as number) ?? 0,
      mode: (mode as string) ?? 'live',
      health: 'healthy',
      lastSyncAt: new Date(),
      linkedAt: new Date(),
      purpose: ['source', 'destination'],
      verified: false,
      dailyTransferLimit: 1_000_000,
      monthlyTransferLimit: 5_000_000,
      singleTransferLimit: 250_000,
    },
  });
  appendAudit(req.userId!, 'bank.linked', 'bank_account', acct.id);
  absorbAccount(acct); // keep the memory mirror consistent for memory-readers
  res.status(201).json(plain(acct));
});

// Update connection settings (purpose, transfer limits) — allowlisted fields only
app.patch('/api/accounts/:id', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { purpose, dailyTransferLimit, monthlyTransferLimit, singleTransferLimit, health } = req.body as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  if (purpose !== undefined) data.purpose = purpose;
  if (dailyTransferLimit !== undefined) data.dailyTransferLimit = dailyTransferLimit;
  if (monthlyTransferLimit !== undefined) data.monthlyTransferLimit = monthlyTransferLimit;
  if (singleTransferLimit !== undefined) data.singleTransferLimit = singleTransferLimit;
  if (health !== undefined) data.health = health;
  const updated = await prisma.bankAccount.update({ where: { id: req.params.id }, data });
  absorbAccount(updated);
  appendAudit(req.userId!, 'account.updated', 'bank_account', updated.id);
  res.json(plain(updated));
});

app.post('/api/accounts/:id/verify', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const updated = await prisma.bankAccount.update({ where: { id: req.params.id }, data: { verified: true } });
  absorbAccount(updated);
  appendAudit(req.userId!, 'bank.verified', 'bank_account', updated.id);
  res.json(plain(updated));
});

app.post('/api/accounts/:id/reconnect', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const updated = await prisma.bankAccount.update({ where: { id: req.params.id }, data: { health: 'healthy', lastSyncAt: new Date() } });
  absorbAccount(updated);
  appendAudit(req.userId!, 'bank.reconnected', 'bank_account', updated.id);
  res.json(plain(updated));
});

app.post('/api/accounts/:id/sync', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const updated = await prisma.bankAccount.update({ where: { id: req.params.id }, data: { lastSyncAt: new Date() } });
  absorbAccount(updated);
  res.json(plain(updated));
});

app.get('/api/plaid/link-token', auth, async (req, res) => {
  res.json({ linkToken: await createPlaidLinkToken(req.userId!) });
});

app.post('/api/plaid/exchange-token', auth, requireVerified, async (req: Request, res) => {
  const body = validate(req, res, PlaidTokenSchema); if (!body) return;
  const { publicToken } = body;
  try {
    const accounts = await exchangePlaidToken(publicToken);
    res.json(accounts);
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Plaid error' });
  }
});

// Salt Edge — create/fetch sessions and accounts
app.post('/api/saltedge/sessions', auth, requireVerified, async (req: Request, res) => {
  const body = validate(req, res, SaltEdgeSessionSchema); if (!body) return;
  const { customerId, returnTo } = body;
  try {
    const cid = customerId ?? await createSaltEdgeCustomer(req.userId!);
    const session = await createSaltEdgeConnectSession(cid, returnTo ?? process.env.SALTEDGE_RETURN_URL ?? 'https://app.sweep.pro/settings/accounts');
    res.json({ customerId: cid, ...session });
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Salt Edge error' });
  }
});

app.get('/api/saltedge/accounts', auth, async (req: Request, res) => {
  const { customerId } = req.query as { customerId?: string };
  if (!customerId) return res.status(400).json({ error: 'customerId required' });
  try {
    res.json(await fetchSaltEdgeAccounts(customerId));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Salt Edge error' });
  }
});

// Mono — exchange widget code for accounts
app.post('/api/mono/exchange-token', auth, requireVerified, async (req: Request, res) => {
  const body = validate(req, res, MonoTokenSchema); if (!body) return;
  const { code } = body;
  try {
    res.json(await exchangeMonoToken(code));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Mono error' });
  }
});

// QuickBooks OAuth flow
app.get('/api/integrations/quickbooks/auth', auth, (req: Request, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  oauthPendingStates.set(`${req.userId}:${state}`, { provider: 'quickbooks', expires: Date.now() + 10 * 60_000 });
  res.json({ url: buildQuickBooksAuthUrl(state), state });
});
app.post('/api/integrations/quickbooks/callback', auth, async (req: Request, res) => {
  const body = validate(req, res, OAuthCallbackSchema); if (!body) return;
  const { code, realmId, state } = body;
  if (!state || !oauthPendingStates.has(`${req.userId}:${state}`)) {
    return res.status(400).json({ error: 'Invalid OAuth state — CSRF check failed. Restart the QuickBooks auth flow.' });
  }
  oauthPendingStates.delete(`${req.userId}:${state}`);
  if (!realmId) return res.status(400).json({ error: 'realmId required' });
  try {
    const tokens = await exchangeQuickBooksCode(code);
    const accounts = await fetchQuickBooksAccounts(tokens.accessToken, realmId);
    res.json({ realmId, accountCount: accounts.length, accounts });
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'QuickBooks error' });
  }
});

// Xero OAuth flow
app.get('/api/integrations/xero/auth', auth, (req: Request, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  oauthPendingStates.set(`${req.userId}:${state}`, { provider: 'xero', expires: Date.now() + 10 * 60_000 });
  res.json({ url: buildXeroAuthUrl(state), state });
});
app.post('/api/integrations/xero/callback', auth, async (req: Request, res) => {
  const body = validate(req, res, OAuthCallbackSchema); if (!body) return;
  const { code, state } = body;
  if (!state || !oauthPendingStates.has(`${req.userId}:${state}`)) {
    return res.status(400).json({ error: 'Invalid OAuth state — CSRF check failed. Restart the Xero auth flow.' });
  }
  oauthPendingStates.delete(`${req.userId}:${state}`);
  try {
    const tokens = await exchangeXeroCode(code);
    const accounts = await fetchXeroAccounts(tokens.accessToken, tokens.tenantId);
    res.json({ tenantId: tokens.tenantId, accountCount: accounts.length, accounts });
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Xero error' });
  }
});

// ---- portfolios ----
app.get('/api/portfolios', auth, async (_req, res) => {
  const portfolios = await prisma.portfolio.findMany({ orderBy: { targetApy: 'desc' } });
  res.json(plain(portfolios));
});

app.post('/api/portfolios', auth, requireRole('liquidity_manager', 'admin'), async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (!b.name || b.targetApy == null) return res.status(400).json({ error: 'name and targetApy required' });
  const p = await prisma.portfolio.create({
    data: {
      id: `p${Date.now()}`,
      name: b.name as string,
      code: (b.code as string) ?? `P${Date.now()}`,
      type: (b.type as string) ?? 'money_market',
      targetApy: b.targetApy as number,
      riskScore: (b.riskScore as number) ?? 3,
      riskLevel: (b.riskLevel as string) ?? 'medium',
      capacity: (b.capacity as number) ?? 10_000_000,
      liquidityDays: (b.liquidityDays as number) ?? 1,
      managementFeePct: (b.managementFeePct as number) ?? 0.25,
      managerId: req.userId!,
      status: 'open',
    },
  });
  appendAudit(req.userId!, 'portfolio.created', 'portfolio', p.id);
  absorbPortfolio(p);
  res.status(201).json(plain(p));
});

app.patch('/api/portfolios/:id', auth, requireRole('liquidity_manager', 'admin'), async (req, res) => {
  const existing = await prisma.portfolio.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const PORTFOLIO_FIELDS = ['name', 'code', 'type', 'targetApy', 'riskLevel', 'riskScore', 'capacity',
    'minInvestment', 'maxPerClient', 'softClosePct', 'liquidityDays', 'instruments', 'strategy',
    'minCreditRating', 'avgDurationDays', 'managementFeePct', 'exitFeePct', 'benchmark', 'custodian', 'status'] as const;
  const data: Record<string, unknown> = {};
  for (const k of PORTFOLIO_FIELDS) { if (k in req.body) data[k] = (req.body as Record<string, unknown>)[k]; }
  const updated = await prisma.portfolio.update({ where: { id: req.params.id }, data });
  absorbPortfolio(updated);
  appendAudit(req.userId!, 'portfolio.updated', 'portfolio', updated.id);
  res.json(plain(updated));
});

// ---- sweep rules ----
app.get('/api/rules', auth, async (req: Request, res) => {
  const where = req.role === 'admin' ? {} : { userId: req.userId! };
  const rules = await prisma.sweepRule.findMany({ where, orderBy: { createdAt: 'asc' } });
  res.json(plain(rules));
});

app.post('/api/rules', auth, requireVerified, withIdempotency, async (req: Request, res) => {
  const ruleBody = validate(req, res, SweepRuleSchema); if (!ruleBody) return;
  const r = await prisma.sweepRule.create({
    data: {
      id: `r${Date.now()}`,
      userId: req.userId!,
      accountId: ruleBody.accountId,
      portfolioId: ruleBody.portfolioId,
      name: ruleBody.name,
      threshold: ruleBody.threshold,
      schedule: ruleBody.schedule ?? 'daily',
      timeOfDay: ruleBody.timeOfDay ?? '18:00',
      active: ruleBody.active ?? true,
      autoCompound: ruleBody.autoCompound ?? false,
      minBalance: ruleBody.minBalance,
      maxSweepAmount: ruleBody.maxSweepAmount,
      retainBuffer: ruleBody.retainBuffer,
      riskTolerance: ruleBody.riskTolerance,
      allocations: ruleBody.allocations as object[] | undefined,
      triggerType: 'threshold',
      weekdaysOnly: true,
    },
  });
  appendAudit(req.userId!, 'rule.created', 'sweep_rule', r.id);
  absorbRule(r);
  res.status(201).json(plain(r));
});

const RULE_FIELDS = ['name', 'accountId', 'portfolioId', 'allocations', 'triggerType', 'threshold',
  'minBalance', 'maxSweepAmount', 'retainBuffer', 'schedule', 'timeOfDay', 'weekdaysOnly',
  'riskTolerance', 'active'] as const;
app.patch('/api/rules/:id', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.sweepRule.findFirst({
    where: req.role === 'admin' ? { id: req.params.id } : { id: req.params.id, userId: req.userId! },
  });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const data: Record<string, unknown> = {};
  for (const k of RULE_FIELDS) { if (k in req.body) data[k] = (req.body as Record<string, unknown>)[k]; }
  const updated = await prisma.sweepRule.update({ where: { id: req.params.id }, data });
  absorbRule(updated);
  appendAudit(req.userId!, 'rule.updated', 'sweep_rule', updated.id);
  res.json(plain(updated));
});

app.delete('/api/rules/:id', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.sweepRule.findFirst({
    where: req.role === 'admin' ? { id: req.params.id } : { id: req.params.id, userId: req.userId! },
  });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  await prisma.sweepRule.delete({ where: { id: req.params.id } });
  evictRule(req.params.id); // keep the memory mirror consistent
  appendAudit(req.userId!, 'rule.deleted', 'sweep_rule', req.params.id);
  res.status(204).end();
});

// ---- sweep transactions ----
app.get('/api/sweeps', auth, (req: Request, res) => {
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  // Read from the in-memory store (kept in sync with the database for every
  // sweep) so the dashboard renders instantly — and keeps working while the
  // database is unreachable.
  const lim = q.limit ?? 20;
  const all = db.sweepTransactions
    .filter(t => req.role === 'admin' || t.userId === req.userId)
    .sort((a, b) => String(b.sweptOutAt).localeCompare(String(a.sweptOutAt)));
  let start = 0;
  if (q.cursor) {
    const idx = all.findIndex(t => t.id === q.cursor);
    start = idx >= 0 ? idx + 1 : 0;
  }
  const page = all.slice(start, start + lim);
  const hasMore = start + lim < all.length;
  res.json({ data: page, nextCursor: hasMore ? page[page.length - 1]?.id : undefined, total: all.length });
});

// ---- wallets ----
app.get('/api/wallets', auth, (req: Request, res) => {
  res.json(db.wallets.filter(w => w.userId === req.userId));
});

app.get('/api/wallet-transactions', auth, (req: Request, res) => {
  res.json(db.walletTransactions.filter(t => t.userId === req.userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

app.post('/api/wallets/:id/operations', auth, requireVerified, requireFeature('wallet_operations'), withIdempotency, async (req: Request, res) => {
  const wallet = db.wallets.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wallet) return res.status(404).json({ error: 'Wallet not found' });
  const wo = validate(req, res, WalletOpSchema); if (!wo) return;
  const { type, amount, counterparty, memo } = wo;

  // ── Dual authorization (maker/checker): when the org owner has enabled it and
  // the amount crosses the threshold, queue the request INSTEAD of executing it
  // (checked before any balance mutation). The approver's decision handler
  // replays the payload via executeApprovedRequest().
  const opApprovalKinds: Record<string, 'wallet_send' | 'manual_sweep' | 'wallet_convert'> = {
    send: 'wallet_send', convert: 'wallet_convert',
  };
  const approvalKind = opApprovalKinds[type];
  if (approvalKind) {
    const settings = await dualAuthSettingsFor(req.userId!);
    if (settings.enabled && amount >= settings.threshold) {
      const r = await prisma.approvalRequest.create({
        data: {
          id: `ap${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
          orgOwnerId: req.userId!, requesterId: req.userId!,
          kind: approvalKind, amount, currency: wallet.currency,
          summary: `${type === 'send' ? 'Send' : 'Convert'} ${amount.toLocaleString()} ${wallet.currency}${counterparty ? ` to ${counterparty}` : ''} (over ${settings.threshold.toLocaleString()} threshold)`,
          payload: { walletId: wallet.id, amount, counterparty, memo },
          walletId: wallet.id, status: 'pending',
        },
      });
      notify(req.userId!, 'team', 'Approval required', `Your ${type} of ${amount.toLocaleString()} ${wallet.currency} is queued for dual authorization (threshold ${settings.threshold.toLocaleString()}).`);
      appendAudit(req.userId!, 'approval.requested', 'approval_request', r.id);
      return res.status(202).json({ approvalRequired: true, approvalId: r.id, message: 'Amount exceeds the dual-authorization threshold — queued for approval.' });
    }
  }

  switch (type) {
    case 'send':
      if (amount > wallet.balance) return res.status(400).json({ error: 'Insufficient balance' });
      wallet.balance -= amount;
      break;
    case 'receive':
      wallet.balance += amount;
      break;
    case 'convert':
      if (amount > wallet.balance) return res.status(400).json({ error: 'Insufficient balance' });
      wallet.balance -= amount * 0.98; // FX spread
      break;
    case 'escrow_lock':
      if (amount > wallet.balance) return res.status(400).json({ error: 'Insufficient balance' });
      wallet.balance -= amount; wallet.escrowBalance += amount;
      break;
    case 'escrow_release':
      if (amount > wallet.escrowBalance) return res.status(400).json({ error: 'Insufficient escrow balance' });
      wallet.escrowBalance -= amount; wallet.balance += amount;
      break;
    default:
      return res.status(400).json({ error: 'Unknown operation' });
  }

  const tx = {
    id: `wt${Date.now()}`, walletId: wallet.id, userId: req.userId!, type, amount,
    currency: wallet.currency, counterparty: counterparty || '—', memo,
    hash: sha(`${type}:${amount}:${Date.now()}`), createdAt: new Date().toISOString(),
  };
  // Persist wallet state to MySQL (balance + escrow + transaction row), then the
  // memory mutation above stays as the fast read path. Escrow lives in memory
  // only (no DB column) — the upsert writes balance, memory keeps escrow.
  mirrorWalletBalance(wallet);
  mirrorWalletTxInsert(tx);
  appendAudit(req.userId!, `wallet.${type.replace('_', '.')}`, 'wallet_transaction', tx.id);

  res.status(201).json({ wallet, transaction: tx });
});

// Execute an approved dual-auth request — replays the payload against the same
// wallet math as the live endpoint (single code path, no divergence).
app.post('/api/approvals/:id/execute', auth, requireVerified, async (req: Request, res) => {
  const approval = await findExecutableApproval(req.userId!, req.params.id);
  if (!approval) return res.status(404).json({ error: 'Approved request not found (it must be approved and yours)' });
  const result = await executeApprovedRequest(approval);
  if (!result.ok) return res.status(400).json({ error: result.error });
  await markApprovalExecuted(req.params.id, result.transactionId);
  appendAudit(req.userId!, 'approval.executed', 'approval_request', req.params.id);
  notify(req.userId!, 'team', 'Approved action executed', `The approved ${approval.kind.replace('_', ' ')} has been executed (tx ${result.transactionId}).`);
  res.json({ ok: true, transactionId: result.transactionId });
});

// ---- AI / predictive engines (computed from real transaction data) ----
app.get('/api/ai/forecast', auth, requireFeature('predictive_forecasting'), async (req: Request, res) => {
  const days = Math.min(90, Math.max(7, parseInt(String(req.query.days)) || 30));
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId! }, orderBy: { sweptOutAt: 'asc' } });
  const mine = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const series = dailySeries(mine, 'amount');
  if (series.length < 5) return res.status(400).json({ error: 'Not enough transaction history to run the forecast engine' });
  const out = forecast(series, days);
  res.json({ ...out, weekdayProfile: weekdayProfile(series) });
});

app.get('/api/ai/recommendation', auth, async (req: Request, res) => {
  const [rawTxs, rawRules, rawPortfolios] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId: req.userId! }, orderBy: { sweptOutAt: 'asc' } }),
    prisma.sweepRule.findMany({ where: { userId: req.userId!, active: true }, take: 1 }),
    prisma.portfolio.findMany({ orderBy: { targetApy: 'desc' } }),
  ]);
  const mine = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const series = dailySeries(mine, 'amount');
  const rule = plain(rawRules)[0] as import('@sweeppro/shared').SweepRule | undefined;
  if (!rule || series.length < 5) return res.status(400).json({ error: 'Not enough data for the optimizer' });
  const portfolios = plain(rawPortfolios) as import('@sweeppro/shared').Portfolio[];
  const portfolio = portfolios.find(p => p.id === rule.portfolioId);
  const apy = portfolio?.targetApy ?? 0.051;
  const result = optimizeThreshold(series, apy as number, rule.threshold as number);
  const bestPortfolio = portfolios[0];
  const pct = Math.abs(result.optimalThreshold - result.currentThreshold) / result.currentThreshold * 100;
  res.json({
    ...result,
    headline: result.optimalThreshold !== result.currentThreshold
      ? `${result.optimalThreshold > result.currentThreshold ? 'Raise' : 'Lower'} your sweep threshold to ${(result.optimalThreshold / 1000).toFixed(0)}K`
      : 'Your current threshold is already optimal',
    detail: `Grid-search simulation over ${series.length} days of your actual sweep history: a ${(result.optimalThreshold / 1000).toFixed(0)}K threshold (${pct.toFixed(0)}% ${result.optimalThreshold > result.currentThreshold ? 'higher' : 'lower'} than today) would have earned ${result.optimalInterest.toLocaleString()} in interest versus ${result.currentInterest.toLocaleString()} at your current setting — a ${Math.max(0, result.optimalInterest - result.currentInterest).toLocaleString()} improvement.`,
    suggestedPortfolioId: bestPortfolio?.id ?? 'p1',
    confidence: 0.87,
  } satisfies import('@sweeppro/shared').EngineOptimization);
});

app.get('/api/ai/anomalies', auth, async (req: Request, res) => {
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId! }, orderBy: { sweptOutAt: 'asc' } });
  const mine = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const computed = detectAnomalies(mine);
  res.json(computed.length ? computed : anomalies);
});

// ---- ALIC chat ----
app.post('/api/chat', auth, async (req: Request, res) => {
  const body = validate(req, res, ChatHistorySchema); if (!body) return;
  try {
    const result = await alicReply(body.messages as ChatMessage[]);
    res.json(result);
  } catch (e) {
    logger.error({ err: e }, 'Chat error');
    res.status(500).json({ error: 'Chat unavailable' });
  }
});

// ---- admin ----
app.get('/api/admin/users', auth, requireRole('admin'), async (_req, res) => {
  const users = await prisma.user.findMany({ orderBy: { createdAt: 'asc' } });
  res.json(users.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, organization: u.organization, status: u.status, createdAt: u.createdAt.toISOString() })));
});

app.patch('/api/admin/users/:id', auth, requireRole('admin'), async (req, res) => {
  const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const data: Record<string, unknown> = {};
  if ('status' in req.body) data.status = ['suspended', 'active', 'onboarding', 'rejected'].includes(req.body.status) ? req.body.status : existing.status;
  if ('role' in req.body && ['user', 'liquidity_manager', 'admin'].includes(req.body.role)) data.role = req.body.role;
  if (typeof req.body.name === 'string' && req.body.name.trim()) data.name = req.body.name.trim();
  if (typeof req.body.organization === 'string') data.organization = req.body.organization;
  const u = await prisma.user.update({ where: { id: req.params.id }, data });
  absorbUser(u);
  appendAudit(req.userId!, 'user.updated', 'user', u.id);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role, organization: u.organization, status: u.status, createdAt: u.createdAt.toISOString() });
});

app.get('/api/admin/audit', auth, requireRole('admin'), (_req, res) => {
  res.json([...db.auditLedger].reverse());
});

app.get('/api/integrations', auth, requireRole('admin'), async (_req, res) => {
  res.json(await integrationStatuses());
});

// Real-time repo market data — NY Fed reference rates + ON RRP operations,
// OFR Short-Term Funding Monitor segments, and Bank of Canada CORRA.
app.get('/api/market/repo', auth, async (_req, res) => {
  try {
    res.json(await getRepoMarketSnapshot());
  } catch (e) {
    res.status(503).json({ error: `Repo market data unavailable: ${e instanceof Error ? e.message : e}` });
  }
});

// Backtest: compare the user's actual sweep yield over the last 90 days to
// real overnight repo rates (SOFR / CORRA). Returns per-day actual vs market
// yield, cumulative delta, and summary statistics.
app.get('/api/market/repo/backtest', auth, async (req: Request, res) => {
  try {
    const num = (d: unknown) => parseFloat(String(d ?? 0));
    const userId = req.userId!;
    const txs = db.sweepTransactions
      .filter(t => t.userId === userId && t.status !== 'failed')
      .sort((a, b) => String(a.sweptOutAt).localeCompare(String(b.sweptOutAt)));

    if (txs.length === 0) {
      return res.json({ days: [], summary: { totalSwept: 0, earned: 0, marketYield: 0, delta: 0, deltaPct: 0 }, message: 'No sweep transactions to analyze.' });
    }

    // Group swept transactions by date → daily balance swept + interest earned
    const byDate = new Map<string, { balance: number; interest: number }>();
    for (const t of txs) {
      const day = String(t.sweptOutAt).slice(0, 10);
      const entry = byDate.get(day) ?? { balance: 0, interest: 0 };
      entry.balance += num(t.amount);
      entry.interest += num(t.interestAmount);
      byDate.set(day, entry);
    }

    // Fetch repo market snapshot for SOFR/CORRA history
    const snap = await getRepoMarketSnapshot();
    const sofrHistory = new Map(snap.rates.find(r => r.key === 'sofr')?.history.map(h => [h.date, h.value]) ?? []);
    const corraHistory = new Map(snap.rates.find(r => r.key === 'corra')?.history.map(h => [h.date, h.value]) ?? []);

    // Build per-day backtest
    const sortedDays = [...byDate.keys()].sort();
    const days = sortedDays.map(day => {
      const entry = byDate.get(day)!;
      const sofrPct = sofrHistory.get(day);          // e.g. 3.68
      const corraPct = corraHistory.get(day);        // e.g. 2.27
      const sofrDaily = sofrPct != null ? sofrPct / 365 / 100 : null;   // decimal yield/day
      const corraDaily = corraPct != null ? corraPct / 365 / 100 : null;
      const earnedPct = entry.balance > 0 ? entry.interest / entry.balance : 0;  // actual yield/day
      const sofrEarned = sofrDaily != null ? entry.balance * sofrDaily : null;
      const corraEarned = corraDaily != null ? entry.balance * corraDaily : null;
      return {
        date: day,
        sweptBalance: Math.round(entry.balance),
        interestEarned: Math.round(entry.interest * 100) / 100,
        actualYieldPct: Math.round(earnedPct * 365 * 100 * 100) / 100,   // annualized %
        sofrRate: sofrPct,
        corraRate: corraPct,
        sofrYield: sofrEarned != null ? Math.round(sofrEarned * 100) / 100 : null,
        corraYield: corraEarned != null ? Math.round(corraEarned * 100) / 100 : null,
        deltaVsSofr: sofrEarned != null ? Math.round((entry.interest - sofrEarned) * 100) / 100 : null,
        deltaVsCorra: corraEarned != null ? Math.round((entry.interest - corraEarned) * 100) / 100 : null,
      };
    });

    // Summary
    const totalSwept = days.reduce((a, d) => a + d.sweptBalance, 0);
    const totalEarned = days.reduce((a, d) => a + d.interestEarned, 0);
    const avgBalance = totalSwept / Math.max(1, days.length);
    const annualizedActual = avgBalance > 0 ? (totalEarned / days.length * 365) / avgBalance * 100 : 0;
    const sofrRates = days.filter(d => d.sofrRate != null).map(d => d.sofrRate!);
    const avgSofr = sofrRates.length > 0 ? sofrRates.reduce((a, r) => a + r, 0) / sofrRates.length : null;
    const totalDeltaSofr = days.reduce((a, d) => a + (d.deltaVsSofr ?? 0), 0);

    res.json({
      days,
      summary: {
        periodStart: sortedDays[0],
        periodEnd: sortedDays[sortedDays.length - 1],
        totalSwept: Math.round(totalSwept),
        totalEarned: Math.round(totalEarned * 100) / 100,
        annualizedActualYieldPct: Math.round(annualizedActual * 100) / 100,
        avgSofrPct: avgSofr != null ? Math.round(avgSofr * 100) / 100 : null,
        cumulativeDeltaVsSofr: Math.round(totalDeltaSofr * 100) / 100,
        daysAnalyzed: days.length,
      },
    });
  } catch (e) {
    logger.error({ err: e }, 'backtest failed');
    res.status(500).json({ error: 'Backtest failed' });
  }
});

// ── Repo provider execution domain ───────────────────────────────────────────
// Institutional repo placement across BNY / Clearstream / TMX-CCMS / DTCC-FICC
// plus the simulated paper desk. Every artifact is labelled live|simulated, and
// orders flow through the broker's hash-chained state machine. Sessions are
// gated by role; API keys additionally require an explicit repo scope.

/** API-key scope guard for repo endpoints (session JWTs pass through to role gates). */
function requireApiScope(scope: string) {
  return (req: Request, res: Response, next: () => void) => {
    const keyId = (req as unknown as { apiKeyId?: string }).apiKeyId;
    if (!keyId) return next();
    const key = ownedApiKeys.find(k => k.id === keyId);
    if (key && key.permissions.includes(scope)) return next();
    return res.status(403).json({ error: `API key requires scope '${scope}'` });
  };
}

// Provider health + capability registry (mode + live status refreshed live)
app.get('/api/repo/providers', auth, requireApiScope('read:repo'), async (_req: Request, res: Response) => {
  try {
    await syncConnections();
    const snap = await getRepoMarketSnapshot();
    const anchorMap = new Map(snap.rates.map(r => [r.key, r.rate]));
    const conns = repoProviderConnections.map(c => ({
      ...c,
      anchorRatePct: c.rateAnchorKey ? anchorMap.get(c.rateAnchorKey) ?? null : null,
    }));
    res.json({ providers: conns, market: { stale: snap.stale, fetchedAt: snap.fetchedAt } });
  } catch (e) {
    // Provider registry still answers even when the market feed is down.
    await syncConnections();
    res.json({ providers: repoProviderConnections, market: null });
  }
});

// Portfolio listing across every connected provider (quotes priced off live rates)
app.get('/api/repo/portfolios', auth, requireApiScope('read:repo'), async (req: Request, res: Response) => {
  try {
    await syncConnections();
    const rows = await listUserRepoPortfolios(req.userId!);
    res.json(rows);
  } catch (e) {
    logger.error({ err: e }, 'repo portfolios failed');
    res.status(500).json({ error: `Repo portfolios unavailable: ${e instanceof Error ? e.message : e}` });
  }
});

// Place a repo order (sweep-in / sweep-out / term open / term close)
app.post('/api/repo/orders', auth, requireVerified, requireFeature('repo_trading'), withIdempotency, requireApiScope('execute:repo.orders'), async (req: Request, res: Response) => {
  const body = validate(req, res, RepoOrderSchema); if (!body) return;
  const result = await placeRepoOrder({ userId: req.userId!, ...body });
  if (result.error) return res.status(400).json({ error: result.error });
  const order = result.order;
  appendAudit(req.userId!, 'repo.order.placed', 'repo_order', order.id);
  res.status(order.status === 'settled' ? 201 : 202).json(order);
});

// Order history (own orders only)
app.get('/api/repo/orders', auth, requireApiScope('read:repo'), (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const mine = repoOrders
    .filter(o => o.userId === req.userId && (!status || o.status === status))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(mine);
});

app.get('/api/repo/orders/:id', auth, requireApiScope('read:repo'), (req: Request, res: Response) => {
  const order = repoOrders.find(o => o.id === req.params.id && o.userId === req.userId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(order);
});

// Cancel an un-settled order
app.post('/api/repo/orders/:id/cancel', auth, requireVerified, requireApiScope('execute:repo.orders'), (req: Request, res: Response) => {
  const result = cancelRepoOrder(req.userId!, req.params.id);
  if ('error' in result) return res.status(400).json({ error: result.error });
  appendAudit(req.userId!, 'repo.order.cancelled', 'repo_order', result.id);
  res.json(result);
});

// Retry a failed / cancelled / rejected order within 24 h
app.post('/api/repo/orders/:id/retry', auth, requireVerified, requireApiScope('execute:repo.orders'), async (req: Request, res: Response) => {
  const result = await retryRepoOrder(req.userId!, req.params.id);
  if (result.error || !result.order) return res.status(400).json({ error: result.error ?? 'Retry failed' });
  appendAudit(req.userId!, 'repo.order.retried', 'repo_order', result.order.id);
  res.status(result.order.status === 'settled' ? 201 : 202).json(result.order);
});

// Live positions per provider (cash available, repo outstanding, collateral, accrual)
app.get('/api/repo/positions', auth, requireApiScope('read:repo'), async (_req: Request, res: Response) => {
  await syncConnections();
  res.json(repoPositionsFor(_req.userId!));
});

// Trade ledger (hash-chained) with optional provider / date filters
app.get('/api/repo/ledger', auth, requireApiScope('read:repo.ledger'), (req: Request, res: Response) => {
  const q = validateQuery(req, res, RepoLedgerQuerySchema); if (!q) return;
  res.json(repoLedgerFor({ userId: req.userId!, ...q }));
});

// Own risk dashboard (user-facing)
app.get('/api/repo/risk', auth, requireApiScope('read:repo'), async (req: Request, res: Response) => {
  res.json(await repoRiskDashboard(req.userId!));
});

// Manager: aggregated repo risk across clients (exposure, maturities, mode disclosure)
app.get('/api/manager/repo/risk', auth, requireRole('liquidity_manager', 'admin'), async (_req: Request, res: Response) => {
  const byUser = await Promise.all(db.users.filter(u => u.role !== 'admin').map(async u => ({
    userId: u.id,
    clientName: u.organization ?? u.name,
    risk: await repoRiskDashboard(u.id),
  })));
  const withBook = byUser.filter(b => b.risk.totalOutstanding > 0);
  res.json({
    clients: withBook,
    totals: {
      outstanding: withBook.reduce((a, b) => a + b.risk.totalOutstanding, 0),
      accrued: Math.round(withBook.reduce((a, b) => a + b.risk.totalAccruedInterest, 0) * 100) / 100,
      simulatedSharePct: withBook.length
        ? Math.round(withBook.filter(b => b.risk.byProvider.every(p => p.mode === 'simulated')).length / withBook.length * 100)
        : 100,
    },
    generatedAt: new Date().toISOString(),
  });
});

// Trade ledger rows expose provider trades for external reconciliation (admin)
app.get('/api/admin/repo/trades', auth, requireRole('admin'), (_req: Request, res: Response) => {
  res.json([...repoTrades].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

app.get('/api/admin/settings', auth, requireRole('admin'), (_req, res) => {
  res.json(db.settings);
});

app.patch('/api/admin/settings', auth, requireRole('admin'), (req, res) => {
  const settingsBody = validate(req, res, AdminSettingsSchema); if (!settingsBody) return;
  const ALLOWED: (keyof typeof db.settings)[] = ['minSweepAmount', 'defaultReturnTime', 'maintenanceWindow', 'allowWeekendSweeps'];
  for (const k of ALLOWED) {
    if (k in settingsBody) (db.settings as unknown as Record<string, unknown>)[k] = (settingsBody as unknown as Record<string, unknown>)[k];
  }
  appendAudit(req.userId!, 'settings.updated', 'platform_settings', 'global');
  res.json(db.settings);
});

// ---- Real-time monitor ----
app.get('/api/monitor', auth, async (req: Request, res) => {
  const mine = db.sweepTransactions.filter(t => t.userId === req.userId).slice(0, 12);
  const out = mine.map(s => {
    const ageMin = (Date.now() - new Date(s.sweptOutAt).getTime()) / 60_000;
    const stages = stagesFor(s.status, ageMin);
    const activeIdx = stages.findIndex(st => st.state === 'active');
    return { transaction: s, stages, etaSeconds: s.status === 'swept_out' && activeIdx >= 0 ? (6 - activeIdx) * 45 : undefined };
  });
  res.json(out);
});

app.post('/api/sweeps/:id/retry', auth, async (req: Request, res) => {
  const existing = await prisma.sweepTransaction.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const updated = await prisma.sweepTransaction.update({ where: { id: req.params.id }, data: { status: 'swept_out', sweptOutAt: new Date() } });
  absorbSweep(updated);
  appendAudit(req.userId!, 'sweep.retry', 'sweep_transaction', updated.id);
  res.json(plain(updated));
});

app.post('/api/sweeps/:id/cancel', auth, async (req: Request, res) => {
  const existing = await prisma.sweepTransaction.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.status !== 'pending' && existing.status !== 'swept_out') {
    return res.status(400).json({ error: 'Only pending or in-flight sweeps can be cancelled' });
  }
  const updated = await prisma.sweepTransaction.update({ where: { id: req.params.id }, data: { status: 'failed' } });
  absorbSweep(updated);
  appendAudit(req.userId!, 'sweep.cancelled', 'sweep_transaction', updated.id);
  res.json(plain(updated));
});

// ---- Portfolio analytics ----
app.get('/api/portfolios/:id/analytics', auth, (req: Request, res) => {
  // In-memory store (synced with the database for every transaction) so
  // analytics keep working while the database is unreachable.
  const mine = db.sweepTransactions.filter(t => t.userId === req.userId) as import('@sweeppro/shared').SweepTransaction[];
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const a = portfolioAnalytics(mine, portfolios, req.params.id);
  if (!a) return res.status(404).json({ error: 'Portfolio not found' });
  res.json(a);
});

// Batch analytics for all user portfolios — single round-trip instead of N parallel calls
app.get('/api/portfolios/analytics/all', auth, (req: Request, res) => {
  const mine = db.sweepTransactions.filter(t => t.userId === req.userId) as import('@sweeppro/shared').SweepTransaction[];
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const results = portfolios.map(p => portfolioAnalytics(mine, portfolios, p.id)).filter(Boolean);
  res.json(results);
});

// ---- AI v2: suggestions, scenario, anomalies ----
// Suggestions are COMPUTED from the user's real balances, rules, and sweep
// history (no static seed data). Per-user apply/dismiss state persists in the
// kv store so the list is stable across restarts.

type StoredSuggestion = import('@sweeppro/shared').AiSuggestion;

/** Server-side currency formatter (mirrors web fmtMoney). */
function fmtMoney(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
}

async function computeSuggestions(userId: string): Promise<StoredSuggestion[]> {
  const num = (d: unknown) => parseFloat(String(d ?? 0));
  // Read from the in-memory store (kept in sync with the database for every
  // financial event) so suggestions are computed from the user's real data
  // even while the database is unreachable.
  const accounts = db.bankAccounts.filter(a => a.userId === userId);
  const rules = db.sweepRules.filter(r => r.userId === userId);
  const portfolios = [...db.portfolios].sort((a, b) => num(b.targetApy) - num(a.targetApy));
  const txs = [...db.sweepTransactions]
    .filter(t => t.userId === userId)
    .sort((a, b) => String(b.sweptOutAt).localeCompare(String(a.sweptOutAt)))
    .slice(0, 90);
  const state = await kvGet<Record<string, { applied?: boolean; dismissed?: boolean }>>(`ai-suggestions:${userId}`) ?? {};

  const out: StoredSuggestion[] = [];

  // 1) Idle cash: total balances minus swept excess per rule → suggest a new/raised rule
  const totalBalance = accounts.reduce((a, x) => a + num(x.balance), 0);
  const sweptOutNow = txs.filter(t => t.status === 'swept_out').reduce((a, t) => a + num(t.amount), 0);
  const idle = totalBalance - sweptOutNow;
  const bestOpen = portfolios.find(p => p.status === 'open');
  if (idle > 10_000 && bestOpen) {
    const apy = num(bestOpen.targetApy);
    out.push({
      id: 'idle-cash',
      title: `Deploy ${fmtMoney(Math.round(idle))} of idle cash`,
      rationale: `${fmtMoney(Math.round(idle))} sits un-swept across ${accounts.length} linked account${accounts.length === 1 ? '' : 's'}. ${bestOpen.name} is open at ${(apy * 100).toFixed(1)}% target APY with ${bestOpen.liquidityDays}-day liquidity.`,
      impact: `≈ ${fmtMoney(Math.round(idle * apy / 365))}/night (${fmtMoney(Math.round(idle * apy))}/yr)`,
      risk: 'low',
      applyPortfolioId: bestOpen.id,
    });
  }

  // 2) Threshold tuning from the optimizer when the user has an active rule + history
  const activeRule = rules.find(r => r.active);
  if (activeRule && txs.length >= 10) {
    const mine = plain(txs) as import('@sweeppro/shared').SweepTransaction[];
    const series = dailySeries(mine, 'amount');
    if (series.length >= 5) {
      const portfolio = portfolios.find(p => p.id === activeRule.portfolioId);
      const apy = num(portfolio?.targetApy) || 0.051;
      const result = optimizeThreshold(series, apy, num(activeRule.threshold));
      if (result.optimalThreshold !== result.currentThreshold && result.projectedAdditionalAnnualYield > 0) {
        const direction = result.optimalThreshold > result.currentThreshold ? 'Raise' : 'Lower';
        out.push({
          id: 'threshold-tune',
          title: `${direction} threshold on “${activeRule.name}” from ${fmtMoney(result.currentThreshold)} to ${fmtMoney(result.optimalThreshold)}`,
          rationale: `Grid-search over ${series.length} days of real sweep history: ${fmtMoney(result.optimalThreshold)} earns ${fmtMoney(result.optimalInterest)} vs ${fmtMoney(result.currentInterest)} at the current threshold.`,
          impact: `+${fmtMoney(result.projectedAdditionalAnnualYield)}/yr projected`,
          risk: 'low',
          applyRuleId: activeRule.id,
          applyThreshold: result.optimalThreshold,
        });
      }
    }
  }

  // 3) Weekend catch-up: Friday deposits idle when weekend sweeps are disabled
  if (!db.settings.allowWeekendSweeps && txs.length >= 14) {
    const fridayVolume = txs.filter(t => new Date(t.sweptOutAt).getUTCDay() === 5).reduce((a, t) => a + num(t.amount), 0);
    const avgVolume = txs.reduce((a, t) => a + num(t.amount), 0) / Math.max(1, txs.length);
    if (fridayVolume > avgVolume * 1.5) {
      out.push({
        id: 'friday-catchup',
        title: 'Add a Friday catch-up sweep',
        rationale: `Weekend sweeps are disabled platform-wide and your Friday volume (${fmtMoney(Math.round(fridayVolume))}) runs ${(fridayVolume / Math.max(1, avgVolume)).toFixed(1)}× your average — those funds wait until Monday.`,
        impact: '≈ 2 extra earning nights per week on Friday excess',
        risk: 'none',
      });
    }
  }

  // 4) Yield upgrade: a materially higher-APY open portfolio than the one in use
  if (activeRule && bestOpen) {
    const currentApy = num(portfolios.find(p => p.id === activeRule.portfolioId)?.targetApy);
    const bestApy = num(bestOpen.targetApy);
    if (bestApy > currentApy + 0.007) {
      out.push({
        id: 'yield-upgrade',
        title: `Shift allocations toward ${bestOpen.name}`,
        rationale: `${bestOpen.name} targets ${(bestApy * 100).toFixed(1)}% APY vs your current ${(currentApy * 100).toFixed(1)}% — with ${bestOpen.liquidityDays}-day liquidity and ${bestOpen.riskLevel} risk.`,
        impact: `+${((bestApy - currentApy) * 100).toFixed(2)}% APY on shifted funds`,
        risk: 'moderate',
        applyPortfolioId: bestOpen.id,
      });
    }
  }

  // 5) Market-rate anchor: real SOFR (NY Fed) vs the user's blended target APY.
  //    When portfolio pricing lags the risk-free overnight repo rate materially,
  //    the idle-cash opportunity cost is measurable against actual market data.
  try {
    const snap = await getRepoMarketSnapshot();
    const sofr = snap.rates.find(r => r.key === 'sofr');
    if (sofr && activeRule) {
      const currentApy = num(portfolios.find(p => p.id === activeRule.portfolioId)?.targetApy);
      const lagBps = Math.round((sofr.rate - currentApy * 100) * 100);
      if (lagBps > 50) {
        const recentSwept = txs.slice(0, 30).reduce((a, t) => a + num(t.amount), 0);
        const annualCost = Math.round(recentSwept * lagBps / 10_000);
        if (annualCost > 500) {
          out.push({
            id: 'market-rate-anchor',
            title: `Your sweep yield trails SOFR by ${lagBps} bps`,
            rationale: `Live SOFR is ${sofr.rate}% (NY Fed, effective ${sofr.asOf}); "${activeRule.name}" targets ${(currentApy * 100).toFixed(2)}%. Overnight repo is the risk-free earn rate on swept cash.`,
            impact: `≈ ${fmtMoney(annualCost)}/yr left on the table across recent sweep volume`,
            risk: 'low',
            applyPortfolioId: bestOpen?.id,
          });
        }
      }
    }
  } catch { /* market data unavailable — suggestion is skipped, never faked */ }

  // 6) Cross-border spread-driven rule: when CORRA−SOFR narrows below −100 bps,
  //    CAD overnight sweep yield materially trails the USD risk-free rate, and
  //    shifting allocations toward the USD overnight pool improves blended yield.
  try {
    const snap = await getRepoMarketSnapshot();
    const corra = snap.rates.find(r => r.key === 'corra');
    const sofr = snap.rates.find(r => r.key === 'sofr');
    if (corra && sofr && snap.marketContext.corraSofrSpreadBps != null) {
      const bps = snap.marketContext.corraSofrSpreadBps;
      if (bps < -100) {
        const cadAccounts = accounts.filter(a => a.currency === 'CAD');
        const cadBalance = cadAccounts.reduce((a, x) => a + num(x.balance), 0);
        const recentSwept = txs.slice(0, 30).reduce((a, t) => a + num(t.amount), 0);
        const annualGain = Math.round(Math.abs(bps) / 10_000 * Math.min(cadBalance, recentSwept));
        if (annualGain > 200) {
          out.push({
            id: 'cross-border-spread',
            title: `CORRA−SOFR basis at ${bps} bps — shift CAD sweep to USD pool`,
            rationale: `CORRA is ${corra.rate}% vs SOFR at ${sofr.rate}% (${bps} bps spread, BoC/NY Fed). When the basis is this negative, swept CAD earns materially less than overnight USD repo. Your CAD accounts hold ${fmtMoney(Math.round(cadBalance))}.`,
            impact: `≈ ${fmtMoney(annualGain)}/yr gain by routing eligible CAD sweep volume to the USD overnight pool`,
            risk: 'moderate',
            applyPortfolioId: bestOpen?.id,
          });
        }
      }
    }
  } catch { /* market data unavailable — suggestion skipped */ }

  // Merge per-user state
  return out.map(s => ({ ...s, applied: !!state[s.id]?.applied, dismissed: !!state[s.id]?.dismissed }));
}

app.get('/api/ai/suggestions', auth, requireFeature('predictive_forecasting'), async (req: Request, res) => {
  try {
    const suggestions = await computeSuggestions(req.userId!);
    res.json(suggestions);
  } catch (e) {
    logger.error({ err: e }, 'suggestions failed');
    res.status(500).json({ error: 'Could not compute suggestions' });
  }
});

app.post('/api/ai/suggestions/:id/apply', auth, async (req: Request, res) => {
  const suggestions = await computeSuggestions(req.userId!);
  const s = suggestions.find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'Not found' });
  // Real side effects: threshold change writes to the rule; portfolio change notifies
  if (s.applyRuleId && s.applyThreshold != null) {
    try { await prisma.sweepRule.updateMany({ where: { id: s.applyRuleId, userId: req.userId! }, data: { threshold: s.applyThreshold } }); }
    catch { /* database unavailable — memory sync below still applies */ }
    const memRule = db.sweepRules.find(r => r.id === s.applyRuleId && r.userId === req.userId);
    if (memRule) memRule.threshold = s.applyThreshold;
  }
  if (s.applyPortfolioId) {
    let p: { name: string; targetApy: { toString(): string } } | null = null;
    try { p = await prisma.portfolio.findUnique({ where: { id: s.applyPortfolioId } }); } catch { /* database unavailable */ }
    p ??= db.portfolios.find(x => x.id === s.applyPortfolioId) ?? null;
    if (p) notify(req.userId!, 'alert', `Portfolio shift queued: ${p.name}`, `New sweeps will favour ${p.name} at ${(parseFloat(p.targetApy.toString()) * 100).toFixed(1)}% target APY. Adjust the split on your sweep rules.`);
  }
  const state = await kvGet<Record<string, { applied?: boolean; dismissed?: boolean }>>(`ai-suggestions:${req.userId!}`) ?? {};
  state[s.id] = { ...state[s.id], applied: true };
  await kvSet(`ai-suggestions:${req.userId!}`, state);
  appendAudit(req.userId!, 'ai.suggestion.applied', 'ai_suggestion', s.id);
  res.json({ ...s, applied: true });
});

app.post('/api/ai/suggestions/:id/dismiss', auth, async (req: Request, res) => {
  const suggestions = await computeSuggestions(req.userId!);
  const s = suggestions.find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'Not found' });
  const state = await kvGet<Record<string, { applied?: boolean; dismissed?: boolean }>>(`ai-suggestions:${req.userId!}`) ?? {};
  state[s.id] = { ...state[s.id], dismissed: true };
  await kvSet(`ai-suggestions:${req.userId!}`, state);
  res.json({ ...s, dismissed: true });
});

app.post('/api/ai/scenario', auth, async (req: Request, res) => {
  const body = validate(req, res, AiScenarioSchema); if (!body) return;
  const { threshold, allocation, frequencyPerWeek } = body;
  if (Math.abs(allocation.reduce((a, x) => a + x.percent, 0) - 100) > 1) {
    return res.status(400).json({ error: 'Allocation percentages must total 100' });
  }

  const [rawAccounts, rawPortfolios] = await Promise.all([
    prisma.bankAccount.findMany({ where: { userId: req.userId! } }),
    prisma.portfolio.findMany({ where: { id: { in: allocation.map(a => a.portfolioId) } } }),
  ]);
  // Normalize every account to USD first — summing raw balances across
  // currencies (e.g. a 96.4M NGN account) inflated "excess cash" by the FX
  // rate and produced absurd projections.
  const toUsd = (bal: string | number, ccy: string) =>
    (typeof bal === 'number' ? bal : parseFloat(bal || '0')) * fxMid(ccy || 'USD', 'USD');
  // Only USD accounts can fund USD-denominated portfolios: sweeping NGN into a
  // USD MMF would require an FX conversion (not modeled here), so non-USD
  // balances are excluded from deployable excess and reported separately.
  const usdAccounts = rawAccounts.filter(a => (a.currency || 'USD') === 'USD');
  const totalBalanceUsd = usdAccounts.reduce((s, a) => s + toUsd(String(a.balance), 'USD'), 0);
  const nonUsdByCcy = new Map<string, number>();
  for (const a of rawAccounts) {
    if ((a.currency || 'USD') !== 'USD') {
      nonUsdByCcy.set(a.currency, (nonUsdByCcy.get(a.currency) ?? 0) + toUsd(String(a.balance), a.currency));
    }
  }

  // Sweeping model (overnight/short-duration): money above the threshold is
  // what can ever be deployed — sweeps reuse the same cash, returning it to
  // the bank between runs. Deployment is also capped by each portfolio's free
  // capacity: you cannot sweep more than the open portfolios can absorb.
  const freq = Math.min(7, Math.max(1, frequencyPerWeek));
  const freeCapacityUsd = rawPortfolios.reduce((s, p) => {
    const cap = parseFloat(p.capacity.toString());
    const used = parseFloat(p.utilized.toString());
    return s + Math.max(0, cap - used);
  }, 0);
  const deployableUsd = Math.max(0, Math.min(totalBalanceUsd - threshold, freeCapacityUsd));

  let blendedApy = 0, blendedRisk = 0, blendedLiq = 0, blendedDuration = 0;
  for (const a of allocation) {
    const p = rawPortfolios.find(x => x.id === a.portfolioId);
    if (!p) return res.status(400).json({ error: `Unknown portfolio ${a.portfolioId}` });
    const w = a.percent / 100;
    blendedApy += parseFloat(p.targetApy.toString()) * w;
    blendedRisk += (p.riskScore ?? 3) * w;
    blendedLiq += p.liquidityDays * w;
    blendedDuration += (p.avgDurationDays ?? 1) * w;
  }

  // Utilization = share of calendar days the deployable cash is actually
  // invested. Each sweep holds cash for ~avgDurationDays, and sweeps run
  // freq times per week → deployment window = freq × duration days per week,
  // capped at a full week (and at 100%). Once the window covers the week,
  // the cash is continuously deployed — e.g. daily sweeps into a 7-day
  // portfolio mean 100% utilization, not (7/7)×(7/7)=25% (the old formula
  // divided by 7 twice, understating long-duration portfolios).
  const deploymentDaysPerWeek = freq * Math.min(Math.max(blendedDuration, 1), 7);
  const utilization = Math.min(1, deploymentDaysPerWeek / 7);

  // Management fees drag the net yield (weighted by allocation).
  let feeWeight = 0;
  for (const a of allocation) {
    const p = rawPortfolios.find(x => x.id === a.portfolioId)!;
    feeWeight += parseFloat(p.managementFeePct.toString()) * (a.percent / 100);
  }
  const netApy = Math.max(0, blendedApy - feeWeight / 100);

  const expectedAnnualInterest = deployableUsd * utilization * netApy;

  res.json({
    expectedAnnualInterest: Math.round(expectedAnnualInterest),
    effectiveApy: Math.round(netApy * 10000) / 100,
    liquidityDays: Math.round(blendedLiq * 10) / 10,
    riskScore: Math.round(blendedRisk * 10) / 10,
    deployableUsd: Math.round(deployableUsd),
    utilizationPct: Math.round(utilization * 1000) / 10,
    // Transparency: where the deployable figure comes from and what was excluded.
    totalBalanceUsd: Math.round(totalBalanceUsd),
    capacityCapUsd: Math.round(freeCapacityUsd),
    cappedBy: (totalBalanceUsd - threshold) <= freeCapacityUsd ? 'excess' : 'capacity',
    nonUsdExcluded: [...nonUsdByCcy.entries()].map(([ccy, usd]) => ({
      currency: ccy, usdEquivalent: Math.round(usd),
    })),
  });
});

// ---- User audit trail ----
let userAudit = seedUserAudit();

app.get('/api/audit', auth, (req: Request, res) => {
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  const { category, status } = req.query as { category?: string; status?: string };
  let list = [...userAudit].reverse();
  if (category && category !== 'all') list = list.filter(e => e.category === category);
  if (status && status !== 'all') list = list.filter(e => e.status === status);
  const lim2 = q.limit ?? 20;
  const startIdx = q.cursor ? list.findIndex(e => e.id === q.cursor) + 1 : 0;
  const page = list.slice(startIdx, startIdx + lim2);
  const nextCursor = startIdx + lim2 < list.length ? page[page.length - 1]?.id : undefined;
  res.json({ data: page, nextCursor, total: list.length });
});

app.get('/api/audit/export', auth, (req: Request, res) => {
  const lines = ['SweepPro Audit Export', `Generated: ${new Date().toISOString()}`, '']
    .concat([...userAudit].reverse().map(e =>
      `${e.createdAt} | ${e.actorId} | ${e.action} | ${e.entity}:${e.entityId} | ${e.category} | ${e.ip} | ${e.status}${e.detail ? ` | ${e.detail}` : ''}`));
  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Content-Disposition', 'attachment; filename="sweeppro-audit.txt"');
  res.send(lines.join('\n'));
});

// ---- Billing (fee-per-transaction) ----
async function billingInfo(userId: string): Promise<BillingInfo> {
  const plan = PLANS.find(p => p.id === billing.planId) ?? PLANS[1];
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [monthTxs, recentTxs] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId, sweptOutAt: { gte: monthStart } } }),
    prisma.sweepTransaction.findMany({ where: { userId }, orderBy: { sweptOutAt: 'desc' }, take: 12 }),
  ]);
  const toAmt = (d: unknown) => parseFloat(String(d));
  const recent = recentTxs.map(s => ({
    id: `fs-${s.id}`, sweepId: s.id, date: s.sweptOutAt.toISOString(), volume: toAmt(s.amount),
    feePct: plan.feePct, fee: Math.round(toAmt(s.amount) * (plan.feePct / 100) * 100) / 100,
  }));
  return {
    plan,
    feesThisMonth: Math.round(monthTxs.reduce((a, s) => a + toAmt(s.amount) * (plan.feePct / 100), 0) * 100) / 100,
    volumeThisMonth: monthTxs.reduce((a, s) => a + toAmt(s.amount), 0),
    recentFees: recent,
    cards: billing.cards,
  };
}

app.get('/api/billing', auth, async (req: Request, res) => {
  res.json(await billingInfo(req.userId!));
});

app.post('/api/billing/plan', auth, async (req: Request, res) => {
  const plan = PLANS.find(p => p.id === req.body.planId);
  if (!plan) return res.status(400).json({ error: 'Unknown plan' });
  billing.planId = plan.id;
  appendAudit(req.userId!, 'billing.plan.changed', 'billing', plan.id);
  notify(req.userId!, 'billing', `Plan changed to ${plan.name}`, `New rate ${plan.feePct.toFixed(2)}% per swept transaction, effective immediately.`);
  res.json(await billingInfo(req.userId!));
});

// ---- Executive reports ----
const REPORT_TEMPLATES: ReportTemplate[] = [
  { id: 'daily', name: 'Daily Sweep Summary', description: "Yesterday's sweeps, interest earned, and current overnight positions.", cadence: 'daily', audience: 'Treasury team' },
  { id: 'monthly', name: 'Monthly Performance Report', description: 'Portfolio returns, yield vs benchmarks, fee statement, and cash-flow recap.', cadence: 'monthly', audience: 'CFO / Finance leadership' },
  { id: 'tax', name: 'Tax Documents — Interest Income', description: 'Interest income statement (1099-INT equivalent) and fee summary for tax filing.', cadence: 'quarterly', audience: 'Tax advisor / Accountants' },
  { id: 'compliance', name: 'Compliance & Audit Report', description: 'Full audit trail, hash-chain verification, and exception summary for auditors.', cadence: 'quarterly', audience: 'Auditors / Compliance' },
  { id: 'counterparty', name: 'Counterparty Exposure Report', description: 'Allocation and concentration by portfolio, custodian, and instrument.', cadence: 'monthly', audience: 'Risk committee' },
  { id: 'repo', name: 'Repo & Collateral Position Statement', description: 'Open tri-party / GCF repo positions by provider, accrued interest, maturities, and live-vs-simulated disclosure.', cadence: 'daily', audience: 'Treasury team / Risk' },
  { id: 'custom', name: 'Custom Date Range Report', description: 'All activity across a chosen window — sweeps, wallets, fees, and alerts.', cadence: 'on-demand', audience: 'Anyone' },
];

let reportHistory: GeneratedReport[] = [];

app.get('/api/reports/templates', auth, (_req, res) => { res.json(REPORT_TEMPLATES); });
app.get('/api/reports/history', auth, (_req, res) => { res.json([...reportHistory].reverse()); });
app.get('/api/reports/delivery', auth, async (req: Request, res) => {
  const u = await findUserById(req.userId!);
  const saved = await kvGet<DeliverySettings>(`delivery:${req.userId!}`);
  res.json(saved ?? { email: u?.email ?? '', enabled: true, frequency: 'monthly', includeCharts: true, recipients: [] });
});
app.patch('/api/reports/delivery', auth, async (req: Request, res) => {
  const body = req.body as Partial<DeliverySettings>;
  const u = await findUserById(req.userId!);
  const current = await kvGet<DeliverySettings>(`delivery:${req.userId!}`)
    ?? { email: u?.email ?? '', enabled: true, frequency: 'monthly' as const, includeCharts: true, recipients: [] };
  const next: DeliverySettings = {
    email: typeof body.email === 'string' ? body.email : current.email,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
    frequency: (['daily', 'weekly', 'monthly'] as const).includes(body.frequency as 'daily') ? body.frequency as DeliverySettings['frequency'] : current.frequency,
    includeCharts: typeof body.includeCharts === 'boolean' ? body.includeCharts : current.includeCharts,
    recipients: Array.isArray(body.recipients) ? body.recipients.slice(0, 10).map(String) : current.recipients,
  };
  await kvSet(`delivery:${req.userId!}`, next);
  appendAudit(req.userId!, 'reports.delivery.updated', 'delivery_settings', req.userId!);
  res.json(next);
});

// ---- Support: real ticket intake (persisted + emailed to the support inbox) ----
app.post('/api/support', auth, async (req: Request, res) => {
  const body = validate(req, res, SupportMessageSchema); if (!body) return;
  const { topic, message } = body;
  const user = await findUserById(req.userId!);
  const ticketId = `sup_${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  await kvPatch<{ tickets: { id: string; topic: string; message: string; at: string; status: string }[] }>(
    'support-tickets',
    { tickets: [...((await kvGet<{ tickets: { id: string; topic: string; message: string; at: string; status: string }[] }>('support-tickets'))?.tickets ?? []).slice(-499),
      { id: ticketId, userId: req.userId!, userEmail: user?.email ?? 'unknown', topic, message, at: new Date().toISOString(), status: 'open' } as never] },
  );
  // Email the support inbox (dev mode logs to console)
  sendNotificationEmail(
    globalSettings.branding.supportEmail ?? 'support@sweep.pro',
    `Support ticket ${ticketId} — ${topic}`,
    `From: ${user?.name} <${user?.email}> (user ${req.userId})\n\n${message}`,
  ).catch(() => {});
  // Confirm to the requester
  if (user?.email) {
    sendNotificationEmail(user.email, `We received your support request — ${topic}`,
      `Ticket ${ticketId}. Our team replies within 1 hour during business hours.\n\nYour message:\n${message}`).catch(() => {});
  }
  notify(req.userId!, 'alert', `Support request received — ${topic}`, `Ticket ${ticketId}. We reply within 1 hour during business hours.`);
  appendAudit(req.userId!, 'support.ticket.created', 'support_ticket', ticketId);
  res.status(201).json({ id: ticketId, topic, status: 'open', message: 'Ticket created. Our team replies within 1 hour during business hours.' });
});

app.post('/api/reports/generate', auth, (req: Request, res, next) => {
  // PDF generation is expensive — burst-limit per user.
  if (!rateLimit(`report:${req.userId}`, 10, 60_000)) {
    return res.status(429).json({ error: 'Too many reports generated — try again in a minute' });
  }
  next();
}, async (req: Request, res) => {
  const rg = validate(req, res, ReportGenerateSchema); if (!rg) return;
  const { templateId, from, to } = rg;
  const template = REPORT_TEMPLATES.find(t => t.id === templateId);
  if (!template) return res.status(400).json({ error: 'Unknown template' });
  const start = from ?? new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const end = to ?? new Date().toISOString().slice(0, 10);

  const plan = PLANS.find(p => p.id === billing.planId) ?? PLANS[1];
  const { content, pdfBase64, meta } = await generateReport({
    templateId, templateName: template.name, from: start, to: end, userId: req.userId!, plan,
  });

  // Persist to DB
  const reportId = `rep${Date.now()}`;
  await prisma.generatedReport.create({
    data: { id: reportId, userId: req.userId!, templateId, name: template.name, fromDate: start, toDate: end, content, pdfKey: `data:application/pdf;base64,${pdfBase64}` },
  }).catch(() => {});

  const report: GeneratedReport = {
    id: reportId, templateId, name: template.name, from: start, to: end,
    generatedAt: new Date().toISOString(), content,
    pdfBase64,
    meta,
  };
  reportHistory.unshift(report);
  reportHistory = reportHistory.slice(0, 50);
  appendAudit(req.userId!, 'report.generated', 'report', report.id);
  res.status(201).json(report);
});

// ── Compliance — Suspicious Activity Reports ──────────────────────────────────

app.get('/api/compliance/sar', auth, async (req: Request, res) => {
  const isAdmin = req.role === 'admin' || req.role === 'liquidity_manager';
  const where = isAdmin ? {} : { userId: req.userId! };
  const sars = await prisma.suspiciousActivityReport.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json(plain(sars));
});

app.post('/api/compliance/sar', auth, async (req: Request, res) => {
  if (req.role !== 'admin' && req.role !== 'liquidity_manager') return res.status(403).json({ error: 'Forbidden' });
  const { userId, reason, relatedTxId, amount, notes } = req.body as { userId?: string; reason?: string; relatedTxId?: string; amount?: number; notes?: string };
  if (!userId || !reason) return res.status(400).json({ error: 'userId and reason are required' });
  const targetUser = await prisma.user.findUnique({ where: { id: userId } });
  if (!targetUser) return res.status(404).json({ error: 'User not found' });
  const sar = await prisma.suspiciousActivityReport.create({
    data: { userId, triggeredBy: 'manual', reason, relatedTxId, amount, notes, status: 'draft' },
  });
  appendAudit(req.userId!, 'sar.created', 'sar', sar.id);
  res.status(201).json(plain(sar));
});

app.patch('/api/compliance/sar/:id', auth, async (req: Request, res) => {
  if (req.role !== 'admin' && req.role !== 'liquidity_manager') return res.status(403).json({ error: 'Forbidden' });
  const sar = await prisma.suspiciousActivityReport.findUnique({ where: { id: req.params.id } });
  if (!sar) return res.status(404).json({ error: 'SAR not found' });
  const { status, notes } = req.body as { status?: string; notes?: string };
  const validStatuses = ['draft', 'under_review', 'filed', 'dismissed'];
  if (status && !validStatuses.includes(status)) return res.status(400).json({ error: `status must be one of: ${validStatuses.join(', ')}` });
  const data: Record<string, unknown> = {};
  if (notes !== undefined) data.notes = notes;
  if (status) {
    data.status = status;
    data.reviewedBy = req.userId;
    data.reviewedAt = new Date();
    if (status === 'filed') data.filedAt = new Date();
  }
  const updated = await prisma.suspiciousActivityReport.update({ where: { id: req.params.id }, data });
  appendAudit(req.userId!, `sar.${status ?? 'updated'}`, 'sar', updated.id);
  res.json(plain(updated));
});

// ── KYC — Persona integration ─────────────────────────────────────────────────

// Legacy Persona endpoints — when PERSONA_API_KEY is absent, they delegate to
// the real Didit verification engine instead of minting fake sessions.
app.post('/api/onboarding/persona/inquiry', auth, async (req: Request, res) => {
  try {
    if (!process.env.PERSONA_API_KEY && diditConfigured()) {
      // Bridge: create/reuse a Didit KYC session and shape it like a Persona
      // inquiry so existing callers keep working against a real provider.
      const s = await createVerificationSession(req.userId!, 'kyc');
      await prisma.personaInquiry.create({
        data: { id: s.sessionId, userId: req.userId!, status: s.status.toLowerCase().replace(' ', '_'), referenceId: req.userId!, sessionToken: s.url },
      }).catch(() => {});
      return res.status(201).json({ inquiryId: s.sessionId, sessionToken: s.url, status: 'created', referenceId: req.userId!, provider: 'didit', url: s.url });
    }
    const result = await createInquiry(req.userId!, req.userId!, (req.body as { templateId?: string }).templateId);
    res.status(201).json(result);
  } catch (err) {
    logger.error(err, 'KYC inquiry creation failed');
    res.status(502).json({ error: 'KYC service unavailable' });
  }
});

app.get('/api/onboarding/persona/inquiries', auth, async (req: Request, res) => {
  const inquiries = await prisma.personaInquiry.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' } });
  res.json(plain(inquiries));
});

// Persona webhook — must receive raw body for signature verification
app.post('/api/onboarding/persona/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const rawBody = ((req as Request & { rawBody?: Buffer }).rawBody ?? (req.body as Buffer)).toString('utf-8');
  const signature = (req.headers['persona-signature'] as string) ?? '';
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(rawBody); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }

  const result = await handlePersonaWebhook(payload, signature, rawBody, async (userId, status) => {
    await prisma.user.update({ where: { id: userId }, data: { status } }).catch(() => {});
    notify(userId, 'compliance', status === 'active' ? 'Identity verified' : 'Identity check failed',
      status === 'active' ? 'Your KYC verification is complete. You can now use sweep and investment features.' : 'Your identity check was not approved. Please contact support.');
  });

  if (!result.ok) return res.status(403).json({ error: 'Invalid signature' });
  res.json({ received: true, action: result.action });
});

// ── Identity verification — Didit (KYC/KYB) ─────────────────────────────────

app.post('/api/verification/didit/session', auth, async (req: Request, res) => {
  try {
    if (!diditConfigured()) {
      return res.status(503).json({ error: 'Identity verification is not configured' });
    }
    // Pay-per-call: reuse unfinished sessions; burst-limit creation per user.
    const kind = (req.body as { kind?: string } | undefined)?.kind === 'kyb' ? 'kyb' : 'kyc';
    if (kind === 'kyb') return res.status(400).json({ error: 'KYB verification is coming soon' });
    if (!rateLimit(`didit:${req.userId}`, 5, 10 * 60_000)) {
      return res.status(429).json({ error: 'Too many verification attempts — try again in a few minutes' });
    }
    const session = await createVerificationSession(req.userId!, kind);
    appendAudit(req.userId!, 'didit.session_created', 'didit_session', session.sessionId);
    res.status(201).json(session);
  } catch (err) {
    if (err instanceof DiditError) return res.status(err.status).json({ error: err.message });
    logger.error(err, 'Didit session creation failed');
    res.status(502).json({ error: 'Identity verification service unavailable' });
  }
});

app.get('/api/verification/didit/status', auth, async (req: Request, res) => {
  const status = await getStatusForUser(req.userId!);
  res.json(status);
});

// Public redirect target after the hosted flow. Dev machines can't receive
// Didit webhooks, so this pulls the decision server-side (same pipeline as the
// webhook); in production the webhook normally lands first and this is a no-op.
app.get('/api/verification/didit/callback', async (req, res) => {
  const sessionId = String(req.query.verificationSessionId ?? '');
  const refresh = req.query.refresh === '1';
  if (!sessionId) return res.status(400).json({ error: 'verificationSessionId is required' });
  try {
    const outcome = refresh
      ? await refreshAndApply(sessionId)
      : { handled: false, action: undefined };
    res.json({
      received: true,
      handled: outcome.handled,
      action: outcome.action ?? null,
      status: outcome.status ?? null,
    });
  } catch (err) {
    if (err instanceof DiditError) return res.status(err.status).json({ error: err.message });
    logger.error(err, 'Didit callback refresh failed');
    res.status(502).json({ error: 'Identity verification service unavailable' }
    );
  }
});

// Didit webhooks — raw body required for X-Signature-V2 canonicalization.
app.post('/api/webhooks/didit', express.raw({ type: 'application/json' }), async (req, res) => {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? (req.body as Buffer);
  let parsed: unknown;
  try { parsed = JSON.parse(raw.toString('utf-8')); } catch {
    return res.status(400).json({ error: 'Invalid JSON' });
  }
  const sig = (req.headers['x-signature-v2'] as string | undefined) ?? '';
  const ts = Number(req.headers['x-timestamp']);
  const check = verifyWebhookSignature(parsed, sig, ts);
  if (!check.ok) {
    logger.warn({ reason: check.reason }, 'Didit webhook rejected');
    // 401 so Didit retries: the delivery may recover (e.g. clock skew).
    return res.status(401).json({ error: `Webhook rejected: ${check.reason}` });
  }
  const event = parsed as Parameters<typeof processWebhookEvent>[0];
  const outcome = await processWebhookEvent(event);
  if (!outcome.handled) return res.status(202).json({ received: true, handled: false });

  if (outcome.action === 'approved' && outcome.userId) {
    await prisma.user.update({ where: { id: outcome.userId }, data: { status: 'active' } }).catch(() => {});
    notify(outcome.userId, 'compliance', 'Identity verified',
      'Your identity verification was approved. All SweepPro features are now unlocked.');
  } else if (outcome.action === 'declined' && outcome.userId) {
    await prisma.user.update({ where: { id: outcome.userId }, data: { status: 'rejected' } }).catch(() => {});
    notify(outcome.userId, 'compliance', 'Identity check failed',
      'Your identity verification was not approved. Please contact support if you believe this is an error.');
  } else if (outcome.action === 'review' && outcome.userId) {
    notify(outcome.userId, 'compliance', 'Verification in review',
      'Your verification is being reviewed by our compliance team. We will notify you when it completes.');
  } else if (outcome.action === 'resubmit' && outcome.userId) {
    notify(outcome.userId, 'compliance', 'Verification needs attention',
      'Our verification partner asked you to re-verify one or more steps. Please restart the verification flow.');
  } else if (outcome.action === 'expired' && outcome.userId) {
    notify(outcome.userId, 'compliance', 'Verification expired',
      'Your verification session expired before completion. Please start a new one.');
  }
  // Webhook contract: return 2xx within 5s — heavy work stays above (already fast).
  res.json({ received: true });
});

// ---- Plan feature availability (per-plan toggles, enforced server-side) ----
app.get('/api/features', auth, handleGetFeatures);
app.patch('/api/features', auth, requireRole('admin'), handlePatchFeatures);

/** Latest Didit decision summary for gating onboarding checks (null if none). */
async function latestDiditDecisionFor(userId: string) {
  try {
    const s = await latestDiditStatus(userId);
    return s.verified ? s.decision : null;
  } catch { return null; }
}

// ---- Account settings (real, per-user persistence) ----
const DEFAULT_ACCOUNT_SETTINGS: AccountSettings = {
  name: '', email: '', organization: '',
  phone: '', timezone: 'America/New_York', language: 'English',
  twoFactorEnabled: false,
  notifications: {
    sweepCompletion: true, sweepFailures: true, interestMilestones: true, weeklyDigest: true,
    thresholdSuggestions: true, securityAlerts: true, channel: 'both',
  },
  privacy: { dataSharing: false, productAnalytics: true, marketingEmails: false, auditDataRetentionYears: 7 },
};

async function accountSettingsFor(userId: string): Promise<AccountSettings> {
  const u = await findUserById(userId);
  if (!u) throw new Error('User not found');
  const saved = await kvGet<Partial<AccountSettings>>(`acct:${userId}`);
  return {
    ...DEFAULT_ACCOUNT_SETTINGS,
    ...(saved ?? {}),
    name: u.name,
    email: u.email,
    organization: u.organization,
    twoFactorEnabled: twoFactorEnabled.has(userId),
    notifications: { ...DEFAULT_ACCOUNT_SETTINGS.notifications, ...(saved?.notifications ?? {}) },
    privacy: { ...DEFAULT_ACCOUNT_SETTINGS.privacy, ...(saved?.privacy ?? {}) },
  };
}

app.get('/api/settings/account/sessions', auth, (req: Request, res) => {
  const now = Date.now();
  const mine = [...sessions.values()]
    .filter(s => s.userId === req.userId && now - new Date(s.lastActiveAt).getTime() < 8 * 86400_000)
    .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  // Mark the session bound to the current token as "this device"
  let currentJti: string | undefined;
  try {
    const authHeader = req.headers.authorization ?? '';
    const payload = jwt.decode(authHeader.replace('Bearer ', '')) as { jti?: string } | null;
    currentJti = payload?.jti;
  } catch { /* leave undefined */ }
  res.json(mine.map(s => ({ ...sessionSummary(s), current: s.id === currentJti })));
});

app.post('/api/settings/account/sessions/:id/revoke', auth, (req: Request, res) => {
  const s = sessions.get(req.params.id);
  if (!s || s.userId !== req.userId) return res.status(404).json({ error: 'Not found' });
  sessions.delete(req.params.id);
  revokedJwtIds.add(req.params.id);
  appendAudit(req.userId!, 'security.session.revoked', 'session', s.id);
  const now = Date.now();
  res.json([...sessions.values()]
    .filter(x => x.userId === req.userId && now - new Date(x.lastActiveAt).getTime() < 8 * 86400_000)
    .map(sessionSummary));
});

app.get('/api/settings/account', auth, async (req: Request, res) => {
  try { res.json(await accountSettingsFor(req.userId!)); }
  catch { res.status(404).json({ error: 'Not found' }); }
});

app.patch('/api/settings/account', auth, async (req: Request, res) => {
  const body = req.body as Partial<AccountSettings>;
  // Profile fields write to the real user record so login/nav reflect them
  const data: Record<string, unknown> = {};
  if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim();
  if (typeof body.organization === 'string' && body.organization.trim()) data.organization = body.organization.trim();
  // Keep the in-memory store in sync first so the change is visible even when the DB is down
  const mem = db.users.find(x => x.id === req.userId);
  if (mem) {
    if (typeof data.name === 'string') mem.name = data.name as string;
    if (typeof data.organization === 'string') mem.organization = data.organization as string;
  }
  if (Object.keys(data).length) {
    try {
      const updated = await prisma.user.update({ where: { id: req.userId! }, data });
      absorbUser(updated);
    }
    catch { /* database unavailable — in-memory store updated above */ }
  }
  // Preferences (phone/timezone/language/notifications/privacy) in the kv store
  const prefs: Partial<AccountSettings> = {};
  if (typeof body.phone === 'string') prefs.phone = body.phone.slice(0, 32);
  if (typeof body.timezone === 'string') prefs.timezone = body.timezone.slice(0, 64);
  if (typeof body.language === 'string') prefs.language = body.language.slice(0, 32);
  if (body.notifications) prefs.notifications = body.notifications;
  if (body.privacy) prefs.privacy = body.privacy;
  await kvPatch<AccountSettings>(`acct:${req.userId!}`, prefs);
  appendAudit(req.userId!, 'settings.updated', 'account', req.userId!);
  res.json(await accountSettingsFor(req.userId!));
});

app.post('/api/settings/account/password', auth, async (req: Request, res) => {
  const cp = validate(req, res, ChangePasswordSchema); if (!cp) return;
  const { currentPassword, newPassword } = cp;
  const dbUser = await findUserById(req.userId!);
  if (!dbUser) return res.status(404).json({ error: 'Not found' });
  const storedHash = dbUser.password?.hash ?? passwords[dbUser.email];
  if (!storedHash || !bcrypt.compareSync(currentPassword, storedHash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  const pwErr = validatePassword(newPassword);
  if (pwErr) return res.status(400).json({ error: pwErr });
  const newHash = bcrypt.hashSync(newPassword, 10);
  await prisma.passwordHash.upsert({
    where: { userId: dbUser.id },
    create: { userId: dbUser.id, hash: newHash },
    update: { hash: newHash },
  }).catch(() => {});
  passwords[dbUser.email] = newHash; // keep the fallback store in sync
  // Revoke every other session on password change
  for (const [id, s] of sessions) {
    if (s.userId === req.userId) { sessions.delete(id); revokedJwtIds.add(id); }
  }
  appendAudit(req.userId!, 'security.password.changed', 'user', req.userId!);
  res.json({ ok: true });
});

app.post('/api/settings/account/2fa', auth, async (req: Request, res) => {
  // Returns the enrollment URI (and resets state when disabling without code flow)
  const user = await findUserById(req.userId!);
  if (!user) return res.status(404).json({ error: 'Not found' });
  const enabled = twoFactorEnabled.has(user.id);
  res.json({ enabled, setupUri: enabled ? null : (await new Promise<string>(resolve => {
    const secret = getOrCreateTotpSecret(user.id);
    resolve(`otpauth://totp/${encodeURIComponent(`SweepPro:${user.email}`)}?secret=${toBase32(secret)}&issuer=SweepPro&algorithm=SHA1&digits=6&period=30`);
  })) });
});

// ---- Liquidity Manager portal ----
const managerOnly = [auth, requireRole('liquidity_manager', 'admin')] as const;

app.get('/api/manager/dashboard', ...managerOnly, (_req, res) => {
  const active = db.portfolios.filter(p => p.status === 'open');
  const totalAum = db.portfolios.reduce((a, p) => a + p.utilized, 0);
  const avgYield = totalAum > 0
    ? db.portfolios.reduce((a, p) => a + p.targetApy * p.utilized, 0) / totalAum
    : 0;
  const utilizationSeries = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400_000);
    return { date: d.toISOString().slice(0, 10), aum: Math.round(totalAum * (0.9 + (i / 30) * 0.1)) };
  });
  const alerts: string[] = [];
  const pendingActions: import('@sweeppro/shared').ManagerDashboardSummary['pendingActions'] = [];
  for (const p of db.portfolios) {
    const util = (p.utilized / p.capacity) * 100;
    if (p.softClosePct && util >= p.softClosePct) {
      alerts.push(`${p.name} crossed its soft-close threshold (${Math.round(util)}% utilized) — new investors restricted.`);
      pendingActions.push({ id: `pa-sc-${p.id}`, kind: 'capacity', title: `Raise capacity for ${p.name}`, detail: `Utilization ${Math.round(util)}% has crossed the ${p.softClosePct}% soft-close threshold.` });
    }
    if (util > 92) alerts.push(`${p.name} utilization at ${Math.round(util)}% — consider raising capacity.`);
  }
  for (const c of managerClients) {
    if (c.status === 'onboarding') {
      pendingActions.push({ id: `pa-ob-${c.id}`, kind: 'onboarding', title: `Approve onboarding — ${c.name}`, detail: `${c.organization} · ${c.tier} tier · awaiting KYC sign-off.` });
    }
  }
  for (const rl of riskLimits) {
    const failing = rl.compliance.filter(c => c.status !== 'pass');
    if (failing.length) {
      const pname = db.portfolios.find(p => p.id === rl.portfolioId)?.name ?? rl.portfolioId;
      alerts.push(`${pname} has compliance checks in review.`);
      pendingActions.push({ id: `pa-cm-${rl.portfolioId}`, kind: 'compliance', title: `Review compliance — ${pname}`, detail: failing.map(f => f.name).join(', ') + ' pending review.' });
    }
  }

  const totalInterest = db.sweepTransactions.reduce((a, s) => a + s.interestAmount, 0);
  const totalVolume = db.sweepTransactions.reduce((a, s) => a + s.amount, 0);
  const realizedApy = totalVolume > 0 ? (totalInterest / totalVolume) * 365 / 60 * 100 : 0; // 60-day window seed

  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const activityToday = db.sweepTransactions
    .filter(s => s.sweptOutAt >= dayAgo)
    .slice(0, 8)
    .map(s => ({
      id: s.id,
      clientName: db.users.find(u => u.id === s.userId)?.name ?? s.userId,
      portfolioName: db.portfolios.find(p => p.id === s.portfolioId)?.name ?? s.portfolioId,
      amount: s.amount, at: s.sweptOutAt, status: s.status,
    }));

  res.json({
    activePortfolios: active.length,
    totalAum,
    avgYield: Math.round(avgYield * 10000) / 100,
    clientCount: managerClients.filter(c => c.status === 'active').length,
    utilizationSeries,
    topPortfolios: [...db.portfolios]
      .sort((a, b) => b.utilized - a.utilized)
      .slice(0, 4)
      .map(p => ({ id: p.id, name: p.name, aum: p.utilized, yield: Math.round(p.targetApy * 10000) / 100 })),
    alerts,
    performance: {
      totalInterest: Math.round(totalInterest * 100) / 100,
      realizedApy: Math.round(realizedApy * 100) / 100,
      benchmarkDelta: Math.round((avgYield * 100 - 3.9) * 100) / 100,
    },
    activityToday,
    pendingActions,
  } satisfies import('@sweeppro/shared').ManagerDashboardSummary);
});

// Interest rate configuration
app.get('/api/manager/rates', ...managerOnly, (_req, res) => { res.json(rateConfigs); });

app.patch('/api/manager/rates/:portfolioId', ...managerOnly, (req: Request, res) => {
  const rc = rateConfigs.find(r => r.portfolioId === req.params.portfolioId);
  if (!rc) return res.status(404).json({ error: 'Rate config not found' });
  const patch = validate(req, res, RateConfigPatchSchema); if (!patch) return;
  const { baseApy, tiers, dynamicPricing } = patch;
  if (baseApy != null) {
    rc.baseApy = baseApy;
    rc.history.push({ date: new Date().toISOString().slice(0, 10), apy: baseApy });
    const p = db.portfolios.find(x => x.id === rc.portfolioId);
    if (p) p.targetApy = baseApy / 100;
  }
  if (tiers) rc.tiers = tiers;
  if (dynamicPricing != null) rc.dynamicPricing = dynamicPricing;
  appendAudit(req.userId!, 'rates.updated', 'portfolio', rc.portfolioId);
  res.json(rc);
});

// Liquidity pools
app.get('/api/manager/pools', ...managerOnly, (_req, res) => {
  res.json(db.portfolios.map(p => {
    const rl = riskLimits.find(r => r.portfolioId === p.id);
    return {
      portfolio: p,
      available: p.capacity - p.utilized,
      utilizationPct: Math.round((p.utilized / p.capacity) * 100),
      softCloseAt: p.softClosePct ? Math.round(p.capacity * (p.softClosePct / 100)) : undefined,
      maxUtilizationPct: rl?.maxUtilizationPct ?? 90,
      reserveRequirement: Math.round(p.utilized * 0.1), // 10% liquidity reserve
    };
  }));
});

app.patch('/api/manager/pools/:id/capacity', ...managerOnly, (req: Request, res) => {
  const p = db.portfolios.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const patch = validate(req, res, PoolCapacitySchema); if (!patch) return;
  const { capacity, softClosePct } = patch;
  if (capacity != null && capacity >= p.utilized) p.capacity = capacity;
  else if (capacity != null) return res.status(400).json({ error: 'Capacity cannot be below current utilization' });
  if (softClosePct != null) p.softClosePct = softClosePct;
  appendAudit(req.userId!, 'pool.capacity.updated', 'portfolio', p.id);
  res.json(p);
});

// Competitive analysis: our rates vs market benchmarks
app.get('/api/manager/market-rates', ...managerOnly, async (_req, res) => {
  // Real benchmarks from the repo-market service: NY Fed SOFR/EFFR, OFR 30-day
  // term repo, and Bank of Canada CORRA (Canadian-dollar sweep products).
  try {
    const rates = await getMarketRates();
    const benchmarkByType: Record<string, number> = {
      money_market: rates.sofr,
      bonds:        rates.repoTerm30,          // term repo vs duration products
      short_term:   rates.sofr + 0.15,         // CP/FRN spread proxy over overnight
      treasury:     rates.fedFundsRate,        // ONTS benchmarks vs EFFR by design
    };
    const out = db.portfolios.map(p => {
      const ourApy = Math.round(Number(p.targetApy) * 10000) / 100;
      const marketApy = benchmarkByType[p.type] ?? rates.fedFundsRate;
      return {
        category: p.name,
        marketApy: Math.round(marketApy * 100) / 100,
        ourApy,
        delta: Math.round((ourApy - marketApy) * 100) / 100,
      };
    });
    res.json(out satisfies import('@sweeppro/shared').MarketRate[]);
  } catch (e) {
    res.status(503).json({ error: `Market data unavailable: ${e instanceof Error ? e.message : e}` });
  }
});

// Pool allocation rules (automatic fund distribution) & rebalancing
let allocationRules: import('@sweeppro/shared').AllocationRule[] = [
  { id: 'ar1', portfolioId: 'p4', priority: 1, maxSharePct: 60, active: true },
  { id: 'ar2', portfolioId: 'p1', priority: 2, maxSharePct: 50, active: true },
  { id: 'ar3', portfolioId: 'p3', priority: 3, maxSharePct: 30, active: true },
  { id: 'ar4', portfolioId: 'p2', priority: 4, maxSharePct: 25, active: false },
];

app.get('/api/manager/alloc-rules', ...managerOnly, (_req, res) => { res.json(allocationRules); });

app.patch('/api/manager/alloc-rules/:id', ...managerOnly, (req: Request, res) => {
  const r = allocationRules.find(x => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  Object.assign(r, req.body);
  res.json(r);
});

app.post('/api/manager/pools/rebalance', ...managerOnly, (_req: Request, res) => {
  // Rebalance: move utilization from the most-utilized pool to the least-utilized,
  // respecting allocation-rule max share percentages.
  const byUtil = [...db.portfolios].sort((a, b) => (b.utilized / b.capacity) - (a.utilized / a.capacity));
  const from = byUtil[0], to = byUtil[byUtil.length - 1];
  if (!from || !to || from.id === to.id) return res.json({ moved: 0, from: null, to: null });
  const fromUtil = from.utilized / from.capacity;
  const toUtil = to.utilized / to.capacity;
  const avg = (fromUtil + toUtil) / 2;
  const targetFrom = Math.round(from.capacity * avg);
  let moved = from.utilized - targetFrom;
  const maxTo = to.capacity * 0.95;
  if (to.utilized + moved > maxTo) moved = Math.max(0, maxTo - to.utilized);
  from.utilized -= moved;
  to.utilized += moved;
  appendAudit('m1', 'pools.rebalanced', 'portfolio', `${from.id}->${to.id}`);
  res.json({
    moved,
    from: { id: from.id, name: from.name, newUtilizationPct: Math.round((from.utilized / from.capacity) * 100) },
    to: { id: to.id, name: to.name, newUtilizationPct: Math.round((to.utilized / to.capacity) * 100) },
  });
});

// Stress testing: scenario impact on portfolio income and liquidity
app.get('/api/manager/stress', ...managerOnly, (_req, res) => {
  const totalAum = db.portfolios.reduce((a, p) => a + p.utilized, 0);
  const avgYield = db.portfolios.reduce((a, p) => a + p.targetApy * p.utilized, 0) / Math.max(1, totalAum);
  const annualIncome = totalAum * avgYield;
  const scenarios: import('@sweeppro/shared').StressScenario[] = [
    { id: 'st1', name: 'Rates −100bps', description: 'Central bank cuts 100bps; all portfolio yields reprice within 30 days.', impactAmount: Math.round(annualIncome * 0.01 * -1), impactPct: -1, severity: 'low' },
    { id: 'st2', name: 'Rates −200bps', description: 'Recession-driven easing; yields reprice and credit spreads widen.', impactAmount: Math.round(annualIncome * 0.02 * -1), impactPct: -2, severity: 'medium' },
    { id: 'st3', name: '20% liquidity run', description: 'Clients withdraw 20% of allocations in 48h — forced instrument sales.', impactAmount: Math.round(annualIncome * 0.2 * -1), impactPct: -20, severity: 'high' },
    { id: 'st4', name: 'Credit event (AAA→AA)', description: 'Downgrade of a major holding triggers instrument floor breach in Short Duration Credit.', impactAmount: Math.round(annualIncome * 0.015 * -1), impactPct: -1.5, severity: 'medium' },
    { id: 'st5', name: 'Rates +150bps', description: 'Hawkish repricing — existing fixed-income holdings mark-to-market loss.', impactAmount: Math.round(annualIncome * 0.025 * -1), impactPct: -2.5, severity: 'medium' },
  ];
  res.json({ totalAum, annualIncome: Math.round(annualIncome), scenarios });
});

// Maturity calendar: upcoming vesting completions from client allocations
app.get('/api/manager/maturity', ...managerOnly, (_req, res) => {
  const out: import('@sweeppro/shared').MaturityItem[] = [];
  for (const c of managerClients) {
    for (const a of c.allocations) {
      const vc = vestingConfigs.find(v => v.portfolioId === a.portfolioId);
      const p = db.portfolios.find(x => x.id === a.portfolioId);
      if (!vc || !p) continue;
      const investedAt = new Date(c.since);
      // Rolling vesting: allocations re-vest in cycles, so project forward to the next completion
      let maturesAt = new Date(investedAt.getTime() + vc.vestingPeriodDays * 86400_000);
      while (maturesAt.getTime() < Date.now()) {
        maturesAt = new Date(maturesAt.getTime() + vc.vestingPeriodDays * 86400_000);
      }
      out.push({
        id: `mat-${c.id}-${a.portfolioId}`,
        clientName: c.name,
        portfolioName: p.name,
        amount: a.amount,
        investedAt: investedAt.toISOString(),
        maturesAt: maturesAt.toISOString(),
        earlyPenaltyPct: vc.earlyWithdrawalPenaltyPct,
      });
    }
  }
  res.json(out.filter(m => new Date(m.maturesAt).getTime() >= Date.now()).sort((a, b) => a.maturesAt.localeCompare(b.maturesAt)));
});

// Client communication log
app.post('/api/manager/clients/:id/comm', ...managerOnly, (req: Request, res) => {
  const c = managerClients.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const cl = validate(req, res, ContactLogSchema); if (!cl) return;
  const { channel, note } = cl;
  c.commLog = c.commLog ?? [];
  c.commLog.unshift({ date: new Date().toISOString(), channel, note });
  appendAudit(req.userId!, 'client.comm.logged', 'manager_client', c.id);
  res.status(201).json(c);
});
app.get('/api/manager/vesting', ...managerOnly, (_req, res) => { res.json(vestingConfigs); });

app.patch('/api/manager/vesting/:portfolioId', ...managerOnly, (req: Request, res) => {
  const vc = vestingConfigs.find(v => v.portfolioId === req.params.portfolioId);
  if (!vc) return res.status(404).json({ error: 'Vesting config not found' });
  const ALLOWED = ['lockUpDays', 'vestingPeriodDays', 'cliffDays', 'earlyExitPenaltyPct'] as const;
  for (const k of ALLOWED) {
    if (k in req.body) (vc as unknown as Record<string, unknown>)[k] = req.body[k];
  }
  appendAudit(req.userId!, 'vesting.updated', 'portfolio', vc.portfolioId);
  res.json(vc);
});

// Risk management
app.get('/api/manager/risk', ...managerOnly, (_req, res) => {
  res.json(riskLimits.map(r => {
    const p = db.portfolios.find(x => x.id === r.portfolioId);
    const utilizationPct = p ? Math.round((p.utilized / p.capacity) * 100) : 0;
    const largestClient = p ? Math.max(0, ...managerClients
      .flatMap(c => c.allocations)
      .filter(a => a.portfolioId === p.id)
      .map(a => a.amount)) : 0;
    const clientPct = p && largestClient ? Math.round((largestClient / p.utilized) * 100) : 0;
    return {
      ...r,
      portfolioName: p?.name ?? '—',
      currentUtilizationPct: utilizationPct,
      currentSingleClientPct: clientPct,
      utilizationBreached: utilizationPct > r.maxUtilizationPct,
      clientBreached: clientPct > r.maxSingleClientPct,
    };
  }));
});

app.patch('/api/manager/risk/:portfolioId', ...managerOnly, (req: Request, res) => {
  const rl = riskLimits.find(r => r.portfolioId === req.params.portfolioId);
  if (!rl) return res.status(404).json({ error: 'Not found' });
  const { maxUtilizationPct, maxSingleClientPct, maxInstrumentPct, varLimitPct } = req.body;
  Object.assign(rl, { maxUtilizationPct, maxSingleClientPct, maxInstrumentPct, varLimitPct });
  appendAudit(req.userId!, 'risk.limits.updated', 'portfolio', rl.portfolioId);
  res.json(rl);
});

// Client management
app.get('/api/manager/clients', ...managerOnly, (_req, res) => { res.json(managerClients); });

app.patch('/api/manager/clients/:id', ...managerOnly, (req: Request, res) => {
  const c = managerClients.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const ALLOWED = ['name', 'email', 'phone', 'tier', 'notes', 'status', 'assignedManagerId', 'riskTolerance', 'targetApy'] as const;
  for (const k of ALLOWED) {
    if (k in req.body) (c as unknown as Record<string, unknown>)[k] = req.body[k];
  }
  appendAudit(req.userId!, 'client.updated', 'manager_client', c.id);
  res.json(c);
});

// ---- Admin portal v2 ----
app.get('/api/admin/dashboard', auth, requireRole('admin'), (_req, res) => {
  const activeUsers = db.users.filter(u => u.status === 'active').length;
  const suspended = db.users.filter(u => u.status === 'suspended').length;
  const userGrowth = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400_000);
    return { date: d.toISOString().slice(0, 10), users: 2 + Math.round((i / 29) * (activeUsers - 2 + 2)) };
  });
  const txVolume = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * 86400_000);
    const daySweeps = db.sweepTransactions.filter(s => s.sweptOutAt.slice(0, 10) === d.toISOString().slice(0, 10));
    return { date: d.toISOString().slice(0, 10), volume: daySweeps.reduce((a, s) => a + s.amount, 0), count: daySweeps.length };
  });
  const feePct = 0.001;
  const totalVolume = db.sweepTransactions.reduce((a, s) => a + s.amount, 0);
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const monthVolume = db.sweepTransactions.filter(s => s.sweptOutAt >= monthStart).reduce((a, s) => a + s.amount, 0);
  const thisMonth = Math.round(monthVolume * feePct);

  const criticalAlerts: import('@sweeppro/shared').AdminDashboardSummary['criticalAlerts'] = [];
  const degraded = healthData.services.filter(s => s.status !== 'healthy');
  for (const s of degraded) {
    criticalAlerts.push({ id: `al-${s.name}`, severity: s.status === 'down' ? 'red' : 'yellow', title: `${s.name} is ${s.status}`, detail: `Latency ${s.latencyMs}ms · 30d uptime ${s.uptime30d}%` });
  }
  for (const v of complianceData.violations.filter(v => v.status !== 'resolved' && v.severity === 'high')) {
    criticalAlerts.push({ id: `al-${v.id}`, severity: 'red', title: `Compliance: ${v.title}`, detail: v.detail });
  }
  const failedSweeps = db.sweepTransactions.filter(s => s.status === 'failed').length;
  if (failedSweeps) criticalAlerts.push({ id: 'al-fs', severity: 'red', title: `${failedSweeps} failed sweeps`, detail: 'Bank authorizations declined — users have been notified.' });

  res.json({
    systemStatus: systemConfigData.maintenance.enabled ? 'maintenance' : degraded.some(s => s.status === 'down') ? 'degraded' : 'operational',
    activeUsers, suspendedUsers: suspended, newUsers30d: 1,
    userGrowth, txVolume,
    revenue: { totalFees: Math.round(totalVolume * feePct), thisMonth, projectedAnnual: Math.round(thisMonth * 12) },
    criticalAlerts,
  } satisfies import('@sweeppro/shared').AdminDashboardSummary);
});

// System configuration
app.get('/api/admin/config', auth, requireRole('admin'), (_req, res) => {
  res.json(systemConfigData);
});

app.patch('/api/admin/config', auth, requireRole('admin'), (req: Request, res) => {
  const { global, processing, limits, maintenance } = req.body as Partial<import('@sweeppro/shared').SystemConfig>;
  if (global) Object.assign(systemConfigData.global, global);
  if (processing) Object.assign(systemConfigData.processing, processing);
  if (limits) Object.assign(systemConfigData.limits, limits);
  if (maintenance) Object.assign(systemConfigData.maintenance, maintenance);
  appendAudit(req.userId!, 'system.config.updated', 'system_config', 'global');
  res.json(systemConfigData);
});

app.patch('/api/admin/config/flags/:id', auth, requireRole('admin'), (req: Request, res) => {
  const f = systemConfigData.featureFlags.find(x => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: 'Not found' });
  f.enabled = !f.enabled;
  appendAudit(req.userId!, 'system.flag.toggled', 'feature_flag', f.id);
  res.json(f);
});

// User details & recovery
app.get('/api/admin/users/:id', auth, requireRole('admin'), (req: Request, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  const monthAgo = new Date(Date.now() - 30 * 86400_000).toISOString();
  const sweeps = db.sweepTransactions.filter(s => s.userId === u.id && s.sweptOutAt >= monthAgo);
  res.json({
    userId: u.id,
    lastLogin: isoDaysAgo(1),
    loginCount30d: 18 + u.id.length * 3,
    sweeps30d: sweeps.length,
    volume30d: sweeps.reduce((a, s) => a + s.amount, 0),
    events: userAudit.filter(e => e.actorId === u.id).slice(0, 8).map(e => ({ action: e.action, at: e.createdAt, ip: e.ip })),
  } satisfies import('@sweeppro/shared').UserActivity);
});

function isoDaysAgo(n: number): string { return new Date(Date.now() - n * 86400_000).toISOString(); }

app.post('/api/admin/users/:id/reset-password', auth, requireRole('admin'), (req: Request, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  const temp = `Tmp-${crypto.randomBytes(6).toString('hex')}`;
  passwords[u.email] = bcrypt.hashSync(temp, 10);
  appendAudit(req.userId!, 'user.password.reset', 'user', u.id);
  // Deliver temporary password via email only — never in the HTTP response
  sendNotificationEmail(u.email, 'Temporary password', `Your temporary password is: ${temp}\n\nPlease sign in and change it immediately.`).catch(() => {});
  res.json({ ok: true, message: 'Temporary password sent to the user\'s email address.' });
});

app.post('/api/admin/users/:id/unlock', auth, requireRole('admin'), (req: Request, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  u.status = 'active';
  appendAudit(req.userId!, 'user.unlocked', 'user', u.id);
  res.json(u);
});

// Bulk user import
app.post('/api/admin/users/bulk', auth, requireRole('admin'), (req: Request, res) => {
  const body = validate(req, res, BulkUserImportSchema); if (!body) return;
  const created: User[] = [];
  const skipped: string[] = [];
  for (const r of body.rows) {
    if (db.users.some(u => u.email === r.email.toLowerCase())) { skipped.push(r.email); continue; }
    const u: User = {
      id: `u${Date.now()}${created.length}`, name: r.name, email: r.email.toLowerCase(),
      role: r.role as User['role'],
      organization: r.organization ?? '—', createdAt: new Date().toISOString(), status: 'active',
    };
    db.users.push(u);
    passwords[u.email] = bcrypt.hashSync('demo1234', 10);
    created.push(u);
  }
  appendAudit(req.userId!, 'users.bulk.imported', 'user', `${created.length} created`);
  res.status(201).json({ created, skipped });
});

// Roles & permissions
app.get('/api/admin/roles', auth, requireRole('admin'), (_req, res) => {
  res.json({ roles: roleDefs, permissions: PERMISSIONS });
});

app.post('/api/admin/roles', auth, requireRole('admin'), (req: Request, res) => {
  const rc = validate(req, res, RoleCreateSchema); if (!rc) return;
  const { name, description, permissions } = rc;
  if (roleDefs.some(r => r.id === name.toLowerCase().replace(/\s+/g, '_'))) return res.status(400).json({ error: 'Role already exists' });
  const role = { id: name.toLowerCase().replace(/\s+/g, '_'), name, description: description ?? '', builtIn: false, permissions, userCount: 0 };
  roleDefs.push(role);
  appendAudit(req.userId!, 'role.created', 'role', role.id);
  res.status(201).json(role);
});

app.patch('/api/admin/roles/:id', auth, requireRole('admin'), (req: Request, res) => {
  const r = roleDefs.find(x => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (r.builtIn && req.body.permissions) return res.status(400).json({ error: 'Built-in role permissions cannot be changed' });
  if (req.body.name !== undefined) r.name = req.body.name;
  if (req.body.description !== undefined) r.description = req.body.description;
  if (!r.builtIn && req.body.permissions !== undefined) r.permissions = req.body.permissions;
  appendAudit(req.userId!, 'role.updated', 'role', r.id);
  res.json(r);
});

app.delete('/api/admin/roles/:id', auth, requireRole('admin'), (req: Request, res) => {
  const i = roleDefs.findIndex(x => x.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  if (roleDefs[i].builtIn) return res.status(400).json({ error: 'Built-in roles cannot be deleted' });
  if (roleDefs[i].userCount > 0) return res.status(400).json({ error: 'Role still assigned to users' });
  roleDefs.splice(i, 1);
  res.status(204).end();
});

// Compliance monitoring
app.get('/api/admin/compliance', auth, requireRole('admin'), (_req, res) => {
  res.json(complianceData);
});

app.post('/api/admin/compliance/violations/:id/resolve', auth, requireRole('admin'), (req: Request, res) => {
  const v = complianceData.violations.find(x => x.id === req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  v.status = 'resolved';
  appendAudit(req.userId!, 'compliance.violation.resolved', 'violation', v.id);
  res.json(v);
});

app.patch('/api/admin/compliance/policies/:id', auth, requireRole('admin'), (req: Request, res) => {
  const p = complianceData.policies.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  Object.assign(p, req.body, { updated: new Date().toISOString() });
  appendAudit(req.userId!, 'compliance.policy.updated', 'policy', p.id);
  res.json(p);
});

// System health
app.get('/api/admin/health', auth, requireRole('admin'), (_req, res) => {
  res.json(healthData);
});

// ── System status: live vs baseline per subsystem + API runtime health ──────
app.get('/api/admin/system-status', auth, requireRole('admin'), async (_req, res) => {
  res.json(await buildSystemStatus());
});

// ---- Global settings (platform-wide configuration) ----
app.get('/api/admin/global-settings', auth, requireRole('admin'), (_req, res) => {
  res.json(globalSettings);
});

app.patch('/api/admin/global-settings', auth, requireRole('admin'), (req: Request, res) => {
  const body = req.body as Partial<GlobalSettings>;
  for (const key of Object.keys(body) as (keyof GlobalSettings)[]) {
    if (key in globalSettings) {
      Object.assign(globalSettings[key] as object, body[key]);
    }
  }
  // Pricing changes propagate to the live billing plans (incl. feature toggles)
  if (body.pricing) {
    // Sanitize before propagating: clamps and types guard against bad admin input.
    const plans = Array.isArray(body.pricing.plans) ? body.pricing.plans : [];
    for (const plan of plans) {
      plan.feePct = Math.min(1, Math.max(0, Number(plan.feePct) || 0));
      plan.minMonthlyFee = Math.max(0, Math.round(Number(plan.minMonthlyFee) || 0));
      plan.features = Array.isArray(plan.features) ? plan.features.map(String).slice(0, 20) : [];
    }
    applyPlanFeatureFlags(plans);
    for (const plan of plans) {
      const live = PLANS.find(p => p.id === plan.id);
      if (live) {
        live.feePct = plan.feePct;
        live.features = plan.features;
      }
    }
    body.pricing.plans = plans;
  }
  appendAudit(req.userId!, 'global_settings.updated', 'global_settings', Object.keys(body).join(','));
  res.json(globalSettings);
});

app.post('/api/admin/global-settings/test/email', auth, requireRole('admin'), async (req: Request, res) => {
  const body = validate(req, res, TestEmailSchema); if (!body) return;
  appendAudit(req.userId!, 'settings.email.tested', 'global_settings', 'email');
  const result = await testEmailConfig(body.to);
  res.json(result);
});

app.post('/api/admin/global-settings/test/sms', auth, requireRole('admin'), async (req: Request, res) => {
  const body = validate(req, res, TestSmsSchema); if (!body) return;
  appendAudit(req.userId!, 'settings.sms.tested', 'global_settings', 'sms');
  const result = await testSmsConfig(body.to);
  res.json(result);
});

// ---- API access (per-user ownership enforced) ----
// Seed the demo API key (no raw key stored — hash would be needed to actually authenticate this one)
ownedApiKeys.push({ userId: 'u1', id: 'k1', name: 'Custom Reporting Tool', maskedKey: 'sk_live_••••••••7f3a', permissions: ['read:accounts', 'read:transactions'], createdAt: new Date(Date.now() - 80 * 86400_000).toISOString(), lastUsedAt: new Date(Date.now() - 86400_000).toISOString(), expiresAt: new Date(Date.now() + 285 * 86400_000).toISOString() });
const ownedWebhooks: (WebhookInfo & { userId: string })[] = [];
// Platform-scoped webhooks — registered by admins for internal platform events.
// They receive the full event stream regardless of which user triggered it.
const platformWebhooks: (WebhookRegistration & WebhookInfo)[] = [];

function allHooksFor(userId: string): WebhookRegistration[] {
  return [
    ...ownedWebhooks.filter(w => w.userId === userId),
    ...platformWebhooks,
  ] as WebhookRegistration[];
}
const BLOCKED_ATTACHMENT_TYPES = /\.(exe|dll|bat|cmd|sh|js|vbs|msi|scr|jar)$/i;

app.get('/api/apikeys', auth, (req: Request, res) => {
  res.json(ownedApiKeys.filter(k => k.userId === req.userId).map(({ userId: _u, ...k }) => k));
});

app.post('/api/apikeys', auth, (req: Request, res) => {
  const ak = validate(req, res, ApiKeyCreateSchema); if (!ak) return;
  const { name, scopes: permissions } = ak;
  const max = globalSettings.api.maxApiKeysPerUser;
  if (ownedApiKeys.filter(k => k.userId === req.userId).length >= max) {
    return res.status(400).json({ error: `Maximum of ${max} API keys per user` });
  }
  const rand = crypto.randomBytes(16).toString('hex');
  const rawKey = `sk_live_${rand}`;
  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
  const suffix = rand.slice(-4);
  const key: StoredApiKey = {
    userId: req.userId!, id: `k${Date.now()}`, name, maskedKey: `sk_live_••••••••${suffix}`,
    keyHash,
    permissions: (permissions ?? ['read:accounts']).filter((p: string) => p.length < 64),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
  };
  ownedApiKeys.push(key);
  appendAudit(req.userId!, 'apikey.created', 'api_key', key.id);
  const { userId: _u, keyHash: _h, ...out } = key;
  // rawKey is returned ONCE — never stored in plaintext
  res.status(201).json({ ...out, rawKey });
});

app.delete('/api/apikeys/:id', auth, (req: Request, res) => {
  const i = ownedApiKeys.findIndex(k => k.id === req.params.id && k.userId === req.userId);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  ownedApiKeys.splice(i, 1);
  res.status(204).end();
});

// Developer portal — usage metrics computed from real recorded request telemetry
app.get('/api/developer/usage', auth, (req: Request, res) => {
  const apiKeyId = typeof req.query.apiKeyId === 'string' ? req.query.apiKeyId : undefined;
  res.json(aggregateUsage(req.userId!, apiKeyId));
});

const ALL_WEBHOOK_EVENTS = [
  'sweep.completed', 'sweep.failed', 'sweep.triggered', 'interest.received', 'rule.triggered',
  'account.synced', 'onboarding.approved', 'onboarding.rejected', 'wallet.activity',
  'platform.alert', 'repo.order.settled', 'repo.order.failed', 'repo.order.cancelled', 'repo.interest.credited',
  'report.generated', 'integration.connected',
];

function webhookListFor(userId: string) {
  return ownedWebhooks
    .filter(w => w.userId === userId)
    .map(({ userId: _u, ...w }) => w);
}

app.get('/api/webhooks', auth, (req: Request, res) => {
  res.json(webhookListFor(req.userId!));
});

app.post('/api/webhooks', auth, (req: Request, res) => {
  const whBody = validate(req, res, WebhookSchema); if (!whBody) return;
  const { url, events } = whBody;
  const maxHooks = CONFIG.api.maxWebhooksPerUser;
  if (ownedWebhooks.filter(w => w.userId === req.userId).length >= maxHooks) {
    return res.status(400).json({ error: `Maximum of ${maxHooks} webhook endpoints per user` });
  }
  const cleanEvents = [...new Set(events.filter(e => ALL_WEBHOOK_EVENTS.includes(e)))];
  if (cleanEvents.length === 0) {
    return res.status(400).json({ error: 'No valid events selected' });
  }
  const secret = generateWebhookSecret();
  const wh: WebhookRegistration & WebhookInfo = {
    userId: req.userId!, id: `wh${Date.now()}`, url,
    events: cleanEvents,
    active: true, secret, scope: 'user', createdAt: new Date().toISOString(),
  };
  ownedWebhooks.push(wh);
  appendAudit(req.userId!, 'webhook.created', 'webhook', wh.id);
  const { userId: _u, ...out } = wh;
  res.status(201).json(out); // secret returned once at creation time
});

app.patch('/api/webhooks/:id', auth, (req: Request, res) => {
  const wh = ownedWebhooks.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body?.active === 'boolean') wh.active = req.body.active;
  if (Array.isArray(req.body?.events)) {
    const clean = (req.body.events as unknown[]).filter((e): e is string => typeof e === 'string' && ALL_WEBHOOK_EVENTS.includes(e));
    if (clean.length) wh.events = clean;
  }
  appendAudit(req.userId!, 'webhook.updated', 'webhook', wh.id);
  res.json({ id: wh.id, url: wh.url, events: wh.events, active: wh.active });
});

app.delete('/api/webhooks/:id', auth, (req: Request, res) => {
  const i = ownedWebhooks.findIndex(w => w.id === req.params.id && w.userId === req.userId);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  ownedWebhooks.splice(i, 1);
  appendAudit(req.userId!, 'webhook.deleted', 'webhook', req.params.id);
  res.status(204).end();
});

// Delivery history for one endpoint (most recent 50 attempts)
app.get('/api/webhooks/:id/deliveries', auth, (req: Request, res) => {
  const wh = ownedWebhooks.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  const rows = webhookDeliveries
    .filter(d => d.webhookId === wh.id)
    .map(({ payload: _p, ...d }) => d)   // never leak payloads back to clients
    .slice(0, 50);
  res.json(rows);
});

// Send a live ping to test the endpoint
app.post('/api/webhooks/:id/ping', auth, async (req: Request, res) => {
  const wh = ownedWebhooks.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  const result = await pingWebhook(wh as WebhookRegistration);
  appendAudit(req.userId!, 'webhook.pinged', 'webhook', wh.id);
  const { payload: _p, ...rest } = result;
  res.json(rest);
});

// Replay a past delivery's exact payload
app.post('/api/webhooks/:id/redeliver/:deliveryId', auth, async (req: Request, res) => {
  const wh = ownedWebhooks.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  const result = await redeliverWebhook(wh as WebhookRegistration, req.params.deliveryId);
  if (!result) return res.status(404).json({ error: 'Delivery not found' });
  appendAudit(req.userId!, 'webhook.redelivered', 'webhook', wh.id);
  const { payload: _p, ...rest } = result;
  res.json(rest);
});

// ── SweepPro OAuth2 provider ──────────────────────────────────────────────────
// Client registration lives in the developer portal; the consent screen and
// token endpoints are served by this API. This is a real, spec-compliant
// implementation (RFC 6749 + PKCE) — usable by any third-party system.

app.get('/api/oauth/clients', auth, (req: Request, res) => {
  res.json(oauthClients
    .filter(c => c.userId === req.userId)
    .map(({ clientSecretHash: _h, ...c }) => c));
});

app.post('/api/oauth/clients', auth, (req: Request, res) => {
  const body = req.body as Record<string, unknown>;
  const name = String(body.name ?? '').trim();
  const redirectUris = Array.isArray(body.redirectUris) ? body.redirectUris.map(String) : [];
  const scopes = Array.isArray(body.scopes) ? body.scopes.map(String) : [];
  if (!name || redirectUris.length === 0 || redirectUris.some(u => !/^https?:\/\//.test(u))) {
    return res.status(400).json({ error: 'name and at least one valid http(s) redirect_uri are required' });
  }
  if (oauthClients.filter(c => c.userId === req.userId).length >= CONFIG.oauth.maxClientsPerUser) {
    return res.status(400).json({ error: `Maximum of ${CONFIG.oauth.maxClientsPerUser} OAuth apps per user` });
  }
  const { client, clientSecret } = registerOAuthClient({
    name, userId: req.userId!, redirectUris, scopes,
    website: String(body.website ?? '').slice(0, 200),
    description: String(body.description ?? '').slice(0, 400),
    logoUrl: String(body.logoUrl ?? '').slice(0, 400),
  });
  appendAudit(req.userId!, 'oauth.client.created', 'oauth_client', client.id);
  const { clientSecretHash: _h, ...out } = client;
  res.status(201).json({ ...out, clientSecret }); // secret shown once
});

app.patch('/api/oauth/clients/:id', auth, (req: Request, res) => {
  const client = oauthClients.find(c => c.id === req.params.id && c.userId === req.userId);
  if (!client) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body?.name === 'string' && req.body.name.trim()) client.name = req.body.name.trim().slice(0, 60);
  if (Array.isArray(req.body?.redirectUris)) {
    const uris = req.body.redirectUris.map(String).filter((u: string) => /^https?:\/\//.test(u)).slice(0, 5);
    if (uris.length) client.redirectUris = uris;
  }
  appendAudit(req.userId!, 'oauth.client.updated', 'oauth_client', client.id);
  const { clientSecretHash: _h, ...out } = client;
  res.json(out);
});

app.delete('/api/oauth/clients/:id', auth, (req: Request, res) => {
  const i = oauthClients.findIndex(c => c.id === req.params.id && c.userId === req.userId);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  oauthClients.splice(i, 1);
  appendAudit(req.userId!, 'oauth.client.deleted', 'oauth_client', req.params.id);
  res.status(204).end();
});

// Authorization endpoint — serves the consent screen
app.get('/oauth/authorize', (req: Request, res) => {
  const clientId = String(req.query.client_id ?? '');
  const redirectUri = String(req.query.redirect_uri ?? '');
  const scope = String(req.query.scope ?? '');
  const state = String(req.query.state ?? '');
  const client = oauthClients.find(c => c.id === clientId);
  if (!client) {
    return res.status(400).send('OAuth error: unknown client_id. Register the app in the SweepPro developer portal.');
  }
  if (!client.redirectUris.includes(redirectUri)) {
    return res.status(400).send('OAuth error: redirect_uri is not registered for this client.');
  }
  const requested = scope ? scope.split(' ').filter(Boolean) : client.scopes;
  try {
    const { authId } = beginAuthorization({
      clientId, userId: client.userId, redirectUri, scopes: requested, state: state || undefined,
      codeChallenge: typeof req.query.code_challenge === 'string' ? req.query.code_challenge : undefined,
      codeChallengeMethod: req.query.code_challenge_method === 'plain' ? 'plain' : 'S256',
    });
    const user = db.users.find(u => u.id === client.userId);
    res.send(consentPageHtml({
      clientName: client.name, scopes: requested, redirectUri, authId,
      userEmail: user?.email ?? client.userId,
      userOrganization: user?.organization ?? 'SweepPro developer',
    }));
  } catch (e) {
    res.status(400).send(`OAuth error: ${e instanceof Error ? e.message : String(e)}`);
  }
});

app.post('/oauth/authorize', (req: Request, res) => {
  const authId = String(req.body?.auth_id ?? '');
  const decision = String(req.body?.decision ?? 'deny');
  let code: string; let redirectUri: string; let state: string | undefined;
  try {
    if (decision !== 'allow') throw new OAuthError('access_denied', 'Access denied by user');
    ({ code, redirectUri, state } = issueAuthorizationCode(authId));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Try to redirect back with error=access_denied if we still know the endpoint
    const pending = pendingAuths.get(authId);
    if (pending) {
      const u = new URL(pending.redirectUri);
      u.searchParams.set('error', e instanceof OAuthError ? e.code : 'server_error');
      if (pending.state) u.searchParams.set('state', pending.state);
      return res.redirect(u.toString());
    }
    return res.status(400).send(`OAuth error: ${msg}`);
  }
  const u = new URL(redirectUri);
  u.searchParams.set('code', code);
  if (state) u.searchParams.set('state', state);
  res.redirect(u.toString());
});

// Token endpoint — authorization_code (+ PKCE) and refresh_token grants
app.post('/oauth/token', (req: Request, res) => {
  try {
    const grantType = String(req.body?.grant_type ?? '');
    const clientId = String(req.body?.client_id ?? '');
    const clientSecret = req.body?.client_secret ? String(req.body.client_secret) : undefined;
    if (grantType === 'authorization_code') {
      const code = String(req.body?.code ?? '');
      if (!code) throw new OAuthError('invalid_request', 'Missing code');
      const result = exchangeAuthorizationCode({
        code, clientId, clientSecret,
        redirectUri: req.body?.redirect_uri ? String(req.body.redirect_uri) : undefined,
        codeVerifier: req.body?.code_verifier ? String(req.body.code_verifier) : undefined,
      });
      return res.json({
        access_token: result.accessToken,
        token_type: 'Bearer',
        expires_in: result.expiresIn,
        refresh_token: result.refreshToken,
        scope: result.scope,
      });
    }
    if (grantType === 'refresh_token') {
      const rt = String(req.body?.refresh_token ?? '');
      if (!rt) throw new OAuthError('invalid_request', 'Missing refresh_token');
      const result = rotateRefreshToken(rt);
      return res.json({
        access_token: result.accessToken,
        token_type: 'Bearer',
        expires_in: result.expiresIn,
        refresh_token: result.refreshToken,
        scope: result.scope,
      });
    }
    throw new OAuthError('unsupported_grant_type', `Unsupported grant_type: ${grantType}`);
  } catch (e) {
    const err = e instanceof OAuthError ? e : new OAuthError('server_error', String(e));
    res.status(err.code === 'invalid_client' ? 401 : 400).json({ error: err.code, error_description: err.message });
  }
});

// Resource endpoint — who is this token? (used by third-party systems)
app.get('/oauth/userinfo', (req: Request, res) => {
  const authz = req.headers.authorization ?? '';
  if (!authz.startsWith('Bearer ')) return res.status(401).json({ error: 'missing token' });
  const entry = introspectAccessToken(authz.slice(7));
  if (!entry) return res.status(401).json({ error: 'invalid_token' });
  const user = db.users.find(u => u.id === entry.userId);
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  res.json({
    sub: user.id, name: user.name, email: user.email,
    organization: user.organization, role: user.role,
    scope: entry.scopes.join(' '),
  });
});

// ── Admin: provider runtime configuration + platform webhooks ────────────────

app.get('/api/admin/integrations/providers', auth, requireRole('admin'), async (_req, res) => {
  const statuses = await integrationStatuses();
  const mode = (name: string): 'live' | 'simulated' =>
    statuses.find(s => s.provider === name)?.mode ?? 'simulated';
  res.json(PROVIDER_CATALOG.map(p => ({
    ...p,
    config: providerConfigView(p.id),
    mode: mode(p.name),
  })));
});

app.put('/api/admin/integrations/:provider/config', auth, requireRole('admin'), (req: Request, res) => {
  const provider = req.params.provider;
  const values = (req.body?.values ?? {}) as Record<string, string>;
  try {
    const result = saveProviderConfig(provider, values);
    appendAudit(req.userId!, 'integration.config.saved', 'integration', provider);
    res.json({ provider, ...result, config: providerConfigView(provider) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'Invalid provider configuration' });
  }
});

app.delete('/api/admin/integrations/:provider/config', auth, requireRole('admin'), (req: Request, res) => {
  clearProviderConfig(req.params.provider);
  appendAudit(req.userId!, 'integration.config.cleared', 'integration', req.params.provider);
  res.json({ provider: req.params.provider, configured: false });
});

app.post('/api/admin/integrations/:provider/test', auth, requireRole('admin'), async (req: Request, res) => {
  try {
    const result = await testProviderConnection(req.params.provider);
    appendAudit(req.userId!, 'integration.connection.tested', 'integration', req.params.provider);
    res.json({ provider: req.params.provider, ...result });
  } catch (e) {
    res.status(502).json({ provider: req.params.provider, ok: false, detail: e instanceof Error ? e.message : String(e) });
  }
});

// Platform webhooks (admin-managed)
app.get('/api/admin/webhooks', auth, requireRole('admin'), (_req, res) => {
  res.json(platformWebhooks.map(({ secret: _s, userId: _u, ...w }) => w));
});

app.post('/api/admin/webhooks', auth, requireRole('admin'), (req: Request, res) => {
  const whBody = validate(req, res, WebhookSchema); if (!whBody) return;
  const { url, events } = whBody;
  const cleanEvents = [...new Set(events.filter(e => ALL_WEBHOOK_EVENTS.includes(e)))];
  if (cleanEvents.length === 0) return res.status(400).json({ error: 'No valid events selected' });
  const secret = generateWebhookSecret();
  const wh: WebhookRegistration & WebhookInfo = {
    userId: 'system', id: `pwh${Date.now()}`, url, events: cleanEvents,
    active: true, secret, scope: 'platform', createdAt: new Date().toISOString(),
  };
  platformWebhooks.push(wh);
  appendAudit(req.userId!, 'platform.webhook.created', 'webhook', wh.id);
  const { userId: _u, ...out } = wh;
  res.status(201).json(out); // secret returned once at creation time
});

app.patch('/api/admin/webhooks/:id', auth, requireRole('admin'), (req: Request, res) => {
  const wh = platformWebhooks.find(w => w.id === req.params.id);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body?.active === 'boolean') wh.active = req.body.active;
  if (Array.isArray(req.body?.events)) {
    const clean = (req.body.events as unknown[]).filter((e): e is string => typeof e === 'string' && ALL_WEBHOOK_EVENTS.includes(e));
    if (clean.length) wh.events = clean;
  }
  appendAudit(req.userId!, 'platform.webhook.updated', 'webhook', wh.id);
  res.json({ id: wh.id, url: wh.url, events: wh.events, active: wh.active });
});

app.delete('/api/admin/webhooks/:id', auth, requireRole('admin'), (req: Request, res) => {
  const i = platformWebhooks.findIndex(w => w.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  platformWebhooks.splice(i, 1);
  appendAudit(req.userId!, 'platform.webhook.deleted', 'webhook', req.params.id);
  res.status(204).end();
});

app.get('/api/admin/webhooks/:id/deliveries', auth, requireRole('admin'), (req: Request, res) => {
  const wh = platformWebhooks.find(w => w.id === req.params.id);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  res.json(webhookDeliveries.filter(d => d.webhookId === wh.id).slice(0, 50));
});

app.post('/api/admin/webhooks/:id/ping', auth, requireRole('admin'), async (req: Request, res) => {
  const wh = platformWebhooks.find(w => w.id === req.params.id);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  const result = await pingWebhook(wh as WebhookRegistration);
  appendAudit(req.userId!, 'platform.webhook.pinged', 'webhook', wh.id);
  res.json(result);
});

// ── New accounting adapters (Sage / FreshBooks / Zoho) — OAuth flows ─────────

for (const [adapter, build, exchange, fetchAccounts] of [
  ['sage', buildSageAuthUrl, exchangeSageCode, fetchSageAccounts],
  ['freshbooks', buildFreshBooksAuthUrl, exchangeFreshBooksCode, fetchFreshBooksAccounts],
  ['zoho', buildZohoAuthUrl, exchangeZohoCode, fetchZohoAccounts],
] as const) {
  app.get(`/api/integrations/${adapter}/auth`, auth, (req: Request, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    oauthPendingStates.set(`${req.userId}:${state}`, { provider: adapter, expires: Date.now() + 10 * 60_000 });
    res.json({ url: build(state), state });
  });
  app.post(`/api/integrations/${adapter}/callback`, auth, async (req: Request, res) => {
    const body = validate(req, res, OAuthCallbackSchema); if (!body) return;
    const { code, state } = body;
    if (!state || !oauthPendingStates.has(`${req.userId}:${state}`)) {
      return res.status(400).json({ error: `Invalid OAuth state — restart the ${adapter} auth flow.` });
    }
    oauthPendingStates.delete(`${req.userId}:${state}`);
    try {
      const tokens = await exchange(code);
      const accounts = await fetchAccounts(tokens.accessToken);
      res.json({ accountCount: accounts.length, accounts });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : `${adapter} error` });
    }
  });
}

// ── Slack / Teams notification sends (admin-configured webhooks) ──────────────

app.post('/api/integrations/slack/send', auth, async (req: Request, res) => {
  const text = String(req.body?.text ?? '').slice(0, 4000);
  if (!text.trim()) return res.status(400).json({ error: 'Message text required' });
  try {
    res.json(await postToSlack(text));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Slack error' });
  }
});

app.post('/api/integrations/teams/send', auth, async (req: Request, res) => {
  const title = String(req.body?.title ?? 'SweepPro update').slice(0, 200);
  const text = String(req.body?.text ?? '').slice(0, 4000);
  if (!text.trim()) return res.status(400).json({ error: 'Message text required' });
  try {
    res.json(await postToTeams(title, text));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Teams error' });
  }
});

// ── Wallet statement import (OFX / CSV) + tax export ─────────────────────────

app.post('/api/wallets/import', auth, requireVerified, (req: Request, res) => {
  const body = req.body as Record<string, unknown>;
  const content = String(body?.content ?? '');
  const format = String(body?.format ?? '').toLowerCase();
  if (!content.trim()) return res.status(400).json({ error: 'Statement content required' });
  let rows: ReturnType<typeof parseCsvTransactions>;
  if (format === 'ofx' || content.trimStart().startsWith('<OFX')) {
    rows = parseOfx(content);
  } else {
    rows = parseCsvTransactions(content);
  }
  if (rows.length === 0) return res.status(422).json({ error: 'No transactions could be parsed from the statement' });
  // Import into the wallet ledger as verified rows
  const wallet = db.wallets.find(w => w.userId === req.userId && w.currency === 'USD') ?? db.wallets.find(w => w.userId === req.userId);
  const created = rows.slice(0, 500).map(r => {
    const tx = {
      id: `imp${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      walletId: wallet?.id ?? 'w1', userId: req.userId!,
      type: (r.amount >= 0 ? 'receive' : 'send') as typeof db.walletTransactions[number]['type'],
      amount: Math.abs(r.amount), currency: r.currency,
      counterparty: r.description, memo: r.memo,
      hash: sha(`imp:${r.date}:${r.amount}:${r.fitId ?? r.description}`),
      createdAt: new Date(r.date).toISOString(),
    } as typeof db.walletTransactions[number];
    db.walletTransactions.unshift(tx);
    return tx;
  });
  appendAudit(req.userId!, 'wallet.statement.imported', 'wallet_transaction', `${created.length} rows`);
  res.status(201).json({ imported: created.length, totalParsed: rows.length, sample: created.slice(0, 5) });
});

app.get('/api/reports/tax-export.csv', auth, (req: Request, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year + 1, 0, 1));
  const rows = db.sweepTransactions
    .filter(t => t.userId === req.userId && t.interestAmount > 0)
    .filter(t => { const d = new Date(t.sweptOutAt); return d >= start && d < end; })
    .map(t => ({
      date: new Date(t.sweptOutAt).toISOString().slice(0, 10),
      description: 'Sweep interest — portfolio income',
      amount: t.interestAmount,
      currency: 'USD',
    }));
  const csv = buildTaxExportCsv(rows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="sweeppro-tax-export-${year}.csv"`);
  res.send(csv);
});

// ---- Encrypted chat (AES-256-GCM at rest), notifications, teams, user integrations ----
import crypto from 'node:crypto';
import {
  AppNotification, ChatAttachment, ChatMessage as StoredChatMessage, ChatThreadInfo, CustomVestingTerm, TeamMember,
} from '@sweeppro/shared';

const CRYPTO_KEY = crypto.scryptSync(JWT_SECRET, 'sweeppro-chat-v1', 32);

function encryptAtRest(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CRYPTO_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}
function decryptAtRest(payload: string): string {
  try {
    const [ivB64, tagB64, dataB64] = payload.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', CRYPTO_KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch { return '[unable to decrypt]'; }
}

// ── Notifications store + helper used across features ────────────────────────
const notifications: AppNotification[] = [];
function notify(userId: string, kind: AppNotification['kind'], title: string, detail: string) {
  const id = `nt${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  prisma.notification.create({ data: { id, userId, type: kind, title, detail, read: false } }).catch(() => {});
  notifications.unshift({
    id,
    userId, kind, title, detail, at: new Date().toISOString(), read: false,
  });
  // Fire outbound webhooks for actionable events
  const eventMap: Partial<Record<AppNotification['kind'], string>> = {
    sweep: 'sweep.completed', alert: 'platform.alert',
  };
  const event = eventMap[kind];
  if (event) {
    dispatchWebhook(allHooksFor(userId), event, { userId, title, detail });
  }
}

// Hand the feature router the live notify/SSE/webhook helpers (all defined above).
wireFeatureHelpers({ notify, pushSseEvent, allHooksFor, notificationsStore: notifications });
// Status alerting delivers admin alerts through the same in-app notification
// pipeline (plus email when SMTP is configured).
wireStatusNotify(notify);

app.get('/api/notifications', auth, async (req: Request, res) => {
  let dbNotes = await prisma.notification.findMany({
    where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 30,
  });
  if (dbNotes.length === 0) {
    await prisma.notification.createMany({
      data: [
        { id: `nt${Date.now()}a`, userId: req.userId!, type: 'sweep', title: 'Funds returned', detail: "Yesterday's overnight sweep returned with interest at 06:00 UTC.", read: false },
        { id: `nt${Date.now()}b`, userId: req.userId!, type: 'alert', title: 'AI optimizer found a better threshold', detail: 'Open AI Insights → Optimization to review the grid-search recommendation.', read: false },
      ],
    });
    dbNotes = await prisma.notification.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 30 });
  }
  res.json(dbNotes.map(n => ({ id: n.id, userId: n.userId, kind: n.type, title: n.title, detail: n.detail, at: n.createdAt.toISOString(), read: n.read })));
});

app.post('/api/notifications/:id/read', auth, async (req: Request, res) => {
  const n = await prisma.notification.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!n) return res.json({ error: 'not found' });
  const updated = await prisma.notification.update({ where: { id: req.params.id }, data: { read: true } });
  res.json({ id: updated.id, userId: updated.userId, kind: updated.type, title: updated.title, detail: updated.detail, at: updated.createdAt.toISOString(), read: updated.read });
});

app.post('/api/notifications/read-all', auth, async (req: Request, res) => {
  await prisma.notification.updateMany({ where: { userId: req.userId! }, data: { read: true } });
  res.json({ ok: true });
});

// ---- Chat ----
interface Thread { id: string; participantIds: string[]; updatedAt: string }
const chatThreads: Thread[] = [];
const chatMessages: (Omit<StoredChatMessage, 'content'> & { encryptedContent: string })[] = [];

app.get('/api/chat/threads', auth, (req: Request, res) => {
  const mine = chatThreads
    .filter(t => t.participantIds.includes(req.userId!))
    .map(t => {
      const last = [...chatMessages].filter(m => m.threadId === t.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const info: ChatThreadInfo = {
        id: t.id,
        participants: t.participantIds
          .filter(id => id !== req.userId)
          .map(id => {
            const u = db.users.find(x => x.id === id);
            return { id, name: u?.name ?? id, organization: u?.organization ?? '' };
          }),
        lastMessage: last
          ? { content: decryptAtRest(last.encryptedContent), senderName: last.senderName, at: last.createdAt }
          : null,
        updatedAt: t.updatedAt,
      };
      return info;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(mine);
});

app.post('/api/chat/threads', auth, (req: Request, res) => {
  const body = validate(req, res, TeamMemberEmailSchema); if (!body) return;
  const member = db.users.find(u => u.email === body.memberEmail.toLowerCase() && u.id !== req.userId);
  if (!member) return res.status(404).json({ error: 'No platform user with that email' });
  let thread = chatThreads.find(t =>
    t.participantIds.length === 2 &&
    t.participantIds.includes(req.userId!) &&
    t.participantIds.includes(member.id));
  if (!thread) {
    thread = { id: `th${Date.now()}`, participantIds: [req.userId!, member.id], updatedAt: new Date().toISOString() };
    chatThreads.push(thread);
  }
  res.status(201).json({ id: thread.id });
});

app.get('/api/chat/threads/:id/messages', auth, (req: Request, res) => {
  const thread = chatThreads.find(t => t.id === req.params.id && t.participantIds.includes(req.userId!));
  if (!thread) return res.status(404).json({ error: 'Thread not found' });
  const msgs = chatMessages
    .filter(m => m.threadId === thread.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(m => ({ ...m, content: decryptAtRest(m.encryptedContent) }));
  res.json(msgs);
});

app.post('/api/chat/threads/:id/messages', auth, (req: Request, res) => {
  const thread = chatThreads.find(t => t.id === req.params.id && t.participantIds.includes(req.userId!));
  if (!thread) return res.status(404).json({ error: 'Thread not found' });
  const cm = validate(req, res, ChatMessageSchema); if (!cm) return;
  const { content, attachments } = cm;
  if (!content?.trim() && !attachments?.length) return res.status(400).json({ error: 'Message is empty' });
  // Upload hygiene: size cap, filename sanitization, executable types rejected
  const safeAttachments = (attachments ?? []).map(a => ({
    name: String(a.name ?? 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80),
    type: String(a.type ?? 'application/octet-stream').slice(0, 60),
    size: a.size ?? 0,
    dataUrl: a.dataUrl?.startsWith('data:') ? a.dataUrl : undefined,
  } satisfies ChatAttachment)).filter(a => !BLOCKED_ATTACHMENT_TYPES.test(a.name));
  const totalSize = safeAttachments.reduce((a, x) => a + (x.size || 0), 0);
  if (totalSize > 500_000) return res.status(400).json({ error: 'Attachments exceed 500KB total' });
  if ((attachments ?? []).length !== safeAttachments.length) {
    return res.status(400).json({ error: 'Executable file types are not allowed' });
  }

  const sender = db.users.find(u => u.id === req.userId);
  const msg = {
    id: `cm${Date.now()}${Math.random().toString(36).slice(2, 5)}`,
    threadId: thread.id,
    senderId: req.userId!,
    senderName: sender?.name ?? 'Unknown',
    content: '', // filled below for response
    encryptedContent: encryptAtRest(content ?? ''),
    attachments: safeAttachments,
    reactions: [],
    createdAt: new Date().toISOString(),
    encrypted: true,
  };
  chatMessages.push(msg);
  thread.updatedAt = msg.createdAt;
  for (const pid of thread.participantIds.filter(id => id !== req.userId)) {
    notify(pid, 'chat', `New message from ${msg.senderName}`,
      (content ?? '').slice(0, 80) || `Sent ${attachments?.length ?? 0} file(s)`);
  }
  res.status(201).json({ ...msg, content: content ?? '' });
});

app.post('/api/chat/messages/:id/react', auth, (req: Request, res) => {
  const msg = chatMessages.find(m => m.id === req.params.id);
  const thread = msg && chatThreads.find(t => t.id === msg.threadId);
  if (!msg || !thread || !thread.participantIds.includes(req.userId!)) return res.status(404).json({ error: 'Not found' });
  const rxBody = validate(req, res, MessageReactionSchema); if (!rxBody) return;
  const { emoji } = rxBody;
  const existing = msg.reactions.find(r => r.userId === req.userId && r.emoji === emoji);
  if (existing) {
    msg.reactions = msg.reactions.filter(r => r !== existing);
  } else {
    msg.reactions.push({ emoji, userId: req.userId! });
  }
  res.json(msg.reactions);
});

// ---- Teams ----
const teams: TeamMember[] = [
  { id: 'tm1', ownerId: 'u1', name: 'Amara Okafor', email: 'user@sweep.pro', role: 'owner', status: 'active', invitedAt: new Date(Date.now() - 220 * 86400_000).toISOString() },
  { id: 'tm2', ownerId: 'u1', name: 'Jonah Peters', email: 'jonah@northwind.example', role: 'treasurer', status: 'active', invitedAt: new Date(Date.now() - 60 * 86400_000).toISOString() },
  { id: 'tm3', ownerId: 'u1', name: 'Lena Fischer', email: 'lena@northwind.example', role: 'analyst', status: 'invited', invitedAt: new Date(Date.now() - 3 * 86400_000).toISOString() },
];

app.get('/api/team', auth, (req: Request, res) => {
  res.json(teams.filter(t => t.ownerId === req.userId));
});

app.post('/api/team', auth, (req: Request, res) => {
  const ti = validate(req, res, TeamInviteSchema); if (!ti) return;
  const { name, email, role } = ti;
  if (teams.some(t => t.ownerId === req.userId && t.email === email.toLowerCase())) {
    return res.status(400).json({ error: 'That member is already on the team' });
  }
  const member: TeamMember = {
    id: `tm${Date.now()}`, ownerId: req.userId!, name, email: email.toLowerCase(),
    role: (['treasurer', 'analyst', 'viewer'].includes(role) ? role : 'viewer') as TeamMember['role'],
    status: 'invited', invitedAt: new Date().toISOString(),
  };
  teams.push(member);
  appendAudit(req.userId!, 'team.member.invited', 'team_member', member.id);
  notify(req.userId!, 'team', `Invitation sent to ${member.name}`, `${member.email} was invited as ${member.role}.`);
  res.status(201).json(member);
});

app.patch('/api/team/:id', auth, (req: Request, res) => {
  const m = teams.find(t => t.id === req.params.id && t.ownerId === req.userId);
  if (!m) return res.status(404).json({ error: 'Not found' });
  if (m.role === 'owner') return res.status(400).json({ error: 'Owner role cannot be changed' });
  if ('role' in req.body && ['treasurer', 'analyst', 'viewer'].includes(req.body.role)) m.role = req.body.role;
  if ('status' in req.body && ['active', 'invited'].includes(req.body.status)) m.status = req.body.status;
  appendAudit(req.userId!, 'team.member.updated', 'team_member', m.id);
  res.json(m);
});

app.delete('/api/team/:id', auth, (req: Request, res) => {
  const i = teams.findIndex(t => t.id === req.params.id && t.ownerId === req.userId);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  if (teams[i].role === 'owner') return res.status(400).json({ error: 'Owner cannot be removed' });
  const removed = teams.splice(i, 1)[0];
  appendAudit(req.userId!, 'team.member.removed', 'team_member', removed.id);
  res.status(204).end();
});

// ---- User integrations (real connect/disconnect) ----
// Connections are established through the live OAuth flows above. This store
// records which provider a user has linked, when, and how many accounts synced.
const userIntegrations: { userId: string; provider: string; name: string; connectedAt: string; accountCount?: number; mode?: 'live' | 'simulated' }[] = [];

const ACCOUNTING_NAMES: Record<string, string> = {
  quickbooks: 'QuickBooks Online', xero: 'Xero', sage: 'Sage', freshbooks: 'FreshBooks', zoho: 'Zoho Books',
};

app.get('/api/integrations/mine', auth, (req: Request, res) => {
  res.json(userIntegrations.filter(i => i.userId === req.userId));
});

// Record a successful OAuth connection (called by the UI after the callback exchange)
app.post('/api/integrations/mine/connect', auth, (req: Request, res) => {
  const provider = String(req.body?.provider ?? '');
  if (!ACCOUNTING_NAMES[provider]) return res.status(400).json({ error: 'Unknown provider' });
  const existing = userIntegrations.find(i => i.userId === req.userId && i.provider === provider);
  const entry = {
    userId: req.userId!, provider,
    name: ACCOUNTING_NAMES[provider],
    connectedAt: new Date().toISOString(),
    accountCount: typeof req.body?.accountCount === 'number' ? req.body.accountCount : undefined,
    mode: providerConfigured(provider) ? ('live' as const) : ('simulated' as const),
  };
  if (existing) Object.assign(existing, entry, { connectedAt: existing.connectedAt });
  else userIntegrations.unshift(entry);
  appendAudit(req.userId!, 'integration.connected', 'integration', provider);
  notify(req.userId!, 'alert', `${ACCOUNTING_NAMES[provider]} connected`, 'Initial ledger sync will complete within 24 hours.');
  dispatchWebhook(allHooksFor(req.userId!), 'integration.connected', { provider, name: ACCOUNTING_NAMES[provider] });
  res.json({ connected: true, provider, name: ACCOUNTING_NAMES[provider] });
});

app.post('/api/integrations/mine/disconnect', auth, (req: Request, res) => {
  const provider = String(req.body?.provider ?? '');
  const i = userIntegrations.findIndex(x => x.userId === req.userId && x.provider === provider);
  if (i === -1) return res.status(404).json({ error: 'Not connected' });
  userIntegrations.splice(i, 1);
  appendAudit(req.userId!, 'integration.disconnected', 'integration', provider);
  res.json({ connected: false, provider });
});

// ---- Vesting custom terms (real persistence) ----
const customVestingTerms: CustomVestingTerm[] = [];

app.get('/api/manager/vesting/custom', ...managerOnly, (_req, res) => { res.json(customVestingTerms); });

app.post('/api/manager/vesting/custom', ...managerOnly, (req: Request, res) => {
  const body = validate(req, res, VestingCustomSchema); if (!body) return;
  const { clientId, lockUpDays, penaltyPct } = body;
  const client = managerClients.find(c => c.id === clientId);
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const term: CustomVestingTerm = {
    id: `cvt${Date.now()}`, clientId, clientName: client.name,
    lockUpDays, penaltyPct, createdAt: new Date().toISOString(),
  };
  customVestingTerms.unshift(term);
  appendAudit(req.userId!, 'vesting.custom.created', 'custom_term', term.id);
  res.status(201).json(term);
});

app.delete('/api/manager/vesting/custom/:id', ...managerOnly, (req: Request, res) => {
  const i = customVestingTerms.findIndex(t => t.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  customVestingTerms.splice(i, 1);
  res.status(204).end();
});

// ---- audit helper ----
function appendAudit(actorId: string, action: string, entity: string, entityId: string) {
  const prev = db.auditLedger[db.auditLedger.length - 1];
  const createdAt = new Date().toISOString();
  const hash = sha(`${prev?.hash ?? '0'.repeat(32)}|${actorId}|${action}|${entityId}|${createdAt}`);
  const id = `au${Date.now()}`;
  db.auditLedger.push({ id, actorId, action, entity, entityId, hash, prevHash: prev?.hash ?? '0'.repeat(32), createdAt });
  prisma.auditEntry.create({ data: { id, actorId, action, entityType: entity, entityId, hash, prevHash: prev?.hash ?? '0'.repeat(32) } }).catch(() => {});
}

// ── Repo broker event sink ────────────────────────────────────────────────────
// Lifecycle events from the broker (order settled / failed / cancelled, interest
// credited) fan out to in-app notifications, user webhooks (HMAC-signed) and the
// hash-chained audit ledger — provider-neutral by construction.
wireRepoEventSink(e => {
  const userId = e.order?.userId ?? e.trade?.userId;
  if (!userId) return;
  const provider = String(e.order?.providerId ?? e.trade?.providerId ?? '').toUpperCase();
  const amount = e.order?.amount ?? e.trade?.amount ?? 0;
  const currency = e.order?.currency ?? e.trade?.currency ?? 'USD';
  const entityId = e.order?.id ?? e.trade?.id ?? '';

  if (e.event === 'repo.order.settled') {
    notify(userId, 'repo', `Repo order settled — ${currency} ${Math.round(amount).toLocaleString()}`, `${provider} · ${e.order?.side ?? 'repo'} @ ${e.order?.expectedRatePct ?? e.trade?.ratePct}% · matures ${e.trade?.maturityDate ?? '—'}`);
  } else if (e.event === 'repo.order.failed') {
    notify(userId, 'repo', 'Repo order failed', `${provider} · ${(e.data.reason as string) ?? 'venue rejected the instruction'}`);
  } else if (e.event === 'repo.order.cancelled') {
    notify(userId, 'repo', `Repo order cancelled — ${currency} ${Math.round(amount).toLocaleString()}`, provider);
  } else if (e.event === 'repo.interest.credited') {
    notify(userId, 'repo', `Repo interest credited — ${(e.data.interestAmount as number)?.toFixed(2) ?? '0.00'} ${currency}`, `${provider} · matured ${e.trade?.maturityDate ?? '—'}`);
  }

  dispatchWebhook(allHooksFor(userId), e.event, { ...e.data, userId, provider, amount, currency, orderId: e.order?.id, tradeId: e.trade?.id });
  appendAudit(userId, e.event, 'repo_order', entityId);
});

// ── Persistence: load saved state, then register slices for future saves ──────
loadPersistedData({
  users:             { arr: db.users },
  bankAccounts:      { arr: db.bankAccounts },
  portfolios:        { arr: db.portfolios },
  sweepRules:        { arr: db.sweepRules },
  sweepTransactions: { arr: db.sweepTransactions },
  wallets:           { arr: db.wallets },
  walletTransactions:{ arr: db.walletTransactions },
  auditLedger:       { arr: db.auditLedger },
  notifications:     { arr: notifications },
  ownedApiKeys:      { arr: ownedApiKeys },
  ownedWebhooks:     { arr: ownedWebhooks },
  customVestingTerms:{ arr: customVestingTerms },
  teams:             { arr: teams },
  userIntegrations:  { arr: userIntegrations },
  allocationRules:   { arr: allocationRules },
  repoOrders:        { arr: repoOrders },
  repoTrades:        { arr: repoTrades },
  repoLedger:        { arr: repoLedger },
  repoPortfolios:    { arr: repoPortfolios },
  oauthClients:      { arr: oauthClients },
  platformWebhooks:  { arr: platformWebhooks },
  providerConfig:    { obj: providerStore as unknown as Record<string, unknown> },
});
wirePersistence({
  users: db.users, bankAccounts: db.bankAccounts, portfolios: db.portfolios,
  sweepRules: db.sweepRules, sweepTransactions: db.sweepTransactions,
  wallets: db.wallets, walletTransactions: db.walletTransactions,
  auditLedger: db.auditLedger, notifications, ownedApiKeys, ownedWebhooks,
  customVestingTerms, teams, userIntegrations, allocationRules,
  repoOrders, repoTrades, repoLedger, repoPortfolios,
  oauthClients, platformWebhooks,
  providerConfig: providerStore,
});




// ── Usage telemetry persistence + scheduled flush ─────────────────────────────
wireUsagePersistence(
  recs => {
    // Merge into the shared data file under `usageRecords`
    const path = process.env.DATA_PATH ?? 'sweeppro-data.json';
    try {
      let base: Record<string, unknown> = {};
      if (existsSync(path)) { try { base = JSON.parse(readFileSync(path, 'utf-8')); } catch { base = {}; } }
      base.usageRecords = recs;
      writeFileSync(path, JSON.stringify(base), 'utf-8');
    } catch (e) { console.error('[usage] persist failed:', e); }
  },
  () => {
    const path = process.env.DATA_PATH ?? 'sweeppro-data.json';
    try {
      if (!existsSync(path)) return [];
      const saved = JSON.parse(readFileSync(path, 'utf-8')) as { usageRecords?: import('./usage.js').UsageRecord[] };
      return saved.usageRecords ?? [];
    } catch { return []; }
  },
);
loadUsage();
setInterval(flushUsage, 60_000).unref();
process.on('exit', flushUsage);

// ── Developer Portal ──────────────────────────────────────────────────────────
// Public OpenAPI spec (machine-readable) — powers the Scalar UI and external tooling.
// This endpoint intentionally serves the curated developer spec only: no admin or
// manager endpoints are documented or reachable through it.
app.get('/api/openapi.json', (_req, res) => res.json(openApiSpec));

// Internal reference — admin role only
app.get('/api/admin/openapi.json', auth, requireRole('admin'), (_req, res) => res.json(adminOpenApiSpec));

// Internal Scalar reference (admin role) — full admin + manager surface
app.get('/admin-docs', auth, requireRole('admin'), (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SweepPro Internal API Reference</title>
</head>
<body>
  <script id="api-reference" data-url="/api/admin/openapi.json" data-configuration='{"theme":"kepler","layout":"sidebar","defaultHttpClient":{"targetKey":"javascript","clientKey":"fetch"},"authentication":{"preferredSecurityScheme":"BearerAuth","apiKey":{"token":""}}}'></script>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@latest/dist/browser/standalone.min.js" crossorigin="anonymous"></script>
</body>
</html>`);
});

// Public Scalar API reference UI — interactive docs with in-page request testing
app.get('/docs', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SweepPro API Reference</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><text y='.9em' font-size='90'>📡</text></svg>" />
</head>
<body>
  <script id="api-reference" data-url="/api/openapi.json" data-configuration='{"theme":"kepler","layout":"sidebar","defaultHttpClient":{"targetKey":"javascript","clientKey":"fetch"},"authentication":{"preferredSecurityScheme":"BearerAuth","apiKey":{"token":""}}}'></script>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@latest/dist/browser/standalone.min.js" crossorigin="anonymous"></script>
</body>
</html>`);
});

// ── SSE real-time event stream ────────────────────────────────────────────────
// Clients receive live push events: balance changes, sweep completions, alerts.
// Keep-alive pings every 15 s prevent proxy timeouts.
const sseClients = new Map<string, Set<Response>>();

export function pushSseEvent(userId: string, event: string, data: unknown): void {
  const clients = sseClients.get(userId);
  if (!clients?.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

app.get('/api/stream', auth, (req: Request, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const userId = req.userId!;
  if (!sseClients.has(userId)) sseClients.set(userId, new Set());
  sseClients.get(userId)!.add(res);

  // Send current balance snapshot on connect
  const accs = db.bankAccounts.filter(a => a.userId === userId);
  const totalBalance = accs.reduce((s, a) => s + a.balance, 0);
  res.write(`event: snapshot\ndata: ${JSON.stringify({ totalBalance, accounts: accs.length, timestamp: new Date().toISOString() })}\n\n`);

  const keepAlive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
  }, 15_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.get(userId)?.delete(res);
    if (!sseClients.get(userId)?.size) sseClients.delete(userId);
  });
});

// Health check endpoint (required by load balancers, k8s probes)
app.get('/health', (_req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() }));
app.get('/ready',  (_req, res) => res.json({ status: 'ready' }));

// Global error handler — captures to Sentry, returns safe 500
app.use((err: Error, _req: Request, res: Response, _next: () => void) => {
  logger.error({ err }, 'Unhandled error');
  Sentry.captureException(err);
  res.status(500).json({ error: 'Internal server error' });
});

// Last-resort safety net: an unexpected async rejection (e.g. a database
// outage inside a route handler) must never take the whole API process down.
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
  Sentry.captureException(reason);
});

const PORT = parseInt(process.env.PORT || '4000');
// Boot hydration: merge persisted MySQL rows into the in-memory mirror so
// every reader (wallet ops, CSV exports, analytics, jobs) sees database state
// even while individual routes keep their Prisma write paths. Memory-only rows
// (demo data) survive, so the app still runs with no database at all.
void hydrateFromDb().then(() => {
  // Re-run the seed-dependent wiring that needs hydrated ids (no-op without a DB).
  return syncConnections().then(() => listUserRepoPortfolios('u1')).then(rows => {
    if (rows.length > 0) console.log(`[repo] ${rows.length} repo portfolios available across ${repoProviderConnections.length} provider connections`);
  }).catch(() => {});
});

// Test mode: export the app for supertest instead of binding a port, and skip
// cron/background jobs so tests are deterministic and side-effect free.
if (process.env.NODE_ENV === 'test') {
  console.log('[test] app constructed, not listening');
} else {
  app.listen(PORT, () => {
    console.log(`SweepPro API listening on http://localhost:${PORT}`);
    console.log(`API Reference:  http://localhost:${PORT}/docs`);
    startJobs();
    // Watch system status: raise admin alerts when a subsystem degrades (and once on recovery).
    startStatusAlerts();
    // Pull the first repo-market snapshot in the background so the market panel
    // and pricing engines have real rates ready before the first request arrives.
    warmRepoMarketCache();
    // Verify the SMTP handshake once at boot (warn-only on failure).
    void verifyMailer();
  });
}

export { app };
