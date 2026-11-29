import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BookOpen, Check, ChevronDown, KeyRound, Lock, Radio, ShieldCheck, Terminal, Zap } from 'lucide-react';
import SiteHeader from '../components/site/SiteHeader';
import SiteFooter from '../components/site/SiteFooter';
import CookieConsent from '../components/site/CookieConsent';
import { useDocumentMeta, useHashScroll } from '../hooks/useDocumentMeta';
import { TablePager, usePagedRows } from '../components/ui';

// ── Loose OpenAPI 3 types (public spec is served live from the API server) ──
interface SpecParameter {
  name: string; in: string; required?: boolean;
  schema?: { type?: string; format?: string; enum?: unknown[]; default?: unknown; minimum?: number; maximum?: number; description?: string };
  description?: string;
}
interface SpecOperation {
  operationId?: string; summary?: string; description?: string; tags?: string[];
  security?: unknown[]; parameters?: SpecParameter[];
  requestBody?: { required?: boolean; description?: string };
  responses?: Record<string, { description?: string }>;
}
type SpecPathItem = Record<string, SpecOperation>;
interface OpenApiSpec {
  info?: { title?: string; version?: string; description?: string };
  servers?: { url: string; description?: string }[];
  tags?: { name: string; description?: string }[];
  paths?: Record<string, SpecPathItem>;
}

// ── API changelog (served live from GET /api/changelog) ──
type ChangeType = 'added' | 'changed' | 'deprecated' | 'removed' | 'fixed';
interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  changes: { type: ChangeType; text: string }[];
}

const CHANGE_TYPE_STYLE: Record<ChangeType, string> = {
  added: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  changed: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  deprecated: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  removed: 'bg-red-500/10 text-red-500',
  fixed: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
};

const METHOD_STYLE: Record<string, string> = {
  get: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  post: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  put: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  patch: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  delete: 'bg-red-500/10 text-red-500',
  head: 'bg-raised text-muted',
  options: 'bg-raised text-muted',
};
const METHOD_ORDER = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

const TOC = [
  { id: 'start', label: 'Quick start' },
  { id: 'authentication', label: 'Authentication' },
  { id: 'scopes', label: 'Key scopes' },
  { id: 'oauth', label: 'OAuth 2.0' },
  { id: 'recipes', label: 'Recipes' },
  { id: 'reference', label: 'API reference' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'errors', label: 'Errors & limits' },
  { id: 'changelog', label: 'Changelog' },
];

// Canonical scope registry — mirrored from GET /api/scopes (src/validate.ts
// API_SCOPES). Keep in sync when adding scopes server-side.
const API_SCOPES_UI: { scope: string; label: string; writes: boolean }[] = [
  { scope: 'read:accounts', label: 'View bank accounts and balances', writes: false },
  { scope: 'read:transactions', label: 'View wallet transactions', writes: false },
  { scope: 'read:sweeps', label: 'View sweep rules and history', writes: false },
  { scope: 'write:sweeps', label: 'Create and update sweep rules', writes: true },
  { scope: 'read:portfolios', label: 'View portfolio data and analytics', writes: false },
  { scope: 'read:reports', label: 'Download generated reports', writes: false },
  { scope: 'read:repo', label: 'View repo portfolios and positions', writes: false },
  { scope: 'read:repo.ledger', label: 'Export the hash-chained repo ledger', writes: false },
  { scope: 'execute:repo.orders', label: 'Place, cancel and roll repo orders', writes: true },
  { scope: 'write:webhooks', label: 'Register and manage webhook endpoints', writes: true },
];

const WEBHOOK_EVENTS = [
  ['sweep.completed', 'An overnight or scheduled sweep settled and funds were invested', 'user'],
  ['sweep.failed', 'A sweep failed — check the linked account and retry', 'user'],
  ['sweep.triggered', 'A rule threshold was crossed and a sweep execution began', 'user'],
  ['interest.received', 'Interest was credited back to the settlement wallet', 'user'],
  ['rule.triggered', 'A sweep rule matched and began processing', 'user'],
  ['account.synced', 'A linked bank account finished a balance sync', 'user'],
  ['wallet.activity', 'A wallet balance changed (credit or debit)', 'user'],
  ['onboarding.approved', 'A KYC/KYB onboarding application was approved', 'user'],
  ['onboarding.rejected', 'A KYC/KYB onboarding application was rejected', 'user'],
  ['report.generated', 'A scheduled or on-demand executive report was generated', 'user'],
  ['integration.connected', 'A third-party accounting or banking integration connected', 'user'],
  ['platform.alert', 'Platform-wide alert raised by the monitoring engine', 'platform'],
  ['repo.order.settled', 'A repo order settled at a clearing venue', 'platform'],
  ['repo.order.failed', 'A repo order failed at a clearing venue', 'platform'],
  ['repo.order.cancelled', 'A repo order was cancelled', 'platform'],
  ['repo.interest.credited', 'Repo interest was credited to a client wallet', 'platform'],
];

function Code({ children, title }: { children: string; title?: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-[#0d1117]">
      {title && (
        <div className="flex items-center gap-2 border-b border-white/10 bg-white/5 px-4 py-2">
          <Terminal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span className="text-xs font-medium text-white/70">{title}</span>
        </div>
      )}
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed text-emerald-300/90"><code>{children}</code></pre>
    </div>
  );
}

function CodeTabs({ tabs }: { tabs: { label: string; code: string }[] }) {
  const [active, setActive] = useState(0);
  return (
    <div>
      <div className="mb-2 flex gap-1">
        {tabs.map((t, i) => (
          <button key={t.label} onClick={() => setActive(i)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${active === i ? 'bg-accent/10 text-accent' : 'text-muted hover:bg-raised'}`}>
            {t.label}
          </button>
        ))}
      </div>
      <Code>{tabs[active].code}</Code>
    </div>
  );
}

export default function Developers() {
  useDocumentMeta(
    'Developers — SweepPro API Documentation',
    'Integrate SweepPro into your systems: REST API, API keys, OAuth 2.0, and signed webhooks. Full endpoint reference with live request testing.',
    '/developers',
  );
  useHashScroll();

  const [spec, setSpec] = useState<OpenApiSpec | null>(null);
  const [specError, setSpecError] = useState(false);
  const [changelog, setChangelog] = useState<ChangelogEntry[] | null>(null);
  const [copied, setCopied] = useState('');

  const API_BASE = typeof window !== 'undefined'
    ? window.location.origin.replace('5173', '4000').replace('4173', '4000')
    : 'http://localhost:4000';

  useEffect(() => {
    fetch('/api/openapi.json')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(setSpec)
      .catch(() => setSpecError(true));
    fetch('/api/changelog')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d: { currentVersion: string; entries: ChangelogEntry[] }) => setChangelog(d.entries ?? []))
      .catch(() => setChangelog([]));
  }, []);

  // Group operations by tag, keeping the server's tag order
  const groups = useMemo(() => {
    if (!spec?.paths) return [] as { tag: string; description: string; ops: { path: string; method: string; op: SpecOperation }[] }[];
    const tagOrder = (spec.tags ?? []).map(t => t.name);
    const descByTag = new Map((spec.tags ?? []).map(t => [t.name, t.description]));
    const byTag = new Map<string, { path: string; method: string; op: SpecOperation }[]>();
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const method of METHOD_ORDER) {
        const op = methods?.[method];
        if (!op) continue;
        const tag = op.tags?.[0] ?? 'General';
        if (!byTag.has(tag)) byTag.set(tag, []);
        byTag.get(tag)!.push({ path, method, op });
      }
    }
    const known = tagOrder.filter(t => byTag.has(t));
    const others = [...byTag.keys()].filter(t => !tagOrder.includes(t)).sort();
    return [...known, ...others]
      .map(tag => ({ tag, description: descByTag.get(tag) ?? '', ops: byTag.get(tag)! }))
      .filter(g => g.ops.length > 0);
  }, [spec]);

  const endpointCount = useMemo(
    () => groups.reduce((n, g) => n + g.ops.length, 0),
    [groups],
  );

  const changelogRows = usePagedRows(changelog ?? [], [changelog?.length]);

  const copy = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(''), 1600);
  };

  return (
    <div className="min-h-screen">
      <SiteHeader />

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="border-b border-border bg-gradient-to-b from-accent/5 to-transparent">
        <div className="mx-auto max-w-6xl px-6 py-16 md:py-20">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/5 px-4 py-1.5 text-xs font-semibold text-accent">
            <Radio className="h-3.5 w-3.5" aria-hidden="true" /> API v1 · REST · JSON · OpenAPI 3.0
          </div>
          <h1 className="max-w-2xl font-heading text-4xl font-extrabold tracking-tight md:text-5xl">
            Build on SweepPro.
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted">
            SweepPro moves idle corporate cash into earning portfolios overnight and returns it with interest by
            morning. The SweepPro API exposes that engine — accounts, sweep rules, transactions, portfolios, reports,
            and real-time webhooks — so third-party systems can integrate treasury automation end-to-end.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link to="/login" className="btn-primary">Get an API key</Link>
            <a href={`${API_BASE}/docs`} target="_blank" rel="noopener noreferrer" className="btn-ghost inline-flex items-center gap-2">
              Interactive API reference <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
          <div className="mt-10 grid max-w-3xl gap-3 sm:grid-cols-3">
            {[
              { icon: BookOpen, title: 'Live OpenAPI spec', desc: 'Every endpoint below is rendered from the real /api/openapi.json document served by the platform.' },
              { icon: ShieldCheck, title: 'Signed webhooks', desc: 'Every delivery is HMAC-SHA256 signed and retried with exponential backoff.' },
              { icon: KeyRound, title: 'Two auth models', desc: 'Long-lived API keys for servers, OAuth 2.0 (PKCE + refresh rotation) for user-facing apps.' },
            ].map(item => (
              <div key={item.title} className="card p-4">
                <item.icon className="h-5 w-5 text-accent" aria-hidden="true" />
                <div className="mt-2 text-sm font-bold">{item.title}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-6 py-12">
        <div className="grid gap-12 lg:grid-cols-[220px_1fr]">
          {/* ── Table of contents ─────────────────────────────────────────── */}
          <aside className="hidden lg:block">
            <nav className="sticky top-24 space-y-1" aria-label="On this page">
              <div className="mb-3 text-xs font-bold uppercase tracking-widest text-muted">On this page</div>
              {TOC.map(item => (
                <a key={item.id} href={`#${item.id}`}
                  className="block rounded-lg px-3 py-1.5 text-sm text-muted transition hover:bg-raised hover:text-text">
                  {item.label}
                </a>
              ))}
              <div className="mt-6 rounded-xl border border-border p-4">
                <div className="text-xs font-bold uppercase tracking-widest text-muted">Base URL</div>
                <code className="mt-2 block font-mono text-xs text-accent">{(spec?.servers?.[0]?.url ?? API_BASE)}</code>
                <div className="mt-2 text-[11px] leading-relaxed text-muted">
                  All API paths are prefixed with <code className="font-mono">/api</code>.
                </div>
              </div>
            </nav>
          </aside>

          {/* ── Docs content ──────────────────────────────────────────────── */}
          <div className="min-w-0 space-y-16">
            {/* ── Quick start ─────────────────────────────────────────────── */}
            <section id="start" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Quick start</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                The fastest path to a live request takes about two minutes: create a key, authenticate, and call an
                endpoint.
              </p>

              <div className="mt-6 space-y-6">
                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/10 text-xs font-bold text-accent">1</span>
                    <h3 className="text-sm font-bold">Create a sandbox key</h3>
                  </div>
                  <p className="text-sm leading-relaxed text-muted">
                    Sign in to your SweepPro account and open <strong className="text-text">Developer Portal → Sandbox keys → New key</strong>.
                    Name the key and copy it once — the raw key is never shown or stored again. Sandbox keys
                    (<code className="font-mono text-xs">sk_test_…</code>) authenticate every <code className="font-mono text-xs">/api</code> endpoint
                    with your account's permissions at the sandbox rate limit (100 req/min, up to 5 keys). For production
                    traffic, contact sales@sweep.pro to have live keys provisioned.
                  </p>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/10 text-xs font-bold text-accent">2</span>
                    <h3 className="text-sm font-bold">Authenticate your requests</h3>
                  </div>
                  <p className="text-sm leading-relaxed text-muted">
                    Send the key as a Bearer token in the <code className="font-mono text-xs">Authorization</code> header.
                    Sandbox keys (<code className="font-mono text-xs">sk_test_…</code>) hit the same engine with relaxed
                    limits; live keys (<code className="font-mono text-xs">sk_live_…</code>) move real money.
                  </p>
                  <div className="mt-3">
                    <Code title="Request">
                      {`curl '${spec?.servers?.[0]?.url ?? API_BASE}/api/accounts' \\
  -H 'Authorization: Bearer sk_live_…'`}
                    </Code>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/10 text-xs font-bold text-accent">3</span>
                    <h3 className="text-sm font-bold">Read the response</h3>
                  </div>
                  <p className="text-sm leading-relaxed text-muted">
                    Successful responses return JSON. For example, listing accounts returns your linked bank accounts:
                  </p>
                  <div className="mt-3">
                    <Code title="200 OK — application/json">
                      {`[
  {
    "id": "cm1abc…",
    "name": "Operating Account",
    "bank": "Chase",
    "accountType": "checking",
    "balance": 1248500.00,
    "currency": "USD",
    "provider": "plaid",
    "verified": true,
    "health": "healthy",
    "createdAt": "2026-08-01T10:12:00.000Z"
  }
]`}
                    </Code>
                  </div>
                </div>
              </div>
            </section>

            {/* ── Authentication ──────────────────────────────────────────── */}
            <section id="authentication" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Authentication</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                SweepPro uses the standard <code className="font-mono text-xs">Authorization: Bearer &lt;token&gt;</code> header.
                Two token types are accepted, with identical scoping rules:
              </p>
              <div className="mt-6 grid gap-4 md:grid-cols-2">
                <div className="card p-5">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
                    <h3 className="text-sm font-bold">API keys (recommended)</h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-muted">
                    Server credentials for headless integrations: reporting tools, reconciliation bots, and
                    back-office systems. Self-serve keys created in the Developer Portal are sandbox keys
                    (<code className="font-mono text-xs">sk_test_…</code>) — they act with your account's full API surface
                    at sandbox rate limits. Live keys (<code className="font-mono text-xs">sk_live_…</code>) are provisioned
                    by SweepPro for production integrations.
                  </p>
                  <div className="mt-3 space-y-1 text-xs text-muted">
                    <div className="flex justify-between border-b border-border/50 pb-1"><span>Rate limit (live key)</span><code className="font-mono text-text">1,000 req/min</code></div>
                    <div className="flex justify-between border-b border-border/50 pb-1"><span>Rate limit (sandbox key)</span><code className="font-mono text-text">100 req/min</code></div>
                    <div className="flex justify-between border-b border-border/50 pb-1"><span>Sandbox keys per account</span><code className="font-mono text-text">Up to 5</code></div>
                    <div className="flex justify-between"><span>Scope model</span><code className="font-mono text-text">Account-level (OAuth for fine-grained)</code></div>
                  </div>
                </div>
                <div className="card p-5">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 text-accent" aria-hidden="true" />
                    <h3 className="text-sm font-bold">Session JWTs</h3>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-muted">
                    Issued by <code className="font-mono text-xs">POST /api/auth/login</code> for interactive sessions
                    inside the SweepPro portals. Short-lived (7 days) and revocable. Intended for the product UI, not
                    third-party integrations — prefer API keys or OAuth for programmatic access.
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-2xl border border-amber-500/20 bg-amber-500/5 p-5">
                <div className="text-sm font-bold text-amber-600 dark:text-amber-400">Security notes</div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                  <li>Always use HTTPS. SweepPro rejects plain-HTTP webhook endpoints.</li>
                  <li>Never embed keys in client-side code. If a key leaks, revoke it immediately from the Developer Portal.</li>
                  <li>Keys are matched by SHA-256 hash — SweepPro never stores the raw key, and it cannot be retrieved after creation.</li>
                  <li>Sandbox keys do not expire but can be revoked at any time from the Developer Portal; live keys carry a provisioned expiry.</li>
                </ul>
              </div>
            </section>

            {/* ── OAuth 2.0 ───────────────────────────────────────────────── */}
            <section id="scopes" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Key scopes (restricted keys)</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                Create keys with only the scopes they need — Stripe-style restricted keys. Every scope an API key or
                OAuth client may request comes from one canonical registry (10 scopes); requests carrying an unknown
                scope are rejected at creation with the valid list.
              </p>

              <div className="mt-6 overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-raised">
                    <tr className="text-left">
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Scope</th>
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Grants</th>
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Access</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {API_SCOPES_UI.map(s => (
                      <tr key={s.scope}>
                        <td className="px-4 py-2"><code className="font-mono text-xs font-semibold text-accent">{s.scope}</code></td>
                        <td className="px-4 py-2 text-xs text-muted">{s.label}</td>
                        <td className="px-4 py-2">
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.writes ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'}`}>
                            {s.writes ? 'Write' : 'Read-only'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="mt-5 text-sm leading-relaxed text-muted">
                The registry is also machine-readable — <code className="font-mono text-xs">GET /api/scopes</code> returns
                exactly this list, so your onboarding flow can validate requested scopes against the live registry:
              </p>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <Code title="GET /api/scopes">
                  {`curl '${API_BASE}/api/scopes' \\
  -H 'Authorization: Bearer sk_live_…'

→ 200 OK
{ "scopes": [
  { "scope": "read:repo", "label": "View repo portfolios and positions", "writes": false },
  { "scope": "execute:repo.orders", "label": "Place, cancel and roll repo orders", "writes": true },
  …
]}`}
                </Code>
                <Code title="Create a scoped key">
                  {`curl -X POST '${API_BASE}/api/apikeys' \\
  -H 'Authorization: Bearer <session>' \\
  -H 'Content-Type: application/json' \\
  -d '{ "name": "Ledger reconciler",
         "scopes": ["read:repo", "read:repo.ledger"] }'

→ 201 Created (rawKey shown once)
→ 400 { "error": "Validation error",
         "details": { "scopes": ["Unknown scope — valid: read:accounts, …"] } }
   (an unknown scope never creates a key)`}
                </Code>
              </div>
            </section>

            <section id="oauth" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">OAuth 2.0 for user-facing apps</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                If your product acts on behalf of a SweepPro customer (for example, a treasury dashboard that reads
                their sweep rules), use SweepPro as an OAuth 2.0 authorization server — <strong className="text-text">authorization code
                with PKCE</strong>, rotating refresh tokens, and a hosted consent screen.
              </p>

              <div className="mt-6 space-y-6">
                <div>
                  <h3 className="text-sm font-bold">1. Register an application</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">
                    In the SweepPro Developer Portal, open <strong className="text-text">OAuth Apps → New app</strong>.
                    Register your name, a redirect URI (must be HTTPS), and the scopes you will request. SweepPro
                    returns a <code className="font-mono text-xs">client_id</code> and a <code className="font-mono text-xs">client_secret</code> —
                    the secret is shown once.
                  </p>
                </div>

                <div>
                  <h3 className="text-sm font-bold">2. Redirect the user to SweepPro for consent</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">
                    Build the authorization URL with a PKCE challenge. SweepPro shows a consent screen listing exactly
                    what your app can access; the user approves or denies.
                  </p>
                  <div className="mt-3">
                    <CodeTabs tabs={[
                      {
                        label: 'Authorize URL',
                        code: `${API_BASE}/oauth/authorize?response_type=code
  &client_id=sp_app_3f9c2e
  &redirect_uri=https%3A%2F%2Fapp.acme.com%2Foauth%2Fcallback
  &scope=read%3Aaccounts+read%3Asweeps+read%3Areports
  &state=8f0b2a41d9c3
  &code_challenge=ZGFiM2U5ZjFhYzQxN2I4ZmM0
  &code_challenge_method=S256`,
                      },
                      {
                        label: 'Node.js — challenge',
                        code: `import { createHash, randomBytes, base64url } from 'node:crypto';

const verifier = randomBytes(48).toString('base64url');
const challenge = base64url(createHash('sha256').update(verifier).digest());
// Keep \`verifier\` for the token exchange in step 3.`,
                      },
                    ]} />
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-bold">3. Exchange the code for tokens</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">
                    SweepPro redirects back to your URI with <code className="font-mono text-xs">?code=…&amp;state=…</code>.
                    Verify <code className="font-mono text-xs">state</code>, then exchange the code — sending the PKCE
                    verifier proves your app started the flow.
                  </p>
                  <div className="mt-3">
                    <Code title="POST /oauth/token (application/x-www-form-urlencoded)">
                      {`curl -X POST '${API_BASE}/oauth/token' \\
  -H 'Content-Type: application/x-www-form-urlencoded' \\
  --data-urlencode 'grant_type=authorization_code' \\
  --data-urlencode 'client_id=sp_app_3f9c2e' \\
  --data-urlencode 'client_secret=sp_secret_…' \\
  --data-urlencode 'code=AUTH_CODE' \\
  --data-urlencode 'redirect_uri=https://app.acme.com/oauth/callback' \\
  --data-urlencode 'code_verifier=ZGFiM2U5…verifier…'

→ 200 OK
{
  "access_token": "sp_at_eyJhbGciOi…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "sp_rt_8c1e…",
  "scope": "read:accounts read:sweeps read:reports"
}`}
                    </Code>
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-bold">4. Refresh the access token</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">
                    Access tokens last one hour. When one expires, exchange your refresh token — SweepPro rotates it,
                    returning a fresh pair. A refresh token stops working after rotation, so store the newest one.
                  </p>
                  <div className="mt-3">
                    <Code title="POST /oauth/token">
                      {`curl -X POST '${API_BASE}/oauth/token' \\
  -H 'Content-Type: application/x-www-form-urlencoded' \\
  --data-urlencode 'grant_type=refresh_token' \\
  --data-urlencode 'client_id=sp_app_3f9c2e' \\
  --data-urlencode 'client_secret=sp_secret_…' \\
  --data-urlencode 'refresh_token=sp_rt_8c1e…'

→ 200 OK { "access_token": "…", "refresh_token": "…rotated…", "expires_in": 3600, "scope": "…" }`}
                    </Code>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-border bg-raised/60 p-4 text-sm leading-relaxed text-muted">
                <Zap className="mb-1 h-4 w-4 text-accent" aria-hidden="true" />
                Use the access token as a normal Bearer token against the API below, and it is limited to the scopes
                granted at consent. Call <code className="font-mono text-xs">GET /oauth/userinfo</code> to introspect the
                token's identity and scopes at any time.
              </div>
            </section>

            {/* ── Recipes: treasury automation ─────────────────────── */}
            <section id="recipes" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Treasury automation recipes</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                Three building blocks for hands-off treasury automation:{' '}
                <code className="font-mono text-xs">GET /api/reports/cashflow-13w</code> buckets 13 ISO weeks of
                swept flows per bank account (last week = current week),{' '}
                <code className="font-mono text-xs">GET /api/repo/trades</code> lists the trade ledger with the
                policy and roll-chain fields,{' '}
                <code className="font-mono text-xs">GET /api/repo/rollovers/upcoming</code> projects what
                auto-rollover will do next, and{' '}
                <code className="font-mono text-xs">PATCH /api/repo/trades/:id/rollover</code> flips auto-rollover
                on an open repo trade — the daily settlement job then re-deploys principal + interest itself
                and pushes a notification + webhook when it does.
              </p>

              <div className="mt-6 grid gap-3 lg:grid-cols-2">
                <Code title="GET /api/reports/cashflow-13w">
                  {`curl '${API_BASE}/api/reports/cashflow-13w' \\
  -H 'Authorization: Bearer sk_live_…'

→ 200 OK
{ "generatedAt": "2026-10-10T…Z", "currency": "USD", "weeks": 13,
  "weekStarts": ["2026-07-13", …],
  "accounts": [
    { "accountId": "acc_…", "name": "Operating", "currency": "USD",
      "beginning": 2.5e6,
      "weeks": [
        { "week": 1, "weekStart": "2026-07-13",
          "inflow": 4.2e6, "outflow": 3.9e6, "ending": 2.8e6 },
        …
      ] }, …
  ],
  "totals": { "beginning": …, "ending": …, "inflow": …, "outflow": … } }

# Grid for spreadsheets — account × week matrix with a TOTAL row:
curl '${API_BASE}/api/reports/cashflow-13w?format=csv' -H '…'

→ 400 { "error": "Not enough history to build the 13-week cash-flow report" }
   (no swept transactions on the account yet)`}
                </Code>
                <Code title="GET /api/repo/trades">
                  {`curl '${API_BASE}/api/repo/trades' \\
  -H 'Authorization: Bearer sk_live_…'

→ 200 OK
[ { "id": "rt_9f3e1c", "providerId": "venue-x", "status": "open",
    "autoRollover": true,           // policy on this trade
    "rolloverCount": 1,             // chain depth: how many rolls produced it
    "rolledIntoTradeId": "rt_b8d2…", // where a matured trade's funds went
    "amount": 250000.00, "ratePct": 5.15, "interestAmount": 2526.51,
    "currency": "USD",
    "openDate": "2026-10-04", "maturityDate": "2026-10-11" }, … ]

// Chain navigation: matured trade → rolledIntoTradeId (its successor);
// open trade → rolloverCount (how many rolls created it).
// Sort is newest first; use GET /api/repo/ledger for the
// hash-chained reconciliation view instead.`}
                </Code>
                <Code title="GET /api/repo/rollovers/upcoming">
                  {`curl '${API_BASE}/api/repo/rollovers/upcoming?days=14' \\
  -H 'Authorization: Bearer sk_live_…'

→ 200 OK
{ "asOf": "2026-10-10T…Z",
  "upcoming": [
    { "tradeId": "rt_1060csvv", "providerId": "venue-x", "currency": "USD",
      "amount": 54808.76, "ratePct": 5.35, "interestAmount": 262.14,
      "rolledAmount": 55070.90,     // projected: principal + accrued interest
      "maturityDate": "2026-10-11", "daysUntil": 1,
      "rolloverCount": 1,          // this roll will be roll #2
      "openDate": "2026-10-04" }, … ],
  "totals": { "count": 2, "nextMaturityDate": "2026-10-11",
              "nextMaturityAmount": 55070.90 } }

// Only open trades with the policy ON are listed, capped at 20,
// soonest maturity first. days= window (default 7, max 60).
// Wire the same numbers into Slack via webhooks: every roll &
// toggle emits repo.rollover.* — see the next recipe.`}
                </Code>
                <Code title="PATCH /api/repo/trades/:id/rollover">
                  {`# Turn on auto-rollover for an open repo trade:
curl -X PATCH '${API_BASE}/api/repo/trades/trd_9f3…/rollover' \\
  -H 'Authorization: Bearer sk_live_…' \\
  -H 'Content-Type: application/json' \\
  -d '{ "autoRollover": true }'

→ 200 OK  { …trade with autoRollover: true… }

→ 400 { "error": "autoRollover boolean required" }
→ 400 { "error": "Trade is matured — policy only applies to open trades" }
→ 404 { "error": "Trade not found" }

// At settlement the daily job opens a follow-on trade with
// principal + interest re-priced at the live reference rate;
// the chain is tracked via rolloverCount / rolledIntoTradeId.
// If the venue is unavailable, funds are returned instead.
// Rolls inherit the policy — flip the LATEST open trade to
// stop the whole chain at its next maturity.`}
                </Code>
              </div>

              {/* Rollover events: what users see, what key/webhook consumers receive */}
              <div className="mt-4 rounded-xl border border-border bg-raised/60 p-4 text-sm leading-relaxed text-muted">
                <Zap className="mb-1 h-4 w-4 text-accent" aria-hidden="true" />
                Every rollover move is double-published — in-app and to webhooks. In-app, the settlement job pushes an
                <strong className="text-text"> “Auto-rollover #N executed” </strong> notification (repo channel, shown in the
                bell) to the trade owner the moment the follow-on trade opens; if the venue is unavailable and funds are
                returned instead, the notice says so explicitly. For key/webhook consumers, the same moments emit
                {' '}<code className="font-mono text-xs">repo.rollover.enabled</code>,
                {' '}<code className="font-mono text-xs">repo.rollover.disabled</code> (toggles, instantly) and
                {' '}<code className="font-mono text-xs">repo.order.settled</code> with{' '}
                <code className="font-mono text-xs">autoRollover: true</code> +{' '}
                <code className="font-mono text-xs">rolloverCount</code> at settlement — HMAC-signed and
                replay-safe like every other webhook on{' '}
                <code className="font-mono text-xs">GET /api/hooks</code>.
              </div>

              <p className="mt-4 text-sm leading-relaxed text-muted">
                Keys need <code className="font-mono text-xs">read:repo</code> for the trade ledger, upcoming-rolls
                projection and rollover notification channel, and{' '}
                <code className="font-mono text-xs">execute:repo.orders</code> for the rollover toggle; the cash-flow
                projection is additionally plan-gated (<code className="font-mono text-xs">executive_reports</code>
                feature), so a 403 there is a plan issue, not a key issue.
              </p>
            </section>

            {/* ── Endpoint reference ──────────────────────────────────────── */}
            <section id="reference" className="scroll-mt-24">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="font-heading text-2xl font-extrabold tracking-tight">API reference</h2>
                  <p className="mt-1 text-sm text-muted">
                    {spec ? `${endpointCount} endpoints across ${groups.length} resources — rendered live from the platform's OpenAPI document.` : 'Loading the live OpenAPI document…'}
                  </p>
                </div>
                <a href={`${API_BASE}/docs`} target="_blank" rel="noopener noreferrer"
                  className="btn-ghost inline-flex items-center gap-2 text-sm">
                  Interactive console <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </a>
              </div>

              {specError ? (
                <div className="mt-6 rounded-2xl border border-red-500/20 bg-red-500/5 p-6 text-sm text-muted">
                  Couldn't reach the platform's OpenAPI document (<code className="font-mono text-xs">/api/openapi.json</code>).
                  Start the API server, or open the{' '}
                  <a href={`${API_BASE}/docs`} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent hover:underline">interactive reference</a>{' '}
                  on the API host.
                </div>
              ) : !spec ? (
                <div className="mt-6 space-y-3">
                  {[0, 1, 2].map(i => (
                    <div key={i} className="h-14 animate-pulse rounded-xl border border-border bg-raised/60" />
                  ))}
                </div>
              ) : (
                <div className="mt-6 space-y-10">
                  {groups.map(group => (
                    <div key={group.tag}>
                      <div className="mb-3 flex items-baseline gap-3 border-b border-border pb-2">
                        <h3 className="font-heading text-lg font-extrabold tracking-tight">{group.tag}</h3>
                        {group.description && <span className="text-xs text-muted">{group.description}</span>}
                        <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">{group.ops.length} op{group.ops.length === 1 ? '' : 's'}</span>
                      </div>
                      <div className="space-y-2">
                        {group.ops.map(({ path, method, op }) => {
                          const publicOp = Array.isArray(op.security) && op.security.length === 0;
                          const params = op.parameters ?? [];
                          const curlLines = [
                            `curl -X ${method.toUpperCase()} '${(spec.servers?.[0]?.url ?? API_BASE)}${path}'`,
                          ];
                          if (!publicOp) curlLines.push(`  -H 'Authorization: Bearer sk_live_…'`);
                          if (op.requestBody) curlLines.push(`  -H 'Content-Type: application/json'`, `  -d '{"…": "…"}'`);
                          return (
                            <details key={`${method}${path}`} className="group overflow-hidden rounded-xl border border-border bg-surface transition hover:border-accent/40">
                              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                                <span className={`w-16 shrink-0 rounded-md px-2 py-1 text-center font-mono text-[11px] font-bold uppercase ${METHOD_STYLE[method] ?? 'bg-raised text-muted'}`}>
                                  {method}
                                </span>
                                <code className="shrink-0 font-mono text-xs font-semibold text-text">{path}</code>
                                <span className="min-w-0 flex-1 truncate text-sm text-muted">{op.summary}</span>
                                <ChevronDown className="h-4 w-4 text-muted transition group-open:rotate-180" strokeWidth={2} aria-hidden="true" />
                              </summary>
                              <div className="border-t border-border px-4 py-4">
                                {op.description && (
                                  <p className="whitespace-pre-line text-sm leading-relaxed text-muted">{op.description}</p>
                                )}
                                <div className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${publicOp ? 'bg-raised text-muted' : 'bg-accent/10 text-accent'}`}>
                                  {publicOp ? <><Lock className="h-3 w-3" aria-hidden="true" /> Public — no token required</> : <><KeyRound className="h-3 w-3" aria-hidden="true" /> Requires Bearer token</>}
                                </div>
                                {params.length > 0 && (
                                  <div className="mt-4 overflow-x-auto">
                                    <table className="w-full text-sm">
                                      <thead>
                                        <tr className="border-b border-border text-left"><th className="py-1.5 pr-3 text-xs font-bold uppercase tracking-wider text-muted">Parameter</th><th className="py-1.5 pr-3 text-xs font-bold uppercase tracking-wider text-muted">In</th><th className="py-1.5 pr-3 text-xs font-bold uppercase tracking-wider text-muted">Type</th><th className="py-1.5 text-xs font-bold uppercase tracking-wider text-muted">Description</th></tr>
                                      </thead>
                                      <tbody className="divide-y divide-border/50">
                                        {params.map(p => (
                                          <tr key={p.name + p.in}>
                                            <td className="py-2 pr-3"><code className="font-mono text-xs">{p.name}</code>{p.required && <span className="ml-1 text-red-400" title="Required">*</span>}</td>
                                            <td className="py-2 pr-3 text-xs text-muted">{p.in}</td>
                                            <td className="py-2 pr-3 font-mono text-xs text-muted">{p.schema?.type ?? 'string'}{p.schema?.enum ? ` (${(p.schema.enum as string[]).join(' | ')})` : ''}</td>
                                            <td className="py-2 text-xs text-muted">{p.schema?.description ?? p.description ?? '—'}{p.schema?.default !== undefined ? ` Default: ${p.schema.default}` : ''}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                                <div className="mt-4">
                                  <button onClick={() => copy(`curl-${path}-${method}`, curlLines.join('\n'))}
                                    className="mb-2 text-xs font-semibold text-accent hover:underline">
                                    {copied === `curl-${path}-${method}`
                                      ? <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />Copied</span>
                                      : 'Copy curl'}
                                  </button>
                                  <Code title={`${method.toUpperCase()} ${path}`}>{curlLines.join('\n')}</Code>
                                </div>
                              </div>
                            </details>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ── Webhooks ────────────────────────────────────────────────── */}
            <section id="webhooks" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Webhooks</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                Webhooks push events to your HTTPS endpoint the moment they happen — no polling required. Register an
                endpoint from the Developer Portal, pick the events you care about, and receive a signing secret.
              </p>

              <h3 className="mt-6 text-sm font-bold">Available events</h3>
              <div className="mt-3 overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-raised">
                    <tr className="text-left">
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Event</th>
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Fires when</th>
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Scope</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {WEBHOOK_EVENTS.map(([event, desc, scope]) => (
                      <tr key={event}>
                        <td className="px-4 py-2"><code className="font-mono text-xs text-accent">{event}</code></td>
                        <td className="px-4 py-2 text-xs text-muted">{desc}</td>
                        <td className="px-4 py-2"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${scope === 'platform' ? 'bg-raised text-muted' : 'bg-accent/10 text-accent'}`}>{scope === 'platform' ? 'Platform (admin)' : 'User'}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3 className="mt-8 text-sm font-bold">Delivery format</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                SweepPro POSTs the event as JSON with a stable envelope. Acknowledge with any 2xx; non-2xx responses
                and timeouts (10s) are retried with jittered exponential backoff (≈2s → 4s → 8s, up to 3 attempts).
              </p>
              <div className="mt-3">
                <Code title="Payload — every event">
                  {`{
  "event": "sweep.completed",
  "delivery_id": "3f9c2e8a",
  "timestamp": "2026-09-04T18:00:03.412Z",
  "data": {
    "userId": "u_1f8c",
    "title": "Overnight sweep completed",
    "detail": "Swept $450,000.00 to Portfolio: MMF Core — est. interest $61.48"
  }
}`}
                </Code>
              </div>

              <h3 className="mt-8 text-sm font-bold">Verify signatures</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                Every delivery carries four headers. Verify the body before trusting it:
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {[
                  ['X-SweepPro-Event', 'The event name'],
                  ['X-SweepPro-Signature', 'HMAC-SHA256 of the raw body, hex-prefixed with "sha256="'],
                  ['X-SweepPro-Delivery', 'Delivery id — shared across retries of the same event'],
                  ['X-SweepPro-Attempt', '1-based attempt number'],
                ].map(([h, d]) => (
                  <div key={h} className="rounded-xl border border-border px-3 py-2">
                    <code className="font-mono text-xs font-semibold text-accent">{h}</code>
                    <div className="text-xs text-muted">{d}</div>
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <Code title="Node.js — verify the signature">
                  {`import { createHmac, timingSafeEqual } from 'node:crypto';

// rawBody must be the exact bytes received (do not re-stringify)
const sig = req.headers['x-sweeppro-signature'] ?? '';
const expected = 'sha256=' + createHmac('sha256', WEBHOOK_SECRET)
  .update(rawBody).digest('hex');

if (sig.length !== expected.length ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
  return res.status(401).end(); // reject — not from SweepPro
}
const delivery = JSON.parse(rawBody); // safe to process`}
                </Code>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                <strong className="text-text">Handle retries idempotently:</strong> deduplicate by{' '}
                <code className="font-mono text-xs">delivery_id</code> before processing, and return a fast 2xx as soon as the
                event is durably stored. Redelivery and per-endpoint delivery history are available in the Developer Portal.
              </p>
            </section>

            {/* ── Errors & limits ─────────────────────────────────────────── */}
            <section id="errors" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">Errors &amp; rate limits</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                Errors use a consistent envelope — never parse HTML error pages:
              </p>
              <div className="mt-3">
                <Code title="Error envelope">{`{ "error": "A human-readable description of what went wrong" }`}</Code>
              </div>

              <div className="mt-6 overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-raised">
                    <tr className="text-left">
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Status</th>
                      <th className="px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted">Meaning</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {[
                      ['400', 'Invalid request — malformed JSON or a field failed validation'],
                      ['401', 'Missing, invalid, or expired token / API key'],
                      ['403', "Authenticated, but the token's scopes or role forbid the operation"],
                      ['404', 'Resource does not exist (or is not yours to see)'],
                      ['429', 'Rate limit exceeded — retry after the window'],
                      ['5xx', 'Server error — retry with backoff, or contact support@sweep.pro'],
                    ].map(([code, desc]) => (
                      <tr key={code}>
                        <td className="px-4 py-2"><code className={`font-mono text-xs font-bold ${code.startsWith('5') ? 'text-red-500' : code === '429' ? 'text-amber-500' : 'text-muted'}`}>{code}</code></td>
                        <td className="px-4 py-2 text-xs text-muted">{desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-6 grid gap-4 md:grid-cols-3">
                {[
                  ['1,000 req/min', 'Live API keys'],
                  ['100 req/min', 'Sandbox (sk_test_) keys'],
                  ['Backoff & retry', 'On 429 or 5xx — wait, then retry; use idempotency where possible'],
                ].map(([v, l]) => (
                  <div key={l} className="card p-4">
                    <div className="text-lg font-extrabold tabular-nums">{v}</div>
                    <div className="mt-1 text-xs text-muted">{l}</div>
                  </div>
                ))}
              </div>
            </section>

            {/* ── API changelog ─────────────────────────────────────────── */}
            <section id="changelog" className="scroll-mt-24">
              <h2 className="font-heading text-2xl font-extrabold tracking-tight">API changelog</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
                {changelog && changelog.length > 0
                  ? `Current version ${changelog[0].version} — subscribe to the newsletter below to be notified of breaking changes.`
                  : 'Every API change, newest first — served live from GET /api/changelog.'}
              </p>

              {changelog === null ? (
                <div className="mt-6 space-y-3">
                  {[0, 1].map(i => (
                    <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-raised/60" />
                  ))}
                </div>
              ) : changelog.length === 0 ? (
                <div className="mt-6 rounded-2xl border border-border bg-raised/40 p-6 text-sm text-muted">
                  Changelog unavailable right now — the API server may be offline.
                </div>
              ) : (
                <div className="mt-6 space-y-6">
                  {changelogRows.pageRows.map(entry => (
                    <article key={entry.version} className="rounded-2xl border border-border bg-surface p-6">
                      <div className="flex flex-wrap items-baseline gap-3 border-b border-border pb-3">
                        <h3 className="font-mono text-base font-bold text-accent">v{entry.version}</h3>
                        <span className="text-xs text-muted"><time dateTime={entry.date}>{entry.date}</time></span>
                        <span className="text-sm font-semibold">{entry.title}</span>
                      </div>
                      <ul className="mt-4 space-y-2.5">
                        {entry.changes.map((c, i) => (
                          <li key={i} className="flex items-start gap-3 text-sm">
                            <span className={`mt-0.5 shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold uppercase ${CHANGE_TYPE_STYLE[c.type] ?? 'bg-raised text-muted'}`}>
                              {c.type}
                            </span>
                            <span className="leading-relaxed text-muted">{c.text}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ))}
                </div>
              )}
              {changelog && changelog.length > 0 && (
                <TablePager page={changelogRows.page} pageCount={changelogRows.pageCount} total={changelogRows.total} setPage={changelogRows.setPage} label="releases" />
              )}
            </section>

            {/* ── Newsletter / CTA band ───────────────────────────────────── */}
            <section className="card flex flex-col items-start justify-between gap-6 p-7 md:flex-row md:items-center">
              <div className="max-w-md">
                <h2 className="font-heading text-lg font-extrabold tracking-tight">Ship your integration</h2>
                <p className="mt-1 text-sm text-muted">
                  Create a key, hit the sandbox, and join the API changelog so you never miss a breaking change.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <a href={`${API_BASE}/docs`} target="_blank" rel="noopener noreferrer" className="btn-ghost">
                  Interactive reference
                </a>
                <Link to="/register" className="btn-primary">Create an account</Link>
              </div>
            </section>
          </div>
        </div>
      </main>

      <SiteFooter />
      <CookieConsent />
    </div>
  );
}
