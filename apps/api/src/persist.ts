// File-based persistence layer.
// Serialises the entire mutable state to sweeppro-data.json after every
// mutating request. Reads it back on startup so data survives restarts.
// No native dependencies — uses only node:fs.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const DATA_PATH = process.env.DATA_PATH ?? join(process.cwd(), 'sweeppro-data.json');

// Anything in this record is written to disk. Populated by wirePersistence().
let stateRef: Record<string, unknown> = {};
let dirty = false;
let flushTimer: ReturnType<typeof setImmediate> | null = null;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setImmediate(() => {
    flushTimer = null;
    if (!dirty) return;
    dirty = false;
    try {
      writeFileSync(DATA_PATH, JSON.stringify(stateRef), 'utf-8');
    } catch (e) {
      console.error('[persist] write failed:', e);
    }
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

/**
 * Load previously persisted data and merge each collection into the
 * corresponding in-memory array/object.  Call once at startup before
 * route handlers are registered.
 */
export function loadPersistedData(targets: Record<string, { arr?: unknown[]; obj?: Record<string, unknown> }>) {
  if (!existsSync(DATA_PATH)) return;
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(readFileSync(DATA_PATH, 'utf-8'));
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

  console.log('[persist] state loaded from', DATA_PATH);
}
