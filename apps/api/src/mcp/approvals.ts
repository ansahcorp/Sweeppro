// AI-administrator approval gate.
//
// Money-risk MCP tool calls made by the in-app AI administrator never execute
// directly. They are recorded here as AiApprovalRequest rows; a human admin
// approves or denies them in the admin portal, and an approved request is
// executed exactly once through the same tool layer (with a human actor that
// holds money:write scope).
//
// Persistence: kv-backed (PlatformSetting row when MySQL is up, JSON file /
// memory fallback otherwise) so approvals survive restarts. The in-memory
// array is the synchronous read path.

import { kvGet, kvSet } from '../kv.js';

export type AiApprovalStatus = 'pending' | 'approved' | 'denied' | 'executed' | 'expired';

export interface AiApprovalRequest {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  /** Why the AI admin wants this — shown to the human approver. */
  reason: string;
  requestedBy: 'ai_admin';
  status: AiApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  /** Execution outcome once approved (result payload or error). */
  result?: unknown;
  executedAt?: string;
}

export interface AiAdminAction {
  id: string;
  at: string;
  playbook: string;
  tool: string;
  argsSummary: string;
  outcome: 'approval_requested' | 'executed' | 'skipped' | 'error';
  detail: string;
}

const APPROVALS_KEY = 'aiAdminApprovals';
const ACTIONS_KEY = 'aiAdminActions';
const APPROVAL_TTL_MS = 72 * 3600_000; // pending approvals expire after 72h
const MAX_ACTIONS = 500;

const approvals: AiApprovalRequest[] = [];
const actions: AiAdminAction[] = [];
let hydrated = false;

async function hydrate(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const [savedA, savedX] = await Promise.all([kvGet<AiApprovalRequest[]>(APPROVALS_KEY), kvGet<AiAdminAction[]>(ACTIONS_KEY)]);
    if (Array.isArray(savedA)) approvals.push(...savedA.filter(a => a && a.id));
    if (Array.isArray(savedX)) actions.push(...savedX.filter(a => a && a.id));
  } catch { /* kv unavailable — stay memory-only */ }
}

function persistApprovals(): void { void kvSet(APPROVALS_KEY, approvals).catch(() => {}); }
function persistActions(): void { void kvSet(ACTIONS_KEY, actions.slice(-MAX_ACTIONS)).catch(() => {}); }

function nowIso(): string { return new Date().toISOString(); }
function newId(prefix: string): string { return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`; }

/** Lazily expire stale pending requests (called on every read/decision). */
function expireStale(): void {
  const now = Date.now();
  let changed = false;
  for (const a of approvals) {
    if (a.status === 'pending' && Date.parse(a.expiresAt) < now) {
      a.status = 'expired';
      changed = true;
    }
  }
  if (changed) persistApprovals();
}

export async function createApproval(input: { tool: string; args: Record<string, unknown>; reason: string }): Promise<AiApprovalRequest> {
  await hydrate();
  expireStale();
  const rec: AiApprovalRequest = {
    id: newId('aap'),
    tool: input.tool,
    args: input.args ?? {},
    reason: (input.reason ?? '').slice(0, 1000) || `AI administrator requests ${input.tool}`,
    requestedBy: 'ai_admin',
    status: 'pending',
    createdAt: nowIso(),
    expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
  };
  approvals.push(rec);
  persistApprovals();
  return rec;
}

export async function listApprovals(status?: AiApprovalStatus): Promise<AiApprovalRequest[]> {
  await hydrate();
  expireStale();
  const list = status ? approvals.filter(a => a.status === status) : [...approvals];
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getApproval(id: string): Promise<AiApprovalRequest | undefined> {
  await hydrate();
  expireStale();
  return approvals.find(a => a.id === id);
}

export type DecideResult =
  | { ok: true; approval: AiApprovalRequest }
  | { ok: false; httpStatus: 404 | 409; error: string };

/** pending → approved|denied. Atomic-ish: the status flip happens synchronous
 *  before any await, so two concurrent decisions cannot both win. */
export async function decideApproval(
  id: string, decision: 'approved' | 'denied', decidedBy: string, note?: string,
): Promise<DecideResult> {
  await hydrate();
  expireStale();
  const rec = approvals.find(a => a.id === id);
  if (!rec) return { ok: false, httpStatus: 404, error: 'Approval request not found' };
  if (rec.status !== 'pending') {
    return { ok: false, httpStatus: 409, error: `Approval is already ${rec.status}` };
  }
  rec.status = decision;
  rec.decidedBy = decidedBy;
  rec.decidedAt = nowIso();
  if (note) rec.decisionNote = note.slice(0, 500);
  persistApprovals();
  return { ok: true, approval: rec };
}

/** approved → executed, exactly once. Returns false if the request is not in
 *  the approved state (already executed / denied / expired). */
export async function markExecuted(id: string, result: unknown): Promise<boolean> {
  await hydrate();
  const rec = approvals.find(a => a.id === id);
  if (!rec || rec.status !== 'approved') return false;
  rec.status = 'executed';
  rec.result = result;
  rec.executedAt = nowIso();
  persistApprovals();
  return true;
}

/** Record an execution failure on an approved request (stays 'approved' so an
 *  admin can inspect and retry via a fresh approval if needed). */
export async function markExecutionError(id: string, error: string): Promise<void> {
  await hydrate();
  const rec = approvals.find(a => a.id === id);
  if (!rec) return;
  rec.result = { error: error.slice(0, 500) };
  persistApprovals();
}

export async function recordAiAction(input: Omit<AiAdminAction, 'id' | 'at'>): Promise<void> {
  await hydrate();
  actions.push({ ...input, id: newId('aaa'), at: nowIso() });
  if (actions.length > MAX_ACTIONS * 2) actions.splice(0, actions.length - MAX_ACTIONS);
  persistActions();
}

export async function listAiActions(limit = 100): Promise<AiAdminAction[]> {
  await hydrate();
  return [...actions].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

// ── Test hooks ────────────────────────────────────────────────────────────────
// The suite shares the dev KV store (PlatformSetting rows), so tests that gate
// money tools leave approval/action records behind on every run. These hooks
// let a suite snapshot before and restore after — same discipline as
// fixture-guard's wallet floor, but exact rather than a floor.

export interface ApprovalStateSnapshot {
  approvals: AiApprovalRequest[];
  actions: AiAdminAction[];
}

export async function __snapshotApprovalState(): Promise<ApprovalStateSnapshot> {
  await hydrate();
  return {
    approvals: approvals.map(a => ({ ...a, args: { ...a.args } })),
    actions: actions.map(a => ({ ...a })),
  };
}

export async function __restoreApprovalState(snap: ApprovalStateSnapshot): Promise<void> {
  await hydrate();
  approvals.length = 0;
  approvals.push(...snap.approvals.map(a => ({ ...a, args: { ...a.args } })));
  actions.length = 0;
  actions.push(...snap.actions.map(a => ({ ...a })));
  // Await the writes — the fire-and-forget persist helpers race process exit
  // in tests, leaving the polluted state on disk.
  await Promise.all([
    kvSet(APPROVALS_KEY, approvals),
    kvSet(ACTIONS_KEY, actions.slice(-MAX_ACTIONS)),
  ]).catch(() => {});
}
