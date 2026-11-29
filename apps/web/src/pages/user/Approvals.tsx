import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import type { ApprovalRequest, ApprovalStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, EmptyState, FilterPills, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';

interface DualAuthSettings { enabled: boolean; threshold: number }

// Status label/tone come from the shared lifecycle registry (StateBadge).

export default function Approvals() {
  const qc = useQueryClient();
  const { data: approvals, isLoading } = useQuery({ queryKey: ['approvals'], queryFn: () => api.get<ApprovalRequest[]>('/approvals') });
  const { data: settings } = useQuery({ queryKey: ['dual-auth-settings'], queryFn: () => api.get<DualAuthSettings>('/approvals/settings') });

  const [decision, setDecision] = useState<{ approval: ApprovalRequest; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [settingsModal, setSettingsModal] = useState(false);
  const [form, setForm] = useState({ enabled: false, threshold: 50000 });

  const decide = useMutation({
    mutationFn: (d: { id: string; approve: boolean; note: string }) =>
      api.post<ApprovalRequest>(`/approvals/${d.id}/decision`, { decision: d.approve ? 'approve' : 'reject', note: d.note }),
    onSuccess: (r) => {
      setDecision(null); setNote('');
      setMsg(`Request ${r.status}`);
      setTimeout(() => setMsg(''), 2500);
      qc.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const execute = useMutation({
    mutationFn: (id: string) => api.post<{ ok: boolean; transactionId: string }>(`/approvals/${id}/execute`, {}),
    onSuccess: (r) => {
      setMsg(`Executed — transaction ${r.transactionId.slice(0, 10)}…`);
      setTimeout(() => setMsg(''), 2500);
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['wallets'] });
      qc.invalidateQueries({ queryKey: ['wallet-tx'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const saveSettings = useMutation({
    mutationFn: () => api.patch<DualAuthSettings>('/approvals/settings', form),
    onSuccess: () => { setSettingsModal(false); qc.invalidateQueries({ queryKey: ['dual-auth-settings'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const openSettings = () => {
    if (settings) setForm({ enabled: settings.enabled, threshold: settings.threshold });
    setSettingsModal(true);
  };

  // Hooks stay unconditional: the history table's state + pagination run
  // before the loading short-circuit (same hook count in every render).
  const [historyFilter, setHistoryFilter] = useState<'all' | ApprovalStatus>('all');
  const historyRows = (approvals ?? [])
    .filter(a => a.status !== 'pending' && (historyFilter === 'all' || a.status === historyFilter));
  const history = usePagedRows(historyRows, [historyFilter, historyRows.length]);

  if (isLoading) return <Spinner />;

  const pending = (approvals ?? []).filter(a => a.status === 'pending');
  const decided = (approvals ?? []).filter(a => a.status !== 'pending');

  return (
    <div>
      <PageHeader
        title="Approvals"
        subtitle="Dual authorization (maker/checker) for high-value operations."
        action={
          <button className="btn-ghost inline-flex items-center gap-1.5 !py-2 text-sm" onClick={openSettings}>
            <Settings className="h-4 w-4" strokeWidth={2} aria-hidden="true" /> Dual-auth settings
          </button>
        }
      />

      {msg && <div className="mb-4 rounded-xl bg-accent/10 px-4 py-2.5 text-sm text-accent">{msg}</div>}
      {error && (
        <div className="mb-4 flex items-center justify-between rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-500">
          <span>{error}</span>
          <button className="text-xs font-semibold" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      {settings && (
        <div className="card mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold">
              Dual authorization <Badge tone={settings.enabled ? 'green' : 'gray'}>{settings.enabled ? 'Active' : 'Off'}</Badge>
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {settings.enabled
                ? `Operations at or above ${fmtMoney(settings.threshold)} require approval before execution.`
                : 'Enable to require approval for operations above a threshold.'}
            </div>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="font-bold">Pending requests <span className="text-muted">({pending.length})</span></div>
        </div>
        {pending.length === 0 ? (
          <EmptyState icon="✓" title="Nothing awaiting approval" hint="High-value sends and conversions above your threshold appear here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Request</Th><Th>Kind</Th><Th>Amount</Th><Th>Requested</Th><Th>Actions</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {pending.map(a => (
                  <tr key={a.id}>
                    <Td className="font-medium">{a.summary}</Td>
                    <Td><Badge tone="blue">{a.kind.replace(/_/g, ' ')}</Badge></Td>
                    <Td className="font-semibold">{fmtMoney(a.amount, a.currency)}</Td>
                    <Td className="text-muted">{fmtDate(a.createdAt)}</Td>
                    <Td>
                      <div className="flex gap-2">
                        <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20"
                          onClick={() => { setDecision({ approval: a, approve: true }); setNote(''); }}>Approve</button>
                        <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-red-500/40 hover:text-red-500"
                          onClick={() => { setDecision({ approval: a, approve: false }); setNote(''); }}>Reject</button>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {decided.length > 0 && (
        <div className="card mt-6 overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <div className="font-bold">History</div>
            <div className="mt-2">
              <FilterPills
                label="History status filter"
                value={historyFilter}
                onChange={setHistoryFilter}
                options={[
                  { key: 'all' as const, label: 'All', count: decided.length },
                  ...(['approved', 'rejected', 'executed', 'cancelled'] as ApprovalStatus[])
                    .filter(s => decided.some(a => a.status === s))
                    .map(s => ({ key: s, label: s, count: decided.filter(a => a.status === s).length })),
                ]}
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Request</Th><Th>Status</Th><Th>Decided</Th><Th>Transaction</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {history.pageRows.map(a => (
                  <tr key={a.id}>
                    <Td className="font-medium">{a.summary}</Td>
                    <Td><StateBadge lifecycle="approval" state={a.status} /></Td>
                    <Td className="text-muted">{a.decidedAt ? fmtDate(a.decidedAt) : '—'}</Td>
                    <Td className="font-mono text-xs text-muted">{a.executedTransactionId ? `${a.executedTransactionId.slice(0, 12)}…` : '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {history.pageRows.length === 0 && (
              <div className="py-10 text-center text-sm text-muted">No records match this filter.</div>
            )}
          </div>
          <TablePager page={history.page} pageCount={history.pageCount} total={history.total} setPage={history.setPage} label="decisions" />
        </div>
      )}

      {/* Approve / reject modal */}
      <Modal open={!!decision} onClose={() => setDecision(null)} title={decision?.approve ? 'Approve request' : 'Reject request'}>
        {decision && (
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); decide.mutate({ id: decision.approval.id, approve: decision.approve, note }); }} className="space-y-4">
            <div className="rounded-[10px] bg-raised p-4 text-sm">
              <div className="font-semibold">{decision.approval.summary}</div>
              <div className="mt-1 text-muted">{fmtMoney(decision.approval.amount, decision.approval.currency)} · {decision.approval.kind.replace(/_/g, ' ')}</div>
            </div>
            <div>
              <label className="label">Note (optional)</label>
              <input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="Reason for this decision" />
            </div>
            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setDecision(null)}>Cancel</button>
              <button className={`btn-primary ${decision.approve ? '' : '!bg-red-500/80 hover:!bg-red-500'}`} disabled={decide.isPending}>
                {decide.isPending ? 'Working…' : decision.approve ? 'Approve' : 'Reject'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Settings modal */}
      <Modal open={settingsModal} onClose={() => setSettingsModal(false)} title="Dual authorization settings">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); saveSettings.mutate(); }} className="space-y-4">
          <label className="flex items-center justify-between gap-3 rounded-[10px] bg-raised p-4">
            <span>
              <span className="block text-sm font-semibold">Require dual authorization</span>
              <span className="text-xs text-muted">High-value operations queue for approval instead of executing immediately.</span>
            </span>
            <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${form.enabled ? 'bg-accent' : 'border border-border bg-surface'}`}>
              <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${form.enabled ? 'left-6' : 'left-1'}`} />
              <input type="checkbox" className="absolute inset-0 cursor-pointer opacity-0" checked={form.enabled}
                onChange={e => setForm({ ...form, enabled: e.target.checked })} />
            </span>
          </label>
          <div>
            <label className="label">Approval threshold</label>
            <input className="input" type="number" min={0} step="any" value={form.threshold}
              onChange={e => setForm({ ...form, threshold: Number(e.target.value) })} required />
            <div className="mt-1 text-xs text-muted">Operations at or above this amount require approval.</div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setSettingsModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={saveSettings.isPending}>{saveSettings.isPending ? 'Saving…' : 'Save settings'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
