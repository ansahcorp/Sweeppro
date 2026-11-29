import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, TablePager, Td, Th, fmtMoney, usePagedRows } from '../../components/ui';
import { GlassChartCard, chartAxisProps } from '../../components/charts';

interface InvestmentsQuote {
  symbol: string;
  exchange?: string;
  name?: string;
  assetClass?: string;
  currency?: string;
  price: number;
  changePct: number | null;
  asOf: string;
}
interface InvestmentsMarket {
  mode: 'live' | 'sandbox' | 'simulated';
  base?: string;
  delayedMinutes: number | null;
  quotes: InvestmentsQuote[];
  error?: string;
  fetchedAt: string;
}
interface InvestmentsPortfolio {
  mode: InvestmentsMarket['mode'];
  error?: string;
  performance?: Record<string, unknown>;
  history?: Record<string, unknown>;
  positions: { symbol: string; exchange?: string; name: string; quantity: number; currency: string; price: number; value: number; changePct: number | null }[];
  totalValue: number;
  dayChangePct: number | null;
  series: { date: string; totalValue: number }[];
}
const MODE_BADGE: Record<InvestmentsMarket['mode'], { tone: 'green' | 'blue' | 'gray'; label: string }> = {
  live: { tone: 'green', label: 'LIVE · production' },
  sandbox: { tone: 'blue', label: 'LIVE · sandbox' },
  simulated: { tone: 'gray', label: 'SIMULATED' },
};

/** Provider/transport errors must always reach render as a string — a raw
 *  `{code, message}` object here crashes React with "Objects are not valid as
 *  a React child". Coerce defensively regardless of backend shape drift. */
function errText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return o.message != null ? String(o.message) : Object.entries(o).map(([k, val]) => `${k}: ${String(val)}`).join(' · ');
  }
  return String(v);
}

/** Compact live payload renderer: scalar fields of an unverified shape, honestly. */
function LivePayloadCard({ title, payload }: { title: string; payload: Record<string, unknown> }) {
  const scalars = Object.entries(payload).filter(([, v]) => typeof v !== 'object' || v == null);
  return (
    <div className="card p-5">
      <h3 className="mb-3 font-bold">{title}</h3>
      {scalars.length === 0 ? <div className="text-xs text-muted">No scalar fields in the live payload (check panel shape with the partner team).</div> : (
        <div className="grid gap-1.5 text-xs">
          {scalars.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 rounded-lg bg-raised px-2.5 py-1.5">
              <span className="text-muted">{k}</span>
              <span className="font-semibold tabular-nums">{String(v)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 text-[11px] text-muted">Raw partner payload (fields per MyStocks docs — displayed verbatim).</div>
    </div>
  );
}

export default function Investments() {
  const { data: market, isLoading: mLoading } = useQuery({ queryKey: ['investments-market'], queryFn: () => api.get<InvestmentsMarket>('/investments/market'), refetchInterval: 60_000 });
  const { data: portfolio, isLoading: pLoading } = useQuery({ queryKey: ['investments-portfolio'], queryFn: () => api.get<InvestmentsPortfolio>('/investments/portfolio'), refetchInterval: 120_000 });
  const positionRows = usePagedRows(portfolio?.positions ?? [], [portfolio]);

  if (mLoading || pLoading) return <Spinner />;
  const mode = market?.mode ?? 'simulated';
  const badge = MODE_BADGE[mode];
  const live = mode !== 'simulated';

  return (
    <div>
      <PageHeader
        title="Investments"
        subtitle={
          live
            ? `MyStocks Africa partner feed${market?.base ? ` · ${market.base}` : ''} — display quotes${market?.delayedMinutes ? ` up to ${market.delayedMinutes} min delayed` : ''} (not for trade decisions).`
            : 'Simulated feed — connect MyStocks in Admin → Integrations to switch to the live partner gateway.'
        }
        action={<Badge tone={badge.tone}>{badge.label}</Badge>}
      />

      {(market?.error || portfolio?.error) && (
        <div className="mb-4 rounded-[10px] border border-[color:var(--c-danger)] px-4 py-3 text-xs" style={{ borderColor: '#EF4444' }}>
          <strong className="font-bold">Live provider error:</strong> {errText(market?.error ?? portfolio?.error)}
          <div className="mt-1 text-muted">Requests are reaching the real gateway — verify the partner key in Admin → Integrations → MyStocks (Test connection).</div>
        </div>
      )}

      {/* ── Quotes strip ─────────────────────────────────────────────────────── */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(market?.quotes ?? []).map(q => (
          <div key={q.symbol} className="card p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-bold">{q.symbol}</div>
                <div className="text-[11px] text-muted">{q.name ?? ''}{q.exchange ? ` · ${q.exchange}` : ''}</div>
              </div>
              {q.changePct != null && (
                <div className={`text-xs font-bold ${q.changePct >= 0 ? 'text-[#3EB655]' : 'text-[#EF4444]'}`}>
                  {q.changePct >= 0 ? '+' : ''}{q.changePct}%
                </div>
              )}
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="font-heading text-lg font-extrabold tabular-nums">{fmtMoney(q.price, q.currency ?? 'USD')}</span>
              <span className="text-[10px] text-muted">{q.currency ?? ''}{q.assetClass ? ` · ${q.assetClass}` : ''}</span>
            </div>
          </div>
        ))}
        {live && (market?.quotes ?? []).length === 0 && (
          <div className="col-span-4 text-xs text-muted">{market?.error ? 'No quotes — see the live provider error above.' : 'No tradable quotes returned by the partner feed yet.'}</div>
        )}
      </div>

      {/* ── Portfolio ───────────────────────────────────────────────────────── */}
      {portfolio && (portfolio.series.length > 0 ? (
        <div className="mb-6">
          <GlassChartCard
            title="Investment portfolio"
            subtitle={mode === 'simulated' ? 'Simulated positions · 90-day deterministic series' : 'Live equity curve (partner data)'}
            badge={portfolio.dayChangePct != null ? <Badge tone={portfolio.dayChangePct >= 0 ? 'green' : 'red'}>{portfolio.dayChangePct >= 0 ? '+' : ''}{portfolio.dayChangePct}% today</Badge> : undefined}
          >
            <div className="mb-3 font-heading text-2xl font-extrabold tabular-nums text-accent">{fmtMoney(portfolio.totalValue)}</div>
            <div style={{ height: 220 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={portfolio.series} margin={{ top: 8, right: 12, bottom: 0, left: 8 }}>
                  <defs>
                    <linearGradient id="invFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-accent))" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="rgb(var(--c-accent))" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="date" {...chartAxisProps} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis {...chartAxisProps} width={64} tickFormatter={(v: number) => fmtMoney(v)} />
                  <Tooltip
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const row = payload[0].payload as { date: string; totalValue: number };
                      return (
                        <div className="glass-panel px-3 py-2 text-xs shadow-card">
                          <div className="mb-1 font-bold">{label as string}</div>
                          <div>{fmtMoney(row.totalValue)}</div>
                        </div>
                      );
                    }}
                  />
                  <Area type="monotone" dataKey="totalValue" stroke="rgb(var(--c-accent))" strokeWidth={2} fill="url(#invFill)" animationDuration={800} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </div>
      ) : null)}

      {portfolio && portfolio.positions.length > 0 && (
        <div className="card mb-6 overflow-hidden">
          <div className="border-b border-border px-5 py-4"><h3 className="font-bold">Positions</h3></div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr>
                  <Th>Symbol</Th><Th>Exchange</Th><Th className="text-right">Qty</Th>
                  <Th className="text-right">Price</Th><Th className="text-right">Value</Th><Th className="text-right">Today</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {positionRows.pageRows.map(p => (
                  <tr key={p.symbol}>
                    <Td className="font-bold">{p.symbol}</Td>
                    <Td className="text-muted">{p.exchange ?? '—'}</Td>
                    <Td className="text-right tabular-nums">{p.quantity}</Td>
                    <Td className="text-right tabular-nums">{fmtMoney(p.price, p.currency)}</Td>
                    <Td className="text-right font-semibold tabular-nums">{fmtMoney(p.value, p.currency)}</Td>
                    <Td className={`text-right font-bold tabular-nums ${((p.changePct ?? 0) >= 0 ? 'text-[#3EB655]' : 'text-[#EF4444]')}`}>
                      {p.changePct != null ? `${(p.changePct ?? 0) >= 0 ? '+' : ''}${p.changePct}%` : '—'}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={positionRows.page} pageCount={positionRows.pageCount} total={positionRows.total} setPage={positionRows.setPage} label="positions" />
        </div>
      )}

      {portfolio && live && (portfolio.performance || portfolio.history) && (
        <div className="grid gap-4 md:grid-cols-2">
          {portfolio.performance && <LivePayloadCard title="Performance (live partner payload)" payload={portfolio.performance} />}
          {portfolio.history && <LivePayloadCard title="History (live partner payload)" payload={portfolio.history} />}
        </div>
      )}
    </div>
  );
}
