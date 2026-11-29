import { FormEvent, useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Circle, Download, Star } from 'lucide-react';
import type { RepoOrder, RepoPortfolio, RepoPosition, RepoProviderConnection, RepoRiskDashboard, RepoTrade } from '@sweeppro/shared';
import { api, getToken } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, EmptyState, LoadMoreFooter, Modal, PageHeader, Spinner, StatCard, Td, Th, fmtDate, fmtMoney } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';

const PROVIDER_BADGE: Record<string, 'green' | 'gray' | 'blue'> = { live: 'green', simulated: 'blue' };
// Status label/tone come from the shared lifecycle registry (StateBadge).

// Collateral quality → badge color (rank 1 = best). Matches the API-side
// COLLATERAL_RANK tiers (sovereign → sub-sovereign → agency/covered → GC → other).
const RANK_TONE: Record<number, 'green' | 'blue' | 'gold' | 'gray'> = { 1: 'green', 2: 'blue', 3: 'blue', 4: 'gold', 9: 'gray' };
function rankLabel(rank: number): string {
  return ({ 1: 'Sovereign', 2: 'Sub-sov / curve', 3: 'Agency / covered', 4: 'General collateral', 9: 'Other' })[rank] ?? 'Other';
}

interface RankedBasket { basket: string; rank: number; label: string }
function CollateralBaskets({ ranked, flat }: { ranked?: RankedBasket[]; flat: string[] }) {
  const list = ranked ?? flat.map(b => ({ basket: b, rank: 9, label: 'Other' }));
  if (!list.length) return <span className="text-xs text-muted">—</span>;
  return (
    <div className="flex max-w-[300px] flex-wrap gap-1">
      {list.slice(0, 4).map(b => (
        <span key={b.basket}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${b.rank <= 2 ? 'bg-infobg text-ok' : b.rank <= 3 ? 'bg-warnbg text-info' : b.rank === 4 ? 'bg-okbg text-warn' : 'bg-raised text-muted'}`}
          title={`Collateral quality: ${rankLabel(b.rank)} (rank ${b.rank})`}>
          {b.rank <= 2 && <Star className="h-3 w-3 fill-current" strokeWidth={0} aria-hidden="true" />}{b.basket}
        </span>
      ))}
      {list.length > 4 && <span className="text-[10px] text-muted">+{list.length - 4}</span>}
    </div>
  );
}

function providerTone(c: RepoProviderConnection): 'green' | 'gray' | 'blue' {
  return c.mode === 'live' ? (c.status === 'connected' ? 'green' : 'gray') : 'blue';
}

export default function RepoTrading() {
  const qc = useQueryClient();
  const [orderOpen, setOrderOpen] = useState(false);
  const [form, setForm] = useState({ repoPortfolioId: '', side: 'sweep_in', amount: '' });
  const [formError, setFormError] = useState('');
  // Page-level error banner — covers actions outside the order modal
  // (rollover toggles, CSV export) where there is no inline error surface.
  const [pageError, setPageError] = useState('');
  const [activeTab, setActiveTab] = useState<'portfolios' | 'orders' | 'risk' | 'trades'>('portfolios');
  // Trades-tab filter: all / open (live trades) / rolled (roll-chain members).
  // Drives both the table query (?status=) and the CSV export, so what you see
  // is exactly what you download.
  const [tradeFilter, setTradeFilter] = useState<'all' | 'open' | 'rolled'>('all');

  const providers = useQuery({ queryKey: ['repo-providers'], queryFn: () => api.get<{ providers: (RepoProviderConnection & { anchorRatePct?: number | null })[]; market: { stale: boolean; fetchedAt: string } | null }>('/repo/providers') });
  const portfolios = useQuery({ queryKey: ['repo-portfolios'], queryFn: () => api.get<(RepoPortfolio & { quoteRatePct: number; providerName: string })[]>('/repo/portfolios') });
  const positions = useQuery({ queryKey: ['repo-positions'], queryFn: () => api.get<RepoPosition[]>('/repo/positions') });
  const orders = useQuery({ queryKey: ['repo-orders'], queryFn: () => api.get<RepoOrder[]>('/repo/orders') });
  // Cursor-paginated trades: 20 per page with a Load-more footer. The filter is
  // part of the key and passed straight through to the API's ?status= param.
  const trades = useInfiniteQuery({
    queryKey: ['repo-trades', tradeFilter],
    queryFn: ({ pageParam }) => api.get<{ data: RepoTrade[]; nextCursor?: string; total: number }>(
      `/repo/trades?limit=20${pageParam ? `&cursor=${pageParam}` : ''}${tradeFilter !== 'all' ? `&status=${tradeFilter}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const tradeRows = trades.data?.pages.flatMap(p => p.data) ?? [];
  const tradeTotal = trades.data?.pages[0]?.total ?? 0;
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

  // Local toggle-first state: the PATCH returns the trade, but optimistic UI
  // avoids a per-click refetch of the whole trades list.
  const toggleRollover = useMutation({
    mutationFn: ({ id, autoRollover }: { id: string; autoRollover: boolean }) =>
      api.patch<RepoTrade>(`/repo/trades/${id}/rollover`, { autoRollover }),
    // The list is cursor-paginated (InfiniteData), so a refetch is the simplest
    // consistent refresh — it re-pulls exactly the pages already loaded.
    onSuccess: () => qc.invalidateQueries({ queryKey: ['repo-trades', tradeFilter] }),
    onError: (e: Error) => setPageError(`Rollover toggle failed: ${e.message}`),
  });

  const submit = (e: FormEvent) => { e.preventDefault(); if (!form.repoPortfolioId || !form.amount) return setFormError('Select a portfolio and enter an amount'); placeOrder.mutate(); };

  // CSV export of the roll chain — downloads with the browser auth header via a
  // plain fetch→blob, honoring the active filter so the export matches the view.
  const exportCsv = async () => {
    const qs = tradeFilter === 'all' ? '' : `?status=${tradeFilter}`;
    const res = await fetch(`/api/repo/trades${qs}${qs ? '&' : '?'}format=csv`, {
      headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
    });
    if (!res.ok) { setPageError(`CSV export failed (${res.status})`); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `repo-roll-chain${tradeFilter !== 'all' ? `-${tradeFilter}` : ''}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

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

      {pageError && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded-[10px] border border-bad/30 bg-badbg px-4 py-3 text-sm text-bad">
          <span>{pageError}</span>
          <button className="shrink-0 text-xs font-semibold underline" onClick={() => setPageError('')}>Dismiss</button>
        </div>
      )}

      {/* Provider health strip */}
      <div className="mb-5 flex flex-wrap gap-2">
        {providers.data?.providers.map(c => (
          <div key={c.id} className="card flex items-center gap-2.5 px-3.5 py-2 text-xs">
            <Badge tone={providerTone(c)}>{c.mode === 'live'
              ? <span className="inline-flex items-center gap-1">live<Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" /></span>
              : <span className="inline-flex items-center gap-1">paper<Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" /></span>}</Badge>
            <span className="font-semibold">{c.name}</span>
            <span className="text-muted">{c.transport.split('·')[0].trim()}</span>
            {c.anchorRatePct != null && <span className="text-muted">anchor {c.anchorRatePct}%</span>}
            {c.mode === 'live' && c.status !== 'connected' && <span className="text-bad">health: {c.status}</span>}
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
        {([['portfolios', 'Portfolios & Quotes'], ['orders', `Orders (${orders.data?.length ?? 0})`], ['trades', `Trades (${tradeRows.filter(t => t.status === 'open').length} open)`], ['risk', 'Risk']] as const).map(([k, label]) => (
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
                  <Td className="tabular-nums">{p.quoteRatePct.toFixed(3)}%</Td>
                  <Td className="text-xs text-muted">{fmtMoney(p.minAmount)} — {fmtMoney(p.maxAmount)}</Td>
                  <Td><CollateralBaskets ranked={(p as RepoPortfolio & { basketsRanked?: RankedBasket[] }).basketsRanked} flat={p.collateralBaskets} /></Td>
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
                  <Td className="tabular-nums text-xs">{o.id}</Td>
                  <Td className="text-xs uppercase">{o.side.replace('_', ' ')}</Td>
                  <Td>{fmtMoney(o.amount, o.currency)}</Td>
                  <Td className="tabular-nums">{o.expectedRatePct}%</Td>
                  <Td>
                    <StateBadge lifecycle="repoOrder" state={o.status} />
                    {o.rejectionReason && <div className="mt-1 max-w-[260px] text-[11px] text-bad">{o.rejectionReason}</div>}
                  </Td>
                  <Td className="text-xs text-muted">{fmtDate(o.createdAt)}</Td>
                  <Td className="text-right">
                    {(o.status === 'submitted' || o.status === 'matched') && (
                      <button className="text-xs font-semibold text-bad hover:underline" onClick={() => cancelOrder.mutate(o.id)}>Cancel</button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {(orders.data ?? []).length === 0 && <EmptyState icon="⇄" title="No repo orders yet" hint="Place an overnight sweep-in to deploy idle cash." />}
        </div>
      )}

      {activeTab === 'trades' && (
        <div className="card overflow-hidden">
          <div className="border-b border-border bg-raised px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold">Trades & auto-rollover</h3>
            <div className="flex flex-wrap items-center gap-2">
              {([['all', 'All'], ['open', 'Open'], ['rolled', `Rolled (${tradeRows.filter(t => (t.rolloverCount ?? 0) > 0 || t.previousTradeId || t.rolledIntoTradeId).length})`]] as const).map(([k, label]) => (
                <button key={k} onClick={() => setTradeFilter(k)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${tradeFilter === k ? 'bg-accent text-white' : 'bg-raised text-muted hover:text-foreground'}`}>
                  {label}
                </button>
              ))}
              <button className="btn-ghost inline-flex items-center gap-1.5 !px-3 !py-1.5 text-xs" onClick={exportCsv}><Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />Export CSV</button>
            </div>
            <p className="text-[11px] text-muted">Auto-rollover re-deploys principal + interest at the live reference rate when a trade matures.</p>
          </div>
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Trade</Th><Th>Venue</Th><Th>Amount</Th><Th>Rate</Th><Th>Opened</Th><Th>Matures</Th><Th>Rolls</Th><Th>Status</Th><Th>Auto-rollover</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tradeRows.map(t => (
                <tr key={t.id} className="hover:bg-raised/40">
                  <Td className="tabular-nums text-xs">{t.id}</Td>
                  <Td className="text-xs uppercase text-muted">{t.providerId}</Td>
                  <Td>{fmtMoney(t.amount, t.currency)}</Td>
                  <Td className="tabular-nums">{t.ratePct}%</Td>
                  <Td className="text-xs text-muted">{fmtDate(t.openDate)}</Td>
                  <Td className="text-xs">{fmtDate(t.maturityDate)}</Td>
                  <Td>
                    {t.rolloverCount
                      ? <span className="text-xs font-semibold text-accent" title={`Rolled ${t.rolloverCount}×${t.previousTradeId ? ` from trade ${t.previousTradeId}` : ' from a prior position'}${t.rolledIntoTradeId ? ` ; funds went to trade ${t.rolledIntoTradeId}` : ''}`}>#{t.rolloverCount}</span>
                      : <span className="text-xs text-muted">—</span>}
                  </Td>
                  <Td><Badge tone={t.status === 'open' ? 'blue' : t.status === 'matured' ? 'gray' : 'red'}>{t.status}</Badge></Td>
                  <Td>
                    <label className="inline-flex cursor-pointer items-center gap-2" title={t.status === 'open' ? 'Roll principal + interest into a fresh trade at maturity' : 'Policy applies to open trades only'}>
                      <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]"
                        checked={!!t.autoRollover}
                        disabled={t.status !== 'open' || toggleRollover.isPending}
                        onChange={e => toggleRollover.mutate({ id: t.id, autoRollover: e.target.checked })} />
                      <span className="text-xs font-semibold">{t.autoRollover ? 'On' : 'Off'}</span>
                    </label>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {(tradeRows.length > 0 || tradeTotal > 20) && (
            <LoadMoreFooter
              shown={tradeRows.length}
              total={tradeTotal}
              hasMore={!!trades.hasNextPage}
              loading={trades.isFetchingNextPage}
              onLoadMore={() => trades.fetchNextPage()}
            />
          )}
          {tradeRows.length === 0 && (
            tradeFilter === 'rolled'
              ? <EmptyState icon="⛓" title="No rolled trades yet" hint="Turn on auto-rollover on an open trade; follow-on trades appear here with their roll count." />
              : <EmptyState icon="⛓" title="No repo trades yet" hint="Settled orders appear here as trades with rollover policy." />)
          }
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
                    <Td className="tabular-nums">{p.weightedRatePct}%</Td>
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
                      <span className="tabular-nums">{fmtMoney(m.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card p-5">
              <h3 className="mb-2 text-sm font-bold">Rate position</h3>
              <p className="text-sm">Blended book rate <span className="tabular-nums font-bold">{risk.data.effectiveRatePct}%</span> vs market anchor <span className="tabular-nums">{risk.data.marketRatePct}%</span></p>
              <p className={`mt-1 text-sm ${risk.data.deltaBps >= 0 ? 'text-ok' : 'text-bad'}`}>{risk.data.deltaBps >= 0 ? '+' : ''}{risk.data.deltaBps} bps {risk.data.deltaBps >= 0 ? 'ahead of' : 'behind'} the overnight market</p>
            </div>
          </div>
        </div>
      )}

      {/* Order modal */}
      <Modal open={orderOpen} onClose={() => setOrderOpen(false)} title="Place repo order">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-muted">Repo portfolio</label>
            <Combobox
              value={form.repoPortfolioId}
              onChange={v => { setForm(f => ({ ...f, repoPortfolioId: v })); setFormError(''); }}
              placeholder="Select a portfolio…"
              ariaLabel="Repo portfolio"
              options={(portfolios.data ?? []).map(p => ({
                value: p.id,
                label: p.name,
                hint: `${p.providerName} · ${p.currency} @ ${p.quoteRatePct.toFixed(3)}%`,
                keywords: `${p.providerName} ${p.currency} ${p.termDays}d`,
              }))}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-muted">Direction</label>
              <Combobox
                value={form.side}
                onChange={v => setForm(f => ({ ...f, side: v }))}
                ariaLabel="Direction"
                options={[
                  { value: 'sweep_in', label: 'Sweep in (deploy cash)' },
                  { value: 'sweep_out', label: 'Sweep out (withdraw)' },
                  { value: 'term_open', label: 'Open term repo' },
                  { value: 'term_close', label: 'Close term repo' },
                ]}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-muted">Amount ({selected?.currency ?? 'USD'})</label>
              <input className="input w-full" type="number" min={selected?.minAmount ?? 1} step={1000} placeholder={selected ? `min ${selected.minAmount.toLocaleString()}` : '100,000'}
                value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} />
            </div>
          </div>
          {selected && (
            <p className="text-xs text-muted">
              {selected.termDays === 1 ? 'Overnight' : `${selected.termDays}-day`} tri-party · quote <span className="tabular-nums">{selected.quoteRatePct.toFixed(3)}%</span> · rate basis {selected.rateBasis} · {selected.mode} venue
            </p>
          )}
          {formError && <p className="text-sm text-bad">{formError}</p>}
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
