import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AllocationRule, Portfolio } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, TablePager, fmtMoney, usePagedRows } from '../../components/ui';

interface Pool {
  portfolio: Portfolio;
  available: number;
  utilizationPct: number;
  softCloseAt?: number;
  maxUtilizationPct: number;
  reserveRequirement: number;
}

interface RebalanceResult {
  moved: number;
  from: { id: string; name: string; newUtilizationPct: number } | null;
  to: { id: string; name: string; newUtilizationPct: number } | null;
}

export default function Pools() {
  const qc = useQueryClient();
  const { data: pools, isLoading } = useQuery({ queryKey: ['manager-pools'], queryFn: () => api.get<Pool[]>('/manager/pools') });
  const { data: allocRules } = useQuery({ queryKey: ['alloc-rules'], queryFn: () => api.get<AllocationRule[]>('/manager/alloc-rules') });
  const [rebalanceMsg, setRebalanceMsg] = useState('');

  const rebalance = useMutation({
    mutationFn: () => api.post<RebalanceResult>('/manager/pools/rebalance', {}),
    onSuccess: r => {
      setRebalanceMsg(r.moved > 0
        ? `Moved ${fmtMoney(r.moved)} from ${r.from?.name} → ${r.to?.name}. New utilization: ${r.from?.newUtilizationPct}% / ${r.to?.newUtilizationPct}%.`
        : 'Pools are already balanced within tolerance.');
      qc.invalidateQueries({ queryKey: ['manager-pools'] });
    },
  });

  const updateRule = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<AllocationRule> }) => api.patch(`/manager/alloc-rules/${id}`, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alloc-rules'] }),
  });

  const [edit, setEdit] = useState<Pool | null>(null);
  const [form, setForm] = useState({ capacity: 0, softClosePct: 90 });
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: () => api.patch(`/manager/pools/${edit!.portfolio.id}/capacity`, form),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['manager-pools'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const openEdit = (p: Pool) => {
    setEdit(p); setError('');
    setForm({ capacity: p.portfolio.capacity, softClosePct: p.portfolio.softClosePct ?? 90 });
  };

  const poolRows = usePagedRows(pools ?? [], [pools?.length]);
  const ruleRows = usePagedRows((allocRules ?? []).slice().sort((a, b) => a.priority - b.priority), [allocRules?.length]);

  if (isLoading || !pools) return <Spinner />;

  const totalCapacity = pools.reduce((a, p) => a + p.portfolio.capacity, 0);
  const totalUsed = pools.reduce((a, p) => a + p.portfolio.utilized, 0);
  const totalReserve = pools.reduce((a, p) => a + p.reserveRequirement, 0);

  return (
    <div>
      <PageHeader title="Liquidity Pools" subtitle="Capacity constraints, utilization, and reserve requirements." />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Capacity" value={fmtMoney(totalCapacity)} icon="❖" />
        <StatCard label="Allocated" value={fmtMoney(totalUsed)} sub={`${Math.round((totalUsed / totalCapacity) * 100)}% utilized`} icon="◈" />
        <StatCard label="Available Headroom" value={fmtMoney(totalCapacity - totalUsed)} icon="▽" />
        <StatCard label="Reserve Requirement" value={fmtMoney(totalReserve)} sub="10% liquidity buffer" icon="盾" />
      </div>

      <div className="mt-6 space-y-4">
        {poolRows.pageRows.map(p => {
          const nearSoftClose = p.softCloseAt != null && p.portfolio.utilized >= p.softCloseAt;
          const nearMax = p.utilizationPct >= p.maxUtilizationPct - 5;
          return (
            <div key={p.portfolio.id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold">{p.portfolio.name}</h3>
                    {nearSoftClose && <Badge tone="gold">Soft close active</Badge>}
                    {p.utilizationPct >= p.maxUtilizationPct && <Badge tone="red">At limit</Badge>}
                  </div>
                  <div className="mt-1 text-sm text-muted">
                    {fmtMoney(p.portfolio.utilized)} allocated · {fmtMoney(p.available)} available · reserve {fmtMoney(p.reserveRequirement)}
                  </div>
                </div>
                <button className="btn-ghost !px-4 !py-2 text-xs" onClick={() => openEdit(p)}>Adjust capacity</button>
              </div>
              <div className="mt-4">
                <div className="mb-1 flex justify-between text-xs text-muted">
                  <span>Utilization (limit {p.maxUtilizationPct}%)</span>
                  <span>{p.utilizationPct}%</span>
                </div>
                <div className="relative h-3 overflow-hidden rounded-full bg-raised">
                  <div className={`h-full rounded-full ${nearMax ? 'bg-red-500' : nearSoftClose ? 'bg-yellow-500' : 'bg-accent'}`}
                    style={{ width: `${Math.min(100, p.utilizationPct)}%` }} />
                  {p.softCloseAt != null && (
                    <div className="absolute top-0 h-full w-0.5 bg-accent2" style={{ left: `${p.portfolio.softClosePct ?? 90}%` }} title="Soft close" />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <TablePager page={poolRows.page} pageCount={poolRows.pageCount} total={poolRows.total} setPage={poolRows.setPage} label="pools" />

      {/* Allocation rules & rebalancing */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-bold">Allocation Rules</h2>
            <span className="text-xs text-muted">Automatic fund distribution order</span>
          </div>
          <div className="space-y-2">
            {ruleRows.pageRows.map(r => {
              const pool = pools?.find(p => p.portfolio.id === r.portfolioId);
              return (
                <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-[10px] bg-raised px-3 py-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface text-xs font-bold">{r.priority}</span>
                  <div className="flex-1">
                    <div className="text-sm font-semibold">{pool?.portfolio.name ?? r.portfolioId}</div>
                    <div className="text-xs text-muted">Max {r.maxSharePct}% of each sweep</div>
                  </div>
                  <input className="input !w-20 !py-1.5 text-xs" type="number" min={5} max={100} step={5} defaultValue={r.maxSharePct}
                    onBlur={e => updateRule.mutate({ id: r.id, patch: { maxSharePct: Number(e.target.value) } })} />
                  <button onClick={() => updateRule.mutate({ id: r.id, patch: { active: !r.active } })}>
                    <Badge tone={r.active ? 'green' : 'gray'}>{r.active ? 'Active' : 'Off'}</Badge>
                  </button>
                </div>
              );
            })}
          </div>
          <TablePager page={ruleRows.page} pageCount={ruleRows.pageCount} total={ruleRows.total} setPage={ruleRows.setPage} label="rules" />
        </div>

        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-bold">Rebalancing</h2>
            <button className="btn-primary !px-4 !py-2 text-xs" disabled={rebalance.isPending} onClick={() => rebalance.mutate()}>
              {rebalance.isPending ? 'Rebalancing…' : 'Run rebalance'}
            </button>
          </div>
          <p className="text-sm text-muted">
            Moves utilization from the most-utilized pool to the least-utilized one until levels converge,
            respecting 95% hard limits and allocation-rule share caps.
          </p>
          {rebalanceMsg && (
            <div className="mt-3 rounded-xl bg-accent/10 px-3 py-2 text-sm text-accent">{rebalanceMsg}</div>
          )}
          <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-[10px] bg-raised px-3 py-2">
              <div className="text-xs text-muted">Pool efficiency</div>
              <div className="font-bold">
                {pools && pools.length ? Math.round(pools.reduce((a, p) => a + p.utilizationPct, 0) / pools.length) : 0}% avg utilization
              </div>
            </div>
            <div className="rounded-[10px] bg-raised px-3 py-2">
              <div className="text-xs text-muted">Est. blended income</div>
              <div className="font-bold">{pools ? fmtMoney(Math.round(pools.reduce((a, p) => a + p.portfolio.utilized * p.portfolio.targetApy, 0))) : '—'}/yr</div>
            </div>
          </div>
        </div>
      </div>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `Capacity — ${edit.portfolio.name}` : ''}>
        {edit && (
          <div className="space-y-4">
            <div>
              <label className="label">Maximum capacity</label>
              <input className="input" type="number" min={edit.portfolio.utilized} step={1_000_000} value={form.capacity}
                onChange={e => setForm({ ...form, capacity: Number(e.target.value) })} />
              <div className="mt-1 text-xs text-muted">Current utilization {fmtMoney(edit.portfolio.utilized)} — capacity cannot go below this.</div>
            </div>
            <div>
              <label className="label">Soft-close threshold (%)</label>
              <input className="input" type="number" min={50} max={100} value={form.softClosePct}
                onChange={e => setForm({ ...form, softClosePct: Number(e.target.value) })} />
              <div className="mt-1 text-xs text-muted">New investors restricted above this utilization. Hard close at 100%.</div>
            </div>
            {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
