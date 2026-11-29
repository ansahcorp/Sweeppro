import { FormEvent, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle, X } from 'lucide-react';
import type { WebhookInfo } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';

interface SandboxKeyInfo {
  id: string;
  name: string;
  maskedKey: string;
  createdAt: string;
  lastUsedAt?: string;
}

interface SandboxKeyCreated extends SandboxKeyInfo {
  rawKey: string;
}

const CATEGORIES = [
  { name: 'Accounting', items: ['QuickBooks Online (recommended)', 'Xero', 'Sage', 'FreshBooks', 'Zoho Books'] },
  // MyStocks first: the ONLY investment platform with a real connector — a
  // one-click sub-account wallet (MyStocks Africa partner API; the near-overnight
  // sweep target is the MyStocks USD Basket fund on the Wallets page).
  { name: 'Investment Platforms', items: ['MyStocks Africa (wallet · USD Basket)', 'Fidelity Institutional', 'Charles Schwab', 'Vanguard'] },
  { name: 'Market Data', items: ['Bloomberg Terminal', 'Refinitiv Eikon'] },
  { name: 'Tax Software', items: ['TurboTax Business', 'TaxAct', 'H&R Block'] },
  { name: 'Notifications', items: ['Slack alerts', 'Microsoft Teams', 'Custom webhooks'] },
];

/** Provider-backed catalog row keys (real one-click connects): */
const MYSTOCKS_ROW = 'MyStocks Africa (wallet · USD Basket)';

/** Accounting catalog names (after stripping the "(recommended)" suffix)
 *  → the API's provider ids used by every /integrations/:provider/auth and
 *  /integrations/mine/* endpoint. These five use the same provider-hosted
 *  OAuth consent flow as the admin Integrations page. */
const PROVIDER_IDS: Record<string, string> = {
  'QuickBooks Online': 'quickbooks',
  'Xero': 'xero',
  'Sage': 'sage',
  'FreshBooks': 'freshbooks',
  'Zoho Books': 'zoho',
};

/** Result the /oauth/:provider/callback page postMessages back through the
 *  popup: { ok, message } plus accountCount when the exchange succeeded. */
interface OAuthHandoff { ok: boolean; message: string; accountCount?: number }

/** Bookkeeping payload from GET /integrations/accounting/accounts —
 *  live (fetched with the stored OAuth tokens) or simulated (nothing linked).
 *  Live failures carry `error` verbatim and never fabricate balances. */
interface AccountingBooks {
  mode: 'live' | 'simulated';
  error?: string;
  stale?: boolean;
  accounts: { id: string; name: string; balance: number; currency: string }[];
  fetchedAt?: string;
}

const WEBHOOK_EVENTS = [
  'sweep.completed', 'sweep.failed', 'interest.received', 'rule.triggered',
  // Repo provider lifecycle
  'repo.order.submitted', 'repo.order.settled', 'repo.order.failed', 'repo.order.cancelled',
  'repo.interest.credited', 'repo.margin.call', 'repo.position.changed',
];

/** GET /integrations/mine rows — keyed by provider id (the OAuth catalog
 *  uses provider, legacy toggle connections by name are unmatched). */
interface MyIntegration {
  userId: string;
  provider: string;
  name: string;
  connectedAt: string;
  accountCount?: number;
  mode?: 'live' | 'simulated';
}

export default function Integrations() {
  const qc = useQueryClient();
  const { data: keys, isLoading } = useQuery({ queryKey: ['sandbox-keys'], queryFn: () => api.get<SandboxKeyInfo[]>('/sandbox-keys') });
  const { data: hooks } = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<WebhookInfo[]>('/webhooks') });
  const { data: mine } = useQuery({ queryKey: ['my-integrations'], queryFn: () => api.get<MyIntegration[]>('/integrations/mine') });
  // Bookkeeping books: real QuickBooks/Xero balances when linked, simulated book otherwise.
  const { data: books } = useQuery({
    queryKey: ['accounting-books'],
    queryFn: () => api.get<AccountingBooks>('/integrations/accounting/accounts'),
    refetchInterval: 120_000,
  });

  // ── Provider-hosted OAuth consent (accounting providers) ────────────────────
  // Same handshake as the admin Configure modal: the API mints state for CSRF
  // (stored per user), the popup lands on /oauth/:provider/callback which
  // exchanges the code server-side, and the result comes back via postMessage
  // from the same origin. A successful handoff records the link through the
  // /integrations/mine/connect endpoint — the Connect button no longer relays
  // through the retired /integrations/:name/toggle route.
  const [oauthStatus, setOauthStatus] = useState<{ provider: string; ok: boolean; message: string } | null>(null);
  const popupRef = useRef<Window | null>(null);
  const handoffListenerRef = useRef<((e: MessageEvent) => void) | null>(null);

  useEffect(() => () => {
    // Popup still open when the page unmounts — close it and drop the
    // listener so a late handoff can't reach a stale opener.
    popupRef.current?.close();
    if (handoffListenerRef.current) window.removeEventListener('message', handoffListenerRef.current);
  }, []);

  const recordConnect = useMutation({
    mutationFn: (vars: { provider: string; accountCount?: number }) => api.post('/integrations/mine/connect', vars),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-integrations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
      qc.invalidateQueries({ queryKey: ['accounting-books'] }); // books now reflect the real link
    },
  });

  const disconnectProvider = useMutation({
    mutationFn: (provider: string) => api.post<{ connected: boolean }>('/integrations/mine/disconnect', { provider }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounting-books'] }),
  });

  const startOAuth = useMutation({
    mutationFn: async (provider: string) => {
      const { url } = await api.get<{ url: string; state: string }>(`/integrations/${provider}/auth`);
      const w = window.open(url, 'provider-oauth', 'popup=true,width=520,height=680');
      if (!w) throw new Error('Popup blocked — allow popups for this site and try again.');
      popupRef.current = w;
      // Resolve when the callback page (same origin) postMessages its result;
      // e.source keeps a forged message from another window from resolving.
      return new Promise<{ provider: string; handoff: OAuthHandoff }>((resolve, reject) => {
        const timer = setInterval(() => {
          if (w.closed) { cleanup(); reject(new Error('Authorization window was closed before completing.')); }
        }, 500);
        const cleanup = () => {
          clearInterval(timer);
          if (handoffListenerRef.current) window.removeEventListener('message', handoffListenerRef.current);
          handoffListenerRef.current = null;
        };
        const onMessage = (e: MessageEvent) => {
          if (e.source !== w || e.origin !== window.location.origin) return; // only trust our popup, same origin
          const data = e.data as OAuthHandoff;
          if (typeof data?.ok !== 'boolean' || typeof data?.message !== 'string') return;
          cleanup();
          resolve({ provider, handoff: { ...data, accountCount: typeof data.accountCount === 'number' ? data.accountCount : undefined } });
        };
        handoffListenerRef.current = onMessage;
        window.addEventListener('message', onMessage);
      });
    },
    onSuccess: ({ provider, handoff }) => {
      setOauthStatus({ provider, ok: handoff.ok, message: handoff.message });
      if (handoff.ok) recordConnect.mutate({ provider, accountCount: handoff.accountCount });
    },
    onError: (e: Error, provider: string) => {
      setOauthStatus({ provider, ok: false, message: e.message });
      popupRef.current?.close();
    },
  });

  const toggleIntegration = useMutation({
    mutationFn: (name: string) => api.post<{ name: string; connected: boolean }>(`/integrations/${encodeURIComponent(name)}/toggle`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-integrations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  // ── MyStocks one-click wallet connect (real partner rail) ──────────────────
  // POST /mystocks/connect find-or-creates the user's MyStocks sub-account
  // wallet (idempotent on the platform uid) and links it as a bank account.
  // Requires the admin-configured partner key; its error surfaces verbatim.
  const [msResult, setMsResult] = useState<{ ok: boolean; message: string; balance?: number } | null>(null);
  const mystocksConnect = useMutation({
    mutationFn: () => api.post<{ subAccountId: string; walletBalance: number; created: boolean; mode: string }>('/mystocks/connect', {}),
    onSuccess: (r) => {
      setMsResult({ ok: true, message: `${r.created ? 'Wallet created' : 'Wallet linked'} — sub-account ${r.subAccountId} (${r.mode}). Idle cash invests into the MyStocks USD Basket from the Wallets page.`, balance: r.walletBalance });
      qc.invalidateQueries({ queryKey: ['my-integrations'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (e: Error) => setMsResult({ ok: false, message: e.message }),
  });

  const [keyModal, setKeyModal] = useState(false);
  const [hookModal, setHookModal] = useState(false);
  const [keyForm, setKeyForm] = useState({ name: '' });
  const [hookForm, setHookForm] = useState({ url: '', events: ['sweep.completed'] as string[] });
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const createKey = useMutation({
    mutationFn: () => api.post<SandboxKeyCreated>('/sandbox-keys', { name: keyForm.name }),
    onSuccess: k => {
      setKeyModal(false); setError('');
      setCreatedKey(k.rawKey); // real server-minted key, shown once
      qc.invalidateQueries({ queryKey: ['sandbox-keys'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const deleteKey = useMutation({
    mutationFn: (id: string) => api.del(`/sandbox-keys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sandbox-keys'] }),
  });

  const createHook = useMutation({
    mutationFn: () => api.post('/webhooks', hookForm),
    onSuccess: () => { setHookModal(false); qc.invalidateQueries({ queryKey: ['webhooks'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const deleteHook = useMutation({
    mutationFn: (id: string) => api.del(`/webhooks/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }),
  });

  const submitKey = (e: FormEvent) => { e.preventDefault(); createKey.mutate(); };
  const submitHook = (e: FormEvent) => { e.preventDefault(); createHook.mutate(); };

  const hookRows = usePagedRows(hooks ?? [], [hooks]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Integrations" subtitle="Connect accounting, investment, and data platforms — plus API access." />

      {/* Catalog */}
      <div className="grid gap-4 md:grid-cols-2">
        {CATEGORIES.map(cat => (
          <div key={cat.name} className="card p-5">
            <h3 className="mb-3 font-bold">{cat.name}</h3>
            {cat.name === 'Accounting' && (
              <>
                <p className="mb-3 rounded-[10px] bg-raised px-3 py-2.5 text-xs text-muted">
                  <span className="font-semibold text-text">Provider-hosted consent.</span> Connect opens the provider's own
                  authorization page in a popup — you sign in on the provider's site and your credentials never touch this
                  app. Your admin must add the provider's client credentials in Admin → Integrations first.
                </p>
                {/* Bookkeeping books — real balances once a provider is linked. */}
                {books && (
                  <div className="mb-3 rounded-[10px] bg-raised px-3 py-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">Connected books</span>
                      <Badge tone={books.mode === 'live' && !books.stale && !books.error ? 'green' : books.mode === 'live' ? 'gold' : 'gray'}>
                        {books.mode === 'live'
                          ? <span className="inline-flex items-center gap-1">{books.error ? 'last-known' : books.stale ? 'cached snapshot' : 'live'}<Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" /></span>
                          : <span className="inline-flex items-center gap-1">simulated<Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" /></span>}
                      </Badge>
                    </div>
                    {books.accounts.length > 0 ? (
                      <div className="mt-2 space-y-1.5">
                        {books.accounts.map(a => (
                          <div key={a.id} className="flex items-center justify-between text-xs">
                            <span className="text-muted">{a.name}</span>
                            <span className="font-mono">{fmtMoney(a.balance, a.currency)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-muted">No accounts returned by the provider yet.</p>
                    )}
                    {(books.error || books.stale) && (
                      <p className={`mt-2 text-xs ${books.error ? 'text-red-500' : 'text-muted'}`}>
                        {books.error
                          ? <span className="inline-flex items-center gap-1"><X className="h-3.5 w-3.5 text-red-500" strokeWidth={2.5} aria-hidden="true" />{books.error}</span>
                          : `Snapshot from ${books.fetchedAt ? new Date(books.fetchedAt).toLocaleString() : 'connect time'}`}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            <div className="space-y-2">
              {cat.items.map(item => {
                const baseName = item.replace(' (recommended)', '');
                const providerId = PROVIDER_IDS[baseName];
                if (providerId) {
                  // OAuth accounting provider — connect = provider-hosted consent
                  // popup; link state comes from GET /integrations/mine.
                  const link = mine?.find(i => i.provider === providerId);
                  const connected = !!link;
                  const popping = startOAuth.isPending && startOAuth.variables === providerId;
                  const dropping = disconnectProvider.isPending && disconnectProvider.variables === providerId;
                  return (
                    <div key={item}>
                      <div className="flex items-center justify-between rounded-[10px] bg-raised px-3 py-2.5 text-sm">
                        <span>{item}</span>
                        <button
                          className={`text-xs font-semibold ${connected ? 'text-muted hover:text-red-500' : 'text-accent hover:underline'}`}
                          disabled={popping || dropping || recordConnect.isPending}
                          onClick={() => {
                            setOauthStatus(null);
                            if (connected) disconnectProvider.mutate(providerId);
                            else startOAuth.mutate(providerId);
                          }}>
                          {popping ? 'Connecting…' : dropping ? 'Disconnecting…' : connected
                            ? <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />Connected{link.mode ? ` · ${link.mode}` : ''} — Disconnect</span>
                            : 'Connect'}
                        </button>
                      </div>
                      {oauthStatus?.provider === providerId && (
                        <div className={`mt-1.5 flex items-center gap-1 px-1 text-xs ${oauthStatus.ok ? 'text-emerald-600' : 'text-red-500'}`}>
                          {oauthStatus.ok ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{oauthStatus.message}
                          {oauthStatus.ok && recordConnect.isPending && <span className="text-muted"> · recording link…</span>}
                        </div>
                      )}
                    </div>
                  );
                }
                if (item === MYSTOCKS_ROW) {
                  const busy = mystocksConnect.isPending;
                  return (
                    <div key={item}>
                      <div className="flex items-center justify-between rounded-[10px] bg-raised px-3 py-2.5 text-sm">
                        <div>
                          <span>{item}</span>
                          <span className="block text-[10px] text-muted">Sub-account wallet · USD Basket sweep target · African equities/funds</span>
                        </div>
                        <button
                          className={`text-xs font-semibold text-accent hover:underline disabled:text-muted`}
                          disabled={busy}
                          title={busy ? 'Connecting…' : 'One click creates/links your MyStocks sub-account wallet (needs the admin-saved partner key).'}
                          onClick={() => { setMsResult(null); mystocksConnect.mutate(); }}>
                          {busy ? 'Connecting…' : 'Connect'}
                        </button>
                      </div>
                      {msResult && (
                        <p className={`mt-1.5 flex items-center gap-1 px-1 text-xs ${msResult.ok ? 'text-emerald-600' : 'text-red-500'}`}>
                          {msResult.ok ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{msResult.message}
                        </p>
                      )}
                    </div>
                  );
                }
                // Platform-adapter rows (MyStocks aside): there is no server-side
                // connector behind these names today — the old fake /toggle
                // endpoint is RETIRED, so clicking Connect here would 404.
                // Be honest: connection happens admin-side through Admin →
                // Integrations (Bloomberg/market data, tax, notification
                // webhooks are all admin-configured platform credentials).
                void baseName;
                void toggleIntegration;
                return (
                  <div key={item} className="flex items-center justify-between rounded-[10px] bg-raised px-3 py-2.5 text-sm">
                    <span>{item}</span>
                    <span
                      className="text-[11px] text-muted"
                      title="Platform adapters are connected by your admin with one click in Admin → Integrations, after saving the provider's credentials there.">
                      via Admin → Integrations
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Sandbox keys */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">API Access</span>
          <button className="btn-primary !px-4 !py-2 text-xs" onClick={() => { setCreatedKey(null); setKeyModal(true); }}>+ Generate sandbox key</button>
        </div>
        {keys && keys.length > 0 ? (
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Name</Th><Th>Key</Th><Th>Created</Th><Th>Last used</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {keys.map(k => (
                <tr key={k.id}>
                  <Td className="font-medium">{k.name}</Td>
                  <Td className="font-mono text-xs">{k.maskedKey}</Td>
                  <Td className="text-xs text-muted">{new Date(k.createdAt).toLocaleDateString()}</Td>
                  <Td className="text-xs text-muted">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString() : 'Never'}</Td>
                  <Td className="text-right">
                    <button className="text-sm text-muted hover:text-red-500" onClick={() => deleteKey.mutate(k.id)}>Revoke</button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="px-5 py-8 text-center text-sm text-muted">No sandbox keys yet.</div>
        )}
      </div>

      {/* Webhooks */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">Webhooks</span>
          <button className="btn-primary !px-4 !py-2 text-xs" onClick={() => setHookModal(true)}>+ Add webhook</button>
        </div>
        {hooks && hooks.length > 0 ? (
          <div className="divide-y divide-border">
            {hookRows.pageRows.map(w => (
              <div key={w.id} className="flex items-center justify-between px-5 py-4">
                <div>
                  <div className="font-mono text-sm">{w.url}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {w.events.map(e => <Badge key={e} tone="blue">{e}</Badge>)}
                  </div>
                </div>
                <button className="text-sm text-muted hover:text-red-500" onClick={() => deleteHook.mutate(w.id)}>Remove</button>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-5 py-8 text-center text-sm text-muted">No webhooks configured.</div>
        )}
        <TablePager page={hookRows.page} pageCount={hookRows.pageCount} total={hookRows.total} setPage={hookRows.setPage} label="webhooks" />
      </div>

      {/* Sandbox key modal */}
      <Modal open={keyModal} onClose={() => setKeyModal(false)} title="Generate sandbox key">
        <form onSubmit={submitKey} className="space-y-4">
          <div>
            <label className="label">Key name</label>
            <input className="input" value={keyForm.name} onChange={e => setKeyForm({ ...keyForm, name: e.target.value })}
              placeholder="e.g. Local integration testing" required />
          </div>
          <p className="text-sm text-muted">
            Sandbox keys (<code className="font-mono text-xs">sk_test_…</code>) authenticate every <code className="font-mono text-xs">/api</code> endpoint
            at the sandbox rate limit of 100 req/min — maximum of 5 keys.
          </p>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setKeyModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={createKey.isPending}>Generate</button>
          </div>
        </form>
      </Modal>

      {/* Created key reveal */}
      <Modal open={!!createdKey} onClose={() => setCreatedKey(null)} title="API key created">
        <div className="space-y-4 text-sm">
          <p className="text-muted">Copy this key now — it will not be shown again.</p>
          <div className="break-all rounded-[10px] bg-raised px-4 py-3 font-mono text-xs">{createdKey}</div>
          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => {
              navigator.clipboard?.writeText(createdKey ?? '');
              setCreatedKey(null);
            }}>Copy & close</button>
          </div>
        </div>
      </Modal>

      {/* Webhook modal */}
      <Modal open={hookModal} onClose={() => setHookModal(false)} title="Add webhook">
        <form onSubmit={submitHook} className="space-y-4">
          <div>
            <label className="label">Endpoint URL</label>
            <input className="input" type="url" value={hookForm.url} onChange={e => setHookForm({ ...hookForm, url: e.target.value })}
              placeholder="https://myapp.com/sweeppro-webhook" required />
          </div>
          <div>
            <label className="label">Events</label>
            <div className="space-y-2">
              {WEBHOOK_EVENTS.map(ev => (
                <label key={ev} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-emerald-500"
                    checked={hookForm.events.includes(ev)}
                    onChange={e => setHookForm(f => ({
                      ...f,
                      events: e.target.checked ? [...f.events, ev] : f.events.filter(x => x !== ev),
                    }))} />
                  <span className="font-mono text-xs">{ev}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setHookModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={createHook.isPending}>Add webhook</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
