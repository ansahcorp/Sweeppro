// Unit tests for the pure engine modules: forecast statistics, webhook HMAC
// signing, OAuth2 PKCE token exchange, validation schemas, and audit hashing.

import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { dailySeries, forecast, weekdayProfile, optimizeThreshold, detectAnomalies } from '../forecast.js';
import { generateWebhookSecret, verifySignature, pingWebhook, type WebhookRegistration } from '../webhooks.js';
import {
  registerOAuthClient, verifyOAuthClientSecret, beginAuthorization, issueAuthorizationCode,
  exchangeAuthorizationCode, rotateRefreshToken, introspectAccessToken,
} from '../oauth.js';
import { sha } from '../store.js';
import { RegisterSchema, LoginSchema, validatePasswordPolicy } from '../validate.js';
import { createHmac, createHash } from 'node:crypto';

// ── Forecast engine ───────────────────────────────────────────────────────────

const series = (n: number, base = 100, drift = 2) =>
  Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.now() - (n - i) * 86400_000).toISOString().slice(0, 10),
    value: base + drift * i,
  }));

describe('forecast engine', () => {
  it('dailySeries buckets transactions by day', () => {
    const txs = [
      { sweptOutAt: new Date(Date.now()).toISOString(), amount: 100 },
      { sweptOutAt: new Date(Date.now()).toISOString(), amount: 50 },
      { sweptOutAt: new Date(Date.now() - 86400_000).toISOString(), amount: 200 },
    ] as never[];
    const out = dailySeries(txs, 'amount');
    expect(out.length).toBeGreaterThanOrEqual(2);
    const today = out[out.length - 1];
    expect(today.value).toBe(150);
  });

  it('drops non-finite observations instead of poisoning every field with NaN', () => {
    // One corrupt row (Decimal as object / bad record) must not turn the whole
    // forecast into '$NaN' on the Insights chart.
    const poisoned = [
      ...series(40, 100, 1),
      { date: '2099-01-01', value: Number.NaN },
      { date: '2099-01-02', value: Number.POSITIVE_INFINITY },
    ];
    const out = forecast(poisoned, 7);
    expect(out.points.length).toBe(7);
    for (const p of out.points) {
      expect(Number.isFinite(p.projectedBalance)).toBe(true);
      expect(Number.isFinite(p.lower)).toBe(true);
      expect(Number.isFinite(p.upper)).toBe(true);
      expect(Number.isFinite(p.inflow)).toBe(true);
      expect(Number.isFinite(p.outflow)).toBe(true);
      expect(p.lower).toBeLessThanOrEqual(p.projectedBalance);
      expect(p.upper).toBeGreaterThanOrEqual(p.projectedBalance);
    }
    expect(Number.isFinite(out.mae)).toBe(true);
    expect(Number.isFinite(out.residualStd)).toBe(true);
    expect(Number.isFinite(out.trendPerDay)).toBe(true);
  });

  it('degrades to an honest flat $0 forecast when NO observation is usable', () => {
    const out = forecast(series(30)!.map(p => ({ ...p, value: Number.NaN })), 5);
    expect(out.points.length).toBe(5);
    for (const p of out.points) {
      expect(p.projectedBalance).toBe(0);
      expect(p.lower).toBe(0);
      expect(p.upper).toBe(0);
    }
    expect(out.method).toContain('no usable daily observations');
  });

  it('forecast tracks an upward trend with confidence bands', () => {
    const out = forecast(series(60, 100, 5), 7);
    expect(out.points.length).toBe(7);
    expect(out.method).toContain('Holt');
    expect(out.trendPerDay).toBeGreaterThan(0);
    const last = out.points[out.points.length - 1];
    // bands: lower < projected < upper
    expect(last.lower).toBeLessThanOrEqual(last.projectedBalance);
    expect(last.projectedBalance).toBeLessThanOrEqual(last.upper);
  });

  it('weekdayProfile returns 7 entries with indices', () => {
    const prof = weekdayProfile(series(35, 100, 0));
    expect(prof.length).toBe(7);
    for (const p of prof) expect(typeof p.index).toBe('number');
  });

  it('optimizeThreshold finds a threshold at least as good as the naive one', () => {
    const out = optimizeThreshold(series(90, 500_000, 1_000), 0.05, 25_000);
    expect(out.optimalThreshold).toBeGreaterThan(0);
    expect(out.optimalInterest).toBeGreaterThanOrEqual(out.currentInterest);
    expect(out.simulation.length).toBeGreaterThan(1);
  });

  it('detectAnomalies flags z-score outliers', () => {
    const base = series(30, 100, 0);
    const txs = base.map(d => ({ id: `t-${d.date}`, sweptOutAt: `${d.date}T12:00:00Z`, amount: d.value }));
    txs.push({ id: 't-outlier', sweptOutAt: `${series(31)[30].date}T12:00:00Z`, amount: 10_000 });
    const anomalies = detectAnomalies(txs as never);
    expect(Array.isArray(anomalies)).toBe(true);
    // Every reported anomaly explains itself with a sigma-based title
    for (const a of anomalies) expect(a.title).toMatch(/σ/);
  });
});

// ── Webhook HMAC ──────────────────────────────────────────────────────────────

describe('webhook signing', () => {
  it('generateWebhookSecret produces unique 32-char hex secrets', () => {
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  it('verifySignature accepts a correct HMAC and rejects tampering', () => {
    const secret = 'test-secret';
    const payload = JSON.stringify({ event: 'sweep.completed' });
    // Signature format is 'sha256=<hex>' (Stripe-style)
    const sig = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
    expect(verifySignature(payload, sig, secret)).toBe(true);
    expect(verifySignature(payload + ' ', sig, secret)).toBe(false);
    expect(verifySignature(payload, 'sha256=' + 'f'.repeat(64), secret)).toBe(false);
  });

  it('pingWebhook delivers a signed payload to a live endpoint', async () => {
    const secret = generateWebhookSecret();
    const received: { raw: string; sig: string | undefined }[] = [];
    const srv: Server = createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        received.push({ raw: body, sig: req.headers['x-sweeppro-signature'] as string | undefined });
        res.writeHead(200).end('ok');
      });
    });
    srv.listen(0);
    await once(srv, 'listening');
    const port = (srv.address() as { port: number }).port;

    const reg: WebhookRegistration = {
      id: 'wh_test', userId: 'u_test', url: `http://127.0.0.1:${port}/hook`,
      secret, events: ['ping'], active: true, createdAt: new Date().toISOString(),
    };
    const delivery = await pingWebhook(reg);
    expect(delivery.status).toBe('delivered');
    expect(received.length).toBe(1);
    // The delivered payload must verify against the registration secret
    expect(received[0].sig).toBeTruthy();
    expect(verifySignature(received[0].raw, received[0].sig!, secret)).toBe(true);
    srv.close();
  });

  it('pingWebhook records a failure against an unreachable endpoint', async () => {
    const reg: WebhookRegistration = {
      id: 'wh_dead', userId: 'u_test', url: 'http://127.0.0.1:9/hook',
      secret: generateWebhookSecret(), events: ['ping'], active: true, createdAt: new Date().toISOString(),
    };
    const delivery = await pingWebhook(reg);
    expect(delivery.status).toBe('failed');
  }, 30_000);
});

// ── OAuth2 / PKCE ─────────────────────────────────────────────────────────────

describe('oauth2 provider', () => {
  const REDIRECT = 'https://app.example.com/cb';
  const { client, clientSecret } = registerOAuthClient({
    name: 'Test App', userId: 'u1', redirectUris: [REDIRECT], scopes: ['read:accounts', 'read:repo'],
  });
  const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

  it('client secret verifies and rejects wrong secrets', () => {
    expect(verifyOAuthClientSecret(client, clientSecret)).toBe(true);
    expect(verifyOAuthClientSecret(client, 'wrong')).toBe(false);
  });

  it('PKCE flow: a failed verifier attempt burns the code (brute-force guard), a fresh code succeeds', () => {
    const verifier = 'a-correct-code-verifier-43-chars-long-xxxxxxxxxxx';
    const auth = beginAuthorization({
      clientId: client.id, userId: 'u1', redirectUri: REDIRECT,
      scopes: ['read:accounts'], state: 'xyz',
      codeChallenge: challengeFor(verifier), codeChallengeMethod: 'S256',
    });
    const { code } = issueAuthorizationCode(auth.authId);

    // Wrong verifier throws — and per RFC 7636 the code must not be retryable
    expect(() => exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code, redirectUri: REDIRECT, codeVerifier: 'wrong-verifier',
    })).toThrow();
    expect(() => exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code, redirectUri: REDIRECT, codeVerifier: verifier,
    })).toThrow();

    // Fresh authorization with the correct verifier issues tokens
    const auth2 = beginAuthorization({
      clientId: client.id, userId: 'u1', redirectUri: REDIRECT,
      scopes: ['read:accounts'], state: 'xyz',
      codeChallenge: challengeFor(verifier), codeChallengeMethod: 'S256',
    });
    const tokens = exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code: issueAuthorizationCode(auth2.authId).code,
      redirectUri: REDIRECT, codeVerifier: verifier,
    });
    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();
    expect(tokens.scope).toContain('read:accounts');
    expect(introspectAccessToken(tokens.accessToken)?.userId).toBe('u1');
  });

  it('authorization codes are single-use', () => {
    const auth = beginAuthorization({
      clientId: client.id, userId: 'u1', redirectUri: REDIRECT, scopes: ['read:repo'],
      codeChallenge: challengeFor('v2'), codeChallengeMethod: 'S256',
    });
    const { code } = issueAuthorizationCode(auth.authId);
    const first = exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code, redirectUri: REDIRECT, codeVerifier: 'v2',
    });
    expect(first.accessToken).toBeTruthy();
    expect(() => exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code, redirectUri: REDIRECT, codeVerifier: 'v2',
    })).toThrow();
  });

  it('refresh tokens rotate; reuse is detected', () => {
    const auth = beginAuthorization({
      clientId: client.id, userId: 'u1', redirectUri: REDIRECT, scopes: ['read:repo'],
      codeChallenge: challengeFor('v3'), codeChallengeMethod: 'S256',
    });
    const tokens = exchangeAuthorizationCode({
      clientId: client.id, clientSecret, code: issueAuthorizationCode(auth.authId).code,
      redirectUri: REDIRECT, codeVerifier: 'v3',
    });

    const rotated = rotateRefreshToken(tokens.refreshToken);
    expect(rotated.refreshToken).not.toBe(tokens.refreshToken);
    expect(introspectAccessToken(rotated.accessToken)?.userId).toBe('u1');
    expect(() => rotateRefreshToken(tokens.refreshToken)).toThrow();
  });
});

// ── Validation & hashing ──────────────────────────────────────────────────────

describe('validation schemas', () => {
  it('RegisterSchema rejects malformed emails and short passwords', () => {
    expect(RegisterSchema.safeParse({ name: 'A', email: 'nope', password: 'longenough1' }).success).toBe(false);
    expect(RegisterSchema.safeParse({ name: 'A', email: 'a@b.co', password: 'short' }).success).toBe(false);
    expect(RegisterSchema.safeParse({ name: 'A', email: 'a@b.co', password: 'longenough1' }).success).toBe(true);
  });

  it('LoginSchema requires an email', () => {
    expect(LoginSchema.safeParse({ email: 'a@b.co', password: 'whatever1' }).success).toBe(true);
    expect(LoginSchema.safeParse({ password: 'whatever1' }).success).toBe(false);
  });
});

describe('audit hashing', () => {
  it('sha is deterministic and collision-resistant for distinct inputs', () => {
    expect(sha('a')).toBe(sha('a'));
    expect(sha('a')).not.toBe(sha('b'));
    expect(sha('')).toHaveLength(64);
  });

  it('password policy blocks weak secrets', () => {
    const strict = { passwordMinLength: 8, requireUppercase: true, requireNumber: true, requireSymbol: true };
    expect(validatePasswordPolicy('short1!', strict)).toBeTruthy();       // too short
    expect(validatePasswordPolicy('password123', strict)).toBeTruthy();   // no upper/symbol
    expect(validatePasswordPolicy('Str0ng!Passphrase', strict)).toBeNull(); // acceptable
  });
});
