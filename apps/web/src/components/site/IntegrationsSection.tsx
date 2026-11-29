import { ArrowLeftRight, Landmark, Settings, TrendingUp, type LucideIcon } from 'lucide-react';
import Reveal from '../Reveal';

type IntegrationGroup = {
  key: string;
  label: string;
  icon: LucideIcon;
  partners: string[];
  feature: {
    name: string;
    headline: string;
    desc: string;
    stat: string;
    statLabel: string;
  };
};

const GROUPS: IntegrationGroup[] = [
  {
    key: 'banking',
    label: 'Banking & Treasury',
    icon: Landmark,
    partners: ['Plaid', 'Salt Edge', 'Mono', 'Fiserv', 'FIS', 'Jack Henry', 'GS Bank', 'J.P. Morgan'],
    feature: {
      name: 'Plaid',
      headline: '15,000+ institutions, one connection',
      desc: 'Link business accounts with read-and-transfer permissions in minutes. Balances and transactions stream in nightly for sweep decisions.',
      stat: '15,000+',
      statLabel: 'connected banks',
    },
  },
  {
    key: 'tms',
    label: 'TMS',
    icon: ArrowLeftRight,
    partners: ['Kyriba', 'FIS Quantum', 'ION Treasury', 'Kyriba API', 'GTreasury', 'Corpay'],
    feature: {
      name: 'Kyriba',
      headline: 'Your treasury workstation, upgraded',
      desc: 'Push SweepPro positions, forecasts, and liquidity snapshots straight into your TMS so treasury sees one consolidated cash picture.',
      stat: '2-way',
      statLabel: 'data sync',
    },
  },
  {
    key: 'crm',
    label: 'CRM & Accounting',
    icon: Settings,
    partners: ['QuickBooks', 'Xero', 'Salesforce', 'HubSpot', 'Zoho', 'Sage', 'NetSuite'],
    feature: {
      name: 'QuickBooks',
      headline: 'Books that reconcile themselves',
      desc: 'Every sweep, interest payout, and fee posts back to your ledger automatically with clean audit-ready journal entries.',
      stat: '0',
      statLabel: 'manual reconciliations',
    },
  },
  {
    key: 'market',
    label: 'Market Data',
    icon: TrendingUp,
    partners: ['Bloomberg', 'Refinitiv', 'FactSet', 'S&P Global', 'Morningstar', 'ICE'],
    feature: {
      name: 'Bloomberg',
      headline: 'Rates that price your sweeps',
      desc: 'Live money-market and bond pricing feeds the allocation engine, so every sweep targets the best real yield available.',
      stat: 'Real-time',
      statLabel: 'rate feeds',
    },
  },
];

const MARQUEE_A = ['Plaid', 'Salt Edge', 'Mono', 'Kyriba', 'FIS Quantum', 'QuickBooks', 'Xero', 'Bloomberg'];
const MARQUEE_B = ['Salesforce', 'HubSpot', 'Zoho', 'Refinitiv', 'FactSet', 'Fiserv', 'GTreasury', 'NetSuite'];

function MarqueeRow({ items, reverse = false }: { items: string[]; reverse?: boolean }) {
  const doubled = [...items, ...items];
  return (
    <div className="marquee-mask marquee-paused overflow-hidden">
      <div className={`flex w-max gap-4 pr-4 ${reverse ? 'animate-marquee-reverse' : 'animate-marquee-slow'}`}>
        {doubled.map((name, i) => (
          <div
            key={`${name}-${i}`}
            className="glass-panel flex shrink-0 items-center gap-2.5 px-5 py-3 transition-transform duration-300 hover:-translate-y-1"
          >
            <span className="h-2 w-2 rounded-full bg-accent/60" aria-hidden="true" />
            <span className="font-heading text-sm font-bold tracking-wide text-muted">{name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function IntegrationsSection() {
  return (
    <section className="relative overflow-hidden border-t border-border">
      {/* floating accent blobs */}
      <div className="pointer-events-none absolute -left-32 top-10 h-72 w-72 animate-float-slow rounded-full bg-accent/10 blur-3xl" />
      <div className="pointer-events-none absolute -right-32 bottom-10 h-72 w-72 animate-float rounded-full bg-accent2/10 blur-3xl" />

      <div className="relative mx-auto max-w-6xl px-6 py-20">
        <Reveal className="mx-auto max-w-2xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">
            <span className="neon-dot h-1.5 w-1.5 animate-pulse-glow" aria-hidden="true" />
            12+ systems · 40+ banks · live data
          </div>
          <h2 className="h2-section mt-4 font-extrabold font-heading">Plugs into the stack you already run</h2>
          <p className="mt-3 text-muted">
            SweepPro speaks native TMS, banking, accounting, and market-data — so sweeps fire on real
            positions and every result lands back in your systems of record.
          </p>
        </Reveal>

        {/* Marquee rows */}
        <Reveal variant="fade-up" delay={100} className="mt-12 space-y-4">
          <MarqueeRow items={MARQUEE_A} />
          <MarqueeRow items={MARQUEE_B} reverse />
        </Reveal>

        {/* Category cards with featured integration */}
        <div className="mt-12 grid gap-5 md:grid-cols-2">
          {GROUPS.map((g, i) => (
            <Reveal key={g.key} variant="scale-in" delay={i * 120} className="card group relative overflow-hidden p-6 transition hover:border-accent/40">
              <div className="pointer-events-none absolute inset-0 shimmer-bg opacity-0 transition-opacity duration-500 group-hover:opacity-100" />
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent"><g.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></span>
                  <h3 className="font-bold">{g.label}</h3>
                </div>
                <span className="badge bg-raised text-muted">{g.partners.length}+ partners</span>
              </div>

              <div className="mt-5 rounded-xl border border-border bg-bg/50 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-accent">Featured · {g.feature.name}</div>
                <div className="mt-1 font-heading font-bold">{g.feature.headline}</div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{g.feature.desc}</p>
                <div className="mt-4">
                  <div className="font-heading text-2xl font-extrabold text-accent">{g.feature.stat}</div>
                  <div className="text-xs text-muted">{g.feature.statLabel}</div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {g.partners.slice(0, 5).map(p => (
                  <span key={p} className="rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition hover:border-accent/50 hover:text-text">{p}</span>
                ))}
                {g.partners.length > 5 && <span className="rounded-full px-2 py-1 text-xs text-muted">+{g.partners.length - 5} more</span>}
              </div>
            </Reveal>
          ))}
        </div>

        <Reveal delay={200} className="mt-8 text-center">
          <p className="text-sm text-muted">
            Don&apos;t see your system? Enterprise plans include custom connectors and a documented API with webhooks.
          </p>
        </Reveal>
      </div>
    </section>
  );
}
