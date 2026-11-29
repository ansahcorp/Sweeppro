// Lifecycle registry ratchet.
//
// The registry is only worth having if it stays *complete and honest*. These
// tests fail when a state is added without presentation metadata, when a
// transition points at an unknown state, when a state becomes unreachable, or
// when the table and the Prisma enums drift apart again — the exact class of
// bug that produced the unreachable `earned` sweep status, the permanently
// empty "Pending" column, and the 8-vs-6 onboarding state mismatch.

import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  LIFECYCLES,
  describeLifecycles,
  sweepLifecycle,
  onboardingCheckLifecycle,
  onboardingDocumentLifecycle,
  teamMemberLifecycle,
  LifecycleError,
  type Lifecycle,
} from '@sweeppro/shared';
import { app } from '../index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, '../../prisma/schema.prisma'), 'utf-8');

const TONES = ['green', 'gold', 'blue', 'red', 'gray'];
const all = Object.values(LIFECYCLES) as unknown as Lifecycle<string, string>[];

/** Values of a Prisma enum, in declaration order. */
function prismaEnum(name: string): string[] {
  const match = SCHEMA.match(new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Prisma enum ${name} not found — did it get renamed?`);
  return match[1]
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('//') && !line.startsWith('@@'))
    .map(line => line.split(/\s+/)[0]);
}

describe('lifecycle registry invariants', () => {
  it('declares a non-empty, uniquely-identifiable machine for every table', () => {
    const ids = all.map(l => l.id);
    expect(ids.length).toBeGreaterThanOrEqual(15);
    expect(new Set(ids).size).toBe(ids.length);   // ids are the agent lookup key
    for (const l of all) {
      expect(l.title.length).toBeGreaterThan(0);
      expect(l.stateList.length).toBeGreaterThan(0);
    }
  });

  it('gives every state a label and a known tone', () => {
    for (const l of all) {
      for (const state of l.stateList) {
        const def = l.states[state];
        expect(def, `${l.id}.${state}`).toBeTruthy();
        expect(def.label.trim().length, `${l.id}.${state} label`).toBeGreaterThan(0);
        expect(TONES, `${l.id}.${state} tone`).toContain(def.tone);
      }
    }
  });

  it('only transitions between declared states', () => {
    for (const l of all) {
      expect(l.stateList, `${l.id} initial`).toContain(l.initial);
      for (const t of l.transitions) {
        expect(l.stateList, `${l.id} ${t.event}.to`).toContain(t.to);
        expect(t.from.length, `${l.id} ${t.event}.from`).toBeGreaterThan(0);
        for (const from of t.from) expect(l.stateList, `${l.id} ${t.event}.from`).toContain(from);
      }
    }
  });

  it('keeps terminal and legacy states consistent with the transition table', () => {
    for (const l of all) {
      for (const state of l.stateList) {
        const def = l.states[state];
        const outgoing = l.actions(state);
        if (def.terminal) expect(outgoing, `${l.id}.${state} is terminal but has outgoing events`).toHaveLength(0);
        // A state neither terminal nor legacy that nothing leaves is a trap:
        // it would strand the record with no legal next action.
        if (!def.terminal && !def.legacy) {
          expect(outgoing.length, `${l.id}.${state} is a dead end`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('reaches every non-legacy state from the initial state', () => {
    for (const l of all) {
      const seen = new Set<string>([l.initial]);
      const queue = [l.initial];
      while (queue.length) {
        const at = queue.shift()!;
        for (const action of l.actions(at)) {
          if (!seen.has(action.to)) { seen.add(action.to); queue.push(action.to); }
        }
      }
      const unreachable = l.stateList.filter(s => !seen.has(s) && !l.states[s].legacy);
      expect(unreachable, `${l.id} has unreachable states`).toEqual([]);
    }
  });

  it('exposes legal next actions and a deterministic refusal', () => {
    expect(sweepLifecycle.actions('failed').map(a => a.event)).toEqual(['retry']);
    expect(sweepLifecycle.can('returned', 'retry')).toBe(false);
    expect(sweepLifecycle.target('failed', 'retry')).toBe('swept_out');

    let thrown: unknown;
    try { sweepLifecycle.assert('returned', 'retry'); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(LifecycleError);
    const err = thrown as LifecycleError;
    expect(err.code).toBe('ILLEGAL_TRANSITION');
    expect(err.machine).toBe('sweep_transaction');
    // Message names the machine, state and legal events so an agent can retry correctly.
    expect(err.message).toContain('sweep_transaction');
    expect(err.message).toContain('returned');
    expect(err.message).toContain('terminal');
  });

  it('serialises the whole registry for agent introspection', () => {
    const described = describeLifecycles();
    expect(described.map(d => d.id)).toContain('sweep_transaction');
    const sweep = described.find(d => d.id === 'sweep_transaction')!;
    expect(sweep.states.map(s => s.state)).toContain('earned');
    expect(sweep.states.find(s => s.state === 'earned')!.legacy).toBe(true);
    expect(sweep.transitions.map(t => t.event)).toContain('retry');
  });
});

describe('secondary record lifecycles', () => {
  it('registers the checklist, document and team-seat machines', () => {
    const ids = describeLifecycles().map(d => d.id);
    expect(ids).toEqual(expect.arrayContaining(['onboarding_check', 'onboarding_document', 'team_member']));
  });

  it('only offers the verdicts a check can legally take', () => {
    expect(onboardingCheckLifecycle.actions('pending').map(a => a.event)).toEqual(['pass', 'flag', 'fail']);
    expect(onboardingCheckLifecycle.can('passed', 'pass')).toBe(false);
    expect(onboardingCheckLifecycle.target('flagged', 'fail')).toBe('failed');
    expect(onboardingCheckLifecycle.target('failed', 'retest')).toBe('pending');
  });

  it('replaces a rejected document instead of re-verifying it in place', () => {
    expect(onboardingDocumentLifecycle.can('verified', 'replace')).toBe(false);
    expect(onboardingDocumentLifecycle.target('rejected', 'replace')).toBe('pending');
    expect(onboardingDocumentLifecycle.target('pending', 'reject')).toBe('rejected');
  });

  it('keeps a team seat without access until the invite is accepted', () => {
    expect(teamMemberLifecycle.initial).toBe('invited');
    expect(teamMemberLifecycle.target('invited', 'accept')).toBe('active');
    expect(teamMemberLifecycle.state('invited')?.owner).toBe('user');
  });
});
describe('lifecycle ⇄ Prisma enum parity', () => {
  const byId = (id: string) => all.find(l => l.id === id)!;

  it('sweep statuses match SweepStatus exactly', () => {
    expect(new Set(byId('sweep_transaction').stateList)).toEqual(new Set(prismaEnum('SweepStatus')));
  });

  it('every OnboardingStatus the database can store is a declared state', () => {
    const machine = byId('onboarding_application');
    for (const value of prismaEnum('OnboardingStatus')) {
      expect(machine.stateList, `Prisma can store '${value}' but the registry cannot`).toContain(value);
    }
    // The reverse may not hold today: the shared union declares states the
    // database enum cannot store. Those must be flagged legacy so the UI never
    // offers them and this ratchet documents the gap instead of hiding it.
    const prismaSet = new Set(prismaEnum('OnboardingStatus'));
    for (const state of machine.stateList.filter(s => !prismaSet.has(s))) {
      expect(machine.states[state].legacy, `${state} is not persistable and must be legacy`).toBe(true);
    }
  });

  it('SAR statuses match SarStatus exactly', () => {
    expect(new Set(byId('suspicious_activity_report').stateList)).toEqual(new Set(prismaEnum('SarStatus')));
  });
});

describe('GET /api/meta/lifecycles', () => {
  it('is public and serves every machine', async () => {
    const res = await request(app).get('/api/meta/lifecycles').expect(200);
    expect(Array.isArray(res.body.lifecycles)).toBe(true);
    const ids: string[] = res.body.lifecycles.map((l: { id: string }) => l.id);
    expect(ids).toContain('sweep_transaction');
    expect(ids).toContain('reconciliation_exception');
    const sweep = res.body.lifecycles.find((l: { id: string }) => l.id === 'sweep_transaction');
    expect(sweep.states.map((s: { state: string }) => s.state)).toEqual(
      expect.arrayContaining(['pending', 'swept_out', 'returned', 'earned', 'failed']),
    );
    // No secrets, no entity data — it is schema metadata (see blackbox.security).
    expect(JSON.stringify(res.body)).not.toMatch(/sweeppro-webhook-secret|sk_live_|tokenHash/i);
  });

  it('is documented in the public OpenAPI spec (spec-contract ratchet)', async () => {
    const spec = await request(app).get('/api/openapi.json').expect(200);
    expect(spec.body.paths['/api/meta/lifecycles']).toBeTruthy();
  });
});
