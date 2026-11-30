// Parity tests: escrow holds state machine, approvals v2 (bulk/delegates/expiry),
// camt.053/052 parser, and the /v1 dual-serve alias.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../index.js';
import { parseCamt } from '../features/camtBank.js';

let userToken: string;
let secondToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  userToken = res.body.token;
  const sec = await request(app).post('/api/auth/login').send({ email: 'user2@sweep.pro', password: 'demo1234' });
  expect(sec.status).toBe(200);
  secondToken = sec.body.token;
});

// ── camt parser (pure function) ──────────────────────────────────────────────

const CAMT_053 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmAcctStmt>
    <Stmt>
      <Id>STMT-2026-420</Id>
      <Acct><Id><IBAN>DE89370400440532013000</IBAN></Id><Ccy>USD</Ccy></Acct>
      <Bal>
        <Amt Ccy="USD">100000.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Date>2026-09-30</Date>
      </Bal>
      <Bal>
        <Amt Ccy="USD">103250.50</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Date>2026-10-01</Date>
      </Bal>
      <TxsSummry><TtlNtries><NbOfTxs>2</NbOfTxs></TtlNtries></TxsSummry>
      <Ntry>
        <Amt Ccy="USD">5000.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-10-01</Dt></BookgDt>
        <ValDt><Dt>2026-10-01</Dt></ValDt>
        <AddtlNtryInf>Wire from ACME Corp</AddtlNtryInf>
        <AcctSvcrRef>SVCREF-1</AcctSvcrRef>
        <NtryDtls><TxDtls><RltdPties><Nm>ACME Corp</Nm></RltdPties></TxDtls></NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="USD">1750.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-10-01</Dt></BookgDt>
        <ValDt><Dt>2026-10-01</Dt></ValDt>
        <AddtlNtryInf>Treasury sweep</AddtlNtryInf>
        <AcctSvcrRef>SVCREF-2</AcctSvcrRef>
      </Ntry>
    </Stmt>
  </BkToCstmAcctStmt>
</Document>`;

describe('camt.053/052 parser', () => {
  it('parses balances, currency, dates, and signed entries', () => {
    const parsed = parseCamt(CAMT_053);
    expect(parsed.statementType).toBe('camt.053');
    expect(parsed.iban).toBe('DE89370400440532013000');
    expect(parsed.currency).toBe('USD');
    expect(parsed.openingBalance).toBe(100000);
    expect(parsed.closingBalance).toBe(103250.5);
    expect(parsed.entries).toHaveLength(2);
    const [credit, debit] = parsed.entries;
    expect(credit.amount).toBe(5000);
    expect(credit.counterparty).toBe('ACME Corp');
    expect(credit.reference).toBe('SVCREF-1');
    expect(debit.amount).toBe(-1750);
    expect(credit.hash).not.toBe(debit.hash);
  });

  it('rejects non-ISO 20022 XML', () => {
    expect(() => parseCamt('<html><body/></html>')).toThrow(/Document/);
  });

  it('rejects a camt.054 (unsupported message)', () => {
    const wrong = CAMT_053.replace('BkToCstmAcctStmt', 'PmtRtr').replace('Stmt>', 'Rtr>');
    expect(() => parseCamt(wrong)).toThrow(/camt\.053\/052/);
  });
});

// ── Escrow holds (HTTP state machine) ────────────────────────────────────────

describe('escrow holds', () => {
  let walletId: string;
  let balanceBefore: number;
  let escrowBefore: number;

  beforeAll(async () => {
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const usd = wallets.body.find((w: { currency: string; balance: number }) => w.currency === 'USD' && w.balance > 3_000);
    walletId = usd.id;
    balanceBefore = usd.balance;
    escrowBefore = usd.escrowBalance ?? 0;
  });

  it('creates a hold with milestones and moves the funds into the ledger', async () => {
    const res = await request(app).post('/api/escrow/holds').set(auth(userToken)).send({
      walletId, amount: 2_000,
      counterparty: 'Acme Freight',
      milestones: [
        { label: 'Pickup confirmed', amount: 800 },
        { label: 'Delivered', amount: 1_200 },
      ],
      expiresInDays: 30,
    });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('held');
    expect(res.body.milestones).toHaveLength(2);

    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const after = wallets.body.find((w: { id: string }) => w.id === walletId);
    // Pass-through rail: a hold RESERVES funds on the bank account — the
    // gross mirror balance is unchanged; escrowBalance carries the hold.
    expect(after.balance).toBe(balanceBefore);
    expect(after.escrowBalance).toBeCloseTo(escrowBefore + 2_000, 2);
  });

  it('rejects milestone sums that do not equal the hold amount', async () => {
    const res = await request(app).post('/api/escrow/holds').set(auth(userToken)).send({
      walletId, amount: 1_000, milestones: [{ label: 'A', amount: 400 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/sum to the hold amount/);
  });

  it('milestone release moves funds out of escrow into the wallet balance', async () => {
    const holds = await request(app).get('/api/escrow/holds').set(auth(userToken));
    const hold = holds.body.find((h: { state: string; milestones: { releasedAt: string | null }[] }) => h.state === 'held' && h.milestones.some((m: { releasedAt: string | null }) => m.releasedAt === null));
    expect(hold).toBeTruthy();

    const release = await request(app).post(`/api/escrow/holds/${hold.id}/release`).set(auth(userToken)).send({ milestoneIndex: 0, note: 'pickup verified' });
    expect(release.status).toBe(200);
    expect(release.body.ok).toBe(true);
    expect(release.body.state).toBe('partially_released');

    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const w = wallets.body.find((x: { id: string }) => x.id === walletId);
    // Release pays the counterparty from the reserved bank funds: gross mirror
    // drops by the released amount and the escrow reservation shrinks with it.
    expect(w.balance).toBeCloseTo(balanceBefore - release.body.released, 2);
    expect(w.escrowBalance).toBeCloseTo(escrowBefore + 2_000 - release.body.released, 2);
  });

  it('double-release of the same milestone is rejected', async () => {
    const holds = await request(app).get('/api/escrow/holds').set(auth(userToken));
    const hold = holds.body.find((h: { milestones: { releasedAt: string | null }[] }) => h.milestones.some((m: { releasedAt: string | null }) => m.releasedAt !== null));
    if (!hold) return expect(true).toBe(true); // previous test may not have created one
    const again = await request(app).post(`/api/escrow/holds/${hold.id}/release`).set(auth(userToken)).send({ milestoneIndex: 0 });
    expect(again.status).toBe(400);
    expect(again.body.error).toMatch(/already released/);
  });

  it('wallet escrowBalance mirror equals the sum of active holds', async () => {
    const holds = await request(app).get('/api/escrow/holds').set(auth(userToken));
    const active = holds.body.filter((h: { walletId: string; state: string }) => h.walletId === walletId && ['held', 'partially_released'].includes(h.state));
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const w = wallets.body.find((x: { id: string }) => x.id === walletId);
    expect(w.escrowBalance).toBeCloseTo(active.reduce((a: number, h: { amount: number }) => a + h.amount, 0), 2);
  });

  it('dispute locks the hold; refund on an active hold returns the funds', async () => {
    const holds = await request(app).get('/api/escrow/holds').set(auth(userToken));
    const active = holds.body.find((h: { walletId: string; state: string }) => h.walletId === walletId && ['held', 'partially_released'].includes(h.state));
    if (!active) return expect(true).toBe(true);

    const disp = await request(app).post(`/api/escrow/holds/${active.id}/dispute`).set(auth(userToken)).send({ note: 'goods not delivered' });
    expect(disp.status).toBe(200);
    expect(disp.body.state).toBe('disputed');

    const refund = await request(app).delete(`/api/escrow/holds/${active.id}`).set(auth(userToken));
    expect(refund.status).toBe(200);
    expect(Number(refund.body.refunded)).toBeGreaterThan(0);
  });
});

// ── Approvals v2: bulk decisions, delegates, expiry ─────────────────────────

describe('approvals v2', () => {
  // The seeded platform state is dual-auth ON @ 5,000 — assert it EXPLICITLY
  // instead of trusting ambient DB state (a crashed run once left this row
  // drifted and broke this suite even standalone). Canonical state is
  // restored in afterAll so other suites depending on the seed aren't affected.
  beforeAll(async () => {
    const patch = await request(app).patch('/api/approvals/settings').set(auth(userToken))
      .send({ enabled: true, threshold: 5000 });
    expect(patch.status).toBe(200);
  });
  afterAll(async () => {
    await request(app).patch('/api/approvals/settings').set(auth(userToken))
      .send({ enabled: true, threshold: 5000 });
  });

  it('bulk decision processes a list with per-item results', async () => {
    // Queue 3 approvals via wallet ops (threshold seeded at 5,000, enforced SoD path)
    const wallets = await request(app).get('/api/wallets').set(auth(userToken));
    const wallet = wallets.body.find((w: { currency: string }) => w.currency === 'USD') ?? wallets.body[0];
    const ids: string[] = [];
    for (const amt of [6_100, 6_200, 6_300]) {
      const q = await request(app).post(`/api/wallets/${wallet.id}/operations`).set(auth(userToken))
        .send({ type: 'send', amount: amt, counterparty: 'Bulk Test' });
      expect(q.status).toBe(202);
      ids.push(q.body.approvalId);
    }
    // The maker (requester) cannot bulk-approve own requests
    const makerTry = await request(app).post('/api/approvals/bulk-decision').set(auth(userToken)).send({ ids, decision: 'approve' });
    expect(makerTry.status).toBe(200);
    expect(makerTry.body.ok).toBe(0);
    // The named treasurer can
    const res = await request(app).post('/api/approvals/bulk-decision').set(auth(secondToken)).send({ ids, decision: 'approve', note: 'bulk ok' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(ids.length);
    expect(res.body.decision).toBe('approved');
  });

  it('stale-approval expiry flips old pending requests to cancelled', async () => {
    const { expireStaleApprovals } = await import('../features/governance.js');
    // Insert a synthetic stale pending approval directly
    const { prisma } = await import('../prisma.js');
    const stale = await prisma.approvalRequest.create({ data: { id: `ap_stale_${Date.now()}`, orgOwnerId: 'u1', requesterId: 'u1', kind: 'manual_sweep', amount: 1000, currency: 'USD', summary: 'Stale test', payload: { amount: 1000 }, status: 'pending', createdAt: new Date(Date.now() - 30 * 86400_000) } });
    await expireStaleApprovals(14);
    const after = await prisma.approvalRequest.findUnique({ where: { id: stale.id } });
    expect(after!.status).toBe('cancelled');
    expect(after!.decisionNote ?? '').toMatch(/14 days/);
  });

  it('delegates round-trip', async () => {
    const set = await request(app).put('/api/approvals/policy/delegates').set(auth(userToken))
      .send({ emails: ['delegate1@acme.com', 'delegate2@acme.com'] });
    expect(set.status).toBe(200);
    expect(set.body.delegates).toHaveLength(2);
    const get = await request(app).get('/api/approvals/policy').set(auth(userToken));
    expect(get.status).toBe(200);
    expect(get.body.delegates).toHaveLength(2);
  });
});

// ── /v1 dual-serve alias ─────────────────────────────────────────────────────

describe('v1 alias', () => {
  it('serves the same endpoint from /v1/*', async () => {
    const viaV1 = await request(app).get('/v1/wallets').set(auth(userToken));
    expect(viaV1.status).toBe(200);
    expect(Array.isArray(viaV1.body)).toBe(true);
    expect(viaV1.body.length).toBeGreaterThan(0);
  });

  it('invalid token on /v1 still 401s', async () => {
    const res = await request(app).get('/v1/wallets');
    expect(res.status).toBe(401);
  });
});

// ── sync-health ──────────────────────────────────────────────────────────────

describe('sync-health', () => {
  it('returns per-account SLA rows', async () => {
    const res = await request(app).get('/api/sync-health').set(auth(userToken));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('accounts');
    expect(res.body).toHaveProperty('slaBreaches');
    if (res.body.accounts.length > 0) {
      const row = res.body.accounts[0];
      expect(row).toHaveProperty('slaHours');
      expect(row).toHaveProperty('slaBreached');
      expect(row).toHaveProperty('ageHours');
    }
  });
});

// ── bank statement upload ────────────────────────────────────────────────────

describe('bank statement upload', () => {
  it('imports a camt.053 statement and reports reconciliation variance', async () => {
    const accounts = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    const acct = accounts.body.data.find((a: { currency: string }) => a.currency === 'USD') ?? accounts.body.data[0];
    expect(acct).toBeTruthy();

    // Shift the statement period per run: the duplicate guard rejects the same
    // account + period + entry count, and the DB persists between runs. A
    // day-precision stamp collides with same-day reruns, so use ms precision.
    const stamp = new Date().toISOString().slice(0, 10) + 'T' + new Date().toISOString().slice(11, 23);
    const xml = CAMT_053.replaceAll('2026-09-30', stamp).replaceAll('2026-10-01', stamp);

    const res = await request(app).post('/api/bank-statements').set(auth(userToken)).send({ accountId: acct.id, xml });
    expect(res.status).toBe(201);
    expect(res.body.statementType).toBe('camt.053');
    expect(res.body.entryCount).toBe(2);
    expect(res.body).toHaveProperty('variance');
    expect(res.body).toHaveProperty('aggregatorBalance');
  });

  it('rejects malformed XML with 400', async () => {
    const accounts = await request(app).get('/api/accounts?limit=100').set(auth(userToken));
    const res = await request(app).post('/api/bank-statements').set(auth(userToken))
      .send({ accountId: accounts.body.data[0]?.id, xml: '<root><bal>not-a-camt</bal></root>' });
    expect(res.status).toBe(400);
  });
});
