// MCP access tokens (`mcp_…`).
//
// Humans mint these from the admin portal; MCP clients (Claude Desktop,
// Cursor, the stdio bridge) and the in-app AI administrator present them as
// `Authorization: Bearer mcp_…` on the /mcp endpoint. Only the SHA-256 hash is
// stored — the raw token is returned exactly once at mint time and never
// logged or persisted.

import { createHash, randomBytes } from 'node:crypto';
import { kvGet, kvSet } from '../kv.js';

export const MCP_SCOPES = ['read', 'write', 'money:write', 'admin'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export interface McpTokenRecord {
  id: string;
  label: string;
  tokenHash: string;
  scopes: string[];
  createdBy: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

const KEY = 'mcpTokens';
const tokens: McpTokenRecord[] = [];
let hydrated = false;

async function hydrate(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const saved = await kvGet<McpTokenRecord[]>(KEY);
    if (Array.isArray(saved)) tokens.push(...saved.filter(t => t && t.id && t.tokenHash));
  } catch { /* memory-only */ }
}

function persist(): void { void kvSet(KEY, tokens).catch(() => {}); }

function hash(raw: string): string { return createHash('sha256').update(raw).digest('hex'); }

export async function mintMcpToken(input: { label: string; scopes?: string[]; createdBy: string }): Promise<{ token: string; record: McpTokenRecord }> {
  await hydrate();
  const scopes = (input.scopes ?? ['read', 'write']).filter(s => (MCP_SCOPES as readonly string[]).includes(s));
  const raw = `mcp_${randomBytes(24).toString('hex')}`;
  const record: McpTokenRecord = {
    id: `mt${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
    label: input.label.slice(0, 120),
    tokenHash: hash(raw),
    scopes,
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
  };
  tokens.push(record);
  persist();
  return { token: raw, record };
}

export async function listMcpTokens(): Promise<Omit<McpTokenRecord, 'tokenHash'>[]> {
  await hydrate();
  return tokens.map(({ tokenHash: _h, ...t }) => t).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function revokeMcpToken(id: string): Promise<boolean> {
  await hydrate();
  const t = tokens.find(x => x.id === id);
  if (!t || t.revokedAt) return false;
  t.revokedAt = new Date().toISOString();
  persist();
  return true;
}

/** Resolve a raw bearer token to its record, or null. Touches lastUsedAt. */
export async function verifyMcpToken(raw: string): Promise<McpTokenRecord | null> {
  if (!raw.startsWith('mcp_')) return null;
  await hydrate();
  const h = hash(raw);
  const rec = tokens.find(t => t.tokenHash === h && !t.revokedAt);
  if (!rec) return null;
  rec.lastUsedAt = new Date().toISOString();
  persist();
  return rec;
}
