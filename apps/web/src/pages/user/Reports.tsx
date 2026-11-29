import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import type { DeliverySettings, GeneratedReport, ReportDeliveryRecord, ReportTemplate } from '@sweeppro/shared';
import { api, getToken } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { Cashflow13wChart } from '../../components/Cashflow13wChart';
import { brandName } from '../../branding';

function downloadBlob(content: BlobPart, type: string, filename: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

async function downloadPdf(r: GeneratedReport) {
  // Preferred path: the server-stored PDF (survives restarts, works for every
  // persisted report). Falls back to the inline base64 on the report object.
  try {
    const res = await fetch(`/api/reports/${r.id}/pdf`, {
      headers: { Authorization: `Bearer ${getToken() ?? ''}` },
    });
    if (res.ok) {
      downloadBlob(await res.blob(), 'application/pdf', `sweeppro-${r.templateId}-${r.from}_to_${r.to}.pdf`);
      return;
    }
  } catch { /* fall through to inline base64 */ }
  if (!r.pdfBase64) return;
  const bin = atob(r.pdfBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  downloadBlob(bytes, 'application/pdf', `sweeppro-${r.templateId}-${r.from}_to_${r.to}.pdf`);
}

/** Open a print-friendly window rendering the report body. */
function printReport(r: GeneratedReport) {
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) return;
  const esc = r.content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  w.document.write(`<!doctype html><html><head><title>${brandName()} — ${r.name}</title>
<style>
  body{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;color:#111827;margin:40px auto;max-width:760px;line-height:1.55}
  h1{font-family:system-ui,sans-serif;font-size:20px;margin:0 0 4px}
  .sub{color:#6b7280;font-family:system-ui,sans-serif;font-size:12px;margin-bottom:24px}
  pre{white-space:pre-wrap;margin:0}
  @media print{body{margin:16mm}}
</style></head><body>
<h1>${brandName()} — ${r.name}</h1>
<div class="sub">${r.from} → ${r.to} · generated ${new Date(r.generatedAt).toUTCString()}</div>
<pre>${esc}</pre>
<script>window.onload = () => setTimeout(() => window.print(), 150);</script>
</body></html>`);
  w.document.close();
}

export default function Reports() {
  const qc = useQueryClient();
  const { data: templates, isLoading } = useQuery({ queryKey: ['report-templates'], queryFn: () => api.get<ReportTemplate[]>('/reports/templates') });
  const { data: history } = useQuery({ queryKey: ['report-history'], queryFn: () => api.get<GeneratedReport[]>('/reports/history') });
  const { data: delivery } = useQuery({ queryKey: ['report-delivery'], queryFn: () => api.get<DeliverySettings>('/reports/delivery') });
  // Scheduler's ledger of every branded-PDF delivery attempt (sent + failed).
  const { data: deliveryHistory } = useQuery({
    queryKey: ['report-delivery-history'],
    queryFn: () => api.get<ReportDeliveryRecord[]>('/reports/delivery/history'),
  });

  const deliveryRows = usePagedRows(deliveryHistory ?? [], [deliveryHistory]);
  const reportRows = usePagedRows(history ?? [], [history]);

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

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Executive Reports" subtitle="Institutional-grade reporting computed from your live ledger — performance, risk, liquidity, fees, and recommendations, with PDF download and automated delivery." />

      {/* Date range filter — presets + explicit clear so the window is always visible */}
      <div className="card mb-6 flex flex-wrap items-end gap-4 p-5">
        <div>
          <label className="label">From</label>
          <input className="input !w-44" type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} />
        </div>
        <div>
          <label className="label">To</label>
          <input className="input !w-44" type="date" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} />
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            ['7d', 7],
            ['30d', 30],
            ['90d', 90],
            ['WTD', 'wtd'],
            ['MTD', 'mtd'],
            ['QTD', 'qtd'],
            ['YTD', 'ytd'],
          ].map(([label, kind]) => (
            <button key={label as string} type="button"
              onClick={() => {
                const now = new Date();
                const to = now.toISOString().slice(0, 10);
                let from: Date;
                if (kind === 'wtd') { from = new Date(now); from.setDate(now.getDate() - ((now.getDay() + 6) % 7)); }
                else if (kind === 'mtd') { from = new Date(now.getFullYear(), now.getMonth(), 1); }
                else if (kind === 'qtd') { from = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1); }
                else if (kind === 'ytd') { from = new Date(now.getFullYear(), 0, 1); }
                else { from = new Date(now.getTime() - (kind as number) * 86400_000); }
                setRange({ from: from.toISOString().slice(0, 10), to });
              }}
              className="rounded-[10px] border border-border px-3 py-2 text-xs font-semibold text-muted transition hover:border-accent/40 hover:text-accent">
              {label}
            </button>
          ))}
          {(range.from || range.to) && (
            <button type="button" onClick={() => setRange({ from: '', to: '' })}
              className="rounded-xl px-3 py-2 text-xs font-semibold text-muted hover:text-bad">
              Clear
            </button>
          )}
        </div>
        <div className="text-xs text-muted">
          {range.from && range.to && range.from > range.to
            ? <span className="text-bad">From date is after To date — fix the range before generating.</span>
            : (range.from || range.to ? `Window: ${range.from || '…'} → ${range.to || '…'}` : 'Optional — defaults to the last 30 days.')}
        </div>
        {generate.isError && <div className="text-xs text-bad">{(generate.error as Error).message}</div>}
      </div>

      {/* 13-week cash-flow projection */}
      <Cashflow13wChart className="mb-6" />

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
            <button className="btn-primary mt-4 !py-2 text-xs"
              disabled={generate.isPending || (!!range.from && !!range.to && range.from > range.to)}
              onClick={() => generate.mutate(t.id)}>
              {generate.isPending ? 'Generating…' : range.from || range.to ? `Generate · ${range.from || '30d ago'} → ${range.to || 'today'}` : 'Generate now'}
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
              aria-label={delivery.enabled ? 'Disable scheduled delivery' : 'Enable scheduled delivery'}
              onClick={() => saveDelivery.mutate({ enabled: !delivery.enabled })}
              className={`relative h-7 w-12 rounded-full transition ${delivery.enabled ? 'bg-accent' : 'border border-border bg-raised'}`}>
              <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${delivery.enabled ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label">Frequency</label>
              <Combobox
                value={delivery.frequency}
                onChange={v => saveDelivery.mutate({ frequency: v as DeliverySettings['frequency'] })}
                ariaLabel="Report frequency"
                options={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]}
              />
            </div>
            <div className="sm:col-span-1">
              <label className="label">Report template</label>
              <Combobox
                value={delivery.templateId ?? 'auto'}
                onChange={v => saveDelivery.mutate({ templateId: v === 'auto' ? '' : v })}
                ariaLabel="Scheduled report template"
                options={[
                  { value: 'auto', label: `Auto (schedule default)` },
                  ...(templates ?? []).map(t => ({ value: t.id, label: t.name, keywords: t.description })),
                ]}
              />
              <div className="mt-1 text-xs text-muted">Choose which report the schedule emails — or leave it matching the frequency.</div>
            </div>
            <div>
              <label className="label">Recipients (comma-separated)</label>
              <input className="input" defaultValue={delivery.recipients.join(', ')}
                onBlur={e => saveDelivery.mutate({ recipients: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
            </div>
            <label className="flex items-end gap-2 pb-2.5 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-ok" checked={delivery.includeCharts}
                onChange={e => saveDelivery.mutate({ includeCharts: e.target.checked })} />
              Include charts
            </label>
          </div>
          <p className="mt-3 text-xs text-muted">Reports are emailed as PDF to recipients on the chosen schedule.</p>
        </div>
      )}

      {/* Delivery history — when the scheduler fired, who got the PDF, how big */}
      {delivery && (
        <div className="card mt-6 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
            <h2 className="font-bold">Delivery history</h2>
            <span className="text-xs text-muted">Scheduled deliveries · newest first</span>
          </div>
          {deliveryHistory && deliveryHistory.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-raised">
                  <tr>
                    <Th>Timestamp</Th>
                    <Th>Schedule</Th>
                    <Th>Recipients</Th>
                    <Th className="text-right">PDF size</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {deliveryRows.pageRows.map((h, i) => (
                    <tr key={`${h.at}-${i}`}>
                      <Td className="whitespace-nowrap text-muted">{fmtDate(h.at)}</Td>
                      <Td>
                        <span className="font-semibold capitalize">{h.frequency}</span>
                        <span className="block text-xs text-muted">{h.template}</span>
                      </Td>
                      <Td className="max-w-[260px] text-xs text-muted">
                        <span title={h.recipients.join(', ')}>{h.recipients.join(', ') || '—'}</span>
                      </Td>
                      <Td className="text-right tabular-nums">{h.pdfSizeBytes > 0 ? `${Math.round(h.pdfSizeBytes / 1024)} KB` : '—'}</Td>
                      <Td>
                        <Badge tone={h.status === 'sent' ? 'green' : 'red'}>{h.status === 'sent' ? 'Delivered' : `Failed${h.error ? '' : ''}`}</Badge>
                        {h.error && <span className="ml-2 text-xs text-bad" title={h.error}>{h.error.slice(0, 60)}…</span>}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="px-5 py-10 text-center text-sm text-muted">
              {delivery.enabled
                ? 'Scheduled — the next delivery will appear here after it fires.'
                : 'Delivery is disabled — turn it on above to receive scheduled reports.'}
            </div>
          )}
          <TablePager page={deliveryRows.page} pageCount={deliveryRows.pageCount} total={deliveryRows.total} setPage={deliveryRows.setPage} label="deliveries" />
        </div>
      )}

      {/* History */}
      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Report history</div>
        {history && history.length > 0 ? (
          <div className="divide-y divide-border">
            {reportRows.pageRows.map(r => (
              <div key={r.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold">{r.name}</div>
                    <div className="text-xs text-muted">{r.from} → {r.to} · generated {fmtDate(r.generatedAt)}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button className="rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => setPreview(r)}>View</button>
                    <button className="inline-flex items-center gap-1 rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent" onClick={() => downloadPdf(r)}><Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />PDF</button>
                    <button className="inline-flex items-center gap-1 rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40"
                      onClick={() => downloadBlob(r.content, 'text/plain', `sweeppro-${r.templateId}-${r.to}.txt`)}><Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />TXT</button>
                    <button className="inline-flex items-center gap-1 rounded-lg bg-raised px-3 py-1.5 text-xs font-semibold hover:border-accent/40" onClick={() => printReport(r)}><Printer className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />Print</button>
                  </div>
                </div>
                {r.meta && (
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <span className="rounded-full bg-raised px-2.5 py-1">{r.meta.sweeps} sweeps</span>
                    <span className="rounded-full bg-raised px-2.5 py-1">{fmtMoney(r.meta.volume)} volume</span>
                    <span className="rounded-full bg-raised px-2.5 py-1 text-accent">{fmtMoney(r.meta.interest)} interest</span>
                    <span className="rounded-full bg-raised px-2.5 py-1">{fmtMoney(r.meta.fees)} fees</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="px-5 py-10 text-center text-sm text-muted">No reports generated yet — pick a template above.</div>
        )}
        <TablePager page={reportRows.page} pageCount={reportRows.pageCount} total={reportRows.total} setPage={reportRows.setPage} label="reports" />
      </div>

      {/* Preview modal */}
      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.name ?? ''}>
        {preview && (
          <div className="space-y-3">
            {preview.meta && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ['Sweeps', String(preview.meta.sweeps)],
                  ['Volume', fmtMoney(preview.meta.volume)],
                  ['Interest', fmtMoney(preview.meta.interest)],
                  ['Fees', fmtMoney(preview.meta.fees)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wide text-muted">{k}</div>
                    <div className="text-sm font-bold">{v}</div>
                  </div>
                ))}
              </div>
            )}
            <pre className="max-h-[26rem] overflow-auto whitespace-pre-wrap rounded-[10px] bg-raised p-4 tabular-nums text-xs leading-relaxed">{preview.content}</pre>
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn-ghost" onClick={() => setPreview(null)}>Close</button>
              <button className="btn-ghost inline-flex items-center gap-1.5" onClick={() => printReport(preview)}><Printer className="h-4 w-4" strokeWidth={2} aria-hidden="true" />Print</button>
              <button className="btn-ghost inline-flex items-center gap-1.5" onClick={() => downloadBlob(preview.content, 'text/plain', `sweeppro-${preview.templateId}-${preview.to}.txt`)}><Download className="h-4 w-4" strokeWidth={2} aria-hidden="true" />TXT</button>
              <button className="btn-primary inline-flex items-center gap-1.5" onClick={() => downloadPdf(preview)}><Download className="h-4 w-4" strokeWidth={2} aria-hidden="true" />Download PDF</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
