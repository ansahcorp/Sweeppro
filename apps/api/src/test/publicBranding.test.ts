import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { globalSettings } from '../store.js';

// ── Public branding projection (GET /api/public/branding) ────────────────────
// Unauthenticated decorative projection of global branding consumed by the
// auth pages. Must expose ZERO settings beyond the curated field set, and must
// follow live admin edits so the login hero is governed by Global Settings.

let adminToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  adminToken = res.body.token;
});

describe('GET /api/public/branding — unauthenticated', () => {
  it('serves every curated field with no auth', async () => {
    const res = await request(app).get('/api/public/branding');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      platformName: expect.any(String),
      tagline: expect.any(String),
      logoUrl: expect.any(String),
      faviconUrl: expect.any(String),
      primaryColor: expect.any(String),
      accentColor: expect.any(String),
      loginHeroHeadline: expect.any(String),
      legal: expect.objectContaining({
        termsUrl: expect.any(String),
        privacyUrl: expect.any(String),
        dpaUrl: expect.any(String),
        cookieBannerEnabled: expect.any(Boolean),
      }),
    });
  });

  it('leaks no operational settings (SMTP/SMS/security/API/domain internals)', async () => {
    const res = await request(app).get('/api/public/branding');
    const b = JSON.stringify(res.body);
    const settings = globalSettings as unknown as Record<string, Record<string, unknown>>;
    // Smuggled values from the non-branding sections must never appear.
    for (const key of ['smtpHost', 'smtpUser', 'encryption', 'smsProviderName', 'ipAllowlist', 'require2fa', 'pdfPasswordProtect', 'allowedDomains', 'internalUsageCost', 'customDomainVerified'] as const) {
      for (const sec of Object.values(settings)) {
        const v = sec[key];
        if (typeof v === 'string' && v.length > 3) {
          // Non-branding strings (hosts, emails beyond support, formats) can't ride along.
          if (!['supportEmail'].includes(key)) expect(b.includes(v)).toBe(false);
        } else if (v !== undefined && typeof v !== 'object') {
          expect(b.includes(key as string)).toBe(false);
        }
      }
    }
    // Field whitelist enforced structurally.
    const allowed = new Set(['platformName', 'tagline', 'logoUrl', 'faviconUrl', 'primaryColor', 'accentColor', 'loginHeroHeadline', 'legal']);
    for (const k of Object.keys(res.body)) expect(allowed.has(k)).toBe(true);
  });

  it('follows a live admin branding edit (login hero headline changes propagate)', async () => {
    const original = globalSettings.branding.loginHeroHeadline;
    try {
      const res = await request(app).patch('/api/admin/global-settings').set(auth(adminToken)).send({ branding: { loginHeroHeadline: 'Headline from E2E test' } });
      expect(res.status).toBe(200);
      const pub = await request(app).get('/api/public/branding');
      expect(pub.body.loginHeroHeadline).toBe('Headline from E2E test');
    } finally {
      globalSettings.branding.loginHeroHeadline = original;
    }
  });
});
