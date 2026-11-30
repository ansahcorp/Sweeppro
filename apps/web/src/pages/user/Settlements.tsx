// Settlements — Stripe-style daily settlement explorer.
//
// Left rail: aggregate summary cards for the selected UTC day + a per-day
// rollup chart over the trailing range (7 / 30 / 90 days) fed by
// /settlements/range. Main: line-item table filtered client-side by source,
// cursor-paginated with "Load more" so days heavier than one page keep
// working against /settlements/daily?limit&cursor.

import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Circle } from 'lucide-react';
import type { DailySettlementReport, SettlementRangeReport, SettlementLineItem } from '@sweeppro/shared';
import { api, getToken } from '../../api';
import {
  Badge, EmptyState, FilterPills, LoadMoreFooter, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, fmtMoney, fmtMoneyShort, usePagedRows,
} from '../../components/ui';
import { Bar, Line, ResponsiveContainer, Tooltip, Cell, ComposedChart, ReferenceLine } from 'recharts';
import { GlassChartCard, GlassTooltip } from '../../components/charts';

type SourceFilter = 'all' | 'sweep' | 'wallet' | 'repo';

const SOURCE_TONE: Record<SettlementLineItem['source'], 'gold' | 'blue' | 'green'> = {
  sweep: 'gold',
  wallet: 'blue',
  repo: 'green',
};

/** Chart palette mirrors the source badges above so chart ↔ table agree.
 *  Projected segments reuse the same hues at reduced alpha (via Cell). */
const SOURCE_BAR: Record<SettlementLineItem['source'], { key: 'sweep' | 'wallet' | 'repo'; name: string; fill: string }> = {
  sweep: { key: 'sweep', name: 'Sweeps', fill: 'rgb(var(--c-accent2))' },
  wallet: { key: 'wallet', name: 'Wallets', fill: 'rgb(59 130 246)' },
  repo: { key: 'repo', name: 'Repo', fill: 'rgb(var(--c-accent))' },
};
/** Same hue, dimmed — the CSS-var fill is an rgb(<triplet>) so a slice
 *  swaps it to the CSS4 alpha form `rgb(<triplet> / a)` for projected cells. */
const projectedFill = (base: string): string => `${base.slice(0, -1)} / 0.45)`;

const PAGE_SIZE = 300;

/** The exact UTC instant the client opened the page — the API defaults to
 *  "today" per-request, which could flip mid-session on a UTC midnight edge;
 *  pinning keeps the view stable, refresh moves it forward. */
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export default function Settlements() {
  const [date, setDate] = useState(today);
  const [span, setSpan] = useState<7 | 30 | 90>(30);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [error, setError] = useState('');

  // Cursor-paginated line items for the selected day.
  const itemsQuery = useInfiniteQuery({
    queryKey: ['settlements-daily', date],
    queryFn: ({ pageParam }) => {
      const cursorParam = pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : '';
      return api.get<DailySettlementReport>(`/settlements/daily?date=${date}&limit=${PAGE_SIZE}${cursorParam}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });

  // Per-day rollups for the range chart.
  const rangeQuery = useQuery({
    queryKey: ['settlements-range', span],
    queryFn: () => api.get<SettlementRangeReport>(`/settlements/range?from=${daysAgo(span - 1)}&to=${today()}&project=1`),
  });

  const daily = itemsQuery.data?.pages[0];
  const items = useMemo(
    () => itemsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [itemsQuery.data],
  );
  const shown = itemsQuery.data?.pages[itemsQuery.data.pages.length - 1];
  const hasMore = !!shown?.nextCursor || (itemsQuery.hasNextPage ?? false);
  const loadMore = () => { if (itemsQuery.hasNextPage) void itemsQuery.fetchNextPage(); };

  const range = rangeQuery.data;
  const chartData = useMemo(
    () => range?.days.map((d) => ({
      date: d.date.slice(5),
      sweep: d.summary.bySource?.sweep ?? 0,
      wallet: d.summary.bySource?.wallet ?? 0,
      repo: d.summary.bySource?.repo ?? 0,
      fees: d.summary.fees,
      projected: d.projected === true,
    })) ?? [],
    [range],
  );
  const firstProjected = chartData.find((d) => d.projected)?.date;

  // Daily rollup rows for the paginated breakdown table inside the chart card
  // (newest first — the chart itself stays chronological).
  const rollupRows = useMemo(
    () => (range?.days ?? []).map((d) => ({
      date: d.date,
      sweep: d.summary.bySource?.sweep ?? 0,
      wallet: d.summary.bySource?.wallet ?? 0,
      repo: d.summary.bySource?.repo ?? 0,
      fees: d.summary.fees,
      projected: d.projected === true,
    })).reverse(),
    [range],
  );
  const rollup = usePagedRows(rollupRows, [range?.days.length]);

  const rows = useMemo(
    () => items.filter((i) => sourceFilter === 'all' || i.source === sourceFilter),
    [items, sourceFilter],
  );

  // CSV download of the whole shown settlement day (same endpoint the daily
  // table reads, as a file). Auth headers set manually — it must never open
  // in-tab without the Bearer token.
  const [csvBusy, setCsvBusy] = useState(false);
  const downloadCsv = async (): Promise<void> => {
    setCsvBusy(true);
    try {
      const res = await fetch(`/api/settlements/daily.csv?date=${date}`, {
        headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : undefined,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error || res.statusText);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sweeppro-settlements-${date}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setCsvBusy(false);
    }
  };

  if (itemsQuery.isLoading && !items.length) return <Spinner label="Loading settlements…" />;
  if (itemsQuery.isError) {
    const msg = itemsQuery.error instanceof Error ? itemsQuery.error.message : 'Failed to load';
    return <EmptyState icon="⚠" title="Settlements unavailable" hint={msg} />;
  }

  const summary = daily?.summary;
  const netPositive = (summary?.net ?? 0) >= 0;

  return (
    <div>
      <PageHeader
        title="Settlements"
        subtitle="Every money movement that cleared for your accounts — daily aggregate and line items, gross through net."
        action={
          <div className="flex items-center gap-2">
            <button
              onClick={() => void downloadCsv()}
              disabled={csvBusy || itemsQuery.isLoading}
              className={`rounded-full border border-border px-3 py-1 text-xs font-semibold transition hover:border-accent/40 ${csvBusy ? 'animate-pulse text-muted' : 'text-text'}`}
              title={`Download ${date} line items as CSV`}
            >
              ⭳ {csvBusy ? 'Exporting…' : 'CSV'}
            </button>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">Settlement date</span>
              <input
                type="date"
                className="input"
                value={date}
                max={today()}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </label>
          </div>
        }
      />

      {error && (
        <div className="mb-4 flex items-center justify-between rounded-xl bg-badbg px-4 py-2.5 text-sm text-bad">
          <span>{error}</span>
          <button className="text-xs font-semibold" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      {/* ── Daily aggregate ─────────────────────────────────────────────────── */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={`Net — ${daily?.date ?? date}`}
          value={(summary ? (netPositive ? '' : '-') : '') + fmtMoneyShort(Math.abs(summary?.net ?? 0))}
          sub="USD — after fees and FX"
          icon="Σ"
        />
        <StatCard label="Gross movement" value={fmtMoneyShort(summary?.gross ?? 0)} sub={`${fmtMoneyShort(summary?.debits ?? 0)} out · ${fmtMoneyShort(summary?.credits ?? 0)} in`} icon="↔" />
        <StatCard label="Fees" value={fmtMoneyShort(summary?.fees ?? 0)} sub="plan fee on sweep principal" icon="%" />
        <StatCard label="Items" value={String(summary?.itemCounts.total ?? 0)} sub={`${summary?.itemCounts.sweep ?? 0} sweeps · ${summary?.itemCounts.wallet ?? 0} wallet · ${summary?.itemCounts.repo ?? 0} repo`} icon="≡" />
      </div>

      {/* ── Range rollup chart ──────────────────────────────────────────────── */}
      <div className="mb-6">
        <GlassChartCard
          title={`Settlement volume — last ${range?.days.length ?? span} days${firstProjected ? ' + projected' : ''}`}
          subtitle="Stacked bars by source (sweeps / wallets / repo, USD gross). Dashed line: fees. Dimmed bars AFTER the divider are projected future maturities from pending sweeps and open repo trades."
          badge={
            <div className="flex flex-wrap items-center gap-1.5">
              {([7, 30, 90] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setSpan(s)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition ${span === s ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:border-accent/40'}`}
                >
                  {s}d
                </button>
              ))}
              {firstProjected && (
                <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-raised px-2 py-0.5 text-[10px] font-semibold text-muted"><Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" />projected</span>
              )}
            </div>
          }
        >
          {rangeQuery.isLoading ? (
            <Spinner label="Building rollups…" />
          ) : chartData.some((d) => d.sweep !== 0 || d.wallet !== 0 || d.repo !== 0 || d.fees !== 0) ? (
            <ResponsiveContainer width="100%" height={260}>
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                <Tooltip content={<GlassTooltip money />} cursor={{ stroke: 'rgb(var(--c-border))' }} />
                {(Object.values(SOURCE_BAR) as { key: 'sweep' | 'wallet' | 'repo'; name: string; fill: string }[]).map((bar) => (
                  <Bar key={bar.key} dataKey={bar.key} name={bar.name} fill={bar.fill} stackId="s" radius={[2, 2, 0, 0]} isAnimationActive>
                    {chartData.map((row) => (
                      <Cell key={row.date} fill={row.projected ? projectedFill(bar.fill) : bar.fill} />
                    ))}
                  </Bar>
                ))}
                <Line
                  dataKey="fees"
                  name="Fees"
                  stroke="rgb(217 119 6)"
                  strokeWidth={1.5}
                  strokeDasharray="5 4"
                  dot={false}
                  isAnimationActive
                />
                {firstProjected && (
                  <ReferenceLine
                    x={firstProjected}
                    stroke="rgb(var(--c-muted))"
                    strokeDasharray="2 4"
                    label={{ value: 'projected →', position: 'insideTopRight', fontSize: 10, fill: 'rgb(var(--c-muted))' }}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState icon="⌛" title="Nothing settled in this window" hint="Money movements appear here as sweeps, wallets and repo trades clear — pending maturities show up as dimmed projected days." />
            )}
          {rollupRows.length > 0 && (
            <div className="mt-4 overflow-hidden rounded-[10px] border border-border">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-raised">
                    <tr>
                      <Th>Date</Th><Th className="text-right">Sweeps</Th><Th className="text-right">Wallets</Th>
                      <Th className="text-right">Repo</Th><Th className="text-right">Fees</Th><Th className="text-right">Total</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rollup.pageRows.map((d) => {
                      const total = d.sweep + d.wallet + d.repo;
                      return (
                        <tr key={d.date} className={d.projected ? 'opacity-60' : ''}>
                          <Td className="whitespace-nowrap text-muted">
                            {fmtDate(d.date)}{d.projected && <span className="ml-1 text-[10px] font-semibold uppercase tracking-wide text-muted">proj</span>}
                          </Td>
                          <Td className="text-right tabular-nums">{d.sweep ? fmtMoneyShort(d.sweep) : '—'}</Td>
                          <Td className="text-right tabular-nums">{d.wallet ? fmtMoneyShort(d.wallet) : '—'}</Td>
                          <Td className="text-right tabular-nums">{d.repo ? fmtMoneyShort(d.repo) : '—'}</Td>
                          <Td className="text-right tabular-nums text-muted">{d.fees ? fmtMoneyShort(d.fees) : '—'}</Td>
                          <Td className="text-right font-semibold tabular-nums">{fmtMoneyShort(total)}</Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <TablePager page={rollup.page} pageCount={rollup.pageCount} total={rollup.total} setPage={rollup.setPage} label="days" />
            </div>
          )}
        </GlassChartCard>
      </div>

      {/* ── Line items ──────────────────────────────────────────────────────── */}
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex items-center gap-3">
            <FilterPills
              label="Source filter"
              value={sourceFilter}
              onChange={setSourceFilter}
              options={[
                { key: 'all', label: 'All', count: summary?.itemCounts.total },
                { key: 'sweep', label: 'Sweeps', count: summary?.itemCounts.sweep },
                { key: 'wallet', label: 'Wallets', count: summary?.itemCounts.wallet },
                { key: 'repo', label: 'Repo', count: summary?.itemCounts.repo },
              ]}
            />
          </div>
          <span className="text-xs text-muted">
            Page {itemsQuery.data?.pages.length ?? 1} · daily total {daily?.itemTotal ?? 0} items
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr>
                <Th>When (UTC)</Th><Th>Detail</Th><Th>Source</Th><Th>Direction</Th>
                <Th className="text-right">Gross</Th><Th className="text-right">Fees</Th>
                <Th className="text-right">Net</Th><Th className="text-right">Net USD</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((i) => (
                <tr key={i.id} className="hover:bg-raised/50">
                  <Td className="whitespace-nowrap text-muted">{fmtDate(i.at)}</Td>
                  <Td>
                    <div className="font-medium">{i.description}</div>
                    <div className="text-xs text-muted">{i.type}</div>
                  </Td>
                  <Td><Badge tone={SOURCE_TONE[i.source]}>{i.source}</Badge></Td>
                  <Td>
                    <Badge tone={i.direction === 'credit' ? 'green' : 'red'}>
                      {i.direction === 'credit'
                        ? <span className="inline-flex items-center gap-0.5"><ArrowUp className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />in</span>
                        : <span className="inline-flex items-center gap-0.5"><ArrowDown className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />out</span>}
                    </Badge>
                  </Td>
                  <Td className="text-right tabular-nums">{fmtMoney(i.gross, i.currency, 2)}</Td>
                  <Td className="tabular-nums text-muted">{i.fees ? fmtMoney(i.fees, i.currency, 2) : '—'}</Td>
                  <Td className="text-right font-semibold tabular-nums">{fmtMoney(i.net, i.currency, 2)}</Td>
                  <Td className="text-right tabular-nums text-muted">
                    {i.currency === 'USD'
                      ? fmtMoney(i.netUsd, 'USD', 2)
                      : `${fmtMoney(i.netUsd, 'USD', 2)} · @${i.fxRate}`}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 ? (
          <EmptyState icon="○" title="No items match this filter" hint="Try another source, or a different settlement date." />
        ) : (
          <LoadMoreFooter
            shown={items.length}
            total={daily?.itemTotal ?? items.length}
            hasMore={hasMore}
            loading={itemsQuery.isFetchingNextPage}
            onLoadMore={loadMore}
          />
        )}
      </div>
    </div>
  );
}
