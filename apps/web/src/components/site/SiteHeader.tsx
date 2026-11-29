import { useEffect, useRef, useState } from 'react';
import { getTheme, applyTheme } from '../../theme';
import {
  Activity, ArrowLeftRight, Bell, ChevronDown, Landmark, LayoutDashboard,
  Link2, MessageSquare, Moon, Settings, ShieldCheck, Sparkles, Sun, Users,
  type LucideIcon,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useBranding } from '../../branding';

const FEATURES_MENU: { icon: LucideIcon; title: string; desc: string; to: string }[] = [
  { icon: ArrowLeftRight, title: 'Automated Sweep Rules', desc: 'Thresholds, schedules, and buffers — funds move themselves.', to: '/features#sweeps' },
  { icon: Sparkles, title: 'Predictive Engines', desc: 'Holt EWMA forecasting, grid-search optimizer, anomaly detection.', to: '/features#ai' },
  { icon: LayoutDashboard, title: 'Multi-Portfolio Investing', desc: 'Money market, bonds, and short-term instruments.', to: '/features#portfolios' },
  { icon: Activity, title: 'Real-Time Monitoring', desc: 'Live execution stages, fund flows, and status boards.', to: '/features#monitoring' },
  { icon: Landmark, title: 'Bank Integration', desc: 'Plaid, Salt Edge, and Mono across 15,000+ institutions.', to: '/features#integrations' },
  { icon: Link2, title: 'Hash-Chained Audit Trail', desc: 'Tamper-evident, compliance-ready activity ledger.', to: '/features#compliance' },
];

const PORTALS_MENU: { icon: LucideIcon; title: string; desc: string; to: string }[] = [
  { icon: LayoutDashboard, title: 'User Portal', desc: 'Corporate treasurers & HNW individuals — sweeps, wallets, reports.', to: '/features#user-portal' },
  { icon: Settings, title: 'Liquidity Manager Portal', desc: 'Portfolio creation, rate configuration, risk & client management.', to: '/features#manager-portal' },
  { icon: ShieldCheck, title: 'Admin Portal', desc: 'System config, users, compliance monitoring, health.', to: '/features#admin-portal' },
  { icon: MessageSquare, title: 'Encrypted Team Chat', desc: 'AES-256-GCM messaging with emojis and file attachments.', to: '/features#chat' },
  { icon: Users, title: 'Teams & Roles', desc: 'Invite teammates and assign granular access roles.', to: '/features#teams' },
  { icon: Bell, title: 'System Notifications', desc: 'Real-time alerts across every channel.', to: '/features#notifications' },
];

function MegaMenu({ items, open, onclose, id }: { items: typeof FEATURES_MENU; open: boolean; onclose: () => void; id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) {
        onclose();
        document.getElementById(`${id}-trigger`)?.focus();
      }
    };
    if (open) document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onclose, id]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      id={id}
      role="menu"
      aria-label="Sub-navigation"
      className="absolute left-1/2 top-full z-40 mt-3 w-[44rem] -translate-x-1/2 rounded-2xl border border-border bg-surface p-6 text-text shadow-2xl"
    >
      <div className="grid grid-cols-2 gap-2">
        {items.map(item => (
          <Link key={item.title} to={item.to} onClick={onclose} role="menuitem"
            className="group flex gap-3 rounded-xl p-3 transition hover:bg-raised focus-visible:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent" aria-hidden="true"><item.icon className="h-5 w-5" strokeWidth={2} /></div>
            <div>
              <div className="text-sm font-bold group-hover:text-accent group-focus-visible:text-accent">{item.title}</div>
              <div className="mt-0.5 text-xs leading-snug text-muted">{item.desc}</div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function SiteHeader() {
  const [menu, setMenu] = useState<'features' | 'portals' | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [dark, setDark] = useState(getTheme);
  const navigate = useNavigate();
  const brand = useBranding();
  const brandInitial = (brand.platformName || 'S').trim().charAt(0).toUpperCase();

  // Navigate to the landing page if needed, then smooth-scroll to a section (#pricing…)
  const gotoSection = (hash: string) => {
    const scroll = () => document.querySelector(hash)?.scrollIntoView({ behavior: 'smooth' });
    window.dispatchEvent(new CustomEvent('sweeppro:render-lazy', { detail: hash.slice(1) }));
    if (window.location.pathname !== '/') {
      navigate('/' + hash);
    } else {
      setTimeout(scroll, 60);
    }
  };

  // Onro-style: transparent over hero → solid after 40px scroll, debounced with rAF
  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        setScrolled(window.scrollY > 40);
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => { applyTheme(dark); }, [dark]);

  return (
    <header className={`sticky top-0 z-30 transition-all duration-300 ${
      scrolled
        ? 'border-b border-border bg-surface/95 text-text shadow-lg backdrop-blur'
        : 'border border-transparent bg-transparent'
    }`}>
      <div className="relative mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent font-bold text-white">{brandInitial}</div>
          <span className={`font-heading font-bold tracking-tight ${'text-text'}`}>{brand.platformName}</span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
          <div className="relative" onFocus={() => setMenu('features')}>
            <button
              id="features-menu-trigger"
              aria-expanded={menu === 'features'}
              aria-haspopup="true"
              onClick={() => setMenu(m => m === 'features' ? null : 'features')}
              className={`flex items-center gap-1 rounded-lg px-3.5 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${menu === 'features' ? 'text-accent' : 'text-muted hover:text-text'}`}>
              Features <ChevronDown className={`h-3 w-3 transition motion-reduce:transition-none ${menu === 'features' ? 'rotate-180 text-accent' : ''}`} aria-hidden="true" />
            </button>
            <MegaMenu items={FEATURES_MENU} open={menu === 'features'} onclose={() => setMenu(null)} id="features-menu" />
          </div>
          <div className="relative" onFocus={() => setMenu('portals')}>
            <button
              id="portals-menu-trigger"
              aria-expanded={menu === 'portals'}
              aria-haspopup="true"
              onClick={() => setMenu(m => m === 'portals' ? null : 'portals')}
              className={`flex items-center gap-1 rounded-lg px-3.5 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${menu === 'portals' ? 'text-accent' : 'text-muted hover:text-text'}`}>
              Portals <ChevronDown className={`h-3 w-3 transition motion-reduce:transition-none ${menu === 'portals' ? 'rotate-180 text-accent' : ''}`} aria-hidden="true" />
            </button>
            <MegaMenu items={PORTALS_MENU} open={menu === 'portals'} onclose={() => setMenu(null)} id="portals-menu" />
          </div>
          <button onClick={() => gotoSection('#pricing')} className="rounded-lg px-3.5 py-2 text-sm font-medium transition text-muted hover:text-text">Pricing</button>
          <Link to="/blog" className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${'text-muted hover:text-text'}`}>Blog</Link>
          <Link to="/help" className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${'text-muted hover:text-text'}`}>Help</Link>
          <Link to="/developers" className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${'text-muted hover:text-text'}`}>Developers</Link>
        </nav>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setDark(d => !d)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-sm transition hover:border-accent/50"
            title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle theme"
          >
            {dark ? <Sun className="h-4 w-4" strokeWidth={2} aria-hidden="true" /> : <Moon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />}
          </button>
          <Link to="/login" className={`hidden text-sm font-semibold transition sm:block ${'text-muted hover:text-text'}`}>Sign in</Link>
          <Link to="/login" className="btn-primary px-4 py-2 text-sm">Get started</Link>
        </div>
      </div>
    </header>
  );
}
