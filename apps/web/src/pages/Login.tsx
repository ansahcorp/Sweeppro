import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { startAuthentication } from '@simplewebauthn/browser';
import type { AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { Fingerprint, MailCheck } from 'lucide-react';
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
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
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
    setBusy(true); setError(''); setMagicLinkSent(false);
    try {
      const res = await api.login(email, password) as { token?: string; user?: { role: string }; requires2fa?: boolean; challengeId?: string };
      if (res.requires2fa && res.challengeId) {
        setChallengeId(res.challengeId);
        setUseBackupCode(false);
        return;
      }
      complete(res.token!, HOME[res.user!.role] ?? '/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  // Passkey sign-in: fetch ceremony options for this email, run the platform
  // authenticator, then verify. Falls back silently to password on cancel.
  const passkeyLogin = async () => {
    setBusy(true); setError('');
    try {
      const { options } = await api.post<{ options: unknown | null }>('/auth/passkey/login/options', { email: email.trim().toLowerCase() });
      if (!options) { setError('No passkey is registered for this account — sign in with your password.'); return; }
      const assertion = await startAuthentication({ optionsJSON: options as never });
      const res = await api.post<{ token: string; user: { role: string } }>('/auth/passkey/login/verify', {
        response: assertion as unknown as AuthenticationResponseJSON,
      });
      complete(res.token, HOME[res.user.role] ?? '/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passkey sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  // Magic link: silent-200 endpoint — always claim sent to avoid account
  // enumeration; the email either arrives or it doesn't.
  const sendMagicLink = async () => {
    setBusy(true); setError('');
    try {
      await api.post('/auth/magic-link/request', { email: email.trim().toLowerCase() });
      setMagicLinkSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send sign-in link');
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
            <label className="label" htmlFor="totp">{useBackupCode ? 'Backup code' : 'Verification code'}</label>
            {useBackupCode ? (
              <input id="totp" className="input text-center tabular-nums tracking-[0.3em] uppercase"
                autoComplete="off" maxLength={9} placeholder="XXXX-XXXX" value={code}
                onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))} required autoFocus />
            ) : (
              <input id="totp" className="input text-center tabular-nums text-xl tracking-[0.4em]" inputMode="numeric"
                autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            )}
            <div className="mt-1 text-xs text-muted">
              {useBackupCode ? 'Enter one of your one-time backup codes (XXXX-XXXX).' : 'Enter the 6-digit code from your authenticator app.'}
            </div>
          </div>
          <button type="button" className="text-xs font-semibold text-accent hover:underline" onClick={() => { setUseBackupCode(!useBackupCode); setCode(''); setError(''); }}>
            {useBackupCode ? 'Use authenticator code instead' : 'Lost your device? Use a backup code'}
          </button>
          {error && <div role="alert" className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <button className="btn-primary w-full" disabled={busy || (useBackupCode ? code.replace(/-/g, '').length !== 8 : code.length !== 6)}>
            {busy ? 'Verifying…' : 'Verify'}
          </button>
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

          {magicLinkSent ? (
            <div className="rounded-xl bg-accent/10 px-4 py-3 text-sm text-accent">
              <span className="inline-flex items-center gap-2 font-semibold"><MailCheck className="h-4 w-4" /> Check your email</span>
              <div className="mt-1 text-xs">If an account exists for {email}, a sign-in link is on its way — it expires in 15 minutes.</div>
            </div>
          ) : (
            <>
              <div className="relative flex items-center gap-3">
                <span className="h-px flex-1 bg-border" />
                <span className="text-xs font-semibold uppercase tracking-wide text-muted">or</span>
                <span className="h-px flex-1 bg-border" />
              </div>
              <button type="button" className="btn-ghost w-full !py-2.5 text-sm" disabled={busy || !email.includes('@')} onClick={passkeyLogin}>
                <span className="inline-flex items-center gap-2"><Fingerprint className="h-4 w-4" /> Sign in with a passkey</span>
              </button>
              <button type="button" className="btn-ghost w-full !py-2.5 text-sm" disabled={busy || !email.includes('@')} onClick={sendMagicLink}>
                <span className="inline-flex items-center gap-2"><MailCheck className="h-4 w-4" /> Email me a sign-in link</span>
              </button>
            </>
          )}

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
