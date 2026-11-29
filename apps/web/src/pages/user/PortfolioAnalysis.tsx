import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Portfolio, PortfolioAnalytics } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, fmtMoney } from '../../components/ui';
import { GlassChartCard, GlassTooltip } from '../../components/charts';
import Reveal from '../../components/Reveal';

const PIE_COLORS = ['#10b981', '#eab308', '#6366f1', '#38bdf8'];

export default function PortfolioAnalysis() {
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  const [selected, setSelected] = useState<string | null>(null);
  const activeId = selected ?? portfolios?.[0]?.id ?? null;

  const { data: analytics, isLoading } = useQuery({
    queryKey: ['portfolio-analytics', activeId],
    queryFn: () => api.get<PortfolioAnalytics>(`/portfolios/${activeId}/analytics`),
    enabled: !!activeId,
  });

  const { data: allAnalytics } = useQuery({
    queryKey: ['portfolio-analytics-all'],
    queryFn: () => api.get<PortfolioAnalytics[]>('/portfolios/analytics/all'),
    enabled: !!portfolios?.length,
  });

  if (!portfolios) return <Spinner />;

  const pieData = allAnalytics?.map(a => ({ name: a.portfolio.name, value: a.currentValue })) ?? [];

  return (
    <div>
      <PageHeader title="Portfolio Analysis" subtitle="Performance, yield vs benchmarks, and risk metrics." />

      {/* Allocation overview */}
      <Reveal variant="fade-up" className="mb-6">
        <GlassChartCard title="Portfolio breakdown" subtitle="Current value by portfolio">
          {pieData.length > 0 && (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={3} animationDuration={900}>
                    {pieData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                  </Pie>
                  <Tooltip content={<GlassTooltip money />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </GlassChartCard>
      </Reveal>

      {/* Portfolio selector */}
      <div className="mb-6 flex flex-wrap gap-2">
        {portfolios.map(p => (
          <button key={p.id} onClick={() => setSelected(p.id)}
            className={`rounded-[10px] border px-4 py-2 text-sm font-semibold transition ${p.id === activeId ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:border-accent/40'}`}>
            {p.name}
          </button>
        ))}
      </div>

      {isLoading || !analytics ? <Spinner /> : (
        <>
          <Reveal variant="fade-up" delay={100} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Current Value" value={fmtMoney(analytics.currentValue)} sub={`${analytics.share}% of your holdings`} />
            <StatCard label="Total Invested" value={fmtMoney(analytics.totalInvested)} />
            <StatCard label="Unrealized Gain" value={fmtMoney(analytics.unrealizedGain)} sub="Interest credited nightly" />
            <StatCard label="Current Yield" value={`${(analytics.currentYield * 100).toFixed(1)}%`} sub={`Effective ${(analytics.effectiveAnnualYield).toFixed(2)}% annualized`} />
          </Reveal>

          <Reveal variant="fade-up" delay={200} className="mt-6 grid gap-4 lg:grid-cols-3">
            <GlassChartCard
              title="Historical performance — 90 days"
              className="lg:col-span-2"
              badge={<Badge tone="gold">{analytics.portfolio.benchmark}</Badge>}
            >
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={analytics.history}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: string) => v.slice(5)} />
                    <YAxis domain={['auto', 'auto']} tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `$${(v / 1000).toFixed(0)}k`} />
                    <Tooltip content={<GlassTooltip money />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line type="monotone" dataKey="value" stroke="#10b981" strokeWidth={2} dot={false} name={analytics.portfolio.name} animationDuration={1100} />
                    <Line type="monotone" dataKey="benchmark" stroke="#6366f1" strokeWidth={1.5} strokeDasharray="5 4" dot={false} name="Benchmark" animationDuration={1400} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </GlassChartCard>

            <GlassChartCard title="Return metrics">
              <div className="space-y-2 text-sm">
                {analytics.returns.map(r => (
                  <div key={r.label} className="flex justify-between rounded-[10px] bg-raised px-3 py-2 transition hover:bg-accent/5">
                    <span className="text-muted">{r.label}</span>
                    <span className="font-semibold text-accent">+{r.value}%</span>
                  </div>
                ))}
                <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
                  <div className="flex justify-between"><span className="text-muted">vs Money Market Avg</span><span className="font-semibold text-accent">+{analytics.benchmarkDelta}%</span></div>
                  <div className="flex justify-between"><span className="text-muted">vs Treasury Bills</span><span className={`font-semibold ${analytics.treasuryDelta >= 0 ? 'text-accent' : 'text-red-500'}`}>{analytics.treasuryDelta >= 0 ? '+' : ''}{analytics.treasuryDelta}%</span></div>
                </div>
              </div>
            </GlassChartCard>
          </Reveal>

          <Reveal variant="fade-up" delay={300}>
            <GlassChartCard
              title="Risk assessment"
              className="mt-6"
              badge={<Badge tone={analytics.risk.category === 'Low' ? 'green' : 'gold'}>{analytics.risk.category} risk</Badge>}
            >
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {[
                ['Std deviation', `${analytics.risk.standardDeviation}%`],
                ['Beta', String(analytics.risk.beta)],
                ['Sharpe ratio', String(analytics.risk.sharpe)],
                ['Sortino ratio', String(analytics.risk.sortino)],
                ['Max drawdown', `${analytics.risk.maxDrawdown}%`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-[10px] bg-raised p-3 text-center">
                  <div className="text-xs text-muted">{k}</div>
                  <div className="mt-1 font-bold">{v}</div>
                </div>
              ))}
            </div>
            {analytics.portfolio.strategy && (
              <p className="mt-4 text-sm leading-relaxed text-muted">{analytics.portfolio.strategy}</p>
            )}
            </GlassChartCard>
          </Reveal>
        </>
      )}
    </div>
  );
}
