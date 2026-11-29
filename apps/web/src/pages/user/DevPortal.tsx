import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiKeyInfo, WebhookInfo } from '@sweeppro/shared';
import { api } from '../../api';

interface ApiKeyCreated extends ApiKeyInfo {
  rawKey: string;
}

interface ScopeInfo {
  scope: string;
  label: string;
  writes: boolean;
}
import { Badge, ConfirmDialog, Modal, PageHeader, Spinner, Td, Th, fmtDate } from '../../components/ui';

// Mirrors ALL_WEBHOOK_EVENTS in the API — canonical names first, legacy aliases after.
const WEBHOOK_EVENTS = [
  'sweep.executed', 'trade.filled', 'settlement.completed', 'balance.updated',
  'sweep.completed', 'sweep.failed', 'sweep.triggered', 'interest.received', 'rule.triggered',
  'account.synced', 'onboarding.approved', 'onboarding.rejected', 'wallet.activity',
  'platform.alert', 'repo.order.settled', 'repo.order.failed', 'repo.order.cancelled', 'repo.interest.credited',
  'report.generated', 'integration.connected', 'reconciliation.exception',
];

type UsageSeries = { date: string; requests: number; errors: number; latencyP50: number; latencyP99: number };
type UsageStats = {
  totalRequests: number; totalErrors: number; errorRate: string;
  avgLatencyP50: number; avgLatencyP99: number;
  dailySeries: UsageSeries[];
  topEndpoints: { endpoint: string; calls: number; avgMs: number }[];
};

function MiniChart({ series }: { series: UsageSeries[] }) {
  const max = Math.max(...series.map(d => d.requests), 1);
  const W = 400; const H = 64; const BAR_W = Math.floor(W / series.length) - 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-label="Daily requests chart">
      {series.map((d, i) => {
        const barH = Math.max(2, Math.round((d.requests / max) * (H - 8)));
        const x = i * (BAR_W + 1);
        const y = H - barH;
        const errH = Math.max(0, Math.round((d.errors / max) * (H - 8)));
        return (
          <g key={d.date}>
            <rect x={x} y={y} width={BAR_W} height={barH} fill="var(--color-accent)" opacity={0.7} rx={2}>
              <title>{d.date}: {d.requests.toLocaleString()} req, {d.errors} errors</title>
            </rect>
            {errH > 0 && (
              <rect x={x} y={H - errH} width={BAR_W} height={errH} fill="rgb(var(--c-bad))" opacity={0.85} rx={2} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

export default function DevPortal() {
  const qc = useQueryClient();
  const API_BASE = typeof window !== 'undefined'
    ? window.location.origin.replace('5173', '4000').replace('4173', '4000')
    : 'http://localhost:4000';

  // ── API keys (sk_live_ / sk_test_ — mode picked at creation) ──────────────
  const { data: keys = [], isLoading: keysLoading } = useQuery<ApiKeyInfo[]>({
    queryKey: ['api-keys'],
    queryFn: () => api.get<ApiKeyInfo[]>('/apikeys'),
  });

  const { data: scopeCatalog } = useQuery<{ scopes: ScopeInfo[] }>({
    queryKey: ['api-scopes'],
    queryFn: () => api.get<{ scopes: ScopeInfo[] }>('/scopes'),
    staleTime: 10 * 60_000,
  });

  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyMode, setKeyMode] = useState<'live' | 'test'>('test');
  const [keyScopes, setKeyScopes] = useState<string[] | null>(null);
  const [newKeyReveal, setNewKeyReveal] = useState<string | null>(null);

  // Default selection: every read scope (writes stay opt-in).
  const effectiveScopes = keyScopes ?? (scopeCatalog?.scopes ?? []).filter(s => !s.writes).map(s => s.scope);

  const createKey = useMutation({
    mutationFn: (body: { name: string; mode: 'live' | 'test'; scopes: string[] }) =>
      api.post<ApiKeyCreated>('/apikeys', body),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      setNewKeyReveal(data.rawKey);
      setCreateKeyOpen(false);
      setKeyName('');
      setKeyScopes(null);
    },
  });

  function handleCreateKey(e: FormEvent) {
    e.preventDefault();
    if (!keyName.trim()) return;
    createKey.mutate({ name: keyName.trim(), mode: keyMode, scopes: effectiveScopes });
  }

  // ── Webhooks ────────────────────────────────────────────────────────────────
  const { data: hooks = [], isLoading: hooksLoading } = useQuery<WebhookInfo[]>({
    queryKey: ['webhooks'],
    queryFn: () => api.get<WebhookInfo[]>('/webhooks'),
  });

  const [createHookOpen, setCreateHookOpen] = useState(false);
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>(['sweep.completed']);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const createHook = useMutation({
    mutationFn: (body: { url: string; events: string[] }) =>
      api.post<WebhookInfo & { secret?: string }>('/webhooks', body),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['webhooks'] });
      if (data.secret) setRevealedSecret(data.secret);
      setCreateHookOpen(false);
      setHookUrl('');
    },
  });

  const deleteHook = useMutation({
    mutationFn: (id: string) => api.del(`/webhooks/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }),
  });

  const deleteKey = useMutation({
    mutationFn: (id: string) => api.del(`/apikeys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-keys'] }),
  });

  // Destructive actions confirm through the design-system dialog, not window.confirm.
  const [pendingAction, setPendingAction] = useState<{ kind: 'key' | 'hook'; id: string; label: string } | null>(null);
  const confirmPending = () => {
    if (!pendingAction) return;
    if (pendingAction.kind === 'key') deleteKey.mutate(pendingAction.id);
    else deleteHook.mutate(pendingAction.id);
    setPendingAction(null);
  };

  // ── Usage ───────────────────────────────────────────────────────────────────
  const { data: usage, isLoading: usageLoading } = useQuery<UsageStats>({
    queryKey: ['developer-usage'],
    queryFn: () => api.get<UsageStats>('/developer/usage'),
    staleTime: 5 * 60_000,
  });

  return (
    <div className="space-y-8">
      <PageHeader
        title="Developer Portal"
        subtitle="Manage API keys, webhooks, and monitor usage metrics."
        action={
          <div className="flex flex-wrap gap-2">
            <Link to="/developers" className="btn-primary inline-flex items-center gap-2">
              API Documentation
            </Link>
            <a
              href={`${API_BASE}/docs`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost inline-flex items-center gap-2"
            >
              Interactive console
            </a>
          </div>
        }
      />

      {/* Quick start */}
      <section className="rounded-[10px] border border-border bg-surface p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Quick start</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {[
            { num: '1', title: 'Create an API key', desc: "Generate a key below and copy it once — it's never shown again." },
            { num: '2', title: 'Authenticate requests', desc: 'Pass the key as a Bearer token in the Authorization header.' },
            { num: '3', title: 'Read the docs', desc: 'Full OpenAPI reference with in-page request testing.' },
          ].map(s => (
            <div key={s.num} className="flex gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/10 text-sm font-bold text-accent">{s.num}</div>
              <div>
                <div className="text-sm font-semibold">{s.title}</div>
                <div className="text-xs text-muted">{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 overflow-x-auto rounded-[10px] bg-raised p-4">
          <code className="tabular-nums text-xs">
            {'curl -H "Authorization: Bearer sk_test_••••••••" '}
            {API_BASE}/api/accounts
          </code>
        </div>
      </section>

      {/* API keys */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">API keys</h2>
          <button className="btn-primary text-sm" onClick={() => setCreateKeyOpen(true)}>+ New key</button>
        </div>
        {keysLoading ? <Spinner /> : keys.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-border p-8 text-center text-sm text-muted">
            No API keys yet. Create one to start integrating against the API.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-border">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-raised">
                <tr><Th>Name</Th><Th>Key</Th><Th>Mode</Th><Th>Created</Th><Th>Last used</Th><Th> </Th></tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {keys.map(k => (
                  <tr key={k.id} className="transition-colors hover:bg-raised/60">
                    <Td><span className="font-medium">{k.name}</span></Td>
                    <Td><code className="tabular-nums text-xs text-muted">{k.maskedKey}</code></Td>
                    <Td><Badge tone={k.mode === 'test' ? 'gold' : 'green'}>{k.mode ?? 'live'}</Badge></Td>
                    <Td>{fmtDate(k.createdAt)}</Td>
                    <Td>{k.lastUsedAt ? fmtDate(k.lastUsedAt) : <span className="text-muted">Never</span>}</Td>
                    <Td>
                      <button
                        className="text-xs text-bad transition-colors hover:text-bad"
                        onClick={() => setPendingAction({ kind: 'key', id: k.id, label: k.name || k.maskedKey })}
                      >Revoke</button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Webhooks */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">Webhooks</h2>
          <button className="btn-primary text-sm" onClick={() => setCreateHookOpen(true)}>+ Add endpoint</button>
        </div>
        {hooksLoading ? <Spinner /> : hooks.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-border p-8 text-center text-sm text-muted">
            No webhook endpoints yet. Register one to receive real-time event notifications.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-border">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-raised">
                <tr><Th>URL</Th><Th>Events</Th><Th>Status</Th><Th> </Th></tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {hooks.map(h => (
                  <tr key={h.id} className="transition-colors hover:bg-raised/60">
                    <Td><code className="break-all tabular-nums text-xs">{h.url}</code></Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        {(h.events ?? []).map(e => <Badge key={e} tone="blue">{e}</Badge>)}
                      </div>
                    </Td>
                    <Td>
                      <Badge tone={h.active ? 'green' : 'gray'}>{h.active ? 'Active' : 'Paused'}</Badge>
                    </Td>
                    <Td>
                      <button
                        className="text-xs text-bad transition-colors hover:text-bad"
                        onClick={() => setPendingAction({ kind: 'hook', id: h.id, label: h.url })}
                      >Delete</button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Usage analytics */}
      <section className="space-y-4">
        <h2 className="text-base font-bold">Usage — last 30 days</h2>
        {usageLoading ? <Spinner /> : usage ? (
          <>
            <div className="grid gap-4 sm:grid-cols-4">
              {[
                { label: 'Total requests', value: usage.totalRequests.toLocaleString() },
                { label: 'Error rate',     value: `${usage.errorRate}%` },
                { label: 'P50 latency',    value: `${usage.avgLatencyP50} ms` },
                { label: 'P99 latency',    value: `${usage.avgLatencyP99} ms` },
              ].map(m => (
                <div key={m.label} className="rounded-[10px] border border-border bg-surface p-4">
                  <div className="text-xs text-muted">{m.label}</div>
                  <div className="mt-1 text-[22px] font-bold tracking-[-0.01em] tabular-nums">{m.value}</div>
                </div>
              ))}
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-4">
              <div className="mb-3 text-xs font-medium text-muted">Daily requests (blue) · errors (red)</div>
              <MiniChart series={usage.dailySeries} />
              <div className="mt-2 flex justify-between text-[10px] text-muted">
                <span>{usage.dailySeries[0]?.date}</span>
                <span>{usage.dailySeries[usage.dailySeries.length - 1]?.date}</span>
              </div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-4">
              <div className="mb-3 text-xs font-medium uppercase tracking-wider text-muted">Top endpoints</div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-border"><Th>Endpoint</Th><Th>Calls</Th><Th>Avg latency</Th></tr></thead>
                  <tbody>
                    {usage.topEndpoints.map(e => (
                      <tr key={e.endpoint} className="border-b border-border/50 last:border-0">
                        <Td><code className="text-xs tabular-nums text-accent">{e.endpoint}</code></Td>
                        <Td>{e.calls.toLocaleString()}</Td>
                        <Td>{e.avgMs} ms</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}
      </section>

      {/* Sandbox note */}
      <section className="rounded-[10px] border border-accent/20 bg-accent/5 p-5">
        <div className="flex items-start gap-3">
          <span className="text-2xl" aria-hidden="true">🧪</span>
          <div>
            <div className="font-semibold">Test vs live keys</div>
            <div className="mt-1 text-sm text-muted">
              <code className="rounded bg-raised px-1 tabular-nums text-xs">sk_test_…</code> keys run at 100 req/min and are
              hard-blocked from every money-moving endpoint — use them to build against the same engine safely.
              <code className="rounded bg-raised px-1 tabular-nums text-xs">sk_live_…</code> keys run at 1000 req/min with full access.
            </div>
            <a
              href={`${API_BASE}/docs`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:underline"
            >
              Open interactive API docs →
            </a>
          </div>
        </div>
      </section>

      {/* Create key modal */}
      <Modal open={createKeyOpen} onClose={() => setCreateKeyOpen(false)} title="Create API key">
        <form onSubmit={handleCreateKey} className="space-y-5">
          <div>
            <label className="mb-1 block text-sm font-medium">Key name</label>
            <input
              className="input w-full"
              placeholder="e.g. Local integration testing"
              value={keyName}
              onChange={e => setKeyName(e.target.value)}
              maxLength={60}
              required
            />
          </div>
          <div>
            <label className="mb-2 block text-sm font-medium">Mode</label>
            <div className="grid grid-cols-2 gap-2">
              {([
                { id: 'test' as const, title: 'Test', desc: 'sk_test_ · 100 req/min · no money movement' },
                { id: 'live' as const, title: 'Live', desc: 'sk_live_ · 1000 req/min · full access' },
              ]).map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setKeyMode(m.id)}
                  className={`rounded-[10px] border p-3 text-left transition-colors ${
                    keyMode === m.id ? 'border-accent bg-accent/10' : 'border-border hover:bg-raised'
                  }`}
                >
                  <div className="text-sm font-semibold">{m.title}</div>
                  <div className="mt-0.5 text-xs text-muted">{m.desc}</div>
                </button>
              ))}
            </div>
          </div>
          {scopeCatalog && scopeCatalog.scopes.length > 0 && (
            <div>
              <label className="mb-2 block text-sm font-medium">Scopes</label>
              <div className="grid max-h-48 gap-1.5 overflow-y-auto rounded-[10px] border border-border p-3 sm:grid-cols-2">
                {scopeCatalog.scopes.map(s => (
                  <label key={s.scope} className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={effectiveScopes.includes(s.scope)}
                      onChange={e => setKeyScopes(prev => {
                        const base = prev ?? effectiveScopes;
                        return e.target.checked ? [...base, s.scope] : base.filter(x => x !== s.scope);
                      })}
                    />
                    <code className="tabular-nums">{s.scope}</code>
                    {s.writes && <span className="text-muted">(write)</span>}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="rounded-[10px] border border-border bg-raised/60 p-3 text-xs leading-relaxed text-muted">
            {keyMode === 'test'
              ? <>Test keys (<code className="tabular-nums">sk_test_…</code>) authenticate every <code className="tabular-nums">/api</code> endpoint at the sandbox rate limit of 100 req/min, but money-moving endpoints return 403.</>
              : <>Live keys (<code className="tabular-nums">sk_live_…</code>) run at 1000 req/min with full endpoint access. Treat them like passwords.</>}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setCreateKeyOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={createKey.isPending || !keyName.trim() || effectiveScopes.length === 0}>
              {createKey.isPending ? 'Creating…' : 'Create key'}
            </button>
          </div>
        </form>
      </Modal>

      {/* New key reveal */}
      <Modal open={!!newKeyReveal} onClose={() => setNewKeyReveal(null)} title="Save your API key">
        <div className="space-y-4">
          <p className="rounded-[10px] border border-warn/20 bg-warnbg p-3 text-sm text-warn dark:text-warn">
            This key will only be shown once. Copy and store it securely — it cannot be retrieved later.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded-[10px] bg-raised p-3 tabular-nums text-sm break-all">
              {newKeyReveal}
            </code>
            <button className="btn-ghost shrink-0" onClick={() => navigator.clipboard.writeText(newKeyReveal ?? '')}>
              Copy
            </button>
          </div>
          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => setNewKeyReveal(null)}>Done</button>
          </div>
        </div>
      </Modal>

      {/* Create webhook modal */}
      <Modal open={createHookOpen} onClose={() => setCreateHookOpen(false)} title="Register webhook endpoint">
        <form onSubmit={e => {
          e.preventDefault();
          if (!hookUrl || !hookEvents.length) return;
          createHook.mutate({ url: hookUrl, events: hookEvents });
        }} className="space-y-5">
          <div>
            <label className="mb-1 block text-sm font-medium">Endpoint URL</label>
            <input
              className="input w-full"
              type="url"
              placeholder="https://yourapp.com/webhooks/sweeppro"
              value={hookUrl}
              onChange={e => setHookUrl(e.target.value)}
              required
            />
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-sm font-medium">Events to subscribe</label>
              <div className="flex gap-2 text-xs">
                <button type="button" className="font-semibold text-accent hover:underline"
                  onClick={() => setHookEvents([...WEBHOOK_EVENTS])}>All</button>
                <button type="button" className="font-semibold text-muted hover:text-text"
                  onClick={() => setHookEvents([])}>None</button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
              {WEBHOOK_EVENTS.map(ev => (
                <label key={ev} title={ev}
                  className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-[11px] transition-colors hover:bg-raised has-[:checked]:border-accent/50 has-[:checked]:bg-accent/5">
                  <input
                    type="checkbox"
                    className="shrink-0 accent-accent"
                    checked={hookEvents.includes(ev)}
                    onChange={e => setHookEvents(prev =>
                      e.target.checked ? [...prev, ev] : prev.filter(x => x !== ev)
                    )}
                  />
                  <code className="truncate tabular-nums">{ev}</code>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setCreateHookOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={createHook.isPending || !hookUrl || !hookEvents.length}>
              {createHook.isPending ? 'Registering…' : 'Register endpoint'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Webhook secret reveal */}
      <Modal open={!!revealedSecret} onClose={() => setRevealedSecret(null)} title="Webhook signing secret">
        <div className="space-y-4">
          <p className="rounded-[10px] border border-warn/20 bg-warnbg p-3 text-sm text-warn dark:text-warn">
            Use this secret to verify incoming webhook signatures via HMAC-SHA256. It will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded-[10px] bg-raised p-3 tabular-nums text-sm break-all">
              {revealedSecret}
            </code>
            <button className="btn-ghost shrink-0" onClick={() => navigator.clipboard.writeText(revealedSecret ?? '')}>
              Copy
            </button>
          </div>
          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => setRevealedSecret(null)}>Done</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!pendingAction}
        onClose={() => setPendingAction(null)}
        onConfirm={confirmPending}
        busy={deleteKey.isPending || deleteHook.isPending}
        title={pendingAction?.kind === 'key' ? 'Revoke API key' : 'Delete webhook'}
        body={pendingAction?.kind === 'key' ? (
          <>Revoke <span className="font-semibold text-text">{pendingAction.label}</span>? Integrations using this key will stop working immediately.</>
        ) : (
          <>Delete the webhook <span className="font-semibold text-text">{pendingAction?.label}</span>? Its endpoint will stop receiving events.</>
        )}
        confirmLabel={pendingAction?.kind === 'key' ? 'Revoke key' : 'Delete webhook'}
      />
    </div>
  );
}
