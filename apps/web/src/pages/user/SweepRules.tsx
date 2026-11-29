import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import type { BankAccount, Portfolio, RepoPortfolio, SweepRule, TriggerType } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, EmptyState, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtMoney, usePagedRows } from '../../components/ui';

interface FormState {
  name: string; accountId: string; triggerType: TriggerType;
  threshold: number; minBalance: number; maxSweepAmount: number; retainBuffer: number;
  targetBalance: number; maxBalance: number;
  allocations: { portfolioId: string; percent: number }[];
  schedule: SweepRule['schedule']; timeOfDay: string; weekdaysOnly: boolean;
  riskTolerance: SweepRule['riskTolerance'];
}

type RepoPortfolioQuote = RepoPortfolio & { quoteRatePct: number; providerName: string };

export default function SweepRules() {
  const qc = useQueryClient();
  const { data: rules, isLoading } = useQuery({ queryKey: ['rules'], queryFn: () => api.get<SweepRule[]>('/rules') });
  // Full list (account picker needs every linked account) — max-page limit.
  const { data: accountsPage } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<{ data: BankAccount[] }>('/accounts?limit=100') });
  const accounts = accountsPage?.data;
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  // Repo venues are sweep-allocation targets too — a repo allocation deploys
  // as a repo order instead of a fund SweepTransaction. Tolerate failure
  // (feature off / not provisioned): the picker simply shows fund portfolios.
  const { data: repoPortfolios } = useQuery({
    queryKey: ['repo-portfolios'],
    queryFn: async (): Promise<RepoPortfolioQuote[]> => {
      try { return await api.get<RepoPortfolioQuote[]>('/repo/portfolios'); }
      catch { return []; }
    },
    retry: false,
  });

  const [modal, setModal] = useState(false);
  const [review, setReview] = useState(false);
  const [edit, setEdit] = useState<SweepRule | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState>(defaultForm());

  function defaultForm(): FormState {
    return {
      name: '', accountId: '', triggerType: 'threshold',
      threshold: 500_000, minBalance: 250_000, maxSweepAmount: 500_000, retainBuffer: 250_000,
      targetBalance: 400_000, maxBalance: 600_000,
      allocations: [{ portfolioId: '', percent: 100 }],
      schedule: 'daily', timeOfDay: '18:00', weekdaysOnly: true, riskTolerance: 'conservative',
    };
  }

  const allocTotal = useMemo(() => form.allocations.reduce((a, x) => a + (Number(x.percent) || 0), 0), [form.allocations]);

  // Every investable venue: open fund portfolios plus the user's repo venues
  // (repo rows carry a live quote rate + provider instead of targetApy).
  const allocOptions = useMemo(() => [
    ...(portfolios ?? []).filter(p => p.status === 'open').map(p => ({
      value: p.id, label: p.name,
      hint: `${(p.targetApy * 100).toFixed(1)}% APY`, keywords: `${p.riskLevel} ${p.type} fund`,
    })),
    ...(repoPortfolios ?? []).filter(p => p.status === 'open').map(p => ({
      value: p.id, label: p.name,
      hint: `${p.quoteRatePct.toFixed(3)}% repo · ${p.currency}`, keywords: `${p.providerName} repo ${p.currency} ${p.termDays}d ${p.rateBasis}`,
    })),
  ], [portfolios, repoPortfolios]);

  const invalidate = () => { qc.invalidateQueries({ queryKey: ['rules'] }); };

  const save = useMutation({
    mutationFn: (data: FormState) => {
    const body = {
      ...data,
      portfolioId: data.allocations[0]?.portfolioId,
      // Target-band rules use the real band; the legacy threshold is not part
      // of that model — keep the API surface clean by omitting it.
      ...(data.triggerType === 'target'
        ? { threshold: undefined }
        : { targetBalance: undefined, maxBalance: undefined }),
    };
      return edit ? api.patch(`/rules/${edit.id}`, body) : api.post('/rules', body);
    },
    onSuccess: () => { setModal(false); setReview(false); setEdit(null); setError(''); invalidate(); },
    onError: (e: Error) => { setReview(false); setError(e.message); },
  });

  const toggle = useMutation({
    mutationFn: (r: SweepRule) => api.patch(`/rules/${r.id}`, { active: !r.active }),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/rules/${id}`),
    onSuccess: invalidate,
  });

  const openCreate = () => {
    setEdit(null); setError(''); setReview(false);
    setForm({ ...defaultForm(), accountId: accounts?.[0]?.id ?? '', allocations: [{ portfolioId: allocOptions[0]?.value ?? '', percent: 100 }] });
    setModal(true);
  };

  const openEdit = (r: SweepRule) => {
    setEdit(r); setError(''); setReview(false);
    setForm({
      name: r.name, accountId: r.accountId, triggerType: r.triggerType,
      threshold: r.threshold, minBalance: r.minBalance, maxSweepAmount: r.maxSweepAmount, retainBuffer: r.retainBuffer,
      targetBalance: r.targetBalance ?? r.threshold, maxBalance: r.maxBalance ?? r.threshold,
      allocations: r.allocations?.length ? r.allocations : [{ portfolioId: r.portfolioId, percent: 100 }],
      schedule: r.schedule, timeOfDay: r.timeOfDay, weekdaysOnly: r.weekdaysOnly, riskTolerance: r.riskTolerance,
    });
    setModal(true);
  };

  const setAlloc = (i: number, patch: Partial<FormState['allocations'][0]>) => {
    setForm(f => ({ ...f, allocations: f.allocations.map((a, j) => j === i ? { ...a, ...patch } : a) }));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (allocTotal !== 100) { setError('Portfolio allocations must total exactly 100%.'); return; }
    setReview(true);
  };

  const confirm = () => save.mutate(form);

  const acctName = (id: string) => {
    const a = accounts?.find(x => x.id === id);
    return a ? `${a.institutionName} ••${a.mask}` : '—';
  };
  const portName = (id: string) =>
    portfolios?.find(p => p.id === id)?.name
    ?? repoPortfolios?.find(p => p.id === id)?.name
    ?? '—';

  const ruleRows = usePagedRows(rules ?? [], [rules]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Sweep Configuration"
        subtitle="Thresholds, schedules, multi-portfolio allocation, and risk preferences."
        action={<button className="btn-primary" onClick={openCreate}>+ Create new rule</button>}
      />

      {rules && rules.length === 0 ? (
        <div className="card">
          <EmptyState icon="⇄" title="No sweep rules yet" hint="Create a rule to automatically move excess funds into earning portfolios overnight." />
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Rule</Th><Th>Account</Th><Th>Trigger</Th><Th>Allocation</Th><Th>Schedule</Th><Th>Risk</Th><Th>Status</Th><Th>Actions</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ruleRows.pageRows.map(r => (
                  <tr key={r.id} className="hover:bg-raised/50">
                    <Td className="font-medium">{r.name}</Td>
                    <Td className="text-muted">{acctName(r.accountId)}</Td>
                    <Td>
                      <Badge tone="blue">{r.triggerType}</Badge>
                      <span className="block text-xs text-muted">
                        {r.triggerType === 'target'
                          ? `band ${fmtMoney(r.targetBalance ?? 0)} → ${fmtMoney(r.maxBalance ?? 0)}`
                          : `above ${fmtMoney(r.threshold)}`}
                      </span>
                    </Td>
                    <Td className="text-muted">
                      {(r.allocations ?? [{ portfolioId: r.portfolioId, percent: 100 }]).map(a => (
                        <span key={a.portfolioId} className="block text-xs">{a.percent}% {portName(a.portfolioId)}</span>
                      ))}
                    </Td>
                    <Td>{r.schedule} · {r.timeOfDay}{r.weekdaysOnly && <span className="block text-xs text-muted">weekdays only</span>}</Td>
                    <Td className="capitalize text-muted">{r.riskTolerance ?? '—'}</Td>
                    <Td>
                      <button onClick={() => toggle.mutate(r)}>
                        <Badge tone={r.active ? 'green' : 'gray'}>{r.active ? 'Active' : 'Paused'}</Badge>
                      </button>
                    </Td>
                    <Td className="text-right whitespace-nowrap">
                      <button className="mr-2 text-sm text-muted hover:text-accent" onClick={() => openEdit(r)}>Edit</button>
                      <button className="text-sm text-muted hover:text-bad" onClick={() => remove.mutate(r.id)}>Delete</button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={ruleRows.page} pageCount={ruleRows.pageCount} total={ruleRows.total} setPage={ruleRows.setPage} label="rules" />
        </div>
      )}

      <Modal open={modal} onClose={() => setModal(false)} title={edit ? `Edit — ${edit.name}` : 'Create sweep rule'}>
        {review ? (
          <div className="space-y-4">
            <h3 className="font-bold">Review & activate</h3>
            <div className="space-y-2 rounded-[10px] bg-raised p-4 text-sm">
              {[
                ['Name', form.name || 'Untitled rule'],
                ['Source account', acctName(form.accountId)],
                ['Trigger', form.triggerType === 'target'
                  ? `target band — restore to ${fmtMoney(form.targetBalance)} below it, sweep above ${fmtMoney(form.maxBalance)}`
                  : `${form.triggerType} — sweep when balance > ${fmtMoney(form.threshold)}`],
                ['Keep minimum balance', fmtMoney(form.minBalance)],
                ['Max per sweep', fmtMoney(form.maxSweepAmount)],
                ['Reserve buffer', fmtMoney(form.retainBuffer)],
                ['Allocation', form.allocations.map(a => `${a.percent}% ${portName(a.portfolioId)}`).join(' · ')],
                ['Schedule', `${form.schedule} at ${form.timeOfDay}${form.weekdaysOnly ? ' (weekdays)' : ''}`],
                ['Risk tolerance', form.riskTolerance],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4">
                  <span className="text-muted">{k}</span><span className="text-right font-medium">{v}</span>
                </div>
              ))}
            </div>
            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <div className="flex justify-between gap-2">
              <button className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setReview(false)}><ArrowLeft className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Back</button>
              <button className="btn-primary" onClick={confirm} disabled={save.isPending}>
                {save.isPending ? 'Activating…' : 'Activate rule'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Rule name</label>
                <input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Daily Excess Cash Sweep" required />
              </div>
              <div>
                <label className="label">Source account</label>
                <Combobox
                  value={form.accountId}
                  onChange={v => setForm({ ...form, accountId: v })}
                  ariaLabel="Source account"
                  options={(accounts ?? []).map(a => ({
                    value: a.id, label: a.institutionName,
                    hint: `••${a.mask}`, keywords: `${a.accountName} ${a.currency}`,
                  }))}
                />
              </div>
            </div>

            <div>
              <label className="label">Trigger type</label>
              <div className="grid grid-cols-4 gap-2">
                {(['threshold', 'time', 'hybrid', 'target'] as TriggerType[]).map(t => (
                  <button key={t} type="button" onClick={() => setForm({ ...form, triggerType: t })}
                    className={`rounded-[10px] border px-3 py-2 text-xs font-semibold capitalize transition ${form.triggerType === t ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted'}`}>
                    {t === 'hybrid' ? 'Hybrid (both)' : t === 'target' ? 'Target band' : t}
                  </button>
                ))}
              </div>
            </div>

            {form.triggerType === 'target' ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="label">Target balance (floor)</label>
                  <input className="input" type="number" min={1000} step={1000} value={form.targetBalance}
                    onChange={e => setForm({ ...form, targetBalance: Number(e.target.value) })} required
                    placeholder="Restored automatically when the balance falls below this" />
                </div>
                <div>
                  <label className="label">Max balance (ceiling)</label>
                  <input className="input" type="number" min={1000} step={1000} value={form.maxBalance}
                    onChange={e => setForm({ ...form, maxBalance: Number(e.target.value) })} required
                    placeholder="Excess above this sweeps out nightly" />
                </div>
                <p className="col-span-full text-xs text-muted">
                  Target band: shortfalls below the target are automatically pulled back from earlier overnight sweeps
                  (oldest first, with interest) and everything above the max is redeployed nightly.
                </p>
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Sweep trigger above</label>
                <input className="input" type="number" min={1000} step={1000} value={form.threshold}
                  onChange={e => setForm({ ...form, threshold: Number(e.target.value) })} required />
              </div>
              <div>
                <label className="label">Maintain minimum balance</label>
                <input className="input" type="number" min={0} step={1000} value={form.minBalance}
                  onChange={e => setForm({ ...form, minBalance: Number(e.target.value) })} required />
              </div>
              <div>
                <label className="label">Max per sweep</label>
                <input className="input" type="number" min={1000} step={1000} value={form.maxSweepAmount}
                  onChange={e => setForm({ ...form, maxSweepAmount: Number(e.target.value) })} required />
              </div>
              <div>
                <label className="label">Reserve buffer</label>
                <input className="input" type="number" min={0} step={1000} value={form.retainBuffer}
                  onChange={e => setForm({ ...form, retainBuffer: Number(e.target.value) })} required />
              </div>
            </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="label !mb-0">Portfolio allocation (must total 100%)</label>
                <span className={`text-xs font-bold ${allocTotal === 100 ? 'text-accent' : 'text-bad'}`}>{allocTotal}%</span>
              </div>
              <div className="space-y-2">
                {form.allocations.map((a, i) => (
                  <div key={i} className="flex gap-2">
                    <Combobox
                      className="flex-1"
                      value={a.portfolioId}
                      onChange={v => setAlloc(i, { portfolioId: v })}
                      ariaLabel="Allocation portfolio"
                      options={allocOptions}
                    />
                    <input className="input w-24" type="number" min={0} max={100} value={a.percent}
                      onChange={e => setAlloc(i, { percent: Number(e.target.value) })} />
                    <span className="flex items-center text-sm text-muted">%</span>
                    {form.allocations.length > 1 && (
                      <button type="button" className="px-1 text-muted hover:text-bad" aria-label="Remove allocation"
                        onClick={() => setForm(f => ({ ...f, allocations: f.allocations.filter((_, j) => j !== i) }))}><X className="h-4 w-4" strokeWidth={2} aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
              </div>
              {form.allocations.length < 4 && (
                <button type="button" className="mt-2 text-xs font-semibold text-accent hover:underline"
                  onClick={() => setForm(f => ({ ...f, allocations: [...f.allocations, { portfolioId: allocOptions[0]?.value ?? '', percent: 0 }] }))}>
                  + Add portfolio
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Frequency</label>
                <Combobox
                  value={form.schedule}
                  onChange={v => setForm({ ...form, schedule: v as SweepRule['schedule'] })}
                  ariaLabel="Frequency"
                  options={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]}
                />
              </div>
              <div>
                <label className="label">Run at</label>
                <input className="input" type="time" value={form.timeOfDay} onChange={e => setForm({ ...form, timeOfDay: e.target.value })} required />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Risk tolerance</label>
                <Combobox
                  value={form.riskTolerance}
                  onChange={v => setForm({ ...form, riskTolerance: v as SweepRule['riskTolerance'] })}
                  ariaLabel="Risk tolerance"
                  options={[{ value: 'conservative', label: 'Conservative' }, { value: 'moderate', label: 'Moderate' }, { value: 'aggressive', label: 'Aggressive' }]}
                />
              </div>
              <label className="flex items-end gap-2 pb-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-ok" checked={form.weekdaysOnly}
                  onChange={e => setForm({ ...form, weekdaysOnly: e.target.checked })} />
                Weekdays only
              </label>
            </div>

            {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setModal(false)}>Cancel</button>
              <button className="btn-primary inline-flex items-center gap-1.5">Review &amp; activate <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
