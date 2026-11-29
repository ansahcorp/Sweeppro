/**
 * Rate limiting for endpoints that send email.
 *
 * Email is the one side effect an unauthenticated caller can trigger on someone
 * else's behalf, so every such endpoint needs its own budget: the global
 * request limiter is far too loose (120/min) to stop an inbox being flooded.
 * Fixed window, in-memory like the global limiter, with an injectable clock so
 * the window semantics are testable without timers.
 */
const buckets = new Map<string, { count: number; reset: number }>();
const MAX_KEYS = 10_000;

export function allowEmailSend(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset <= now) {
    if (buckets.size >= MAX_KEYS) {
      // Bounded memory: drop expired windows instead of growing forever.
      for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
    }
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

/** Test seam: clears every window. */
export function resetEmailThrottle(): void {
  buckets.clear();
}
