// Real request telemetry for the developer portal.
// Every authenticated request is recorded (method, path, status, latency,
// timestamp) in a bounded in-memory ring buffer and flushed to the data file
// via the existing persistence pipeline so usage survives restarts.
//
// Aggregations for GET /api/developer/usage are computed from these real
// records — no synthetic data.

export interface UsageRecord {
  userId: string;
  apiKeyId?: string;      // set when the request was made with an API key
  method: string;
  path: string;           // e.g. '/api/sweeps'
  status: number;
  ms: number;
  at: number;             // epoch ms
}

const MAX_RECORDS = 20_000;

const records: UsageRecord[] = [];

/** Record one completed request. Called from the request-logging middleware. */
export function recordUsage(rec: UsageRecord): void {
  records.push(rec);
  if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS);
}

export interface DailyBucket { date: string; requests: number; errors: number; latencyP50: number; latencyP99: number }
export interface EndpointStat { endpoint: string; calls: number; avgMs: number }

export interface UserUsage {
  totalRequests: number;
  totalErrors: number;
  errorRate: string;      // percent, 2dp
  avgLatencyP50: number;
  avgLatencyP99: number;
  dailySeries: DailyBucket[];
  topEndpoints: EndpointStat[];
}

const WINDOW_DAYS = 30;

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** Aggregate the calling user's (or API key's) traffic over the last 30 days. */
export function aggregateUsage(userId: string, apiKeyId?: string): UserUsage {
  const cutoff = Date.now() - WINDOW_DAYS * 86_400_000;
  const mine = records.filter(
    r => r.userId === userId && r.at >= cutoff && (apiKeyId ? r.apiKeyId === apiKeyId : true),
  );

  const byDay = new Map<string, { latencies: number[]; errors: number; count: number }>();
  const byEndpoint = new Map<string, { count: number; ms: number }>();

  for (const r of mine) {
    const date = new Date(r.at).toISOString().slice(0, 10);
    const day = byDay.get(date) ?? { latencies: [], errors: 0, count: 0 };
    day.count++;
    day.latencies.push(r.ms);
    if (r.status >= 400) day.errors++;
    byDay.set(date, day);

    const key = `${r.method} ${r.path}`;
    const ep = byEndpoint.get(key) ?? { count: 0, ms: 0 };
    ep.count++;
    ep.ms += r.ms;
    byEndpoint.set(key, ep);
  }

  // Fill missing days in the window so the chart is continuous
  const dailySeries: DailyBucket[] = [];
  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const day = byDay.get(date);
    if (!day) { dailySeries.push({ date, requests: 0, errors: 0, latencyP50: 0, latencyP99: 0 }); continue; }
    const sorted = [...day.latencies].sort((a, b) => a - b);
    dailySeries.push({
      date,
      requests: day.count,
      errors: day.errors,
      latencyP50: percentile(sorted, 50),
      latencyP99: percentile(sorted, 99),
    });
  }

  const allLatencies = mine.map(r => r.ms).sort((a, b) => a - b);
  const totalErrors = mine.filter(r => r.status >= 400).length;
  const totalRequests = mine.length;

  const topEndpoints: EndpointStat[] = [...byEndpoint.entries()]
    .map(([endpoint, s]) => ({ endpoint, calls: s.count, avgMs: Math.round(s.ms / s.count) }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 10);

  return {
    totalRequests,
    totalErrors,
    errorRate: totalRequests ? (totalErrors / totalRequests * 100).toFixed(2) : '0.00',
    avgLatencyP50: Math.round(percentile(allLatencies, 50)),
    avgLatencyP99: Math.round(percentile(allLatencies, 99)),
    dailySeries,
    topEndpoints,
  };
}

// ── Persistence bridge (wired from index.ts) ─────────────────────────────────

let saveFn: ((recs: UsageRecord[]) => void) | null = null;
let loadFn: (() => UsageRecord[]) | null = null;

export function wireUsagePersistence(save: (recs: UsageRecord[]) => void, load: () => UsageRecord[]): void {
  saveFn = save;
  loadFn = load;
}

export function flushUsage(): void {
  saveFn?.(records);
}

export function loadUsage(): void {
  const saved = loadFn?.() ?? [];
  const cutoff = Date.now() - WINDOW_DAYS * 86_400_000;
  for (const r of saved) {
    if (r.at >= cutoff && records.length < MAX_RECORDS) records.push(r);
  }
  if (records.length) console.log(`[usage] loaded ${records.length} telemetry records`);
}
