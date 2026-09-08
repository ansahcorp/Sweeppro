import { useQuery } from '@tanstack/react-query';
import type { IntegrationStatus } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner } from '../../components/ui';

const CATEGORY_LABEL: Record<IntegrationStatus['category'], string> = {
  bank: 'Bank Aggregation',
  accounting: 'Accounting / ERP',
  collaboration: 'Alerts & Collaboration',
  market_data: 'Market Data',
  repo_execution: 'Repo Execution',
  kyc: 'KYC / Identity',
  file: 'File Import / Export',
};
const ENV_VARS: Record<string, string> = {
  Plaid: 'PLAID_CLIENT_ID, PLAID_CLIENT_SECRET',
  'Salt Edge': 'SALTEDGE_APP_ID, SALTEDGE_SECRET',
  Mono: 'MONO_SECRET_KEY',
  QuickBooks: 'QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET',
  Xero: 'XERO_CLIENT_ID, XERO_CLIENT_SECRET',
  Sage: 'SAGE_CLIENT_ID, SAGE_CLIENT_SECRET',
  FreshBooks: 'FRESHBOOKS_CLIENT_ID, FRESHBOOKS_CLIENT_SECRET',
  'Zoho Books': 'ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET',
  Slack: 'SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET',
  Teams: 'TEAMS_WEBHOOK_URL',
  Bloomberg: '(managed feed)',
  'BNY Tri-Party Repo': 'BNY_CLIENT_ID, BNY_CLIENT_SECRET, BNY_ENV',
  'Clearstream CmaX': 'CLEARSTREAM_BIC, CLEARSTREAM_SWIFT_CHANNEL (SWIFT MT527 / colr + Xact)',
  'TMX CDS · CCMS (Canada)': 'CDS_CCMS_BIC, CDS_CCMS_SWIFT_CHANNEL (SWIFT MT527 + CCMS Web Portal)',
  'DTCC FICC — GCF Repo': 'DTCC_API_KEY, DTCC_API_SECRET (API Marketplace membership)',
};

const HINTS: Record<string, string> = {
  'BNY Tri-Party Repo': 'OAuth2 client-credentials REST — tri-party repo account, deal instruction, collateral portfolios.',
  'Clearstream CmaX': 'Institutional onboarding required — SWIFT colr / MT527 + Xact file transfer. Simulated until connected.',
  'TMX CDS · CCMS (Canada)': 'Canadian Collateral Management Service (Clearstream + TMX Post-Trade). Simulated until connected.',
  'DTCC FICC — GCF Repo': 'FICC GSD repo clearing (RTTM / GCF Repo). Membership-gated; public GCF Repo Index data is polled separately.',
};

export default function Integrations() {
  const { data: integrations, isLoading } = useQuery({ queryKey: ['integrations'], queryFn: () => api.get<IntegrationStatus[]>('/integrations') });
  if (isLoading) return <Spinner />;

  const groups = ['bank', 'accounting', 'collaboration', 'market_data', 'repo_execution'] as const;

  return (
    <div>
      <PageHeader title="Integrations" subtitle="Health and mode of every external provider." />

      {groups.map(cat => (
        <div key={cat} className="mb-6">
          <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">{CATEGORY_LABEL[cat]}</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {integrations?.filter(i => i.category === cat).map(i => (
              <div key={i.provider} className="card p-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold">{i.provider}</h3>
                  <Badge tone={i.mode === 'live' ? 'green' : 'gray'}>{i.mode === 'live' ? '● live' : '◐ simulated'}</Badge>
                </div>
                {cat === 'repo_execution' && HINTS[i.provider] && (
                  <p className="mt-2 text-xs text-muted">{HINTS[i.provider]}</p>
                )}
                <div className="mt-3 text-xs text-muted">
                  {i.mode === 'live'
                    ? 'Connected with live credentials. Real data is flowing.'
                    : <>Set <code className="rounded bg-raised px-1.5 py-0.5">{ENV_VARS[i.provider] ?? '(see provider docs)'}</code> in <code className="rounded bg-raised px-1.5 py-0.5">apps/api/.env</code> to activate.</>}
                </div>
              </div>
            ))}
          </div>
          {integrations?.filter(i => i.category === cat).length === 0 && (
            <p className="text-sm text-muted">No providers configured in this category.</p>
          )}
        </div>
      ))}
    </div>
  );
}
