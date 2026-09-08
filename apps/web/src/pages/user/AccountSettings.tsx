import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountSettings as Settings, ActiveSession, NotificationPrefs } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, fmtDate } from '../../components/ui';
import { useQrMatrix } from '../../hooks/useQrMatrix';

const NOTIFICATION_OPTIONS: { key: keyof NotificationPrefs; label: string; hint: string }[] = [
  { key: 'sweepCompletion', label: 'Sweep completion', hint: 'Confirmations when overnight sweeps return' },
  { key: 'sweepFailures', label: 'Sweep failures', hint: 'Immediate alert on any failed sweep' },
  { key: 'interestMilestones', label: 'Interest milestones', hint: 'Quarterly and annual earning milestones' },
  { key: 'thresholdSuggestions', label: 'Optimizer suggestions', hint: 'When the engine finds a better threshold' },
  { key: 'weeklyDigest', label: 'Weekly digest', hint: 'Summary of activity and earnings every Monday' },
  { key: 'securityAlerts', label: 'Security alerts', hint: 'New logins, password and 2FA changes' },
];

export default function AccountSettingsPage() {
  const qc = useQueryClient();
  const { data: settings, isLoading } = useQuery({ queryKey: ['account-settings'], queryFn: () => api.get<Settings>('/settings/account') });
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<ActiveSession[]>('/settings/account/sessions') });
  const [form, setForm] = useState<Settings | null>(null);
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { if (settings) setForm(settings); }, [settings]);

  const save = useMutation({
    mutationFn: (f: Settings) => api.patch<Settings>('/settings/account', f),
    onSuccess: () => { setMsg({ ok: true, text: 'Profile saved' }); setTimeout(() => setMsg(null), 2500); qc.invalidateQueries({ queryKey: ['account-settings'] }); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
  });

  const changePw = useMutation({
    mutationFn: () => api.post('/settings/account/password', pw),
    onSuccess: () => { setPw({ currentPassword: '', newPassword: '' }); setMsg({ ok: true, text: 'Password changed' }); setTimeout(() => setMsg(null), 2500); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
  });

  // Real TOTP enrollment flow: setup returns an otpauth:// URI (rendered as a
  // QR code via an inline SVG generator); enroll verifies the 6-digit code.
  const [twoFaModal, setTwoFaModal] = useState(false);
  const [twoFaUri, setTwoFaUri] = useState<string | null>(null);
  const [twoFaSecret, setTwoFaSecret] = useState<string | null>(null);
  const [twoFaCode, setTwoFaCode] = useState('');
  const [twoFaError, setTwoFaError] = useState('');

  const startTwoFa = useMutation({
    mutationFn: async () => {
      const setup = await api.get<{ uri: string; secret: string; enrolledAlready: boolean }>('/auth/2fa/setup');
      return setup;
    },
    onSuccess: s => { setTwoFaUri(s.uri); setTwoFaSecret(s.secret); setTwoFaModal(true); setTwoFaError(''); setTwoFaCode(''); },
    onError: (e: Error) => setTwoFaError(e.message),
  });

  const enrollTwoFa = useMutation({
    mutationFn: (code: string) => api.post<{ ok: boolean; enrolled: boolean }>('/auth/2fa/enroll', { code }),
    onSuccess: () => {
      setTwoFaModal(false);
      if (form) setForm({ ...form, twoFactorEnabled: true });
      qc.invalidateQueries({ queryKey: ['account-settings'] });
    },
    onError: (e: Error) => setTwoFaError(e.message),
  });

  const disableTwoFa = useMutation({
    mutationFn: (code: string) => api.post<{ ok: boolean; enrolled: boolean }>('/auth/2fa/disable', { code }),
    onSuccess: () => {
      setTwoFaModal(false);
      if (form) setForm({ ...form, twoFactorEnabled: false });
      qc.invalidateQueries({ queryKey: ['account-settings'] });
    },
    onError: (e: Error) => setTwoFaError(e.message),
  });

  const revokeSession = useMutation({
    mutationFn: (id: string) => api.post(`/settings/account/sessions/${id}/revoke`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });

  // ── Email verification + magic-link sign-in ────────────────────────────────
  const { data: emailState, refetch: refetchEmailState } = useQuery({
    queryKey: ['email-state'],
    queryFn: () => api.get<{ email: string; emailVerified: boolean; magicLinkEnabled: boolean }>('/auth/email/status'),
  });
  const [emailMsg, setEmailMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const flashEmail = (ok: boolean, text: string) => { setEmailMsg({ ok, text }); setTimeout(() => setEmailMsg(null), 3000); };

  const sendVerification = useMutation({
    mutationFn: () => api.post<{ ok: boolean; sent: boolean }>('/auth/email/verify-request', {}),
    onSuccess: (r) => flashEmail(true, r.sent ? 'Verification email sent — check your inbox.' : 'Your email is already verified.'),
    onError: (e: Error) => flashEmail(false, e.message),
  });
  const requestMagicLink = useMutation({
    mutationFn: () => api.post<{ ok: boolean; sent: boolean; link?: string }>('/auth/magic-link/request', {}),
    onSuccess: (r) => flashEmail(true, r.sent ? 'Sign-in link emailed — it expires in 15 minutes.' : 'Magic-link sign-in is not enabled for your account.'),
    onError: (e: Error) => flashEmail(false, e.message),
  });
  const toggleMagicLink = useMutation({
    mutationFn: (enabled: boolean) => api.patch<{ magicLinkEnabled: boolean }>('/auth/magic-link', { enabled }),
    onSuccess: () => { flashEmail(true, 'Preference saved'); qc.invalidateQueries({ queryKey: ['email-state'] }); },
    onError: (e: Error) => flashEmail(false, e.message),
  });

  const toggleNotif = (key: keyof NotificationPrefs) => {
    if (!form) return;
    const next = { ...form.notifications, [key]: !form.notifications[key] } as NotificationPrefs;
    setForm({ ...form, notifications: next });
    save.mutate({ ...form, notifications: next });
  };

  if (isLoading || !form) return <Spinner />;

  return (
    <div>
      <PageHeader title="Account Settings" subtitle="Profile, security preferences, and notification settings." />

      {msg && (
        <div className={`mb-4 rounded-xl px-4 py-2.5 text-sm ${msg.ok ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>{msg.text}</div>
      )}

      {/* Email verification & passwordless sign-in */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Email & Sign-in</h2>
        {emailMsg && (
          <div className={`mb-4 rounded-xl px-4 py-2.5 text-sm ${emailMsg.ok ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>{emailMsg.text}</div>
        )}
        {emailState ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-raised p-4">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold">
                  Email verification <Badge tone={emailState.emailVerified ? 'green' : 'gold'}>{emailState.emailVerified ? 'Verified' : 'Unverified'}</Badge>
                </div>
                <div className="mt-0.5 text-xs text-muted">{emailState.email} · verification enables magic-link sign-in and higher API limits.</div>
              </div>
              {!emailState.emailVerified && (
                <button className="btn-ghost !py-2 text-sm" disabled={sendVerification.isPending} onClick={() => sendVerification.mutate()}>
                  {sendVerification.isPending ? 'Sending…' : 'Send verification email'}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-raised p-4">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold">
                  Magic-link sign-in
                  <button type="button" onClick={() => toggleMagicLink.mutate(!emailState.magicLinkEnabled)} disabled={toggleMagicLink.isPending}
                    className={`relative h-6 w-11 shrink-0 rounded-full transition ${emailState.magicLinkEnabled ? 'bg-accent' : 'border border-border bg-surface'}`}>
                    <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${emailState.magicLinkEnabled ? 'left-6' : 'left-1'}`} />
                  </button>
                </div>
                <div className="mt-0.5 text-xs text-muted">Sign in from any device with a one-time emailed link — no password needed.</div>
              </div>
              <button className="btn-ghost !py-2 text-sm" disabled={requestMagicLink.isPending || !emailState.magicLinkEnabled} onClick={() => requestMagicLink.mutate()}>
                {requestMagicLink.isPending ? 'Sending…' : 'Email me a sign-in link'}
              </button>
            </div>
          </div>
        ) : (
          <Spinner label="Loading email preferences…" />
        )}
      </div>

      {/* Profile */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Profile</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Full name</label>
            <input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Email</label>
            <input className="input opacity-60" value={form.email} disabled />
          </div>
          <div>
            <label className="label">Organization</label>
            <input className="input" value={form.organization} onChange={e => setForm({ ...form, organization: e.target.value })} />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div>
            <label className="label">Timezone</label>
            <select className="input" value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })}>
              {['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Asia/Singapore'].map(tz => <option key={tz}>{tz}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <button className="btn-primary" onClick={() => save.mutate(form)} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save profile'}
          </button>
        </div>
      </div>

      {/* Security */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Security</h2>
        <div className="flex items-center justify-between rounded-xl bg-raised p-4">
          <div>
            <div className="flex items-center gap-2 font-semibold">
              Two-factor authentication <Badge tone={form.twoFactorEnabled ? 'green' : 'red'}>{form.twoFactorEnabled ? 'Enabled' : 'Disabled'}</Badge>
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {form.twoFactorEnabled
                ? 'TOTP codes required at every login. Disabling requires a valid code.'
                : 'Add a TOTP authenticator app (Google Authenticator, 1Password, Authy…). Required for treasury roles.'}
            </div>
          </div>
          <button
            onClick={() => { setTwoFaError(''); startTwoFa.mutate(); }}
            disabled={startTwoFa.isPending}
            className="btn-ghost !py-2 text-sm">
            {startTwoFa.isPending ? 'Preparing…' : form.twoFactorEnabled ? 'Manage' : 'Enable 2FA'}
          </button>
        </div>
        <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={(e: FormEvent) => { e.preventDefault(); changePw.mutate(); }}>
          <div>
            <label className="label">Current password</label>
            <input className="input" type="password" value={pw.currentPassword} required
              onChange={e => setPw({ ...pw, currentPassword: e.target.value })} />
          </div>
          <div>
            <label className="label">New password (min 8 chars)</label>
            <input className="input" type="password" value={pw.newPassword} required minLength={8}
              onChange={e => setPw({ ...pw, newPassword: e.target.value })} />
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <button className="btn-ghost" disabled={changePw.isPending}>
              {changePw.isPending ? 'Changing…' : 'Change password'}
            </button>
          </div>
        </form>
        {/* Active sessions */}
        <div className="mt-5 border-t border-border pt-4">
          <div className="mb-3 font-semibold">Active Sessions</div>
          <div className="space-y-2">
            {sessions?.map(s => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-raised px-4 py-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    {s.device}
                    {s.current && <Badge tone="green">This device</Badge>}
                  </div>
                  <div className="text-xs text-muted">{s.location} · {s.ip} · active {fmtDate(s.lastActive)}</div>
                </div>
                {!s.current && (
                  <button className="text-xs font-semibold text-muted hover:text-red-500" onClick={() => revokeSession.mutate(s.id)}>
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Display settings */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Display Settings</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label">Theme</label>
            <select className="input" defaultValue={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
              onChange={e => {
                const dark = e.target.value === 'dark';
                document.documentElement.classList.toggle('dark', dark);
                localStorage.setItem('sweeppro_theme', dark ? 'dark' : 'light');
              }}>
              <option value="dark">Dark</option><option value="light">Light</option>
            </select>
          </div>
          <div>
            <label className="label">Language</label>
            <select className="input" value={form.language}
              onChange={e => {
                const next = { ...form, language: e.target.value };
                setForm(next);
                save.mutate(next);
              }}>
              {['English', 'Français', 'Español', 'Português', 'Deutsch'].map(l => <option key={l}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Timezone</label>
            <select className="input" value={form.timezone}
              onChange={e => {
                const next = { ...form, timezone: e.target.value };
                setForm(next);
                save.mutate(next);
              }}>
              {['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Asia/Singapore'].map(tz => <option key={tz}>{tz}</option>)}
            </select>
          </div>
        </div>
      </div>

      {/* Privacy controls */}
      <div className="card mb-6 p-5">
        <h2 className="mb-1 font-bold">Privacy Controls</h2>
        <p className="mb-4 text-sm text-muted">Data sharing and privacy preferences. Audit data is always retained for compliance.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ['dataSharing', 'Share anonymized data with liquidity managers', 'Improves portfolio matching and rate offers'],
            ['productAnalytics', 'Product usage analytics', 'Helps us improve SweepPro features'],
            ['marketingEmails', 'Marketing emails', 'Product news and rate updates — never third-party'],
          ] as const).map(([key, label, hint]) => (
            <button key={key} onClick={() => {
              const next = { ...form, privacy: { ...form.privacy, [key]: !form.privacy[key] } };
              setForm(next);
              save.mutate(next);
            }} className="flex items-center justify-between gap-3 rounded-xl bg-raised p-4 text-left transition hover:border-accent/40">
              <div>
                <div className="text-sm font-semibold">{label}</div>
                <div className="text-xs text-muted">{hint}</div>
              </div>
              <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${form.privacy[key] ? 'bg-accent' : 'border border-border bg-surface'}`}>
                <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${form.privacy[key] ? 'left-6' : 'left-1'}`} />
              </span>
            </button>
          ))}
        </div>
        <div className="mt-3 rounded-xl bg-raised px-4 py-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-muted">Audit data retention</span>
            <span className="font-semibold">{form.privacy.auditDataRetentionYears} years <span className="text-xs font-normal text-muted">(regulatory minimum 7)</span></span>
          </div>
        </div>
      </div>

      {/* Notifications */}
      <div className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold">Notifications</h2>
          <div>
            <label className="label">Delivery channel</label>
            <select className="input !w-40" value={form.notifications.channel}
              onChange={e => {
                const next = { ...form.notifications, channel: e.target.value as NotificationPrefs['channel'] };
                setForm({ ...form, notifications: next });
                save.mutate({ ...form, notifications: next });
              }}>
              <option value="email">Email</option><option value="in_app">In-app</option><option value="both">Both</option>
            </select>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {NOTIFICATION_OPTIONS.map(o => (
            <button key={o.key} onClick={() => toggleNotif(o.key)}
              className="flex items-center justify-between gap-3 rounded-xl bg-raised p-4 text-left transition hover:border-accent/40">
              <div>
                <div className="text-sm font-semibold">{o.label}</div>
                <div className="text-xs text-muted">{o.hint}</div>
              </div>
              <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${form.notifications[o.key] ? 'bg-accent' : 'border border-border bg-surface'}`}>
                <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${form.notifications[o.key] ? 'left-6' : 'left-1'}`} />
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* TOTP enrollment / disable modal */}
      <Modal
        open={twoFaModal}
        onClose={() => { setTwoFaModal(false); setTwoFaUri(null); setTwoFaSecret(null); setTwoFaCode(''); setTwoFaError(''); }}
        title={form.twoFactorEnabled ? 'Disable two-factor authentication' : 'Set up two-factor authentication'}
      >
        {form.twoFactorEnabled ? (
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); disableTwoFa.mutate(twoFaCode); }} className="space-y-4">
            <p className="text-sm text-muted">Enter a current 6-digit code from your authenticator app to disable 2FA.</p>
            <input
              className="input text-center font-mono text-xl tracking-[0.4em]" inputMode="numeric" maxLength={6}
              value={twoFaCode} onChange={e => setTwoFaCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            {twoFaError && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{twoFaError}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setTwoFaModal(false)}>Cancel</button>
              <button className="btn-primary" disabled={disableTwoFa.isPending || twoFaCode.length !== 6}>
                {disableTwoFa.isPending ? 'Verifying…' : 'Disable 2FA'}
              </button>
            </div>
          </form>
        ) : twoFaUri ? (
          <div className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
              <li>Open your authenticator app</li>
              <li>Scan the QR code (or enter the secret manually)</li>
              <li>Enter the 6-digit code to confirm</li>
            </ol>
            <div className="flex justify-center rounded-xl bg-white p-4">
              <QrSvg uri={twoFaUri} />
            </div>
            {twoFaSecret && (
              <div className="text-center">
                <div className="text-xs text-muted">Manual entry secret</div>
                <code className="mt-1 inline-block max-w-full overflow-x-auto rounded-lg bg-raised px-3 py-1.5 font-mono text-xs break-all">{twoFaSecret}</code>
              </div>
            )}
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); enrollTwoFa.mutate(twoFaCode); }} className="space-y-3">
              <input
                className="input text-center font-mono text-xl tracking-[0.4em]" inputMode="numeric" maxLength={6}
                placeholder="123456" value={twoFaCode} onChange={e => setTwoFaCode(e.target.value.replace(/\D/g, ''))} required />
              {twoFaError && <div className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-500">{twoFaError}</div>}
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setTwoFaModal(false)}>Cancel</button>
                <button className="btn-primary" disabled={enrollTwoFa.isPending || twoFaCode.length !== 6}>
                  {enrollTwoFa.isPending ? 'Verifying…' : 'Confirm & enable'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <Spinner label="Generating secret…" />
        )}
      </Modal>
    </div>
  );
}

/** Dependency-free QR encoder (byte mode, ECC level L) for otpauth URIs. */
function QrSvg({ uri }: { uri: string }) {
  const matrix = useQrMatrix(uri);
  if (!matrix) return <div className="h-48 w-48 animate-pulse rounded bg-gray-100" />;
  const size = matrix.length;
  return (
    <svg viewBox={`-1 -1 ${size + 2} ${size + 2}`} className="h-48 w-48" role="img" aria-label="2FA QR code">
      <rect x={-1} y={-1} width={size + 2} height={size + 2} fill="white" />
      {matrix.map((row, y) => row.map((on, x) => on ? <rect key={`${x},${y}`} x={x} y={y} width={1} height={1} fill="black" /> : null))}
    </svg>
  );
}
