// DECIMAL contract: every numeric DB column must reach clients as a JSON
// **number**, never a string. MySQL DECIMALs intersect Prisma as Decimal.js
// objects whose toJSON is a string — any response boundary that forgets the
// conversion leaks strings into the browser, where `reduce((a, x) => a + x, 0)`
// then CONCATENATES (the "Total AUM: $9.8000001e+21" bug this suite exists to
// prevent from ever coming back).
//
// Level 1 is the pure serializer contract (toPlainJson); level 2 walks real
// HTTP responses from the money-bearing routes.

import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { toPlainJson } from '../dataLayer.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Decimal = (await import('@prisma/client/runtime/library.js') as any).Decimal;

import { app } from '../index.js';

// Shared Portfolio numeric-listing (subset is enough for the contract):
// targetApy, capacity, utilized, minInvestment, maxPerClient, managementFeePct, exitFeePct
const PORTFOLIO_NUMBERS = ['targetApy', 'capacity', 'utilized', 'minInvestment', 'maxPerClient', 'managementFeePct', 'exitFeePct'] as const;

/** Recursively assert v is a JSON number; fail with the offending path. */
function expectNumber(v: unknown, path: string): void {
  if (v === undefined || v === null) return; // nullable columns (maxPerClient)
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`DECIMAL leaked as ${typeof v} at ${path}: ${JSON.stringify(String(v)).slice(0, 80)}`);
  }
}

describe('DECIMAL→number contract', () => {
  it('toPlainJson converts Decimal at any nesting depth to a number (Date stays ISO, bigint stays string)', () => {
    const row = {
      a: new Decimal('9.80'),
      nested: { b: [new Decimal('20.00'), null], d: new Date('2026-10-10T00:00:00.000Z') },
      big: 10n ** 21n,
    };
    const out = toPlainJson(row) as { a: number; nested: { b: number[]; d: string }; big: string };
    expect(out.a).toBe(9.8);
    expect(out.nested.b[0]).toBe(20.0);
    expect(out.nested.d).toBe('2026-10-10T00:00:00.000Z');
    expect(out.big).toBe('1000000000000000000000'); // bigints stringified, NOT mangled to numbers
  });

  it('toPlainJson keeps plain objects untouched (no rate-limiting of correct callers)', () => {
    const out = toPlainJson({ s: 'text', n: 5, arr: [1, 'x'], nil: null }) as Record<string, unknown>;
    expect(out).toEqual({ s: 'text', n: 5, arr: [1, 'x'], nil: null });
  });

  it('/api/portfolios serves every DECIMAL column as a JSON number', async () => {
    const res = await request(app).get('/api/portfolios').set({ Authorization: `Bearer ${await login()}` });
    expect(res.status).toBe(200);
    const rows = res.body as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const field of PORTFOLIO_NUMBERS) {
        expectNumber(row[field], `${field} (portfolio ${String(row.id)} / ${String(row.name)})`);
      }
    }
  });

  it('/api/accounts serves the account DECIMAL columns as JSON numbers', async () => {
    const res = await request(app).get('/api/accounts?limit=100').set({ Authorization: `Bearer ${await login()}` });
    expect(res.status).toBe(200);
    for (const row of (res.body as { data: Record<string, unknown>[] }).data) {
      expectNumber(row.balance, `balance (account ${String(row.id)})`);
      expectNumber(row.dailyTransferLimit, `dailyTransferLimit (account ${String(row.id)})`);
      expectNumber(row.singleTransferLimit, `singleTransferLimit (account ${String(row.id)})`);
    }
  });
});

async function login(): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  return res.body.token as string;
}
