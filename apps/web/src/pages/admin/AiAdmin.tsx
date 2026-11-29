import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, EmptyState, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';
import { api } from '../../api';

interface AiApproval {
  id: string; tool: string; args: Record<string, unknown>; reason: string;
  status: 'pending' | 'approved' | 'denied' | 'executed' | 'expired';
  createdAt: string; decidedBy?: string; decidedAt?: string; decisionNote?: string;
  result?: unknown; executedAt?: string;
}
interface AiAction { id: string; at: string; playbook: string; tool: string; argsSummary: string; outcome: string; detail: string }
interface AiStatus { enabled: boolean; serviceRunning?: boolean; adminEnabled?: boolean; brain: string; intervalMinutes: number; mcpEndpoint: string; scopes: string[] }
interface McpToken { id: string; label: string; scopes: string[]; createdBy: string; createdAt: string; lastUsedAt?: string; revokedAt?: string }

const STATUS_TONE: Record<AiApproval['status'], 'green' | 'gold' | 'blue' | 'red' | 'gray'> = {
  pending: 'gold', approved: 'blue', executed: 'green', denied: 'red', expired: 'gray',
};
const SCOPE_OPTIONS = ['read', 'write', 'money:write', 'admin'];

function ArgsPreview({ args }: { args: Record<string, unknown> }) {
  const text = JSON.stringify(args);
  return <code className="block max-w-md truncate text-xs text-muted" title={text}>{text}</code>;
}

export default function AiAdmin() {
  const qc = useQueryClient();
  const [minted, setMinted] = useState<string | null>(null);
  const [label, setLabel] = useState('mcp-client');
  const [scopes, setScopes] = useState<string[]>(['read', 'write']);
  const [denyNote, setDenyNote] = useState<Record<string, string>>({});

  const status = useQuery({ queryKey: ['ai-admin-status'], queryFn: () => api.get<AiStatus>('/admin/ai-admin/status') });
  const approvals = useQuery({ queryKey: ['ai-approvals'], queryFn: () => api.get<AiApproval[]>('/admin/ai-approvals') });
  const actions = useQuery({ queryKey: ['ai-actions'], queryFn: () => api.get<AiAction[]>('/admin/ai-actions?limit=100') });
  const tokens = useQuery({ queryKey: ['mcp-tokens'], queryFn: () => api.get<McpToken[]>('/admin/mcp-tokens') });

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ai-approvals'] }); void qc.invalidateQueries({ queryKey: ['ai-actions'] }); void qc.invalidateQueries({ queryKey: ['mcp-tokens'] }); };

  const approve = useMutation({
    mutationFn: (id: string) => api.post(`/admin/ai-approvals/${id}/approve`, {}),
    onSuccess: refresh,
  });
  const deny = useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => api.post(`/admin/ai-approvals/${id}/deny`, { note }),
    onSuccess: refresh,
  });
  const mint = useMutation({
    mutationFn: () => api.post<{ token: string }>('/admin/mcp-token', { label, scopes }),
    onSuccess: (r) => { setMinted(r.token); refresh(); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/admin/mcp-tokens/${id}`),
    onSuccess: refresh,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.patch('/admin/global-settings', { aiAdmin: { enabled } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['ai-admin-status'] }); },
  });

  const approvalRows = usePagedRows(approvals.data ?? [], [approvals.data?.length]);
  const actionRows = usePagedRows(actions.data ?? [], [actions.data?.length]);
  const pending = (approvals.data ?? []).filter(a => a.status === 'pending').length;

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title="AI Administrator"
        subtitle="Autonomous administration through the MCP tool layer — money movement requires your approval."
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Service" value={status.data ? (status.data.enabled ? 'Enabled' : 'Disabled') : '…'} sub={status.data ? `brain: ${status.data.brain} · every ${status.data.intervalMinutes}m` : undefined} />
        <div className="card flex items-center justify-between gap-3 p-4">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">AI administrator</div>
            <div className="text-sm font-semibold">{status.data?.enabled ? 'Switched on' : 'Switched off'}</div>
            <div className="text-[11px] text-muted">{status.data?.serviceRunning ? 'service running — toggle gates each tick' : 'service not started (AI_ADMIN_ENABLED=false at boot)'}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!status.data?.adminEnabled}
            disabled={toggle.isPending || status.data?.serviceRunning === false}
            onClick={() => toggle.mutate(!(status.data?.adminEnabled ?? true))}
            className={`relative h-6 w-11 shrink-0 rounded-full transition ${status.data?.adminEnabled ? 'bg-accent' : 'bg-raised'} disabled:opacity-50`}
          >
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${status.data?.adminEnabled ? 'left-[22px]' : 'left-0.5'}`} />
          </button>
        </div>
        <StatCard label="Pending approvals" value={String(pending)} sub="money movement awaiting decision" />
        <StatCard label="MCP endpoint" value="/mcp" sub="Streamable HTTP · Bearer auth" />
        <StatCard label="MCP tokens" value={String((tokens.data ?? []).filter(t => !t.revokedAt).length)} sub="active credentials" />
      </div>

      {!status.data?.enabled && (
        <div className="rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm">
          The AI administrator is <strong>disabled</strong>. Set <code>AI_ADMIN_ENABLED=true</code> on the API to start the policy engine (or LLM planner when <code>ANTHROPIC_API_KEY</code>/<code>OPENAI_API_KEY</code> is configured).
        </div>
      )}

      {/* ── Approval queue ── */}
      <section className="card overflow-hidden">
        <div className="border-b border-border px-5 py-4">
          <h2 className="font-bold">Approval Queue</h2>
          <p className="text-xs text-muted">Money-moving tool calls the AI admin wants to run. Approving replays the stored arguments exactly once under your admin credential.</p>
        </div>
        {approvals.isLoading ? <Spinner /> : (approvals.data ?? []).length === 0 ? (
          <EmptyState title="No approval requests" hint="The AI admin has not requested any money movement." />
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left"><Th>Tool</Th><Th>Reason</Th><Th>Arguments</Th><Th>Status</Th><Th>Requested</Th><th className="px-4 py-3" /></tr></thead>
            <tbody>
              {approvalRows.pageRows.map(a => (
                <tr key={a.id} className="border-b border-border/50 align-top">
                  <td className="px-4 py-3 tabular-nums text-xs">{a.tool}</td>
                  <td className="px-4 py-3 text-xs">{a.reason}</td>
                  <td className="px-4 py-3"><ArgsPreview args={a.args} /></td>
                  <td className="px-4 py-3"><Badge tone={STATUS_TONE[a.status]}>{a.status}</Badge></td>
                  <td className="px-4 py-3 text-xs text-muted">{fmtDate(a.createdAt)}</td>
                  <td className="px-4 py-3">
                    {a.status === 'pending' && (
                      <div className="flex items-center gap-2">
                        <button className="rounded-[7px] bg-brand px-2 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50" disabled={approve.isPending} onClick={() => approve.mutate(a.id)}>Approve</button>
                        <input className="input !w-28 !px-2 !py-1 text-xs" placeholder="deny note" value={denyNote[a.id] ?? ''} onChange={e => setDenyNote(s => ({ ...s, [a.id]: e.target.value }))} />
                        <button className="rounded-[7px] bg-bad px-2 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50" disabled={deny.isPending} onClick={() => deny.mutate({ id: a.id, note: denyNote[a.id] || undefined })}>Deny</button>
                      </div>
                    )}
                    {a.status !== 'pending' && a.decisionNote && <span className="text-xs text-muted">{a.decisionNote}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <TablePager page={approvalRows.page} pageCount={approvalRows.pageCount} total={approvalRows.total} setPage={approvalRows.setPage} label="requests" />
      </section>

      {/* ── Action log ── */}
      <section className="card overflow-hidden">
        <div className="border-b border-border px-5 py-4">
          <h2 className="font-bold">Action Log</h2>
          <p className="text-xs text-muted">Every playbook/LLM action the AI administrator took through the tool layer.</p>
        </div>
        {actions.isLoading ? <Spinner /> : (actions.data ?? []).length === 0 ? (
          <EmptyState title="No actions yet" hint="Actions appear once the service runs a tick." />
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left"><Th>When</Th><Th>Playbook</Th><Th>Tool</Th><Th>Outcome</Th><Th>Detail</Th></tr></thead>
            <tbody>
              {actionRows.pageRows.map(x => (
                <tr key={x.id} className="border-b border-border/50">
                  <td className="px-4 py-2 text-xs text-muted">{fmtDate(x.at)}</td>
                  <Td>{x.playbook}</Td>
                  <td className="px-4 py-2 tabular-nums text-xs">{x.tool}</td>
                  <td className="px-4 py-2"><Badge tone={x.outcome === 'executed' ? 'green' : x.outcome === 'approval_requested' ? 'gold' : x.outcome === 'error' ? 'red' : 'gray'}>{x.outcome}</Badge></td>
                  <Td>{x.detail}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <TablePager page={actionRows.page} pageCount={actionRows.pageCount} total={actionRows.total} setPage={actionRows.setPage} label="actions" />
      </section>

      {/* ── MCP connection guide ── */}
      <section className="card overflow-hidden">
        <div className="border-b border-border px-5 py-4">
          <h2 className="font-bold">MCP Connection</h2>
          <p className="text-xs text-muted">Connect Claude Desktop / Cursor / the stdio bridge to the same tool layer.</p>
        </div>
        <div className="grid gap-6 p-5 lg:grid-cols-2">
          <div className="space-y-3 text-sm">
            <div>
              <div className="mb-1 text-xs font-semibold uppercase text-muted">Endpoint</div>
              <code className="rounded bg-black/5 px-2 py-1 text-xs dark:bg-white/10">POST {status.data?.mcpEndpoint ?? '/mcp'} — Streamable HTTP, Bearer auth</code>
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold uppercase text-muted">Mint a token</div>
              <div className="flex flex-wrap items-center gap-2">
                <input className="input w-48" value={label} onChange={e => setLabel(e.target.value)} placeholder="token label" />
                {SCOPE_OPTIONS.map(s => (
                  <label key={s} className="flex items-center gap-1 text-xs">
                    <input type="checkbox" checked={scopes.includes(s)} onChange={e => setScopes(cur => e.target.checked ? [...cur, s] : cur.filter(x => x !== s))} />
                    {s}
                  </label>
                ))}
                <button className="rounded-[7px] bg-brand px-3 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50" disabled={mint.isPending} onClick={() => mint.mutate()}>Mint</button>
              </div>
              {minted && (
                <div className="mt-2 rounded border border-gold/40 bg-gold/10 p-2">
                  <div className="text-xs font-semibold">Token (shown once — store it now):</div>
                  <code className="block break-all text-xs">{minted}</code>
                </div>
              )}
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold uppercase text-muted">Active tokens</div>
              {(tokens.data ?? []).length === 0 ? <p className="text-xs text-muted">None yet.</p> : (
                <ul className="space-y-1 text-xs">
                  {tokens.data!.map(t => (
                    <li key={t.id} className="flex items-center justify-between gap-2">
                      <span>{t.label} <span className="text-muted">· {t.scopes.join(', ')} · {t.lastUsedAt ? `used ${fmtDate(t.lastUsedAt)}` : 'never used'}</span></span>
                      {!t.revokedAt
                        ? <button className="text-bad hover:underline" onClick={() => revoke.mutate(t.id)}>revoke</button>
                        : <Badge tone="gray">revoked</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="text-xs text-muted">
            <p className="mb-2">Stdio bridge config (Claude Desktop / Cursor):</p>
            <pre className="overflow-x-auto rounded bg-black/5 p-3 text-[11px] leading-relaxed dark:bg-white/10">{`{
  "mcpServers": {
    "sweep": {
      "command": "node",
      "args": ["apps/mcp/dist/index.js"],
      "env": {
        "SWEEP_MCP_URL": "http://localhost:4000/mcp",
        "SWEEP_MCP_TOKEN": "mcp_…"
      }
    }
  }
}`}</pre>
            <p className="mt-2">Money tools require the <code>money:write</code> scope for direct human use. The AI administrator can never hold that scope — its money calls always land in the approval queue above.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
