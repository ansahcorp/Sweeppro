import { ArrowLeftRight, ArrowRight, Check, CircleDot, Landmark, Link2, Settings, Shapes, Sparkles, Square, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import SiteHeader from '../components/site/SiteHeader';
import CookieConsent from '../components/site/CookieConsent';
import LazySection from '../components/site/LazySection';
import { useDocumentMeta, useHashScroll } from '../hooks/useDocumentMeta';
import SiteFooter from '../components/site/SiteFooter';
import IntegrationsSection from '../components/site/IntegrationsSection';
import Reveal from '../components/Reveal';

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
    name: 'Core', fee: '0.15%', feeNote: 'per swept transaction',
    features: ['Unlimited sweep rules', 'Overnight money-market portfolios', 'Bank links via Plaid, Salt Edge & Mono', 'Real-time monitoring', 'Email support'],
    cta: 'Start free', min: 'No minimums',
  },
  {
    name: 'Professional', fee: '0.10%', feeNote: 'per swept transaction',
    features: ['Everything in Core', 'Multi-portfolio allocation (bonds & credit)', 'Predictive forecasting engine', 'Threshold optimizer & anomaly detection', 'Wallet operations (send, convert, escrow)', 'Priority support'],
    cta: 'Most popular', min: 'Recommended for treasuries',
    featured: true,
  },
  {
    name: 'Enterprise', fee: '0.06%', feeNote: 'per swept transaction',
    features: ['Everything in Professional', 'Custom portfolio mandates', 'Dedicated liquidity manager', 'API access & webhooks', 'SLA guarantee & white-glove onboarding'],
    cta: 'Talk to sales', min: 'Volume discounts available',
  },
];

export default function Landing() {
  useHashScroll();
  useDocumentMeta('SweepPro — Engine-Powered Overnight Liquidity Management', 'Turn idle corporate cash into earning assets automatically. Overnight sweeps into high-yield portfolios, AI forecasting engines, and bank-grade compliance. Fees from 0.06% per sweep.', '/');
  return (
    <div className="min-h-screen">
      <SiteHeader />

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute -right-40 -top-40 h-[28rem] w-[28rem] animate-float rounded-full bg-accent/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-40 -left-40 h-[28rem] w-[28rem] animate-float-slow rounded-full bg-accent2/10 blur-3xl" />
        <div className="mx-auto max-w-6xl px-6 py-24 text-center md:py-32">
          <div className="mx-auto mb-6 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" /> Engine-powered liquidity management
          </div>
          <h1 className="h1-hero mx-auto max-w-3xl font-extrabold font-heading">
            Turn idle cash into <span className="text-accent">earning assets</span> — automatically.
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-muted">
            SweepPro moves excess funds from your business accounts into high-yield investment
            portfolios overnight and returns them with interest by morning. Full liquidity. Full control.
          </p>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
            <Link to="/login" className="btn-primary inline-flex items-center gap-1.5 px-8 py-3.5 text-base">Start earning <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>
            <a href="#how" className="btn-ghost px-8 py-3.5 text-base">See how it works</a>
          </div>
          <div className="mx-auto mt-16 grid max-w-3xl grid-cols-3 gap-4">
            {[
              ['5.1%', 'Blended APY'],
              ['$44M', 'Swept every night'],
              ['06:00', 'Funds back daily'],
            ].map(([v, l], i) => (
              <Reveal key={l} variant="scale-in" delay={i * 120} className="card p-5 transition hover:-translate-y-1 hover:border-accent/40">
                <div className="text-2xl font-extrabold text-accent md:text-3xl">{v}</div>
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
            <h2 className="text-3xl font-extrabold tracking-tight">How it works</h2>
            <p className="mt-3 text-muted">From idle cash to nightly interest in three steps.</p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <Reveal key={s.n} variant="slide-right" delay={i * 140} className="card relative p-6 transition hover:border-accent/40">
                <div className="text-sm font-extrabold text-accent">{s.n}</div>
                <h3 className="mt-2 text-lg font-bold">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{s.desc}</p>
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
            <h2 className="text-3xl font-extrabold tracking-tight">Everything your treasury needs</h2>
            <p className="mt-3 text-muted">Premium cash management built on real engines, real integrations, real returns.</p>
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => (
              <Reveal key={f.title} variant="fade-up" delay={(i % 3) * 120} className="card group p-6 transition hover:-translate-y-1 hover:border-accent/40">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/10 text-accent"><f.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></div>
                <h3 className="mt-4 font-bold">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{f.desc}</p>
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
            <h2 className="text-3xl font-extrabold tracking-tight">One platform, three portals</h2>
            <p className="mt-3 text-muted">Purpose-built experiences for every stakeholder.</p>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PORTALS.map((p, i) => (
              <Reveal key={p.title} variant="fade-up" delay={i * 140} className="card p-6 transition hover:border-accent/40">
                <div className="text-accent"><p.icon className="h-6 w-6" strokeWidth={2} aria-hidden="true" /></div>
                <h3 className="mt-3 font-bold">{p.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{p.desc}</p>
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
            <h2 className="text-3xl font-extrabold tracking-tight">Simple, transparent transaction fees</h2>
            <p className="mt-3 text-muted">
              No subscriptions, no minimums. You pay a small percentage of each swept transaction —
              and nothing when your cash sits still. Nightly interest typically exceeds our fee many times over.
            </p>
            <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">
              Example: sweeping $1,000,000 on Professional costs $1,000 — average nightly interest ≈ $142, ≈ $51,700/yr
            </div>
          </div>
          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PLANS.map((p, i) => (
              <Reveal key={p.name} variant="scale-in" delay={i * 130} className={`card p-6 transition hover:-translate-y-1 ${p.featured ? 'border-accent/50 ring-1 ring-accent/20' : ''}`}>
                {p.featured && (
                  <div className="mb-3 inline-flex rounded-full bg-accent/10 px-3 py-1 text-xs font-bold text-accent">Most popular</div>
                )}
                <h3 className="font-bold">{p.name}</h3>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-4xl font-extrabold text-accent">{p.fee}</span>
                </div>
                <div className="text-sm text-muted">{p.feeNote}</div>
                <div className="mt-1 text-xs text-muted">{p.min}</div>
                <ul className="mt-5 space-y-2.5 text-sm">
                  {p.features.map(f => (
                    <li key={f} className="flex items-start gap-2">
                      <span className="mt-0.5 shrink-0 text-accent"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span>
                      <span className="text-muted">{f}</span>
                    </li>
                  ))}
                </ul>
                <Link to="/login" className={`mt-6 w-full ${p.featured ? 'btn-primary' : 'btn-ghost'}`}>{p.cta}</Link>
              </Reveal>
            ))}
          </div>
          <p className="mt-8 text-center text-xs text-muted">
            Fees are charged only on executed sweep transactions. Returns, interest payouts, wallet transfers, and
            bank connections are always free. Volume-based custom rates available above $50M monthly sweep volume.
          </p>
        </div>
      </section>
      </LazySection>

      {/* CTA */}
      <section className="border-t border-border">
        <div className="mx-auto max-w-4xl px-6 py-20 text-center">
          <h2 className="text-3xl font-extrabold tracking-tight">Your cash is idle right now.</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted">
            Start the first sweep tonight. No setup fees, cancel anytime, funds always back by morning.
          </p>
          <Link to="/login" className="btn-primary mt-8 inline-flex items-center gap-1.5 px-8 py-3.5 text-base">Sign in and start sweeping <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>
        </div>
      </section>

      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
