import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ManagerClient, Portfolio } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, StatCard, TablePager, fmtDate, fmtMoney, fmtMoneyShort, usePagedRows } from '../../components/ui';

const TIER_TONE = { institutional: 'green', professional: 'blue', standard: 'gray' } as const;
const STATUS_TONE = { active: 'green', onboarding: 'gold', suspended: 'red' } as const;
const KYC_TONE = { not_started: 'gray', in_progress: 'blue', in_review: 'gold', verified: 'green', failed: 'red' } as const;
const AML_TONE = { pending: 'gold', clear: 'green', flagged: 'red' } as const;
const kycReady = (c: ManagerClient) => c.kycStatus === 'verified' && c.amlStatus === 'clear';

export default function Clients() {
  const qc = useQueryClient();
  const { data: clients, isLoading } = useQuery({ queryKey: ['manager-clients'], queryFn: () => api.get<ManagerClient[]>('/manager/clients') });
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });

  const [detail, setDetail] = useState<ManagerClient | null>(null);

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<ManagerClient> }) => api.patch(`/manager/clients/${id}`, patch),
    onSuccess: () => {
      setDetail(null);
      qc.invalidateQueries({ queryKey: ['manager-clients'] });
    },
  });

  const logComm = useMutation({
    mutationFn: ({ id, channel, note }: { id: string; channel: string; note: string }) =>
      api.post(`/manager/clients/${id}/comm`, { channel, note }),
    onSuccess: () => {
      setCommNote('');
      qc.invalidateQueries({ queryKey: ['manager-clients'] });
    },
  });

  const [commNote, setCommNote] = useState('');
  const [commChannel, setCommChannel] = useState('call');

  // KYC/AML workflow state (scoped to the open client detail modal)
  const [kycProvider, setKycProvider] = useState('');
  const [kycReference, setKycReference] = useState('');
  const [kycNotes, setKycNotes] = useState('');
  const [amlNotes, setAmlNotes] = useState('');

  const kycInitiate = useMutation({
    mutationFn: (id: string) => api.post<ManagerClient>(`/manager/clients/${id}/kyc/initiate`, { provider: kycProvider || undefined }),
    onSuccess: (c) => { setDetail(c); qc.invalidateQueries({ queryKey: ['manager-clients'] }); },
  });
  const kycComplete = useMutation({
    mutationFn: ({ id, result }: { id: string; result: 'verified' | 'failed' }) =>
      api.post<ManagerClient>(`/manager/clients/${id}/kyc/complete`, { result, provider: kycProvider, reference: kycReference || undefined, notes: kycNotes || undefined }),
    onSuccess: (c) => { setDetail(c); setKycNotes(''); setKycReference(''); qc.invalidateQueries({ queryKey: ['manager-clients'] }); },
  });
  const amlScreen = useMutation({
    mutationFn: ({ id, result }: { id: string; result: 'clear' | 'flagged' }) =>
      api.post<ManagerClient>(`/manager/clients/${id}/aml/screen`, { result, notes: amlNotes || undefined }),
    onSuccess: (c) => { setDetail(c); setAmlNotes(''); qc.invalidateQueries({ queryKey: ['manager-clients'] }); },
  });

  const onboardingRows = (clients ?? []).filter(c => c.status === 'onboarding');
  const onboarding = usePagedRows(onboardingRows, [onboardingRows.length]);
  const clientTable = usePagedRows(clients ?? [], [clients?.length]);

  if (isLoading || !clients) return <Spinner />;

  // Number()-coerce: manager API DECIMAL fields can arrive as strings, and
  // string + number would concatenate the sum (same bug class fixed on
  // Portfolios/Allocations).
  const totalManaged = clients.reduce((a, c) => a + Number(c.totalAllocated), 0);
  const portName = (id: string) => portfolios?.find(p => p.id === id)?.name ?? id;

  return (
    <div>
      <PageHeader title="Client Management" subtitle="Client accounts, allocations, and relationship management." />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Clients" value={String(clients.length)} sub={`${clients.filter(c => c.status === 'onboarding').length} onboarding`} icon="☰" />
        <StatCard label="Managed Allocations" value={fmtMoneyShort(totalManaged)} icon="◈" />
        <StatCard label="Institutional" value={String(clients.filter(c => c.tier === 'institutional').length)} icon="❖" />
        <StatCard label="Avg Allocation" value={fmtMoneyShort(totalManaged / Math.max(1, clients.filter(c => c.status === 'active').length))} icon="≑" />
      </div>

      {/* Onboarding queue */}
      {onboardingRows.length > 0 && (
        <div className="card mt-6 p-5">
          <h2 className="mb-3 font-bold">Onboarding Queue <span className="ml-1 rounded-full bg-warnbg px-2 py-0.5 text-xs text-warn">{onboardingRows.length} pending</span></h2>
          <div className="space-y-2">
            {onboarding.pageRows.map(c => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-raised px-4 py-3">
                <div>
                  <div className="text-sm font-semibold">{c.name} — {c.organization}</div>
                  <div className="text-xs text-muted">{c.tier} tier · applied {new Date(c.since).toLocaleDateString()} · {c.preferences.riskAppetite} appetite</div>
                </div>
                <div className="flex gap-2">
                  <button className="btn-primary !px-4 !py-1.5 text-xs" disabled={!kycReady(c)}
                    title={kycReady(c) ? 'Approve onboarding' : 'Requires verified KYC + clear AML screen'}
                    onClick={() => update.mutate({ id: c.id, patch: { status: 'active' } })}>
                    Approve
                  </button>
                  <button className="btn-ghost !px-4 !py-1.5 text-xs" onClick={() => update.mutate({ id: c.id, patch: { status: 'suspended' } })}>
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
          <TablePager page={onboarding.page} pageCount={onboarding.pageCount} total={onboarding.total} setPage={onboarding.setPage} label="pending" />
        </div>
      )}

      <div className="card mt-6 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr className="[&>th]:px-4 [&>th]:py-3 [&>th]:text-left [&>th]:text-xs [&>th]:font-semibold [&>th]:uppercase [&>th]:tracking-wide [&>th]:text-muted">
                <th>Client</th><th>Tier</th><th>Allocated</th><th>Portfolios</th><th>Risk appetite</th><th>Since</th><th>Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {clientTable.pageRows.map(c => (
                <tr key={c.id} className="cursor-pointer hover:bg-raised/50" onClick={() => setDetail(c)}>
                  <td className="px-4 py-3">
                    <div className="text-sm font-medium">{c.name}</div>
                    <div className="text-xs text-muted">{c.organization}</div>
                  </td>
                  <td className="px-4 py-3"><Badge tone={TIER_TONE[c.tier]}>{c.tier}</Badge></td>
                  <td className="px-4 py-3 text-sm font-semibold">{fmtMoneyShort(c.totalAllocated)}</td>
                  <td className="px-4 py-3 text-xs text-muted">
                    {c.allocations.length
                      ? c.allocations.map(a => `${portName(a.portfolioId)} (${fmtMoneyShort(a.amount)})`).join(', ')
                      : '—'}
                  </td>
                  <td className="px-4 py-3 text-sm capitalize text-muted">{c.preferences.riskAppetite}</td>
                  <td className="px-4 py-3 text-sm text-muted">{new Date(c.since).toLocaleDateString()}</td>
                  <td className="px-4 py-3"><Badge tone={STATUS_TONE[c.status]}>{c.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={clientTable.page} pageCount={clientTable.pageCount} total={clientTable.total} setPage={clientTable.setPage} label="clients" />
      </div>

      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail ? `${detail.name} — ${detail.organization}` : ''}>
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Email', detail.email],
                ['Tier', detail.tier],
                ['Total allocated', fmtMoneyShort(detail.totalAllocated)],
                ['Client since', fmtDate(detail.since)],
                ['Risk appetite', detail.preferences.riskAppetite],
                ['Liquidity need', `${detail.preferences.liquidityNeedDays} days`],
                ['Preferred contact', detail.preferences.preferredContact],
                ['Status', detail.status],
              ].map(([k, v]) => (
                <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                  <div className="text-xs capitalize text-muted">{k}</div>
                  <div className="font-semibold capitalize">{v}</div>
                </div>
              ))}
            </div>
            {detail.allocations.length > 0 && (
              <div>
                <div className="mb-2 font-bold">Allocations</div>
                <div className="space-y-2">
                  {detail.allocations.map(a => (
                    <div key={a.portfolioId} className="flex justify-between rounded-[10px] bg-raised px-3 py-2">
                      <span>{portName(a.portfolioId)}</span>
                      <span className="font-semibold">{fmtMoneyShort(a.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* KYC / AML compliance */}
            <div>
              <div className="mb-2 font-bold">KYC / AML</div>
              <div className="rounded-[10px] border border-border p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted">KYC:</span>
                  <Badge tone={KYC_TONE[detail.kycStatus ?? 'not_started']}>{(detail.kycStatus ?? 'not_started').replace('_', ' ')}</Badge>
                  {detail.kycProvider && <span className="text-muted">via {detail.kycProvider}{detail.kycReference ? ` · ${detail.kycReference}` : ''}</span>}
                  {detail.kycCompletedAt && <span className="text-muted">· {fmtDate(detail.kycCompletedAt)}</span>}
                  <span className="ml-3 text-muted">AML:</span>
                  <Badge tone={AML_TONE[detail.amlStatus ?? 'pending']}>{detail.amlStatus ?? 'pending'}</Badge>
                  {detail.amlScreenedAt && <span className="text-muted">· screened {fmtDate(detail.amlScreenedAt)}</span>}
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  <input className="input !py-1.5 text-xs" placeholder="Provider (Persona, Didit…)" value={kycProvider}
                    onChange={e => setKycProvider(e.target.value)} />
                  <input className="input !py-1.5 text-xs" placeholder="Reference / inquiry ID" value={kycReference}
                    onChange={e => setKycReference(e.target.value)} />
                  <input className="input !py-1.5 text-xs" placeholder="Notes (optional)" value={kycNotes}
                    onChange={e => setKycNotes(e.target.value)} />
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(detail.kycStatus ?? 'not_started') !== 'in_progress' && detail.kycStatus !== 'verified' && (
                    <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={kycInitiate.isPending}
                      onClick={() => kycInitiate.mutate(detail.id)}>
                      Start KYC check
                    </button>
                  )}
                  {detail.kycStatus !== 'verified' && (
                    <>
                      <button className="btn-primary !px-3 !py-1.5 text-xs" disabled={!kycProvider || kycComplete.isPending}
                        title={kycProvider ? '' : 'Enter a provider first'}
                        onClick={() => kycComplete.mutate({ id: detail.id, result: 'verified' })}>
                        Mark verified
                      </button>
                      <button className="btn-ghost !px-3 !py-1.5 text-xs !text-bad" disabled={!kycProvider || kycComplete.isPending}
                        onClick={() => { if (confirm('Mark this client\'s KYC as failed?')) kycComplete.mutate({ id: detail.id, result: 'failed' }); }}>
                        Mark failed
                      </button>
                    </>
                  )}
                </div>
                <div className="mt-3 flex gap-2">
                  <input className="input flex-1 !py-1.5 text-xs" placeholder="AML screening notes (optional)" value={amlNotes}
                    onChange={e => setAmlNotes(e.target.value)} />
                  <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={amlScreen.isPending}
                    onClick={() => amlScreen.mutate({ id: detail.id, result: 'clear' })}>
                    Screen — clear
                  </button>
                  <button className="btn-ghost !px-3 !py-1.5 text-xs !text-bad" disabled={amlScreen.isPending}
                    onClick={() => { if (confirm('Flag this client in AML screening?')) amlScreen.mutate({ id: detail.id, result: 'flagged' }); }}>
                    Screen — flagged
                  </button>
                </div>
                {detail.status === 'onboarding' && !kycReady(detail) && (
                  <div className="mt-2 text-xs text-warn">Onboarding approval is blocked until KYC is verified and AML is clear.</div>
                )}
              </div>
            </div>
            {/* Communication log */}
            <div>
              <div className="mb-2 font-bold">Communication Log</div>
              <div className="space-y-2">
                {(detail.commLog ?? []).map((entry, i) => (
                  <div key={i} className="rounded-[10px] bg-raised px-3 py-2">
                    <div className="flex justify-between text-xs">
                      <span className="font-semibold capitalize">{entry.channel}</span>
                      <span className="text-muted">{new Date(entry.date).toLocaleString()}</span>
                    </div>
                    <div className="mt-1 text-sm">{entry.note}</div>
                  </div>
                ))}
                {!detail.commLog?.length && <div className="text-xs text-muted">No interactions logged yet.</div>}
              </div>
              <div className="mt-3 flex gap-2">
                <span className="block w-28">
                  <Combobox dense
                    value={commChannel}
                    onChange={setCommChannel}
                    ariaLabel="Communication channel"
                    options={[
                      { value: 'call', label: 'Call' }, { value: 'email', label: 'Email' },
                      { value: 'meeting', label: 'Meeting' }, { value: 'in-app', label: 'In-app' },
                    ]}
                  />
                </span>
                <input className="input flex-1 !py-2 text-xs" placeholder="Log an interaction…" value={commNote}
                  onChange={e => setCommNote(e.target.value)} />
                <button className="btn-primary !px-3 !py-2 text-xs" disabled={!commNote || logComm.isPending}
                  onClick={() => logComm.mutate({ id: detail.id, channel: commChannel, note: commNote })}>
                  Log
                </button>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              {detail.status === 'onboarding' && (
                <button className="btn-primary" disabled={!kycReady(detail)}
                  title={kycReady(detail) ? '' : 'Requires verified KYC + clear AML screen'}
                  onClick={() => update.mutate({ id: detail.id, patch: { status: 'active' } })}>
                  Approve onboarding
                </button>
              )}
              {detail.status === 'active' && (
                <button className="btn-ghost !text-bad" onClick={() => update.mutate({ id: detail.id, patch: { status: 'suspended' } })}>
                  Suspend
                </button>
              )}
              {detail.status === 'suspended' && (
                <button className="btn-primary" onClick={() => update.mutate({ id: detail.id, patch: { status: 'active' } })}>
                  Reinstate
                </button>
              )}
              <button className="btn-ghost" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
