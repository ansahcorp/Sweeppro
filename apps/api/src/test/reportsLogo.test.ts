// Executive-report PDF letterhead logo tests.
//
// Covers the admin logoUrl → embedded image pipeline:
//   • no logo configured           → PDF renders with the S-mark fallback
//   • data-URL PNG                 → image bytes embedded (/Subtype /Image)
//   • corrupt PNG data URL         → report still renders (S-mark fallback)
//   • SVG (not embeddable)         → S-mark fallback, no exception
//
// PDFKit natively rasterizes only JPEG/PNG, so the embed assertion looks for
// an image XObject in the PDF stream rather than parsing pixels.

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import zlib from 'node:zlib';
import request from 'supertest';
import { app } from '../index.js';
import { globalSettings } from '../store.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
let userToken = '';

// Build a genuine 2×2 RGB PNG (no fixtures): verified inline that PDFKit
// registers it as an image XObject — magic bytes alone are not enough; the
// chunk CRCs must be correct, hence the real CRC32 implementation below.
function crc32(buf: Buffer): number {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2; // 2×2, bit depth 8, RGB
const TINY_PNG: Buffer = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(Buffer.concat([Buffer.from([0, 255, 0, 0]), Buffer.from([0, 0, 0, 255])]))),
  chunk('IEND', Buffer.alloc(0)),
]);
// Sanity: decode must reconstruct PNG magic.
expect(TINY_PNG.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

const originalLogo = globalSettings.branding.logoUrl;
const originalDomain = globalSettings.branding.customDomain;

beforeAll(async () => {
  const u = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(u.status).toBe(200);
  userToken = u.body.token;
});

afterAll(() => {
  globalSettings.branding.logoUrl = originalLogo;
  globalSettings.branding.customDomain = originalDomain;
});

async function generate(): Promise<{ status: number; pdf: Buffer }> {
  const res = await request(app).post('/api/reports/generate').set(auth(userToken))
    .send({ templateId: 'monthly' });
  return { status: res.status, pdf: Buffer.from(res.body.pdfBase64 ?? '', 'base64') };
}

/** A PDF that embedded an image XObject contains /Subtype /Image
 *  (PDFKit's default ProcSet always advertises /ImageB,/ImageC,/ImageI, so
 *  those must NOT be counted — match the Subtype declaration only). */
function hasImageXObject(pdf: Buffer): boolean {
  const s = pdf.toString('latin1');
  return /\/Subtype \/Image([^A-Za-z]|$)/.test(s);
}

afterEach(() => {
  globalSettings.branding.logoUrl = originalLogo;
});

describe('report letterhead logo', () => {
  it('renders without a logo (S-mark fallback) and reports stay well-formed', async () => {
    globalSettings.branding.logoUrl = '';
    const { status, pdf } = await generate();
    expect(status).toBe(201);
    expect(pdf.length).toBeGreaterThan(1000);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(hasImageXObject(pdf)).toBe(false); // no image XObject → the drawn S-mark
  });

  it('embeds a data-URL PNG logo into the PDF', async () => {
    globalSettings.branding.logoUrl = `data:image/png;base64,${TINY_PNG.toString('base64')}`;
    const { status, pdf } = await generate();
    expect(status).toBe(201);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(hasImageXObject(pdf)).toBe(true);
  });

  it('corrupt PNG data URL degrades gracefully to the S-mark instead of failing', async () => {
    // Valid base64, invalid PNG bytes — PDFKit must reject → fallback path.
    globalSettings.branding.logoUrl = `data:image/png;base64,${Buffer.from('not a png').toString('base64')}`;
    const { status, pdf } = await generate();
    expect(status).toBe(201);
    expect(pdf.length).toBeGreaterThan(1000);
    expect(hasImageXObject(pdf)).toBe(false);
  });

  it('SVG logo URL is skipped (PDFKit cannot rasterize SVG) — no exception', async () => {
    globalSettings.branding.logoUrl = 'https://cdn.example.test/logo.svg';
    const { status, pdf } = await generate();
    expect(status).toBe(201);
    expect(pdf.length).toBeGreaterThan(1000);
    expect(hasImageXObject(pdf)).toBe(false);
  });

  it('SSRF-guarded remote fetch failure does not break report generation', async () => {
    // Resolves to a forbidden internal address → assertSafeOutboundUrl throws →
    // loadLogoImage returns null → S-mark fallback, report still 201s.
    globalSettings.branding.logoUrl = 'https://127.0.0.1/logo.png';
    const { status, pdf } = await generate();
    expect(status).toBe(201);
    expect(pdf.length).toBeGreaterThan(1000);
    expect(hasImageXObject(pdf)).toBe(false);
  });
});
