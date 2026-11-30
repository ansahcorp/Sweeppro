import { useQuery } from '@tanstack/react-query';
import { Circle } from 'lucide-react';
import type { AdminDashboardSummary } from '@sweeppro/shared';
import { api } from '../../api';
import { Hero, PageHeader, Spinner, StatCard, fmtMoney } from '../../components/ui';
import Reveal from '../../components/Reveal';
import { Bar, BarChart, ResponsiveContainer, Tooltip } from 'recharts';
import { GlassChartCard, TrendArea } from '../../components/charts';
import { useBranding } from '../../branding';

export default function AdminDashboard() {
  const brand = useBranding();
  const { data: d, isLoading } = useQuery({ queryKey: ['admin-dashboard'], queryFn: () => api.get<AdminDashboardSummary>('/admin/dashboard') });
  if (isLoading || !d) return <Spinner />;

  const statusTone = d.systemStatus === 'operational' ? 'text-accent' : d.systemStatus === 'degraded' ? 'text-warn' : 'text-info';
  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="Admin Dashboard" subtitle="System-wide overview of platform health, user activity, and key metrics." />

      <Hero
        title="Platform control"
        subtitle={`${brand.platformName} production · ${d.systemStatus === 'operational' ? 'all systems operational' : `system ${d.systemStatus}`}`}
        stats={[
          { label: 'Active users', value: String(d.activeUsers) },
          { label: 'New (30d)', value: String(d.newUsers30d) },
          { label: 'Revenue MTD', value: fmtMoney(d.revenue.thisMonth, 'USD', 2) },
          { label: 'Suspended', value: String(d.suspendedUsers) },
        ]}
      />

      <Reveal variant="fade-up">
        <div className="card mb-6 flex flex-wrap items-center gap-6 p-5">
          <div>
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted">System Status</div>
            <div className={`flex items-center gap-2 text-[22px] font-bold tracking-[-0.01em] tabular-nums ${statusTone}`}><Circle className="h-3 w-3 fill-current" strokeWidth={0} aria-hidden="true" />{d.systemStatus}</div>
          </div>
          <div className="h-10 w-px bg-border" />
          {[
            ['Active Users', d.activeUsers],
            ['Suspended', d.suspendedUsers],
            ['New (30d)', d.newUsers30d],
          ].map(([k, v]) => (
            <div key={k as string}>
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted">{k}</div>
              <div className="mt-1 text-[22px] font-bold tracking-[-0.01em] tabular-nums text-brandink">{v}</div>
            </div>
          ))}
        </div>
      </Reveal>

      {d.criticalAlerts.length > 0 && (
        <Reveal variant="fade-up" delay={100}>
          <div className="mb-6 space-y-2">
            {d.criticalAlerts.map(a => (
              <div key={a.id} className={`card border-l-4 p-4 ${a.severity === 'red' ? 'border-l-bad' : 'border-l-warn'}`}>
                <div className="text-sm font-bold">{a.title}</div>
                <div className="mt-0.5 text-xs text-muted">{a.detail}</div>
              </div>
            ))}
          </div>
        </Reveal>
      )}

      <Reveal variant="fade-up" delay={200} className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Revenue — This Month" value={fmtMoney(d.revenue.thisMonth, 'USD', 2)} sub="Transaction fees" icon="◈" />
        <StatCard label="Total Fees Collected" value={fmtMoney(d.revenue.totalFees, 'USD', 2)} icon="▤" />
        <StatCard label="Projected Annual" value={fmtMoney(d.revenue.projectedAnnual, 'USD', 2)} icon="↗" />
      </Reveal>

      <Reveal variant="fade-up" delay={300}>
        <GlassChartCard title="Platform sweep volume — 14 days" className="mt-6">
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.txVolume}>
                <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtMoney(v, 'USD', 2)} />
                <Bar dataKey="volume" fill="rgb(var(--c-chart))" radius={[4, 4, 0, 0]} name="Swept volume" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>

      <Reveal variant="fade-up" delay={400}>
        <GlassChartCard title="User growth — 30 days" className="mt-6">
          <TrendArea data={d.userGrowth} dataKey="users" xKey="date" height={224} money={false} />
        </GlassChartCard>
      </Reveal>
    </div>
  );
}
