import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { MarketRate, Portfolio, PortfolioRate, RateTier } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, TablePager, fmtMoney, usePagedRows } from '../../components/ui';
import { GlassChartCard } from '../../components/charts';
import Reveal from '../../components/Reveal';

export default function Rates() {
  const qc = useQueryClient();
  const { data: rates, isLoading } = useQuery({ queryKey: ['manager-rates'], queryFn: () => api.get<PortfolioRate[]>('/manager/rates') });
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  const { data: market } = useQuery({ queryKey: ['market-rates'], queryFn: () => api.get<MarketRate[]>('/manager/market-rates') });

  const [edit, setEdit] = useState<PortfolioRate | null>(null);
  const [baseApy, setBaseApy] = useState(0);
  const [tiers, setTiers] = useState<RateTier[]>([]);
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: () => api.patch(`/manager/rates/${edit!.portfolioId}`, { baseApy, tiers }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['manager-rates'] }); qc.invalidateQueries({ queryKey: ['portfolios'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const toggleDynamic = useMutation({
    mutationFn: ({ id, dynamicPricing }: { id: string; dynamicPricing: boolean }) =>
      api.patch(`/manager/rates/${id}`, { dynamicPricing }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['manager-rates'] }),
  });

  const openEdit = (r: PortfolioRate) => {
    setEdit(r); setError('');
    setBaseApy(r.baseApy);
    setTiers(r.tiers.map(t => ({ ...t })));
  };

  const setTier = (i: number, patch: Partial<RateTier>) =>
    setTiers(ts => ts.map((t, j) => j === i ? { ...t, ...patch } : t));

  const rateCards = usePagedRows(rates ?? [], [rates?.length]);

  if (isLoading) return <Spinner />;

  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="Interest Rate Configuration" subtitle="Set base rates, volume tiers, and dynamic pricing per portfolio." />

      <div className="grid gap-4 lg:grid-cols-2">
        {rateCards.pageRows.map((r, ri) => {
          const p = portfolios?.find(x => x.id === r.portfolioId);
          return (
            <Reveal key={r.portfolioId} variant="fade-up" delay={ri * 100}>
              <GlassChartCard
                title={p?.name ?? r.portfolioId}
                subtitle={`Base ${r.baseApy.toFixed(2)}% · ${r.tiers.length} tiers`}
                badge={
                  <div className="flex items-center gap-2">
                    <button onClick={() => toggleDynamic.mutate({ id: r.portfolioId, dynamicPricing: !r.dynamicPricing })}>
                      <Badge tone={r.dynamicPricing ? 'green' : 'gray'}>{r.dynamicPricing ? 'Dynamic' : 'Fixed'}</Badge>
                    </button>
                    <button className="text-sm font-semibold text-accent hover:underline" onClick={() => openEdit(r)}>Configure</button>
                  </div>
                }
              >
                <div className="space-y-1.5">
                  {r.tiers.map((t, i) => (
                    <div key={i} className="flex justify-between rounded-[10px] bg-raised px-3 py-2 text-sm">
                      <span className="text-muted">{t.minAmount === 0 ? 'Base rate' : `≥ ${fmtMoney(t.minAmount)}`}</span>
                      <span className="font-bold text-accent">{t.apy.toFixed(2)}%</span>
                    </div>
                  ))}
                </div>

                <div className="mt-4 h-28">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={r.history}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                      <XAxis dataKey="date" hide />
                      <YAxis domain={['auto', 'auto']} hide />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => `${v}%`} />
                      <Line type="monotone" dataKey="apy" stroke="rgb(var(--c-warn))" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="text-[11px] text-muted">12-month rate history</div>
              </GlassChartCard>
            </Reveal>
          );
        })}
      </div>
      <TablePager page={rateCards.page} pageCount={rateCards.pageCount} total={rateCards.total} setPage={rateCards.setPage} label="portfolios" />

      {/* Competitive analysis */}
      {market && (
        <Reveal variant="fade-up" delay={200}>
          <GlassChartCard title="Competitive Analysis — our rates vs market" className="mt-6">
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={market.map(m => ({ ...m, market: m.marketApy, ours: m.ourApy }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                  <XAxis dataKey="category" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                  <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `${v}%`} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => `${v}%`} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="market" fill="rgb(var(--c-info))" radius={[4, 4, 0, 0]} name="Market benchmark" />
                  <Bar dataKey="ours" fill="rgb(var(--c-chart))" radius={[4, 4, 0, 0]} name="SweepPro rate" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {market.map(m => (
                <div key={m.category} className="rounded-[10px] bg-raised px-3 py-2 text-sm">
                  <div className="text-xs text-muted">{m.category}</div>
                  <div className={`font-bold ${m.delta >= 0 ? 'text-accent' : 'text-bad'}`}>
                    {m.delta >= 0 ? '+' : ''}{m.delta.toFixed(2)}% vs market
                  </div>
                </div>
              ))}
            </div>
          </GlassChartCard>
        </Reveal>
      )}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `Rates — ${portfolios?.find(p => p.id === edit.portfolioId)?.name}` : ''}>
        {edit && (
          <div className="space-y-4">
            <div>
              <label className="label">Base APY (%)</label>
              <input className="input" type="number" min={0.1} max={20} step={0.05} value={baseApy}
                onChange={e => setBaseApy(Number(e.target.value))} />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="label !mb-0">Volume tiers (higher allocations earn more)</label>
                <button type="button" className="text-xs font-semibold text-accent"
                  onClick={() => setTiers([...tiers, { minAmount: 5_000_000, apy: baseApy + 0.2 }])}>+ Add tier</button>
              </div>
              <div className="space-y-2">
                {tiers.map((t, i) => (
                  <div key={i} className="flex gap-2">
                    <input className="input flex-1" type="number" min={0} step={250_000} value={t.minAmount}
                      onChange={e => setTier(i, { minAmount: Number(e.target.value) })} placeholder="Min amount" />
                    <input className="input w-24" type="number" min={0} max={20} step={0.05} value={t.apy}
                      onChange={e => setTier(i, { apy: Number(e.target.value) })} />
                    <span className="flex items-center text-sm text-muted">%</span>
                    {tiers.length > 1 && (
                      <button className="px-1 text-muted hover:text-bad" aria-label="Remove tier" onClick={() => setTiers(tiers.filter((_, j) => j !== i))}><X className="h-4 w-4" strokeWidth={2} aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
              </div>
            </div>
            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <p className="text-xs text-muted">Saving updates the portfolio's live target APY immediately — client-side displays and the optimizer see the new rate.</p>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save rates'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
