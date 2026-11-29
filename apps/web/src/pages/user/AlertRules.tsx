import { FormEvent, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { AlertRule, AlertRuleType } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, EmptyState, LoadMoreFooter, Modal, PageHeader, Spinner, Td, Th, fmtDate, fmtMoney } from '../../components/ui';

const TYPES: { value: AlertRuleType; label: string; hint: string; needsThreshold: boolean }[] = [
  { value: 'balance_below', label: 'Balance falls below', hint: 'Fire when an account or wallet drops under a floor', needsThreshold: true },
  { value: 'balance_above', label: 'Balance rises above', hint: 'Fire when idle cash piles up past a ceiling', needsThreshold: true },
  { value: 'sweep_failed', label: 'Sweep failure', hint: 'Fire immediately when any sweep fails', needsThreshold: false },
  { value: 'rate_move', label: 'Rate move', hint: 'Fire when overnight rates move more than N bps', needsThreshold: true },
  { value: 'large_transaction', label: 'Large transaction', hint: 'Fire on any transaction above an amount', needsThreshold: true },
];

const TYPE_TONE: Record<AlertRuleType, 'green' | 'gold' | 'blue' | 'red' | 'gray'> = {
  balance_below: 'red', balance_above: 'green', sweep_failed: 'red', rate_move: 'blue', large_transaction: 'gold',
};

export default function AlertRules() {
  const qc = useQueryClient();
  // Cursor-paginated rules list: 20 per page, Load-more pulls the rest.
  const { data: pages, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['alert-rules'],
    queryFn: ({ pageParam }) => api.get<{ data: AlertRule[]; nextCursor?: string; total: number }>(
      `/alert-rules?limit=20${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const rules = pages?.pages.flatMap(p => p.data);
  const rulesTotal = pages?.pages[0]?.total ?? 0;

  const [modal, setModal] = useState(false);
  const [form, setForm] = useState<{ type: AlertRuleType; label: string; threshold: number; currency: string; inApp: boolean; email: boolean }>({
    type: 'balance_below', label: '', threshold: 10000, currency: 'USD', inApp: true, email: false,
  });
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  const flash = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 2500); };
  const invalidate = () => qc.invalidateQueries({ queryKey: ['alert-rules'] });

  const create = useMutation({
    mutationFn: () => api.post<AlertRule>('/alert-rules', {
      type: form.type, label: form.label,
      threshold: TYPES.find(t => t.value === form.type)?.needsThreshold ? form.threshold : undefined,
      currency: form.type === 'balance_below' || form.type === 'balance_above' ? form.currency : undefined,
      channel: [form.inApp && 'in_app', form.email && 'email'].filter(Boolean),
    }),
    onSuccess: () => { setModal(false); flash('Alert rule created'); invalidate(); },
    onError: (e: Error) => setError(e.message),
  });
  const toggle = useMutation({
    mutationFn: (r: AlertRule) => api.patch<AlertRule>(`/alert-rules/${r.id}`, { active: !r.active }),
    onSuccess: invalidate, onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/alert-rules/${id}`),
    onSuccess: () => { flash('Rule deleted'); invalidate(); }, onError: (e: Error) => setError(e.message),
  });

  const openAdd = () => {
    setForm({ type: 'balance_below', label: '', threshold: 10000, currency: 'USD', inApp: true, email: false });
    setError(''); setModal(true);
  };

  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Alert Rules"
        subtitle="Automatic alerts on balances, sweeps, rates, and large transactions."
        action={<button className="btn-primary !py-2 text-sm" onClick={openAdd}>+ New rule</button>}
      />

      {msg && <div className="mb-4 rounded-xl bg-accent/10 px-4 py-2.5 text-sm text-accent">{msg}</div>}

      <div className="card overflow-hidden">
        {(rules ?? []).length === 0 ? (
          <EmptyState icon="◔" title="No alert rules" hint="Create a rule to get notified before idle cash or shortfalls become a problem." />
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Rule</Th><Th>Type</Th><Th>Threshold</Th><Th>Channels</Th><Th>Status</Th><Th>Last fired</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rules!.map(r => (
                  <tr key={r.id} className={r.active ? '' : 'opacity-60'}>
                    <Td className="font-medium">{r.label}</Td>
                    <Td><Badge tone={TYPE_TONE[r.type]}>{TYPES.find(t => t.value === r.type)?.label ?? r.type}</Badge></Td>
                    <Td>{r.threshold != null ? (r.type === 'rate_move' ? `${r.threshold} bps` : fmtMoney(r.threshold, r.currency ?? 'USD')) : '—'}</Td>
                    <Td className="text-xs text-muted">{r.channel.join(' + ')}</Td>
                    <Td>
                      <button onClick={() => toggle.mutate(r)} title={r.active ? 'Click to pause' : 'Click to activate'}
                        className={`badge ${r.active ? 'bg-accent/10 text-accent' : 'bg-raised text-muted'}`}>
                        {r.active ? 'Active' : 'Paused'}
                      </button>
                    </Td>
                    <Td className="text-muted">{r.lastTriggeredAt ? `${fmtDate(r.lastTriggeredAt)} · ${r.triggerCount}×` : 'never'}</Td>
                    <Td><div className="flex justify-end"><button className="text-xs font-semibold text-muted hover:text-red-500" onClick={() => remove.mutate(r.id)}>Delete</button></div></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(rules?.length ?? 0) > 0 && (
            <LoadMoreFooter
              shown={rules?.length ?? 0}
              total={rulesTotal}
              hasMore={!!hasNextPage}
              loading={isFetchingNextPage}
              onLoadMore={() => fetchNextPage()}
            />
          )}
          </>
        )}
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title="New alert rule">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label">Rule type</label>
            <Combobox
              value={form.type}
              onChange={v => setForm({ ...form, type: v as AlertRuleType })}
              ariaLabel="Rule type"
              options={TYPES.map(t => ({ value: t.value, label: t.label, keywords: t.hint }))}
            />
            <div className="mt-1 text-xs text-muted">{TYPES.find(t => t.value === form.type)?.hint}</div>
          </div>
          <div>
            <label className="label">Name</label>
            <input className="input" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} placeholder="e.g. Operating floor" required />
          </div>
          {TYPES.find(t => t.value === form.type)?.needsThreshold && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">{form.type === 'rate_move' ? 'Move (bps)' : 'Amount'}</label>
                <input className="input" type="number" min={1} step="any" value={form.threshold}
                  onChange={e => setForm({ ...form, threshold: Number(e.target.value) })} required />
              </div>
              {(form.type === 'balance_below' || form.type === 'balance_above') && (
                <div>
                  <label className="label">Currency</label>
                  <Combobox
                    value={form.currency}
                    onChange={v => setForm({ ...form, currency: v })}
                    ariaLabel="Currency"
                    options={['USD', 'EUR', 'GBP', 'CAD', 'NGN', 'SGD'].map(c => ({ value: c, label: c }))}
                  />
                </div>
              )}
            </div>
          )}
          <div>
            <label className="label">Channels</label>
            <div className="flex gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.inApp} onChange={e => setForm({ ...form, inApp: e.target.checked })} /> In-app
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.email} onChange={e => setForm({ ...form, email: e.target.checked })} /> Email
              </label>
            </div>
          </div>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create rule'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
