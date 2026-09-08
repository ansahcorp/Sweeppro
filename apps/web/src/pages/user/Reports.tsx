import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeliverySettings, GeneratedReport, ReportTemplate } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, fmtDate } from '../../components/ui';

export default function Reports() {
  const qc = useQueryClient();
  const { data: templates, isLoading } = useQuery({ queryKey: ['report-templates'], queryFn: () => api.get<ReportTemplate[]>('/reports/templates') });
  const { data: history } = useQuery({ queryKey: ['report-history'], queryFn: () => api.get<GeneratedReport[]>('/reports/history') });
  const { data: delivery } = useQuery({ queryKey: ['report-delivery'], queryFn: () => api.get<DeliverySettings>('/reports/delivery') });

  const [preview, setPreview] = useState<GeneratedReport | null>(null);
  const [range, setRange] = useState({ from: '', to: '' });

  const generate = useMutation({
    mutationFn: (templateId: string) => api.post<GeneratedReport>('/reports/generate', {
      templateId, from: range.from || undefined, to: range.to || undefined,
    }),
    onSuccess: r => {
      setPreview(r);
      qc.invalidateQueries({ queryKey: ['report-history'] });
    },
  });

  const saveDelivery = useMutation({
    mutationFn: (patch: Partial<DeliverySettings>) => api.patch<DeliverySettings>('/reports/delivery', patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['report-delivery'] }),
  });

  const download = (r: GeneratedReport) => {
    const blob = new Blob([r.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `sweeppro-${r.templateId}-${r.to}.txt`; a.click();
    URL.revokeObjectURL(url);
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Executive Reports" subtitle="Customizable templates computed from your live data, with automated delivery." />

      {/* Date range */}
      <div className="card mb-6 flex flex-wrap items-end gap-4 p-5">
        <div>
          <label className="label">From</label>
          <input className="input !w-44" type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} />
        </div>
        <div>
          <label className="label">To</label>
          <input className="input !w-44" type="date" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} />
        </div>
        <div className="text-xs text-muted">Optional — defaults to the last 30 days. Applies to all generated reports.</div>
      </div>

      {/* Templates */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {templates?.map(t => (
          <div key={t.id} className="card flex flex-col p-5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-bold">{t.name}</h3>
              <Badge tone={t.cadence === 'on-demand' ? 'blue' : 'gold'}>{t.cadence}</Badge>
            </div>
            <p className="mt-2 flex-1 text-sm text-muted">{t.description}</p>
            <div className="mt-3 text-xs text-muted">Audience: {t.audience}</div>
            <button className="btn-primary mt-4 !py-2 text-xs" disabled={generate.isPending}
              onClick={() => generate.mutate(t.id)}>
              {generate.isPending ? 'Generating…' : 'Generate now'}
            </button>
          </div>
        ))}
      </div>

      {/* Automated delivery */}
      {delivery && (
        <div className="card mt-6 p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-bold">Automated delivery</h2>
            <button
              onClick={() => saveDelivery.mutate({ enabled: !delivery.enabled })}
              className={`relative h-7 w-12 rounded-full transition ${delivery.enabled ? 'bg-accent' : 'border border-border bg-raised'}`}>
              <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${delivery.enabled ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label">Frequency</label>
              <select className="input" value={delivery.frequency}
                onChange={e => saveDelivery.mutate({ frequency: e.target.value as DeliverySettings['frequency'] })}>
                <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
              </select>
            </div>
            <div>
              <label className="label">Recipients (comma-separated)</label>
              <input className="input" defaultValue={delivery.recipients.join(', ')}
                onBlur={e => saveDelivery.mutate({ recipients: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
            </div>
            <label className="flex items-end gap-2 pb-2.5 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-emerald-500" checked={delivery.includeCharts}
                onChange={e => saveDelivery.mutate({ includeCharts: e.target.checked })} />
              Include charts
            </label>
          </div>
          <p className="mt-3 text-xs text-muted">Reports are emailed as PDF to recipients on the chosen schedule.</p>
        </div>
      )}

      {/* History */}
      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Report history</div>
        {history && history.length > 0 ? (
          <div className="divide-y divide-border">
            {history.map(r => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div>
                  <div className="text-sm font-semibold">{r.name}</div>
                  <div className="text-xs text-muted">{r.from} → {r.to} · generated {fmtDate(r.generatedAt)}</div>
                </div>
                <div className="flex gap-2">
                  <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => setPreview(r)}>View</button>
                  <button className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent" onClick={() => download(r)}>⬇ Download</button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-5 py-10 text-center text-sm text-muted">No reports generated yet — pick a template above.</div>
        )}
      </div>

      {/* Preview modal */}
      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.name ?? ''}>
        {preview && (
          <div className="space-y-3">
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-raised p-4 font-mono text-xs leading-relaxed">{preview.content}</pre>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setPreview(null)}>Close</button>
              <button className="btn-primary" onClick={() => download(preview)}>⬇ Download</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
