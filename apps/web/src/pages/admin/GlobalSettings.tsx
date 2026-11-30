import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import type { GlobalSettings, PricingPlanConfig } from '@sweeppro/shared';
import { PLAN_FEATURES, SWEEP_INTEREST_SHARE_TIERS } from '@sweeppro/shared';
import { api } from '../../api';
import { Combobox } from '../../components/Combobox';
import { Badge, PageHeader, Spinner } from '../../components/ui';
import LegalDocEditor from './LegalDocEditor';
import BrandingUploader from './BrandingUploader';

const TZ_OPTIONS = ['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Asia/Singapore', 'UTC'];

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

/** Faithful HTML mirror of the branded executive-report PDF's letterhead
 *  (reports.ts drawRunningHeader / drawRunningFooter): 4px brand bar, admin
 *  logo image with the S-mark fallback, wordmark + custom domain, report-
 *  title/window meta recolored live, hairline rule, and the system-info
 *  footer with page numbering. Rendered from the LIVE form values so admins
 *  preview exactly what scheduled PDFs will carry before they hit Save.
 *  PDF fidelity note baked into the callout: PDFKit can only embed
 *  PNG/JPEG — SVG/broken URLs fall back to the S-mark, mirrored here via
 *  the same fallback rule (the preview's onerror reproduces it). */
const SAMPLE_REPORT = { title: 'Weekly Performance Digest', window: '2026-10-05 → 2026-10-11' };

function LetterheadPreview({ form, brokenLogo, onLogoError, onLogoLoad }: {
  form: GlobalSettings;
  brokenLogo: string;
  onLogoError: () => void;
  onLogoLoad: () => void;
}) {
  const b = form.branding;
  const logoUrl = (b.logoUrl ?? '').trim();
  const showLogo = !!logoUrl && brokenLogo !== logoUrl;
  const domain = (b.customDomain ?? '').trim() || 'app.sweeppro.com';
  return (
    <div className="rounded-[10px] border border-border p-4 bg-raised/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted">Letterhead preview — branded PDF header</div>
        <span className="text-[10px] text-muted">live as you edit · applied to reports on Save</span>
      </div>
      <div className="mt-3 overflow-hidden rounded-[10px] border border-border bg-white text-[#111827] shadow-sm">
        {/* Brand bar (drawn across the top of every PDF page) */}
        <div className="h-1" style={{ background: b.primaryColor }} />
        {/* Running header */}
        <div className="flex items-start justify-between px-5 pt-2.5 pb-2">
          <div className="flex items-center gap-2">
            {showLogo ? (
              <img key={logoUrl} src={logoUrl} alt="" className="h-6 w-6 object-contain" onError={onLogoError} onLoad={onLogoLoad} />
            ) : (
              <div className="flex h-6 w-6 items-center justify-center rounded" style={{ background: b.primaryColor }}>
                <span className="text-sm font-bold text-white">S</span>
              </div>
            )}
            <div className="leading-tight">
              <div className="text-[11px] font-bold" style={{ color: b.primaryColor }}>{b.platformName || 'SweepPro'}</div>
              <div className="text-[8px] text-gray-500">{domain}</div>
            </div>
          </div>
          <div className="text-right leading-tight">
            <div className="text-[8px] text-gray-500">Report: {SAMPLE_REPORT.title}</div>
            <div className="text-[8px] font-semibold" style={{ color: b.accentColor }}>{SAMPLE_REPORT.window}</div>
          </div>
        </div>
        <div className="mx-5 border-t border-gray-200" />
        {/* Sample body so the block reads as a document, not a toolbar */}
        <div className="px-5 py-1.5 text-center text-[8px] uppercase tracking-widest text-gray-400">
          1. Executive summary — sweeps · volume · interest · fees
        </div>
        {/* Footer (second pass, every page) */}
        <div className="px-5 pb-2.5">
          <div className="border-t border-gray-200 pt-1.5 flex items-center justify-between text-[8px] text-gray-500">
            <span>{b.platformName || 'SweepPro'} · {domain} · generated 07:00 UTC</span>
            <span className="font-bold" style={{ color: b.primaryColor }}>Page 1 of 1</span>
          </div>
        </div>
      </div>
      <p className="mt-2 text-[10px] text-muted">
        PNG/JPEG logos embed in the PDF directly; SVG or unreachable URLs fall back to the S-mark —
        a failed preview logo collapses the same way. Colors drive the brand bar, wordmark, report
        window and page numbers.
      </p>
    </div>
  );
}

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
  const [newLanguage, setNewLanguage] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  // Tracks the last logo URL that failed to load in the letterhead preview
  // (PNG/JPEG can render in <img>; failed/broken URLs fall back to the S-mark,
  // mirroring how the PDF renderer falls back when a logo is unfetchable).
  const [brokenLogo, setBrokenLogo] = useState('');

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
  // Share bands: platform fallback = persisted config else published defaults;
  // a plan's own bands win when set (empty list = inherit the platform table).
  const platformTiers = form.pricing.shareTiers?.length
    ? form.pricing.shareTiers
    : SWEEP_INTEREST_SHARE_TIERS.map(t => ({ ...t }));
  const planTiers = (p: PricingPlanConfig) =>
    p.shareTiers?.length ? p.shareTiers : platformTiers;
  const setPlanTiers = (i: number, tiers: { minAmount: number; sharePct: number }[]) =>
    set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, shareTiers: tiers } : x) });
  // Sweep size range: platform default + optional per-plan override (null =
  // inherit). Display falls back to the lowest band threshold when unset.
  const platformRange = form.pricing.sweepRange ?? { min: platformTiers[0]?.minAmount ?? 0, max: null as number | null };
  const planRange = (p: PricingPlanConfig) => p.sweepRange ?? platformRange;
  const setPlanRange = (i: number, range: { min: number; max: number | null } | null) =>
    set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, sweepRange: range } : x) });
  const rangeInputs = (range: { min: number; max: number | null }, onMin: (v: number) => void, onMax: (v: number | null) => void) => (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <label className="label">Min sweep size</label>
        <input className="input" type="number" min={0} step={10000} value={range.min}
          onChange={e => onMin(Number(e.target.value))} />
      </div>
      <div>
        <label className="label">Max sweep size <span className="normal-case text-muted">(blank = no cap)</span></label>
        <input className="input" type="number" min={0} step={10000} placeholder="No maximum"
          value={range.max ?? ''}
          onChange={e => { const v = e.target.value; onMax(v === '' ? null : Number(v)); }} />
      </div>
    </div>
  );

  /** Shared band-rows editor — used for the platform fallback table and for
   *  each plan's own bands inside its pricing card. */
  const bandsEditor = (
    tiers: { minAmount: number; sharePct: number }[],
    onChange: (tiers: { minAmount: number; sharePct: number }[]) => void,
  ) => (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
      {tiers.map((t, i) => (
        <div key={i} className="contents">
          <div>
            <label className="label">Min sweep amount</label>
            <input className="input" type="number" min={0} step={10000} value={t.minAmount}
              onChange={e => onChange(tiers.map((x, j) => j === i ? { ...x, minAmount: Number(e.target.value) } : x))} />
          </div>
          <div>
            <label className="label">Our share of interest (%)</label>
            <input className="input" type="number" min={0} max={100} step={1} value={t.sharePct}
              onChange={e => onChange(tiers.map((x, j) => j === i ? { ...x, sharePct: Number(e.target.value) } : x))} />
          </div>
          <div className="flex items-end pb-1">
            <button type="button" className="btn-ghost !px-2 !py-1.5 text-xs text-red-500"
              disabled={tiers.length <= 1}
              title={tiers.length <= 1 ? 'At least one band is required' : 'Remove band'}
              onClick={() => onChange(tiers.filter((_, j) => j !== i))}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Global Settings"
        subtitle="Platform-wide configuration: branding, localization, email/SMS providers, security, pricing, legal, and data."
        action={
          <button className="btn-primary inline-flex items-center gap-1.5" form="gs-form" type="submit" disabled={save.isPending}>
            {!save.isPending && saved && <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
            {save.isPending ? 'Saving…' : saved ? 'Saved' : `Save ${SECTIONS.find(s => s.id === section)?.label}`}
          </button>
        }
      />

      <div className="mb-6 flex flex-wrap gap-1 rounded-[10px] border border-border bg-surface p-1">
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
              <div className="sm:col-span-2">
                <label className="label">Or upload from a file</label>
                <BrandingUploader
                  logoUrl={form.branding.logoUrl ?? ''}
                  faviconUrl={form.branding.faviconUrl ?? ''}
                  onLogo={v => set('branding', { logoUrl: v })}
                  onFavicon={v => set('branding', { faviconUrl: v })}
                />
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
            {/* Live letterhead preview — mirrors the branded executive-report
                PDF's running header + footer (reports.ts drawRunningHeader /
                drawRunningFooter) 1:1, driven by the LIVE form values so admins
                see exactly what every scheduled PDF will carry as they edit. */}
            <LetterheadPreview form={form} brokenLogo={brokenLogo} onLogoError={() => setBrokenLogo(form.branding.logoUrl ?? '')} onLogoLoad={() => setBrokenLogo('')} />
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
                  {form.branding.customDomainVerified
                    ? <span className="inline-flex items-center gap-1"><Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />Domain verified</span>
                    : 'DNS verification pending'}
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
              <Combobox
                value={form.localization.defaultLanguage}
                onChange={v => set('localization', { defaultLanguage: v })}
                ariaLabel="Default language"
                options={form.localization.enabledLanguages.map(l => ({ value: l, label: l }))}
              />
            </div>
            <div>
              <label className="label">Enabled languages</label>
              <div className="flex flex-wrap gap-2">
                {form.localization.enabledLanguages.map(l => (
                  <span key={l} className="flex items-center gap-1.5 rounded-full bg-raised px-3 py-1.5 text-xs font-semibold">
                    {l}
                    {form.localization.enabledLanguages.length > 1 && (
                      <button type="button" className="text-muted hover:text-bad"
                        aria-label={`Remove ${l}`}
                        onClick={() => set('localization', { enabledLanguages: form.localization.enabledLanguages.filter(x => x !== l) })}><X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" /></button>
                    )}
                  </span>
                ))}
                <input
                  className="input !w-36 !py-1.5 text-xs"
                  placeholder="Add language (e.g. 日本語)"
                  value={newLanguage}
                  onChange={e => setNewLanguage(e.target.value)}
                  onKeyDown={e => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    const l = newLanguage.trim();
                    if (l && !form.localization.enabledLanguages.includes(l)) set('localization', { enabledLanguages: [...form.localization.enabledLanguages, l] });
                    setNewLanguage('');
                  }}
                />
                <button type="button" className="rounded-full border border-dashed border-border px-3 py-1.5 text-xs text-accent"
                  onClick={() => {
                    const l = newLanguage.trim();
                    if (l && !form.localization.enabledLanguages.includes(l)) set('localization', { enabledLanguages: [...form.localization.enabledLanguages, l] });
                    setNewLanguage('');
                  }}>+ Add</button>
              </div>
            </div>
            <div>
              <label className="label">Default timezone</label>
              <Combobox
                value={form.localization.defaultTimezone}
                onChange={v => set('localization', { defaultTimezone: v })}
                ariaLabel="Default timezone"
                options={TZ_OPTIONS.map(tz => ({ value: tz, label: tz }))}
              />
            </div>
            <div>
              <label className="label">Default currency</label>
              <Combobox
                value={form.localization.defaultCurrency}
                onChange={v => set('localization', { defaultCurrency: v })}
                ariaLabel="Default currency"
                options={['USD', 'EUR', 'GBP', 'NGN', 'SGD'].map(c => ({ value: c, label: c }))}
              />
            </div>
            <div>
              <label className="label">Date format</label>
              <Combobox
                value={form.localization.dateFormat}
                onChange={v => set('localization', { dateFormat: v as GlobalSettings['localization']['dateFormat'] })}
                ariaLabel="Date format"
                options={['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'].map(f => ({ value: f, label: f }))}
              />
            </div>
            <div>
              <label className="label">Number format</label>
              <Combobox
                value={form.localization.numberFormat}
                onChange={v => set('localization', { numberFormat: v as GlobalSettings['localization']['numberFormat'] })}
                ariaLabel="Number format"
                options={['1,234.56', '1.234,56', "1'234.56"].map(f => ({ value: f, label: f }))}
              />
            </div>
            <div>
              <label className="label">First day of week</label>
              <Combobox
                value={form.localization.firstDayOfWeek}
                onChange={v => set('localization', { firstDayOfWeek: v as 'monday' | 'sunday' })}
                ariaLabel="First day of week"
                options={[{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }]}
              />
            </div>
          </div>
        )}

        {/* ---------------- Email / SMTP ---------------- */}
        {section === 'email' && (
          <>
            <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
              <div>
                <div className="font-semibold">Email delivery {form.email.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>}</div>
                <div className="text-xs text-muted">All transactional email: sweep confirmations, alerts, digests, invoices.</div>
              </div>
              <Toggle on={form.email.enabled} onClick={() => set('email', { enabled: !form.email.enabled })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Provider</label>
                <Combobox
                  value={form.email.provider}
                  onChange={v => set('email', { provider: v as GlobalSettings['email']['provider'] })}
                  ariaLabel="Email provider"
                  options={[
                    { value: 'smtp', label: 'SMTP (generic)' }, { value: 'maildog', label: 'MailDog (production relay)' },
                    { value: 'sendgrid', label: 'SendGrid' }, { value: 'postmark', label: 'Postmark' },
                    { value: 'ses', label: 'Amazon SES' },
                  ]}
                />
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
                <Combobox
                  value={form.email.encryption}
                  onChange={v => set('email', { encryption: v as GlobalSettings['email']['encryption'] })}
                  ariaLabel="Encryption"
                  options={[{ value: 'tls', label: 'STARTTLS' }, { value: 'ssl', label: 'SSL/TLS' }, { value: 'none', label: 'None' }]}
                />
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
            <div className="rounded-[10px] border border-dashed border-border p-4">
              <div className="mb-2 text-sm font-semibold">Send test email</div>
              <div className="flex flex-wrap gap-2">
                <input className="input flex-1" placeholder="recipient@company.com" value={testTo} onChange={e => setTestTo(e.target.value)} />
                <button type="button" className="btn-ghost" disabled={!testTo || testEmail.isPending} onClick={() => testEmail.mutate()}>
                  {testEmail.isPending ? 'Sending…' : 'Send test'}
                </button>
              </div>
              {testResult && section === 'email' && (
                <div className={`mt-3 rounded-xl px-3 py-2 text-sm ${testResult.ok ? 'bg-accent/10 text-accent' : 'bg-badbg text-bad'}`}>{testResult.message}</div>
              )}
            </div>
          </>
        )}

        {/* ---------------- SMS ---------------- */}
        {section === 'sms' && (
          <>
            <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
              <div>
                <div className="font-semibold">SMS delivery {form.sms.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>}</div>
                <div className="text-xs text-muted">Critical alerts and 2FA codes for mobile users.</div>
              </div>
              <Toggle on={form.sms.enabled} onClick={() => set('sms', { enabled: !form.sms.enabled })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Provider</label>
                <Combobox
                  value={form.sms.provider}
                  onChange={v => set('sms', { provider: v as GlobalSettings['sms']['provider'] })}
                  ariaLabel="SMS provider"
                  options={[
                    { value: 'twilio', label: 'Twilio' }, { value: 'africastalking', label: "Africa's Talking" },
                    { value: 'vonage', label: 'Vonage' }, { value: 'termii', label: 'Termii' },
                  ]}
                />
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
            <div className="rounded-[10px] border border-dashed border-border p-4">
              <div className="mb-2 text-sm font-semibold">Send test SMS</div>
              <div className="flex flex-wrap gap-2">
                <input className="input flex-1" placeholder="+1 415 555 0132" value={testTo} onChange={e => setTestTo(e.target.value)} />
                <button type="button" className="btn-ghost" disabled={!testTo || testSms.isPending} onClick={() => testSms.mutate()}>
                  {testSms.isPending ? 'Sending…' : 'Send test'}
                </button>
              </div>
              {testResult && section === 'sms' && (
                <div className={`mt-3 rounded-xl px-3 py-2 text-sm ${testResult.ok ? 'bg-accent/10 text-accent' : 'bg-badbg text-bad'}`}>{testResult.message}</div>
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
              <div key={key} className="flex items-center justify-between rounded-[10px] border border-border p-4">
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
                <Combobox
                  value={form.notifications.digestDay}
                  onChange={v => set('notifications', { digestDay: v as GlobalSettings['notifications']['digestDay'] })}
                  ariaLabel="Weekly digest day"
                  options={[{ value: 'monday', label: 'Monday' }, { value: 'friday', label: 'Friday' }, { value: 'sunday', label: 'Sunday' }]}
                />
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
                <textarea className="input min-h-20 tabular-nums text-xs" value={form.security.ipAllowlist} onChange={e => set('security', { ipAllowlist: e.target.value })}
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
                <div key={key} className="flex items-center justify-between rounded-[10px] border border-border p-4">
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
            <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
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
                <Combobox
                  value={form.pricing.currency}
                  onChange={v => set('pricing', { currency: v })}
                  ariaLabel="Billing currency"
                  options={['USD', 'EUR', 'GBP'].map(c => ({ value: c, label: c }))}
                />
              </div>
              <div>
                <label className="label">Billing day of month</label>
                <input className="input" type="number" min={1} max={28} value={form.pricing.billingDayOfMonth} onChange={e => set('pricing', { billingDayOfMonth: Number(e.target.value) })} />
              </div>
            </div>
            <div className="rounded-[10px] border border-border bg-raised px-4 py-3 text-xs text-muted">
              <span className="font-semibold text-foreground">Revenue model: share of interest.</span>{' '}
              SweepPro earns a share of the interest each sweep generates, tiered by swept amount — and each plan
              below carries its own band table (shown on the public pricing page). The share is locked when each
              sweep is placed and applies only to interest actually credited; principal is never charged. Band
              edits apply to new sweeps only — in-flight sweeps keep their locked rate.
            </div>
            {/* Platform fallback bands — plans with their own bands override these */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-bold">Platform default bands <span className="text-xs font-normal text-muted">(fallback — per-plan bands below take precedence)</span></div>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs"
                  onClick={() => set('pricing', { shareTiers: [...platformTiers, { minAmount: 0, sharePct: 50 }] })}>
                  + Add band
                </button>
              </div>
              {bandsEditor(platformTiers, tiers => set('pricing', { shareTiers: tiers }))}
              <p className="text-xs text-muted">
                Bands resolve by swept amount, lowest matching threshold wins — e.g. min $100k @ 50%, min $1M @ 40%,
                min $10M @ 30%. Sorted automatically on save.
              </p>
            </div>
            {/* Platform default sweep range — plans can override per card below */}
            <div className="space-y-3">
              <div className="font-bold">Platform default sweep range <span className="text-xs font-normal text-muted">(shown on pricing cards — per-plan ranges below take precedence)</span></div>
              {rangeInputs(platformRange,
                min => set('pricing', { sweepRange: { min, max: platformRange.max } }),
                max => set('pricing', { sweepRange: { min: platformRange.min, max } }))}
              <p className="text-xs text-muted">
                The sweep size window advertised on each pricing card. Leave max blank for no ceiling; a plan's own
                range (edited in its card below) overrides this.
              </p>
            </div>
            <div className="space-y-4">
              <div className="font-bold">Plans (feature gating)</div>
              {form.pricing.plans.map((p, i) => (
                <div key={p.id} className="rounded-[10px] border border-border p-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="label">Plan name</label>
                      <input className="input" value={p.name}
                        onChange={e => set('pricing', { plans: form.pricing.plans.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} />
                    </div>
                    <div className="flex items-end pb-1 text-[11px] text-muted">
                      Interest-share bands for this plan are edited below — shown on the public pricing page.
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="mb-2 flex items-center justify-between">
                      <label className="label !mb-0">Interest share by sweep size</label>
                      <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs"
                        onClick={() => setPlanTiers(i, [...planTiers(p), { minAmount: 0, sharePct: 50 }])}>
                        + Add band
                      </button>
                    </div>
                    {bandsEditor(planTiers(p), tiers => setPlanTiers(i, tiers))}
                    <p className="mt-2 text-[11px] text-muted">
                      {p.shareTiers?.length
                        ? 'Custom bands for this plan — new sweeps lock the resolved share at placement.'
                        : 'Inheriting the platform default bands — edit a row to give this plan its own table.'}
                    </p>
                  </div>
                  <div className="mt-3">
                    <div className="mb-2 flex items-center justify-between">
                      <label className="label !mb-0">Sweep size range</label>
                      {p.sweepRange != null && (
                        <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs"
                          onClick={() => setPlanRange(i, null)}>
                          Use platform range
                        </button>
                      )}
                    </div>
                    {rangeInputs(planRange(p),
                      min => setPlanRange(i, { min, max: planRange(p).max }),
                      max => setPlanRange(i, { min: planRange(p).min, max }))}
                    <p className="mt-2 text-[11px] text-muted">
                      {p.sweepRange != null
                        ? 'Custom range for this plan — shown on its pricing card.'
                        : 'Inheriting the platform sweep range — edit a field to give this plan its own.'}
                    </p>
                  </div>
                  <div className="mt-3">
                    <label className="label">Feature toggles (enforced server-side per plan)</label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {PLAN_FEATURES.map(f => {
                        const on = p.featureFlags?.[f.key] ?? true;
                        return (
                          <div key={f.key} className="flex items-center justify-between gap-3 rounded-[10px] border border-border px-3 py-2">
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
              <p className="text-xs text-muted">Saving pricing propagates plan names, share bands and feature toggles immediately — new sweeps lock the resolved share at placement, and disabled features are rejected server-side (HTTP 403 with code <code>PLAN_FEATURE_DISABLED</code>).</p>
            </div>
          </>
        )}

        {/* ---------------- Legal — admin-editable text documents (CMS) ------- */}
        {section === 'legal' && (
          <div className="space-y-4">
            <LegalDocEditor />
            <div className="rounded-[10px] border border-border p-4">
              <div className="font-semibold">External links & banners</div>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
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
                <div key={key} className="mt-3 flex items-center justify-between rounded-[10px] border border-border p-4">
                  <div>
                    <div className="font-semibold">{label}</div>
                    <div className="text-xs text-muted">{hint}</div>
                  </div>
                  <Toggle on={form.legal[key] as unknown as boolean} onClick={() => set('legal', { [key]: !form.legal[key] } as Partial<GlobalSettings['legal']>)} />
                </div>
              ))}
            </div>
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
                <Combobox
                  value={form.data.exportFormat}
                  onChange={v => set('data', { exportFormat: v as GlobalSettings['data']['exportFormat'] })}
                  ariaLabel="Data export format"
                  options={[{ value: 'json', label: 'JSON' }, { value: 'csv', label: 'CSV' }, { value: 'both', label: 'Both' }]}
                />
              </div>
            </div>
            <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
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
