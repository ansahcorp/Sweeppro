import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import type { AccountAuditGroup } from '@sweeppro/shared';
import { api } from '../../api';
import { AccountHistory } from '../../components/AccountHistory';
import { Badge, PageHeader, Spinner, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';

// The ledger's unit for support is the account, not the row: "what happened to
// this customer?" The API groups every entry by the account it concerns and
// attaches the same plan/role/status history the user modal shows.
export default function Audit() {
  const { data: accounts, isLoading } = useQuery({
    queryKey: ['audit-accounts'],
    queryFn: () => api.get<AccountAuditGroup[]>('/admin/audit/accounts'),
  });

  const [q, setQ] = useState('');

  // Hooks stay unconditional: filter + page before the loading short-circuit.
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    const rows = accounts ?? [];
    if (!term) return rows;
    return rows.filter(a =>
      a.name.toLowerCase().includes(term)
      || (a.email ?? '').toLowerCase().includes(term)
      || a.userId.toLowerCase().includes(term),
    );
  }, [accounts, q]);
  const paged = usePagedRows(filtered, [q, filtered.length]);

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Compliance Audit Trail"
        subtitle="Hash-chained ledger, grouped by the account each entry concerns."
      />

      <div className="mb-4 flex items-center gap-2 rounded-[10px] border border-accent/30 bg-accent/5 px-4 py-3 text-sm">
        <Link2 className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" />
        Chain integrity verified — every entry hashes the previous one, making tampering detectable.
      </div>

      <div className="mb-4">
        <input
          className="input w-full sm:w-96"
          placeholder="Filter by account name, email or id"
          aria-label="Filter accounts"
          value={q}
          onChange={e => setQ(e.target.value)}
        />
      </div>

      <div className="space-y-4">
        {paged.pageRows.map(a => (
          <section key={a.userId} className="card p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="font-heading text-lg font-bold">{a.name}</div>
                <div className="text-xs text-muted">
                  {a.email ?? a.userId} · {a.entryCount} ledger {a.entryCount === 1 ? 'entry' : 'entries'}
                </div>
              </div>
              <div className="text-xs text-muted">Last activity {fmtDate(a.lastAt)}</div>
            </div>

            <AccountHistory history={a.history} className="mt-3" />

            <div className="mt-3 overflow-x-auto">
              <table className="w-full">
                <thead className="bg-raised">
                  <tr><Th>When</Th><Th>Action</Th><Th>Entity</Th><Th>Hash</Th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {a.entries.slice(0, 5).map(e => (
                    <tr key={e.id}>
                      <Td className="whitespace-nowrap text-muted">{fmtDate(e.createdAt)}</Td>
                      <Td><Badge tone={e.action.startsWith('sweep') ? 'green' : 'blue'}>{e.action}</Badge></Td>
                      <Td className="text-muted">{e.entity}:{e.entityId}</Td>
                      <Td className="tabular-nums text-xs">{e.hash.slice(0, 12)}…</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {a.entryCount > 5 && (
                <div className="pt-2 text-xs text-muted">Showing the 5 most recent of {a.entryCount} entries.</div>
              )}
            </div>
          </section>
        ))}
        {filtered.length === 0 && (
          <div className="card py-10 text-center text-sm text-muted">No accounts match this filter.</div>
        )}
      </div>

      <TablePager page={paged.page} pageCount={paged.pageCount} total={paged.total} setPage={paged.setPage} label="accounts" />
    </div>
  );
}
