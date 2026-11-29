// OAuth redirect landing for the five provider-hosted consent flows
// (QuickBooks, Xero, Sage, FreshBooks, Zoho Books).
//
// The provider redirects the admin's browser here with ?code=…&state=… (plus
// realmId for QuickBooks). This page relays those to the API's
// POST /integrations/:provider/callback — which validates the CSRF state,
// exchanges the code for tokens, and fetches accounts — and then hands the
// result back to the opening Configure modal via postMessage so the popup
// can close itself.
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Check, Loader2, X } from 'lucide-react';
import { api } from '../api';
import { brandName } from '../branding';

const OAUTH_PROVIDERS = ['quickbooks', 'xero', 'sage', 'freshbooks', 'zoho'];

export default function OAuthCallback() {
  const { provider = '' } = useParams();
  const [search] = useSearchParams();
  const [result, setResult] = useState<{ ok: boolean; message: string; accountCount?: number } | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    if (!OAUTH_PROVIDERS.includes(provider)) {
      setResult({ ok: false, message: `Unknown OAuth provider "${provider}".` });
      setBusy(false);
      return;
    }
    const error = search.get('error');
    const errorDescription = search.get('error_description');
    if (error) {
      // Provider-level refusal (user denied, misconfigured redirect URI, etc).
      setResult({ ok: false, message: errorDescription || error });
      setBusy(false);
      return;
    }
    const code = search.get('code');
    const state = search.get('state');
    if (!code) {
      setResult({ ok: false, message: 'Authorization code missing from the redirect.' });
      setBusy(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // Same API client as the app session — the Bearer token is attached and
        // the OAuthCallbackSchema { code, realmId?, state? } contract holds.
        const body = provider === 'quickbooks'
          ? { code, state: state ?? undefined, realmId: search.get('realmId') ?? undefined }
          : { code, state: state ?? undefined };
        const r = await api.post<{ accountCount?: number }>(
          `/integrations/${provider}/callback`,
          body,
        );
        if (cancelled) return;
        const msg = `✓ Connected — ${r.accountCount ?? 0} account(s) linked via ${provider}.`;
        // accountCount rides along in the handoff so the user-side portal can
        // record the link (POST /integrations/mine/connect). The admin modal
        // ignores it — extra fields are backward compatible there.
        setResult({ ok: true, message: msg, accountCount: r.accountCount });
      } catch (e) {
        if (cancelled) return;
        setResult({ ok: false, message: e instanceof Error ? e.message : 'Callback exchange failed.' });
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [provider, search]);

  // Hand the outcome to the opener (the Configure modal) and let the popup
  // close itself after the admin gets a brief look at the result.
  useEffect(() => {
    if (!result) return;
    try {
      window.opener?.postMessage(result, window.location.origin);
    } catch { /* opener refused — nothing more this page can do */ }
    const t = setTimeout(() => window.close(), 1200);
    document.title = `${brandName()} OAuth — ${result.ok ? 'connected' : 'failed'}`;
    return () => clearTimeout(t);
  }, [result]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-raised p-4">
      <div className="card max-w-md w-full p-6 text-center">
        <div className={`mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full text-xl ${busy ? 'bg-raised text-muted' : result?.ok ? 'bg-badbg text-ok' : 'bg-okbg text-bad'}`}>
          {busy ? <Loader2 className="h-6 w-6 animate-spin" strokeWidth={2} aria-hidden="true" /> : result?.ok ? <Check className="h-6 w-6" strokeWidth={2} aria-hidden="true" /> : <X className="h-6 w-6" strokeWidth={2} aria-hidden="true" />}
        </div>
        <h1 className="mb-2 text-lg font-bold">
          {busy ? 'Completing authorization…' : result?.ok ? 'Provider connected' : 'Authorization failed'}
        </h1>
        <p className={busy ? 'text-sm text-muted' : `text-sm ${result?.ok ? 'text-ok' : 'text-bad'}`}>
          {busy ? 'Exchanging the authorization code — this window will close itself.' : result?.message}
        </p>
        {!busy && result && !result.ok && (
          <button className="btn-ghost mt-4 text-sm" onClick={() => window.close()}>Close</button>
        )}
      </div>
    </div>
  );
}
