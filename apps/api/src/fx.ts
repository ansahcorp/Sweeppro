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

async function refresh(): Promise<void> {
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(FX_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { result?: string; rates?: Record<string, number> };
    if (body.result !== 'success' || !body.rates) throw new Error('bad payload');
    // The API returns "units of currency per 1 USD" — invert to USD-per-unit
    // to match our FX_BASELINE convention.
    const next: Record<string, number> = { USD: 1 };
    for (const [ccy, perUsd] of Object.entries(body.rates)) {
      if (typeof perUsd === 'number' && perUsd > 0 && Number.isFinite(perUsd)) {
        next[ccy] = 1 / perUsd;
      }
    }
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
export function ensureFreshFx(): void {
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

export function fxStatus(): { source: 'live' | 'baseline'; fetchedAt: string; currencies: number } {
  ensureFreshFx();
  return {
    source: lastSource,
    fetchedAt: new Date(lastFetchedAt).toISOString(),
    currencies: Object.keys(rates).length,
  };
}
