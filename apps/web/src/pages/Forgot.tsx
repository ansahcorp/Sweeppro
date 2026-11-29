import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check } from 'lucide-react';
import { api } from '../api';
import AuthLayout from '../components/auth/AuthLayout';
import { useDocumentMeta } from '../hooks/useDocumentMeta';

export default function Forgot() {
  useDocumentMeta('Reset your password — SweepPro', 'Request a password reset link for your SweepPro account.', '/forgot');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [demoToken, setDemoToken] = useState<string | null>(null);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await api.post<{ ok: boolean; demoResetToken?: string }>('/auth/forgot', { email });
      setSent(true);
      setDemoToken(res.demoResetToken ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Forgot your password?"
      subtitle="Enter your account email and we'll send a reset link."
      footer={<Link to="/login" className="inline-flex items-center gap-1 font-semibold text-accent hover:underline"><ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />Back to sign in</Link>}
    >
      {sent ? (
        <div className="space-y-4" role="status">
          <div className="rounded-2xl bg-accent/10 p-4 text-sm">
            <div className="inline-flex items-center gap-1.5 font-bold text-accent"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Check your email</div>
            <p className="mt-1 text-muted">
              If an account exists for {email}, a reset link is on its way. The link expires in 30 minutes.
            </p>
          </div>
          {demoToken && (
            <div className="rounded-2xl border border-dashed border-border p-4 text-sm">
              <div className="font-semibold">Demo mode</div>
              <p className="mt-1 text-muted">Email delivery isn't configured, so here's your link:</p>
              <Link to={`/reset/${demoToken}`} className="mt-2 block break-all font-mono text-xs font-semibold text-accent hover:underline">
                /reset/{demoToken}
              </Link>
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">Account email</label>
            <input id="email" className="input" type="email" autoComplete="email" value={email}
              onChange={e => setEmail(e.target.value)} required autoFocus />
          </div>
          {error && <div role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
        </form>
      )}
    </AuthLayout>
  );
}
