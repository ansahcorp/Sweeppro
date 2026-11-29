import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import { api, setToken } from '../api';
import type { AuthResponse } from '@sweeppro/shared';
import AuthLayout from '../components/auth/AuthLayout';

/** Consumes /magic-login?token=… — single-use emailed sign-in link. */
export default function MagicLogin() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working');
  const [error, setError] = useState('');
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    if (!token) { setState('error'); setError('This sign-in link is missing its token. Request a new one from the sign-in page.'); return; }
    (async () => {
      try {
        const res = await api.post<AuthResponse>('/auth/magic-login', { token });
        setToken(res.token);
        setState('ok');
        setTimeout(() => nav(res.user.role === 'user' ? '/app' : res.user.role === 'liquidity_manager' ? '/manager' : '/admin', { replace: true }), 900);
      } catch (e) {
        setState('error');
        setError(e instanceof Error ? e.message : 'This sign-in link is invalid or has expired — request a new one.');
      }
    })();
  }, [token, nav]);

  return (
    <AuthLayout title="Magic-link sign in" subtitle="Confirming your one-time sign-in link.">
      <div className="text-center">
        {state === 'working' && (
          <>
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            <h1 className="mt-4 font-heading text-lg font-bold">Signing you in…</h1>
            <p className="mt-1 text-sm text-muted">Validating your one-time sign-in link.</p>
          </>
        )}
        {state === 'ok' && (
          <>
            <Check className="mx-auto h-8 w-8 text-accent" strokeWidth={2} aria-hidden="true" />
            <h1 className="mt-3 font-heading text-lg font-bold">You're in</h1>
            <p className="mt-1 text-sm text-muted">Taking you to your dashboard…</p>
          </>
        )}
        {state === 'error' && (
          <>
            <X className="mx-auto h-8 w-8 text-bad" strokeWidth={2} aria-hidden="true" />
            <h1 className="mt-3 font-heading text-lg font-bold">Link didn't work</h1>
            <p className="mt-1 text-sm text-muted">{error}</p>
            <button className="btn-primary mt-5" onClick={() => nav('/login', { replace: true })}>Back to sign in</button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
