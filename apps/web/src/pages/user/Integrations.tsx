import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WebhookInfo } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, Td, Th, fmtDate } from '../../components/ui';

interface SandboxKeyInfo {
  id: string;
  name: string;
  maskedKey: string;
  createdAt: string;
  lastUsedAt?: string;
}

interface SandboxKeyCreated extends SandboxKeyInfo {
  rawKey: string;
}

const CATEGORIES = [
  { name: 'Accounting', items: ['QuickBooks Online (recommended)', 'Xero', 'Sage', 'FreshBooks', 'Zoho Books'] },
  { name: 'Investment Platforms', items: ['Fidelity Institutional', 'Charles Schwab', 'Vanguard'] },
  { name: 'Market Data', items: ['Bloomberg Terminal', 'Refinitiv Eikon'] },
  { name: 'Tax Software', items: ['TurboTax Business', 'TaxAct', 'H&R Block'] },
  { name: 'Notifications', items: ['Slack alerts', 'Microsoft Teams', 'Custom webhooks'] },
];

const WEBHOOK_EVENTS = [
  'sweep.completed', 'sweep.failed', 'interest.received', 'rule.triggered',
  // Repo provider lifecycle
  'repo.order.submitted', 'repo.order.settled', 'repo.order.failed', 'repo.order.cancelled',
  'repo.interest.credited', 'repo.margin.call', 'repo.position.changed',
];

interface MyIntegration { userId: string; name: string; connectedAt: string }

export default function Integrations() {
  const qc = useQueryClient();
  const { data: keys, isLoading } = useQuery({ queryKey: ['sandbox-keys'], queryFn: () => api.get<SandboxKeyInfo[]>('/sandbox-keys') });
  const { data: hooks } = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<WebhookInfo[]>('/webhooks') });
  const { data: mine } = useQuery({ queryKey: ['my-integrations'], queryFn: () => api.get<MyIntegration[]>('/integrations/mine') });

  const toggleIntegration = useMutation({
    mutationFn: (name: string) => api.post<{ name: string; connected: boolean }>(`/integrations/${encodeURIComponent(name)}/toggle`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-integrations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const [keyModal, setKeyModal] = useState(false);
  const [hookModal, setHookModal] = useState(false);
  const [keyForm, setKeyForm] = useState({ name: '' });
  const [hookForm, setHookForm] = useState({ url: '', events: ['sweep.completed'] as string[] });
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const createKey = useMutation({
    mutationFn: () => api.post<SandboxKeyCreated>('/sandbox-keys', { name: keyForm.name }),
    onSuccess: k => {
      setKeyModal(false); setError('');
      setCreatedKey(k.rawKey); // real server-minted key, shown once
      qc.invalidateQueries({ queryKey: ['sandbox-keys'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const deleteKey = useMutation({
    mutationFn: (id: string) => api.del(`/sandbox-keys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sandbox-keys'] }),
  });

  const createHook = useMutation({
    mutationFn: () => api.post('/webhooks', hookForm),
    onSuccess: () => { setHookModal(false); qc.invalidateQueries({ queryKey: ['webhooks'] }); },
    onError: (e: Error) => setError(e.message),
  });

  const deleteHook = useMutation({
    mutationFn: (id: string) => api.del(`/webhooks/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }),
  });

  const submitKey = (e: FormEvent) => { e.preventDefault(); createKey.mutate(); };
  const submitHook = (e: FormEvent) => { e.preventDefault(); createHook.mutate(); };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Integrations" subtitle="Connect accounting, investment, and data platforms — plus API access." />

      {/* Catalog */}
      <div className="grid gap-4 md:grid-cols-2">
        {CATEGORIES.map(cat => (
          <div key={cat.name} className="card p-5">
            <h3 className="mb-3 font-bold">{cat.name}</h3>
            <div className="space-y-2">
              {cat.items.map(item => {
                const baseName = item.replace(' (recommended)', '');
                const connected = mine?.some(i => i.name === baseName);
                const busy = toggleIntegration.isPending && toggleIntegration.variables === baseName;
                return (
                  <div key={item} className="flex items-center justify-between rounded-xl bg-raised px-3 py-2.5 text-sm">
                    <span>{item}</span>
                    <button
                      className={`text-xs font-semibold ${connected ? 'text-muted hover:text-red-500' : 'text-accent hover:underline'}`}
                      disabled={busy}
                      onClick={() => toggleIntegration.mutate(baseName)}>
                      {busy ? '…' : connected ? '✓ Connected — Disconnect' : 'Connect'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Sandbox keys */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">API Access</span>
          <button className="btn-primary !px-4 !py-2 text-xs" onClick={() => { setCreatedKey(null); setKeyModal(true); }}>+ Generate sandbox key</button>
        </div>
        {keys && keys.length > 0 ? (
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Name</Th><Th>Key</Th><Th>Created</Th><Th>Last used</Th><Th>Actions</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {keys.map(k => (
                <tr key={k.id}>
                  <Td className="font-medium">{k.name}</Td>
                  <Td className="font-mono text-xs">{k.maskedKey}</Td>
                  <Td className="text-xs text-muted">{new Date(k.createdAt).toLocaleDateString()}</Td>
                  <Td className="text-xs text-muted">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString() : 'Never'}</Td>
                  <Td className="text-right">
                    <button className="text-sm text-muted hover:text-red-500" onClick={() => deleteKey.mutate(k.id)}>Revoke</button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="px-5 py-8 text-center text-sm text-muted">No sandbox keys yet.</div>
        )}
      </div>

      {/* Webhooks */}
      <div className="card mt-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <span className="font-bold">Webhooks</span>
          <button className="btn-primary !px-4 !py-2 text-xs" onClick={() => setHookModal(true)}>+ Add webhook</button>
        </div>
        {hooks && hooks.length > 0 ? (
          <div className="divide-y divide-border">
            {hooks.map(w => (
              <div key={w.id} className="flex items-center justify-between px-5 py-4">
                <div>
                  <div className="font-mono text-sm">{w.url}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {w.events.map(e => <Badge key={e} tone="blue">{e}</Badge>)}
                  </div>
                </div>
                <button className="text-sm text-muted hover:text-red-500" onClick={() => deleteHook.mutate(w.id)}>Remove</button>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-5 py-8 text-center text-sm text-muted">No webhooks configured.</div>
        )}
      </div>

      {/* Sandbox key modal */}
      <Modal open={keyModal} onClose={() => setKeyModal(false)} title="Generate sandbox key">
        <form onSubmit={submitKey} className="space-y-4">
          <div>
            <label className="label">Key name</label>
            <input className="input" value={keyForm.name} onChange={e => setKeyForm({ ...keyForm, name: e.target.value })}
              placeholder="e.g. Local integration testing" required />
          </div>
          <p className="text-sm text-muted">
            Sandbox keys (<code className="font-mono text-xs">sk_test_…</code>) authenticate every <code className="font-mono text-xs">/api</code> endpoint
            at the sandbox rate limit of 100 req/min — maximum of 5 keys.
          </p>
          {error && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setKeyModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={createKey.isPending}>Generate</button>
          </div>
        </form>
      </Modal>

      {/* Created key reveal */}
      <Modal open={!!createdKey} onClose={() => setCreatedKey(null)} title="API key created">
        <div className="space-y-4 text-sm">
          <p className="text-muted">Copy this key now — it will not be shown again.</p>
          <div className="break-all rounded-xl bg-raised px-4 py-3 font-mono text-xs">{createdKey}</div>
          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => {
              navigator.clipboard?.writeText(createdKey ?? '');
              setCreatedKey(null);
            }}>Copy & close</button>
          </div>
        </div>
      </Modal>

      {/* Webhook modal */}
      <Modal open={hookModal} onClose={() => setHookModal(false)} title="Add webhook">
        <form onSubmit={submitHook} className="space-y-4">
          <div>
            <label className="label">Endpoint URL</label>
            <input className="input" type="url" value={hookForm.url} onChange={e => setHookForm({ ...hookForm, url: e.target.value })}
              placeholder="https://myapp.com/sweeppro-webhook" required />
          </div>
          <div>
            <label className="label">Events</label>
            <div className="space-y-2">
              {WEBHOOK_EVENTS.map(ev => (
                <label key={ev} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-emerald-500"
                    checked={hookForm.events.includes(ev)}
                    onChange={e => setHookForm(f => ({
                      ...f,
                      events: e.target.checked ? [...f.events, ev] : f.events.filter(x => x !== ev),
                    }))} />
                  <span className="font-mono text-xs">{ev}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setHookModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={createHook.isPending}>Add webhook</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
