import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GlobalSettings } from '@sweeppro/shared';
import { PLAN_FEATURES } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner } from '../../components/ui';

type Section = 'branding' | 'localization' | 'email' | 'sms' | 'notifications' | 'security' | 'api' | 'pricing' | 'legal' | 'data';

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'branding', label: 'Branding' },
  { id: 'localization', label: 'Localization' },
  { id: 'email', label: 'Email / SMTP' },
  { id: 'sms', label: 'SMS' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'security', label: 'Security Policy' },
  { id: 'api', label: 'API' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'legal', label: 'Legal' },
  { id: 'data', label: 'Data Management' },
];

function Toggle({ on, onClick, disabledLabel }: { on: boolean; onClick: () => void; disabledLabel?: string }) {
  return (
    <button type="button" onClick={onClick} className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? 'bg-accent' : 'border border-border bg-surface'}`}>
      <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-6' : 'left-1'}`} />
      {disabledLabel && !on && <span className="sr-only">{disabledLabel}</span>}
    </button>
  );
}

export default function GlobalSettingsPage() {
  const qc = useQueryClient();
  const { data: gs, isLoading } = useQuery({ queryKey: ['global-settings'], queryFn: () => api.get<GlobalSettings>('/admin/global-settings') });
  const [form, setForm] = useState<GlobalSettings | null>(null);
  const [section, setSection] = useState<Section>('branding');
  const [saved, setSaved] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testTo, setTestTo] = useState('');

  useEffect(() => { if (gs) setForm({ ...gs }); }, [gs]);

  const save = useMutation({
    mutationFn: (sectionKey: Section) => api.patch<GlobalSettings>('/admin/global-settings', { [sectionKey]: form![sectionKey] }),
    onSuccess: () => { setSaved(true); setTimeout(() => setSaved(false), 2500); qc.invalidateQueries({ queryKey: ['global-settings'] }); },
  });

  const testEmail = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>('/admin/global-settings/test/email', { to: testTo }),
    onSuccess: r => setTestResult(r),
  });
  const testSms = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>('/admin/global-settings/test/sms', { to: testTo }),
    onSuccess: r => setTestResult(r),
  });

  if (isLoading || !form) return <Spinner />;

  const submit = (e: FormEvent) => { e.preventDefault(); setTestResult(null); save.mutate(section); };
  const set = <K extends Section>(key: K, patch: Partial<GlobalSettings[K]>) =>
    setForm(f => f ? { ...f, [key]: { ...f[key], ...patch } } : f);

  return (
    <div>
      <PageHeader
        title="Global Settings"
        subtitle="Platform-wide configuration: branding, localization, email/SMS providers, security, pricing, legal, and data."
        action={
          <button className="btn-primary" form="gs-form" type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : saved ? '✓ Saved' : `Save ${SECTIONS.find(s => s.id === section)?.label}`}
          </button>
        }
      />

      <div className="mb-6 flex flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
        {SECTIONS.map(s => (
          <button key={s.id} onClick={() => { setSection(s.id); setTestResult(null); }}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${section === s.id ? 'bg-accent/10 text-accent' : 'text-muted hover:text-text'}`}>
            {s.label}
          </button>
        ))}
      </div>

      <form id="gs-form" onSubmit={submit} className="card space-y-5 p-6">
        {/* ---------------- Branding ---------------- */}
        {section === 'branding' && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Platform name</label>
                <input className="input" value={form.branding.platformName} onChange={e => set('branding', { platformName: e.target.value })} />
              </div>
              <div>
                <label className="label">Tagline</label>
                <input className="input" value={form.branding.tagline} onChange={e => set('branding', { tagline: e.target.value })} />
              </div>
              <div>
                <label className="label">Logo URL</label>
                <input className="input" value={form.branding.logoUrl} onChange={e => set('branding', { logoUrl: e.target.value })} placeholder="https://…/logo.svg" />
              </div>
              <div>
                <label className="label">Favicon URL</label>
                <input className="input" value={form.branding.faviconUrl} onChange={e => set('branding', { faviconUrl: e.target.value })} placeholder="https://…/favicon.ico" />
              </div>
              <div>
                <label className="label">Primary color</label>
                <div className="flex gap-2">
                  <input type="color" className="h-10 w-14 cursor-pointer rounded-lg border border-border bg-surface" value={form.branding.primaryColor} onChange={e => set('branding', { primaryColor: e.target.value })} />
                  <input className="input flex-1" value={form.branding.primaryColor} onChange={e => set('branding', { primaryColor: e.target.value })} />
                </div>
              </div>
              <div>
                <label className="label">Accent color</label>
                <div className="flex gap-2">
                  <input type="color" className="h-10 w-14 cursor-pointer rounded-lg border border-border bg-surface" value={form.branding.accentColor} onChange={e => set('branding', { accentColor: e.target.value })} />
                  <input className="input flex-1" value={form.branding.accentColor} onChange={e => set('branding', { accentColor: e.target.value })} />
                </div>
              </div>
            </div>
            {/* Live brand preview */}
            <div className="rounded-2xl border border-border p-5" style={{ background: `linear-gradient(135deg, ${form.branding.primaryColor}14, ${form.branding.accentColor}14)` }}>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Live preview</div>
              <div className="mt-3 flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl text-lg font-extrabold text-white" style={{ background: form.branding.primaryColor }}>
                  {form.branding.platformName[0] ?? 'S'}
                </div>
                <div>
                  <div className="font-extrabold">{form.branding.platformName || 'Platform'}</div>
                  <div className="text-xs text-muted">{form.branding.tagline}</div>
                </div>
                <span className="ml-auto rounded-full px-3 py-1 text-xs font-bold text-white" style={{ background: form.branding.accentColor }}>
                  5.1% APY
                </span>
              </div>
            </div>
            <div>
              <label className="label">Login hero headline</label>
              <input className="input" value={form.branding.loginHeroHeadline} onChange={e => set('branding', { loginHeroHeadline: e.target.value })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Support email</label>
                <input className="input" value={form.branding.supportEmail} onChange={e => set('branding', { supportEmail: e.target.value })} />
              </div>
              <div>
                <label className="label">Support phone</label>
                <input className="input" value={form.branding.supportPhone} onChange={e => set('branding', { supportPhone: e.target.value })} />
              </div>
              <div>
                <label className="label">Custom domain</label>
                <input className="input" value={form.branding.customDomain} onChange={e => set('branding', { customDomain: e.target.value })} />
              </div>
              <div className="flex items-end gap-2">
                <Badge tone={form.branding.customDomainVerified ? 'green' : 'gold'}>
                  {form.branding.customDomainVerified ? '✓ Domain verified' : 'DNS verification pending'}
                </Badge>
              </div>
            </div>
          </>
        )}

        {/* ---------------- Localization ---------------- */}
        {section === 'localization' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Default language</label>
              <select className="input" value={form.localization.defaultLanguage} onChange={e => set('localization', { defaultLanguage: e.target.value })}>
                {form.localization.enabledLanguages.map(l => <option key={l}>{l}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Enabled languages</label>
              <div className="flex flex-wrap gap-2">
                {form.localization.enabledLanguages.map(l => (
                  <span key={l} className="flex items-center gap-1.5 rounded-full bg-raised px-3 py-1.5 text-xs font-semibold">
                    {l}
                    {form.localization.enabledLanguages.length > 1 && (
                      <button type="button" className="text-muted hover:text-red-500"
                        onClick={() => set('localization', { enabledLanguages: form.localization.enabledLanguages.filter(x => x !== l) })}>✕</button>
                    )}
                  </span>
                ))}
                <button type="button" className="rounded-full border border-dashed border-border px-3 py-1.5 text-xs text-accent"
                  onClick={() => {
                    const l = prompt('Add language (e.g. 日本語)');
                    if (l && !form.localization.enabledLanguages.includes(l)) set('localization', { enabledLanguages: [...form.localization.enabledLanguages, l] });
                  }}>+ Add</button>
              </div>
            </div>
            <div>
              <label className="label">Default timezone</label>
              <select className="input" value={form.localization.defaultTimezone} onChange={e => set('localization', { defaultTimezone: e.target.value })}>
                {['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Asia/Singapore', 'UTC'].map(tz => <option key={tz}>{tz}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Default currency</label>
              <select className="input" value={form.localization.defaultCurrency} onChange={e => set('localization', { defaultCurrency: e.target.value })}>
                {['USD', 'EUR', 'GBP', 'NGN', 'SGD'].map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Date format</label>
              <select className="input" value={form.localization.dateFormat} onChange={e => set('localization', { dateFormat: e.target.value as GlobalSettings['localization']['dateFormat'] })}>
                {['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'].map(f => <option key={f}>{f}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Number format</label>
              <select className="input" value={form.localization.numberFormat} onChange={e => set('localization', { numberFormat: e.target.value as GlobalSettings['localization']['numberFormat'] })}>
                {['1,234.56', '1.234,56', "1'234.56"].map(f => <option key={f}>{f}</option>)}
              </select>
            </div>
            <div>
              <label className="label">First day of week</label>
              <select className="input" value={form.localization.firstDayOfWeek} onChange={e => set('localization', { firstDayOfWeek: e.target.value as 'monday' | 'sunday' })}>
                <option value="monday">Monday</option><option value="sunday">Sunday</option>
              </select>
            </div>
          </div>
        )}

        {/* ---------------- Email / SMTP ---------------- */}
        {section === 'email' && (
          <>
            <div className="flex items-center justify-between rounded-xl border border-border p-4">
              <div>
                <div className="font-semibold">Email delivery {form.email.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>}</div>
                <div className="text-xs text-muted">All transactional email: sweep confirmations, alerts, digests, invoices.</div>
              </div>
              <Toggle on={form.email.enabled} onClick={() => set('email', { enabled: !form.email.enabled })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Provider</label>
                <select className="input" value={form.email.provider} onChange={e => set('email', { provider: e.target.value as GlobalSettings['email']['provider'] })}>
                  <option value="smtp">SMTP (generic)</option><option value="sendgrid">SendGrid</option>
                  <option value="postmark">Postmark</option><option value="ses">Amazon SES</option>
                </select>
              </div>
              <div>
                <label className="label">SMTP host</label>
                <input className="input" value={form.email.smtpHost} onChange={e => set('email', { smtpHost: e.target.value })} />
              </div>
              <div>
                <label className="label">SMTP port</label>
                <input className="input" type="number" value={form.email.smtpPort} onChange={e => set('email', { smtpPort: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">SMTP user / API key</label>
                <input className="input" value={form.email.smtpUser} onChange={e => set('email', { smtpUser: e.target.value })} autoComplete="off" />
              </div>
              <div>
                <label className="label">Encryption</label>
                <select className="input" value={form.email.encryption} onChange={e => set('email', { encryption: e.target.value as GlobalSettings['email']['encryption'] })}>
                  <option value="tls">STARTTLS</option><option value="ssl">SSL/TLS</option><option value="none">None</option>
                </select>
              </div>
              <div>
                <label className="label">From address</label>
                <input className="input" value={form.email.fromAddress} onChange={e => set('email', { fromAddress: e.target.value })} />
              </div>
              <div>
                <label className="label">From name</label>
                <input className="input" value={form.email.fromName} onChange={e => set('email', { fromName: e.target.value })} />
              </div>
              <div>
                <label className="label">Reply-to</label>
                <input className="input" value={form.email.replyTo} onChange={e => set('email', { replyTo: e.target.value })} />
              </div>
            </div>
            {/* Test send */}
            <div className="rounded-xl border border-dashed border-border p-4">
              <div className="mb-2 text-sm font-semibold">Send test email</div>
              <div className="flex flex-wrap gap-2">
                <input className="input flex-1" placeholder="recipient@company.com" value={testTo} onChange={e => setTestTo(e.target.value)} />
                <button type="button" className="btn-ghost" disabled={!testTo || testEmail.isPending} onClick={() => testEmail.mutate()}>
                  {testEmail.isPending ? 'Sending…' : 'Send test'}
                </button>
              </div>
              {testResult && section === 'email' && (
                <div className={`mt-3 rounded-xl px-3 py-2 text-sm ${testResult.ok ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>{testResult.message}</div>
              )}
            </div>
          </>
        )}

        {/* ---------------- SMS ---------------- */}
        {section === 'sms' && (
          <>
            <div className="flex items-center justify-between rounded-xl border border-border p-4">
              <div>
                <div className="font-semibold">SMS delivery {form.sms.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>}</div>
                <div className="text-xs text-muted">Critical alerts and 2FA codes for mobile users.</div>
              </div>
              <Toggle on={form.sms.enabled} onClick={() => set('sms', { enabled: !form.sms.enabled })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Provider</label>
                <select className="input" value={form.sms.provider} onChange={e => set('sms', { provider: e.target.value as GlobalSettings['sms']['provider'] })}>
                  <option value="twilio">Twilio</option><option value="africastalking">Africa's Talking</option>
                  <option value="vonage">Vonage</option><option value="termii">Termii</option>
                </select>
              </div>
              <div>
                <label className="label">Sender ID</label>
                <input className="input" value={form.sms.senderId} onChange={e => set('sms', { senderId: e.target.value })} />
              </div>
              <div>
                <label className="label">API endpoint</label>
                <input className="input" value={form.sms.apiEndpoint} onChange={e => set('sms', { apiEndpoint: e.target.value })} />
              </div>
              <div>
                <label className="label">Monthly message limit</label>
                <input className="input" type="number" min={100} step={100} value={form.sms.monthlyMessageLimit} onChange={e => set('sms', { monthlyMessageLimit: Number(e.target.value) })} />
              </div>
            </div>
            <div className="rounded-xl border border-dashed border-border p-4">
              <div className="mb-2 text-sm font-semibold">Send test SMS</div>
              <div className="flex flex-wrap gap-2">
                <input className="input flex-1" placeholder="+1 415 555 0132" value={testTo} onChange={e => setTestTo(e.target.value)} />
                <button type="button" className="btn-ghost" disabled={!testTo || testSms.isPending} onClick={() => testSms.mutate()}>
                  {testSms.isPending ? 'Sending…' : 'Send test'}
                </button>
              </div>
              {testResult && section === 'sms' && (
                <div className={`mt-3 rounded-xl px-3 py-2 text-sm ${testResult.ok ? 'bg-accent/10 text-accent' : 'bg-red-500/10 text-red-500'}`}>{testResult.message}</div>
              )}
            </div>
          </>
        )}

        {/* ---------------- Notifications ---------------- */}
        {section === 'notifications' && (
          <div className="space-y-4">
            {([
              ['emailEnabled', 'Email channel', 'Platform default for all notification types'],
              ['smsEnabled', 'SMS channel', 'Used for critical alerts when email is not read'],
              ['inAppEnabled', 'In-app channel', 'Bell notifications inside all portals'],
            ] as const).map(([key, label, hint]) => (
              <div key={key} className="flex items-center justify-between rounded-xl border border-border p-4">
                <div>
                  <div className="font-semibold">{label}</div>
                  <div className="text-xs text-muted">{hint}</div>
                </div>
                <Toggle on={form.notifications[key]} onClick={() => set('notifications', { [key]: !form.notifications[key] } as Partial<GlobalSettings['notifications']>)} />
              </div>
            ))}
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="label">Quiet hours start</label>
                <input className="input" type="time" value={form.notifications.quietHoursStart} onChange={e => set('notifications', { quietHoursStart: e.target.value })} />
              </div>
              <div>
                <label className="label">Quiet hours end</label>
                <input className="input" type="time" value={form.notifications.quietHoursEnd} onChange={e => set('notifications', { quietHoursEnd: e.target.value })} />
              </div>
              <div>
                <label className="label">Weekly digest day</label>
                <select className="input" value={form.notifications.digestDay} onChange={e => set('notifications', { digestDay: e.target.value as GlobalSettings['notifications']['digestDay'] })}>
                  <option value="monday">Monday</option><option value="friday">Friday</option><option value="sunday">Sunday</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {/* ---------------- Security policy ---------------- */}
        {section === 'security' && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Minimum password length</label>
                <input className="input" type="number" min={8} max={64} value={form.security.passwordMinLength} onChange={e => set('security', { passwordMinLength: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Session timeout (minutes)</label>
                <input className="input" type="number" min={5} max={480} value={form.security.sessionTimeoutMinutes} onChange={e => set('security', { sessionTimeoutMinutes: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Max failed logins</label>
                <input className="input" type="number" min={3} max={10} value={form.security.maxFailedLogins} onChange={e => set('security', { maxFailedLogins: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Lockout duration (minutes)</label>
                <input className="input" type="number" min={5} max={1440} value={form.security.lockoutMinutes} onChange={e => set('security', { lockoutMinutes: Number(e.target.value) })} />
              </div>
              <div className="sm:col-span-2">
                <label className="label">IP allowlist (empty = allow all; one per line or comma-separated, CIDR supported)</label>
                <textarea className="input min-h-20 font-mono text-xs" value={form.security.ipAllowlist} onChange={e => set('security', { ipAllowlist: e.target.value })}
                  placeholder={'203.0.113.0/24\n198.51.100.7'} />
              </div>
            </div>
            <div className="space-y-3">
              {([
                ['requireUppercase', 'Require uppercase letters in passwords'],
                ['requireNumber', 'Require numbers in passwords'],
                ['requireSymbol', 'Require symbols in passwords'],
                ['enforce2faForAdmins', 'Enforce 2FA for admin & manager roles'],
              ] as const).map(([key, label]) => (
                <div key={key} className="flex items-center justify-between rounded-xl border border-border p-4">
                  <div className="font-semibold">{label}</div>
                  <Toggle on={form.security[key]} onClick={() => set('security', { [key]: !form.security[key] } as Partial<GlobalSettings['security']>)} />
                </div>
              ))}
            </div>
          </>
        )}

        {/* ---------------- API ---------------- */}
        {section === 'api' && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Rate limit (requests/min)</label>
                <input className="input" type="number" min={10} value={form.api.rateLimitPerMin} onChange={e => set('api', { rateLimitPerMin: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Burst limit</label>
                <input className="input" type="number" min={10} value={form.api.burstLimit} onChange={e => set('api', { burstLimit: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Webhook timeout (seconds)</label>
                <input className="input" type="number" min={1} max={60} value={form.api.webhookTimeoutSec} onChange={e => set('api', { webhookTimeoutSec: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Max API keys per user</label>
                <input className="input" type="number" min={1} max={20} value={form.api.maxApiKeysPerUser} onChange={e => set('api', { maxApiKeysPerUser: Number(e.target.value) })} />
              </div>
              <div className="sm:col-span-2">
                <label className="label">Allowed CORS origins (comma-separated)</label>
                <input className="input" value={form.api.corsOrigins} onChange={e => set('api', { corsOrigins: e.target.value })} />
              </div>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-border p-4">
              <div>
                <div className="font-semibold">Sandbox mode</div>
                <div className="text-xs text-muted">All API sweep calls execute against simulated bank rails — safe for demos and testing.</div>
              </div>
              <Toggle on={form.api.sandboxMode} onClick={() => set('api', { sandboxMode: !form.api.sandboxMode })} />
            </div>
          </div>
        )}

        {/* ---------------- Pricing ---------------- */}
        {section === 'pricing' && (
          <>
            <div className="grid gap-4 sm:grid-cols-4">
              <div>
                <label className="label">Billing currency</label>
                <select className="input" value={form.pricing.currency} onChange={e => set('pricing', { currency: e.target.value })}>
                  {['USD', 'EUR', 'GBP'].map(c => <option key={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Billing day of month</label>
                <input className="input" type="number" min={1} max={28} value={form.pricing.billingDayOfMonth} onChange={e => set('pricing', { billingDayOfMonth: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Large-volume threshold</label>
                <input className="input" type="number" min={1000000} step={1000000} value={form.pricing.largeVolumeThreshold} onChange={e => set('pricing', { largeVolumeThreshold: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Large-volume fee (%)</label>
                <input className="input" type="number" min={0.01} max={1} step={0.01} value={form.pricing.largeVolumeFeePct} onChange={e => set('pricing', { largeVolumeFeePct: Number(e.target.value) })} />
              </div>
            </div>
            <div className="space-y-4">
              <div className="font-bold">Fee plans</div>
              {form.pricing.plans.map((p, i) => (
                <div key={p.id} className="rounded-2xl border border-border p-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="label">Plan name</label>
                      <input className="input" value={p.name}
                        onChange={e => set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} />
                    </div>
                    <div>
                      <label className="label">Fee per sweep (%)</label>
                      <input className="input" type="number" min={0.01} max={1} step={0.01} value={p.feePct}
                        onChange={e => set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, feePct: Number(e.target.value) } : x) })} />
                    </div>
                    <div>
                      <label className="label">Minimum monthly fee</label>
                      <input className="input" type="number" min={0} step={100} value={p.minMonthlyFee}
                        onChange={e => set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, minMonthlyFee: Number(e.target.value) } : x) })} />
                    </div>
                  </div>
                  <div className="mt-3">
                    <label className="label">Feature toggles (enforced server-side per plan)</label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {PLAN_FEATURES.map(f => {
                        const on = p.featureFlags?.[f.key] ?? true;
                        return (
                          <div key={f.key} className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2">
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold">{f.label}</div>
                              <div className="truncate text-[10px] text-muted">{f.description}</div>
                            </div>
                            <Toggle
                              on={on}
                              onClick={() => set('pricing', {
                                plans: form.pricing.plans.map((x, j) => j === i
                                  ? { ...x, featureFlags: { ...(x.featureFlags ?? {}), [f.key]: !on } }
                                  : x),
                              })}
                            />
                          </div>
                        );
                      })}
                    </div>
                    <label className="label mt-3">Marketing feature list (shown on pricing page)</label>
                    <textarea className="input min-h-16 text-xs" value={p.features.join('\n')}
                      onChange={e => set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, features: e.target.value.split('\n') } : x) })} />
                  </div>
                </div>
              ))}
              <p className="text-xs text-muted">Saving pricing propagates fee percentages and feature toggles to live billing immediately — disabled features are rejected server-side (HTTP 403 with code <code>PLAN_FEATURE_DISABLED</code>).</p>
            </div>
          </>
        )}

        {/* ---------------- Legal ---------------- */}
        {section === 'legal' && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {([
                ['termsUrl', 'Terms of Service URL'],
                ['privacyUrl', 'Privacy Policy URL'],
                ['dpaUrl', 'Data Processing Agreement URL'],
              ] as const).map(([key, label]) => (
                <div key={key}>
                  <label className="label">{label}</label>
                  <input className="input" value={form.legal[key]} onChange={e => set('legal', { [key]: e.target.value } as Partial<GlobalSettings['legal']>)} />
                </div>
              ))}
            </div>
            {([
              ['cookieBannerEnabled', 'Cookie consent banner', 'Shown to all EU/UK visitors on first visit'],
              ['marketingOptOutLink', 'Marketing opt-out link', 'One-click unsubscribe link in all marketing email'],
            ] as const).map(([key, label, hint]) => (
              <div key={key} className="flex items-center justify-between rounded-xl border border-border p-4">
                <div>
                  <div className="font-semibold">{label}</div>
                  <div className="text-xs text-muted">{hint}</div>
                </div>
                <Toggle on={form.legal[key]} onClick={() => set('legal', { [key]: !form.legal[key] } as Partial<GlobalSettings['legal']>)} />
              </div>
            ))}
          </div>
        )}

        {/* ---------------- Data management ---------------- */}
        {section === 'data' && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Audit retention (years)</label>
                <input className="input" type="number" min={7} max={20} value={form.data.auditRetentionYears} onChange={e => set('data', { auditRetentionYears: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Transaction retention (years)</label>
                <input className="input" type="number" min={7} max={20} value={form.data.transactionRetentionYears} onChange={e => set('data', { transactionRetentionYears: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Backup retention (days)</label>
                <input className="input" type="number" min={7} max={365} value={form.data.backupRetentionDays} onChange={e => set('data', { backupRetentionDays: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Anonymize inactive users after (months)</label>
                <input className="input" type="number" min={6} max={60} value={form.data.anonymizeInactiveAfterMonths} onChange={e => set('data', { anonymizeInactiveAfterMonths: Number(e.target.value) })} />
              </div>
              <div>
                <label className="label">Data export format</label>
                <select className="input" value={form.data.exportFormat} onChange={e => set('data', { exportFormat: e.target.value as GlobalSettings['data']['exportFormat'] })}>
                  <option value="json">JSON</option><option value="csv">CSV</option><option value="both">Both</option>
                </select>
              </div>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-border p-4">
              <div>
                <div className="font-semibold">Nightly encrypted backup</div>
                <div className="text-xs text-muted">Full platform snapshot at 02:00 UTC, AES-256 encrypted, cross-region replicated.</div>
              </div>
              <Toggle on={form.data.nightlyBackup} onClick={() => set('data', { nightlyBackup: !form.data.nightlyBackup })} />
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
