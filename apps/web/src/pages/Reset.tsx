import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import AuthLayout from '../components/auth/AuthLayout';
import { useDocumentMeta } from '../hooks/useDocumentMeta';

export default function Reset() {
  useDocumentMeta('Set a new password — SweepPro', 'Choose a new password for your SweepPro account.', '/reset');
  const { token } = useParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) { setError('Passwords do not match'); return; }
    setBusy(true); setError('');
    try {
      await api.post('/auth/reset', { token, password });
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a strong password of at least 8 characters."
      footer={<Link to="/login" className="inline-flex items-center gap-1 font-semibold text-accent hover:underline"><ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />Back to sign in</Link>}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="password">New password</label>
          <input id="password" className="input" type="password" autoComplete="new-password" value={password}
            onChange={e => setPassword(e.target.value)} required minLength={8} autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="confirm">Confirm new password</label>
          <input id="confirm" className="input" type="password" autoComplete="new-password" value={confirm}
            onChange={e => setConfirm(e.target.value)} required minLength={8} />
        </div>
        {error && <div role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</div>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Saving…' : 'Reset password'}</button>
      </form>
    </AuthLayout>
  );
}
