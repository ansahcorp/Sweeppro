import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check } from 'lucide-react';
import type { BankAccount, Provider } from '@sweeppro/shared';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Badge, LoadMoreFooter, Modal, PageHeader, Spinner, fmtDate, fmtMoney } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';
import { useBranding } from '../../branding';

interface LinkableAccount {
  provider: Provider; institutionName: string; accountName: string;
  mask: string; currency: string; balance: number; mode: 'live' | 'simulated';
  // Server-side credential fields — persisted by /accounts/link into the KV
  // store for live balance pulls; never displayed or logged.
  accessToken?: string; externalAccountId?: string;
  customerId?: string; connectionId?: string;
}

interface BankProviderStatus {
  plaid: boolean; salt_edge: boolean; mono: boolean; bny: boolean;
  monoPublicKey: string | null;
}

const AGGREGATORS = new Set<Provider>(['plaid', 'salt_edge', 'mono']);

/** Minimal typings for the Plaid Link JS global (CDN script, no npm dep). */
interface PlaidLinkHandler { open: () => void; exit: () => void }
interface PlaidGlobal {
  create: (config: {
    token: string;
    onSuccess: (publicToken: string, metadata?: unknown) => void;
    onExit?: (err?: unknown, metadata?: unknown) => void;
  }) => PlaidLinkHandler;
}
declare global {
  interface Window {
    Plaid?: PlaidGlobal;
    Connect?: new (config: Record<string, unknown>) => { setup: () => void; open: () => void; close: () => void };
    '@mono.co/connect.js'?: new (config: Record<string, unknown>) => { setup: () => void; open: () => void; close: () => void };
  }
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

const PROVIDERS: { id: Provider; name: string; region: string }[] = [
  { id: 'mystocks', name: 'MyStocks (Africa)', region: 'Africa · sub-account wallet via the MyStocks partner gateway' },
  { id: 'bny', name: 'BNY Mellon', region: 'US · custody accounts via Global Payments & Trade API' },
  { id: 'plaid', name: 'Plaid', region: 'US & Canada · 10,000+ institutions' },
  { id: 'salt_edge', name: 'Salt Edge', region: 'Europe & UK · 5,000+ institutions' },
  { id: 'mono', name: 'Mono', region: 'Africa · mobile money integration' },
];

// Display labels for provider ids that don't read well capitalized.
const PROVIDER_LABELS: Record<string, string> = {
  bny: 'BNY Mellon', mystocks: 'MyStocks', plaid: 'Plaid', salt_edge: 'Salt Edge', mono: 'Mono',
};
const providerLabel = (id: string) => PROVIDER_LABELS[id] ?? id.replace('_', ' ');

export default function BankLinks() {
  const brand = useBranding();
  const qc = useQueryClient();
  const { user } = useAuth();
  // Cursor-paginated connections: 20 per page, Load-more pulls the rest.
  // Key must be a CHILD of ['accounts'] — not ['accounts-paged'], which prefix
  // invalidation does NOT match (first element differs). ['accounts','paged']
  // keeps it distinct from Monitor/SweepRules' plain `{ data: BankAccount[] }`
  // cache under ['accounts'] while still being covered by ['accounts']
  // invalidations after link/verify/sync/configure.
  const { data: pages, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['accounts', 'paged'],
    queryFn: ({ pageParam }) => api.get<{ data: BankAccount[]; nextCursor?: string; total: number }>(
      `/accounts?limit=20${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const accounts = pages?.pages.flatMap(p => p.data);
  const accountsTotal = pages?.pages[0]?.total ?? 0;

  const [pickProvider, setPickProvider] = useState(false);
  const [provider, setProvider] = useState<Provider | null>(null);
  // MyStocks connects instantly (find-or-create sub-account) instead of listing
  // linkable institutions — the rail is the user's own partner wallet.
  const connectMyStocks = useMutation({
    mutationFn: () => api.post<{ accountId: string; subAccountId: string; walletBalance: number; mode: string; created: boolean }>('/mystocks/connect', {}),
    onSuccess: () => {
      setProvider(null); setPickProvider(false); qc.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const isMyStocks = provider === 'mystocks';
  const [configure, setConfigure] = useState<BankAccount | null>(null);
  const [form, setForm] = useState<{ purpose: string[]; dailyTransferLimit: number; monthlyTransferLimit: number; singleTransferLimit: number }>({ purpose: ['source'], dailyTransferLimit: 1_000_000, monthlyTransferLimit: 5_000_000, singleTransferLimit: 250_000 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // Which aggregators have real credentials configured — drives live connect
  // flows vs the simulated catalogue.
  const { data: provStatus, isError: statusError } = useQuery({
    queryKey: ['bank-provider-status'],
    queryFn: () => api.get<BankProviderStatus>('/bank-providers/status'),
    staleTime: 60_000,
  });
  const aggProvider = provider && AGGREGATORS.has(provider) ? provider : null;
  const liveProvider = !!aggProvider && !!provStatus?.[aggProvider as 'plaid' | 'salt_edge' | 'mono'];
  // Status unreachable → fall back to the simulated catalogue rather than
  // leaving the modal shut.
  const statusReady = provStatus !== undefined || statusError;

  // Salt Edge connect state: session (customerId + connectUrl) and the accounts
  // pulled back from the provider once the user finishes in the widget tab.
  const [seSession, setSeSession] = useState<{ customerId: string; connectUrl: string } | null>(null);
  const [seAccounts, setSeAccounts] = useState<LinkableAccount[] | null>(null);
  const sePolls = useRef(0);

  const { data: linkable, isFetching: fetchingLinkable } = useQuery({
    queryKey: ['linkable', provider],
    queryFn: () => api.get<LinkableAccount[]>(`/linkable-accounts/${provider}`),
    // Simulated catalogue only — live providers use their own connect flows.
    enabled: !!provider && !isMyStocks && statusReady && !liveProvider,
  });

  const link = useMutation({
    mutationFn: (acct: LinkableAccount) => api.post('/accounts/link', acct),
    onSuccess: () => { setProvider(null); setPickProvider(false); resetConnectState(); qc.invalidateQueries({ queryKey: ['accounts'] }); },
    onError: (e: Error) => setError(e.message),
  });

  /** Link every draft returned by a provider exchange (Plaid / Mono). */
  const linkAll = async (drafts: LinkableAccount[]) => {
    if (!drafts.length) { setError('The provider returned no accounts.'); setBusy(null); return; }
    for (const d of drafts) await api.post('/accounts/link', d);
    setProvider(null); setPickProvider(false); resetConnectState();
    qc.invalidateQueries({ queryKey: ['accounts'] });
    setBusy(null);
  };

  const resetConnectState = () => { setSeSession(null); setSeAccounts(null); sePolls.current = 0; };

  // ── Plaid live flow ────────────────────────────────────────────────────────
  const startPlaid = async () => {
    setError(''); setBusy('plaid');
    try {
      const { linkToken } = await api.get<{ linkToken: string | null }>('/plaid/link-token');
      if (!linkToken) { setError('Plaid is not configured — ask an admin to add credentials under Integrations.'); setBusy(null); return; }
      await loadScript('https://cdn.plaid.com/link/v2/stable/link-initialize.js');
      if (!window.Plaid) throw new Error('Plaid Link failed to load');
      const handler = window.Plaid.create({
        token: linkToken,
        onSuccess: (publicToken) => {
          api.post<LinkableAccount[]>('/plaid/exchange-token', { publicToken })
            .then(linkAll)
            .catch((e: Error) => { setError(e.message); setBusy(null); });
        },
        onExit: () => setBusy(null),
      });
      handler.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Plaid connect failed');
      setBusy(null);
    }
  };

  // ── Salt Edge live flow ────────────────────────────────────────────────────
  const startSaltEdge = async () => {
    setError(''); setBusy('salt_edge');
    try {
      const session = await api.post<{ customerId: string; connectUrl: string; expiresAt: string }>(
        '/saltedge/sessions', { returnTo: window.location.href });
      setSeSession({ customerId: session.customerId, connectUrl: session.connectUrl });
      window.open(session.connectUrl, '_blank', 'noopener');
      setBusy(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Salt Edge connect failed');
      setBusy(null);
    }
  };

  const fetchSaltEdgeAccounts = async (customerId: string) => {
    const drafts = await api.get<LinkableAccount[]>(`/saltedge/accounts?customerId=${encodeURIComponent(customerId)}`);
    setSeAccounts(drafts);
    return drafts;
  };

  // Poll for accounts while the Salt Edge tab is open (max ~2 min). Only a
  // non-empty result lands in state — an empty pull keeps the poll alive.
  useEffect(() => {
    if (!seSession || seAccounts !== null) return;
    const t = setInterval(() => {
      sePolls.current += 1;
      if (sePolls.current > 24) { clearInterval(t); return; }
      api.get<LinkableAccount[]>(`/saltedge/accounts?customerId=${encodeURIComponent(seSession.customerId)}`)
        .then(d => { if (d.length) { setSeAccounts(d); clearInterval(t); } })
        .catch(() => { /* provider may still be syncing — keep polling */ });
    }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seSession, seAccounts]);

  // ── Mono live flow (Mono Connect widget via CDN UMD build) ─────────────────
  const startMono = async () => {
    setError(''); setBusy('mono');
    try {
      if (!provStatus?.monoPublicKey) {
        setError('Mono Connect needs the app public key — add it under Admin → Integrations → Mono (pk_… from the Mono dashboard).');
        setBusy(null); return;
      }
      await loadScript('https://unpkg.com/@mono.co/connect.js@2.4.0/index.js');
      const ConnectCtor = window.Connect ?? window['@mono.co/connect.js'];
      if (!ConnectCtor) throw new Error('Mono Connect failed to load');
      const connect = new ConnectCtor({
        key: provStatus.monoPublicKey,
        scope: 'auth',
        data: { customer: { name: user?.name ?? `${brand.platformName} user`, email: user?.email ?? '' } },
        onSuccess: (result: unknown) => {
          // v2 returns { code }; older builds returned the token string.
          const code = typeof result === 'string' ? result : (result as { code?: string })?.code;
          if (!code) { setError('Mono Connect did not return an auth code.'); setBusy(null); return; }
          api.post<LinkableAccount[]>('/mono/exchange-token', { code })
            .then(linkAll)
            .catch((e: Error) => { setError(e.message); setBusy(null); });
        },
        onClose: () => setBusy(null),
      });
      connect.setup();
      connect.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Mono connect failed');
      setBusy(null);
    }
  };

  const verify = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/verify`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
    onError: (e: Error) => setError(e.message),
  });

  const reconnect = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/reconnect`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
    onError: (e: Error) => setError(e.message),
  });

  const sync = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/sync`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
    onError: (e: Error) => setError(e.message),
  });

  const saveConfig = useMutation({
    mutationFn: () => api.patch(`/accounts/${configure!.id}`, {
      purpose: form.purpose,
      dailyTransferLimit: form.dailyTransferLimit,
      monthlyTransferLimit: form.monthlyTransferLimit,
      singleTransferLimit: form.singleTransferLimit,
    }),
    onSuccess: () => { setConfigure(null); setError(''); qc.invalidateQueries({ queryKey: ['accounts'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const openConfigure = (a: BankAccount) => {
    setConfigure(a);
    setForm({ purpose: a.purpose, dailyTransferLimit: a.dailyTransferLimit, monthlyTransferLimit: a.monthlyTransferLimit, singleTransferLimit: a.singleTransferLimit });
  };

  const togglePurpose = (p: string) => {
    setForm(f => ({ ...f, purpose: f.purpose.includes(p) ? f.purpose.filter(x => x !== p) : [...f.purpose, p] }));
  };

  const closeProviderModal = () => { setProvider(null); setPickProvider(false); resetConnectState(); setError(''); setBusy(null); };

  /** Shared "pick an account to link" list (sim catalogue + Salt Edge results). */
  const accountPickList = (rows: LinkableAccount[] | undefined, fetching: boolean) => (
    fetching ? (
      <div className="py-8 text-center text-sm text-muted">Fetching institutions…</div>
    ) : (
      <div className="space-y-3">
        {rows?.map(a => (
          <button key={`${a.provider}-${a.mask}-${a.externalAccountId ?? ''}`} onClick={() => link.mutate(a)} disabled={link.isPending}
            className="flex w-full items-center justify-between rounded-[10px] border border-border px-4 py-3.5 text-left transition hover:border-accent/50 disabled:opacity-60">
            <div>
              <div className="font-semibold">{a.institutionName} — {a.accountName} ••{a.mask}</div>
              <div className="text-xs text-muted">{fmtMoney(a.balance, a.currency)}</div>
            </div>
            <Badge tone={a.mode === 'live' ? 'green' : 'gray'}>{a.mode}</Badge>
          </button>
        ))}
        {rows && rows.length === 0 && <div className="py-6 text-center text-sm text-muted">No accounts returned yet.</div>}
      </div>
    )
  );

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Bank Connections"
        subtitle="Connection health, account purposes, and transfer limits."
        action={<button className="btn-primary" onClick={() => setPickProvider(true)}>+ Add new account</button>}
      />

      {error && !provider && !pickProvider && (
        <div className="mb-4 flex items-center justify-between rounded-xl bg-badbg px-4 py-2.5 text-sm text-bad">
          <span>{error}</span>
          <button className="ml-3 text-xs font-semibold underline" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      <div className="space-y-4">
        {accounts?.map(a => (
          <div key={a.id} className="card p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-3">
                  <h3 className="font-bold">{a.institutionName}</h3>
                  <StateBadge lifecycle="bankHealth" state={a.health} />
                  {a.verified
                    ? <Badge tone="blue"><span className="inline-flex items-center gap-1"><Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />Verified</span></Badge>
                    : <button className="rounded-full bg-infobg px-2.5 py-0.5 text-xs font-semibold text-info hover:bg-infobg" onClick={() => verify.mutate(a.id)}>Verify account</button>}
                </div>
                <div className="mt-1 text-sm text-muted">
                  {a.accountName} ••{a.mask} · via {providerLabel(a.provider)} ({a.mode})
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {a.purpose.map(p => (
                    <span key={p} className="rounded-lg bg-raised px-2.5 py-1 text-xs capitalize text-muted">
                      {p === 'source' ? 'Sweep source' : p === 'destination' ? 'Return destination' : 'Emergency reserve'}
                    </span>
                  ))}
                </div>
              </div>
              <div className="text-right">
                <div className="font-heading text-xl font-bold tabular-nums">{fmtMoney(a.balance, a.currency)}</div>
                <div className="text-xs text-muted">synced {fmtDate(a.lastSyncAt)}</div>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4 text-xs font-semibold">
              {a.health !== 'healthy' && (
                <button className="btn-ghost !text-bad" onClick={() => reconnect.mutate(a.id)}>Reconnect</button>
              )}
              <button className="btn-ghost" onClick={() => sync.mutate(a.id)}>Refresh sync</button>
              <button className="btn-ghost" onClick={() => openConfigure(a)}>Configure limits & purpose</button>
            </div>
          </div>
        ))}
        {(accounts?.length ?? 0) > 0 && (
          <div className="card overflow-hidden">
            <LoadMoreFooter
              shown={accounts?.length ?? 0}
              total={accountsTotal}
              hasMore={!!hasNextPage}
              loading={isFetchingNextPage}
              onLoadMore={() => fetchNextPage()}
            />
          </div>
        )}
      </div>

      <div className="mt-4 rounded-[10px] border border-dashed border-border p-4 text-xs text-muted">
        Providers without API keys run in <strong>simulated mode</strong>. Add keys to <code>apps/api/.env</code> (or Admin → Integrations) to go live with no code changes.
      </div>

      {/* Step 1: pick provider */}
      <Modal open={pickProvider && !provider} onClose={() => setPickProvider(false)} title="Choose an aggregation provider">
        <div className="space-y-3">
          {PROVIDERS.map(p => (
            <button key={p.id} onClick={() => { setProvider(p.id); setError(''); resetConnectState(); }}
              className="flex w-full items-center justify-between rounded-[10px] border border-border px-4 py-3.5 text-left transition hover:border-accent/50">
              <div>
                <div className="font-semibold">{p.name}</div>
                <div className="text-xs text-muted">{p.region}</div>
              </div>
              <ArrowRight className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />
            </button>
          ))}
        </div>
      </Modal>

      {/* Step 2: MyStocks connects directly; other providers list linkable accounts */}
      {isMyStocks ? (
        <Modal open={!!provider} onClose={closeProviderModal} title="Connect MyStocks wallet">
          <p className="mb-4 text-sm text-muted">
            Creates (or reuses) your MyStocks Africa sub-account wallet through the partner
            gateway and links it for sweeps. Sandbox uses virtual funds.
          </p>
          {connectMyStocks.isPending && <div className="py-6 text-center text-sm text-muted">Creating your sub-account…</div>}
          {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={closeProviderModal}>Cancel</button>
            <button className="btn-primary" disabled={connectMyStocks.isPending} onClick={() => { setError(''); connectMyStocks.mutate(); }}>
              {connectMyStocks.isPending ? 'Connecting…' : 'Connect wallet'}
            </button>
          </div>
        </Modal>
      ) : liveProvider && aggProvider ? (
        /* Live provider connect flow (credentials configured on the API) */
        <Modal open={!!provider} onClose={closeProviderModal} title={`Connect ${PROVIDERS.find(p => p.id === aggProvider)?.name ?? aggProvider}`}>
          <div className="space-y-4">
            {aggProvider === 'plaid' && (
              <>
                <p className="text-sm text-muted">
                  Opens Plaid Link — pick your institution and account. Credentials stay with
                  Plaid; {brand.platformName} stores only the access token server-side for balance syncs.
                </p>
                <button className="btn-primary w-full" disabled={busy === 'plaid'} onClick={startPlaid}>
                  {busy === 'plaid' ? 'Opening Plaid Link…' : 'Connect with Plaid'}
                </button>
              </>
            )}

            {aggProvider === 'salt_edge' && (
              <>
                {!seSession ? (
                  <>
                    <p className="text-sm text-muted">
                      Opens the Salt Edge Connect widget in a new tab — authenticate with your
                      bank there, then come back and load your accounts.
                    </p>
                    <button className="btn-primary w-full" disabled={busy === 'salt_edge'} onClick={startSaltEdge}>
                      {busy === 'salt_edge' ? 'Creating session…' : 'Connect with Salt Edge'}
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-muted">
                      Finish connecting in the Salt Edge tab{seAccounts === null ? ' — checking for accounts automatically…' : ''}
                    </p>
                    <button className="btn-ghost w-full" onClick={() => { setError(''); fetchSaltEdgeAccounts(seSession.customerId).catch((e: Error) => setError(e.message)); }}>
                      I&apos;ve connected — load accounts
                    </button>
                    {accountPickList(seAccounts ?? undefined, false)}
                  </>
                )}
              </>
            )}

            {aggProvider === 'mono' && (
              <>
                {provStatus?.monoPublicKey ? (
                  <>
                    <p className="text-sm text-muted">
                      Opens the Mono Connect widget — link your bank or mobile-money account,
                      then the account is imported automatically.
                    </p>
                    <button className="btn-primary w-full" disabled={busy === 'mono'} onClick={startMono}>
                      {busy === 'mono' ? 'Opening Mono Connect…' : 'Connect with Mono'}
                    </button>
                  </>
                ) : (
                  <p className="rounded-xl bg-warnbg px-3 py-2 text-sm text-warn">
                    Mono is configured for API calls but the Connect widget needs the app&apos;s
                    <strong> public key</strong> — add it under Admin → Integrations → Mono
                    (pk_… from the Mono dashboard), then try again.
                  </p>
                )}
              </>
            )}

            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <div className="flex justify-end">
              <button className="btn-ghost" onClick={closeProviderModal}>Cancel</button>
            </div>
          </div>
        </Modal>
      ) : (
      <Modal open={!!provider && statusReady} onClose={closeProviderModal} title="Select account to link">
        {provider === 'bny' && (
          <p className="mb-3 text-xs text-muted">
            BNY Mellon custody accounts via the Global Payments &amp; Trade API — live balances
            when the OAuth2 client is configured (Admin → Integrations), simulated fixtures otherwise.
          </p>
        )}
        {accountPickList(linkable, fetchingLinkable)}
        {error && <div className="mt-3 rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
      </Modal>
      )}

      {/* Configure modal */}
      <Modal open={!!configure} onClose={() => setConfigure(null)} title={configure ? `Configure — ${configure.institutionName} ••${configure.mask}` : ''}>
        <div className="space-y-4">
          <div>
            <label className="label">Account purpose</label>
            <div className="flex flex-wrap gap-2">
              {[
                ['source', 'Source for sweeps'],
                ['destination', 'Destination for returns'],
                ['reserve', 'Emergency reserve'],
              ].map(([p, label]) => (
                <button key={p} type="button" onClick={() => togglePurpose(p)}
                  className={`rounded-[10px] border px-3 py-2 text-xs font-semibold transition ${form.purpose.includes(p) ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="label">Daily transfer limit</label>
              <input className="input" type="number" min={10000} step={50000} value={form.dailyTransferLimit}
                onChange={e => setForm({ ...form, dailyTransferLimit: Number(e.target.value) })} />
            </div>
            <div>
              <label className="label">Monthly transfer limit</label>
              <input className="input" type="number" min={50000} step={500000} value={form.monthlyTransferLimit}
                onChange={e => setForm({ ...form, monthlyTransferLimit: Number(e.target.value) })} />
            </div>
            <div>
              <label className="label">Single transaction limit</label>
              <input className="input" type="number" min={1000} step={10000} value={form.singleTransferLimit}
                onChange={e => setForm({ ...form, singleTransferLimit: Number(e.target.value) })} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setConfigure(null)}>Cancel</button>
            <button className="btn-primary" onClick={() => saveConfig.mutate()} disabled={saveConfig.isPending}>Save</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
