// File-based persistence layer.
// Serialises the entire mutable state to sweeppro-data.json after every
// mutating request. Reads it back on startup so data — including encrypted
// provider credentials (providerConfig) — survives restarts.
// No native dependencies — uses only node:fs.
//
// Safety properties:
//   • Atomic writes: the snapshot is written to a temp file, fsync'ed, then
//     renamed over the target. A crash mid-write cannot truncate or corrupt
//     the previous good snapshot (POSIX rename is atomic on the same volume).
//   • Serialized flushes: flushes run one at a time through a promise chain,
//     so two flushes can never interleave their read-modify-write cycles.
//   • Merge flush: keys not owned by the wired state (e.g. `usageRecords`)
//     are preserved from the on-disk snapshot, so independently-flushed
//     slices cannot clobber each other whole-file.
//   • persistExtra(): lets non-state slices (usage telemetry) write through
//     the same serialized, atomic pipeline instead of doing their own raw
//     read-modify-clobber of the file.

import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { join } from 'node:path';

// Resolved lazily: modules like providerConfig import this file early in the
// boot graph, so a module-level const would freeze DATA_PATH before test
// harnesses (and any late env injection) get to set process.env.DATA_PATH.
function dataPath(): string {
  return process.env.DATA_PATH ?? join(process.cwd(), 'sweeppro-data.json');
}

// Anything in this record is written to disk. Populated by wirePersistence().
let stateRef: Record<string, unknown> = {};
let dirty = false;

// Serialized flush pipeline — every write goes through this chain, so no two
// flushes (main or extra) can interleave.
let flushChain: Promise<void> = Promise.resolve();

/** Synchronous wait for retry loops (safe inside exit handlers too). */
function busyWait(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* spin — all callers are sync IO paths */ }
}

const TRANSIENT_IO_CODES = new Set(['ENOENT', 'EBUSY', 'EACCES', 'EPERM', 'EISDIR']);

/**
 * Last successfully-read snapshot, per top-level key. Keys no writer intends
 * to delete (usageRecords, providerConfig…) are never dropped on purpose, so
 * a base read that comes back empty — e.g. because it raced another writer's
 * rename window — is bridged from here instead of losing whole slices. Keys
 * present in a FRESH read always win; the bridge only fills true gaps.
 */
let lastGoodBase: Record<string, unknown> = {};

/**
 * Read the on-disk snapshot with bounded retries.
 *
 * Transient IO failures (a reader hitting another writer's rename window, or a
 * Windows sharing violation) are RETRIED briefly; if they persist the caller
 * gets `transient: true` and MUST NOT overwrite the existing file with a
 * narrower one — that is exactly how a whole-file clobber can happen
 * (persistExtra writing only {usageRecords} while the main state could not be
 * read). A genuine JSON parse failure is NOT transient: the memory state is
 * the source of truth there and replacing the file keeps the old behaviour.
 */
function readBaseSnapshot(): { base: Record<string, unknown>; transient: boolean } {
  if (!existsSync(dataPath())) return { base: {}, transient: false };
  let lastErr: unknown;
  let sawTransient = false;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const base = JSON.parse(readFileSync(dataPath(), 'utf-8')) as Record<string, unknown>;
      if (Object.keys(base).length > 0) lastGoodBase = { ...lastGoodBase, ...base };
      return { base, transient: false };
    } catch (e) {
      lastErr = e;
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (!TRANSIENT_IO_CODES.has(code)) break; // parse error — corrupt file, not transient
      sawTransient = true;
      if (!existsSync(dataPath())) return { base: {}, transient: false }; // gone mid-rename: genuinely absent
      busyWait(30 * attempt); // let the other writer's atomic window clear
    }
  }
  void lastErr;
  return { base: {}, transient: sawTransient };
}

/** Serialize an IO job onto the flush chain; errors are logged, never unhandled. */
function enqueue(job: () => void): Promise<void> {
  const next = flushChain.then(() => {
    try {
      job();
    } catch (e) {
      console.error('[persist] write failed:', e);
    }
  });
  // The chain continues even if a job throws — but swallow here so the
  // promise never rejects (nobody else awaits it).
  flushChain = next.catch(() => {});
  return next;
}

/** Atomic replace: write tmp → fsync → rename over the target. */
function atomicWriteJson(path: string, value: unknown): void {
  const json = JSON.stringify(value);
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeFileSync(fd, json, 'utf-8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // On Windows renameSync can fail transiently when another process holds the
  // target open. Instead of unlinking first (the old pre-clean blocked readers
  // and caused whole-file clobbers)
  if (process.platform === 'win32') {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        renameSync(tmp, path);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (!TRANSIENT_IO_CODES.has(code)) break; // unknown error — let the fallback decide
        busyWait(40 * attempt);
      }
    }
    // Last resort: write the complete body directly (never empty truncation).
    // The retry loop above covers the common EPERM/EBUSY rename races.
    writeFileSync(path, json, 'utf-8');
    try { unlinkSync(tmp); } catch { /* ignore */ }
  } else {
    try {
      renameSync(tmp, path);
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw e;
    }
  }
}

function scheduleFlush() {
  void enqueue(() => {
    if (!dirty) return;
    const read = readBaseSnapshot();
    if (read.transient) {
      // Fail closed: keep the previous (bigger) file rather than writing a
      // snapshot that might be missing on-disk keys we could not read.
      dirty = true;
      console.error('[persist] snapshot busy/unreadable — flush deferred, state stays dirty; retrying shortly');
      setTimeout(() => { if (dirty) scheduleFlush(); }, 2_000).unref();
      return;
    }
    dirty = false;
    // Merge flush: keys the wired state does not own (e.g. usageRecords —
    // flushed independently through persistExtra) come from the on-disk read,
    // bridged from the last-good snapshot when a rename window made this read
    // come back empty.
    const base = { ...lastGoodBase, ...read.base };
    const payload = { ...base, ...stateRef };
    atomicWriteJson(dataPath(), payload);
  });
}

/** Call after any state mutation to queue a disk write. */
export function markDirty() {
  dirty = true;
  scheduleFlush();
}

/** Register the mutable state slices that should be persisted. */
export function wirePersistence(state: Record<string, unknown>) {
  stateRef = state;
}

/** Test-only: resolve once every queued flush job has completed. */
export function __drainForTests(): Promise<void> {
  return enqueue(() => {});
}

/**
 * Persist an additional top-level key through the same atomic, serialized
 * pipeline — for slices that flush on their own schedule (e.g. usage
 * telemetry every 60s) but share the data file.
 */
export function persistExtra(key: string, value: unknown): void {
  void enqueue(() => {
    const read = readBaseSnapshot();
    if (read.transient) {
      // Fail closed — never replace the full snapshot with a single key over a
      // base we could not read. Retry through the chain shortly.
      console.error(`[persist] extra write for '${key}' deferred — snapshot busy/unreadable; retrying shortly`);
      setTimeout(() => { persistExtra(key, value); }, 2_000).unref();
      return;
    }
    const base = { ...lastGoodBase, ...read.base };
    base[key] = value;
    atomicWriteJson(dataPath(), base);
  });
}

/**
 * Read an extra top-level key from the data file without racing ongoing
 * flushes (runs after the current queue drains).
 */
export function readExtra<T>(key: string, fallback: T): T {
  // Synchronous read after enqueueing a no-op keeps us behind any queued
  // writes that arrived before this call.
  void enqueue(() => {});
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(readFileSync(dataPath(), 'utf-8'));
  } catch {
    return fallback;
  }
  return (saved[key] as T) ?? fallback;
}

/**
 * Load previously persisted data and merge each collection into the
 * corresponding in-memory array/object.  Call once at startup before
 * route handlers are registered.
 */
export function loadPersistedData(targets: Record<string, { arr?: unknown[]; obj?: Record<string, unknown> }>) {
  if (!existsSync(dataPath())) return;
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(readFileSync(dataPath(), 'utf-8'));
  } catch {
    console.warn('[persist] could not parse data file — starting fresh');
    return;
  }

  for (const [key, target] of Object.entries(targets)) {
    const value = saved[key];
    if (value == null) continue;

    if (target.arr && Array.isArray(value) && value.length > 0) {
      target.arr.length = 0;
      target.arr.push(...value);
    } else if (target.obj && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(target.obj, value);
    }
  }

  console.log('[persist] state loaded from', dataPath());
}
