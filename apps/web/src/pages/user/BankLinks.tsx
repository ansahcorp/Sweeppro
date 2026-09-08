import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BankAccount, Provider } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, fmtDate, fmtMoney } from '../../components/ui';

interface LinkableAccount {
  provider: Provider; institutionName: string; accountName: string;
  mask: string; currency: string; balance: number; mode: 'live' | 'simulated';
}

const PROVIDERS: { id: Provider; name: string; region: string }[] = [
  { id: 'plaid', name: 'Plaid', region: 'US & Canada · 10,000+ institutions' },
  { id: 'salt_edge', name: 'Salt Edge', region: 'Europe & UK · 5,000+ institutions' },
  { id: 'mono', name: 'Mono', region: 'Africa · mobile money integration' },
];

const HEALTH = {
  healthy: { tone: 'green' as const, label: '● Healthy' },
  attention: { tone: 'gold' as const, label: '◐ Attention needed' },
  disconnected: { tone: 'red' as const, label: '● Disconnected' },
};

export default function BankLinks() {
  const qc = useQueryClient();
  const { data: accounts, isLoading } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<BankAccount[]>('/accounts') });

  const [pickProvider, setPickProvider] = useState(false);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [configure, setConfigure] = useState<BankAccount | null>(null);
  const [form, setForm] = useState<{ purpose: string[]; dailyTransferLimit: number; monthlyTransferLimit: number; singleTransferLimit: number }>({ purpose: ['source'], dailyTransferLimit: 1_000_000, monthlyTransferLimit: 5_000_000, singleTransferLimit: 250_000 });
  const [error, setError] = useState('');

  const { data: linkable, isFetching: fetchingLinkable } = useQuery({
    queryKey: ['linkable', provider],
    queryFn: () => api.get<LinkableAccount[]>(`/linkable-accounts/${provider}`),
    enabled: !!provider,
  });

  const link = useMutation({
    mutationFn: (acct: LinkableAccount) => api.post('/accounts/link', acct),
    onSuccess: () => { setProvider(null); setPickProvider(false); qc.invalidateQueries({ queryKey: ['accounts'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const verify = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/verify`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
  });

  const reconnect = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/reconnect`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
  });

  const sync = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/sync`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounts'] }),
  });

  const saveConfig = useMutation({
    mutationFn: () => api.patch(`/accounts/${configure!.id}`, {
      purpose: form.purpose,
      dailyTransferLimit: form.dailyTransferLimit,
      monthlyTransferLimit: form.monthlyTransferLimit,
      singleTransferLimit: form.singleTransferLimit,
    }),
    onSuccess: () => { setConfigure(null); qc.invalidateQueries({ queryKey: ['accounts'] }); },
  });

  const openConfigure = (a: BankAccount) => {
    setConfigure(a);
    setForm({ purpose: a.purpose, dailyTransferLimit: a.dailyTransferLimit, monthlyTransferLimit: a.monthlyTransferLimit, singleTransferLimit: a.singleTransferLimit });
  };

  const togglePurpose = (p: string) => {
    setForm(f => ({ ...f, purpose: f.purpose.includes(p) ? f.purpose.filter(x => x !== p) : [...f.purpose, p] }));
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Bank Connections"
        subtitle="Connection health, account purposes, and transfer limits."
        action={<button className="btn-primary" onClick={() => setPickProvider(true)}>+ Add new account</button>}
      />

      <div className="space-y-4">
        {accounts?.map(a => (
          <div key={a.id} className="card p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-3">
                  <h3 className="font-bold">{a.institutionName}</h3>
                  <Badge tone={HEALTH[a.health].tone}>{HEALTH[a.health].label}</Badge>
                  {a.verified
                    ? <Badge tone="blue">✓ Verified</Badge>
                    : <button className="rounded-full bg-blue-500/10 px-2.5 py-0.5 text-xs font-semibold text-blue-500 hover:bg-blue-500/20" onClick={() => verify.mutate(a.id)}>Verify account</button>}
                </div>
                <div className="mt-1 text-sm text-muted">
                  {a.accountName} ••{a.mask} · via <span className="capitalize">{a.provider.replace('_', ' ')}</span> ({a.mode})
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
                <div className="text-xl font-extrabold">{fmtMoney(a.balance, a.currency)}</div>
                <div className="text-xs text-muted">synced {fmtDate(a.lastSyncAt)}</div>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4 text-xs font-semibold">
              {a.health !== 'healthy' && (
                <button className="rounded-lg bg-red-500/10 px-3 py-1.5 text-red-500 hover:bg-red-500/20" onClick={() => reconnect.mutate(a.id)}>Reconnect</button>
              )}
              <button className="rounded-lg bg-raised px-3 py-1.5 hover:border-accent/40" onClick={() => sync.mutate(a.id)}>Refresh sync</button>
              <button className="rounded-lg bg-raised px-3 py-1.5 hover:border-accent/40" onClick={() => openConfigure(a)}>Configure limits & purpose</button>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 rounded-2xl border border-dashed border-border p-4 text-xs text-muted">
        Providers without API keys run in <strong>simulated mode</strong>. Add keys to <code>apps/api/.env</code> to go live with no code changes.
      </div>

      {/* Step 1: pick provider */}
      <Modal open={pickProvider && !provider} onClose={() => setPickProvider(false)} title="Choose an aggregation provider">
        <div className="space-y-3">
          {PROVIDERS.map(p => (
            <button key={p.id} onClick={() => { setProvider(p.id); setError(''); }}
              className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3.5 text-left transition hover:border-accent/50">
              <div>
                <div className="font-semibold">{p.name}</div>
                <div className="text-xs text-muted">{p.region}</div>
              </div>
              <span className="text-accent">→</span>
            </button>
          ))}
        </div>
      </Modal>

      {/* Step 2: pick account */}
      <Modal open={!!provider} onClose={() => { setProvider(null); setPickProvider(false); }} title="Select account to link">
        {fetchingLinkable ? (
          <div className="py-8 text-center text-sm text-muted">Fetching institutions…</div>
        ) : (
          <div className="space-y-3">
            {linkable?.map(a => (
              <button key={`${a.provider}-${a.mask}`} onClick={() => link.mutate(a)} disabled={link.isPending}
                className="flex w-full items-center justify-between rounded-xl border border-border px-4 py-3.5 text-left transition hover:border-accent/50 disabled:opacity-60">
                <div>
                  <div className="font-semibold">{a.institutionName} — {a.accountName} ••{a.mask}</div>
                  <div className="text-xs text-muted">{fmtMoney(a.balance, a.currency)}</div>
                </div>
                <Badge tone={a.mode === 'live' ? 'green' : 'gray'}>{a.mode}</Badge>
              </button>
            ))}
          </div>
        )}
        {error && <div className="mt-3 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
      </Modal>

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
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${form.purpose.includes(p) ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted'}`}>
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
