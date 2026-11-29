import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, TriangleAlert } from 'lucide-react';
import type { SystemConfig } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner } from '../../components/ui';

export default function Config() {
  const qc = useQueryClient();
  const { data: config, isLoading } = useQuery({ queryKey: ['admin-config'], queryFn: () => api.get<SystemConfig>('/admin/config') });
  const [form, setForm] = useState<SystemConfig | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { if (config) setForm({ ...config }); }, [config]);

  const save = useMutation({
    mutationFn: () => api.patch<SystemConfig>('/admin/config', {
      global: form!.global, processing: form!.processing, limits: form!.limits, maintenance: form!.maintenance,
    }),
    onSuccess: () => { setSaved(true); setTimeout(() => setSaved(false), 2500); qc.invalidateQueries({ queryKey: ['admin-config'] }); },
  });

  const toggleFlag = useMutation({
    mutationFn: (id: string) => api.patch(`/admin/config/flags/${id}`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-config'] }),
  });

  if (isLoading || !form) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="System Configuration"
        subtitle="Core platform settings, feature flags, and global configurations."
        action={
          <button className="btn-primary inline-flex items-center gap-1.5" onClick={() => save.mutate(undefined)} disabled={save.isPending}>
            {!save.isPending && saved && <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
            {save.isPending ? 'Saving…' : saved ? 'Saved' : 'Save configuration'}
          </button>
        }
      />

      {/* Maintenance mode banner */}
      {form.maintenance.enabled && (
        <div className="mb-6 flex items-center gap-2 rounded-[10px] border border-blue-500/40 bg-blue-500/5 px-4 py-3 text-sm font-semibold text-blue-500">
          <TriangleAlert className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" /> Maintenance mode is ENABLED — new sweeps are paused platform-wide.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Global settings */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Global Settings</h2>
          <div className="space-y-4">
            <div>
              <label className="label">Minimum sweep amount (USD)</label>
              <input className="input" type="number" min={0} step={500} value={form.global.minSweepAmount}
                onChange={e => setForm({ ...form, global: { ...form.global, minSweepAmount: Number(e.target.value) } })} />
            </div>
            <div>
              <label className="label">Default funds-return time</label>
              <input className="input" type="time" value={form.global.defaultReturnTime}
                onChange={e => setForm({ ...form, global: { ...form.global, defaultReturnTime: e.target.value } })} />
            </div>
            <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
              <div>
                <div className="font-semibold">Allow weekend sweeps</div>
                <div className="text-xs text-muted">When disabled, Friday excess sweeps Monday morning.</div>
              </div>
              <button
                onClick={() => setForm({ ...form, global: { ...form.global, allowWeekendSweeps: !form.global.allowWeekendSweeps } })}
                className={`relative h-7 w-12 rounded-full transition ${form.global.allowWeekendSweeps ? 'bg-accent' : 'border border-border bg-raised'}`}>
                <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${form.global.allowWeekendSweeps ? 'left-6' : 'left-1'}`} />
              </button>
            </div>
          </div>
        </div>

        {/* Processing rules */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Processing Rules</h2>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Sweep cutoff time</label>
              <input className="input" type="time" value={form.processing.sweepCutoffTime}
                onChange={e => setForm({ ...form, processing: { ...form.processing, sweepCutoffTime: e.target.value } })} />
            </div>
            <div>
              <label className="label">Return time</label>
              <input className="input" type="time" value={form.processing.returnTime}
                onChange={e => setForm({ ...form, processing: { ...form.processing, returnTime: e.target.value } })} />
            </div>
            <div>
              <label className="label">Batch interval (min)</label>
              <input className="input" type="number" min={1} max={60} value={form.processing.batchIntervalMinutes}
                onChange={e => setForm({ ...form, processing: { ...form.processing, batchIntervalMinutes: Number(e.target.value) } })} />
            </div>
            <div>
              <label className="label">Max retries</label>
              <input className="input" type="number" min={0} max={10} value={form.processing.maxRetries}
                onChange={e => setForm({ ...form, processing: { ...form.processing, maxRetries: Number(e.target.value) } })} />
            </div>
            <div className="col-span-2">
              <label className="label">Retry backoff (minutes)</label>
              <input className="input" type="number" min={1} value={form.processing.retryBackoffMinutes}
                onChange={e => setForm({ ...form, processing: { ...form.processing, retryBackoffMinutes: Number(e.target.value) } })} />
            </div>
          </div>
        </div>

        {/* Transaction limits */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Transaction Limits</h2>
          <div className="space-y-4">
            <div>
              <label className="label">System daily maximum</label>
              <input className="input" type="number" min={1000000} step={1000000} value={form.limits.systemDailyMax}
                onChange={e => setForm({ ...form, limits: { ...form.limits, systemDailyMax: Number(e.target.value) } })} />
            </div>
            <div>
              <label className="label">Per-user daily default</label>
              <input className="input" type="number" min={10000} step={100000} value={form.limits.perUserDailyDefault}
                onChange={e => setForm({ ...form, limits: { ...form.limits, perUserDailyDefault: Number(e.target.value) } })} />
            </div>
            <div>
              <label className="label">Large-transaction approval threshold</label>
              <input className="input" type="number" min={100000} step={100000} value={form.limits.largeTxApprovalThreshold}
                onChange={e => setForm({ ...form, limits: { ...form.limits, largeTxApprovalThreshold: Number(e.target.value) } })} />
            </div>
          </div>
        </div>

        {/* Maintenance mode */}
        <div className="card p-5">
          <h2 className="mb-4 font-bold">Maintenance Mode</h2>
          <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
            <div>
              <div className="font-semibold">Enable maintenance mode</div>
              <div className="text-xs text-muted">Pauses new sweeps; in-flight sweeps complete normally.</div>
            </div>
            <button
              onClick={() => setForm({ ...form, maintenance: { ...form.maintenance, enabled: !form.maintenance.enabled } })}
              className={`relative h-7 w-12 rounded-full transition ${form.maintenance.enabled ? 'bg-blue-500' : 'border border-border bg-raised'}`}>
              <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${form.maintenance.enabled ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
          <div className="mt-4 space-y-4">
            <div>
              <label className="label">Maintenance window</label>
              <input className="input" value={form.maintenance.window}
                onChange={e => setForm({ ...form, maintenance: { ...form.maintenance, window: e.target.value } })} />
            </div>
            <div>
              <label className="label">User-facing message</label>
              <textarea className="input min-h-16" value={form.maintenance.message}
                onChange={e => setForm({ ...form, maintenance: { ...form.maintenance, message: e.target.value } })} />
            </div>
            <div>
              <label className="label">Notify hours before</label>
              <input className="input" type="number" min={1} max={168} value={form.maintenance.notifyHoursBefore}
                onChange={e => setForm({ ...form, maintenance: { ...form.maintenance, notifyHoursBefore: Number(e.target.value) } })} />
            </div>
          </div>
        </div>
      </div>

      {/* Feature flags */}
      <div className="card mt-6 p-5">
        <h2 className="mb-1 font-bold">Feature Flags</h2>
        <p className="mb-4 text-sm text-muted">Enable or disable platform features instantly, platform-wide.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {form.featureFlags.map(f => (
            <button key={f.id} onClick={() => toggleFlag.mutate(f.id)}
              className="flex items-center justify-between gap-3 rounded-[10px] bg-raised p-4 text-left transition hover:border-accent/40">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {f.name} <Badge tone={f.enabled ? 'green' : 'gray'}>{f.enabled ? 'on' : 'off'}</Badge>
                </div>
                <div className="mt-0.5 text-xs text-muted">{f.description}</div>
              </div>
              <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${f.enabled ? 'bg-accent' : 'border border-border bg-surface'}`}>
                <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${f.enabled ? 'left-6' : 'left-1'}`} />
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
