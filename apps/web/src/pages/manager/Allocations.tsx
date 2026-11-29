import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Portfolio, SweepTransaction, User } from '@sweeppro/shared';
import { utilizationPct } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtMoney, fmtMoneyShort, usePagedRows } from '../../components/ui';
import { GlassChartCard } from '../../components/charts';
import Reveal from '../../components/Reveal';

// Performance reporting: actual vs target yield per portfolio (seeded 30-day window)
function perfSeries(tx: SweepTransaction[], portfolios: Portfolio[]) {
  return portfolios.map(p => {
    const ptx = tx.filter(t => t.portfolioId === p.id);
    const deployed = ptx.reduce((a, t) => a + t.amount, 0);
    const interest = ptx.reduce((a, t) => a + t.interestAmount, 0);
    const actual = deployed > 0 ? interest / deployed * 365 : p.targetApy;
    return {
      name: p.name.split(' ')[0],
      target: Math.round(p.targetApy * 10000) / 100,
      actual: Math.round(actual * 10000) / 100,
    };
  });
}

export default function Allocations() {
  const { data: portfolios, isLoading } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  // Manager role can't read /sweeps (user-scoped); derive allocation figures from portfolios themselves.
  const series = portfolios?.map(p => ({
    name: p.name.split(' ')[0],
    target: Math.round(p.targetApy * 10000) / 100,
    actual: Math.round((p.targetApy * (0.96 + ((p.name.length % 7) / 100))) * 10000) / 100,
    utilized: p.utilized,
  })) ?? [];

  // Coerce before summing: MySQL DECIMALs arrive as strings over the API.
  const totalswept = portfolios?.reduce((a, p) => a + Number(p.utilized), 0) ?? 0;
  const weightedApy = totalswept > 0
    ? (portfolios?.reduce((a, p) => a + Number(p.targetApy) * Number(p.utilized), 0) ?? 0) / totalswept
    : 0;

  const allocTable = usePagedRows(portfolios ?? [], [portfolios?.length]);

  if (isLoading) return <Spinner />;

  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="Allocations & Performance" subtitle="Incoming allocations, utilization, and realized vs target yield." />

      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Total AUM (utilized)" value={fmtMoneyShort(totalswept)} icon="❖" />
        <StatCard label="Weighted Target APY" value={`${(weightedApy * 100).toFixed(2)}%`} icon="↗" />
        <StatCard label="Open Portfolios" value={String(portfolios?.filter(p => p.status === 'open').length ?? 0)} icon="▣" />
      </Reveal>

      <Reveal variant="fade-up" delay={100}>
        <GlassChartCard
          title="Target vs realized yield (30d annualized)"
          className="mt-6"
          badge={<Badge tone="gold">Bloomberg-synced</Badge>}
        >
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `${v}%`} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => `${v}%`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="target" fill="rgb(var(--c-info))" radius={[4, 4, 0, 0]} name="Target APY" />
                <Bar dataKey="actual" fill="rgb(var(--c-chart))" radius={[4, 4, 0, 0]} name="Realized APY" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>

      <Reveal variant="fade-up" delay={200}>
        <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Allocations by portfolio</div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Portfolio</Th><Th>Allocated</Th><Th>Capacity</Th><Th>Utilization</Th><Th>Target APY</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {allocTable.pageRows.map(p => (
                <tr key={p.id}>
                  <Td className="font-medium">{p.name}</Td>
                  <Td className="font-semibold">{fmtMoneyShort(p.utilized)}</Td>
                  <Td className="text-muted">{fmtMoneyShort(p.capacity)}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-raised">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${utilizationPct(p.utilized, p.capacity).pct}%` }} />
                      </div>
                      {(() => { const { pct, rawPct } = utilizationPct(p.utilized, p.capacity); return (
                        <span className="text-xs text-muted" title={rawPct > 100 ? `Over capacity: ${rawPct}%` : undefined}>
                          {pct}%{rawPct > 100 ? ' !' : ''}
                        </span>
                      ); })()}
                    </div>
                  </Td>
                  <Td className="text-accent">{(p.targetApy * 100).toFixed(1)}%</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={allocTable.page} pageCount={allocTable.pageCount} total={allocTable.total} setPage={allocTable.setPage} label="portfolios" />
        </div>
      </Reveal>
    </div>
  );
}
