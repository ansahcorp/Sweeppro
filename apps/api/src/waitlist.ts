// Public waitlist — collects sign-up interest while the platform is in
// maintenance mode. Entries persist through the shared sweeppro-data.json
// snapshot via persistExtra, same pipeline as usage telemetry.

import { randomUUID } from 'node:crypto';
import { persistExtra, readExtra } from './persist.js';

export interface WaitlistEntry {
  id: string;
  email: string;
  name?: string;
  company?: string;
  createdAt: string;
}

const KEY = 'waitlistEntries';
const MAX_ENTRIES = 50_000;

let entries: WaitlistEntry[] = readExtra<WaitlistEntry[]>(KEY, []);

function save() {
  persistExtra(KEY, entries);
}

/** Returns the entry, or null when the email is already on the list. */
export function addWaitlistEntry(input: { email: string; name?: string; company?: string }): WaitlistEntry | null {
  const email = input.email.trim().toLowerCase();
  if (entries.some(e => e.email === email)) return null;
  const entry: WaitlistEntry = {
    id: randomUUID(),
    email,
    name: input.name?.trim() || undefined,
    company: input.company?.trim() || undefined,
    createdAt: new Date().toISOString(),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  save();
  return entry;
}

export function listWaitlistEntries(): WaitlistEntry[] {
  return [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
