import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { HealthData, SystemStatusReport, SystemSubsystemStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, fmtDate } from '../../components/ui';
import { GlassChartCard, TrendArea } from '../../components/charts';
import Reveal from '../../components/Reveal';

const MODE_TONE: Record<SystemSubsystemStatus['mode'], 'green' | 'gold' | 'gray'> = {
  live: 'green', baseline: 'gold', unconfigured: 'gray',
};
const MODE_LABEL: Record<SystemSubsystemStatus['mode'], string> = {
  live: 'LIVE', baseline: 'BASELINE', unconfigured: 'NOT CONFIGURED',
};

function SystemStatusPanel() {
  const { data: status, isLoading } = useQuery({
    queryKey: ['admin-system-status'],
    queryFn: () => api.get<SystemStatusReport>('/admin/system-status'),
    refetchInterval: 30_000,
  });
  if (isLoading || !status) return <Spinner />;

  const overallTone = status.overall === 'operational' ? 'green' : status.overall === 'degraded' ? 'red' : 'gold';
  return (
    <div className="card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">System Status — Live vs Baseline</h2>
          <p className="text-xs text-muted">Which engines are running on live integrations vs deterministic fallbacks — refreshes every 30s.</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs uppercase tracking-wide text-muted">Health score</div>
            <div className="text-2xl font-extrabold">{status.score}<span className="text-sm text-muted">/100</span></div>
          </div>
          <Badge tone={overallTone}>{status.overall.toUpperCase()}</Badge>
        </div>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {([
          ['Uptime', `${Math.floor(status.runtime.uptimeSeconds / 3600)}h ${Math.floor((status.runtime.uptimeSeconds % 3600) / 60)}m`],
          ['Heap', `${status.runtime.heapUsedMb}/${status.runtime.heapTotalMb} MB`],
          ['RSS', `${status.runtime.rssMb} MB`],
          ['Node', status.runtime.nodeVersion],
          ['Env', status.runtime.environment],
          ['Last sweep', status.lastSweepAt ? fmtDate(status.lastSweepAt) : '—'],
        ] as [string, string][]).map(([k, v]) => (
          <div key={k} className="rounded-xl bg-raised px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted">{k}</div>
            <div className="truncate text-sm font-semibold" title={v}>{v}</div>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        {status.subsystems.map(s => (
          <div key={s.key} className={`rounded-xl border px-4 py-3 ${
            s.mode === 'live' ? 'border-border bg-raised'
            : s.mode === 'baseline' ? 'border-yellow-500/40 bg-yellow-500/5'
            : 'border-border bg-raised opacity-80'
          }`}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-bold">{s.label}</span>
              <Badge tone={MODE_TONE[s.mode]}>{MODE_LABEL[s.mode]}</Badge>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>{s.detail}</span>
              {s.asOf && <span className="whitespace-nowrap">as of {fmtDate(s.asOf)}</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Health() {
  const { data, isLoading } = useQuery({
    queryKey: ['admin-health'],
    queryFn: () => api.get<HealthData>('/admin/health'),
    refetchInterval: 10000,
  });
  if (isLoading || !data) return <Spinner />;

  const avgUptime = data.services.reduce((a, s) => a + s.uptime30d, 0) / data.services.length;
  const avgLatency = Math.round(data.services.reduce((a, s) => a + s.latencyMs, 0) / data.services.length);
  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="System Health Monitor" subtitle="Service status, performance, API health, errors, and uptime — refreshes every 10s." />

      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-4">
        <StatCard label="Avg Uptime (30d)" value={`${avgUptime.toFixed(2)}%`} icon="✓" />
        <StatCard label="Avg Latency" value={`${avgLatency}ms`} icon="⚡" />
        <StatCard label="Services Healthy" value={`${data.services.filter(s => s.status === 'healthy').length}/${data.services.length}`} icon="▣" />
        <StatCard label="Active Errors" value={String(data.errors.length)} icon="⚠" />
      </Reveal>

      {/* Live vs baseline system status */}
      <Reveal variant="fade-up" delay={50} className="mt-6">
        <SystemStatusPanel />
      </Reveal>

      {/* Service status */}
      <Reveal variant="fade-up" delay={100}>
        <div className="card mt-6 p-5">
          <h2 className="mb-4 font-bold">Service Status</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.services.map(s => (
              <div key={s.name} className={`rounded-2xl border p-4 ${
                s.status === 'healthy' ? 'border-border bg-raised'
                : s.status === 'degraded' ? 'border-yellow-500/40 bg-yellow-500/5'
                : 'border-red-500/40 bg-red-500/5'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold">{s.name}</span>
                  <Badge tone={s.status === 'healthy' ? 'green' : s.status === 'degraded' ? 'gold' : 'red'}>{s.status}</Badge>
                </div>
                <div className="mt-2 flex justify-between text-xs text-muted">
                  <span>{s.latencyMs}ms latency</span>
                  <span>{s.uptime30d}% uptime</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      {/* Performance metrics */}
      <Reveal variant="fade-up" delay={200}>
        <GlassChartCard title="Performance Metrics — 24 hours" className="mt-6">
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.performance}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                <XAxis dataKey="time" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="cpu" stroke="#6366f1" strokeWidth={2} dot={false} name="CPU %" />
                <Line type="monotone" dataKey="memory" stroke="#eab308" strokeWidth={2} dot={false} name="Memory %" />
                <Line type="monotone" dataKey="latencyMs" stroke="#10b981" strokeWidth={2} dot={false} name="Latency (ms)" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>

      <Reveal variant="fade-up" delay={300} className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* API health */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">API Health — Integrations</h2>
          <div className="space-y-2">
            {data.apiIntegrations.map(i => (
              <div key={i.name} className="flex items-center justify-between rounded-xl bg-raised px-4 py-3 text-sm">
                <div>
                  <span className="font-semibold">{i.name}</span>
                  <span className="ml-2 text-xs text-muted">{i.status}</span>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <span className={i.responseMs > 500 ? 'text-yellow-600 font-semibold' : 'text-muted'}>{i.responseMs}ms</span>
                  <span className={i.successRate >= 99 ? 'text-accent font-semibold' : 'text-red-500 font-semibold'}>{i.successRate}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Error monitoring */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Error Monitoring</h2>
          <div className="space-y-2">
            {data.errors.map(e => (
              <div key={e.id} className="rounded-xl bg-raised px-4 py-3">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold">{e.service}</span>
                  <span className="text-muted">{fmtDate(e.time)} · ×{e.count}</span>
                </div>
                <div className="mt-1 text-sm">{e.message}</div>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      {/* Uptime reports */}
      <Reveal variant="fade-up" delay={400}>
        <GlassChartCard title="Uptime Report — 30 days" className="mt-6">
          <TrendArea data={data.uptimeSeries} dataKey="uptime" xKey="date" height={192} money={false} />
        </GlassChartCard>
      </Reveal>
    </div>
  );
}
