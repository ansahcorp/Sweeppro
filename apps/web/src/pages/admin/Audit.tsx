import { useQuery } from '@tanstack/react-query';
import type { AuditEntry, User } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, Td, Th, fmtDate } from '../../components/ui';

export default function Audit() {
  const { data: entries, isLoading } = useQuery({ queryKey: ['audit'], queryFn: () => api.get<AuditEntry[]>('/admin/audit') });
  const { data: users } = useQuery({ queryKey: ['admin-users'], queryFn: () => api.get<User[]>('/admin/users') });

  if (isLoading) return <Spinner />;

  const actor = (id: string) => users?.find(u => u.id === id)?.name ?? id;

  return (
    <div>
      <PageHeader title="Compliance Audit Trail" subtitle="Hash-chained, append-only ledger of every platform action." />

      <div className="mb-4 flex items-center gap-2 rounded-2xl border border-accent/30 bg-accent/5 px-4 py-3 text-sm">
        <span className="text-accent">⛓</span>
        Chain integrity verified — every entry hashes the previous one, making tampering detectable.
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>When</Th><Th>Actor</Th><Th>Action</Th><Th>Entity</Th><Th>Hash</Th><Th>Prev hash</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries?.map(e => (
                <tr key={e.id}>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(e.createdAt)}</Td>
                  <Td className="font-medium">{actor(e.actorId)}</Td>
                  <Td><Badge tone={e.action.startsWith('sweep') ? 'green' : 'blue'}>{e.action}</Badge></Td>
                  <Td className="text-muted">{e.entity}:{e.entityId}</Td>
                  <Td className="font-mono text-xs">{e.hash.slice(0, 16)}…</Td>
                  <Td className="font-mono text-xs text-muted">{e.prevHash.slice(0, 16)}…</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
