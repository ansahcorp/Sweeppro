// In-app AI administrator.
//
// Runs inside apps/api behind AI_ADMIN_ENABLED=true. It is an MCP *client* of
// our own /mcp endpoint: every decision goes through the same tool layer as
// external MCP clients, over loopback HTTP with a scoped service token
// (scopes: read + write — NEVER money:write; money moves only via the
// approval-request gate, which this service triggers but cannot bypass).
//
// Brain is pluggable:
//   - LLM mode: ANTHROPIC_API_KEY / OPENAI_API_KEY / AI_ADMIN_LLM_KEY present
//     → a small planner asks the model for next actions (JSON tool calls).
//   - Default: deterministic policy engine running periodic playbooks
//     (stale onboarding nudges, reconciliation exception proposals, system
//     health alerts, sweep-failure retry proposals, weekly summary).
//
// Every action — executed, gated, skipped or failed — is written to the
// ai_admin_actions log visible in the admin portal, plus the audit ledger.

import { db, PLANS, billing, reconciliationExceptions, brandName, globalSettings } from './store.js';
import { buildSystemStatus } from './systemStatus.js';
import { mintMcpToken } from './mcp/tokens.js';
import { listApprovals, recordAiAction, type AiAdminAction } from './mcp/approvals.js';
import { logger } from './logger.js';

const POLL_MS = Math.max(60_000, (parseInt(process.env.AI_ADMIN_INTERVAL_MINUTES ?? '15', 10) || 15) * 60_000);
const MAX_LLM_ACTIONS_PER_TICK = 5;
const STALE_ONBOARDING_HOURS = 24;
const WEEKLY_SUMMARY_INTERVAL_MS = 7 * 24 * 3600_000;

interface PlannedAction { tool: string; args: Record<string, unknown>; reason: string }

let serviceToken: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let lastWeeklySummary = 0;
let lastRunAt: string | null = null;
let running = false;
let baseUrl = '';

function adminUserIds(): string[] {
  return db.users.filter(u => u.role === 'admin').map(u => u.id);
}

// ── MCP client (loopback JSON-RPC over Streamable HTTP) ──────────────────────

async function mcpCall(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!serviceToken || !baseUrl) throw new Error('AI admin transport not configured');
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${serviceToken}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
  const text = await res.text();
  // Response may be plain JSON or an SSE frame — extract the JSON-RPC payload.
  const jsonText = text.includes('data:')
    ? text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).pop() ?? text
    : text;
  const msg = JSON.parse(jsonText) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  if (msg.error) throw new Error(msg.error.message ?? 'MCP error');
  const content = msg.result?.content?.[0]?.text;
  if (msg.result?.isError) throw new Error(content ?? 'tool error');
  try { return JSON.parse(content ?? '{}') as Record<string, unknown>; } catch { return { raw: content }; }
}

async function act(playbook: string, plan: PlannedAction): Promise<void> {
  try {
    const out = await mcpCall(plan.tool, plan.args);
    const outcome: AiAdminAction['outcome'] = out.requiresApproval ? 'approval_requested' : 'executed';
    await recordAiAction({
      playbook, tool: plan.tool,
      argsSummary: JSON.stringify(plan.args).slice(0, 400),
      outcome,
      detail: out.requiresApproval ? `approval ${out.approvalId} pending` : 'ok',
    });
  } catch (e) {
    await recordAiAction({
      playbook, tool: plan.tool,
      argsSummary: JSON.stringify(plan.args).slice(0, 400),
      outcome: 'error',
      detail: e instanceof Error ? e.message.slice(0, 300) : 'unknown error',
    });
    logger.warn({ err: e, playbook, tool: plan.tool }, 'ai-admin action failed');
  }
}

// ── Deterministic policy engine ─────────────────────────────────────────────

async function playbookOnboardingNudges(): Promise<void> {
  const cutoff = Date.now() - STALE_ONBOARDING_HOURS * 3600_000;
  const stale = db.onboardingApplications.filter(a =>
    a.submittedAt && !['approved', 'rejected'].includes(a.status) && Date.parse(a.submittedAt) < cutoff);
  for (const app of stale.slice(0, 10)) {
    for (const adminId of adminUserIds()) {
      await act('onboarding_nudge', {
        tool: 'notify_user',
        args: { userId: adminId, kind: 'compliance', title: `Stale onboarding case ${app.id}`, detail: `${app.status} since ${app.submittedAt} — review in the KYC queue.` },
        reason: 'Periodic stale-case sweep',
      });
    }
  }
}

async function playbookReconciliation(): Promise<void> {
  const open = reconciliationExceptions.filter(e => e.status === 'open' || e.status === 'in_review');
  for (const ex of open.slice(0, 10)) {
    for (const adminId of adminUserIds()) {
      await act('reconciliation_review', {
        tool: 'notify_user',
        args: {
          userId: adminId, kind: 'alert',
          title: `Reconciliation exception ${ex.id} (${ex.status})`,
          detail: `${ex.kind}: expected ${ex.expected} ${ex.currency}, actual ${ex.actual} — variance ${ex.variance}. ${ex.detail}`,
        },
        reason: 'Exception queue monitoring',
      });
    }
  }
}

async function playbookSystemHealth(): Promise<void> {
  const status = await buildSystemStatus().catch(() => null);
  if (!status) return;
  const degraded = JSON.stringify(status).match(/degraded|down|unhealthy/gi);
  if (degraded && degraded.length > 0) {
    for (const adminId of adminUserIds()) {
      await act('health_alert', {
        tool: 'notify_user',
        args: { userId: adminId, kind: 'alert', title: 'System health degradation detected', detail: `AI administrator observed ${degraded.length} degraded signal(s) in the system status report.` },
        reason: 'Subsystem health monitoring',
      });
    }
  }
}

async function playbookSweepFailures(): Promise<void> {
  const recent = db.sweepTransactions.filter(t => t.status === 'failed')
    .sort((a, b) => String(b.sweptOutAt ?? '').localeCompare(String(a.sweptOutAt ?? ''))).slice(0, 5);
  for (const tx of recent) {
    await act('sweep_failure_review', {
      tool: 'sweep_retry',
      args: { userId: tx.userId, sweepId: tx.id, reason: `Failed sweep ${tx.id} (${tx.amount}) detected by AI administrator — retry proposed for approval.` },
      reason: 'Failed sweep remediation',
    });
  }
}

async function playbookWeeklySummary(): Promise<void> {
  if (Date.now() - lastWeeklySummary < WEEKLY_SUMMARY_INTERVAL_MS) return;
  lastWeeklySummary = Date.now();
  const plan = PLANS.find(p => p.id === billing.planId);
  const pending = (await listApprovals('pending')).length;
  const sweeps7d = db.sweepTransactions.filter(t => t.sweptOutAt && Date.now() - Date.parse(t.sweptOutAt) < 7 * 86400_000);
  const volume = sweeps7d.reduce((s, t) => s + t.amount, 0);
  const interest = sweeps7d.reduce((s, t) => s + (t.interestAmount ?? 0), 0);
  for (const adminId of adminUserIds()) {
    await act('weekly_summary', {
      tool: 'notify_user',
      args: {
        userId: adminId, kind: 'report',
        title: 'AI administrator weekly summary',
        detail: `Plan: ${plan?.name ?? billing.planId}. Sweeps (7d): ${sweeps7d.length}, volume ${volume.toLocaleString()}, interest ${interest.toFixed(2)}. Pending AI approvals: ${pending}. Open reconciliation exceptions: ${reconciliationExceptions.filter(e => e.status === 'open' || e.status === 'in_review').length}.`,
      },
      reason: 'Weekly operations summary',
    });
  }
}

async function runPolicyEngine(): Promise<void> {
  await playbookOnboardingNudges();
  await playbookReconciliation();
  await playbookSystemHealth();
  await playbookSweepFailures();
  await playbookWeeklySummary();
}

// ── LLM planner (optional) ──────────────────────────────────────────────────

async function llmKey(): Promise<{ provider: 'anthropic' | 'openai'; key: string } | null> {
  const anthropic = process.env.AI_ADMIN_LLM_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (anthropic) return { provider: 'anthropic', key: anthropic };
  const openai = process.env.OPENAI_API_KEY;
  if (openai) return { provider: 'openai', key: openai };
  return null;
}

/** Ask the configured LLM for a bounded set of tool calls; falls back to the
 *  policy engine when no key is configured or the model output is unusable. */
async function runLlmPlanner(): Promise<void> {
  const cred = await llmKey();
  if (!cred) return runPolicyEngine();

  const context = {
    now: new Date().toISOString(),
    pendingApprovals: (await listApprovals('pending')).length,
    openReconciliation: reconciliationExceptions.filter(e => e.status === 'open' || e.status === 'in_review').length,
    failedSweeps: db.sweepTransactions.filter(t => t.status === 'failed').length,
    staleOnboarding: db.onboardingApplications.filter(a => a.submittedAt && !['approved', 'rejected'].includes(a.status) && Date.now() - Date.parse(a.submittedAt) > STALE_ONBOARDING_HOURS * 3600_000).length,
    plan: billing.planId,
  };
  const prompt = `You are the AI administrator of ${brandName()}, a fintech sweep/liquidity platform. ` +
    `You may call read/write tools freely; money tools only create approval requests. ` +
    `Current state: ${JSON.stringify(context)}. ` +
    `Respond with ONLY a JSON array of up to ${MAX_LLM_ACTIONS_PER_TICK} objects ` +
    `{tool, args, reason} — e.g. [{"tool":"notify_user","args":{"userId":"a1","title":"...","detail":"..."},"reason":"..."}]. ` +
    `Prefer notify_user for alerts and sweep_retry proposals for failed sweeps.`;

  try {
    let text = '';
    if (cred.provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': cred.key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.AI_ADMIN_MODEL ?? 'claude-sonnet-4-5', max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await res.json() as { content?: { text?: string }[] };
      text = json.content?.map(c => c.text ?? '').join('') ?? '';
    } else {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cred.key}` },
        body: JSON.stringify({ model: process.env.AI_ADMIN_MODEL ?? 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await res.json() as { choices?: { message?: { content?: string } }[] };
      text = json.choices?.[0]?.message?.content ?? '';
    }
    const match = text.match(/\[[\s\S]*\]/);
    const plans = match ? JSON.parse(match[0]) as PlannedAction[] : [];
    for (const p of plans.slice(0, MAX_LLM_ACTIONS_PER_TICK)) {
      if (!p || typeof p.tool !== 'string' || typeof p.args !== 'object') continue;
      await act('llm_planner', { tool: p.tool, args: p.args ?? {}, reason: String(p.reason ?? 'LLM-planned action').slice(0, 500) });
    }
    if (plans.length === 0) await runPolicyEngine();
  } catch (e) {
    logger.warn({ err: e }, 'ai-admin LLM planner failed — falling back to policy engine');
    await runPolicyEngine();
  }
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

async function tick(): Promise<void> {
  // Admin-console kill switch (Global Settings → aiAdmin.enabled) — checked
  // every tick so toggling takes effect without a restart.
  if (globalSettings.aiAdmin?.enabled === false) return;
  if (running) return;
  running = true;
  try {
    lastRunAt = new Date().toISOString();
    if (await llmKey()) await runLlmPlanner(); else await runPolicyEngine();
  } catch (e) {
    logger.error({ err: e }, 'ai-admin tick failed');
  } finally {
    running = false;
  }
}

/** Start the service. Mints a scoped service token (read+write, never
 *  money:write) and schedules periodic ticks. Idempotent. */
export async function startAiAdminService(apiBaseUrl: string): Promise<{ started: boolean; reason?: string }> {
  if (timer) return { started: true };
  baseUrl = apiBaseUrl.replace(/\/$/, '');
  try {
    const { token } = await mintMcpToken({
      label: 'ai-admin-service',
      scopes: ['read', 'write'],
      createdBy: 'system:ai_admin',
    });
    serviceToken = token; // held in memory only — never persisted or logged
  } catch (e) {
    logger.error({ err: e }, 'ai-admin: failed to mint service token');
    return { started: false, reason: 'token mint failed' };
  }
  timer = setInterval(() => { void tick(); }, POLL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  logger.info({ intervalMs: POLL_MS, brain: (await llmKey()) ? 'llm' : 'policy-engine' }, 'AI administrator started');
  // First tick shortly after boot so the queue is reviewed promptly.
  const boot = setTimeout(() => { void tick(); }, 15_000);
  if (typeof boot.unref === 'function') boot.unref();
  return { started: true };
}

export function aiAdminStatus() {
  return {
    enabled: !!timer && globalSettings.aiAdmin?.enabled !== false,
    serviceRunning: !!timer,
    adminEnabled: globalSettings.aiAdmin?.enabled !== false,
    running,
    lastRunAt,
    intervalMinutes: POLL_MS / 60_000,
  };
}
