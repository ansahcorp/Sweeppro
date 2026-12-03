import { useEffect, useState } from 'react';
import { ArrowLeftRight, ArrowRight, Check, CircleDot, Landmark, Link2, Settings, Shapes, Sparkles, Square, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SWEEP_INTEREST_SHARE_TIERS } from '@sweeppro/shared';
import SiteHeader from '../components/site/SiteHeader';
import CookieConsent from '../components/site/CookieConsent';
import LazySection from '../components/site/LazySection';
import { useDocumentMeta, useHashScroll } from '../hooks/useDocumentMeta';
import SiteFooter from '../components/site/SiteFooter';
import IntegrationsSection from '../components/site/IntegrationsSection';
import Reveal from '../components/Reveal';
import { fmtMoneyShort } from '../components/ui';
import { useBranding } from '../branding';

const FEATURES: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: ArrowLeftRight, title: 'Automated Sweep Rules', desc: 'Set thresholds and schedules once — SweepPro moves excess funds into high-yield portfolios every night.' },
  { icon: Sparkles, title: 'AI-Powered Optimization', desc: 'ML forecasts your cash flow and recommends optimal sweep strategies built on real engines.' },
  { icon: Shapes, title: 'Multi-Portfolio Investment', desc: 'Diversify across money market, bonds, and short-term instruments with one-click allocation.' },
  { icon: CircleDot, title: 'Real-Time Monitoring', desc: 'Track every fund movement with live status updates, from debit to allocation to return.' },
  { icon: Landmark, title: 'Bank Integration', desc: 'Secure connections via Plaid, Salt Edge, and Mono across 15,000+ institutions worldwide.' },
  { icon: Link2, title: 'Complete Audit Trail', desc: 'Blockchain-backed, hash-chained ledger gives you and your auditors complete transparency.' },
];

const STEPS = [
  { n: '01', title: 'Link your accounts', desc: 'Connect business bank accounts in minutes through Plaid, Salt Edge, or Mono. Read and transfer permissions only — credentials never touch our servers.' },
  { n: '02', title: 'Set sweep rules', desc: 'Define thresholds, schedules, buffers, and portfolio allocations. Or let the AI engine recommend the optimal strategy from your cash-flow pattern.' },
  { n: '03', title: 'Earn every night', desc: 'Excess funds sweep into high-yield portfolios after close and return with interest by 06:00. Full liquidity, zero effort.' },
];

const PORTALS: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: Square, title: 'User Portal', desc: 'Corporate treasurers and high-net-worth individuals manage sweeps, wallets, and portfolio allocations.' },
  { icon: Shapes, title: 'Liquidity Manager Portal', desc: 'Investment managers create and configure portfolios, set capacity, and monitor allocations.' },
  { icon: Settings, title: 'Admin Portal', desc: 'System administrators control platform settings, users, integrations, and compliance.' },
];

const PLANS = [
  {
    id: 'core', name: 'Core',
    note: 'share tiered by sweep size · locked at placement',
    features: ['Unlimited sweep rules', 'Overnight money-market portfolios', 'Bank links via Plaid, Salt Edge & Mono', 'Real-time monitoring', 'Email support'],
    cta: 'Start free', min: 'From $100k',
  },
  {
    id: 'professional', name: 'Professional',
    note: 'share tiered by sweep size · locked at placement',
    features: ['Everything in Core', 'Multi-portfolio allocation (bonds & credit)', 'Predictive forecasting engine', 'Threshold optimizer & anomaly detection', 'Wallet operations (send, convert, escrow)', 'Priority support'],
    cta: 'Start free', min: 'From $100k',
    featured: true,
  },
  {
    id: 'enterprise', name: 'Enterprise',
    note: 'custom share floors on mandate',
    features: ['Everything in Professional', 'Custom portfolio mandates', 'Dedicated liquidity manager', 'API access & webhooks', 'SLA guarantee & white-glove onboarding'],
    cta: 'Talk to sales', min: 'Custom terms',
  },
];

interface PublicPlanPricing {
  id: string; name: string;
  shareTiers: { minAmount: number; sharePct: number }[];
  sweepRange?: { min: number; max: number | null } | null;
}

const DEFAULT_BANDS = SWEEP_INTEREST_SHARE_TIERS.map(t => ({ ...t }));
const fmtBand = (n: number) => fmtMoneyShort(n, 'USD', 0);

export default function Landing() {
  const brandName = useBranding().platformName;
  const rb = (t: string) => t.replace(/SweepPro/g, brandName || 'SweepPro');
  // Admin-configured plan names + interest-share bands (GET /api/public/pricing).
  // Falls back to the published defaults until the endpoint responds.
  const [publicPlans, setPublicPlans] = useState<PublicPlanPricing[]>([]);
  useEffect(() => {
    let live = true;
    fetch('/api/public/pricing')
      .then(r => (r.ok ? r.json() : null))
      .then((d: { plans?: PublicPlanPricing[] } | null) => {
        if (live && Array.isArray(d?.plans)) setPublicPlans(d.plans);
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const planPricing = (id: string): PublicPlanPricing | undefined =>
    publicPlans.find(p => p.id === id);
  const bandsFor = (id: string) => {
    const t = planPricing(id)?.shareTiers;
    return Array.isArray(t) && t.length ? t : DEFAULT_BANDS;
  };
  // What the user keeps = 100% − our share band. Collapses to a single number
  // when a plan has one flat band (no more "50–50%" artefacts).
  const keepRangeFor = (id: string): string | null => {
    const keeps = bandsFor(id).map(b => 100 - b.sharePct);
    if (!keeps.length) return null;
    const lo = Math.min(...keeps), hi = Math.max(...keeps);
    return lo === hi ? `${lo}%` : `${lo}–${hi}%`;
  };
  // Admin-configured sweep size window (GET /api/public/pricing → sweepRange).
  const rangeLabelFor = (id: string, fallback: string) => {
    const r = planPricing(id)?.sweepRange;
    if (!r) return fallback;
    return r.max ? `${fmtBand(r.min)} – ${fmtBand(r.max)}` : `${fmtBand(r.min)}+`;
  };
  useHashScroll();
  useDocumentMeta('SweepPro — Engine-Powered Overnight Liquidity Management', 'Turn idle corporate cash into earning assets automatically. Overnight sweeps into high-yield portfolios, AI forecasting engines, and bank-grade compliance. Fees from 0.06% per sweep.', '/');
  return (
    <div className="min-h-screen">
      <SiteHeader />

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="mx-auto max-w-6xl px-6 py-24 text-center md:py-32">
          <div className="mx-auto mb-4 text-[11px] font-bold uppercase tracking-[0.1em] text-brand">Engine-powered overnight liquidity</div>
          <h1 className="h1-hero mx-auto max-w-3xl font-extrabold font-heading">
            Turn idle cash into <span className="text-accent">earning assets</span> — automatically.
          </h1>
          <p className="mx-auto mt-6 max-w-[560px] text-sm leading-relaxed text-muted">
            {brandName} moves excess funds from your business accounts into high-yield investment
            portfolios overnight and returns them with interest by morning. Full liquidity. Full control.
          </p>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
            <Link to="/login" className="btn-primary">Start earning <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>
            <a href="#how" className="btn-ghost">See how it works</a>
          </div>
          <div className="mx-auto mt-16 grid max-w-3xl grid-cols-3 gap-4">
            {[
              ['5.1%', 'Blended APY'],
              ['$44M', 'Swept every night'],
              ['06:00', 'Funds back daily'],
            ].map(([v, l], i) => (
              <Reveal key={l} variant="scale-in" delay={i * 120} className="card p-5 transition hover:border-accent/40">
                <div className="text-[22px] font-bold tracking-[-0.01em] text-accent md:text-3xl">{v}</div>
                <div className="mt-1 text-xs text-muted md:text-sm">{l}</div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <LazySection id="how">
      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-[19px] font-bold tracking-[-0.01em]">How it works</h2>
            <p className="mt-3 text-muted">From idle cash to nightly interest in three steps.</p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <Reveal key={s.n} variant="slide-right" delay={i * 140} className="card relative p-6 transition hover:border-accent/40">
                <div className="text-sm font-extrabold text-accent">{s.n}</div>
                <h3 className="mt-2 text-[13px] font-semibold text-brandink">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{rb(s.desc)}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
      </LazySection>

      {/* Features */}
      <LazySection id="features">
      <section className="border-t border-border">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-[19px] font-bold tracking-[-0.01em]">Everything your treasury needs</h2>
            <p className="mt-3 text-muted">Premium cash management built on real engines, real integrations, real returns.</p>
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => (
              <Reveal key={f.title} variant="fade-up" delay={(i % 3) * 120} className="card p-6 transition hover:border-accent/40">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/10 text-accent"><f.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></div>
                <h3 className="mt-4 text-[13px] font-semibold text-brandink">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{rb(f.desc)}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
      </LazySection>

      {/* Portals */}
      <LazySection id="portals">
      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-[19px] font-bold tracking-[-0.01em]">One platform, three portals</h2>
            <p className="mt-3 text-muted">Purpose-built experiences for every stakeholder.</p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PORTALS.map((p, i) => (
              <Reveal key={p.title} variant="fade-up" delay={i * 140} className="card p-6 transition hover:border-accent/40">
                <div className="text-accent"><p.icon className="h-6 w-6" strokeWidth={2} aria-hidden="true" /></div>
                <h3 className="mt-3 text-[13px] font-semibold text-brandink">{p.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{rb(p.desc)}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
      </LazySection>

      {/* Integrations */}
      <LazySection id="integrations">
        <IntegrationsSection />
      </LazySection>

      {/* Pricing */}
      <LazySection id="pricing">
      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-[19px] font-bold tracking-[-0.01em]">We only earn when your cash does</h2>
            <p className="mt-3 text-muted">
              No subscriptions, no minimums, no fee on principal. We take a share of the interest each sweep
              earns — and nothing when your cash sits still or a sweep returns principal only.
            </p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PLANS.map((p, i) => {
              const live = planPricing(p.id);
              const bands = bandsFor(p.id);
              const keep = p.id === 'enterprise' ? null : keepRangeFor(p.id);
              // Enterprise hides the tier table unless the admin explicitly
              // configured bands for it — defaults would contradict "Custom".
              const showBands = p.id !== 'enterprise'
                || (Array.isArray(live?.shareTiers) && live.shareTiers.length > 0);
              return (
              <Reveal key={p.id} variant="scale-in" delay={i * 130} className={`card flex flex-col p-6 transition hover:border-accent/40 ${p.featured ? 'border-accent/50 ring-1 ring-accent/20' : ''}`}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-[13px] font-semibold text-brandink">{live?.name ?? p.name}</h3>
                  {p.featured && (
                    <span className="shrink-0 rounded-full bg-accent/10 px-3 py-1 text-[11px] font-bold text-accent">Most popular</span>
                  )}
                </div>
                <div className="mt-3 flex items-baseline gap-1.5">
                  {keep ? (
                    <>
                      <span className="text-[22px] font-bold tracking-[-0.01em] tabular-nums text-brandink">Keep {keep}</span>
                      <span className="text-sm text-muted">of interest earned</span>
                    </>
                  ) : (
                    <span className="text-[22px] font-bold tracking-[-0.01em] text-brandink">Custom share</span>
                  )}
                </div>
                <div className="mt-1 text-sm text-muted">{p.note}</div>
                {/* This plan's interest-share bands — admin-configured, locked at placement */}
                {showBands && (
                <div className="mt-4 space-y-1.5 rounded-[10px] border border-border bg-raised/60 px-3 py-2.5">
                  {bands.map((b, bi) => (
                    <div key={bi} className="flex items-center justify-between text-xs">
                      <span className="text-muted">Sweeps ≥ {fmtBand(b.minAmount)}</span>
                      <span className="font-bold tabular-nums text-accent">you keep {100 - b.sharePct}%</span>
                    </div>
                  ))}
                </div>
                )}
                <ul className="mt-5 flex-1 space-y-2.5 text-sm">
                  {p.features.map(f => (
                    <li key={f} className="flex items-start gap-2">
                      <span className="mt-0.5 shrink-0 text-accent"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span>
                      <span className="text-muted">{f}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-6 space-y-3">
                  <span className="inline-flex w-fit items-center rounded-full border border-border bg-raised/70 px-3 py-1 text-[11px] font-semibold text-muted">
                    {p.id === 'enterprise' ? rangeLabelFor(p.id, p.min) : `Sweeps ${rangeLabelFor(p.id, p.min)}`}
                  </span>
                  <Link to="/login" className={`w-full ${p.featured ? 'btn-primary' : 'btn-ghost'}`}>{p.cta}</Link>
                </div>
              </Reveal>
              );
            })}
          </div>
          <p className="mt-8 text-center text-xs text-muted">
            Our share applies only to interest actually credited at settlement — principal is never charged, and a
            sweep that earns no interest costs nothing. Each plan carries its own share bands (visible on every card
            above); the share is locked when a sweep is placed, so band changes never re-rate in-flight sweeps.
            Custom share floors available for Enterprise mandates.
          </p>
        </div>
      </section>
      </LazySection>

      {/* CTA */}
      <section className="border-t border-border">
        <div className="mx-auto max-w-4xl px-6 py-20 text-center">
          <h2 className="text-[19px] font-bold tracking-[-0.01em]">Your cash is idle right now.</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted">
            Start the first sweep tonight. No setup fees, cancel anytime, funds always back by morning.
          </p>
          <Link to="/login" className="btn-primary mt-8">Sign in and start sweeping <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>
        </div>
      </section>

      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
