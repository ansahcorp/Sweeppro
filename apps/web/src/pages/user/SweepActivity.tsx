import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BankAccount, Portfolio, SweepRule, SweepTransaction } from '@sweeppro/shared';
import { sweepLifecycle } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, FilterPills, LoadMoreFooter, Modal, PageHeader, Spinner, Td, Th, fmtDate, fmtMoney } from '../../components/ui';
import { StateBadge, lifecycleMeta } from '../../components/StateBadge';

/** Sweep status ledger: every sweep transaction with its lifecycle state,
 *  cursor-paginated from GET /api/sweeps. Failed sweeps can be retried or
 *  cancelled from the detail modal (same actions as the live monitor). */
export default function SweepActivity() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'all' | SweepTransaction['status']>('all');
  const [detail, setDetail] = useState<SweepTransaction | null>(null);

  const { data: pages, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['sweeps-paged'],
    queryFn: ({ pageParam }) => api.get<{ data: SweepTransaction[]; nextCursor?: string; total: number }>(
      `/sweeps?limit=20${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const sweeps = pages?.pages.flatMap(p => p.data) ?? [];
  const total = pages?.pages[0]?.total ?? 0;

  const { data: accountsPage } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<{ data: BankAccount[] }>('/accounts?limit=100') });
  const accounts = accountsPage?.data ?? [];
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  const { data: rules } = useQuery({ queryKey: ['rules'], queryFn: () => api.get<SweepRule[]>('/rules') });

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'retry' | 'cancel' }) =>
      api.post<SweepTransaction>(`/sweeps/${id}/${action}`, {}),
    onSuccess: () => {
      setDetail(null);
      qc.invalidateQueries({ queryKey: ['sweeps-paged'] });
      qc.invalidateQueries({ queryKey: ['monitor'] });
    },
  });

  const rows = sweeps.filter(t => statusFilter === 'all' || t.status === statusFilter);
  const statusOptions = [
    { key: 'all' as const, label: 'All', count: total },
    ...sweepLifecycle.stateList.map(k => ({
      key: k as SweepTransaction['status'],
      label: lifecycleMeta('sweep', k).label,
      count: sweeps.filter(t => t.status === k).length,
    })),
  ];

  /** Funds leave the bank account when the sweep deploys (swept_out) and
   *  return to it at settlement (returned/earned) — same in/out convention
   *  as the Settlements ledger and the mock. */
  const dirText = (status: SweepTransaction['status']) =>
    status === 'swept_out' ? 'Out — deployed to portfolio' :
    status === 'returned' || status === 'earned' ? 'In — returned to account' :
    status === 'pending' ? 'Scheduled' : '—';
  const direction = (status: SweepTransaction['status']) => {
    if (status === 'swept_out') return <Badge tone="blue">Out</Badge>;
    if (status === 'returned' || status === 'earned') return <Badge tone="green">In</Badge>;
    if (status === 'pending') return <Badge tone="gray">Scheduled</Badge>;
    return <span className="text-muted">—</span>;
  };

  const accountLabel = (id: string) => {
    const a = accounts.find(x => x.id === id);
    return a ? `${a.institutionName} ••${a.mask}` : id;
  };
  const portfolioLabel = (id: string) => portfolios?.find(p => p.id === id)?.name ?? id;
  const ruleLabel = (id?: string) => (id ? rules?.find(r => r.id === id)?.name ?? id : 'Manual');

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Sweep Activity"
        subtitle="Status of every sweep — scheduled, manual, returned and failed."
      />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <span className="font-bold">Sweep transactions</span>
          <FilterPills label="Status filter" value={statusFilter} onChange={setStatusFilter} options={statusOptions} />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>ID</Th><Th>Amount</Th><Th>Direction</Th><Th>Interest</Th><Th>Account</Th><Th>Portfolio</Th><Th>Rule</Th><Th>Status</Th><Th>Swept out</Th><Th>Returned</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map(t => (
                <tr key={t.id} className="cursor-pointer hover:bg-raised/50" onClick={() => setDetail(t)}>
                  <Td className="tabular-nums text-xs">{t.id}</Td>
                  <Td className="font-semibold">{fmtMoney(t.amount)}</Td>
                  <Td>{direction(t.status)}</Td>
                  <Td className="text-muted">{t.interestAmount ? fmtMoney(t.interestAmount, 'USD', 2) : '—'}</Td>
                  <Td className="text-muted">{accountLabel(t.accountId)}</Td>
                  <Td className="text-muted">{portfolioLabel(t.portfolioId)}</Td>
                  <Td className="text-muted">{ruleLabel(t.ruleId)}</Td>
                  <Td><StateBadge lifecycle="sweep" state={t.status} /></Td>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(t.sweptOutAt)}</Td>
                  <Td className="whitespace-nowrap text-muted">{t.returnedAt ? fmtDate(t.returnedAt) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="py-10 text-center text-sm text-muted">No sweep transactions yet — they appear here after the first sweep runs.</div>
          )}
        </div>
        <LoadMoreFooter
          shown={sweeps.length}
          total={total}
          hasMore={!!hasNextPage}
          loading={isFetchingNextPage}
          onLoadMore={() => fetchNextPage()}
        />
      </div>

      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail ? `Sweep ${detail.id}` : ''}>
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Amount', fmtMoney(detail.amount)],
                ['Direction', dirText(detail.status)],
                ['Interest', detail.interestAmount ? fmtMoney(detail.interestAmount, 'USD', 2) : '—'],
                ['Account', accountLabel(detail.accountId)],
                ['Portfolio', portfolioLabel(detail.portfolioId)],
                ['Rule', ruleLabel(detail.ruleId)],
                ['Status', lifecycleMeta('sweep', detail.status).label],
                ['Swept out', fmtDate(detail.sweptOutAt)],
                ['Returned', detail.returnedAt ? fmtDate(detail.returnedAt) : '—'],
              ].map(([k, v]) => (
                <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                  <div className="text-xs text-muted">{k}</div>
                  <div className="font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <div className="rounded-[10px] bg-raised px-3 py-2 tabular-nums text-xs text-muted break-all">hash {detail.hash}</div>
            {(detail.status === 'failed' || detail.status === 'swept_out') && (
              <div className="flex justify-end gap-2">
                {detail.status === 'failed' && (
                  <button className="btn-primary" disabled={act.isPending} onClick={() => act.mutate({ id: detail.id, action: 'retry' })}>
                    Retry sweep
                  </button>
                )}
                <button className="btn-ghost !text-bad" disabled={act.isPending} onClick={() => act.mutate({ id: detail.id, action: 'cancel' })}>
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
