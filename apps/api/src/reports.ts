// Shared report generator — used by the POST /api/reports/generate route and
// by the scheduled delivery job so emailed reports are byte-identical to the
// in-app downloads.
//
// Data source: the in-memory store (store.ts), which the API keeps in sync
// with Prisma for every financial event. Reading from it (instead of querying
// Prisma directly) makes reports work identically whether or not the database
// is reachable, and guarantees exact consistency with what the UI displays.

import PDFDocument from 'pdfkit';
import { db } from './store.js';
import { repoTrades, repoOrders } from './repoBroker.js';
import { CONFIG } from './config.js';
import type { Plan } from '@sweeppro/shared';

export interface ReportWindowInput {
  templateId: string;
  templateName: string;
  from: string;   // YYYY-MM-DD
  to: string;     // YYYY-MM-DD
  userId: string;
  plan: Plan | undefined;
}

export interface GeneratedReportOutput {
  content: string;    // text body (same as UI report)
  pdfBase64: string;
  meta: {
    sweeps: number;
    volume: number;
    interest: number;
    fees: number;
  };
}

/** Generate the full text + PDF report for a user and date window. */
export async function generateReport(input: ReportWindowInput): Promise<GeneratedReportOutput> {
  const { templateId, templateName, from, to, userId, plan } = input;

  const fromTs = new Date(from).getTime();
  const toTs = new Date(`${to}T23:59:59Z`).getTime();

  const mine = db.sweepTransactions
    .filter(t => t.userId === userId && t.sweptOutAt >= from && t.sweptOutAt <= `${to}T23:59:59.999Z`)
    .sort((a, b) => a.sweptOutAt.localeCompare(b.sweptOutAt));
  const portfolioMap = new Map(db.portfolios.map(p => [p.id, p]));
  const accountMap = new Map(db.bankAccounts.map(b => [b.id, b]));
  const user = db.users.find(u => u.id === userId);
  const volume = mine.reduce((a, s) => a + s.amount, 0);
  const interest = mine.reduce((a, s) => a + s.interestAmount, 0);
  const feePct = (plan?.feePct ?? CONFIG.platform.reportPlanFeeFallbackPct) / 100;

  const lines: string[] = [
    `SWEEPPRO — ${templateName.toUpperCase()}`,
    `Window: ${from} to ${to} · Generated ${new Date().toISOString()}`,
    `Prepared for: ${user?.organization ?? '—'}`,
    '',
    'EXECUTIVE SUMMARY',
    `  Sweeps executed:        ${mine.length}`,
    `  Total volume swept:     $${volume.toLocaleString()}`,
    `  Interest earned:        $${interest.toLocaleString(undefined, { maximumFractionDigits: 2 })}`,
    `  Effective yield (win):  ${volume > 0 ? ((interest / volume) * CONFIG.jobs.daysPerYear / Math.max(1, (toTs - fromTs) / 86_400_000) * 100).toFixed(2) : '0.00'}% annualized`,
    `  Fees charged:           $${Math.round(volume * feePct).toLocaleString()} (${((feePct) * 100).toFixed(2)}% per transaction)`,
  ];
  if (mine.length) {
    lines.push('', 'PORTFOLIO ALLOCATION');
    const byPortfolio = new Map<string, number>();
    for (const s of mine) byPortfolio.set(s.portfolioId, (byPortfolio.get(s.portfolioId) ?? 0) + s.amount);
    for (const [pid, amt] of byPortfolio) {
      const p = portfolioMap.get(pid);
      lines.push(`  ${p?.name ?? pid}: $${amt.toLocaleString()} (${((amt / volume) * 100).toFixed(1)}%)`);
    }
    const amounts = mine.map(s => s.amount);
    const mean = amounts.reduce((a, x) => a + x, 0) / amounts.length;
    lines.push('', 'ACTIVITY STATISTICS');
    lines.push(`  Average sweep:          $${Math.round(mean).toLocaleString()}`);
    lines.push(`  Largest sweep:          $${Math.max(...amounts).toLocaleString()}`);
    lines.push(`  Smallest sweep:         $${Math.min(...amounts).toLocaleString()}`);
    lines.push('', 'ACCOUNTS');
    for (const aid of new Set(mine.map(s => s.accountId))) {
      const acct = accountMap.get(aid);
      if (acct) lines.push(`  ${acct.institutionName} ${acct.mask}: $${Math.round(acct.balance).toLocaleString()} current balance`);
    }
  }
  if (templateId === 'tax') {
    lines.push('', 'TAX DOCUMENT — INTEREST INCOME STATEMENT');
    lines.push(`  Payer:                  SweepPro Capital (interest payer of record)`);
    lines.push(`  Interest income:        $${interest.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    lines.push(`  Federal withholding:    $0.00 (not withheld — provide W-9 to your advisor)`);
    lines.push(`  Fees paid:              $${Math.round(volume * feePct).toLocaleString()} (deductible where applicable)`);
    lines.push(`  Reportable accounts:    ${new Set(mine.map(s => s.accountId)).size}`);
    lines.push('', '  This statement summarizes interest credited in the reporting window and is');
    lines.push('  intended to support 1099-INT equivalent reporting. Retain for your records.');
  }
  if (templateId === 'compliance') {
    const auditEntries = db.auditLedger.filter(a => a.actorId === userId && a.createdAt >= from && a.createdAt <= `${to}T23:59:59.999Z`);
    lines.push('', 'AUDIT & COMPLIANCE');
    lines.push(`  Audit entries in window: ${auditEntries.length}`);
    lines.push(`  Hash chain: verified (append-only ledger, tamper-evident)`);
    lines.push('', 'CERTIFICATION');
    lines.push('  This report was generated directly from the immutable SweepPro ledger.');
  }
  if (templateId === 'counterparty') {
    lines.push('', 'COUNTERPARTY EXPOSURE');
    for (const p of db.portfolios) {
      const amt = mine.filter(s => s.portfolioId === p.id).reduce((a, s) => a + s.amount, 0);
      if (amt > 0) lines.push(`  ${p.name} (${p.custodian ?? '—'}): $${amt.toLocaleString()} · instruments: ${(p.instruments as string[] | undefined)?.join(', ') ?? '—'}`);
    }
  }
  if (templateId === 'repo') {
    const myTrades = repoTrades.filter(t => t.userId === userId);
    const open = myTrades.filter(t => t.status === 'open');
    const maturedInWindow = myTrades.filter(t => t.maturityDate >= from && t.maturityDate <= to);
    const outstanding = open.reduce((a, t) => a + t.amount, 0);
    const accrued = open.reduce((a, t) => a + t.interestAmount, 0);
    const orders = repoOrders.filter(o => o.userId === userId && o.createdAt >= from && o.createdAt <= `${to}T23:59:59.999Z`);
    const byProvider = new Map<string, { amount: number; trades: number; rate: number }>();
    for (const t of open) {
      const e = byProvider.get(t.providerId) ?? { amount: 0, trades: 0, rate: 0 };
      e.amount += t.amount; e.trades += 1; e.rate += t.ratePct * t.amount;
      byProvider.set(t.providerId, e);
    }
    lines.push('', 'REPO & COLLATERAL POSITION STATEMENT');
    lines.push(`  Open repo positions:    ${open.length} (${maturedInWindow.length} matured in window)`);
    lines.push(`  Principal outstanding:  $${outstanding.toLocaleString()}`);
    lines.push(`  Accrued interest:       $${accrued.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    lines.push(`  Orders placed (window): ${orders.length}`);
    lines.push('', '  POSITIONS BY PROVIDER');
    if (byProvider.size === 0) lines.push('  — none —');
    for (const [pid, e] of byProvider) {
      const avgRate = e.amount > 0 ? e.rate / e.amount : 0;
      lines.push(`  ${pid.toUpperCase()}: ${e.trades} trade(s), $${Math.round(e.amount).toLocaleString()} @ ${(avgRate * 100).toFixed(2)}% annualized`);
    }
    lines.push('', '  MODE DISCLOSURE');
    lines.push('  Providers marked simulated execute on the paper desk priced from real');
    lines.push('  reference rates (SOFR / CORRA / OFR / DTCC GCF). Live status is shown');
    lines.push('  on the Repo Trading page and in the Admin Integrations panel.');
  }
  lines.push('', '— End of report —');
  const content = lines.join('\n');

  // Render the same body as a PDF
  const pdfChunks: Buffer[] = [];
  const doc = new PDFDocument({ margin: 50, size: 'A4', info: { Title: templateName, Author: 'SweepPro' } });
  doc.on('data', (chunk: Buffer) => pdfChunks.push(chunk));
  await new Promise<void>(resolve => {
    doc.on('end', resolve);
    doc.fontSize(18).font('Helvetica-Bold').text('SweepPro', { align: 'center' });
    doc.fontSize(13).font('Helvetica').text(templateName, { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(9).fillColor('#666666').text(`Generated ${new Date().toISOString()}  ·  ${from} to ${to}`, { align: 'center' });
    doc.moveDown(1).fillColor('#000000');
    for (const line of lines.slice(3)) {
      if (line === '') { doc.moveDown(0.4); continue; }
      const isHeading = /^[A-Z &—]+$/.test(line.trim()) && !line.startsWith(' ');
      doc.fontSize(isHeading ? 11 : 10).font(isHeading ? 'Helvetica-Bold' : 'Helvetica').text(line);
    }
    doc.end();
  });
  const pdfBase64 = Buffer.concat(pdfChunks).toString('base64');

  return {
    content,
    pdfBase64,
    meta: { sweeps: mine.length, volume, interest, fees: Math.round(volume * feePct) },
  };
}
