import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { startRegistration } from '@simplewebauthn/browser';
import type { RegistrationResponseJSON } from '@simplewebauthn/browser';
import { Fingerprint, KeyRound, Trash2 } from 'lucide-react';
import type { AccountSettings as Settings, ActiveSession, NotificationPrefs } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, Modal, PageHeader, Spinner, TablePager, fmtDate, usePagedRows } from '../../components/ui';

const TIMEZONES = ['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Asia/Singapore'];
const LANGUAGES = ['English', 'Français', 'Español', 'Português', 'Deutsch'];

/** Uncontrolled theme picker writing straight to <html> + localStorage. */
function ThemeCombobox() {
  const [theme, setTheme] = useState(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  return (
    <Combobox
      value={theme}
      onChange={v => {
        setTheme(v);
        document.documentElement.classList.toggle('dark', v === 'dark');
        localStorage.setItem('sweeppro_theme', v);
      }}
      ariaLabel="Theme"
      options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]}
    />
  );
}
import { useQrMatrix } from '../../hooks/useQrMatrix';
import { useBranding } from '../../branding';

const NOTIFICATION_OPTIONS: { key: keyof NotificationPrefs; label: string; hint: string }[] = [
  { key: 'sweepCompletion', label: 'Sweep completion', hint: 'Confirmations when overnight sweeps return' },
  { key: 'sweepFailures', label: 'Sweep failures', hint: 'Immediate alert on any failed sweep' },
  { key: 'interestMilestones', label: 'Interest milestones', hint: 'Quarterly and annual earning milestones' },
  { key: 'thresholdSuggestions', label: 'Optimizer suggestions', hint: 'When the engine finds a better threshold' },
  { key: 'weeklyDigest', label: 'Weekly digest', hint: 'Summary of activity and earnings every Monday' },
  { key: 'securityAlerts', label: 'Security alerts', hint: 'New logins, password and 2FA changes' },
];

export default function AccountSettingsPage() {
  const brand = useBranding();
  const qc = useQueryClient();
  const { data: settings, isLoading } = useQuery({ queryKey: ['account-settings'], queryFn: () => api.get<Settings>('/settings/account') });
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<ActiveSession[]>('/settings/account/sessions') });
  const [form, setForm] = useState<Settings | null>(null);
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const sessionRows = usePagedRows(sessions ?? [], [sessions]);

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

  // ── Passkeys (WebAuthn) + TOTP backup codes ────────────────────────────────
  interface PasskeyInfo { id: string; deviceName: string | null; transports: string | null; createdAt: string; lastUsedAt: string | null }
  const { data: passkeys, refetch: refetchPasskeys } = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => api.get<PasskeyInfo[]>('/auth/passkeys'),
  });
  const [passkeyMsg, setPasskeyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const flashPasskey = (ok: boolean, text: string) => { setPasskeyMsg({ ok, text }); setTimeout(() => setPasskeyMsg(null), 4000); };

  const addPasskey = useMutation({
    mutationFn: async () => {
      const { options } = await api.post<{ options: Parameters<typeof startRegistration>[0] }>('/auth/passkey/register/options', {});
      const attResp = await startRegistration({ optionsJSON: options as never });
      return api.post<{ ok: boolean; deviceName: string }>('/auth/passkey/register/verify', {
        response: attResp as unknown as RegistrationResponseJSON,
        deviceName: navigator.userAgent.includes('iPhone') ? 'iPhone' : navigator.userAgent.includes('Mac') ? 'Mac' : navigator.userAgent.includes('Windows') ? 'Windows PC' : 'This device',
      });
    },
    onSuccess: r => { flashPasskey(true, `Passkey added — ${r.deviceName}`); refetchPasskeys(); },
    onError: (e: Error) => flashPasskey(false, e.message || 'Passkey setup was cancelled or failed'),
  });
  const removePasskey = useMutation({
    mutationFn: (id: string) => api.del(`/auth/passkeys/${id}`),
    onSuccess: () => { flashPasskey(true, 'Passkey removed'); refetchPasskeys(); },
    onError: (e: Error) => flashPasskey(false, e.message),
  });
  const generateBackupCodes = useMutation({
    mutationFn: () => api.post<{ codes: string[] }>('/auth/2fa/backup-codes', {}),
    onSuccess: r => setBackupCodes(r.codes),
    onError: (e: Error) => flashPasskey(false, e.message),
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
        <div className={`mb-4 rounded-xl px-4 py-2.5 text-sm ${msg.ok ? 'bg-accent/10 text-accent' : 'bg-badbg text-bad'}`}>{msg.text}</div>
      )}

      {/* Email verification & passwordless sign-in */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Email & Sign-in</h2>
        {emailMsg && (
          <div className={`mb-4 rounded-xl px-4 py-2.5 text-sm ${emailMsg.ok ? 'bg-accent/10 text-accent' : 'bg-badbg text-bad'}`}>{emailMsg.text}</div>
        )}
        {emailState ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-raised p-4">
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
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-raised p-4">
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
            <Combobox
              value={form.timezone}
              onChange={v => setForm({ ...form, timezone: v })}
              ariaLabel="Timezone"
              options={TIMEZONES.map(tz => ({ value: tz, label: tz }))}
            />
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
        <div className="flex items-center justify-between rounded-[10px] bg-raised p-4">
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

        {/* Passkeys + backup codes */}
        <div className="mt-3 space-y-3 border-t border-border pt-4">
          {passkeyMsg && (
            <div className={`rounded-xl px-4 py-2.5 text-sm ${passkeyMsg.ok ? 'bg-accent/10 text-accent' : 'bg-badbg text-bad'}`}>{passkeyMsg.text}</div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-raised p-4">
            <div className="flex items-start gap-3">
              <Fingerprint className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
              <div>
                <div className="text-sm font-semibold">Passkeys</div>
                <div className="mt-0.5 text-xs text-muted">Sign in with Face ID, Touch ID, or your device PIN — phishing-resistant, no code to type.</div>
              </div>
            </div>
            <button className="btn-ghost !py-2 text-sm" disabled={addPasskey.isPending} onClick={() => addPasskey.mutate()}>
              {addPasskey.isPending ? 'Waiting for device…' : 'Add passkey'}
            </button>
          </div>
          {(passkeys ?? []).length > 0 && (
            <div className="space-y-2">
              {passkeys!.map(p => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-raised px-4 py-3">
                  <div className="flex items-center gap-3">
                    <KeyRound className="h-4 w-4 text-muted" />
                    <div>
                      <div className="text-sm font-semibold">{p.deviceName ?? 'Passkey'}{p.transports ? ` · ${p.transports}` : ''}</div>
                      <div className="text-xs text-muted">Added {fmtDate(p.createdAt)}{p.lastUsedAt ? ` · last used ${fmtDate(p.lastUsedAt)}` : ' · never used'}</div>
                    </div>
                  </div>
                  <button className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-bad" disabled={removePasskey.isPending} onClick={() => removePasskey.mutate(p.id)}>
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          {form.twoFactorEnabled && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-raised p-4">
              <div>
                <div className="text-sm font-semibold">Backup codes</div>
                <div className="mt-0.5 text-xs text-muted">One-time recovery codes if you lose your authenticator. Generating new codes invalidates old ones.</div>
              </div>
              <button className="btn-ghost !py-2 text-sm" disabled={generateBackupCodes.isPending} onClick={() => generateBackupCodes.mutate()}>
                {generateBackupCodes.isPending ? 'Generating…' : 'Generate codes'}
              </button>
            </div>
          )}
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
            {sessionRows.pageRows.map(s => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-raised px-4 py-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    {s.device}
                    {s.current && <Badge tone="green">This device</Badge>}
                  </div>
                  <div className="text-xs text-muted">{s.location} · {s.ip} · active {fmtDate(s.lastActive)}</div>
                </div>
                {!s.current && (
                  <button className="text-xs font-semibold text-muted hover:text-bad" onClick={() => revokeSession.mutate(s.id)}>
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
          <TablePager page={sessionRows.page} pageCount={sessionRows.pageCount} total={sessionRows.total} setPage={sessionRows.setPage} label="sessions" />
        </div>
      </div>

      {/* Display settings */}
      <div className="card mb-6 p-5">
        <h2 className="mb-4 font-bold">Display Settings</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label">Theme</label>
            <ThemeCombobox />
          </div>
          <div>
            <label className="label">Language</label>
            <Combobox
              value={form.language}
              onChange={v => { const next = { ...form, language: v }; setForm(next); save.mutate(next); }}
              ariaLabel="Language"
              options={LANGUAGES.map(l => ({ value: l, label: l }))}
            />
          </div>
          <div>
            <label className="label">Timezone</label>
            <Combobox
              value={form.timezone}
              onChange={v => { const next = { ...form, timezone: v }; setForm(next); save.mutate(next); }}
              ariaLabel="Timezone"
              options={TIMEZONES.map(tz => ({ value: tz, label: tz }))}
            />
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
            ['productAnalytics', 'Product usage analytics', `Helps us improve ${brand.platformName} features`],
            ['marketingEmails', 'Marketing emails', 'Product news and rate updates — never third-party'],
          ] as const).map(([key, label, hint]) => (
            <button key={key} onClick={() => {
              const next = { ...form, privacy: { ...form.privacy, [key]: !form.privacy[key] } };
              setForm(next);
              save.mutate(next);
            }} className="flex items-center justify-between gap-3 rounded-[10px] bg-raised p-4 text-left transition hover:border-accent/40">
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
        <div className="mt-3 rounded-[10px] bg-raised px-4 py-3 text-sm">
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
          <div className="!w-40">
            <label className="label">Delivery channel</label>
            <Combobox
              value={form.notifications.channel}
              onChange={v => {
                const next = { ...form.notifications, channel: v as NotificationPrefs['channel'] };
                setForm({ ...form, notifications: next });
                save.mutate({ ...form, notifications: next });
              }}
              ariaLabel="Delivery channel"
              options={[{ value: 'email', label: 'Email' }, { value: 'in_app', label: 'In-app' }, { value: 'both', label: 'Both' }]}
            />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {NOTIFICATION_OPTIONS.map(o => (
            <button key={o.key} onClick={() => toggleNotif(o.key)}
              className="flex items-center justify-between gap-3 rounded-[10px] bg-raised p-4 text-left transition hover:border-accent/40">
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

      {/* Browser push (Web Push / VAPID) — P1 */}
      <PushSection />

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
              className="input text-center tabular-nums text-xl tracking-[0.4em]" inputMode="numeric" maxLength={6}
              value={twoFaCode} onChange={e => setTwoFaCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            {twoFaError && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{twoFaError}</div>}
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
                <code className="mt-1 inline-block max-w-full overflow-x-auto rounded-lg bg-raised px-3 py-1.5 tabular-nums text-xs break-all">{twoFaSecret}</code>
              </div>
            )}
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); enrollTwoFa.mutate(twoFaCode); }} className="space-y-3">
              <input
                className="input text-center tabular-nums text-xl tracking-[0.4em]" inputMode="numeric" maxLength={6}
                placeholder="123456" value={twoFaCode} onChange={e => setTwoFaCode(e.target.value.replace(/\D/g, ''))} required />
              {twoFaError && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{twoFaError}</div>}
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

      {/* Backup codes — shown once, must be saved */}
      <Modal
        open={backupCodes !== null}
        onClose={() => setBackupCodes(null)}
        title="Backup codes"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">Each code works once as a 2FA substitute if you lose your authenticator. Save them somewhere safe — they are not shown again.</p>
          <div className="grid grid-cols-2 gap-2 rounded-[10px] bg-raised p-4">
            {backupCodes?.map(c => (
              <code key={c} className="text-center text-sm tabular-nums tracking-wider">{c}</code>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => { navigator.clipboard.writeText((backupCodes ?? []).join('\n')); }}>Copy all</button>
            <button className="btn-primary" onClick={() => setBackupCodes(null)}>Done</button>
          </div>
        </div>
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

// ── Browser push section (P1) — /api/push/* ──────────────────────────────────
// Enable flow: browser Notification permission → register /sw.js → subscribe
// with the server's VAPID public key → POST /api/push/subscriptions (idempotent
// per endpoint). Disable: pushManager.unsubscribe + DELETE the row. Graceful
// everywhere: unsupported browsers, denied permission, unconfigured platform
// (status 503/`configured:false`) and API hiccups never break the page.

interface PushStatus { configured: boolean; publicKey: string | null }
interface PushDevice { id: string; endpoint: string; userAgent?: string; createdAt: string }

function urlBase64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, '='));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function PushSection() {
  const [pushMsg, setPushMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const flash = (ok: boolean, text: string) => { setPushMsg({ ok, text }); setTimeout(() => setPushMsg(null), 4000); };

  const { data: status, refetch: refetchStatus } = useQuery({
    queryKey: ['push-status'],
    queryFn: () => api.get<PushStatus>('/push/status'),
    retry: false,
  });
  const { data: devices, refetch: refetchDevices } = useQuery({
    queryKey: ['push-devices'],
    queryFn: () => api.get<PushDevice[]>('/push/subscriptions'),
    retry: false,
  });
  const deviceRows = usePagedRows(devices ?? [], [devices]);

  const subscribe = useMutation({
    mutationFn: async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser does not support web push.');
      const perms = await Notification.requestPermission();
      if (perms !== 'granted') throw new Error('Notification permission was not granted.');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      // Clean up any stale page-level subscription first (re-grants, dev reloads).
      const old = await reg.pushManager.getSubscription();
      const publicKey = status?.publicKey;
      if (!publicKey) throw new Error('Push is not configured on this platform.');
      if (old && JSON.stringify(old.options.applicationServerKey ?? '') !== JSON.stringify(urlBase64ToUint8Array(publicKey))) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) } as PushSubscriptionOptionsInit);
      const json = sub.toJSON();
      await api.post('/push/subscriptions', {
        endpoint: sub.endpoint,
        keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
        userAgent: navigator.userAgent.slice(0, 200),
      });
    },
    onSuccess: () => { flash(true, 'Push notifications enabled on this device.'); void refetchDevices(); void refetchStatus(); },
    onError: (e: Error) => flash(false, e.message),
  });

  const remove = useMutation({
    mutationFn: async (device: PushDevice) => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub && sub.endpoint === device.endpoint) await sub.unsubscribe();
      await api.del(`/push/subscriptions/${device.id}`);
    },
    onSuccess: () => { flash(true, 'Device unsubscribed.'); void refetchDevices(); },
    onError: (e: Error) => flash(false, e.message),
  });

  return (
    <div className="card p-5" data-testid="push-section">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">Browser push notifications</h2>
          <p className="text-xs text-muted">Instant alerts to this device even when the app is closed.</p>
        </div>
        <button
          className="btn-primary !py-2 text-sm disabled:opacity-50"
          data-testid="push-enable"
          disabled={!status?.configured || subscribe.isPending || !('serviceWorker' in navigator)}
          onClick={() => subscribe.mutate()}
        >
          {subscribe.isPending ? 'Enabling…' : 'Enable on this device'}
        </button>
      </div>
      {!status?.configured && <p className="text-[11px] text-muted">Web push is not configured on this platform yet (VAPID keys missing) — talk to your administrator.</p>}
      {pushMsg && (
        <div className={`rounded-xl px-3 py-2 text-xs ${pushMsg.ok ? 'border border-ok/30 bg-badbg text-ok dark:text-ok' : 'border border-bad/30 bg-okbg text-bad'}`}>{pushMsg.text}</div>
      )}
      {(devices ?? []).length > 0 && (
        <div className="mt-3 space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Subscribed devices</div>
          {deviceRows.pageRows.map(d => (
            <div key={d.id} className="flex items-center justify-between gap-3 rounded-[10px] bg-raised p-3">
              <div className="min-w-0">
                <div className="truncate text-xs tabular-nums text-muted" title={d.endpoint}>{d.endpoint.replace(/^https?:\/\//, '').slice(0, 48)}</div>
                <div className="truncate text-[11px] text-muted">{d.userAgent ?? 'Unknown device'} · since {new Date(d.createdAt).toLocaleDateString()}</div>
              </div>
              <button className="text-xs font-semibold text-bad hover:underline" onClick={() => remove.mutate(d)}>Remove</button>
            </div>
          ))}
          <TablePager page={deviceRows.page} pageCount={deviceRows.pageCount} total={deviceRows.total} setPage={deviceRows.setPage} label="devices" />
        </div>
      )}
    </div>
  );
}
