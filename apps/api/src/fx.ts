// Live FX rates — open endpoint (no key), 1-hour cache, static fallback.
//
// The static FX_MID table remains the offline baseline; on boot and every
// TTL expiry we refresh USD reference rates from open.er-api.com (exchangerate.host
// compatible, no key required). Every consumer (FX quotes, scenario model,
// dashboard idle-cash, fund-flow normalization, reports) goes through fxMid(),
// so one refresh updates the whole app.

const FX_BASELINE: Record<string, number> = {
  USD: 1.0, EUR: 1.0865, GBP: 1.2705, NGN: 1 / 1_532, KES: 1 / 129.2, GHS: 1 / 15.1, ZAR: 1 / 18.3, CAD: 1 / 1.3655,
};

const FX_TTL_MS = 60 * 60_000; // 1 hour
const FX_FETCH_TIMEOUT_MS = 5_000;

let rates: Record<string, number> = { ...FX_BASELINE };
let lastFetchedAt = Date.now(); // baseline "as of boot" until the first refresh lands
let lastSource: 'live' | 'baseline' = 'baseline';
let inflight: Promise<void> | null = null;


// ── Provider abstraction (Phase 4c — real FX provider when configured) ───────
//
// Industry practice (Wise Platform / FX providers): when venue credentials are
// configured, quote through the provider for executable rates; otherwise fall
// back to the locked-mid engine (reference mid + disclosed spread).
// Supported providers today:
//   * open-er-api (default)  - no key, reference mids
//   * exchangerate-host      - FX_RATES_PROVIDER_HOST_KEY configured
type FxProviderId = 'open-er-api' | 'exchangerate-host';

export interface FxProviderInfo {
  id: FxProviderId;
  name: string;
  mode: 'live' | 'reference';
  configured: boolean;
  envVars: string[];
}

function fxProvider(): FxProviderInfo {
  const hostKey = process.env.FX_RATES_PROVIDER_HOST_KEY;
  if (hostKey) {
    return { id: 'exchangerate-host', name: 'ExchangeRate.host (keyed)', mode: 'live', configured: true, envVars: ['FX_RATES_PROVIDER_HOST_KEY'] };
  }
  return { id: 'open-er-api', name: 'Open ER-API reference mids', mode: 'reference', configured: true, envVars: [] };
}

function providerUrl(): string {
  const p = fxProvider();
  if (p.id === 'exchangerate-host') {
    return `https://api.exchangerate.host/live?access_key=${encodeURIComponent(process.env.FX_RATES_PROVIDER_HOST_KEY ?? '')}&base=USD`;
  }
  return 'https://open.er-api.com/v6/latest/USD';
}

interface ProviderPayload { success?: boolean; result?: string; quotes?: Record<string, number>; rates?: Record<string, number> }

/** Parse a provider payload into USD-per-unit rates for our convention. */
function parseProviderRates(body: ProviderPayload, providerId: FxProviderId): Record<string, number> | null {
  if (providerId === 'exchangerate-host') {
    // exchangerate.host /live returns { success, quotes: { USDEUR: 1.0865 } }
    if (body.success !== true || !body.quotes) return null;
    const next: Record<string, number> = { USD: 1 };
    for (const [pair, rate] of Object.entries(body.quotes)) {
      if (pair.startsWith('USD') && typeof rate === 'number' && rate > 0) next[pair.slice(3)] = 1 / rate;
    }
    return next;
  }
  // open.er-api /latest returns { result: 'success', rates: { EUR: 0.92 } } (per USD)
  if (body.result !== 'success' || !body.rates) return null;
  const next: Record<string, number> = { USD: 1 };
  for (const [ccy, perUsd] of Object.entries(body.rates)) {
    if (typeof perUsd === 'number' && perUsd > 0 && Number.isFinite(perUsd)) next[ccy] = 1 / perUsd;
  }
  return next;
}

async function refresh(): Promise<void> {
  try {
    const providerId = fxProvider().id;
    const res = await fetch(providerUrl(), {
      signal: AbortSignal.timeout(FX_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as ProviderPayload;
    const next = parseProviderRates(body, providerId);
    if (!next) throw new Error('bad payload');
    rates = next;
    lastFetchedAt = Date.now();
    lastSource = 'live';
  } catch {
    // Network/parse failure — keep the previous rates (live if we ever had
    // them, otherwise the baseline). Retry after the TTL.
    lastFetchedAt = Date.now();
    lastSource = rates === FX_BASELINE ? 'baseline' : lastSource;
  }
}

/** Kick off a refresh if the cache is stale; never blocks callers (they read
 *  the last-known rates immediately). Fire-and-forget by design. */
function ensureFreshFx(): void {
  if (Date.now() - lastFetchedAt < FX_TTL_MS || inflight) return;
  inflight = refresh().finally(() => { inflight = null; });
}

// Warm the cache at boot so the first quotes already see live rates.
ensureFreshFx();

/** USD value of one unit of `ccy`. */
export function usdPerUnit(ccy: string): number {
  ensureFreshFx();
  return rates[ccy] ?? 1;
}

/** Rate converting `from` → `to` (e.g. fxMid('NGN','USD') ≈ 0.00065). */
export function fxMid(from: string, to: string): number {
  const f = rates[from] ?? 1;
  const t = rates[to] ?? 1;
  return f / t;
}

export function fxStatus(): { source: 'live' | 'baseline'; fetchedAt: string; currencies: number; provider: FxProviderInfo } {
  ensureFreshFx();
  return {
    source: lastSource,
    fetchedAt: new Date(lastFetchedAt).toISOString(),
    currencies: Object.keys(rates).length,
    provider: fxProvider(),
  };
}
