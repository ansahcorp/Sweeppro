import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import SiteHeader from '../components/site/SiteHeader';
import SiteFooter from '../components/site/SiteFooter';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { markdownToNodes } from '../components/md';
import { useBranding } from '../branding';

interface LegalDoc { id: string; title: string; meta: string; updated: string; sections: { h: string; p: string[] }[] }

const DOCS: LegalDoc[] = [
  {
    id: 'terms', title: 'Terms of Service', meta: 'SweepPro Terms of Service — the agreement governing use of the SweepPro liquidity management platform.', updated: 'August 1, 2026',
    sections: [
      { h: '1. Agreement', p: ['These Terms of Service ("Terms") govern your access to and use of the SweepPro platform, including all portals, APIs, and services operated by SweepPro Inc. ("SweepPro", "we", "us"). By creating an account or using the platform, you agree to be bound by these Terms and our Privacy Policy.', 'If you use SweepPro on behalf of an organization, you represent that you have authority to bind that organization, and "you" refers to that organization.'] },
      { h: '2. The Service', p: ['SweepPro provides automated overnight liquidity management: transferring excess funds from connected bank accounts into managed investment portfolios and returning them with interest, subject to your configured sweep rules and applicable transfer limits.', 'SweepPro is not a bank. Sweep, custody, and settlement services are provided through partner financial institutions and licensed money transmitters. Investment portfolios are managed by affiliated and third-party liquidity managers.'] },
      { h: '3. Fees', p: ['Fees are charged per executed sweep transaction at your plan rate (0.15% Core, 0.10% Professional, 0.06% Enterprise). Returns, interest payouts, wallet transfers, bank connections, and chat are provided at no charge.', 'Fees are debited from your settlement wallet daily. Custom volume-based rates may apply above $50M monthly sweep volume per a negotiated order form.'] },
      { h: '4. Eligibility & Accounts', p: ['You must be at least 18 years old and legally able to enter into contracts. Corporate accounts require authorized signatories. You are responsible for the accuracy of information provided during onboarding and for maintaining credential confidentiality.', 'We may suspend or terminate accounts that violate these Terms, present unacceptable legal or compliance risk, or as required by law.'] },
      { h: '5. Acceptable Use', p: ['You agree not to: use the platform for unlawful purposes; submit transactions involving sanctioned parties or jurisdictions; reverse engineer the service except as permitted by law; circumvent rate limits or access controls; or misuse the API or webhooks.'] },
      { h: '6. Disclaimers & Limitation of Liability', p: ['The service is provided "as is" without warranties of merchantability or fitness for a particular purpose. Investment outcomes depend on portfolio performance and are not guaranteed; rates shown are targets, not promises of return.', 'To the maximum extent permitted by law, SweepPro\'s aggregate liability is limited to the total fees you paid in the twelve months preceding the claim. Neither party is liable for indirect, incidental, or consequential damages.'] },
      { h: '7. Governing Law & Changes', p: ['These Terms are governed by the laws of the State of Delaware, USA, without regard to conflict-of-law principles. We will provide at least 30 days\' notice of material changes via email or in-app notification. Continued use after the effective date constitutes acceptance.'] },
    ],
  },
  {
    id: 'privacy', title: 'Privacy Policy', meta: 'How SweepPro collects, uses, shares, and protects personal data — GDPR, CCPA, PIPEDA, POPIA, NDPA, PDPA and APPI compliant.', updated: 'August 1, 2026',
    sections: [
      { h: '1. Data We Collect', p: ['Account data (name, work email, organization, phone), transactional data (sweeps, wallets, fees), technical data (IP address, device, session logs), and communications (encrypted chat messages, support requests).', 'Bank credentials are never stored: connections are established through Plaid, Salt Edge, and Mono tokenized flows.'] },
      { h: '2. How We Use Data', p: ['To execute sweeps and operate the platform; to meet identity verification, anti-money-laundering, and tax obligations; to detect fraud and secure the service; with your consent, to analyze usage and improve the product.', 'We do not sell personal data. We share data only with service providers bound by confidentiality obligations (custodians, payment processors, cloud infrastructure) and as required by law.'] },
      { h: '3. Regional Rights', p: ['EEA/UK (GDPR): you may access, rectify, erase, restrict, or port your data, and object to processing; complain to your supervisory authority. lawful bases include contract performance, legal obligation, legitimate interest, and consent.', 'US (CCPA/CPRA): right to know, delete, correct, and opt out of "sharing" — exercised without discrimination. Canada (PIPEDA/Quebec Law 25): access, correction, and withdrawal of consent. South Africa (POPIA) & Nigeria (NDPA): access, objection, and complaint to the regulator. Singapore/Thailand (PDPA) and Japan (APPI): access, correction, and cessation of third-party disclosure on request.', 'Requests: privacy@sweep.pro — we respond within 30 days.'] },
      { h: '4. Retention & Security', p: ['Audit and transaction records are retained for 7 years to satisfy financial regulation; marketing data for 24 months after last engagement; inactive accounts are anonymized after 24 months (administratively configurable).', 'Security measures include AES-256-GCM encryption of messages at rest, TLS 1.2+ in transit, bcrypt password hashing, role-based access control, hash-chained audit logging, and least-privilege service credentials.'] },
      { h: '5. International Transfers', p: ['Data may be processed in the United States, the European Union, and Singapore. Transfers from the EEA/UK rely on Standard Contractual Clauses; from other regions, on equivalent safeguards or adequacy mechanisms.'] },
      { h: '6. Contact & DPO', p: ['Data Protection Officer: dpo@sweep.pro. European representative: SweepPro BV, Amsterdam, Netherlands. You also have the right to lodge a complaint with your local data protection authority.'] },
    ],
  },
  {
    id: 'aml', title: 'AML & KYC Policy', meta: 'SweepPro Anti-Money-Laundering and Know-Your-Customer policy — sanctions screening, monitoring, and reporting.', updated: 'August 1, 2026',
    sections: [
      { h: '1. Purpose & Scope', p: ['This policy sets out SweepPro\'s framework for preventing money laundering, terrorist financing, sanctions violations, and other financial crime, in line with the Bank Secrecy Act (US), the EU AML Directives (6AMLD), the UK Money Laundering Regulations 2017, the FATF Recommendations, South Africa\'s FIC Act, and Nigeria\'s MLPPA 2022.', 'It applies to all clients, liquidity managers, employees, and business partners globally.'] },
      { h: '2. Customer Due Diligence (KYC)', p: ['Before activation we verify: legal existence and beneficial ownership (25% threshold) for entities; government-issued identity for individuals; source of funds and expected sweep volumes; and adverse media screening.', 'Enhanced due diligence applies to politically exposed persons (PEPs), high-risk jurisdictions per FATF lists, and structurally complex ownership.'] },
      { h: '3. Sanctions Screening', p: ['All parties are screened against OFAC (SDN and Consolidated lists), the EU and UK consolidated lists, UN Security Council lists, and applicable national lists at onboarding and continuously thereafter. Matches result in immediate freezing of activity and escalation to the Chief Compliance Officer.'] },
      { h: '4. Transaction Monitoring', p: ['Automated monitoring flags: sweep volumes inconsistent with the customer profile; rapid pass-through patterns; structuring below reporting thresholds; transactions involving high-risk counterparties; and anomalous patterns detected by our z-score engine. Alerts are investigated within 5 business days and documented.'] },
      { h: '5. Reporting & Record-Keeping', p: ['Suspicious activity is reported to the relevant Financial Intelligence Unit (FinCEN, NCA, FIU-IS, NFIU, or equivalent) within statutory deadlines. We maintain all KYC and transaction records for a minimum of 5 years (7 where local law requires), preserved in the immutable audit ledger.', 'Tipping-off is prohibited: clients are not notified of suspicious activity reports.'] },
      { h: '6. Training & Governance', p: ['All staff complete annual AML training; the Compliance function is independent with direct board reporting. This policy is reviewed at least annually and upon material regulatory change.'] },
    ],
  },
  {
    id: 'dpa', title: 'Data Processing Agreement', meta: 'GDPR Article 28 Data Processing Agreement for SweepPro customers and subprocessors.', updated: 'August 1, 2026',
    sections: [
      { h: '1. Roles & Scope', p: ['You (the customer) are the controller; SweepPro Inc. is the processor of personal data contained in account, transaction, and communication records processed to deliver the service, per Article 28 GDPR and equivalent regimes.', 'Processing occurs only on documented instructions: providing the platform, security, legal compliance, and support.'] },
      { h: '2. Subprocessors', p: ['Current subprocessors: cloud infrastructure (US/EU regions), bank aggregation providers (Plaid, Salt Edge, Mono), email delivery, and the AI concierge provider. An up-to-date list is available on request; customers receive 30 days\' notice of additions and may object on reasonable grounds.'] },
      { h: '3. Security & Audits', p: ['We maintain the technical and organizational measures in Annex 1 (encryption at rest and in transit, access control, audit logging, incident response) and support SOC 2 Type II and ISO 27001 evidence requests.'] },
      { h: '4. International Transfers', p: ['Transfers of EU/UK personal data rely on the EU Standard Contractual Clauses (2021/914) and the UK International Data Transfer Addendum, with supplementary technical measures where required.'] },
      { h: '5. Breach Notification & Assistance', p: ['We notify you of a personal data breach without undue delay and within 48 hours of becoming aware, and assist with data protection impact assessments, data subject requests, and regulator engagement.'] },
      { h: '6. Termination', p: ['Upon termination you may export your data for 30 days; thereafter we delete or anonymize personal data within 90 days except where retention is legally required.'] },
    ],
  },
  {
    id: 'security', title: 'Security Overview', meta: 'SweepPro security practices — encryption, access control, audit chains, compliance certifications, and responsible disclosure.', updated: 'August 1, 2026',
    sections: [
      { h: 'Encryption', p: ['All traffic is encrypted with TLS 1.2+. Team chat messages are encrypted at rest with AES-256-GCM using per-message initialization vectors and authentication tags; decryption is performed only for verified conversation participants.', 'Passwords are hashed with bcrypt; API keys are masked and shown once at creation.'] },
      { h: 'Access Control', p: ['Role-based access with a granular permission matrix; two-factor authentication (mandatory for administrative roles when enforced by policy); session management with per-device visibility and revocation; IP allowlisting on enterprise plans.', 'Every request passes authentication middleware; cross-tenant object access is prevented by per-user ownership checks.'] },
      { h: 'Auditability', p: ['All actions are written to an append-only hash-chained ledger where each entry contains the cryptographic hash of its predecessor — tampering is mathematically detectable. Logs are exportable for SOC 2, PCI DSS, and GDPR evidence.'] },
      { h: 'Operational Security', p: ['Rate limiting and brute-force lockout on authentication; CORS origin allowlists; strict security headers; sanitized file uploads with type and size enforcement; nightly encrypted backups with cross-region replication.'] },
      { h: 'Certifications & Disclosure', p: ['SOC 2 Type II and ISO 27001 (in progress; evidence available under NDA). Report vulnerabilities to security@sweep.pro — we acknowledge within 24 hours and run a coordinated disclosure program with bounties for qualifying reports.'] },
    ],
  },
  {
    id: 'cookies', title: 'Cookie Policy', meta: 'SweepPro cookie policy — categories, regional consent rules, and how to change your preferences.', updated: 'August 1, 2026',
    sections: [
      { h: '1. What We Use', p: ['Strictly necessary cookies: authentication sessions, security tokens, CSRF protection — always active, exempt from consent under GDPR Recital 38 and equivalent rules.', 'Functional: theme (dark/light), language, and layout preferences. Analytics: aggregated, anonymized usage statistics. Marketing: campaign measurement and personalization. The latter categories load only with your consent.'] },
      { h: '2. Regional Consent Rules', p: ['EEA/UK (GDPR & PECR): opt-in before any non-essential cookie; you may withdraw consent at any time. Canada (PIPEDA/Law 25): meaningful consent with granular choice. United States: notice and opt-out; we honor Global Privacy Control (GPC) signals for "sale/share" under CCPA/CPRA and state laws. South Africa (POPIA) and Nigeria (NDPA): prior consent for optional categories. Singapore/Thailand (PDPA), Japan (APPI), and South Korea (PIPA): consent or notice as locally required.'] },
      { h: '3. Managing Preferences', p: ['Use "Cookie settings" in the site footer to review or change your choices at any time; your decision is stored locally with a timestamp and region for audit purposes. You can also clear cookies in your browser, though this will sign you out.'] },
      { h: '4. No Tracking By Third Parties', p: ['We do not embed advertising pixels or cross-site trackers. Optional categories are first-party only and aggregated.'] },
    ],
  },
];

/** Admin override fetched from the CMS API (`GET /api/legal-docs/:id`).
 *  body non-empty → render it (markdown); empty → keep the built-in default. */
interface AdminDoc { id: string; title: string | null; updated: string | null; body: string; hasCustom: boolean }

export default function Legal() {
  const { doc } = useParams();
  const active = DOCS.find(d => d.id === doc) ?? DOCS[0];
  useDocumentMeta(`${active.title} — SweepPro`, active.meta, `/legal/${active.id}`);
  const [admin, setAdmin] = useState<AdminDoc | null>(null);

  useEffect(() => {
    let cancelled = false;
    setAdmin(null);
    fetch(`/api/legal-docs/${active.id}`)
      .then(r => (r.ok ? r.json() : null))
      .then((d: AdminDoc | null) => { if (!cancelled) setAdmin(d); })
      .catch(() => { /* built-in default serves — network failure degrades gracefully */ });
    return () => { cancelled = true; };
  }, [active.id]);

  useEffect(() => { window.scrollTo(0, 0); }, [active.id]);

  const name = useBranding().platformName;
  // Legal copy mentions the product by name throughout — rewrite the built-in
  // default (and any admin-published custom doc) to the live platform name.
  const rb = (t: string) => t.replace(/SweepPro/g, name || 'SweepPro');
  const effTitle = rb((admin?.hasCustom && admin.title) || active.title);
  const effUpdated = (admin?.hasCustom && admin.updated) || active.updated;
  const customBody = admin && admin.hasCustom ? admin.body : null;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <div className="mx-auto max-w-6xl gap-8 px-6 py-12 lg:flex">
        {/* Doc sidebar */}
        <aside className="mb-8 shrink-0 lg:mb-0 lg:w-56">
          <div className="text-xs font-bold uppercase tracking-widest text-muted">Legal Center</div>
          <nav className="mt-4 space-y-1">
            {DOCS.map(d => (
              <Link key={d.id} to={`/legal/${d.id}`}
                className={`block rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${d.id === active.id ? 'bg-accent/10 text-accent' : 'text-muted hover:bg-raised hover:text-text'}`}>
                {d.title}
                {admin?.id === d.id && admin.hasCustom && d.id === active.id && (
                  <span className="ml-2 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent align-middle">updated</span>
                )}
              </Link>
            ))}
          </nav>
        </aside>

        {/* Document */}
        <article className="min-w-0 flex-1">
          <h1 className="text-[19px] font-bold tracking-[-0.01em]">{effTitle}</h1>
          <div className="mt-2 text-sm text-muted">Last updated {effUpdated} · questions: legal@sweep.pro</div>
          <div className="mt-8">
            {customBody !== null ? (
              markdownToNodes(rb(customBody))
            ) : (
              <div className="space-y-8">
                {active.sections.map(s => (
                  <section key={s.h}>
                    <h2 className="text-lg font-bold">{rb(s.h)}</h2>
                    <div className="mt-2 space-y-3">
                      {s.p.map((para, i) => <p key={i} className="leading-relaxed text-muted">{rb(para)}</p>)}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        </article>
      </div>
      <SiteFooter />
    </div>
  );
}
