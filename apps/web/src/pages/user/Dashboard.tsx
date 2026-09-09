import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Alert, BankAccount, DashboardSummary, Portfolio, RepoMarketSnapshot, SweepTransaction, TodayFundFlow } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, Td, Th, fmtDate, fmtMoney } from '../../components/ui';
import { EfficiencyGauge, GlassChartCard, GoalBar, Sparkline, TrendArea } from '../../components/charts';
import { SankeyFlowDiagram } from '../../components/fundflow';
import CountUp from '../../components/CountUp';
import Reveal from '../../components/Reveal';

const STATUS_TONE = { pending: 'gray', swept_out: 'gold', returned: 'blue', earned: 'green', failed: 'red' } as const;
const SEV_STYLE = {
  red: 'border-l-red-500',
  yellow: 'border-l-yellow-500',
  blue: 'border-l-blue-500',
  green: 'border-l-accent',
} as const;

export default function Dashboard() {
  const qc = useQueryClient();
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

  if (isLoading) return <Spinner />;
  if (!summary) return null;

  const openSweepModal = () => {
    setSweepForm({ accountId: accounts?.[0]?.id ?? '', portfolioId: portfolios?.[0]?.id ?? '', amount: 100_000 });
    setSweepError('');
    setSweepModal(true);
  };

  // ---- decision-support derived metrics (idle cash is USD-normalized server-side) ----
  const idleCash = summary.idleCashUsd;
  const totalBalance = summary.totalBalanceUsd;
  const sweepUtilization = totalBalance > 0 ? summary.totalSwept / totalBalance : 0;
  const annualizedYield = summary.totalSwept > 0 ? (summary.interestMtd * 12) / summary.totalSwept : 0;
  const yieldGoal = 0.05; // 5% blended APY target
  const bestPortfolio = portfolios?.filter(p => p.status === 'open').sort((a, b) => b.targetApy - a.targetApy)[0];

  const earningsSpark = (summary.earningsSeries ?? []).slice(-14).map(d => ({ v: d.earnings }));

  return (
    <div>
      <PageHeader title="Dashboard" subtitle="Complete visibility of your sweeps and portfolio performance." />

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
                  <div key={r.key} className="flex items-center justify-between rounded-xl bg-raised px-4 py-3">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted">{r.label}</div>
                      <div className="font-heading text-2xl font-extrabold text-accent">{r.rate.toFixed(2)}%</div>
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
              <div className="rounded-xl border border-accent/25 bg-accent/5 p-3 text-xs leading-relaxed">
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
              {[
                idleCash > 10_000
                  ? { icon: '◆', text: `${fmtMoney(idleCash)} sitting idle across ${accounts?.length ?? 0} accounts — raise thresholds or add a rule.` }
                  : { icon: '✓', text: 'Balances fully deployed — nearly all cash is earning overnight.' },
                bestPortfolio
                  ? { icon: '↗', text: `${bestPortfolio.name} leads open portfolios at ${(bestPortfolio.targetApy * 100).toFixed(1)}% target APY.` }
                  : { icon: '❖', text: 'No open portfolios — ask your liquidity manager to open capacity.' },
                { icon: '⏱', text: summary.nextSweepAt ? `Next sweep ${fmtDate(summary.nextSweepAt)}; funds back by 06:00.` : 'No sweep scheduled — create a rule to start earning tonight.' },
              ].map((it, i) => (
                <div key={i} className="flex items-start gap-2.5 rounded-xl bg-raised/70 px-3 py-2.5 text-xs leading-relaxed text-muted transition hover:text-text">
                  <span className="mt-0.5 text-accent">{it.icon}</span>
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
        <div className="card p-6">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Today's Fund Flow</h2>
              <p className="text-sm text-muted">Accounts → portfolios · last 24 hours</p>
            </div>
            <Badge tone="green">Live</Badge>
          </div>
          {fundFlow && fundFlow.flows.length > 0 ? (
            <SankeyFlowDiagram
              flows={fundFlow.flows}
              targetAccounts={fundFlow.targetAccounts}
              totalFlows={fundFlow.totalFlows}
              totalVolume={fundFlow.totalVolume}
              embedded
            />
          ) : (
            <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted">
              No fund movements today yet — sweeps return with interest by 06:00.
            </div>
          )}
        </div>
      </div>

      {/* Account balances */}
      <div className="card mt-6 p-5">
        <h2 className="mb-3 font-bold">Account Balances</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {accounts?.map(a => (
            <div key={a.id} className="flex items-center justify-between rounded-xl bg-raised px-4 py-3">
              <div>
                <div className="text-sm font-semibold">{a.institutionName}</div>
                <div className="text-xs text-muted">{a.accountName} ••{a.mask}</div>
              </div>
              <div className="text-right">
                <div className="font-bold">{fmtMoney(a.balance, a.currency)}</div>
                <div className={`text-xs ${a.health === 'healthy' ? 'text-accent' : a.health === 'attention' ? 'text-yellow-500' : 'text-red-500'}`}>● {a.health}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Quick actions */}
      <div className="card mt-6 p-5">
        <h2 className="mb-3 font-bold">Quick Actions</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: 'Initiate Manual Sweep', desc: 'Sweep funds now', icon: '⇄', onClick: openSweepModal, primary: true },
            { label: 'Modify Sweep Rules', desc: 'Adjust thresholds & schedules', icon: '⚙', to: '/app/rules' },
            { label: 'Generate Report', desc: 'Export performance summary', icon: '▤', onClick: () => setReportModal(true) },
            { label: 'Contact Support', desc: 'We reply within 1 hour', icon: '☏', onClick: () => { setSupportSent(false); setSupportModal(true); } },
          ].map(a => a.to ? (
            <Link key={a.label} to={a.to} className="group rounded-xl border border-border p-4 transition hover:border-accent/50">
              <div className="text-xl text-accent">{a.icon}</div>
              <div className="mt-2 text-sm font-semibold group-hover:text-accent">{a.label}</div>
              <div className="text-xs text-muted">{a.desc}</div>
            </Link>
          ) : (
            <button key={a.label} onClick={a.onClick} className={`group rounded-xl border p-4 text-left transition hover:border-accent/50 ${a.primary ? 'border-accent/30 bg-accent/5' : 'border-border'}`}>
              <div className="text-xl text-accent">{a.icon}</div>
              <div className="mt-2 text-sm font-semibold group-hover:text-accent">{a.label}</div>
              <div className="text-xs text-muted">{a.desc}</div>
            </button>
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

      {/* Recent activity — last 10 transactions */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">Recent Activity</span>
          <Link to="/app/rules" className="text-xs font-semibold text-accent hover:underline">View all →</Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Type</Th><Th>Amount</Th><Th>Portfolio</Th><Th>Status</Th><Th>Timestamp</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(sweeps ?? []).slice(0, 10).map(s => {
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
                    <Td><Badge tone={STATUS_TONE[s.status]}>{s.status.replace('_', ' ')}</Badge></Td>
                    <Td className="whitespace-nowrap text-muted">{fmtDate(s.sweptOutAt)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Manual sweep modal */}
      <Modal open={sweepModal} onClose={() => setSweepModal(false)} title="Initiate Manual Sweep">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); manualSweep.mutate(); }} className="space-y-4">
          <div>
            <label className="label">Source account</label>
            <select className="input" value={sweepForm.accountId} onChange={e => setSweepForm({ ...sweepForm, accountId: e.target.value })}>
              {accounts?.map(a => <option key={a.id} value={a.id}>{a.institutionName} ••{a.mask} — {fmtMoney(a.balance, a.currency)}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Destination portfolio</label>
            <select className="input" value={sweepForm.portfolioId} onChange={e => setSweepForm({ ...sweepForm, portfolioId: e.target.value })}>
              {portfolios?.filter(p => p.status === 'open').map(p => (
                <option key={p.id} value={p.id}>{p.name} — {(p.targetApy * 100).toFixed(1)}% APY</option>
              ))}
            </select>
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
              <li key={k} className="flex justify-between rounded-xl bg-raised px-3 py-2">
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
              ⬇ Download report
            </button>
          </div>
        </div>
      </Modal>

      {/* Support modal */}
      <Modal open={supportModal} onClose={() => setSupportModal(false)} title="Contact Support">
        {supportSent ? (
          <div className="py-4 text-center">
            <div className="text-3xl text-accent">✓</div>
            <p className="mt-2 font-semibold">Message sent</p>
            <p className="text-sm text-muted">Our team replies within 1 hour during business hours.</p>
          </div>
        ) : (
          <form onSubmit={e => { e.preventDefault(); sendSupport.mutate(); }} className="space-y-4">
            <div>
              <label className="label">Topic</label>
              <select className="input" value={supportForm.topic} onChange={e => setSupportForm({ ...supportForm, topic: e.target.value })}>
                <option>Sweep issue</option><option>Bank connection</option><option>Billing</option><option>Other</option>
              </select>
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
