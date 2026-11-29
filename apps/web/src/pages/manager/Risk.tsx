import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Hourglass } from 'lucide-react';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, TablePager, usePagedRows } from '../../components/ui';

interface RiskRow {
  portfolioId: string;
  portfolioName: string;
  maxUtilizationPct: number;
  maxSingleClientPct: number;
  maxInstrumentPct: number;
  varLimitPct: number;
  stressLossPct: number;
  currentUtilizationPct: number;
  currentSingleClientPct: number;
  utilizationBreached: boolean;
  clientBreached: boolean;
  compliance: { name: string; status: 'pass' | 'review' | 'fail'; lastChecked: string }[];
}

interface StressResponse {
  totalAum: number;
  annualIncome: number;
  scenarios: { id: string; name: string; description: string; impactAmount: number; impactPct: number; navImpactAmount?: number; navImpactPct?: number; severity: 'low' | 'medium' | 'high' }[];
}

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
const signedUsd = (n: number) => `${n >= 0 ? '+' : '−'}${usd(Math.abs(n))}`;

export default function Risk() {
  const qc = useQueryClient();
  const { data: rows, isLoading } = useQuery({ queryKey: ['manager-risk'], queryFn: () => api.get<RiskRow[]>('/manager/risk') });
  const { data: stress } = useQuery({ queryKey: ['stress'], queryFn: () => api.get<StressResponse>('/manager/stress') });

  interface RepoRiskClient { userId: string; clientName: string; risk: { totalOutstanding: number; totalAccruedInterest: number; byProvider: { providerId: string; mode: string; outstanding: number; openTrades: number; weightedRatePct: number; weightedTermDays: number; concentrationPct: number; nextMaturityAt?: string }[]; upcomingMaturities: { at: string; amount: number; providerId: string }[]; effectiveRatePct: number; marketRatePct: number; deltaBps: number; generatedAt: string } }
  const { data: repoRisk } = useQuery({ queryKey: ['manager-repo-risk'], queryFn: () => api.get<{ clients: RepoRiskClient[]; totals: { outstanding: number; accrued: number; simulatedSharePct: number } }>('/manager/repo/risk') });

  const [edit, setEdit] = useState<RiskRow | null>(null);
  const [form, setForm] = useState({ maxUtilizationPct: 90, maxSingleClientPct: 15, maxInstrumentPct: 40, varLimitPct: 1 });

  const save = useMutation({
    mutationFn: () => api.patch(`/manager/risk/${edit!.portfolioId}`, form),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['manager-risk'] }); },
  });

  const openEdit = (r: RiskRow) => {
    setEdit(r);
    setForm({ maxUtilizationPct: r.maxUtilizationPct, maxSingleClientPct: r.maxSingleClientPct, maxInstrumentPct: r.maxInstrumentPct, varLimitPct: r.varLimitPct });
  };

  const riskRows = usePagedRows(rows ?? [], [rows?.length]);
  const repoRows = usePagedRows(repoRisk?.clients ?? [], [repoRisk?.clients?.length]);

  if (isLoading || !rows) return <Spinner />;

  const breaches = rows.filter(r => r.utilizationBreached || r.clientBreached).length;
  const reviews = rows.flatMap(r => r.compliance).filter(c => c.status !== 'pass').length;

  return (
    <div>
      <PageHeader title="Risk Management" subtitle="Exposure monitoring, portfolio limits, and compliance requirements." />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Portfolios Monitored" value={String(rows.length)} icon="◈" />
        <StatCard label="Limit Breaches" value={String(breaches)} sub={breaches ? 'Immediate attention' : 'All within limits'} icon="⚠" />
        <StatCard label="Compliance Reviews" value={String(reviews)} sub="Checks pending review" icon="⛓" />
      </div>

      <div className="mt-6 space-y-4">
        {riskRows.pageRows.map(r => (
          <div key={r.portfolioId} className={`card p-5 ${(r.utilizationBreached || r.clientBreached) ? 'border-bad/40' : ''}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold">{r.portfolioName}</h3>
                  {r.utilizationBreached && <Badge tone="red">Utilization breach</Badge>}
                  {r.clientBreached && <Badge tone="red">Concentration breach</Badge>}
                </div>
                <div className="mt-2 grid gap-2 text-[13px] sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-3 rounded-[10px] bg-raised px-3 py-2">
                    <span className="text-muted">Utilization</span>
                    <span className={`whitespace-nowrap tabular-nums ${r.utilizationBreached ? 'font-bold text-bad' : 'font-semibold'}`}>
                      {r.currentUtilizationPct}% <span className="text-[11px] font-normal text-muted">/ {r.maxUtilizationPct}%</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-[10px] bg-raised px-3 py-2">
                    <span className="text-muted">Largest client</span>
                    <span className={`whitespace-nowrap tabular-nums ${r.clientBreached ? 'font-bold text-bad' : 'font-semibold'}`}>
                      {r.currentSingleClientPct}% <span className="text-[11px] font-normal text-muted">/ {r.maxSingleClientPct}%</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-[10px] bg-raised px-3 py-2">
                    <span className="text-muted">VaR limit</span>
                    <span className="whitespace-nowrap tabular-nums font-semibold">{r.varLimitPct}%</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-[10px] bg-raised px-3 py-2">
                    <span className="text-muted">Stress loss (est.)</span>
                    <span className="whitespace-nowrap tabular-nums font-semibold">{r.stressLossPct}%</span>
                  </div>
                </div>
              </div>
              <button className="btn-ghost self-start" onClick={() => openEdit(r)}>Set limits</button>
            </div>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
              {r.compliance.map(c => (
                <span key={c.name} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  c.status === 'pass' ? 'bg-accent/10 text-accent' : 'bg-warnbg text-warn'
                }`}>
                  {c.status === 'pass' ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <Hourglass className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />} {c.name}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <TablePager page={riskRows.page} pageCount={riskRows.pageCount} total={riskRows.total} setPage={riskRows.setPage} label="portfolios" />

      {/* Stress testing */}
      {/* Repo book exposure (institutional venues) */}
      {(repoRisk?.clients.length ?? 0) > 0 && repoRisk && (
        <div className="card mt-6 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold">Repo Book Exposure</h2>
              <p className="text-xs text-muted">Tri-party / GCF repo outstanding by client across institutional venues — live & simulated disclosed separately.</p>
            </div>
            <div className="flex gap-4 text-sm">
              <span className="text-muted">Outstanding <b className="tabular-nums">{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(repoRisk.totals.outstanding)}</b></span>
              <span className="text-muted">Accrued <b className="tabular-nums">{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(repoRisk.totals.accrued)}</b></span>
              <Badge tone={repoRisk.totals.simulatedSharePct === 100 ? 'blue' : repoRisk.totals.simulatedSharePct > 0 ? 'gold' : 'green'}>
                {repoRisk.totals.simulatedSharePct === 0 ? 'all live venues' : `${repoRisk.totals.simulatedSharePct}% simulated books`}
              </Badge>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-3 py-2 font-semibold">Client</th>
                  <th className="px-3 py-2 font-semibold">Outstanding</th>
                  <th className="px-3 py-2 font-semibold">Open trades</th>
                  <th className="px-3 py-2 font-semibold">Wtd rate</th>
                  <th className="px-3 py-2 font-semibold">Delta vs market</th>
                  <th className="px-3 py-2 font-semibold">Next maturity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {repoRows.pageRows.map(c => (
                  <tr key={c.userId} className="hover:bg-raised/40">
                    <td className="px-3 py-3 text-sm font-medium">{c.clientName}</td>
                    <td className="px-3 py-3 tabular-nums text-sm">{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(c.risk.totalOutstanding)}</td>
                    <td className="px-3 py-3 text-sm">{c.risk.byProvider.reduce((a, p) => a + p.openTrades, 0)}</td>
                    <td className="px-3 py-3 tabular-nums text-sm">{c.risk.effectiveRatePct}%</td>
                    <td className={`px-3 py-3 tabular-nums text-sm ${c.risk.deltaBps >= 0 ? 'text-ok' : 'text-bad'}`}>{c.risk.deltaBps >= 0 ? '+' : ''}{c.risk.deltaBps} bps</td>
                    <td className="px-3 py-3 text-sm text-muted">
                      {c.risk.upcomingMaturities[0]
                        ? `${new Date(c.risk.upcomingMaturities[0].at).toLocaleDateString()} · ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(c.risk.upcomingMaturities[0].amount)}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={repoRows.page} pageCount={repoRows.pageCount} total={repoRows.total} setPage={repoRows.setPage} label="clients" />
        </div>
      )}

      {stress && (
        <div className="card mt-6 p-5">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="font-bold">Stress Testing</h2>
            <span className="text-xs text-muted">Base: {usd(stress.annualIncome)}/yr income on {usd(stress.totalAum)} AUM</span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {stress.scenarios.map(s => (
              <div key={s.id} className={`rounded-[10px] border p-4 ${
                s.severity === 'high' ? 'border-bad/40 bg-badbg'
                : s.severity === 'medium' ? 'border-warn/40 bg-warnbg'
                : 'border-border bg-raised'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold">{s.name}</span>
                  <span className={`text-sm font-bold tabular-nums ${
                    s.severity === 'high' ? 'text-bad'
                    : s.severity === 'medium' ? 'text-warn'
                    : 'text-good'
                  }`}>
                    {s.impactPct > 0 ? '+' : ''}{s.impactPct}%
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-muted">{s.description}</p>
                <div className="mt-2 space-y-0.5 text-sm font-semibold tabular-nums">
                  <div className={s.impactAmount < 0 ? 'text-bad' : 'text-good'}>
                    {signedUsd(s.impactAmount)}/yr income
                  </div>
                  {s.navImpactAmount != null && (
                    <div className="text-xs font-medium text-muted">
                      NAV {signedUsd(s.navImpactAmount)} ({s.navImpactPct! > 0 ? '+' : ''}{s.navImpactPct}%)
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `Risk limits — ${edit.portfolioName}` : ''}>
        {edit && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Max utilization (%)</label>
                <input className="input" type="number" min={50} max={100} value={form.maxUtilizationPct}
                  onChange={e => setForm({ ...form, maxUtilizationPct: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Max single client (%)</label>
                <input className="input" type="number" min={1} max={50} value={form.maxSingleClientPct}
                  onChange={e => setForm({ ...form, maxSingleClientPct: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Max instrument weight (%)</label>
                <input className="input" type="number" min={10} max={100} value={form.maxInstrumentPct}
                  onChange={e => setForm({ ...form, maxInstrumentPct: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">VaR limit (%)</label>
                <input className="input" type="number" min={0.1} max={10} step={0.1} value={form.varLimitPct}
                  onChange={e => setForm({ ...form, varLimitPct: Number(e.target.value) })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save limits'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
