// Money-movement guardrail for the MCP tool layer.
//
// THE critical invariant: an AI-admin-initiated money tool call must be
// impossible to execute without an approved AiApprovalRequest. These tests
// exercise callTool() directly — the same choke point the /mcp HTTP endpoint,
// the stdio bridge and the AI admin service all funnel through.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, executeApprovedTool, AI_ADMIN_ACTOR, type ToolActor } from '../mcp/tools.js';
import { listApprovals, getApproval, decideApproval, markExecuted, __snapshotApprovalState, __restoreApprovalState, type ApprovalStateSnapshot } from '../mcp/approvals.js';
import { db, billing } from '../store.js';
import { prisma } from '../prisma.js';

const ADMIN: ToolActor = { kind: 'admin', id: 'a1', label: 'admin', scopes: ['read', 'write', 'money:write', 'admin'] };
const READ_ONLY_TOKEN: ToolActor = { kind: 'mcp', id: 'mt-test-ro', label: 'read-only', scopes: ['read'] };
const MONEY_TOKEN: ToolActor = { kind: 'mcp', id: 'mt-test-money', label: 'money', scopes: ['read', 'write', 'money:write'] };

// index.ts kicks off async DB hydration at import; let it settle so balance
// assertions aren't racing persisted rows overwriting the seed mirror.
const suiteStart = new Date();
let approvalSnap: ApprovalStateSnapshot;
let ba1Balance: number, p1Utilized: number, w1Balance: number;

beforeAll(async () => {
  await new Promise(r => setTimeout(r, 3_000));
  approvalSnap = await __snapshotApprovalState();
  ba1Balance = db.bankAccounts.find(a => a.id === 'ba1')!.balance;
  p1Utilized = db.portfolios.find(p => p.id === 'p1')!.utilized;
  w1Balance = db.wallets.find(w => w.id === 'w1')!.balance;
});

// The money:write-scope tests execute REAL mutations (sweep debit, wallet
// sends) that persist to MySQL + the JSON snapshot — without cleanup every
// suite run drains ba1/w1 and litters sweep/wallet transactions, the same
// fixture-rot pattern fixture-guard.ts documents for wallets. Restore the
// exact pre-suite state: drop rows created during this file and put balances
// back where they started.
afterAll(async () => {
  const startMs = suiteStart.getTime();
  const newSweeps = db.sweepTransactions.filter(t => t.sweptOutAt && Date.parse(t.sweptOutAt) >= startMs);
  const newWalletTx = db.walletTransactions.filter(t => t.createdAt && Date.parse(t.createdAt) >= startMs);

  for (const t of newSweeps) {
    const i = db.sweepTransactions.indexOf(t);
    if (i >= 0) db.sweepTransactions.splice(i, 1);
  }
  for (const t of newWalletTx) {
    const i = db.walletTransactions.indexOf(t);
    if (i >= 0) db.walletTransactions.splice(i, 1);
  }

  const ba1 = db.bankAccounts.find(a => a.id === 'ba1');
  if (ba1) ba1.balance = ba1Balance;
  const p1 = db.portfolios.find(p => p.id === 'p1');
  if (p1) p1.utilized = p1Utilized;
  const w1 = db.wallets.find(w => w.id === 'w1');
  if (w1) w1.balance = w1Balance;

  try {
    if (newSweeps.length) await prisma.sweepTransaction.deleteMany({ where: { id: { in: newSweeps.map(t => t.id) } } });
    if (newWalletTx.length) await prisma.walletTransaction.deleteMany({ where: { id: { in: newWalletTx.map(t => t.id) } } });
    await prisma.bankAccount.update({ where: { id: 'ba1' }, data: { balance: ba1Balance } });
    await prisma.portfolio.update({ where: { id: 'p1' }, data: { utilized: p1Utilized } });
    await prisma.wallet.update({ where: { id: 'w1' }, data: { balance: w1Balance } });
  } catch { /* DB unavailable — memory restore above still applies */ }

  await __restoreApprovalState(approvalSnap);
});

const SWEEP_ARGS = { userId: 'u1', accountId: 'ba1', portfolioId: 'p1', amount: 10_000, reason: 'test sweep' };
const WALLET_ARGS = { userId: 'u1', walletId: 'w1', type: 'send', amount: 1_000, counterparty: 'test', reason: 'test send' };

describe('MCP money guardrail', () => {
  it('ai_admin money tool call creates an approval request and does NOT execute', async () => {
    const before = db.bankAccounts.find(a => a.id === 'ba1')!.balance;
    const out = await callTool('sweep_execute', SWEEP_ARGS, AI_ADMIN_ACTOR);
    expect(out.ok).toBe(true);
    expect(out.requiresApproval).toBe(true);
    expect(out.approvalId).toBeTruthy();
    // No money moved.
    expect(db.bankAccounts.find(a => a.id === 'ba1')!.balance).toBe(before);
    expect(db.sweepTransactions.some(t => t.id === out.approvalId)).toBe(false);
    // The approval record exists and is pending.
    const approval = await getApproval(out.approvalId!);
    expect(approval?.status).toBe('pending');
    expect(approval?.tool).toBe('sweep_execute');
    expect(approval?.requestedBy).toBe('ai_admin');
  });

  it('every money-risk tool is gated for ai_admin (wallet, transfer, repo, billing)', async () => {
    const walletBefore = db.wallets.find(w => w.id === 'w1')?.balance ?? -1;
    const planBefore = billing.planId;
    for (const [tool, args] of [
      ['wallet_operate', WALLET_ARGS],
      ['bank_transfer', { userId: 'u1', fromAccountId: 'ba1', toAccountId: 'ba1', amount: 100 }],
      ['repo_order_place', { userId: 'u1', repoPortfolioId: 'x', side: 'sweep_in', amount: 1000 }],
      ['billing_set_plan', { planId: 'core' }],
    ] as const) {
      const out = await callTool(tool, args as Record<string, unknown>, AI_ADMIN_ACTOR);
      expect(out.requiresApproval, `${tool} should require approval`).toBe(true);
    }
    // And none of them executed.
    expect(db.wallets.find(w => w.id === 'w1')?.balance ?? -1).toBe(walletBefore);
    expect(billing.planId).toBe(planBefore);
  });

  it('ai_admin non-money tools execute directly', async () => {
    const out = await callTool('users_list', {}, AI_ADMIN_ACTOR);
    expect(out.ok).toBe(true);
    expect(out.requiresApproval).toBeUndefined();
    expect(Array.isArray(out.result)).toBe(true);
  });

  it('mcp credential without money:write scope gets 403 on money tools', async () => {
    const out = await callTool('sweep_execute', SWEEP_ARGS, READ_ONLY_TOKEN);
    expect(out.ok).toBe(false);
    expect(out.status).toBe(403);
  });

  it('mcp credential with money:write scope executes money tools directly', async () => {
    const before = db.bankAccounts.find(a => a.id === 'ba1')!.balance;
    const out = await callTool('sweep_execute', SWEEP_ARGS, MONEY_TOKEN);
    expect(out.ok).toBe(true);
    expect(out.requiresApproval).toBeUndefined();
    expect(db.bankAccounts.find(a => a.id === 'ba1')!.balance).toBe(before - 10_000);
  });

  it('admin approve executes the stored request exactly once', async () => {
    const gated = await callTool('wallet_operate', WALLET_ARGS, AI_ADMIN_ACTOR);
    expect(gated.requiresApproval).toBe(true);
    const approvalId = gated.approvalId!;

    // Deny path first on a second request.
    const gated2 = await callTool('wallet_operate', { ...WALLET_ARGS, amount: 500 }, AI_ADMIN_ACTOR);
    const deny = await decideApproval(gated2.approvalId!, 'denied', 'a1', 'not now');
    expect(deny.ok).toBe(true);
    const afterDeny = await callTool('wallet_operate', { ...WALLET_ARGS, amount: 500 }, ADMIN);
    void afterDeny; // direct admin call is allowed but unrelated to the denied record
    const deniedRec = await getApproval(gated2.approvalId!);
    expect(deniedRec?.status).toBe('denied');

    // Approve path: stored args replay under admin actor. Pass-through rail:
    // the send debits the requester's USD bank account, never wallet.balance.
    const usdCash = () => db.bankAccounts
      .filter(a => a.userId === 'u1' && (a.currency || 'USD') === 'USD')
      .reduce((s, a) => s + a.balance, 0);
    const before = usdCash();
    const decided = await decideApproval(approvalId, 'approved', 'a1', 'looks fine');
    expect(decided.ok).toBe(true);
    const exec = await executeApprovedTool(decided.ok ? decided.approval : (await getApproval(approvalId))!, ADMIN);
    expect(exec.ok).toBe(true);
    const marked = await markExecuted(approvalId, exec.result);
    expect(marked).toBe(true);
    expect(usdCash()).toBeCloseTo(before - 1_000, 2);
    expect((await getApproval(approvalId))?.status).toBe('executed');

    // Exactly-once: a second execution attempt is refused.
    const again = await markExecuted(approvalId, {});
    expect(again).toBe(false);
    const redecide = await decideApproval(approvalId, 'approved', 'a1');
    expect(redecide.ok).toBe(false);
  });

  it('approval queue lists the gated requests', async () => {
    const pending = await listApprovals('pending');
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every(a => a.requestedBy === 'ai_admin')).toBe(true);
  });
});

