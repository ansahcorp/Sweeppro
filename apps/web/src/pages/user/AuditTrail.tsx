import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AuditEvent } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';
import { GlassChartCard, GlassTooltip, chartGrid, chartAxisProps } from '../../components/charts';

const CATEGORIES = [
  ['all', 'All Events'],
  ['user', 'User Activity'],
  ['system', 'System Events'],
  ['security', 'Security'],
  ['data', 'Data Changes'],
  ['financial', 'Financial Transactions'],
] as const;

const STATUS_TONE = { success: 'green', failed: 'red', pending: 'gray' } as const;

export default function AuditTrail() {
  const [category, setCategory] = useState<string>('all');
  const [status, setStatus] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<AuditEvent | null>(null);
  const [error, setError] = useState('');

  const { data: eventsPage, isLoading } = useQuery({
    queryKey: ['audit-user', category, status],
    queryFn: () => api.get<{ data: AuditEvent[]; nextCursor?: string; total: number }>(`/audit?category=${category}&status=${status}`),
  });
  const events = eventsPage?.data;

  const filtered = events?.filter(e =>
    !search || `${e.action} ${e.entity} ${e.entityId} ${e.detail ?? ''}`.toLowerCase().includes(search.toLowerCase())
  ) ?? [];
  // Truncate the (already filtered) table to 20 rows per display; the pager
  // resets whenever category/status/search change so users never land on an
  // empty page after adjusting filters.
  const tablePage = usePagedRows(filtered, [category, status, search, filtered.length]);

  // Event activity — counts per category, stacked by status, from the loaded audit page.
  const activity = useMemo(() => {
    const cats = ['user', 'system', 'security', 'data', 'financial'];
    const rows = new Map(cats.map(c => [c, { cat: c, success: 0, failed: 0, pending: 0 }]));
    for (const e of events ?? []) {
      const row = rows.get(e.category);
      if (row) row[e.status] += 1;
    }
    return [...rows.values()];
  }, [events]);
  const hasActivity = (events?.length ?? 0) > 0;

  const exportLogs = async () => {
    try {
      const res = await fetch('/api/audit/export', {
        headers: { Authorization: `Bearer ${localStorage.getItem('sweeppro_token')}` },
      });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sweeppro-audit.txt';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Export failed — please try again.');
    }
  };

  return (
    <div>
      <PageHeader
        title="Audit Trail"
        subtitle="Immutable, hash-chained log of every action on your account."
        action={<button className="btn-ghost inline-flex items-center gap-1.5" onClick={exportLogs}><Download className="h-4 w-4" strokeWidth={2} aria-hidden="true" />Export logs</button>}
      />

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {CATEGORIES.map(([id, label]) => (
          <button key={id} onClick={() => setCategory(id)}
            className={`rounded-[10px] border px-3.5 py-2 text-xs font-semibold transition ${category === id ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:border-accent/40'}`}>
            {label}
          </button>
        ))}
        <span className="ml-auto !w-32">
          <Combobox
            value={status}
            onChange={setStatus}
            ariaLabel="Status filter"
            options={[
              { value: 'all', label: 'All statuses' },
              { value: 'success', label: 'Success' },
              { value: 'failed', label: 'Failed' },
            ]}
          />
        </span>
        <input className="input !w-56 !py-2 text-xs" placeholder="Search events…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {error && <div className="mb-4 rounded-xl bg-badbg px-4 py-2.5 text-sm text-bad">{error}</div>}
      {hasActivity && (
        <div className="mb-6">
          <GlassChartCard title="Event activity" subtitle={`Audit events by category · ${events?.length ?? 0} in current view`}>
            <div style={{ height: 220 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activity} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                  <CartesianGrid {...chartGrid} vertical={false} />
                  <XAxis dataKey="cat" {...chartAxisProps} tickFormatter={(v: string) => v[0].toUpperCase() + v.slice(1)} />
                  <YAxis {...chartAxisProps} allowDecimals={false} width={32} />
                  <Tooltip content={<GlassTooltip />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="success" name="Success" stackId="s" fill="rgb(var(--c-accent))" radius={[0, 0, 0, 0]} animationDuration={900} />
                  <Bar dataKey="failed" name="Failed" stackId="s" fill="rgb(var(--c-bad))" animationDuration={1000} />
                  <Bar dataKey="pending" name="Pending" stackId="s" fill="rgb(var(--c-warn))" radius={[3, 3, 0, 0]} animationDuration={1100} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </div>
      )}
      {isLoading ? <Spinner /> : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-raised">
                <tr><Th>Timestamp</Th><Th>Event</Th><Th>Category</Th><Th>IP</Th><Th>Status</Th><Th>Hash</Th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {tablePage.pageRows.map(e => (
                  <tr key={e.id} className="cursor-pointer hover:bg-raised/50" onClick={() => setDetail(e)}>
                    <Td className="whitespace-nowrap text-muted">{fmtDate(e.createdAt)}</Td>
                    <Td className="font-medium">{e.action}<span className="block text-xs text-muted">{e.entity}:{e.entityId}</span></Td>
                    <Td><Badge tone="blue">{e.category}</Badge></Td>
                    <Td className="font-mono text-xs text-muted">{e.ip}</Td>
                    <Td><Badge tone={STATUS_TONE[e.status]}>{e.status}</Badge></Td>
                    <Td className="font-mono text-xs text-muted">{e.hash.slice(0, 12)}…</Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {tablePage.pageRows.length === 0 && (
              <div className="py-10 text-center text-sm text-muted">No events match your filters.</div>
            )}
          </div>
          <TablePager page={tablePage.page} pageCount={tablePage.pageCount} total={tablePage.total} setPage={tablePage.setPage} label="events" />
        </div>
      )}

      <Modal open={!!detail} onClose={() => setDetail(null)} title="Event detail">
        {detail && (
          <div className="space-y-3 text-sm">
            {[
              ['Event', detail.action],
              ['Timestamp', fmtDate(detail.createdAt)],
              ['Actor', detail.actorId],
              ['IP address', detail.ip],
              ['Entity', `${detail.entity}:${detail.entityId}`],
              ['Status', detail.status],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between rounded-[10px] bg-raised px-3 py-2">
                <span className="text-muted">{k}</span><span className="font-medium">{v}</span>
              </div>
            ))}
            {detail.detail && (
              <div className="rounded-[10px] bg-raised px-3 py-2">
                <div className="text-xs text-muted">Changes</div>
                <div className="mt-1 font-medium">{detail.detail}</div>
              </div>
            )}
            <div className="break-all rounded-[10px] bg-raised px-3 py-2 font-mono text-xs text-muted">
              hash: {detail.hash}<br />prev: {detail.prevHash}
            </div>
            <div className="text-right">
              <button className="btn-primary" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
