import { FormEvent, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, setToken } from '../api';
import AuthLayout from '../components/auth/AuthLayout';
import { useDocumentMeta } from '../hooks/useDocumentMeta';

function strength(pw: string): { score: number; label: string; tone: string } {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const labels = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong', 'Excellent'];
  const tones = ['bg-red-500', 'bg-red-500', 'bg-yellow-500', 'bg-yellow-500', 'bg-accent', 'bg-accent'];
  return { score, label: labels[score], tone: tones[score] };
}

export default function Register() {
  useDocumentMeta('Create your account — SweepPro', 'Open a SweepPro account in minutes. No subscriptions — pay only a percentage per swept transaction.', '/register');
  const [form, setForm] = useState({ name: '', organization: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const navigate = useNavigate();
  const pw = useMemo(() => strength(form.password), [form.password]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (form.password !== form.confirm) { setError('Passwords do not match'); return; }
    if (!accepted) { setError('Please accept the Terms and Privacy Policy'); return; }
    setBusy(true); setError('');
    try {
      const res = await api.post<{ token: string }>('/auth/register', form);
      setToken(res.token);
      navigate('/app/onboarding', { replace: true });
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Start earning on idle cash tonight. No subscription, no minimums."
      footer={<>Already have an account? <Link to="/login" className="font-semibold text-accent hover:underline">Sign in</Link></>}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="name">Full name</label>
          <input id="name" className="input" autoComplete="name" value={form.name}
            onChange={e => setForm({ ...form, name: e.target.value })} required maxLength={80} />
        </div>
        <div>
          <label className="label" htmlFor="org">Organization <span className="font-normal normal-case text-muted/70">(optional)</span></label>
          <input id="org" className="input" autoComplete="organization" value={form.organization}
            onChange={e => setForm({ ...form, organization: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="email">Work email</label>
          <input id="email" className="input" type="email" autoComplete="email" value={form.email}
            onChange={e => setForm({ ...form, email: e.target.value })} required />
        </div>
        <div>
          <label className="label" htmlFor="password">Password (min 8 characters)</label>
          <input id="password" className="input" type="password" autoComplete="new-password" value={form.password}
            onChange={e => setForm({ ...form, password: e.target.value })} required minLength={8} />
          {form.password && (
            <div className="mt-2" aria-live="polite">
              <div className="h-1.5 overflow-hidden rounded-full bg-raised">
                <div className={`h-full rounded-full transition-all duration-300 ${pw.tone}`} style={{ width: `${(pw.score / 5) * 100}%` }} />
              </div>
              <div className="mt-1 text-xs text-muted">Password strength: {pw.label}</div>
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="confirm">Confirm password</label>
          <input id="confirm" className="input" type="password" autoComplete="new-password" value={form.confirm}
            onChange={e => setForm({ ...form, confirm: e.target.value })} required />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-emerald-500" checked={accepted}
            onChange={e => setAccepted(e.target.checked)} />
          <span className="text-muted">I agree to the <Link to="/legal/terms" className="font-semibold text-accent hover:underline">Terms of Service</Link> and <Link to="/legal/privacy" className="font-semibold text-accent hover:underline">Privacy Policy</Link></span>
        </label>
        {error && <div role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
      </form>
    </AuthLayout>
  );
}
