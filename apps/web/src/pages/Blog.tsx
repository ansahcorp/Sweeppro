import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import SiteHeader from '../components/site/SiteHeader';
import SiteFooter from '../components/site/SiteFooter';
import CookieConsent from '../components/site/CookieConsent';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { useBranding } from '../branding';

interface Post {
  id: string;
  title: string;
  excerpt: string;
  category: string;
  author: string;
  date: string;
  readMinutes: number;
  featured?: boolean;
  body: string[];
}

const POSTS: Post[] = [
  {
    id: 'overnight-economics',
    title: 'The economics of overnight sweeps: how 5% APY beats idle cash',
    excerpt: 'A million dollars of idle operating cash forfeits roughly $137 every single night. We break down the math of compound overnight yield versus the false comfort of the checking account.',
    category: 'Liquidity Strategy', author: 'Priya Nair', date: '2026-08-14', readMinutes: 7, featured: true,
    body: [
      'Most corporate cash earns nothing by design. Treasury policy holds a buffer in checking for operational safety — but balances routinely exceed the buffer by hundreds of thousands, and every excess dollar sits at 0.01% APY.',
      'An overnight sweep changes the denominator. Funds leave after close, earn a money-market rate — currently 4.7–6.8% across our portfolios — and return with interest by 06:00. Liquidity is untouched: the cash is available every morning, indistinguishable from an idle balance except that it earned while you slept.',
      'The compounding is quietly enormous. $1M swept nightly at 5.1% yields about $51,700 annually — for zero operational effort once a rule is configured. Layer the threshold optimizer on top and most treasuries add another 1–2% annualized on the same balances.',
      'The objection we hear most is risk. But overnight money-market portfolios hold T-bills, repo, and A-rated commercial paper with T+1 liquidity — the same instruments your bank sweeps into for its own benefit. Your bank has been doing this with your money for decades. The only novelty is that you keep the interest.',
    ],
  },
  {
    id: 'ai-forecasts-explained',
    title: 'How our forecasting engine actually works (no, it is not a chatbot)',
    excerpt: 'Holt exponential smoothing, backtested MAE, and confidence bands that widen honestly with horizon. A transparent tour of the statistics behind our predictions.',
    category: 'Engineering', author: 'Grace Chen', date: '2026-08-02', readMinutes: 9,
    body: [
      'Every fintech claims AI. Most ship a language model with a chart. Our forecasting engine is deliberately boring: Holt\'s linear-trend exponential smoothing, fitted on your actual daily sweep history.',
      'The model maintains a smoothed level and trend, updated per observation with α=0.35 and β=0.12. We report its honest mean absolute error via a rolling backtest — you can see exactly how wrong it was last month before trusting it next month.',
      'Forecasts ship with 95% Gaussian confidence bands derived from residual standard deviation scaled by √horizon. The further out you look, the wider the band gets — because pretending otherwise would be lying to your CFO.',
      'The threshold optimizer is a grid search: replay your entire history under every candidate threshold from $50K to $2M and pick the one that would have earned the most interest. It is exhaustive, explainable, and auditable — three words that never described a neural net.',
    ],
  },
  {
    id: 'hash-chained-audit',
    title: 'Why your audit trail should be hash-chained',
    excerpt: 'A tamper-evident ledger costs almost nothing to build and transforms your compliance posture. The mechanics of append-only hash chains, explained for treasurers.',
    category: 'Compliance', author: 'Amara Okafor', date: '2026-07-21', readMinutes: 6,
    body: [
      'A traditional audit log is a table. Tables can be edited. The question every auditor eventually asks is not "what does the log say" but "why should I believe the log".',
      'A hash chain answers that. Every entry includes the cryptographic hash of the previous entry. Modify anything — an amount, a timestamp, a single character — and every subsequent hash stops matching. Tampering becomes not just difficult but loudly, mathematically visible.',
      'We chain every action on the platform: sweeps, rule changes, permission grants, rate updates, chat-decrypt events. The result satisfies SOC 2 and ISO 27001 evidence requirements while doubling as a debugging tool when something looks wrong.',
    ],
  },
  {
    id: 'rate-tiers',
    title: 'Tiered rates and dynamic pricing: aligning yield with size',
    excerpt: 'Why larger allocations should earn more, how soft-close thresholds protect existing investors, and the mechanics of utilization-linked rate adjustments.',
    category: 'Liquidity Strategy', author: 'Priya Nair', date: '2026-07-08', readMinutes: 5,
    body: [
      'Flat rates are a stale instrument. A $10M allocation and a $100K allocation impose very different liquidity demands on a portfolio — and should be priced accordingly.',
      'Volume tiers (our example: base rate at any size, +4bps above $250K, +8bps above $1M) reward concentration without fragmenting operations. Soft-close thresholds then protect existing investors: once a pool passes 85–95% utilization, new money is restricted until capacity rises.',
      'Dynamic pricing goes one step further, letting managers adjust base rates with utilization and market conditions — with every change recorded in the rate history and reflected instantly in client-side projections.',
    ],
  },
  {
    id: 'encrypted-chat',
    title: 'We encrypted our team chat with AES-256-GCM. Here is why it matters for treasury.',
    excerpt: 'Treasury conversations move markets inside your own company. Notes on buffers, thresholds, and counterparties deserve ciphertext at rest — not a vendor\'s good intentions.',
    category: 'Security', author: 'Grace Chen', date: '2026-06-25', readMinutes: 6,
    body: [
      'Treasury chat is sensitive by construction: thresholds reveal liquidity strategy, attachments carry board-level forecasts. Most SaaS chat stores all of it in plaintext rows.',
      'We encrypt every message at rest with AES-256-GCM — a per-message random IV and an authentication tag that makes tampering detectable. Decryption happens only for verified thread participants on read.',
      'Attachments get the same discipline: filename sanitization, executable types rejected, hard size caps. Security is not a feature you add; it is a property of every decision.',
    ],
  },
  {
    id: 'weekend-cash',
    title: 'The weekend cash problem (and why Fridays are expensive)',
    excerpt: 'Weekend-disabled sweep settings leave Friday deposits idle for 66 hours. A look at catch-up rules, Monday concentration, and the economics of weekend sweeps.',
    category: 'Liquidity Strategy', author: 'Daniel Reyes', date: '2026-06-10', readMinutes: 4,
    body: [
      'A Friday afternoon deposit faces a long weekend of 0% yield: 66 hours before markets reopen. Annualized across a year of Fridays, idle weekend cash can cost a mid-size treasury five figures.',
      'Catch-up rules — sweeping accumulated excess Monday at open — recover most of it, but concentrate Monday execution. The alternative is weekend-capable overnight treasury portfolios, which our platform exposes as a feature flag for exactly this reason.',
    ],
  },
];

const CATEGORIES = ['All', ...new Set(POSTS.map(p => p.category))];

export default function Blog() {
  const brandName = useBranding().platformName;
  useDocumentMeta('The Treasury Brief — SweepPro Blog', 'Liquidity strategy, forecasting engine deep-dives, and compliance thinking from the {brandName} team.', '/blog');
  const [category, setCategory] = useState('All');
  const [openPost, setOpenPost] = useState<Post | null>(null);
  const filtered = POSTS.filter(p => category === 'All' || p.category === category);
  const featured = POSTS.find(p => p.featured)!;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <section className="border-b border-border">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">The Treasury Brief</div>
          <h1 className="h1-hero font-extrabold">Blog</h1>
          <p className="mt-3 max-w-2xl text-muted">Liquidity strategy, engineering deep-dives, and compliance thinking from the {brandName} team.</p>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-6 py-12">
        {/* Featured post */}
        <button onClick={() => setOpenPost(featured)} className="card mb-10 w-full p-8 text-left transition hover:border-accent/40">
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
            <span className="rounded-full bg-accent/10 px-3 py-1 text-accent">Featured</span>
            <span className="text-muted">{featured.category}</span>
            <span className="text-muted">· {featured.readMinutes} min read</span>
          </div>
          <h2 className="mt-3 text-[22px] font-bold tracking-[-0.01em] tracking-tight md:text-3xl">{featured.title}</h2>
          <p className="mt-3 max-w-3xl leading-relaxed text-muted">{featured.excerpt}</p>
          <div className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-accent">Read article <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></div>
        </button>

        {/* Category filter */}
        <div className="mb-8 flex flex-wrap gap-2">
          {CATEGORIES.map(c => (
            <button key={c} onClick={() => setCategory(c)}
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${category === c ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:border-accent/40'}`}>
              {c}
            </button>
          ))}
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map(p => (
            <button key={p.id} onClick={() => setOpenPost(p)} className="card flex flex-col p-6 text-left transition hover:border-accent/40">
              <div className="flex items-center gap-2 text-xs">
                <span className="rounded-full bg-raised px-2.5 py-0.5 font-semibold text-muted">{p.category}</span>
                <span className="text-muted">{new Date(p.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
              </div>
              <h3 className="mt-3 font-bold leading-snug">{p.title}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">{p.excerpt.slice(0, 120)}…</p>
              <div className="mt-4 flex items-center justify-between text-xs text-muted">
                <span>{p.author} · {p.readMinutes} min</span>
                <span className="inline-flex items-center gap-1 font-semibold text-accent">Read <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /></span>
              </div>
            </button>
          ))}
        </div>
      </main>

      {/* Article modal */}
      {openPost && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 p-4 backdrop-blur-sm" onClick={() => setOpenPost(null)}>
          <article className="mx-auto my-8 max-w-2xl rounded-2xl border border-border bg-surface p-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 text-xs font-semibold text-muted">
              <span className="rounded-full bg-accent/10 px-3 py-1 text-accent">{openPost.category}</span>
              {new Date(openPost.date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {openPost.readMinutes} min read
            </div>
            <h2 className="mt-4 text-[19px] font-bold tracking-[-0.01em] leading-tight tracking-tight">{openPost.title}</h2>
            <div className="mt-2 text-sm text-muted">By {openPost.author}</div>
            <div className="mt-6 space-y-5">
              {openPost.body.map((para, i) => (
                <p key={i} className="leading-relaxed text-muted">{para}</p>
              ))}
            </div>
            <div className="mt-8 flex justify-end">
              <button className="btn-primary" onClick={() => setOpenPost(null)}>Close</button>
            </div>
          </article>
        </div>
      )}
      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
