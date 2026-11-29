import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from 'recharts';
import type { Portfolio } from '@sweeppro/shared';
import { utilizationPct } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, fmtMoney } from '../../components/ui';
import { GlassChartCard, GlassTooltip, chartGrid, chartAxisProps } from '../../components/charts';

const TYPE_LABEL = { money_market: 'Money Market', bonds: 'Bonds', short_term: 'Short-Term Instruments', treasury: 'Overnight Treasury' } as const;
const RISK_TONE = { low: 'green', medium: 'gold', high: 'red' } as const;
const RISK_COLOR = { low: 'rgb(var(--c-ok))', medium: 'rgb(var(--c-warn))', high: 'rgb(var(--c-bad))' } as const;
const RISK_FALLBACK = { low: 3, medium: 5.5, high: 8 } as const;

export default function UserPortfolios() {
  const { data: portfolios, isLoading } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });

  // Risk/return map — real riskScore vs target APY, bubble sized by remaining capacity.
  const scatter = useMemo(
    () => (portfolios ?? []).map(p => ({
      name: p.name,
      risk: p.riskScore ?? RISK_FALLBACK[p.riskLevel],
      apy: +(p.targetApy * 100).toFixed(2),
      z: Math.max(1, p.capacity - p.utilized),
      riskLevel: p.riskLevel,
    })),
    [portfolios],
  );

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Investment Portfolios" subtitle="Diversify swept funds across managed high-yield portfolios." />

      {scatter.length > 0 && (
        <div className="mb-6">
          <GlassChartCard
            title="Risk / return map"
            subtitle="Target APY vs portfolio risk score · bubble size = remaining capacity"
            badge={
              <div className="flex gap-3 text-xs text-muted">
                {(['low', 'medium', 'high'] as const).map(r => (
                  <span key={r} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: RISK_COLOR[r] }} />{r}
                  </span>
                ))}
              </div>
            }
          >
            <div style={{ height: 240 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, bottom: 4, left: 8 }}>
                  <CartesianGrid {...chartGrid} />
                  <XAxis type="number" dataKey="risk" name="Risk score" domain={[0, 10]} {...chartAxisProps} ticks={[0, 2, 4, 6, 8, 10]} />
                  <YAxis type="number" dataKey="apy" name="Target APY" {...chartAxisProps} width={48} tickFormatter={(v: number) => `${v}%`} />
                  <ZAxis type="number" dataKey="z" range={[60, 620]} name="Open capacity" />
                  <ReferenceLine x={5} stroke="rgb(var(--c-border))" strokeDasharray="4 4" />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const d = payload[0].payload as (typeof scatter)[number];
                      return (
                        <div className="glass-panel px-3 py-2 text-xs shadow-card">
                          <div className="mb-1 font-bold">{d.name}</div>
                          <div className="flex justify-between gap-4"><span className="text-muted">Target APY</span><span className="font-semibold text-accent">{d.apy}%</span></div>
                          <div className="flex justify-between gap-4"><span className="text-muted">Risk score</span><span className="font-semibold">{d.risk}/10</span></div>
                          <div className="flex justify-between gap-4"><span className="text-muted">Open capacity</span><span className="font-semibold">{fmtMoney(d.z)}</span></div>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={scatter} animationDuration={900}>
                    {scatter.map((d, i) => <Cell key={i} fill={RISK_COLOR[d.riskLevel]} fillOpacity={0.75} stroke={RISK_COLOR[d.riskLevel]} />)}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {portfolios?.map(p => {
          const utilization = utilizationPct(p.utilized, p.capacity).pct;
          return (
            <div key={p.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-bold">{p.name}</h3>
                  <div className="mt-0.5 text-xs text-muted">{TYPE_LABEL[p.type]} · returns in {p.liquidityDays}d</div>
                </div>
                <div className="text-right">
                  <div className="text-xl font-extrabold text-accent">{(p.targetApy * 100).toFixed(1)}%</div>
                  <div className="text-[11px] text-muted">target APY</div>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Badge tone={RISK_TONE[p.riskLevel]}>{p.riskLevel} risk</Badge>
                <Badge tone="gray">Min {fmtMoney(p.minInvestment)}</Badge>
                {p.status === 'open' ? <Badge tone="blue">Open</Badge> : <Badge tone="gray">Closed</Badge>}
              </div>
              <div className="mt-4">
                <div className="mb-1 flex justify-between text-xs text-muted">
                  <span>Capacity utilization</span><span>{utilization}% · {fmtMoney(p.utilized)} of {fmtMoney(p.capacity)}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-raised">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${utilization}%` }} />
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-1.5">
                {p.instruments.map(i => (
                  <span key={i} className="rounded-lg bg-raised px-2.5 py-1 text-xs text-muted">{i}</span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
