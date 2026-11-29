import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import type { ComplianceData } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, TablePager, fmtDate, usePagedRows } from '../../components/ui';

const STATUS_TONE = { compliant: 'green', review: 'gold', action_needed: 'red' } as const;
const SEV_TONE = { low: 'gray', medium: 'gold', high: 'red' } as const;
const V_STATUS_TONE = { open: 'red', investigating: 'gold', resolved: 'green' } as const;

export default function Compliance() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['admin-compliance'], queryFn: () => api.get<ComplianceData>('/admin/compliance') });

  const resolve = useMutation({
    mutationFn: (id: string) => api.post(`/admin/compliance/violations/${id}/resolve`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-compliance'] }),
  });

  const updatePolicy = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'draft' }) => api.patch(`/admin/compliance/policies/${id}`, { status }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-compliance'] }),
  });

  const violationRows = usePagedRows(data?.violations ?? [], [data?.violations?.length]);

  if (isLoading || !data) return <Spinner />;

  const openViolations = data.violations.filter(v => v.status !== 'resolved');

  return (
    <div>
      <PageHeader
        title="Compliance Monitoring"
        subtitle="Regulatory status, audits, violations, and policy management."
        action={<Link to="/admin/onboarding" className="btn-primary inline-flex items-center gap-1.5">Review Onboarding KYC Queue <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>}
      />

      <div className="grid gap-4 sm:grid-cols-4">
        <StatCard label="Frameworks Compliant" value={`${data.frameworks.filter(f => f.status === 'compliant').length}/${data.frameworks.length}`} icon="✓" />
        <StatCard label="Open Violations" value={String(openViolations.length)} sub={openViolations.some(v => v.severity === 'high') ? 'Includes high severity' : 'All manageable'} icon="⚠" />
        <StatCard label="Upcoming Audits" value={String(data.upcomingAudits.length)} icon="▤" />
        <StatCard label="Active Policies" value={String(data.policies.filter(p => p.status === 'active').length)} icon="⛓" />
      </div>

      {/* Compliance dashboard */}
      <div className="card mt-6 p-5">
        <h2 className="mb-4 font-bold">Compliance Dashboard</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {data.frameworks.map(f => (
            <div key={f.name} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-3">
              <div>
                <div className="font-semibold">{f.name}</div>
                <div className="text-xs text-muted">Last audit {new Date(f.lastAudit).toLocaleDateString()} · next {new Date(f.nextAudit).toLocaleDateString()}</div>
              </div>
              <Badge tone={STATUS_TONE[f.status]}>{f.status.replace('_', ' ')}</Badge>
            </div>
          ))}
        </div>
      </div>

      {/* Audit schedule */}
      <div className="card mt-6 p-5">
        <h2 className="mb-4 font-bold">Audit Schedule</h2>
        <div className="space-y-2">
          {data.upcomingAudits.map(a => {
            const days = Math.ceil((new Date(a.date).getTime() - Date.now()) / 86400_000);
            return (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-raised px-4 py-3">
                <div>
                  <div className="text-sm font-semibold">{a.name}</div>
                  <div className="text-xs text-muted">{a.type} · {a.auditor}</div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold">{new Date(a.date).toLocaleDateString()}</div>
                  <div className={`text-xs ${days <= 30 ? 'text-yellow-600 font-semibold' : 'text-muted'}`}>
                    {days <= 0 ? 'overdue/imminent' : `in ${days} days`}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Violations */}
      <div className="card mt-6 p-5">
        <h2 className="mb-4 font-bold">Violation Tracking</h2>
        <div className="space-y-3">
          {violationRows.pageRows.map(v => (
            <div key={v.id} className={`rounded-[10px] border p-4 ${
              v.severity === 'high' && v.status !== 'resolved' ? 'border-red-500/40 bg-red-500/5'
              : v.severity === 'medium' && v.status !== 'resolved' ? 'border-yellow-500/40 bg-yellow-500/5'
              : 'border-border bg-raised'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold">{v.title}</span>
                  <Badge tone={SEV_TONE[v.severity]}>{v.severity}</Badge>
                  <Badge tone={V_STATUS_TONE[v.status]}>{v.status}</Badge>
                </div>
                {v.status !== 'resolved' && (
                  <button className="text-xs font-semibold text-accent hover:underline" onClick={() => resolve.mutate(v.id)}>
                    Mark resolved
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-muted">{v.detail}</p>
              <div className="mt-1 text-xs text-muted">Detected {fmtDate(v.detected)}</div>
            </div>
          ))}
        </div>
        <TablePager page={violationRows.page} pageCount={violationRows.pageCount} total={violationRows.total} setPage={violationRows.setPage} label="violations" />
      </div>

      {/* Policies */}
      <div className="card mt-6 p-5">
        <h2 className="mb-4 font-bold">Policy Management</h2>
        <div className="space-y-2">
          {data.policies.map(p => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-raised px-4 py-3">
              <div>
                <div className="text-sm font-semibold">{p.name} <span className="text-xs font-normal text-muted">v{p.version}</span></div>
                <div className="text-xs text-muted">Updated {new Date(p.updated).toLocaleDateString()}</div>
              </div>
              <div className="flex items-center gap-3">
                <Badge tone={p.status === 'active' ? 'green' : 'gray'}>{p.status}</Badge>
                <button
                  className="text-xs font-semibold text-accent hover:underline"
                  onClick={() => updatePolicy.mutate({ id: p.id, status: p.status === 'active' ? 'draft' : 'active' })}>
                  {p.status === 'active' ? 'Move to draft' : 'Publish'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
