// ── Investments (MyStocks Africa) ─────────────────────────────────────────────
// Feeds the user portal Investment screens ("Cash & Investments" section) from
// the MyStocks partner API: display quotes + portfolio performance/history.
//
// Modes, reported honestly (the UI badges them):
//   • 'live'      — configured + production base (https://mystocks.africa/api/v1/partner)
//   • 'sandbox'   — configured + sandbox base (…/api/sandbox/v1/partner; demo wallet)
//   • 'simulated' — no partner key: deterministic offline dataset so the screens
//                   render, clearly badged as simulated.
//
// Live failures are NEVER hidden: the response keeps mode + a provider `error`
// (401 from a bad key is surfaced verbatim) with empty quotes — the screens show
// the error chip instead of silently falling back. African equity quotes are
// 15-minute delayed per the partner docs; live reads are cached for 60 s so the
// portal batch of screens cannot hammer the (undocumented-quota) provider.

import {
  MyStocksApiError, myStocksConfigured, marketQuotes, listAssets,
  portfolioPerformance, portfolioHistory,
} from './mystocksClient.js';
import { getCredential, mystocksBaseUrl } from './providerConfig.js';

export type InvestmentsMode = 'live' | 'sandbox' | 'simulated';

interface InvestmentsQuote {
  symbol: string;
  exchange?: string;
  name?: string;
  assetClass?: string;
  currency?: string;
  price: number;
  changePct: number | null;
  asOf: string;
}

export interface InvestmentsMarketResponse {
  mode: InvestmentsMode;
  base?: 'sandbox' | 'production';
  /** Partner docs: equity quotes are up to 15 min delayed (null in simulated bullets). */
  delayedMinutes: number | null;
  quotes: InvestmentsQuote[];
  marketStatus?: Record<string, unknown>;
  error?: string;
  fetchedAt: string;
}

export interface InvestmentsPortfolioResponse {
  mode: InvestmentsMode;
  base?: 'sandbox' | 'production';
  error?: string;
  /** Live shapes reflect the provider verbatim (fields verified per plan Phase 4). */
  performance?: Record<string, unknown>;
  history?: Record<string, unknown>;
  /** Simulated fallback dataset (mode 'simulated'). */
  positions: { symbol: string; exchange?: string; name: string; quantity: number; currency: string; price: number; value: number; changePct: number | null }[];
  totalValue: number;
  dayChangePct: number | null;
  series: { date: string; totalValue: number }[];
  fetchedAt: string;
}

/** Canonical simulated universe — African blue chips across documented exchanges. */
const SIMULATED_UNIVERSE: { symbol: string; name: string; exchange: string; currency: string; base: number; assetClass: string }[] = [
  { symbol: 'SCOM', name: 'Safaricom', exchange: 'NSE', currency: 'KES', base: 18.4, assetClass: 'STOCK' },
  { symbol: 'EQTY', name: 'Equity Group Holdings', exchange: 'NSE', currency: 'KES', base: 43.2, assetClass: 'STOCK' },
  { symbol: 'GTCO', name: 'GTBank Holding', exchange: 'NGX', currency: 'NGN', base: 31.5, assetClass: 'STOCK' },
  { symbol: 'MTNN', name: 'MTN Nigeria', exchange: 'NGX', currency: 'NGN', base: 168.9, assetClass: 'STOCK' },
  { symbol: 'VOD', name: 'Vodacom Group', exchange: 'JSE', currency: 'ZAR', base: 132.6, assetClass: 'STOCK' },
  { symbol: 'PRX', name: 'Prosus', exchange: 'JSE', currency: 'ZAR', base: 487.0, assetClass: 'STOCK' },
  { symbol: 'TTMC', name: 'Transcorp Hotels', exchange: 'NGX', currency: 'NGN', base: 9.8, assetClass: 'STOCK' },
  { symbol: 'BRVM-FND', name: 'CIE Money Market Fund', exchange: 'BRVM', currency: 'XOF', base: 2.4, assetClass: 'FUND' },
];

function hashSeed(...parts: string[]): number {
  let h = 2166136261;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Deterministic intraday-slice price: symbol/day/half-hour bucket seed. */
function simulatedPrice(u: (typeof SIMULATED_UNIVERSE)[number], now: Date): { price: number; changePct: number } {
  const day = now.toISOString().slice(0, 10);
  const bucket = `${day}T${String(now.getUTCHours()).padStart(2, '0')}${Math.floor(now.getUTCMinutes() / 30)}`;
  const drift = (hashSeed(u.symbol, bucket) - 0.5) * 0.03;           // ±1.5% intraday
  const baseDrift = (hashSeed(u.symbol, day) - 0.5) * 0.08;          // ±4% day shape
  const price = u.base * (1 + baseDrift + drift);
  const open = u.base * (1 + baseDrift);
  return { price: round(price, 2), changePct: round(((price - open) / open) * 100, 2) };
}

function simulatedPortfolio(now: Date): InvestmentsPortfolioResponse {
  const positions = SIMULATED_UNIVERSE.map((u, i) => {
    const { price, changePct } = simulatedPrice(u, now);
    const quantity = 500 + i * 250;
    return { symbol: u.symbol, exchange: u.exchange, name: u.name, quantity, currency: u.currency, price, value: round(price * quantity), changePct };
  });
  const totalValue = round(positions.reduce((s, p) => s + p.value, 0));
  const dayChangePct = round(positions.reduce((s, p) => s + (p.changePct ?? 0) * p.value, 0) / totalValue, 2);
  const series: { date: string; totalValue: number }[] = [];
  const scale = hashSeed('portfolio-series') * 0.06;
  for (let i = 89; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    series.push({ date: d.toISOString().slice(0, 10), totalValue: round(totalValue * (0.94 + scale * (((89 - i) / 89) * 0.9 + hashSeed('series', d.toISOString().slice(0, 10)) * 0.15))) });
  }
  return { mode: 'simulated', positions, totalValue, dayChangePct, series, fetchedAt: now.toISOString() };
}

function modeFromEnv(): { mode: InvestmentsMode; base?: 'sandbox' | 'production' } {
  const base = getCredential('mystocks', 'env') === 'production' ? 'production' : 'sandbox';
  if (!myStocksConfigured()) return { mode: 'simulated' };
  return base === 'production' ? { mode: 'live', base } : { mode: 'sandbox', base };
}

interface CacheEntry { at: number; payload: unknown }
const CACHE_TTL_MS = 60_000;
const marketCache = new Map<'quotes' | 'status', CacheEntry>();
const portfolioCache = new Map<'perf' | 'hist', CacheEntry>();

function cacheGet<T>(map: Map<unknown, CacheEntry>, key: string): T | null {
  const hit = (map as Map<string, CacheEntry>).get(key);
  return hit && Date.now() - hit.at < CACHE_TTL_MS ? (hit.payload as T) : null;
}
const cacheSet = (map: Map<unknown, CacheEntry>, key: string, payload: unknown) => (map as Map<string, CacheEntry>).set(key, { at: Date.now(), payload });

/** Display quotes for the Investment screens. Never throws — errors ride the payload. */
export async function investmentsMarket(): Promise<InvestmentsMarketResponse> {
  const { mode, base } = modeFromEnv();
  const now = new Date();
  if (mode === 'simulated') {
    const quotes = SIMULATED_UNIVERSE.map((u) => {
      const { price, changePct } = simulatedPrice(u, now);
      return { symbol: u.symbol, exchange: u.exchange, name: u.name, assetClass: u.assetClass, currency: u.currency, price, changePct, asOf: now.toISOString() } as InvestmentsQuote;
    });
    return { mode, delayedMinutes: null, quotes, fetchedAt: now.toISOString() };
  }

  const cached = cacheGet<InvestmentsMarketResponse>(marketCache, 'quotes');
  if (cached) return cached;
  try {
    // Catalog first, then batch display quotes for its current symbols (≤50).
    const assets = await listAssets({ limit: 12, tradable: true });
    const symbols = (assets.data ?? []).map(a => a.symbol).filter(Boolean).slice(0, 12);
    if (symbols.length === 0) throw new MyStocksApiError(0, 'Partner asset catalog returned no tradable symbols.');
    const raw = await marketQuotes(symbols.slice(0, 12));
    const rows = Array.isArray((raw as { data?: unknown }).data) ? (raw as { data: Record<string, unknown>[] }).data : Array.isArray(raw) ? raw as Record<string, unknown>[] : [];
    const catalog = new Map((assets.data ?? []).map(a => [a.symbol, a]));
    const quotes: InvestmentsQuote[] = rows.map((r): InvestmentsQuote => {
      const symbol = String(r.symbol ?? '');
      const key = symbol.split(/[-@:]/)[0] ?? symbol;
      const asset = catalog.get(symbol) ?? catalog.get(key);
      return {
        symbol,
        exchange: (asset?.exchange as string) ?? (r.exchange as string),
        name: (asset?.name as string) ?? (r.name as string),
        assetClass: (asset?.assetClass as string) ?? (r.assetClass as string),
        currency: (asset?.currency as string) ?? (r.currency as string),
        price: Number(r.lastPrice ?? r.price ?? r.localPrice ?? 0),
        changePct: r.changePct != null ? Number(r.changePct) : (r.changePercent != null ? Number(r.changePercent) : null),
        asOf: String(r.asOf ?? r.timestamp ?? now.toISOString()),
      };
    }).filter(q => q.price > 0);
    const payload: InvestmentsMarketResponse = { mode: mode as 'live' | 'sandbox', base, delayedMinutes: 15, quotes, fetchedAt: now.toISOString() };
    cacheSet(marketCache, 'quotes', payload);
    return payload;
  } catch (e) {
    return {
      mode: mode as 'live' | 'sandbox', base, delayedMinutes: 15, quotes: [], fetchedAt: now.toISOString(),
      error: investmentsErrorDetail(e, mode),
    };
  }
}

/** Verbatim provider error + the actionable fix (verify the key in Admin →
 *  Integrations → MyStocks via Test connection; keys are shown once and are
 *  checked against the live gateway there). No key material is echoed. */
function investmentsErrorDetail(e: unknown, mode: InvestmentsMode): string {
  const base = `MyStocks ${mode === 'live' ? 'production' : 'sandbox'} gateway`;
  if (e instanceof MyStocksApiError) {
    const core = `${base} responded ${e.status || ''}: ${e.message}`;
    if (e.status === 401 || e.code === 'AUTH_INVALID') {
      return `${core} — the partner key in Admin → Integrations → MyStocks was rejected. Re-check it there (Test connection probes the same gateway).`;
    }
    return core;
  }
  return `MyStocks gateway request failed: ${e instanceof Error ? e.message : e}`;
}

/** Portfolio performance + history for the Investment screens; same honest semantics. */
export async function investmentsPortfolio(): Promise<InvestmentsPortfolioResponse> {
  const { mode, base } = modeFromEnv();
  const now = new Date();
  if (mode === 'simulated') return simulatedPortfolio(now);

  try {
    const cached = {
      performance: cacheGet<Record<string, unknown>>(portfolioCache, 'perf'),
      history: cacheGet<Record<string, unknown>>(portfolioCache, 'hist'),
    };
    const [performance, history] = await Promise.all([
      cached.performance ?? portfolioPerformance().then(p => { cacheSet(portfolioCache, 'perf', p); return p; }),
      cached.history ?? portfolioHistory().then(h => { cacheSet(portfolioCache, 'hist', h); return h; }),
    ]);
    return {
      mode: mode as 'live' | 'sandbox', base, performance, history,
      positions: [], totalValue: 0, dayChangePct: null, series: [],
      fetchedAt: now.toISOString(),
    };
  } catch (e) {
    return {
      mode: mode as 'live' | 'sandbox', base, error: investmentsErrorDetail(e, mode),
      positions: [], totalValue: 0, dayChangePct: null, series: [], fetchedAt: now.toISOString(),
    };
  }
}

/** Gateway diagnostics for the Health page / tests (no credentials echoed). */
export function investmentsGatewayInfo(): { mode: InvestmentsMode; base: string | undefined } {
  const { mode, base } = modeFromEnv();
  return { mode, base: base ? mystocksBaseUrl() : undefined };
}
