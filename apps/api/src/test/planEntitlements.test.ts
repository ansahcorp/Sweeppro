// Plan entitlements used to be a single process-wide value: `planForUser()`
// ignored its userId and returned the platform's `billing.planId`, so one user
// changing plan moved every other account's features and fee rate.
//
// Hermetic: Prisma is mocked, so this needs no database.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { rows } = vi.hoisted(() => ({ rows: new Map<string, { userId: string; planId: string }>() }));
const { state } = vi.hoisted(() => ({ state: { failLookups: false } }));

vi.mock('../prisma.js', () => ({
  prisma: {
    billingCustomer: {
      findUnique: async ({ where }: { where: { userId: string } }) => {
        if (state.failLookups) throw new Error('database unreachable');
        return rows.get(where.userId) ?? null;
      },
      upsert: async ({ where, create, update }: {
        where: { userId: string }; create: Record<string, unknown>; update: Record<string, unknown>;
      }) => {
        const existing = rows.get(where.userId);
        const row = (existing ? { ...existing, ...update } : { ...create }) as { userId: string; planId: string };
        rows.set(where.userId, row);
        return row;
      },
    },
  },
}));

import {
  featureEnabled, featuresResponse, planForUser, resolvePlan, setPlanForUser,
} from '../planFeatures.js';
import { PLANS, billing } from '../store.js';

beforeEach(() => {
  rows.clear();
  state.failLookups = false;
});

describe('per-user plan entitlements', () => {
  it('resolves each user from their own billing row', async () => {
    rows.set('u1', { userId: 'u1', planId: 'enterprise' });
    rows.set('u2', { userId: 'u2', planId: 'core' });
    expect((await planForUser('u1')).id).toBe('enterprise');
    expect((await planForUser('u2')).id).toBe('core');
  });

  it('falls back to the platform default for a user with no billing row', async () => {
    expect((await planForUser('u3')).id).toBe(billing.planId);
  });

  it('falls back when the stored plan id is unknown', async () => {
    rows.set('u4', { userId: 'u4', planId: 'platinum' });
    expect((await planForUser('u4')).id).toBe(PLANS[0].id);
  });

  it('falls back instead of failing when the lookup throws', async () => {
    state.failLookups = true;
    expect((await planForUser('u5')).id).toBe(billing.planId);
  });

  it('persists a plan change for one user without touching another', async () => {
    await setPlanForUser('u1', 'enterprise');
    await setPlanForUser('u2', 'core');
    expect((await planForUser('u1')).id).toBe('enterprise');
    expect((await planForUser('u2')).id).toBe('core');
    expect(billing.planId).toBe('professional');
  });

  it('rejects an unknown plan instead of persisting it', async () => {
    await expect(setPlanForUser('u1', 'platinum')).rejects.toThrow(/Unknown plan/);
    expect(rows.size).toBe(0);
  });

  it('gates features from the caller plan, not the platform default', async () => {
    rows.set('u1', { userId: 'u1', planId: 'core' });
    rows.set('u2', { userId: 'u2', planId: 'enterprise' });
    expect(featureEnabled(await planForUser('u1'), 'role_management')).toBe(false);
    expect(featureEnabled(await planForUser('u2'), 'role_management')).toBe(true);
  });

  it('reports the caller plan and its flags from /features', async () => {
    rows.set('u1', { userId: 'u1', planId: 'core' });
    const res = await featuresResponse('u1');
    expect(res.planId).toBe('core');
    expect(res.features.find(f => f.key === 'role_management')?.enabled).toBe(false);
  });

  it('resolves a bare plan id through one pure function', () => {
    expect(resolvePlan('enterprise').id).toBe('enterprise');
    expect(resolvePlan(undefined).id).toBe(PLANS[0].id);
    expect(resolvePlan('nonsense').id).toBe(PLANS[0].id);
  });
});
