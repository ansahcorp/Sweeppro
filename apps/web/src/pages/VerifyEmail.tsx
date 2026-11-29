import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import { api } from '../api';

/** Consumes /verify-email?token=… — single-use emailed verification link. */
export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working');
  const [error, setError] = useState('');
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    if (!token) { setState('error'); setError('This verification link is missing its token. Request a new one from Account Settings.'); return; }
    (async () => {
      try {
        await api.post('/auth/token/consume', { token, kind: 'email_verify' });
        setState('ok');
      } catch (e) {
        setState('error');
        setError(e instanceof Error ? e.message : 'This verification link is invalid or has expired.');
      }
    })();
  }, [token]);

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-md p-8 text-center">
        {state === 'working' && (
          <>
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            <h1 className="mt-4 font-heading text-lg font-extrabold">Verifying your email…</h1>
            <p className="mt-1 text-sm text-muted">One moment.</p>
          </>
        )}
        {state === 'ok' && (
          <>
            <Check className="mx-auto h-8 w-8 text-accent" strokeWidth={2} aria-hidden="true" />
            <h1 className="mt-3 font-heading text-lg font-extrabold">Email verified</h1>
            <p className="mt-1 text-sm text-muted">Your email is confirmed. You can close this page or head back to the app.</p>
            <Link className="btn-primary mt-5 inline-block" to="/app">Go to dashboard</Link>
          </>
        )}
        {state === 'error' && (
          <>
            <X className="mx-auto h-8 w-8 text-red-500" strokeWidth={2} aria-hidden="true" />
            <h1 className="mt-3 font-heading text-lg font-extrabold">Verification failed</h1>
            <p className="mt-1 text-sm text-muted">{error}</p>
            <Link className="btn-primary mt-5 inline-block" to="/app/settings">Account settings</Link>
          </>
        )}
      </div>
    </div>
  );
}
