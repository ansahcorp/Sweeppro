import { Link } from 'react-router-dom';
import { ArrowLeftRight, CircleDot, Landmark, Link2, Menu, MessageSquare, Shapes, Sparkles, Check, ArrowRight, type LucideIcon } from 'lucide-react';
import SiteHeader from '../components/site/SiteHeader';
import SiteFooter from '../components/site/SiteFooter';
import CookieConsent from '../components/site/CookieConsent';
import { useDocumentMeta, useHashScroll } from '../hooks/useDocumentMeta';

const SECTIONS: { id: string; icon: LucideIcon; title: string; desc: string; points: string[] }[] = [
  {
    id: 'sweeps', icon: ArrowLeftRight, title: 'Automated Sweep Rules',
    desc: 'Define thresholds, triggers (threshold / time / hybrid), multi-portfolio percentage allocation, schedules, buffers, and risk preferences — with a review-before-activate flow. The engine executes nightly and returns funds by 06:00.',
    points: ['Threshold, time, and hybrid triggers', 'Multi-portfolio allocation (must total 100%)', 'Weekdays-only scheduling and risk tolerance', 'Min balance, max per sweep, and reserve buffers'],
  },
  {
    id: 'ai', icon: Sparkles, title: 'Predictive & Forecasting Engines',
    desc: 'Real statistical models computed from your transaction history — not marketing AI. Holt linear-trend exponential smoothing with backtested error, 95% confidence bands, weekday seasonality profiling, grid-search threshold optimization, and z-score anomaly detection.',
    points: ['Holt EWMA forecaster (α=0.35, β=0.12) with backtested MAE', '95% Gaussian confidence bands scaling with horizon', 'Grid-search optimizer replaying your entire sweep history', 'Z-score anomaly alerts at 2σ/3σ thresholds'],
  },
  {
    id: 'portfolios', icon: Shapes, title: 'Multi-Portfolio Investment',
    desc: 'Diversify across money market, sovereign bonds, short-duration credit, and overnight treasury portfolios — each with target APY, tiered rates, concentration limits, soft-close thresholds, and full risk metrics (Sharpe, Sortino, VaR, drawdown).',
    points: ['Four managed portfolio types with live utilization', 'Volume-tiered interest rates and dynamic pricing', 'Concentration limits and per-client caps', 'Benchmark comparison (ICE BofA, Bloomberg indices)'],
  },
  {
    id: 'monitoring', icon: CircleDot, title: 'Real-Time Monitoring',
    desc: 'Every sweep tracked through six processing stages with a live status board (pending / in-progress / completed / failed), ETA estimates, fund-flow visualization from accounts to portfolios, retry and cancel actions, and a 5-second refresh.',
    points: ['Six-stage execution pipeline with progress bars', 'Sankey-style fund movement flows', 'Retry failed and cancel in-flight sweeps', 'Full transaction timeline with search'],
  },
  {
    id: 'integrations', icon: Landmark, title: 'Bank & Enterprise Integrations',
    desc: 'Link accounts via Plaid (US), Salt Edge (Europe/UK), and Mono (Africa) — with graceful simulated mode until API keys are configured. Connect QuickBooks, Xero, Fidelity, Schwab, Bloomberg, and Slack; build on the API with keys and webhooks.',
    points: ['Three bank aggregators, live or simulated per provider', 'Account health monitoring and reconnection', 'Accounting, investment, market data & tax platforms', 'API keys with scoped permissions and webhooks'],
  },
  {
    id: 'compliance', icon: Link2, title: 'Compliance & Audit',
    desc: 'An append-only, hash-chained audit ledger where every entry hashes the previous — tampering is detectable. Category-filtered trail, change diffs, compliance reports (SOC 2, PCI DSS, GDPR), violation tracking, and policy management.',
    points: ['Hash-chained immutable activity ledger', 'Executive, compliance, counterparty & tax reports', 'Framework dashboards with audit schedules', 'Violation tracking with resolution workflow'],
  },
  {
    id: 'chat', icon: MessageSquare, title: 'Encrypted Team Collaboration',
    desc: 'Messages are stored encrypted with AES-256-GCM (per-message IV + auth tag) and decrypted only for thread participants. Emoji reactions, file attachments with size and type enforcement, and live polling.',
    points: ['AES-256-GCM encryption at rest', 'Emoji picker and reactions', 'File attachments (sanitized, size-capped)', 'ALIC — Gemini-powered liquidity concierge'],
  },
  {
    id: 'teams', icon: Menu, title: 'Teams, Roles & Notifications',
    desc: 'Invite teammates by email and assign granular roles (treasurer, analyst, viewer). Real-time notification center across every portal with kind-based filtering and mark-as-read.',
    points: ['Email invitations with role assignment', 'System notification bell with unread counts', 'Per-user profiles with theme preferences', 'Dark and light themes platform-wide'],
  },
];

const PORTAL_SUMMARIES = [
  { id: 'user-portal', title: 'User Portal', desc: '11 modules: dashboard, sweep configuration, real-time monitor, portfolio analysis, AI analytics, executive reports, bank connections, integrations, audit trail, billing, and account settings — plus messages and teams.', who: 'Corporate treasurers, CFOs, HNW individuals' },
  { id: 'manager-portal', title: 'Liquidity Manager Portal', desc: 'Manager dashboard with AUM analytics, portfolio management (full spec: codes, fees, benchmarks, custodians), interest rate configuration with tiers, liquidity pools with rebalancing, vesting with maturity calendar, risk management with stress testing, and client management with communication logs.', who: 'Investment & liquidity managers' },
  { id: 'admin-portal', title: 'Admin Portal', desc: 'System dashboard with health and revenue metrics, system configuration (feature flags, processing rules, limits, maintenance mode), ten-section global settings (branding, localization, SMTP/SMS, security policy, API, pricing), user management with bulk import and recovery, roles & permission matrix, compliance monitoring, and system health.', who: 'Platform administrators' },
];

export default function Features() {
  useHashScroll();
  useDocumentMeta('Features — SweepPro Liquidity Platform', 'Automated sweep rules, Holt EWMA forecasting engines, multi-portfolio investing, encrypted team chat, hash-chained audit trails, and three complete portals.', '/features');
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <section className="border-b border-border">
        <div className="mx-auto max-w-6xl px-6 py-20 text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">Platform capabilities</div>
          <h1 className="mx-auto max-w-3xl text-4xl font-extrabold tracking-tight md:text-5xl">Everything your treasury needs, <span className="text-accent">actually built</span></h1>
          <p className="mx-auto mt-4 max-w-2xl text-muted">Every feature below is a real, working implementation — real engines, real encryption, real audit chains.</p>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="space-y-16">
          {SECTIONS.map((s, i) => (
            <div key={s.id} id={s.id} className={`grid items-start gap-8 lg:grid-cols-2 ${i % 2 ? 'lg:[direction:rtl]' : ''}`}>
              <div className="lg:[direction:ltr]">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent"><s.icon className="h-6 w-6" strokeWidth={2} aria-hidden="true" /></div>
                <h2 className="mt-4 text-2xl font-extrabold tracking-tight">{s.title}</h2>
                <p className="mt-3 leading-relaxed text-muted">{s.desc}</p>
              </div>
              <ul className="space-y-3 lg:[direction:ltr]">
                {s.points.map(p => (
                  <li key={p} className="flex items-start gap-3 rounded-xl border border-border bg-surface p-4 text-sm">
                    <span className="mt-0.5 shrink-0 text-accent"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span><span>{p}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <h2 className="text-center text-3xl font-extrabold tracking-tight">Three complete portals</h2>
          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {PORTAL_SUMMARIES.map(p => (
              <div key={p.id} id={p.id} className="card p-6">
                <h3 className="text-lg font-bold">{p.title}</h3>
                <div className="mt-1 text-xs font-semibold uppercase tracking-wide text-accent">{p.who}</div>
                <p className="mt-3 text-sm leading-relaxed text-muted">{p.desc}</p>
              </div>
            ))}
          </div>
          <div className="mt-12 text-center">
            <Link to="/login" className="btn-primary inline-flex items-center gap-1.5 px-8 py-3.5">Explore the platform <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></Link>
          </div>
        </div>
      </section>
      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
