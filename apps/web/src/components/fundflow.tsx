// Components replicating the sweeppro-analytics reference visual:
//   - KPIMetricsRow      — four KPI tiles with sparklines
//   - SankeyFlowDiagram  — bank cards (left) → animated SVG ribbons → target
//                          account cards (right), with hover highlighting and
//                          particles travelling along each flow
//   - LiveTransactionFeed — most recent sweeps with status dots
// Data comes from GET /api/fund-flow/today (features.ts), not hardcoded.

import { useEffect, useMemo, useState } from 'react';
import { Activity, Building2, Landmark, Wallet } from 'lucide-react';
import type { TodayFundFlow } from '@sweeppro/shared';
import { fmtMoney } from './ui';
import { Sparkline } from './charts';

const usd = (n: number) => fmtMoney(n);

/* ---------------- KPI row ---------------- */

export function FundFlowKpis({ kpis }: { kpis: TodayFundFlow['kpis'] }) {
  const tiles = [
    {
      label: "Today's Swept", value: usd(kpis.totalSwept), delta: kpis.sweptChangePct,
      spark: kpis.sweptSparkline, positive: kpis.sweptChangePct >= 0,
    },
    {
      label: 'Active Rules', value: String(kpis.activeRules), delta: null as number | null,
      spark: null as number[] | null, positive: true,
    },
    {
      label: 'Success Rate', value: `${kpis.successRate.toFixed(1)}%`, delta: null as number | null,
      spark: null as number[] | null, positive: kpis.successRate >= 95,
    },
    {
      label: 'Interest Earned (7d)', value: usd(kpis.interestEarnings), delta: kpis.earningsChangePct,
      spark: kpis.earningsSparkline, positive: kpis.earningsChangePct >= 0,
    },
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {tiles.map(t => (
        <div key={t.label} className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">{t.label}</div>
          <div className="mt-1 flex items-end justify-between gap-2">
            <div className="font-heading text-2xl font-extrabold">{t.value}</div>
            {t.delta != null && t.delta !== 0 && (
              <span className={`text-xs font-bold ${t.delta >= 0 ? 'text-emerald-500' : 'text-red-500'}`}>
                {t.delta >= 0 ? '▲' : '▼'} {Math.abs(t.delta).toFixed(1)}%
              </span>
            )}
          </div>
          {t.spark && t.spark.some(v => v > 0) && (
            <div className="mt-2">
              <Sparkline data={t.spark.map(v => ({ v }))} positive={t.positive} height={30} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/* ---------------- Sankey flow diagram (reference replica) ---------------- */

interface SankeyProps {
  flows: TodayFundFlow['flows'];
  targetAccounts: TodayFundFlow['targetAccounts'];
  totalFlows: number;
  totalVolume: number;
  /** When true, render without the outer card/header (for embedding in another card). */
  embedded?: boolean;
}

export function SankeyFlowDiagram({ flows, targetAccounts, totalFlows, totalVolume, embedded }: SankeyProps) {
  const [active, setActive] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // Re-key animated particles periodically, like the reference's 3s interval.
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 3000);
    return () => clearInterval(t);
  }, []);

  // Left nodes: distinct sources; right nodes: distinct targets. The reference
  // stacks source cards evenly and routes each ribbon to targetIndex — we keep
  // the same geometry but compute rows from data.
  const sources = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of flows) map.set(f.source, (map.get(f.source) ?? 0) + f.amount);
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([name, amount], i) => ({ name, amount, y: 50 + i * 60 }));
  }, [flows]);

  const targets = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of flows) map.set(f.target, (map.get(f.target) ?? 0) + f.amount);
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([name, amount], i) => ({ name, amount, y: 50 + i * 60 }));
  }, [flows]);

  const targetIndex = useMemo(() => new Map(targets.map((t, i) => [t.name, i])), [targets]);
  const maxAmount = Math.max(...flows.map(f => f.amount), 1);
  const strokeWidth = (amount: number) => Math.max(8, (amount / maxAmount) * 60) / 8;

  if (!flows.length) {
    return (
      <div className="flex h-96 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted">
        No fund movements yet — sweeps will appear here as they execute.
      </div>
    );
  }

  return (
    <div className={embedded ? '' : 'card p-6'}>
      {/* header */}
      <div className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          {!embedded && <Activity size={20} className="text-accent" />}
          {!embedded && <h2 className="text-lg font-semibold">Fund Flow Visualization</h2>}
          {embedded && <span className="text-sm text-muted">Live today</span>}
        </div>
        <div className="flex items-center gap-2 text-sm text-muted">
          <div className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
          <span>Real-time flows · {totalFlows} today · {usd(totalVolume)}</span>
        </div>
      </div>

      <div className="relative h-96 overflow-hidden">
        {/* left: source bank cards */}
        <div className="absolute left-0 top-0 flex h-full w-44 flex-col justify-center gap-4 sm:w-48">
          {sources.map(s => (
            <div key={s.name} onMouseEnter={() => setActive(s.name)} onMouseLeave={() => setActive(null)}
              className={`cursor-pointer rounded-lg border border-border bg-raised p-4 transition ${active === s.name ? 'border-accent/50 bg-accent/10' : ''}`}>
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent">
                  <Building2 size={16} color="white" />
                </div>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-medium">{s.name}</h3>
                  <p className="text-xs text-muted">{usd(s.amount)}</p>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* center: animated ribbons */}
        <div className="absolute inset-y-0 left-44 right-44 flex items-center sm:left-48 sm:right-48">
          <svg viewBox="0 0 400 300" preserveAspectRatio="none" className="h-full w-full">
            {flows.map(f => {
              const v = sources.find(s => s.name === f.source)?.y ?? 50;
              const k = 50 + (targetIndex.get(f.target) ?? 0) * 60;
              const d = `M 0 ${v} Q 200 ${v} 200 ${(v + k) / 2} Q 200 ${k} 400 ${k}`;
              const isActive = active === f.source || active === f.target;
              const dim = active != null && !isActive;
              return (
                <g key={`${f.source}-${f.target}-${tick}`}>
                  <path d={d} fill="none"
                    stroke={isActive ? 'rgb(var(--c-accent))' : 'rgb(var(--c-border))'}
                    strokeWidth={strokeWidth(f.amount)}
                    opacity={dim ? 0.25 : 0.6}
                    className="transition-all duration-300" />
                  <circle r="3" fill="rgb(var(--c-accent))" opacity={dim ? 0.2 : 0.85}>
                    <animateMotion dur="3s" repeatCount="indefinite" path={d} />
                  </circle>
                  <text x="200" y={(v + k) / 2 - 10} textAnchor="middle" fontSize="11"
                    className="fill-text font-medium" opacity={isActive ? 1 : 0}
                    style={{ pointerEvents: 'none' }}>
                    {usd(f.amount)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* right: target account cards */}
        <div className="absolute right-0 top-0 flex h-full w-44 flex-col justify-center gap-4 sm:w-48">
          {targets.map(t => {
            const acct = targetAccounts.find(a => a.name === t.name);
            return (
              <div key={t.name} onMouseEnter={() => setActive(t.name)} onMouseLeave={() => setActive(null)}
                className={`cursor-pointer rounded-lg border border-border bg-raised p-4 transition ${active === t.name ? 'border-emerald-500/50 bg-emerald-500/10' : ''}`}>
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500">
                    {acct ? <Wallet size={16} color="white" /> : <Landmark size={16} color="white" />}
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium">{t.name}</h3>
                    <p className="text-xs text-muted">{usd(t.amount)}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Live transaction feed ---------------- */

const FEED_STATUS: Record<string, { dot: string; label: string }> = {
  pending: { dot: 'bg-yellow-500', label: 'Pending' },
  swept_out: { dot: 'animate-pulse bg-blue-500', label: 'In progress' },
  returned: { dot: 'bg-blue-500', label: 'Returned' },
  earned: { dot: 'bg-emerald-500', label: 'Completed' },
  failed: { dot: 'bg-red-500', label: 'Failed' },
};

export function LiveTransactionFeed({ items }: { items: TodayFundFlow['recent'] }) {
  return (
    <div className="card p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
          <h2 className="font-semibold">Live Transactions</h2>
        </div>
        <span className="text-xs text-muted">{items.length} today</span>
      </div>
      <div className="max-h-96 space-y-2 overflow-y-auto">
        {items.length === 0 && (
          <div className="py-8 text-center text-sm text-muted">No sweeps yet today.</div>
        )}
        {items.map(t => {
          const st = FEED_STATUS[t.status] ?? { dot: 'bg-gray-500', label: t.status };
          return (
            <div key={t.id} className="rounded-xl bg-raised p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{t.description}</div>
                  <div className="text-xs text-muted">{new Date(t.at).toLocaleTimeString()}</div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold">{usd(t.amount)}</div>
                  <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-muted">
                    <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                    {st.label}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- Alert violations strip ---------------- */

export function ViolationsStrip({ violations }: { violations: TodayFundFlow['violations'] }) {
  if (!violations.length) return null;
  return (
    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-600 dark:text-amber-400">
        ⚠ {violations.length} alert{violations.length > 1 ? 's' : ''} firing
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {violations.map(v => (
          <div key={v.id} className="rounded-xl bg-raised px-3 py-2 text-sm">
            <span className="font-semibold">{v.name}</span>
            <span className="text-muted"> — {v.detail}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
