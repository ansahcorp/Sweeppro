import { useState } from 'react';
import { Link } from 'react-router-dom';
import SiteHeader from '../components/site/SiteHeader';
import SiteFooter from '../components/site/SiteFooter';
import CookieConsent from '../components/site/CookieConsent';
import { AccordionItem } from '../components/Accordion';
import { useDocumentMeta, useHashScroll } from '../hooks/useDocumentMeta';
import { Mail, MessageCircle, Phone } from 'lucide-react';

interface Article { id: string; title: string; category: string; body: string[] }

const ARTICLES: Article[] = [
  {
    id: 'start', title: 'Getting started: your first overnight sweep', category: 'Getting Started',
    body: [
      '1. Link a bank account — Bank Connections → Add new account, choose Plaid (US), Salt Edge (Europe/UK), or Mono (Africa), and pick the account. New links start unverified; click "Verify account" to enable transfers.',
      '2. Create a sweep rule — Sweep Configuration → Create new rule. Set your trigger (sweep when balance exceeds a threshold), a minimum balance and reserve buffer for safety, and allocate percentages across portfolios (they must total 100%).',
      '3. Review and activate. Your first sweep runs at the scheduled time (typically 18:00 local) and funds return with interest by 06:00.',
      'Watch the Real-Time Monitor to see each sweep move through its six processing stages.',
    ],
  },
  {
    id: 'thresholds', title: 'Choosing the right threshold and buffer', category: 'Sweeps',
    body: [
      'A practical starting threshold is one week of operating expenses; keep the reserve buffer at roughly half that.',
      'The AI Insights → Optimization tab runs a grid search over your actual history and recommends the threshold that would have maximized interest. Apply the suggestion with one click.',
      'If balances routinely exceed the threshold by more than 20%, raise it; if sweeps frequently max out their per-transaction cap, lower it or add a second rule.',
    ],
  },
  {
    id: 'billing', title: 'How share-of-interest pricing works', category: 'Billing',
    body: [
      'SweepPro earns a share of the interest each sweep generates: 50% on $100k–$999k sweeps, 40% on $1M–$10M sweeps, and 30% on $10M+ sweeps. The share is locked when the sweep is placed.',
      'The share applies only to interest actually credited at settlement — principal is never charged, and a sweep that earns no interest costs nothing. Wallet transfers, bank connections, and chat are always free.',
      'Every settled sweep is itemized in Billing → Interest statement with the amount, interest earned, our share, and what you kept. Plans change feature access only — pricing is identical across plans.',
    ],
  },
  {
    id: 'chat', title: 'Encrypted chat, emojis, and file attachments', category: 'Collaboration',
    body: [
      'Messages are stored encrypted with AES-256-GCM and decrypted only for conversation participants.',
      'Start a conversation with any platform user by email (Messages → New conversation). Use the emoji button for the picker, or the paperclip to attach up to three files (200KB each; executables are rejected).',
      'React to any message with the 🙂+ button beside it.',
    ],
  },
  {
    id: 'team', title: 'Inviting teammates and assigning roles', category: 'Collaboration',
    body: [
      'Team → Invite member. Enter a name, work email, and a role: Treasurer (sweeps and rules), Analyst (analytics and reports), or Viewer (read-only).',
      'Invitations show as "invited" until accepted. Roles can be changed or revoked at any time; the owner role cannot be altered.',
    ],
  },
  {
    id: 'api', title: 'API keys and webhooks', category: 'Integrations',
    body: [
      'Integrations → API Access → Generate API key. Scope it to read-only or execution permissions; the key is shown once, so copy it immediately.',
      'Webhooks deliver events (sweep.completed, sweep.failed, interest.received, rule.triggered) to any HTTPS endpoint you control.',
      'Each user may hold up to 5 API keys (configurable by administrators in Global Settings → API).',
    ],
  },
  {
    id: 'providers', title: 'Plaid, Salt Edge, and Mono: live vs simulated', category: 'Bank Connections',
    body: [
      'Until server-side API keys are configured, providers run in simulated mode: the linking flow, balances, and accounts are realistic mocks.',
      'Administrators add PLAID_CLIENT_ID/SECRET, SALTEDGE_APP_ID/SECRET, or MONO_SECRET_KEY to the API environment; the provider switches to live mode with no code changes.',
      'Admin → Integrations shows the live/simulated status of every provider at any time.',
    ],
  },
  {
    id: 'reports', title: 'Generating executive and tax reports', category: 'Reports',
    body: [
      'Executive Reports offers five templates: Daily Sweep Summary, Monthly Performance, Tax Documents (interest income statement), Compliance & Audit, and Counterparty Exposure — plus a custom date range.',
      'Reports compute server-side from your actual transactions and can be downloaded or scheduled for automated email delivery.',
    ],
  },
  {
    id: '2fa', title: 'Securing your account: 2FA, sessions, and password policy', category: 'Security',
    body: [
      'Account Settings → Security lets you enable 2FA, change your password, and review active sessions with one-click revoke.',
      'Administrators enforce password complexity, session timeout, failed-login lockout, and IP allowlists platform-wide in Global Settings → Security Policy.',
      'Every security-relevant action lands in the hash-chained audit trail.',
    ],
  },
];

const FAQS: { q: string; a: string }[] = [
  { q: 'When do swept funds come back?', a: 'Overnight sweeps return by 06:00 the next morning with interest credited. Longer-liquidity portfolios (bonds, 3-day credit) return on their stated schedule.' },
  { q: 'What happens if a sweep fails?', a: 'The Real-Time Monitor marks it failed with the stage that errored; you get a red alert and notification, and can retry with one click. Funds never leave the source account unless bank authorization succeeds.' },
  { q: 'Is my data auditable?', a: 'Yes — every action is written to an append-only hash-chained ledger, exportable for SOC 2 / PCI DSS / GDPR evidence.' },
  { q: 'Can I use my own bank?', a: 'If it is supported by Plaid, Salt Edge, or Mono (15,000+ institutions), you can link it in about two minutes.' },
  { q: 'How do I cancel or change my fee plan?', a: 'Billing → Change plan. The new rate applies to all subsequent sweeps immediately; there are no subscriptions or minimums.' },
  { q: 'Who can see my chat messages?', a: 'Only conversation participants. Messages are encrypted at rest with AES-256-GCM; decryption is performed server-side solely for verified participants.' },
];

const CATEGORIES = ['All', ...new Set(ARTICLES.map(a => a.category))];

export default function Help() {
  useHashScroll();
  useDocumentMeta('Help Center & Knowledge Base — SweepPro', 'Searchable knowledge base, FAQs, and support contacts for SweepPro: sweep configuration, billing, bank connections, API access, and security.', '/help');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [openArticle, setOpenArticle] = useState<string | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const filtered = ARTICLES.filter(a =>
    (category === 'All' || a.category === category) &&
    (!query || a.title.toLowerCase().includes(query.toLowerCase()) || a.body.join(' ').toLowerCase().includes(query.toLowerCase())));

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <section className="border-b border-border">
        <div className="mx-auto max-w-6xl px-6 py-16 text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">Help Center</div>
          <h1 className="h1-hero font-extrabold">How can we help?</h1>
          <input
            className="mx-auto mt-6 block w-full max-w-xl rounded-2xl border border-border bg-surface px-5 py-3.5 text-sm outline-none transition placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
            placeholder="Search the knowledge base…" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-6 py-12">
        {/* Knowledge base */}
        <section id="kb" className="mb-14">
          <h2 className="mb-4 text-xl font-bold tracking-tight">Knowledge Base</h2>
          <div className="mb-6 flex flex-wrap gap-2">
            {CATEGORIES.map(c => (
              <button key={c} onClick={() => setCategory(c)}
                className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${category === c ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:border-accent/40'}`}>
                {c}
              </button>
            ))}
          </div>
          <div className="space-y-3">
            {filtered.map(a => (
              <div key={a.id} className="card overflow-hidden">
                <AccordionItem
                  open={openArticle === a.id}
                  onToggle={() => setOpenArticle(openArticle === a.id ? null : a.id)}
                  label={
                    <span className="block">
                      <span className="block text-xs font-semibold text-accent">{a.category}</span>
                      <span className="mt-1 block font-bold leading-snug">{a.title}</span>
                      <span className="mt-1 block line-clamp-2 text-sm text-muted">{a.body[0]}</span>
                    </span>
                  }
                  triggerClassName="px-5 py-4"
                  contentClassName="border-t border-border px-5 py-4">
                  <div className="space-y-3">
                    {a.body.map((para, i) => (
                      <p key={i} className="text-sm leading-relaxed text-muted">{para}</p>
                    ))}
                  </div>
                </AccordionItem>
              </div>
            ))}
            {filtered.length === 0 && (
              <div className="card p-10 text-center text-sm text-muted">No guides match "{query}". Try a different search or <Link to="/help#contact" className="text-accent">contact support</Link>.</div>
            )}
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="mb-14">
          <h2 className="mb-4 text-xl font-bold tracking-tight">Frequently Asked Questions</h2>
          <div className="space-y-3">
            {FAQS.map((f, i) => (
              <div key={i} className="card overflow-hidden">
                <AccordionItem
                  open={openFaq === i}
                  onToggle={() => setOpenFaq(openFaq === i ? null : i)}
                  label={f.q}
                  triggerClassName="px-5 py-4 text-sm font-bold"
                  contentClassName="border-t border-border px-5 py-4 text-sm leading-relaxed text-muted">
                  {f.a}
                </AccordionItem>
              </div>
            ))}
          </div>
        </section>

        {/* Contact */}
        <section id="contact" className="grid gap-4 md:grid-cols-3">
          {[
            ['mail', 'Email support', 'support@sweep.pro', 'Replies within 1 hour on business days'],
            ['phone', 'Phone', '+1 (800) 555-0199', 'Mon–Fri, 24h during quarter-end'],
            ['chat', 'In-app chat', 'ALIC concierge', 'Instant answers inside every portal'],
          ].map(([icon, title, line, hint]) => (
            <div key={title} className="card p-6 text-center">
              <div className="flex justify-center text-accent">
                {icon === 'mail' ? <Mail className="h-6 w-6" aria-hidden="true" /> : icon === 'phone' ? <Phone className="h-6 w-6" aria-hidden="true" /> : <MessageCircle className="h-6 w-6" aria-hidden="true" />}
              </div>
              <h3 className="mt-2 font-bold">{title}</h3>
              <div className="mt-1 text-sm font-semibold">{line}</div>
              <div className="mt-1 text-xs text-muted">{hint}</div>
            </div>
          ))}
        </section>
      </main>
      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
