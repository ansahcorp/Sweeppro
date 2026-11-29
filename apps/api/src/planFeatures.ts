// Plan feature gating — Admin → Global Settings → Pricing toggles per plan,
// enforced server-side via requireFeature(). Default flags follow the classic
// plan ladder; missing keys default to true (fail-open for new features).
//
// Wire format: globalSettings.pricing.plans[].featureFlags
// Enforcement: PLANS (live copy) is kept in sync by the global-settings PATCH.
//
// WHICH plan a user is on lives on their own BillingCustomer row (`planId`).
// The platform-level `billing.planId` is only the default for users who have
// never chosen a plan — before this, one user changing plan silently changed
// the entitlements of every account on the platform.

import type { Request, Response, NextFunction } from 'express';
import {
  PLAN_FEATURES,
  type FeaturesResponse,
  type Plan,
  type PlanFeatureKey,
} from '@sweeppro/shared';
import { PLANS, billing } from './store.js';
import { prisma } from './prisma.js';

export const DEFAULT_FEATURE_FLAGS: Record<PlanFeatureKey, boolean> = {
  predictive_forecasting: true,
  wallet_operations: true,
  escrow_holds: true,
  beneficiary_directory: true,
  fx_quotes: true,
  alerts_engine: true,
  cash_position: true,
  csv_exports: true,
  sweep_rules: true,
  repo_trading: true,
  repo_market_data: true,
  dual_auth_approvals: true,
  audit_trail: true,
  role_management: true,
  developer_api: true,
  webhooks: true,
  sandbox_keys: true,
  integrations: true,
  executive_reports: true,
  goals: true,
  ai_concierge: true,
};

/** Pure lookup: plan id → live plan object, defaulting to the first plan. */
export function resolvePlan(planId: string | null | undefined): Plan {
  return PLANS.find(p => p.id === planId) ?? PLANS[0];
}

/**
 * Resolve the plan for ONE user from their own billing row, falling back to the
 * platform default when they have none. An unreachable database falls back too:
 * the app keeps serving on the default plan instead of failing every gated
 * route with a 500.
 */
export async function planForUser(userId: string): Promise<Plan> {
  if (!userId) return resolvePlan(billing.planId);
  let stored: string | null | undefined;
  try {
    const row = await prisma.billingCustomer.findUnique({
      where: { userId },
      select: { planId: true },
    });
    stored = row?.planId;
  } catch {
    stored = undefined;
  }
  return resolvePlan(stored ?? billing.planId);
}

/** Persist a plan change for one user. Only known plan ids are accepted. */
export async function setPlanForUser(userId: string, planId: string): Promise<Plan> {
  const plan = PLANS.find(p => p.id === planId);
  if (!plan) throw new Error(`Unknown plan '${planId}'`);
  await prisma.billingCustomer.upsert({
    where: { userId },
    create: { userId, planId: plan.id },
    update: { planId: plan.id },
  });
  return plan;
}

export function featureEnabled(plan: Plan, key: PlanFeatureKey): boolean {
  return plan.featureFlags?.[key] ?? DEFAULT_FEATURE_FLAGS[key] ?? true;
}

/** 403 middleware — feature must be enabled on the caller's own plan. */
export function requireFeature(key: PlanFeatureKey) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const plan = await planForUser(req.userId ?? '');
    if (featureEnabled(plan, key)) {
      next();
      return;
    }
    res.status(403).json({
      error: `'${PLAN_FEATURES.find(f => f.key === key)?.label ?? key}' is not available on the ${plan.name} plan. Upgrade your plan or contact support.`,
      code: 'PLAN_FEATURE_DISABLED',
      feature: key,
      plan: plan.id,
    });
  };
}

export async function featuresResponse(userId: string): Promise<FeaturesResponse> {
  const plan = await planForUser(userId);
  return {
    planId: plan.id,
    planName: plan.name,
    features: PLAN_FEATURES.map(f => ({
      key: f.key,
      label: f.label,
      description: f.description,
      enabled: featureEnabled(plan, f.key),
    })),
  };
}

/** Sync admin pricing-plan flags into the live PLANS copy (sanitized). */
export function applyPlanFeatureFlags(plans: { id: string; featureFlags?: Partial<Record<PlanFeatureKey, boolean>> }[]): void {
  for (const incoming of plans) {
    const live = PLANS.find(p => p.id === incoming.id);
    if (!live || !incoming.featureFlags) continue;
    // Only known keys with real boolean values survive.
    const clean: Partial<Record<PlanFeatureKey, boolean>> = {};
    for (const f of PLAN_FEATURES) {
      const v = (incoming.featureFlags as Record<string, unknown>)[f.key];
      if (typeof v === 'boolean') clean[f.key] = v;
    }
    live.featureFlags = { ...DEFAULT_FEATURE_FLAGS, ...live.featureFlags, ...clean };
  }
}

/**
 * GET /api/features — the caller's plan and which features are enabled.
 * Auth lives on the mounting app (this module exports handlers, not routes,
 * so both the main router and tests can mount it with their own auth).
 */
export async function handleGetFeatures(req: Request, res: Response): Promise<void> {
  res.json(await featuresResponse(req.userId!));
}

/**
 * PATCH /api/features — admin override: flips toggles on any plan and syncs
 * the live PLANS copy + globalSettings so every consumer sees the same truth.
 */
export async function handlePatchFeatures(req: Request, res: Response): Promise<void> {
  const body = req.body as { planId?: string; featureFlags?: Partial<Record<PlanFeatureKey, boolean>> };
  const planId = String(body.planId ?? '');
  const live = PLANS.find(p => p.id === planId);
  if (!live) {
    res.status(400).json({ error: 'Unknown plan' });
    return;
  }
  const flags = body.featureFlags ?? {};
  const unknown = Object.keys(flags).filter(k => !PLAN_FEATURES.some(f => f.key === k));
  if (unknown.length) {
    res.status(400).json({ error: `Unknown feature keys: ${unknown.join(', ')}` });
    return;
  }
  const nonBool = Object.values(flags).filter(v => typeof v !== 'boolean');
  if (nonBool.length) {
    res.status(400).json({ error: 'featureFlags values must be booleans' });
    return;
  }
  live.featureFlags = { ...DEFAULT_FEATURE_FLAGS, ...live.featureFlags, ...flags };

  // Keep globalSettings.pricing in sync (the settings UI reads from there).
  const { globalSettings } = await import('./store.js');
  const cfg = globalSettings.pricing.plans.find(p => p.id === planId);
  if (cfg) cfg.featureFlags = { ...live.featureFlags };

  const users = await prisma.user.count().catch(() => 0);
  res.json({ planId, featureFlags: live.featureFlags, affectedUsers: users });
}
