// Report template catalog — shared between the HTTP layer (templates listing,
// generate validation, delivery settings validation) and the scheduled
// delivery job (resolving user-chosen report templates without a circular
// index.ts ↔ jobs.ts import).

import type { ReportTemplate } from '@sweeppro/shared';

export const REPORT_TEMPLATES: ReportTemplate[] = [
  { id: 'daily', name: 'Daily Sweep Summary', description: "Yesterday's sweeps, interest earned, and current overnight positions.", cadence: 'daily', audience: 'Treasury team' },
  { id: 'weekly', name: 'Weekly Performance Digest', description: 'Week-over-week performance: sweeps, volume, interest, WoW deltas, and the 7-day day-by-day breakdown.', cadence: 'weekly', audience: 'Treasury team' },
  { id: 'monthly', name: 'Monthly Performance Report', description: 'Portfolio returns, yield vs benchmarks, fee statement, and cash-flow recap.', cadence: 'monthly', audience: 'CFO / Finance leadership' },
  { id: 'tax', name: 'Tax Documents — Interest Income', description: 'Interest income statement (1099-INT equivalent) and fee summary for tax filing.', cadence: 'quarterly', audience: 'Tax advisor / Accountants' },
  { id: 'compliance', name: 'Compliance & Audit Report', description: 'Full audit trail, hash-chain verification, and exception summary for auditors.', cadence: 'quarterly', audience: 'Auditors / Compliance' },
  { id: 'counterparty', name: 'Counterparty Exposure Report', description: 'Allocation and concentration by portfolio, custodian, and instrument.', cadence: 'monthly', audience: 'Risk committee' },
  { id: 'repo', name: 'Repo & Collateral Position Statement', description: 'Open tri-party / GCF repo positions by provider, accrued interest, maturities, and live-vs-simulated disclosure.', cadence: 'daily', audience: 'Treasury team / Risk' },
  { id: 'custom', name: 'Custom Date Range Report', description: 'All activity across a chosen window — sweeps, wallets, fees, and alerts.', cadence: 'on-demand', audience: 'Anyone' },
];

/** Resolve a delivery-schedule template choice: a known template wins; empty
 *  or unknown falls back to the frequency-derived default. Returns the ENGINE
 *  id used by generateReport plus the proper EMAIL/PDF title for the cadence
 *  (weekly defaults to its own dedicated weekly engine — scheduled emails can
 *  be pointed at ANY template, not just the frequency-matched one). */
export function resolveDeliveryTemplate(
  templateId: string | undefined,
  frequency: 'daily' | 'weekly' | 'monthly',
): { id: string; name: string } {
  const chosen = templateId ? REPORT_TEMPLATES.find(t => t.id === templateId) : undefined;
  if (chosen) return { id: chosen.id, name: chosen.name };
  switch (frequency) {
    case 'monthly': return { id: 'monthly', name: 'Monthly Performance Report' };
    case 'weekly': return { id: 'weekly', name: 'Weekly Performance Digest' };
    default: return { id: 'daily', name: 'Daily Sweep Summary' };
  }
}
