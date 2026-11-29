import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TeamMember } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, FilterPills, Modal, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';

const ROLE_DESC = {
  owner: 'Full access — manages team, billing, and all settings',
  treasurer: 'Can configure sweep rules and execute sweeps',
  analyst: 'Read-only analytics, reports, and monitoring',
  viewer: 'Dashboard and portfolio visibility only',
} as const;

const ROLE_TONE = { owner: 'green', treasurer: 'blue', analyst: 'gold', viewer: 'gray' } as const;

export default function Team() {
  const qc = useQueryClient();
  const { data: members, isLoading } = useQuery({ queryKey: ['team'], queryFn: () => api.get<TeamMember[]>('/team') });

  const [inviteModal, setInviteModal] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', role: 'analyst' as TeamMember['role'] });
  const [error, setError] = useState('');

  const invite = useMutation({
    mutationFn: () => api.post<TeamMember>('/team', form),
    onSuccess: () => { setInviteModal(false); setForm({ name: '', email: '', role: 'analyst' }); setError(''); qc.invalidateQueries({ queryKey: ['team'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: TeamMember['role'] }) => api.patch(`/team/${id}`, { role }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team'] }),
    onError: (e: Error) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/team/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team'] }),
    onError: (e: Error) => setError(e.message),
  });

  const submit = (e: FormEvent) => { e.preventDefault(); invite.mutate(); };

  // Roster table: role filter pills + truncated to 20 members per display.
  const [roleFilter, setRoleFilter] = useState<'all' | TeamMember['role']>('all');
  const rosterRows = (members ?? []).filter(m => roleFilter === 'all' || m.role === roleFilter);
  const roster = usePagedRows(rosterRows, [roleFilter, rosterRows.length]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Team"
        subtitle="Invite teammates, assign roles, and manage access to your organization's treasury workspace."
        action={<button className="btn-primary" onClick={() => { setError(''); setInviteModal(true); }}>+ Invite member</button>}
      />

      {error && <div className="mb-4 rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-500">{error}</div>}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Team Members" value={String(members?.length ?? 0)} icon="☰" />
        <StatCard label="Active" value={String(members?.filter(m => m.status === 'active').length ?? 0)} icon="✓" />
        <StatCard label="Pending Invites" value={String(members?.filter(m => m.status === 'invited').length ?? 0)} icon="✉" />
      </div>

      <div className="card overflow-hidden">
        <div className="border-b border-border px-5 py-3">
          <FilterPills
            label="Role filter"
            value={roleFilter}
            onChange={setRoleFilter}
            options={[
              { key: 'all' as const, label: 'All', count: members?.length ?? 0 },
              { key: 'owner', label: 'Owner', count: (members ?? []).filter(m => m.role === 'owner').length },
              { key: 'treasurer', label: 'Treasurer', count: (members ?? []).filter(m => m.role === 'treasurer').length },
              { key: 'analyst', label: 'Analyst', count: (members ?? []).filter(m => m.role === 'analyst').length },
              { key: 'viewer', label: 'Viewer', count: (members ?? []).filter(m => m.role === 'viewer').length },
            ]}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Member</Th><Th>Email</Th><Th>Role</Th><Th>Invited</Th><Th>Status</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {roster.pageRows.map(m => (
                <tr key={m.id} className="hover:bg-raised/50">
                  <Td>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-raised text-xs font-bold">
                        {m.name.split(' ').map(n => n[0]).join('')}
                      </div>
                      <span className="font-medium">{m.name}</span>
                    </div>
                  </Td>
                  <Td className="text-muted">{m.email}</Td>
                  <Td>
                    <span className="block w-32 text-xs [&>div>button]:!rounded-lg [&>div>button]:!px-2 [&>div>button]:!py-1 [&>div>button]:font-semibold [&>div>button]:disabled:opacity-60">
                      <Combobox
                        value={m.role}
                        disabled={m.role === 'owner'}
                        onChange={v => changeRole.mutate({ id: m.id, role: v as TeamMember['role'] })}
                        ariaLabel={`Role for ${m.name}`}
                        options={[
                          ...(['treasurer', 'analyst', 'viewer'] as const).map(r => ({ value: r, label: r })),
                          ...(m.role === 'owner' ? [{ value: 'owner', label: 'owner' }] : []),
                        ]}
                      />
                    </span>
                  </Td>
                  <Td className="text-muted">{fmtDate(m.invitedAt)}</Td>
                  <Td><StateBadge lifecycle="teamMember" state={m.status} /></Td>
                  <Td className="text-right">
                    {m.role !== 'owner' && (
                      <button className="text-sm text-muted hover:text-red-500" onClick={() => remove.mutate(m.id)}>Remove</button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {roster.pageRows.length === 0 && (
            <div className="py-10 text-center text-sm text-muted">No members match this filter.</div>
          )}
        </div>
        <TablePager page={roster.page} pageCount={roster.pageCount} total={roster.total} setPage={roster.setPage} label="members" />
      </div>

      {/* Role descriptions */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(ROLE_DESC).map(([role, desc]) => (
          <div key={role} className="card p-4">
            <Badge tone={ROLE_TONE[role as keyof typeof ROLE_TONE]}>{role}</Badge>
            <p className="mt-2 text-xs leading-relaxed text-muted">{desc}</p>
          </div>
        ))}
      </div>

      <Modal open={inviteModal} onClose={() => setInviteModal(false)} title="Invite team member">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label">Full name</label>
            <input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required />
          </div>
          <div>
            <label className="label">Work email</label>
            <input className="input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required />
          </div>
          <div>
            <label className="label">Role</label>
            <Combobox
              value={form.role}
              onChange={v => setForm({ ...form, role: v as TeamMember['role'] })}
              ariaLabel="Role"
              options={[
                { value: 'treasurer', label: 'Treasurer', hint: 'sweeps & rules' },
                { value: 'analyst', label: 'Analyst', hint: 'analytics & reports' },
                { value: 'viewer', label: 'Viewer', hint: 'read-only' },
              ]}
            />
          </div>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setInviteModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={invite.isPending}>{invite.isPending ? 'Sending…' : 'Send invitation'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
