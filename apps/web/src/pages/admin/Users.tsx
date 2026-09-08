import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { User, UserActivity } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, Td, Th, fmtDate, fmtMoney } from '../../components/ui';

const ROLE_LABEL = { user: 'User', liquidity_manager: 'Liquidity Manager', admin: 'Admin', auditor: 'Auditor' } as Record<string, string>;

export default function AdminUsers() {
  const qc = useQueryClient();
  const { data: users, isLoading } = useQuery({ queryKey: ['admin-users'], queryFn: () => api.get<User[]>('/admin/users') });
  const { data: rolesData } = useQuery({ queryKey: ['admin-roles'], queryFn: () => api.get<{ roles: { id: string; name: string }[] }>('/admin/roles') });
  const roleOptions = rolesData?.roles ?? [];

  const [detail, setDetail] = useState<User | null>(null);
  const [activity, setActivity] = useState<UserActivity | null>(null);
  const [tempPw, setTempPw] = useState<string | null>(null);
  const [bulkModal, setBulkModal] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkResult, setBulkResult] = useState<{ created: number; skipped: string[] } | null>(null);

  const toggleStatus = useMutation({
    mutationFn: (u: User) => api.patch(`/admin/users/${u.id}`, { status: u.status === 'active' ? 'suspended' : 'active' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-users'] }),
  });

  const setRole = useMutation({
    mutationFn: ({ u, role }: { u: User; role: string }) => api.patch(`/admin/users/${u.id}`, { role }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-users'] }),
  });

  const openDetail = (u: User) => {
    setDetail(u); setTempPw(null); setActivity(null);
    api.get<UserActivity>(`/admin/users/${u.id}`).then(setActivity).catch(() => {});
  };

  const resetPw = useMutation({
    mutationFn: (id: string) => api.post<{ temporaryPassword: string }>(`/admin/users/${id}/reset-password`, {}),
    onSuccess: r => setTempPw(r.temporaryPassword),
  });

  const unlock = useMutation({
    mutationFn: (id: string) => api.post(`/admin/users/${id}/unlock`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-users'] }); setDetail(null); },
  });

  const bulkImport = useMutation({
    mutationFn: (rows: unknown) => api.post<{ created: unknown[]; skipped: string[] }>('/admin/users/bulk', { rows }),
    onSuccess: r => {
      setBulkResult({ created: r.created.length, skipped: r.skipped });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (e: Error) => setBulkResult({ created: 0, skipped: [e.message] }),
  });

  const parseBulk = (text: string) =>
    text.trim().split('\n').filter(Boolean).map(line => {
      const [name, email, role, organization] = line.split(',').map(s => s.trim());
      return { name, email, role: role || 'user', organization };
    });

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="User Management"
        subtitle="All platform users, accounts, access, recovery, and bulk operations."
        action={<button className="btn-primary" onClick={() => { setBulkResult(null); setBulkText(''); setBulkModal(true); }}>⇪ Bulk import</button>}
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Active Accounts" value={String(users?.filter(u => u.status === 'active').length ?? 0)} icon="✓" />
        <StatCard label="Suspended" value={String(users?.filter(u => u.status === 'suspended').length ?? 0)} icon="⚠" />
        <StatCard label="Total Users" value={String(users?.length ?? 0)} icon="☰" />
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Name</Th><Th>Email</Th><Th>Organization</Th><Th>Role</Th><Th>Joined</Th><Th>Status</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {users?.map(u => (
                <tr key={u.id} className="hover:bg-raised/50">
                  <Td className="cursor-pointer font-medium" >{u.name}</Td>
                  <Td className="text-muted">{u.email}</Td>
                  <Td>{u.organization}</Td>
                  <Td>
                    <select className="rounded-lg border border-border bg-raised px-2 py-1 text-xs font-semibold"
                      value={u.role} onChange={e => setRole.mutate({ u, role: e.target.value })}>
                      {roleOptions.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </Td>
                  <Td className="text-muted">{fmtDate(u.createdAt)}</Td>
                  <Td>
                    <button onClick={() => toggleStatus.mutate(u)}>
                      <Badge tone={u.status === 'active' ? 'green' : 'red'}>{u.status}</Badge>
                    </button>
                  </Td>
                  <Td>
                    <button className="text-sm font-semibold text-accent hover:underline" onClick={() => openDetail(u)}>Details</button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* User detail modal */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail ? `${detail.name} — ${detail.organization}` : ''}>
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Email', detail.email],
                ['Role', ROLE_LABEL[detail.role] ?? detail.role],
                ['Status', detail.status],
                ['Joined', fmtDate(detail.createdAt)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-raised px-3 py-2">
                  <div className="text-xs text-muted">{k}</div><div className="font-semibold">{v}</div>
                </div>
              ))}
            </div>

            {activity && (
              <div className="grid grid-cols-3 gap-3">
                {[
                  ['Logins (30d)', String(activity.loginCount30d)],
                  ['Sweeps (30d)', String(activity.sweeps30d)],
                  ['Volume (30d)', fmtMoney(activity.volume30d)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-raised px-3 py-2 text-center">
                    <div className="text-xs text-muted">{k}</div><div className="font-bold">{v}</div>
                  </div>
                ))}
              </div>
            )}

            {activity?.events.length ? (
              <div>
                <div className="mb-2 font-bold">Recent activity</div>
                <div className="space-y-1.5">
                  {activity.events.map((e, i) => (
                    <div key={i} className="flex justify-between rounded-xl bg-raised px-3 py-2 text-xs">
                      <span className="font-semibold">{e.action}</span>
                      <span className="text-muted">{e.ip} · {fmtDate(e.at)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {tempPw ? (
              <div className="rounded-xl bg-accent/10 px-3 py-2">
                <div className="text-xs text-muted">Temporary password (share securely):</div>
                <div className="font-mono font-bold text-accent">{tempPw}</div>
              </div>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn-ghost" onClick={() => resetPw.mutate(detail.id)}>Reset password</button>
              {detail.status === 'suspended' && (
                <button className="btn-ghost" onClick={() => unlock.mutate(detail.id)}>Unlock account</button>
              )}
              <button className="btn-primary" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk import modal */}
      <Modal open={bulkModal} onClose={() => setBulkModal(false)} title="Bulk user import">
        <div className="space-y-4 text-sm">
          <p className="text-muted">One user per line: <code className="rounded bg-raised px-1.5">Name, email, role, organization</code></p>
          <textarea
            className="input min-h-36 font-mono text-xs"
            value={bulkText}
            onChange={e => setBulkText(e.target.value)}
            placeholder={'Jane Smith, jane@corp.com, user, Acme Corp\nBob Manager, bob@fund.com, liquidity_manager, Capital Desk'}
          />
          {bulkResult && (
            <div className={`rounded-xl px-3 py-2 text-sm ${bulkResult.created > 0 ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>
              Created {bulkResult.created} users
              {bulkResult.skipped.length > 0 && <> · skipped: {bulkResult.skipped.join(', ')}</>}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setBulkModal(false)}>Close</button>
            <button className="btn-primary" disabled={!bulkText.trim() || bulkImport.isPending}
              onClick={() => bulkImport.mutate(parseBulk(bulkText))}>
              {bulkImport.isPending ? 'Importing…' : 'Import users'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
