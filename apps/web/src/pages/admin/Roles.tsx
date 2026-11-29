import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { PermissionDef, RoleDef } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner } from '../../components/ui';

export default function Roles() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => api.get<{ roles: RoleDef[]; permissions: PermissionDef[] }>('/admin/roles'),
  });
  const [createModal, setCreateModal] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perms, setPerms] = useState<string[]>([]);
  const [error, setError] = useState('');

  const create = useMutation({
    mutationFn: () => api.post('/admin/roles', { name, description, permissions: perms }),
    onSuccess: () => { setCreateModal(false); setName(''); setDescription(''); setPerms([]); setError(''); qc.invalidateQueries({ queryKey: ['admin-roles'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const updatePerms = useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: string[] }) => api.patch(`/admin/roles/${id}`, { permissions }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-roles'] }),
  });

  const removeRole = useMutation({
    mutationFn: (id: string) => api.del(`/admin/roles/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-roles'] }),
    onError: (e: Error) => setError(e.message),
  });

  if (isLoading || !data) return <Spinner />;

  const categories = [...new Set(data.permissions.map(p => p.category))];
  const togglePerm = (roleId: string, key: string, current: string[]) => {
    const next = current.includes(key) ? current.filter(k => k !== key) : [...current, key];
    updatePerms.mutate({ id: roleId, permissions: next });
  };

  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };

  return (
    <div>
      <PageHeader
        title="Roles & Permissions"
        subtitle="Role management, permission matrix, and custom permission sets."
        action={<button className="btn-primary" onClick={() => setCreateModal(true)}>+ Custom role</button>}
      />

      {error && <div className="mb-4 rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-500">{error}</div>}

      {/* Role cards */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.roles.map(r => (
          <div key={r.id} className="card p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold">{r.name}</h3>
                  {r.builtIn && <Badge tone="blue">built-in</Badge>}
                </div>
                <p className="mt-1 text-sm text-muted">{r.description}</p>
                <div className="mt-2 text-xs text-muted">{r.userCount} assigned user{r.userCount !== 1 ? 's' : ''} · {r.permissions.length} permissions</div>
              </div>
              {!r.builtIn && (
                <button className="text-sm text-muted hover:text-red-500" onClick={() => removeRole.mutate(r.id)}>Delete</button>
              )}
            </div>
            {/* Permission matrix */}
            <div className="mt-4 space-y-2">
              {categories.map(cat => (
                <div key={cat}>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{cat}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {data.permissions.filter(p => p.category === cat).map(p => {
                      const has = r.permissions.includes(p.key);
                      return (
                        <button
                          key={p.key}
                          disabled={r.builtIn}
                          title={r.builtIn ? 'Built-in roles are fixed' : has ? 'Remove permission' : 'Grant permission'}
                          onClick={() => togglePerm(r.id, p.key, r.permissions)}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                            has ? 'bg-accent/10 text-accent' : 'bg-raised text-muted'
                          } ${r.builtIn ? 'cursor-default opacity-70' : 'hover:ring-1 hover:ring-accent/40'}`}>
                          {has && <Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />}{p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Create role modal */}
      <Modal open={createModal} onClose={() => setCreateModal(false)} title="Create custom role">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label">Role name</label>
            <input className="input" value={name} onChange={e => setName(e.target.value)} required placeholder="e.g. Treasury Analyst" />
          </div>
          <div>
            <label className="label">Description</label>
            <input className="input" value={description} onChange={e => setDescription(e.target.value)} placeholder="What this role can do" />
          </div>
          <div>
            <label className="label">Permissions</label>
            <div className="max-h-56 space-y-2 overflow-y-auto rounded-[10px] bg-raised p-3">
              {categories.map(cat => (
                <div key={cat}>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{cat}</div>
                  <div className="space-y-1">
                    {data.permissions.filter(p => p.category === cat).map(p => (
                      <label key={p.key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className="h-4 w-4 accent-emerald-500" checked={perms.includes(p.key)}
                          onChange={e => setPerms(e2 => e.target.checked ? [...e2, p.key] : e2.filter(k => k !== p.key))} />
                        {p.label}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-1 text-xs text-muted">{perms.length} selected · role appears in user role assignment immediately</div>
          </div>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setCreateModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create role'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
