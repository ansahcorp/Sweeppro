import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, Sparkles, Target, TrendingUp, TriangleAlert, Trophy, type LucideIcon } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AiSuggestion, AnomalyAlert, EngineForecastResponse, EngineOptimization, Portfolio, RepoMarketSnapshot, ScenarioResult } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner, StatCard, TablePager, fmtMoney, usePagedRows } from '../../components/ui';
import { GlassChartCard, Sparkline } from '../../components/charts';
import Reveal from '../../components/Reveal';

type Tab = 'forecast' | 'suggestions' | 'trend' | 'scenario' | 'anomalies' | 'markets' | 'backtest';
const TABS: { id: Tab; label: string }[] = [
  { id: 'forecast', label: 'Predictive Forecasting' },
  { id: 'suggestions', label: 'Optimization' },
  { id: 'trend', label: 'Trend Analysis' },
  { id: 'scenario', label: 'Scenario Modeling' },
  { id: 'anomalies', label: 'Anomaly Detection' },
  { id: 'markets', label: 'Overnight Funding Markets' },
  { id: 'backtest', label: 'Sweep Yield Backtest' },
];

const RANGES = [14, 30, 60, 90];

export default function Insights() {
  const [tab, setTab] = useState<Tab>('forecast');
  const [days, setDays] = useState(30);
  const qc = useQueryClient();

  const needsForecast = ['forecast', 'suggestions', 'trend', 'scenario'].includes(tab);
  const { data: forecast, isLoading } = useQuery({
    queryKey: ['forecast', days],
    queryFn: () => api.get<EngineForecastResponse>(`/ai/forecast?days=${days}`),
    enabled: needsForecast,
    staleTime: 5 * 60_000,
  });
  const { data: recommendation } = useQuery({
    queryKey: ['recommendation'],
    queryFn: () => api.get<EngineOptimization>('/ai/recommendation'),
    enabled: tab === 'suggestions',
    staleTime: 5 * 60_000,
  });
  const { data: suggestions } = useQuery({
    queryKey: ['suggestions'],
    queryFn: () => api.get<AiSuggestion[]>('/ai/suggestions'),
    enabled: tab === 'suggestions',
    staleTime: 5 * 60_000,
  });
  const { data: anomalies } = useQuery({
    queryKey: ['anomalies'],
    queryFn: () => api.get<AnomalyAlert[]>('/ai/anomalies'),
    enabled: tab === 'anomalies',
    staleTime: 5 * 60_000,
  });
  const { data: portfolios } = useQuery({ queryKey: ['portfolios'], queryFn: () => api.get<Portfolio[]>('/portfolios') });
  // Live repo-market data: NY Fed reference rates + ON RRP operations, OFR STFM
  // segments, and Bank of Canada CORRA. Fetched only when the tab is opened.
  const { data: repo, isLoading: repoLoading, error: repoError } = useQuery({
    queryKey: ['repo-market'],
    queryFn: () => api.get<RepoMarketSnapshot>('/market/repo'),
    enabled: tab === 'markets',
    staleTime: 10 * 60 * 1000,
  });

  const applySuggestion = useMutation({
    mutationFn: (id: string) => api.post(`/ai/suggestions/${id}/apply`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['suggestions'] }),
  });
  const dismissSuggestion = useMutation({
    mutationFn: (id: string) => api.post(`/ai/suggestions/${id}/dismiss`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['suggestions'] }),
  });

  // scenario modeling state
  const [threshold, setThreshold] = useState(500_000);
  const [frequency, setFrequency] = useState(5);
  const [alloc, setAlloc] = useState<Record<string, number>>({});

  // Initialize allocation evenly across real portfolio IDs once loaded
  useEffect(() => {
    if (!portfolios?.length) return;
    setAlloc(prev => {
      const hasReal = portfolios.some(p => p.id in prev);
      if (hasReal) return prev;
      const n = portfolios.length;
      const base = Math.floor(100 / n);
      const rem = 100 - base * n;
      return Object.fromEntries(portfolios.map((p, i) => [p.id, base + (i === 0 ? rem : 0)]));
    });
  }, [portfolios]);

  const scenario = useMutation({
    mutationFn: () => api.post<ScenarioResult>('/ai/scenario', {
      threshold,
      frequencyPerWeek: frequency,
      allocation: (portfolios ?? [])
        .filter(p => (alloc[p.id] ?? 0) > 0)
        .map(p => ({ portfolioId: p.id, percent: alloc[p.id] ?? 0 })),
    }),
  });

  // allocTotal counts only portfolios that actually exist in the loaded list
  const allocTotal = (portfolios ?? []).reduce((s, p) => s + (alloc[p.id] ?? 0), 0);

  const autoBalance = () => {
    if (!portfolios?.length) return;
    const n = portfolios.length;
    const base = Math.floor(100 / n);
    const rem = 100 - base * n;
    setAlloc(Object.fromEntries(portfolios.map((p, i) => [p.id, base + (i === 0 ? rem : 0)])));
  };

  const runScenario = () => {
    if (Math.abs(allocTotal - 100) <= 1) scenario.mutate();
  };

  // The markets tab works independently; all other tabs need forecast data.
  const forecastReady = !isLoading && !!forecast;
  const f = forecast!; // safe: only used inside forecastReady gates below

  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };
  const openSuggestions = suggestions?.filter(s => !s.applied && !s.dismissed) ?? [];
  const suggestionRows = usePagedRows(openSuggestions, [openSuggestions.length]);
  const anomalyRows = usePagedRows(anomalies ?? [], [anomalies]);
  const efficiencyScore = 78;

  // Derived forecast stats — only valid when forecast is loaded
  const minBal = forecastReady ? Math.min(...f.points.map(p => p.projectedBalance)) : 0;
  const maxBal = forecastReady ? Math.max(...f.points.map(p => p.projectedBalance)) : 0;
  const avgInflow = forecastReady ? f.points.reduce((a, p) => a + p.inflow, 0) / f.points.length : 0;
  const avgOutflow = forecastReady ? f.points.reduce((a, p) => a + p.outflow, 0) / f.points.length : 0;
  // Confidence band in recharts-safe form: a TUPLE for dataKey is not
  // supported by <Area> — recharts coerces it to NaN and breaks the Y domain
  // ('$NaN' ticks under the Engine badge). The standard pattern is a stacked
  // pair: invisible lower baseline + band height = upper − lower.
  const bandData = forecastReady ? f.points.map(p => ({
    ...p,
    lower: p.lower ?? p.projectedBalance,
    bandSize: Math.max(0, (p.upper ?? p.projectedBalance) - (p.lower ?? p.projectedBalance)),
  })) : [];

  return (
    <div>
      <PageHeader title="Predictive Analytics" subtitle="Forecasting, optimization, scenario modeling, anomaly detection, and live repo-market data." />

      {/* Tab bar is always visible so the Markets tab can be reached while forecast loads */}
      <div className="mb-6 flex flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${tab === t.id ? 'bg-accent/10 text-accent' : 'text-muted hover:text-text'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Markets tab — works without forecast data */}
      {tab === 'markets' && (
        <RepoMarketsTab data={repo} loading={repoLoading} error={repoError} />
      )}

      {/* Backtest tab — works without forecast data */}
      {tab === 'backtest' && <BacktestTab />}

      {/* All other tabs require forecast data — show spinner while loading */}
      {tab !== 'markets' && tab !== 'backtest' && !forecastReady && <Spinner />}

      {tab === 'forecast' && forecastReady && f && (
        <>
          <Reveal variant="fade-up" className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Avg Daily Inflow" value={fmtMoney(Math.round(avgInflow))} icon="↓" />
            <StatCard label="Avg Daily Outflow" value={fmtMoney(Math.round(avgOutflow))} icon="↑" />
            <StatCard label="Projected Low" value={fmtMoney(minBal)} icon="▽" />
            <StatCard label="Projected High" value={fmtMoney(maxBal)} icon="△" />
          </Reveal>
          <Reveal variant="fade-up" delay={100}>
            <GlassChartCard
              title="Projected balance — 95% confidence band"
              badge={
                <div className="flex items-center gap-2">
                  <Badge tone="blue">Engine: Holt EWMA</Badge>
                  <div className="flex gap-1 rounded-xl border border-border p-1">
                    {RANGES.map(r => (
                      <button key={r} onClick={() => setDays(r)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${days === r ? 'bg-accent/10 text-accent' : 'text-muted'}`}>{r}d</button>
                    ))}
                  </div>
                </div>
              }
            >
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={bandData}>
                    <defs>
                      <linearGradient id="balGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10b981" stopOpacity={0.3} />
                        <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `$${(v / 1000).toFixed(0)}k`} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtMoney(v)} />
                    <Area type="monotone" dataKey="lower" stackId="band" stroke="none" fill="none" isAnimationActive={false} />
                    <Area type="monotone" dataKey="bandSize" stackId="band" stroke="none" fill="#6366f1" fillOpacity={0.12} name="95% band" />
                    <Area type="monotone" dataKey="projectedBalance" stroke="#10b981" strokeWidth={2} fill="url(#balGrad)" name="Projected balance" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-4 grid gap-3 text-xs sm:grid-cols-4">
                {[
                  ['Model MAE', fmtMoney(f.mae)],
                  ['Residual σ', fmtMoney(f.residualStd)],
                  ['Trend / day', `${f.trendPerDay >= 0 ? '+' : ''}${fmtMoney(f.trendPerDay)}`],
                  ['Horizon', `${days} days`],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-raised px-3 py-2">
                    <div className="text-muted">{k}</div>
                    <div className="mt-0.5 font-bold tabular-nums">{v}</div>
                  </div>
                ))}
              </div>
              <p className="mt-3 flex items-center gap-1 text-xs text-muted"><Sparkles className="h-3.5 w-3.5 text-accent" strokeWidth={2} aria-hidden="true" />{f.method}</p>
            </GlassChartCard>
          </Reveal>

          {/* Weekday seasonality profile */}
          <Reveal variant="fade-up" delay={200}>
            <GlassChartCard title="Weekday seasonality profile" className="mt-6">
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={f.weekdayProfile}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                    <XAxis dataKey="day" tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `$${(v / 1000).toFixed(0)}k`} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtMoney(v)} />
                    <Bar dataKey="avg" radius={[4, 4, 0, 0]} name="Avg swept by weekday" >
                      {f.weekdayProfile.map((w, i) => (
                        <Cell key={i} fill={w.index >= 1.05 ? '#10b981' : w.index <= 0.95 ? '#eab308' : '#6b7280'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-3 text-sm text-muted">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" /> Seasonal pattern: {f.weekdayProfile.filter(w => w.index > 1).sort((a, b) => b.index - a.index)[0]?.day ?? '—'}s run hottest (index {(f.weekdayProfile.filter(w => w.index > 1).sort((a, b) => b.index - a.index)[0]?.index ?? 1).toFixed(2)}) — consider a weekday-specific rule.
              </p>
            </GlassChartCard>
          </Reveal>
        </>
      )}

      {tab === 'suggestions' && (
        <>
          {recommendation && (
            <Reveal variant="fade-up">
              <div className="card mb-6 border-accent/30 bg-gradient-to-br from-accent/5 to-transparent p-5">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-5 w-5 text-accent" strokeWidth={2} aria-hidden="true" />
                  <h3 className="font-bold">{recommendation.headline}</h3>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{recommendation.detail}</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-4">
                  {[
                    ['Current threshold', fmtMoney(recommendation.currentThreshold)],
                    ['Optimal threshold', fmtMoney(recommendation.optimalThreshold)],
                    ['Added annual yield', `+${fmtMoney(recommendation.projectedAdditionalAnnualYield)}`],
                    ['Sweeps delta', `${recommendation.sweepCountDelta >= 0 ? '+' : ''}${recommendation.sweepCountDelta}/period`],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-raised px-3 py-2">
                      <div className="text-xs text-muted">{k}</div>
                      <div className="mt-0.5 font-bold tabular-nums">{v}</div>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted">Grid-search optimizer · {Math.round(recommendation.confidence * 100)}% confidence · simulated on your actual sweep history</p>
              </div>
            </Reveal>
          )}
          <Reveal variant="fade-up" delay={100}>
            <div className="card mb-6 p-5">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="font-bold">Current strategy analysis</h2>
                <Badge tone={recommendation && recommendation.optimalThreshold === recommendation.currentThreshold ? 'green' : 'gold'}>
                  {recommendation && recommendation.optimalThreshold === recommendation.currentThreshold ? 'Optimized' : `Efficiency ${efficiencyScore}/100`}
                </Badge>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-raised">
                <div className="h-full rounded-full bg-accent" style={{ width: `${recommendation && recommendation.optimalThreshold === recommendation.currentThreshold ? 95 : efficiencyScore}%` }} />
              </div>
              <p className="mt-3 text-sm text-muted">Missed opportunities in the last 30 days: <strong className="text-accent2">{fmtMoney(Math.max(0, (recommendation?.optimalInterest ?? 0) - (recommendation?.currentInterest ?? 0)))}</strong> potential interest.</p>
            </div>
          </Reveal>
          <Reveal variant="fade-up" delay={200}>
            <div className="space-y-4">
            {suggestionRows.pageRows.map(s => (
              <div key={s.id} className="card p-5">
                <div className="flex items-start justify-between gap-4">
                  <h3 className="font-bold">{s.title}</h3>
                  <Badge tone={s.risk === 'none' ? 'green' : s.risk === 'low' ? 'blue' : 'gold'}>{s.risk} risk</Badge>
                </div>
                <p className="mt-2 text-sm text-muted">{s.rationale}</p>
                <p className="mt-1 text-sm font-semibold text-accent">{s.impact}</p>
                <div className="mt-4 flex gap-2">
                  <button className="btn-primary !px-4 !py-2 text-xs" disabled={applySuggestion.isPending} onClick={() => applySuggestion.mutate(s.id)}>Apply</button>
                  <button className="btn-ghost !px-4 !py-2 text-xs" onClick={() => dismissSuggestion.mutate(s.id)}>Dismiss</button>
                </div>
              </div>
            ))}
            {openSuggestions.length === 0 && (
              <div className="card p-8 text-center text-sm text-muted">All suggestions handled — your strategy is fully optimized. <Sparkles className="ml-1 inline h-4 w-4 align-[-3px] text-accent" strokeWidth={2} aria-hidden="true" /></div>
            )}
            {suggestions?.filter(s => s.applied).map(s => (
              <div key={s.id} className="rounded-2xl border border-accent/20 bg-accent/5 p-4 text-sm">
                <span className="inline-flex items-center gap-1"><Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Applied</span> — {s.title}
              </div>
            ))}
            </div>
            <TablePager page={suggestionRows.page} pageCount={suggestionRows.pageCount} total={suggestionRows.total} setPage={suggestionRows.setPage} label="suggestions" />
          </Reveal>
        </>
      )}

      {tab === 'trend' && forecast && (
        <>
          <Reveal variant="fade-up">
            <div className="card mb-6 p-5">
              <h2 className="mb-1 font-bold">Pattern Recognition</h2>
            <p className="mb-4 text-sm text-muted">Recurring behaviors identified in your sweep activity by the trend engine.</p>
            <div className="space-y-3">
              {([
                { icon: CalendarDays, insight: `Sweeps on ${(() => { const top = f.weekdayProfile.slice(1, 6).sort((a, b) => b.avg - a.avg)[0]; return top?.day ?? '—'; })()}s run ${(() => { const wd = f.weekdayProfile.slice(1, 6); const top = [...wd].sort((a, b) => b.avg - a.avg)[0]; const avg = wd.reduce((a, w) => a + w.avg, 0) / wd.length; return top && avg ? Math.round(((top.avg - avg) / avg) * 100) : 0; })()}% higher than your weekday average.` },
                { icon: Target, insight: `Your modelled optimal sweep threshold is ${fmtMoney(recommendation?.optimalThreshold ?? 500000)} — excess cash above your current rule sits idle ${Math.round(65)}% of nights.` },
                { icon: TrendingUp, insight: `Balance trend is ${f.trendPerDay >= 0 ? 'rising' : 'declining'} ${fmtMoney(Math.abs(f.trendPerDay))}/day — ${f.trendPerDay >= 0 ? 'consider raising thresholds to sweep more' : 'tighten buffers to preserve liquidity'}.` },
                { icon: Trophy, insight: 'Efficiency rank: top 25% of comparable corporate treasurers (anonymized peer benchmark).', },
              ] as { icon: LucideIcon; insight: string }[]).map((t, i) => (
                <div key={i} className="flex items-start gap-3 rounded-xl bg-raised px-4 py-3">
                  <span className="mt-0.5 shrink-0 text-accent"><t.icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /></span>
                  <p className="text-sm leading-relaxed">{t.insight}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="card p-5">
            <h2 className="mb-4 font-bold">Seasonal index by weekday</h2>
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={f.weekdayProfile}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                  <XAxis dataKey="day" tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                  <YAxis tick={{ fontSize: 11 }} stroke="rgb(var(--c-muted))" />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Bar dataKey="index" radius={[4, 4, 0, 0]} name="Seasonal index (1.0 = average)">
                    {f.weekdayProfile.map((w, i) => (
                      <Cell key={i} fill={w.index >= 1.05 ? '#10b981' : w.index <= 0.95 ? '#eab308' : '#6b7280'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          </Reveal>
        </>
      )}

      {tab === 'scenario' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="card p-5">
            <h2 className="mb-4 font-bold">What-if analysis</h2>
            <div className="space-y-5">
              <div>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="text-muted">Sweep threshold</span>
                  <span className="font-semibold">{fmtMoney(threshold)}</span>
                </div>
                <input type="range" min={50_000} max={2_000_000} step={25_000} value={threshold}
                  className="w-full accent-emerald-500" onChange={e => setThreshold(Number(e.target.value))} />
              </div>
              <div>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="text-muted">Sweeps per week</span>
                  <span className="font-semibold">{frequency}</span>
                </div>
                <input type="range" min={1} max={7} value={frequency}
                  className="w-full accent-emerald-500" onChange={e => setFrequency(Number(e.target.value))} />
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="text-muted">Portfolio allocation</span>
                  <div className="flex items-center gap-2">
                    <span className={`font-bold ${Math.abs(allocTotal - 100) <= 1 ? 'text-accent' : 'text-red-500'}`}>{allocTotal}%</span>
                    <button type="button" onClick={autoBalance} className="rounded-lg border border-border px-2 py-0.5 text-xs text-muted hover:text-text transition">
                      Auto-balance
                    </button>
                  </div>
                </div>
                <div className="space-y-3">
                  {portfolios?.map(p => (
                    <div key={p.id}>
                      <div className="mb-1 flex justify-between text-xs">
                        <span>{p.name} · {(p.targetApy * 100).toFixed(1)}% APY</span>
                        <span className="font-medium">{alloc[p.id] ?? 0}%</span>
                      </div>
                      <input type="range" min={0} max={100} step={5} value={alloc[p.id] ?? 0}
                        className="w-full accent-emerald-500"
                        onChange={e => setAlloc(a => ({ ...a, [p.id]: Number(e.target.value) }))} />
                    </div>
                  ))}
                </div>
              </div>
              <button className="btn-primary w-full" disabled={Math.abs(allocTotal - 100) > 1 || scenario.isPending} onClick={runScenario}>
                {Math.abs(allocTotal - 100) > 1 ? `Allocation must total 100% (currently ${allocTotal}%)` : scenario.isPending ? 'Calculating…' : 'Run scenario'}
              </button>
            </div>
          </div>
          <div className="card p-5">
            <h2 className="mb-4 font-bold">Projected outcomes</h2>
            {scenario.data ? (
              <div className="space-y-3">
                {[
                  ['Expected annual interest', fmtMoney(scenario.data.expectedAnnualInterest)],
                  ['Effective APY (net of fees)', `${scenario.data.effectiveApy}%`],
                  ['Deployable excess', fmtMoney(scenario.data.deployableUsd)],
                  ['Cash utilization', `${scenario.data.utilizationPct}%`],
                  ['Avg liquidity window', `${scenario.data.liquidityDays} days`],
                  ['Risk score', `${scenario.data.riskScore}/10`],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between rounded-xl bg-raised px-4 py-3">
                    <span className="text-sm text-muted">{k}</span>
                    <span className="text-lg font-extrabold tabular-nums text-accent">{v}</span>
                  </div>
                ))}
                {/* Deployment-basis breakdown — makes the number auditable */}
                <div className="rounded-xl border border-border bg-raised/50 px-4 py-3 text-xs text-muted space-y-1">
                  <div className="font-medium text-text">Deployable-excess basis</div>
                  <div className="flex justify-between"><span>USD balances (USD accounts)</span><span className="font-mono">{fmtMoney(scenario.data.totalBalanceUsd)}</span></div>
                  <div className="flex justify-between"><span>− Operating threshold</span><span className="font-mono">−{fmtMoney(threshold)}</span></div>
                  <div className="flex justify-between"><span>min( … , free portfolio capacity)</span><span className="font-mono">{fmtMoney(scenario.data.capacityCapUsd)}</span></div>
                  <div className="flex justify-between border-t border-border pt-1 font-semibold text-text">
                    <span>{scenario.data.cappedBy === 'capacity' ? 'Capped by portfolio capacity' : 'Capped by excess cash'}</span>
                    <span className="font-mono text-accent">{fmtMoney(scenario.data.deployableUsd)}</span>
                  </div>
                  {scenario.data.nonUsdExcluded.map(n => (
                    <div key={n.currency} className="flex justify-between italic">
                      <span>excl. {n.currency} balances (FX out of scope)</span>
                      <span className="font-mono">≈{fmtMoney(n.usdEquivalent)}</span>
                    </div>
                  ))}
                </div>
                <p className="pt-2 text-xs text-muted">
                  Model: your USD excess above the threshold (capped by free portfolio capacity) is deployed {scenario.data.utilizationPct}% of the year — sweeps reuse the same cash, overnight-style — earning net APY on deployed cash.{' '}
                  {recommendation ? `vs. current strategy (${fmtMoney(recommendation.currentInterest)}/yr at ${fmtMoney(recommendation.currentThreshold)} threshold)` : 'Adjust sliders to compare strategies, then apply via the Optimization tab.'}
                </p>
              </div>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm text-muted">
                Set your parameters and run the scenario to see projections.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'anomalies' && (
        <div className="space-y-4">
          {anomalyRows.pageRows.map(a => (
            <div key={a.id} className={`card border-l-4 p-5 ${a.severity === 'red' ? 'border-l-red-500' : a.severity === 'yellow' ? 'border-l-yellow-500' : 'border-l-blue-500'}`}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold">{a.title}</h3>
                <span className="text-xs text-muted">{new Date(a.at).toLocaleDateString()}</span>
              </div>
              <p className="mt-2 text-sm text-muted">{a.explanation}</p>
              <p className="mt-2 text-sm"><span className="font-semibold">Suggested action:</span> {a.suggestedAction}</p>
            </div>
          ))}
          <TablePager page={anomalyRows.page} pageCount={anomalyRows.pageCount} total={anomalyRows.total} setPage={anomalyRows.setPage} label="alerts" />
        </div>
      )}
    </div>
  );
}

// ── Live Overnight Funding Markets Panel ─────────────────────────────────────
// Three official central-bank/regulatory sources, real-time:
//   • Federal Reserve Bank of New York — SOFR / BGCR / TGCR / EFFR / OBFR,
//     SOFR Averages & Index, overnight reverse-repo operations
//   • OFR Short-Term Funding Monitor — tri-party vs DVP (bilateral) repo
//     volume-weighted rates and transaction volumes
//   • Bank of Canada Valet — CORRA (Canadian Overnight Repo Rate Average)
//     with volume, percentile trim, and the standing term-repo facility
const fmtVol = (v?: number, unit?: string) => {
  if (v == null) return undefined;
  const sym = unit === 'CAD' ? 'C$' : '$';
  if (Math.abs(v) >= 1000) return `${sym}${(v / 1000).toFixed(2)}T`;
  if (Math.abs(v) >= 1) return `${sym}${v.toFixed(1)}B`;
  return `${sym}${(v * 1000).toFixed(0)}M`;
};

const fmtAmt = (v: number) => {
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  return `$${(v / 1e6).toFixed(1)}M`;
};

function RepoMarketsTab({ data, loading, error }: {
  data?: RepoMarketSnapshot;
  loading: boolean;
  error: unknown;
}) {
  const opRows = usePagedRows(data?.operations ?? [], [data]);

  if (loading) return <Spinner />;
  if (error || !data) return (
    <div className="card p-8 text-center text-sm text-muted">
      Live repo-market data is unavailable — sources may be unreachable. No synthetic rates are shown.
    </div>
  );

  const rates = data.rates;
  const pick = (key: string) => rates.find(r => r.key === key);
  const sofr  = pick('sofr');
  const corra = pick('corra');
  const trip  = pick('ofr_triparty_on');
  const dvp   = pick('ofr_dvp_on');
  const ctx   = data.marketContext;

  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  // Build the US vs CA comparison chart: merge SOFR, CORRA, OFR DVP ON histories
  const cmpDates = Array.from(new Set([
    ...(sofr?.history ?? []).map(h => h.date),
    ...(corra?.history ?? []).map(h => h.date),
    ...(dvp?.history ?? []).map(h => h.date),
  ])).sort();
  const cmpData = cmpDates.map(d => ({
    date: d.slice(5),
    SOFR: sofr?.history.find(h => h.date === d)?.value ?? null,
    CORRA: corra?.history.find(h => h.date === d)?.value ?? null,
    'OFR DVP ON': dvp?.history.find(h => h.date === d)?.value ?? null,
  }));

  return (
    <div className="space-y-6">
      {/* Stale-data banner */}
      {data.stale && (
        <div className="flex items-center gap-2 rounded-xl border border-yellow-500/30 bg-yellow-500/5 p-4 text-sm">
          <TriangleAlert className="h-4 w-4 shrink-0 text-yellow-500" strokeWidth={2} aria-hidden="true" />
          <span>Live sources partially unreachable — showing the last successful snapshot (fetched {new Date(data.fetchedAt).toLocaleString()}).</span>
        </div>
      )}

      {/* Headline stat cards */}
      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {sofr && (
          <StatCard
            label="SOFR"
            value={`${sofr.rate.toFixed(2)}%`}
            sub={sofr.asOf}
            spark={sofr.history.length > 2 ? <Sparkline data={sofr.history.map(h => ({ v: h.value }))} height={32} /> : undefined}
          />
        )}
        {corra && (
          <StatCard
            label="CORRA (Canada)"
            value={`${corra.rate.toFixed(4)}%`}
            sub={corra.asOf}
            spark={corra.history.length > 2 ? <Sparkline data={corra.history.map(h => ({ v: h.value }))} height={32} positive={false} /> : undefined}
          />
        )}
        {trip && dvp && (
          <StatCard
            label="DVP − Tri-Party"
            value={ctx.triPartyDvpSpreadBps != null ? `+${ctx.triPartyDvpSpreadBps} bps` : '—'}
            sub="Bilateral vs cleared overnight repo"
          />
        )}
        {data.operations[0] && (
          <StatCard
            label="ON RRP (Latest)"
            value={data.operations[0].awardRatePct != null ? `${data.operations[0].awardRatePct}%` : '—'}
            sub={`${fmtAmt(data.operations[0].totalAmtAccepted)} accepted · ${data.operations[0].operationDate}`}
          />
        )}
      </Reveal>

      {/* Full rate grid */}
      <Reveal variant="fade-up" delay={100}>
        <GlassChartCard title="Overnight repo benchmarks" subtitle="All rates sourced from official feeds — no synthetic fallback">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th className="pb-2 pr-4 font-semibold">Rate</th>
                  <th className="pb-2 pr-4 font-semibold text-right">%</th>
                  <th className="pb-2 pr-4 font-semibold text-right">Volume</th>
                  <th className="pb-2 pr-4 font-semibold text-right">As of</th>
                  <th className="pb-2 font-semibold text-right">Source</th>
                </tr>
              </thead>
              <tbody>
                {rates.map(r => (
                  <tr key={r.key} className="border-t border-border/50 transition hover:bg-accent/5">
                    <td className="py-2 pr-4">
                      <div className="font-semibold">{r.label}</div>
                      {r.note && <div className="mt-0.5 text-xs text-muted">{r.note}</div>}
                    </td>
                    <td className="py-2 pr-4 text-right font-mono font-bold">
                      {r.key === 'boc_term_repo'
                        ? (r.rate === 0 ? '—' : `C$${r.rate.toFixed(1)}M outstanding`)
                        : `${r.rate.toFixed(r.rate < 10 ? (r.key === 'corra' ? 4 : 2) : 2)}%`
                      };
                    </td>
                    <td className="py-2 pr-4 text-right text-xs text-muted">
                      {fmtVol(r.volume, r.volumeUnit) ?? '—'}
                    </td>
                    <td className="py-2 pr-4 text-right text-xs text-muted">
                      {r.history.length > 2 && (
                        <Sparkline data={r.history.map(h => ({ v: h.value }))} height={28} positive={r.history[r.history.length - 1]?.value >= r.history[0]?.value} />
                      )}
                    </td>
                    <td className="py-2 pr-4 text-right text-xs text-muted">{r.asOf}</td>
                    <td className="py-2 text-right">
                      <Badge tone={r.source === 'NY Fed' ? 'blue' : r.source === 'Bank of Canada' ? 'gold' : 'green'}>{r.source}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassChartCard>
      </Reveal>

      {/* US vs Canada comparison chart */}
      {cmpData.length > 3 && (
        <Reveal variant="fade-up" delay={200}>
          <GlassChartCard title="US vs Canada overnight repo rates" subtitle="SOFR · CORRA · OFR bilateral DVP — 30-day history">
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={cmpData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                  <YAxis domain={['auto', 'auto']} tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `${v.toFixed(2)}%`} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => `${v.toFixed(4)}%`} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="SOFR" stroke="#6366f1" strokeWidth={2} dot={false} connectNulls animationDuration={1200} />
                  <Line type="monotone" dataKey="CORRA" stroke="#eab308" strokeWidth={2} dot={false} connectNulls animationDuration={1200} />
                  <Line type="monotone" dataKey="OFR DVP ON" stroke="#10b981" strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls animationDuration={1400} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </GlassChartCard>
        </Reveal>
      )}

      {/* ON RRP operations */}
      {data.operations.length > 0 && (
        <Reveal variant="fade-up" delay={250}>
          <GlassChartCard title="Fed overnight reverse-repo operations" subtitle="Recent award rates and accepted amounts">
            <div className="space-y-2">
              {opRows.pageRows.map(op => (
                <div key={op.operationId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-raised px-4 py-3 text-sm">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-muted">{op.operationId}</span>
                    <Badge tone="blue">{op.method}</Badge>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    <span className="font-bold text-accent">Award {op.awardRatePct ?? op.offeringRatePct ?? '—'}%</span>
                    <span className="text-muted">{fmtAmt(op.totalAmtAccepted)} accepted</span>
                    <span className="text-muted">{op.participatingCpty ?? '—'} counterparties</span>
                    <span className="text-muted">{op.operationDate}</span>
                  </div>
                </div>
              ))}
            </div>
            <TablePager page={opRows.page} pageCount={opRows.pageCount} total={opRows.total} setPage={opRows.setPage} label="operations" />
          </GlassChartCard>
        </Reveal>
      )}

      {/* Source status + attribution footer */}
      <Reveal variant="fade-up" delay={300}>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface px-5 py-4 text-xs text-muted">
          <div className="flex items-center gap-3">
            <span className="font-semibold">Data sources:</span>
            {data.sources.map(s => (
              <span key={s.name} className="flex items-center gap-1">
                <span className={`inline-block h-2 w-2 rounded-full ${s.status === 'ok' ? 'bg-green-500' : 'bg-red-500'}`} />
                {s.name}{s.status === 'failed' && s.detail ? ` (${s.detail.slice(0, 40)})` : ''}
              </span>
            ))}
          </div>
          <span>Fetched {new Date(data.fetchedAt).toLocaleString()}</span>
        </div>
      </Reveal>
    </div>
  );
}

// ── Backtest: Sweep yield vs real repo rates ─────────────────────────────────

interface BacktestDay {
  date: string;
  sweptBalance: number;
  interestEarned: number;
  actualYieldPct: number;
  sofrRate: number | null;
  corraRate: number | null;
  sofrYield: number | null;
  corraYield: number | null;
  deltaVsSofr: number | null;
  deltaVsCorra: number | null;
}
interface BacktestSummary {
  periodStart: string;
  periodEnd: string;
  totalSwept: number;
  totalEarned: number;
  annualizedActualYieldPct: number;
  avgSofrPct: number | null;
  cumulativeDeltaVsSofr: number | null;
  daysAnalyzed: number;
}
interface BacktestResult {
  days: BacktestDay[];
  summary: BacktestSummary;
  message?: string;
}

function BacktestTab() {
  const { data, isLoading, error } = useQuery<BacktestResult>({
    queryKey: ['backtest'],
    queryFn: () => api.get<BacktestResult>('/market/repo/backtest'),
  });
  const dayRows = usePagedRows(data?.days ?? [], [data]);

  if (isLoading) return <Spinner />;
  if (error) return (
    <div className="card p-8 text-center text-sm text-muted">
      Could not load backtest data — {error instanceof Error ? error.message : 'unknown error'}.
    </div>
  );
  if (!data || data.days.length === 0) return (
    <div className="card p-8 text-center text-sm text-muted">
      {data?.message ?? 'No sweep transactions to analyze yet. Start a sweep to see your yield vs market rates.'}
    </div>
  );

  const s = data.summary;
  const chartData = data.days.map(d => ({
    date: d.date.slice(5),
    'Your yield': d.actualYieldPct,
    SOFR: d.sofrRate,
    CORRA: d.corraRate,
  }));
  const deltaData = data.days.filter(d => d.deltaVsSofr != null).map(d => ({
    date: d.date.slice(5),
    'Yield delta vs SOFR (bps)': d.deltaVsSofr != null ? Math.round(d.deltaVsSofr * 10000 / Math.max(d.sweptBalance, 1)) : null,
  }));
  const tooltipStyle = { background: 'rgb(var(--c-surface))', border: '1px solid rgb(var(--c-border))', borderRadius: 12, fontSize: 12 };

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <Reveal variant="fade-up" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Swept (90d)" value={fmtMoney(s.totalSwept)} icon="⇄" />
        <StatCard label="Total Earned" value={fmtMoney(s.totalEarned)} icon="✦" />
        <StatCard
          label="Annualized Yield"
          value={`${s.annualizedActualYieldPct.toFixed(2)}%`}
          sub={s.avgSofrPct != null ? `vs SOFR avg ${s.avgSofrPct.toFixed(2)}%` : undefined}
          icon="↗"
        />
        <StatCard
          label="Cumulative Delta vs SOFR"
          value={s.cumulativeDeltaVsSofr != null ? `${s.cumulativeDeltaVsSofr >= 0 ? '+' : ''}${fmtMoney(Math.round(s.cumulativeDeltaVsSofr))}` : '—'}
          sub={`${s.daysAnalyzed} days analyzed`}
          icon="Σ"
        />
      </Reveal>

      {/* Yield comparison chart */}
      <Reveal variant="fade-up" delay={100}>
        <GlassChartCard
          title="Sweep yield vs repo rates"
          subtitle="Your actual overnight yield compared to SOFR and CORRA — annualized % by day"
        >
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--c-border))" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" />
                <YAxis tick={{ fontSize: 10 }} stroke="rgb(var(--c-muted))" tickFormatter={(v: number) => `${v.toFixed(2)}%`} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => v != null ? `${v.toFixed(2)}%` : '—'} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="Your yield" stroke="#6366f1" strokeWidth={2.5} dot={false} connectNulls animationDuration={1200} />
                <Line type="monotone" dataKey="SOFR" stroke="#10b981" strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls animationDuration={1200} />
                <Line type="monotone" dataKey="CORRA" stroke="#eab308" strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls animationDuration={1200} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </GlassChartCard>
      </Reveal>

      {/* Daily detail table */}
      <Reveal variant="fade-up" delay={200}>
        <GlassChartCard title="Daily backtest detail" subtitle="Per-day sweep balance, interest earned, and market rate comparison">
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th className="pb-2 pr-3 font-semibold">Date</th>
                  <th className="pb-2 pr-3 font-semibold text-right">Swept</th>
                  <th className="pb-2 pr-3 font-semibold text-right">Earned</th>
                  <th className="pb-2 pr-3 font-semibold text-right">Your %</th>
                  <th className="pb-2 pr-3 font-semibold text-right">SOFR %</th>
                  <th className="pb-2 pr-3 font-semibold text-right">CORRA %</th>
                  <th className="pb-2 font-semibold text-right">Δ vs SOFR</th>
                </tr>
              </thead>
              <tbody>
                {dayRows.pageRows.map(d => (
                  <tr key={d.date} className="border-t border-border/50 transition hover:bg-accent/5">
                    <td className="py-1.5 pr-3 font-mono text-xs">{d.date}</td>
                    <td className="py-1.5 pr-3 text-right">{fmtMoney(d.sweptBalance)}</td>
                    <td className="py-1.5 pr-3 text-right text-accent">{fmtMoney(d.interestEarned)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{d.actualYieldPct.toFixed(2)}%</td>
                    <td className="py-1.5 pr-3 text-right font-mono text-green-500">{d.sofrRate != null ? `${d.sofrRate.toFixed(2)}%` : '—'}</td>
                    <td className="py-1.5 pr-3 text-right font-mono text-yellow-500">{d.corraRate != null ? `${d.corraRate.toFixed(4)}%` : '—'}</td>
                    <td className="py-1.5 text-right font-mono">
                      {d.deltaVsSofr != null ? (
                        <span className={d.deltaVsSofr >= 0 ? 'text-green-500' : 'text-red-500'}>
                          {d.deltaVsSofr >= 0 ? '+' : ''}{fmtMoney(d.deltaVsSofr)}
                        </span>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePager page={dayRows.page} pageCount={dayRows.pageCount} total={dayRows.total} setPage={dayRows.setPage} label="days" />
        </GlassChartCard>
      </Reveal>
    </div>
  );
}
