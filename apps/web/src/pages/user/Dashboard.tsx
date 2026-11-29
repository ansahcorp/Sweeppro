import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Alert, BankAccount, DashboardSummary, GoalProgress, Portfolio, RepoMarketSnapshot, SweepTransaction, TodayFundFlow, UpcomingRolloversResponse, Wallet } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Hero, Modal, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { useAuth } from '../../auth';
import { StateBadge } from '../../components/StateBadge';
import { EfficiencyGauge, GlassChartCard, GoalBar, Sparkline, TrendArea } from '../../components/charts';
import { SankeyFlowDiagram } from '../../components/fundflow';
import CountUp from '../../components/CountUp';
import Reveal from '../../components/Reveal';
import { useRealtime } from '../../hooks/useRealtime';
import { ArrowLeftRight, ArrowRight, ArrowUpRight, Check, Circle, Diamond, Download, List, Phone, RefreshCw, Settings, Shapes, Timer, type LucideIcon } from 'lucide-react';

// Status label/tone come from the shared lifecycle registry (StateBadge).
const SEV_STYLE = {
  red: 'border-l-red-500',
  yellow: 'border-l-yellow-500',
  blue: 'border-l-blue-500',
  green: 'border-l-accent',
} as const;

export default function Dashboard() {
  const qc = useQueryClient();
  const { user } = useAuth();
  // Real-time engine feed: SSE stream pushes a fresh balance snapshot on every
  // money-moving event (sweep, wallet op, interest credit) and flips the live
  // badge. Domain events also invalidate queries so charts re-render instantly.
  const realtime = useRealtime((e) => {
    if (e.event === 'sweep.completed') qc.invalidateQueries({ queryKey: ['dashboard'] });
    if (e.event === 'wallet.update') qc.invalidateQueries({ queryKey: ['wallets'] });
  });
  // Consolidated endpoint: dashboard summary + accounts + portfolios + recent sweeps + alerts
  // All from the same in-memory store — one round-trip instead of five.
  const { data: dash, isLoading } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get<DashboardSummary & {
      accounts: BankAccount[];
      portfolios: Portfolio[];
      recentSweeps: SweepTransaction[];
      alerts: Alert[];
    }>('/dashboard'),
  });
  const summary = dash;
  const accounts = dash?.accounts;
  const portfolios = dash?.portfolios;
  const sweeps = dash?.recentSweeps;
  const alerts = dash?.alerts;
  const { data: repoMarkets } = useQuery({
    queryKey: ['repo-market'],
    queryFn: () => api.get<RepoMarketSnapshot>('/market/repo'),
    staleTime: 15 * 60_000,
    refetchInterval: 15 * 60_000,
  });
  // Upcoming auto-rollover events — open repo trades with the policy on.
  const { data: rollovers } = useQuery({
    queryKey: ['repo-rollovers-upcoming'],
    queryFn: () => api.get<UpcomingRolloversResponse>('/repo/rollovers/upcoming'),
    staleTime: 60_000,
  });

  // quick action modals
  const [sweepModal, setSweepModal] = useState(false);
  const [reportModal, setReportModal] = useState(false);
  const [supportModal, setSupportModal] = useState(false);
  const [sweepForm, setSweepForm] = useState({ accountId: '', portfolioId: '', amount: 100_000 });
  const [sweepError, setSweepError] = useState('');
  const [supportForm, setSupportForm] = useState({ topic: 'Sweep issue', message: '' });
  const [supportSent, setSupportSent] = useState(false);

  const sendSupport = useMutation({
    mutationFn: () => api.post<{ id: string }>('/support', supportForm),
    onSuccess: () => { setSupportSent(true); setSupportForm({ topic: 'Sweep issue', message: '' }); },
  });

  const manualSweep = useMutation({
    mutationFn: () => api.post<SweepTransaction>('/sweeps/manual', sweepForm),
    onSuccess: () => {
      setSweepModal(false); setSweepError('');
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e: Error) => setSweepError(e.message),
  });

  // Today's Fund Flow — served by the live endpoint (same data as the
  // /app/fund-flow page: FX-normalized, busiest-day fallback so the chart is
  // never empty, bank→portfolio ribbons). One source of truth, no client math.
  const { data: fundFlow } = useQuery({
    queryKey: ['fund-flow-today'],
    queryFn: () => api.get<TodayFundFlow>('/fund-flow/today'),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const sweepRows = usePagedRows(sweeps ?? [], [sweeps]);

  if (isLoading) return <Spinner />;
  if (!summary) return null;

  const openSweepModal = () => {
    setSweepForm({ accountId: accounts?.[0]?.id ?? '', portfolioId: portfolios?.[0]?.id ?? '', amount: 100_000 });
    setSweepError('');
    setSweepModal(true);
  };

  // ---- decision-support derived metrics (idle cash is USD-normalized server-side) ----
  const idleCash = summary.idleCashUsd;
  // Live SSE snapshot corrects the polled summary in real time (the polled
  // value wins until the stream connects, then the fresher one does).
  const totalBalance = realtime.data?.totalBalance ?? summary.totalBalanceUsd;
  const sweepUtilization = totalBalance > 0 ? summary.totalSwept / totalBalance : 0;
  const annualizedYield = summary.totalSwept > 0 ? (summary.interestMtd * 12) / summary.totalSwept : 0;
  const yieldGoal = 0.05; // 5% blended APY target
  const bestPortfolio = portfolios?.filter(p => p.status === 'open').sort((a, b) => b.targetApy - a.targetApy)[0];

  const earningsSpark = (summary.earningsSeries ?? []).slice(-14).map(d => ({ v: d.earnings }));

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Complete visibility of your sweeps and portfolio performance."
        action={realtime.connected
          ? <Badge tone="green"><span className="inline-flex items-center gap-1"><Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" />Live — streaming</span></Badge>
          : <Badge tone="gold"><span className="inline-flex items-center gap-1"><Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" />Reconnecting…</span></Badge>}
      />

      <Hero
        title={`${new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening'}${user?.name ? `, ${user.name.split(' ')[0]}` : ''}`}
        subtitle={`${user?.organization ?? 'Your workspace'} · ${accounts?.length ?? 0} bank connections · ${portfolios?.length ?? 0} active portfolios${summary.nextSweepAt ? ` · next sweep ${fmtDate(summary.nextSweepAt)}` : ''}`}
        stats={[
          { label: 'Total swept', value: fmtMoney(summary.totalSwept) },
          { label: 'Interest MTD', value: fmtMoney(summary.interestMtd) },
          { label: 'Active rules', value: String(summary.activeRules) },
          { label: 'Idle cash', value: fmtMoney(idleCash) },
        ]}
      />

      {/* Quick actions — first thing on the dashboard */}
      <div className="card p-5">
        <h2 className="mb-3 font-bold">Quick Actions</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {([
            { label: 'Initiate Manual Sweep', desc: 'Sweep funds now', icon: ArrowLeftRight, onClick: openSweepModal, primary: true },
            { label: 'Modify Sweep Rules', desc: 'Adjust thresholds & schedules', icon: Settings, to: '/app/rules' },
            { label: 'Generate Report', desc: 'Export performance summary', icon: List, onClick: () => setReportModal(true) },
            { label: 'Contact Support', desc: 'We reply within 1 hour', icon: Phone, onClick: () => { setSupportSent(false); setSupportModal(true); } },
          ] as { label: string; desc: string; icon: LucideIcon; onClick?: () => void; to?: string; primary?: boolean }[]).map(a => a.to ? (
            <Link key={a.label} to={a.to} className="group rounded-[10px] border border-border p-4 transition hover:border-accent/50">
              <div className="text-accent"><a.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></div>
              <div className="mt-2 text-sm font-semibold group-hover:text-accent">{a.label}</div>
              <div className="text-xs text-muted">{a.desc}</div>
            </Link>
          ) : (
            <button key={a.label} onClick={a.onClick} className={`group rounded-[10px] border p-4 text-left transition hover:border-accent/50 ${a.primary ? 'border-accent/30 bg-accent/5' : 'border-border'}`}>
              <div className="text-accent"><a.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></div>
              <div className="mt-2 text-sm font-semibold group-hover:text-accent">{a.label}</div>
              <div className="text-xs text-muted">{a.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Market rates ticker — real-time SOFR/CORRA with sparklines */}
      {repoMarkets && (() => {
        const sofr = repoMarkets.rates.find(r => r.key === 'sofr');
        const corra = repoMarkets.rates.find(r => r.key === 'corra');
        const dvp = repoMarkets.rates.find(r => r.key === 'dvp_on');
        const picks = [sofr, corra, dvp].filter(Boolean) as NonNullable<typeof sofr>[];
        if (picks.length === 0) return null;
        return (
          <Reveal variant="scale-in" className="mb-4">
            <GlassChartCard
              title="Overnight Funding Markets"
              subtitle="Live repo rates · updated every 15 min"
              badge={repoMarkets.stale ? <Badge tone="gold">Stale</Badge> : <Badge tone="green">Live</Badge>}
            >
              <div className="grid gap-3 sm:grid-cols-3">
                {picks.map(r => (
                  <div key={r.key} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-3">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted">{r.label}</div>
                      <div className="font-heading text-2xl font-extrabold tabular-nums text-accent">{r.rate.toFixed(2)}%</div>
                      <div className="text-[11px] text-muted">as of {r.asOf} · {r.source}</div>
                    </div>
                    <div className="w-20">
                      <Sparkline data={r.history.map(h => ({ v: h.value }))} height={32} />
                    </div>
                  </div>
                ))}
              </div>
            </GlassChartCard>
          </Reveal>
        );
      })()}

      {/* Metric cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Reveal variant="scale-in">
          <StatCard label="Total Funds Swept" value={fmtMoney(summary.totalSwept)} sub="Current cycle" icon="⇄" spark={<Sparkline data={earningsSpark} />} />
        </Reveal>
        <Reveal variant="scale-in" delay={100}>
          <StatCard label="Interest Earned (MTD)" value={fmtMoney(summary.interestMtd)} sub={`YTD ${fmtMoney(summary.ytdEarnings)}`} icon="✦" />
        </Reveal>
        <Reveal variant="scale-in" delay={200}>
          <StatCard label="Active Portfolios" value={String(summary.activePortfolios)} sub={`${summary.activeRules} active rules`} icon="❖" />
        </Reveal>
        <Reveal variant="scale-in" delay={300}>
          <StatCard
            label="Next Sweep Scheduled"
            value={summary.nextSweepAt ? fmtDate(summary.nextSweepAt) : '—'}
            sub={summary.nextSweepAt ? 'Funds return by 06:00' : 'No active rules'}
            icon="⏱"
          />
        </Reveal>
      </div>

      {/* Upcoming auto-rollover events — chain continues at maturity with no action needed */}
      {rollovers && rollovers.upcoming.length > 0 && (
        <Reveal delay={100} className="mt-6">
          <GlassChartCard
            title="Upcoming auto-rollovers"
            subtitle="Trades that re-deploy principal + interest automatically at maturity — no action needed"
            badge={<Badge tone="green">{rollovers.upcoming.length} queued</Badge>}
          >
            <div className="space-y-2.5">
              {rollovers.upcoming.slice(0, 4).map(r => (
                <div key={r.tradeId} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-raised px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <RefreshCw className="h-4 w-4 text-accent" strokeWidth={2} aria-hidden="true" />
                    <div>
                      <div className="text-sm font-semibold">
                        {fmtMoney(r.rolledAmount, r.currency)}
                        <span className="ml-1.5 text-xs font-normal text-muted">rolls into a fresh {r.ratePct >= 0 ? `${r.ratePct}%` : ''} trade</span>
                      </div>
                      <div className="text-xs text-muted">
                        {r.providerId.toUpperCase()} · trade …{r.tradeId.slice(-6)}
                        {r.rolloverCount > 0 && <span className="ml-1 font-semibold text-accent">#{r.rolloverCount + 1}</span>}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-semibold">
                      {r.daysUntil === 0 ? 'Today' : r.daysUntil === 1 ? 'Tomorrow' : `in ${r.daysUntil} days`}
                    </div>
                    <div className="text-xs text-muted">matures {r.maturityDate}</div>
                  </div>
                </div>
              ))}
              <div className="pt-1 text-right text-xs text-muted">
                Next roll {rollovers.totals.nextMaturityDate ? fmtDate(rollovers.totals.nextMaturityDate) : '—'}
                {rollovers.totals.nextMaturityAmount != null && <> · {fmtMoney(rollovers.totals.nextMaturityAmount)} redeployed</>}
                {' · '}<Link to="/app/repo" className="inline-flex items-center gap-0.5 text-accent hover:underline">manage in Repo Trading <ArrowRight className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" /></Link>
              </div>
            </div>
          </GlassChartCard>
        </Reveal>
      )}

      {/* Decision cockpit: efficiency gauge + goals + idle-cash opportunity */}
      <Reveal delay={150} className="mt-6">
        <GlassChartCard title="Sweep Decision Cockpit" subtitle="Where your cash stands right now — and what to do next">
          <div className="grid gap-6 md:grid-cols-3">
            <div>
              <EfficiencyGauge
                value={sweepUtilization}
                label="Balance utilization"
                caption={`${fmtMoney(summary.totalSwept)} of ${fmtMoney(totalBalance)} in bank balances is currently swept and earning.`}
              />
            </div>
            <div className="space-y-4">
              <GoalBar value={annualizedYield / yieldGoal} label="Annualized yield vs 5% goal" hint={`${(annualizedYield * 100).toFixed(2)}% APY`} />
              <GoalBar value={sweepUtilization} label="Idle cash deployed" hint={`${fmtMoney(idleCash)} idle`} />
              <div className="rounded-[10px] border border-accent/25 bg-accent/5 p-3 text-xs leading-relaxed">
                <span className="font-semibold text-accent">Opportunity:</span>{' '}
                deploying idle {fmtMoney(idleCash)} at 5.1% would earn roughly{' '}
                <span className="font-semibold">
                  <CountUp value={(idleCash * 0.051) / 365} format={n => fmtMoney(n)} />
                </span>{' '}
                per night ({fmtMoney((idleCash * 0.051))}/yr).
              </div>
            </div>
            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Insight highlights</div>
              {([
                idleCash > 10_000
                  ? { icon: Diamond, text: `${fmtMoney(idleCash)} sitting idle across ${accounts?.length ?? 0} accounts — raise thresholds or add a rule.` }
                  : { icon: Check, text: 'Balances fully deployed — nearly all cash is earning overnight.' },
                bestPortfolio
                  ? { icon: ArrowUpRight, text: `${bestPortfolio.name} leads open portfolios at ${(bestPortfolio.targetApy * 100).toFixed(1)}% target APY.` }
                  : { icon: Shapes, text: 'No open portfolios — ask your liquidity manager to open capacity.' },
                { icon: Timer, text: summary.nextSweepAt ? `Next sweep ${fmtDate(summary.nextSweepAt)}; funds back by 06:00.` : 'No sweep scheduled — create a rule to start earning tonight.' },
              ] as { icon: LucideIcon; text: string }[]).map((it, i) => (
                <div key={i} className="flex items-start gap-2.5 rounded-[10px] bg-raised/70 px-3 py-2.5 text-xs leading-relaxed text-muted transition hover:text-text">
                  <span className="mt-0.5 shrink-0 text-accent"><it.icon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" /></span>
                  <span>{it.text}</span>
                </div>
              ))}
            </div>
          </div>
        </GlassChartCard>
      </Reveal>

      {/* Today's fund flow — same measured Sankey as the Fund Flow page.
          No scroll-entrance Reveal here: live-data cards should paint
          immediately, and the height-adapting chart confuses the observer. */}
      <div className="mt-6">
        <GlassChartCard
          title="Today's Fund Flow"
          subtitle="Accounts → portfolios · last 24 hours"
          badge={<Badge tone="green">Live</Badge>}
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
            <div className="flex h-40 items-center justify-center rounded-[10px] border border-dashed border-border text-sm text-muted">
              No fund movements today yet — sweeps return with interest by 06:00.
            </div>
          )}
        </GlassChartCard>
      </div>

      {/* Account balances */}
      <div className="card mt-6 p-5">
        <h2 className="mb-3 font-bold">Account Balances</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {accounts?.map(a => (
            <div key={a.id} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-3">
              <div>
                <div className="text-sm font-semibold">{a.institutionName}</div>
                <div className="text-xs text-muted">{a.accountName} ••{a.mask}</div>
              </div>
              <div className="text-right">
                <div className="font-bold tabular-nums">{fmtMoney(a.balance, a.currency)}</div>
                <div className={`flex items-center gap-1 text-xs ${a.health === 'healthy' ? 'text-accent' : a.health === 'attention' ? 'text-yellow-500' : 'text-red-500'}`}><Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" />{a.health}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Alerts & notifications */}
      {alerts && alerts.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-3 font-bold">Alerts & Notifications</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {alerts.slice(0, 4).map(a => (
              <div key={a.id} className={`card border-l-4 p-4 ${SEV_STYLE[a.severity]}`}>
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold">{a.title}</div>
                  <span className="text-xs text-muted">{fmtDate(a.at)}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{a.detail}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Earnings chart */}
      <Reveal delay={100} className="mt-6">
        <GlassChartCard title="Earnings — last 30 days" badge={<Badge tone="green">Live</Badge>}>
          <TrendArea data={summary.earningsSeries ?? []} dataKey="earnings" xKey="date" height={260} />
        </GlassChartCard>
      </Reveal>

      {/* Savings goals — server-derived funding progress (P1) */}
      <GoalsCard />

      {/* Recent activity */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">Recent Activity</span>
          <Link to="/app/rules" className="inline-flex items-center gap-0.5 text-xs font-semibold text-accent hover:underline">View all <ArrowRight className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" /></Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Type</Th><Th>Amount</Th><Th>Portfolio</Th><Th>Status</Th><Th>Timestamp</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sweepRows.pageRows.map(s => {
                const account = accounts?.find(a => a.id === s.accountId);
                return (
                  <tr key={s.id}>
                    <Td>
                      <span className="font-medium">{s.status === 'swept_out' ? 'Sweep out' : 'Sweep return'}</span>
                      <span className="block text-xs text-muted">{account ? `${account.institutionName} ••${account.mask}` : ''}</span>
                    </Td>
                    <Td className="font-semibold">
                      {fmtMoney(s.amount)}
                      {s.interestAmount > 0 && <span className="block text-xs text-accent">+{fmtMoney(s.interestAmount)} interest</span>}
                    </Td>
                    <Td className="text-muted">{portfolios?.find(p => p.id === s.portfolioId)?.name ?? '—'}</Td>
                    <Td><StateBadge lifecycle="sweep" state={s.status} /></Td>
                    <Td className="whitespace-nowrap text-muted">{fmtDate(s.sweptOutAt)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <TablePager page={sweepRows.page} pageCount={sweepRows.pageCount} total={sweepRows.total} setPage={sweepRows.setPage} label="transactions" />
      </div>

      {/* Manual sweep modal */}
      <Modal open={sweepModal} onClose={() => setSweepModal(false)} title="Initiate Manual Sweep">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); manualSweep.mutate(); }} className="space-y-4">
          <div>
            <label className="label">Source account</label>
            <Combobox
              value={sweepForm.accountId}
              onChange={v => setSweepForm({ ...sweepForm, accountId: v })}
              ariaLabel="Source account"
              options={(accounts ?? []).map(a => ({
                value: a.id,
                label: a.institutionName,
                hint: `••${a.mask} — ${fmtMoney(a.balance, a.currency)}`,
                keywords: `${a.accountName} ${a.currency}`,
              }))}
            />
          </div>
          <div>
            <label className="label">Destination portfolio</label>
            <Combobox
              value={sweepForm.portfolioId}
              onChange={v => setSweepForm({ ...sweepForm, portfolioId: v })}
              ariaLabel="Destination portfolio"
              options={(portfolios ?? []).filter(p => p.status === 'open').map(p => ({
                value: p.id,
                label: p.name,
                hint: `${(p.targetApy * 100).toFixed(1)}% APY`,
                keywords: `${p.riskLevel} ${p.type}`,
              }))}
            />
          </div>
          <div>
            <label className="label">Amount (USD)</label>
            <input className="input" type="number" min={5000} step={5000} value={sweepForm.amount}
              onChange={e => setSweepForm({ ...sweepForm, amount: Number(e.target.value) })} required />
            <div className="mt-1 text-xs text-muted">Minimum $5,000 · funds return with interest by 06:00</div>
          </div>
          {sweepError && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{sweepError}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setSweepModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={manualSweep.isPending}>
              {manualSweep.isPending ? 'Sweeping…' : 'Confirm sweep'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Report modal */}
      <Modal open={reportModal} onClose={() => setReportModal(false)} title="Performance Report">
        <div className="space-y-4 text-sm">
          <p className="text-muted">Generate a summary of your sweep performance. The report covers:</p>
          <ul className="space-y-2">
            {[
              ['Total swept (current cycle)', fmtMoney(summary.totalSwept)],
              ['Interest earned MTD', fmtMoney(summary.interestMtd)],
              ['Interest earned YTD', fmtMoney(summary.ytdEarnings)],
              ['Projected annual yield', fmtMoney(summary.projectedAnnualYield)],
              ['Active portfolios', String(summary.activePortfolios)],
            ].map(([k, v]) => (
              <li key={k} className="flex justify-between rounded-[10px] bg-raised px-3 py-2">
                <span className="text-muted">{k}</span><span className="font-semibold">{v}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2 pt-2">
            <button className="btn-ghost" onClick={() => setReportModal(false)}>Close</button>
            <button
              className="btn-primary"
              onClick={() => {
                const lines = [
                  'SweepPro Performance Report',
                  `Generated: ${new Date().toLocaleString()}`,
                  '',
                  `Total swept (current cycle): ${fmtMoney(summary.totalSwept)}`,
                  `Interest MTD: ${fmtMoney(summary.interestMtd)}`,
                  `Interest YTD: ${fmtMoney(summary.ytdEarnings)}`,
                  `Projected annual yield: ${fmtMoney(summary.projectedAnnualYield)}`,
                  `Active portfolios: ${summary.activePortfolios}`,
                ];
                const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = 'sweeppro-report.txt'; a.click();
                URL.revokeObjectURL(url);
              }}
            >
              <Download className="mr-1.5 inline h-4 w-4 align-[-2px]" strokeWidth={2} aria-hidden="true" />Download report
            </button>
          </div>
        </div>
      </Modal>

      {/* Support modal */}
      <Modal open={supportModal} onClose={() => setSupportModal(false)} title="Contact Support">
        {supportSent ? (
          <div className="py-4 text-center">
            <Check className="mx-auto h-8 w-8 text-accent" strokeWidth={2} aria-hidden="true" />
            <p className="mt-2 font-semibold">Message sent</p>
            <p className="text-sm text-muted">Our team replies within 1 hour during business hours.</p>
          </div>
        ) : (
          <form onSubmit={e => { e.preventDefault(); sendSupport.mutate(); }} className="space-y-4">
            <div>
              <label className="label">Topic</label>
              <Combobox
                value={supportForm.topic}
                onChange={v => setSupportForm({ ...supportForm, topic: v })}
                ariaLabel="Topic"
                options={['Sweep issue', 'Bank connection', 'Billing', 'Other'].map(t => ({ value: t, label: t }))}
              />
            </div>
            <div>
              <label className="label">Message</label>
              <textarea className="input min-h-28" value={supportForm.message} required
                onChange={e => setSupportForm({ ...supportForm, message: e.target.value })} placeholder="Describe the issue…" />
            </div>
            {sendSupport.isError && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{(sendSupport.error as Error).message}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setSupportModal(false)}>Cancel</button>
              <button className="btn-primary" disabled={sendSupport.isPending}>
                {sendSupport.isPending ? 'Sending…' : 'Send message'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

// ── Savings goals card (P1 roadmap) ─────────────────────────────────────────
// CRUD against /api/goals with SERVER-DERIVED progress (funded/progressPct/
// onTrack never come from the client). Fallback when the plan disables the
// feature (403 PLAN_FEATURE_DISABLED) is a quiet no-render — core dashboard
// must never break because engagement features are gated.

function GoalsCard() {
  const qc = useQueryClient();
  const { data: goals, isError } = useQuery({ queryKey: ['goals'], queryFn: () => api.get<GoalProgress[]>('/goals'), retry: false });
  const { data: wallets } = useQuery({ queryKey: ['wallets'], queryFn: () => api.get<Wallet[]>('/wallets') });
  const [modal, setModal] = useState<null | 'new'>(null);
  const [fundingWallet, setFundingWallet] = useState('');
  const create = useMutation({
    mutationFn: (b: { name: string; currency: string; targetAmount: number; targetDate?: string; accountId?: string; monthlyPlanned: number }) => api.post<GoalProgress>('/goals', b),
    onSuccess: () => { setModal(null); setFundingWallet(''); qc.invalidateQueries({ queryKey: ['goals'] }); },
  });

  const goalRows = usePagedRows(goals ?? [], [goals?.length]);

  if (isError) return null; // plan-gated — quietly absent
  const list = goals ?? [];

  return (
    <div className="card mt-6 p-5" data-testid="goals-card">
      <div className="flex items-center justify-between">
        <div>
          <span className="font-bold">Savings goals</span>
          <span className="ml-2 text-xs text-muted">progress from live balances</span>
        </div>
        <button onClick={() => setModal('new')} className="btn-ghost !py-2 text-sm">+ New goal</button>
      </div>
      {list.length === 0 ? (
        <div className="mt-4 rounded-[10px] border border-dashed border-border p-6 text-center text-sm text-muted">
          No goals yet — set a target and fund it from any wallet.
        </div>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {goalRows.pageRows.map(g => (
            <div key={g.id} className="rounded-[10px] border border-border p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{g.name}</div>
                  <div className="text-[11px] text-muted">
                    {g.targetDate ? <>target {new Date(g.targetDate).toLocaleDateString()} · </> : null}
                    {g.monthlyPlanned > 0 ? <>planned {fmtMoney(g.monthlyPlanned)}/mo</> : null}
                    {g.targetDate && g.monthsLeft !== null ? <> · {g.monthsLeft} mo left</> : ''}
                  </div>
                </div>
                <Badge tone={g.onTrack ? 'green' : 'gold'}>{g.onTrack ? 'on track' : 'behind'}</Badge>
              </div>
              <div className="mt-2"><GoalBar value={g.targetAmount ? g.funded / g.targetAmount : 0} label={`${fmtMoney(g.funded)} of ${fmtMoney(g.targetAmount)}`} hint={`${g.progressPct}%`} /></div>
            </div>
          ))}
        </div>
      )}
      <TablePager page={goalRows.page} pageCount={goalRows.pageCount} total={goalRows.total} setPage={goalRows.setPage} label="goals" />

      <Modal open={modal === 'new'} onClose={() => setModal(null)} title="New savings goal">
        <form data-testid="goal-form" onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const f = e.currentTarget as unknown as Record<string, { value: string }>;
          const name = (f.gname?.value ?? '');
          const targetAmount = Number(f.gtarget?.value ?? 0);
          const monthlyPlanned = Number(f.gmonthly?.value ?? 0);
          const targetDate = f.gdate?.value ? f.gdate.value : '';
          const accountId = fundingWallet;
          create.mutate({
            name: name.replace(/[<>]/g, ''), currency: 'USD', targetAmount: Math.abs(Number.isFinite(targetAmount) ? targetAmount : 0),
            monthlyPlanned: Math.abs(Number.isFinite(monthlyPlanned) ? monthlyPlanned : 0),
            ...(targetDate ? { targetDate } : {}), ...(accountId ? { accountId } : {}),
          });
        }} className="space-y-3">
          <div>
            <label className="label">Goal name</label>
            <input name="gname" className="input" required placeholder="e.g. Ops reserve buffer" data-testid="goal-name" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Target (USD)</label>
              <input name="gtarget" type="number" className="input" min={1} step="0.01" required data-testid="goal-target" />
            </div>
            <div>
              <label className="label">Monthly plan</label>
              <input name="gmonthly" type="number" className="input" min={0} step="0.01" defaultValue={0} data-testid="goal-monthly" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Target date</label>
              <input name="gdate" type="date" className="input" data-testid="goal-date" />
            </div>
            <div>
              <label className="label">Funding wallet</label>
              <select
                data-testid="goal-wallet"
                aria-label="Funding wallet"
                className="input"
                value={fundingWallet}
                onChange={e => setFundingWallet(e.target.value)}
              >
                <option value="">— fund later —</option>
                {(wallets ?? []).map((w: Wallet) => <option key={w.id} value={w.id}>{w.label} · {w.currency}</option>)}
              </select>
            </div>
          </div>
          {create.isError && <div className="text-xs font-medium text-red-500">{create.error instanceof Error ? create.error.message : 'Create failed'}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost !py-2 text-sm" onClick={() => { setModal(null); setFundingWallet(''); }}>Cancel</button>
            <button className="btn-primary !py-2 text-sm" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create goal'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
