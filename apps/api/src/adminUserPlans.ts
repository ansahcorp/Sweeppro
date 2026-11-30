// Admin user list — which plan each account is entitled to, and changing it.
//
// Support asks "what plan is this customer on?" far more often than any other
// billing question, and it used to require reading the database by hand. The
// list endpoint joins the billing row so the answer sits in the table, and the
// detail modal can assign a plan without anyone touching SQL.
//
// `planExplicit: false` means the account has no BillingCustomer row yet and is
// falling back to the platform default — worth surfacing, because it is exactly
// what `db:backfill:billing` fixes.

import type { AdminUserRow } from '@sweeppro/shared';
import { resolvePlan } from './planFeatures.js';
import { PLANS, billing, brandName } from './store.js';

export type AdminUserSource = {
  id: string;
  name: string;
  email: string;
  role: AdminUserRow['role'];
  organization: string;
  status: AdminUserRow['status'];
  createdAt: Date;
  billingCustomer: { planId: string } | null;
};

/**
 * Shape one admin list row. Pure so the mapping is testable without a database,
 * and so the plan name always comes from the server's plan catalog rather than a
 * second, drifting copy in the web app.
 */
export function adminUserRow(u: AdminUserSource): AdminUserRow {
  const plan = resolvePlan(u.billingCustomer?.planId ?? billing.planId);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    organization: u.organization,
    status: u.status,
    createdAt: u.createdAt.toISOString(),
    planId: plan.id,
    planName: plan.name,
    planExplicit: u.billingCustomer !== null,
  };
}

export type AdminPlanChange = { ok: true; planId: string } | { ok: false; error: string };

/**
 * Validate an admin-supplied plan id against the live catalog. Anything that
 * isn't a real plan is rejected before a single row is written, so an account
 * can never be left holding an entitlement nothing can resolve.
 */
export function adminPlanChange(value: unknown): AdminPlanChange {
  const planId = typeof value === 'string' ? value.trim() : '';
  if (!planId) return { ok: false, error: 'planId is required' };
  const plan = PLANS.find(p => p.id === planId);
  if (!plan) return { ok: false, error: `Unknown plan '${planId}'` };
  return { ok: true, planId: plan.id };
}

/**
 * Human label for the administrator behind a change: their name, else their
 * email, else a neutral description. Never empty, so the owner's notice always
 * says who acted — an anonymous "your plan changed" is worse than no notice.
 */
export function adminActorLabel(actor: { name?: string | null; email?: string | null } | null | undefined): string {
  const name = (actor?.name ?? '').trim();
  if (name) return name;
  const email = (actor?.email ?? '').trim();
  if (email) return email;
  return `A ${brandName()} administrator`;
}

/**
 * Wording for the owner-facing notice when an admin assigns a plan. The owner
 * did not perform this action, so it has to name both what changed and who
 * changed it — otherwise the bell item reads exactly like the self-serve plan
 * change they would have triggered themselves. Pure, so the copy is testable
 * without a database.
 */
export function planChangeNotice(plan: { name: string; feePct: number }, actorLabel: string) {
  return {
    title: `Plan changed to ${plan.name}`,
    detail: `${actorLabel} changed your plan to ${plan.name} — feature access updated, effective immediately. Sweep pricing is a share of interest earned and is unaffected by plan changes. Contact support if you did not expect this.`,
    emailText: `${actorLabel} changed your plan to ${plan.name}.\n\nFeature access updated, effective immediately. Sweep pricing (a share of interest earned) is unaffected by plan changes.\n\nContact support if you did not expect this change.`,
  };
}
