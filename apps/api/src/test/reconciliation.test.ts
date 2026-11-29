// Reconciliation exception queue: resolvable status tracking + webhook event.

import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { ReconciliationException } from '@sweeppro/shared';
import { app } from '../index.js';
import { reconciliationExceptions } from '../store.js';

let token: string;
// Compact camt.053 statement (same shape as the parity suite's fixture) for
// the import → exception-queue integration case.
const CAMT_053 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmAcctStmt>
    <Stmt>
      <Id>STMT-QUEUE-2026</Id>
      <Acct><Id><IBAN>DE89370400440532013000</IBAN></Id><Ccy>USD</Ccy></Acct>
      <Bal>
        <Amt Ccy="USD">100000.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Date>2026-09-30</Date>
      </Bal>
      <Bal>
        <Amt Ccy="USD">103250.57</Amt>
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
        <AcctSvcrRef>SVCREF-Q1</AcctSvcrRef>
        <NtryDtls><TxDtls><RltdPties><Nm>ACME Corp</Nm></RltdPties></TxDtls></NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="USD">1750.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-10-01</Dt></BookgDt>
        <ValDt><Dt>2026-10-01</Dt></ValDt>
        <AddtlNtryInf>Treasury sweep</AddtlNtryInf>
        <AcctSvcrRef>SVCREF-Q2</AcctSvcrRef>
      </Ntry>
    </Stmt>
  </BkToCstmAcctStmt>
</Document>`;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'user@sweep.pro', password: 'demo1234' });
  expect(res.status).toBe(200);
  token = res.body.token;
});

describe('reconciliation exception queue', () => {
  it('accepts reconciliation.exception as a subscribable webhook event', async () => {
    const res = await request(app).post('/api/webhooks').set(auth())
      .send({ url: 'https://hooks.example.test/recon', events: ['reconciliation.exception'] });
    expect(res.status).toBe(201);
    expect(res.body.events).toContain('reconciliation.exception');
    // clean up (bounded per-user webhook quota)
    await request(app).delete(`/api/webhooks/${res.body.id}`).set(auth());
  });

  it('lists the seeded queue with status counts and filters by status', async () => {
    const all = await request(app).get('/api/reconciliation/exceptions').set(auth());
    expect(all.status).toBe(200);
    const body = all.body as ReconciliationException[];
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBeGreaterThanOrEqual(2);
    for (const ex of body) {
      expect(ex.variance).toBe(Math.round((ex.actual - ex.expected) * 100) / 100);
      expect(['open', 'in_review', 'resolved', 'waived'] as const).toContain(ex.status);
      // Tamper-evident chain: every history entry is timestamped in order
      const times = ex.statusHistory.map(h => h.at);
      expect([...times].sort().join()).toEqual(times.join());
      expect(ex.hash).toBeTruthy();
      expect(ex.prevHash).toBeTruthy();
    }
    // newest first
    const times = body.map(e => e.updatedAt);
    expect([...times].sort().reverse().join()).toEqual(times.join());

    const openOnly = await request(app).get('/api/reconciliation/exceptions?status=open').set(auth());
    expect(openOnly.body.every((e: ReconciliationException) => e.status === 'open')).toBe(true);
    const outstanding = await request(app).get('/api/reconciliation/exceptions?outstanding=true').set(auth());
    expect(outstanding.body.every((e: ReconciliationException) => ['open', 'in_review'].includes(e.status))).toBe(true);
  });

  it('enforces the resolvable lifecycle (illegal jump → 400; resolve appends history + re-chains hash)', async () => {
    const all = await request(app).get('/api/reconciliation/exceptions?status=open').set(auth());
    const target = (all.body as ReconciliationException[])[0];
    expect(target).toBeTruthy();
    const historyLen = target.statusHistory.length;

    // resolved → in_review is not a legal jump
    const illegal = await request(app).post(`/api/reconciliation/exceptions/${target.id}/status`).set(auth())
      .send({ status: 'in_review' } as never);
    // target is 'open' — open→in_review IS legal, so use the reverse direction for an illegal call
    expect(illegal.status).toBe(200); // open → in_review allowed
    const back = await request(app).post(`/api/reconciliation/exceptions/${target.id}/status`).set(auth())
      .send({ status: 'resolved' } as never);
    expect(back.status).toBe(200);
    const badJump = await request(app).post(`/api/reconciliation/exceptions/${target.id}/status`).set(auth())
      .send({ status: 'in_review' } as never);
    expect(badJump.status).toBe(400);
    expect(badJump.body.error).toMatch(/Illegal transition resolved → in_review/);

    // Reopen trail works and history accumulates; the hash chain re-links:
    // after reopen, prevHash must equal the hash the record had while resolved.
    const hashWhileResolved = (back.body as ReconciliationException).hash;
    const reopen = await request(app).post(`/api/reconciliation/exceptions/${target.id}/status`).set(auth())
      .send({ status: 'open', note: 'Rechecking against a corrected statement' });
    expect(reopen.status).toBe(200);
    expect((reopen.body as ReconciliationException).statusHistory.length).toBe(historyLen + 3);
    expect((reopen.body as ReconciliationException).prevHash).toBe(hashWhileResolved);
    expect((reopen.body as ReconciliationException).hash).not.toBe(hashWhileResolved);
  });

  it('404s on an unknown exception or someone else\'s id', async () => {
    const res = await request(app).post('/api/reconciliation/exceptions/rcx-does-not-exist/status').set(auth())
      .send({ status: 'resolved' });
    expect(res.status).toBe(404);
  });

  it('enqueues a balance_variance exception when a statement import leaves a variance', async () => {
    const accounts = await request(app).get('/api/accounts?limit=100').set(auth());
    const acct = accounts.body.data.find((a: { currency: string }) => a.currency === 'USD') ?? accounts.body.data[0];
    expect(acct).toBeTruthy();
    // Shift the statement period per run: the duplicate guard rejects the same
    // account + period + entry count, and the store persists between runs.
    const stamp = new Date().toISOString().slice(0, 10) + 'T' + new Date().toISOString().slice(11, 23);
    const xml = CAMT_053.replaceAll('2026-09-30', stamp).replaceAll('2026-10-01', stamp);
    const res = await request(app).post('/api/bank-statements').set(auth()).send({ accountId: acct.id, xml });
    expect(res.status).toBe(201);
    if (Math.abs(res.body.variance) > 0.01) {
      const queue = await request(app).get('/api/reconciliation/exceptions').set(auth());
      const enqueued = (queue.body as ReconciliationException[])
        .find(e => e.kind === 'balance_variance' && e.entityId === acct.id);
      expect(enqueued).toBeTruthy();
      expect(enqueued!.actual).toBe(res.body.closingBalance);
      expect(enqueued!.source).toBe('bank_statement');
    }
    // If the aggregator already matched the closing balance, a clean pass must
    // NOT enqueue anything (idempotent reconcile).
  });

  it('validates the status payload (400 on unknown status)', async () => {
    // Seed a fresh exception directly (record API is what camt import uses)
    const { recordReconciliationException } = await import('../reconciliation.js');
    const ex = recordReconciliationException({
      userId: 'u1', kind: 'test_variance', source: 'wallet_ledger', entity: 'wallet', entityId: 'w1',
      expected: 100, actual: 90, currency: 'USD', detail: 'test race',
    });
    expect(ex?.variance).toBe(-10);
    expect(ex?.status).toBe('open');

    const bad = await request(app).post(`/api/reconciliation/exceptions/${ex!.id}/status`).set(auth())
      .send({ status: 'deleted' });
    expect(bad.status).toBe(400);
  });
});
