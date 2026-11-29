// `health` is derived from real connection outcomes (failed sweeps, stale feeds,
// reconnect), but PATCH /api/accounts/:id used to persist any string a client
// sent — and the BankLinks badge dereferenced it unguarded.
//
// Hermetic: pure helper, no database.
import { describe, it, expect } from 'vitest';
import { BANK_ACCOUNT_EDITABLE_FIELDS, bankAccountUpdate } from '../bankAccounts.js';

describe('bank account updates', () => {
  it('refuses to accept health from a client', () => {
    const out = bankAccountUpdate({ health: 'disconnected' });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error('unreachable');
    expect(out.field).toBe('health');
    expect(out.error).toMatch(/derived/);
  });

  it('refuses an unknown health string even alongside valid fields', () => {
    const out = bankAccountUpdate({ purpose: ['source'], health: 'banana' });
    expect(out.ok).toBe(false);
  });

  it('passes the fields a connection owner may actually change', () => {
    const out = bankAccountUpdate({
      purpose: ['source', 'destination'],
      dailyTransferLimit: 5,
      monthlyTransferLimit: 6,
      singleTransferLimit: 7,
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error('unreachable');
    expect(out.data).toEqual({
      purpose: ['source', 'destination'],
      dailyTransferLimit: 5,
      monthlyTransferLimit: 6,
      singleTransferLimit: 7,
    });
  });

  it('ignores fields outside the allowlist (verified, id, balance)', () => {
    const out = bankAccountUpdate({ verified: true, id: 'x', balance: 1e9 });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error('unreachable');
    expect(out.data).toEqual({});
  });

  it('treats an omitted health as no instruction at all', () => {
    const out = bankAccountUpdate({ health: undefined, dailyTransferLimit: 3 });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error('unreachable');
    expect(out.data).toEqual({ dailyTransferLimit: 3 });
  });

  it('keeps derived and stateful fields out of the allowlist', () => {
    for (const field of ['health', 'verified', 'lastSyncAt', 'balance', 'id']) {
      expect(BANK_ACCOUNT_EDITABLE_FIELDS as readonly string[]).not.toContain(field);
    }
  });
});
