import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Portfolio, PortfolioType } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { utilizationPct } from '@sweeppro/shared';
import { Badge, Modal, PageHeader, Spinner, TablePager, fmtMoney, fmtMoneyShort, usePagedRows } from '../../components/ui';

const TYPE_LABEL: Record<PortfolioType, string> = {
  money_market: 'Money Market', bonds: 'Bonds', short_term: 'Short-Term Instruments', treasury: 'Overnight Treasury',
};
const RISK_TONE = { low: 'green', medium: 'gold', high: 'red' } as const;

const EMPTY = {
  name: '', code: '', type: 'money_market' as PortfolioType, targetApy: 5.0, riskLevel: 'low' as Portfolio['riskLevel'],
  riskScore: 2, capacity: 10_000_000, minInvestment: 10_000, maxPerClient: 5_000_000, softClosePct: 90,
  liquidityDays: 1, instruments: '', strategy: '', minCreditRating: 'AA+', avgDurationDays: 30,
  managementFeePct: 0.25, exitFeePct: 0, benchmark: 'ICE BofA 0-3 Month T-Bill Index', custodian: 'State Street Bank',
};

export default function ManagerPortfolios() {
  const qc = useQueryClient();
  const { data: portfolios, isLoading } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });

  const [modal, setModal] = useState(false);
  const [edit, setEdit] = useState<Portfolio | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: (f: typeof EMPTY) => {
      const body = {
        name: f.name, code: f.code, type: f.type, riskLevel: f.riskLevel, riskScore: f.riskScore,
        targetApy: f.targetApy / 100, capacity: f.capacity, minInvestment: f.minInvestment,
        maxPerClient: f.maxPerClient, softClosePct: f.softClosePct, liquidityDays: f.liquidityDays,
        instruments: f.instruments.split(',').map(s => s.trim()).filter(Boolean),
        strategy: f.strategy, minCreditRating: f.minCreditRating, avgDurationDays: f.avgDurationDays,
        managementFeePct: f.managementFeePct, exitFeePct: f.exitFeePct,
        benchmark: f.benchmark, custodian: f.custodian,
      };
      return edit ? api.patch(`/portfolios/${edit.id}`, body) : api.post('/portfolios', body);
    },
    onSuccess: () => { setModal(false); setError(''); qc.invalidateQueries({ queryKey: ['portfolios'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const openCreate = () => { setEdit(null); setError(''); setForm(EMPTY); setModal(true); };
  const openEdit = (p: Portfolio) => {
    setEdit(p); setError('');
    setForm({
      name: p.name, code: p.code ?? '', type: p.type, targetApy: p.targetApy * 100, riskLevel: p.riskLevel,
      riskScore: p.riskScore ?? 3, capacity: p.capacity, minInvestment: p.minInvestment,
      maxPerClient: p.maxPerClient ?? 5_000_000, softClosePct: p.softClosePct ?? 90,
      liquidityDays: p.liquidityDays, instruments: p.instruments.join(', '),
      strategy: p.strategy ?? '', minCreditRating: p.minCreditRating ?? 'AA+',
      avgDurationDays: p.avgDurationDays ?? 30, managementFeePct: p.managementFeePct ?? 0.25,
      exitFeePct: p.exitFeePct ?? 0, benchmark: p.benchmark ?? '', custodian: p.custodian ?? '',
    });
    setModal(true);
  };

  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(form); };

  const portfolioCards = usePagedRows(portfolios ?? [], [portfolios?.length]);

  if (isLoading) return <Spinner />;

  // Coerce before summing: MySQL DECIMALs arrive as strings over the API, and
  // string + number would concat instead of add (classical reduce(...) bug).
  const totalCapacity = portfolios?.reduce((a, p) => a + Number(p.capacity), 0) ?? 0;
  const totalUtilized = portfolios?.reduce((a, p) => a + Number(p.utilized), 0) ?? 0;
  // Platform-wide % comes from the same shared math as the per-portfolio cards.
  const platformUtil = utilizationPct(totalUtilized, totalCapacity);

  return (
    <div>
      <PageHeader
        title="Portfolio Management"
        subtitle={`${portfolios?.length ?? 0} portfolios · ${fmtMoneyShort(totalUtilized)} utilized of ${fmtMoneyShort(totalCapacity)} capacity`}
        action={<button className="btn-primary" onClick={openCreate}>+ New portfolio</button>}
      />

      <div className="card mb-6 p-5">
        <div className="mb-1 flex justify-between text-xs text-muted">
          <span>Platform-wide utilization</span><span>{platformUtil.pct}%</span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-raised">
          <div className="h-full rounded-full bg-accent" style={{ width: `${(totalUtilized / totalCapacity) * 100}%` }} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {portfolioCards.pageRows.map(p => {
          const utilization = utilizationPct(p.utilized, p.capacity).pct;
          return (
            <div key={p.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-bold">{p.name}</h3>
                  <div className="mt-0.5 text-xs text-muted">{TYPE_LABEL[p.type]} · liquidity {p.liquidityDays}d</div>
                </div>
                <div className="text-right">
                  <div className="text-xl font-extrabold text-accent">{(p.targetApy * 100).toFixed(1)}%</div>
                  <div className="text-[11px] text-muted">target APY</div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Badge tone={RISK_TONE[p.riskLevel]}>{p.riskLevel} risk</Badge>
                <Badge tone="gray">Min {fmtMoneyShort(p.minInvestment)}</Badge>
                <Badge tone={p.status === 'open' ? 'blue' : 'gray'}>{p.status}</Badge>
              </div>
              <div className="mt-4">
                <div className="mb-1 flex justify-between text-xs text-muted">
                  <span>Utilization</span><span>{fmtMoneyShort(p.utilized)} / {fmtMoneyShort(p.capacity)}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-raised">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${utilization}%` }} />
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between">
                <div className="flex flex-wrap gap-1.5">
                  {p.instruments.map(i => <span key={i} className="rounded-lg bg-raised px-2.5 py-1 text-xs text-muted">{i}</span>)}
                </div>
                <button className="text-sm font-semibold text-muted hover:text-accent" onClick={() => openEdit(p)}>Configure</button>
              </div>
            </div>
          );
        })}
      </div>
      <TablePager page={portfolioCards.page} pageCount={portfolioCards.pageCount} total={portfolioCards.total} setPage={portfolioCards.setPage} label="portfolios" />

      <Modal open={modal} onClose={() => setModal(false)} title={edit ? `Configure — ${edit.name}` : 'New portfolio'}>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Name</label>
              <input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required />
            </div>
            <div>
              <label className="label">Portfolio code</label>
              <input className="input font-mono" value={form.code} onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })}
                placeholder="e.g. USDB-Q1-26" />
            </div>
          </div>
          <div>
            <label className="label">Investment strategy (shown to clients)</label>
            <textarea className="input min-h-16" value={form.strategy} onChange={e => setForm({ ...form, strategy: e.target.value })}
              placeholder="Describe the strategy for prospective investors…" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Type</label>
              <Combobox
                value={form.type}
                onChange={v => setForm({ ...form, type: v as PortfolioType })}
                ariaLabel="Portfolio type"
                options={Object.entries(TYPE_LABEL).map(([v, l]) => ({ value: v, label: l }))}
              />
            </div>
            <div>
              <label className="label">Risk level</label>
              <Combobox
                value={form.riskLevel}
                onChange={v => setForm({ ...form, riskLevel: v as Portfolio['riskLevel'] })}
                ariaLabel="Risk level"
                options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]}
              />
            </div>
            <div>
              <label className="label">Risk score (1–10)</label>
              <input className="input" type="number" min={1} max={10} value={form.riskScore}
                onChange={e => setForm({ ...form, riskScore: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Min credit rating</label>
              <Combobox
                value={form.minCreditRating}
                onChange={v => setForm({ ...form, minCreditRating: v })}
                ariaLabel="Minimum credit rating"
                options={['AAA', 'AA+', 'AA', 'A+', 'A', 'BBB+'].map(r => ({ value: r, label: r }))}
              />
            </div>
            <div>
              <label className="label">Avg duration (days)</label>
              <input className="input" type="number" min={1} value={form.avgDurationDays}
                onChange={e => setForm({ ...form, avgDurationDays: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Liquidity (days)</label>
              <input className="input" type="number" min={1} max={30} value={form.liquidityDays}
                onChange={e => setForm({ ...form, liquidityDays: Number(e.target.value) })} required />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Target APY (%)</label>
              <input className="input" type="number" min={0.1} max={20} step={0.1} value={form.targetApy}
                onChange={e => setForm({ ...form, targetApy: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Capacity</label>
              <input className="input" type="number" min={100000} step={100000} value={form.capacity}
                onChange={e => setForm({ ...form, capacity: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Min investment / client</label>
              <input className="input" type="number" min={0} step={1000} value={form.minInvestment}
                onChange={e => setForm({ ...form, minInvestment: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Max per client (concentration)</label>
              <input className="input" type="number" min={0} step={100000} value={form.maxPerClient}
                onChange={e => setForm({ ...form, maxPerClient: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Soft close threshold (%)</label>
              <input className="input" type="number" min={50} max={100} value={form.softClosePct}
                onChange={e => setForm({ ...form, softClosePct: Number(e.target.value) })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Management fee (% annually)</label>
              <input className="input" type="number" min={0} max={2} step={0.05} value={form.managementFeePct}
                onChange={e => setForm({ ...form, managementFeePct: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Exit fee (%, &lt;30 days)</label>
              <input className="input" type="number" min={0} max={1} step={0.05} value={form.exitFeePct}
                onChange={e => setForm({ ...form, exitFeePct: Number(e.target.value) })} />
            </div>
            <div>
              <label className="label">Benchmark index</label>
              <input className="input" value={form.benchmark} onChange={e => setForm({ ...form, benchmark: e.target.value })} />
            </div>
            <div>
              <label className="label">Custodian</label>
              <input className="input" value={form.custodian} onChange={e => setForm({ ...form, custodian: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="label">Instruments (comma-separated)</label>
            <input className="input" value={form.instruments} onChange={e => setForm({ ...form, instruments: e.target.value })}
              placeholder="T-Bills, Commercial Paper, Repo" />
          </div>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save portfolio'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
