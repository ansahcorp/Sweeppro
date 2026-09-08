// Per-user key/value settings backed by the PlatformSetting table (Prisma)
// with an in-memory cache and JSON-file fallback when MySQL is unavailable.
// Used for preferences that must survive restarts: account settings,
// notification prefs, report-delivery settings, per-user AI suggestion state.

import { prisma } from './prisma.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const FALLBACK_PATH = process.env.DATA_PATH
  ? join(process.cwd(), 'kv-fallback.json')
  : join(process.cwd(), 'sweeppro-data.json');

// Bounded database access: a Prisma call against an unreachable database can
// hang for its full connect timeout (5–10 s per call), stalling every request
// that touches it. Each DB call races a short timeout, and repeated failures
// trip a circuit breaker so traffic degrades to the memory/file fallback
// immediately instead of queueing on dead connections.
export const DB_TIMEOUT_MS = Number(process.env.DB_TIMEOUT_MS ?? 2_000);
const BREAKER_COOLDOWN_MS = 15_000;
let dbBrokenUntil = 0;

/** True while the database is considered reachable. */
export function dbHealthy(): boolean {
  return Date.now() >= dbBrokenUntil;
}

function tripBreaker(): void {
  dbBrokenUntil = Date.now() + BREAKER_COOLDOWN_MS;
}

/** Run a Prisma promise with a hard timeout; rejects (and trips the breaker) on either. */
export function withDbTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      tripBreaker();
      reject(new Error(`database timeout after ${DB_TIMEOUT_MS}ms (${what})`));
    }, DB_TIMEOUT_MS);
    p.then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); tripBreaker(); reject(e); },
    );
  });
}

interface CacheEntry { value: unknown; expires: number }
const cache = new Map<string, CacheEntry>();
const TTL_MS = 30_000;

// In-memory mirror of the whole store — used as the fallback source when the
// database is unreachable, and kept warm so get() after a failed put() is sane.
const memory = new Map<string, unknown>();
let memoryLoaded = false;

function loadMemoryFallback(): void {
  if (memoryLoaded) return;
  memoryLoaded = true;
  // Merge any existing PlatformSetting rows from the shared data file
  try {
    if (existsSync(FALLBACK_PATH)) {
      const saved = JSON.parse(readFileSync(FALLBACK_PATH, 'utf-8')) as Record<string, unknown>;
      const kv = saved.kvStore as Record<string, unknown> | undefined;
      if (kv && typeof kv === 'object') for (const [k, v] of Object.entries(kv)) memory.set(k, v);
    }
  } catch { /* corrupted file — start fresh */ }
}

let flushTimer: ReturnType<typeof setImmediate> | null = null;
function scheduleFallbackFlush(): void {
  if (flushTimer) return;
  flushTimer = setImmediate(() => {
    flushTimer = null;
    try {
      let base: Record<string, unknown> = {};
      if (existsSync(FALLBACK_PATH)) {
        try { base = JSON.parse(readFileSync(FALLBACK_PATH, 'utf-8')); } catch { base = {}; }
      }
      base.kvStore = Object.fromEntries(memory);
      writeFileSync(FALLBACK_PATH, JSON.stringify(base), 'utf-8');
    } catch (e) {
      console.error('[kv] fallback write failed:', e);
    }
  });
}

function dbEnabled(): boolean {
  return !!process.env.DATABASE_URL;
}

/** Read a JSON value for `key`, or null. */
export async function kvGet<T>(key: string): Promise<T | null> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;

  if (dbEnabled() && dbHealthy()) {
    try {
      const row = await withDbTimeout(prisma.platformSetting.findUnique({ where: { key } }), `kvGet ${key}`);
      if (row) {
        cache.set(key, { value: row.value, expires: Date.now() + TTL_MS });
        memory.set(key, row.value);
        return row.value as T;
      }
      cache.set(key, { value: null, expires: Date.now() + TTL_MS });
      return null;
    } catch (e) {
      console.warn('[kv] DB read failed, using memory fallback:', e instanceof Error ? e.message : e);
    }
  }
  loadMemoryFallback();
  return (memory.get(key) as T) ?? null;
}

/** Write a JSON value for `key`. Writes through to DB when available. */
export async function kvSet(key: string, value: unknown): Promise<void> {
  cache.set(key, { value, expires: Date.now() + TTL_MS });
  memory.set(key, value);
  if (dbEnabled() && dbHealthy()) {
    try {
      await withDbTimeout(prisma.platformSetting.upsert({
        where: { key },
        create: { key, value: value as object },
        update: { value: value as object },
      }), `kvSet ${key}`);
      return;
    } catch (e) {
      console.warn('[kv] DB write failed, using memory fallback:', e instanceof Error ? e.message : e);
    }
  }
  scheduleFallbackFlush();
}

/** Merge-patch a JSON object value for `key` (read-modify-write). */
export async function kvPatch<T extends object>(key: string, patch: Partial<T>): Promise<T> {
  const current = (await kvGet<T>(key)) ?? ({} as T);
  const next = { ...current, ...patch };
  await kvSet(key, next);
  return next;
}

/** Invalidate a cached value (e.g. after external mutation). */
export function kvInvalidate(key: string): void {
  cache.delete(key);
}
