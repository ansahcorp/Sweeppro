import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TeamMember } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, Td, Th, fmtDate } from '../../components/ui';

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
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Member</Th><Th>Email</Th><Th>Role</Th><Th>Invited</Th><Th>Status</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {members?.map(m => (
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
                    <select
                      className="rounded-lg border border-border bg-raised px-2 py-1 text-xs font-semibold disabled:opacity-60"
                      value={m.role} disabled={m.role === 'owner'}
                      onChange={e => changeRole.mutate({ id: m.id, role: e.target.value as TeamMember['role'] })}>
                      {(['treasurer', 'analyst', 'viewer'] as const).map(r => <option key={r} value={r}>{r}</option>)}
                      {m.role === 'owner' && <option value="owner">owner</option>}
                    </select>
                  </Td>
                  <Td className="text-muted">{fmtDate(m.invitedAt)}</Td>
                  <Td><Badge tone={m.status === 'active' ? 'green' : 'gold'}>{m.status}</Badge></Td>
                  <Td className="text-right">
                    {m.role !== 'owner' && (
                      <button className="text-sm text-muted hover:text-red-500" onClick={() => remove.mutate(m.id)}>Remove</button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
            <select className="input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value as TeamMember['role'] })}>
              <option value="treasurer">Treasurer — sweeps & rules</option>
              <option value="analyst">Analyst — analytics & reports</option>
              <option value="viewer">Viewer — read-only</option>
            </select>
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
