import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle, Hourglass, TriangleAlert } from 'lucide-react';
import type { BankAccount, MonitorSweep, Portfolio, RepoMarketSnapshot, RepoPosition, SweepTransaction, TodayFundFlow } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, FilterPills, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, fmtMoneyShort, usePagedRows } from '../../components/ui';
import { StateBadge, lifecycleMeta } from '../../components/StateBadge';
import { sweepLifecycle } from '@sweeppro/shared';
import { FundFlowSankey, GlassChartCard, type FlowLink } from '../../components/charts';
import { SankeyFlowDiagram, FundFlowKpis } from '../../components/fundflow';
import CountUp from '../../components/CountUp';
import Reveal from '../../components/Reveal';

// Labels, tones and the status-board lanes all come from the shared lifecycle
// registry — no per-page copies to drift.
const DOT_TONE = { green: 'bg-accent', gold: 'bg-warnbg', blue: 'animate-pulse bg-infobg', red: 'bg-bad', gray: 'bg-border' } as const;

/** Sankey fund-flow: source accounts (left) flowing into portfolios (right), last 7 days. */
function FundFlow({ sweeps, accounts, portfolios }: {
  sweeps: MonitorSweep[];
  accounts?: BankAccount[];
  portfolios?: Portfolio[];
}) {
  const links = useMemo<FlowLink[]>(() => {
    const weekAgo = Date.now() - 7 * 86400_000;
    const merged = new Map<string, number>();
    for (const m of sweeps) {
      if (new Date(m.transaction.sweptOutAt).getTime() < weekAgo) continue;
      const acc = accounts?.find(x => x.id === m.transaction.accountId);
      const port = portfolios?.find(x => x.id === m.transaction.portfolioId);
      const key = `${acc ? `${acc.institutionName} ••${acc.mask}` : m.transaction.accountId}→${port?.name ?? m.transaction.portfolioId}`;
      merged.set(key, (merged.get(key) ?? 0) + m.transaction.amount);
    }
    return [...merged.entries()].map(([key, value]) => {
      const [src, dst] = key.split('→');
      return { source: src, target: dst, value };
    }).sort((a, b) => b.value - a.value);
  }, [sweeps, accounts, portfolios]);

  return <FundFlowSankey links={links} />;
}

export default function Monitor() {
  const qc = useQueryClient();
  const { data: sweeps, isLoading } = useQuery({
    queryKey: ['monitor'], queryFn: () => api.get<MonitorSweep[]>('/monitor'),
    refetchInterval: 15_000, // 15s — sweeps run hourly, no need for 5s polling
  });
  // Full list (accounts filter drives dropdowns) — fetched with a max-page limit.
  const { data: accountsPage } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<{ data: BankAccount[] }>('/accounts?limit=100') });
  const accounts = accountsPage?.data;
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  const { data: repoMarkets } = useQuery({
    queryKey: ['repo-market'],
    queryFn: () => api.get<RepoMarketSnapshot>('/market/repo'),
    staleTime: 15 * 60_000,
    refetchInterval: 15 * 60_000,
  });
  const { data: repoPositions } = useQuery({
    queryKey: ['repo-positions'],
    queryFn: () => api.get<RepoPosition[]>('/repo/positions'),
    staleTime: 30_000,
  });
  const { data: fundFlow } = useQuery({
    queryKey: ['fund-flow-today'],
    queryFn: () => api.get<TodayFundFlow>('/fund-flow/today'),
    refetchInterval: 15_000,
    staleTime: 10_000,
  });

  const [detail, setDetail] = useState<MonitorSweep | null>(null);
  // Timeline layout: list (default) or card. Status filter narrows the table.
  const [layout, setLayout] = useState<'list' | 'card'>('list');
  const [statusFilter, setStatusFilter] = useState<'all' | SweepTransaction['status']>('all');

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'retry' | 'cancel' }) =>
      api.post<SweepTransaction>(`/sweeps/${id}/${action}`, {}),
    onSuccess: () => { setDetail(null); qc.invalidateQueries({ queryKey: ['monitor'] }); },
  });

  // Hooks stay unconditional: derive the (possibly empty) rows and page them
  // BEFORE any conditional return, so loading→loaded transitions keep the same
  // hook count (rules of hooks — same bug class the Reconciliation page had).
  const timelineRows = (sweeps ?? []).filter(m => statusFilter === 'all' || m.transaction.status === statusFilter);
  const { page, pageCount, pageRows, setPage, total } = usePagedRows(timelineRows, [statusFilter, timelineRows.length]);

  if (isLoading) return <Spinner />;

  const weekAgo = Date.now() - 7 * 86400_000;
  const weekSweeps = (sweeps ?? []).filter(m => new Date(m.transaction.sweptOutAt).getTime() >= weekAgo);
  const weekStats = {
    total: weekSweeps.reduce((a, m) => a + m.transaction.amount, 0),
    interest: weekSweeps.reduce((a, m) => a + m.transaction.interestAmount, 0),
    count: weekSweeps.filter(m => m.transaction.status === 'pending' || m.transaction.status === 'swept_out').length,
  };

  const  byStatus = (s: SweepTransaction['status']) => sweeps?.filter(x => x.transaction.status === s) ?? [];

  // Board lanes come from the shared lifecycle table instead of a hand-kept
  // list: every non-legacy state that actually has rows, plus the live
  // "in flight" lane. (The old hardcoded "Pending" lane could never fill —
  // nothing in the API creates a pending sweep.)
  const boardStates = sweepLifecycle.stateList
    .filter(s => !sweepLifecycle.states[s].legacy && (s === 'swept_out' || byStatus(s).length > 0));

  const timelineStatuses: (SweepTransaction['status'])[] = [...sweepLifecycle.stateList];
  // Filter + layout switches are rendered in the header; display truncates to
  // 20 rows per page (paged above — unconditional).

  return (
    <div>
      <PageHeader title="Real-Time Monitor" subtitle="Live sweep execution — refreshing every 15 seconds." />

      {/* Status board */}
      <div className="grid gap-4 md:grid-cols-4">
        {boardStates.map(key => (
          <div key={key} className="card min-h-36 p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold">
              <span className={`h-2 w-2 rounded-full ${DOT_TONE[lifecycleMeta('sweep', key).tone]}`} />
              {lifecycleMeta('sweep', key).label}
              <span className="ml-auto text-xs text-muted">{byStatus(key).length}</span>
            </div>
            <div className="space-y-2">
              {byStatus(key).slice(0, 3).map(m => (
                <button key={m.transaction.id} onClick={() => setDetail(m)}
                  className="w-full rounded-[10px] border border-transparent bg-raised p-3 text-left transition hover:border-accent/40">
                  <div className="flex items-center justify-between text-sm font-semibold tabular-nums">
                    {fmtMoney(m.transaction.amount)}
                    {m.etaSeconds != null && <span className="text-[11px] font-normal text-muted">~{m.etaSeconds}s left</span>}
                  </div>
                  <div className="mt-0.5 text-xs text-muted">
                    {portfolios?.find(p => p.id === m.transaction.portfolioId)?.name}
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
                    <div className="h-full rounded-full bg-accent transition-all duration-700"
                      style={{ width: `${(m.stages.filter(s => s.state === 'done').length / m.stages.length) * 100}%` }} />
                  </div>
                </button>
              ))}
              {byStatus(key).length === 0 && <div className="py-4 text-center text-xs text-muted">Empty</div>}
            </div>
          </div>
        ))}
      </div>

      {/* Market context — SOFR/CORRA drift + ON RRP alongside execution data */}
      {repoMarkets && (() => {
        const sofr = repoMarkets.rates.find(r => r.key === 'sofr');
        const corra = repoMarkets.rates.find(r => r.key === 'corra');
        const dvp = repoMarkets.rates.find(r => r.key === 'dvp_on');
        const triParty = repoMarkets.rates.find(r => r.key === 'tp_on');
        const lastOp = repoMarkets.operations[0];
        return (
          <Reveal variant="scale-in" className="mt-6">
            <GlassChartCard
              title="Overnight repo rates"
              subtitle="Real-time repo rates alongside sweep execution"
              badge={repoMarkets.stale ? <Badge tone="gold">Stale</Badge> : <Badge tone="green">Live</Badge>}
            >
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {sofr && (
                  <div className="rounded-[10px] bg-raised px-4 py-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted">SOFR</div>
                    <div className="font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums text-accent">{sofr.rate.toFixed(2)}%</div>
                    <div className="text-[11px] text-muted">as of {sofr.asOf}</div>
                  </div>
                )}
                {corra && (
                  <div className="rounded-[10px] bg-raised px-4 py-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted">CORRA</div>
                    <div className="font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums text-accent">{corra.rate.toFixed(4)}%</div>
                    <div className="text-[11px] text-muted">as of {corra.asOf}</div>
                  </div>
                )}
                {dvp && triParty && (
                  <div className="rounded-[10px] bg-raised px-4 py-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted">Tri-party vs DVP</div>
                    <div className="font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums text-accent">{triParty.rate.toFixed(2)}% / {dvp.rate.toFixed(2)}%</div>
                    <div className="text-[11px] text-muted">spread {(Math.round((triParty.rate - dvp.rate) * 100))} bps</div>
                  </div>
                )}
                {lastOp && (
                  <div className="rounded-[10px] bg-raised px-4 py-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted">ON RRP Award</div>
                    <div className="font-heading text-[22px] font-bold tracking-[-0.01em] tabular-nums text-accent">{lastOp.awardRatePct != null ? `${lastOp.awardRatePct.toFixed(2)}%` : '—'}</div>
                    <div className="text-[11px] text-muted">accepted {fmtMoneyShort(lastOp.totalAmtAccepted * 1e9)}</div>
                  </div>
                )}
              </div>
              {repoMarkets.marketContext.corraSofrSpreadBps != null && (
                <div className="mt-3 rounded-[10px] border border-accent/25 bg-accent/5 px-4 py-2.5 text-xs leading-relaxed">
                  <span className="font-semibold text-accent">CORRA−SOFR basis:</span>{' '}
                  {repoMarkets.marketContext.corraSofrSpreadBps > 0 ? '+' : ''}{repoMarkets.marketContext.corraSofrSpreadBps} bps
                  {repoMarkets.marketContext.corraSofrSpreadBps < -100 && (
                    <span className="ml-2 inline-flex items-center gap-1 text-warn"><TriangleAlert className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />Spread narrows — consider shifting CAD allocations toward USD overnight pool</span>
                  )}
                </div>
              )}
            </GlassChartCard>
          </Reveal>
        );
      })()}

      {(repoPositions ?? []).some(p => p.openTrades > 0) && (
        <Reveal variant="scale-in" className="mt-4">
          <div className="rounded-[10px] border border-border bg-surface p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-muted">Repo book (institutional venues)</span>
              <span className="text-[11px] text-muted">deployed repo principal vs market context</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {repoPositions?.filter(p => p.openTrades > 0 || p.repoOutstanding > 0).map(p => (
                <div key={p.providerConnectionId} className="rounded-[10px] bg-raised px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                    {p.providerId === 'simulated' ? 'Paper desk' : p.providerId.toUpperCase()}
                    <span className="ml-1.5 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">{p.mode}</span>
                  </div>
                  <div className="mt-1 font-heading text-lg font-bold tabular-nums">{fmtMoney(p.repoOutstanding, p.currency)}</div>
                  <div className="text-[11px] text-muted">
                    {p.openTrades} open · accruing {fmtMoney(p.accruedInterest, p.currency, 2)}
                    {p.nextMaturityAt && <> · next {new Date(p.nextMaturityAt).toLocaleDateString()}</>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Reveal>
      )}

      {/* 7-day KPIs */}
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        {[
          { label: 'Swept (7d)', value: weekStats.total, money: true },
          { label: 'Interest earned (7d)', value: weekStats.interest, money: true },
          { label: 'Active flows', value: weekStats.count, money: false },
        ].map((k, i) => (
          <Reveal key={k.label} variant="scale-in" delay={i * 100} className="card flex min-h-[92px] flex-col px-[18px] py-[14px]">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted">{k.label}</div>
            <div className="mt-1.5 text-[22px] font-bold tracking-[-0.01em] tabular-nums text-brandink">
              <CountUp value={k.value} format={n => (k.money ? fmtMoney(n, 'USD', 2) : Math.round(n).toString())} />
            </div>
          </Reveal>
        ))}
      </div>

      {/* Fund flow visualization — reference-replica Sankey with live KPI strip */}
      {fundFlow && (
        <Reveal delay={100} className="mt-6">
          <FundFlowKpis kpis={fundFlow.kpis} />
        </Reveal>
      )}
      <Reveal delay={150} className="mt-6">
        <GlassChartCard
          title="Fund flow — 7 days"
          subtitle="Accounts → portfolios · last 7 days"
          badge={<span className="badge bg-accent/10 text-accent">Live</span>}
        >
          {fundFlow && fundFlow.flows.length > 0 ? (
            <SankeyFlowDiagram
              flows={fundFlow.flows}
              targetAccounts={fundFlow.targetAccounts}
              totalFlows={fundFlow.totalFlows}
              totalVolume={fundFlow.totalVolume}
              embedded
            />
          ) : (
            <FundFlow sweeps={sweeps ?? []} accounts={accounts} portfolios={portfolios} />
          )}
        </GlassChartCard>
      </Reveal>

      {/* Transaction timeline — list/card switch (default list), status filter pills, 20-per-page pagination */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <span className="font-bold">Transaction timeline</span>
          <div className="flex flex-wrap items-center gap-3">
            <FilterPills
              label="Status filter"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { key: 'all' as const, label: 'All', count: sweeps?.length ?? 0 },
                ...timelineStatuses.map(k => ({ key: k, label: lifecycleMeta('sweep', k).label, count: byStatus(k).length })),
              ]}
            />
            <div className="flex rounded-lg border border-border p-0.5" role="group" aria-label="Layout">
              <button
                aria-pressed={layout === 'list'}
                onClick={() => setLayout('list')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${layout === 'list' ? 'bg-accent text-surface' : 'text-muted hover:text-foreground'}`}>
                List
              </button>
              <button
                aria-pressed={layout === 'card'}
                onClick={() => setLayout('card')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${layout === 'card' ? 'bg-accent text-surface' : 'text-muted hover:text-foreground'}`}>
                Card
              </button>
            </div>
          </div>
        </div>
        {layout === 'list' ? (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>ID</Th><Th>Amount</Th><Th>Portfolio</Th><Th>Status</Th><Th>Swept out</Th><Th>Progress</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pageRows.map(m => (
                <tr key={m.transaction.id} className="cursor-pointer hover:bg-raised/50" onClick={() => setDetail(m)}>
                  <Td className="tabular-nums text-xs">{m.transaction.id}</Td>
                  <Td className="font-semibold">{fmtMoney(m.transaction.amount)}</Td>
                  <Td className="text-muted">{portfolios?.find(p => p.id === m.transaction.portfolioId)?.name ?? '—'}</Td>
                  <Td><StateBadge lifecycle="sweep" state={m.transaction.status} /></Td>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(m.transaction.sweptOutAt)}</Td>
                  <Td>
                    <div className="flex gap-1">
                      {m.stages.map((s, i) => (
                        <span key={i} className={`h-1.5 w-5 rounded-full ${s.state === 'done' ? 'bg-accent' : s.state === 'active' ? 'animate-pulse bg-infobg' : 'bg-border'}`} />
                      ))}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {pageRows.length === 0 && (
            <div className="py-10 text-center text-sm text-muted">No transactions match this filter.</div>
          )}
        </div>
        ) : (
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
          {pageRows.map(m => (
            <button key={m.transaction.id} onClick={() => setDetail(m)}
              className="rounded-[10px] border border-transparent bg-raised p-4 text-left transition hover:border-accent/40">
              <div className="flex items-start justify-between gap-2">
                <span className="font-heading text-lg font-bold tabular-nums">{fmtMoney(m.transaction.amount)}</span>
                <StateBadge lifecycle="sweep" state={m.transaction.status} />
              </div>
              <div className="mt-1 truncate text-xs text-muted">
                {portfolios?.find(p => p.id === m.transaction.portfolioId)?.name ?? '—'}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
                <div className="h-full rounded-full bg-accent transition-all duration-700"
                  style={{ width: `${(m.stages.filter(s => s.state === 'done').length / m.stages.length) * 100}%` }} />
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
                <span className="tabular-nums">{m.transaction.id.slice(0, 12)}…</span>
                <span>{fmtDate(m.transaction.sweptOutAt)}</span>
              </div>
            </button>
          ))}
          {pageRows.length === 0 && (
            <div className="col-span-full py-10 text-center text-sm text-muted">No transactions match this filter.</div>
          )}
        </div>
        )}
        <TablePager page={page} pageCount={pageCount} total={total} setPage={setPage} label="transactions" />
      </div>

      {/* Detail modal */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Transaction detail">
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Transaction ID', detail.transaction.id],
                ['Amount', fmtMoney(detail.transaction.amount)],
                ['Interest', fmtMoney(detail.transaction.interestAmount, 'USD', 2)],
                ['Source', accounts?.find(a => a.id === detail.transaction.accountId)
                  ? `${accounts.find(a => a.id === detail.transaction.accountId)!.institutionName} ••${accounts.find(a => a.id === detail.transaction.accountId)!.mask}` : '—'],
                ['Destination', portfolios?.find(p => p.id === detail.transaction.portfolioId)?.name ?? '—'],
                ['Initiated', fmtDate(detail.transaction.sweptOutAt)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                  <div className="text-xs text-muted">{k}</div>
                  <div className="font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <div>
              <div className="mb-2 font-bold">Processing stages</div>
              <div className="space-y-2">
                {detail.stages.map((s, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-[10px] bg-raised px-3 py-2">
                    <span className={`inline-flex items-center gap-1 ${s.state === 'done' ? 'text-accent' : s.state === 'active' ? 'text-info' : 'text-muted'}`}>
                      {s.state === 'done'
                        ? <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
                        : s.state === 'active'
                          ? <Hourglass className="h-4 w-4 animate-pulse" strokeWidth={2} aria-hidden="true" />
                          : <Circle className="h-4 w-4" strokeWidth={2} aria-hidden="true" />}
                    </span>
                    <span className={s.state === 'pending' ? 'text-muted' : 'font-medium'}>{s.name}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="tabular-nums text-xs text-muted">audit hash {detail.transaction.hash.slice(0, 20)}…</div>
            <div className="flex justify-end gap-2">
              {sweepLifecycle.can(detail.transaction.status, 'retry') && (
                <button className="btn-ghost" disabled={act.isPending}
                  onClick={() => act.mutate({ id: detail.transaction.id, action: 'retry' })}>Retry sweep</button>
              )}
              {sweepLifecycle.can(detail.transaction.status, 'cancel') && (
                <button className="btn-ghost !text-bad" disabled={act.isPending}
                  onClick={() => act.mutate({ id: detail.transaction.id, action: 'cancel' })}>Cancel sweep</button>
              )}
              <button className="btn-primary" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
