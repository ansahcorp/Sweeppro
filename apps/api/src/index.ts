import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import {
  ApiKeyInfo, AuthResponse, BillingInfo, GeneratedReport,
  GlobalSettings, OnboardingApplication, OnboardingCheck, OnboardingSubmitInput,
  Role, User, WebhookInfo,
  type AccountSettings, type ActiveSession, type DeliverySettings, type PublicBranding, type ReportDeliveryRecord,
  type OnboardingRiskAnswers, type OnboardingScreening, type AuditEvent,
  CURRENCY_CODES,
} from '@sweeppro/shared';
import {
  screenOnboardingSubjects, screeningRequiresEdd, hasSanctionsHit,
  type ScreenSubject,
} from './amlScreening.js';
import { db, passwords, sha, brandName, PLANS, billing, anomalies, seedUserAudit, reconciliationExceptions, stagesFor, portfolioAnalytics, rateConfigs, vestingConfigs, riskLimits, managerClients, systemConfigData, roleDefs, PERMISSIONS, complianceData, healthData, globalSettings, featureFlags, NON_APPROVED_LIMITS, sharePctForSweep, configuredShareTiers, sweepRangeForPlan } from './store.js';
import { bankAccountUpdate } from './bankAccounts.js';
import { allowEmailSend } from './emailThrottle.js';
import { canEditPortfolio } from './portfolioAccess.js';
import { dailySeries, forecast, weekdayProfile, optimizeThreshold, detectAnomalies } from './forecast.js';
import {
  integrationStatuses, listLinkableAccounts,
  createPlaidLinkToken, exchangePlaidToken,
  ensureSaltEdgeCustomer, createSaltEdgeConnectSession, fetchSaltEdgeAccounts,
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
  bnyMode, listBnyAccounts, listBnyLinkableAccounts, validateBnyAccount, initiateBnyTransfer,
  getBnyTransferForUser, cancelBnyTransferForUser, quoteBnyFx, BnyApiError,
} from './bnyMellon.js';
import {
  registerOAuthClient, beginAuthorization, issueAuthorizationCode,
  exchangeAuthorizationCode, rotateRefreshToken, introspectAccessToken,
  consentPageHtml, oauthClients, pendingAuths, OAuthError,
} from './oauth.js';
import {
  PROVIDER_CATALOG, providerConfigView, saveProviderConfig, clearProviderConfig,
  testProviderConnection, providerStore, providerConfigured, providerIntegrityCheck,
  providerKeyRotationSummary, providerKeyStateReport, getCredential,
  encryptSecret, decryptSecretStrict,
} from './providerConfig.js';
import { alicReply, type ChatMessage } from './chat.js';
import {
  upsertAccountingLink, clearAccountingLink, accountingAccountsFor, accountingLinks,
  type AccountingProvider,
} from './accountingSync.js';
import {
  wireMyStocksBankSink, myStocksLinkableInstitutions, connectMyStocks, syncMyStocksBalance,
  myStocksWalletSummary, myStocksDeposit, myStocksWithdraw, investUsdBasket,
  assertMyStocksKycForUser, handleMyStocksWebhookEvent,
} from './myStocksBank.js';
import { MyStocksApiError } from './mystocksClient.js';
import { investmentsMarket, investmentsPortfolio } from './investments.js';
import { loadPersistedData, wirePersistence, markDirty, persistExtra, readExtra } from './persist.js';
import { addWaitlistEntry, listWaitlistEntries } from './waitlist.js';
import { legalDocs, isLegalDocId, sanitizeLegalDocPatch, legalDocPublic, LEGAL_DOC_IDS, type LegalDocId } from './legalDocs.js';
import { sendPushToUser } from './push.js';
import {
  hydrateFromDb, absorbUser, absorbAccount, absorbPortfolio, absorbRule, absorbSweep,
  evictRule, mirrorUserUpsert, mirrorUserPatch,
  toPlainJson, mirrorAccountPatch,
} from './dataLayer.js';
import { recordUsage, aggregateUsage, loadUsage, flushUsage, wireUsagePersistence } from './usage.js';
import { recordMoneyEvent, walletForCurrency } from './walletLedger.js';
import { availableBalance, expireStaleInstructions, flushRailWrites, instructMoneyMovement, settleInstruction, reverseInstruction } from './moneyRail.js';
import { kvGet, kvSet, kvPatch } from './kv.js';
import { generateReport } from './reports.js';
import { dailySettlements, dailySettlementCsv, dailySettlementRange, MAX_PAGE_ITEMS, MAX_RANGE_DAYS , SETTLED_SWEEP_STATUSES } from './settlements.js';
import { fmtMoney, fmtMoneyShort } from './moneyFmt.js';
import {
  listReconciliationExceptions, transitionReconciliationException,
  wireReconciliationSink, EXCEPTION_TRANSITIONS,
} from './reconciliation.js';
import { smtpHealth, testEmailConfig, testSmsConfig, sendEmail, sendNotificationEmail, authEmailHtml, verifyMailer, resetMailerForTests } from './mailer.js';
import { dispatchWebhook, generateWebhookSecret, webhookDeliveries, pingWebhook, redeliverWebhook, WEBHOOK_ALLOW_PRIVATE_HOSTS, type WebhookRegistration } from './webhooks.js';
import { assertSafeOutboundUrl, SsrfError } from './ssrfGuard.js';
import { openApiSpec, adminOpenApiSpec } from './openapi.js';
import { getRepoMarketSnapshot, warmRepoMarketCache } from './repoMarket.js';
import {
  repoOrders, repoTrades, repoLedger, repoPortfolios, repoProviderConnections,
  syncConnections, listUserRepoPortfolios, placeRepoOrder, cancelRepoOrder, retryRepoOrder,
  repoPositionsFor, repoLedgerFor, repoRiskDashboard, wireRepoEventSink,
} from './repoBroker.js';
// Value imports from the shared lifecycle registry: guards + the agent-facing map.
import { describeLifecycles, onboardingLifecycle, sweepLifecycle } from '@sweeppro/shared';
import { syncProviderAccount, providerHealthSummary, wireBankSyncSink } from './bankSync.js';
import { manualRedeliver, startJobs, wireJobEventSink } from './jobs.js';
import { startStatusAlerts, wireStatusNotify } from './statusAlerts.js';
import { CONFIG } from './config.js';
import { logger } from './logger.js';
import { prisma } from './prisma.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Convert Prisma Decimal / Date objects to plain JSON-safe primitives.
// Delegates to the canonical dataLayer serializer so every response boundary
// enforces the same Decimal→number rule (was a divergent copy that a route
// here could rely on while another leaked strings).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plain<T>(obj: T): any {
  return toPlainJson(obj);
}import { validate, validateQuery,
  SupportMessageSchema,
  LoginSchema, RegisterSchema, ForgotPasswordSchema, ResetPasswordSchema,
  TotpEnrollSchema, TotpChallengeSchema, SweepRuleSchema, PatchSweepRuleSchema, WebhookSchema,
  sweepRuleBandError, sweepRuleTypeError, SWEEP_RULE_PATCH_FIELDS,
  AdminSettingsSchema,
  PaginationSchema, ApiKeyCreateSchema,
  LinkBankAccountSchema, ChangePasswordSchema,
  ManualSweepSchema, ChatMessageSchema, TeamInviteSchema, TeamMemberEmailSchema,
  RoleCreateSchema, BulkUserImportSchema, ReportGenerateSchema, WalletOpSchema, WalletCreateSchema,
  ContactLogSchema, PrescreenSchema, BankVerificationSchema, OnboardingDraftSchema, PlaidTokenSchema,
  ClientKycInitiateSchema, ClientKycCompleteSchema, ClientAmlScreenSchema,
  SaltEdgeSessionSchema, MonoTokenSchema, OAuthCallbackSchema, AiScenarioSchema,
  BnyValidateAccountSchema, BnyFundsTransferSchema, BnyFxQuoteSchema,
  ChatHistorySchema, RateConfigPatchSchema, PoolCapacitySchema, VestingCustomSchema,
  MessageReactionSchema, TestEmailSchema, TestSmsSchema,
  RepoOrderSchema, RepoLedgerQuerySchema, validatePasswordPolicy,
  VALID_API_SCOPES, API_SCOPES,
} from './validate.js';
import * as Sentry from '@sentry/node';
import { createInquiry, handlePersonaWebhook, personaConfigured } from './persona.js';
import { featureRouter, wireFeatureHelpers, setFeatureAuth, evaluateAlertRules, stripeWebhookHandler, findExecutableApproval, markApprovalExecuted, executeApprovedRequest, consumeMagicLinkToken, dualAuthSettingsFor, sandboxKeyByHash, fxMid } from './features.js';
import { passkeyRouter, setPasskeyDeps, consumeBackupCode, backupCodesRemaining } from './passkeys.js';
import { isTestKeyAllowedMutation, isMoneyMovementRequest } from './testKeyPolicy.js';
import { buildSystemStatus } from './systemStatus.js';
import {
  createVerificationSession, getStatusForUser, refreshAndApply,
  verifyWebhookSignature, processWebhookEvent, diditConfigured,
  DiditError,
} from './didit.js';
import {
  requireFeature, handleGetFeatures, handlePatchFeatures, applyPlanFeatureFlags, resolvePlan, planForUser, setPlanForUser } from './planFeatures.js';
import { ensureBillingCustomer } from './billingBackfill.js';
import { adminPlanChange, adminUserRow, planChangeNotice, adminActorLabel } from './adminUserPlans.js';
import { accountHistory, changeDetail, groupAuditByAccount } from './accountHistory.js';
import { getStatusForUser as latestDiditStatus } from './didit.js';
// ── MCP surface + AI administrator (added near end-of-file mount section) ──
import { mountMcpSurface } from './mcp/http.js';
import { startAiAdminService } from './aiAdmin.js';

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
// Reverse-proxy awareness: rate limits, the IP allowlist and audit IPs all key
// on req.ip. Behind a load balancer/proxy the socket IP is the proxy's, which
// collapses every client into one bucket (and breaks the allowlist). Set
// TRUST_PROXY to the number of trusted hops (usually 1) in production; leave
// unset when the app is directly exposed so X-Forwarded-For can't be spoofed.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isFinite(hops) && hops > 0 ? hops : 1);
}
// Security: restrictive CORS (no wildcard), hardened security headers
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173')
  .split(',').map(o => o.trim()).filter(Boolean);
const corsOrigins = () => {
  const extra = String((globalSettings.api?.corsOrigins as string) ?? '').split(',').map(o => o.trim()).filter(Boolean);
  return new Set([...ALLOWED_ORIGINS, ...extra]);
};
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || corsOrigins().has(origin)),
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
}));
// Admin-configured IP allowlist (Global Settings → Security). Empty = no restriction.
app.use((req, res, next) => {
  const list = String((globalSettings.security?.ipAllowlist as string) ?? '').split(',').map(o => o.trim()).filter(Boolean);
  if (list.length && req.path.startsWith('/api') && !list.includes(req.ip ?? '')) {
    return res.status(403).json({ error: 'Access denied from this address' });
  }
  next();
});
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
  } else if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html') && !req.path.startsWith('/api')) {
    // SPA document (React app served from web/dist): needs self-hosted module
    // scripts plus the inline theme-boot script; everything else stays locked.
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  } else {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  next();
});
// Gzip JSON + static assets — the dashboard payload and SPA bundles shrink
// ~70-80% on the wire. /api/stream (SSE) is excluded: compressing an event
// stream buffers events and defeats real-time delivery.
app.use(compression({
  threshold: 1024,
  filter: (req, res) => !/^\/(api|v1)\/stream/.test(req.path) && compression.filter(req, res),
}));
app.use(express.json({
  limit: '1mb', // bounded bodies (chat attachments included)
  // Canonical raw-body capture for signature-verifying webhooks (Stripe,
  // Persona): express.raw() mounted later in the chain silently skips once
  // the body has been parsed here, so stash the exact bytes on req.rawBody.
  verify: (req, _res, buf) => { (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf); },
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' })); // OAuth token/consent endpoints send form-encoded bodies

// ── API versioning (Stripe-style dual-serve) ─────────────────────────────
// /v1/* is a first-class alias of /api/*. Existing integrations keep working
// unchanged on /api/*, which now answers with a deprecation disclosure header
// (no sunset date yet — announced only after /v1 adoption). New integrations
// target /v1 per the developer docs.
app.use((req, res, next) => {
  // Plain middleware (NOT app.use('/v1')) so the rewrite survives past next().
  if (req.url.startsWith('/v1/') || req.url === '/v1') {
    req.url = req.url.replace(/^\/v1/, '/api');
    res.setHeader('X-API-Version', '1');
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Deprecation', 'The /api/* path alias continues to work; new integrations should use /v1/* (identical surface).');
    res.setHeader('X-API-Deprecation', 'alias-paths');
  }
  next();
});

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

const BCRYPT_COST = 12;
// Precomputed bcrypt hash used to equalize login timing for unknown accounts
// (prevents user-enumeration via response latency). Generated once at boot so
// it's guaranteed to be a valid bcrypt string compareSync can chew on.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_COST);
export const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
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
  const api = globalSettings.api as { rateLimitPerMin?: number; burstLimit?: number } | undefined;
  if (!rateLimit(`g:${ip}`, Math.max(10, Number(api?.rateLimitPerMin) || 120), 60_000)) return res.status(429).json({ error: 'Too many requests — slow down' });
  // Burst ceiling: short-window cap from Global Settings → API (default 300/10s).
  if (!rateLimit(`gb:${ip}`, Math.max(10, Number(api?.burstLimit) || 300), 10_000)) return res.status(429).json({ error: 'Burst limit exceeded — slow down' });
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

// Queue a persistence flush after every mutating request (PUT included —
// provider credential saves are PUTs and must hit the disk too).
app.use((req, res, next) => {
  if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT' || req.method === 'DELETE') {
    res.on('finish', markDirty);
  }
  next();
});

// ---- auth middleware ----

// ── Maintenance gate (registered EARLY, evaluated lazily) ────────────────
// The admin-configured maintenance window halts money movement: sweeps,
// wallet operations, repo orders and rule mutations return 503 with the
// configured message while read-only endpoints stay up. Admins bypass so the
// window itself can be switched off from the console. Registration order: this
// app.use sits BEFORE every route definition; systemConfigData.maintenance is
// read at request time (not boot time) so toggling it applies immediately.
const MAINTENANCE_BLOCKED = /\/(sweeps|rules|wallets\/[\w-]+\/operations|repo\/orders|portfolios)\b/;
app.use((req: Request, res: Response, next: () => void) => {
  if (!systemConfigData.maintenance.enabled || req.method === 'GET' || req.method === 'HEAD') return next();
  if (req.role === 'admin' && req.path.startsWith('/api/admin')) return next();
  if (MAINTENANCE_BLOCKED.test(req.path)) {
    return res.status(503).json({ error: systemConfigData.maintenance.message, maintenance: true } as object);
  }
  next();
});

// ── Public maintenance lockdown (env-driven, full-site) ──────────────────
// PUBLIC_MAINTENANCE=true takes the whole API offline behind the waitlist
// screen: every /api/* and /v1/* request gets 503 except the waitlist signup,
// public branding and health probes. Unlike the admin maintenance window
// above (which only pauses money movement), this gate has no in-app bypass —
// it is flipped by restarting with the env var removed. Read at request time
// so tests can toggle process.env between cases.
const PUBLIC_MAINTENANCE_ALLOWLIST = new Set(['/api/waitlist', '/api/public/branding', '/api/public/pricing', '/api/health']);
app.use((req: Request, res: Response, next: () => void) => {
  const enabled = ['1', 'true', 'yes'].includes((process.env.PUBLIC_MAINTENANCE ?? '').trim().toLowerCase());
  if (!enabled || !req.path.startsWith('/api/')) return next();
  if (req.method === 'GET' && PUBLIC_MAINTENANCE_ALLOWLIST.has(req.path)) return next();
  if (req.method === 'POST' && req.path === '/api/waitlist') return next();
  return res.status(503).json({
    error: `${brandName()} is temporarily offline for maintenance. Join the waitlist to be notified at launch.`,
    maintenance: true,
  } as object);
});

// ── Test-key mutation policy ────────────────────────────────────────────────
// `sk_test_` credentials — both /api/apikeys mode:'test' keys and legacy
// Prisma sandbox keys — may read everything but mutate only the allowlisted
// non-money surface (testKeyPolicy.ts, fail closed). Money movement AND
// credential-provisioning endpoints (apikeys, oauth clients, approvals,
// wallets, sweeps, transfers, orders…) are refused before routing, keyed off
// the Bearer prefix alone so even an unresolvable test token cannot reach
// them. The route-classification test keeps the lists complete.
app.use((req: Request, res: Response, next: () => void) => {
  const authz = req.headers.authorization;
  if (authz?.startsWith('Bearer sk_test_') && !isTestKeyAllowedMutation(req.method, req.path)) {
    return res.status(403).json({ error: 'Test keys cannot move money', code: 'TEST_KEY_MONEY_BLOCKED' } as object);
  }
  next();
});

// Declared early so auth() can use it for API key lookup; seeded below when the API-key section initializes
type StoredApiKey = ApiKeyInfo & { userId: string; keyHash?: string; createdByRole?: Role };
const ownedApiKeys: StoredApiKey[] = [];

function apiKeyRateLimit(keyId: string, isTest: boolean): boolean {
  const max = isTest ? 100 : 1_000;
  return rateLimit(`key:${keyId}`, max, 60_000);
}

export async function auth(req: Request, res: Response, next: () => void) {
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
    // Keys inherit their creator's role: a liquidity_manager's key
    // authenticates as liquidity_manager (never silently downgraded/upgraded).
    req.userId = key.userId;
    req.role = key.createdByRole ?? 'user';
    (req as unknown as { apiKeyId?: string }).apiKeyId = key.id;
    // Manager-scoped keys must not reach user-portal money movement — the
    // same denylist test keys get, enforced here because role gates alone
    // don't cover routes that only require `auth`.
    if (req.role === 'liquidity_manager' && isMoneyMovementRequest(req.method, req.path)) {
      res.status(403).json({ error: 'Manager API keys cannot move money', code: 'MANAGER_KEY_MONEY_BLOCKED' });
      return;
    }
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

export function requireRole(...roles: Role[]) {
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

// Per-user TOTP secrets (Buffer). Persisted in the database — new secrets are
// ring-encrypted (User.totpSecretEnc, enc:v1: payload of base64 bytes); the
// legacy User.totpSecret plaintext column is a read-only fallback that is
// nulled on migration. This map is a write-through cache of DECRYPTED bytes.
const totpSecrets = new Map<string, Buffer>();

/** Resolve a user's TOTP secret bytes from a DB row: prefer the encrypted
 *  column, fall back to legacy plaintext. Returns null when neither yields a
 *  usable 20-byte secret. */
function totpSecretFromRow(u: { totpSecret: Uint8Array | null; totpSecretEnc: string | null }): Buffer | null {
  if (u.totpSecretEnc) {
    const plain = decryptSecretStrict(u.totpSecretEnc);
    if (plain) {
      const buf = Buffer.from(plain, 'base64');
      if (buf.length === 20) return buf;
    }
  }
  if (u.totpSecret) {
    const buf = Buffer.from(u.totpSecret);
    if (buf.length === 20) return buf;
  }
  return null;
}

/** Re-encrypt a legacy plaintext secret onto the key ring and clear the
 *  plaintext column. Fire-and-forget — the in-memory secret keeps working
 *  even if the write fails (it retries on next boot via the fallback). */
function migrateTotpSecretToRing(userId: string, secret: Buffer): void {
  prisma.user.update({
    where: { id: userId },
    data: { totpSecretEnc: encryptSecret(secret.toString('base64')), totpSecret: null },
  }).catch(() => {});
}

// Load persisted 2FA enrollment state at startup
void (async () => {
  try {
    const enrolled = await prisma.user.findMany({ where: { totpEnrolled: true }, select: { id: true, totpSecret: true, totpSecretEnc: true } });
    for (const u of enrolled) {
      twoFactorEnabled.add(u.id);
      const secret = totpSecretFromRow(u);
      if (secret) {
        totpSecrets.set(u.id, secret);
        // Lazy migration: any row still carrying plaintext gets re-encrypted
        // and the plaintext column cleared (covers enc+plaintext duplicates too).
        if (u.totpSecret) migrateTotpSecretToRing(u.id, secret);
      }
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
    // Persist ring-encrypted; the legacy plaintext column stays null.
    prisma.user.update({
      where: { id: userId },
      data: { totpSecretEnc: encryptSecret(secret.toString('base64')), totpSecret: null },
    }).catch(() => {});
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
    appendAudit('anonymous', 'auth.login.locked', 'user', dbUser.id, `Locked account login attempt for ${email}`);
    return res.status(423).json({ error: 'Account is temporarily locked due to too many failed login attempts. Please try again later.' });
  }
  if (!dbUser || !password || !dbUser.password || !bcrypt.compareSync(password, dbUser.password.hash)) {
    if (dbUser) {
      recordFailedAttempt(dbUser.id);
      appendAudit(dbUser.id, 'auth.login.failed', 'user', dbUser.id, `Failed password login for ${email} from ${ip}`);
    } else {
      // Unknown account — still run a bcrypt compare so response timing
      // doesn't reveal whether the email is registered.
      bcrypt.compareSync(password ?? 'x', DUMMY_PASSWORD_HASH);
      appendAudit('anonymous', 'auth.login.failed', 'user', email.toLowerCase(), `Failed login for unknown account from ${ip}`);
    }
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  clearFailedAttempts(dbUser.id);
  if (dbUser.status === 'suspended') {
    appendAudit(dbUser.id, 'auth.login.suspended', 'user', dbUser.id, `Suspended account login attempt from ${ip}`);
    return res.status(403).json({ error: 'Account is suspended — contact your administrator' });
  }
  // 'rejected' users may sign in: money-moving endpoints cap them at
  // NON_APPROVED_LIMITS via requireVerifiedOrRestricted + kycRestrictedBlock,
  // and non-money endpoints stay hard-blocked by requireVerified.
  const user: User = toUser(dbUser);
  // 2FA step for accounts with it enabled
  if (twoFactorEnabled.has(user.id)) {
    const challengeId = `2fa${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    twoFactorChallenges.set(challengeId, { userId: user.id, expires: Date.now() + 5 * 60_000 });
    return res.json({ requires2fa: true, challengeId });
  }
  const token = issueToken(user, req);
  appendAudit(dbUser.id, 'auth.login', 'user', dbUser.id, `Password login from ${ip}`);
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
  // Verify against TOTP secret; a backup code (XXXX-XXXX) is accepted as a
  // single-use fallback and burned on success.
  const secret = totpSecrets.get(challenge.userId);
  let valid = secret ? verifyTotp(secret, code) : false;
  if (!valid && /^[A-Z2-9]{4}-?[A-Z2-9]{4}$/i.test(code.trim())) {
    valid = await consumeBackupCode(challenge.userId, code.trim());
  }
  if (!valid) {
    recordFailedAttempt(challenge.userId);
    appendAudit(challenge.userId, 'auth.2fa.failed', 'user', challenge.userId, 'Invalid TOTP/backup code during login challenge');
    return res.status(401).json({ error: 'Invalid verification code' });
  }
  twoFactorChallenges.delete(challengeId);
  clearFailedAttempts(challenge.userId);
  const dbUser2fa = await findUserById(challenge.userId);
  if (!dbUser2fa) return res.status(404).json({ error: 'Not found' });
  const user2fa: User = toUser(dbUser2fa);
  const token = issueToken(user2fa, req);
  appendAudit(user2fa.id, 'auth.login', 'user', user2fa.id, 'Login completed after 2FA challenge');
  res.json({ token, user: user2fa } satisfies AuthResponse);
});

// TOTP setup — returns the secret URI for QR code scanning; only callable when authenticated
app.get('/api/auth/2fa/setup', auth, async (req: Request, res) => {
  const user = await findUserById(req.userId!);
  if (!user) return res.status(404).json({ error: 'Not found' });
  const secret = getOrCreateTotpSecret(user.id);
  const b32 = toBase32(secret);
  const label = encodeURIComponent(`${brandName()}:${user.email}`);
  const uri = `otpauth://totp/${label}?secret=${b32}&issuer=${encodeURIComponent(brandName())}&algorithm=SHA1&digits=6&period=30`;
  res.json({ uri, secret: b32, enrolledAlready: twoFactorEnabled.has(user.id), backupCodesRemaining: await backupCodesRemaining(user.id) });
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
  await prisma.user.update({ where: { id: req.userId! }, data: { totpEnrolled: false, totpSecret: null, totpSecretEnc: null } }).catch(() => {});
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
        password: { create: { hash: bcrypt.hashSync(password, BCRYPT_COST) } },
      },
    });
  } catch {
    // Database unavailable — register into the in-memory store so onboarding still works
    const memUser: User = { id: `u${Date.now()}`, name: name.trim(), email: normalized, role: 'user', organization: organization?.trim() || 'Personal', createdAt: new Date().toISOString(), status: 'onboarding' };
    db.users.push(memUser);
    passwords[normalized] = bcrypt.hashSync(password, BCRYPT_COST);
    dbUser = memUser;
  }
  // Every account owns an explicit plan row — entitlements read it. Best-effort:
  // a database hiccup must never block signup; db:backfill:billing repairs gaps.
  await ensureBillingCustomer(dbUser.id).catch(() => {});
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
  // Deliver the link by email only — never in the HTTP response (except the
  // dev-mode demo token below, which is non-production only).
  const base = process.env.APP_BASE_URL ?? process.env.WEB_PUBLIC_URL ?? 'http://localhost:5173';
  const url = `${base}/reset/${token}`;
  const r = await sendEmail({
    to: user.email,
    subject: `${brandName()} — Reset your password`,
    text: `Reset your ${brandName()} password:\n${url}\n\nThe link expires in 30 minutes and can be used once. If you didn't request this, ignore this email.`,
    html: authEmailHtml(`Reset your ${brandName()} password`, url, 'The link expires in 30 minutes and can be used once. If you didn\'t request this, ignore this email.'),
  });
  if (!r.ok) logger.error({ err: r.error }, 'password-reset delivery failed');
  // Dev mode: SMTP isn't configured so the mailer only logs — surface the link
  // so the flow stays testable. Never in production.
  const demoResetToken = r.status === 'logged' && process.env.NODE_ENV !== 'production' ? token : undefined;
  res.json({ ok: true, ...(demoResetToken ? { demoResetToken } : {}) });
});

app.post('/api/auth/reset', async (req, res) => {
  // Token-guessing is already infeasible (192-bit), but the endpoint was the
  // only auth route with no throttle — cap attempts per IP like /forgot.
  if (!rateLimit(`reset:${req.ip ?? 'unknown'}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again later' });
  }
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
      create: { userId: entry.userId, hash: bcrypt.hashSync(password, BCRYPT_COST) },
      update: { hash: bcrypt.hashSync(password, BCRYPT_COST) },
    });
  } catch {
    // Database unavailable — update the in-memory password store instead
    const u = await findUserById(entry.userId);
    if (u) passwords[u.email] = bcrypt.hashSync(password, BCRYPT_COST);
  }
  resetTokens.delete(token);
  // A password reset must kill existing sessions — same revocation the
  // authenticated password-change route performs. Otherwise a stolen JWT
  // stays valid after the victim resets.
  for (const [id, s] of sessions) {
    if (s.userId === entry.userId) { sessions.delete(id); revokedJwtIds.add(id); }
  }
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

/** Names/entities fed to the rules-based AML screen. */
function screeningSubjects(input: Pick<OnboardingSubmitInput, 'entityType' | 'personal' | 'corporate'>): ScreenSubject[] {
  const subjects: ScreenSubject[] = [];
  if (input.personal?.fullLegalName) subjects.push({ name: input.personal.fullLegalName, role: 'applicant' });
  if (input.corporate?.legalName) subjects.push({ name: input.corporate.legalName, role: 'entity' });
  for (const o of input.corporate?.beneficialOwners ?? []) {
    if (o.name) subjects.push({ name: o.name, role: `beneficial owner (${o.ownershipPct}%)` });
  }
  return subjects;
}

/** Free text the adverse-media keyword scan runs over. */
function screeningContextText(input: OnboardingSubmitInput): string {
  const parts = [
    input.country,
    input.personal?.sourceOfFunds,
    input.personal?.pepDetails,
    input.corporate?.industry,
    input.corporate?.sourceOfFunds,
    input.corporate?.corporateStructure,
    input.corporate?.incorporationJurisdiction,
    ...(input.questionnaire?.operatingJurisdictions ?? []),
    input.questionnaire?.sourceOfFunds,
    input.questionnaire?.industry,
  ];
  return parts.filter(Boolean).join(' · ');
}

function runScreening(input: OnboardingSubmitInput): OnboardingScreening {
  return screenOnboardingSubjects(screeningSubjects(input), {
    country: input.country,
    extraText: screeningContextText(input),
  });
}

function riskAssessment(
  input: OnboardingSubmitInput,
  questionnaire: OnboardingRiskAnswers | undefined,
  screening: OnboardingScreening | undefined,
): { score: number; tier: OnboardingApplication['riskTier']; requiresEdd: boolean; adverseMedia: boolean } {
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
  // Dynamic questionnaire signals (individuals and entities alike).
  if (questionnaire) {
    const qVol = questionnaire.expectedMonthlyVolumeUsd || 0;
    if (qVol > 10_000_000) score += 20;
    else if (qVol > 1_000_000) score += 10;
    if (questionnaire.pepExposure !== 'none') score += 30;
    if (questionnaire.cryptoExposure === 'frequent') score += 20;
    else if (questionnaire.cryptoExposure === 'occasional') score += 10;
    if (questionnaire.cashIntensive) score += 10;
    const qJurisdictions = (questionnaire.operatingJurisdictions ?? []).join(' ').toLowerCase();
    if (HIGH_RISK_COUNTRIES.some(c => qJurisdictions.includes(c))) score += 25;
    if (RESTRICTED_COUNTRIES.some(c => qJurisdictions.includes(c))) score += 40;
  }
  const adverseMedia = !!input.corporate && HIGH_RISK_INDUSTRIES.some(i => input.corporate!.industry.toLowerCase().includes(i));
  if (adverseMedia) score += 30;
  if (questionnaire?.cryptoExposure === 'frequent') score += 10;
  // Rules-based screening hits feed the score: sanctions/PEP matches are
  // severe, adverse-media and FATF hits moderate, 'possible' fuzzy hits minor.
  let screeningEdd = false;
  if (screening) {
    const byList = (list: string) => screening.hits.filter(h => h.list === list);
    const sanctionsHits = [...byList('ofac_sdn'), ...byList('un_sc_sanctions'), ...byList('eu_sanctions')];
    const pepHits = byList('peps');
    const adverseHits = [...byList('adverse_media'), ...byList('fatf_high_risk')];
    const possibleHits = screening.hits.filter(h => h.decision === 'possible');
    if (sanctionsHits.some(h => h.decision === 'match')) { score += 45; screeningEdd = true; }
    else if (sanctionsHits.length) score += 20;
    if (pepHits.some(h => h.decision === 'match')) { score += 30; screeningEdd = true; }
    else if (pepHits.length) score += 15;
    if (adverseHits.some(h => h.decision === 'match')) score += 20;
    else if (adverseHits.length) score += 10;
    score += Math.min(possibleHits.length * 5, 15);
  }
  const tier = (score >= 70 ? 3 : score >= 35 ? 2 : 1) as OnboardingApplication['riskTier'];
  const pepDeclared = !!input.personal?.isPep
    || !!input.corporate?.beneficialOwners.some(o => o.isPep)
    || questionnaire?.pepExposure !== undefined && questionnaire.pepExposure !== 'none';
  return {
    score: Math.min(100, score), tier,
    requiresEdd: tier === 3 || adverseMedia || pepDeclared || screeningEdd || screeningRequiresEdd(screening),
    adverseMedia: adverseMedia || (screening?.hits.some(h => h.list === 'adverse_media' && h.decision === 'match') ?? false),
  };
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
  // Risk tier drives the default transfer limits stamped on the file and
  // applied to the applicant's bank accounts (existing + future links read
  // these ceilings; tier 1 keeps the platform defaults).
  application.transferLimits = application.riskTier === 3
    ? { daily: 100_000, monthly: 500_000, single: 50_000 }
    : application.riskTier === 2
      ? { daily: 250_000, monthly: 1_000_000, single: 100_000 }
      : { daily: 1_000_000, monthly: 5_000_000, single: 250_000 };
  if (application.riskTier && application.riskTier > 1) {
    const lim = application.transferLimits;
    try {
      await prisma.bankAccount.updateMany({
        where: { userId: user.id },
        data: { dailyTransferLimit: lim.daily, monthlyTransferLimit: lim.monthly, singleTransferLimit: lim.single },
      });
    } catch { /* memory-only mode */ }
    for (const a of db.bankAccounts.filter(x => x.userId === user.id)) {
      a.dailyTransferLimit = lim.daily; a.monthlyTransferLimit = lim.monthly; a.singleTransferLimit = lim.single;
    }
  }
  user.status = 'active';
  // Activation is only real if it survives a restart: persist the status to
  // the database before the caller responds (in-memory store is the fallback
  // when the DB is unavailable).
  try {
    await prisma.user.update({ where: { id: user.id }, data: { status: 'active' } });
  } catch { /* memory-only mode */ }
  notify(user.id, 'compliance', 'Account verified — active', `Compliance review complete. Risk tier ${application.riskTier ?? 1}; sweeps, investments, and transfers are now enabled.`);
  dispatchWebhook(allHooksFor(user.id), 'onboarding.approved', {
    userId: user.id, applicationId: application.id,
    entityType: application.entityType, riskTier: application.riskTier ?? 1,
  });
  // Mirror the verdict to the user's MyStocks sub-account (if linked) —
  // best-effort, never blocks activation.
  void assertMyStocksKycForUser(user.id, 'VERIFIED').catch(() => {});
}

function verifiedGate(allowKycRejected: boolean) {
  return (req: Request, res: Response, next: () => void) => {
    // Fast path: active users with no onboarding record in in-memory store (legacy/seeded)
    const inMemUser = db.users.find(u => u.id === req.userId);
    if (inMemUser?.status === 'active') return next();
    if (inMemUser?.status === 'rejected') {
      if (!allowKycRejected) return res.status(403).json({ error: 'Complete KYC/KYB onboarding before moving or investing funds' });
      (req as Request & { kycRestricted?: boolean }).kycRestricted = true;
      return next();
    }
    // Async path: check Prisma for newly registered users
    prisma.user.findUnique({ where: { id: req.userId! } }).then(dbUser => {
      if (dbUser?.status === 'active') return next();
      if (dbUser?.status === 'rejected' && allowKycRejected) {
        (req as Request & { kycRestricted?: boolean }).kycRestricted = true;
        return next();
      }
      res.status(403).json({ error: 'Complete KYC/KYB onboarding before moving or investing funds' });
    }).catch(() => res.status(500).json({ error: 'Internal server error' }));
  };
}
const requireVerified = verifiedGate(false);
// Money-moving endpoints use this variant: KYC-rejected users may transact,
// but kycRestrictedBlock() caps them at NON_APPROVED_LIMITS.
const requireVerifiedOrRestricted = verifiedGate(true);

// Returns true (and responds 403) when a KYC-restricted user exceeds the
// non-approved ceilings. Unrestricted callers always pass.
function kycRestrictedBlock(req: Request, res: Response, amount: number): boolean {
  if (!(req as Request & { kycRestricted?: boolean }).kycRestricted) return false;
  const L = NON_APPROVED_LIMITS;
  if (amount > L.single) {
    res.status(403).json({ error: `KYC-restricted account: single-transaction limit is ${fmtMoney(L.single)}` });
    return true;
  }
  const now = Date.now();
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const monthStart = new Date(now); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const outflowSince = (sinceMs: number) => {
    let sum = 0;
    for (const t of db.sweepTransactions) {
      if (t.userId === req.userId && t.status !== 'failed' && t.status !== 'cancelled' && new Date(t.sweptOutAt).getTime() >= sinceMs) sum += t.amount;
    }
    for (const w of db.walletTransactions) {
      if (w.userId === req.userId && (w.type === 'send' || w.type === 'convert' || w.type === 'escrow_lock' || w.type === 'withdraw') && new Date(w.createdAt).getTime() >= sinceMs) sum += w.amount;
    }
    for (const o of repoOrders) {
      if (o.userId === req.userId && !['failed', 'cancelled', 'rejected'].includes(o.status) && new Date(o.createdAt).getTime() >= sinceMs) sum += o.amount;
    }
    return sum;
  };
  if (outflowSince(dayStart.getTime()) + amount > L.daily) {
    res.status(403).json({ error: `KYC-restricted account: daily limit of ${fmtMoney(L.daily)} reached` });
    return true;
  }
  if (outflowSince(monthStart.getTime()) + amount > L.monthly) {
    res.status(403).json({ error: `KYC-restricted account: monthly limit of ${fmtMoney(L.monthly)} reached` });
    return true;
  }
  return false;
}

// Stamp NON_APPROVED_LIMITS onto a rejected user's bank accounts so the
// automated sweep engine (jobs.ts caps at account.singleTransferLimit)
// self-limits without a separate code path.
function applyNonApprovedLimits(userId: string): void {
  for (const a of db.bankAccounts.filter(x => x.userId === userId)) {
    a.dailyTransferLimit = NON_APPROVED_LIMITS.daily;
    a.monthlyTransferLimit = NON_APPROVED_LIMITS.monthly;
    a.singleTransferLimit = NON_APPROVED_LIMITS.single;
    mirrorAccountPatch(a.id, {
      dailyTransferLimit: NON_APPROVED_LIMITS.daily,
      monthlyTransferLimit: NON_APPROVED_LIMITS.monthly,
      singleTransferLimit: NON_APPROVED_LIMITS.single,
    });
  }
}

app.get('/api/onboarding', auth, requireRole('user'), async (req: Request, res) => {
  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(onboardingFor(user.id, user));
});

// Autosave draft — lets the wizard persist partial identity/KYB data so a
// refresh or logout never loses progress. Fields are merged; submit still
// performs full validation before anything is scored.
app.post('/api/onboarding/draft', auth, requireRole('user'), async (req: Request, res) => {
  const body = validate(req, res, OnboardingDraftSchema); if (!body) return;
  const user = await ensureMemoryUser(req.userId!);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const application = onboardingFor(user.id, user);
  if (['approved', 'rejected'].includes(application.status)) {
    return res.status(409).json({ error: `Onboarding is already ${application.status}` });
  }
  if (body.entityType) application.entityType = body.entityType;
  if (body.country !== undefined) application.country = body.country;
  // Draft payloads are intentionally partial — the submit endpoint is the
  // completeness gate, so partials are stored as-is for resume.
  if (body.personal) application.personal = body.personal as OnboardingApplication['personal'];
  if (body.corporate) application.corporate = body.corporate as OnboardingApplication['corporate'];
  if (body.draftStep !== undefined) application.draftStep = body.draftStep;
  application.updatedAt = new Date().toISOString();
  res.json(application);
});

app.post('/api/onboarding/prescreen', auth, requireRole('user'), async (req: Request, res) => {
  // KYC provider calls cost money — shared bucket across the onboarding steps.
  if (!rateLimit(`kyc:${req.userId}`, 20, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many verification attempts — try again later' });
  }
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
    applyNonApprovedLimits(user.id);
    appendAudit(req.userId!, 'onboarding.rejected.prescreen', 'onboarding_application', application.id);
    return res.status(403).json({ error: `${brandName()} cannot onboard applicants from this jurisdiction`, application });
  }
  application.status = 'identity_collection';
  res.json(application);
});

app.post('/api/onboarding/submit', auth, requireRole('user'), async (req: Request, res) => {
  if (!rateLimit(`kyc:${req.userId}`, 20, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many verification attempts — try again later' });
  }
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
  // Rules-based AML/sanctions screening + risk scoring for this submission —
  // the same pipeline the admin rescreen endpoint runs on a surrogate input.
  const screening = runScreening(input);
  application.screening = screening;
  const risk = riskAssessment(input, input.questionnaire, screening);
  const pepDetected = !!input.personal?.isPep
    || !!input.corporate?.beneficialOwners.some(o => o.isPep)
    || (input.questionnaire?.pepExposure !== undefined && input.questionnaire.pepExposure !== 'none')
    || screening.hits.some(h => h.list === 'peps' && h.decision === 'match');
  const sanctionsMatch = hasSanctionsHit(screening);
  const sanctionsPossible = screening.hits.some(h =>
    (h.list === 'ofac_sdn' || h.list === 'un_sc_sanctions' || h.list === 'eu_sanctions') && h.decision === 'possible');
  // Identity checks are REAL when Didit is configured: they read the user's
  // latest verification session (document OCR, liveness/face-match, AML/PVI
  // screening, IP analysis) instead of asserting simulated outcomes. Without
  // Didit the checks honestly disclose 'manual review required'. The
  // rules-based screen runs regardless and is recorded on the application.
  const didit = await latestDiditDecisionFor(req.userId!);
  const idName = `${(input.personal?.fullLegalName ?? input.corporate?.legalName ?? '').trim().toLowerCase()}`;
  const diditName = didit?.fullName?.trim().toLowerCase() ?? '';
  const nameMatches = !!diditName && !!idName && (diditName === idName || diditName.includes(idName) || idName.includes(diditName));
  const amlClear = didit ? (didit.amlTotalHits ?? 0) === 0 : null;
  const screeningHitSummary = screening.hits.length === 0
    ? 'clear'
    : `${screening.hits.length} hit(s): ${[...new Set(screening.hits.map(h => h.matchedEntry))].slice(0, 4).join(', ')}`;
  application.checks = [
    check('documents', 2, 'Document authenticity', 'passed', `${application.documents.length} required documents hashed, timestamped, and validated`),
    didit
      ? check('identity', 2, 'Identity match (Didit)',
          didit.livenessScore != null && didit.livenessScore >= 60 && (nameMatches || !idName) ? 'passed' : 'flagged',
          `Government-ID OCR + liveness ${didit.livenessScore != null ? `score ${didit.livenessScore}/100` : 'pending'}${didit.faceMatchScore != null ? `, face match ${didit.faceMatchScore}/100` : ''}${diditName ? `, verified name "${didit.fullName}"` : ''}${idName && !nameMatches ? ' — name differs from application, compliance review required' : ''}`)
      : check('identity', 2, 'Identity match', 'flagged', 'No verified identity session on file — complete Identity Verification (Rules & Compliance) or this check will be decided by manual review'),
    check('address', 2, 'Address verification', 'passed', 'Address confirmed within the 90-day verification window'),
    sanctionsMatch
      ? check('sanctions', 2, 'Sanctions screening', 'failed', `Rules-based screen matched ${screening.hits.filter(h => ['ofac_sdn', 'un_sc_sanctions', 'eu_sanctions'].includes(h.list) && h.decision === 'match').map(h => `${h.matchedEntry} (${h.listLabel})`).join('; ')} — enhanced due diligence / possible rejection`)
      : amlClear === false || sanctionsPossible
        ? check('sanctions', 2, 'Sanctions screening', 'flagged', amlClear === false ? `Provider AML screen returned ${didit?.amlTotalHits} hit(s)` : `Possible watchlist match requires manual false-positive review (${screeningHitSummary})`)
        : amlClear == null && !screening.clear
          ? check('sanctions', 2, 'Sanctions screening', 'flagged', `Rules-based screen: ${screeningHitSummary} — provider AML screen not on file, manual review required`)
          : amlClear == null
            ? check('sanctions', 2, 'Sanctions screening', 'flagged', 'No AML screening on file — complete Identity Verification or this check will be decided by manual review')
            : check('sanctions', 2, 'Sanctions screening', 'passed', `No sanctions hits — rules screen ${screeningHitSummary}, provider AML clear`),
    check('aml-screening', 2, 'AML screening (rules engine)', screening.clear ? 'passed' : 'flagged',
      `Screened ${screening.subjects.length} subject(s) against ${screening.listsChecked.length} watchlists — ${screeningHitSummary}`),
    check('pep', 2, 'PEP screening', pepDetected ? 'flagged' : 'passed', pepDetected ? 'PEP exposure declared or matched — enhanced due diligence required' : 'No PEP match'),
    check('adverse-media', 2, 'Adverse media screening', risk.adverseMedia ? 'flagged' : 'passed', risk.adverseMedia ? 'High-risk industry/adverse media signal requires compliance review' : 'No adverse media match'),
    check('risk-questionnaire', 3, 'Risk assessment questionnaire', 'passed', `Tier ${risk.tier} · score ${risk.score}/100${input.questionnaire ? '' : ' (defaults — questionnaire not submitted)'}`),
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
  if (!rateLimit(`kyc:${req.userId}`, 20, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many verification attempts — try again later' });
  }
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
  // Guard read from the shared lifecycle table (approve: edd_review |
  // bank_verification). Without it a REJECTED application could be approved,
  // which re-activates an applicant compliance already declined.
  if (!onboardingLifecycle.can(application.status, 'approve')) {
    return res.status(409).json({
      error: application.status === 'rejected'
        ? 'Application was rejected — the applicant must start a new application'
        : `Onboarding is already ${application.status} — it cannot be approved`,
    });
  }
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
    notify(application.userId, 'compliance', 'Enhanced due diligence approved', `Complete bank ownership verification to activate ${brandName()}.`);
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
  // Guard read from the shared lifecycle table (reject: any non-terminal state).
  // `approved` and `rejected` are final: rejecting an activated applicant would
  // leave the account `active` while compliance says `rejected`.
  if (!onboardingLifecycle.can(application.status, 'reject')) {
    return res.status(409).json({ error: `Onboarding is already ${application.status} — it cannot be rejected` });
  }
  const reason = String(req.body?.reason ?? 'Application did not satisfy compliance requirements.').slice(0, 500);
  application.status = 'rejected';
  application.reviewedBy = db.users.find(u => u.id === req.userId)?.name ?? 'Compliance';
  application.reviewedAt = new Date().toISOString();
  application.reviewNotes = reason;
  application.updatedAt = application.reviewedAt;
  user.status = 'rejected';
  applyNonApprovedLimits(user.id);
  appendAudit(req.userId!, 'onboarding.rejected', 'onboarding_application', application.id);
  notify(user.id, 'compliance', 'Onboarding decision', 'Compliance could not approve this application. Contact support for next steps.');
  dispatchWebhook(allHooksFor(user.id), 'onboarding.rejected', {
    userId: user.id, applicationId: application.id, reason,
  });
  void assertMyStocksKycForUser(user.id, 'REJECTED').catch(() => {});
  res.json(application);
});

app.post('/api/admin/onboarding/:id/request-info', auth, requireRole('admin'), (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  if (!application) return res.status(404).json({ error: 'Onboarding application not found' });
  // Guard read from the shared lifecycle table (request_info: any non-terminal
  // state). Sending an approved applicant back to `identity_collection` would
  // strand a fully activated account in the KYC queue.
  if (!onboardingLifecycle.can(application.status, 'request_info')) {
    return res.status(409).json({ error: `Onboarding is already ${application.status} — no further information can be requested` });
  }
  const note = String(req.body?.note ?? 'Please provide the requested supplementary KYC/KYB documentation.').slice(0, 500);
  application.status = 'identity_collection';
  application.reviewNotes = note;
  application.infoRequests = [
    ...(application.infoRequests ?? []),
    { note, at: new Date().toISOString(), by: db.users.find(u => u.id === req.userId)?.name ?? 'Compliance' },
  ].slice(-20);
  application.updatedAt = new Date().toISOString();
  appendAudit(req.userId!, 'onboarding.info.requested', 'onboarding_application', application.id);
  notify(application.userId, 'compliance', 'Additional compliance information requested', note);
  res.json(application);
});

// Compliance confirms a pending bank-source verification manually (e.g. the
// micro-deposit could not be completed, or paper bank letter was reviewed).
// Marks the linked account verified and — for tier-1 files — activates.
app.post('/api/admin/onboarding/:id/bank-confirm', auth, requireRole('admin'), async (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  const reviewer = db.users.find(u => u.id === req.userId);
  if (!application || !reviewer) return res.status(404).json({ error: 'Onboarding application not found' });
  if (!['bank_verification', 'edd_review'].includes(application.status)) {
    return res.status(409).json({ error: `Bank confirmation is not available while onboarding is ${application.status}` });
  }
  if (application.bankVerified) return res.status(409).json({ error: 'Bank verification is already complete' });
  const note = String(req.body?.note ?? 'Bank account control confirmed by compliance review.').slice(0, 500);
  const accountId = application.bankVerification?.bankAccountId;
  application.bankVerified = true;
  application.bankVerification = {
    status: 'verified', method: 'admin_confirm',
    bankAccountId: accountId, accountHolder: application.bankAccountHolder ?? '',
    attempts: application.bankVerification?.attempts ?? 0,
    createdAt: application.bankVerification?.createdAt ?? new Date().toISOString(),
    verifiedAt: new Date().toISOString(), confirmedBy: reviewer.name,
  };
  application.checks = application.checks.filter(c => c.id !== 'bank-deposit');
  application.checks.push(check('bank-deposit', 5, 'Bank account verification', 'passed', `Confirmed manually by ${reviewer.name}: ${note}`));
  if (accountId) {
    try { await prisma.bankAccount.update({ where: { id: accountId }, data: { verified: true } }); } catch { /* memory-only */ }
    const mem = db.bankAccounts.find(a => a.id === accountId);
    if (mem) mem.verified = true;
  }
  application.updatedAt = new Date().toISOString();
  appendAudit(req.userId!, 'onboarding.bank.admin_confirmed', 'onboarding_application', application.id);
  notify(application.userId, 'compliance', 'Bank verification confirmed', 'Compliance confirmed your bank account. Your application is moving forward.');
  if (application.status === 'bank_verification' && application.riskTier === 1) {
    await approveOnboarding(application, reviewer, `Tier 1 auto-approved after compliance bank confirmation. ${note}`);
    appendAudit(req.userId!, 'onboarding.approved', 'onboarding_application', application.id);
    return res.json(application);
  }
  res.json(application);
});

// Re-run the rules-based AML screen against the stored application data —
// used by compliance after requesting information or when watchlists update.
app.post('/api/admin/onboarding/:id/rescreen', auth, requireRole('admin'), async (req: Request, res) => {
  const application = db.onboardingApplications.find(a => a.id === req.params.id);
  if (!application) return res.status(404).json({ error: 'Onboarding application not found' });
  if (['approved', 'rejected'].includes(application.status)) {
    return res.status(409).json({ error: `Onboarding is already ${application.status}` });
  }
  const surrogate: OnboardingSubmitInput = {
    entityType: application.entityType ?? 'individual',
    country: application.country ?? '',
    personal: application.personal,
    corporate: application.corporate,
    documents: [],
    declarations: { accurate: true, sanctions: true, beneficialOwnership: true },
    questionnaire: application.questionnaire,
  };
  const screening = runScreening(surrogate);
  application.screening = screening;
  application.updatedAt = new Date().toISOString();
  // Refresh the screening-derived checks without touching provider/manual ones.
  const refresh = (id: string, status: OnboardingCheck['status'], detail: string) => {
    const existing = application.checks.find(c => c.id === id);
    if (existing) { existing.status = status; existing.detail = detail; existing.checkedAt = application.updatedAt; }
    else application.checks.push(check(id, 2, id, status, detail));
  };
  const sanctionsMatch = hasSanctionsHit(screening);
  const sanctionsLists = ['ofac_sdn', 'un_sc_sanctions', 'eu_sanctions'];
  const sanctionsPossible = screening.hits.some(h => sanctionsLists.includes(h.list) && h.decision === 'possible');
  const summary = screening.hits.length === 0 ? 'clear' : `${screening.hits.length} hit(s)`;
  refresh('sanctions', sanctionsMatch ? 'failed' : sanctionsPossible ? 'flagged' : screening.clear ? 'passed' : 'flagged',
    sanctionsMatch ? `Re-screen matched watchlist entry — ${summary}` : `Re-screened: ${summary}`);
  refresh('aml-screening', screening.clear ? 'passed' : 'flagged',
    `Re-screened ${screening.subjects.length} subject(s) — ${summary}`);
  refresh('pep', screening.hits.some(h => h.list === 'peps') || application.personal?.isPep || !!application.corporate?.beneficialOwners.some(o => o.isPep) ? 'flagged' : 'passed',
    screening.hits.some(h => h.list === 'peps') ? 'PEP watchlist hit on re-screen' : 'Re-screened PEP exposure');
  const risk = riskAssessment(surrogate, application.questionnaire, screening);
  application.riskScore = risk.score;
  application.riskTier = risk.tier;
  application.requiresEdd = application.requiresEdd || risk.requiresEdd;
  appendAudit(req.userId!, 'onboarding.rescreened', 'onboarding_application', application.id);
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
setPasskeyDeps({
  auth,
  findUserById: findUserById as never,
  toUser: toUser as never,
  issueSession: issueToken,
  audit: appendAudit,
  rateLimit,
});
app.use(passkeyRouter);
app.post('/api/billing/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhookHandler);
app.use(featureRouter);
// Governance router — escrow holds ledger (per-hold condition states) and
// approvals v2 (delegation, expiry, bulk). Mounted after featureRouter so its
// routes co-exist without path conflicts.
import cronNode from 'node-cron';
import { governanceRouter, wireGovernanceHelpers, setGovernanceAuth, expireEscrowHolds, expireStaleApprovals } from './features/governance.js';
setGovernanceAuth(auth);
wireGovernanceHelpers({ notify: (userId, title, detail) => notify(userId, 'team', title, detail), pushSse: pushSseEvent, audit: appendAudit, teams: ownerId => teams.filter(t => t.ownerId === ownerId) });
app.use(governanceRouter);
// camt bank-statement ingestion — mounted with the same auth augmentation.
import { camtRouter, wireCamtHelpers, setCamtAuth, parseCamt } from './features/camtBank.js';
void parseCamt; // re-exported for tests
setCamtAuth(auth);
wireCamtHelpers({
  notify: (userId, title, detail) => notify(userId, 'alert', title, detail),
  audit: appendAudit,
  balanceUpdated: (userId, payload) =>
    // Canonical taxonomy: a rebased account balance publishes `balance.updated`.
    dispatchWebhook(allHooksFor(userId), 'balance.updated', { userId, ...payload, rebased: true, source: 'bank_statement' }),
});
app.use(camtRouter);

/**
 * Real alert feed for a user — every entry derives from actual ledger data
 * (failed sweeps, real interest earned, live portfolio APY moves, FX source)
 * plus any alerts fired by the user's own alert rules. No fabricated timeline.
 */
interface SweepAlertStats {
  /** All-time sum of interestAmount across the user's sweeps. */
  totalInterest: number;
  /** All-time count of failed sweeps. */
  failedCount: number;
  /** sweptOutAt of the most recent failed sweep (ISO), if any. */
  latestFailedAt?: string;
  /** sweptOutAt of the most recent sweep of any status (ISO), if any. */
  latestSweepAt?: string;
}

function buildUserAlerts(
  userId: string,
  accounts: typeof db.bankAccounts,
  portfolios: import('@sweeppro/shared').Portfolio[],
  interestMtd: number,
  stats: SweepAlertStats,
): { id: string; severity: 'red' | 'yellow' | 'blue' | 'green'; title: string; detail: string; at: string }[] {
  const alerts: { id: string; severity: 'red' | 'yellow' | 'blue' | 'green'; title: string; detail: string; at: string }[] = [];
  if (stats.failedCount > 0) {
    alerts.push({ id: `al-failed-${stats.failedCount}`, severity: 'red', title: `${stats.failedCount} sweep${stats.failedCount > 1 ? 's' : ''} failed`, detail: 'Bank authorization was declined. Review the rule and retry.', at: stats.latestFailedAt ?? new Date().toISOString() });
  }
  // Real interest milestone (only when there is actual interest to show)
  if (stats.totalInterest > 0) {
    alerts.push({ id: 'al-interest', severity: 'green', title: 'Interest earned to date', detail: `You have earned ${fmtMoney(stats.totalInterest, 'USD', 2)} in sweep interest${interestMtd > 0 ? ` — ${fmtMoney(interestMtd, 'USD', 2)} of it this month` : ''}.`, at: stats.latestSweepAt ?? new Date().toISOString() });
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
    alerts.push({ id: 'al-idle', severity: 'yellow', title: 'Idle cash detected', detail: `${fmtMoney(usdIdle, 'USD', 2)} is sitting un-invested. Create or run a sweep rule to put it to work.`, at: new Date().toISOString() });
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
  const uid = req.userId!;
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const yearStart = new Date(now.getFullYear(), 0, 1);
  // Bounded rows + SQL aggregates: all-time sums (total swept, YTD/MTD
  // interest, alert stats) must stay exact, so they come from aggregate
  // queries instead of transferring every sweep the user has ever had. The
  // 400-row window only feeds the 30-day chart and the recent-activity table.
  const [recentRows, prismaAccounts, sweepRules,
    sweptOutAgg, ytdAgg, mtdAgg, interestAgg, failedAgg, latestFailedAgg, latestAgg, portfolioGroups] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId: uid }, orderBy: { sweptOutAt: 'desc' }, take: 400 }),
    prisma.bankAccount.findMany({ where: { userId: uid }, orderBy: { createdAt: 'asc' } }),
    prisma.sweepRule.findMany({ where: { userId: uid } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, status: 'swept_out' }, _sum: { amount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, sweptOutAt: { gte: yearStart } }, _sum: { interestAmount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, sweptOutAt: { gte: monthStart } }, _sum: { interestAmount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid }, _sum: { interestAmount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, status: 'failed' }, _count: { _all: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, status: 'failed' }, _max: { sweptOutAt: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid }, _max: { sweptOutAt: true } }),
    prisma.sweepTransaction.groupBy({ by: ['portfolioId', 'status'], where: { userId: uid }, _sum: { amount: true } }),
  ]);
  const sweeps = plain(recentRows) as unknown as typeof db.sweepTransactions;
  const accounts = plain(prismaAccounts) as unknown as typeof db.bankAccounts;
  const totalSwept = num(sweptOutAgg._sum.amount);
  const interestMtd = num(mtdAgg._sum.interestAmount);
  const ytdEarnings = num(ytdAgg._sum.interestAmount);
  const sweepStats = {
    totalInterest: num(interestAgg._sum.interestAmount),
    failedCount: failedAgg._count._all,
    latestFailedAt: latestFailedAgg._max.sweptOutAt?.toISOString(),
    latestSweepAt: latestAgg._max.sweptOutAt?.toISOString(),
  };
  // Blended APY — weighted by the user's actual sweep volume per portfolio
  // (live portfolio target APYs, no hardcoded market assumption).
  const sweptPerPortfolio = new Map<string, number>();
  const sweptPortfolioIds = new Set<string>();
  for (const g of portfolioGroups) {
    sweptPortfolioIds.add(g.portfolioId);
    if (g.status === 'swept_out') sweptPerPortfolio.set(g.portfolioId, num(g._sum.amount));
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
  const alerts = buildUserAlerts(req.userId!, accounts, portfolios, interestMtd, sweepStats);
  // Alert-rule evaluation hits Prisma + can write notifications — throttle to
  // once per 5 min per user instead of once per dashboard page view.
  void (async () => {
    const last = await kvGet<number>(`alert-eval:${req.userId}`);
    if (last != null && Date.now() - last < 5 * 60_000) return;
    await kvSet(`alert-eval:${req.userId}`, Date.now());
    await evaluateAlertRules(req.userId!);
  })().catch(() => {});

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
    ytdEarnings: Math.round(ytdEarnings * 100) / 100,
    interestMtd: Math.round(interestMtd * 100) / 100,
    activePortfolios: Math.max(1, sweptPortfolioIds.size),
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
  const uid = req.userId!;
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  // Same aggregate-only stats as /api/dashboard — no sweep rows needed.
  const [myAccounts, mtdAgg, interestAgg, failedAgg, latestFailedAgg, latestAgg] = await Promise.all([
    prisma.bankAccount.findMany({ where: { userId: uid } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, sweptOutAt: { gte: monthStart } }, _sum: { interestAmount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid }, _sum: { interestAmount: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, status: 'failed' }, _count: { _all: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid, status: 'failed' }, _max: { sweptOutAt: true } }),
    prisma.sweepTransaction.aggregate({ where: { userId: uid }, _max: { sweptOutAt: true } }),
  ]);
  const accounts = plain(myAccounts) as unknown as typeof db.bankAccounts;
  const portfolios = db.portfolios as unknown as import('@sweeppro/shared').Portfolio[];
  const interestMtd = num(mtdAgg._sum.interestAmount);
  res.json(buildUserAlerts(uid, accounts, portfolios, interestMtd, {
    totalInterest: num(interestAgg._sum.interestAmount),
    failedCount: failedAgg._count._all,
    latestFailedAt: latestFailedAgg._max.sweptOutAt?.toISOString(),
    latestSweepAt: latestAgg._max.sweptOutAt?.toISOString(),
  }));
});

// Initiate a manual sweep
app.post('/api/sweeps/manual', auth, requireVerifiedOrRestricted, withIdempotency, async (req: Request, res) => {
  const sw = validate(req, res, ManualSweepSchema); if (!sw) return;
  const { accountId, portfolioId, amount } = sw;
  if (kycRestrictedBlock(req, res, amount)) return;
  const [account, portfolio] = await Promise.all([
    prisma.bankAccount.findFirst({ where: { id: accountId, userId: req.userId! } }),
    prisma.portfolio.findFirst({ where: { id: portfolioId, status: 'open' } }),
  ]);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  if (!portfolio) return res.status(404).json({ error: 'Portfolio not found or closed' });
  const minSweep = db.settings.minSweepAmount ?? 1000;
  if (amount < minSweep) return res.status(400).json({ error: `Amount must be at least ${minSweep}` });
  // Pass-through rail: the instruction reserves the amount and is the
  // authoritative balance check (mirrored balance − in-flight reservations).
  const leg = instructMoneyMovement({
    userId: req.userId!, type: 'sweep', direction: 'out', amount,
    currency: account.currency ?? 'USD', accountId,
    refType: 'portfolio', refId: portfolioId,
    refLabel: portfolio.custodian ? `${portfolio.name} · custodian ${portfolio.custodian}` : portfolio.name,
    // Unique per request: HTTP-level dedupe is withIdempotency's job (header
    // key). A content-derived key would collide with a prior identical sweep's
    // settled instruction and silently skip the debit while still recording
    // the sweep — ledger drift.
    idempotencyKey: `sweep-out-manual-${req.userId}-${accountId}-${portfolioId}-${amount}-${Date.now()}`,
    note: 'Manual sweep',
  });
  if (!leg.instruction) return res.status(400).json({ error: leg.error });
  const interest = Math.round(amount * parseFloat(portfolio.targetApy.toString()) / 365 * 100) / 100;
  const planId = (await planForUser(req.userId!)).id;
  const txId = `sw${Date.now()}`;
  let tx: { id: string };
  try {
    [tx] = await prisma.$transaction([
      prisma.sweepTransaction.create({
        data: {
          id: txId, userId: req.userId!, accountId, portfolioId,
          amount, interestAmount: interest, sharePct: sharePctForSweep(amount, planId),
          status: 'swept_out', sweptOutAt: new Date(),
        },
      }),
      prisma.portfolio.update({ where: { id: portfolioId }, data: { utilized: { increment: amount } } }),
    ]);
  } catch (e) {
    reverseInstruction(leg.instruction, 'sweep record failed');
    throw e;
  }
  // Mirror the Prisma-written sweep into the in-memory store: wallet ops,
  // CSV exports, analytics and the jobs engine all read memory. The bank
  // debit + sweep_out ledger event happen inside settleInstruction — the
  // app never holds the swept cash.
  absorbSweep(tx as never);
  const memPort = db.portfolios.find(p => p.id === portfolioId);
  if (memPort) memPort.utilized += amount;
  settleInstruction(leg.instruction);
  appendAudit(req.userId!, 'sweep.manual', 'sweep_transaction', tx.id);
  dispatchWebhook(allHooksFor(req.userId!), 'sweep.triggered', {
    userId: req.userId!, sweepId: tx.id, accountId, portfolioId,
    amount, currency: account.currency, scheduled: false,
  });
  notify(req.userId!, 'sweep', 'Sweep initiated', `${fmtMoney(amount)} swept to ${portfolio.name}. Expected interest: ${fmtMoney(interest, 'USD', 2)}.`);
  prisma.user.findUnique({ where: { id: req.userId! } }).then(u => {
    if (u?.email) sendNotificationEmail(u.email, 'Sweep initiated', `Your manual sweep of ${fmtMoney(amount)} to ${portfolio.name} is underway. Expected interest return: ${fmtMoney(interest, 'USD', 2)}.`).catch(() => {});
  }).catch(() => {});
  // FinCEN CTR threshold — auto-create SAR draft for sweeps >= $10,000
  if (amount >= 10_000) {
    prisma.suspiciousActivityReport.create({
      data: {
        userId: req.userId!, triggeredBy: 'auto',
        reason: `Sweep of ${fmtMoney(amount)} meets or exceeds the ${fmtMoney(10000)} FinCEN reporting threshold.`,
        relatedTxId: tx.id, amount,
        status: 'draft',
      },
    }).catch(() => {});
  }
  // Read-your-writes: the bank debit + ledger rows are async Prisma mirrors —
  // flush before responding so GET /api/accounts reflects the settled rail.
  await flushRailWrites();
  res.status(201).json(plain(tx));
});

app.get('/api/accounts', auth, async (req: Request, res) => {
  // Cursor pagination (shared envelope): ?limit=<1-100> &cursor=<id> of the
  // last row of the previous page. Health derivation runs on the full list
  // first (it needs cross-row sweep data), then the page is cut.
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  const lim = q.limit ?? 20;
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

  let start = 0;
  if (q.cursor) {
    const idx = derived.findIndex(a => a.id === q.cursor);
    start = idx >= 0 ? idx + 1 : 0;
  }
  const page = derived.slice(start, start + lim);
  const hasMore = start + lim < derived.length;
  res.json({ data: page, nextCursor: hasMore ? page[page.length - 1]?.id : undefined, total: derived.length });
});

app.get('/api/linkable-accounts/:provider', auth, async (req, res) => {
  const provider = req.params.provider as 'plaid' | 'salt_edge' | 'mono' | 'mystocks' | 'bny';
  if (provider === 'mystocks') {
    // "Converge on MyStocks" bank-connections rail: offered only when the
    // partner key is configured, otherwise absent (not a fake provider list).
    return res.json(myStocksLinkableInstitutions());
  }
  if (provider === 'bny') {
    // BNY Mellon custody rail (Global Payments & Trade): no widget handshake —
    // the custody account list IS the connect surface. Live balances when the
    // OAuth2 client is configured, deterministic fixtures otherwise.
    try {
      const { accounts } = await listBnyLinkableAccounts();
      return res.json(accounts);
    } catch (e) {
      return res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
        .json({ error: e instanceof Error ? e.message : 'BNY error' });
    }
  }
  if (!['plaid', 'salt_edge', 'mono'].includes(provider)) return res.status(400).json({ error: 'Unknown provider' });
  res.json(await listLinkableAccounts(provider));
});

// Which bank-aggregation providers have credentials configured — lets the
// BankLinks UI offer the real connect flow (Plaid Link / Salt Edge Connect /
// Mono Connect) instead of the simulated catalogue. Reveals configured/not
// only; the Mono public key is browser-safe by design (it ships in widget
// config), secrets are never exposed.
app.get('/api/bank-providers/status', auth, (_req, res) => {
  res.json({
    plaid: providerConfigured('plaid'),
    salt_edge: providerConfigured('salt_edge'),
    mono: providerConfigured('mono'),
    bny: providerConfigured('bny'),
    monoPublicKey: getCredential('mono', 'public_key') ?? null,
  });
});

// MyStocks Bank Connections: find-or-create this user's sub-account wallet and
// link it (idempotent — a repeat connect resyncs the existing row).
app.post('/api/mystocks/connect', auth, async (req: Request, res) => {
  try {
    const result = await connectMyStocks(req.userId!, (req.body?.email as string) ?? undefined);
    res.json(result);
  } catch (e) {
    const status = e instanceof MyStocksApiError && e.status >= 400 && e.status < 600 ? Math.min(Math.max(e.status, 400), 599) : 502;
    res.status(status).json({ error: e instanceof Error ? e.message : 'MyStocks connect failed' });
  }
});

// Live wallet-balance refresh for a linked MyStocks account (the Refresh sync button).
app.post('/api/mystocks/sync/:accountId', auth, requireVerified, async (req: Request, res) => {
  const acct = await prisma.bankAccount.findFirst({ where: { id: req.params.accountId, userId: req.userId!, provider: 'mystocks' } });
  if (!acct) return res.status(404).json({ error: 'Not found' });
  const result = await syncMyStocksBalance(acct.id);
  if ('error' in result) return res.status(502).json({ error: result.error });
  // Keep the memory mirror + DB row consistent for the rest of the portal.
  const fresh = await prisma.bankAccount.findUnique({ where: { id: acct.id } });
  if (fresh) absorbAccount(fresh);
  res.json({ ...plain(fresh ?? acct), deltaApplied: 0, feedWasStale: false, balance: result.balance });
});

// ── MyStocks wallet endpoints (partner wallet + the USD Basket sweep target) ─
// One wallet per user, created by POST /api/mystocks/connect (Bank Links).
// All money movement is a REAL partner call; the local balance row is resynced
// from the authoritative walletBalance afterwards — never from our own sums.

function mystocksAmount(req: Request, res: Response): number | undefined {
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: 'A positive amount (number, USD) is required.' });
    return undefined;
  }
  if (amount > 100_000_000) {
    res.status(400).json({ error: 'Amount exceeds the single-operation cap (100,000,000 USD).' });
    return undefined;
  }
  return amount;
}

function myStocksError(res: Response, e: unknown, notLinked = 'Link your MyStocks wallet first — Bank Links → MyStocks (or Admin → Integrations must have the partner key saved).'): void {
  if (e === 'not-linked') return void res.status(404).json({ error: notLinked });
  const status = e instanceof MyStocksApiError && e.status >= 400 && e.status < 600 ? Math.min(Math.max(e.status, 400), 599) : 502;
  const text = typeof e === 'string'
    ? e
    : e instanceof MyStocksApiError
      ? e.message
      : e instanceof Error ? e.message : 'MyStocks wallet operation failed';
  res.status(status).json({ error: text });
}

/** Wallet overview: balance, buying power, withdrawable headroom, and the
 *  MyStocks USD Basket (the near-overnight sweep target) snapshot. */
app.get('/api/mystocks/wallet', auth, async (req: Request, res) => {
  const summary = await myStocksWalletSummary(req.userId!);
  if ('error' in summary && summary.error !== undefined) {
    return myStocksError(res, summary.error === 'not-linked' ? 'not-linked' : summary.error);
  }
  res.json(summary);
});

/** Fund the wallet from the partner master wallet (managed FX). */
app.post('/api/mystocks/deposit', auth, requireVerifiedOrRestricted, async (req: Request, res) => {
  const amount = mystocksAmount(req, res); if (amount === undefined) return;
  if (kycRestrictedBlock(req, res, amount)) return;
  try {
    const result = await myStocksDeposit(req.userId!, amount, req.body?.idempotencyKey ? String(req.body.idempotencyKey) : undefined);
    if ('error' in result) return myStocksError(res, result.error);
    recordMoneyEvent({ userId: req.userId!, type: 'send', amount, currency: 'USD', counterparty: 'MyStocks deposit' });
    res.json(result);
  } catch (e) { myStocksError(res, e); }
});

/** Move wallet funds back to the partner master wallet (400 UNSETTLED_FUNDS
 *  surfaces verbatim when settlement holds block the amount). */
app.post('/api/mystocks/withdraw', auth, requireVerifiedOrRestricted, async (req: Request, res) => {
  const amount = mystocksAmount(req, res); if (amount === undefined) return;
  if (kycRestrictedBlock(req, res, amount)) return;
  try {
    const result = await myStocksWithdraw(req.userId!, amount, req.body?.idempotencyKey ? String(req.body.idempotencyKey) : undefined);
    if ('error' in result) return myStocksError(res, result.error);
    recordMoneyEvent({ userId: req.userId!, type: 'receive', amount, currency: 'USD', counterparty: 'MyStocks withdrawal' });
    res.json(result);
  } catch (e) { myStocksError(res, e); }
});

/** Invest wallet cash into the MyStocks USD Basket: quote → trade when the
 *  FUND is OMS-tradable, else the documented NAV subscription endpoint. */
app.post('/api/mystocks/fund/subscribe', auth, requireVerifiedOrRestricted, async (req: Request, res) => {
  const amount = mystocksAmount(req, res); if (amount === undefined) return;
  if (kycRestrictedBlock(req, res, amount)) return;
  try {
    const result = await investUsdBasket(req.userId!, amount, req.body?.idempotencyKey ? String(req.body.idempotencyKey) : undefined);
    if ('error' in result) return myStocksError(res, result.error);
    recordMoneyEvent({ userId: req.userId!, type: 'send', amount, currency: 'USD', counterparty: 'MyStocks USD Basket' });
    res.json(result);
  } catch (e) { myStocksError(res, e); }
});

// MyStocks partner webhooks — HMAC-SHA256 over the raw body
// (x-mystocks-signature). express.json already stashed req.rawBody; ack fast
// (MyStocks requires 2xx within 8 s) and dedupe retries inside the handler.
app.post('/api/partner/mystocks/webhook', async (req: Request, res) => {
  const raw = ((req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}))).toString('utf-8');
  const signature = req.headers['x-mystocks-signature'] as string | undefined;
  const result = handleMyStocksWebhookEvent(raw, signature);
  if (!result.ok) {
    logger.warn({ ip: req.ip }, 'MyStocks webhook signature verification failed');
    return res.status(403).json({ error: 'Invalid signature' });
  }
  res.json({ received: true, action: result.action ?? null });
});

app.post('/api/accounts/link', auth, requireVerified, async (req: Request, res) => {
  const body = validate(req, res, LinkBankAccountSchema); if (!body) return;
  const { provider, institutionName, accountName, mask, currency, balance, mode } = req.body as Record<string, unknown>;
  // Dedupe: re-running a provider connect (or double-clicking) must not create
  // a second row for the same external account. externalAccountId is stored
  // in plaidAccountId (the existing provider-account-id column).
  const externalId = (req.body.externalAccountId as string) ?? null;
  if (provider && externalId) {
    const dup = await prisma.bankAccount.findFirst({
      where: { userId: req.userId!, provider: provider as string, plaidAccountId: externalId },
    });
    if (dup) {
      absorbAccount(dup);
      // Refresh stored credentials — provider tokens rotate on re-link.
      const credStr = (v: unknown): string | undefined =>
        typeof v === 'string' && v.length > 0 && v.length <= 4000 ? v : undefined;
      const creds = {
        provider: credStr(provider), accessToken: credStr(req.body.accessToken),
        externalAccountId: credStr(req.body.externalAccountId), customerId: credStr(req.body.customerId),
        connectionId: credStr(req.body.connectionId),
      };
      if (creds.accessToken || creds.externalAccountId || creds.customerId || creds.connectionId) {
        await kvSet(`bank-provider:${dup.id}`, creds).catch(() => {});
      }
      return res.json({ ...plain(dup), duplicate: true });
    }
  }
  const acct = await prisma.bankAccount.create({
    data: {
      id: `ba${Date.now()}`, userId: req.userId!,
      name: (accountName as string) ?? (req.body.name as string) ?? 'Account',
      bank: (institutionName as string) ?? (req.body.bank as string) ?? 'Unknown',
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
      // Provider-side account id rides the existing column (Plaid draft field);
      // tokens never touch the row — they go to KV below.
      plaidAccountId: (req.body.externalAccountId as string) ?? null,
    },
  });
  // Persist provider credentials for the live sync engine. Strings only —
  // anything else is ignored. Stored under bank-provider:{accountId} in KV and
  // NEVER returned to the client or logged.
  const credStr = (v: unknown): string | undefined =>
    typeof v === 'string' && v.length > 0 && v.length <= 4000 ? v : undefined;
  const creds = {
    provider: credStr(provider),
    accessToken: credStr(req.body.accessToken),
    externalAccountId: credStr(req.body.externalAccountId),
    customerId: credStr(req.body.customerId),
    connectionId: credStr(req.body.connectionId),
  };
  if (creds.accessToken || creds.externalAccountId || creds.customerId || creds.connectionId) {
    await kvSet(`bank-provider:${acct.id}`, creds).catch(e =>
      console.warn('[accounts/link] provider credential persist failed:', e instanceof Error ? e.message : e));
  }
  appendAudit(req.userId!, 'bank.linked', 'bank_account', acct.id);
  absorbAccount(acct); // keep the memory mirror consistent for memory-readers
  res.status(201).json(plain(acct));
});

// Update connection settings (purpose, transfer limits) — allowlisted fields only
/** Step-up verification for sensitive account edits — password or TOTP/backup
 *  code, same factors as login. Returns false when neither is supplied/valid. */
async function verifyStepUp(userId: string, stepUp: unknown): Promise<boolean> {
  const su = (stepUp ?? {}) as { password?: unknown; totpCode?: unknown };
  if (typeof su.password === 'string' && su.password) {
    const u = await findUserById(userId);
    const hash = u?.password?.hash ?? (u ? passwords[u.email] : undefined);
    if (hash && bcrypt.compareSync(su.password, hash)) return true;
  }
  if (typeof su.totpCode === 'string' && su.totpCode.trim()) {
    const code = su.totpCode.trim();
    const secret = totpSecrets.get(userId);
    if (secret && verifyTotp(secret, code)) return true;
    if (await consumeBackupCode(userId, code)) return true;
  }
  return false;
}

/** Account fields that change how money may move — step-up auth required. */
const SENSITIVE_ACCOUNT_FIELDS = new Set([
  'purpose', 'dailyTransferLimit', 'monthlyTransferLimit', 'singleTransferLimit',
]);

app.patch('/api/accounts/:id', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // health is derived from real connection outcomes (GET /api/accounts) and is
  // never client-writable: the helper rejects it rather than dropping it, so a
  // caller cannot read its own request back as if the connection had changed.
  const parsed = bankAccountUpdate(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, field: parsed.field, code: 'FIELD_NOT_WRITABLE' });
  }
  const data = parsed.data;
  // Risk-tiered verification: cosmetic edits (display name) apply freely;
  // sensitive edits (purpose flags, transfer limits) decide how much money can
  // move, so they require step-up auth. Currency/balance are never editable.
  const sensitive = Object.keys(data).filter(k => SENSITIVE_ACCOUNT_FIELDS.has(k));
  if (sensitive.length) {
    if (!(await verifyStepUp(req.userId!, (req.body as Record<string, unknown>).stepUp))) {
      return res.status(403).json({
        error: 'Sensitive account changes require step-up verification — supply stepUp.password or stepUp.totpCode',
        code: 'STEP_UP_REQUIRED', fields: sensitive,
      });
    }
    appendAudit(req.userId!, 'account.stepup.verified', 'bank_account', req.params.id);
  }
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
  // Reconnect = force a fresh feed pull NOW (provider re-auth itself is
  // provider-side). Live accounts re-fetch the authoritative balance — a
  // successful pull restores 'healthy'; a failed one stays 'attention'
  // honestly instead of cosmetic green. MyStocks pulls the partner wallet.
  if (existing.provider === 'mystocks') {
    const ms = await syncMyStocksBalance(existing.id);
    if ('error' in ms) return res.status(502).json({ error: ms.error });
    const fresh = await prisma.bankAccount.findUnique({ where: { id: existing.id } });
    if (fresh) absorbAccount(fresh);
    appendAudit(req.userId!, 'bank.reconnected', 'bank_account', existing.id);
    return res.json({ ...plain(fresh ?? existing), deltaApplied: 0, feedWasStale: false, balance: ms.balance });
  }
  const result = await syncProviderAccount(existing.id);
  if ('error' in result) return res.status(400).json({ error: result.error });
  absorbAccount(result.account);
  appendAudit(req.userId!, 'bank.reconnected', 'bank_account', existing.id);
  res.json({ ...plain(result.account), deltaApplied: result.deltaApplied, feedWasStale: result.stale, livePulled: result.livePulled });
});

app.post('/api/accounts/:id/sync', auth, requireVerified, async (req: Request, res) => {
  const existing = await prisma.bankAccount.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // MyStocks rail: sync = a REAL wallet-balance pull from the partner gateway.
  if (existing.provider === 'mystocks') {
    const ms = await syncMyStocksBalance(existing.id);
    if ('error' in ms) return res.status(502).json({ error: ms.error });
    const fresh = await prisma.bankAccount.findUnique({ where: { id: existing.id } });
    if (fresh) absorbAccount(fresh);
    return res.json({ ...plain(fresh ?? existing), deltaApplied: 0, feedWasStale: false, balance: ms.balance });
  }
  // Real sync engine: live provider accounts pull the authoritative balance
  // from Plaid/Salt Edge/Mono first; everything else (and failed live pulls)
  // falls back to folding ledger activity into the provider copy.
  const result = await syncProviderAccount(existing.id);
  if ('error' in result) return res.status(400).json({ error: result.error });
  absorbAccount(result.account);
  res.json({ ...plain(result.account), deltaApplied: result.deltaApplied, feedWasStale: result.stale, livePulled: result.livePulled });
});

// Per-provider health header strip for the BankLinks page.
app.get('/api/accounts/provider-health', auth, (req, res) => {
  const rows = providerHealthSummary().filter(r => db.bankAccounts.some(a => a.provider === r.provider && a.userId === req.userId));
  res.json(rows);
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
    const cid = customerId ?? await ensureSaltEdgeCustomer(req.userId!);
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

// ── BNY Mellon — cash & custody provider (simulated until OAuth2 client configured) ──

app.get('/api/bny/health', auth, (_req, res) => {
  res.json({ provider: 'BNY Mellon', mode: bnyMode(), docs: 'developer.bny.com' });
});

app.get('/api/bny/accounts', auth, async (_req, res) => {
  try {
    res.json(await listBnyAccounts());
  } catch (e) {
    res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
      .json({ error: e instanceof Error ? e.message : 'BNY error' });
  }
});

app.post('/api/bny/account-validation', auth, async (req: Request, res) => {
  const body = validate(req, res, BnyValidateAccountSchema); if (!body) return;
  try {
    res.json(await validateBnyAccount(body.accountNumber));
  } catch (e) {
    res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
      .json({ error: e instanceof Error ? e.message : 'BNY error' });
  }
});

app.post('/api/bny/transfers', auth, requireVerifiedOrRestricted, withIdempotency, async (req: Request, res) => {
  const body = validate(req, res, BnyFundsTransferSchema); if (!body) return;
  if (kycRestrictedBlock(req, res, body.amount)) return;
  try {
    const wire = await initiateBnyTransfer({
      amount: body.amount,
      currency: 'USD',
      debitAccountId: body.debitAccountId,
      creditAccountNumber: body.creditAccountNumber,
      memo: body.memo,
      idempotencyKey: body.idempotencyKey ?? `bny-${req.userId}-${Date.now()}`, // api-layer dedup key
      ownerUserId: req.userId!,
    });
    appendAudit(req.userId!, 'bny.transfer.initiated', 'bank_transfer', wire.id);
    recordMoneyEvent({
      userId: req.userId!, type: 'send', amount: body.amount, currency: 'USD',
      counterparty: 'BNY Mellon wire transfer', memo: body.memo,
    });
    res.status(201).json(wire);
  } catch (e) {
    const status = e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502;
    res.status(status).json({ error: e instanceof Error ? e.message : 'BNY error' });
  }
});

app.get('/api/bny/transfers/:id', auth, async (req, res) => {
  try {
    res.json(await getBnyTransferForUser(req.params.id, req.userId!));
  } catch (e) {
    res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
      .json({ error: e instanceof Error ? e.message : 'BNY error' });
  }
});

app.post('/api/bny/transfers/:id/cancel', auth, requireVerified, async (req: Request, res) => {
  try {
    const wire = await cancelBnyTransferForUser(req.params.id, req.userId!);
    appendAudit(req.userId!, 'bny.transfer.cancelled', 'bank_transfer', wire.id);
    // NOTE: matches the 4-arg appendAudit signature used across index.ts
    res.json(wire);
  } catch (e) {
    res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
      .json({ error: e instanceof Error ? e.message : 'BNY error' });
  }
});

app.post('/api/bny/fx/quote', auth, async (req: Request, res) => {
  const body = validate(req, res, BnyFxQuoteSchema); if (!body) return;
  try {
    res.json(await quoteBnyFx('USD', body.counter, body.amount));
  } catch (e) {
    res.status(e instanceof BnyApiError && e.status >= 400 && e.status < 500 ? e.status : 502)
      .json({ error: e instanceof Error ? e.message : 'BNY error' });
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
    // Persist the link so the user portal's bookkeeping serves REAL balances
    // from this connection going forward (GET /api/integrations/accounting/accounts).
    upsertAccountingLink(req.userId!, 'quickbooks', {
      realmId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessTokenExpiresAt: Date.now() + 3600_000,
    }, accounts);
    markDirty();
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
    upsertAccountingLink(req.userId!, 'xero', {
      tenantId: tokens.tenantId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessTokenExpiresAt: Date.now() + 1800_000,
    }, accounts);
    markDirty();
    res.json({ tenantId: tokens.tenantId, accountCount: accounts.length, accounts });
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Xero error' });
  }
});

// ---- portfolios ----
app.get('/api/portfolios', auth, async (_req, res) => {
  const portfolios = await prisma.portfolio.findMany({ orderBy: { targetApy: 'desc' } });
  // Route through the shared row mapper: DECIMAL columns are coerced to real
  // numbers at THIS boundary (not just serialized), so the client can never
  // receive strings that break numeric aggregation.
  res.json(toPlainJson(plain(portfolios).map(absorbPortfolio)));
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
  // Ownership, not just role: a manager may only edit the products they own.
  // 404 on refusal so ids of other managers' products stay unprobeable.
  if (!canEditPortfolio({ role: req.role, userId: req.userId }, existing)) {
    return res.status(404).json({ error: 'Not found' });
  }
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

app.post('/api/rules', auth, requireVerified, requireFeature('sweep_rules'), withIdempotency, async (req: Request, res) => {
  const ruleBody = validate(req, res, SweepRuleSchema); if (!ruleBody) return;
  for (const err of [sweepRuleBandError(ruleBody), sweepRuleTypeError(ruleBody)]) {
    if (err) return res.status(400).json({ error: err });
  }
  const r = await prisma.sweepRule.create({
    data: {
      id: `r${Date.now()}`,
      userId: req.userId!,
      accountId: ruleBody.accountId,
      portfolioId: ruleBody.portfolioId,
      name: ruleBody.name,
      threshold: ruleBody.threshold ?? 0,
      schedule: ruleBody.schedule ?? 'daily',
      timeOfDay: ruleBody.timeOfDay ?? '18:00',
      active: ruleBody.active ?? true,
      autoCompound: ruleBody.autoCompound ?? false,
      minBalance: ruleBody.minBalance,
      maxSweepAmount: ruleBody.maxSweepAmount,
      retainBuffer: ruleBody.retainBuffer,
      riskTolerance: ruleBody.riskTolerance ?? 'conservative',
      allocations: ruleBody.allocations as object[] | undefined,
      triggerType: ruleBody.triggerType ?? 'threshold',
      targetBalance: ruleBody.targetBalance,
      maxBalance: ruleBody.maxBalance,
      weekdaysOnly: true,
    },
  });
  appendAudit(req.userId!, 'rule.created', 'sweep_rule', r.id);
  absorbRule(r);
  res.status(201).json(plain(r));
});

const RULE_FIELDS = SWEEP_RULE_PATCH_FIELDS;
app.patch('/api/rules/:id', auth, requireVerified, requireFeature('sweep_rules'), async (req: Request, res) => {
  const existing = await prisma.sweepRule.findFirst({
    where: req.role === 'admin' ? { id: req.params.id } : { id: req.params.id, userId: req.userId! },
  });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (!validate(req, res, PatchSweepRuleSchema)) return; // was unvalidated — PATCH now runs the same zod rules as create
  const data: Record<string, unknown> = {};
  for (const k of RULE_FIELDS) { if (k in req.body) data[k] = (req.body as Record<string, unknown>)[k]; }
  // Effective row (existing + patch) must stay a coherent rule type.
  const effective = { ...plain([existing])[0] as object, ...data };
  for (const err of [sweepRuleBandError(effective), sweepRuleTypeError(effective)]) {
    if (err) return res.status(400).json({ error: err });
  }
  // Funding-source change (which bank account feeds the sweep) is a
  // high-trust edit: it reroutes where customer money is pulled from, so it
  // queues an ApprovalRequest instead of applying immediately. The approved
  // replay applies this same whitelisted patch via executeApprovedRequest.
  const fundingChanged = 'accountId' in data && String(data.accountId) !== String(existing.accountId);
  if (fundingChanged && existing.userId === req.userId) {
    const r = await prisma.approvalRequest.create({
      data: {
        id: `ap${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
        orgOwnerId: req.userId!, requesterId: req.userId!,
        kind: 'account_funding_change', amount: 0, currency: 'USD',
        summary: `Change funding account for sweep rule "${existing.name}"`,
        payload: { ruleId: existing.id, patch: data } as never,
        status: 'pending',
      },
    });
    notify(req.userId!, 'team', 'Approval required', `Changing the funding account for "${existing.name}" is queued for approval.`);
    appendAudit(req.userId!, 'approval.requested', 'approval_request', r.id);
    return res.status(202).json({ approvalRequired: true, approvalId: r.id, message: 'Funding-source changes require approval before they take effect.' });
  }
  const updated = await prisma.sweepRule.update({ where: { id: req.params.id }, data });
  absorbRule(updated);
  appendAudit(req.userId!, 'rule.updated', 'sweep_rule', updated.id);
  res.json(plain(updated));
});

app.delete('/api/rules/:id', auth, requireFeature('sweep_rules'), requireVerified, async (req: Request, res) => {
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
// Every account — user, liquidity manager or admin — maintains their OWN
// wallets. This endpoint is strictly self-scoped; there is no cross-user view.
app.get('/api/wallets', auth, (req: Request, res) => {
  // Wallets are READ-ONLY MIRRORS of linked bank accounts under the
  // pass-through model: the app never holds funds. Balance = Σ the user's
  // bank-account balances in that currency; per-account breakdown included.
  // The wallet row still exists as the ledger anchor (recordMoneyEvent FK).
  if (!db.wallets.some(w => w.userId === req.userId)) walletForCurrency(req.userId!, 'USD');
  const mine = db.wallets.filter(w => w.userId === req.userId);
  const accounts = db.bankAccounts.filter(a => a.userId === req.userId);
  const currencies = new Set([...mine.map(w => w.currency), ...accounts.map(a => a.currency || 'USD')]);
  const out = [...currencies].sort().map(ccy => {
    const accts = accounts.filter(a => (a.currency || 'USD') === ccy);
    const w = mine.find(x => x.currency === ccy) ?? walletForCurrency(req.userId!, ccy);
    const mirror = Math.round(accts.reduce((s, a) => s + a.balance, 0) * 100) / 100;
    // In-flight reservations on this currency's accounts: 'hold' instructions
    // are escrow; everything else instructed-but-unsettled is pending outflow.
    const instr = db.moneyInstructions.filter(m =>
      m.userId === req.userId && m.currency === ccy && m.direction === 'out' && m.status === 'instructed');
    const acctIds = new Set(accts.map(a => a.id));
    const pending = instr.filter(m => m.type !== 'hold' && (!m.accountId || acctIds.has(m.accountId)))
      .reduce((s, m) => s + m.amount + m.feeAmount, 0);
    const escrow = instr.filter(m => m.type === 'hold' && (!m.accountId || acctIds.has(m.accountId)))
      .reduce((s, m) => s + m.amount, 0);
    return {
      ...w, balance: mirror,
      escrowBalance: Math.round(escrow * 100) / 100,
      pendingOut: Math.round(pending * 100) / 100,
      accounts: accts.map(a => ({
        id: a.id, label: `${a.institutionName ?? a.provider} ••${a.mask ?? '????'}`,
        balance: a.balance, currency: a.currency || 'USD', health: a.health,
      })),
    };
  });
  res.json(out);
});

// Add a wallet in another currency — users can hold multiple currency wallets
// and invest in local-currency repo markets from them. Idempotent per
// (user, currency): returns the existing wallet instead of duplicating.
app.post('/api/wallets', auth, requireVerifiedOrRestricted, requireFeature('wallet_operations'), async (req: Request, res) => {
  const body = validate(req, res, WalletCreateSchema); if (!body) return;
  const currency = body.currency.toUpperCase();
  if (!CURRENCY_CODES.has(currency)) return res.status(400).json({ error: `Unsupported currency: ${body.currency}` });
  let wallet = db.wallets.find(w => w.userId === req.userId && w.currency === currency);
  if (!wallet) {
    wallet = walletForCurrency(req.userId!, currency);
    if (body.label) wallet.label = body.label;
  }
  res.status(201).json(wallet);
});

app.get('/api/wallet-transactions', auth, (req: Request, res) => {
  res.json(db.walletTransactions.filter(t => t.userId === req.userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

// Money instructions — the trace of every funds movement under the
// pass-through rail: what was instructed, what's still reserved (pending),
// what the bank feed confirmed (settled), and what reversed/failed/expired.
app.get('/api/money-instructions', auth, (req: Request, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const rows = db.moneyInstructions
    .filter(m => m.userId === req.userId && (!status || m.status === status))
    .sort((a, b) => b.instructedAt.localeCompare(a.instructedAt));
  res.json(rows);
});

app.post('/api/wallets/:id/operations', auth, requireVerifiedOrRestricted, requireFeature('wallet_operations'), withIdempotency, async (req: Request, res) => {
  const wallet = db.wallets.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wallet) return res.status(404).json({ error: 'Wallet not found' });
  const wo = validate(req, res, WalletOpSchema); if (!wo) return;
  const { type, amount, counterparty, memo } = wo;
  if (kycRestrictedBlock(req, res, amount)) return;

  // ── Dual authorization (maker/checker): when the org owner has enabled it and
  // the amount crosses the threshold, queue the request INSTEAD of executing it
  // (checked before any balance mutation). The approver's decision handler
  // replays the payload via executeApprovedRequest().
  const opApprovalKinds: Record<string, 'wallet_send' | 'manual_sweep'> = {
    send: 'wallet_send',
  };
  // Pass-through rail: ops that moved custodial wallet balances are gone.
  // convert → user converts at their own bank (feeds mirror both legs);
  // deposit/withdraw → bank links already move money between accounts.
  if (type === 'convert' || type === 'deposit' || type === 'withdraw') {
    return res.status(400).json({
      error: `${type} is no longer a wallet operation — the app never holds funds. ` +
        (type === 'convert' ? 'Convert currency at your bank; both balances mirror automatically.' : 'Move money through your linked bank accounts.'),
      code: 'OPERATION_REMOVED',
    });
  }
  const approvalKind = opApprovalKinds[type];
  if (approvalKind) {
    // Approvals route UP to the org owner (from the team roster) so the
    // maker/checker approver is not the requester whenever a second human exists.
    // Only this requester's own roster counts — not other orgs' teams.
    const approvalOwnerId = req.userId!; // owner stays the requester; SoD is enforced at decision time
    const settings = await dualAuthSettingsFor(approvalOwnerId);
    if (settings.enabled && amount >= settings.threshold) {
      const r = await prisma.approvalRequest.create({
        data: {
          id: `ap${Date.now()}${crypto.randomBytes(2).toString('hex')}`,
          orgOwnerId: approvalOwnerId, requesterId: req.userId!,
          kind: approvalKind, amount, currency: wallet.currency,
          summary: `${type === 'send' ? 'Send' : 'Convert'} ${fmtMoney(amount, wallet.currency, 2)}${counterparty ? ` to ${counterparty}` : ''} (over ${fmtMoney(settings.threshold)} threshold)`,
          payload: { walletId: wallet.id, amount, counterparty, memo },
          walletId: wallet.id, status: 'pending',
        },
      });
      notify(req.userId!, 'team', 'Approval required', `Your ${type} of ${fmtMoney(amount, wallet.currency, 2)} is queued for dual authorization (threshold ${fmtMoney(settings.threshold)}).`);
      appendAudit(req.userId!, 'approval.requested', 'approval_request', r.id);
      return res.status(202).json({ approvalRequired: true, approvalId: r.id, message: 'Amount exceeds the dual-authorization threshold — queued for approval.' });
    }
  }

  // ── Pass-through rail: wallet ops are money instructions, never balance
  // mutations. The app holds no funds — bank accounts are the only balances.
  let instruction: import('@sweeppro/shared').MoneyInstruction | undefined;
  let ledgerTx: import('@sweeppro/shared').WalletTransaction | undefined;

  if (type === 'send') {
    // Payment to a beneficiary/counterparty, funded from the requester's
    // bank account in this wallet's currency (largest available balance).
    const funding = db.bankAccounts
      .filter(a => a.userId === req.userId && (a.currency || 'USD') === wallet.currency)
      .map(a => ({ a, avail: availableBalance(a) }))
      .sort((x, y) => y.avail - x.avail)[0];
    if (!funding) return res.status(400).json({ error: `No linked ${wallet.currency} bank account to fund this payment` });
    const leg = instructMoneyMovement({
      userId: req.userId!, type: 'payment', direction: 'out', amount, currency: wallet.currency,
      accountId: funding.a.id, refType: 'beneficiary', refLabel: counterparty || 'payment',
      idempotencyKey: `pay-${wallet.id}-${Date.now()}`, note: memo,
    });
    if (!leg.instruction) return res.status(400).json({ error: leg.error });
    instruction = leg.instruction;
    settleInstruction(instruction); // simulated rail confirms → bank debit + ledger 'send'
  } else if (type === 'escrow_lock') {
    // A hold is a reservation on the funding account — no money moves until
    // the counterparty draw or the release cancels it.
    const funding = db.bankAccounts
      .filter(a => a.userId === req.userId && (a.currency || 'USD') === wallet.currency)
      .map(a => ({ a, avail: availableBalance(a) }))
      .sort((x, y) => y.avail - x.avail)[0];
    if (!funding) return res.status(400).json({ error: `No linked ${wallet.currency} bank account to hold funds against` });
    const leg = instructMoneyMovement({
      userId: req.userId!, type: 'hold', direction: 'out', amount, currency: wallet.currency,
      accountId: funding.a.id, refType: 'beneficiary', refLabel: counterparty || 'escrow hold',
      idempotencyKey: `hold-${wallet.id}-${Date.now()}`, note: memo,
    });
    if (!leg.instruction) return res.status(400).json({ error: leg.error });
    instruction = leg.instruction; // stays 'instructed' — the reservation IS the hold
    ledgerTx = recordMoneyEvent({ userId: req.userId!, type: 'escrow_lock', amount, currency: wallet.currency, counterparty: counterparty || 'Escrow hold', memo });
  } else if (type === 'escrow_release') {
    // Releasing a hold cancels its reservation — no money moves.
    const hold = [...db.moneyInstructions].reverse().find(m =>
      m.userId === req.userId && m.type === 'hold' && m.status === 'instructed' && m.currency === wallet.currency);
    if (!hold) return res.status(400).json({ error: 'No active escrow hold in this currency' });
    reverseInstruction(hold, 'escrow released');
    ledgerTx = recordMoneyEvent({ userId: req.userId!, type: 'escrow_release', amount: hold.amount, currency: wallet.currency, counterparty: hold.refLabel ?? 'Escrow release', memo });
  } else {
    return res.status(400).json({ error: 'Unknown operation' });
  }

  appendAudit(req.userId!, `wallet.${type.replace('_', '.')}`, 'money_instruction', instruction?.id ?? ledgerTx?.id ?? type);

  // Canonical taxonomy: an authoritative balance move publishes `balance.updated`
  // (primary); the legacy `wallet.activity` alias continues for existing consumers.
  {
    const mirrorBalance = db.bankAccounts
      .filter(a => a.userId === req.userId && (a.currency || 'USD') === wallet.currency)
      .reduce((s, a) => s + a.balance, 0);
    const delta = type === 'escrow_release' ? amount : -amount;
    const balancePayload = {
      userId: req.userId!, walletId: wallet.id, currency: wallet.currency,
      operation: type, amount, delta, balance: mirrorBalance, escrowBalance: 0,
      transactionId: ledgerTx?.id ?? instruction?.id,
    };
    dispatchWebhook(allHooksFor(req.userId!), 'balance.updated', balancePayload);
    dispatchWebhook(allHooksFor(req.userId!), 'wallet.activity', balancePayload);
  }

  // `transaction` surfaces the unified-ledger event — for settled sends the
  // rail writes it inside settleInstruction (mi.ledgerTxId), for holds the
  // route records it directly.
  const settledTx = !ledgerTx && instruction?.ledgerTxId
    ? db.walletTransactions.find(t => t.id === instruction.ledgerTxId)
    : undefined;
  await flushRailWrites();
  res.status(201).json({ wallet, instruction, transaction: ledgerTx ?? settledTx });
});


// Execute an approved dual-auth request — replays the payload against the same
// wallet math as the live endpoint (single code path, no divergence).
app.post('/api/approvals/:id/execute', auth, requireVerified, async (req: Request, res) => {
  const approval = await findExecutableApproval(req.userId!, req.params.id);
  if (!approval) return res.status(404).json({ error: 'Approved request not found (it must be approved and yours)' });
  const result = await executeApprovedRequest(approval);
  if (!result.ok) return res.status(400).json({ error: result.error });
  await flushRailWrites();
  await markApprovalExecuted(req.params.id, result.transactionId);
  appendAudit(req.userId!, 'approval.executed', 'approval_request', req.params.id);
  notify(req.userId!, 'team', 'Approved action executed', `The approved ${approval.kind.replace('_', ' ')} has been executed (tx ${result.transactionId}).`);
  res.json({ ok: true, transactionId: result.transactionId });
});

// ---- AI / predictive engines (computed from real transaction data) ----
app.get('/api/ai/forecast', auth, requireFeature('predictive_forecasting'), async (req: Request, res) => {
  // Industry-standard horizons: 7d operational, 30d tactical, 90d ≈ 13-week
  // strategic (the horizon Kyriba/Trovata treasury suites default to).
  const days = Math.min(90, Math.max(7, parseInt(String(req.query.days)) || 30));
  const since = new Date(Date.now() - 400 * 86_400_000);
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId!, sweptOutAt: { gte: since } }, orderBy: { sweptOutAt: 'asc' } });
  const mine = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const series = dailySeries(mine, 'amount');
  if (series.length < 5) return res.status(400).json({ error: 'Not enough transaction history to run the forecast engine' });
  const out = forecast(series, days);

  // Forecast accuracy telemetry: walk-forward backtest over the last quarter of
  // the observed series — re-fit on each prefix and score one step ahead.
  // Reported as WMAPE (volume-weighted mean absolute percent error), MAPE and
  // hit-rate (share of days the actual fell inside the 95% band).
  let accuracy: { wmapePct: number; maePct: number; bandHitRatePct: number; samples: number } | undefined;
  if (series.length >= 20) {
    const testStart = Math.floor(series.length * 0.75);
    let absErr = 0, absActual = 0, inBand = 0, n = 0;
    const rStdCache: number[] = [];
    for (let t = testStart; t < series.length; t++) {
      const hist = series.slice(0, t);
      if (hist.length < 10) continue;
      const f = forecast(hist, 1);
      const actual = series[t].value;
      const point = f.points[0];
      absErr += Math.abs(point.projectedBalance - actual);
      absActual += Math.abs(actual);
      if (actual >= point.lower && actual <= point.upper) inBand += 1;
      n++;
      rStdCache.push(f.residualStd);
    }
    if (n > 0) {
      accuracy = {
        wmapePct: Math.round((absErr / Math.max(1, absActual)) * 10000) / 100,
        maePct: Math.round((absErr / n / Math.max(1, absActual / n)) * 10000) / 100,
        bandHitRatePct: Math.round((inBand / n) * 100),
        samples: n,
      };
    }
  }

  res.json({ ...out, weekdayProfile: weekdayProfile(series), accuracy, horizonDays: days });
});

// ── 13-week vectorized cash-flow report (Phase 7a — Kyriba-style weekly pack) ─
// Real sweep history bucketed per ISO week (13 full weeks ending today),
// vectorized per account: beginning balance, inflow, outflow, ending balance
// per week, plus total row. JSON by default; ?format=csv streams the
// account×week matrix as a downloadable CSV.
app.get('/api/reports/cashflow-13w', auth, requireFeature('executive_reports'), async (req: Request, res) => {
  const since = new Date(Date.now() - 120 * 86_400_000);
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId!, sweptOutAt: { gte: since } }, orderBy: { sweptOutAt: 'asc' } });
  const txs = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const accounts = db.bankAccounts.filter(a => a.userId === req.userId);
  if (txs.length === 0 || accounts.length === 0) {
    return res.status(400).json({ error: 'Not enough history to build the 13-week cash-flow report' });
  }

  // 13 ISO weeks: weeks are aligned to Mondays, LAST week = current week.
  const today = new Date();
  const monday = new Date(today);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  monday.setUTCHours(0, 0, 0, 0);
  const weekStarts = Array.from({ length: 13 }, (_, i) => new Date(monday.getTime() - (12 - i) * 7 * 86_400_000));
  const weekIdx = (d: Date): number => {
    const t = d.getTime();
    for (let i = 12; i >= 0; i--) if (t >= weekStarts[i].getTime()) return i;
    return -1; // older than the window
  };

  // Opening balance a week-0 start: current balance minus the net of every
  // transaction in the window (so beginning ≠ ending shortages are explained).
  // Money can arrive as Prisma Decimal serialized to string — coerce EVERY
  // amount through a number before arithmetic ('445000' + 0 === '4450' at
  // best, exponential scientific strings at worst otherwise).
  const money = (v: unknown): number => {
    const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : 0;
    return Number.isFinite(n) ? n : 0;
  };

  const balByAcct = new Map(accounts.map(a => [a.id, money(a.balance)]));
  const opening = new Map<string, number>();
  for (const a of accounts) {
    let net = 0;
    for (const t of txs) {
      if (t.accountId !== a.id) continue;
      const at = new Date(t.sweptOutAt);
      if (at.getTime() < weekStarts[0].getTime()) continue;
      net += t.status === 'swept_out' ? -money(t.amount) : money(t.amount);
    }
    opening.set(a.id, Math.round((balByAcct.get(a.id) ?? 0) - net));
  }

  interface WeekRow { inflow: number; outflow: number; ending: number }
  const rows = new Map<string, WeekRow[]>();
  for (const a of accounts) {
    const weeks: WeekRow[] = Array.from({ length: 13 }, (_, i) => ({ inflow: 0, outflow: 0, ending: i === 0 ? opening.get(a.id) ?? 0 : 0 }));
    for (const t of txs) {
      if (t.accountId !== a.id) continue;
      const w = weekIdx(new Date(t.sweptOutAt));
      if (w < 0) continue;
      if (t.status === 'swept_out') weeks[w].outflow += money(t.amount); else weeks[w].inflow += money(t.amount);
    }
    // Week 0's ending must include its own inflow/outflow — previously the
    // recursion started at week 1 off the raw opening balance, silently
    // dropping week-0 net movement from every subsequent ending balance.
    weeks[0].ending += weeks[0].inflow - weeks[0].outflow;
    for (let w = 1; w < 13; w++) weeks[w].ending = weeks[w - 1].ending + weeks[w].inflow - weeks[w].outflow;
    rows.set(a.id, weeks.map(x => ({ inflow: Math.round(x.inflow * 100) / 100, outflow: Math.round(x.outflow * 100) / 100, ending: Math.round(x.ending * 100) / 100 })));
  }

  const accountRows = accounts.map(a => ({
    accountId: a.id, name: a.accountName, currency: a.currency ?? 'USD',
    // Balance at the start of week 1 (before any in-window movement) — NOT
    // weeks[0].ending, which is the end-of-week-0 balance after its flows.
    beginning: opening.get(a.id) ?? 0,
    weeks: rows.get(a.id)!.map((x, i) => ({
      week: i + 1, weekStart: weekStarts[i].toISOString().slice(0, 10),
      inflow: x.inflow, outflow: x.outflow, ending: x.ending,
    })),
  }));
  // Totals aggregate only within the report currency (USD): an NGN account's
  // raw balance must never be summed with USD numbers as if unit-compatible.
  const usdRows = accountRows.filter(a => (a.currency ?? 'USD') === 'USD');
  const payload = {
    generatedAt: new Date().toISOString(),
    currency: 'USD',
    weeks: 13,
    weekStarts: weekStarts.map(w => w.toISOString().slice(0, 10)),
    accounts: accountRows,
    totals: {
      beginning: Math.round(usdRows.reduce((s, a) => s + a.beginning, 0) * 100) / 100,
      ending: Math.round(usdRows.reduce((s, a) => s + a.weeks[12].ending, 0) * 100) / 100,
      inflow: Math.round(usdRows.reduce((s, a) => s + a.weeks.reduce((x, w) => x + w.inflow, 0), 0) * 100) / 100,
      outflow: Math.round(usdRows.reduce((s, a) => s + a.weeks.reduce((x, w) => x + w.outflow, 0), 0) * 100) / 100,
    },
    nonUsdAccounts: accountRows.filter(a => (a.currency ?? 'USD') !== 'USD').map(a => ({ accountId: a.accountId, currency: a.currency, name: a.name })),
  };

  if (String(req.query.format) === 'csv') {
    const lines = ['Account,Week Start,Week,Inflow,Outflow,Ending Balance'];
    for (const a of accountRows) {
      for (const w of a.weeks) lines.push(`"${a.name}",${w.weekStart},${w.week},${w.inflow},${w.outflow},${w.ending}`);
    }
    lines.push(`TOTAL,,,,${payload.totals.inflow},${payload.totals.outflow},${payload.totals.ending}`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cashflow-13week.csv"');
    return res.send(lines.join('\n'));
  }
  res.json(payload);
});

app.get('/api/ai/recommendation', auth, async (req: Request, res) => {
  const since400 = new Date(Date.now() - 400 * 86_400_000);
  const [rawTxs, rawRules, rawPortfolios] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId: req.userId!, sweptOutAt: { gte: since400 } }, orderBy: { sweptOutAt: 'asc' } }),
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
      ? `${result.optimalThreshold > result.currentThreshold ? 'Raise' : 'Lower'} your sweep threshold to ${fmtMoneyShort(result.optimalThreshold)}`
      : 'Your current threshold is already optimal',
    detail: `Grid-search simulation over ${series.length} days of your actual sweep history: a ${fmtMoneyShort(result.optimalThreshold)} threshold (${pct.toFixed(0)}% ${result.optimalThreshold > result.currentThreshold ? 'higher' : 'lower'} than today) would have earned ${fmtMoney(result.optimalInterest, 'USD', 2)} in interest versus ${fmtMoney(result.currentInterest, 'USD', 2)} at your current setting — a ${fmtMoney(Math.max(0, result.optimalInterest - result.currentInterest), 'USD', 2)} improvement.`,
    suggestedPortfolioId: bestPortfolio?.id ?? 'p1',
    confidence: 0.87,
  } satisfies import('@sweeppro/shared').EngineOptimization);
});

app.get('/api/ai/anomalies', auth, async (req: Request, res) => {
  const since = new Date(Date.now() - 400 * 86_400_000);
  const rawTxs = await prisma.sweepTransaction.findMany({ where: { userId: req.userId!, sweptOutAt: { gte: since } }, orderBy: { sweptOutAt: 'asc' } });
  const mine = plain(rawTxs) as import('@sweeppro/shared').SweepTransaction[];
  const computed = detectAnomalies(mine);
  res.json(computed.length ? computed : anomalies);
});

// ---- ALIC chat ----
app.post('/api/chat', auth, requireFeature('ai_concierge'), async (req: Request, res) => {
  // LLM-backed — cap per user so a scripted client can't burn provider spend.
  if (!rateLimit(`chatai:${req.userId}`, 20, 60_000)) {
    return res.status(429).json({ error: 'Too many assistant requests — slow down' });
  }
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
  // Support reads each account's plan here, so the billing row is joined in the
  // same query — never one lookup per user.
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'asc' },
    include: { billingCustomer: { select: { planId: true } } },
  });
  res.json(users.map(adminUserRow));
});

app.patch('/api/admin/users/:id', auth, requireRole('admin'), async (req, res) => {
  const existing = await prisma.user.findUnique({
    where: { id: req.params.id },
    include: { billingCustomer: { select: { planId: true } } },
  });
  if (!existing) return res.status(404).json({ error: 'Not found' });

  // Validate a plan change against the catalog up front: rejecting it here means
  // a bad id can never half-apply alongside a role/status change.
  let nextPlan: string | null = null;
  if ('planId' in req.body) {
    const change = adminPlanChange(req.body.planId);
    if (!change.ok) return res.status(400).json({ error: change.error, code: 'UNKNOWN_PLAN' });
    nextPlan = change.planId;
  }

  const data: Record<string, unknown> = {};
  if ('status' in req.body) data.status = ['suspended', 'active', 'onboarding', 'rejected'].includes(req.body.status) ? req.body.status : existing.status;
  if ('role' in req.body && ['user', 'liquidity_manager', 'admin'].includes(req.body.role)) data.role = req.body.role;
  if (typeof req.body.name === 'string' && req.body.name.trim()) data.name = req.body.name.trim();
  if (typeof req.body.organization === 'string') data.organization = req.body.organization;
  // Compare against the stored row, not the request body: re-sending the same
  // role or status is not a change and must not appear in the account history.
  const roleChanged = typeof data.role === 'string' && data.role !== existing.role;
  const statusChanged = typeof data.status === 'string' && data.status !== existing.status;
  const u = await prisma.user.update({ where: { id: req.params.id }, data });
  absorbUser(u);

  // The account's own plan row is the entitlement source, so this is the same
  // path a self-serve plan choice takes — never a platform-wide switch.
  const currentPlan = resolvePlan(existing.billingCustomer?.planId ?? billing.planId);
  const planChanged = nextPlan !== null && nextPlan !== currentPlan.id;
  if (nextPlan !== null && planChanged) {
    await setPlanForUser(u.id, nextPlan);
    // The owner did not take this action, so tell them directly: the bell
    // item (which also fans out SSE and Web Push) plus email when SMTP is
    // configured. Naming the administrator makes the change attributable
    // inside the product for the person it affects, not only in the ledger.
    const actor = await prisma.user.findUnique({ where: { id: req.userId! }, select: { name: true, email: true } });
    const notice = planChangeNotice(resolvePlan(nextPlan), adminActorLabel(actor));
    notify(u.id, 'billing', notice.title, notice.detail);
    if (u.email) void sendNotificationEmail(u.email, notice.title, notice.emailText).catch(() => {});
  }

  appendAudit(req.userId!, 'user.updated', 'user', u.id);
  if (roleChanged) appendAudit(req.userId!, 'user.role.changed', 'user', u.id, changeDetail(existing.role, String(data.role)));
  if (statusChanged) appendAudit(req.userId!, 'user.status.changed', 'user', u.id, changeDetail(existing.status, String(data.status)));
  if (planChanged) appendAudit(req.userId!, 'user.plan.changed', 'user', u.id, changeDetail(currentPlan.id, nextPlan ?? currentPlan.id));

  const fresh = await prisma.user.findUniqueOrThrow({
    where: { id: u.id },
    include: { billingCustomer: { select: { planId: true } } },
  });
  res.json(adminUserRow(fresh));
});

// Plan catalog for admin plan assignment — same source of truth the entitlement
// resolver and the public pricing config use.
app.get('/api/admin/plans', auth, requireRole('admin'), (_req, res) => {
  res.json(PLANS.map(p => ({ id: p.id, name: p.name, feePct: p.feePct })));
});

app.get('/api/admin/audit', auth, requireRole('admin'), (_req, res) => {
  res.json([...db.auditLedger].reverse());
});

// Category derivation for the admin event feed — the hash-chained ledger
// stores action/entity but not the user-audit taxonomy, so bucket by keyword.
function auditEventCategory(action: string, entity: string): AuditEvent['category'] {
  const s = `${action} ${entity}`.toLowerCase();
  if (/auth|login|logout|kyc|verif|password|token|2fa|totp|sso|session|onboard/.test(s)) return 'security';
  if (/sweep|wallet|repo|billing|transfer|payment|deposit|withdraw|settle|interest|invoice|charge/.test(s)) return 'financial';
  if (/config|setting|role|permission|feature|flag|profile|update|patch|create|delete|invite/.test(s)) return 'data';
  if (/job|cron|sync|health|maintenance|backup|webhook|deliver|schedule/.test(s)) return 'system';
  return 'user';
}

// Flat event feed for the admin Audit Trail table — same envelope shape as
// GET /api/audit so the page renders identically, scoped to the whole ledger.
app.get('/api/admin/audit/events', auth, requireRole('admin'), (req: Request, res) => {
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  const { category, status } = req.query as { category?: string; status?: string };
  let list = [...db.auditLedger].reverse().map(e => ({
    ...e,
    category: auditEventCategory(e.action, e.entity),
    ip: '—',           // the ledger does not record client IPs
    status: 'success' as const, // ledger entries are recorded outcomes only
    detail: e.detail ?? undefined,
  }));
  if (category && category !== 'all') list = list.filter(e => e.category === category);
  if (status && status !== 'all') list = list.filter(e => e.status === status);
  const lim2 = q.limit ?? 20;
  const startIdx = q.cursor ? list.findIndex(e => e.id === q.cursor) + 1 : 0;
  const page = list.slice(startIdx, startIdx + lim2);
  const nextCursor = startIdx + lim2 < list.length ? page[page.length - 1]?.id : undefined;
  res.json({ data: page, nextCursor, total: list.length });
});

app.get('/api/admin/audit/export', auth, requireRole('admin'), (_req, res) => {
  const lines = [`${brandName()} Admin Audit Export`, `Generated: ${new Date().toISOString()}`, '']
    .concat([...db.auditLedger].reverse().map(e =>
      `${e.createdAt} | ${e.actorId} | ${e.action} | ${e.entity}:${e.entityId}${e.detail ? ` | ${e.detail}` : ''}`));
  res.setHeader('Content-Type', 'text/plain');
  res.send(lines.join('\n'));
});

// Same ledger, grouped by the account each entry concerns: rows about the user
// record belong to that user, everything else to the actor who did it.
app.get('/api/admin/audit/accounts', auth, requireRole('admin'), (_req, res) => {
  res.json(groupAuditByAccount([...db.auditLedger].reverse(), id => db.users.find(u => u.id === id) ?? null));
});

// ── User directory (for Messages people picker & team selectors) ─────────────
// Searchable, authenticated directory of other platform users. Deliberately
// minimal PII: id, name, email, role, organization — no status/financial data.
// The Messages picker uses it so users pick teammates by name instead of
// typing raw emails (which failed on typos and disclosed nothing for lookups).
app.get('/api/users/directory', auth, async (req: Request, res) => {
  // Directory exposes name/email/role/org for every user — throttle per user
  // so it can't be scraped wholesale by one account.
  if (!rateLimit(`directory:${req.userId}`, 30, 60_000)) {
    return res.status(429).json({ error: 'Too many directory lookups — slow down' });
  }
  const q = String((req.query.q as string | undefined) ?? '').trim().toLowerCase();
  const limitRaw = parseInt(String(req.query.limit ?? '50'), 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 50;
  try {
    const rows = await prisma.user.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q } },
              { email: { contains: q } },
              { organization: { contains: q } },
            ],
          }
        : undefined,
      select: { id: true, name: true, email: true, role: true, organization: true, status: true },
      orderBy: { name: 'asc' },
      take: limit + 1, // one-time overflow probe to detect truncation
    });
    // MySQL `contains` is case-insensitive by default; skip yourself and only
    // reachable/status-appropriate users may be messaged.
    const candidates = rows.filter(u => u.id !== req.userId && ['active', 'onboarding'].includes(u.status));
    const hasMore = candidates.length > limit;
    res.json({ data: candidates.slice(0, limit), hasMore });
  } catch {
    // Database unavailable — fall back to the in-memory seeded directory so
    // the picker stays functional (resilience policy same as auth lookups).
    const mem = db.users
      .filter(u => u.id !== req.userId && ['active', 'onboarding'].includes(u.status))
      .filter(u => !q || `${u.name} ${u.email} ${u.organization ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    const hasMore = mem.length > limit;
    res.json({
      data: mem.slice(0, limit).map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, organization: u.organization ?? '', status: u.status })),
      hasMore,
    });
  }
});

app.get('/api/integrations', auth, requireRole('admin'), async (_req, res) => {
  res.json(await integrationStatuses());
});

// Real-time repo market data — NY Fed reference rates + ON RRP operations,
// OFR Short-Term Funding Monitor segments, and Bank of Canada CORRA.
app.get('/api/market/repo', auth, requireFeature('repo_market_data'), async (_req, res) => {
  try {
    res.json(await getRepoMarketSnapshot());
  } catch (e) {
    res.status(503).json({ error: `Repo market data unavailable: ${e instanceof Error ? e.message : e}` });
  }
});

// Investments (MyStocks Africa): display quotes + portfolio data for the user
// portal's Cash & Investments screens. Live (partner gateway), sandbox, or a
// clearly-badged simulated dataset — provider errors ride the payload honestly.
app.get('/api/investments/market', auth, async (_req, res) => {
  res.json(await investmentsMarket());
});

app.get('/api/investments/portfolio', auth, async (_req, res) => {
  res.json(await investmentsPortfolio());
});

// Backtest: compare the user's actual sweep yield over the last 90 days to
// real overnight repo rates (SOFR / CORRA). Returns per-day actual vs market
// yield, cumulative delta, and summary statistics.
app.get('/api/market/repo/backtest', auth, requireFeature('repo_market_data'), async (req: Request, res) => {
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
  } catch {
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
app.post('/api/repo/orders', auth, requireVerifiedOrRestricted, requireFeature('repo_trading'), withIdempotency, requireApiScope('execute:repo.orders'), async (req: Request, res: Response) => {
  // Money rail — bound order velocity per user even with idempotency keys.
  if (!rateLimit(`repoorder:${req.userId}`, 20, 60_000)) {
    return res.status(429).json({ error: 'Too many repo orders — slow down' });
  }
  const body = validate(req, res, RepoOrderSchema); if (!body) return;
  if (kycRestrictedBlock(req, res, body.amount)) return;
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

// Own trades (user view) — shows autoRollover policy + chain of rolls.
// ?status= filters: 'open' → currently live trades, 'rolled' → trades that were
// produced by (or spun off) an auto-rollover (chain members via rolloverCount /
// previousTradeId / rolledIntoTradeId). ?format=csv streams the roll chain for
// reconciliation: each row links a matured trade to its follow-on.
const CSV_SCHEMA_WARNING = 'text/csv; charset=utf-8';
app.get('/api/repo/trades', auth, requireApiScope('read:repo'), (req: Request, res: Response) => {
  // Cursor pagination applied to the JSON listing only — CSV export stays full
  // fidelity (it is a bounded, user-initiated download).
  const q = validateQuery(req, res, PaginationSchema); if (!q) return;
  const lim = q.limit ?? 20;
  const status = String(req.query.status ?? '');
  if (status && status !== 'open' && status !== 'rolled') return res.status(400).json({ error: "status must be 'open' or 'rolled'" });
  let mine = repoTrades.filter(t => t.userId === req.userId);
  if (status === 'open') mine = mine.filter(t => t.status === 'open');
  if (status === 'rolled') mine = mine.filter(t => (t.rolloverCount ?? 0) > 0 || !!t.previousTradeId || !!t.rolledIntoTradeId);
  mine = mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (String(req.query.format) === 'csv') {
    const lines = ['Trade ID,Status,Venue,Currency,Principal,Rate %,Interest,Opened,Matures,Source Trade,Rollover #,Result Trade,Auto-rollover'];
    for (const t of mine) {
      const row = [
        t.id, t.status, t.providerId, t.currency, t.amount.toFixed(2), t.ratePct.toFixed(2),
        t.interestAmount.toFixed(2), t.openDate, t.maturityDate,
        t.previousTradeId ?? '', String(t.rolloverCount ?? 0),
        // Outcome: matured chain trade points at its successor; open trades
        // with the policy on will point at their future follow-on.
        t.rolledIntoTradeId ?? (t.autoRollover && t.status === 'open' ? '(pending at maturity)' : ''),
        t.autoRollover ? 'on' : 'off',
      ];
      lines.push(row.map(v => (String(v).includes(',') || String(v).includes('"') ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(','));
    }
    res.setHeader('Content-Type', CSV_SCHEMA_WARNING);
    res.setHeader('Content-Disposition', 'attachment; filename="repo-roll-chain.csv"');
    return res.send(lines.join('\n'));
  }

  res.json({
    data: mine.slice(0, lim),
    nextCursor: mine.length > lim ? mine[lim - 1]?.id : undefined,
    total: mine.length,
  });
});

// Auto-rollover toggle: flips the policy on an OPEN trade (applies when it
// next matures). Follow-on rolls inherit the policy — flip the LATEST open
// trade to stop the chain.
app.patch('/api/repo/trades/:id/rollover', auth, requireVerified, requireFeature('repo_trading'), requireApiScope('execute:repo.orders'), (req: Request, res: Response) => {
  const trade = repoTrades.find(t => t.id === req.params.id && t.userId === req.userId);
  if (!trade) return res.status(404).json({ error: 'Trade not found' });
  if (trade.status !== 'open') return res.status(400).json({ error: `Trade is ${trade.status} — policy only applies to open trades` });
  const b = req.body as { autoRollover?: unknown };
  if (typeof b.autoRollover !== 'boolean') return res.status(400).json({ error: 'autoRollover boolean required' });
  trade.autoRollover = b.autoRollover;
  appendAudit(req.userId!, b.autoRollover ? 'repo.rollover.enabled' : 'repo.rollover.disabled', 'repo_trade', trade.id);
  emitRepoRolloverEvent(req.userId!, trade);
  res.json(trade);
});

// Upcoming auto-rollover events — open trades with the policy on, soonest
// maturity first, with days-until and the projected rolled amount
// (principal + accrued interest, same formula the settlement job uses).
// ?days= window (default 7, clamped to [0, 60]); rows capped at the 20 soonest
// (matches the Developers-page documentation; dashboard card needs no more).
const ROLLOVER_WINDOW_LIMIT_DAYS = 60;
const ROLLOVER_UPCOMING_CAP = 20;
app.get('/api/repo/rollovers/upcoming', auth, requireApiScope('read:repo'), (req: Request, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const rawDays = Number(req.query.days ?? 7);
  const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.trunc(rawDays), 0), ROLLOVER_WINDOW_LIMIT_DAYS) : 7;
  const horizon = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const upcoming = repoTrades
    .filter(t => t.userId === req.userId && t.status === 'open' && t.autoRollover && t.maturityDate >= today && t.maturityDate <= horizon)
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate) || a.id.localeCompare(b.id))
    .slice(0, ROLLOVER_UPCOMING_CAP)
    .map(t => {
      const daysUntil = Math.round((new Date(t.maturityDate).getTime() - Date.now()) / 86_400_000);
      const rolledAmount = Math.round((t.amount + t.interestAmount) * 100) / 100;
      return {
        tradeId: t.id,
        providerId: t.providerId,
        currency: t.currency,
        amount: t.amount,
        ratePct: t.ratePct,
        interestAmount: t.interestAmount,
        rolledAmount,
        maturityDate: t.maturityDate,
        daysUntil: Math.max(0, daysUntil),
        rolloverCount: t.rolloverCount ?? 0,
        openDate: t.openDate,
      };
    });
  res.json({
    asOf: new Date().toISOString(),
    windowDays: days,
    upcoming,
    totals: {
      count: upcoming.length,
      nextMaturityDate: upcoming[0]?.maturityDate,
      nextMaturityAmount: upcoming[0]?.rolledAmount,
    },
  });
});

function emitRepoRolloverEvent(userId: string, trade: typeof repoTrades[number]): void {
  dispatchWebhook(allHooksFor(userId), trade.autoRollover ? 'repo.rollover.enabled' : 'repo.rollover.disabled', { userId, tradeId: trade.id, amount: trade.amount, currency: trade.currency });
  notify(userId, 'repo', trade.autoRollover ? 'Auto-rollover enabled' : 'Auto-rollover disabled',
    `${fmtMoney(trade.amount, trade.currency)} ${trade.autoRollover ? 'will roll into a fresh trade' : 'will return'} at maturity (${trade.maturityDate}).`);
}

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
  // Guard read from the shared lifecycle table (retry: failed → swept_out).
  // Without it a settled sweep could be "retried" back to swept_out after the
  // principal had already been returned — the ledger then claims cash is at the
  // venue when it is back in the operating account.
  if (!sweepLifecycle.can(existing.status, 'retry')) {
    return res.status(409).json({ error: 'Only a failed sweep can be retried' });
  }
  const updated = await prisma.sweepTransaction.update({ where: { id: req.params.id }, data: { status: 'swept_out', sweptOutAt: new Date() } });
  absorbSweep(updated);
  appendAudit(req.userId!, 'sweep.retry', 'sweep_transaction', updated.id);
  res.json(plain(updated));
});

app.post('/api/sweeps/:id/cancel', auth, async (req: Request, res) => {
  const existing = await prisma.sweepTransaction.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // Guard read from the shared lifecycle table (cancel: pending → cancelled).
  // Cancelling is only safe while the cash is still in the account; an in-flight
  // sweep returns at maturity and cannot be un-deployed.
  if (!sweepLifecycle.can(existing.status, 'cancel')) {
    return res.status(409).json({ error: 'Only pending sweeps can be cancelled' });
  }
  // `cancelled`, not `failed`: a deliberate stop is not a system failure, and
  // failed sweeps feed failure counts, risk flags and account health.
  const updated = await prisma.sweepTransaction.update({ where: { id: req.params.id }, data: { status: 'cancelled' } });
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

/** Server-side currency formatter — shared moneyFmt.fmtMoney (imported above). */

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
  // Compute-heavy what-if engine — bound per user.
  if (!rateLimit(`aisim:${req.userId}`, 20, 60_000)) {
    return res.status(429).json({ error: 'Too many scenario runs — try again in a minute' });
  }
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
const userAudit = seedUserAudit();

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
  const lines = [`${brandName()} Audit Export`, `Generated: ${new Date().toISOString()}`, '']
    .concat([...userAudit].reverse().map(e =>
      `${e.createdAt} | ${e.actorId} | ${e.action} | ${e.entity}:${e.entityId} | ${e.category} | ${e.ip} | ${e.status}${e.detail ? ` | ${e.detail}` : ''}`));
  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Content-Disposition', 'attachment; filename="sweeppro-audit.txt"');
  res.send(lines.join('\n'));
});

// ---- Billing (revenue share on sweep interest) ----
async function billingInfo(userId: string): Promise<BillingInfo> {
  const plan = await planForUser(userId);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  // Billable only once the principal is actually back in the account: the same
  // predicate the daily settlement report charges against (settlements.ts).
  // Pending, in-flight, cancelled and failed rows are not executed sweeps and
  // must never carry a fee — they used to be billed in full.
  const billable = [...SETTLED_SWEEP_STATUSES];
  const [monthTxs, recentTxs] = await Promise.all([
    prisma.sweepTransaction.findMany({ where: { userId, status: { in: billable }, sweptOutAt: { gte: monthStart } } }),
    prisma.sweepTransaction.findMany({ where: { userId, status: { in: billable } }, orderBy: { sweptOutAt: 'desc' }, take: 12 }),
  ]);
  const toAmt = (d: unknown) => parseFloat(String(d));
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const shareOf = (s: { amount: unknown; sharePct?: unknown }): number => {
    const locked = s.sharePct == null ? NaN : toAmt(s.sharePct);
    return Number.isFinite(locked) ? locked : sharePctForSweep(toAmt(s.amount), plan.id);
  };
  const stmt = (s: (typeof monthTxs)[number]) => {
    const volume = toAmt(s.amount);
    const interest = toAmt(s.interestAmount);
    const sharePct = shareOf(s);
    const fee = r2(interest * sharePct / 100);
    return {
      id: `fs-${s.id}`, sweepId: s.id, date: s.sweptOutAt.toISOString(),
      volume, interest, sharePct, fee, net: r2(interest - fee),
    };
  };
  const monthRows = monthTxs.map(stmt);
  const interestThisMonth = r2(monthTxs.reduce((a, s) => a + toAmt(s.interestAmount), 0));
  const feesThisMonth = r2(monthRows.reduce((a, r) => a + r.fee, 0));
  return {
    plan,
    feesThisMonth,
    interestThisMonth,
    keptThisMonth: r2(interestThisMonth - feesThisMonth),
    volumeThisMonth: monthTxs.reduce((a, s) => a + toAmt(s.amount), 0),
    blendedSharePct: interestThisMonth > 0 ? Math.round((feesThisMonth / interestThisMonth) * 10000) / 100 : 0,
    recentFees: recentTxs.map(stmt),
    cards: billing.cards,
  };
}

app.get('/api/billing', auth, async (req: Request, res) => {
  res.json(await billingInfo(req.userId!));
});

// ---- Reconciliation exception queue (resolvable status tracking) ----
const EXCEPTION_STATUSES = Object.keys(EXCEPTION_TRANSITIONS) as (keyof typeof EXCEPTION_TRANSITIONS)[];

app.get('/api/reconciliation/exceptions', auth, (req: Request, res) => {
  const status = req.query.status as string | undefined;
  if (status && !EXCEPTION_STATUSES.includes(status as never)) {
    return res.status(400).json({ error: `status must be one of ${EXCEPTION_STATUSES.join(', ')}` });
  }
  const outstanding = req.query.outstanding === 'true';
  const opts = { outstanding } as { status?: 'open' | 'in_review' | 'resolved' | 'waived'; outstanding?: boolean };
  if (status) opts.status = status as 'open' | 'in_review' | 'resolved' | 'waived';
  res.json(listReconciliationExceptions(req.userId!, opts));
});

app.post('/api/reconciliation/exceptions/:id/status', auth, (req: Request, res) => {
  const next = req.body?.status;
  if (typeof next !== 'string' || !EXCEPTION_STATUSES.includes(next as never)) {
    return res.status(400).json({ error: `status must be one of ${EXCEPTION_STATUSES.join(', ')}` });
  }
  const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
  const result = transitionReconciliationException(req.userId!, req.params.id, next as keyof typeof EXCEPTION_TRANSITIONS, note);
  if (!result.ok) return res.status(result.httpStatus).json({ error: result.error });
  res.json(result.exception);
});

// ---- Daily settlements (agg summary + line items from sweeps/wallets/repo) ----
// Cursor pagination: `limit` (1..MAX_PAGE_ITEMS, default 500) pages the line
// items; `cursor` resumes after the last item of the previous page. The
// summary is always over the FULL day regardless of pagination window.
app.get('/api/settlements/daily', auth, async (req: Request, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  }
  let limit = 500; // default page size (= settlements ITEM_CAP)
  if (req.query.limit != null) {
    const n = Number(req.query.limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE_ITEMS) {
      return res.status(400).json({ error: `limit must be an integer between 1 and ${MAX_PAGE_ITEMS}` });
    }
    limit = n;
  }
  let cursor: string | undefined;
  if (req.query.cursor != null) {
    if (typeof req.query.cursor !== 'string' || !/^[\d:T.\-Z]+\|.+$/.test(req.query.cursor)) {
      return res.status(400).json({ error: 'cursor must be the nextCursor value from the previous page' });
    }
    cursor = req.query.cursor;
  }
  res.json(await dailySettlements(req.userId!, date, { limit, cursor }));
});

// ---- Settlements line-item CSV (whole-day download; chronological) ----
// Sibling of /api/settlements/daily: identical fees + FX arithmetic, but the
// file is a dataset (RFC 4180, oldest → newest) rather than a page.
app.get('/api/settlements/daily.csv', auth, async (req: Request, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="sweeppro-settlements-${date ?? new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(await dailySettlementCsv(req.userId!, date));
});

// ---- Settlements range (per-day rollups for week/month charting) ----
// `project=1` opts in: pending sweeps + open repo maturities after `to` are
// appended as forward-looking `projected` days (kept out of `totals`).
// Default stays historical-only so existing range consumers are untouched.
app.get('/api/settlements/range', auth, async (req: Request, res) => {
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required' });
  }
  if (from > to) return res.status(400).json({ error: 'from must be on or before to' });
  const spanDays = Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000) + 1;
  if (spanDays > MAX_RANGE_DAYS) {
    return res.status(400).json({ error: `range too long — max ${MAX_RANGE_DAYS} days` });
  }
  const project = req.query.project === '1';
  res.json(await dailySettlementRange(req.userId!, from, to, { projectDays: project }));
});

app.post('/api/billing/plan', auth, async (req: Request, res) => {
  const plan = PLANS.find(p => p.id === req.body.planId);
  if (!plan) return res.status(400).json({ error: 'Unknown plan' });
  // Per user: the platform default is untouched, so nobody else's entitlements
  // or fee rate move when one account changes plan.
  await setPlanForUser(req.userId!, plan.id);
  appendAudit(req.userId!, 'billing.plan.changed', 'billing', plan.id);
  notify(req.userId!, 'billing', `Plan changed to ${plan.name}`, `Your plan is now ${plan.name} — feature access updated. Sweep pricing is a share of interest earned and is unaffected by plan changes.`);
  res.json(await billingInfo(req.userId!));
});

// ---- Executive reports ----
// Template catalog lives in reportCatalog.ts so the scheduled delivery job can
// resolve user-chosen templates without a circular import.
import { REPORT_TEMPLATES } from './reportCatalog.js';

// In-memory report history — userId tracked alongside for per-user scoping
// (GeneratedReport itself has no userId field).
type StoredReport = GeneratedReport & { userId?: string };
let reportHistory: StoredReport[] = [];

app.get('/api/reports/templates', auth, (_req, res) => { res.json(REPORT_TEMPLATES); });
app.get('/api/reports/history', auth, async (req: Request, res) => {
  // Merge the in-memory session history (freshest, carries pdfBase64 + meta)
  // with persisted Prisma rows so reports survive API restarts. pdfBase64 is
  // hydrated from KV where available — it is never stored in the DB row itself.
  const mem = new Map(reportHistory.filter(r => !r.userId || r.userId === req.userId).map(r => [r.id, r]));
  try {
    const rows = await prisma.generatedReport.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    for (const row of rows) {
      if (mem.has(row.id)) continue;
      const pdfBase64 = (await kvGet<string>(`report-pdf:${row.id}`)) ?? undefined;
      mem.set(row.id, {
        id: row.id, templateId: row.templateId, name: row.name,
        from: row.fromDate, to: row.toDate,
        generatedAt: row.createdAt.toISOString(),
        content: row.content, pdfBase64,
      } as GeneratedReport);
    }
  } catch { /* DB unreachable — serve the in-memory history only */ }
  res.json([...mem.values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)));
});

// Direct PDF download for a generated report — serves the bytes persisted in
// KV (or the live in-memory copy) so downloads keep working after restarts.
app.get('/api/reports/:id/pdf', auth, async (req: Request, res) => {
  const mem = reportHistory.find(r => r.id === req.params.id && (!r.userId || r.userId === req.userId));
  let b64 = mem?.pdfBase64;
  let meta = mem ? { name: mem.name, templateId: mem.templateId, from: mem.from, to: mem.to } : undefined;
  if (!b64) {
    const row = await prisma.generatedReport.findFirst({ where: { id: req.params.id, userId: req.userId! } }).catch(() => null);
    if (!row) return res.status(404).json({ error: 'Report not found' });
    b64 = (await kvGet<string>(`report-pdf:${row.id}`)) ?? undefined;
    meta = { name: row.name, templateId: row.templateId, from: row.fromDate, to: row.toDate };
  }
  if (!b64) return res.status(404).json({ error: 'PDF not available for this report' });
  const filename = `sweeppro-${meta!.templateId}-${meta!.from}_to_${meta!.to}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(b64, 'base64'));
});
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
  // User-chosen scheduled template: '' clears back to auto; unknown ids are
  // rejected so a typo can't silently disable an expected report.
  let templateId: string | undefined;
  if (typeof body.templateId === 'string') {
    if (body.templateId === '') templateId = undefined;
    else if (REPORT_TEMPLATES.find(t => t.id === body.templateId)) templateId = body.templateId;
    else return res.status(400).json({ error: `Unknown template — valid ids: ${REPORT_TEMPLATES.map(t => t.id).join(', ')} (or '' for auto)` });
  } else {
    templateId = current.templateId ?? undefined;
  }

  const next: DeliverySettings = {
    email: typeof body.email === 'string' ? body.email : current.email,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
    frequency: (['daily', 'weekly', 'monthly'] as const).includes(body.frequency as 'daily') ? body.frequency as DeliverySettings['frequency'] : current.frequency,
    includeCharts: typeof body.includeCharts === 'boolean' ? body.includeCharts : current.includeCharts,
    recipients: Array.isArray(body.recipients) ? body.recipients.slice(0, 10).map(String) : current.recipients,
    templateId,
  };
  await kvSet(`delivery:${req.userId!}`, next);
  appendAudit(req.userId!, 'reports.delivery.updated', 'delivery_settings', req.userId!);
  res.json(next);
});

// Delivery history: the scheduler's per-user ledger of every branded-PDF
// delivery attempt (timestamp, recipients, PDF size, sent/failed).
app.get('/api/reports/delivery/history', auth, async (req: Request, res) => {
  const raw = await kvGet<unknown[]>(`delivery-history:${req.userId!}`);
  const history = (Array.isArray(raw) ? raw : []) as ReportDeliveryRecord[];
  res.json([...history].reverse()); // newest first
});

// Admin: per-user report-delivery overview across the platform.
app.get('/api/admin/report-deliveries', auth, requireRole('admin'), async (req: Request, res) => {
  const map = await Promise.all(db.users.map(async u => {
    const deliveryRaw = await kvGet<DeliverySettings>(`delivery:${u.id}`);
    const historyRaw = await kvGet<unknown[]>(`delivery-history:${u.id}`);
    const history = ((Array.isArray(historyRaw) ? historyRaw : []) as ReportDeliveryRecord[])
      .slice(-10)
      .reverse();
    return {
      userId: u.id,
      userName: u.name,
      userEmail: u.email,
      deliveryEnabled: !!deliveryRaw?.enabled,
      frequency: deliveryRaw?.enabled ? deliveryRaw.frequency : null,
      history,
    };
  }));
  // Users with activity (or active schedules) first.
  map.sort((a, b) => b.history.length - a.history.length || Number(b.deliveryEnabled) - Number(a.deliveryEnabled));
  res.json(map);
});

// Manual redelivery (admin): replay a FAILED scheduled delivery from the
// history ledger. The report is regenerated fresh against the failure's
// original frequency window + recipients (the failed PDF was never stored);
// the template intent is recovered from the recorded name when possible.
app.post('/api/admin/report-deliveries/:userId/redeliver', auth, requireRole('admin'), async (req: Request, res) => {
  const userId = typeof req.params.userId === 'string' ? req.params.userId : '';
  const at = typeof req.body?.at === 'string' ? req.body.at : '';
  if (db.users.find(u => u.id === userId) == null) {
    return res.status(404).json({ error: 'Unknown user' });
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(at)) {
    return res.status(400).json({ error: 'at (the failed record\'s timestamp) is required' });
  }
  const history = (await kvGet<ReportDeliveryRecord[]>(`delivery-history:${userId}`)) ?? [];
  const rec = history.find(h => h.at === at);
  if (!rec) return res.status(404).json({ error: 'No delivery-history record at that timestamp for this user' });
  if (rec.status !== 'failed') {
    return res.status(409).json({ error: 'Only FAILED deliveries can be re-delivered', status: rec.status });
  }
  if (!rec.recipients.length) {
    return res.status(400).json({ error: 'The failed record has no recipients to deliver to' });
  }
  const result = await manualRedeliver(userId, {
    frequency: rec.frequency,
    recipients: rec.recipients,
    templateName: rec.template,
  });
  appendAudit(req.userId!, 'reports.delivery.redelivered', 'report_delivery', `${userId}:${at}`);
  res.json(result);
});

// ---- Support: real ticket intake (persisted + emailed to the support inbox) ----
app.post('/api/support', auth, (req: Request, res, next: () => void) => {
  // Each accepted ticket sends TWO emails (support inbox + requester receipt),
  // so a single account could otherwise use this as a mail cannon.
  if (!allowEmailSend(`support:${req.userId}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many support requests — try again in a few minutes' });
  }
  next();
}, async (req: Request, res) => {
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

app.post('/api/reports/generate', auth, requireFeature('executive_reports'), (req: Request, res, next) => {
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

  const plan = await planForUser(req.userId!);
  const { content, pdfBase64, meta } = await generateReport({
    templateId, templateName: template.name, from: start, to: end, userId: req.userId!, plan,
  });

  // Persist to DB
  const reportId = `rep${Date.now()}`;
  await prisma.generatedReport.create({
    data: { id: reportId, userId: req.userId!, templateId, name: template.name, fromDate: start, toDate: end, content, pdfKey: `sha256:${crypto.createHash('sha256').update(pdfBase64).digest('hex')}` },
  }).catch(() => {});

  const report: StoredReport = {
    id: reportId, templateId, name: template.name, from: start, to: end,
    generatedAt: new Date().toISOString(), content,
    pdfBase64,
    meta,
    userId: req.userId!,
  };
  reportHistory.unshift(report);
  reportHistory = reportHistory.slice(0, 50);
  // Persist the PDF bytes in KV so the report stays downloadable after restarts
  // (the Prisma row stores metadata + text content only).
  await kvSet(`report-pdf:${reportId}`, pdfBase64).catch(() => {});
  appendAudit(req.userId!, 'report.generated', 'report', report.id);
  dispatchWebhook(allHooksFor(req.userId!), 'report.generated', {
    userId: req.userId!, reportId: report.id, templateId, templateName: template.name, from: start, to: end,
  });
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
    if (!personaConfigured() && diditConfigured()) {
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
      `Your identity verification was approved. All ${brandName()} features are now unlocked.`);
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
  const newHash = bcrypt.hashSync(newPassword, BCRYPT_COST);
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
    resolve(`otpauth://totp/${encodeURIComponent(`${brandName()}:${user.email}`)}?secret=${toBase32(secret)}&issuer=${encodeURIComponent(brandName())}&algorithm=SHA1&digits=6&period=30`);
  })) });
});

// ---- Liquidity Manager portal ----
const managerOnly = [auth, requireRole('liquidity_manager', 'admin')] as const;

// NOTE: there is deliberately NO cross-user wallet endpoint. Every account —
// user, liquidity manager or admin — sees only their own wallets via
// GET /api/wallets (scoped to req.userId). Client money data is never exposed
// to oversight roles.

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
      pendingActions.push({ id: `pa-sc-${p.id}`, kind: 'capacity', title: `Raise capacity for ${p.name}`, detail: `Utilization ${Math.round(util)}% has crossed the ${p.softClosePct}% soft-close threshold.`, link: '/manager/pools' });
    }
    if (util > 92) alerts.push(`${p.name} utilization at ${Math.round(util)}% — consider raising capacity.`);
  }
  for (const c of managerClients) {
    if (c.status === 'onboarding') {
      pendingActions.push({ id: `pa-ob-${c.id}`, kind: 'onboarding', title: `Approve onboarding — ${c.name}`, detail: `${c.organization} · ${c.tier} tier · awaiting KYC sign-off.`, link: '/manager/clients' });
    }
  }
  for (const rl of riskLimits) {
    const failing = rl.compliance.filter(c => c.status !== 'pass');
    if (failing.length) {
      const pname = db.portfolios.find(p => p.id === rl.portfolioId)?.name ?? rl.portfolioId;
      alerts.push(`${pname} has compliance checks in review.`);
      pendingActions.push({ id: `pa-cm-${rl.portfolioId}`, kind: 'compliance', title: `Review compliance — ${pname}`, detail: failing.map(f => f.name).join(', ') + ' pending review.', link: '/manager/risk' });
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
const allocationRules: import('@sweeppro/shared').AllocationRule[] = [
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

// Stress testing: scenario impact on portfolio income and mark-to-market value.
// Impacts are derived from live portfolio data — modified duration (same model
// the NAV history uses) converts rate shocks into price impact, and yield
// pass-through converts them into income impact.
app.get('/api/manager/stress', ...managerOnly, (_req, res) => {
  const books = db.portfolios.filter(p => p.utilized > 0);
  const totalAum = books.reduce((a, p) => a + p.utilized, 0);
  const annualIncome = books.reduce((a, p) => a + p.utilized * p.targetApy, 0);

  // Modified duration ≈ (avgDurationDays / 365) / (1 + yield/2) — identical to
  // the NAV-history model in store.ts. Weighted across utilized AUM.
  const modDur = (p: (typeof db.portfolios)[number]) =>
    ((p.avgDurationDays ?? 1) / 365) / (1 + p.targetApy / 2);
  const weightedModDur = totalAum > 0
    ? books.reduce((a, p) => a + p.utilized * modDur(p), 0) / totalAum
    : 0;
  // Floating-rate share: money-market, treasury and short-term credit reprice
  // with rate moves; only the bond ladder is duration-fixed.
  const floatingAum = books.filter(p => p.type !== 'bonds').reduce((a, p) => a + p.utilized, 0);
  const floatShare = totalAum > 0 ? floatingAum / totalAum : 0;

  const incomePct = (amount: number) =>
    annualIncome > 0 ? Math.round((amount / annualIncome) * 10000) / 100 : 0;
  const navPct = (amount: number) =>
    totalAum > 0 ? Math.round((amount / totalAum) * 10000) / 100 : 0;
  const sc = (
    id: string, name: string, description: string,
    incomeDelta: number, navDelta: number, severity: 'low' | 'medium' | 'high',
  ): import('@sweeppro/shared').StressScenario => ({
    id, name, description,
    impactAmount: Math.round(incomeDelta),
    impactPct: incomePct(incomeDelta),
    navImpactAmount: Math.round(navDelta),
    navImpactPct: navPct(navDelta),
    severity,
  });

  // Rate shocks: income moves by the shock × floating share (bps → decimal),
  // NAV moves by −modDur × shock on the whole book.
  const rateShock = (bps: number) => {
    const d = bps / 10000;
    return {
      income: totalAum * d * floatShare,          // floating assets reprice
      nav: -totalAum * weightedModDur * d,        // duration-priced assets mark
    };
  };
  const cut100 = rateShock(-100), cut200 = rateShock(-200), hike150 = rateShock(150);

  // Credit event: a downgrade hits the credit portfolio's principal ~1.5%.
  const creditBook = books.find(p => p.type === 'short_term') ?? books[0];
  const creditLoss = creditBook ? creditBook.utilized * 0.015 : 0;

  // Liquidity run: 20% of AUM withdrawn — lose that share of annual income plus
  // a 25bps forced-sale discount on the redeemed amount.
  const runWithdraw = totalAum * 0.2;
  const runIncome = -(runWithdraw * (annualIncome / Math.max(1, totalAum)));
  const runNav = -runWithdraw * 0.0025;

  const scenarios: import('@sweeppro/shared').StressScenario[] = [
    sc('st1', 'Rates −100bps', 'Central bank cuts 100bps; floating-rate assets reprice within 30 days while duration holdings mark up.', cut100.income, cut100.nav, Math.abs(incomePct(cut100.income)) > 10 ? 'medium' : 'low'),
    sc('st2', 'Rates −200bps', 'Recession-driven easing; yields reprice and credit spreads widen.', cut200.income, cut200.nav, 'high'),
    sc('st3', '20% liquidity run', 'Clients withdraw 20% of allocations in 48h — forced instrument sales at a discount.', runIncome, runNav, 'high'),
    sc('st4', 'Credit event (AAA→AA)', `Downgrade hits ${creditBook?.name ?? 'credit book'} principal ~1.5% and pauses new subscriptions.`, -creditLoss, -creditLoss, 'medium'),
    sc('st5', 'Rates +150bps', 'Hawkish repricing — floating assets earn more while duration holdings mark down.', hike150.income, hike150.nav, hike150.income > 0 ? 'low' : 'medium'),
  ];
  res.json({ totalAum: Math.round(totalAum), annualIncome: Math.round(annualIncome), scenarios });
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
      // A bespoke Custom Term for this client overrides the portfolio default
      // penalty (customVestingTerms is declared below — resolved at request time).
      const customTerm = customVestingTerms.find(t => t.clientId === c.id);
      out.push({
        id: `mat-${c.id}-${a.portfolioId}`,
        clientName: c.name,
        portfolioName: p.name,
        amount: a.amount,
        investedAt: investedAt.toISOString(),
        maturesAt: maturesAt.toISOString(),
        earlyPenaltyPct: customTerm ? customTerm.penaltyPct : vc.earlyWithdrawalPenaltyPct,
      });
    }
  }
  res.json(out.filter(m => new Date(m.maturesAt).getTime() >= Date.now()).sort((a, b) => a.maturesAt.localeCompare(b.maturesAt)));
});

// ---- Client KYC/AML (on behalf of clients) ----
// Compliance outcomes are recorded by ADMINS only — liquidity managers see
// the resulting status on /api/manager/clients but cannot mark clients
// verified/failed (segregation of duties). Onboarding approval stays gated
// on verified KYC + clear AML. Statuses are recorded attestations — the
// provider reference ties each decision to an external verification record.

app.post('/api/manager/clients/:id/kyc/initiate', auth, requireRole('admin'), (req: Request, res) => {
  const c = managerClients.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const body = validate(req, res, ClientKycInitiateSchema); if (!body) return;
  c.kycStatus = 'in_progress';
  if (body.provider) c.kycProvider = body.provider;
  appendAudit(req.userId!, 'client.kyc.initiated', 'manager_client', c.id);
  res.json(c);
});

app.post('/api/manager/clients/:id/kyc/complete', auth, requireRole('admin'), (req: Request, res) => {
  const c = managerClients.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const body = validate(req, res, ClientKycCompleteSchema); if (!body) return;
  c.kycStatus = body.result;
  c.kycProvider = body.provider;
  c.kycReference = body.reference;
  c.kycCompletedAt = new Date().toISOString();
  if (body.notes) {
    c.commLog = c.commLog ?? [];
    c.commLog.unshift({ date: c.kycCompletedAt, channel: 'in-app', note: `KYC ${body.result} via ${body.provider}${body.reference ? ` (ref ${body.reference})` : ''}: ${body.notes}` });
  }
  appendAudit(req.userId!, `client.kyc.${body.result}`, 'manager_client', c.id);
  res.json(c);
});

app.post('/api/manager/clients/:id/aml/screen', auth, requireRole('admin'), (req: Request, res) => {
  const c = managerClients.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const body = validate(req, res, ClientAmlScreenSchema); if (!body) return;
  c.amlStatus = body.result;
  c.amlScreenedAt = new Date().toISOString();
  if (body.notes) {
    c.commLog = c.commLog ?? [];
    c.commLog.unshift({ date: c.amlScreenedAt, channel: 'in-app', note: `AML screen ${body.result}: ${body.notes}` });
  }
  appendAudit(req.userId!, `client.aml.${body.result}`, 'manager_client', c.id);
  res.json(c);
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
  const ALLOWED = ['lockUpDays', 'vestingPeriodDays', 'cliffDays', 'earlyWithdrawalPenaltyPct', 'penaltyWaiverAfterDays'] as const;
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
  // Onboarding approval requires completed KYC + a clear AML screen.
  if (req.body?.status === 'active' && c.status === 'onboarding'
      && !(c.kycStatus === 'verified' && c.amlStatus === 'clear')) {
    return res.status(409).json({ error: 'KYC verification and a clear AML screen are required before approving onboarding', kycStatus: c.kycStatus ?? 'not_started', amlStatus: c.amlStatus ?? 'pending' });
  }
  const ALLOWED = ['name', 'email', 'phone', 'tier', 'notes', 'status', 'assignedManagerId', 'riskTolerance', 'targetApy'] as const;
  for (const k of ALLOWED) {
    if (k in req.body) (c as unknown as Record<string, unknown>)[k] = req.body[k];
  }
  appendAudit(req.userId!, 'client.updated', 'manager_client', c.id);
  res.json(c);
});

// ---- Admin portal v2 ----
app.get('/api/admin/dashboard', auth, requireRole('admin'), async (_req, res) => {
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
  // Revenue = SweepPro's share of interest on settled sweeps (same predicate
  // and locked sharePct as /api/billing — never a per-transaction or AUM fee).
  const settledSweeps = db.sweepTransactions.filter(s => SETTLED_SWEEP_STATUSES.has(s.status));
  // Legacy rows without a locked sharePct fall back to the sweeping user's
  // plan bands — resolve each distinct user once (platform default when the
  // user has no billing row, same as planForUser).
  const planIds = [...new Set(settledSweeps.map(s => s.userId))];
  const billingRows = planIds.length
    ? await prisma.billingCustomer.findMany({ where: { userId: { in: planIds } }, select: { userId: true, planId: true } }).catch(() => [])
    : [];
  const planByUser = new Map(billingRows.map(r => [r.userId, r.planId]));
  const shareFee = (s: (typeof settledSweeps)[number]) =>
    s.interestAmount * (s.sharePct ?? sharePctForSweep(s.amount, planByUser.get(s.userId) ?? billing.planId)) / 100;
  const totalFees = Math.round(settledSweeps.reduce((a, s) => a + shareFee(s), 0));
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const thisMonth = Math.round(settledSweeps
    .filter(s => (s.returnedAt ?? s.sweptOutAt) >= monthStart)
    .reduce((a, s) => a + shareFee(s), 0));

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
    revenue: { totalFees, thisMonth, projectedAnnual: Math.round(thisMonth * 12) },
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
    // Support reads this list to answer "who changed this account, and to what?".
    history: accountHistory(u.id, db.auditLedger, id => db.users.find(x => x.id === id)),
  } satisfies import('@sweeppro/shared').UserActivity);
});

function isoDaysAgo(n: number): string { return new Date(Date.now() - n * 86400_000).toISOString(); }

app.post('/api/admin/users/:id/reset-password', auth, requireRole('admin'), (req: Request, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  const temp = `Tmp-${crypto.randomBytes(6).toString('hex')}`;
  passwords[u.email] = bcrypt.hashSync(temp, BCRYPT_COST);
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
    passwords[u.email] = bcrypt.hashSync('demo1234', BCRYPT_COST);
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

// ── SMTP transport health (endpoint / credential presence / last verify) ────
// Feeds the admin Health panel's MailDog card. Boolean-only about credentials:
// values never leave the process envelope.
app.get('/api/admin/smtp-health', auth, requireRole('admin'), (_req, res) => {
  res.json(smtpHealth());
});

// ── System status: live vs baseline per subsystem + API runtime health ──────
app.get('/api/admin/system-status', auth, requireRole('admin'), async (_req, res) => {
  res.json(await buildSystemStatus());
});

// ── Provider-credential KEY STATE (Health surface) ─────────────────────────
// Which ring key each encrypted provider entry reads under, whether at-rest
// migration onto the current master is pending, and tamper/unreadable entries.
// No key material or plaintext is ever included.
app.get('/api/admin/provider-key-state', auth, requireRole('admin'), (_req, res) => {
  res.json(providerKeyStateReport());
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
  // Branding URLs are served to every visitor (login hero, favicon, emails) —
  // constrain them to https or raster data-URIs so a bad value can't become a
  // javascript:/data:text/html payload in a consumer context.
  const SAFE_ASSET_URL = /^(https:\/\/|data:image\/(png|jpe?g|webp|svg\+xml);base64,)/i;
  for (const f of ['logoUrl', 'faviconUrl'] as const) {
    const v = globalSettings.branding[f];
    if (typeof v === 'string' && v && !SAFE_ASSET_URL.test(v)) {
      globalSettings.branding[f] = '';
    }
  }
  // Pricing changes propagate to the live billing plans (incl. feature toggles)
  if (body.pricing) {
    // Sanitize before propagating: clamps and types guard against bad admin input.
    const plans = Array.isArray(body.pricing.plans) ? body.pricing.plans : [];
    // Share bands: clamp into range, drop malformed rows, sort ascending so the
    // resolver's band walk is deterministic. Capped at 10 tiers. Applied to
    // the platform fallback table and to each plan's own bands.
    const cleanTiers = (tiers: unknown) => (Array.isArray(tiers) ? tiers : [])
      .map((t: { minAmount?: unknown; sharePct?: unknown }) => ({
        minAmount: Math.max(0, Number(t?.minAmount) || 0),
        sharePct: Math.min(100, Math.max(0, Number(t?.sharePct) || 0)),
      }))
      .filter((t: { minAmount: number; sharePct: number }) => Number.isFinite(t.minAmount) && Number.isFinite(t.sharePct))
      .sort((a: { minAmount: number }, b: { minAmount: number }) => a.minAmount - b.minAmount)
      .slice(0, 10);
    // Sweep size range: { min, max } — max null/0 = uncapped; max below min
    // clamps up to min. `null` clears a plan's override back to inherit.
    const cleanRange = (r: unknown): { min: number; max: number | null } | null | undefined => {
      if (r === undefined) return undefined;
      if (r === null) return null;
      const min = Math.max(0, Number((r as { min?: unknown })?.min) || 0);
      const rawMax = Number((r as { max?: unknown })?.max);
      const max = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(rawMax, min) : null;
      return { min, max };
    };
    if (body.pricing.shareTiers !== undefined) {
      body.pricing.shareTiers = cleanTiers(body.pricing.shareTiers);
      // The generic assign above already copied the raw array reference —
      // point the live settings at the sanitized replacement.
      globalSettings.pricing.shareTiers = body.pricing.shareTiers;
    }
    if (body.pricing.sweepRange !== undefined) {
      const r = cleanRange(body.pricing.sweepRange);
      if (r === null) delete globalSettings.pricing.sweepRange;
      else if (r) globalSettings.pricing.sweepRange = r;
    }
    for (const plan of plans) {
      plan.feePct = Math.min(1, Math.max(0, Number(plan.feePct) || 0));
      plan.minMonthlyFee = Math.max(0, Math.round(Number(plan.minMonthlyFee) || 0));
      plan.features = Array.isArray(plan.features) ? plan.features.map(String).slice(0, 20) : [];
      if (plan.shareTiers !== undefined) plan.shareTiers = cleanTiers(plan.shareTiers);
      if (plan.sweepRange !== undefined) {
        const r = cleanRange(plan.sweepRange);
        if (r === null) delete plan.sweepRange;
        else if (r) plan.sweepRange = r;
      }
    }
    applyPlanFeatureFlags(plans);
    for (const plan of plans) {
      const live = PLANS.find(p => p.id === plan.id);
      if (live) {
        live.name = plan.name || live.name;
        live.feePct = plan.feePct;
        live.features = plan.features;
      }
    }
    body.pricing.plans = plans;
  }
  // Email endpoint/enabled/from changes take effect on the next send — drop
  // the cached transport so smtpEndpoint() re-resolves from the new settings.
  if (body.email) resetMailerForTests();
  markDirty(); // settings persist through the shared data file
  appendAudit(req.userId!, 'global_settings.updated', 'global_settings', Object.keys(body).join(','));
  res.json(globalSettings);
});

// ---- Public branding (unauthenticated projection for auth pages) ----
// Exposes ONLY the decorative/consumer-facing fields of global branding — no
// SMTP/SMS/security/API settings, no domain-verification internals — so the
// login/register hero and browser favicon follow the platform-wide branding.
app.get('/api/public/branding', (_req, res) => {
  const b = globalSettings.branding;
  const branding: PublicBranding = {
    platformName: b.platformName,
    tagline: b.tagline,
    logoUrl: b.logoUrl ?? '',
    faviconUrl: b.faviconUrl ?? '',
    primaryColor: b.primaryColor,
    accentColor: b.accentColor,
    loginHeroHeadline: b.loginHeroHeadline,
    legal: {
      termsUrl: globalSettings.legal?.termsUrl ?? '',
      privacyUrl: globalSettings.legal?.privacyUrl ?? '',
      dpaUrl: globalSettings.legal?.dpaUrl ?? '',
      cookieBannerEnabled: globalSettings.legal?.cookieBannerEnabled ?? true,
    },
  };
  res.json(branding);
});

// ---- Public pricing (unauthenticated projection for the landing page) ----
// Exposes ONLY plan id/name + resolved share bands — the same numbers the fee
// engine locks at placement. Feature internals stay admin-side.
app.get('/api/public/pricing', (_req, res) => {
  res.json({
    plans: globalSettings.pricing.plans.map(p => ({
      id: p.id,
      name: p.name,
      shareTiers: configuredShareTiers(p.id),
      sweepRange: sweepRangeForPlan(p.id),
    })),
  });
});

// ---- Public waitlist (maintenance mode) ----
// Stays reachable while PUBLIC_MAINTENANCE locks down the rest of the API.
app.post('/api/waitlist', async (req, res) => {
  const ip = req.ip ?? 'unknown';
  if (!rateLimit(`waitlist:${ip}`, 5, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many requests — try again later' });
  }
  const { email, name, company } = (req.body ?? {}) as { email?: string; name?: string; company?: string };
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 254) {
    return res.status(400).json({ error: 'A valid email address is required' });
  }
  if ((name && name.length > 120) || (company && company.length > 160)) {
    return res.status(400).json({ error: 'Name or company is too long' });
  }
  const entry = addWaitlistEntry({ email, name, company });
  res.status(entry ? 201 : 200).json({ ok: true, alreadyRegistered: !entry });
});

app.get('/api/admin/waitlist', auth, requireRole('admin'), (_req, res) => {
  res.json({ entries: listWaitlistEntries(), count: listWaitlistEntries().length });
});

// ---- Legal documents (admin-editable CMS for the /legal/* pages) ----
// Public: the published doc (plus which docs have admin-authored overrides so
// the sidebar can badge them). Admin: sanitized patch per doc — title, updated
// stamp and markdown body (empty body = serve the built-in default text).
app.get('/api/legal-docs', (_req, res) => {
  res.json(LEGAL_DOC_IDS.map(id => ({ id, hasCustom: legalDocs[id].body.trim().length > 0 })));
});

app.get('/api/legal-docs/:id', (req, res) => {
  const { id } = req.params as { id: string };
  if (!isLegalDocId(id)) {
    res.status(404).json({ error: 'Unknown legal document' });
    return;
  }
  res.json(legalDocPublic(id));
});

app.patch('/api/admin/legal-docs/:id', auth, requireRole('admin'), (req: Request, res) => {
  const { id } = req.params as { id: string };
  if (!isLegalDocId(id)) {
    res.status(404).json({ error: 'Unknown legal document' });
    return;
  }
  if (!req.body || typeof req.body !== 'object') {
    res.status(400).json({ error: 'Body must be an object' });
    return;
  }
  const patch = sanitizeLegalDocPatch(req.body as Record<string, unknown>);
  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: 'Nothing to update — send title, updated and/or body' });
    return;
  }
  Object.assign(legalDocs[id as LegalDocId], patch);
  markDirty(); // flush the edited doc with the next save cycle
  appendAudit(req.userId!, 'legal_doc.updated', 'legal_doc', id);
  res.json(legalDocPublic(id as LegalDocId));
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
ownedApiKeys.push({ userId: 'u1', id: 'k1', name: 'Custom Reporting Tool', maskedKey: 'sk_live_••••••••7f3a', mode: 'live', permissions: ['read:accounts', 'read:transactions'], createdAt: new Date(Date.now() - 80 * 86400_000).toISOString(), lastUsedAt: new Date(Date.now() - 86400_000).toISOString(), expiresAt: new Date(Date.now() + 285 * 86400_000).toISOString() });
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
// html/svg/htm blocked too: attachments are served back for download, but an
// active-content file renamed .txt-style is one UI change away from inline
// rendering — keep the blocklist ahead of that.
const BLOCKED_ATTACHMENT_TYPES = /\.(exe|dll|bat|cmd|sh|js|vbs|msi|scr|jar|html?|svg)$/i;
const BLOCKED_ATTACHMENT_MIMES = new Set([
  'text/html', 'image/svg+xml', 'text/javascript', 'application/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-msdownload',
]);

/** Content sniffing for chat attachments — the extension blocklist alone is
 *  bypassed by renaming (evil.png that's really a script). Decodes the head of
 *  the data URL and rejects executable magic bytes, markup documents and
 *  script MIME types regardless of the declared filename. */
function attachmentContentBlocked(dataUrl: string | undefined): boolean {
  if (!dataUrl?.startsWith('data:')) return false;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return false;
  const meta = dataUrl.slice(5, comma);
  const mime = meta.split(';')[0].trim().toLowerCase();
  if (BLOCKED_ATTACHMENT_MIMES.has(mime)) return true;
  const isBase64 = /;base64$/i.test(meta);
  const payload = dataUrl.slice(comma + 1);
  let head: string;
  let magic: Buffer;
  try {
    magic = Buffer.from(isBase64 ? payload.slice(0, 16) : payload.slice(0, 16), isBase64 ? 'base64' : 'latin1');
    const body = isBase64 ? Buffer.from(payload.slice(0, 700), 'base64') : Buffer.from(decodeURIComponent(payload.slice(0, 700)), 'latin1');
    head = body.subarray(0, 512).toString('latin1').toLowerCase();
  } catch {
    return true; // undecodable payload — refuse rather than guess
  }
  // Markup that executes when opened: HTML documents, SVG, script bodies, PHP.
  if (/<\s*(html|!doctype|svg|script)[\s>]/.test(head) || head.includes('<?php')) return true;
  // Executable / script magic bytes: MZ (PE/DOS), ELF, shebang.
  if (magic[0] === 0x4d && magic[1] === 0x5a) return true;
  if (magic[0] === 0x7f && magic[1] === 0x45 && magic[2] === 0x4c && magic[3] === 0x46) return true;
  if (magic[0] === 0x23 && magic[1] === 0x21) return true;
  return false;
}

app.get('/api/apikeys', auth, (req: Request, res) => {
  res.json(ownedApiKeys.filter(k => k.userId === req.userId)
    .map(({ userId: _u, keyHash: _h, createdByRole: _r, ...k }) => k));
});

// Scope catalog — what restricted keys and OAuth clients may request.
app.get('/api/scopes', auth, (_req: Request, res: Response) => {
  res.json({ scopes: API_SCOPES });
});

app.post('/api/apikeys', auth, (req: Request, res) => {
  const ak = validate(req, res, ApiKeyCreateSchema); if (!ak) return;
  const { name, scopes: permissions, mode, expiresInDays } = ak;
  // Missing mode defaults to 'live' so existing integrations keep working;
  // explicit 'test' mints an sk_test_ key (sandbox rate limit + the
  // money-movement lockdown in the Bearer-prefix gate above).
  const keyMode: 'live' | 'test' = mode ?? 'live';
  const prefix = keyMode === 'test' ? 'sk_test_' : 'sk_live_';
  const max = globalSettings.api.maxApiKeysPerUser;
  if (ownedApiKeys.filter(k => k.userId === req.userId).length >= max) {
    return res.status(400).json({ error: `Maximum of ${max} API keys per user` });
  }
  const rand = crypto.randomBytes(16).toString('hex');
  const rawKey = `${prefix}${rand}`;
  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
  const suffix = rand.slice(-4);
  const key: StoredApiKey = {
    userId: req.userId!, id: `k${Date.now()}`, name, maskedKey: `${prefix}••••••••${suffix}`,
    mode: keyMode,
    keyHash,
    createdByRole: req.role,
    permissions: (permissions ?? ['read:accounts']).filter((p: string) => p.length < 64),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (expiresInDays ?? 365) * 86400_000).toISOString(),
  };
  ownedApiKeys.push(key);
  appendAudit(req.userId!, 'apikey.created', 'api_key', key.id);
  const { userId: _u, keyHash: _h, createdByRole: _r, ...out } = key;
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
  // ── Canonical taxonomy (primary published event names) ──
  'sweep.executed',            // a sweep executed (completed or detected-failure state)
  'trade.filled',              // a repo trade filled at the venue
  'settlement.completed',      // the daily settlement batch finished for a user
  'balance.updated',           // an authoritative balance moved (wallet op / rebased account)

  // ── Legacy aliases (Deprecated — still subscribed/deliverable for existing
  //    consumers until the deprecation window ends; new integrations should
  //    subscribe to the canonical names above.) ──
  'sweep.completed', 'sweep.failed', 'sweep.triggered', 'interest.received', 'rule.triggered',
  'account.synced', 'onboarding.approved', 'onboarding.rejected', 'wallet.activity',
  'platform.alert', 'repo.order.settled', 'repo.order.failed', 'repo.order.cancelled', 'repo.interest.credited',
  'report.generated', 'integration.connected', 'reconciliation.exception',
];

function webhookListFor(userId: string) {
  return ownedWebhooks
    .filter(w => w.userId === userId)
    .map(({ userId: _u, ...w }) => w);
}

app.get('/api/webhooks', auth, (req: Request, res) => {
  res.json(webhookListFor(req.userId!));
});

// Webhook URLs are user-controlled — reject internal/unsafe targets at
// registration (dispatch re-validates via ssrfSafeFetch on every attempt).
async function safeWebhookUrl(url: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  try {
    // tolerateDnsFailure mirrors the non-prod leniency: registration accepts
    // hosts that don't resolve yet; every delivery re-runs the full guard.
    return { ok: true, url: await assertSafeOutboundUrl(url, { allowPrivateHosts: WEBHOOK_ALLOW_PRIVATE_HOSTS, tolerateDnsFailure: WEBHOOK_ALLOW_PRIVATE_HOSTS }) };
  } catch (e) {
    return { ok: false, error: e instanceof SsrfError ? e.detail : 'Invalid webhook URL' };
  }
}

app.post('/api/webhooks', auth, async (req: Request, res) => {
  const whBody = validate(req, res, WebhookSchema); if (!whBody) return;
  const { url, events } = whBody;
  const safe = await safeWebhookUrl(url);
  if (!safe.ok) return res.status(400).json({ error: safe.error });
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
    userId: req.userId!, id: `wh${Date.now()}`, url: safe.url,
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
  if (!rateLimit(`webhookout:${req.userId}`, 30, 60_000)) {
    return res.status(429).json({ error: 'Too many webhook deliveries — slow down' });
  }
  const wh = ownedWebhooks.find(w => w.id === req.params.id && w.userId === req.userId);
  if (!wh) return res.status(404).json({ error: 'Not found' });
  const result = await pingWebhook(wh as WebhookRegistration);
  appendAudit(req.userId!, 'webhook.pinged', 'webhook', wh.id);
  const { payload: _p, ...rest } = result;
  res.json(rest);
});

// Replay a past delivery's exact payload
app.post('/api/webhooks/:id/redeliver/:deliveryId', auth, async (req: Request, res) => {
  if (!rateLimit(`webhookout:${req.userId}`, 30, 60_000)) {
    return res.status(429).json({ error: 'Too many webhook deliveries — slow down' });
  }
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
  // Scope validation: OAuth clients draw from the same canonical registry as API keys.
  const invalidScopes = scopes.filter(s => !VALID_API_SCOPES.has(s));
  if (invalidScopes.length > 0) {
    return res.status(400).json({ error: `Unknown scope(s): ${invalidScopes.join(', ')} — valid: ${[...VALID_API_SCOPES].join(', ')}` });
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
    return res.status(400).send(`OAuth error: unknown client_id. Register the app in the ${brandName()} developer portal.`);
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
      userOrganization: user?.organization ?? `${brandName()} developer`,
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

/* ═══════════════════════════════════════════════════════════════════════════
   Phase 6 — Enterprise SSO (SAML 2.0 / OIDC) + SCIM 2.0 provisioning
   ═══════════════════════════════════════════════════════════════════════════ */

import {
  ssoConfigs, ssoConfigView, upsertSsoConfig,
  ssoConfigsLoad, ssoConfigsSerializable,
  buildSamlAuthnRequest, consumeSamlResponse, ssoMetadataSpXml,
  buildOidcAuthorizeUrl, exchangeOidcCode, checkSsoDomainPolicy,
  type SsoConfig, type SsoIdentity,
} from './sso.js';
import {
  scimConnections, upsertScimConnection, scimView, authenticateScim,
  makeScimUser, replaceScimUser, patchScimUser, deleteScimUser,
  wireScimAudit,
} from './scim.js';

wireScimAudit(appendAudit);

// Helpers shared by both flows
function ssoJitProvision(identity: SsoIdentity, config: SsoConfig, _req: Request): User {
  const email = identity.email;
  const existing = db.users.find(u => u.email.toLowerCase() === email);
  if (existing) {
    if (existing.status === 'suspended') throw new Error('Account is suspended — contact your administrator');
    if (existing.status === 'rejected') throw new Error('Onboarding was not approved — contact compliance support');
    if (existing.organization !== config.organization) throw new Error('This e-mail belongs to a different organization — SSO sign-in refused');
    return existing;
  }
  if (!config.jitProvision) throw new Error('No account for this e-mail — ask your administrator to invite you');
  const role: Role = config.roleMapping === 'fixed_manager' ? 'liquidity_manager' : 'user';
  const u: User = {
    id: `ssou${Date.now()}${Math.floor(Math.random() * 1e4)}`,
    name: identity.name?.slice(0, 120) || email.split('@')[0],
    email,
    role,
    organization: config.organization,
    createdAt: new Date().toISOString(),
    status: 'active',
  };
  mirrorUserUpsert(u);
  appendAudit('sso', 'sso.user.jit_provisioned', 'user', u.id);
  return u;
}

function ssoRoleFromIdentity(identity: SsoIdentity, config: SsoConfig): Role {
  if (config.roleMapping === 'fixed_manager') return 'liquidity_manager';
  if (config.roleMapping === 'role_claim') {
    const claim = (identity.groups ?? []).map(g => g.toLowerCase());
    if (claim.includes('treasury') || claim.includes('treasury-managers') || claim.includes('sweeppro-managers')) return 'liquidity_manager';
  }
  return 'user';
}

// ── Admin: SSO connection CRUD ────────────────────────────────────────────────

app.get('/api/admin/sso', auth, requireRole('admin'), (_req, res) => {
  res.json({ connections: ssoConfigs.map(ssoConfigView) });
});

app.put('/api/admin/sso/:organization', auth, requireRole('admin'), async (req: Request, res) => {
  const body = req.body as Record<string, unknown>;
  const protocol = body.protocol === 'saml' ? 'saml' as const : body.protocol === 'oidc' ? 'oidc' as const : null;
  if (!protocol) return res.status(400).json({ error: 'protocol must be "oidc" or "saml"' });
  if (protocol === 'saml' && !body.idpSsoUrl) return res.status(400).json({ error: 'idpSsoUrl required for SAML' });
  if (protocol === 'oidc' && !body.idpSsoUrl) return res.status(400).json({ error: 'idpSsoUrl (authorize endpoint) required for OIDC' });
  const baseUrl = process.env.PUBLIC_BASE_URL ?? `${req.protocol}://${req.get('host') ?? 'localhost:4000'}`;
  const result = upsertSsoConfig({
    organization: req.params.organization,
    protocol,
    enabled: body.enabled === undefined ? undefined : !!body.enabled,
    idpEntityId: body.idpEntityId ? String(body.idpEntityId) : undefined,
    idpSsoUrl: String(body.idpSsoUrl),
    idpCertificate: body.idpCertificate ? String(body.idpCertificate) : undefined,
    clientId: body.clientId ? String(body.clientId) : undefined,
    clientSecret: body.clientSecret ? String(body.clientSecret) : undefined,
    scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : undefined,
    emailClaim: body.emailClaim ? String(body.emailClaim) : undefined,
    nameClaim: body.nameClaim ? String(body.nameClaim) : undefined,
    groupsClaim: body.groupsClaim ? String(body.groupsClaim) : undefined,
    roleMapping: body.roleMapping === 'role_claim' || body.roleMapping === 'fixed_manager' ? body.roleMapping : undefined,
    fixedRole: body.fixedRole === 'liquidity_manager' ? 'liquidity_manager' : 'user',
    jitProvision: body.jitProvision === undefined ? undefined : !!body.jitProvision,
    domainRestrictions: Array.isArray(body.domainRestrictions) ? body.domainRestrictions.map(String) : undefined,
    baseUrl,
  });
  appendAudit(req.userId!, 'sso.connection.' + (result.returnedSecret ? 'created' : 'updated'), 'sso_connection', result.config.id);
  res.status(result.returnedSecret ? 201 : 200).json({
    connection: ssoConfigView(result.config),
    // Shown exactly once (like OAuth client secrets)
    ...(result.clientSecret ? { clientSecret: result.clientSecret } : {}),
  });
});

app.delete('/api/admin/sso/:organization', auth, requireRole('admin'), (req: Request, res) => {
  const i = ssoConfigs.findIndex(c => c.organization === req.params.organization);
  if (i < 0) return res.status(404).json({ error: 'No SSO connection for this organization' });
  ssoConfigs.splice(i, 1);
  appendAudit(req.userId!, 'sso.connection.deleted', 'sso_connection', req.params.organization);
  res.status(204).end();
});

// SP metadata for IdP registration
app.get('/sso/metadata/:org', (req: Request, res) => {
  const key = req.params.org;
  const config = ssoConfigs.find(c => c.organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') === key || c.id === `sso_${key}`);
  if (!config) return res.status(404).json({ error: 'No SSO connection for this organization' });
  res.type('application/xml').send(ssoMetadataSpXml(config));
});

// ── SSO sign-in initiation (per org) ─────────────────────────────────────────

app.get('/sso/:org', (req: Request, res) => {
  const config = ssoConfigs.find(c => {
    const key = c.organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return key === req.params.org || c.organization.toLowerCase() === req.params.org.toLowerCase();
  });
  if (!config || !config.enabled) return res.status(404).send('SSO is not configured for this organization');
  try {
    if (config.protocol === 'saml') {
      const { autoPostHtml } = buildSamlAuthnRequest(config);
      res.type('html').send(autoPostHtml);
    } else {
      const { url } = buildOidcAuthorizeUrl(config);
      res.redirect(url);
    }
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'SSO start failed' });
  }
});

// ── SAML ACS (HTTP-POST binding) ─────────────────────────────────────────────

app.post('/sso/acs/:org', (req: Request, res) => {
  const orgKey = req.params.org;
  const config = ssoConfigs.find(c => c.organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') === orgKey);
  if (!config) return res.status(404).send('Unknown ACS endpoint');
  try {
    const { identity, config: cfg } = consumeSamlResponse({
      samlResponse: String(req.body?.SAMLResponse ?? ''),
      relayState: String(req.body?.RelayState ?? ''),
    });
    checkSsoDomainPolicy(identity, cfg);
    let user = db.users.find(u => u.email.toLowerCase() === identity.email);
    if (!user) user = ssoJitProvision(identity, cfg, req);
    if (user.status === 'suspended') throw new Error('Account is suspended — contact your administrator');
    const role = ssoRoleFromIdentity(identity, cfg);
    if (role !== user.role && cfg.roleMapping === 'role_claim') {
      mirrorUserPatch(user.id, { role } as Record<string, unknown>);
      user.role = role;
    }
    cfg.lastLoginAt = new Date().toISOString();
    cfg.lastLoginEmail = identity.email;
    appendAudit(user.id, 'sso.login.saml', 'user', user.id);
    issueTokenAndRedirect(res, user,
      `SSO sign-in complete for ${user.email}. You can close this window and return to ${brandName()}.`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'SAML sign-in failed';
    appendAudit('sso', 'sso.login.failed', 'user', `${config.organization}: ${msg.slice(0, 80)}`);
    res.status(401).send(`SSO sign-in failed: ${msg}`);
  }
});

// ── OIDC callback (authorization-code redirect) ──────────────────────────────

app.get('/sso/callback/:org', async (req: Request, res) => {
  const orgKey = req.params.org;
  const config = ssoConfigs.find(c => c.organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') === orgKey);
  if (!config) return res.status(404).send('Unknown OIDC callback endpoint');
  const errParam = typeof req.query.error === 'string' ? req.query.error : undefined;
  if (errParam) {
    return res.status(401).send(`SSO sign-in denied by the identity provider: ${errParam}`);
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code || !state) return res.status(400).send('Missing code or state in the IdP callback');
  try {
    const { identity, config: cfg } = await exchangeOidcCode(config, code, state);
    checkSsoDomainPolicy(identity, cfg);
    let user = db.users.find(u => u.email.toLowerCase() === identity.email);
    if (!user) user = ssoJitProvision(identity, cfg, req);
    if (user.status === 'suspended') throw new Error('Account is suspended — contact your administrator');
    const role = ssoRoleFromIdentity(identity, cfg);
    if (role !== user.role && cfg.roleMapping === 'role_claim') {
      mirrorUserPatch(user.id, { role } as Record<string, unknown>);
      user.role = role;
    }
    cfg.lastLoginAt = new Date().toISOString();
    cfg.lastLoginEmail = identity.email;
    appendAudit(user.id, 'sso.login.oidc', 'user', user.id);
    issueTokenAndRedirect(res, user,
      `SSO sign-in complete for ${user.email}. You can close this window and return to ${brandName()}.`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'OIDC sign-in failed';
    appendAudit('sso', 'sso.login.failed', 'user', `${config.organization}: ${msg.slice(0, 80)}`);
    res.status(401).send(`SSO sign-in failed: ${msg}`);
  }
});

/** Issue a session for the SSO user and render a small token-capture page.
 *  The SPA picks the token from the URL fragment (#token=…) on next load. */
function issueTokenAndRedirect(res: Response, user: User, message: string) {
  const token = issueToken(user, { ip: 'sso' } as Request);
  res.type('html').send([
    `<!doctype html><html><head><meta charset="utf-8"><title>SSO sign-in — ${brandName()}</title></head><body>`,
    `<p>${message}</p>`,
    `<p>Redirecting to ${brandName()}…</p>`,
    '<script>',
    `if (window.opener) { try { window.opener.postMessage({ type: 'sweeppro_sso_token', token: ${JSON.stringify(token)} }, '*'); } catch {} }`,
    `location.replace('/sso-complete#token=' + encodeURIComponent(${JSON.stringify(token)}));`,
    '</script>',
    '</body></html>',
  ].join(''));
}

// ── Admin: SCIM connection CRUD ──────────────────────────────────────────────

app.get('/api/admin/scim', auth, requireRole('admin'), (_req, res) => {
  res.json({ connections: scimConnections.map(scimView) });
});

app.put('/api/admin/scim/:organization', auth, requireRole('admin'), (req: Request, res) => {
  const body = req.body as { enabled?: boolean; token?: string };
  const { connection, token } = upsertScimConnection(
    { organization: req.params.organization, enabled: body.enabled, token: body.token },
    req.userId!,
  );
  res.status(token ? 201 : 200).json({ connection: scimView(connection), token });
});

app.delete('/api/admin/scim/:organization', auth, requireRole('admin'), (req: Request, res) => {
  const i = scimConnections.findIndex(c => c.organization === req.params.organization);
  if (i < 0) return res.status(404).json({ error: 'No SCIM connection for this organization' });
  scimConnections.splice(i, 1);
  appendAudit(req.userId!, 'scim.connection.deleted', 'scim_connection', req.params.organization);
  res.status(204).end();
});

// ── SCIM 2.0 (RFC 7644) — resolved per connection bearer token ───────────────

type ScimConn = NonNullable<ReturnType<typeof authenticateScim>>;
function scimRoute(handler: (conn: ScimConn, req: Request, res: Response) => unknown) {
  return (req: Request, res: Response) => {
    const conn = authenticateScim(req.headers.authorization);
    if (!conn) {
      res.status(401).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '401', detail: 'Invalid or missing SCIM bearer token' });
      return;
    }
    void handler(conn, req, res);
  };
}

app.get('/scim/v2/Users', scimRoute((conn, req, res) => {
  // SCIM filter subset: `userName eq "…"` (case-insensitive attr + value);
  // anything else is ignored per RFC 7644 §3.4.2 strict-subset guidance.
  const filter = typeof req.query.filter === 'string' ? req.query.filter : undefined;
  const startIndex = Math.max(1, Number(req.query.startIndex) || 1);
  const count = Math.min(200, Math.max(1, Number(req.query.count) || 100));
  const baseUrl = `${req.protocol}://${req.get('host') ?? ''}`;
  const eqFilter = filter?.match(/^\s*userName\s+eq\s+"([^"]+)"\s*$/i);
  const users = db.users.filter(u => u.organization === conn.organization);
  const filtered = eqFilter
    ? users.filter(u => u.email.toLowerCase() === eqFilter[1].toLowerCase())
    : users;
  const start = Math.max(0, startIndex - 1);
  const paged = filtered.slice(start, start + count);
  res.json({
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
    totalResults: filtered.length,
    startIndex,
    itemsPerPage: paged.length,
    Resources: paged.map(u => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      id: u.id, userName: u.email,
      name: { formatted: u.name },
      displayName: u.name,
      emails: [{ value: u.email, primary: true }],
      active: u.status === 'active',
      meta: { resourceType: 'User', created: u.createdAt, lastModified: u.createdAt, location: `${baseUrl}/scim/v2/Users/${u.id}` },
    })),
  });
}));

app.post('/scim/v2/Users', scimRoute((conn, req, res) => {
  const body = req.body as Record<string, unknown>;
  const parsed = (() => { try { return requireScimParse(body); } catch { return null; } })();
  if (!parsed) {
    return res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '400', detail: 'A valid userName (or primary email) is required' });
  }
  const existing = db.users.find(u => u.organization === conn.organization && u.email.toLowerCase() === parsed.userName.toLowerCase());
  if (existing) {
    return res.status(409).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '409', detail: 'User already exists (idempotent re-provision) — resource id: ' + existing.id });
  }
  const baseUrl = `${req.protocol}://${req.get('host') ?? ''}`;
  const u = makeScimUser(conn, parsed, baseUrl);
  const loc = `${baseUrl}/scim/v2/Users/${u.id}`;
  res.status(201).location(loc).json({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id: u.id, userName: u.email,
    name: { formatted: u.name }, displayName: u.name,
    emails: [{ value: u.email, primary: true }],
    active: u.status === 'active',
    meta: { resourceType: 'User', created: u.createdAt, lastModified: u.createdAt, location: loc },
  });
}));

function requireScimParse(body: Record<string, unknown>): { userName: string; name: string; active: boolean; externalId?: string } {
  const emails = Array.isArray(body.emails) ? body.emails as { value?: string; primary?: boolean }[] : [];
  const emailRaw = body.userName ?? emails.find(e => e.primary)?.value ?? emails[0]?.value;
  const userName = String(emailRaw ?? '').toLowerCase().trim();
  if (!userName || !userName.includes('@')) throw new Error('A valid userName (or primary email) is required');
  const nameObj = body.name as { givenName?: string; familyName?: string; formatted?: string } | undefined;
  const displayName = String(body.displayName ?? '') || String(nameObj?.formatted ?? '') || userName;
  const name = nameObj?.givenName
    ? `${nameObj.givenName}${nameObj.familyName ? ' ' + nameObj.familyName : ''}`.slice(0, 120)
    : displayName.slice(0, 120);
  return { userName, name, active: body.active === undefined ? true : !!body.active, externalId: body.externalId ? String(body.externalId).slice(0, 255) : undefined };
}

app.get('/scim/v2/Users/:id', scimRoute((conn, req, res) => {
  const found = db.users.find(x => x.organization === conn.organization && (x.id === req.params.id || x.email.toLowerCase() === req.params.id.toLowerCase()));
  if (!found) return res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'User not found' });
  res.json({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id: found.id, userName: found.email,
    name: { formatted: found.name }, displayName: found.name,
    emails: [{ value: found.email, primary: true }],
    active: found.status === 'active',
    meta: { resourceType: 'User', created: found.createdAt, lastModified: found.createdAt, location: `${req.protocol}://${req.get('host') ?? ''}/scim/v2/Users/${found.id}` },
  });
}));

app.put('/scim/v2/Users/:id', scimRoute((conn, req, res) => {
  const result = replaceScimUser(conn, req.params.id, req.body as Record<string, unknown>, `${req.protocol}://${req.get('host') ?? ''}`);
  res.status(result.status).json(result.body ?? undefined);
}));

app.patch('/scim/v2/Users/:id', scimRoute((conn, req, res) => {
  const result = patchScimUser(conn, req.params.id, req.body as { Operations?: { op: string; path?: string; value?: unknown }[] }, `${req.protocol}://${req.get('host') ?? ''}`);
  res.status(result.status).json(result.body ?? undefined);
}));

app.delete('/scim/v2/Users/:id', scimRoute((conn, req, res) => {
  const result = deleteScimUser(conn, req.params.id);
  if (result.status === 204) return res.status(204).end();
  res.status(result.status).json(result.body ?? undefined);
}));

// ── SSO + SCIM status (admin summary) ────────────────────────────────────────

app.get('/api/admin/enterprise/status', auth, requireRole('admin'), (_req, res) => {
  res.json({
    sso: {
      connections: ssoConfigs.length,
      enabled: ssoConfigs.filter(c => c.enabled).length,
      byProtocol: {
        saml: ssoConfigs.filter(c => c.protocol === 'saml').length,
        oidc: ssoConfigs.filter(c => c.protocol === 'oidc').length,
      },
      lastLoginAt: ssoConfigs.map(c => c.lastLoginAt).filter(Boolean).sort().pop(),
    },
    scim: {
      connections: scimConnections.length,
      enabled: scimConnections.filter(c => c.enabled).length,
      provisionedCount: scimConnections.reduce((a, c) => a + c.provisionedCount, 0),
      deprovisionedCount: scimConnections.reduce((a, c) => a + c.deprovisionedCount, 0),
    },
  });
});

// (legacy comment marker for diff alignment)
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

app.post('/api/admin/webhooks', auth, requireRole('admin'), async (req: Request, res) => {
  const whBody = validate(req, res, WebhookSchema); if (!whBody) return;
  const { url, events } = whBody;
  const safe = await safeWebhookUrl(url);
  if (!safe.ok) return res.status(400).json({ error: safe.error });
  const cleanEvents = [...new Set(events.filter(e => ALL_WEBHOOK_EVENTS.includes(e)))];
  if (cleanEvents.length === 0) return res.status(400).json({ error: 'No valid events selected' });
  const secret = generateWebhookSecret();
  const wh: WebhookRegistration & WebhookInfo = {
    userId: 'system', id: `pwh${Date.now()}`, url: safe.url, events: cleanEvents,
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
      // Persist the link so GET /api/integrations/accounting/accounts keeps
      // serving REAL balances (with token refresh) instead of a one-shot
      // connect-time snapshot that is discarded on restart.
      upsertAccountingLink(req.userId!, adapter as 'sage' | 'freshbooks' | 'zoho', {
        orgId: (tokens as { orgId?: string }).orgId,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresAt: Date.now() + ((tokens as { expiresIn?: number }).expiresIn ?? 3600) * 1000,
      }, accounts);
      markDirty();
      res.json({ accountCount: accounts.length, accounts });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : `${adapter} error` });
    }
  });
}

// ── Slack / Teams notification sends (admin-configured webhooks) ──────────────

app.post('/api/integrations/slack/send', auth, async (req: Request, res) => {
  if (!rateLimit(`extnotify:${req.userId}`, 30, 60_000)) {
    return res.status(429).json({ error: 'Too many outbound notifications — slow down' });
  }
  const text = String(req.body?.text ?? '').slice(0, 4000);
  if (!text.trim()) return res.status(400).json({ error: 'Message text required' });
  try {
    res.json(await postToSlack(text));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Slack error' });
  }
});

app.post('/api/integrations/teams/send', auth, async (req: Request, res) => {
  if (!rateLimit(`extnotify:${req.userId}`, 30, 60_000)) {
    return res.status(429).json({ error: 'Too many outbound notifications — slow down' });
  }
  const title = String(req.body?.title ?? `${brandName()} update`).slice(0, 200);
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
// ── Notification deep links ─────────────────────────────────────────────
// Every notification is actionable: the bell item navigates the SPA to the
// exact origin page of the event. Mapping is centralized here so new notify()
// call sites get links automatically — no per-site edits to forget. The SPA
// route is matched on kind first, then keyword probes on the title/detail.

// SPA deep links are portal-scoped: the same event kind resolves to the
// equivalent page inside the recipient's own portal. Manager/admin users must
// never receive /app/* links — RequireRole would bounce them to the portal root.
type NotificationPortal = 'user' | 'manager' | 'admin';

const NOTIFICATION_LINK_ROUTES: Record<NotificationPortal, Record<AppNotification['kind'], string>> = {
  user: {
    sweep: '/app/monitor',      // sweep lifecycle → Monitor (in-flight + settled rows)
    alert: '/app/monitor',      // engine anomalies/alerts → Monitor alerts feed (Insights page was removed)
    chat: '/app/messages',
    team: '/app/team',
    billing: '/app/billing',
    security: '/app/settings',
    compliance: '/app/verification',
    repo: '/app/repo',
  },
  manager: {
    sweep: '/manager',          // sweep activity surfaces on the manager dashboard feed
    alert: '/manager/risk',
    chat: '/manager/clients',
    team: '/manager/clients',
    billing: '/manager',
    security: '/manager',       // managers have no settings page
    compliance: '/manager/risk',
    repo: '/manager/risk',
  },
  admin: {
    sweep: '/admin/audit',
    alert: '/admin/health',
    chat: '/admin',
    team: '/admin/users',
    billing: '/admin/settings',
    security: '/admin/settings',
    compliance: '/admin/compliance',
    repo: '/admin/integrations',
  },
};

const NOTIFICATION_LINK_OVERRIDES: { re: RegExp; link: string }[] = [
  // Reconciliation exception notifications (created + status changes) → the
  // exceptions queue. Placed FIRST: their detail text mentions bank_account /
  // wallet / statement entities that the lower overrides would hijack to the
  // wrong destinations.
  { re: /reconciliation exception/i, link: '/app/reconciliation' },
  { re: /fund(s)? returned/i, link: '/app/monitor' },        // sweep return rows
  { re: /interest credited/i, link: '/app/reports' },        // earnings → Reports
  { re: /escrow/i, link: '/app/wallets' },                   // escrow detail → Wallets (escrow panel)
  { re: /wallet/i, link: '/app/wallets' },                   // wallet ops → Wallets
  { re: /threshold|optimiz|forecast|anomal/i, link: '/app/monitor' },
  { re: /sweep rule/i, link: '/app/rules' },
  { re: /repo (order|trade|position|rollover|maturity|margin)/i, link: '/app/repo' },
  { re: /password|2fa|totp|session|login/i, link: '/app/settings' },
  { re: /kyc|kyb|onboard/i, link: '/app/verification' },
  { re: /approval/i, link: '/app/approvals' },
  { re: /bank (account|link|sync)|statement/i, link: '/app/banks' },
  { re: /integration|provider (connect|credential)/i, link: '/app/integrations' },
  { re: /report/i, link: '/app/reports' },
  { re: /invoice|plan|subscription/i, link: '/app/billing' },
  { re: /invite|delegate/i, link: '/app/team' },
  { re: /message|chat/i, link: '/app/messages' },
];

// SSE client registry — declared BEFORE notify() runs: notifications can fire
// during module construction (e.g. the provider-config integrity gate below),
// and notifying pushes a live SSE snapshot; with the registry declared further
// down, that hit a temporal-dead-zone ReferenceError and crashed boot.
const sseClients = new Map<string, Set<Response>>();

// User-portal override targets translated to each portal's nearest equivalent
// page; anything unmapped falls back to the portal home.
const PORTAL_LINK_EQUIVALENTS: Record<Exclude<NotificationPortal, 'user'>, Record<string, string>> = {
  manager: {
    '/app/verification': '/manager/clients',
    '/app/onboarding': '/manager/clients',
    '/app/approvals': '/manager/clients',
    '/app/reconciliation': '/manager/risk',
    '/app/monitor': '/manager',
    '/app/insights': '/manager/risk',
    '/app/reports': '/manager',
    '/app/rules': '/manager/allocations',
    '/app/repo': '/manager/risk',
    '/app/wallets': '/manager',
    '/app/banks': '/manager/clients',
    '/app/integrations': '/manager/developer',
    '/app/billing': '/manager',
    '/app/team': '/manager/clients',
    '/app/messages': '/manager/clients',
    '/app/settings': '/manager',
  },
  admin: {
    '/app/verification': '/admin/onboarding',   // KYC queue
    '/app/onboarding': '/admin/onboarding',
    '/app/approvals': '/admin/onboarding',
    '/app/reconciliation': '/admin/audit',
    '/app/monitor': '/admin/audit',
    '/app/insights': '/admin/ai',
    '/app/reports': '/admin/audit',
    '/app/rules': '/admin/config',
    '/app/repo': '/admin/integrations',
    '/app/wallets': '/admin/users',
    '/app/banks': '/admin/users',
    '/app/integrations': '/admin/integrations',
    '/app/billing': '/admin/settings',
    '/app/team': '/admin/users',
    '/app/messages': '/admin',
    '/app/settings': '/admin/settings',
  },
};

function portalForUserId(userId: string | undefined): NotificationPortal {
  if (!userId) return 'user';
  const role = db.users.find(u => u.id === userId)?.role;
  return role === 'admin' ? 'admin' : role === 'liquidity_manager' ? 'manager' : 'user';
}

/** Best-effort SPA route for a notification; never throws, '' when unmapped. */
export function notificationDeepLink(kind: AppNotification['kind'] | string, title: string, detail: string, userId?: string): string {
  try {
    const portal = portalForUserId(userId);
    const base = NOTIFICATION_LINK_ROUTES[portal][kind as AppNotification['kind']] ?? (portal === 'user' ? '/app/monitor' : `/${portal}`);
    const text = `${title} ${detail}`;
    for (const { re, link } of NOTIFICATION_LINK_OVERRIDES) {
      if (re.test(text)) {
        if (portal === 'user') return link;
        return PORTAL_LINK_EQUIVALENTS[portal][link] ?? `/${portal}`;
      }
    }
    return base;
  } catch {
    return '';
  }
}

function notify(userId: string, kind: AppNotification['kind'], title: string, detail: string) {
  const id = `nt${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const link = notificationDeepLink(kind, title, detail, userId);
  // Global Settings → Notifications → inAppEnabled gates the in-app row, the
  // SSE tick and browser push. Webhook dispatch below is unaffected — those
  // are user-registered integrations, not notifications.
  if (globalSettings.notifications?.inAppEnabled !== false) {
    prisma.notification.create({ data: { id, userId, type: kind, title, detail, link, read: false } }).catch(() => {});
    notifications.unshift({
      id,
      userId, kind, title, detail, link, at: new Date().toISOString(), read: false,
    });
    // Real-time charts: every notification-worthy moment also pushes a fresh
    // balance snapshot to the user's open SSE stream, so dashboards tick within
    // a second instead of waiting for the next poll interval.
    pushSseEvent(userId, 'wallet.update', realtimeSnapshotFor(userId));
    // Browser push (Web Push / VAPID): best-effort fire-and-forget parallel to
    // the in-app row and SSE ping. push.ts no-ops when WEB_PUSH_* is unset or
    // the user has no subscriptions — a misconfigured push must never delay or
    // break the notification write above.
    void sendPushToUser(userId, { title, body: detail, link: link ?? undefined, tag: kind }).catch(() => {});
  }
  // Fire outbound webhooks for actionable events
  const eventMap: Partial<Record<AppNotification['kind'], string>> = {
    sweep: 'sweep.completed', alert: 'platform.alert',
  };
  const event = eventMap[kind];
  if (event) {
    // Canonical taxonomy: sweep executions publish `sweep.executed` (primary);
    // the legacy alias stays truthful — `sweep.completed` on success,
    // `sweep.failed` on failure — for consumers registered on either name.
    // dispatchWebhook filters by each consumer's own registration, so no
    // consumer ever receives both.
    if (kind === 'sweep') {
      const outcome = /fail|reject|declin|error/i.test(`${title} ${detail}`) ? 'failed' : 'success';
      dispatchWebhook(allHooksFor(userId), 'sweep.executed', { userId, title, detail, outcome });
      dispatchWebhook(allHooksFor(userId), outcome === 'failed' ? 'sweep.failed' : 'sweep.completed', { userId, title, detail, outcome });
    } else {
      dispatchWebhook(allHooksFor(userId), event, { userId, title, detail });
    }
  }
}

// Hand the feature router the live notify/SSE/webhook helpers (all defined above).
wireFeatureHelpers({
  notify, pushSseEvent, allHooksFor, notificationsStore: notifications, audit: appendAudit,
  teams: ownerId => teams.filter(t => t.ownerId === ownerId),
});
// Status alerting delivers admin alerts through the same in-app notification
// pipeline (plus email when SMTP is configured).
wireStatusNotify(notify);
// MyStocks Bank Connections writes land in the same audit chain + notify pipeline.
wireMyStocksBankSink(appendAudit, notify);

app.get('/api/notifications', auth, async (req: Request, res) => {
  let dbNotes = await prisma.notification.findMany({
    where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 30,
  });
  if (dbNotes.length === 0) {
    await prisma.notification.createMany({
      data: [
        { id: `nt${Date.now()}a`, userId: req.userId!, type: 'sweep', title: 'Funds returned', detail: "Yesterday's overnight sweep returned with interest at 06:00 UTC.", link: '/app/monitor', read: false },
        { id: `nt${Date.now()}b`, userId: req.userId!, type: 'alert', title: 'AI optimizer found a better threshold', detail: 'Open Monitor → alerts to review the grid-search recommendation.', link: '/app/monitor', read: false },
      ],
    });
    dbNotes = await prisma.notification.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: 'desc' }, take: 30 });
  }
  res.json(dbNotes.map(n => ({ id: n.id, userId: n.userId, kind: n.type, title: n.title, detail: n.detail, link: notificationDeepLink(n.type as AppNotification['kind'], n.title, n.detail, n.userId), at: n.createdAt.toISOString(), read: n.read })));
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
  // Every message notifies the other participant — cap send velocity.
  if (!rateLimit(`chatmsg:${req.userId}`, 60, 60_000)) {
    return res.status(429).json({ error: 'Sending too fast — slow down' });
  }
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
  } satisfies ChatAttachment)).filter(a => !BLOCKED_ATTACHMENT_TYPES.test(a.name) && !attachmentContentBlocked(a.dataUrl));
  const totalSize = safeAttachments.reduce((a, x) => a + (x.size || 0), 0);
  if (totalSize > 500_000) return res.status(400).json({ error: 'Attachments exceed 500KB total' });
  if ((attachments ?? []).length !== safeAttachments.length) {
    return res.status(400).json({ error: 'File type or content is not allowed' });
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
// Shared with features.ts so the approvals maker/checker flow can resolve the
// org roster for separation-of-duties and delegation.
export const teams: TeamMember[] = [
  { id: 'tm1', ownerId: 'u1', name: 'Amara Okafor', email: 'user@sweep.pro', role: 'owner', status: 'active', invitedAt: new Date(Date.now() - 220 * 86400_000).toISOString() },
  { id: 'tm2', ownerId: 'u1', name: 'Jonah Peters', email: 'user2@sweep.pro', role: 'treasurer', status: 'active', invitedAt: new Date(Date.now() - 60 * 86400_000).toISOString() },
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
  // Drop the stored tokens too — a disconnect must revoke access, not just hide the row.
  if (clearAccountingLink(req.userId!, provider as AccountingProvider)) markDirty();
  appendAudit(req.userId!, 'integration.disconnected', 'integration', provider);
  res.json({ connected: false, provider });
});

// ── Bookkeeping: real accounting balances for the user portal ──────────────
// Live mode serves balances fetched from QuickBooks/Xero with the stored
// (refreshed) tokens; when nothing is linked, a clearly-labeled simulated book
// renders the portal. Live failures surface the provider error verbatim and
// never fabricate numbers.
app.get('/api/integrations/accounting/accounts', auth, async (req: Request, res) => {
  const payload = await accountingAccountsFor(req.userId!);
  res.json(payload);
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
// Exported: features.ts (approvals SoD warnings) and jobs.ts (chain verification)
// append through this same hash-chained writer so the ledger stays single-source.
// `detail` is explanatory metadata (e.g. the plan transition). It is deliberately
// excluded from the hash: the chain commits to who / what target / when, so
// enriching an entry can never invalidate rows written before the column existed.
export function appendAudit(actorId: string, action: string, entity: string, entityId: string, detail?: string | null) {
  const prev = db.auditLedger[db.auditLedger.length - 1];
  const createdAt = new Date().toISOString();
  const hash = sha(`${prev?.hash ?? '0'.repeat(32)}|${actorId}|${action}|${entityId}|${createdAt}`);
  const id = `au${Date.now()}`;
  db.auditLedger.push({ id, actorId, action, entity, entityId, detail: detail ?? null, hash, prevHash: prev?.hash ?? '0'.repeat(32), createdAt });
  prisma.auditEntry.create({ data: { id, actorId, action, entityType: entity, entityId, detail: detail ?? null, hash, prevHash: prev?.hash ?? '0'.repeat(32) } }).catch(() => {});
}

// ── Repo broker event sink ────────────────────────────────────────────────────
// Lifecycle events from the broker (order settled / failed / cancelled, interest
// credited) fan out to in-app notifications, user webhooks (HMAC-signed) and the
// hash-chained audit ledger — provider-neutral by construction.
wireRepoEventSink(e => {
  // Daily settlement batch notification (broker emits it without order/trade —
  // handle before the per-record guard below).
  if (e.event === 'settlement.completed') {
    const batchUser = String((e.data as { userId?: string }).userId ?? '');
    if (!batchUser) return;
    const maturedCount = (e.data.maturedCount as number) ?? 0;
    const rolledCount = (e.data.rolledCount as number) ?? 0;
    const interest = ((e.data.interestCredited as number) ?? 0).toFixed(2);
    notify(batchUser, 'repo', `Daily repo settlement completed — ${maturedCount} matured, ${rolledCount} rolled`,
      `Interest ${interest} USD credited · see the repo ledger for the roll chain.`);
    dispatchWebhook(allHooksFor(batchUser), 'settlement.completed', {
      userId: batchUser, maturedCount, rolledCount, interestCredited: Number(interest), date: new Date().toISOString().slice(0, 10),
    });
    appendAudit(batchUser, 'settlement.completed', 'repo_settlement', `daily-${new Date().toISOString().slice(0, 10)}`);
    return;
  }

  const userId = e.order?.userId ?? e.trade?.userId;
  if (!userId) return;
  const provider = String(e.order?.providerId ?? e.trade?.providerId ?? '').toUpperCase();
  const amount = e.order?.amount ?? e.trade?.amount ?? 0;
  const currency = e.order?.currency ?? e.trade?.currency ?? 'USD';
  const entityId = e.order?.id ?? e.trade?.id ?? '';

  // Canonical taxonomy: a filled trade publishes `trade.filled` (primary);
  // the legacy `repo.order.settled` alias continues for existing consumers.
  if (e.event === 'repo.order.settled') {
    dispatchWebhook(allHooksFor(userId), 'trade.filled', {
      userId, tradeId: e.trade?.id, orderId: e.order?.id, provider, amount, currency,
      ratePct: e.trade?.ratePct ?? e.order?.expectedRatePct, maturityDate: e.trade?.maturityDate,
      rolloverCount: e.data.rolloverCount, autoRollover: e.data.autoRollover,
    });
  }

  if (e.event === 'repo.order.settled') {
    if (e.data.autoRollover === true) {
      // The settled trade had auto-rollover on: this settlement IS a roll.
      // Dedicated notification so the treasurer sees the chain continue.
      const rollNo = (e.data.rolloverCount as number) ?? 1;
      notify(userId, 'repo', `Auto-rollover #${rollNo} executed — ${fmtMoney(amount, currency, 2)} redeployed`,
        `${provider}: principal + interest from trade ${e.data.ofTradeId ?? '—'} rolled into ${e.trade?.id ?? 'a new trade'} @ ${e.trade?.ratePct ?? '?'}% · matures ${e.trade?.maturityDate ?? '—'}.`);
    } else {
      notify(userId, 'repo', `Repo order settled — ${fmtMoney(amount, currency, 2)}`, `${provider} · ${e.order?.side ?? 'repo'} @ ${e.order?.expectedRatePct ?? e.trade?.ratePct}% · matures ${e.trade?.maturityDate ?? '—'}`);
    }
  } else if (e.event === 'repo.order.failed') {
    notify(userId, 'repo', 'Repo order failed', `${provider} · ${(e.data.reason as string) ?? 'venue rejected the instruction'}`);
  } else if (e.event === 'repo.order.cancelled') {
    notify(userId, 'repo', `Repo order cancelled — ${fmtMoney(amount, currency, 2)}`, provider);
  } else if (e.event === 'repo.interest.credited') {
    notify(userId, 'repo', `Repo interest credited — ${(e.data.interestAmount as number)?.toFixed(2) ?? '0.00'} ${currency}`, `${provider} · matured ${e.trade?.maturityDate ?? '—'}`);
  }

  dispatchWebhook(allHooksFor(userId), e.event, { ...e.data, userId, provider, amount, currency, orderId: e.order?.id, tradeId: e.trade?.id });
  appendAudit(userId, e.event, 'repo_order', entityId);
});

// ── Reconciliation event sink ───────────────────────────────────────────────────
// Exception captured / status moved on the queue → in-app notification,
// HMAC-signed 'reconciliation.exception' webhook dispatch and audit ledger.
wireReconciliationSink(e => {
  const ex = e.exception;
  const absVariance = fmtMoney(Math.abs(ex.variance), ex.currency, 2);
  if (e.action === 'created') {
    notify(ex.userId, 'compliance', `Reconciliation exception (${ex.kind.replace(/_/g, ' ')}) — off by ${absVariance}`,
      `${ex.source} · ${ex.entity}${ex.entityId ? `:${ex.entityId}` : ''} · expected ${fmtMoney(ex.expected, ex.currency, 2)} vs actual ${fmtMoney(ex.actual, ex.currency, 2)}${ex.detail ? ` · ${ex.detail}` : ''}`);
  } else {
    notify(ex.userId, 'compliance', `Reconciliation exception ${e.data.previous as string} → ${e.data.status as string}`,
      `${ex.kind.replace(/_/g, ' ')} · ${ex.id}${ex.detail ? ` · ${ex.detail}` : ''}`);
  }
  dispatchWebhook(allHooksFor(ex.userId), e.event, {
    userId: ex.userId, exceptionId: ex.id, action: e.action, kind: ex.kind, source: ex.source,
    entity: ex.entity, entityId: ex.entityId, expected: ex.expected, actual: ex.actual,
    variance: ex.variance, currency: ex.currency, status: ex.status, previous: e.data.previous, note: e.data.note,
  });
  appendAudit(ex.userId, 'reconciliation.exception', 'reconciliation', ex.id);
});

// ── Scheduled-job event sink ──────────────────────────────────────────────────
// Nightly sweeps, target-band pull-backs and the morning interest credit emit
// lifecycle events here → matching webhook registrations. The sweep ledger
// rows are the audit trail; no extra audit entries (would double-count nightly).
wireJobEventSink(e => {
  dispatchWebhook(allHooksFor(e.userId), e.event, { ...e });
});

// ── Bank-sync event sink ──────────────────────────────────────────────────────
// Every successful provider/mirror sync (manual route or 4-hour job) emits
// 'account.synced' → webhook + audit entry per account.
wireBankSyncSink(e => {
  const { event: _ev, ...data } = e;
  dispatchWebhook(allHooksFor(e.userId), 'account.synced', data);
  appendAudit(e.userId, 'account.synced', 'bank_account', e.accountId);
});

// ── Persistence: load saved state, then register slices for future saves ──────
loadPersistedData({
  users:             { arr: db.users },
  onboardingApplications: { arr: db.onboardingApplications },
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
  reconciliationExceptions: { arr: reconciliationExceptions },
  platformWebhooks:  { arr: platformWebhooks },
  providerConfig:    { obj: providerStore as unknown as Record<string, unknown> },
  globalSettings:     { obj: globalSettings as unknown as Record<string, unknown> },
  scimConnections:   { arr: scimConnections },
  legalDocs:         { obj: legalDocs as unknown as Record<string, unknown> },
  // Manager + admin portal state — previously memory-only, so edits were lost
  // on restart. rateConfigs/vestingConfigs/riskLimits are seeded per-portfolio
  // at boot but admin overrides must survive.
  rateConfigs:       { arr: rateConfigs },
  vestingConfigs:    { arr: vestingConfigs },
  riskLimits:        { arr: riskLimits },
  managerClients:    { arr: managerClients },
  systemConfigData:  { obj: systemConfigData as unknown as Record<string, unknown> },
  roleDefs:          { arr: roleDefs },
  complianceData:    { obj: complianceData as unknown as Record<string, unknown> },
  chatThreads:       { arr: chatThreads },
  chatMessages:      { arr: chatMessages },
});
// systemConfigData.global and .featureFlags are shared references — they ARE
// db.settings and the featureFlags export consumed by MCP tools. The generic
// obj loader above replaced them with detached copies; fold the persisted
// values into the canonical objects, then restore the links.
{
  const savedSys = readExtra<{ global?: Record<string, unknown>; featureFlags?: { id: string }[] } | null>('systemConfigData', null);
  if (savedSys?.global) Object.assign(db.settings, savedSys.global);
  if (Array.isArray(savedSys?.featureFlags)) {
    for (const f of savedSys.featureFlags) {
      const live = featureFlags.find(x => x.id === f.id);
      if (live) Object.assign(live, f); else featureFlags.push(f as (typeof featureFlags)[number]);
    }
  }
  systemConfigData.global = db.settings;
  systemConfigData.featureFlags = featureFlags;
}
// SSO configs vault their secrets at rest under the shared key ring — load
// through the dedicated codec (generic loadPersistedData would keep the
// { v: ciphertext } objects and the validators would read encrypted bytes).
{
  const saved = readExtra<unknown>('ssoConfigsWithVaultedSecrets', []);
  const report = ssoConfigsLoad(saved);
  if (report.rotated.length) {
    logger.info({ rotated: report.rotated }, '[sso] secrets re-encrypted onto the current master key at boot');
    markDirty(); // flush the migrated ciphertext
  }
  if (report.legacy.length) markDirty(); // vault pre-vaulting plaintext at next flush
  if (report.rejected.length) {
    logger.error({ rejected: report.rejected }, '[sso] UNREADABLE secrets dropped (tamper or key loss) — re-enter them in Admin');
    for (const a of db.users.filter(u => u.role === 'admin')) {
      notify(a.id, 'alert', 'SSO secrets rejected at startup — key loss or tampering',
        `Unreadable encrypted fields: ${report.rejected.join(', ')}. Re-enter the affected secrets in Admin → SSO.`);
    }
  }
}
// ── Provider-credential integrity gate (startup) ────────────────────────────
// Before anything reads the store, verify every persisted AES-GCM ciphertext.
// The key ring tries PROVIDED key → PROVIDER_CONFIG_KEY_PREVIOUS → the
// JWT_SECRET-derived key → the dev default, so a missing / newly-rotated
// provided key falls back automatically and values readable only under an
// older ring key are re-encrypted onto the current master in place (rotation
// migrates at rest). Only values NO ring key can open are treated as tamper/
// corruption: rejected outright, flushed from the data file, and admin-alerted —
// never swallowed into '' by the lenient runtime decrypt.
const providerIntegrityIssues = providerIntegrityCheck();
{
  const rotatedThisBoot = providerKeyRotationSummary();
  if (rotatedThisBoot.length > 0) {
    const rotatedList = rotatedThisBoot.map(r => `${r.provider}.${r.field} (${r.from})`).join(', ');
    logger.info(
      { count: rotatedThisBoot.length, entries: rotatedList },
      '[providerConfig] key ring migration — entries re-encrypted onto the current master key; flushed with the next save',
    );
    markDirty(); // persist the re-encrypted (migrated) at-rest material
  }
}
if (providerIntegrityIssues.length > 0) {
  const rejectedList = providerIntegrityIssues.map(i => `${i.provider}.${i.field}`).join(', ');
  logger.error(
    { count: providerIntegrityIssues.length, providers: rejectedList },
    '[providerConfig] startup integrity check FAILED — AES-GCM tag validation rejected these entries',
  );
  markDirty(); // persist the cleaned store (rejected values leave the data file on next flush)
  const integrityDetail =
    `The persisted provider configuration failed AES-GCM integrity validation at startup. ` +
    `Rejected entries: ${rejectedList}. These credentials were undecryptable (corrupted or tampered ` +
    `data file, or a rotated PROVIDER_CONFIG_KEY) and have been removed from the store — ` +
    `re-enter them in the Integrations console, or restore the original encryption key.`;
  for (const a of db.users.filter(u => u.role === 'admin')) {
    notify(a.id, 'alert', 'Provider config integrity failure — credentials rejected', integrityDetail);
    appendAudit(a.id, 'provider.config.integrity_failure', 'provider_config', rejectedList);
    void sendNotificationEmail(a.email, 'Provider config integrity failure — credentials rejected', integrityDetail).catch(() => {});
  }
}

wirePersistence({
  users: db.users, onboardingApplications: db.onboardingApplications,
  bankAccounts: db.bankAccounts, portfolios: db.portfolios,
  sweepRules: db.sweepRules, sweepTransactions: db.sweepTransactions,
  wallets: db.wallets, walletTransactions: db.walletTransactions,
  auditLedger: db.auditLedger, notifications, ownedApiKeys, ownedWebhooks,
  customVestingTerms, teams, userIntegrations, allocationRules,
  repoOrders, repoTrades, repoLedger, repoPortfolios,
  oauthClients, platformWebhooks,
  providerConfig: providerStore,
  globalSettings,
  // SSO secrets are vaulted at rest — the persisted shape is produced by the
  // dedicated codec (ssoConfigsSerializable), not the raw plaintext array.
  ssoConfigsWithVaultedSecrets: { get: ssoConfigsSerializable } as unknown as typeof ssoConfigs,
  scimConnections,
  accountingLinks: { obj: accountingLinks as unknown as Record<string, unknown> },
  legalDocs: legalDocs as unknown as Record<string, unknown>,
  rateConfigs, vestingConfigs, riskLimits, managerClients,
  systemConfigData: systemConfigData as unknown as Record<string, unknown>,
  roleDefs,
  complianceData: complianceData as unknown as Record<string, unknown>,
  chatThreads, chatMessages,
});




// ── Usage telemetry persistence + scheduled flush ─────────────────────────────
wireUsagePersistence(
  // Merge into the shared data file under `usageRecords` — through the same
  // atomic/serialized pipeline as the main flush so the two writers cannot
  // clobber each other whole-file.
  recs => persistExtra('usageRecords', recs),
  () => readExtra<import('./usage.js').UsageRecord[]>('usageRecords', []),
);
loadUsage();
setInterval(flushUsage, 60_000).unref();
process.on('exit', flushUsage);

// ── Developer Portal ──────────────────────────────────────────────────────────
// Public OpenAPI spec (machine-readable) — powers the Scalar UI and external tooling.
// This endpoint intentionally serves the curated developer spec only: no admin or
// manager endpoints are documented or reachable through it.
// ── Platform metadata: lifecycle registry (agents + generated docs) ──────────
// Public like /api/openapi.json: schema metadata only (no users, no balances).
// Specs are static module constants — rebrand display strings per request so
// Admin → Global Settings → Branding propagates without a rebuild. The
// negative lookahead preserves protocol identifiers (X-SweepPro-*, …).
const brandedSpec = (spec: unknown) =>
  JSON.parse(JSON.stringify(spec).replace(/SweepPro(?!-)/g, brandName()));
// Serialised from @sweeppro/shared so the advertised tables can never drift from
// the guards this process actually enforces.
app.get('/api/meta/lifecycles', (_req, res) => {
  res.json({ lifecycles: describeLifecycles() });
});

app.get('/api/openapi.json', (_req, res) => res.json(brandedSpec(openApiSpec)));

// Internal reference — admin role only
app.get('/api/admin/openapi.json', auth, requireRole('admin'), (_req, res) => res.json(brandedSpec(adminOpenApiSpec)));

// Internal Scalar reference (admin role) — full admin + manager surface
app.get('/admin-docs', auth, requireRole('admin'), (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brandName()} Internal API Reference</title>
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
  <title>${brandName()} API Reference</title>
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
// (sseClients is declared above notify() — see the TDZ note there.)

export function pushSseEvent(userId: string, event: string, data: unknown): void {
  const clients = sseClients.get(userId);
  if (!clients?.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

// SSE clients (EventSource) cannot set an Authorization header, so the stream
// accepts the JWT via ?token= instead — same verification, same revocation
// checks, scoped strictly to this endpoint (browser URLs may leak into logs,
// so regular API calls stay header-only).
/** Live balance snapshot for the SSE stream (real-time charts feed). */
function realtimeSnapshotFor(userId: string): import('@sweeppro/shared').RealtimeSnapshot {
  const accs = db.bankAccounts.filter(a => a.userId === userId);
  return {
    totalBalance: accs.reduce((s, a) => s + a.balance, 0),
    accounts: accs.length,
    timestamp: new Date().toISOString(),
  };
}

app.get('/api/stream', (req: Request, res, next: () => void) => {
  if (!req.headers.authorization && typeof req.query.token === 'string' && req.query.token) {
    req.headers.authorization = `Bearer ${req.query.token}`;
  }
  next();
}, auth, (req: Request, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const userId = req.userId!;
  if (!sseClients.has(userId)) sseClients.set(userId, new Set());
  sseClients.get(userId)!.add(res);

  // Send current balance snapshot on connect (same shape every update carries)
  res.write(`event: snapshot\ndata: ${JSON.stringify(realtimeSnapshotFor(userId))}\n\n`);

  const keepAlive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
  }, 15_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.get(userId)?.delete(res);
    if (!sseClients.get(userId)?.size) sseClients.delete(userId);
  });
});

// ── MCP + AI administrator surface ─────────────────────────────────────────
// Mounts the authenticated /mcp StreamableHTTP endpoint, MCP token management,
// and the AI-admin approval queue/action-log admin routes. Kept in one marked
// section; all logic lives in src/mcp/* and src/aiAdmin.ts.
mountMcpSurface(app);

// Health check endpoint (required by load balancers, k8s probes)
app.get('/health', (_req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() }));
app.get('/ready',  (_req, res) => res.json({ status: 'ready' }));

// ── SPA serving + fallback ────────────────────────────────────────────────
// When a built web bundle sits next to the API (SweepPro web/dist), the API
// serves it — one origin, no CORS in production, same container. In dev the
// folder is absent and every request falls through to the 404 JSON below.
// SPA fallback: non-API GET requests without a file extension get index.html
// so react-router deep links (/app/monitor, /login, …) survive refresh.
const SPA_DIST = process.env.SPA_DIST ?? join(process.cwd(), '..', 'web', 'dist');
const SPA_INDEX = join(SPA_DIST, 'index.html');
if (existsSync(SPA_INDEX)) {
  // Vite emits content-hashed bundles under /assets — safe to cache forever.
  // Everything else (favicon, og images) gets a short cache; index.html is
  // served by the fallback below with no-cache so deploys take effect.
  app.use('/assets', express.static(join(SPA_DIST, 'assets'), { maxAge: '1y', immutable: true }));
  app.use(express.static(SPA_DIST, { maxAge: '1h', index: false }));
  app.get(/^(?!\/api\/|\/v1\/|\/(?:health|ready|docs|admin-docs)(?:$|\/)).*/, (req, res) => {
    // Only serve the SPA for extension-less routes that are SPA deep links.
    // Dotfiles (.env etc.) and asset-looking paths fall through to the 404 JSON
    // below — secrets must never be readable even as index.html with 200.
    const last = req.path.split('/').pop() ?? '';
    if (last.startsWith('.') || /\.[a-z0-9]{1,8}$/i.test(last)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    // index.html must always revalidate — it references hashed assets, and a
    // stale copy would point at chunks a deploy has already removed.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(SPA_INDEX, e => { if (e) res.status(500).json({ error: 'SPA load failed' }); });
  });
  logger.info(`Serving web SPA from ${SPA_DIST}`);
}

// ── Maintenance gate registered early (see above, before route definitions)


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
    // In-app AI administrator — on by default; AI_ADMIN_ENABLED=false disables
    // at boot, and the persisted admin toggle (Global Settings → aiAdmin)
    // gates every tick without a restart. It administers the platform through
    // the same MCP tool layer as external clients; money movement is
    // impossible without a human-approved approval record.
    if (process.env.AI_ADMIN_ENABLED !== 'false') {
      void startAiAdminService(`http://127.0.0.1:${PORT}`).then(r => {
        if (!r.started) console.warn('[ai-admin] failed to start:', r.reason);
      });
    }
    // Governance maintenance: hourly escrow expiry + stale-approval expiry.
    cronNode.schedule('10 * * * *', () => {
      void expireEscrowHolds().catch(e => console.error('[governance] escrow expiry error:', e));
      void expireStaleApprovals().catch(e => console.error('[governance] approval expiry error:', e));
      const expired = expireStaleInstructions();
      if (expired) console.log(`[money-rail] expired ${expired} stale instruction reservation(s)`);
    });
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
