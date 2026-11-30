import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { BillingInfo, FeaturesResponse, Plan } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, fmtMoney, usePagedRows } from '../../components/ui';
import { Area, Bar, Line, ResponsiveContainer, Tooltip, ComposedChart } from 'recharts';
import { GlassChartCard, GlassTooltip } from '../../components/charts';

const SHARE_TIERS = [
  { range: '$100k – $999k', share: 50 },
  { range: '$1M – $10M', share: 40 },
  { range: '$10M+', share: 30 },
];

export default function Billing() {
  const qc = useQueryClient();
  const { data: billing, isLoading } = useQuery({ queryKey: ['billing'], queryFn: () => api.get<BillingInfo>('/billing') });
  const { data: featureInfo } = useQuery({ queryKey: ['features'], queryFn: () => api.get<FeaturesResponse>('/features'), staleTime: 60_000 });
  const [changeModal, setChangeModal] = useState(false);

  const changePlan = useMutation({
    mutationFn: (planId: string) => api.post<BillingInfo>('/billing/plan', { planId }),
    onSuccess: () => { setChangeModal(false); qc.invalidateQueries({ queryKey: ['billing'] }); },
  });

  // Chart data — interest earned vs SweepPro's share, by day, from the real
  // interest statement.
  const interestTrend = useMemo(() => {
    const byDay = new Map<string, { day: string; interest: number; fee: number }>();
    for (const f of billing?.recentFees ?? []) {
      const day = f.date.slice(0, 10);
      const e = byDay.get(day) ?? { day, interest: 0, fee: 0 };
      e.interest += f.interest; e.fee += f.fee;
      byDay.set(day, e);
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  }, [billing]);

  // Hook stays unconditional: page the statement before the loading
  // short-circuit so the hook count is identical across renders.
  const statement = usePagedRows(billing?.recentFees ?? [], [billing?.recentFees.length]);

  if (isLoading || !billing) return <Spinner />;

  const plans: Plan[] = [
    { id: 'core', name: 'Core', feePct: 0, features: ['Unlimited sweep rules', 'Overnight money-market portfolios', 'Bank links via Plaid, Salt Edge & Mono', 'Real-time monitoring', 'Email support'] },
    { id: 'professional', name: 'Professional', feePct: 0, features: ['Everything in Core', 'Multi-portfolio allocation (bonds & credit)', 'Predictive forecasting engine', 'Threshold optimizer & anomaly detection', 'Wallet operations (send, convert, escrow)', 'Priority support'] },
    { id: 'enterprise', name: 'Enterprise', feePct: 0, features: ['Everything in Professional', 'Custom portfolio mandates', 'Dedicated liquidity manager', 'API access & webhooks', 'SLA guarantee & white-glove onboarding'] },
  ];
  const current = plans.find(p => p.id === billing.plan.id) ?? plans[1];

  return (
    <div>
      <PageHeader
        title="Billing"
        subtitle={`Share of interest earned · ${current.name} Plan`}
        action={<button className="btn-primary" onClick={() => setChangeModal(true)}>Change plan</button>}
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Blended Share Rate" value={`${billing.blendedSharePct.toFixed(2)}%`} sub="Of interest earned, MTD" icon="◫" />
        <StatCard label="Interest Earned (MTD)" value={fmtMoney(billing.interestThisMonth, 'USD', 2)} sub="Across settled sweeps" icon="⇄" />
        <StatCard label="SweepPro Fee (MTD)" value={fmtMoney(billing.feesThisMonth, 'USD', 2)} sub="Our share of that interest" icon="◈" />
        <StatCard label="Interest You Kept" value={fmtMoney(billing.keptThisMonth, 'USD', 2)} sub="Yours after our share" icon="≑" />
      </div>

      {/* Share tiers */}
      <div className="card mt-6 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-bold">Your share by sweep size</h2>
            <p className="mt-1 text-sm text-muted">Larger sweeps earn a lower share rate. The rate is locked when each sweep is placed.</p>
            <div className="mt-4 space-y-2">
              {SHARE_TIERS.map(t => (
                <div key={t.range} className="flex items-center justify-between rounded-[10px] border border-border px-4 py-2.5 text-sm">
                  <span className="font-semibold">{t.range}</span>
                  <span className="font-bold text-accent">{t.share}% share</span>
                </div>
              ))}
            </div>
          </div>
          <div className="max-w-xs rounded-[10px] bg-raised p-4 text-xs text-muted">
            <div className="mb-2 font-semibold text-text">How pricing works</div>
            We only get paid when your cash does. Our share applies to interest actually
            credited at settlement — a sweep that returns principal only costs nothing,
            and a sweep that earns no interest costs nothing. Wallet transfers, bank
            connections and principal are always free.
          </div>
        </div>
      </div>

      {/* Plan features */}
      <div className="card mt-6 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold">{current.name} Plan</h2>
              <Badge tone="green">Active</Badge>
            </div>
            <div className="mt-1 text-sm text-muted">Plans gate feature access — pricing is the interest share above, identical on every plan</div>
            <ul className="mt-3 space-y-1 text-sm">
              {current.features.map(f => (
                <li key={f} className="flex items-center gap-2"><Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2.5} aria-hidden="true" />{f}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Feature availability (live from /api/features — admin toggles apply here) */}
      {featureInfo && (
        <div className="card mt-6 p-5">
          <h2 className="font-bold">Feature availability</h2>
          <p className="mt-1 text-sm text-muted">Enabled features on your {featureInfo.planName} plan. Disabled features return “not available on your plan” if you try to use them.</p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {featureInfo.features.map(f => (
              <div key={f.key} className="flex items-center justify-between gap-3 rounded-[10px] border border-border px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">{f.label}</div>
                  <div className="truncate text-xs text-muted">{f.description}</div>
                </div>
                <Badge tone={f.enabled ? 'green' : 'red'}>{f.enabled ? 'Enabled' : 'Disabled'}</Badge>
              </div>
            ))}
          </div>
        </div>
      )}

      {interestTrend.length > 1 && (
        <div className="mt-6">
          <GlassChartCard title="Interest earned vs our share" subtitle={`Daily · last ${interestTrend.length} days of statement activity`}>
            <div style={{ height: 240 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={interestTrend} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                  <defs>
                    <linearGradient id="intVol" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-accent))" stopOpacity={0.32} />
                      <stop offset="100%" stopColor="rgb(var(--c-accent))" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <Tooltip content={<GlassTooltip money />} cursor={{ fill: 'rgb(var(--c-border) / 0.25)' }} />
                  <Area yAxisId="int" type="monotone" dataKey="interest" name="Interest earned" stroke="rgb(var(--c-accent))" strokeWidth={2.5} fill="url(#intVol)" animationDuration={1000} />
                  <Bar yAxisId="fee" dataKey="fee" name="SweepPro share" fill="rgb(var(--c-accent2))" fillOpacity={0.5} radius={[3, 3, 0, 0]} animationDuration={1200} />
                  <Line yAxisId="fee" type="monotone" dataKey="fee" name="Share trend" stroke="rgb(var(--c-warn))" strokeWidth={2} dot={false} animationDuration={1400} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </div>
      )}

      {/* Interest statement */}
      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-border px-5 py-4 font-bold">Interest statement — settled sweeps</div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr><Th>Date</Th><Th>Sweep</Th><Th>Amount</Th><Th>Share</Th><Th>Interest</Th><Th>Our fee</Th><Th>You keep</Th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {statement.pageRows.map(f => (
                <tr key={f.id}>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(f.date)}</Td>
                  <Td className="tabular-nums text-xs">{f.sweepId}</Td>
                  <Td className="font-semibold">{fmtMoney(f.volume)}</Td>
                  <Td className="text-muted">{f.sharePct.toFixed(0)}%</Td>
                  <Td>{fmtMoney(f.interest, 'USD', 2)}</Td>
                  <Td className="font-semibold text-accent2">{fmtMoney(f.fee, 'USD', 2)}</Td>
                  <Td className="font-semibold text-accent">{fmtMoney(f.net, 'USD', 2)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={statement.page} pageCount={statement.pageCount} total={statement.total} setPage={statement.setPage} label="sweep records" />
      </div>

      {/* Payment methods */}
      <div className="card mt-6 p-5">
        <h2 className="mb-3 font-bold">Settlement method</h2>
        <div className="space-y-2">
          {billing.cards.map(c => (
            <div key={c.id} className="flex items-center justify-between rounded-[10px] bg-raised px-4 py-3 text-sm">
              <div className="flex items-center gap-3">
                <span className="rounded-lg bg-surface px-2.5 py-1 text-xs font-bold">{c.brand}</span>
                <span className="tabular-nums">•••• {c.last4}</span>
                <span className="text-muted">exp {c.exp}</span>
              </div>
              {c.primary && <Badge tone="green">Primary</Badge>}
            </div>
          ))}
        </div>
      </div>

      {/* Plan switcher */}
      <Modal open={changeModal} onClose={() => setChangeModal(false)} title="Choose your plan">
        <div className="space-y-3">
          {plans.map(p => (
            <div key={p.id} className={`rounded-[10px] border p-4 ${p.id === current.id ? 'border-accent bg-accent/5' : 'border-border'}`}>
              <div className="flex items-center justify-between">
                <div className="font-bold">{p.name}</div>
                <div className="text-xs font-semibold text-muted">share of interest</div>
              </div>
              <ul className="mt-2 space-y-1 text-xs text-muted">
                {p.features.map(f => <li key={f} className="flex items-start gap-1.5"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.5} aria-hidden="true" />{f}</li>)}
              </ul>
              {p.id === current.id ? (
                <div className="mt-3 text-center text-xs font-bold text-accent">Current plan</div>
              ) : (
                <button className="btn-primary mt-3 w-full !py-2 text-xs" disabled={changePlan.isPending}
                  onClick={() => changePlan.mutate(p.id)}>
                  Switch to {p.name}
                </button>
              )}
            </div>
          ))}
          <p className="text-center text-xs text-muted">Plans change feature access only — the interest share is identical on every plan.</p>
        </div>
      </Modal>
    </div>
  );
}
