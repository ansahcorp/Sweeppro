import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Beneficiary } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, EmptyState, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'NGN', 'SGD'];

export default function Beneficiaries() {
  const qc = useQueryClient();
  const { data: list, isLoading } = useQuery({ queryKey: ['beneficiaries'], queryFn: () => api.get<Beneficiary[]>('/beneficiaries') });

  const [modal, setModal] = useState<{ mode: 'add' | 'edit'; item?: Beneficiary } | null>(null);
  const [form, setForm] = useState({ name: '', identifier: '', institution: '', currency: 'USD' });
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  const create = useMutation({
    mutationFn: (b: typeof form) => api.post<Beneficiary>('/beneficiaries', b),
    onSuccess: () => { setModal(null); flash('Beneficiary added'); qc.invalidateQueries({ queryKey: ['beneficiaries'] }); },
    onError: (e: Error) => setError(e.message),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; body: Partial<Beneficiary> }) => api.patch<Beneficiary>(`/beneficiaries/${v.id}`, v.body),
    onSuccess: () => { setModal(null); flash('Saved'); qc.invalidateQueries({ queryKey: ['beneficiaries'] }); },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/beneficiaries/${id}`),
    onSuccess: () => { flash('Removed'); qc.invalidateQueries({ queryKey: ['beneficiaries'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const rows = usePagedRows(list ?? [], [list]);

  const flash = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 2500); };

  const openAdd = () => { setForm({ name: '', identifier: '', institution: '', currency: 'USD' }); setModal({ mode: 'add' }); };
  const openEdit = (b: Beneficiary) => {
    setForm({ name: b.name, identifier: b.identifier, institution: b.institution ?? '', currency: b.currency });
    setModal({ mode: 'edit', item: b });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault(); setError('');
    if (modal?.mode === 'add') create.mutate(form);
    else if (modal?.item) update.mutate({ id: modal.item.id, body: form });
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Beneficiaries"
        subtitle="Approved payees for wallet sends — with verification status."
        action={
          <div className="flex gap-2">
            <a className="btn-ghost !py-2 text-sm" href="/api/export/beneficiaries.csv" title="Download CSV export">⭳ Export CSV</a>
            <button className="btn-primary !py-2 text-sm" onClick={openAdd}>+ Add beneficiary</button>
          </div>
        }
      />

      {msg && <div className="mb-4 rounded-xl bg-accent/10 px-4 py-2.5 text-sm text-accent">{msg}</div>}

      <div className="card overflow-hidden">
        {(list ?? []).length === 0 ? (
          <EmptyState icon="◎" title="No beneficiaries yet" hint="Add payees so wallet sends can pick them from a verified address book." />
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Name</Th><Th>Account / IBAN</Th><Th>Institution</Th><Th>Currency</Th><Th>Status</Th><Th>Added</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.pageRows.map(b => (
                  <tr key={b.id}>
                    <Td className="font-medium">{b.name}</Td>
                    <Td className="font-mono text-xs">{b.identifier}</Td>
                    <Td>{b.institution ?? '—'}</Td>
                    <Td><Badge tone="blue">{b.currency}</Badge></Td>
                    <Td>
                      {b.verified
                        ? <Badge tone="green">Verified</Badge>
                        : <button className="badge bg-gold-500/10 text-gold-500 hover:bg-gold-500/20" title="Mark as verified after checking details"
                            onClick={() => update.mutate({ id: b.id, body: { verified: true } })}>Unverified — mark</button>}
                    </Td>
                    <Td className="text-muted">{fmtDate(b.createdAt)}</Td>
                    <Td>
                      <div className="flex justify-end gap-2">
                        <button className="text-xs font-semibold text-muted hover:text-accent" onClick={() => openEdit(b)}>Edit</button>
                        <button className="text-xs font-semibold text-muted hover:text-red-500" onClick={() => remove.mutate(b.id)}>Delete</button>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={rows.page} pageCount={rows.pageCount} total={rows.total} setPage={rows.setPage} label="beneficiaries" />
          </>
        )}
      </div>

      <Modal open={!!modal} onClose={() => setModal(null)} title={modal?.mode === 'edit' ? 'Edit beneficiary' : 'Add beneficiary'}>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label">Name</label>
            <input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Payee name" required />
          </div>
          <div>
            <label className="label">Account number / IBAN / wallet address</label>
            <input className="input font-mono" value={form.identifier} onChange={e => setForm({ ...form, identifier: e.target.value })} required minLength={4} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Institution (optional)</label>
              <input className="input" value={form.institution} onChange={e => setForm({ ...form, institution: e.target.value })} placeholder="Bank or provider" />
            </div>
            <div>
              <label className="label">Currency</label>
              <Combobox
                value={form.currency}
                onChange={v => setForm({ ...form, currency: v })}
                ariaLabel="Currency"
                options={CURRENCIES.map(c => ({ value: c, label: c }))}
              />
            </div>
          </div>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModal(null)}>Cancel</button>
            <button className="btn-primary" disabled={create.isPending || update.isPending}>
              {create.isPending || update.isPending ? 'Saving…' : modal?.mode === 'edit' ? 'Save changes' : 'Add beneficiary'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
