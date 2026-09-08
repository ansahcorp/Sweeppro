// Real-time repo market data — aggregated from three official central-bank /
// regulatory sources. No synthetic rates: when every source fails we serve the
// last successful snapshot and mark it stale, never invented numbers.
//
// Sources (all public, no API keys required):
//   1. Federal Reserve Bank of New York — Markets Data APIs
//        • SOFR / BGCR / TGCR / EFFR / OBFR reference rates + volumes
//          https://markets.newyorkfed.org/api/rates/secured/all/latest.json
//        • SOFR Averages & Index (30/90/180-day compounded)
//        • Overnight Reverse Repo operations (award rate, accepted amounts)
//          https://markets.newyorkfed.org/api/rp/reverserepo/all/results/last/3.json
//      Spec: https://markets.newyorkfed.org/static/docs/markets-api.html
//
//   2. Office of Financial Research — Short-Term Funding Monitor (US repo markets)
//        • Volume-weighted mean rates, tri-party vs DVP (bilateral) segments
//          https://data.financialresearch.gov/v1/series/full?mnemonic=REPO-TRIV1_AR_OO-P
//        Mnemonic grammar: REPO-{SEGMENT}_AR_{TENOR}-P  (AR = avg rate, TV = transaction volume)
//      Spec: https://www.financialresearch.gov/short-term-funding-monitor/api-specs/api-full-dataset/
//
//   3. Bank of Canada — Valet API (Canadian overnight repo market)
//        • CORRA (Canadian Overnight Repo Rate Average) + volume + percentile trim
//          https://www.bankofcanada.ca/valet/observations/CORRA_WEIGHTED_MEAN_RATE/json
//        • Standing term-repo facility take-up
//      https://www.bankofcanada.ca/markets/market-operations-liquidity-provision/market-operations-programs-and-facilities/overnight-repos/

import type { RepoMarketSnapshot, RepoOperation, RepoRateSeries } from '@sweeppro/shared';
import { CONFIG } from './config.js';

export type { RepoMarketSnapshot, RepoOperation, RepoRateSeries };

// ── Tunables ──────────────────────────────────────────────────────────────────

const CACHE_TTL_MS = CONFIG.market.cacheTtlMinutes * 60 * 1000;   // all sources publish daily/operationally
const FETCH_TIMEOUT_MS = CONFIG.market.fetchTimeoutMs;
const HISTORY_POINTS = CONFIG.market.historyPoints;               // sparkline depth per series
const USER_AGENT = 'SweepPro-Treasury/1.0 (market-data client)';

const NYFED = 'https://markets.newyorkfed.org';
const OFR   = 'https://data.financialresearch.gov/v1/series';
const BOC   = 'https://www.bankofcanada.ca/valet';
const DTCC  = 'https://www.dtcc.com/charts/dtcc-gcf-repo-index';

// ── Shared fetch helper ───────────────────────────────────────────────────────

async function getJson<T>(url: string): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json() as T;
  } finally {
    clearTimeout(timer);
  }
}

// ── 1. NY Fed reference rates ─────────────────────────────────────────────────
// /api/rates/secured/all/latest.json → SOFR, BGCR, TGCR (+ SOFRAI via /rates/all)

interface NyFedRefRate {
  effectiveDate: string;
  type: string;
  percentRate?: number;
  percentPercentile1?: number;
  percentPercentile25?: number;
  percentPercentile75?: number;
  percentPercentile99?: number;
  volumeInBillions?: number;
  average30day?: number;
  average90day?: number;
  average180day?: number;
  index?: number;
  revisionIndicator?: string;
}

const NYFED_RATE_META: Record<string, { label: string; url: string; note?: string }> = {
  SOFR:   { label: 'SOFR — Secured Overnight Financing Rate', url: 'https://www.newyorkfed.org/markets/reference-rates/sofr', note: 'Broadest US overnight repo benchmark; covers tri-party + DVP cleared volume' },
  BGCR:   { label: 'BGCR — Broad General Collateral Rate',    url: 'https://www.newyorkfed.org/markets/reference-rates/bgcr' },
  TGCR:   { label: 'TGCR — Tri-Party General Collateral Rate', url: 'https://www.newyorkfed.org/markets/reference-rates/tgcr' },
  EFFR:   { label: 'EFFR — Effective Federal Funds Rate',     url: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json', note: 'Unsecured benchmark; sweep-yield floor reference' },
  OBFR:   { label: 'OBFR — Overnight Bank Funding Rate',      url: 'https://markets.newyorkfed.org/api/rates/unsecured/obfr/last/1.json' },
};

async function fetchNyFedRates(): Promise<RepoRateSeries[]> {
  const out: RepoRateSeries[] = [];

  // Secured reference rates with volume + history
  const secured = await getJson<{ refRates: NyFedRefRate[] }>(`${NYFED}/api/rates/secured/all/latest.json`);
  const sofr = secured.refRates.find(r => r.type === 'SOFR');

  // SOFR history (secured endpoint, 30 observations) for the sparkline
  let sofrHistory: { date: string; value: number }[] = [];
  try {
    const start = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
    const hist = await getJson<{ refRates: NyFedRefRate[] }>(
      `${NYFED}/api/rates/secured/sofr/search.json?startDate=${start}`,
    );
    sofrHistory = hist.refRates
      .filter(r => typeof r.percentRate === 'number')
      .map(r => ({ date: r.effectiveDate, value: r.percentRate as number }))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-HISTORY_POINTS);
  } catch { /* history is additive; latest still stands */ }

  for (const r of secured.refRates) {
    const meta = NYFED_RATE_META[r.type];
    if (!meta || typeof r.percentRate !== 'number') continue;
    out.push({
      key: r.type.toLowerCase(),
      label: meta.label,
      rate: r.percentRate,
      asOf: r.effectiveDate,
      volume: r.volumeInBillions,
      volumeUnit: 'USD',
      history: r.type === 'SOFR' ? sofrHistory : [],
      source: 'NY Fed',
      sourceUrl: meta.url,
      note: meta.note,
    });
  }

  // Unsecured (EFFR/OBFR) + SOFR Averages & Index from the combined endpoint
  try {
    const all = await getJson<{ refRates: NyFedRefRate[] }>(`${NYFED}/api/rates/all/latest.json`);
    for (const r of all.refRates) {
      const meta = NYFED_RATE_META[r.type];
      if (!meta) continue;
      if (r.type === 'SOFRAI') {
        if (out.some(s => s.key === 'sofrai')) continue;
        out.push({
          key: 'sofrai',
          label: 'SOFR Averages & Index (30/90/180-day compounded)',
          rate: r.average30day ?? NaN,
          asOf: r.effectiveDate,
          history: [],
          source: 'NY Fed',
          sourceUrl: 'https://www.newyorkfed.org/markets/reference-rates/sofr-averages-and-index',
          note: r.average90day != null && r.average180day != null
            ? `90-day ${r.average90day}% · 180-day ${r.average180day}% · Index ${r.index}`
            : undefined,
        });
      } else if (!out.some(s => s.key === r.type.toLowerCase()) && typeof r.percentRate === 'number') {
        out.push({
          key: r.type.toLowerCase(),
          label: meta.label,
          rate: r.percentRate,
          asOf: r.effectiveDate,
          history: [],
          source: 'NY Fed',
          sourceUrl: meta.url,
          note: meta.note,
        });
      }
    }
  } catch { /* unsecured rates are additive */ }

  void sofr; // SOFR is already included via the secured loop above
  return out;
}

// ── 2. NY Fed reverse-repo operations ─────────────────────────────────────────

interface NyFedOperation {
  operationId: string;
  operationDate: string;
  operationType: string;
  operationMethod: string;
  term: string;
  totalAmtSubmitted?: number;
  totalAmtAccepted?: number;
  participatingCpty?: number;
  details?: { securityType: string; percentOfferingRate?: number; percentAwardRate?: number; amtAccepted?: number }[];
}

async function fetchNyFedOperations(): Promise<RepoOperation[]> {
  const json = await getJson<{ repo?: { operations: NyFedOperation[] } }>(
    `${NYFED}/api/rp/reverserepo/all/results/last/5.json`,
  );
  return (json.repo?.operations ?? []).map(op => {
    const detail = op.details?.[0];
    return {
      operationId: op.operationId,
      operationDate: op.operationDate,
      operationType: 'Reverse Repo' as const,
      method: op.operationMethod,
      term: op.term,
      awardRatePct: detail?.percentAwardRate ?? null,
      offeringRatePct: detail?.percentOfferingRate ?? null,
      totalAmtAccepted: op.totalAmtAccepted ?? 0,
      totalAmtSubmitted: op.totalAmtSubmitted ?? 0,
      participatingCpty: op.participatingCpty ?? null,
      securityType: detail?.securityType ?? null,
    };
  });
}

// ── 3. OFR Short-Term Funding Monitor ─────────────────────────────────────────
// Segmented US repo rates beyond the NY Fed benchmarks: tri-party vs bilateral
// DVP, overnight/open vs 30-day general-collateral term.

const OFR_MNEMONICS: Record<string, { mnemonic: string; label: string; note: string }> = {
  ofr_triparty_on: { mnemonic: 'REPO-TRIV1_AR_OO-P', label: 'OFR Tri-Party Repo — Overnight/Open VWAP', note: 'Volume-weighted mean of cleared tri-party overnight + open repo, ex-Fed transactions' },
  ofr_dvp_on:      { mnemonic: 'REPO-DVP_AR_OO-P',   label: 'OFR Bilateral (DVP) Repo — Overnight/Open VWAP', note: 'Volume-weighted mean of delivery-versus-payment bilateral overnight + open repo' },
  ofr_dvp_term30:  { mnemonic: 'REPO-DVP_AR_G30-P',  label: 'OFR Bilateral (DVP) Repo — 30-Day Term VWAP',    note: 'Volume-weighted mean of 30-day general-collateral term repo' },
};

interface OfFullResponse {
  timeseries?: { aggregation?: [string, number | null][] };
  metadata?: { description?: { description?: string } };
}

async function fetchOfrRates(): Promise<RepoRateSeries[]> {
  const out: RepoRateSeries[] = [];
  for (const [key, cfg] of Object.entries(OFR_MNEMONICS)) {
    // Daily periodicity + null removal → clean history; latest point is the quote
    const url = `${OFR}/full?mnemonic=${cfg.mnemonic}&periodicity=D&how=last&remove_nulls=true&time_format=date`;
    const json = await getJson<Record<string, OfFullResponse>>(url);
    const entry = json[cfg.mnemonic.toUpperCase()];
    const agg = (entry?.timeseries?.aggregation ?? [])
      .filter(([, v]) => typeof v === 'number') as [string, number][];
    if (agg.length === 0) continue;
    const trimmed = agg.slice(-HISTORY_POINTS);
    const [asOf, rate] = trimmed[trimmed.length - 1];
    out.push({
      key,
      label: cfg.label,
      rate,
      asOf,
      history: trimmed.map(([date, value]) => ({ date, value })),
      source: 'OFR STFM',
      sourceUrl: `https://www.financialresearch.gov/short-term-funding-monitor/`,
      note: cfg.note ?? entry?.metadata?.description?.description,
    });
  }
  if (out.length === 0) throw new Error('OFR returned no usable series');
  return out;
}

// ── 4. Bank of Canada — CORRA + standing term-repo facility ───────────────────

interface BocObs { d: string; [series: string]: { v: string } | unknown }
interface BocResponse { observations?: BocObs[] }

async function fetchBocRates(): Promise<RepoRateSeries[]> {
  const series = 'CORRA_WEIGHTED_MEAN_RATE,CORRA_TOTAL_VOLUME,CORRA_RATE_AT_TRIM,TERMREPOS';
  const json = await getJson<BocResponse>(`${BOC}/observations/${series}/json?recent=${HISTORY_POINTS}`);
  const obs = json.observations ?? [];
  if (obs.length === 0) throw new Error('BoC returned no observations');

  const num = (o: BocObs, s: string): number | undefined => {
    const entry = o[s] as { v: string } | undefined;
    return entry == null ? undefined : parseFloat(entry.v);
  };

  const out: RepoRateSeries[] = [];

  // CORRA — the Canadian overnight repo benchmark
  const corraHist = obs
    .filter(o => num(o, 'CORRA_WEIGHTED_MEAN_RATE') != null)
    .map(o => ({ date: o.d, value: num(o, 'CORRA_WEIGHTED_MEAN_RATE') as number }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const corraLast = corraHist[corraHist.length - 1];
  if (corraLast) {
    const sameDay = obs.find(o => o.d === corraLast.date);
    out.push({
      key: 'corra',
      label: 'CORRA — Canadian Overnight Repo Rate Average',
      rate: corraLast.value,
      asOf: corraLast.date,
      // Valet reports the raw CAD amount; normalize to billions to match NY Fed volumes
      volume: sameDay && num(sameDay, 'CORRA_TOTAL_VOLUME') != null
        ? (num(sameDay, 'CORRA_TOTAL_VOLUME') as number) / 1e9
        : undefined,
      volumeUnit: 'CAD',
      history: corraHist,
      source: 'Bank of Canada',
      sourceUrl: 'https://www.bankofcanada.ca/markets/market-operations-liquidity-provision/market-operations-programs-and-facilities/overnight-repos/',
      note: (() => {
        const trim = sameDay ? num(sameDay, 'CORRA_RATE_AT_TRIM') : undefined;
        return trim != null
          ? `Bottom 25% of volume trimmed at ${trim}% — volume-weighted average of eligible overnight repo`
          : 'Volume-weighted average of eligible overnight repo transactions';
      })(),
    });
  }

  // BoC standing term-repo facility take-up (liquidity-provision operations;
  // 0.0 = no outstanding balance that day — a real observation, not a gap)
  const termHist = obs
    .filter(o => num(o, 'TERMREPOS') != null)
    .map(o => ({ date: o.d, value: num(o, 'TERMREPOS') as number }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const termLast = termHist[termHist.length - 1];
  if (termLast) {
    out.push({
      key: 'boc_term_repo',
      label: 'BoC Standing Term Repo Facility — Outstanding',
      rate: termLast.value,
      asOf: termLast.date,
      history: termHist,
      source: 'Bank of Canada',
      sourceUrl: 'https://www.bankofcanada.ca/markets/market-operations-liquidity-provision/market-operations-programs-and-facilities/overnight-repos/',
      note: 'Balance outstanding under the Bank of Canada term repo facility (millions CAD); 0 = facility not in use',
    });
  }

  if (out.length === 0) throw new Error('BoC returned no usable series');
  return out;
}

// ── 5. DTCC GCF Repo Index (best-effort public feed) ──────────────────────────
// The DTCC GCF Repo Index is the only public index of average daily rates paid
// on GCF Repo contracts (UST + MBS general collateral). dtcc.com serves the data
// inside the chart page and rate-limits non-browser clients, so this fetch is
// best-effort: when blocked it reports as a failed source and the rest of the
// snapshot is unaffected (same partial-failure contract as the other sources).

async function fetchDtccGcfIndex(): Promise<RepoRateSeries[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let html: string;
  try {
    const res = await fetch(DTCC, { headers: { 'User-Agent': USER_AGENT }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } finally { clearTimeout(timer); }
  if (!html) throw new Error('Empty DTCC response');
  // The page embeds its recent series as JSON for the chart. Look for a
  // "seriesData" / date-value array or a rates table inside the HTML.
  const candidates: string[] = [];
  for (const re of [/"?seriesData"?\s*[:=]\s*(\[[\s\S]{0,4000}?\])/, /"?gcfRepoIndex"?\s*[:=]\s*(\[[\s\S]{0,4000}?\])/]) {
    const m = html.match(re);
    if (m) candidates.push(m[1]);
  }
  // Fall back to scanning any ISO-date + percent-rate pairs near a rate label.
  if (candidates.length === 0) {
    const m = html.match(/"?(?:rate|value)"?\s*[:=]\s*(-?\d+(?:\.\d+)?)/g);
    if (m) candidates.push(`[${m.join(',')}]`);
  }
  const out: RepoRateSeries[] = [];
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw.replace(/,\s*]/g, ']')) as unknown[];
      const points = parsed
        .map(p => Array.isArray(p) ? { date: String(p[0]).slice(0, 10), value: parseFloat(String(p[1])) } : null)
        .filter((p): p is { date: string; value: number } => p != null && !Number.isNaN(p.value) && /^\d{4}-\d{2}-\d{2}$/.test(p.date));
      if (points.length === 0) continue;
      const sorted = points.sort((a, b) => a.date.localeCompare(b.date)).slice(-HISTORY_POINTS);
      const last = sorted[sorted.length - 1];
      out.push({
        key: 'dtcc_gcf',
        label: 'DTCC GCF Repo Index — Overnight General Collateral',
        rate: last.value,
        asOf: last.date,
        history: sorted,
        source: 'DTCC GCF',
        sourceUrl: DTCC,
        note: 'Volume-weighted average rate on GCF Repo contracts (UST + Agency MBS general collateral), FICC-cleared',
      });
    } catch { /* try next candidate */ }
  }
  if (out.length === 0) throw new Error('DTCC GCF Repo Index data not reachable (feed may rate-limit non-browser clients)');
  return out;
}

// ── 6. TMX Analytics (optional, keyed) ────────────────────────────────────────
// Canadian market / repo-adjacent reference data. Only queried when BOTH
// TMX_API_KEY and TMX_ANALYTICS_ENDPOINT are configured (endpoint is explicit so
// the integration works against the production or sandbox URL the client is
// entitled to). Absent config → the source is skipped entirely, never faked.

async function fetchTmxAnalytics(): Promise<RepoRateSeries[]> {
  const key = process.env.TMX_API_KEY;
  const endpoint = process.env.TMX_ANALYTICS_ENDPOINT;
  if (!key || !endpoint) return [];   // not configured — not an error, just absent
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      headers: { 'Authorization': `Bearer ${key}`, 'Accept': 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json() as { series?: { date: string; value: number }[]; name?: string };
    const points = (json.series ?? []).filter(p => typeof p.value === 'number' && p.date).slice(-HISTORY_POINTS);
    if (points.length === 0) return [];
    return [{
      key: 'tmx_cad_repo',
      label: json.name ?? 'TMX Analytics — CAD repo reference',
      rate: points[points.length - 1].value,
      asOf: points[points.length - 1].date,
      history: points,
      source: 'TMX Analytics',
      sourceUrl: endpoint,
    }];
  } finally { clearTimeout(timer); }
}

// ── Aggregation + cache + snapshot fallback ───────────────────────────────────

let _cache: { snapshot: RepoMarketSnapshot; expires: number } | null = null;
let _lastGood: RepoMarketSnapshot | null = null;
let _inflight: Promise<RepoMarketSnapshot> | null = null;

function computeContext(rates: RepoRateSeries[]): RepoMarketSnapshot['marketContext'] {
  const usOvernight = rates
    .filter(r => ['sofr', 'bgcr', 'tgcr', 'ofr_triparty_on', 'ofr_dvp_on'].includes(r.key))
    .map(r => r.rate);
  const trip = rates.find(r => r.key === 'ofr_triparty_on');
  const dvp  = rates.find(r => r.key === 'ofr_dvp_on');
  const sofr = rates.find(r => r.key === 'sofr');
  const corra = rates.find(r => r.key === 'corra');
  return {
    usOvernightBpsRange: usOvernight.length >= 2
      ? [Math.round(Math.min(...usOvernight) * 100), Math.round(Math.max(...usOvernight) * 100)]
      : null,
    triPartyDvpSpreadBps: trip && dvp ? Math.round((dvp.rate - trip.rate) * 100) : null,
    corraSofrSpreadBps: corra && sofr ? Math.round((corra.rate - sofr.rate) * 100) : null,
  };
}

async function fetchSnapshot(): Promise<RepoMarketSnapshot> {
  const sources: RepoMarketSnapshot['sources'] = [];
  const rates: RepoRateSeries[] = [];
  let operations: RepoOperation[] = [];

  await Promise.allSettled([
    (async () => {
      try {
        const r = await fetchNyFedRates();
        rates.push(...r);
        sources.push({ name: 'NY Fed — reference rates', status: 'ok' });
      } catch (e) { sources.push({ name: 'NY Fed — reference rates', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
    (async () => {
      try {
        operations = await fetchNyFedOperations();
        sources.push({ name: 'NY Fed — ON RRP operations', status: 'ok' });
      } catch (e) { sources.push({ name: 'NY Fed — ON RRP operations', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
    (async () => {
      try {
        rates.push(...(await fetchOfrRates()));
        sources.push({ name: 'OFR Short-Term Funding Monitor', status: 'ok' });
      } catch (e) { sources.push({ name: 'OFR Short-Term Funding Monitor', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
    (async () => {
      try {
        rates.push(...(await fetchBocRates()));
        sources.push({ name: 'Bank of Canada — Valet (CORRA)', status: 'ok' });
      } catch (e) { sources.push({ name: 'Bank of Canada — Valet (CORRA)', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
    (async () => {
      try {
        rates.push(...(await fetchDtccGcfIndex()));
        sources.push({ name: 'DTCC — GCF Repo Index', status: 'ok' });
      } catch (e) { sources.push({ name: 'DTCC — GCF Repo Index', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
    (async () => {
      try {
        rates.push(...(await fetchTmxAnalytics()));
        sources.push({ name: 'TMX Analytics (optional keyed feed)', status: 'ok' });
      } catch (e) { sources.push({ name: 'TMX Analytics (optional keyed feed)', status: 'failed', detail: String(e instanceof Error ? e.message : e) }); }
    })(),
  ]);

  // Rate freshness guard: reject observations older than N days — a silently
  // frozen upstream feed must never look like live market data.
  const cutoff = new Date(Date.now() - CONFIG.market.maxStaleDays * 86400_000).toISOString().slice(0, 10);
  const fresh = rates.filter(r => r.asOf >= cutoff);

  if (fresh.length > 0) {
    const snapshot: RepoMarketSnapshot = {
      fetchedAt: new Date().toISOString(),
      stale: fresh.length < rates.length,
      rates: fresh,
      operations,
      marketContext: computeContext(fresh),
      sources,
    };
    _lastGood = snapshot;
    return snapshot;
  }

  // Every source failed or stale → serve last good snapshot, flagged stale.
  if (_lastGood) {
    return { ..._lastGood, stale: true, fetchedAt: new Date().toISOString(), sources };
  }
  throw new Error('All repo market data sources failed and no prior snapshot is available');
}

/** Cached snapshot accessor — safe to call on every request. */
export async function getRepoMarketSnapshot(): Promise<RepoMarketSnapshot> {
  if (_cache && Date.now() < _cache.expires) return _cache.snapshot;
  if (!_inflight) {
    _inflight = fetchSnapshot()
      .then(s => { _cache = { snapshot: s, expires: Date.now() + CACHE_TTL_MS }; return s; })
      .finally(() => { _inflight = null; });
  }
  return _inflight;
}

/** Kick off a background refresh so the first user request after a cold start isn't slow. */
export function warmRepoMarketCache(): void {
  getRepoMarketSnapshot().catch(() => { /* surfaced on next request via fallback logic */ });
}
