// Admin user list: support reads the plan straight off the row instead of
// querying the database. The mapping must never echo a stored plan id that no
// longer exists in the catalog.
import { describe, expect, it } from 'vitest';
import { adminPlanChange, adminUserRow, planChangeNotice, adminActorLabel } from '../adminUserPlans.js';
import { brandName } from '../store.js';

const base = {
  id: 'u1',
  name: 'Ada Lovelace',
  email: 'ada@acme.io',
  role: 'user' as const,
  organization: 'Acme',
  status: 'active' as const,
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
};

describe('adminUserRow', () => {
  it('reports the plan the account owns', () => {
    const row = adminUserRow({ ...base, billingCustomer: { planId: 'enterprise' } });
    expect(row.planId).toBe('enterprise');
    expect(row.planName.toLowerCase()).toContain('enterprise');
    expect(row.planExplicit).toBe(true);
    expect(row.createdAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('marks an account with no billing row as being on the platform default', () => {
    const row = adminUserRow({ ...base, billingCustomer: null });
    expect(row.planExplicit).toBe(false);
    expect(row.planId).toBe('professional');
  });

  it('resolves a stale stored plan id instead of echoing it', () => {
    const row = adminUserRow({ ...base, billingCustomer: { planId: 'platinum' } });
    expect(row.planId).toBe('core');
    expect(row.planExplicit).toBe(true);
  });

  it('keeps the fields the admin table already relied on', () => {
    const row = adminUserRow({ ...base, billingCustomer: null });
    expect(row).toMatchObject({
      id: 'u1',
      name: 'Ada Lovelace',
      email: 'ada@acme.io',
      role: 'user',
      organization: 'Acme',
      status: 'active',
    });
  });
});

describe('adminPlanChange', () => {
  it('accepts a plan that exists in the catalog', () => {
    expect(adminPlanChange('enterprise')).toEqual({ ok: true, planId: 'enterprise' });
  });

  it('trims surrounding whitespace', () => {
    expect(adminPlanChange('  core ')).toEqual({ ok: true, planId: 'core' });
  });

  it('rejects an unknown plan instead of storing it', () => {
    const r = adminPlanChange('platinum');
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.error).toMatch(/Unknown plan/);
  });

  it('rejects an empty or non-string plan id', () => {
    expect(adminPlanChange('').ok).toBe(false);
    expect(adminPlanChange(undefined).ok).toBe(false);
    expect(adminPlanChange({ id: 'core' }).ok).toBe(false);
  });
});

describe('planChangeNotice', () => {
  it('names the new plan, its rate and the administrator who acted', () => {
    const n = planChangeNotice({ name: 'Enterprise', feePct: 0.05 }, 'Ada Lovelace');
    expect(n.title).toBe('Plan changed to Enterprise');
    expect(n.detail).toContain('Ada Lovelace');
    expect(n.detail).toContain('Enterprise');
    expect(n.detail).toContain('0.05% per swept transaction');
    expect(n.detail).toMatch(/effective immediately/);
    expect(n.emailText).toContain('Ada Lovelace');
  });

  it('still says who acted when the administrator has no name or email', () => {
    const n = planChangeNotice({ name: 'Core', feePct: 0.15 }, adminActorLabel(null));
    expect(n.detail).toContain(`A ${brandName()} administrator`);
    expect(n.detail).toContain('Core');
  });
});

describe('adminActorLabel', () => {
  it('prefers the name and trims it', () => {
    expect(adminActorLabel({ name: '  Grace Hopper ', email: 'g@navy.mil' })).toBe('Grace Hopper');
  });

  it('falls back to the email when the name is blank', () => {
    expect(adminActorLabel({ name: '   ', email: 'ops@sweep.pro' })).toBe('ops@sweep.pro');
  });

  it('never returns an empty label', () => {
    expect(adminActorLabel(null)).toBe(`A ${brandName()} administrator`);
    expect(adminActorLabel({ name: null, email: null })).toBe(`A ${brandName()} administrator`);
  });
});
