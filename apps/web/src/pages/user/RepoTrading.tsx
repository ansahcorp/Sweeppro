import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RepoOrder, RepoPortfolio, RepoPosition, RepoProviderConnection, RepoRiskDashboard } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, EmptyState, Modal, PageHeader, Spinner, StatCard, Td, Th, fmtDate, fmtMoney } from '../../components/ui';

const PROVIDER_BADGE: Record<string, 'green' | 'gray' | 'blue'> = { live: 'green', simulated: 'blue' };
const STATUS_BADGE: Record<string, 'green' | 'gold' | 'blue' | 'red' | 'gray'> = {
  settled: 'green', matched: 'blue', submitted: 'blue', drafted: 'gray',
  failed: 'red', cancelled: 'gray', rejected: 'red',
};

function providerTone(c: RepoProviderConnection): 'green' | 'gray' | 'blue' {
  return c.mode === 'live' ? (c.status === 'connected' ? 'green' : 'gray') : 'blue';
}

export default function RepoTrading() {
  const qc = useQueryClient();
  const [orderOpen, setOrderOpen] = useState(false);
  const [form, setForm] = useState({ repoPortfolioId: '', side: 'sweep_in', amount: '' });
  const [formError, setFormError] = useState('');
  const [activeTab, setActiveTab] = useState<'portfolios' | 'orders' | 'risk'>('portfolios');

  const providers = useQuery({ queryKey: ['repo-providers'], queryFn: () => api.get<{ providers: (RepoProviderConnection & { anchorRatePct?: number | null })[]; market: { stale: boolean; fetchedAt: string } | null }>('/repo/providers') });
  const portfolios = useQuery({ queryKey: ['repo-portfolios'], queryFn: () => api.get<(RepoPortfolio & { quoteRatePct: number; providerName: string })[]>('/repo/portfolios') });
  const positions = useQuery({ queryKey: ['repo-positions'], queryFn: () => api.get<RepoPosition[]>('/repo/positions') });
  const orders = useQuery({ queryKey: ['repo-orders'], queryFn: () => api.get<RepoOrder[]>('/repo/orders') });
  const risk = useQuery({ queryKey: ['repo-risk'], queryFn: () => api.get<RepoRiskDashboard>('/repo/risk') });

  const placeOrder = useMutation({
    mutationFn: () => api.post<RepoOrder>('/repo/orders', {
      repoPortfolioId: form.repoPortfolioId,
      side: form.side,
      amount: Number(form.amount),
      idempotencyKey: `web-${Date.now()}`,
    }),
    onSuccess: () => {
      setOrderOpen(false); setFormError('');
      qc.invalidateQueries({ queryKey: ['repo-orders'] });
      qc.invalidateQueries({ queryKey: ['repo-positions'] });
      qc.invalidateQueries({ queryKey: ['repo-risk'] });
      qc.invalidateQueries({ queryKey: ['repo-portfolios'] });
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const cancelOrder = useMutation({
    mutationFn: (id: string) => api.post(`/repo/orders/${id}/cancel`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['repo-orders'] }); qc.invalidateQueries({ queryKey: ['repo-positions'] }); },
    onError: (e: Error) => setFormError(e.message),
  });

  const submit = (e: FormEvent) => { e.preventDefault(); if (!form.repoPortfolioId || !form.amount) return setFormError('Select a portfolio and enter an amount'); placeOrder.mutate(); };

  const summary = useMemo(() => {
    const open = positions.data ?? [];
    return {
      outstanding: open.reduce((a, p) => a + p.repoOutstanding, 0),
      // Idle cash is a user-level number — the same idle USD is shown per
      // venue (capped by each venue's remaining capacity), so it must be
      // taken once, not summed across venues.
      cash: open.length ? Math.max(...open.map(p => p.cashAvailable)) : 0,
      accrued: open.reduce((a, p) => a + p.accruedInterest, 0),
    };
  }, [positions.data]);

  if (providers.isLoading || portfolios.isLoading) return <Spinner label="Connecting to repo venues…" />;

  const selected = portfolios.data?.find(p => p.id === form.repoPortfolioId);
  const stale = providers.data?.market?.stale;

  return (
    <div>
      <PageHeader title="Repo Trading" subtitle="Deploy idle cash into tri-party and GCF repo across institutional venues — live quotes priced off real reference rates." />

      {/* Provider health strip */}
      <div className="mb-5 flex flex-wrap gap-2">
        {providers.data?.providers.map(c => (
          <div key={c.id} className="card flex items-center gap-2.5 px-3.5 py-2 text-xs">
            <Badge tone={providerTone(c)}>{c.mode === 'live' ? '● live' : '◐ paper'}</Badge>
            <span className="font-semibold">{c.name}</span>
            <span className="text-muted">{c.transport.split('·')[0].trim()}</span>
            {c.anchorRatePct != null && <span className="text-muted">anchor {c.anchorRatePct}%</span>}
            {c.mode === 'live' && c.status !== 'connected' && <span className="text-red-500">health: {c.status}</span>}
          </div>
        ))}
        {stale && <Badge tone="gold">market snapshot stale — quotes may lag</Badge>}
      </div>

      {/* KPI row */}
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <StatCard label="Repo principal outstanding" value={fmtMoney(summary.outstanding)} sub={`${(positions.data ?? []).filter(p => p.openTrades > 0).length} venue(s) with open trades`} />
        <StatCard label="Deployable cash (idle USD)" value={fmtMoney(summary.cash)} sub="Uninvested USD balances · per-venue caps apply" />
        <StatCard label="Accrued interest (open trades)" value={fmtMoney(summary.accrued, 'USD')} sub={risk.data ? `effective ${risk.data.effectiveRatePct}% vs market ${risk.data.marketRatePct}% (${risk.data.deltaBps >= 0 ? '+' : ''}${risk.data.deltaBps} bps)` : undefined} />
      </div>

      {/* Tabs */}
      <div className="mb-4 flex gap-1.5">
        {([['portfolios', 'Portfolios & Quotes'], ['orders', `Orders (${orders.data?.length ?? 0})`], ['risk', 'Risk']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setActiveTab(k)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${activeTab === k ? 'bg-accent text-white' : 'bg-raised text-muted hover:text-foreground'}`}>
            {label}
          </button>
        ))}
        <div className="ml-auto">
          <button className="btn-primary !px-4 !py-2 text-xs" onClick={() => { setFormError(''); setOrderOpen(true); }}>+ Place repo order</button>
        </div>
      </div>

      {activeTab === 'portfolios' && (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead className="bg-raised">
              <tr>
                <Th>Portfolio</Th><Th>Venue</Th><Th>Term</Th><Th>Quote rate</Th><Th>Min / Max</Th><Th>Collateral baskets</Th><Th>Mode</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(portfolios.data ?? []).map(p => (
                <tr key={p.id} className="hover:bg-raised/40">
                  <Td className="font-medium">{p.name}</Td>
                  <Td><span className="text-xs text-muted">{p.providerName}</span></Td>
                  <Td>{p.termDays === 1 ? 'Overnight' : `${p.termDays}-day`} · {p.currency}</Td>
                  <Td className="font-mono">{p.quoteRatePct.toFixed(3)}%</Td>
                  <Td className="text-xs text-muted">{fmtMoney(p.minAmount)} — {fmtMoney(p.maxAmount)}</Td>
                  <Td><span className="max-w-[220px] truncate text-xs text-muted">{p.collateralBaskets.join(', ')}</span></Td>
                  <Td><Badge tone={PROVIDER_BADGE[p.mode] ?? 'gray'}>{p.mode}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </table>
          {(portfolios.data ?? []).length === 0 && <EmptyState icon="▤" title="No repo portfolios" hint="Connect a venue or use the paper desk to start." />}
        </div>
      )}

      {activeTab === 'orders' && (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Order</Th><Th>Side</Th><Th>Amount</Th><Th>Rate</Th><Th>Status</Th><Th>Placed</Th><th /></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(orders.data ?? []).map(o => (
                <tr key={o.id} className="hover:bg-raised/40">
                  <Td className="font-mono text-xs">{o.id}</Td>
                  <Td className="text-xs uppercase">{o.side.replace('_', ' ')}</Td>
                  <Td>{fmtMoney(o.amount, o.currency)}</Td>
                  <Td className="font-mono">{o.expectedRatePct}%</Td>
                  <Td>
                    <Badge tone={STATUS_BADGE[o.status] ?? 'gray'}>{o.status}</Badge>
                    {o.rejectionReason && <div className="mt-1 max-w-[260px] text-[11px] text-red-500">{o.rejectionReason}</div>}
                  </Td>
                  <Td className="text-xs text-muted">{fmtDate(o.createdAt)}</Td>
                  <Td className="text-right">
                    {(o.status === 'submitted' || o.status === 'matched') && (
                      <button className="text-xs font-semibold text-red-500 hover:underline" onClick={() => cancelOrder.mutate(o.id)}>Cancel</button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {(orders.data ?? []).length === 0 && <EmptyState icon="⇄" title="No repo orders yet" hint="Place an overnight sweep-in to deploy idle cash." />}
        </div>
      )}

      {activeTab === 'risk' && risk.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card overflow-hidden">
            <h3 className="border-b border-border px-5 py-3.5 text-sm font-bold">Exposure by provider</h3>
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Provider</Th><Th>Outstanding</Th><Th>Wtd rate</Th><Th>Wtd term</Th><Th>Share</Th><Th>Mode</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {risk.data.byProvider.map(p => (
                  <tr key={p.providerId}>
                    <Td className="text-xs uppercase">{p.providerId}</Td>
                    <Td>{fmtMoney(p.outstanding)}</Td>
                    <Td className="font-mono">{p.weightedRatePct}%</Td>
                    <Td>{p.weightedTermDays}d</Td>
                    <Td>{p.concentrationPct}%</Td>
                    <Td><Badge tone={p.mode === 'live' ? 'green' : 'blue'}>{p.mode}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {risk.data.byProvider.length === 0 && <EmptyState icon="◎" title="No open exposure" />}
          </div>
          <div className="space-y-4">
            <div className="card p-5">
              <h3 className="mb-2 text-sm font-bold">Upcoming maturities</h3>
              {risk.data.upcomingMaturities.length === 0 ? <p className="text-sm text-muted">No open maturities.</p> : (
                <ul className="space-y-2 text-sm">
                  {risk.data.upcomingMaturities.map((m, i) => (
                    <li key={i} className="flex justify-between">
                      <span className="text-muted">{fmtDate(m.at)} · {m.providerId.toUpperCase()}</span>
                      <span className="font-mono">{fmtMoney(m.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card p-5">
              <h3 className="mb-2 text-sm font-bold">Rate position</h3>
              <p className="text-sm">Blended book rate <span className="font-mono font-bold">{risk.data.effectiveRatePct}%</span> vs market anchor <span className="font-mono">{risk.data.marketRatePct}%</span></p>
              <p className={`mt-1 text-sm ${risk.data.deltaBps >= 0 ? 'text-green-600' : 'text-red-500'}`}>{risk.data.deltaBps >= 0 ? '+' : ''}{risk.data.deltaBps} bps {risk.data.deltaBps >= 0 ? 'ahead of' : 'behind'} the overnight market</p>
            </div>
          </div>
        </div>
      )}

      {/* Order modal */}
      <Modal open={orderOpen} onClose={() => setOrderOpen(false)} title="Place repo order">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-muted">Repo portfolio</label>
            <select className="input w-full" value={form.repoPortfolioId}
              onChange={e => { setForm(f => ({ ...f, repoPortfolioId: e.target.value })); setFormError(''); }}>
              <option value="">Select a portfolio…</option>
              {(portfolios.data ?? []).map(p => (
                <option key={p.id} value={p.id}>{p.providerName} · {p.name} · {p.currency} @ {p.quoteRatePct.toFixed(3)}%</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-muted">Direction</label>
              <select className="input w-full" value={form.side}
                onChange={e => setForm(f => ({ ...f, side: e.target.value }))}>
                <option value="sweep_in">Sweep in (deploy cash)</option>
                <option value="sweep_out">Sweep out (withdraw)</option>
                <option value="term_open">Open term repo</option>
                <option value="term_close">Close term repo</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-muted">Amount ({selected?.currency ?? 'USD'})</label>
              <input className="input w-full" type="number" min={selected?.minAmount ?? 1} step={1000} placeholder={selected ? `min ${selected.minAmount.toLocaleString()}` : '100,000'}
                value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} />
            </div>
          </div>
          {selected && (
            <p className="text-xs text-muted">
              {selected.termDays === 1 ? 'Overnight' : `${selected.termDays}-day`} tri-party · quote <span className="font-mono">{selected.quoteRatePct.toFixed(3)}%</span> · rate basis {selected.rateBasis} · {selected.mode} venue
            </p>
          )}
          {formError && <p className="text-sm text-red-500">{formError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="btn-ghost !px-4 !py-2 text-xs" onClick={() => setOrderOpen(false)}>Cancel</button>
            <button type="submit" disabled={placeOrder.isPending} className="btn-primary !px-4 !py-2 text-xs">
              {placeOrder.isPending ? 'Submitting…' : 'Place order'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
