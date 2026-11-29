import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ManagerDashboardSummary } from '@sweeppro/shared';
import { api } from '../../api';
import { Hero, PageHeader, Spinner, StatCard, TablePager, fmtMoneyShort, usePagedRows } from '../../components/ui';
import { GlassChartCard, TrendArea } from '../../components/charts';
import Reveal from '../../components/Reveal';

export default function ManagerDashboard() {
  const { data: d, isLoading } = useQuery({ queryKey: ['manager-dashboard'], queryFn: () => api.get<ManagerDashboardSummary>('/manager/dashboard') });
  const activity = usePagedRows(d?.activityToday ?? [], [d?.activityToday?.length]);
  if (isLoading || !d) return <Spinner />;

  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="Manager Dashboard" subtitle="Centralized view of managed portfolios, client accounts, and aggregate performance." />

      <Hero
        title="Liquidity desk"
        subtitle={`${d.clientCount} clients · ${fmtMoneyShort(d.totalAum)} AUM · ${d.avgYield.toFixed(2)}% blended APY`}
        stats={[
          { label: 'AUM', value: fmtMoneyShort(d.totalAum) },
          { label: 'Active portfolios', value: String(d.activePortfolios) },
          { label: 'Active clients', value: String(d.clientCount) },
          { label: 'Realized APY', value: `${d.performance.realizedApy.toFixed(2)}%` },
        ]}
      />

      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active Portfolios" value={String(d.activePortfolios)} sub="Open for allocation" icon="❖" />
        <StatCard label="Total AUM" value={fmtMoneyShort(d.totalAum)} sub="Across all portfolios" icon="◈" />
        <StatCard label="Average Yield" value={`${d.avgYield.toFixed(2)}%`} sub="Weighted by utilization" icon="↗" />
        <StatCard label="Active Clients" value={String(d.clientCount)} sub="Institutional & professional" icon="☰" />
      </Reveal>

      {/* Performance summary */}
      <Reveal variant="fade-up" delay={100} className="mt-4 grid gap-4 sm:grid-cols-3">
        <StatCard label="Total Interest Paid (60d)" value={fmtMoneyShort(d.performance.totalInterest)} sub="Credited to clients nightly" icon="✦" />
        <StatCard label="Realized APY" value={`${d.performance.realizedApy.toFixed(2)}%`} sub="Across executed sweeps" icon="↗" />
        <StatCard label="vs Market Benchmark" value={`${d.performance.benchmarkDelta >= 0 ? '+' : ''}${d.performance.benchmarkDelta.toFixed(2)}%`} sub="Money-market average 3.90%" icon="≡" />
      </Reveal>

      {/* Pending actions */}
      {d.pendingActions.length > 0 && (
        <Reveal variant="fade-up" delay={200}>
          <div className="card mt-6 p-5">
            <h2 className="mb-3 font-bold">Pending Actions <span className="ml-1 rounded-full bg-accent2/10 px-2 py-0.5 text-xs text-accent2">{d.pendingActions.length}</span></h2>
            <div className="space-y-2">
              {d.pendingActions.map(pa => (
                <div key={pa.id} className="flex items-start justify-between gap-3 rounded-[10px] bg-raised px-4 py-3">
                  <div>
                    <div className="text-sm font-semibold">{pa.title}</div>
                    <div className="text-xs text-muted">{pa.detail}</div>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    pa.kind === 'onboarding' ? 'bg-blue-500/10 text-blue-500'
                    : pa.kind === 'compliance' ? 'bg-yellow-500/10 text-yellow-600'
                    : 'bg-accent2/10 text-accent2'
                  }`}>{pa.kind}</span>
                </div>
              ))}
            </div>
          </div>
        </Reveal>
      )}

      {d.alerts.length > 0 && (
        <Reveal variant="fade-up" delay={300}>
          <div className="mt-6 space-y-2">
            {d.alerts.map((a, i) => (
              <div key={i} className="card border-l-4 border-l-yellow-500 p-4 text-sm">{a}</div>
            ))}
          </div>
        </Reveal>
      )}

      {/* Activity today */}
      <Reveal variant="fade-up" delay={400}>
        <div className="card mt-6 overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Activity Today <span className="ml-1 text-xs font-normal text-muted">real-time sweeps & allocations</span></div>
          {d.activityToday.length > 0 ? (
            <table className="w-full">
              <thead className="bg-raised">
                <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:text-left [&>th]:text-xs [&>th]:font-semibold [&>th]:uppercase [&>th]:text-muted">
                  <th>Client</th><th>Portfolio</th><th>Amount</th><th>Status</th><th>When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {activity.pageRows.map(a => (
                  <tr key={a.id}>
                    <td className="px-4 py-2.5 text-sm font-medium">{a.clientName}</td>
                    <td className="px-4 py-2.5 text-sm text-muted">{a.portfolioName}</td>
                    <td className="px-4 py-2.5 text-sm font-semibold">{fmtMoneyShort(a.amount)}</td>
                    <td className="px-4 py-2.5 text-xs"><span className="rounded-full bg-accent/10 px-2 py-0.5 font-semibold text-accent">{a.status.replace('_', ' ')}</span></td>
                    <td className="px-4 py-2.5 text-xs text-muted">{new Date(a.at).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="px-5 py-8 text-center text-sm text-muted">No sweep activity in the last 24 hours.</div>
          )}
          <TablePager page={activity.page} pageCount={activity.pageCount} total={activity.total} setPage={activity.setPage} label="events" />
        </div>
      </Reveal>

      <Reveal variant="fade-up" delay={500}>
        <GlassChartCard title="AUM trend — 30 days" className="mt-6">
          <TrendArea data={d.utilizationSeries} dataKey="aum" xKey="date" height={224} />
        </GlassChartCard>
      </Reveal>

      <Reveal variant="fade-up" delay={600}>
        <GlassChartCard title="Top portfolios by AUM" className="mt-6">
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.topPortfolios}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `$${(v / 1e6).toFixed(0)}M`} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtMoneyShort(v)} />
                <Bar dataKey="aum" fill="#10b981" radius={[4, 4, 0, 0]} name="AUM" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>
    </div>
  );
}
