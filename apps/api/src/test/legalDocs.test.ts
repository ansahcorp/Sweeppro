import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { LEGAL_DOC_IDS, legalDocs, type LegalDocId } from '../legalDocs.js';

// ── Legal documents CMS (/api/legal-docs + /api/admin/legal-docs/:id) ────────
// The /legal/* pages render EITHER the built-in default text (empty body) OR
// the admin-authored markdown patch — verified here, with auth + sanitization
// boundaries and the audited admin-only write path.

let userToken: string;
let adminToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  adminToken = res.body.token;

  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
});

describe('GET /api/legal-docs — public overview', () => {
  it('lists every administrable doc id with hasCustom flags (no body payloads)', async () => {
    const res = await request(app).get('/api/legal-docs');
    expect(res.status).toBe(200);
    const list = res.body as { id: string; hasCustom: boolean }[];
    expect(list.map(d => d.id)).toEqual([...LEGAL_DOC_IDS]);
    for (const d of list) expect(typeof d.hasCustom).toBe('boolean');
    // Overview must NOT leak full bodies — keep the surface small.
    expect(typeof list[0]).toBe('object');
    expect(list[0]).not.toHaveProperty('body');
  });
});

describe('GET /api/legal-docs/:id — public document', () => {
  it('serves the doc with hasCustom=false while no override exists', async () => {
    const res = await request(app).get('/api/legal-docs/terms');
    expect(res.status).toBe(200);
    const doc = res.body as { id: string; body: string; hasCustom: boolean; title: string | null };
    expect(doc.id).toBe('terms');
    expect(doc.hasCustom).toBe(false);
    expect(doc.body).toBe(legalDocs.terms.body);
  });

  it('404s unknown doc ids', async () => {
    const res = await request(app).get('/api/legal-docs/manifesto');
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/admin/legal-docs/:id — admin CMS writes', () => {
  it('requires authentication AND the admin role', async () => {
    const patchBody = { body: '## Demo\n\nNope.' };
    const unauth = await request(app).patch('/api/admin/legal-docs/privacy').send(patchBody);
    expect([401, 403]).toContain(unauth.status);
    const nonAdmin = await request(app).patch('/api/admin/legal-docs/privacy').set(auth(userToken)).send(patchBody);
    expect([401, 403]).toContain(nonAdmin.status);
  });

  it('publishes a markdown body + overrides, and the public read reflects them', async () => {
    const body = `## 1. Custom Contest\n\nThis **markdown** became the live policy — with an https://example.com/rule link.\n\n- point one\n- point two\n`;
    const res = await request(app).patch('/api/admin/legal-docs/cookies').set(auth(adminToken)).send({ title: 'Cookie Policy (Customer Edition)', updated: 'October 15, 2026', body });
    expect(res.status).toBe(200);
    const doc = res.body as { id: string; hasCustom: boolean; title: string | null; updated: string | null };
    expect(doc.hasCustom).toBe(true);
    expect(doc.title).toBe('Cookie Policy (Customer Edition)');
    expect(doc.updated).toBe('October 15, 2026');

    const pub = await request(app).get('/api/legal-docs/cookies');
    const pubDoc = pub.body as { body: string; hasCustom: boolean };
    expect(pubDoc.hasCustom).toBe(true);
    expect(pubDoc.body).toContain('markdown');
  });

  it('sanitizes overlong input instead of trusting the client', async () => {
    const res = await request(app).patch('/api/admin/legal-docs/cookies').set(auth(adminToken)).send({ body: 'x'.repeat(250_000), title: 't'.repeat(500) });
    expect(res.status).toBe(200);
    expect(legalDocs.cookies.body.length).toBeLessThanOrEqual(200_000);
    expect(legalDocs.cookies.title.length).toBeLessThanOrEqual(200);
  });

  it('rejects an empty patch', async () => {
    const res = await request(app).patch('/api/admin/legal-docs/cookies').set(auth(adminToken)).send({});
    expect(res.status).toBe(400);
  });

  it('reverts to the built-in default when the body is cleared', async () => {
    const res = await request(app).patch('/api/admin/legal-docs/cookies').set(auth(adminToken)).send({ body: '', title: '', updated: '' });
    expect(res.status).toBe(200);
    const doc = res.body as { hasCustom: boolean; title: string | null };
    expect(doc.hasCustom).toBe(false);
    expect(doc.title).toBeNull();
    expect(legalDocs.cookies.body.trim()).toBe('');
  });

  it('404s unknown doc ids without touching any state', async () => {
    const before = JSON.stringify(legalDocs);
    const res = await request(app).patch('/api/admin/legal-docs/nope').set(auth(adminToken)).send({ body: '## x' });
    expect(res.status).toBe(404);
    expect(JSON.stringify(legalDocs)).toBe(before);
  });

  it('leaves the non-admin-callable docs (terms) untouched by user-role writes', async () => {
    const res = await request(app).patch('/api/admin/legal-docs/terms').set(auth(userToken)).send({ body: '## user-crafted' });
    expect([401, 403]).toContain(res.status);
    expect(legalDocs.terms.body.trim()).toBe('');
  });
});

describe('legal docs — module sanity', () => {
  it('exposes exactly the six known doc ids as free-form text slots', () => {
    expect(LEGAL_DOC_IDS).toEqual(['terms', 'privacy', 'aml', 'dpa', 'cookies', 'security']);
    for (const id of LEGAL_DOC_IDS) {
      const s = legalDocs[id as LegalDocId];
      expect(s).toBeTruthy();
      expect(typeof s.body).toBe('string');
    }
  });
});
