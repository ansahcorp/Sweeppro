import { FormEvent, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { api } from '../api';
import AuthLayout from '../components/auth/AuthLayout';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { useBranding } from '../branding';

const WHO_WE_NEED = [
  { who: 'Corporate treasurers & finance teams', detail: 'Companies holding operating cash that currently sits idle in low-yield accounts.' },
  { who: 'High-net-worth individuals', detail: 'Personal liquidity that should earn overnight without locking funds away.' },
  { who: 'Liquidity managers & family offices', detail: 'Operators deploying client cash across yield portfolios with full audit trails.' },
  { who: 'Platform admins & operations', detail: 'Teams who need portfolios, allocations, reconciliations and compliance reporting in one place.' },
];

const WHAT_YOU_GET = [
  'Overnight sweeps — excess cash moves into high-yield portfolios after cutoff and returns with interest by morning.',
  'Wallet operations — send, receive, convert currencies and manage escrow without leaving the platform.',
  'Bank connections — link accounts via Plaid, Salt Edge, Mono and regional providers.',
  'AI insights — cash-flow forecasts and threshold optimization tuned to your balances.',
  'Full control — sweep rules, schedules, buffers and fallback portfolios you configure yourself.',
  'Audit-ready — hash-chained transaction ledger, reconciliation and scheduled reports.',
];

/**
 * Full-site maintenance screen — replaces every route while
 * VITE_MAINTENANCE_MODE is on. Collects waitlist signups via POST /api/waitlist.
 */
export default function Maintenance() {
  const brand = useBranding();
  useDocumentMeta('SweepPro — Coming soon', 'SweepPro is in private beta. Join the waitlist for early access to engine-powered overnight liquidity sweeps.');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await api.post<{ alreadyRegistered?: boolean }>('/waitlist', { email, name, company });
      setDuplicate(!!res.alreadyRegistered);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      wide
      title="We'll be right back"
      subtitle={`${brand.platformName} is in private beta while we onboard our first treasury partners.`}
    >
      {done ? (
        <div className="rounded-2xl border border-accent/30 bg-accent/10 p-5 text-center">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-white"><Check className="h-5 w-5" strokeWidth={2.5} aria-hidden="true" /></div>
          <p className="font-semibold">{duplicate ? "You're already on the list" : "You're on the list"}</p>
          <p className="mt-1 text-sm text-muted">
            {duplicate
              ? "This email already joined the waitlist — we'll reach out when your spot opens."
              : "Thanks for your interest. We'll email you the moment early access opens."}
          </p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-muted">
            Leave your email and we'll save you a spot. No spam — one note when we open the doors.
          </p>
          <div>
            <label className="label" htmlFor="wl-email">Work email</label>
            <input id="wl-email" className="input" type="email" autoComplete="email" placeholder="you@company.com"
              value={email} onChange={e => setEmail(e.target.value)} required autoFocus />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="wl-name">Name <span className="text-muted">(optional)</span></label>
              <input id="wl-name" className="input" autoComplete="name" value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="wl-company">Company <span className="text-muted">(optional)</span></label>
              <input id="wl-company" className="input" autoComplete="organization" value={company} onChange={e => setCompany(e.target.value)} />
            </div>
          </div>
          {error && <div role="alert" className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? 'Joining…' : 'Join the waitlist'}</button>
        </form>
      )}

      <div className="mt-10 space-y-8 border-t border-border pt-8">
        <section>
          <h3 className="font-heading text-sm font-bold uppercase tracking-wide text-muted">Who we're onboarding first</h3>
          <ul className="mt-3 space-y-3">
            {WHO_WE_NEED.map(({ who, detail }) => (
              <li key={who} className="flex gap-3">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <div>
                  <div className="text-sm font-semibold">{who}</div>
                  <div className="text-sm text-muted">{detail}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="font-heading text-sm font-bold uppercase tracking-wide text-muted">What {brand.platformName} does for you</h3>
          <ul className="mt-3 space-y-2.5">
            {WHAT_YOU_GET.map(item => (
              <li key={item} className="flex gap-3 text-sm text-muted">
                <span className="mt-0.5 shrink-0 text-accent"><ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" /></span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AuthLayout>
  );
}
