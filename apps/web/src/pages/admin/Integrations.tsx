import { FormEvent, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle, ExternalLink, X } from 'lucide-react';
import type { IntegrationStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, ConfirmDialog, Modal, PageHeader, Spinner } from '../../components/ui';

const CATEGORY_LABEL: Record<IntegrationStatus['category'], string> = {
  bank: 'Bank Aggregation',
  accounting: 'Accounting / ERP',
  investment: 'Investment / Brokerage',
  collaboration: 'Alerts & Collaboration',
  market_data: 'Market Data',
  repo_execution: 'Repo Execution',
  kyc: 'KYC / Identity',
  file: 'File Import / Export',
};

const GROUPS = ['bank', 'investment', 'accounting', 'collaboration', 'kyc', 'market_data', 'repo_execution'] as const;

/** Mirror of the API's ProviderDef shapes from providerConfig.ts (field-keyed,
 *  labels only — secret VALUES never cross the API boundary). */
interface ProviderDef {
  id: string;
  name: string;
  category: IntegrationStatus['category'];
  description: string;
  fields: { key: string; label: string; secret?: boolean; placeholder?: string; required?: boolean }[];
  docsUrl?: string;
}

interface ProviderWithConfig extends ProviderDef {
  mode: 'live' | 'simulated';
  config: {
    configured: boolean;
    updatedAt?: string;
    fields: { key: string; label: string; secret: boolean; set: boolean }[];
  };
}

interface TestResult { ok: boolean; latencyMs: number; detail: string }

/** Providers whose auth uses a hosted OAuth consent screen (the five
 *  accounting adapters). They get a one-click "Connect" button inside the
 *  modal once credentials are saved, driving GET …/auth + a popup that
 *  closes the redirect loop through /oauth/:provider/callback. */
const OAUTH_PROVIDERS = ['quickbooks', 'xero', 'sage', 'freshbooks', 'zoho'];

/** Result the callback page postMessages back through the popup. */
interface OAuthHandoff { ok: boolean; message: string }

/** The provider's own auth URIs live on their developer portals; sandbox
 *  registers the platform callback route that closes the loop. */
const APP_OAUTH_CALLBACK = `${window.location.origin}/oauth/:provider/callback`;

/** Editable field row state: keyed per field, prefilled from nothing (secrets
 *  are write-only — the API masks them; leaving a secret blank KEEPS the stored
 *  value when the entry already exists, per saveProviderConfig semantics). */
function ConfigModal({ provider, onClose }: { provider: ProviderWithConfig; onClose: () => void }) {
  const qc = useQueryClient();
  const saved = useMutation({
    mutationFn: (values: Record<string, string>) => api.put(`/admin/integrations/${provider.id}/config`, { values }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-providers'] }); onClose(); },
  });
  const test = useMutation({
    mutationFn: () => api.post<TestResult>(`/admin/integrations/${provider.id}/test`, {}),
  });

  // ── One-click OAuth connect (accounting providers only) ─────────────────────
  const isOAuthProvider = OAUTH_PROVIDERS.includes(provider.id);
  const [oauthStatus, setOauthStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const popupRef = useRef<Window | null>(null);
  const handoffListenerRef = useRef<((e: MessageEvent) => void) | null>(null);

  useEffect(() => () => {
    // Popup may still be open when the modal unmounts — close it and drop the
    // postMessage listener so no stale window receives a late handoff.
    popupRef.current?.close();
    if (handoffListenerRef.current) window.removeEventListener('message', handoffListenerRef.current);
  }, []);

  const startOAuth = useMutation({
    mutationFn: async (): Promise<OAuthHandoff> => {
      const { url, state } = await api.get<{ url: string; state: string }>(`/integrations/${provider.id}/auth`);
      const w = window.open(url, 'provider-oauth', 'popup=true,width=520,height=680');
      if (!w) throw new Error('Popup blocked — allow popups for this site and try again.');
      popupRef.current = w;
      // The callback page uses state + code (already validated server-side by
      // OAuthCallbackSchema) to POST to /callback and postMessage the result.
      return new Promise<OAuthHandoff>((resolve, reject) => {
        const timer = setInterval(() => {
          if (w.closed) { cleanup(); reject(new Error('Authorization window was closed before completing.')); }
        }, 500);
        const cleanup = () => {
          clearInterval(timer);
          if (handoffListenerRef.current) window.removeEventListener('message', handoffListenerRef.current);
          handoffListenerRef.current = null;
        };
        const onMessage = (e: MessageEvent) => {
          if (e.source !== w || e.origin !== window.location.origin) return; // only trust our popup, same origin
          const data = e.data as OAuthHandoff;
          if (typeof data?.ok !== 'boolean' || typeof data?.message !== 'string') return;
          cleanup();
          resolve(data);
        };
        handoffListenerRef.current = onMessage;
        window.addEventListener('message', onMessage);
      });
    },
    onSuccess: (r) => {
      setOauthStatus(r);
      if (r.ok) qc.invalidateQueries({ queryKey: ['admin-providers'] });
    },
    onError: (e: Error) => { setOauthStatus({ ok: false, message: e.message }); popupRef.current?.close(); },
  });
  const oauthConnectLabel = startOAuth.isPending ? 'Connecting…' : provider.config.configured ? 'Connect' : 'Save credentials first';

  // ── One-click connect for NON-OAuth providers ────────────────────────────────
  // These providers are credential-based, not consent-based. "Connect" runs
  // their real server-side credential handshake (testProviderConnection):
  // MyStocks authenticates against the partner gateway, Slack/Teams deliver a
  // visible test message, Didit/Persona probe their keyed endpoints — once it
  // passes, the provider's mode flips from simulated to live everywhere.
  const oneClick = useMutation({
    mutationFn: () => api.post<TestResult>(`/admin/integrations/${provider.id}/test`, {}),
    onSuccess: (r) => {
      setOauthStatus({ ok: r.ok, message: r.detail });
      qc.invalidateQueries({ queryKey: ['admin-providers'] });
    },
    onError: (e: Error) => setOauthStatus({ ok: false, message: e.message }),
  });

  const initial: Record<string, string> = {};
  for (const f of provider.config.fields) initial[f.key] = '';

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const data = new FormData(e.target as HTMLFormElement);
    const values: Record<string, string> = {};
    for (const [k, v] of data.entries()) if (typeof v === 'string' && v.trim()) values[k] = v.trim();
    saved.mutate(values);
  };

  return (
    <Modal open onClose={onClose} title={`Configure ${provider.name}`}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p className="text-xs text-muted">{provider.description}</p>
        {provider.docsUrl && (
          <p className="text-xs text-muted">
            Official docs:{' '}
            <a href={provider.docsUrl} target="_blank" rel="noreferrer" className="text-accent underline">{provider.docsUrl.replace(/^https?:\/\//, '').slice(0, 60)}</a>
          </p>
        )}
        {provider.fields.map(f => {
          const cfg = provider.config.fields.find(c => c.key === f.key);
          const set = !!cfg?.set;
          // URL-typed fields get an app-side hint (the exact value to paste or
          // register on the provider's portal) while remaining fully editable.
          const isUrlField = f.key === 'redirect_uri' || f.key === 'webhook_url';
          const appHint = f.key === 'redirect_uri' && isOAuthProvider
            ? APP_OAUTH_CALLBACK.replace(':provider', provider.id)
            : undefined;
          return (
            <div key={f.key}>
              <label className="label">
                {f.label}
                {set && <span className="ml-2 inline-flex items-center gap-0.5 text-[10px] text-ok"><Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />set (saved)</span>}
                {f.required && !set && <span className="ml-2 text-[10px] text-bad">required</span>}
              </label>
              <input
                name={f.key}
                className="input"
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                placeholder={
                  set
                    ? f.secret
                      ? '••••••••  stored — type to replace'
                      : 'stored — type to replace'
                    : f.placeholder || (f.key === 'env' ? 'sandbox' : '')}
              />
              {isUrlField && (
                <p className="mt-1 text-[10px] text-muted">
                  {appHint ? <>Register this redirect URI in {provider.name}'s portal:{' '}
                    <code className="rounded bg-raised px-1.5 py-0.5 tabular-nums text-[10px]">{appHint}</code>
                    {' '}<button type="button" className="text-accent underline" onClick={() => navigator.clipboard?.writeText(appHint)}>copy</button></>
                    : <>Paste the provider-side endpoint (https://…). Edit freely — saving replaces the stored value.</>
                  }
                </p>
              )}
            </div>
          );
        })}
        {saved.isError && (
          <p className="text-xs text-bad">{(saved.error as Error).message}</p>
        )}
        {/* One-click connect — every provider gets it inside the Configure
            modal: OAuth providers open the provider's own consent screen; the
            rest run their real credential handshake server-side. Either way
            the admin connects with ONE CLICK after saving credentials. */}
        {oauthStatus && !isOAuthProvider && (
          <p className={`flex items-center gap-1 text-xs ${oauthStatus.ok ? 'text-ok' : 'text-bad'}`}>{oauthStatus.ok ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{oauthStatus.message}</p>
        )}
        <div className="rounded-[10px] bg-raised px-3 py-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">{isOAuthProvider ? 'Provider-hosted consent' : 'One-click connect'}</p>
              <p className="text-xs text-muted">
                {isOAuthProvider ? (
                  <>
                    Saves credentials, then opens {provider.name}'s authorization page in a popup.
                    Set the redirect URI in the provider portal to
                    <code className="ml-1 rounded bg-raised px-1.5 py-0.5 tabular-nums text-[10px]">
                      {APP_OAUTH_CALLBACK.replace(':provider', provider.id)}
                    </code>
                  </>
                ) : (
                  <>After saving credentials, this one click runs {provider.name}'s real credential handshake server-side (validates the stored keys against the live provider) — a pass flips the provider live everywhere.</>
                )}
              </p>
            </div>
            <button
              type="button"
              className="btn-primary shrink-0 !px-4 !py-2 text-xs"
              disabled={!provider.config.configured || startOAuth.isPending || oneClick.isPending}
              title={provider.config.configured ? (isOAuthProvider ? `Authorize ${provider.name} access` : `Validate ${provider.name} credentials and connect`) : 'Save the required credentials first — then one click connects.'}
              onClick={() => { setOauthStatus(null); if (isOAuthProvider) startOAuth.mutate(); else oneClick.mutate(); }}
            >
              {isOAuthProvider ? oauthConnectLabel : (oneClick.isPending ? 'Connecting…' : provider.config.configured ? 'Connect' : 'Save credentials first')}
            </button>
          </div>
          {isOAuthProvider && oauthStatus && (
            <p className={`mt-2 text-xs ${oauthStatus.ok ? 'text-ok' : 'text-bad'}`}>{oauthStatus.message}</p>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={test.isPending}
            onClick={() => test.mutate()}
          >
            {test.isPending ? 'Testing…' : 'Test connection'}
          </button>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saved.isPending}>
              {saved.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
        {test.data && (
          <p className={`text-xs ${test.data.ok ? 'text-ok' : 'text-bad'}`}>
            <span className={`inline-flex items-center gap-1 ${test.data.ok ? 'text-ok' : 'text-bad'}`}>{test.data.ok ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{test.data.detail} ({test.data.latencyMs} ms)</span>
          </p>
        )}
        {test.isError && <p className="text-xs text-bad">{(test.error as Error).message}</p>}
      </form>
    </Modal>
  );
}

export default function Integrations() {
  const qc = useQueryClient();
  const { data: providers, isLoading } = useQuery({
    queryKey: ['admin-providers'],
    queryFn: () => api.get<ProviderWithConfig[]>('/admin/integrations/providers'),
  });

  const [editing, setEditing] = useState<ProviderWithConfig | null>(null);
  const clear = useMutation({
    mutationFn: (id: string) => api.del(`/admin/integrations/${id}/config`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-providers'] }),
  });
  const [clearedId, setClearedId] = useState<string | undefined>(undefined);
  const [clearing, setClearing] = useState<ProviderWithConfig | null>(null);
  const confirmClear = () => {
    if (!clearing) return;
    setClearedId(clearing.id);
    clear.mutate(clearing.id, { onSettled: () => { setClearedId(undefined); setClearing(null); } });
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <PageHeader title="Integrations" subtitle="Health and mode of every external provider. Configure credentials per provider — stored encrypted at rest, secrets never leave the API." />

      {GROUPS.map(cat => {
        const list = providers?.filter(p => p.category === cat) ?? [];
        if (list.length === 0) return null;
        return (
          <div key={cat} className="mb-6">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">{CATEGORY_LABEL[cat]}</h2>
            <div className="grid gap-4 md:grid-cols-3">
              {list.map(p => (
                <div key={p.id} className="card flex flex-col p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-bold">{p.name}</h3>
                    <Badge tone={p.mode === 'live' ? 'green' : 'gray'}>{p.mode === 'live'
                      ? <span className="inline-flex items-center gap-1"><Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" />live</span>
                      : <span className="inline-flex items-center gap-1"><Circle className="h-2 w-2" strokeWidth={2} aria-hidden="true" />simulated</span>}</Badge>
                  </div>
                  <p className="mt-1.5 flex-1 text-xs text-muted">{p.description}</p>

                  {/* Config state: per-field set/not-set chips.
                   *  Field metadata (labels/placeholder) comes from the
                   *  catalog; live set-state comes from the config view. */}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {p.fields.map(f => {
                      const set = !!p.config.fields.find(c => c.key === f.key)?.set;
                      return (
                        <span
                          key={f.key}
                          title={f.label}
                          className={`rounded px-1.5 py-0.5 text-[10px] ${set ? 'bg-okbg text-ok' : 'bg-raised text-muted'}`}
                        >
                          {set && <Check className="mr-0.5 inline h-3 w-3 align-[-2px]" strokeWidth={2.5} aria-hidden="true" />}{f.label}
                        </span>
                      );
                    })}
                    {!p.config.configured && (
                      <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] text-muted">
                        not configured
                      </span>
                    )}
                  </div>

                  {p.config.updatedAt && (
                    <p className="mt-2 text-[10px] text-muted">Updated {new Date(p.config.updatedAt).toLocaleString()}</p>
                  )}

                  <div className="mt-3 flex items-center gap-2">
                    <button className="btn-ghost text-xs" onClick={() => setEditing(p)}>
                      Configure…
                    </button>
                    {p.docsUrl && (
                      <a className="text-xs text-accent underline" href={p.docsUrl} target="_blank" rel="noreferrer" title={`Open ${p.name}'s developer documentation`}>
                        <span className="inline-flex items-center gap-0.5">Docs <ExternalLink className="h-3 w-3" strokeWidth={2} aria-hidden="true" /></span>
                      </a>
                    )}
                    {p.config.configured && (
                      <button
                        className="btn-ghost text-xs text-bad"
                        disabled={clear.isPending && clearedId === p.id}
                        onClick={() => setClearing(p)}
                      >
                        {clear.isPending && clearedId === p.id ? 'Clearing…' : 'Clear'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {editing && <ConfigModal provider={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!clearing}
        onClose={() => setClearing(null)}
        onConfirm={confirmClear}
        busy={clear.isPending}
        title="Clear provider credentials"
        body={<>Clear the stored credentials for <span className="font-semibold text-text">{clearing?.name}</span>? It will run in simulated mode until new credentials are saved.</>}
        confirmLabel="Clear credentials"
      />
    </div>
  );
}
