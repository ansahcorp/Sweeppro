// Prisma seed — populates the SweepPro MySQL database with demo data.
// Run: npx tsx prisma/seed.ts   (or npx prisma db seed if configured)

import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding SweepPro database...');

  // ── Users ─────────────────────────────────────────────────────────────────

  const users = [
    { id: 'u1', name: 'Amara Okafor', email: 'user@sweep.pro', role: 'user' as const, organization: 'Northwind Trading Co.', status: 'active' as const, createdAt: new Date(Date.now() - 220 * 86400_000) },
    { id: 'u2', name: 'Daniel Reyes', email: 'user2@sweep.pro', role: 'user' as const, organization: 'Helios Manufacturing', status: 'active' as const, createdAt: new Date(Date.now() - 140 * 86400_000) },
    { id: 'u5', name: 'Elena Petrova', email: 'applicant@sweep.pro', role: 'user' as const, organization: 'Aurora Commodities Ltd', status: 'onboarding' as const, createdAt: new Date(Date.now() - 2 * 86400_000) },
    { id: 'm1', name: 'Priya Nair', email: 'manager@sweep.pro', role: 'liquidity_manager' as const, organization: 'SweepPro Capital Desk', status: 'active' as const, createdAt: new Date(Date.now() - 400 * 86400_000) },
    { id: 'a1', name: 'Grace Chen', email: 'admin@sweep.pro', role: 'admin' as const, organization: 'SweepPro', status: 'active' as const, createdAt: new Date(Date.now() - 500 * 86400_000) },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { id: u.id },
      create: u,
      update: { name: u.name, status: u.status },
    });
    await prisma.passwordHash.upsert({
      where: { userId: u.id },
      create: { userId: u.id, hash: bcrypt.hashSync('demo1234', 10) },
      update: {},
    });
  }
  console.log(`  ✓ ${users.length} users`);

  // ── Portfolios ────────────────────────────────────────────────────────────

  const portfolios = [
    { id: 'p1', name: 'Liquid Alpha MMF', code: 'LAMMF', type: 'money_market', targetApy: 0.051, riskScore: 2, riskLevel: 'low', capacity: 50_000_000, utilized: 31_500_000, liquidityDays: 1, minInvestment: 10_000, maxPerClient: 5_000_000, softClosePct: 90, avgDurationDays: 7, managementFeePct: 0.25, exitFeePct: 0, managerId: 'm1', strategy: 'Preserve principal with overnight T-bill and repo laddering; returns credited daily.', instruments: JSON.stringify(['T-Bills', 'Commercial Paper', 'Repo']), benchmark: 'ICE BofA 0-3 Month T-Bill Index', custodian: 'State Street Bank', minCreditRating: 'AA+', investorCount: 127, status: 'open' },
    { id: 'p2', name: 'Sovereign Bond Ladder', code: 'SBOND', type: 'bonds', targetApy: 0.062, riskScore: 4, riskLevel: 'medium', capacity: 30_000_000, utilized: 12_800_000, liquidityDays: 7, minInvestment: 50_000, maxPerClient: 5_000_000, softClosePct: 90, avgDurationDays: 90, managementFeePct: 0.3, exitFeePct: 0.1, managerId: 'm1', strategy: 'Laddered sovereign duration targeting benchmark +60bps with weekly liquidity.', instruments: JSON.stringify(['US Treasuries', 'UK Gilts', 'Corporate Bonds']), benchmark: 'Bloomberg US Treasury Index', custodian: 'Northern Trust', minCreditRating: 'AA', investorCount: 64, status: 'open' },
    { id: 'p3', name: 'Short Duration Credit', code: 'SDC', type: 'short_term', targetApy: 0.068, riskScore: 5, riskLevel: 'medium', capacity: 20_000_000, utilized: 9_200_000, liquidityDays: 3, minInvestment: 25_000, maxPerClient: 3_000_000, softClosePct: 85, avgDurationDays: 45, managementFeePct: 0.35, exitFeePct: 0.1, managerId: 'm1', strategy: 'A-rated commercial paper and FRNs; credit research-driven, 3-day liquidity window.', instruments: JSON.stringify(['A-Rated CP', 'CDs', 'Floating Rate Notes']), benchmark: 'ICE BofA 1-3 Month CP Index', custodian: 'State Street Bank', minCreditRating: 'A', investorCount: 43, status: 'open' },
    { id: 'p4', name: 'Overnight Treasury Sweep', code: 'ONTS', type: 'treasury', targetApy: 0.047, riskScore: 1, riskLevel: 'low', capacity: 100_000_000, utilized: 44_000_000, liquidityDays: 1, minInvestment: 5_000, maxPerClient: 10_000_000, softClosePct: 95, avgDurationDays: 1, managementFeePct: 0.15, exitFeePct: 0, managerId: 'm1', strategy: 'Pure overnight: repo and T-bill roll with same-day settlement.', instruments: JSON.stringify(['ON Repo', 'T-Bill Overnight']), benchmark: 'Effective Fed Funds Rate', custodian: 'BNY Mellon', minCreditRating: 'AA+', investorCount: 210, status: 'open' },
  ];

  for (const p of portfolios) {
    const { instruments, ...rest } = p;
    await prisma.portfolio.upsert({
      where: { id: p.id },
      create: { ...rest, instruments: JSON.parse(instruments) },
      update: { utilized: rest.utilized, investorCount: rest.investorCount },
    });
  }
  console.log(`  ✓ ${portfolios.length} portfolios`);

  // ── Bank Accounts ─────────────────────────────────────────────────────────

  const accounts = [
    { id: 'ba1', userId: 'u1', name: 'Operating', bank: 'First Republic', accountType: 'checking', balance: 1_284_500, currency: 'USD', provider: 'plaid', institutionName: 'First Republic', accountName: 'Operating', mask: '4471', mode: 'simulated', health: 'healthy', verified: true, purpose: ['source', 'destination'], dailyTransferLimit: 2_000_000, monthlyTransferLimit: 10_000_000, singleTransferLimit: 500_000, linkedAt: new Date(Date.now() - 180 * 86400_000), lastSyncAt: new Date() },
    { id: 'ba2', userId: 'u1', name: 'NGN Reserve', bank: 'GTBank', accountType: 'savings', balance: 96_400_000, currency: 'NGN', provider: 'mono', institutionName: 'GTBank', accountName: 'NGN Reserve', mask: '9012', mode: 'simulated', health: 'attention', verified: true, purpose: ['source'], dailyTransferLimit: 100_000_000, monthlyTransferLimit: 400_000_000, singleTransferLimit: 25_000_000, linkedAt: new Date(Date.now() - 90 * 86400_000), lastSyncAt: new Date(Date.now() - 2 * 86400_000) },
    { id: 'ba3', userId: 'u2', name: 'Treasury GBP', bank: 'Barclays', accountType: 'checking', balance: 740_000, currency: 'GBP', provider: 'salt_edge', institutionName: 'Barclays', accountName: 'Treasury GBP', mask: '2231', mode: 'simulated', health: 'healthy', verified: true, purpose: ['source', 'destination'], dailyTransferLimit: 1_000_000, monthlyTransferLimit: 5_000_000, singleTransferLimit: 250_000, linkedAt: new Date(Date.now() - 60 * 86400_000), lastSyncAt: new Date() },
  ];

  for (const a of accounts) {
    await prisma.bankAccount.upsert({
      where: { id: a.id },
      create: a,
      update: { balance: a.balance, health: a.health, lastSyncAt: a.lastSyncAt },
    });
  }
  console.log(`  ✓ ${accounts.length} bank accounts`);

  // ── Sweep Rules ───────────────────────────────────────────────────────────

  const rules = [
    { id: 'r1', userId: 'u1', accountId: 'ba1', portfolioId: 'p1', name: 'Daily Excess Cash Sweep', threshold: 500_000, schedule: 'daily', timeOfDay: '18:00', active: true, autoCompound: false, minBalance: 250_000, maxSweepAmount: 500_000, retainBuffer: 250_000, riskTolerance: 'conservative', allocations: [{ portfolioId: 'p1', percent: 60 }, { portfolioId: 'p2', percent: 40 }], triggerType: 'threshold', weekdaysOnly: true, lastRunAt: new Date(Date.now() - 86400_000) },
    { id: 'r2', userId: 'u1', accountId: 'ba2', portfolioId: 'p4', name: 'NGN Weekly Reserve Sweep', threshold: 50_000_000, schedule: 'weekly', timeOfDay: '17:00', active: true, autoCompound: false, minBalance: 20_000_000, maxSweepAmount: 40_000_000, retainBuffer: 20_000_000, riskTolerance: 'moderate', allocations: [{ portfolioId: 'p4', percent: 100 }], triggerType: 'hybrid', weekdaysOnly: true, lastRunAt: new Date(Date.now() - 3 * 86400_000) },
  ];

  for (const r of rules) {
    await prisma.sweepRule.upsert({
      where: { id: r.id },
      create: r,
      update: { active: r.active, lastRunAt: r.lastRunAt },
    });
  }
  console.log(`  ✓ ${rules.length} sweep rules`);

  // ── Seed 30 days of sweep transactions ───────────────────────────────────

  const existingTxCount = await prisma.sweepTransaction.count({ where: { userId: 'u1' } });
  if (existingTxCount === 0) {
    const txs = [];
    for (let i = 30; i >= 1; i--) {
      const amount = 400_000 + ((i * 7919) % 23) * 15_000;
      const interest = Math.round(amount * 0.051 / 365 * 100) / 100;
      const sweptOut = new Date(Date.now() - i * 86400_000);
      sweptOut.setHours(18, 0, 0, 0);
      const returned = new Date(sweptOut.getTime() + 16 * 3600_000);
      txs.push({ id: `tx${i}`, userId: 'u1', ruleId: 'r1', accountId: 'ba1', portfolioId: 'p1', amount, interestAmount: interest, status: 'returned' as const, sweptOutAt: sweptOut, returnedAt: returned });
    }
    await prisma.sweepTransaction.createMany({ data: txs, skipDuplicates: true });
    console.log(`  ✓ ${txs.length} sweep transactions`);
  } else {
    console.log(`  ○ ${existingTxCount} sweep transactions already exist`);
  }

  // ── Platform Settings ─────────────────────────────────────────────────────

  await prisma.platformSetting.upsert({
    where: { key: 'global' },
    create: {
      key: 'global',
      value: {
        minSweepAmount: 1000,
        defaultReturnTime: 16,
        maintenanceWindow: 'Sunday 02:00–04:00 UTC',
        allowWeekendSweeps: false,
        api: { maxApiKeysPerUser: 10, maxWebhooksPerUser: 20, rateLimitPerMinute: 120 },
        security: { passwordMinLength: 8, requireUppercase: false, requireNumber: false, requireSymbol: false, maxFailedLogins: 5, lockoutMinutes: 30 },
        compliance: { kycProvider: 'manual', amlEnabled: true, sarThreshold: 10000 },
      },
    },
    update: {},
  });
  console.log('  ✓ Platform settings');

  console.log('\nSeed complete ✓');
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
