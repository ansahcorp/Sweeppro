import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, setToken } from '../api';
import { useAuth } from '../auth';
import AuthLayout from '../components/auth/AuthLayout';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { useBranding } from '../branding';

const DEMO = [
  { label: 'User', email: 'user@sweep.pro' },
  { label: 'User 2', email: 'user2@sweep.pro' },
  { label: 'Liquidity Manager', email: 'manager@sweep.pro' },
  { label: 'Admin', email: 'admin@sweep.pro' },
];

const HOME: Record<string, string> = { user: '/app', liquidity_manager: '/manager', admin: '/admin' };

export default function Login() {
  const brand = useBranding();
  useDocumentMeta('Sign in — SweepPro', 'Sign in to your SweepPro portal for corporate treasurers, liquidity managers, and administrators.', '/login');
  const [email, setEmail] = useState('user@sweep.pro');
  const [password, setPassword] = useState('demo1234');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  const complete = (token: string, home: string) => {
    setToken(token);
    navigate(home, { replace: true });
    window.location.reload();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await api.login(email, password) as { token?: string; user?: { role: string }; requires2fa?: boolean; challengeId?: string };
      if (res.requires2fa && res.challengeId) {
        setChallengeId(res.challengeId);
        return;
      }
      complete(res.token!, HOME[res.user!.role] ?? '/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const verify2fa = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await api.post<{ token: string; user: { role: string } }>('/auth/2fa/verify', { challengeId, code });
      complete(res.token, HOME[res.user.role] ?? '/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!loading && user) navigate(HOME[user.role] ?? '/app', { replace: true });
  }, [loading, user, navigate]);

  return (
    <AuthLayout
      title={challengeId ? 'Two-factor authentication' : 'Sign in'}
      subtitle={challengeId ? 'Enter the 6-digit code from your authenticator app.' : `Access your ${brand.platformName} portal.`}
      footer={
        challengeId
          ? <>Wrong account? <button className="font-semibold text-accent hover:underline" onClick={() => { setChallengeId(null); setCode(''); setError(''); }}>Back to sign in</button></>
          : <>New to {brand.platformName}? <Link to="/register" className="font-semibold text-accent hover:underline">Create an account</Link></>
      }
    >
      {challengeId ? (
        <form onSubmit={verify2fa} className="space-y-4">
          <div>
            <label className="label" htmlFor="totp">Verification code</label>
            <input id="totp" className="input text-center tabular-nums text-xl tracking-[0.4em]" inputMode="numeric"
              autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            <div className="mt-1 text-xs text-muted">Enter the 6-digit code from your authenticator app.</div>
          </div>
          {error && <div role="alert" className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? 'Verifying…' : 'Verify'}</button>
        </form>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="label" htmlFor="password">Password</label>
              <Link to="/forgot" className="mb-1.5 text-xs font-semibold text-accent hover:underline">Forgot password?</Link>
            </div>
            <input id="password" className="input" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
          </div>
          {error && <div role="alert" className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>

          <div className="rounded-2xl border border-dashed border-border p-4">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Demo accounts · password demo1234</div>
            <div className="space-y-1.5">
              {DEMO.map(d => (
                <button key={d.email} type="button"
                  onClick={() => { setEmail(d.email); setPassword('demo1234'); setError(''); }}
                  className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-sm transition hover:bg-raised">
                  <span>{d.label}</span>
                  <span className="text-muted">{d.email}</span>
                </button>
              ))}
            </div>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
