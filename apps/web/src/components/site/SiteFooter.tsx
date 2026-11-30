import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { AccordionItem } from '../Accordion';
import { useBranding } from '../../branding';

type Column = { title: string; links: { label: string; to: string }[] };

const COLUMNS: Column[] = [
  {
    title: 'Product',
    links: [
      { label: 'Features', to: '/features' },
      { label: 'Pricing', to: '/#pricing' },
      { label: 'Real-Time Monitor', to: '/features#monitoring' },
      { label: 'Predictive Engines', to: '/features#ai' },
      { label: 'Encrypted Chat', to: '/features#chat' },
    ],
  },
  {
    title: 'Portals',
    links: [
      { label: 'User Portal', to: '/features#user-portal' },
      { label: 'Liquidity Manager', to: '/features#manager-portal' },
      { label: 'Admin Portal', to: '/features#admin-portal' },
      { label: 'Teams & Roles', to: '/features#teams' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { label: 'Blog', to: '/blog' },
      { label: 'Help Center', to: '/help' },
      { label: 'Knowledge Base', to: '/help#kb' },
      { label: 'FAQ', to: '/help#faq' },
      { label: 'Developers', to: '/developers' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', to: '/#how' },
      { label: 'Integrations', to: '/features#integrations' },
      { label: 'Compliance', to: '/features#compliance' },
      { label: 'Contact', to: '/help#contact' },
    ],
  },
];

export default function SiteFooter() {
  const [email, setEmail] = useState('');
  const [subscribed, setSubscribed] = useState(false);
  const brand = useBranding();
  const brandInitial = (brand.platformName || 'S').trim().charAt(0).toUpperCase();

  // Housekeeping: drop persisted prefs for columns that no longer exist.
  useEffect(() => { pruneAccordionState(); }, []);

  const subscribe = (e: FormEvent) => {
    e.preventDefault();
    if (email.includes('@')) { setSubscribed(true); setEmail(''); }
  };

  return (
    <footer className="site-footer border-t border-border">
      <div className="relative mx-auto max-w-6xl px-6 py-16">
        {/* Newsletter band */}
        <div className="card mb-12 flex flex-col items-start justify-between gap-6 p-6 md:flex-row md:items-center">
          <div>
            <h3 className="font-heading text-xl font-extrabold tracking-tight">The Treasury Brief</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">Monthly liquidity strategy, rate analysis, and product updates. No spam.</p>
          </div>
          {subscribed ? (
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-accent/10 px-4 py-2.5 text-sm font-semibold text-accent"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /> Subscribed — see you in the next issue.</div>
          ) : (
            <form onSubmit={subscribe} className="flex w-full max-w-sm gap-2">
              <input className="input flex-1" type="email" placeholder="you@company.com" value={email} onChange={e => setEmail(e.target.value)} required />
              <button className="btn-primary">Subscribe</button>
            </form>
          )}
        </div>

        {/* Link columns — static headings + grid on lg, collapsible accordions below */}
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-6">
          <div className="sm:col-span-2 lg:col-span-2">
            <Link to="/" className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent font-bold text-white">{brandInitial}</div>
              <span className="font-heading text-lg font-extrabold tracking-tight">{brand.platformName}</span>
            </Link>
            <p className="mt-3.5 max-w-xs text-[13px] leading-relaxed text-muted">
              Engine-powered liquidity management. Idle cash becomes earning assets overnight —
              returned with interest by morning.
            </p>
            <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent">
              <span className="neon-dot h-1.5 w-1.5" /> All systems operational
            </div>
          </div>
          {COLUMNS.map((col, i) => (
            <FooterLinks key={col.title} col={col} index={i} />
          ))}
        </div>

        <div className="mt-14 flex flex-col items-center justify-between gap-4 border-t border-border pt-8 text-xs text-muted md:flex-row">
          <div>© 2026 {brand.platformName} Inc. All rights reserved.</div>
          <div className="flex flex-wrap items-center gap-5">
            <Link to="/legal/terms" className="transition hover:text-text">Terms</Link>
            <Link to="/legal/privacy" className="transition hover:text-text">Privacy</Link>
            <Link to="/legal/aml" className="transition hover:text-text">AML/KYC</Link>
            <Link to="/legal/dpa" className="transition hover:text-text">DPA</Link>
            <Link to="/legal/security" className="transition hover:text-text">Security</Link>
            <Link to="/legal/cookies" className="transition hover:text-text">Cookies</Link>
            <button
              className="transition hover:text-text"
              onClick={() => window.dispatchEvent(new Event('sweeppro:cookie-settings'))}>
              Cookie settings
            </button>
            <span className="flex items-center gap-1.5">SOC 2 · ISO 27001 · GDPR</span>
          </div>
        </div>
      </div>
    </footer>
  );
}

const ACCORDION_KEY = 'sweeppro_footer_columns';

/** Read the persisted open/closed state per column, tolerating private mode & bad JSON. */
function readAccordionState(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(ACCORDION_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Drop prefs for columns that no longer exist so the storage never grows stale. */
function pruneAccordionState() {
  try {
    const all = readAccordionState();
    const titles = new Set(COLUMNS.map(c => c.title));
    const stale = Object.keys(all).filter(t => !titles.has(t));
    if (stale.length) {
      for (const t of stale) delete all[t];
      localStorage.setItem(ACCORDION_KEY, JSON.stringify(all));
    }
  } catch { /* storage unavailable */ }
}

function FooterLinks({ col, index }: { col: Column; index: number }) {
  // First column auto-opens on mobile until the user explicitly changes it;
  // a persisted choice always wins over the default.
  const [open, setOpen] = useState<boolean>(() => {
    const saved = readAccordionState()[col.title];
    return saved ?? index === 0;
  });

  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      const all = readAccordionState();
      all[col.title] = next;
      localStorage.setItem(ACCORDION_KEY, JSON.stringify(all));
    } catch { /* storage unavailable (private mode / blocked) */ }
  };

  return (
    <AccordionItem
      open={open}
      onToggle={toggle}
      label={col.title}
      triggerClassName="text-[11px] font-bold uppercase tracking-[0.14em] text-muted lg:cursor-default"
      contentClassName="mt-4"
      chevronClassName="text-[10px] lg:hidden"
      // Desktop (≥lg) always shows every column, so the panel must ignore state.
      forceOpenClassName="lg:grid-rows-[1fr] lg:visible">
      <ul className="space-y-2.5">
        {col.links.map(l => (
          <li key={l.label}>
            <Link to={l.to} className="text-[13px] leading-relaxed text-muted transition hover:text-text">{l.label}</Link>
          </li>
        ))}
      </ul>
    </AccordionItem>
  );
}
