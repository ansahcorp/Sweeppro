// The admin modal's account history: plan, role and status changes read from the
// audit ledger. Support has to be able to answer "who changed this and to what?"
// — including for rows written before the ledger stored the transition.
import { describe, expect, it } from 'vitest';
import { accountHistory, changeDetail, groupAuditByAccount, RECENT_ENTRIES_PER_ACCOUNT } from '../accountHistory.js';
import { brandName } from '../store.js';

const row = (over: Partial<Parameters<typeof accountHistory>[1][number]> = {}) => ({
  actorId: 'a1',
  action: 'user.plan.changed',
  entityId: 'u1',
  detail: changeDetail('core', 'enterprise'),
  createdAt: '2026-02-01T10:00:00.000Z',
  ...over,
});

const actorOf = (id: string) =>
  id === 'a1' ? { name: 'Grace Hopper', email: 'grace@navy.mil' } : null;

describe('accountHistory', () => {
  it('names who made a plan change and both sides of it', () => {
    const [entry] = accountHistory('u1', [row()], actorOf);
    expect(entry.kind).toBe('plan');
    expect(entry.actorName).toBe('Grace Hopper');
    expect(entry.actorEmail).toBe('grace@navy.mil');
    expect(entry.from).toBe('core');
    expect(entry.fromLabel).toBe('Core');
    expect(entry.to).toBe('enterprise');
    expect(entry.toLabel).toBe('Enterprise');
    expect(entry.at).toBe('2026-02-01T10:00:00.000Z');
  });

  it('records role changes with readable labels', () => {
    const [entry] = accountHistory('u1', [
      row({ action: 'user.role.changed', detail: changeDetail('user', 'liquidity_manager') }),
    ], actorOf);
    expect(entry.kind).toBe('role');
    expect(entry.fromLabel).toBe('User');
    expect(entry.toLabel).toBe('Liquidity Manager');
  });

  it('records status changes with readable labels', () => {
    const [entry] = accountHistory('u1', [
      row({ action: 'user.status.changed', detail: changeDetail('active', 'suspended') }),
    ], actorOf);
    expect(entry.kind).toBe('status');
    expect(entry.fromLabel).toBe('Active');
    expect(entry.toLabel).toBe('Suspended');
  });

  it('interleaves the three kinds newest first', () => {
    const history = accountHistory('u1', [
      row({ createdAt: '2026-01-01T00:00:00.000Z', detail: changeDetail('core', 'professional') }),
      row({ createdAt: '2026-03-01T00:00:00.000Z', action: 'user.role.changed', detail: changeDetail('user', 'admin') }),
      row({ createdAt: '2026-02-01T00:00:00.000Z', action: 'user.status.changed', detail: changeDetail('active', 'suspended') }),
    ], actorOf);
    expect(history.map(h => h.kind)).toEqual(['role', 'status', 'plan']);
  });

  it('keeps one-request changes in reverse write order when timestamps tie', () => {
    const at = '2026-02-01T10:00:00.000Z';
    const tied = accountHistory('u1', [
      { actorId: 'a1', action: 'user.role.changed', entityId: 'u1', detail: changeDetail('user', 'admin'), createdAt: at },
      { actorId: 'a1', action: 'user.status.changed', entityId: 'u1', detail: changeDetail('active', 'suspended'), createdAt: at },
    ], actorOf);
    expect(tied.map(h => h.kind)).toEqual(['status', 'role']);
  });

  it('ignores the generic user.updated row and other accounts', () => {
    const history = accountHistory('u1', [
      row({ action: 'user.updated' }),
      row({ entityId: 'u2' }),
      row({ createdAt: '2026-04-01T00:00:00.000Z' }),
    ], actorOf);
    expect(history).toHaveLength(1);
    expect(history[0].at).toBe('2026-04-01T00:00:00.000Z');
  });

  it('keeps entries that predate the detail column instead of dropping them', () => {
    const [entry] = accountHistory('u1', [row({ detail: null })], actorOf);
    expect(entry.actorName).toBe('Grace Hopper');
    expect(entry.from).toBeNull();
    expect(entry.to).toBeNull();
  });

  it('survives malformed detail without throwing', () => {
    const [entry] = accountHistory('u1', [row({ detail: '{not json' })], actorOf);
    expect(entry.toLabel).toBeNull();
  });

  it('does not resolve an unknown plan id to a different plan', () => {
    const [entry] = accountHistory('u1', [row({ detail: changeDetail('core', 'platinum') })], actorOf);
    expect(entry.to).toBe('platinum');
    expect(entry.toLabel).toBeNull();
  });

  it('still labels the actor when the administrator account is gone', () => {
    const [entry] = accountHistory('u1', [row({ actorId: 'deleted' })], actorOf);
    expect(entry.actorName).toBe(`A ${brandName()} administrator`);
    expect(entry.actorEmail).toBeNull();
  });
});

describe('groupAuditByAccount', () => {
  const ledgerRow = (over: Partial<Parameters<typeof groupAuditByAccount>[0][number]> = {}) => ({
    id: 'au1',
    actorId: 'a1',
    action: 'sweep.executed',
    entity: 'sweep_transaction',
    entityId: 'sw1',
    hash: 'h1',
    prevHash: 'p1',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  const directory = (id: string) => {
    const people: Record<string, { id: string; name: string; email: string }> = {
      u1: { id: 'u1', name: 'Ada', email: 'ada@acme.io' },
      u2: { id: 'u2', name: 'Bob', email: 'bob@acme.io' },
      a1: { id: 'a1', name: 'Grace', email: 'grace@navy.mil' },
    };
    return people[id] ?? null;
  };

  it('attributes user-record rows to the target and everything else to the actor', () => {
    const groups = groupAuditByAccount([
      ledgerRow({ action: 'user.role.changed', entity: 'user', entityId: 'u1', detail: changeDetail('user', 'admin') }),
      ledgerRow({ id: 'au2', actorId: 'u2', entity: 'sweep_transaction', entityId: 'sw2' }),
    ], directory);
    expect(groups.map(g => g.userId).sort()).toEqual(['u1', 'u2']);
    const u1 = groups.find(g => g.userId === 'u1');
    expect(u1?.entryCount).toBe(1);
    expect(u1?.history[0].kind).toBe('role');
    expect(u1?.history[0].toLabel).toBe('Admin');
  });

  it('keeps history scoped to the account that owns it', () => {
    const groups = groupAuditByAccount([
      ledgerRow({ action: 'user.status.changed', entity: 'user', entityId: 'u1', detail: changeDetail('active', 'suspended') }),
      ledgerRow({ id: 'au2', actorId: 'u2', entity: 'bank_account', entityId: 'ba1' }),
    ], directory);
    expect(groups.find(g => g.userId === 'u2')?.history).toEqual([]);
    expect(groups.find(g => g.userId === 'u1')?.history).toHaveLength(1);
  });

  it('orders accounts by most recent activity and their entries newest first', () => {
    const groups = groupAuditByAccount([
      ledgerRow({ id: 'old', actorId: 'u1', createdAt: '2026-01-01T00:00:00.000Z' }),
      ledgerRow({ id: 'new', actorId: 'u1', createdAt: '2026-03-01T00:00:00.000Z' }),
      ledgerRow({ id: 'mid', actorId: 'u2', createdAt: '2026-02-01T00:00:00.000Z' }),
    ], directory);
    expect(groups.map(g => g.userId)).toEqual(['u1', 'u2']);
    expect(groups[0].entries.map(e => e.id)).toEqual(['new', 'old']);
    expect(groups[0].lastAt).toBe('2026-03-01T00:00:00.000Z');
  });

  it('labels an account the directory no longer has', () => {
    const [group] = groupAuditByAccount([ledgerRow({ actorId: 'ghost' })], directory);
    expect(group.name).toBe('Unknown account');
    expect(group.email).toBeNull();
    expect(group.userId).toBe('ghost');
  });

  it('caps the recent entries but keeps the true count', () => {
    const many = Array.from({ length: RECENT_ENTRIES_PER_ACCOUNT + 5 }, (_, i) =>
      ledgerRow({ id: `x${i}`, actorId: 'u1', createdAt: new Date(Date.UTC(2026, 0, 1, i)).toISOString() }));
    const [group] = groupAuditByAccount(many, directory);
    expect(group.entryCount).toBe(RECENT_ENTRIES_PER_ACCOUNT + 5);
    expect(group.entries).toHaveLength(RECENT_ENTRIES_PER_ACCOUNT);
  });
});
