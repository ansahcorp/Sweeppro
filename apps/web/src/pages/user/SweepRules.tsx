import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BankAccount, Portfolio, SweepRule, TriggerType } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, EmptyState, Modal, PageHeader, Spinner, Td, Th, fmtMoney } from '../../components/ui';

interface FormState {
  name: string; accountId: string; triggerType: TriggerType;
  threshold: number; minBalance: number; maxSweepAmount: number; retainBuffer: number;
  allocations: { portfolioId: string; percent: number }[];
  schedule: SweepRule['schedule']; timeOfDay: string; weekdaysOnly: boolean;
  riskTolerance: SweepRule['riskTolerance'];
}

export default function SweepRules() {
  const qc = useQueryClient();
  const { data: rules, isLoading } = useQuery({ queryKey: ['rules'], queryFn: () => api.get<SweepRule[]>('/rules') });
  const { data: accounts } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<BankAccount[]>('/accounts') });
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });

  const [modal, setModal] = useState(false);
  const [review, setReview] = useState(false);
  const [edit, setEdit] = useState<SweepRule | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState>(defaultForm());

  function defaultForm(): FormState {
    return {
      name: '', accountId: '', triggerType: 'threshold',
      threshold: 500_000, minBalance: 250_000, maxSweepAmount: 500_000, retainBuffer: 250_000,
      allocations: [{ portfolioId: '', percent: 100 }],
      schedule: 'daily', timeOfDay: '18:00', weekdaysOnly: true, riskTolerance: 'conservative',
    };
  }

  const allocTotal = useMemo(() => form.allocations.reduce((a, x) => a + (Number(x.percent) || 0), 0), [form.allocations]);

  const invalidate = () => { qc.invalidateQueries({ queryKey: ['rules'] }); };

  const save = useMutation({
    mutationFn: (data: FormState) => {
      const body = {
        ...data,
        portfolioId: data.allocations[0]?.portfolioId,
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
    setForm({ ...defaultForm(), accountId: accounts?.[0]?.id ?? '', allocations: [{ portfolioId: portfolios?.[0]?.id ?? '', percent: 100 }] });
    setModal(true);
  };

  const openEdit = (r: SweepRule) => {
    setEdit(r); setError(''); setReview(false);
    setForm({
      name: r.name, accountId: r.accountId, triggerType: r.triggerType,
      threshold: r.threshold, minBalance: r.minBalance, maxSweepAmount: r.maxSweepAmount, retainBuffer: r.retainBuffer,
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
  const portName = (id: string) => portfolios?.find(p => p.id === id)?.name ?? '—';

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
                {rules?.map(r => (
                  <tr key={r.id} className="hover:bg-raised/50">
                    <Td className="font-medium">{r.name}</Td>
                    <Td className="text-muted">{acctName(r.accountId)}</Td>
                    <Td>
                      <Badge tone="blue">{r.triggerType}</Badge>
                      <span className="block text-xs text-muted">above {fmtMoney(r.threshold)}</span>
                    </Td>
                    <Td className="text-muted">
                      {(r.allocations ?? [{ portfolioId: r.portfolioId, percent: 100 }]).map(a => (
                        <span key={a.portfolioId} className="block text-xs">{a.percent}% {portName(a.portfolioId)}</span>
                      ))}
                    </Td>
                    <Td>{r.schedule} · {r.timeOfDay}{r.weekdaysOnly && <span className="block text-xs text-muted">weekdays only</span>}</Td>
                    <Td className="capitalize text-muted">{r.riskTolerance}</Td>
                    <Td>
                      <button onClick={() => toggle.mutate(r)}>
                        <Badge tone={r.active ? 'green' : 'gray'}>{r.active ? 'Active' : 'Paused'}</Badge>
                      </button>
                    </Td>
                    <Td className="text-right whitespace-nowrap">
                      <button className="mr-2 text-sm text-muted hover:text-accent" onClick={() => openEdit(r)}>Edit</button>
                      <button className="text-sm text-muted hover:text-red-500" onClick={() => remove.mutate(r.id)}>Delete</button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={modal} onClose={() => setModal(false)} title={edit ? `Edit — ${edit.name}` : 'Create sweep rule'}>
        {review ? (
          <div className="space-y-4">
            <h3 className="font-bold">Review & activate</h3>
            <div className="space-y-2 rounded-xl bg-raised p-4 text-sm">
              {[
                ['Name', form.name || 'Untitled rule'],
                ['Source account', acctName(form.accountId)],
                ['Trigger', `${form.triggerType} — sweep when balance > ${fmtMoney(form.threshold)}`],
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
            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-between gap-2">
              <button className="btn-ghost" onClick={() => setReview(false)}>← Back</button>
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
                <select className="input" value={form.accountId} onChange={e => setForm({ ...form, accountId: e.target.value })}>
                  {accounts?.map(a => <option key={a.id} value={a.id}>{a.institutionName} ••{a.mask}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="label">Trigger type</label>
              <div className="grid grid-cols-3 gap-2">
                {(['threshold', 'time', 'hybrid'] as TriggerType[]).map(t => (
                  <button key={t} type="button" onClick={() => setForm({ ...form, triggerType: t })}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold capitalize transition ${form.triggerType === t ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted'}`}>
                    {t === 'hybrid' ? 'Hybrid (both)' : t}
                  </button>
                ))}
              </div>
            </div>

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

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="label !mb-0">Portfolio allocation (must total 100%)</label>
                <span className={`text-xs font-bold ${allocTotal === 100 ? 'text-accent' : 'text-red-500'}`}>{allocTotal}%</span>
              </div>
              <div className="space-y-2">
                {form.allocations.map((a, i) => (
                  <div key={i} className="flex gap-2">
                    <select className="input flex-1" value={a.portfolioId} onChange={e => setAlloc(i, { portfolioId: e.target.value })}>
                      {portfolios?.filter(p => p.status === 'open').map(p => (
                        <option key={p.id} value={p.id}>{p.name} — {(p.targetApy * 100).toFixed(1)}%</option>
                      ))}
                    </select>
                    <input className="input w-24" type="number" min={0} max={100} value={a.percent}
                      onChange={e => setAlloc(i, { percent: Number(e.target.value) })} />
                    <span className="flex items-center text-sm text-muted">%</span>
                    {form.allocations.length > 1 && (
                      <button type="button" className="px-1 text-muted hover:text-red-500"
                        onClick={() => setForm(f => ({ ...f, allocations: f.allocations.filter((_, j) => j !== i) }))}>✕</button>
                    )}
                  </div>
                ))}
              </div>
              {form.allocations.length < 4 && (
                <button type="button" className="mt-2 text-xs font-semibold text-accent hover:underline"
                  onClick={() => setForm(f => ({ ...f, allocations: [...f.allocations, { portfolioId: portfolios?.[0]?.id ?? '', percent: 0 }] }))}>
                  + Add portfolio
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Frequency</label>
                <select className="input" value={form.schedule} onChange={e => setForm({ ...form, schedule: e.target.value as SweepRule['schedule'] })}>
                  <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
                </select>
              </div>
              <div>
                <label className="label">Run at</label>
                <input className="input" type="time" value={form.timeOfDay} onChange={e => setForm({ ...form, timeOfDay: e.target.value })} required />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Risk tolerance</label>
                <select className="input" value={form.riskTolerance} onChange={e => setForm({ ...form, riskTolerance: e.target.value as SweepRule['riskTolerance'] })}>
                  <option value="conservative">Conservative</option>
                  <option value="moderate">Moderate</option>
                  <option value="aggressive">Aggressive</option>
                </select>
              </div>
              <label className="flex items-end gap-2 pb-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-emerald-500" checked={form.weekdaysOnly}
                  onChange={e => setForm({ ...form, weekdaysOnly: e.target.checked })} />
                Weekdays only
              </label>
            </div>

            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setModal(false)}>Cancel</button>
              <button className="btn-primary">Review & activate →</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
