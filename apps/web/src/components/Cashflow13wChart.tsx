import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import type { Cashflow13wReport } from '@sweeppro/shared';
import { api } from '../api';
import { fmtMoney } from '../components/ui';
import { GlassChartCard, GlassTooltip, chartAxisProps, chartGrid, compactNum } from './charts';

/**
 * 13-week cash-flow — renders GET /api/reports/cashflow-13w weekly buckets:
 * inflow/outflow bars per ISO week with the running end-of-week balance as a
 * line overlay (recharts ComposedChart). USD totals exclude non-USD accounts,
 * flagged in a footnote. 403 = plan-gated (executive_reports); 400 = no swept
 * transaction history yet — both render as an inline notice, not a crash.
 */
export function Cashflow13wChart({ className = '' }: { className?: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['cashflow-13w'],
    queryFn: () => api.get<Cashflow13wReport>('/reports/cashflow-13w'),
    staleTime: 60_000,
  });

  const chartData = useMemo(() => (data?.accounts ?? []).length === 0 ? [] : (() => {
    // Consolidate all USD accounts week-by-week: bars = summed flows,
    // line = summed ending balance. recharts wants one row per X tick.
    const usd = (data?.accounts ?? []).filter(a => a.currency === 'USD');
    return data!.weekStarts.map((weekStart, i) => ({
      week: `W${i + 1}`,
      weekStart,
      inflow: usd.reduce((s, a) => s + a.weeks[i]?.inflow, 0),
      outflow: usd.reduce((s, a) => s + a.weeks[i]?.outflow, 0),
      ending: usd.reduce((s, a) => s + a.weeks[i]?.ending, 0),
    }));
  })(), [data]);

  const totals = data?.totals;
  const nonUsd = data?.nonUsdAccounts ?? [];

  if (isLoading) {
    return (
      <GlassChartCard title="13-week cash flow" subtitle="Loading…" className={className}>
        <div className="h-64 animate-pulse rounded-[10px] bg-raised/60" />
      </GlassChartCard>
    );
  }

  if (error || !data) {
    const status = (error as { status?: number } | null)?.status;
    const msg = error instanceof Error ? error.message : 'Unknown error';
    const hint = status === 403
      ? 'Not available on your current plan.'
      : status === 400
        ? 'No swept transaction history yet — it appears after your first overnight sweep.'
        : msg;
    return (
      <GlassChartCard title="13-week cash flow" className={className}>
        <div className="flex h-64 items-center justify-center rounded-[10px] border border-dashed border-border px-6 text-center text-sm text-muted">{hint}</div>
      </GlassChartCard>
    );
  }

  return (
    <GlassChartCard
      title="13-week cash flow"
      subtitle={`Trailing 13 ISO weeks of swept flows, stated in ${data.currency} · ${data.weekStarts[0]} → ${data.weekStarts[12]}`}
      badge={totals && (
        <div className="text-right text-xs">
          <div className="font-heading text-sm font-bold text-accent">{fmtMoney(totals.ending)}</div>
          <div className="text-muted">ending balance</div>
        </div>
      )}
      className={className}
    >
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
            <CartesianGrid {...chartGrid} vertical={false} />
            <XAxis dataKey="week" {...chartAxisProps} interval={0} angle={-35} textAnchor="end" height={44} />
            <YAxis {...chartAxisProps} tickFormatter={compactNum} width={54} />
            <Tooltip
              content={<GlassTooltip money />}
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as { weekStart?: string } | undefined;
                return row?.weekStart ? `Week of ${row.weekStart}` : '';
              }}
              cursor={{ fill: 'rgb(var(--c-border))', fillOpacity: 0.3 }}
            />
            <Bar dataKey="inflow" name="Inflow" fill="rgb(var(--c-accent))" fillOpacity={0.85} radius={[3, 3, 0, 0]} maxBarSize={22} />
            <Bar dataKey="outflow" name="Outflow" fill="rgb(var(--c-accent2))" fillOpacity={0.7} radius={[3, 3, 0, 0]} maxBarSize={22} />
            <Line type="monotone" dataKey="ending" name="End balance" stroke="rgb(var(--c-text))" strokeWidth={2} dot={false} strokeOpacity={0.75} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-accent" /> Inflow</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-accent2" /> Outflow</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-text" /> End-of-week balance</span>
        {totals && (
          <span className="ml-auto tabular-nums">
            Window net {fmtMoney(totals.inflow - totals.outflow)} ({fmtMoney(totals.inflow)} in / {fmtMoney(totals.outflow)} out)
          </span>
        )}
      </div>

      {nonUsd.length > 0 && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          Non-USD accounts excluded from these USD figures:{' '}
          {nonUsd.map(a => `${a.name} (${a.currency})`).join(', ')}.
        </p>
      )}
    </GlassChartCard>
  );
}
