import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { CashPositionSnapshot } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, EmptyState, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { GlassChartCard, GlassTooltip, chartAxisProps, chartGrid, compactNum } from '../../components/charts';

export default function CashPosition() {
  const { data: snap, isLoading, error } = useQuery({
    queryKey: ['cash-position'],
    queryFn: () => api.get<CashPositionSnapshot>('/cash-position'),
    refetchInterval: 60_000,
  });

  const banks = usePagedRows(snap?.banks ?? [], [snap]);
  const wallets = usePagedRows(snap?.wallets ?? [], [snap]);
  const portfolios = usePagedRows(snap?.portfolios ?? [], [snap]);

  const forecastData = useMemo(
    () => (snap?.forecast ?? []).map(f => ({
      day: f.date.slice(5),
      projected: f.projectedBalance,
      lower: f.lower,
      upper: f.upper,
    })),
    [snap],
  );

  if (isLoading) return <Spinner />;
  if (error || !snap) return <EmptyState icon="⚠" title="Could not load cash position" hint={error instanceof Error ? error.message : 'Try again shortly.'} />;

  return (
    <div>
      <PageHeader
        title="Cash Position"
        subtitle="Consolidated liquidity across banks, wallets, portfolios, and repo."
        action={<Badge tone="green">As of {fmtDate(snap.asOf)}</Badge>}
      />

      <div className="grid gap-4 md:grid-cols-4">
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Available</div>
          <div className="mt-2 font-heading text-2xl font-extrabold tabular-nums tracking-tight">{fmtMoney(snap.totalAvailable)}</div>
          <div className="mt-1 text-xs text-muted">Banks + wallets (liquid)</div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Invested</div>
          <div className="mt-2 font-heading text-2xl font-extrabold tabular-nums tracking-tight">{fmtMoney(snap.totalInvested)}</div>
          <div className="mt-1 text-xs text-muted">Portfolios + repo outstanding</div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">In escrow</div>
          <div className="mt-2 font-heading text-2xl font-extrabold tabular-nums tracking-tight">{fmtMoney(snap.totalEscrow)}</div>
          <div className="mt-1 text-xs text-muted">Wallet escrow locks</div>
        </div>
        <div className="card border-accent/30 p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Net position</div>
          <div className="mt-2 font-heading text-2xl font-extrabold tabular-nums tracking-tight text-accent">{fmtMoney(snap.netPosition)}</div>
          <div className="mt-1 text-xs text-muted">Available + invested + escrow</div>
        </div>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">By currency</div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Currency</Th><Th>Available</Th><Th>Invested</Th><Th>Total</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {snap.byCurrency.map(c => (
                  <tr key={c.currency}>
                    <Td><Badge tone="blue">{c.currency}</Badge></Td>
                    <Td>{fmtMoney(c.available, c.currency)}</Td>
                    <Td>{fmtMoney(c.invested, c.currency)}</Td>
                    <Td className="font-semibold tabular-nums">{fmtMoney(c.available + c.invested, c.currency)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Repo exposure</div>
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Outstanding</div>
              <div className="mt-1 font-heading text-xl font-extrabold tabular-nums">{fmtMoney(snap.repo.outstanding)}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Accrued interest</div>
              <div className="mt-1 font-heading text-xl font-extrabold tabular-nums text-accent">{fmtMoney(snap.repo.accruedInterest)}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Open trades</div>
              <div className="mt-1 font-heading text-xl font-extrabold tabular-nums">{snap.repo.openTrades}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <GlassChartCard title="Liquidity forecast" subtitle="Projected balance with confidence band">
          {snap.forecastAvailable && forecastData.length > 0 ? (
            <div style={{ height: 240 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={forecastData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                  <defs>
                    <linearGradient id="cpBand" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-accent))" stopOpacity={0.25} />
                      <stop offset="100%" stopColor="rgb(var(--c-accent))" stopOpacity={0.05} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid {...chartGrid} vertical={false} />
                  <XAxis dataKey="day" {...chartAxisProps} />
                  <YAxis {...chartAxisProps} tickFormatter={compactNum} width={48} />
                  <Tooltip content={<GlassTooltip money />} />
                  <Area dataKey="upper" name="Upper bound" stroke="none" fill="url(#cpBand)" animationDuration={900} />
                  <Area dataKey="lower" name="Lower bound" stroke="none" fill="rgb(var(--c-surface))" fillOpacity={0.9} animationDuration={900} />
                  <Area dataKey="projected" name="Projected" stroke="rgb(var(--c-accent))" strokeWidth={2} fill="none" dot={false} animationDuration={1100} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="flex h-56 items-center justify-center text-sm text-muted">
              Forecast needs more transaction history — check Insights once sweeps have run.
            </div>
          )}
        </GlassChartCard>

        <div className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Bank accounts</div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Institution</Th><Th>Account</Th><Th>Balance</Th><Th>Health</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {banks.pageRows.map(b => (
                  <tr key={b.id}>
                    <Td className="font-medium">{b.institutionName}</Td>
                    <Td className="font-mono text-xs text-muted">{b.accountName} ••{b.mask}</Td>
                    <Td className="font-semibold tabular-nums">{fmtMoney(b.balance, b.currency)}</Td>
                    <Td><Badge tone={b.health === 'healthy' ? 'green' : b.health === 'attention' ? 'gold' : 'red'}>{b.health}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={banks.page} pageCount={banks.pageCount} total={banks.total} setPage={banks.setPage} label="accounts" />
        </div>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Wallets</div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Wallet</Th><Th>Currency</Th><Th>Available</Th><Th>Escrow</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {wallets.pageRows.map(w => (
                  <tr key={w.id}>
                    <Td className="font-medium">{w.name}</Td>
                    <Td><Badge tone="blue">{w.currency}</Badge></Td>
                    <Td className="font-semibold tabular-nums">{fmtMoney(w.balance, w.currency)}</Td>
                    <Td className={`tabular-nums ${w.escrowBalance > 0 ? 'text-accent2' : 'text-muted'}`}>{fmtMoney(w.escrowBalance, w.currency)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={wallets.page} pageCount={wallets.pageCount} total={wallets.total} setPage={wallets.setPage} label="wallets" />
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Portfolios</div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Portfolio</Th><Th>Type</Th><Th>Balance</Th><Th>Target APY</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {portfolios.pageRows.map(p => (
                  <tr key={p.id}>
                    <Td className="font-medium">{p.name}</Td>
                    <Td className="text-muted">{p.type}</Td>
                    <Td className="font-semibold tabular-nums">{fmtMoney(p.balance, p.currency)}</Td>
                    <Td className="tabular-nums text-accent">{(p.targetApy * 100).toFixed(2)}%</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={portfolios.page} pageCount={portfolios.pageCount} total={portfolios.total} setPage={portfolios.setPage} label="portfolios" />
        </div>
      </div>
    </div>
  );
}
