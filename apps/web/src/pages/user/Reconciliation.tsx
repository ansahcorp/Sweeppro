import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ReconciliationException, ReconciliationExceptionStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { reconciliationLifecycle } from '@sweeppro/shared';
import { StateBadge } from '../../components/StateBadge';
import {
  Badge, EmptyState, FilterPills, Modal, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, fmtMoneyShort, usePagedRows,
} from '../../components/ui';
import { GlassChartCard, GlassTooltip, chartGrid, chartAxisProps, compactNum } from '../../components/charts';

/** Follow-up statuses the shared lifecycle permits — the same table the API
 *  enforces, so a dead button can never appear (or a legal one go missing). */
const nextStatuses = (status: ReconciliationExceptionStatus): ReconciliationExceptionStatus[] =>
  reconciliationLifecycle.actions(status).map(a => a.to);

const ACTION_COPY: Partial<Record<ReconciliationExceptionStatus, { verb: string; prompt: string; danger?: boolean }>> = {
  in_review: { verb: 'Start review', prompt: 'Mark as in review for closer inspection.' },
  resolved: { verb: 'Resolve', prompt: 'Confirm the books now match (or the correction is booked).' },
  waived: { verb: 'Waive', prompt: 'Accept the variance knowingly — records it as waived for audit.' },
  open: { verb: 'Reopen', prompt: 'Send back to the open queue for follow-up.' },
};

export default function Reconciliation() {
  const qc = useQueryClient();
  const { data: exceptions, isLoading } = useQuery({
    queryKey: ['recon-exceptions'],
    queryFn: () => api.get<ReconciliationException[]>('/reconciliation/exceptions'),
  });

  const [statusFilter, setStatusFilter] = useState<'all' | ReconciliationExceptionStatus>('all');
  const [detail, setDetail] = useState<ReconciliationException | null>(null);
  // Resolve/waive (or transition) working state: target + chosen status + note.
  const [resolution, setResolution] = useState<{ ex: ReconciliationException; status: ReconciliationExceptionStatus } | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const transition = useMutation({
    mutationFn: (d: { id: string; status: ReconciliationExceptionStatus; note?: string }) =>
      api.post<ReconciliationException>(`/reconciliation/exceptions/${d.id}/status`, { status: d.status, note: d.note || undefined }),
    onSuccess: () => {
      setResolution(null); setNote(''); setError('');
      qc.invalidateQueries({ queryKey: ['recon-exceptions'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  // Hooks stay unconditional: derive the list/pagination from query state, and
  // only short-circuit the render once every hook has run.
  const list = exceptions ?? [];
  const countBy = (s: ReconciliationExceptionStatus) => list.filter(e => e.status === s).length;
  const rows = list.filter(e => statusFilter === 'all' || e.status === statusFilter);
  const pager = usePagedRows(rows, [statusFilter, rows.length]);

  // Exceptions-by-day trend: counts detected per day (bars) + Σ|variance| for
  // that day. Variances arrive in the item's own currency, so the sum is a
  // mixed-currency absolute aggregate — labeled as such in the tooltip.
  const trend = useMemo(() => {
    const byDay = new Map<string, { day: string; count: number; absVarianceSum: number }>();
    for (const e of list) {
      const day = e.createdAt.slice(0, 10);
      const row = byDay.get(day) ?? { day, count: 0, absVarianceSum: 0 };
      row.count += 1;
      row.absVarianceSum += Math.abs(e.variance);
      byDay.set(day, row);
    }
    return [...byDay.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .slice(-30);
  }, [list]);

  if (isLoading) return <Spinner />;

  const outstanding = countBy('open') + countBy('in_review');
  const openVariance = list
    .filter(e => e.status === 'open' || e.status === 'in_review')
    .reduce((a, e) => a + Math.abs(e.variance), 0);

  const openResolution = (ex: ReconciliationException, status: ReconciliationExceptionStatus) => {
    setDetail(null); setError(''); setNote('');
    setResolution({ ex, status });
  };

  return (
    <div>
      <PageHeader
        title="Reconciliation"
        subtitle="Exceptions a reconciliation pass could not clear — review, resolve, or waive them."
      />

      {error && (
        <div className="mb-4 flex items-center justify-between rounded-xl bg-red-500/10 px-4 py-2.5 text-sm text-red-500">
          <span>{error}</span>
          <button className="text-xs font-semibold" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Outstanding" value={String(outstanding)} sub="open + in review" icon="⚠" />
        <StatCard label="Open variance" value={fmtMoneyShort(openVariance)} sub="|variance| across outstanding" icon="↕" />
        <StatCard label="Resolved" value={String(countBy('resolved'))} sub="books agree" icon="✓" />
        <StatCard label="Waived" value={String(countBy('waived'))} sub="acknowledged variances" icon="◫" />
      </div>

      {trend.length > 0 && (
        <div>
          <GlassChartCard
            title="Exceptions by day"
            subtitle={`Count detected per day · |variance| trend · last ${trend.length} active day(s)`}
            badge={<Badge tone={['gold', 'blue', 'green', 'gray'][Math.min(3, list.length - 1)] as 'gold' | 'blue' | 'green' | 'gray'}>{countBy('open') + countBy('in_review')} outstanding</Badge>}
          >
            <div style={{ height: 220 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                  <defs>
                    <linearGradient id="reconCount" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-accent))" stopOpacity={0.85} />
                      <stop offset="100%" stopColor="rgb(var(--c-accent))" stopOpacity={0.35} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid {...chartGrid} vertical={false} />
                  <XAxis dataKey="day" {...chartAxisProps} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis yAxisId="count" {...chartAxisProps} allowDecimals={false} width={32} />
                  <YAxis yAxisId="var" orientation="right" {...chartAxisProps} tickFormatter={compactNum} width={52} />
                  <Tooltip content={<GlassTooltip />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                  <Bar yAxisId="count" dataKey="count" name="Exceptions" fill="url(#reconCount)" radius={[4, 4, 0, 0]} animationDuration={900} />
                  <Line yAxisId="var" type="monotone" dataKey="absVarianceSum" name="abs variance (mixed)" stroke="#F59E0B" strokeWidth={2} dot={false} animationDuration={1100} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="border-b border-border px-5 py-3">
          <FilterPills
            label="Status filter"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { key: 'all' as const, label: 'All', count: list.length },
              { key: 'open' as const, label: 'Open', count: countBy('open') },
              { key: 'in_review' as const, label: 'In review', count: countBy('in_review') },
              { key: 'resolved' as const, label: 'Resolved', count: countBy('resolved') },
              { key: 'waived' as const, label: 'Waived', count: countBy('waived') },
            ]}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Detected</Th><Th>Exception</Th><Th>Entity</Th><Th className="text-right">Variance</Th><Th>Status</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pager.pageRows.map(ex => (
                <tr key={ex.id} className="cursor-pointer hover:bg-raised/50" onClick={() => setDetail(ex)}>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(ex.updatedAt)}</Td>
                  <Td>
                    <div className="font-medium">{ex.kind.replace(/_/g, ' ')}</div>
                    <div className="text-xs text-muted">{ex.source}</div>
                  </Td>
                  <Td className="whitespace-nowrap text-muted">{ex.entity}{ex.entityId ? `:${ex.entityId}` : ''}</Td>
                  <Td className={`text-right font-semibold tabular-nums ${ex.variance < 0 ? 'text-red-500' : 'text-accent2'}`}>
                    {ex.variance < 0 ? '' : '+'}{fmtMoneyShort(ex.variance, ex.currency)}
                  </Td>
                  <Td><StateBadge lifecycle="reconciliation" state={ex.status} /></Td>
                  <Td>
                    <div className="flex flex-wrap gap-1.5" onClick={e => e.stopPropagation()}>
                      {nextStatuses(ex.status).map(next => {
                        const copy = ACTION_COPY[next];
                        if (!copy) return null;
                        const danger = next === 'waived';
                        return (
                          <button key={next}
                            className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                              danger
                                ? 'bg-raised hover:text-red-500'
                                : next === 'resolved'
                                  ? 'bg-accent/10 text-accent hover:bg-accent/20'
                                  : 'bg-raised hover:border-accent/40'
                            }`}
                            onClick={() => {
                              if (next === 'in_review') transition.mutate({ id: ex.id, status: 'in_review', note: 'Review started from queue' });
                              else openResolution(ex, next);
                            }}>
                            {copy.verb}
                          </button>
                        );
                      })}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager.pageRows.length === 0 && (
            <EmptyState
              icon="✓"
              title="Nothing in the queue"
              hint={statusFilter === 'all'
                ? 'Reconciliation variances that cannot self-heal will appear here.'
                : 'No exceptions match this status filter.'}
            />
          )}
        </div>
        <TablePager page={pager.page} pageCount={pager.pageCount} total={pager.total} setPage={pager.setPage} label="exceptions" />
      </div>

      {/* Detail modal: full record + tamper-evident chain */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title={`Exception ${detail?.id ?? ''}`}>
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Kind', detail.kind.replace(/_/g, ' ')],
                ['Source', detail.source],
                ['Entity', `${detail.entity}${detail.entityId ? `:${detail.entityId}` : ''}`],
                ['Currency', detail.currency],
                ['Status', detail.status.replace('_', ' ')],
                ['Updated', fmtDate(detail.updatedAt)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                  <div className="text-xs text-muted">{k}</div>
                  <div className="font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-3 text-center">
              {[
                ['Expected', detail.expected],
                ['Actual', detail.actual],
                ['Variance', detail.variance],
              ].map(([k, v]) => (
                <div key={k as string} className="rounded-[10px] bg-raised px-3 py-2">
                  <div className="text-xs text-muted">{k as string}</div>
                  <div className={`font-bold tabular-nums ${(v as number) < 0 ? 'text-red-500' : ''}`}>
                    {fmtMoneyShort(v as number, detail.currency)}
                  </div>
                </div>
              ))}
            </div>
            {detail.detail && <div className="rounded-[10px] bg-raised px-3 py-2 text-sm">{detail.detail}</div>}

            <div>
              <div className="mb-2 font-bold">Status history</div>
              <div className="space-y-1.5">
                {detail.statusHistory.map((h, i) => (
                  <div key={i} className="flex items-start justify-between gap-3 rounded-[10px] bg-raised px-3 py-2 text-xs">
                    <div>
                      <span className="font-semibold">{h.status.replace('_', ' ')}</span>
                      {h.note && <span className="block text-muted">{h.note}</span>}
                    </div>
                    <span className="whitespace-nowrap text-muted">{fmtDate(h.at)} · {h.actorId}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="break-all rounded-[10px] bg-raised px-3 py-2 font-mono text-xs text-muted">
              hash: {detail.hash}<br />prev: {detail.prevHash}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              {nextStatuses(detail.status).map(next => (
                <button key={next}
                  className={next === 'resolved' ? 'btn-primary' : 'btn-ghost'}
                  onClick={() => openResolution(detail, next)}>
                  {ACTION_COPY[next]?.verb ?? next}
                </button>
              ))}
              <button className="btn-primary" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Resolve / waive / reopen modal */}
      <Modal
        open={!!resolution}
        onClose={() => setResolution(null)}
        title={resolution ? `${ACTION_COPY[resolution.status]?.verb ?? resolution.status} exception` : ''}
      >
        {resolution && (
          <div className="space-y-4 text-sm">
            <div className="rounded-[10px] bg-raised p-4">
              <div className="font-semibold">{resolution.ex.kind.replace(/_/g, ' ')} · {resolution.ex.id}</div>
              <div className="mt-0.5 text-muted">
                Variance <span className={resolution.ex.variance < 0 ? 'text-red-500' : 'text-accent2'}>
                  {resolution.ex.variance < 0 ? '' : '+'}{fmtMoneyShort(resolution.ex.variance, resolution.ex.currency)}
                </span> · {ACTION_COPY[resolution.status]?.prompt}
              </div>
            </div>
            <div>
              <label className="label">Note {resolution.status === 'resolved' || resolution.status === 'waived' ? '' : '(optional)'}</label>
              <textarea
                className="input min-h-20"
                placeholder="Why is this being resolved / waived? Recorded in the status history and hash chain."
                value={note}
                onChange={e => setNote(e.target.value)}
              />
            </div>
            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setResolution(null)}>Cancel</button>
              <button
                className="btn-primary"
                disabled={transition.isPending}
                onClick={() => resolution && transition.mutate({ id: resolution.ex.id, status: resolution.status, note })}>
                {transition.isPending ? 'Working…' : `Confirm ${ACTION_COPY[resolution.status]?.verb.toLowerCase() ?? resolution.status}`}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
