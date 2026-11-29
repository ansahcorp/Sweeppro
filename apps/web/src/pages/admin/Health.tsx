import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { HealthData, ReportDeliveryAccountOverview, SmtpMailHealth, SystemStatusReport, SystemSubsystemStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, TablePager, fmtDate, usePagedRows } from '../../components/ui';
import { GlassChartCard, TrendArea } from '../../components/charts';
import Reveal from '../../components/Reveal';

const MODE_TONE: Record<SystemSubsystemStatus['mode'], 'green' | 'gold' | 'gray'> = {
  live: 'green', baseline: 'gold', unconfigured: 'gray',
};
const MODE_LABEL: Record<SystemSubsystemStatus['mode'], string> = {
  live: 'LIVE', baseline: 'BASELINE', unconfigured: 'NOT CONFIGURED',
};

/** Pillow-report per provider entry: which ring key encrypts it at rest and
 *  whether the startup gate still has migration work pending. Pure metadata —
 *  no key material or plaintext is ever surfaced. */
interface KeyStateRow { provider: string; field: string; keySource: string; migrationPending: boolean; unreadable: boolean }
interface KeyStateReport { primary: string; primaryIsProvided: boolean; previousCount: number; jwtFallbackActive: boolean; entries: KeyStateRow[] }

const KEY_LABEL: Record<string, string> = {
  'PROVIDER_CONFIG_KEY': 'master (explicit key)',
  'PROVIDER_CONFIG_KEY_PREVIOUS': 'retired master (rotation window)',
  'JWT_SECRET-derived': 'JWT_SECRET-derived fallback',
  'dev-default': 'dev-default fallback',
  'plaintext-at-rest': 'PLAINTEXT (legacy, vault pending)',
};

function ProviderKeyStatePanel() {
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['admin-provider-key-state'],
    queryFn: () => api.get<KeyStateReport>('/admin/provider-key-state'),
  });
  const keyRows = usePagedRows(data?.entries ?? [], [data?.entries?.length]);
  if (isLoading || !data) return <Spinner />;
  const pendingMigration = data.entries.filter(e => e.migrationPending);
  const unreadable = data.entries.filter(e => e.unreadable);
  const tone = unreadable.length > 0 ? 'red' : pendingMigration.length > 0 ? 'gold' : 'green';
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <div>
          <h2 className="font-bold">Credential Encryption — Key-Ring State</h2>
          <p className="text-xs text-muted">Which key encrypts each provider credential at rest, and whether migration onto the current master is pending (runs automatically at boot/save).</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={tone}>{unreadable.length ? 'unreadable entries' : pendingMigration.length ? `${pendingMigration.length} awaiting migration` : 'all on master'}</Badge>
          <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => refetch()} disabled={isFetching}>{isFetching ? '…' : 'Re-scan'}</button>
        </div>
      </div>
      <div className="grid gap-3 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
        <div className="rounded-[10px] bg-raised px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-muted">Current master</div>
          <div className="mt-0.5 font-semibold">{KEY_LABEL[data.primary] ?? data.primary}</div>
        </div>
        <div className="rounded-[10px] bg-raised px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-muted">Rotation window keys</div>
          <div className="mt-0.5 font-semibold">{data.previousCount}</div>
        </div>
        <div className="rounded-[10px] bg-raised px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-muted">JWT fallback primary</div>
          <div className="mt-0.5 font-semibold">{data.jwtFallbackActive ? 'yes (no explicit master set)' : 'no'}</div>
        </div>
        <div className="rounded-[10px] bg-raised px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-muted">Encrypted fields</div>
          <div className="mt-0.5 font-semibold">{data.entries.filter(e => !e.unreadable).length}</div>
        </div>
      </div>
      {data.entries.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-muted">No provider credentials stored yet.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-raised text-xs uppercase tracking-wide text-muted">
              <tr><th className="px-5 py-2 text-left">Provider</th><th className="px-5 py-2 text-left">Field</th><th className="px-5 py-2 text-left">Encrypted under</th><th className="px-5 py-2 text-left">Migration</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {keyRows.pageRows.map(e => (
                <tr key={`${e.provider}:${e.field}`} className={e.unreadable ? 'bg-red-500/5' : ''}>
                  <td className="px-5 py-2.5 font-semibold">{e.provider}</td>
                  <td className="px-5 py-2.5 text-muted">{e.field}</td>
                  <td className="px-5 py-2.5 text-xs">{KEY_LABEL[e.keySource] ?? e.keySource}</td>
                  <td className="px-5 py-2.5">
                    {e.unreadable
                      ? <Badge tone="red">UNREADABLE — tamper or lost key</Badge>
                      : e.migrationPending ? <Badge tone="gold">pending re-encryption</Badge> : <Badge tone="green">up to date</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TablePager page={keyRows.page} pageCount={keyRows.pageCount} total={keyRows.total} setPage={keyRows.setPage} label="fields" />
    </div>
  );
}

function SystemStatusPanel() {
  const { data: status, isLoading } = useQuery({
    queryKey: ['admin-system-status'],
    queryFn: () => api.get<SystemStatusReport>('/admin/system-status'),
    refetchInterval: 30_000,
  });
  if (isLoading || !status) return <Spinner />;

  const overallTone = status.overall === 'operational' ? 'green' : status.overall === 'degraded' ? 'red' : 'gold';
  return (
    <div className="card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">System Status — Live vs Baseline</h2>
          <p className="text-xs text-muted">Which engines are running on live integrations vs deterministic fallbacks — refreshes every 30s.</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs uppercase tracking-wide text-muted">Health score</div>
            <div className="text-2xl font-extrabold">{status.score}<span className="text-sm text-muted">/100</span></div>
          </div>
          <Badge tone={overallTone}>{status.overall.toUpperCase()}</Badge>
        </div>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {([
          ['Uptime', `${Math.floor(status.runtime.uptimeSeconds / 3600)}h ${Math.floor((status.runtime.uptimeSeconds % 3600) / 60)}m`],
          ['Heap', `${status.runtime.heapUsedMb}/${status.runtime.heapTotalMb} MB`],
          ['RSS', `${status.runtime.rssMb} MB`],
          ['Node', status.runtime.nodeVersion],
          ['Env', status.runtime.environment],
          ['Last sweep', status.lastSweepAt ? fmtDate(status.lastSweepAt) : '—'],
        ] as [string, string][]).map(([k, v]) => (
          <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted">{k}</div>
            <div className="truncate text-sm font-semibold" title={v}>{v}</div>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        {status.subsystems.map(s => (
          <div key={s.key} className={`rounded-[10px] border px-4 py-3 ${
            s.mode === 'live' ? 'border-border bg-raised'
            : s.mode === 'baseline' ? 'border-yellow-500/40 bg-yellow-500/5'
            : 'border-border bg-raised opacity-80'
          }`}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-bold">{s.label}</span>
              <Badge tone={MODE_TONE[s.mode]}>{MODE_LABEL[s.mode]}</Badge>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>{s.detail}</span>
              {s.asOf && <span className="whitespace-nowrap">as of {fmtDate(s.asOf)}</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Report-delivery oversight: the scheduler's per-user ledger — when the
 *  branded-PDF cron fired, who received it, PDF size, sent/failed status. */
function ReportDeliveryPanel() {
  const qc = useQueryClient();
  const { data: accounts, isLoading } = useQuery({
    queryKey: ['admin-report-deliveries'],
    queryFn: () => api.get<ReportDeliveryAccountOverview[]>('/admin/report-deliveries'),
    refetchInterval: 60_000,
  });
  // Manual redelivery of failed scheduled reports: regenerate + re-send the
  // failed attempt's original recipients/template, then re-read the ledger.
  const [redelivering, setRedelivering] = useState(''); // the failing record's `at` — one at a time
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const redeliver = useMutation({
    mutationFn: ({ userId, at }: { userId: string; at: string }) =>
      api.post<{ ok: boolean; error?: string; template?: string }>('/admin/report-deliveries/' + encodeURIComponent(userId) + '/redeliver', { at }),
    onSuccess: (r, vars) => {
      setRedelivering('');
      setFlash({ ok: r.ok, message: r.ok ? `Redelivered — ${r.template ?? 'report'} sent` : `Redelivery failed: ${r.error ?? 'unknown'}` });
      qc.invalidateQueries({ queryKey: ['admin-report-deliveries'] });
    },
    onError: (e: Error) => {
      setRedelivering('');
      setFlash({ ok: false, message: e.message });
    },
  });
  const active = (accounts ?? []).filter(a => a.deliveryEnabled || a.history.length > 0);
  const accountRows = usePagedRows(active, [active.length]);
  if (isLoading) return <Spinner />;
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <div>
          <h2 className="font-bold">Report Delivery — Scheduled PDFs</h2>
          <p className="text-xs text-muted">Per-user ledger of scheduled executive-report deliveries · refreshes every 60s.</p>
        </div>
        <Badge tone="blue">{accounts?.filter(a => a.deliveryEnabled).length ?? 0} enabled</Badge>
      </div>
      {flash && (
        <div className={`flex items-center justify-between px-5 py-2 text-xs ${flash.ok ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>
          <span>{flash.message}</span>
          <button className="font-semibold" onClick={() => setFlash(null)}>Dismiss</button>
        </div>
      )}
      {accountRows.total === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-muted">No scheduled report delivery configured yet.</div>
      ) : (
        <div className="divide-y divide-border">
          {accountRows.pageRows.map(a => (
            <div key={a.userId} className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-bold">{a.userName}</span>
                  <span className="ml-2 text-xs text-muted">{a.userEmail}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={a.deliveryEnabled ? 'green' : 'gray'}>{a.deliveryEnabled ? `on · ${a.frequency}` : 'off'}</Badge>
                </div>
              </div>
              {a.history.length > 0 && (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-raised">
                      <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
                        <th className="px-3 py-2 font-semibold">Timestamp</th>
                        <th className="px-3 py-2 font-semibold">Delivery</th>
                        <th className="px-3 py-2 font-semibold">Recipients</th>
                        <th className="px-3 py-2 text-right font-semibold">PDF</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {a.history.map((h, i) => (
                        <tr key={`${h.at}-${i}`} className="text-xs">
                          <td className="whitespace-nowrap px-3 py-2 text-muted">{fmtDate(h.at)}</td>
                          <td className="px-3 py-2">{h.frequency} · {h.template}</td>
                          <td className="max-w-[280px] truncate px-3 py-2 text-muted" title={h.recipients.join(', ')}>{h.recipients.join(', ') || '—'}</td>
                          <td className="tabular-nums px-3 py-2 text-right">{h.pdfSizeBytes > 0 ? `${Math.round(h.pdfSizeBytes / 1024)} KB` : '—'}</td>
                          <td className="px-3 py-2">
                            <Badge tone={h.status === 'sent' ? 'green' : 'red'}>{h.status}</Badge>
                            {h.error && <span className="ml-2 text-red-500" title={h.error}>{h.error.slice(0, 50)}…</span>}
                            {h.status === 'failed' && (
                              <button
                                disabled={redelivering !== ''}
                                onClick={() => { setRedelivering(h.at); setFlash(null); redeliver.mutate({ userId: a.userId, at: h.at }); }}
                                className="ml-2 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold transition hover:border-accent/40 disabled:opacity-50"
                                title="Regenerate and re-send this failed report now"
                              >
                                {redelivering === h.at
                                  ? <span className="inline-flex items-center gap-1"><RefreshCw className="h-3 w-3 animate-spin" strokeWidth={2} aria-hidden="true" />retrying…</span>
                                  : <span className="inline-flex items-center gap-1"><RefreshCw className="h-3 w-3" strokeWidth={2} aria-hidden="true" />Redeliver</span>}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <TablePager page={accountRows.page} pageCount={accountRows.pageCount} total={accountRows.total} setPage={accountRows.setPage} label="accounts" />
    </div>
  );
}

/** MailDog SMTP transport health: effective endpoint (preset/env-resolved),
 *  credential PRESENCE (boolean — values never leave the server), transport
 *  readiness and the last verify handshake, plus a one-click test email via
 *  the existing admin test endpoint. Refreshes every 60s. */
function SmtpHealthPanel() {
  const [testTo, setTestTo] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const { data: h, isLoading } = useQuery({
    queryKey: ['admin-smtp-health'],
    queryFn: () => api.get<SmtpMailHealth>('/admin/smtp-health'),
    refetchInterval: 60_000,
  });
  const testEmail = useMutation({
    mutationFn: (to: string) => api.post<{ ok: boolean; message: string }>('/admin/global-settings/test/email', { to }),
    onSuccess: r => setTestResult(r),
    onError: (e: Error) => setTestResult({ ok: false, message: e.message }),
  });
  if (isLoading || !h) return <Spinner />;

  // Status: transport actually usable is the headline; verify state colors it.
  let tone: 'green' | 'gold' | 'red' | 'gray' = 'gray';
  let label = 'DEV OUTBOX';
  if (h.configured && !h.credsPresent) { tone = 'gold'; label = 'CREDENTIALS MISSING'; }
  else if (h.lastVerifyOk === true) { tone = 'green'; label = 'VERIFIED'; }
  else if (h.lastVerifyOk === false) { tone = 'red'; label = 'VERIFY FAILED'; }
  else if (h.configured && h.credsPresent) { tone = 'gold'; label = 'READY — NOT VERIFIED'; }
  else if (h.configured) { tone = 'gray'; label = 'CONFIGURED — NO CREDS'; }

  const rows: [string, ReactNode][] = [
    ['Provider', h.provider],
    ['Endpoint', h.configured ? `${h.host}:${h.port} · ${h.secure ? 'SSL/TLS' : 'STARTTLS'}` : 'not configured'],
    ['Credentials', h.credsPresent
      ? <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5 text-accent" strokeWidth={2.5} aria-hidden="true" />present (Secrets store)</span>
      : <span className="inline-flex items-center gap-1"><X className="h-3.5 w-3.5 text-red-500" strokeWidth={2.5} aria-hidden="true" />missing — SMTP_USER / SMTP_PASS</span>],
    ['Transport', h.transportReady ? 'resolved in-process' : 'not created yet'],
    ['Last verify',
      h.lastVerifyAt
        ? `${fmtDate(h.lastVerifyAt)} · ${h.lastVerifyOk ? 'OK' : `failed: ${h.lastVerifyError?.slice(0, 80)}${(h.lastVerifyError?.length ?? 0) > 80 ? '…' : ''}`}`
        : 'handshake not run yet'],
  ];

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">MailDog SMTP — Email Transport</h2>
          <p className="text-xs text-muted">Outbound email endpoint, credential presence and the last verify handshake · refreshes every 60s.</p>
        </div>
        <Badge tone={tone === 'red' ? 'red' : tone}>{label}</Badge>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([k, v]) => (
          <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted">{k}</div>
            <div className="truncate text-sm font-semibold" title={typeof v === 'string' ? v : undefined}>{v}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <span className="text-xs text-muted">Post a test email:</span>
        <input
          className="input max-w-xs"
          placeholder="operator@your-domain.com"
          value={testTo}
          onChange={e => setTestTo(e.target.value)}
        />
        <button
          disabled={!testTo || testEmail.isPending}
          onClick={() => testEmail.mutate(testTo)}
          className={`rounded-full border border-border px-3 py-1 text-xs font-semibold transition hover:border-accent/40 ${(!testTo || testEmail.isPending) ? 'text-muted' : ''}`}
        >
          {testEmail.isPending ? 'Sending…' : 'Send test'}
        </button>
        {testResult && (
          <span className={`text-xs ${testResult.ok ? 'text-accent' : 'text-red-500'}`} title={testResult.message}>
            {testResult.message}
          </span>
        )}
      </div>
    </div>
  );
}

export default function Health() {
  const { data, isLoading } = useQuery({
    queryKey: ['admin-health'],
    queryFn: () => api.get<HealthData>('/admin/health'),
    refetchInterval: 10000,
  });
  if (isLoading || !data) return <Spinner />;

  const avgUptime = data.services.reduce((a, s) => a + s.uptime30d, 0) / data.services.length;
  const avgLatency = Math.round(data.services.reduce((a, s) => a + s.latencyMs, 0) / data.services.length);
  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div>
      <PageHeader title="System Health Monitor" subtitle="Service status, performance, API health, errors, and uptime — refreshes every 10s." />

      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-4">
        <StatCard label="Avg Uptime (30d)" value={`${avgUptime.toFixed(2)}%`} icon="✓" />
        <StatCard label="Avg Latency" value={`${avgLatency}ms`} icon="⚡" />
        <StatCard label="Services Healthy" value={`${data.services.filter(s => s.status === 'healthy').length}/${data.services.length}`} icon="▣" />
        <StatCard label="Active Errors" value={String(data.errors.length)} icon="⚠" />
      </Reveal>

      {/* Live vs baseline system status */}
      <Reveal variant="fade-up" delay={50} className="mt-6">
        <SystemStatusPanel />
      </Reveal>

      {/* Service status */}
      <Reveal variant="fade-up" delay={100}>
        <div className="card mt-6 p-5">
          <h2 className="mb-4 font-bold">Service Status</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.services.map(s => (
              <div key={s.name} className={`rounded-[10px] border p-4 ${
                s.status === 'healthy' ? 'border-border bg-raised'
                : s.status === 'degraded' ? 'border-yellow-500/40 bg-yellow-500/5'
                : 'border-red-500/40 bg-red-500/5'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold">{s.name}</span>
                  <Badge tone={s.status === 'healthy' ? 'green' : s.status === 'degraded' ? 'gold' : 'red'}>{s.status}</Badge>
                </div>
                <div className="mt-2 flex justify-between text-xs text-muted">
                  <span>{s.latencyMs}ms latency</span>
                  <span>{s.uptime30d}% uptime</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      {/* Performance metrics */}
      <Reveal variant="fade-up" delay={200}>
        <GlassChartCard title="Performance Metrics — 24 hours" className="mt-6">
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.performance}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                <XAxis dataKey="time" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="cpu" stroke="#6366f1" strokeWidth={2} dot={false} name="CPU %" />
                <Line type="monotone" dataKey="memory" stroke="#eab308" strokeWidth={2} dot={false} name="Memory %" />
                <Line type="monotone" dataKey="latencyMs" stroke="#10b981" strokeWidth={2} dot={false} name="Latency (ms)" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>

      <Reveal variant="fade-up" delay={300} className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* API health */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">API Health — Integrations</h2>
          <div className="space-y-2">
            {data.apiIntegrations.map(i => (
              <div key={i.name} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-3 text-sm">
                <div>
                  <span className="font-semibold">{i.name}</span>
                  <span className="ml-2 text-xs text-muted">{i.status}</span>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <span className={i.responseMs > 500 ? 'text-yellow-600 font-semibold' : 'text-muted'}>{i.responseMs}ms</span>
                  <span className={i.successRate >= 99 ? 'text-accent font-semibold' : 'text-red-500 font-semibold'}>{i.successRate}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Error monitoring */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Error Monitoring</h2>
          <div className="space-y-2">
            {data.errors.map(e => (
              <div key={e.id} className="rounded-[10px] bg-raised px-4 py-3">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold">{e.service}</span>
                  <span className="text-muted">{fmtDate(e.time)} · ×{e.count}</span>
                </div>
                <div className="mt-1 text-sm">{e.message}</div>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      {/* Uptime reports */}
      <Reveal variant="fade-up" delay={400}>
        <GlassChartCard title="Uptime Report — 30 days" className="mt-6">
          <TrendArea data={data.uptimeSeries} dataKey="uptime" xKey="date" height={192} money={false} />
        </GlassChartCard>
      </Reveal>

      {/* Scheduled report delivery — per-user ledger */}
      <Reveal variant="fade-up" delay={450} className="mt-6">
        <ReportDeliveryPanel />
      </Reveal>

      {/* MailDog SMTP transport health */}
      <Reveal variant="fade-up" delay={500} className="mt-6">
        <ProviderKeyStatePanel />
      </Reveal>

      <Reveal variant="fade-up" delay={550} className="mt-6">
        <SmtpHealthPanel />
      </Reveal>
    </div>
  );
}
