import { ReactNode, useMemo, useState } from 'react';
import {
  Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Sankey, Tooltip,
} from 'recharts';
import { fmtMoney } from './ui';

/* ---------- Shared chart theme (reference-site aesthetic: minimal grid, glass tooltip) ---------- */

export const chartGrid = { stroke: 'rgb(var(--c-border))', strokeDasharray: '3 6', strokeOpacity: 0.6 };

/** Compact number formatter for chart axes (1.2k, 3.4M). */
export const compactNum = (v: number): string =>
  Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
export const chartAxisProps = {
  stroke: 'rgb(var(--c-muted))',
  fontSize: 11,
  tickLine: false,
  axisLine: false,
} as const;

export function GlassTooltip({ active, payload, label, money }: {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string }[];
  label?: string | number;
  money?: boolean;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="glass-panel px-3 py-2 text-xs shadow-card">
      {label != null && <div className="mb-1 font-bold">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color ?? 'rgb(var(--c-accent))' }} />
          <span className="text-muted">{p.name}</span>
          <span className="ml-auto font-semibold">
            {typeof p.value === 'number' && money ? fmtMoney(p.value) : p.value}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Glass panel wrapper for any chart, with animated entrance + header. */
export function GlassChartCard({ title, subtitle, badge, children, className = '' }: {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`glass-panel relative overflow-hidden p-5 transition hover:border-accent/30 ${className}`}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/40 to-transparent" />
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h3 className="font-heading font-bold">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {badge}
      </div>
      {children}
    </div>
  );
}

/** Tiny inline sparkline for KPI cards. */
export function Sparkline({ data, dataKey = 'v', positive = true, height = 36 }: {
  data: Record<string, number>[];
  dataKey?: string;
  positive?: boolean;
  height?: number;
}) {
  const color = positive ? 'rgb(var(--c-accent))' : 'rgb(239 68 68)';
  const id = useMemo(() => `spark-${Math.random().toString(36).slice(2, 8)}`, []);
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Line type="monotone" dataKey={dataKey} stroke={color} strokeWidth={2} dot={false}
            animationDuration={900} isAnimationActive />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Smooth area chart with theme defaults (used across dashboards). */
export function TrendArea({ data, dataKey, xKey, height = 260, money = true, color = 'rgb(var(--c-accent))' }: {
  data: Record<string, number | string>[];
  dataKey: string;
  xKey: string;
  height?: number;
  money?: boolean;
  color?: string;
}) {
  const id = useMemo(() => `area-${Math.random().toString(36).slice(2, 8)}`, []);
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid {...chartGrid} vertical={false} />
          <Tooltip content={<GlassTooltip money={money} />} cursor={{ stroke: 'rgb(var(--c-border))' }} />
          <Area type="monotone" dataKey={dataKey} stroke={color} strokeWidth={2.5} fill={`url(#${id})`}
            animationDuration={1100} isAnimationActive />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ---------- Radial gauge (sweep efficiency / goal tracking) ---------- */

export function EfficiencyGauge({ value, label, caption }: { value: number; label: string; caption?: string }) {
  const clamped = Math.max(0, Math.min(1, value));
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-5">
      <div className="relative h-32 w-32 shrink-0">
        <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90">
          <circle cx="64" cy="64" r={r} fill="none" stroke="rgb(var(--c-border))" strokeWidth="10" />
          <circle
            cx="64" cy="64" r={r} fill="none"
            stroke="rgb(var(--c-accent))" strokeWidth="10" strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - clamped)}
            style={{ transition: 'stroke-dashoffset 1.2s cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-heading text-2xl font-extrabold text-accent">{Math.round(clamped * 100)}%</span>
        </div>
      </div>
      <div>
        <div className="font-heading font-bold">{label}</div>
        {caption && <p className="mt-1 text-xs leading-relaxed text-muted">{caption}</p>}
      </div>
    </div>
  );
}

/** Goal progress bar with animated fill. */
export function GoalBar({ value, label, hint }: { value: number; label: string; hint?: string }) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold">{label}</span>
        <span className="text-muted">{hint}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-border">
        <div className="h-full rounded-full bg-gradient-to-r from-accent2 to-accent"
          style={{ width: `${clamped * 100}%`, transition: 'width 1.1s cubic-bezier(0.22, 1, 0.36, 1)' }} />
      </div>
    </div>
  );
}

/* ---------- Fund Flow Sankey (replicates the reference site's "Fund Flow Visualization") ---------- */

export type FlowLink = { source: string; target: string; value: number };

type SankeyData = { nodes: { name: string }[]; links: { source: number; target: number; value: number }[] };

/**
 * Real Sankey fund-flow: banks (left) flowing into portfolios (right), with
 * glowing ribbons, animated flow particles along each link, and hover to
 * highlight a link. Falls back to "no data" text when links are empty.
 */
/** Node names that only ever appear as link sources (bank side of the flow). */
function sourceNames(links: FlowLink[]): Set<string> {
  const sources = new Set(links.map(l => l.source));
  for (const l of links) sources.delete(l.target);
  return sources;
}

/** Cubic bezier between the same anchors recharts uses to draw its ribbons. */
function linkPath(p: {
  sourceX?: number; sourceY?: number; sourceControlX?: number;
  targetX?: number; targetY?: number; targetControlX?: number;
}): string | null {
  const { sourceX, sourceY, sourceControlX, targetX, targetY, targetControlX } = p;
  if ([sourceX, sourceY, sourceControlX, targetX, targetY, targetControlX].some(v => v == null)) return null;
  return `M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`;
}

/**
 * Real Sankey fund-flow: banks (left) flowing into portfolios (right), with
 * glowing ribbons, animated flow particles along each link, and hover to
 * highlight a link. Falls back to "no data" text when links are empty.
 */
export function FundFlowSankey({ links, height = 320 }: { links: FlowLink[]; height?: number }) {
  const [active, setActive] = useState<number | null>(null);

  const sources = useMemo(() => sourceNames(links), [links]);

  const data: SankeyData | null = useMemo(() => {
    if (!links.length) return null;
    const names = [...new Set(links.flatMap(l => [l.source, l.target]))];
    const idx = new Map(names.map((n, i) => [n, i]));
    return {
      nodes: names.map(name => ({ name })),
      links: links.map(l => ({ source: idx.get(l.source)!, target: idx.get(l.target)!, value: l.value })),
    };
  }, [links]);

  if (!data) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted" style={{ height }}>
        No fund movements in this period yet.
      </div>
    );
  }

  const total = links.reduce((a, l) => a + l.value, 0);

  return (
    <div>
      <div className="relative" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <Sankey
            data={data}
            nodePadding={18}
            nodeWidth={10}
            margin={{ top: 8, right: 120, bottom: 8, left: 120 }}
            link={(props: unknown) => {
              // recharts 2.x does NOT pass a `path` prop to custom link renderers —
              // it passes the coordinates, so we rebuild the bezier `d` ourselves.
              const p = props as {
                index?: number; linkWidth?: number;
                sourceX?: number; sourceY?: number; sourceControlX?: number;
                targetX?: number; targetY?: number; targetControlX?: number;
              };
              const d = linkPath(p);
              if (!d) return <g />;
              const width = Math.max(1.5, p.linkWidth ?? 2);
              const isActive = active != null && p.index === active;
              const dim = active != null && !isActive;
              return (
                <g>
                  {/* Ribbon: stroked bezier with round caps (fill alone renders nothing) */}
                  <path
                    d={d}
                    fill="none"
                    stroke="rgb(var(--c-accent))"
                    strokeWidth={width}
                    strokeLinecap="round"
                    strokeOpacity={isActive ? 0.55 : dim ? 0.05 : 0.22}
                    style={{ transition: 'stroke-opacity 300ms' }}
                  />
                  {/* animated flow particles marching along the ribbon */}
                  <path d={d} fill="none" stroke="rgb(var(--c-neon))" strokeWidth={1.5}
                    strokeLinecap="round" strokeDasharray="1 14" strokeOpacity={dim ? 0.15 : 0.9}
                    className="flow-line" style={{ transition: 'stroke-opacity 300ms' }} />
                  <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(12, width + 10)}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setActive(p.index ?? null)}
                    onMouseLeave={() => setActive(null)} />
                </g>
              );
            }}
            node={(props: unknown) => {
              const p = props as { x?: number; y?: number; width?: number; height?: number; payload?: { name?: string } };
              const { x = 0, y = 0, width = 0, height = 0, payload } = p;
              const isSource = payload?.name ? sources.has(payload.name) : x < 60;
              return (
                <g>
                  <rect x={x} y={y} width={width} height={height} rx={4}
                    fill="rgb(var(--c-accent))" fillOpacity={0.9} />
                  <text
                    x={isSource ? x - 10 : x + width + 10}
                    y={y + height / 2 + 4}
                    textAnchor={isSource ? 'end' : 'start'}
                    fontSize={11}
                    className="fill-text font-medium"
                  >
                    {payload?.name}
                  </text>
                </g>
              );
            }}
          >
            <Tooltip content={<GlassTooltip money />} />
          </Sankey>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-muted">
        <span>Hover a ribbon to trace a flow</span>
        <span className="font-heading text-sm font-bold text-accent">{fmtMoney(total)} swept</span>
      </div>
    </div>
  );
}

/* ---------- Flow funnel (admin / manager: inflows → sweeps → returns) ---------- */

export interface FunnelStage { label: string; value: number; caption?: string }

/** Horizontal funnel showing money contraction across processing stages. */
export function FlowFunnel({ stages }: { stages: FunnelStage[] }) {
  const max = Math.max(...stages.map(s => s.value), 1);
  const gradients = [
    'linear-gradient(90deg, rgb(var(--c-accent2)), rgb(var(--c-accent)))',
    'linear-gradient(90deg, rgb(var(--c-accent)), rgb(99 102 241))',
    'linear-gradient(90deg, rgb(99 102 241), rgb(139 92 246))',
    'linear-gradient(90deg, rgb(139 92 246), rgb(236 72 153))',
  ];
  return (
    <div className="space-y-4">
      {stages.map((s, i) => {
        const pct = Math.round((s.value / max) * 100);
        return (
          <div key={s.label}>
            <div className="mb-1 flex items-baseline justify-between text-xs">
              <span className="font-semibold">{s.label}</span>
              <span className="text-muted">{s.caption}</span>
            </div>
            <div className="h-8 overflow-hidden rounded-lg bg-border/70">
              <div
                className="flex h-full items-center rounded-lg px-3"
                style={{ width: `${pct}%`, background: gradients[i % gradients.length], transition: 'width 1s cubic-bezier(0.22, 1, 0.36, 1)' }}
              >
                <span className="text-xs font-bold text-black/70 drop-shadow-sm">{fmtMoney(s.value)}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
