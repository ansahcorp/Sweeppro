import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AccordionItem } from '../Accordion';

export interface CookieConsentState {
  decided: boolean;
  necessary: true;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
  region: string;
  decidedAt: string;
}

const CONSENT_KEY = 'sweeppro_consent';

export function getConsent(): CookieConsentState | null {
  try { return JSON.parse(localStorage.getItem(CONSENT_KEY) ?? 'null'); } catch { return null; }
}

const CATEGORIES: { key: 'functional' | 'analytics' | 'marketing'; name: string; desc: string; region: string }[] = [
  { key: 'functional', name: 'Functional', desc: 'Remembers your theme, language, and portal preferences.', region: 'All regions' },
  { key: 'analytics', name: 'Analytics', desc: 'Aggregated, anonymized usage statistics that help us improve the product.', region: 'Opt-in required in the EU/EEA, UK, Brazil (LGPD), and South Africa (POPIA); permitted with notice in the US, Canada, and most of Asia.' },
  { key: 'marketing', name: 'Marketing', desc: 'Measures the effectiveness of our campaigns and personalizes content.', region: 'Opt-in required in the EU/EEA, UK, and South Africa; honors opt-out signals in the US and Canada.' },
];

function detectRegion(): string {
  const locale = navigator.language ?? 'en-US';
  const region = locale.split('-')[1]?.toUpperCase() ?? 'US';
  const eu = ['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','IS','LI','NO','GB'];
  if (eu.includes(region)) return 'European Economic Area';
  if (['US','CA','MX','MX'].includes(region)) return 'North America';
  if (['NG','GH','KE','ZA','EG','TZ'].includes(region)) return 'Africa';
  if (['CN','JP','KR','IN','SG','HK','TW','MY','TH','ID','PH','VN','AE','SA'].includes(region)) return 'Asia-Pacific';
  return 'International';
}

export default function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [choices, setChoices] = useState({ functional: true, analytics: false, marketing: false });
  const [region, setRegion] = useState('International');
  const [openCategory, setOpenCategory] = useState<string | null>(null);

  useEffect(() => {
    const existing = getConsent();
    if (!existing?.decided) {
      setRegion(detectRegion());
      setVisible(true);
    }
  }, []);

  const save = (analytics: boolean, marketing: boolean, functional = true) => {
    const state: CookieConsentState = {
      decided: true, necessary: true, functional, analytics, marketing,
      region: detectRegion(), decidedAt: new Date().toISOString(),
    };
    localStorage.setItem(CONSENT_KEY, JSON.stringify(state));
    setVisible(false);
  };

  // reopen via footer "Cookie settings"
  useEffect(() => {
    const handler = () => { setRegion(detectRegion()); setVisible(true); setCustomizing(true); };
    window.addEventListener('sweeppro:cookie-settings', handler);
    return () => window.removeEventListener('sweeppro:cookie-settings', handler);
  }, []);

  if (!visible) return null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-[60] border-t border-border bg-surface/95 p-4 shadow-2xl backdrop-blur">
      <div className="mx-auto max-w-5xl">
        {customizing ? (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-extrabold">Cookie preferences</h3>
              <span className="rounded-full bg-raised px-3 py-1 text-xs font-semibold text-muted">Detected region: {region}</span>
            </div>
            <div className="mt-4 max-h-[70vh] space-y-3 overflow-y-auto pr-1">
              <div className="flex items-center justify-between rounded-xl bg-raised p-4">
                <div>
                  <div className="text-sm font-bold">Strictly necessary <span className="ml-1 text-xs text-accent">always active</span></div>
                  <div className="text-xs text-muted">Authentication, security, and session integrity. These cannot be disabled.</div>
                </div>
              </div>
              {CATEGORIES.map(c => (
                <div key={c.key} className="rounded-xl bg-raised p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <AccordionItem
                        cue="plus"
                        open={openCategory === c.key}
                        onToggle={() => setOpenCategory(openCategory === c.key ? null : c.key)}
                        label={<span className="text-sm font-bold">{c.name}</span>}
                        contentClassName="mt-1.5 space-y-1.5">
                        <div className="text-xs text-muted">{c.desc}</div>
                        <div className="text-[11px] leading-relaxed text-muted/70">{c.region}</div>
                      </AccordionItem>
                    </div>
                    <button
                      onClick={() => setChoices(ch => ({ ...ch, [c.key]: !ch[c.key] }))}
                      role="switch"
                      aria-checked={choices[c.key]}
                      aria-label={`Toggle ${c.name} cookies`}
                      className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition ${choices[c.key] ? 'bg-accent' : 'border border-border bg-surface'}`}>
                      <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${choices[c.key] ? 'left-6' : 'left-1'}`} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button className="btn-ghost" onClick={() => save(false, false)}>Reject all optional</button>
              <button className="btn-primary" onClick={() => save(choices.analytics, choices.marketing, choices.functional)}>Save preferences</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4 md:flex-row md:items-center">
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-extrabold">We value your privacy</h3>
                <span className="rounded-full bg-raised px-2.5 py-0.5 text-[11px] font-semibold text-muted">{region}</span>
              </div>
              <p className="mt-1 text-sm text-muted">
                We use strictly necessary cookies for authentication and security, plus optional analytics and marketing
                cookies. We ask for opt-in consent as required by the GDPR (EU/EEA & UK), PIPEDA/Laws (Canada), POPIA (South Africa),
                NDPA (Nigeria), PDPA (Singapore/Thailand), APPI (Japan), and we honor Global Privacy Control signals.
                Read our <Link to="/legal/cookies" className="font-semibold text-accent hover:underline">Cookie Policy</Link>.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 md:flex-col">
              <button className="btn-primary !px-5 !py-2.5 text-sm" onClick={() => save(true, true)}>Accept all</button>
              <button className="btn-ghost !px-5 !py-2.5 text-sm" onClick={() => save(false, false)}>Reject optional</button>
              <button className="text-sm font-semibold text-muted underline-offset-2 hover:underline" onClick={() => setCustomizing(true)}>Customize</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
