// SweepPro predictive & forecasting engines.
// Every computation derives exclusively from the user's actual sweep history.
//
//  • Damped Holt linear-trend EWMA (Gardner & McKenzie 1985)
//    α=0.35, β=0.12, φ=0.97 — the damping factor constrains long-horizon
//    extrapolation to a constant rather than a diverging straight line.
//    Initialised via OLS linear regression over the first min(10,n) points.
//  • Widening Gaussian confidence bands: σ_ε × √h × 1.96
//  • Day-over-day decomposition for inflow / outflow (no synthetic noise)
//  • Weekday seasonality profiler (UTC-safe date parsing)
//  • Grid-search threshold optimiser with daily compound interest simulation
//  • Modified Z-score anomaly detector on a rolling 60-transaction window

import type { SweepTransaction } from '@sweeppro/shared';
import { CONFIG } from './config.js';

export interface DailyPoint { date: string; value: number }

/** Aggregate transactions to a daily series, carrying the last known value forward on gap days. */
export function dailySeries(
  txs: SweepTransaction[],
  key: 'amount' | 'interestAmount' = 'amount',
): DailyPoint[] {
  if (txs.length === 0) return [];
  const byDay = new Map<string, number>();
  for (const t of txs) {
    const d = t.sweptOutAt.slice(0, 10);
    // Number() coerces Prisma Decimal instances and Decimal-as-string values
    // (plain() round-trips) — `+` on a string would concatenate, not add.
    byDay.set(d, (byDay.get(d) ?? 0) + Number(t[key]));
  }
  const days = [...byDay.keys()].sort();
  const out: DailyPoint[] = [];
  let carry = byDay.get(days[0])!;
  const start = new Date(days[0]).getTime();
  const end   = new Date(days[days.length - 1]).getTime();
  for (let ms = start; ms <= end; ms += 86400_000) {
    const d = new Date(ms).toISOString().slice(0, 10);
    if (byDay.has(d)) carry = byDay.get(d)!;
    out.push({ date: d, value: carry });
  }
  return out;
}

// ── Sample statistics ─────────────────────────────────────────────────────────

function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, x) => a + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1));
}

// ── OLS linear regression — used to initialise Holt level and trend ───────────

function ols(ys: number[]): { intercept: number; slope: number } {
  const n = ys.length;
  if (n < 2) return { intercept: ys[0] ?? 0, slope: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += ys[i]; sxx += i * i; sxy += i * ys[i]; }
  const denom = n * sxx - sx * sx;
  if (denom === 0) return { intercept: ys[0], slope: 0 };
  const slope     = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  return { intercept, slope };
}

// ── Damped Holt linear-trend exponential smoothing ───────────────────────────
//
// State equations (Gardner & McKenzie 1985):
//   l_t = α · y_t + (1−α)(l_{t-1} + φ · b_{t-1})
//   b_t = β · (l_t − l_{t-1}) + (1−β) · φ · b_{t-1}
//
// h-step-ahead point forecast:
//   ŷ_{t+h} = l_t + b_t · Σ_{j=1}^{h} φ^j
//            = l_t + b_t · φ(1−φ^h)/(1−φ)   [when φ ≠ 1]

interface HoltFit {
  level: number;
  trend: number;
  phi: number;
  residuals: number[];
}

function holtFit(
  series: number[],
  alpha = CONFIG.forecast.holt.alpha,
  beta  = CONFIG.forecast.holt.beta,
  phi   = CONFIG.forecast.holt.phi,
): HoltFit {
  if (series.length === 0) return { level: 0, trend: 0, phi, residuals: [] };
  if (series.length === 1) return { level: series[0], trend: 0, phi, residuals: [] };

  // Initialise from OLS over the first ≤N observations for stability
  const initN = Math.min(CONFIG.forecast.olsInitWindow, series.length);
  const { intercept, slope } = ols(series.slice(0, initN));
  let level = intercept;
  let trend = slope;

  const residuals: number[] = [];
  for (let i = 1; i < series.length; i++) {
    const yhat = level + phi * trend;       // one-step-ahead forecast
    residuals.push(series[i] - yhat);
    const prevLevel = level;
    level = alpha * series[i] + (1 - alpha) * (level + phi * trend);
    trend = beta  * (level - prevLevel) + (1 - beta) * phi * trend;
  }
  return { level, trend, phi, residuals };
}

// ── Inflow / outflow decomposition ────────────────────────────────────────────
//
// Without a separate credit/debit ledger we approximate inflows and outflows
// from day-over-day changes in the sweep-amount series.  Positive Δ days
// represent net inflow; negative Δ days represent net outflow.

interface FlowStats { meanInflow: number; meanOutflow: number }

function flowStats(series: DailyPoint[]): FlowStats {
  const inflows: number[] = [], outflows: number[] = [];
  for (let i = 1; i < series.length; i++) {
    const delta = series[i].value - series[i - 1].value;
    if (delta > 0) inflows.push(delta);
    else if (delta < 0) outflows.push(-delta);
  }
  const avg = (xs: number[]) => xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0;
  return { meanInflow: avg(inflows), meanOutflow: avg(outflows) };
}

// ── Forecast ──────────────────────────────────────────────────────────────────

export interface ForecastOutput {
  points: {
    date: string;
    projectedBalance: number;
    lower: number;
    upper: number;
    inflow: number;
    outflow: number;
  }[];
  method: string;
  mae: number;
  residualStd: number;
  trendPerDay: number;
}

/**
 * Forecast the daily sweep-amount series `horizon` days ahead.
 *
 * Confidence interval: residualStd × √h × 1.96  (standard h-step Gaussian CI
 * under the assumption that forecast errors are approximately i.i.d. normal).
 *
 * Inflow/outflow per projected day:
 *   baseInflow  = historical mean of positive day-over-day Δ values
 *   baseOutflow = historical mean of negative day-over-day Δ values (absolute)
 *   The h-step trend increment is then split between the two to keep net = trend.
 */
export function forecast(input: DailyPoint[], horizon: number): ForecastOutput {
  // NaN firewall: one non-finite observation (corrupt Decimal, hand-fed bad
  // row) poisons level/trend and turns EVERY chart field into NaN ('$NaN'
  // under the Engine: Holt EWMA badge). Days with unusable values are dropped,
  // and a fully unusable series degrades to an honest flat $0 forecast.
  const series = input.filter(p => Number.isFinite(p.value));
  if (series.length === 0) {
    const day = (i: number) => new Date(Date.now() + (i + 1) * 86_400_000).toISOString().slice(0, 10);
    const points = Array.from({ length: Math.max(1, horizon) }, (_, i) =>
      ({ date: day(i), projectedBalance: 0, lower: 0, upper: 0, inflow: 0, outflow: 0 }));
    return { points, method: 'Damped Holt EWMA (no usable daily observations)', mae: 0, residualStd: 0, trendPerDay: 0 };
  }
  const values = series.map(p => p.value);
  const fit    = holtFit(values);

  const mae  = fit.residuals.length
    ? fit.residuals.reduce((a, r) => a + Math.abs(r), 0) / fit.residuals.length
    : 0;
  const rStd = std(fit.residuals);
  const flow = flowStats(series);

  const last = series.length ? new Date(series[series.length - 1].date) : new Date();

  // Damped cumulative trend sum Σ_{j=1}^{h} φ^j
  const dampedSum = (h: number): number =>
    fit.phi === 1 ? h : fit.phi * (1 - fit.phi ** h) / (1 - fit.phi);

  const points = [];
  for (let h = 1; h <= horizon; h++) {
    const d = new Date(last.getTime() + h * 86400_000);
    const projected = Math.max(0, fit.level + dampedSum(h) * fit.trend);
    const band      = CONFIG.forecast.confidenceZ * rStd * Math.sqrt(h);

    // The h-step trend increment tells us whether the model expects the next
    // day to be up or down.  Increment = dampedSum(h) − dampedSum(h−1) = φ^h.
    const trendIncrement = fit.trend * fit.phi ** h;
    const inflow  = Math.round(Math.max(0, flow.meanInflow  + Math.max(0,  trendIncrement)));
    const outflow = Math.round(Math.max(0, flow.meanOutflow + Math.max(0, -trendIncrement)));

    // Belt & braces: any field that still computes non-finite (should be
    // impossible after the series filter) collapses to the last observation
    // instead of letting'$NaN' reach the chart.
    const fallback   = Math.max(0, Math.round(values[values.length - 1] || 0));
    const fin = (n: number) => (Number.isFinite(n) ? Math.round(n) : fallback);

    points.push({
      date: d.toISOString().slice(0, 10),
      projectedBalance: fin(projected),
      lower:  Math.max(0, fin(projected - band)),
      upper:  fin(projected + band),
      inflow: Number.isFinite(inflow) ? inflow : 0,
      outflow: Number.isFinite(outflow) ? outflow : 0,
    });
  }

  return {
    points,
    method: `Damped Holt EWMA (α=0.35, β=0.12, φ=0.97) on ${series.length} daily observations`,
    mae:          Math.round(mae),
    residualStd:  Math.round(rStd),
    trendPerDay:  Math.round(fit.trend * fit.phi),   // one-step damped trend
  };
}

// ── Weekday seasonality ───────────────────────────────────────────────────────

export function weekdayProfile(series: DailyPoint[]): { day: string; avg: number; index: number }[] {
  const names   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const buckets: number[][] = Array.from({ length: 7 }, () => []);
  for (const p of series) {
    // Parse as UTC to avoid local-timezone day-boundary shift on ISO date strings
    const [y, m, d] = p.date.split('-').map(Number);
    buckets[new Date(Date.UTC(y, m - 1, d)).getUTCDay()].push(p.value);
  }
  const globalAvg = series.length
    ? series.reduce((a, p) => a + p.value, 0) / series.length
    : 1;
  return buckets.map((b, i) => {
    const avg = b.length ? b.reduce((a, x) => a + x, 0) / b.length : 0;
    return {
      day:   names[i],
      avg:   Math.round(avg),
      index: globalAvg > 0 ? Math.round((avg / globalAvg) * 100) / 100 : 1,
    };
  });
}

// ── Threshold optimiser ───────────────────────────────────────────────────────

export interface OptimizationResult {
  currentThreshold: number;
  optimalThreshold: number;
  currentInterest: number;
  optimalInterest: number;
  projectedAdditionalAnnualYield: number;
  simulation: { threshold: number; interest: number }[];
  sweepCountDelta: number;
}

/**
 * For each candidate threshold, simulate nightly sweeps over the observed
 * series and accumulate daily interest at `apy/365` (simple daily rate).
 * Projects the result to a full year using the ratio 365 / observedDays.
 */
export function optimizeThreshold(
  series: DailyPoint[],
  apy: number,
  currentThreshold: number,
  maxPerSweep = CONFIG.forecast.maxPerSweep,
): OptimizationResult {
  const grid: number[] = [];
  const { min, max, step } = CONFIG.forecast.optimizeGrid;
  for (let t = min; t <= max; t += step) grid.push(t);
  if (!grid.includes(currentThreshold)) grid.push(currentThreshold);
  grid.sort((a, b) => a - b);

  const dailyRate = apy / 365;

  const simulate = (threshold: number) => {
    let interest = 0, sweeps = 0;
    for (const p of series) {
      const excess = p.value - threshold;
      if (excess > 0) {
        interest += Math.min(excess, maxPerSweep) * dailyRate;
        sweeps++;
      }
    }
    return { interest: Math.round(interest * 100) / 100, sweeps };
  };

  const simulation   = grid.map(t => ({ threshold: t, interest: simulate(t).interest }));
  const current      = simulate(currentThreshold);
  const best         = simulation.reduce((a, b) => (b.interest > a.interest ? b : a), simulation[0]);
  const optimal      = simulate(best.threshold);
  const days         = series.length || 1;
  const annFactor    = 365 / days;

  return {
    currentThreshold,
    optimalThreshold: best.threshold,
    currentInterest:  current.interest,
    optimalInterest:  optimal.interest,
    projectedAdditionalAnnualYield: Math.round((optimal.interest - current.interest) * annFactor),
    simulation,
    sweepCountDelta: optimal.sweeps - current.sweeps,
  };
}

// ── Anomaly detection — rolling 60-transaction Z-score ────────────────────────
//
// Reference distribution = the 60 most recent preceding transactions.
// This rolling window keeps the baseline representative of recent behaviour
// rather than the full history, and avoids diluting the signal from sudden
// regime changes (e.g. new account, raised threshold).

export interface ComputedAnomaly {
  id: string;
  severity: 'red' | 'yellow' | 'blue';
  title: string;
  explanation: string;
  suggestedAction: string;
  at: string;
}

export function detectAnomalies(txs: SweepTransaction[]): ComputedAnomaly[] {
  const { minAnomalySeriesLength, anomalyWindow, anomalyZThreshold, anomalyRedZThreshold, maxAnomalies } = CONFIG.forecast;
  if (txs.length < minAnomalySeriesLength) return [];
  const sorted = [...txs].sort((a, b) => a.sweptOutAt.localeCompare(b.sweptOutAt));
  const out: ComputedAnomaly[] = [];

  for (let i = minAnomalySeriesLength - 1; i < sorted.length; i++) {
    const window  = sorted.slice(Math.max(0, i - anomalyWindow), i);   // up to N preceding
    const amounts = window.map(t => t.amount);
    const mean    = amounts.reduce((a, x) => a + x, 0) / amounts.length;
    const sd      = std(amounts);
    if (sd === 0) continue;

    const t = sorted[i];
    const z = (t.amount - mean) / sd;
    if (Math.abs(z) >= anomalyZThreshold) {
      out.push({
        id:       `an-${t.id}`,
        severity: Math.abs(z) >= anomalyRedZThreshold ? 'red' : 'yellow',
        title:    `Sweep amount ${Math.abs(z).toFixed(1)}σ ${z > 0 ? 'above' : 'below'} 60-day average`,
        explanation:
          `Transaction ${t.id} swept ${t.amount.toLocaleString()} vs the ` +
          `preceding ${window.length}-transaction mean of ${Math.round(mean).toLocaleString()} ` +
          `(σ=${Math.round(sd).toLocaleString()}).`,
        suggestedAction: z > 0
          ? 'Verify the triggering deposit and confirm the rule threshold is intended.'
          : 'Low sweep volume — check whether the threshold should be lowered to capture more excess cash.',
        at: t.sweptOutAt,
      });
    }
  }
  return out.slice(-maxAnomalies);  // most recent N anomalies
}
