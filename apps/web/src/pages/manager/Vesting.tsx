import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CustomVestingTerm, ManagerClient, MaturityItem, Portfolio, VestingConfig } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, TablePager, usePagedRows } from '../../components/ui';

export default function Vesting() {
  const qc = useQueryClient();
  const { data: configs, isLoading } = useQuery({ queryKey: ['manager-vesting'], queryFn: () => api.get<VestingConfig[]>('/manager/vesting') });
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  const { data: maturity } = useQuery({ queryKey: ['maturity'], queryFn: () => api.get<MaturityItem[]>('/manager/maturity') });
  const { data: clients } = useQuery({ queryKey: ['manager-clients'], queryFn: () => api.get<ManagerClient[]>('/manager/clients') });
  const { data: customTerms } = useQuery({ queryKey: ['custom-terms'], queryFn: () => api.get<CustomVestingTerm[]>('/manager/vesting/custom') });

  const [edit, setEdit] = useState<VestingConfig | null>(null);
  const [form, setForm] = useState<VestingConfig | null>(null);
  const [custom, setCustom] = useState({ client: '', lockUpDays: 30, penalty: 0.25 });

  const saveCustom = useMutation({
    mutationFn: () => api.post('/manager/vesting/custom', {
      clientId: custom.client, lockUpDays: custom.lockUpDays, penaltyPct: custom.penalty,
    }),
    onSuccess: () => { setCustom({ client: '', lockUpDays: 30, penalty: 0.25 }); qc.invalidateQueries({ queryKey: ['custom-terms'] }); },
  });

  const deleteCustom = useMutation({
    mutationFn: (id: string) => api.del(`/manager/vesting/custom/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-terms'] }),
  });

  const save = useMutation({
    mutationFn: () => {
      const { portfolioId: _pid, ...body } = form!;
      return api.patch(`/manager/vesting/${form!.portfolioId}`, body);
    },
    onSuccess: () => { setEdit(null); setForm(null); qc.invalidateQueries({ queryKey: ['manager-vesting'] }); },
  });

  const openEdit = (v: VestingConfig) => { setEdit(v); setForm({ ...v }); };

  const configCards = usePagedRows(configs ?? [], [configs?.length]);
  const maturityRows = usePagedRows(maturity ?? [], [maturity?.length]);
  const customRows = usePagedRows(customTerms ?? [], [customTerms?.length]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Vesting Configuration" subtitle="Lock-up terms, vesting periods, and early-withdrawal penalties." />

      <div className="grid gap-4 md:grid-cols-2">
        {configCards.pageRows.map(v => {
          const p = portfolios?.find(x => x.id === v.portfolioId);
          return (
            <div key={v.portfolioId} className="card p-5">
              <div className="flex items-center justify-between">
                <h3 className="font-bold">{p?.name ?? v.portfolioId}</h3>
                <button className="text-sm font-semibold text-accent hover:underline" onClick={() => openEdit(v)}>Configure</button>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                {[
                  ['Lock-up period', `${v.lockUpDays} days`],
                  ['Vesting period', `${v.vestingPeriodDays} days`],
                  ['Cliff', `${v.cliffDays} days`],
                  ['Early withdrawal penalty', `${v.earlyWithdrawalPenaltyPct}%`],
                  ['Penalty waived after', `${v.penaltyWaiverAfterDays} days`],
                ].map(([k, val]) => (
                  <div key={k} className="flex justify-between rounded-[10px] bg-raised px-3 py-2">
                    <span className="text-muted">{k}</span><span className="font-semibold">{val}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3">
                {v.earlyWithdrawalPenaltyPct === 0
                  ? <Badge tone="green">No penalty — fully liquid</Badge>
                  : <Badge tone="gold">{v.earlyWithdrawalPenaltyPct}% penalty within {v.penaltyWaiverAfterDays} days</Badge>}
              </div>
            </div>
          );
        })}
      </div>
      <TablePager page={configCards.page} pageCount={configCards.pageCount} total={configCards.total} setPage={configCards.setPage} label="portfolios" />

      {/* Maturity calendar */}
      {maturity && maturity.length > 0 && (
        <div className="card mt-6 overflow-hidden">
          <div className="border-b border-border px-5 py-4 font-bold">Maturity Calendar <span className="ml-1 text-xs font-normal text-muted">upcoming vesting completions</span></div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:text-left [&>th]:text-xs [&>th]:font-semibold [&>th]:uppercase [&>th]:text-muted">
                  <th>Client</th><th>Portfolio</th><th>Amount</th><th>Invested</th><th>Matures</th><th>Early exit penalty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {maturityRows.pageRows.map(m => {
                  const maturingSoon = new Date(m.maturesAt).getTime() - Date.now() < 30 * 86400_000;
                  return (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5 text-sm font-medium">{m.clientName}</td>
                      <td className="px-4 py-2.5 text-sm text-muted">{m.portfolioName}</td>
                      <td className="px-4 py-2.5 text-sm font-semibold">{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(m.amount)}</td>
                      <td className="px-4 py-2.5 text-xs text-muted">{new Date(m.investedAt).toLocaleDateString()}</td>
                      <td className="px-4 py-2.5 text-sm">
                        <span className={maturingSoon ? 'font-semibold text-accent' : ''}>{new Date(m.maturesAt).toLocaleDateString()}</span>
                        {maturingSoon && <Badge tone="green">soon</Badge>}
                      </td>
                      <td className="px-4 py-2.5 text-sm text-muted">{m.earlyPenaltyPct}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <TablePager page={maturityRows.page} pageCount={maturityRows.pageCount} total={maturityRows.total} setPage={maturityRows.setPage} label="maturities" />
        </div>
      )}

      {/* Custom terms */}
      <div className="card mt-6 p-5">
        <h2 className="mb-1 font-bold">Custom Terms</h2>
        <p className="mb-4 text-sm text-muted">Create bespoke vesting structures for individual clients, overriding portfolio defaults.</p>
        <form className="grid gap-4 sm:grid-cols-4" onSubmit={(e: FormEvent) => { e.preventDefault(); saveCustom.mutate(); }}>
          <div>
            <label className="label">Client</label>
            <Combobox
              value={custom.client}
              onChange={v => setCustom({ ...custom, client: v })}
              required
              ariaLabel="Client"
              placeholder="Select…"
              options={(clients ?? []).map(c => ({
                value: c.id,
                label: c.name,
                hint: c.organization,
                keywords: `${c.name} ${c.organization}`,
              }))}
            />
          </div>
          <div>
            <label className="label">Lock-up (days)</label>
            <input className="input" type="number" min={1} value={custom.lockUpDays}
              onChange={e => setCustom({ ...custom, lockUpDays: Number(e.target.value) })} />
          </div>
          <div>
            <label className="label">Penalty (%)</label>
            <input className="input" type="number" min={0} max={5} step={0.05} value={custom.penalty}
              onChange={e => setCustom({ ...custom, penalty: Number(e.target.value) })} />
          </div>
          <div className="flex items-end">
            <button className="btn-primary w-full" disabled={saveCustom.isPending || !custom.client}>
              {saveCustom.isPending ? 'Saving…' : 'Record terms'}
            </button>
          </div>
        </form>
        {customTerms && customTerms.length > 0 && (
          <div className="mt-4 space-y-2 border-t border-border pt-4">
            {customRows.pageRows.map(t => (
              <div key={t.id} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-2.5 text-sm">
                <div>
                  <span className="font-semibold">{t.clientName}</span>
                  <span className="ml-2 text-xs text-muted">{t.lockUpDays}-day lock-up · {t.penaltyPct}% early-exit penalty · created {new Date(t.createdAt).toLocaleDateString()}</span>
                </div>
                <button className="text-xs font-semibold text-muted hover:text-red-500" onClick={() => deleteCustom.mutate(t.id)}>
                  Remove
                </button>
              </div>
            ))}
            <TablePager page={customRows.page} pageCount={customRows.pageCount} total={customRows.total} setPage={customRows.setPage} label="terms" />
          </div>
        )}
      </div>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `Vesting — ${portfolios?.find(p => p.id === edit.portfolioId)?.name}` : ''}>
        {form && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Lock-up (days)</label>
                <input className="input" type="number" min={0} value={form.lockUpDays}
                  onChange={e => setForm({ ...form, lockUpDays: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Vesting period (days)</label>
                <input className="input" type="number" min={1} value={form.vestingPeriodDays}
                  onChange={e => setForm({ ...form, vestingPeriodDays: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Cliff (days)</label>
                <input className="input" type="number" min={0} value={form.cliffDays}
                  onChange={e => setForm({ ...form, cliffDays: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Early withdrawal penalty (%)</label>
                <input className="input" type="number" min={0} max={5} step={0.05} value={form.earlyWithdrawalPenaltyPct}
                  onChange={e => setForm({ ...form, earlyWithdrawalPenaltyPct: Number(e.target.value) })} />
              </div>
              <div className="col-span-2">
                <label className="label">Penalty waived after (days)</label>
                <input className="input" type="number" min={0} value={form.penaltyWaiverAfterDays}
                  onChange={e => setForm({ ...form, penaltyWaiverAfterDays: Number(e.target.value) })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save terms'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
